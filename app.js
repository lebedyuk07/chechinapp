/* Daily Check-in. Roles: 'patient' (the person checking in) and 'supporter' (zero or more).
   People:
     supabase      : one person per journal member (key = their user id), each with their own name and message.
     local / claude: the person checking in plus at most one supporter (key = role), names in settings/main. */
{
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad=n=>String(n).padStart(2,'0');
const ymd=d=>d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());
const today=ymd(new Date());
const parse=s=>{const[a,b,c]=s.split('-').map(Number);return new Date(a,b-1,c)};
const dayDiff=(a,b)=>Math.round((parse(b)-parse(a))/864e5);
const fmt=s=>parse(s).toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric'});
const clean=s=>String(s??'').replace(/\s+/g,' ').trim().slice(0,40);
const poss=n=>n+(/s$/i.test(n)?"'":"'s");
const MAX_SUPPORTERS=5;

/* ---------- people ---------- */
const PT='patient',SP='supporter';
const normRole=r=>r==='supporter'||r==='him'?SP:r==='patient'||r==='her'?PT:null;
let db=null,user=null,uid=null,role=null,entries=[],canWrite=true,backend='none',loaded=false;
let settings={meds:[],names:{patient:'',supporter:''},message:''};
let members=[];   // supabase only: [{uid, role, name, message, joined}]
const multi=()=>backend==='supabase';
function people(){
 if(multi())return members.map(m=>({key:m.uid,role:normRole(m.role)||SP,name:m.name||(m.role==='patient'?settings.names.patient:'Supporter'),message:m.message||''}))
  .sort((a,b)=>(a.role===PT?-1:0)-(b.role===PT?-1:0));
 const out=[{key:PT,role:PT,name:settings.names.patient,message:settings.names.supporter?'':settings.message}];
 if(settings.names.supporter)out.push({key:SP,role:SP,name:settings.names.supporter,message:settings.message});
 return out}
const supporters=()=>people().filter(p=>p.role===SP);
const myKey=()=>multi()?uid:role;
const me=()=>people().find(p=>p.key===myKey());
const patientKey=()=>people().find(p=>p.role===PT)?.key??PT;
const keyOf=e=>multi()?(normRole(e.role)===PT?patientKey():e.uid):(normRole(e.role)||PT);
const P=()=>settings.names.patient||'You';
const hasSup=()=>supporters().length>0||entries.some(e=>normRole(e.role)===SP);
const joinNames=ns=>ns.length<=1?(ns[0]||''):ns.length===2?ns.join(' and '):'your supporters';
const supLabel=()=>joinNames(supporters().map(s=>s.name))||'your supporter';
const cap=s=>s.charAt(0).toUpperCase()+s.slice(1);
const COLORS=[['var(--sp)','var(--spbg)'],['var(--s2)','var(--s2bg)'],['var(--s3)','var(--s3bg)'],['var(--s4)','var(--s4bg)'],['var(--s5)','var(--s5bg)']];
function colorOf(key){if(key===patientKey())return['var(--pt)','var(--ptbg)'];
 const i=supporters().findIndex(s=>s.key===key);return i>=0?COLORS[i%COLORS.length]:['var(--soft)','var(--panel)']}
const nameOfKey=key=>people().find(p=>p.key===key)?.name||'Former supporter';
const tint=key=>{const[c,b]=colorOf(key);return `--c:${c};--cb:${b}`};

const SL=()=>({
 patient:[['mood','How was your mood?','Very low','Really good'],['energy','Energy','Drained','Full of energy'],['anxiety','Worry and anxiety','Calm',"Couldn't stop worrying"],
  ['focus','Focus and getting things done','Scattered','Locked in'],['anger','Anger and frustration','Calm','Lost my temper'],['sound','Trigger sounds today',"Didn't bother me","Couldn't cope"]],
 supporter:[['mood',`How did ${poss(P())} mood seem to you?`,'Very low','Really good'],['energy',`${poss(P())} energy, as you saw it`,'Drained','Full of energy'],['anxiety',`How anxious or worried did ${P()} seem?`,'Calm','Very anxious'],
  ['focus',`How focused did ${P()} seem?`,'Scattered','Locked in'],['anger',`How short was ${poss(P())} fuse?`,'Calm','Very short'],['sound',`Did sounds set ${P()} off?`,'Not at all','A lot']]});
const GROUPS=[
 ['How I felt',["Couldn't enjoy things",'Hopeless or worthless','Cried a lot','Pulled away from people','Slept way too much','Panic or racing heart',"Couldn't stop overthinking","Couldn't start or finish tasks",'Forgot or lost things','Impulsive decision','Angry outburst','Regretted how I reacted','A sound set me off','Avoided places due to noise']],
 ['Possible side effects',['Nausea or stomach','Headache','Dizzy','Dry mouth','Less appetite or skipped meals','Trouble sleeping','Very sleepy in the day','Jittery or heart pounding','Sweating more','Emotionally numb','Restless or agitated','Crash when meds wore off','Lower sex drive']],
 ['Tell the doctor soon',['Dark thoughts got worse','Unusually high or wired, barely needed sleep','Much more angry or aggressive than usual','Rash','Chest pain or fainting']]];
const CHANGES=GROUPS.flatMap(g=>g[1]),SIDE=new Set(GROUPS[1][1]),URG=new Set(GROUPS[2][1]);
const DARK='Dark thoughts got worse';
const APP=['Less','Usual','More'],MEDS=['Taken','Missed','Not started'];

const VIS=()=>[
 ['all',`${cap(supLabel())} can see everything`,'They see your ratings and your words.','M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z|M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z'],
 ['nonotes','Hide my words','They see ratings, meds and checkboxes, not what you wrote.','M4 6h16M4 11h10M4 16h6|M16 15l5 5m0-5-5 5'],
 ['private','Only me','They only see "Private note" for this day. It still goes in your doctor summary.','M6 11h12v9H6z|M8.5 11V8a3.5 3.5 0 0 1 7 0v3']];
