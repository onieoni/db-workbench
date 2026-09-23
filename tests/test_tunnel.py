import unittest
from dbworkbench.tunnel import ssh_command
class TunnelTests(unittest.TestCase):
 def test_loopback_and_host_verification(self):
  c={'host':'db.internal','port':3306,'ssh':{'enabled':True,'host':'bastion.example','port':22,'user':'lee','keyFile':'/tmp/my key'}}
  a=ssh_command(c,43100)
  self.assertIn('127.0.0.1:43100:db.internal:3306',a)
  self.assertIn('StrictHostKeyChecking=yes',a)
  self.assertIn('/tmp/my key',a)
  self.assertIn('BatchMode=yes',a)
 def test_option_and_forward_injection(self):
  for field,value in [('host','-oProxyCommand=oops'),('host','foo:22:bar'),('user','-x')]:
   c={'host':'db','port':3306,'ssh':{'host':'jump','port':22,'user':'lee',field:value}}
   with self.subTest(field=field,value=value),self.assertRaises(ValueError):ssh_command(c,12345)
