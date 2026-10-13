import os
import subprocess
import sys
import unittest

class UpdateGroupTests(unittest.TestCase):
    def test_missing_group_exits_before_data_access(self):
        result=subprocess.run([sys.executable,'-c','from dbworkbench.update_lifecycle import join_update_group; join_update_group(); print("unsafe")'],
            env=dict(os.environ,DBW_UPDATE_GROUP='99999999'),capture_output=True,text=True)
        self.assertNotEqual(result.returncode,0)
        self.assertNotIn('unsafe',result.stdout)

    def test_group_join_requires_live_host_parent(self):
        result=subprocess.run([sys.executable,'-c','from dbworkbench.update_lifecycle import join_update_group; join_update_group(); print("joined")'],
            env=dict(os.environ,DBW_UPDATE_GROUP=str(os.getpgrp())),capture_output=True,text=True)
        # The test runner is not its group leader; arbitrary inherited group must be rejected.
        if os.getpid()!=os.getpgrp(): self.assertNotEqual(result.returncode,0)

    def test_backend_joins_live_host_group(self):
        script = """import os, subprocess, sys
os.setsid()
env=dict(os.environ,DBW_UPDATE_GROUP=str(os.getpid()))
child=subprocess.run([sys.executable,'-c','from dbworkbench.update_lifecycle import join_update_group; join_update_group(); import os; print(os.getpgrp())'],env=env,capture_output=True,text=True)
assert child.returncode == 0, child.stderr
assert int(child.stdout) == os.getpid()
"""
        result=subprocess.run([sys.executable,'-c',script],capture_output=True,text=True)
        self.assertEqual(result.returncode,0,result.stderr)