const VISKEYS=['all','nonotes','private'];
const LOCK='M6 11h12v9H6z|M8.5 11V8a3.5 3.5 0 0 1 7 0v3';
const ico=d=>'<svg viewBox="0 0 24 24">'+d.split('|').map(p=>'<path d="'+p+'"/>').join('')+'</svg>';
const lastVis=()=>{try{const v=localStorage.getItem('ck-vis');return VISKEYS.includes(v)?v:'all'}catch(e){return 'all'}};
const blank=date=>({date,mood:5,energy:5,anxiety:5,focus:5,anger:5,sound:5,sleep:'',appetite:'',medsTaken:{},changes:[],notes:'',vis:lastVis()});
let shared=[],mine=[];
/* Private entries only join the view for the person checking in (matters when both roles share one device). */
function merge(){if(role===SP){entries=shared;return}
 const own=new Set(mine.map(e=>e.date));
 entries=[...shared.filter(e=>!(e.uid===uid&&normRole(e.role)===PT&&own.has(e.date))),...mine]}
let st=blank(today),draft=[];
const isDate=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s);
const medsOf=s=>{let a=Array.isArray(s.meds)?s.meds:(s.medStart?[{id:'m1',name:s.medName||'',start:s.medStart}]:[]);
 return a.filter(m=>m&&typeof m.id==='string').map(m=>({id:m.id.slice(0,40),name:String(m.name||'').slice(0,200),start:isDate(m.start)?m.start:''}))};
const settingsOf=s=>({meds:medsOf(s),names:{patient:clean(s.names?.patient),supporter:clean(s.names?.supporter)},message:String(s.message||'').slice(0,1000)});
const medName=(m,i)=>m.name||('Medication '+(i+1));
const firstStart=()=>{const s=(settings.meds||[]).map(m=>m.start).filter(Boolean).sort();return s[0]||''};
const entryId=(date,r)=>r===PT?date+'_'+uid:date+'_'+uid+'_s';
async function saveSettings(patch){
 const next={meds:settings.meds,names:settings.names,message:settings.message,...patch};
 await db.doc('settings/main').set(next);settings={...settings,...patch}}
/* two-tap confirm for destructive buttons (no browser dialogs) */
function confirmTap(btn,label,run){
 if(btn.dataset.armed){delete btn.dataset.armed;return run()}
 const orig=btn.textContent;btn.dataset.armed='1';btn.textContent=label;
 setTimeout(()=>{if(btn.dataset.armed){delete btn.dataset.armed;btn.textContent=orig}},4000)}

/* tabs */
for(const b of document.querySelectorAll('.tabs button'))b.addEventListener('click',()=>show(b.dataset.v));
function show(v){for(const b of document.querySelectorAll('.tabs button'))b.setAttribute('aria-selected',b.dataset.v===v);
 for(const s of ['today','timeline','setup'])$('v-'+s).hidden=s!==v; window.scrollTo(0,0); if(v==='timeline')requestAnimationFrame(draw)}

/* ---------- welcome (local mode, first run) ---------- */
let wRole=PT;
function renderWelcome(){
 const need=loaded&&!!db&&!multi()&&!settings.names.patient;$('welcome').hidden=!need;
 if(!need)return;
 const el=$('w-role'),opts=[[PT,"I'm the one checking in"],[SP,"I'm the supporter"]];
 el.innerHTML=opts.map(([r,t])=>`<button type="button" data-r="${r}" aria-pressed="${wRole===r}">${t}</button>`).join('');
 el.querySelectorAll('button').forEach(b=>b.addEventListener('click',()=>{wRole=b.dataset.r;renderWelcome()}))}
$('welcome').addEventListener('submit',async e=>{e.preventDefault();
 const p=clean($('w-pname').value),s=clean($('w-sname').value);
 if(!p){$('w-status').textContent='Add a name for the person checking in.';$('w-pname').focus();return}
 if(wRole===SP&&!s){$('w-status').textContent='Add your name as the supporter.';$('w-sname').focus();return}
 $('w-status').textContent='Saving…';
 try{await saveSettings({names:{patient:p,supporter:s}});$('w-status').textContent='';await setRole(wRole);loadEntryFor(st.date);renderEverything()}
 catch(err){$('w-status').textContent="Couldn't save. Please try again."}});

/* ---------- role pickers (local mode) ---------- */
function renderRoles(){
 const opts=[[PT,`I'm ${P()}`,'Rate your own day.']];
 if(settings.names.supporter)opts.push([SP,`I'm ${settings.names.supporter}`,`Write what you noticed about ${P()}.`]);
 else opts.push([SP,"I'm a supporter",`Add a supporter name in Setup first.`]);
 const html=opts.map(([r,t,d])=>`<button type="button" class="${r===SP?'sp':'pt'}" data-r="${r}" aria-pressed="${role===r}" ${r===SP&&!settings.names.supporter?'disabled':''}><b>${esc(t)}</b>${esc(d)}</button>`).join('');
 for(const id of ['rolepick1','rolepick2']){const el=$(id);el.innerHTML=html;
  for(const b of el.querySelectorAll('button'))b.addEventListener('click',()=>{setRole(b.dataset.r);loadEntryFor(st.date)})}
}
async function setRole(r){role=r;try{localStorage.setItem('ck-role',r)}catch(e){}merge();renderRoles();renderForm();renderMessage();renderAll();
 if(db&&uid&&!multi()){try{await db.doc('members/'+uid).set({role:r,updatedAt:Date.now()})}catch(e){}}}

/* ---------- messages ---------- */
function renderMessage(){
 const ready=loaded&&!!settings.names.patient&&!!role,my=me();
 let letters=[];
 if(ready){
  if(role===PT){
   letters=supporters().filter(s=>s.message.trim()).map(s=>({from:'From '+s.name,text:s.message,key:s.key}));
   if(my&&my.message.trim()&&(multi()||!settings.names.supporter))letters.push({from:'A note to yourself',text:my.message,key:my.key});
  }else if(my&&my.message.trim())letters=[{from:`Your message to ${P()}`,text:my.message,key:my.key}];
 }
 $('letters').innerHTML=letters.map(l=>`<div class="letter" style="${tint(l.key)}"><div class="from">${ico('M3 5h18v14H3z|m3 7 9 6 9-6')}<span>${esc(l.from)}</span></div><p>${esc(l.text)}</p></div>`).join('');
 /* setup card: everyone edits their own message (local mode: the supporter's message, or a note to self when there's no supporter) */
 const localPatientWithSup=!multi()&&role===PT&&!!settings.names.supporter;
 $('msgcard').hidden=!ready||!my||localPatientWithSup;
 if($('msgcard').hidden)return;
 const sup=role===SP,others=supporters().filter(s=>s.key!==myKey()).length;
 $('msgtitle').textContent=sup?`Your message to ${P()}`:'A note to yourself';
 $('msghint').textContent=sup?`${P()} sees this at the top of every check-in.${multi()&&others?' Other supporters in this journal can see it too.':''} Write whatever helps.`:'Shows at the top of every check-in. Something kind you want to hear.';
 const ta=$('s-msg');if(document.activeElement!==ta&&$('s-mstatus').textContent!=='Unsaved changes')ta.value=my.message;
 ta.placeholder=sup?`Hey ${P()}, I'm here for you…`:'Be gentle with yourself today.'}
