import unittest
from dbworkbench.tunnel import ssh_command
class TunnelTests(unittest.TestCase):
 def test_loopback_and_host_verification(self):
  c={'host':'db.internal','port':3306,'ssh':{'enabled':True,'host':'bastion.example','port':22,'user':'lee','keyFile':'/tmp/my key'}}
  a=ssh_command(c,43100)
  self.assertIn('127.0.0.1:43100:db.internal:3306',a)
  self.assertIn('StrictHostKeyChecking=yes',a)
  self.assertIn('UpdateHostKeys=no',a)
  self.assertIn('/tmp/my key',a)
  self.assertIn('BatchMode=yes',a)
 def test_option_and_forward_injection(self):
  for field,value in [('host','-oProxyCommand=oops'),('host','foo:22:bar'),('user','-x')]:
   c={'host':'db','port':3306,'ssh':{'host':'jump','port':22,'user':'lee',field:value}}
   with self.subTest(field=field,value=value),self.assertRaises(ValueError):ssh_command(c,12345)

import json
from unittest.mock import patch
from dbworkbench import tunnel
class KubernetesTests(unittest.TestCase):
 def config(self,**k8s):
  return {'host':'db-svc','port':3306,'k8s':dict({'enabled':True,'context':'dev-cluster','namespace':'apps'},**k8s)}
 def test_port_forward_pins_context_and_loopback(self):
  a=tunnel.port_forward_command(self.config(),43100)
  self.assertEqual(a,['kubectl','--context=dev-cluster','--namespace=apps','port-forward','--address=127.0.0.1','service/db-svc','43100:3306'])
 def test_rejects_missing_context_and_unsafe_names(self):
  for change in [{'context':''},{'context':'a\nb'},{'namespace':''},{'namespace':'-n kube-system'},{'namespace':'Apps'}]:
   with self.subTest(change=change),self.assertRaises(ValueError):tunnel.port_forward_command(self.config(**change),12345)
  for host in ['','-oops','svc/other','a b']:
   with self.subTest(host=host),self.assertRaises(ValueError):tunnel.port_forward_command(dict(self.config(),host=host),12345)
 def test_discovery_lists_names_and_puts_database_services_first(self):
  calls=[]
  def run(args,**kw):
   calls.append(args)
   if 'config' in args:out='dev\tapps\nprod\t\n'
   elif 'namespaces' in args:out='namespace/apps\nnamespace/kube-system\n'
   else:out=json.dumps({'items':[{'metadata':{'name':'web'},'spec':{'ports':[{'port':80}]}},{'metadata':{'name':'ext'},'spec':{'type':'ExternalName'}},
    {'metadata':{'name':'pg'},'spec':{'ports':[{'port':5432},{'port':9187}]}}]})
   return type('Done',(),{'returncode':0,'stdout':out.encode(),'stderr':b''})()
  with patch.object(tunnel.shutil,'which',return_value='/bin/kubectl'),patch.object(tunnel.subprocess,'run',run):
   self.assertEqual(tunnel.kube_discover()['contexts'],[{'name':'dev','namespace':'apps'},{'name':'prod','namespace':''}])
   self.assertEqual(tunnel.kube_discover('dev')['namespaces'],['apps','kube-system'])
   self.assertEqual(tunnel.kube_discover('dev','apps')['services'],[{'name':'pg','ports':[5432,9187]},{'name':'web','ports':[80]}])
  self.assertIn('--context=dev',calls[1]);self.assertIn('--context=dev',calls[2]);self.assertIn('--namespace=apps',calls[2])
 def test_discovery_failure_is_reported(self):
  failed=lambda args,**kw:type('Done',(),{'returncode':1,'stdout':b'','stderr':b'Unauthorized'})()
  with patch.object(tunnel.shutil,'which',return_value='/bin/kubectl'),patch.object(tunnel.subprocess,'run',failed),self.assertRaisesRegex(ValueError,'Unauthorized'):
   tunnel.kube_discover('dev')
