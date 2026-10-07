import unittest
from unittest.mock import MagicMock, patch
import psycopg
from dbworkbench.database import session

class PostgresStartupTests(unittest.TestCase):
    config = dict(engine='postgres', host='localhost', port=5432,
                  user='test', database='test', allowedSchemas=['public'])

    def test_proxy_compatible_startup_preserves_transaction_timeouts(self):
        for readonly in (True, False):
            with self.subTest(readonly=readonly):
                conn = MagicMock()
                def connect(**kwargs):
                    if 'options' in kwargs:
                        raise psycopg.OperationalError('unsupported startup parameter in options: statement_timeout')
                    return conn
                with patch('dbworkbench.database.target') as target, patch('psycopg.connect', side_effect=connect):
                    target.return_value.__enter__.return_value = ('localhost', 5432)
                    with session(self.config, 'test', readonly) as active:
                        self.assertIs(active, conn)
                        self.assertEqual(conn.read_only, readonly)
                        statements = [call.args[0] for call in conn.execute.call_args_list]
                        self.assertEqual(statements[:2], ['SET LOCAL statement_timeout = 15000', 'SET LOCAL lock_timeout = 3000'])
                        conn.commit.assert_not_called()
                    conn.rollback.assert_called_once()
                    conn.close.assert_called_once()

    def test_timeout_setup_failure_closes_connection_without_yielding(self):
        conn = MagicMock()
        conn.execute.side_effect = psycopg.OperationalError('setup failed')
        with patch('dbworkbench.database.target') as target, patch('psycopg.connect', return_value=conn):
            target.return_value.__enter__.return_value = ('localhost', 5432)
            with self.assertRaises(psycopg.OperationalError):
                with session(self.config, 'test'):
                    self.fail('must not yield a connection without timeouts')
        conn.rollback.assert_called_once()
        conn.close.assert_called_once()