$('s-msg').addEventListener('input',()=>$('s-mstatus').textContent='Unsaved changes');
$('s-msave').addEventListener('click',async()=>{if(!db)return;$('s-mstatus').textContent='Saving…';
 const text=$('s-msg').value.slice(0,1000);
 try{if(multi())await db.doc('members/'+uid).set({message:text});else await saveSettings({message:text});
  $('s-mstatus').textContent='Saved.';renderMessage()}catch(e){$('s-mstatus').textContent="Couldn't save."}});

/* ---------- names ---------- */
function renderNames(){
 const one=multi();   // accounts: you only edit your own name
 $('s-sname-wrap').hidden=one;$('s-pname-label').textContent=one?'Your name':'Person checking in';
 const el=$('s-pname'),el2=$('s-sname'),busy=$('s-nstatus').textContent==='Unsaved changes';
 if(document.activeElement!==el&&!busy)el.value=one?(me()?.name||''):settings.names.patient;
 if(document.activeElement!==el2&&!busy)el2.value=settings.names.supporter}
for(const id of ['s-pname','s-sname'])$(id).addEventListener('input',()=>$('s-nstatus').textContent='Unsaved changes');
$('s-nsave').addEventListener('click',async()=>{if(!db)return;
 const p=clean($('s-pname').value),s=clean($('s-sname').value);
 if(!p){$('s-nstatus').textContent='The name can\'t be empty.';return}
 $('s-nstatus').textContent='Saving…';
 try{
  if(multi()){if(role===PT)await saveSettings({names:{patient:p,supporter:''}});else await db.doc('members/'+uid).set({name:p})}
  else{await saveSettings({names:{patient:p,supporter:s}});if(!s&&role===SP)await setRole(PT)}
  $('s-nstatus').textContent='Saved.';renderEverything()}
 catch(e){$('s-nstatus').textContent="Couldn't save."}});

/* ---------- form ---------- */
function seg(el,opts,key){el.innerHTML=opts.map(o=>`<button type="button" aria-pressed="${st[key]===o}">${esc(o)}</button>`).join('');
 el.querySelectorAll('button').forEach((b,i)=>b.addEventListener('click',()=>{st[key]=st[key]===opts[i]?'':opts[i];seg(el,opts,key)}))}
function chips(){const el=$('f-chg');el.style.display='block';
 el.innerHTML=GROUPS.map(([g,cs],gi)=>`<h3 class="grp">${role===SP&&gi===0?esc('How '+P()+' seemed'):esc(g)}</h3><div class="seg">${cs.map(c=>`<button type="button" class="chip" data-c="${esc(c)}" aria-pressed="${st.changes.includes(c)}">${esc(c)}</button>`).join('')}</div>`).join('');
 el.querySelectorAll('button').forEach(b=>b.addEventListener('click',()=>{const c=b.dataset.c;st.changes=st.changes.includes(c)?st.changes.filter(x=>x!==c):[...st.changes,c];chips()}));
 $('crisis').hidden=!st.changes.includes(DARK);$('urgent').hidden=!st.changes.some(c=>URG.has(c)&&c!==DARK)}
function renderForm(){
 const ready=loaded&&!!settings.names.patient;
 $('needrole').hidden=!ready||!!role;$('form').hidden=!ready||!role;if(!ready||!role)return;
 const mine_=role===PT,f=$('form');f.className='card';f.setAttribute('style',tint(myKey()));
 $('formwho').textContent=poss(me()?.name||P())+' entry';
 $('formtitle').textContent=mine_?'How was your day?':`How did ${P()} seem today?`;
 $('applab').textContent=mine_?'Appetite':`${poss(P())} appetite, as far as you saw`;
 $('sleeplab').firstChild.textContent=mine_?'Sleep last night ':`${poss(P())} sleep, if you know `;
 $('chglab').textContent=mine_?'Anything you noticed in yourself today?':`Anything you noticed in ${P()} today?`;
 $('noteslab').innerHTML=mine_?'How was today, in your own words? <span class="hint">Good moments count too.</span>':'What stood out? <span class="hint">Things they said or did, anything different from usual.</span>';
 $('f-notes').placeholder=mine_?'Today I…':`Today ${P()}…`;
 const sl=SL()[role];
 $('sliders').innerHTML=sl.map(([k,l,a,b])=>`<div class="field"><label for="f-${k}">${esc(l)}</label><div class="slider"><input type="range" id="f-${k}" min="1" max="10" value="${st[k]}"><span class="val" id="v-${k}">${st[k]}</span></div><div class="ends"><span>${esc(a)}</span><span>${esc(b)}</span></div></div>`).join('');
 for(const [k] of sl){$('f-'+k).addEventListener('input',e=>{st[k]=+e.target.value;$('v-'+k).textContent=st[k]})}
 $('f-date').value=st.date;$('f-date').max=today;$('f-sleep').value=st.sleep;$('f-notes').value=st.notes;
 seg($('f-app'),APP,'appetite');renderMedsForm();chips();renderVis();
 $('save').disabled=!canWrite;if(!canWrite)$('savestatus').textContent='You can read this journal but not write to it. Ask for Contributor access.';
}
function renderVis(){const show=role===PT&&supporters().length>0;$('visfield').hidden=!show;if(!show)return;
 const el=$('f-vis');el.innerHTML=VIS().map(([k,t,d,p])=>`<button type="button" data-k="${k}" aria-pressed="${st.vis===k}">${ico(p)}<div><b>${esc(t)}</b><span>${esc(d)}</span></div></button>`).join('');
 el.querySelectorAll('button').forEach(b=>b.addEventListener('click',()=>{st.vis=b.dataset.k;try{localStorage.setItem('ck-vis',st.vis)}catch(e){}renderVis()}))}
