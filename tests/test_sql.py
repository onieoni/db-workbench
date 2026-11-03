import unittest
from dbworkbench.sql_policy import analyze

class PolicyTests(unittest.TestCase):
    def test_reads_and_ctes(self):
        for engine in ('mariadb','postgres'):
            p=analyze('WITH x AS (SELECT id FROM things) SELECT count(*) FROM x',engine)
            self.assertEqual(p['kind'],'read')
            self.assertIn('LIMIT 501',p['sql'])
    def test_unsafe_queries_rejected(self):
        for sql in ['SELECT 1; DELETE FROM t WHERE id=1','WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x',
                    'SELECT * INTO OUTFILE \'/tmp/a\' FROM t','SELECT sleep(4)','SELECT pg_read_file(\'/etc/passwd\')',
                    'SELECT nextval(\'seq\')','SELECT * FROM t FOR UPDATE','SELECT @x := 1',
                    'CALL p()','UPDATE t SET x=1','DELETE FROM t','UPDATE t SET x=1 WHERE 1=1',
                    'UPDATE t SET x=random() WHERE id=1','INSERT INTO t SELECT * FROM z',
                    'SELECT * FROM t /*! INTO OUTFILE "/tmp/a" */']:
            with self.subTest(sql=sql), self.assertRaises(ValueError): analyze(sql,'postgres' if 'pg_' in sql or 'RETURNING' in sql or 'nextval' in sql else 'mariadb')
    def test_writes_require_bounded_simple_shape(self):
        p=analyze("UPDATE items SET status='done' WHERE id=3",'mariadb')
        self.assertEqual(p['kind'],'update')
        self.assertIn('LIMIT 101',p['preview'])
        self.assertEqual(p['table'],'items')
        self.assertEqual(analyze("INSERT INTO items (id,status) VALUES (3,'new')",'postgres')['rowCount'],1)

    def test_timestamp_update_preserves_precision_and_predicates(self):
        for engine,values in [('mariadb',['NOW()','CURRENT_TIMESTAMP']+['NOW('+str(p)+')' for p in range(7)]+['CURRENT_TIMESTAMP('+str(p)+')' for p in range(7)]),
                              ('postgres',['NOW()','CURRENT_TIMESTAMP'])]:
            for value in values:
                with self.subTest(engine=engine,value=value):
                    p=analyze('UPDATE allowed.items SET finished_at='+value+' WHERE id IN (1,2) AND stage=5 AND finished_at IS NULL',engine,['allowed'])
                    self.assertEqual(p['kind'],'update')
                    self.assertIn('finished_at IS NULL',p['preview'])
                    self.assertNotIn('NOW',p['preview'])
                    if engine=='mariadb' and '(' in value:self.assertIn(value,p['sql'])
                    self.assertEqual(analyze(p['sql'],engine,['allowed'])['sql'],p['sql'])

    def test_timestamp_update_does_not_allow_other_expressions(self):
        for engine in ('mariadb','postgres'):
            for value in ["NOW('3')",'NOW(-1)','NOW(7)','NOW(1.5)','NOW(id)','NOW(ABS(3))','NOW(1,2)',
                          'CURRENT_TIMESTAMP(7)','CURRENT_TIMESTAMP(id)','ABS(3)','id+1','(SELECT NOW())','evil.NOW()']:
                with self.subTest(engine=engine,value=value),self.assertRaises(ValueError):
                    analyze('UPDATE allowed.items SET finished_at='+value+' WHERE id=1',engine,['allowed'])
        for value in ('NOW(3)','CURRENT_TIMESTAMP(3)'):
            with self.assertRaises(ValueError):analyze('UPDATE items SET finished_at='+value+' WHERE id=1','postgres')
        for sql in ['UPDATE secret.items SET finished_at=NOW(3) WHERE id=1',
                    'UPDATE allowed.items SET finished_at=NOW(3)',
                    'UPDATE allowed.items SET finished_at=NOW(3) WHERE finished_at<NOW()',
                    'INSERT INTO allowed.items (finished_at) VALUES (NOW(3))']:
            with self.subTest(sql=sql),self.assertRaises(ValueError):analyze(sql,'mariadb',['allowed'])
    def test_no_joined_or_side_effect_writes(self):
        for sql in ['UPDATE t JOIN z ON t.id=z.id SET t.x=1 WHERE t.id=1',
                    'DELETE FROM t WHERE id IN (SELECT id FROM z)',
                    'INSERT INTO t (id) VALUES (1) ON DUPLICATE KEY UPDATE id=2',
                    'UPDATE t SET id=id+1 WHERE id=1', 'DELETE FROM t WHERE id=1 OR 1=1']:
            with self.subTest(sql=sql), self.assertRaises(ValueError): analyze(sql,'mariadb')
    def test_schema_scope(self):
        analyze('SELECT * FROM allowed.t','postgres',['allowed'])
        with self.assertRaises(ValueError): analyze('SELECT * FROM secret.t','postgres',['allowed'])

    def test_price_aggregates_preserve_dialect_and_ordering(self):
        cases = [
            ('mariadb', "SELECT GROUP_CONCAT(DISTINCT name ORDER BY name SEPARATOR ', ') FROM products", 'GROUP_CONCAT'),
            ('postgres', "SELECT STRING_AGG(DISTINCT name, ', ' ORDER BY name) FROM products", 'STRING_AGG'),
            ('postgres', 'SELECT ARRAY_AGG(DISTINCT price ORDER BY price) FROM products', 'ARRAY_AGG'),
            ('postgres', 'SELECT BOOL_OR(price > 0), BOOL_AND(price > 0) FROM products', 'BOOL_OR'),
        ]
        for engine, sql, function in cases:
            with self.subTest(engine=engine, sql=sql):
                result = analyze(sql, engine)
                self.assertEqual(result['kind'], 'read')
                self.assertIn(function + '(', result['sql'])
                if 'ORDER BY' in sql:
                    self.assertIn('ORDER BY', result['sql'])
                    self.assertIn('DISTINCT', result['sql'])
                self.assertEqual(analyze(result['sql'], engine)['sql'], result['sql'])

    def test_every_ai_expression_example_passes_the_actual_policy(self):
        from dbworkbench.sql_policy import read_function_examples
        for engine in ('mariadb', 'postgres'):
            for expression in read_function_examples(engine):
                with self.subTest(engine=engine, expression=expression):
                    result = analyze('SELECT ' + expression + ' FROM products', engine)
                    self.assertEqual(result['kind'], 'read')

    def test_two_km_haversine_price_query(self):
        # Synthetic coordinates and tables; no company database is contacted.
        sql = """WITH nearby AS (
            SELECT name, price, 6371 * 2 * ASIN(LEAST(1, SQRT(
                POWER(SIN(RADIANS(latitude - 37) / 2), 2)
                + COS(RADIANS(37)) * COS(RADIANS(latitude))
                * POWER(SIN(RADIANS(longitude - 127) / 2), 2)
            ))) AS distance_km FROM allowed.products
        ) SELECT name, price, distance_km FROM nearby
          WHERE name = 'carrot' AND distance_km <= 2 ORDER BY distance_km"""
        for engine in ('postgres', 'mariadb'):
            with self.subTest(engine=engine):
                result = analyze(sql, engine, ['allowed'])
                self.assertEqual(result['kind'], 'read')
                self.assertIn('distance_km <= 2', result['sql'])
                self.assertIn('LIMIT 501', result['sql'])
                self.assertEqual(analyze(result['sql'], engine, ['allowed'])['sql'], result['sql'])

    def test_distance_functions_preserve_security_boundaries(self):
        queries = [
            'SELECT ASIN(untrusted_function(latitude)) FROM allowed.products',
            'SELECT evil.asin(latitude) FROM allowed.products',
            'SELECT ASIN(latitude) FROM secret.products',
            'SELECT ASIN(latitude) FROM allowed.products FOR UPDATE',
            'UPDATE allowed.products SET price=ASIN(0) WHERE id=1',
            'DELETE FROM allowed.products WHERE ASIN(latitude) < 1',
            'INSERT INTO allowed.products (price) VALUES (ASIN(0))',
        ]
        for engine in ('postgres', 'mariadb'):
            for sql in queries:
                with self.subTest(engine=engine, sql=sql), self.assertRaises(ValueError):
                    analyze(sql, engine, ['allowed'])

    def test_alternative_distance_formulas_are_supported(self):
        for engine in ('postgres', 'mariadb'):
            for expression in ('6371 * ACOS(0.5)', '6371 * 2 * ATAN2(SQRT(0.5), SQRT(0.5))',
                               'SIN(37 * PI() / 180)'):
                with self.subTest(engine=engine, expression=expression):
                    result = analyze('SELECT ' + expression, engine)
                    self.assertEqual(result['kind'], 'read')
                    self.assertEqual(analyze(result['sql'], engine)['sql'], result['sql'])

    def test_postgres_decimal_rounding_casts_arguments_including_cte_columns(self):
        from sqlglot import exp
        queries = [
            'SELECT ROUND(6371 * 2 * ASIN(0.1), 2)',
            'WITH distances AS (SELECT ASIN(0.1) AS km) SELECT ROUND(km, 2) FROM distances',
            'SELECT ROUND(AVG(price), 2) FROM products',
        ]
        for sql in queries:
            with self.subTest(sql=sql):
                result = analyze(sql, 'postgres')
                argument = next(result['tree'].find_all(exp.Round)).this
                self.assertIsInstance(argument, exp.Cast)
                self.assertEqual(argument.args['to'].this, exp.DataType.Type.DECIMAL)
                self.assertEqual(analyze(result['sql'], 'postgres')['sql'], result['sql'])

    def test_rounding_keeps_existing_numeric_casts_and_other_dialect_semantics(self):
        from sqlglot import exp
        sql = 'SELECT ROUND(CAST(price AS NUMERIC(12, 4)), 2), ROUND(price) FROM products'
        result = analyze(sql, 'postgres')
        self.assertEqual(len(list(result['tree'].find_all(exp.Cast))), 1)
        maria = analyze('SELECT ROUND(price, 2) FROM products', 'mariadb')
        self.assertFalse(list(maria['tree'].find_all(exp.Cast)))

    def test_new_distance_functions_do_not_allow_unsafe_operands(self):
        for engine in ('postgres', 'mariadb'):
            for sql in ('SELECT ACOS(untrusted_function())', 'SELECT evil.atan2(1, 1)',
                        'SELECT ROUND(untrusted_function(), 2)',
                        'UPDATE products SET price=PI() WHERE id=1',
                        'SELECT ST_DWithin(location, location, 2000) FROM products'):
                with self.subTest(engine=engine, sql=sql), self.assertRaises(ValueError):
                    analyze(sql, engine)

    def test_case_exists_and_common_price_query_shapes(self):
        queries = [
            "SELECT CASE WHEN price > 0 THEN price ELSE NULL END FROM products",
            "SELECT * FROM products p WHERE EXISTS (SELECT 1 FROM prices r WHERE r.product_id=p.id AND r.price > 0)",
            "SELECT COUNT(DISTINCT id), MIN(price), MAX(price), ROUND(AVG(price), 2) FROM products WHERE name LIKE '%carrot%'",
            "WITH ranked AS (SELECT id, price, ROW_NUMBER() OVER (PARTITION BY id ORDER BY measured_at DESC) AS rn FROM prices) SELECT * FROM ranked WHERE rn=1 AND price IS NOT NULL",
        ]
        for engine in ('mariadb', 'postgres'):
            for sql in queries:
                with self.subTest(engine=engine, sql=sql):
                    self.assertEqual(analyze(sql, engine)['kind'], 'read')

    def test_new_read_constructs_keep_security_boundaries(self):
        for engine in ('mariadb', 'postgres'):
            aggregate = "GROUP_CONCAT({})" if engine == 'mariadb' else "STRING_AGG({}, ',')"
            queries = [
                'SELECT ' + aggregate.format('untrusted_function(name)') + ' FROM allowed.products',
                'SELECT ' + aggregate.format("evil.lower(name)") + ' FROM allowed.products',
                "SELECT CASE WHEN id=1 THEN untrusted_function(name) ELSE name END FROM allowed.products",
                "SELECT * FROM allowed.products WHERE EXISTS (SELECT untrusted_function(name) FROM allowed.prices)",
                "SELECT * FROM allowed.products WHERE EXISTS (SELECT 1 FROM secret.prices)",
                "SELECT * FROM allowed.products WHERE EXISTS (SELECT 1 FROM allowed.prices FOR UPDATE)",
                "DELETE FROM allowed.products WHERE EXISTS (SELECT 1 FROM allowed.prices)",
                "UPDATE allowed.products SET price=CASE WHEN id=1 THEN 0 ELSE 100 END WHERE id=1",
            ]
            for sql in queries:
                with self.subTest(engine=engine, sql=sql), self.assertRaises(ValueError):
                    analyze(sql, engine, ['allowed'])

    def test_boolean_operators_in_reads(self):
        queries = [
            "SELECT * FROM products WHERE price > 0 AND (name = 'carrot' OR name = 'onion')",
            "SELECT * FROM products WHERE NOT (price = 0 OR name IS NULL)",
            "SELECT p.id FROM products p JOIN prices r ON p.id = r.product_id AND r.price > 0",
            "SELECT name, COUNT(*) FROM products GROUP BY name HAVING COUNT(*) > 1 AND MAX(price) > 0",
        ]
        for engine in ('mariadb', 'postgres'):
            for sql in queries:
                with self.subTest(engine=engine, sql=sql):
                    result = analyze(sql, engine)
                    self.assertEqual(result['kind'], 'read')
                    self.assertIn('LIMIT 501', result['sql'])

    def test_boolean_operators_in_write_previews(self):
        for engine in ('mariadb', 'postgres'):
            for statement, kind in (("UPDATE products SET price=100", 'update'),
                                    ('DELETE FROM products', 'delete')):
                with self.subTest(engine=engine, kind=kind):
                    result = analyze(statement + " WHERE id=1 AND (status='new' OR status='old')", engine)
                    self.assertEqual(result['kind'], kind)
                    self.assertIn("id = 1 AND (status = 'new' OR status = 'old')", result['preview'])
                    self.assertIn('LIMIT 101', result['preview'])

    def test_boolean_conditions_still_inspect_nested_functions(self):
        for engine, function in (('mariadb', 'SLEEP(4)'), ('postgres', "PG_READ_FILE('/tmp/x')")):
            for operator in ('AND', 'OR'):
                with self.subTest(engine=engine, operator=operator):
                    with self.assertRaisesRegex(ValueError, '지원하지 않는 함수입니다: ' + function.split('(')[0]):
                        analyze('SELECT * FROM products WHERE id=1 ' + operator + ' (' + function + ' IS NULL)', engine)

    def test_boolean_write_conditions_still_reject_tautologies(self):
        for engine in ('mariadb', 'postgres'):
            with self.subTest(engine=engine), self.assertRaisesRegex(ValueError, 'WHERE 조건이 필요합니다'):
                analyze('DELETE FROM products WHERE id=1 OR 1=1', engine)

if __name__=='__main__': unittest.main()

class QualifiedFunctionTests(unittest.TestCase):
 def test_qualified_function_is_not_builtin(self):
  for engine in ('postgres','mariadb'):
   with self.assertRaises(ValueError):analyze("SELECT evil.lower('hi')",engine,['public'])
