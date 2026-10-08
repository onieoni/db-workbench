"""Grounded fixed-centre radius proposals; the app owns units and distance math.

This is an AI proposal gate, not a geocoder or a replacement for SQL policy.
Source quotations establish provenance, not the real-world truth of a document.
"""
from decimal import Decimal, InvalidOperation
import re

import sqlglot
from sqlglot import exp
from sqlglot.optimizer.scope import traverse_scope


FIELDS = ('place', 'latitude', 'longitude', 'coordinateEvidence', 'systemEvidence',
          'radius', 'radiusUnit', 'radiusEvidence')
SCHEMA = {'type': ['object', 'null'], 'properties': {
    key: {'type': 'number' if key in ('latitude', 'longitude', 'radius') else 'string'}
    for key in FIELDS}, 'required': list(FIELDS), 'additionalProperties': False}
MARKERS = {'DBW_DISTANCE_KM', 'DBW_WITHIN_RADIUS'}
SPATIAL = re.compile(r'근처|주변|반경|인근|\bnear(?:by)?\b|\bradius\b|\d\s*(?:km|킬로미터)|'
                     r'\d\s*(?:m|미터)\s*(?:이내|내|안|밖|떨어|거리)|'
                     r'\bwithin\s+\d+(?:\.\d+)?\s*(?:m\b|meters?\b|metres?\b)', re.I)
NUMBER = r'[-+]?\d+(?:\.\d+)?'
RADIUS = re.compile(r'(?<![\d.])(' + NUMBER + r')\s*(km|킬로미터|m|미터)(?![A-Za-z\d.])', re.I)
CRS = re.compile(r'\bWGS\s*84\b|\bEPSG\s*:?\s*4326\b', re.I)
NUMERIC = re.compile(r'(?:smallint|integer|bigint|int(?:2|4|8)?|tinyint|mediumint|decimal|numeric|real|double(?: precision)?|float(?:4|8)?)'
                     r'(?:\(\s*\d+\s*(?:,\s*\d+\s*)?\))?(?: unsigned)?(?: zerofill)?', re.I)

PROMPT = (
    'For geographic radius requests, never guess a landmark coordinate or use model memory as evidence. '
    'Use only explicit coordinates quoted from user messages, PERSONAL NOTE or BASELINE SOURCE, never AUTO ANALYSIS. '
    'Coordinate evidence must explicitly label latitude/위도 and longitude/경도. '
    'Also require quoted documentation mapping table.column=위도 (or latitude) and table.column=경도 (or longitude), '
    'and confirming WGS84/EPSG:4326 degrees, e.g. "stores.lat=위도, stores.lon=경도; WGS84 도 단위". '
    'If coordinates, coordinate-system evidence, numeric coordinate columns or radius units are missing, ask one concise '
    'Korean clarification with sql null. Do not invent a location. '
    'For a grounded radius read, set location to {place, latitude, longitude, coordinateEvidence, systemEvidence, radius, '
    'radiusUnit, radiusEvidence}. Evidence strings must be exact excerpts. '
    'Place must name the requested landmark verbatim in both user messages and coordinate evidence. '
    'Use place "" only when the user directly supplied the quoted numeric coordinates. '
    'RadiusEvidence must be the user\'s number and unit (e.g. "2km"), radiusUnit must be "km" or "m". '
    'Use the latest explicit user radius. '
    'In SQL use DBW_WITHIN_RADIUS(alias.latitude_column, alias.longitude_column) as a mandatory WHERE conjunct, '
    'and optionally DBW_DISTANCE_KM(the_same_columns) for output/order. These are app macros, not DB functions. '
    'Use physical numeric columns with explicit table aliases, one coordinate pair, and a single SELECT scope '
    '(joins are allowed; no CTEs, subqueries, UNION or geographic writes for this flow). '
    'The app compiles the distance in km and the radius filter, excludes missing/out-of-range coordinates, '
    'and retains normal read-only/schema checks. Do not supply your own geographic math or PostGIS functions. '
    'For other requests set location null. '
)


def number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError('좌표와 반경은 숫자로 확인해 주세요.')
    try:
        result = Decimal(str(value))
    except InvalidOperation:
        raise ValueError('좌표와 반경은 숫자로 확인해 주세요.')
    if not result.is_finite():
        raise ValueError('좌표와 반경은 유한한 숫자로 확인해 주세요.')
    return result