function renderMedsForm(){const el=$('f-meds'),ms=settings.meds||[];
 $('medslab').textContent=role===PT?'Meds today':`Did ${P()} take their meds?`;
 if(!ms.length){el.innerHTML=`<span class="hint">Add ${esc(role===PT?'your':poss(P()))} medications in Setup and they'll show up here.</span>`;return}
 el.innerHTML=ms.map((m,i)=>`<div class="medday"><span class="nm">${esc(medName(m,i))}${m.start&&m.start>st.date?' <span class="hint">(not started yet)</span>':''}</span><div class="seg">${MEDS.map(o=>`<button type="button" data-m="${esc(m.id)}" aria-pressed="${st.medsTaken[m.id]===o}">${esc(o)}</button>`).join('')}</div></div>`).join('');
 el.querySelectorAll('button').forEach(b=>b.addEventListener('click',()=>{const id=b.dataset.m,o=b.textContent;
  st.medsTaken={...st.medsTaken};if(st.medsTaken[id]===o)delete st.medsTaken[id];else st.medsTaken[id]=o;renderMedsForm()}))}
function loadEntryFor(date){
 const e=entries.find(x=>x.date===date&&x.uid===uid&&normRole(x.role)===role);
 const mt={};if(e&&e.medsTaken&&typeof e.medsTaken==='object')for(const[k,v]of Object.entries(e.medsTaken))if(MEDS.includes(v))mt[k]=v;
 st=e&&!e.private?{date,mood:e.mood??5,energy:e.energy??5,anxiety:e.anxiety??5,focus:e.focus??5,anger:e.anger??5,sound:e.sound??5,sleep:e.sleep??'',appetite:e.appetite||'',medsTaken:mt,changes:Array.isArray(e.changes)?e.changes.filter(c=>CHANGES.includes(c)):[],notes:e.notes||'',vis:VISKEYS.includes(e.vis)?e.vis:'all'}
   :blank(date);
 $('savestatus').textContent=e?'Editing your saved entry for this day.':'';renderForm()}
$('f-date').addEventListener('change',e=>{if(e.target.value)loadEntryFor(e.target.value)});
$('f-notes').addEventListener('input',e=>st.notes=e.target.value);
$('f-sleep').addEventListener('input',e=>st.sleep=e.target.value===''?'':+e.target.value);
let saving=false;
$('form').addEventListener('submit',async e=>{e.preventDefault();
 if(!db||!uid){$('savestatus').textContent="Can't reach the journal right now. Try again in a moment.";return}
 if(saving)return;saving=true;$('savestatus').textContent='Saving…';
 const body={date:st.date,uid,role,mood:st.mood,energy:st.energy,anxiety:st.anxiety,focus:st.focus,anger:st.anger,sound:st.sound,sleep:st.sleep===''?null:st.sleep,appetite:st.appetite,medsTaken:st.medsTaken,changes:st.changes,notes:st.notes.slice(0,5000),updatedAt:Date.now()};
 const sref=db.doc('entries/'+entryId(st.date,role)),pref=db.collection('data/users/'+uid).doc('e_'+st.date);
 const vis=role===PT&&supporters().length?st.vis:'all';
 try{
  if(vis==='all'){await sref.set(body);if(role===PT)await pref.delete()}
  else if(vis==='nonotes'){await pref.set({...body,vis});const{notes,...rest}=body;await sref.set({...rest,notes:'',notesHidden:true})}
  else{await pref.set({...body,vis});await sref.set({date:st.date,uid,role,private:true,updatedAt:body.updatedAt})}
  $('savestatus').textContent='Saved for '+fmt(st.date)+(vis==='all'?'.':vis==='private'?'. Only you can see it.':'. Your words are private.')}
 catch(err){if(err&&err.code==='invalid_argument'){canWrite=false;renderForm()}else $('savestatus').textContent="Couldn't save. Please try again."}
 saving=false});

/* ---------- medications ---------- */
function renderMedList(){const el=$('medlist');
 $('medstitle').textContent=poss(P())+' medications';
 if(!draft.length){el.innerHTML='<p class="hint">No medications added yet.</p>';return}
 el.innerHTML=draft.map((m,i)=>`<div class="medrow"><label>Name and dose<input type="text" data-i="${i}" data-k="name" value="${esc(m.name)}" placeholder="Medication ${i+1}"></label><label class="d">Start date<input type="date" data-i="${i}" data-k="start" value="${esc(m.start)}"></label><button type="button" class="x" data-i="${i}" aria-label="Remove ${esc(medName(m,i))}">×</button></div>`).join('');
 el.querySelectorAll('input').forEach(inp=>inp.addEventListener('input',()=>{draft[+inp.dataset.i][inp.dataset.k]=inp.value;$('s-status').textContent='Unsaved changes'}));
 el.querySelectorAll('.x').forEach(b=>b.addEventListener('click',()=>{draft.splice(+b.dataset.i,1);renderMedList();$('s-status').textContent='Unsaved changes'}))}
$('s-add').addEventListener('click',()=>{draft.push({id:'m'+Date.now().toString(36),name:'',start:''});renderMedList();
 const ins=$('medlist').querySelectorAll('input[data-k=name]');ins[ins.length-1]?.focus()});
function renderHeader(){
 $('apptitle').textContent=!settings.names.patient?'Daily check-in':supporters().length?'Our daily check-in':'My daily check-in';
 const d=$('daycount'),ms=(settings.meds||[]).filter(m=>m.start);
 if(!settings.names.patient){d.innerHTML='';return}
 if(!ms.length){d.innerHTML='<span class="sub" style="margin:0">Add medications and start dates in Setup to count the days.</span>';return}
 d.innerHTML=ms.map(m=>{const i=settings.meds.indexOf(m),n=dayDiff(m.start,today);
  return `<div><b>${n>=0?'Day '+(n+1):'In '+(-n)+' day'+(n===-1?'':'s')}</b> <span class="sub" style="margin:0">${n>=0?'on':'until'} ${esc(medName(m,i))}</span></div>`}).join('')+
  (dayDiff(firstStart(),today)<0?'<span class="sub" style="margin:0;flex-basis:100%">Good time to log a few baseline days before the first one starts.</span>':'')}
$('s-save').addEventListener('click',async()=>{if(!db)return;$('s-status').textContent='Saving…';
 const meds=draft.map(m=>({id:m.id,name:String(m.name||'').trim().slice(0,200),start:isDate(m.start)?m.start:''})).filter(m=>m.name||m.start);
 try{await saveSettings({meds});$('s-status').textContent='Saved.';renderAll()}
 catch(e){$('s-status').textContent="Couldn't save."}});

