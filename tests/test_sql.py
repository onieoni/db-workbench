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
                    'DROP TABLE t','CALL p()','UPDATE t SET x=1','DELETE FROM t','UPDATE t SET x=1 WHERE 1=1',
                    'UPDATE t SET x=random() WHERE id=1','INSERT INTO t SELECT * FROM z',
                    'SELECT * FROM t /*! INTO OUTFILE "/tmp/a" */']:
            with self.subTest(sql=sql), self.assertRaises(ValueError): analyze(sql,'postgres' if 'pg_' in sql or 'RETURNING' in sql or 'nextval' in sql else 'mariadb')
    def test_writes_require_bounded_simple_shape(self):
        p=analyze("UPDATE items SET status='done' WHERE id=3",'mariadb')
        self.assertEqual(p['kind'],'update')
        self.assertIn('LIMIT 101',p['preview'])
        self.assertEqual(p['table'],'items')
        self.assertEqual(analyze("INSERT INTO items (id,status) VALUES (3,'new')",'postgres')['rowCount'],1)
    def test_no_joined_or_side_effect_writes(self):
        for sql in ['UPDATE t JOIN z ON t.id=z.id SET t.x=1 WHERE t.id=1',
                    'DELETE FROM t WHERE id IN (SELECT id FROM z)',
                    'INSERT INTO t (id) VALUES (1) ON DUPLICATE KEY UPDATE id=2',
                    'UPDATE t SET id=id+1 WHERE id=1', 'DELETE FROM t WHERE id=1 OR 1=1']:
            with self.subTest(sql=sql), self.assertRaises(ValueError): analyze(sql,'mariadb')
    def test_schema_scope(self):
        analyze('SELECT * FROM allowed.t','postgres',['allowed'])
        with self.assertRaises(ValueError): analyze('SELECT * FROM secret.t','postgres',['allowed'])

if __name__=='__main__': unittest.main()

class QualifiedFunctionTests(unittest.TestCase):
 def test_qualified_function_is_not_builtin(self):
  for engine in ('postgres','mariadb'):
   with self.assertRaises(ValueError):analyze("SELECT evil.lower('hi')",engine,['public'])
