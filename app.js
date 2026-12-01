const seed={profile:{name:"Bala",currency:"INR"},groups:[]};
const STORE="splitbyvoice-v2"; try{localStorage.removeItem("splitbyvoice")}catch{} // wipe data saved by older versions (demo Kochi Trip etc.)
const examples={group:"Create Kochi Trip Group, and add Karthi, Priya and Venkat to this Group",expense:"Add dinner expense of Rs. 2,000 to the Kochi Trip group. I paid the full amount, so split it equally among all 4 members."};
const fresh=()=>({...structuredClone(seed),page:"home",modal:null,selectedGroup:null,groupTab:"activity"});
let state=JSON.parse(localStorage.getItem(STORE)||"null")||fresh();
if(['recording','transcribing'].includes(state.modal?.type))state.modal=null; // no live recorder survives a reload
let homeStreamTimer=null;
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);

// ---- Wispr voice capture: mic -> 16kHz mono WAV (base64) -> /api/transcribe ----
// Captures raw PCM straight from the mic (no MediaRecorder/webm, so nothing needs decoding).
let rec=null; // {stream, ctx, source, processor, chunks, sampleRate}
async function startRecording(){
  const stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true}});
  const ctx=new (window.AudioContext||window.webkitAudioContext)();
  await ctx.resume();
  const source=ctx.createMediaStreamSource(stream);
  const processor=ctx.createScriptProcessor(4096,1,1);
  const chunks=[];
  processor.onaudioprocess=e=>chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
  const mute=ctx.createGain(); mute.gain.value=0; // keep the node running without echoing the mic to speakers
  source.connect(processor); processor.connect(mute); mute.connect(ctx.destination);
  rec={stream,ctx,source,processor,chunks,sampleRate:ctx.sampleRate};
}
// ---- Speech engine selection ----
// 'server'  : app.py is running -> record PCM and transcribe with Whisper (or Wispr) on the server.
// 'browser' : static hosting (e.g. GitHub Pages) -> the browser's built-in speech recognition (Chrome/Edge).
let speechEngine=null;
const BrowserSR=window.SpeechRecognition||window.webkitSpeechRecognition;
async function detectSpeechEngine(){
  if(speechEngine)return speechEngine;
  try{const r=await fetch('/api/health',{cache:'no-store'});const h=r.ok?await r.json():null;if(h?.ok&&h.stt!==false)return speechEngine='server'}catch{} // stt:false = server has no speech engine (no Whisper / no key)
  return speechEngine=BrowserSR?'browser':'none';
}
let recognizer=null; // browser SpeechRecognition session
function startBrowserRecognition(){
  const r=new BrowserSR();
  r.lang='en-IN'; r.continuous=true; r.interimResults=true; r.maxAlternatives=1;
  Object.assign(r,{finalText:'',interimText:'',error:null,ended:false});
  r.onresult=e=>{let fin='',int='';for(const res of e.results){if(res.isFinal)fin+=res[0].transcript+' ';else int+=res[0].transcript}r.finalText=fin;r.interimText=int};
  r.onerror=e=>{r.error=e.error};
  r.onend=()=>{r.ended=true;r.resolveEnd?.()};
  recognizer=r; r.start();
}
function stopBrowserRecognition(){
  const r=recognizer; recognizer=null;
  if(!r)return Promise.reject(new Error('Recorder is not running'));
  return new Promise(resolve=>{
    const done=()=>resolve(r);
    if(r.ended)return done();
    r.resolveEnd=done; try{r.stop()}catch{done()}
    setTimeout(done,4000); // never hang if the browser doesn't fire "end"
  }).then(r=>{
    const text=(r.finalText+' '+r.interimText).replace(/\s+/g,' ').trim();
    if(!text&&r.error&&r.error!=='no-speech'&&r.error!=='aborted')throw new Error(r.error==='not-allowed'||r.error==='service-not-allowed'?'Microphone access was blocked. Allow the mic in your browser and try again.':`Speech recognition error: ${r.error}`);
    return text;
  });
}
function discardRecording(){
  if(recognizer){const r=recognizer;recognizer=null;r.onend=null;try{r.abort()}catch{}}
  if(!rec)return;
  const r=rec; rec=null;
  r.processor.onaudioprocess=null;
  try{r.source.disconnect(); r.processor.disconnect()}catch{}
  r.stream.getTracks().forEach(t=>t.stop());
  r.ctx.close().catch(()=>{});
}
async function stopRecording(){
  if(!rec)throw new Error('Recorder is not running');
  const {chunks,sampleRate}=rec;
  discardRecording();
  const length=chunks.reduce((n,c)=>n+c.length,0);
  const samples=new Float32Array(length); let offset=0;
  for(const c of chunks){samples.set(c,offset); offset+=c.length}
  return {samples,sampleRate};
}
async function pcmToWav16kBase64({samples,sampleRate}){
  const rate=16000, frames=Math.max(1,Math.ceil(samples.length*rate/sampleRate));
  const off=new OfflineAudioContext(1,frames,rate);
  const input=off.createBuffer(1,samples.length,sampleRate); input.copyToChannel(samples,0);
  const src=off.createBufferSource(); src.buffer=input; src.connect(off.destination); src.start();
  const pcm=(await off.startRendering()).getChannelData(0);
  const view=new DataView(new ArrayBuffer(44+pcm.length*2));
  const str=(o,s)=>{for(let i=0;i<s.length;i++)view.setUint8(o+i,s.charCodeAt(i))};
  str(0,'RIFF'); view.setUint32(4,36+pcm.length*2,true); str(8,'WAVE'); str(12,'fmt ');
  view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,1,true);
  view.setUint32(24,rate,true); view.setUint32(28,rate*2,true); view.setUint16(32,2,true); view.setUint16(34,16,true);
  str(36,'data'); view.setUint32(40,pcm.length*2,true);
  for(let i=0;i<pcm.length;i++){const s=Math.max(-1,Math.min(1,pcm[i])); view.setInt16(44+i*2,s<0?s*0x8000:s*0x7fff,true)}
  const bytes=new Uint8Array(view.buffer); let bin='';
  for(let i=0;i<bytes.length;i+=0x8000)bin+=String.fromCharCode.apply(null,bytes.subarray(i,i+0x8000));
  return btoa(bin);
}
async function transcribe(recording){
  const audio=await pcmToWav16kBase64(recording);
  const res=await fetch('/api/transcribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({audio})});
  const data=await res.json().catch(()=>({}));
  if(!res.ok)throw new Error(data.error||`Transcription failed (${res.status})`);
  return data;
}
async function beginHomeRecording(){
  setState({modal:{type:'recording',kind:'home'}});
  try{
    const engine=await detectSpeechEngine();
    if(engine==='server')await startRecording();
    else if(engine==='browser')startBrowserRecognition();
    else throw new Error('this browser has no speech recognition. Please open the app in Chrome or Edge.');
  }
  catch(err){discardRecording(); setState({modal:{type:'home-error',message:err.name==='NotAllowedError'?'Microphone access was blocked. Allow the mic in your browser and try again.':`Could not start the microphone: ${err.message}`}})}
}
async function finishHomeRecording(){
  setState({modal:{type:'transcribing'}});
  try{
    let result;
    if(speechEngine==='browser'){
      result={text:await stopBrowserRecognition(),detected_language:'en-IN'};
      if(!result.text)throw new Error('No speech was recognised. Tap the mic, speak clearly, then tap Stop.');
    }else{
      const recording=await stopRecording();
      if(recording.samples.length<recording.sampleRate*0.3)throw new Error('Recording was too short. Tap the mic, speak, then tap Stop.');
      result=await transcribe(recording);
    }
    if(state.modal?.type!=='transcribing')return; // user navigated away
    const transcript=(result.text||'').trim();
    const draft=window.SplitByVoiceParser?.parseCreateGroup(transcript);
    if(draft)return setState({modal:{type:'home-group-review',transcript,groupName:draft.groupName,people:['You',...draft.people].join(', ')}});
    const exp=window.SplitByVoiceParser?.parseAddExpense(transcript,state.groups);
    if(exp)return setState({page:'groups',justAdded:null,modal:{type:'groups-expense-review',transcript,description:exp.description,groupName:exp.groupName,paidBy:exp.paidBy,date:exp.date,category:exp.category,amount:exp.amount!=null?`₹${exp.amount.toFixed(2)}`:''}});
    setState({modal:{type:'home-transcript',transcript,language:result.detected_language}});
  }catch(err){if(state.modal?.type==='transcribing')setState({modal:{type:'home-error',message:err.message}})}
}
const save=()=>localStorage.setItem(STORE,JSON.stringify(state)); const money=n=>`₹${Number(n).toLocaleString("en-IN",{minimumFractionDigits:2})}`; const group=()=>state.groups.find(g=>g.id===state.selectedGroup)||state.groups[0]; const setState=p=>{state={...state,...p};save();render();};
function nav(active){return `<nav class="bottom-nav">${[["home","⌂","Home"],["groups","▦","Groups"],["friends","♧","Friends"],["profile","◉","Profile"]].map(([id,icon,label])=>`<button class="nav-item ${active===id?'active':''}" data-nav="${id}">${icon} ${label}</button>`).join("")}</nav>`}
function shell(content,active){return `<div class="shell"><header class="topbar"><div class="brand"><span class="brand-mark">◒</span> SplitByVoice</div><div class="profile-chip"><span>${state.profile.name}</span><span class="avatar">${state.profile.name[0]}</span></div></header><main class="content">${content}</main>${nav(active)}</div>`}
function groupCard(g){const total=g.expenses.reduce((a,e)=>a+e.amount,0),share=total/g.members.length;return `<button class="card group-card" data-group="${g.id}"><div class="group-icon">⌁</div><h3>${g.name}</h3><p class="group-meta">${g.members.length} people · ${g.expenses.length} expense${g.expenses.length===1?'':'s'}</p><div class="group-balance"><span>You owe</span><span class="${share?'owe':'owed'}">${money(share)}</span></div></button>`}
function pptNav(active='home'){return `<nav class="ppt-nav">${[["home","Home"],["groups","Groups"],["friends","Friends"],["profile","Profile"]].map(([id,label])=>`<button class="ppt-nav-button ${active===id?'active':''}" data-nav="${id}" ${active===id?'aria-current="page"':''}>${label}</button>`).join("")}</nav>`}
// Your net position in a group: > 0 you owe, < 0 you are owed.
function myBalance(g){let net=0;for(const e of g.expenses){const share=e.amount/g.members.length;net+=e.paidBy==='You'?-(e.amount-share):share}return Math.round(net*100)/100}
function pptGroupCard(g){const net=myBalance(g);return `<button class="ppt-group-card ${state.justAdded===g.id?'is-new':''}" data-group="${g.id}">
  <div><strong>Group Name :</strong> ${esc(g.name)}</div>
  <div><strong>Members:</strong> ${g.members.length} ${g.members.length===1?'Person':'People'}</div>
  <div>${net<0?`You are owed <span class="ppt-amount-good">${money(-net)}</span>`:`You Owe <span class="${net>0?'ppt-amount-bad':'ppt-amount-good'}">${money(net)}</span>`}</div>
</button>`}
function homePreview(){const m=state.modal;
  if(m?.type==='transcribing')return `<div class="ppt-stream-preview" aria-live="polite"><div class="stream-line stream-title">Transcribing your voice…</div><div class="stream-line stream-instruction home-status">Hold on while we turn your voice into text.</div></div>`;
  if(m?.type==='home-transcript')return `<div class="ppt-stream-preview" aria-live="polite"><div class="stream-line stream-title">You said${m.language?` <span class="home-lang">${esc(m.language)}</span>`:''}</div><div class="stream-line stream-quote home-transcript">${m.transcript?`“${esc(m.transcript)}”`:'<em>No speech detected. Tap the mic and try again.</em>'}</div></div>`;
  if(m?.type==='home-error')return `<div class="ppt-stream-preview" aria-live="assertive"><div class="stream-line stream-title home-error">Couldn't transcribe</div><div class="stream-line stream-instruction">${esc(m.message)}</div></div>`;
  return `<div class="ppt-stream-preview" aria-live="polite"><div class="stream-line stream-title"></div><div class="stream-line stream-instruction"></div><div class="stream-line stream-quote"></div></div>`;
}
// "Create group + add people" confirmation, shown inside the home card after a matching voice command.
function homeGroupReview(){const m=state.modal;return `<form class="ppt-review-panel" data-home-group-form novalidate>
  <div class="ppt-review-label">Voice Transcribe</div>
  <div class="ppt-review-transcript" aria-live="polite">${esc(m.transcript)}</div>
  <label class="ppt-review-label" for="home-group-name">Group Name</label>
  <input class="ppt-review-input" id="home-group-name" value="${esc(m.groupName||'')}" placeholder="e.g. Kochi Trip" autocomplete="off"/>
  <label class="ppt-review-label" for="home-group-people">People Name</label>
  <input class="ppt-review-input" id="home-group-people" value="${esc(m.people||'You')}" placeholder="You, Karthi, Priya" autocomplete="off"/>
  ${m.error?`<div class="ppt-review-error" role="alert">${esc(m.error)}</div>`:''}
  <div class="ppt-review-actions"><button type="submit" class="ppt-confirm">Confirm</button><button type="button" class="ppt-review-cancel" data-home-review-cancel>Cancel</button></div>
</form>`}
function confirmHomeGroup(){
  const m=state.modal, name=(m.groupName||'').trim().replace(/\s+/g,' ');
  const seen=new Set(), members=['You'];
  for(const p of (m.people||'').split(/\s*(?:,|\band\b|&)\s*/i).map(s=>s.trim()).filter(Boolean)){
    const key=p.toLowerCase(); if(key==='you'||key==='me'||seen.has(key))continue; seen.add(key); members.push(p);
  }
  const fail=error=>setState({modal:{...m,error}});
  if(!name)return fail('Please enter a group name.');
  if(state.groups.some(g=>g.name.toLowerCase()===name.toLowerCase()))return fail(`A group named “${name}” already exists.`);
  if(members.length<2)return fail('Add at least one person besides you.');
  const g={id:Date.now().toString(),name,members,expenses:[]};
  setState({groups:[...state.groups,g],selectedGroup:g.id,justAdded:g.id,page:'groups',groupTab:'activity',modal:null});
}
function home(){const recording=state.modal?.type==='recording',busy=state.modal?.type==='transcribing',reviewing=state.modal?.type==='home-group-review';return `<div class="ppt-home-shell"><main class="ppt-home-stage"><section class="ppt-home-card"><img class="ppt-logo" src="ppt_assets/image1.png" alt="SplitByVoice logo"/>${reviewing?homeGroupReview():recording?`<div class="ppt-recording-state"><img class="ppt-wave-gif" src="ppt_assets/image8.gif" alt="Listening waveform"/><div class="ppt-recording-actions"><button class="ppt-record-control ppt-cancel-control" data-cancel aria-label="Cancel recording"><img src="ppt_assets/image7.png" alt=""/><span>Cancel</span></button><button class="ppt-record-control ppt-stop-control" data-stop aria-label="Stop recording"><img src="ppt_assets/image9.png" alt=""/><span>Stop</span></button></div></div>`:`${homePreview()}<div class="ppt-voice-action"><button class="ppt-mic" data-record="home" aria-label="Tap to Speak" ${busy?'disabled':''}><img src="ppt_assets/image2.png" alt="Wispr microphone"/></button><div class="ppt-mic-label">${busy?'Transcribing…':state.modal?.type==='home-transcript'?'Tap to Speak again':'Tap to Speak'}</div></div>`}</section>${pptNav('home')}</main></div>`}
// ---- Add-expense confirmation (Groups screen), filled from a voice command on Home ----
const findGroupByName=name=>{const n=String(name||'').trim().toLowerCase();if(!n)return null;return state.groups.find(g=>g.name.toLowerCase()===n)||(c=>c.length===1?c[0]:null)(state.groups.filter(g=>g.name.toLowerCase().startsWith(n)||g.name.toLowerCase().includes(n)))};
const parseAmountInput=v=>{const n=Number(String(v||'').replace(/[^\d.]/g,''));return isFinite(n)&&n>0?Math.round(n*100)/100:0};
const matchMember=(g,name)=>{const n=String(name||'').trim().toLowerCase();if(['you','me','i','myself'].includes(n))return'You';return g.members.find(m=>m.toLowerCase()===n)||g.members.find(m=>m.toLowerCase().split(' ')[0]===n.split(' ')[0])||null};
function expenseSplitText(m){const g=findGroupByName(m.groupName),amt=parseAmountInput(m.amount);return g&&amt?`Equally - ${money(amt/g.members.length)} each`:'Equally'}
function groupsExpenseReview(){const m=state.modal,g=findGroupByName(m.groupName);
  const field=(id,label,value,extra='')=>`<label class="ppt-review-label" for="${id}">${label}</label><input class="ppt-review-input" id="${id}" value="${esc(value??'')}" autocomplete="off" ${extra}/>`;
  return `<form class="ppt-review-panel ppt-expense-panel" data-expense-form novalidate>
  ${m.transcript?`<div class="ppt-review-label">Voice Transcribe</div><div class="ppt-review-transcript" aria-live="polite">${esc(m.transcript)}</div>`:''}
  ${field('exp-description','Expense Description',m.description,'placeholder="e.g. Dinner"')}
  ${field('exp-group','Group Name',m.groupName,'list="exp-group-options" placeholder="e.g. Kochi Trip"')}
  <datalist id="exp-group-options">${state.groups.map(x=>`<option value="${esc(x.name)}"></option>`).join('')}</datalist>
  ${field('exp-paid-by','Paid By',m.paidBy,'list="exp-member-options" placeholder="You"')}
  <datalist id="exp-member-options">${(g?g.members:['You']).map(x=>`<option value="${esc(x)}"></option>`).join('')}</datalist>
  ${field('exp-split','Split',expenseSplitText(m),'readonly tabindex="-1"')}
  ${field('exp-date','Date',m.date,'placeholder="Today"')}
  ${field('exp-category','Category',m.category,'list="exp-category-options" placeholder="Food"')}
  <datalist id="exp-category-options">${['Food','Travel','Stay','Groceries','Entertainment','Shopping','Bills','General'].map(c=>`<option value="${c}"></option>`).join('')}</datalist>
  ${field('exp-amount','Total Amount',m.amount,'inputmode="decimal" placeholder="₹0.00"')}
  ${m.error?`<div class="ppt-review-error" role="alert">${esc(m.error)}</div>`:''}
</form>
<div class="ppt-expense-actions"><button type="button" class="ppt-confirm" data-expense-confirm>Confirm</button><button type="button" class="ppt-review-cancel" data-expense-cancel>Cancel</button></div>`}
function confirmExpense(){
  const m=state.modal,fail=error=>setState({modal:{...m,error}});
  const description=(m.description||'').trim(),amount=parseAmountInput(m.amount),g=findGroupByName(m.groupName);
  if(!description)return fail('Please enter an expense description.');
  if(!state.groups.length)return fail('Create a group first: say “Create Goa Trip group and add Karthi and Priya”.');
  if(!g)return fail(`No group named “${(m.groupName||'').trim()}”. Choose one of: ${state.groups.map(x=>x.name).join(', ')}.`);
  if(!amount)return fail('Please enter the total amount.');
  const paidBy=matchMember(g,m.paidBy||'You');
  if(!paidBy)return fail(`${m.paidBy} is not a member of ${g.name} (${g.members.join(', ')}).`);
  const expense={description,amount,paidBy,category:(m.category||'').trim()||'General',date:SplitByVoiceParser.resolveDate(m.date||'Today'),split:'equal',transcript:m.transcript};
  setState({groups:state.groups.map(x=>x.id===g.id?{...x,expenses:[...x.expenses,expense]}:x),selectedGroup:g.id,justAdded:null,page:'detail',groupTab:'activity',modal:null});
}
function groups(){const list=[...state.groups].reverse(); // newest first
  if(state.modal?.type==='groups-expense-review')return `<div class="ppt-home-shell"><main class="ppt-home-stage"><section class="ppt-home-card ppt-card-tall"><img class="ppt-logo" src="ppt_assets/image1.png" alt="SplitByVoice logo"/>${groupsExpenseReview()}</section>${pptNav('groups')}</main></div>`;
  return `<div class="ppt-home-shell"><main class="ppt-home-stage"><section class="ppt-home-card"><img class="ppt-logo" src="ppt_assets/image1.png" alt="SplitByVoice logo"/>
  <div class="ppt-group-list">${list.length?list.map(pptGroupCard).join(""):`<div class="ppt-group-empty"><strong>No groups yet.</strong><br/>Tap <em>Add Group &amp; People</em> and say “Create Goa Trip group and add Karthi and Priya”.</div>`}</div>
  <button class="ppt-add-group" data-add-group><img src="ppt_assets/image11.png" alt=""/><span>Add Group &amp; People</span></button>
  </section>${pptNav('groups')}</main></div>`}
// ---- Friends (slide design): overall position + what each friend owes you, across all groups ----
function friends(){
  const totals=new Map(); // lower-cased name -> {name, net}; net > 0 they owe you
  for(const g of state.groups)for(const m of g.members){if(m==='You')continue;const k=m.toLowerCase(),t=totals.get(k)||{name:m,net:0};t.net+=balanceWith(g,m);totals.set(k,t)}
  const list=[...totals.values()].map(t=>({...t,net:Math.round(t.net*100)/100})),overall=Math.round(list.reduce((a,t)=>a+t.net,0)*100)/100;
  const head=overall>0?`Overall, you are owed <span class="ppt-amount-good">${money(overall)}</span>`:overall<0?`Overall, you owe <span class="ppt-amount-bad">${money(-overall)}</span>`:`Overall, you are settled up`;
  const row=t=>`<div class="ppt-friend-row"><span>${esc(t.name)}</span><span class="${t.net<0?'ppt-amount-bad':'ppt-amount-good'}">${t.net>0?`owes you ${money(t.net)}`:t.net<0?`you owe ${money(-t.net)}`:'settled up'}</span></div>`;
  const body=list.length?`<div class="ppt-friend-total">${head}</div>${list.map(row).join('')}`:`<div class="ppt-group-empty"><strong>No friends yet.</strong><br/>Friends appear here once you create a group and add people to it.</div>`;
  return `<div class="ppt-home-shell"><main class="ppt-home-stage"><section class="ppt-home-card"><img class="ppt-logo" src="ppt_assets/image1.png" alt="SplitByVoice logo"/><div class="ppt-friends">${body}</div></section>${pptNav('friends')}</main></div>`}
// ---- Profile (slide design) ----
function profile(){return `<div class="ppt-home-shell"><main class="ppt-home-stage"><section class="ppt-home-card"><img class="ppt-logo" src="ppt_assets/image1.png" alt="SplitByVoice logo"/><div class="ppt-profile">
  <div class="ppt-profile-row"><label for="profile-name"><strong>Profile Name:</strong></label> <input id="profile-name" class="ppt-profile-name" value="${esc(state.profile.name)}" size="${Math.max(4,state.profile.name.length+1)}" autocomplete="off" title="Edit your profile name"/></div>
  <div class="ppt-profile-row"><strong>Everyday Currency :</strong> ${esc(state.profile.currency)}</div>
  <div class="ppt-profile-row ppt-profile-help">Help &amp; Support</div>
  <ul class="ppt-profile-links"><li><a href="user-guide.html" target="_blank" rel="noopener">SplitByVoice User Guide</a></li><li><a href="mailto:balasubramanian.sivabalan@gmail.com?subject=SplitByVoice%20Support">Contact SplitByVoice Support</a></li><li><a href="https://www.youtube.com/watch?v=BJSGOaKkfCM" target="_blank" rel="noopener" title="Watch the demo and leave your feedback in the comments">Rate SplitByVoice</a></li></ul>
  <div class="ppt-profile-row"><strong>SplitByVoice Version</strong> <span class="ppt-profile-version">1.0.0</span></div>
  <button class="ppt-profile-logout" data-logout>Log Out</button>
</div></section>${pptNav('profile')}</main></div>`}
// ---- Group detail (slide design): summary box + Activity / Balance tabs + Add Expense ----
const shortDate=d=>{const m=String(d||'').match(/^(\d{1,2})\s+([A-Za-z]{3})/);return m?`${m[2][0].toUpperCase()+m[2].slice(1,3).toLowerCase()} ${m[1].padStart(2,'0')}`:esc(d||'')};
// Pairwise position between you and one member (equal splits): > 0 they owe you, < 0 you owe them.
function balanceWith(g,member){let net=0;for(const e of g.expenses){const share=e.amount/g.members.length;if(e.paidBy==='You')net+=share;else if(e.paidBy===member)net-=share}return Math.round(net*100)/100}
function groupActivityRow(e,g){const share=e.amount/g.members.length,mine=e.paidBy==='You',amt=mine?e.amount-share:share;
  return `<div class="ppt-activity-row"><div class="ppt-activity-date">${shortDate(e.date)}</div><div class="ppt-activity-main"><div class="ppt-activity-title">${esc(e.description)}</div><div class="ppt-activity-sub">${mine?'You':esc(e.paidBy)} paid ${money(e.amount)}</div></div><div class="ppt-activity-amount"><div class="${mine?'ppt-amount-good':'ppt-amount-bad'}">₹ ${Number(amt).toLocaleString('en-IN',{minimumFractionDigits:2})}</div><div class="ppt-activity-sub">${mine?'You lent':'You borrowed'}</div></div></div>`}
function groupBalanceRow(g,m){const b=balanceWith(g,m);
  return `<div class="ppt-activity-row ppt-balance-row"><div class="ppt-activity-main"><div class="ppt-activity-title">${esc(m)}</div><div class="ppt-activity-sub">${b>0?'owes you':b<0?'you owe':'settled up'}</div></div><div class="ppt-activity-amount"><div class="${b<0?'ppt-amount-bad':'ppt-amount-good'}">${money(Math.abs(b))}</div></div></div>`}
function detail(){const g=group();if(!g){state.page='groups';return groups()}
  const net=myBalance(g),tab=state.groupTab==='balance'?'balance':'activity',others=g.members.filter(m=>m!=='You');
  const body=tab==='activity'
    ?(g.expenses.length?[...g.expenses].reverse().map(e=>groupActivityRow(e,g)).join(''):`<div class="ppt-group-empty"><strong>No expenses yet.</strong><br/>Tap <em>Add Expense</em> and say “Add dinner expense of Rs. 2,000 to the ${esc(g.name)} group”.</div>`)
    :others.map(m=>groupBalanceRow(g,m)).join('');
  return `<div class="ppt-home-shell"><main class="ppt-home-stage"><section class="ppt-home-card"><img class="ppt-logo" src="ppt_assets/image1.png" alt="SplitByVoice logo"/>
  <div class="ppt-detail">
    <div class="ppt-detail-summary">
      <div class="ppt-detail-name">${esc(g.name)}</div>
      <div><strong>Members:</strong> ${g.members.length} ${g.members.length===1?'Person':'People'}</div>
      <div>${net<0?`You are owed <span class="ppt-amount-good">${money(-net)}</span>`:`You Owe <span class="${net>0?'ppt-amount-bad':'ppt-amount-good'}">${money(net)}</span>`}</div>
      <button class="ppt-settle" data-group-tab="balance" aria-label="Settle up"><img src="ppt_assets/image12.png" alt=""/></button>
    </div>
    <div class="ppt-detail-tabs" role="tablist">${[['activity','Activity'],['balance','Balance']].map(([id,label])=>`<button class="ppt-detail-tab ${tab===id?'active':''}" role="tab" aria-selected="${tab===id}" data-group-tab="${id}">${label}</button>`).join('')}</div>
    <div class="ppt-detail-list">${body}</div>
  </div>
  <button class="ppt-add-group" data-add-expense><img src="ppt_assets/image11.png" alt=""/><span>Add Expense</span></button>
  </section>${pptNav('groups')}</main></div>`}
function modal(){if(!state.modal||['recording','transcribing','home-transcript','home-error','home-group-review','groups-expense-review'].includes(state.modal.type))return"";const isGroup=state.modal.type==='group-review';return`<div class="modal-backdrop"><div class="modal"><div class="modal-top"><div><div class="eyebrow">Review before saving</div><h2>${isGroup?'Create group':'Add expense'}</h2></div><button class="close" data-cancel>×</button></div><p style="color:var(--muted)">Original transcript</p><div class="stream-box">“${state.modal.transcript}”</div>${isGroup?`<div class="field"><label>Group Name</label><input id="review-group" value="Kochi Trip" /></div><div class="field"><label>People Name</label><input id="review-members" value="You, Karthi, Priya, Venkat" /></div>`:`<div class="review-row"><span>Expense Description</span><span>Dinner</span></div><div class="review-row"><span>Group Name</span><span>Kochi Trip</span></div><div class="review-row"><span>Paid By</span><span>You</span></div><div class="review-row"><span>Split</span><span>Equally · ₹500.00 each</span></div><div class="review-row"><span>Date · Category</span><span>Today · Food</span></div><div class="review-row"><span>Total Amount</span><span>${money(2000)}</span></div>`}<div class="actions" style="margin-top:22px"><button class="secondary" data-cancel>Back</button><button class="primary" data-confirm>Confirm</button></div></div></div>`}
function startHomeStream(){
  if(homeStreamTimer) window.clearTimeout(homeStreamTimer);
  const preview=document.querySelector('.ppt-stream-preview');
  if(!preview) return;
  const samples=[
    {title:'To create a group and add people',instruction:'Tap the Wispr Mic Button and Speak,',quote:`“${examples.group}”`},
    {title:'To Add an Expense to the Group',instruction:'Tap the Wispr Mic Button and Speak,',quote:`“${examples.expense}”`}
  ];
  let sampleIndex=0;
  const typeLine=(element,text,done)=>{let index=0; element.textContent=''; const step=()=>{element.textContent=text.slice(0,index++); if(index<=text.length){homeStreamTimer=window.setTimeout(step,24)}else{done()}}; step()};
  const showSample=()=>{if(!document.querySelector('.ppt-stream-preview')||state.page!=='home'||state.modal){return} const sample=samples[sampleIndex]; const title=preview.querySelector('.stream-title'), instruction=preview.querySelector('.stream-instruction'), quote=preview.querySelector('.stream-quote'); title.textContent=''; instruction.textContent=''; quote.textContent=''; typeLine(title,sample.title,()=>typeLine(instruction,sample.instruction,()=>typeLine(quote,sample.quote,()=>{homeStreamTimer=window.setTimeout(()=>{sampleIndex=(sampleIndex+1)%samples.length; showSample()},2200)})))};
  showSample();
}
function render(){if(homeStreamTimer){window.clearTimeout(homeStreamTimer);homeStreamTimer=null}let page=state.page==='home'?home():state.page==='groups'?groups():state.page==='friends'?friends():state.page==='profile'?profile():detail();document.getElementById('app').innerHTML=page+modal();if(state.page==='home'&&!state.modal)startHomeStream()}
document.addEventListener('click',e=>{const el=e.target.closest('button');if(!el)return;if(el.dataset.nav){discardRecording();return setState({page:el.dataset.nav,modal:null,justAdded:null})}if('addGroup' in el.dataset||'addExpense' in el.dataset){state.page='home';state.justAdded=null;return beginHomeRecording()}if(el.dataset.record==='home')return beginHomeRecording();if('cancel' in el.dataset&&state.modal?.kind==='home'){discardRecording();return setState({modal:null})}if('stop' in el.dataset&&state.modal?.kind==='home')return finishHomeRecording();if(el.dataset.group)return setState({page:'detail',selectedGroup:el.dataset.group,groupTab:'activity',justAdded:null});if(el.dataset.groupTab)return setState({groupTab:el.dataset.groupTab});if(el.dataset.record)return setState({modal:{type:'recording',kind:el.dataset.record==='home'?'expense':el.dataset.record}});if(el.dataset.demo)return setState({modal:{type:'recording',kind:el.dataset.demo}});if('cancel' in el.dataset)return setState({modal:null});if('stop' in el.dataset)return setState({modal:{type:state.modal.kind==='group'?'group-review':'expense-review',transcript:state.modal.kind==='group'?examples.group:examples.expense}});if('confirm' in el.dataset){if(state.modal.type==='group-review'){const name=document.getElementById('review-group').value.trim()||'New Group';const people=document.getElementById('review-members').value.split(/,|\band\b/i).map(s=>s.trim()).filter(Boolean);const members=['You',...people.filter(m=>m.toLowerCase()!=='you')];state.groups=[...state.groups,{id:Date.now().toString(),name,members,expenses:[]}];state.selectedGroup=state.groups.at(-1).id;return setState({page:'groups',modal:null})}const g=group();g.expenses=[...g.expenses,{description:'Dinner',amount:2000,paidBy:'You',category:'Food',date:'Today'}];return setState({page:'detail',modal:null,groupTab:'activity'})}if('logout' in el.dataset){if(!confirm('Log out? This clears all your groups and expenses on this device.'))return;localStorage.removeItem(STORE);state=fresh();save();render()}});
document.addEventListener('click',e=>{if(e.target.closest('[data-home-review-cancel]'))setState({modal:null})});
document.addEventListener('input',e=>{if(state.modal?.type!=='home-group-review')return;if(e.target.id==='home-group-name')state.modal.groupName=e.target.value;else if(e.target.id==='home-group-people')state.modal.people=e.target.value;else return;save()});
document.addEventListener('submit',e=>{if(!e.target.matches('[data-home-group-form]'))return;e.preventDefault();confirmHomeGroup()});
// Expense review: keep edits in state, recompute "Split" live, confirm/cancel.
const EXPENSE_FIELDS={'exp-description':'description','exp-group':'groupName','exp-paid-by':'paidBy','exp-date':'date','exp-category':'category','exp-amount':'amount'};
document.addEventListener('input',e=>{if(state.modal?.type!=='groups-expense-review'||!(e.target.id in EXPENSE_FIELDS))return;state.modal[EXPENSE_FIELDS[e.target.id]]=e.target.value;save();const split=document.getElementById('exp-split');if(split)split.value=expenseSplitText(state.modal)});
document.addEventListener('click',e=>{if(state.modal?.type!=='groups-expense-review')return;if(e.target.closest('[data-expense-confirm]')){e.preventDefault();confirmExpense()}else if(e.target.closest('[data-expense-cancel]'))setState({modal:null})});
document.addEventListener('submit',e=>{if(!e.target.matches('[data-expense-form]'))return;e.preventDefault();confirmExpense()});
document.addEventListener('change',e=>{if(e.target.id==='profile-name'){state.profile.name=e.target.value||'Bala';save();render()}}); render();