function renderShare(){
 const t=$('sharetext'),sl=supporters().length?supLabel():'';
 if(backend==='claude')t.innerHTML=`Open this page's Share menu and invite ${esc(settings.names.supporter?(role===SP?P():settings.names.supporter):'your supporter')} as an <b>Editor</b>. Each of you writes from your own account. ${esc(P())} can keep any entry, or just their words, private; those parts are saved to their own account only. ${esc(poss(P()))} own "Copy summary for doctor" always includes everything.`;
 else if(backend==='supabase')t.innerHTML=`Your journal is stored online and only the people in it can open it. ${sl?esc(sl.charAt(0).toUpperCase()+sl.slice(1))+' see':'Supporters you invite will see'} the entries ${esc(P())} shares. Entries marked "Only me", and words hidden with "Hide my words", are locked to ${esc(poss(P()))} account by the database's own rules, not just hidden on screen. A supporter who is removed loses access straight away.`;
 else t.innerHTML='For now your journal is saved <b>only in this browser on this device</b>. Nothing is sent anywhere. Accounts, sharing with a supporter on their own phone, and server-enforced private entries are coming next. Until then, anyone using this device can open the journal, so "Only me" entries are hidden from the supporter\'s view but not locked.'}

/* ---------- timeline ---------- */
/* byDate(): { 'YYYY-MM-DD': { [personKey]: latest entry } } */
function byDate(){const m={};for(const e of entries){if(!e.date)continue;const k=keyOf(e);(m[e.date]??={});
 if(!m[e.date][k]||(e.updatedAt||0)>(m[e.date][k].updatedAt||0))m[e.date][k]=e}return m}
const formerKeys=m=>{const known=new Set(people().map(p=>p.key)),out=new Set();for(const d in m)for(const k in m[d])if(!known.has(k))out.add(k);return[...out]};
function medLine(e){const mt=e.medsTaken&&typeof e.medsTaken==='object'?e.medsTaken:{},ms=settings.meds||[];
 const parts=ms.map((m,i)=>MEDS.includes(mt[m.id])?`<span>${esc(medName(m,i))}: <b>${esc(mt[m.id])}</b></span>`:'').filter(Boolean);
 return parts.length?`<div class="hint medchips">${parts.join('')}</div>`:''}
function sideHtml(e,key){const lbl=esc(nameOfKey(key)),sty=tint(key);
 if(!e)return `<div class="side empty" style="${sty}"><span class="who">${lbl}</span><div class="hint">No entry</div></div>`;
 if(e.private)return `<div class="side" style="${sty}"><span class="who">${lbl}</span><div class="lock" style="display:flex;font-size:15px;color:var(--ink)">${ico(LOCK)}Private note</div><div class="hint">${esc(P())} checked in and kept this day private.</div></div>`;
 return `<div class="side" style="${sty}"><span class="who">${lbl}</span>
 <div class="nums"><span>Mood <b>${esc(e.mood)}</b></span><span>Energy <b>${esc(e.energy)}</b></span><span>Anxiety <b>${esc(e.anxiety)}</b></span>${e.focus!=null?`<span>Focus <b>${esc(e.focus)}</b></span>`:''}${e.anger!=null?`<span>Anger <b>${esc(e.anger)}</b></span>`:''}${e.sound!=null?`<span>Sounds <b>${esc(e.sound)}</b></span>`:''}${e.sleep!=null&&e.sleep!==''?`<span>Sleep <b>${esc(e.sleep)}h</b></span>`:''}</div>
 ${e.appetite?`<div class="hint">Appetite: ${esc(e.appetite)}</div>`:''}
 ${medLine(e)}
 ${Array.isArray(e.changes)&&e.changes.length?`<div class="tags">${e.changes.map(c=>`<span>${esc(c)}</span>`).join('')}</div>`:''}
 ${e.notes?`<div class="note">${esc(e.notes)}</div>`:''}
 ${e.notesHidden&&!e.notes?`<div class="lock">${ico(LOCK)}${esc(P())} kept their words private</div>`:''}
 ${e.vis==='private'?`<div class="lock">${ico(LOCK)}Only you can see this</div>`:e.vis==='nonotes'?`<div class="lock">${ico(LOCK)}Your words are hidden from ${esc(supLabel())}</div>`:''}</div>`}
function renderDays(){const m=byDate(),ds=Object.keys(m).sort().reverse(),sups=supporters(),pk=patientKey(),former=formerKeys(m);
 $('legend').innerHTML=[pk,...sups.map(s=>s.key)].map(k=>`<span class="who" style="${tint(k)}">${esc(nameOfKey(k))}</span>`).join('')+(former.length?`<span class="who" style="${tint('')}">Former supporter</span>`:'')+'<span class="hint">Dashed line = med start</span>';
 if(!ds.length){$('days').innerHTML='<p class="sub">No entries yet. The first one starts the story.</p>';return}
 $('days').innerHTML=ds.slice(0,60).map(d=>{const day=m[d],p=day[pk];
  const fs=firstStart(),n=fs?dayDiff(fs,d):null;
  const tag=n==null?'':n>=0?'Day '+(n+1):'Baseline';
  /* one supporter: always show their card (an empty one nudges them); several: only those who wrote */
  const supKeys=sups.length===1?[sups[0].key]:sups.map(s=>s.key).filter(k=>day[k]);
  const keys=[...supKeys,...former.filter(k=>day[k])];
  const cards=[sideHtml(p,pk),...keys.map(k=>sideHtml(day[k],k))];
  const apart=p&&!p.private?keys.filter(k=>day[k]&&!day[k].private&&Math.abs((+p.mood)-(+day[k].mood))>=3).map(nameOfKey):[];
  return `<div class="day"><div class="dayhead"><span>${esc(fmt(d))}</span><span class="hint">${tag}</span></div>
  <div class="pair${cards.length>1?'':' one'}">${cards.join('')}</div>
  ${apart.length?`<div class="diff">${esc(P())} and ${esc(joinNames(apart)==='your supporters'?'their supporters':joinNames(apart))} saw this day quite differently. Worth a gentle chat about it.</div>`:''}</div>`}).join('')}
