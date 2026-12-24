"""TEST BRANCH ONLY. Checks the DalalOS connection: does the key work, what does each call cost.
Prints no key and no data. data/_api_doc.json holds DalalOS's public API description for the routes we use."""
import json, os, urllib.request, urllib.error
B='https://mcp.dalalos.in/v1'; K=os.environ.get('DALALOS_KEY','').strip()
out={'key_present':bool(K),'key_format_ok':K.startswith('isk_live_'),'calls':[]}
def call(path,auth=True):
    h={'Accept':'application/json','User-Agent':'abundance-dashboard/1'}
    if auth: h['Authorization']='Bearer '+K
    try:
        r=urllib.request.urlopen(urllib.request.Request(B+path,headers=h),timeout=60); return r.status,dict(r.headers),json.loads(r.read())
    except urllib.error.HTTPError as e:
        try: b=json.loads(e.read())
        except Exception: b={}
        return e.code,dict(e.headers),b
    except Exception as e: return 0,{},{'error':repr(e)[:200]}
s,h,doc=call('/openapi.json',False)
want=['/screen','/screen/query','/insider-trades','/stocks/{q}/financials','/indices/{index}/constituents','/screen/fields']
api={'status':s,'all_paths':sorted(doc.get('paths',{}))}
for p,v in doc.get('paths',{}).items():
    if p in want or 'screen' in p: api[p]=v
json.dump(api,open('data/_api_doc.json','w'),indent=0)
if K:
    s,h,j=call('/stocks/TITAN/pledge-trend?limit=1')
    out['calls'].append({'route':'pledge-trend','status':s,'reason':j.get('reason_code'),'error':(j.get('error') or '')[:200],'credits':(j.get('meta') or {}).get('credits_charged'),'headers':{k:v for k,v in h.items() if any(w in k.lower() for w in('credit','limit','quota','remaining'))}})
json.dump(out,open('data/_probe_status.json','w'),indent=1)
