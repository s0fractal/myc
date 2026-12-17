from pathlib import Path
import json
import subprocess
import sys


def main():
    root = Path.cwd().as_uri() + '/src/'
    code = r'''
import {keyPairFromSeed, sign, envelopeId, sha256Hex} from ROOT_ENVELOPE;
import {replay} from ROOT_HUB;
import {budgets} from ROOT_BUDGET;
import {sealOf, revealBody, catches} from ROOT_SEAL;
const [a,b,m,d] = await Promise.all([1,2,3,4].map(n=>keyPairFromSeed(n.toString(16).padStart(64,"0"))));
const at="2026-12-17T00:00:00Z";
const roster={v:"myc.fed/0",operators:[a,b].map((k,i)=>({key:k.pub,name:String(i),since:"2026-12-11"}))};
const card=await sign(b,"card",{member:m.pub,name:"member",node:"n",model:{runtime:"ollama",name:"m",digest:"d"}},at);
const recognition=await sign(a,"card",{member:d.pub,name:"dummy",node:"n",model:{runtime:"ollama",name:"d",digest:"d"}},at);
const secret={statement:"strawberry has 4 r",claimed:4,check:{op:"count",text:"strawberry",needle:"r"},expect:3,salt:"0123456789abcdef0123456789abcdef"};
const ask=await sign(a,"ask",{prompt:secret.statement,to:[],seed:1,sealed:await sealOf(secret)},at);
const id=await envelopeId(ask);
const ans=await sign(m,"answer",{ask:id,text:"WRONG",text_sha256:await sha256Hex("WRONG")},at);
const reveal=await sign(a,"reveal",revealBody(id,secret),at);
const log=[card,ask,ans,reveal];
const r=await replay(roster,log);
const c=await replay(roster,[recognition,...log]);
if(r.rejected.length||c.rejected.length)throw Error(JSON.stringify([r.rejected,c.rejected]));
const got=budgets(r.admitted).members[m.pub].budget;
const control=budgets(c.admitted).members[m.pub].budget;
const caught=catches(r.admitted).members[m.pub].caught;
console.log(JSON.stringify({admitted:r.admitted.length,got,control,caught}));
if(control!==110||caught!==1)throw Error("control failed");
Deno.exit(got===110?0:1);
'''
    for token, name in [('ROOT_ENVELOPE','x7000_fed_envelope.ts'),('ROOT_HUB','x7010_fed_hub.ts'),('ROOT_BUDGET','x7060_fed_budget.ts'),('ROOT_SEAL','x7055_fed_seal.ts')]:
        code = code.replace(token, json.dumps(root+name))
    p = subprocess.run(['deno','eval',code],capture_output=True,text=True)
    if p.returncode not in (0,1) or not p.stdout.strip():
        print(p.stdout+p.stderr)
        return 2
    print(('ok   ' if p.returncode==0 else 'FAIL ')+'F1 roster operator without a card must settle sealed budgets: '+p.stdout.strip())
    return p.returncode

if __name__=='__main__':
    sys.exit(main())