const svg=$('chart');
function draw(){const W=svg.clientWidth,H=svg.clientHeight;if(!W||!H)return;
 const m=byDate(),N=30,days=[];for(let i=N-1;i>=0;i--){const d=new Date();d.setDate(d.getDate()-i);days.push(ymd(d))}
 const L=W<520?24:34,R=12,T=12,B=28,x=i=>L+i*(W-L-R)/(N-1),y=v=>T+(10-v)*(H-T-B)/9;
 let g='';for(const v of [1,4,7,10])g+=`<line x1="${L}" x2="${W-R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${L-8}" y="${y(v)+4}" text-anchor="end" font-size="12" fill="var(--soft)">${v}</text>`;
 const step=W<520?10:5;days.forEach((d,i)=>{if(i%step===0||i===N-1)g+=`<text x="${x(i)}" y="${H-8}" text-anchor="${i===N-1?'end':i===0?'start':'middle'}" font-size="12" fill="var(--soft)">${esc(parse(d).toLocaleDateString(undefined,{month:'short',day:'numeric'}))}</text>`});
 for(const md of settings.meds||[]){const i=days.indexOf(md.start);if(i>=0)g+=`<line x1="${x(i)}" x2="${x(i)}" y1="${T}" y2="${H-B}" stroke="var(--ink)" stroke-dasharray="4 4" opacity=".6"><title>${esc(md.name||'Medication')} started</title></line>`}
 const keys=[...supporters().map(s=>s.key),...formerKeys(m),patientKey()];   // patient drawn last, on top
 for(const k of keys){const pts=[];days.forEach((d,i)=>{const e=m[d]&&m[d][k];const v=e&&!e.private?+e.mood:NaN;if(v>=1&&v<=10)pts.push([x(i),y(v)])});
  const col=colorOf(k)[0],w=k===patientKey()?2.5:2;
  if(pts.length>1)g+=`<polyline points="${pts.map(p=>p.join(',')).join(' ')}" fill="none" stroke="${col}" stroke-width="${w}" stroke-linejoin="round"/>`;
  for(const[a,b]of pts)g+=`<circle cx="${a}" cy="${b}" r="${k===patientKey()?4:3.5}" fill="${col}"/>`}
 svg.innerHTML=g}
new ResizeObserver(draw).observe(svg);

function summary(){const m=byDate(),all=Object.keys(m).sort(),ds=all.slice(-60);
 if(!ds.length)return 'No check-ins logged yet.';
 const ms=settings.meds||[],fs=firstStart(),pk=patientKey();
 const num=v=>{const n=+v;return v!==''&&v!=null&&isFinite(n)?n:null};
 const pick=(k,f)=>ds.filter(f).map(d=>m[d][k]).filter(e=>e&&!e.private);
 const avg=(es,k)=>{const v=es.map(e=>num(e[k])).filter(n=>n!=null);return v.length?(v.reduce((a,b)=>a+b,0)/v.length).toFixed(1):null};
 const base=d=>fs&&d<fs,on=d=>!fs||d>=fs;
 const last7=ds.filter(on).slice(-7),first7=ds.filter(on).slice(0,7);
 const L=[];
 L.push('Daily check-in summary for '+P());
 L.push(fmt(ds[0])+' to '+fmt(ds[ds.length-1])+', '+ds.length+' days logged');
 if(ms.length){L.push('','Medications:');ms.forEach((md,i)=>L.push('- '+medName(md,i)+(md.start?', started '+fmt(md.start):'')))}
 const row=(label,key,k,unit)=>{const b=avg(pick(key,base),k),o=avg(pick(key,on),k),f=avg(pick(key,d=>first7.includes(d)),k),l=avg(pick(key,d=>last7.includes(d)),k);
  const parts=[];if(fs&&b)parts.push('before meds '+b+unit);if(o)parts.push((fs?'on meds ':'average ')+o+unit);
  if(fs&&last7.length>=7&&f&&l&&first7.join()!==last7.join())parts.push('first week '+f+' → latest week '+l);
  if(parts.length)L.push('- '+label+': '+parts.join(', '))};
 L.push('',poss(P())+' own ratings (1 to 10):');
 row('Mood (10 = really good)',pk,'mood','');row('Energy',pk,'energy','');row('Worry/anxiety (10 = constant)',pk,'anxiety','');row('Focus (10 = locked in)',pk,'focus','');row('Anger/frustration (10 = lost temper)',pk,'anger','');row("Sound sensitivity (10 = couldn't cope)",pk,'sound','');row('Sleep',pk,'sleep',' h');
 const app={};for(const e of pick(pk,()=>true))if(e.appetite)app[e.appetite]=(app[e.appetite]||0)+1;
 if(Object.keys(app).length)L.push('- Appetite: '+Object.entries(app).sort((a,b)=>b[1]-a[1]).map(([k,n])=>k.toLowerCase()+' '+n+' days').join(', '));
 const supKeys=[...supporters().map(s=>s.key),...formerKeys(m)];
 for(const k of supKeys)if(pick(k,()=>true).length){L.push('',poss(nameOfKey(k))+' observations (how '+P()+' seemed to them):');row('Mood',k,'mood','');row('Anxiety',k,'anxiety','');row('Focus',k,'focus','');row('Anger',k,'anger','');row('Sound reactions',k,'sound','')}
 const allKeys=[pk,...supKeys];
 const cnt={},firstSeen={};for(const d of ds)for(const k of allKeys)for(const c of (m[d][k]?.changes||[])){if(!cnt[c])cnt[c]=new Set();cnt[c].add(d);if(!firstSeen[c])firstSeen[c]=d}
 const line=([c,set])=>{const f=firstSeen[c],n=fs?dayDiff(fs,f):null;return '- '+c+': '+set.size+' day'+(set.size>1?'s':'')+(n!=null?(n>=0?', first on day '+(n+1)+' of meds':', also before meds'):'')};
 const sorted=f=>Object.entries(cnt).filter(([c])=>f(c)).sort((a,b)=>b[1].size-a[1].size);
 const sym=sorted(c=>!SIDE.has(c)&&!URG.has(c)),side=sorted(c=>SIDE.has(c)),urg=sorted(c=>URG.has(c)&&c!==DARK);
 L.push('','Symptoms noticed:'+(sym.length?'':' none logged'));sym.forEach(x=>L.push(line(x)));
 L.push('','Possible medication side effects:'+(side.length?'':' none logged'));side.forEach(x=>L.push(line(x)));
 if(urg.length){L.push('','Flagged as needing attention:');urg.forEach(x=>L.push(line(x)))}
 const miss=ms.map((md,i)=>[medName(md,i),ds.filter(d=>allKeys.some(k=>m[d][k]?.medsTaken?.[md.id]==='Missed')).length]).filter(x=>x[1]);
 if(miss.length){L.push('','Missed doses:');miss.forEach(([nm,n])=>L.push('- '+nm+': '+n+' day'+(n>1?'s':'')))}
 if(cnt[DARK]){L.push('','IMPORTANT: worsening dark thoughts were reported on '+cnt[DARK].size+' day'+(cnt[DARK].size>1?'s':'')+': '+[...cnt[DARK]].sort().map(fmt).join(', '))}
 const priv=ds.filter(d=>m[d][pk]?.private).length;if(priv)L.push('','('+priv+' private day'+(priv>1?'s are':' is')+' not included. '+poss(P())+' own copy has them.)');
 return L.join('\n')}
