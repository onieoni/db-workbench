"""Geographic proposals use synthetic coordinates; never a live database or AI."""
import tempfile
import unittest
import sqlite3
import math
from unittest.mock import patch

from dbworkbench.server import App


class LocationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.app = App(self.temp.name)
        self.config = self.app.store.save_connection(dict(host='synthetic.invalid', engine='postgres', database='test'))
        self.cid = self.config['id']
        self.app.store.write(self.cid, 'schema', {'tables': [dict(schema='public', name='stores',
            columns=[dict(name='lat', type='double precision'), dict(name='lon', type='double precision'),
                     dict(name='price', type='numeric')])]})
        self.coordinates = '테스트시청 위도 37.25, 경도 127.10.'
        self.system = 'stores.lat=위도, stores.lon=경도; WGS84 도 단위.'
        self.app.store.save_note(self.cid, '테스트시청 위치', self.coordinates + '\n' + self.system)
        self.location = dict(place='테스트시청', latitude=37.25, longitude=127.10, coordinateEvidence=self.coordinates,
                             systemEvidence=self.system, radius=2, radiusUnit='km', radiusEvidence='2km')
        self.sql = ('SELECT s.price, ROUND(DBW_DISTANCE_KM(s.lat, s.lon), 2) AS distance_km '
                    'FROM public.stores s WHERE DBW_WITHIN_RADIUS(s.lat, s.lon) ORDER BY distance_km')

    def run_proposal(self, location=None, sql=None, question='테스트시청 반경 2km 당근 가격', **extra):
        proposal = dict(text='가격 조회', sql=sql or self.sql, location=self.location if location is None else location)
        with patch('dbworkbench.providers.propose', return_value=proposal), patch.object(self.app.db, 'query', return_value=dict(rows=[], columns=[], rowCount=0)) as query:
            result = self.app.action(self.cid, 'execute', dict(input=question, **extra))
        return result, query

    def test_grounded_radius_is_compiled_with_safe_math_and_rounding(self):
        result, query = self.run_proposal()
        self.assertIn('result', result)
        self.assertNotIn('DBW_', result['sql'])
        self.assertIn('ASIN', result['sql'])
        self.assertIn('BETWEEN -90 AND 90', result['sql'])
        self.assertIn('BETWEEN -180 AND 180', result['sql'])
        self.assertIn('<= 2', result['sql'])
        self.assertIn('DECIMAL', result['sql'])
        self.assertEqual(query.call_args.args[1], result['sql'])

    def test_metres_and_kilometres_compile_to_same_filter(self):
        km, _ = self.run_proposal()
        location = dict(self.location, radius=2000, radiusUnit='m', radiusEvidence='2000m')
        metres, _ = self.run_proposal(location, question='테스트시청 반경 2000m 당근 가격')
        self.assertEqual(km['sql'], metres['sql'])

    def test_compiled_distance_filters_real_fixture_rows(self):
        # SQLite math checks formula/NULL behavior, not PostgreSQL integration.
        result, _ = self.run_proposal()
        with sqlite3.connect(':memory:') as conn:
            # Execute the original SQL. SQLGlot's SQLite generator rewrites
            # LEAST/GREATEST, which would hide bugs in the actual expression.
            for name, arity, function in [('ASIN', 1, math.asin), ('SQRT', 1, math.sqrt),
                                          ('SIN', 1, math.sin), ('COS', 1, math.cos),
                                          ('RADIANS', 1, math.radians), ('POWER', 2, math.pow),
                                          ('LEAST', -1, min), ('GREATEST', -1, max)]:
                conn.create_function(name, arity, function)
            conn.execute("ATTACH DATABASE ':memory:' AS public")
            conn.execute('CREATE TABLE public.stores (lat REAL, lon REAL, price INTEGER)')
            conn.executemany('INSERT INTO public.stores VALUES (?, ?, ?)', [
                (37.25, 127.10, 10), (37.26, 127.10, 20), (37.28, 127.10, 30),
                (None, 127.10, 40), (91, 127.10, 50), (float('inf'), 127.10, 60),
            ])
            rows = conn.execute(result['sql']).fetchall()
        self.assertEqual(rows, [(10, 0.0), (20, 1.11)])

    def test_assistant_claims_are_not_coordinate_evidence(self):
        for note in self.app.store.notes(self.cid):
            self.app.store.save_note(self.cid, '좌표 없음', '', note['id'])
        # No supplied notes; a previous AI answer is not a verified source.
        with patch('dbworkbench.providers.propose', return_value=dict(text=self.coordinates + self.system, sql=None)):
            first = self.app.action(self.cid, 'execute', dict(input='테스트시청 근처 가격'))
        result, query = self.run_proposal(question='2km로 해줘', contextRequestId=first['requestId'])
        self.assertIsNone(result['message']['sql'])
        query.assert_not_called()

    def test_projected_metre_coordinates_are_not_treated_as_degrees(self):
        system = 'stores.lat=위도, stores.lon=경도; WGS84 기반 미터 단위.'
        self.app.store.save_note(self.cid, '투영 좌표', system)
        result, query = self.run_proposal(dict(self.location, systemEvidence=system))
        self.assertIsNone(result['message']['sql'])
        query.assert_not_called()

    def test_coordinates_of_an_unrequested_place_are_not_accepted(self):
        quote = '다른시청 위도 38.25, 경도 128.10.'
        self.app.store.save_note(self.cid, '다른시청', quote)
        result, query = self.run_proposal(dict(self.location, latitude=38.25, longitude=128.10,
                                              coordinateEvidence=quote))
        self.assertIsNone(result['message']['sql'])
        query.assert_not_called()

    def test_missing_or_invented_evidence_never_executes(self):
        for update in ({'coordinateEvidence':'알고 있는 시청 좌표'}, {'latitude':37.26},
                       {'systemEvidence':'WGS84일 것이다'}, {'radius':20},
                       {'radiusEvidence':'2km', 'radiusUnit':'m'}, {'latitude':91},
                       {'longitude':float('inf')}, {'radius':True}, {'radius':0}):
            with self.subTest(update=update):
                result, query = self.run_proposal(dict(self.location, **update))
                self.assertIsNone(result['message']['sql'])
                query.assert_not_called()

    def test_swapped_centre_and_column_axes_are_rejected(self):
        # Both numbers are individually valid for either axis: labels must be checked.
        self.app.store.save_note(self.cid, '다른 기준', '테스트시청 위도 37.25, 경도 40.10.')
        result, query = self.run_proposal(dict(self.location, latitude=40.10, longitude=37.25,
                                              coordinateEvidence='테스트시청 위도 37.25, 경도 40.10.'))
        self.assertIsNone(result['message']['sql'])
        query.assert_not_called()
        result, query = self.run_proposal(sql=self.sql.replace('s.lat, s.lon', 's.lon, s.lat'))
        self.assertIsNone(result['message']['sql'])
        query.assert_not_called()

    def test_distance_display_cannot_use_unverified_math(self):
        result, query = self.run_proposal(sql=self.sql.replace('DBW_DISTANCE_KM(s.lat, s.lon)', '6371 * ACOS(0.5)'))
        self.assertIsNone(result['message']['sql'])
        query.assert_not_called()

    def test_radius_quote_cannot_match_part_of_a_different_number(self):
        result, query = self.run_proposal(question='테스트시청 반경 12km 당근 가격')
        self.assertIsNone(result['message']['sql'])
        query.assert_not_called()

    def test_raw_invented_geographic_sql_requires_clarification(self):
        with patch('dbworkbench.providers.propose', return_value=dict(text='조회', sql='SELECT ASIN(0.1)')), patch.object(self.app.db, 'query') as query:
            result = self.app.action(self.cid, 'execute', dict(input='수원시청 반경 2km 당근 가격'))
        self.assertIsNone(result['message']['sql'])
        query.assert_not_called()

    def test_metres_and_nearby_wordings_also_require_grounding(self):
        for question in ('시청에서 500m 이내 매장', 'Find stores within 500m of City Hall',
                         'Find stores near City Hall'):
            with self.subTest(question=question), patch('dbworkbench.providers.propose', return_value=dict(
                    text='조회', sql='SELECT * FROM public.stores WHERE lat BETWEEN 37 AND 38', location=None)), patch.object(self.app.db, 'query') as query:
                result = self.app.action(self.cid, 'execute', dict(input=question))
                self.assertIsNone(result['message']['sql'])
                query.assert_not_called()

    def test_coordinate_columns_must_be_numeric_and_documented(self):
        schema = self.app.store.read(self.cid, 'schema', {})
        for type_name in ('text', 'interval', 'integer[]', 'numeric[]'):
            with self.subTest(type=type_name):
                schema['tables'][0]['columns'][0]['type'] = type_name
                self.app.store.write(self.cid, 'schema', schema)
                result, query = self.run_proposal()
                self.assertIsNone(result['message']['sql'])
                query.assert_not_called()

    def test_mariadb_numeric_columns_and_units(self):
        self.app.store.save_connection(dict(id=self.cid, engine='mariadb', database='public'))
        self.app.store.write(self.cid, 'schema', {'tables':[dict(schema='public', name='stores', columns=[
            dict(name='lat', type='decimal(10,6)'), dict(name='lon', type='double unsigned')])]})
        result, _ = self.run_proposal()
        self.assertIn('result', result)
        self.assertIn('ASIN', result['sql'])

    def test_radius_filter_cannot_be_negated_or_optional(self):
        for condition in ('NOT DBW_WITHIN_RADIUS(s.lat, s.lon)',
                          'DBW_WITHIN_RADIUS(s.lat, s.lon) OR s.price > 0',
                          'DBW_WITHIN_RADIUS(s.lat, s.lon) = FALSE'):
            with self.subTest(condition=condition):
                result, query = self.run_proposal(sql='SELECT s.price FROM public.stores s WHERE ' + condition)
                self.assertIsNone(result['message']['sql'])
                query.assert_not_called()

    def test_followup_uses_user_and_note_evidence(self):
        with patch('dbworkbench.providers.propose', return_value=dict(text='몇 km인가요?', sql=None)):
            first = self.app.action(self.cid, 'execute', dict(input='테스트시청 근처 당근 가격'))
        result, _ = self.run_proposal(question='2km로 해줘', contextRequestId=first['requestId'])
        self.assertIn('result', result)

    def test_non_geographic_math_is_unchanged(self):
        with patch('dbworkbench.providers.propose', return_value=dict(text='계산', sql='SELECT ACOS(0.5)')), patch.object(self.app.db, 'query', return_value=dict(rows=[], columns=[], rowCount=0)):
            result = self.app.action(self.cid, 'execute', dict(input='아크코사인 계산해줘'))
        self.assertIn('result', result)
