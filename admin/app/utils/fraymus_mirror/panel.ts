/** FRAYMUS Mirror panel: three surfaces — Synapse Endpoint Bar, Command & Chat Canvas, Live Telemetry Rail. */
export const MIRROR_PANEL_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>FRAYMUS Mirror</title><style>
:root{--bg:#0b1020;--card:#141b31;--line:#26304f;--fg:#e6e9f2;--dim:#8f9bbb;--ok:#38d39f;--bad:#ff6b6b;--acc:#7c9cff}
*{box-sizing:border-box}body{margin:0;font:14px/1.45 system-ui,Segoe UI,sans-serif;background:var(--bg);color:var(--fg)}
header{display:flex;flex-wrap:wrap;gap:12px;align-items:center;padding:10px 16px;border-bottom:1px solid var(--line);background:var(--card)}
header b{font-size:16px}.pill{padding:2px 8px;border-radius:99px;border:1px solid var(--line);font-size:12px}.ok{color:var(--ok)}.bad{color:var(--bad)}
code,pre,textarea,select,input{font-family:ui-monospace,Consolas,monospace;font-size:12.5px}
button{background:var(--acc);color:#081028;border:0;border-radius:6px;padding:6px 10px;cursor:pointer;font-weight:600}button.ghost{background:transparent;color:var(--fg);border:1px solid var(--line)}
main{display:grid;grid-template-columns:1fr 340px;gap:12px;padding:12px}section,aside{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px}
textarea{width:100%;min-height:150px;background:#0e1428;color:var(--fg);border:1px solid var(--line);border-radius:6px;padding:8px}
select,input{background:#0e1428;color:var(--fg);border:1px solid var(--line);border-radius:6px;padding:5px}
pre{white-space:pre-wrap;word-break:break-word;background:#0e1428;border:1px solid var(--line);border-radius:6px;padding:8px;max-height:460px;overflow:auto}
h3{margin:4px 0 8px;font-size:13px;color:var(--dim);text-transform:uppercase;letter-spacing:.06em}.row{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:6px 0}
.feed div{border-top:1px solid var(--line);padding:4px 0;font-size:12px}.label{font-size:11.5px;color:var(--dim)}@media(max-width:900px){main{grid-template-columns:1fr}}
</style></head><body>
<header><b>FRAYMUS Mirror</b><span class="label" id="label"></span>
<span>OpenAI base <code id="base">…</code> <button class="ghost" onclick="copy(byId('base').textContent)">copy</button></span>
<span class="pill" id="lan">LAN …</span><span class="pill" id="tunnel">tunnel …</span>
<span class="row">fraymus start <select id="agent"><option>claude</option><option>codex</option><option>vscode</option><option>opencode</option><option>hermes</option><option>openclaw</option></select>
<button class="ghost" onclick="copy('fraymus start '+byId('agent').value+' --model '+(state.activeModel||'&lt;active&gt;'))">copy</button>
<button class="ghost" onclick="connect()">connect</button></span></header>
<main><section><h3>Command &amp; Chat Canvas</h3>
<div class="row"><select id="skill" onchange="example()"></select><button onclick="invoke()">Run skill</button>
<button class="ghost" onclick="quick('research_rag.deep_research',{question:prompt('Research question?')||''})">Deep research</button>
<button class="ghost" onclick="quick('inference_api.chat',{messages:[{role:'user',content:prompt('Message?')||''}]})">Chat</button>
<button class="ghost" onclick="codeRun()">Run code (signed handoff)</button></div>
<textarea id="input">{}</textarea><div class="label" id="scopes"></div><h3>Output</h3><pre id="out">Approve a permission grant in the drawer, pick a skill, run it.</pre></section>
<aside><h3>Live Telemetry</h3>
<div>Active model: <b id="active">—</b></div><div>Backend: <b id="backend">—</b></div><div class="label" id="gpu"></div>
<h3 style="margin-top:12px">Sandbox permissions</h3>
<div class="row" id="perms"></div><div class="row"><button onclick="approve()">Approve grant</button><span class="label" id="grantinfo">no grant</span></div>
<h3 style="margin-top:12px">Train queue</h3><div id="queue" class="feed"></div>
<h3 style="margin-top:12px">Receipts <span id="chain" class="pill"></span></h3><div id="feed" class="feed"></div></aside></main>
<script>
const byId=(i)=>document.getElementById(i);const state={grant:null,skills:[],activeModel:null};
const SCOPES=['read','write','network','exec','browser','gpu','remote'];
byId('perms').innerHTML=SCOPES.map(s=>'<label><input type="checkbox" value="'+s+'" '+(s==='read'?'checked':'')+'> '+s+'</label>').join(' ')+' <span class="pill ok">sandbox: on</span>';
const j=(u,o)=>fetch(u,o).then(r=>r.json());const post=(u,b)=>j(u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});
const OPK='fraymus:operatorToken';async function opPost(u,b){for(let i=0;i<2;i++){const r=await fetch(u,{method:'POST',headers:{'content-type':'application/json','x-fraymus-operator-token':sessionStorage.getItem(OPK)||''},body:JSON.stringify(b)});const x=await r.json().catch(()=>({}));if(r.ok)return x;if(r.status!==401)throw new Error(x.error||('HTTP '+r.status));sessionStorage.removeItem(OPK);const t=prompt('Operator token (FRAYMUS_MIRROR_OPERATOR_TOKEN) to approve grants and handoffs:');if(!t)break;sessionStorage.setItem(OPK,t.trim())}throw new Error('operator token required')}
const show=(x)=>byId('out').textContent=typeof x==='string'?x:JSON.stringify(x,null,2);
function copy(t){navigator.clipboard&&navigator.clipboard.writeText(t)}
async function refresh(){const s=await j('/api/mirror/status');state.activeModel=s.activeModel;byId('label').textContent=s.label;byId('base').textContent=s.endpoint.openaiBase;
byId('lan').textContent='LAN: '+s.endpoint.lan;byId('tunnel').textContent='tunnel: '+s.endpoint.tunnel;byId('active').textContent=s.activeModel||'none';
const b=s.backend;byId('backend').innerHTML='<span class="'+(b.status==='CONNECTED'?'ok':'bad')+'">'+b.status+'</span> '+(b.models!==undefined?b.models+' models':(b.reason||''));byId('gpu').textContent='GPU: '+s.gpu;
byId('queue').innerHTML=(s.trainQueue||[]).slice(-6).reverse().map(q=>'<div>'+q.type+' r'+q.rank+' '+q.model+' — '+q.state+', trainer '+q.trainer+'</div>').join('')||'<div class="label">empty</div>';
const r=await j('/api/mirror/receipts?limit=15');byId('chain').textContent=r.verify.ok?'chain PASS ('+r.verify.count+')':'chain FAIL';byId('chain').className='pill '+(r.verify.ok?'ok':'bad');
byId('feed').innerHTML=r.feed.map(x=>'<div><code>'+x.hash.slice(0,12)+'</code> '+x.action+(x.meta&&x.meta.status?' · '+x.meta.status:'')+'</div>').join('')}
async function loadSkills(){state.skills=await j('/api/mirror/skills');byId('skill').innerHTML=state.skills.map(s=>'<option>'+s.id+'</option>').join('');example()}
function example(){const s=state.skills.find(x=>x.id===byId('skill').value);if(!s)return;byId('scopes').textContent='needs scopes: '+s.requiredScopes.join(', ')+' — '+s.description;
const o={};for(const k of (s.inputSchema.required||[]))o[k]='';byId('input').value=JSON.stringify(o,null,2)}
async function approve(){const scopes=[...document.querySelectorAll('#perms input:checked')].map(i=>i.value);let g;try{g=await opPost('/api/mirror/grant',{scopes})}catch(e){return show(String(e.message||e))}state.grant=g.grant;byId('grantinfo').textContent='grant '+g.grant.sessionId.slice(0,8)+': '+g.grant.scopes.join(',');refresh()}
async function quick(id,input){byId('skill').value=id;byId('input').value=JSON.stringify(input,null,2);return invoke()}
async function invoke(){let input;try{input=JSON.parse(byId('input').value||'{}')}catch(e){return show('input is not JSON')}const [ns,name]=byId('skill').value.split('.');
show('running…');const r=await post('/api/mirror/skills/'+ns+'/'+name,{grant:state.grant,input});show(r);refresh();return r}
async function codeRun(){const code=prompt('Bash to run in the sandbox?');if(!code)return;const perms={read:true,write:hasScope('write'),network:hasScope('network')};
if(!confirm('Approve and sign this handoff?\\n\\n'+code+'\\n\\npermissions '+JSON.stringify(perms)))return;let h;try{h=await opPost('/api/mirror/handoff',{lang:'bash',code,permissions:perms,approved:true,approver:'panel'})}catch(e){return show(String(e.message||e))}
quick('sandbox_exec.run',{handoff:h.handoff})}
function hasScope(s){return !!(state.grant&&state.grant.scopes.includes(s))}
async function connect(){quick('agent_bridge.connect',{agent:byId('agent').value})}
loadSkills().then(refresh);setInterval(refresh,15000);
</script></body></html>`