def evidence(quote, sources):
    return isinstance(quote, str) and bool(quote.strip()) and any(quote in source for source in sources)


def distance_sql(latitude, longitude, lat, lon, dialect):
    # Identifiers come from parsed Column nodes; constants from validated Decimal.
    y, x = lat.sql(dialect=dialect), lon.sql(dialect=dialect)
    haversine = (f'POWER(SIN(RADIANS({y} - ({latitude})) / 2), 2) + '
                 f'COS(RADIANS({latitude})) * COS(RADIANS({y})) * '
                 f'POWER(SIN(RADIANS({x} - ({longitude})) / 2), 2)')
    return (f'CASE WHEN {y} BETWEEN -90 AND 90 AND {x} BETWEEN -180 AND 180 '
            f'THEN 6371 * 2 * ASIN(SQRT(LEAST(1, GREATEST(0, {haversine})))) ELSE NULL END')


def compile_radius(sql, details, user_texts, sources, schema, engine):
    if not isinstance(details, dict) or set(details) != set(FIELDS):
        raise ValueError('기준 지점의 위도·경도와 좌표계 근거, 조회 반경을 알려주세요. 개인 노트에 등록해도 됩니다.')
    latitude, longitude, radius = (number(details[key]) for key in ('latitude', 'longitude', 'radius'))
    if not -90 <= latitude <= 90 or not -180 <= longitude <= 180 or radius <= 0:
        raise ValueError('위도(-90~90), 경도(-180~180), 0보다 큰 반경을 확인해 주세요.')
    quote = details['coordinateEvidence']
    if not evidence(quote, sources + user_texts):
        raise ValueError('기준 지점의 좌표가 제공된 자료에서 확인되지 않습니다. 좌표 근거를 알려주세요.')
    place = details['place']
    if not isinstance(place, str) or (not place and not evidence(quote, user_texts)):
        raise ValueError('좌표 근거가 어떤 기준 지점을 가리키는지 알려주세요.')
    if place:
        named = re.compile(r'(?<!\w)' + re.escape(place) + r'(?=$|[^\w]|에서|의|을|를|은|는|근처|주변)')
        if not named.search(quote) or not any(named.search(text) for text in user_texts):
            raise ValueError('요청한 지점과 좌표 근거의 지점이 다릅니다. 기준 지점을 확인해 주세요.')
    latitudes = re.findall(r'(?:위도|\blatitude\b|\blat\b)\s*[:=]?\s*(' + NUMBER + ')', quote, re.I)
    longitudes = re.findall(r'(?:경도|\blongitude\b|\blon\b)\s*[:=]?\s*(' + NUMBER + ')', quote, re.I)
    if len(latitudes) != 1 or len(longitudes) != 1 or latitude != Decimal(latitudes[0]) or longitude != Decimal(longitudes[0]):
        raise ValueError('기준 지점의 위도·경도가 인용한 근거와 다릅니다. 좌표를 확인해 주세요.')
    system = details['systemEvidence']
    if (not evidence(system, sources + user_texts) or not CRS.search(system)
            or not re.search(r'도\s*단위|\bdegrees?\b|\bEPSG\s*:?\s*4326\b', system, re.I)
            or any(code != '4326' for code in re.findall(r'\bEPSG\s*:?\s*(\d+)\b', system, re.I))):
        raise ValueError('좌표 컬럼이 WGS84 위도·경도인지 확인할 자료가 필요합니다. 좌표계와 컬럼을 알려주세요.')
    radii = [m for text in user_texts for m in RADIUS.finditer(text)]
    if not radii:
        raise ValueError('조회 반경을 단위와 함께 알려주세요. 예: 2km 또는 2000m.')
    latest = radii[-1]
    unit = 'km' if latest[2].lower() in ('km', '킬로미터') else 'm'
    if details['radiusEvidence'] != latest[0] or details['radiusUnit'] != unit or radius != Decimal(latest[1]):
        raise ValueError('마지막으로 지정한 반경과 단위가 조회 조건과 다릅니다. 사용할 반경을 확인해 주세요.')
    radius_km = radius if unit == 'km' else radius / 1000
    dialect = 'mysql' if engine == 'mariadb' else 'postgres'
    trees = sqlglot.parse(sql, read=dialect)
    if len(trees) != 1 or not isinstance(trees[0], exp.Select):
        raise ValueError('위치 조회는 단일 SELECT로 조건을 확인해 주세요.')
    tree = trees[0]
    if any(n.sql_name() in ('ASIN', 'ACOS', 'ATAN2', 'RADIANS', 'SIN', 'COS') for n in tree.find_all(exp.Func)):
        raise ValueError('거리 계산은 확인된 좌표와 반경으로 다시 구성해 주세요.')
    scopes = list(traverse_scope(tree))
    if len(scopes) != 1:
        raise ValueError('위치 조회의 기준 테이블과 좌표를 한 조회로 정리해 주세요.')
    scope = scopes[0]
    tables = {(t['schema'], t['name']): t for t in schema.get('tables', [])}
    markers = [n for n in tree.find_all(exp.Anonymous) if n.name.upper() in MARKERS]
    if not markers or not any(n.name.upper() == 'DBW_WITHIN_RADIUS' for n in markers):
        raise ValueError('반경 조건을 확인할 수 없습니다. 기준 지점과 반경으로 다시 조회해 주세요.')
    pair = None
    for marker in markers:
        columns = marker.expressions
        if len(columns) != 2 or any(not isinstance(c, exp.Column) or not c.table for c in columns):
            raise ValueError('위도·경도는 실제 테이블의 숫자 컬럼으로 지정해 주세요.')
        identities = []
        for axis, column in zip(('위도|latitude', '경도|longitude'), columns):
            table = scope.sources.get(column.table)
            if not isinstance(table, exp.Table):
                raise ValueError('좌표가 저장된 테이블을 확인해 주세요.')
            metadata = tables.get((table.db, table.name), {})
            field = next((c for c in metadata.get('columns', []) if c['name'] == column.name), {})
            if not NUMERIC.fullmatch(field.get('type', '').strip()):
                raise ValueError('위도·경도 컬럼의 숫자 타입을 확인해 주세요. 테이블 구조 갱신이 필요할 수 있습니다.')
            reference = re.escape(table.name + '.' + column.name)
            if not re.search(r'(?<![\w.])' + reference + r'\s*(?:[:=]|은|는)\s*(?:' + axis + r')(?!\w)', system, re.I):
                raise ValueError('좌표계 근거에 테이블.컬럼=위도, 테이블.컬럼=경도 형식으로 각 좌표의 역할을 명시해 주세요.')
            identities.append((table.db, table.name, column.table, column.name))
        if pair is not None and pair != identities:
            raise ValueError('거리 표시와 반경 필터는 같은 위도·경도 컬럼을 사용해야 합니다.')
        pair = identities
        distance = sqlglot.parse_one(distance_sql(latitude, longitude, *columns, dialect), read=dialect)
        if marker.name.upper() == 'DBW_WITHIN_RADIUS':
            parent = marker.parent
            while isinstance(parent, (exp.Paren, exp.And)):
                parent = parent.parent
            if not isinstance(parent, exp.Where):
                raise ValueError('반경 조건은 반드시 적용되어야 합니다. OR 또는 NOT으로 반경을 해제할 수 없습니다.')
            distance = exp.LTE(this=distance, expression=exp.Literal.number(str(radius_km.normalize())))
        marker.replace(distance)
    return tree.sql(dialect=dialect)


def prepare(proposal, question, history, context, schema, engine):
    if not proposal.get('sql'):
        return proposal
    user_texts = [str(m.get('text', '')) for m in history if m.get('role') == 'user'] + [question]
    if not (proposal.get('location') is not None or any(SPATIAL.search(t) for t in user_texts)
            or any(name in proposal['sql'].upper() for name in MARKERS)):
        return proposal
    try:
        sql = compile_radius(proposal['sql'], proposal.get('location'), user_texts,
                             context.get('locationSources', []), schema, engine)
    except (ValueError, sqlglot.errors.ParseError) as error:
        return {'text':str(error), 'sql':None, 'tables':[]}
    return {**proposal, 'sql':sql}
