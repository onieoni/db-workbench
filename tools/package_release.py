"""Build an allowlisted source distribution; never include local state or credentials."""
import argparse
import hashlib
from pathlib import Path
import re
import zipfile

ROOT=Path(__file__).resolve().parents[1]

def build(root,output,tag):
    match=re.search(r"^__version__ = '((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))'$",(root/'dbworkbench/version.py').read_text(),re.M)
    if not match or tag!='v'+match[1]:raise ValueError('Release tag must match dbworkbench/version.py')
    version=match[1];prefix='db-workbench-'+version
    # Only explicit source types and named launch/dependency/doc files are distributable.
    paths=[p for p in (root/'dbworkbench').rglob('*') if p.suffix in ('.py','.js','.css','.html') and '__pycache__' not in p.parts]
    paths += [root/'dbworkbench/static/dialects.json']
    # The screen is the built frontend (`npm run build --prefix frontend`); a source archive without it shows no UI.
    for name in ('index.html','app.js'):
        if not (root/'dbworkbench/static/ui'/name).is_file():raise ValueError('Build the UI first: npm run build --prefix frontend')
    paths += [root/p for p in ('README.md','start.command','requirements.txt','requirements.lock')]
    output.mkdir(parents=True,exist_ok=True);archive=output/(prefix+'.zip')
    with zipfile.ZipFile(archive,'w',compression=zipfile.ZIP_DEFLATED) as z:
        for path in sorted(paths):
            if path.is_symlink() or not path.is_file() or any((root/parent).is_symlink() for parent in path.relative_to(root).parents):raise ValueError('Package source must be regular files')
            info=zipfile.ZipInfo(prefix+'/'+path.relative_to(root).as_posix(),date_time=(2026,1,1,0,0,0))
            info.create_system=3;info.external_attr=(0o100755 if path.name=='start.command' else 0o100644)<<16;info.compress_type=zipfile.ZIP_DEFLATED
            z.writestr(info,path.read_bytes())
    digest=hashlib.sha256(archive.read_bytes()).hexdigest()
    (output/'SHA256SUMS').write_text(digest+'  '+archive.name+'\n')
    return archive

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--tag',required=True);parser.add_argument('--output',type=Path,default=ROOT/'dist')
    args=parser.parse_args();print(build(ROOT,args.output,args.tag))
