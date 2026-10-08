"""Explicit live synthetic evaluation; never runs in unittest discovery."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from dbworkbench.jev import JevClient,build_request,transport,MODEL
from dbworkbench.memory_review import review,needs_review


def summarize(rows):
    matrix=Counter((r['expected'],r['choice']) for r in rows)
    tp=sum(r['suggest'] and r['expectedSuggest'] for r in rows)
    fp=sum(r['suggest'] and not r['expectedSuggest'] for r in rows)
    positives=sum(r['expectedSuggest'] for r in rows)
    wrong=sum(r['choice'] in ('duplicate','update') and r['targetId']!=r['expectedTargetId'] for r in rows)
    times=sorted(r['seconds'] for r in rows)
    return {'count':len(rows),'confusion':{a+' -> '+b:n for (a,b),n in sorted(matrix.items())},'proposalPrecision':tp/(tp+fp) if tp+fp else None,'proposalRecall':tp/positives if positives else None,'falseProposals':fp,'wrongTargets':wrong,'errors':sum(r['choice']=='error' for r in rows),'reviewCalls':sum(bool(r.get('reviewStatus')) for r in rows),'reviewFailures':sum(r.get('reviewStatus')=='failed' for r in rows),'p50Seconds':times[len(times)//2] if times else None,'p95Seconds':times[min(len(times)-1,int(len(times)*.95))] if times else None}

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--provider',choices=['jev','hybrid','codex','claude'],required=True);parser.add_argument('--cases',required=True);parser.add_argument('--output',required=True);parser.add_argument('--limit',type=int)
    args=parser.parse_args();cases=json.loads(Path(args.cases).read_text())[:args.limit];usage=[]
    def jev(case):
        reported=[]
        def boundary(req,**kwargs):
            response=transport(req,**kwargs);reported.append(response.get('usage',{}));return response
        start=time.monotonic()
        try:
            d=JevClient(transport=boundary).evaluate(case['candidate'],case['existing'])
            if args.provider=='hybrid' and needs_review(d):
                primary=dict(d)
                try:d=dict(review(case['candidate'],case['existing']),primaryDecision=primary,reviewStatus='completed')
                except Exception:d=dict(primary,primaryDecision=primary,reviewStatus='failed')
        except Exception:d={'choice':'error','confidence':0,'grounded':0,'relevant':0,'targetId':None}
        return case,d,time.monotonic()-start,reported
    if args.provider in ('jev','hybrid'):
        with ThreadPoolExecutor(max_workers=2) as pool:results=list(pool.map(jev,cases))
    else:
        # Same minimal state and rubric, one isolated no-tools batch to avoid 60 CLI startups.
        rubric=build_request(cases[0]['candidate'],cases[0]['existing'])['questions']
        schema={'type':'object','properties':{'results':{'type':'array','items':{'type':'object','additionalProperties':False,'properties':{'id':{'type':'string'},'choice':{'type':'string','enum':['new','temporary','duplicate','update','uncertain']},'confidence':{'type':'number'},'grounded':{'type':'number'},'relevant':{'type':'number'},'targetId':{'type':['string','null']}},'required':['id','choice','confidence','grounded','relevant','targetId']}}},'required':['results'],'additionalProperties':False}
        prompt=json.dumps({'instructions':'Classify each independent synthetic case using this rubric. Return scores 0..1. Choose targetId only from supplied existing records; otherwise null. Do not use tools.','rubric':rubric,'cases':[{'id':c['id'],**build_request(c['candidate'],c['existing'])['state']} for c in cases]},ensure_ascii=False)
        start=time.monotonic();answers={}
        with tempfile.TemporaryDirectory(prefix='dbw-memory-eval-') as temp:
            path=Path(temp)/'schema.json';path.write_text(json.dumps(schema));output=Path(temp)/'output.json'
            exe=shutil.which(args.provider)
            if not exe:raise SystemExit('Configured CLI unavailable')
            if args.provider=='codex':
                command=[exe,'exec','--ignore-user-config','--ephemeral','--skip-git-repo-check','--sandbox','read-only','--disable','shell_tool','--disable','apps','--disable','hooks','--disable','browser_use','--disable','computer_use','--disable','plugins','--disable','remote_plugin','--disable','multi_agent','--disable','image_generation','-c','web_search="disabled"','--output-schema',str(path),'--output-last-message',str(output),'-']
            else:
                mcp=Path(temp)/'mcp.json';mcp.write_text('{"mcpServers":{}}')
                command=[exe,'-p','--output-format','json','--json-schema',json.dumps(schema),'--tools','','--strict-mcp-config','--mcp-config',str(mcp),'--setting-sources','','--no-session-persistence']
            env={k:v for k,v in os.environ.items() if k in ('HOME','PATH','USER','LOGNAME','LANG','LC_ALL','TMPDIR')}
            try:
                run=subprocess.run(command,input=prompt,text=True,capture_output=True,cwd=temp,env=env,timeout=300)
                if run.returncode==0:
                    parsed=json.loads(output.read_text() if args.provider=='codex' else run.stdout)
                    parsed=parsed.get('structured_output',parsed);answers={d['id']:d for d in parsed['results']}
            except Exception:pass
        elapsed=time.monotonic()-start
        results=[(c,answers.get(c['id'],{'choice':'error','targetId':None,'confidence':0,'grounded':0,'relevant':0}),elapsed/len(cases),[]) for c in cases]
    rows=[]
    for case,d,seconds,reported in results:
        suggest=d['choice'] in ('new','update') and d['confidence']>=.75 and d['grounded']>=.8 and d['relevant']>=.8
        rows.append({'id':case['id'],'split':case['split'],'expected':case['expectedChoice'],'expectedSuggest':case['expectedSuggest'],'expectedTargetId':case['expectedTargetId'],'choice':d['choice'],'targetId':d['targetId'],'suggest':suggest,'seconds':round(seconds,4),'scores':{k:d[k] for k in ('confidence','grounded','relevant')},'primaryDecision':d.get('primaryDecision'),'reviewStatus':d.get('reviewStatus'),'hasQuestion':bool(d.get('clarification'))})
        usage.extend(reported)
    holdout=summarize([r for r in rows if r['split']=='holdout'])
    report={'provider':args.provider,'model':MODEL+' + codex-cli-default' if args.provider=='hybrid' else MODEL if args.provider=='jev' else 'configured CLI default (not reported)','policyVersion':'memory-v1','summary':summarize(rows),'holdout':holdout,'gatePassed':bool(holdout['count']==20 and holdout['errors']==0 and holdout['falseProposals']==0 and holdout['wrongTargets']==0),'usage':usage or None,'rows':rows,'cliLatencyNote':'CLI uses a batch; per-case latency is amortized and not directly comparable' if args.provider not in ('jev','hybrid') else None}
    Path(args.output).write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n');print(json.dumps({k:report[k] for k in ('provider','summary','holdout','gatePassed')},ensure_ascii=False))
if __name__=='__main__':main()