$('copysum').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(summary());$('copystatus').textContent='Copied. Paste it into a note before the next appointment.'}catch(e){$('copystatus').textContent='Copy was blocked here. Try opening the page on its own.'}});

/* ---------- accounts (Supabase) ---------- */
let conn={};
const authMsg=e=>{const m=String(e?.message||e||'');
 if(/rate limit|security purposes/i.test(m))return 'Too many emails in a short time. Please wait a few minutes and try again.';
 if(/expired|invalid/i.test(m)&&/token|otp|code/i.test(m))return "That code didn't work or has expired. Request a new one.";
 if(/invite not valid/i.test(m))return "That invite code isn't valid. It may be used already or expired (codes last 7 days).";
 if(/already in this journal/i.test(m))return "You're already in this journal.";
 if(/supporter limit/i.test(m))return `This journal already has ${MAX_SUPPORTERS} supporters, the most it can have.`;
 if(/name required/i.test(m))return 'Please add your name.';
 if(/fetch|network/i.test(m))return "Can't reach the server. Check your connection.";
 return 'Something went wrong: '+m};
/* invite links: ?invite=CODE&name=<supporter's name>&from=<who invited them>; kept through the sign-in step */
try{const u=new URLSearchParams(location.search),q=u.get('invite');
 if(q){localStorage.setItem('ck-invite',q.toUpperCase().replace(/[^0-9A-F]/g,'').slice(0,20));
  localStorage.setItem('ck-invite-name',clean(u.get('name')));localStorage.setItem('ck-invite-from',clean(u.get('from')));
  history.replaceState(null,'',location.pathname)}}catch(e){}
const ls=k=>{try{return localStorage.getItem(k)||''}catch(e){return ''}};
const pendingInvite=()=>ls('ck-invite');
const clearInvite=()=>{try{for(const k of ['ck-invite','ck-invite-name','ck-invite-from'])localStorage.removeItem(k)}catch(e){}};
const inviteText=(from,link,code)=>`Join ${poss(from)} daily check-in as a supporter. ${from} wants your help and your opinion on how they're doing.\n\n${link}\n\nSign in with your email, then choose "I have an invite code". If it asks for a code: ${code}`;

function showGate(id){ // a full-screen step before the journal: sign in, join, or offline
 for(const g of ['auth','join'])$(g).hidden=g!==id;
 document.querySelector('.tabs').hidden=true;$('welcome').hidden=true;$('needrole').hidden=true;$('form').hidden=true;$('letters').innerHTML=''}

let authEmail='';
$('a-send').addEventListener('submit',async e=>{e.preventDefault();
 const email=$('a-email').value.trim();if(!email)return;
 $('a-status').textContent='Sending…';
 try{await conn.auth.sendCode(email);authEmail=email;$('a-sent').textContent=email;$('a-send').hidden=true;$('a-verify').hidden=false;$('a-status').textContent='';$('a-code').focus()}
 catch(err){$('a-status').textContent=authMsg(err)}});
$('a-verify').addEventListener('submit',async e=>{e.preventDefault();
 $('a-status').textContent='Checking…';
 try{await conn.auth.verifyCode(authEmail,$('a-code').value);location.reload()}
 catch(err){$('a-status').textContent=authMsg(err)}});
$('a-back').addEventListener('click',()=>{$('a-send').hidden=false;$('a-verify').hidden=true;$('a-status').textContent=''});

let jMode='start';
function renderJoin(){
 $('j-email').textContent=conn.email||'';
 const from=ls('ck-invite-from');$('j-invited').hidden=!from||jMode!=='join';
 $('j-invited').textContent=from?`${from} invited you to be a supporter. ${from} wants your help and your opinion on how they're doing.`:'';
 const el=$('j-mode');el.innerHTML=[['start',"I'm starting my own check-in"],['join','I have an invite code']].map(([k,t])=>`<button type="button" data-k="${k}" aria-pressed="${jMode===k}">${t}</button>`).join('');
 el.querySelectorAll('button').forEach(b=>b.addEventListener('click',()=>{jMode=b.dataset.k;renderJoin()}));
 $('j-start').hidden=jMode!=='start';$('j-join').hidden=jMode!=='join';
 $('j-pname').required=jMode==='start';$('j-code').required=jMode==='join';$('j-myname').required=jMode==='join'}
$('join').addEventListener('submit',async e=>{e.preventDefault();$('j-status').textContent='Setting up…';
 try{
  if(jMode==='start'){const p=clean($('j-pname').value);if(!p)throw 'Add your name first.';await conn.journal.create(p)}
  else{const n=clean($('j-myname').value);if(!n)throw 'Add your name first.';await conn.journal.join($('j-code').value.trim(),n);clearInvite()}
  location.reload()}
 catch(err){$('j-status').textContent=typeof err==='string'?err:authMsg(err)}});
for(const id of ['j-signout','acc-signout'])$(id).addEventListener('click',async()=>{await conn.auth.signOut();try{localStorage.removeItem('ck-role')}catch(e){}location.reload()});

$('inv-make').addEventListener('click',async()=>{$('inv-status').textContent='Creating…';
 try{const {code}=await conn.journal.invite(conn.journalId);
  const q=new URLSearchParams({invite:code}),nm=clean($('inv-name').value);if(nm)q.set('name',nm);q.set('from',P());
  const link=location.origin+location.pathname+'?'+q.toString();
  $('inv-code').textContent=code;$('inv-link').value=link;$('inv-out').hidden=false;$('inv-status').textContent='';$('inv-name').value=''}
 catch(err){$('inv-status').textContent=authMsg(err)}});
