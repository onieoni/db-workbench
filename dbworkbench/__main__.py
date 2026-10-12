import argparse
import os
from pathlib import Path
import webbrowser
from .server import make_server
from .instance import instance_lock

def main():
    p=argparse.ArgumentParser(description='Local DB Workbench')
    p.add_argument('--port',type=int,default=8765)
    p.add_argument('--data-dir',default=os.environ.get('DB_WORKBENCH_HOME',str(Path.home()/'.db-workbench')))
    p.add_argument('--open',action='store_true'); args=p.parse_args()
    with instance_lock(args.data_dir):
        server=make_server(args.data_dir,args.port)
        url=f'http://127.0.0.1:{server.server_port}'
        print('DB Workbench: '+url,flush=True)
        if args.open:webbrowser.open(url)
        try:server.serve_forever()
        except KeyboardInterrupt:pass
        finally:server.server_close()
if __name__=='__main__':main()