$('inv-copy').addEventListener('click',async()=>{const t=inviteText(P(),$('inv-link').value,$('inv-code').textContent);
 try{await navigator.clipboard.writeText(t);$('inv-status').textContent='Copied. Send it in a message.'}catch(e){$('inv-link').select();$('inv-status').textContent='Copy the link above.'}});

function renderSupporters(){
 const on=multi()&&loaded;$('supcard').hidden=!on;if(!on)return;
 const sups=supporters(),isPt=role===PT,full=sups.length>=MAX_SUPPORTERS;
 $('suptitle').textContent=isPt?'Your supporters':`Supporting ${P()}`;
 $('suplist').innerHTML=sups.length?sups.map(s=>{
  const mine_=s.key===uid;
  const btn=isPt?`<button type="button" class="btn ghost sm" data-rm="${esc(s.key)}">Remove</button>`:mine_?`<button type="button" class="btn ghost sm" data-rm="${esc(s.key)}">Leave journal</button>`:'';
  return `<div class="suprow"><span class="who" style="${tint(s.key)}">${esc(s.name)}${mine_?' <span class="hint">(you)</span>':''}</span>${btn}</div>`}).join('')
  :`<p class="hint" style="margin:0">No supporters yet. ${isPt?'Invite someone you trust: a partner, friend or family member.':''}</p>`;
 $('suplist').querySelectorAll('[data-rm]').forEach(b=>b.addEventListener('click',()=>{
  const k=b.dataset.rm,leaving=k===uid;
  confirmTap(b,leaving?'Tap again to leave':'Tap again to remove',async()=>{
   b.disabled=true;$('inv-status').textContent=leaving?'Leaving…':'Removing…';
   try{await db.doc('members/'+k).delete();$('inv-status').textContent=leaving?'':'Removed. They no longer have access.';if(leaving)location.reload()}
   catch(e){b.disabled=false;$('inv-status').textContent="Couldn't do that. Please try again."}})}));
 $('invbox').hidden=!isPt;
 $('inv-make').disabled=full;
 $('invhint').textContent=full?`You have ${MAX_SUPPORTERS} supporters, the most a journal can have. Remove someone to invite another.`
  :`Each invite code works once and lasts 7 days. Supporters sign in on their own phone and see the entries you share. "Only me" entries stay locked to your account.`}
function renderAccount(){const on=multi();
 $('acccard').hidden=!on;$('rolecard').hidden=on;
 if(on)$('acc-email').textContent=conn.email||''}

function renderAll(){renderHeader();renderDays();draw()}
function renderEverything(){renderWelcome();renderRoles();renderNames();renderMessage();renderShare();renderMedList();renderAll();renderForm();renderAccount();renderSupporters()}
renderEverything();

/* ---------- connect ---------- */
(async()=>{
 const timer=setTimeout(()=>{if(!db)$('savestatus').textContent='Still connecting to your journal…'},10000);
 conn=await Store.connect();({db,user,backend}=conn);
 if(backend==='supabase'&&!db){clearTimeout(timer);
  if(conn.need==='signin'){showGate('auth');conn.auth.onSignIn(()=>location.reload());
   if(pendingInvite()&&ls('ck-invite-from')){$('a-invited').hidden=false;$('a-invited').textContent=`${ls('ck-invite-from')} invited you to be a supporter. ${ls('ck-invite-from')} wants your help and your opinion. Sign in with your email to join.`}
   return}
  if(conn.need==='journal'){if(pendingInvite()){jMode='join';$('j-code').value=pendingInvite();$('j-myname').value=ls('ck-invite-name')}renderJoin();showGate('join');return}
  showGate('auth');$('a-send').hidden=true;$('a-status').textContent="Can't reach the server right now. Check your connection and reload.";return}
 if(backend==='supabase')role=normRole(conn.role);
 if(!db){clearTimeout(timer);$('needrole').hidden=false;$('needrole').innerHTML='<h2>Storage is turned off</h2><p class="sub">This browser is blocking storage, so the journal can\'t save. Try a normal (not private) window.</p>';$('form').hidden=true;return}
 uid=user?await user.id():null;
 try{const c=user?await user.can('data.write'):null;if(c===false)canWrite=false}catch(e){}
 if(backend==='local'){try{role=normRole(localStorage.getItem('ck-role'))}catch(e){}}
 else if(uid&&backend!=='supabase'){try{const s=await db.doc('members/'+uid).get();if(s.exists)role=normRole(s.data().role)}catch(e){}}
 let gotSettings=false,gotShared=false,gotMine=!uid,gotMembers=!multi(),first=true;
 const ready=()=>{
  merge();
  if(gotSettings&&gotShared&&gotMine&&gotMembers){clearTimeout(timer);if(first){first=false;loaded=true;if(!multi()&&role===SP&&!settings.names.supporter)role=PT;loadEntryFor(st.date)}renderEverything()}};
 db.doc('settings/main').onSnapshot(s=>{settings=settingsOf(s.exists?s.data()||{}:{});gotSettings=true;
  if($('s-status').textContent!=='Unsaved changes')draft=settings.meds.map(m=>({...m}));
  ready()},()=>{gotSettings=true;ready()});
 if(multi())db.collection('members').onSnapshot(snap=>{gotMembers=true;
  members=snap.docs.map(d=>d.data());
  if(loaded&&!members.some(m=>m.uid===uid)){location.reload();return}   // you were removed
  ready()},()=>{gotMembers=true;ready()});
 const ok=e=>e&&isDate(e.date);
 db.collection('entries').onSnapshot(snap=>{gotShared=true;
  shared=snap.docs.map(d=>d.data()).filter(ok);ready()},()=>{gotShared=true;$('days').innerHTML='<p class="sub">Couldn\'t load entries right now.</p>';ready()});
 if(uid)db.collection('data/users/'+uid).onSnapshot(snap=>{gotMine=true;
  mine=snap.docs.filter(d=>d.id.startsWith('e_')).map(d=>({...d.data(),uid,role:PT})).filter(ok);ready()},()=>{gotMine=true;ready()});
})();

/* installable app (PWA): only on a real web server, not inside the claude.ai artifact frame */
if('serviceWorker' in navigator&&/^https?:$/.test(location.protocol)&&!location.hostname.endsWith('claude.ai')&&!location.hostname.endsWith('claudeusercontent.com'))
 window.addEventListener('load',()=>navigator.serviceWorker.register('sw.js').catch(()=>{}));
}
