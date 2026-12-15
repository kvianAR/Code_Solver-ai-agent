const $=s=>document.querySelector(s);
const extension=typeof chrome!=='undefined'&&!!chrome.runtime?.id;
let manualLaunch=null,manualStarting=false;
let connection=null,state=null,catalog=[],page='today',busy=false,leetcodeRuns={},leetcodeContests=[],contestCalendarUpdatedAt=0,contestCalendarError='',liveRun=null,leetcodeAccount='',leetcodeSession=null,activeRunId=null,stopping=false,dailyDiagnostic=null;
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pill=(text,type='')=>`<span class="pill ${type}">${esc(['waiting','retrying'].includes(text)?'Automatic retry':text==='blocked'?'Pending · needs attention':text==='skipped'?'Historical skip':text)}</span>`;
const getManualCount=()=>Math.max(1,Math.min(100,Math.trunc(Number($('#manual-count')?.value)||2)));
let setupDiagnostics=null,checkingSetup=false;
function historyMatches(run){return (!$('#history-account').value||String(run.username||'').toLowerCase().includes($('#history-account').value.toLowerCase().trim()))&&(!$('#history-date').value||run.date===$('#history-date').value)&&(!$('#history-status').value||run.status===$('#history-status').value);}
function renderSetup(){
  if(!state)return;
  const checks=[{ok:true,message:'Server connected'},...(setupDiagnostics?.checks||[]).filter(c=>c.id!=='server'),{ok:extension,message:extension?'Browser extension active':'Open the extension to run LeetCode practice'},
    {ok:leetcodeSession?.status==='signed-in',message:leetcodeSession?.status==='signed-in'?`LeetCode: ${leetcodeSession.username}`:'Sign in to LeetCode in this browser profile'}];
  $('#setup-checks').innerHTML=checks.map(c=>`<span class="pill ${c.ok?'':'pending'}" title="${esc(c.action||'')}">${c.ok?'✓':'○'} ${esc(c.message)}</span>`).join('');
  const version=extension?chrome.runtime.getManifest().version:'Web dashboard';
  $('#version-status').textContent=`${extension?'Extension '+version:version} · Server ${state.serverVersion||'older version'}${extension&&version!==state.serverVersion?' · Update pending: reload the extension and run one-click setup.':''}`;
}
async function checkSetup(){
  if(!connection||checkingSetup)return;
  checkingSetup=true;$('#check-setup').disabled=true;
  try{setupDiagnostics=await api('diagnostics');renderSetup();}catch(error){toast(error.message);}
  finally{checkingSetup=false;$('#check-setup').disabled=false;}
}
async function autoConnect(){
  if(!extension){$('#auto-connect-status').textContent='Open the Practice Ex. extension for automatic connection. Manual server connection is available below.';return;}
  $('#auto-connect-status').textContent='Connecting to the agent on this Mac…';
  try{
    const allowed=await chrome.permissions.request({origins:['http://localhost/*','http://127.0.0.1/*']});
    if(!allowed)throw Error('Allow Practice Ex. to access its local server, then try again');
    const result=await chrome.runtime.sendMessage({type:'connect-local-agent'});if(!result?.ok||!result.connected)throw Error(result?.error||'Start Practice Ex.command, then try again');connection=await loadConnection();await refresh();await checkSetup();
  }
  catch(error){$('#auto-connect-status').textContent=error.message;}
}
function toast(message){$('#toast').textContent=message;$('#toast').hidden=false;clearTimeout(toast.timer);toast.timer=setTimeout(()=>$('#toast').hidden=true,6000);}
async function api(route,body,method){
  const r=await fetch(connection.url+'/api/'+route,{method:method||(body?'POST':'GET'),headers:{Authorization:'Bearer '+connection.token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(route==='provider-test'?180000:30000)});
  const value=await r.json();if(!r.ok)throw Error(value.error||'Request failed');return value;
}
async function loadConnection(){
  if(extension)return(await chrome.storage.local.get('connection')).connection;
  try{
    const saved=localStorage.getItem('connection')||sessionStorage.getItem('connection');
    if(!saved)return null;
    localStorage.setItem('connection',saved);sessionStorage.removeItem('connection');
    return JSON.parse(saved);
  }catch{return null;}
}
async function saveConnection(value){
  if(extension){await chrome.storage.local.set({connection:value,autoConnectDisabled:!value});return;}
  if(value)localStorage.setItem('connection',JSON.stringify(value));else localStorage.removeItem('connection');
}
function formatDate(value,options={}){return new Intl.DateTimeFormat('en-IN',{timeZone:state?.config.timezone||'Asia/Kolkata',...options}).format(new Date(value));}
function dateOnly(value){return new Intl.DateTimeFormat('en-IN',{timeZone:'UTC',weekday:'short',day:'numeric',month:'short'}).format(new Date(value+'T12:00:00Z'));}
function streak(){const dates=new Set(state.jobs.filter(j=>j.type==='daily'&&j.status==='completed').map(j=>j.date));let date=state.today,count=0;if(!dates.has(date))date=previous(date);while(dates.has(date)){count++;date=previous(date);}return count;}
function previous(date){const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()-1);return d.toISOString().slice(0,10);}
function taskCard(t,index){const ready=['ready','review','accepted'].includes(t.status),url=t.problem?.titleSlug?`https://leetcode.com/problems/${encodeURIComponent(t.problem.titleSlug)}/`:'';return `<article class="card"><div class="task-head"><span class="eyebrow">QUESTION ${index+1} · ${esc(t.problem.selection||'TEST CONTEST')}</span>${pill(t.status,['failed','blocked'].includes(t.status)?'error':ready?'':'pending')}</div><h3>${esc(t.problem.title)}</h3><div class="task-details">${pill(t.problem.difficulty)}<span>${esc(t.problem.topic)}</span></div><p>${esc(t.problem.statement)}</p><small>${t.attempts} new AI drafts${t.reusedDrafts?' · saved draft reused':''} · ${t.submissionAttempts||0} / 3 judged submissions · ${(t.approachHistory||[]).filter(a=>a.approach&&a.approach!=='unlabelled'&&['syntax-failed','test-failed','rejected'].includes(a.status)).length} / 3 failed approaches${t.provider?' · '+esc(t.provider):''}</small>${t.feedback?`<p class="${t.status==='blocked'||t.status==='failed'?'error-text':''}">${esc(t.feedback)}</p>`:''}${url&&ready?`<p><a class="primary link-button" href="${url}" target="_blank" rel="noreferrer">Open & review on LeetCode</a></p>`:''}${t.preflight?`<p class="muted">Official pre-submit check: ${t.preflight.ok?'passed':'failed'} · ${t.preflight.extraCases||0} additional boundary cases${t.preflight.extraStatus==='invalid-input'?' · Generated inputs were invalid; examples alone were checked.':''}</p>`:''}${t.approachHistory?.length?`<details><summary>Approach history</summary>${t.approachHistory.map(a=>`<p>${esc(a.approach)} · ${esc(a.status)}</p>`).join('')}</details>`:''}${t.solution?`<button type="button" class="quiet" data-copy-slug="${esc(t.problem.titleSlug||t.problem.id)}">Copy code</button><details><summary>Draft solution & explanation</summary><p>${esc(t.solution.explanation)}</p><small>${esc(t.solution.complexity)}</small><pre>${esc(t.solution.code)}</pre></details>`:''}</article>`;}
function render(){
  globalThis.advancedFeatures?.render();globalThis.practicePlus?.render();globalThis.reliabilityFeatures?.render();
  renderSetup();
  $('#recover-results').hidden=!extension||!Object.values(leetcodeRuns).some(r=>r.tasks?.some(t=>t.status==='blocked'&&t.submissionId&&t.submissionHistory?.at(-1)?.status==='unknown'));
  $('#workspace').hidden=false;$('#connect-panel').hidden=true;$('#connection-dot').classList.add('online');$('#connection-status').textContent='Agent connected';
  const c=state.config,job=c.leetcode?.enabled?liveRun:state.jobs.find(j=>j.id==='daily:'+state.today),usage=state.usage[state.today];
  const nextTargetChanged=job?.status==='completed'&&job.target!==c.dailyQuestionCount;
  $('#today-date').textContent=dateOnly(state.today).toUpperCase();$('#daily-count').textContent=`${job?.tasks.filter(t=>['ready','accepted'].includes(t.status)).length||0} / ${job?.target||c.dailyQuestionCount}`;$('#daily-status').textContent=['waiting','retrying'].includes(job?.status)?'Automatic retry':job?.status||'Scheduled';$('#next-daily-target').hidden=!nextTargetChanged;$('#next-daily-target').textContent=nextTargetChanged?`Current automatic allotment: ${c.dailyQuestionCount} questions; remaining work will resume.`:'';$('#streak').innerHTML=`${c.leetcode?.enabled?liveStreak():streak()} <em>days</em>`;
  $('#start-time').textContent=c.dailyStartTime;$('#timezone-label').textContent=c.timezone;$('#token-count').textContent=(usage?.tokens||0).toLocaleString();$('#token-budget').textContent=`${c.dailyTokenBudget.toLocaleString()} daily budget · ${usage?.calls||0} calls`;$('#auto-label').textContent=c.autoMode?'Auto Mode ON':'Auto Mode paused';$('#run-now').textContent=c.leetcode?.enabled?`▶ Solve & submit ${getManualCount()} now`:"▶ Run today's session";$('#run-now').disabled=c.leetcode?.enabled?(!extension||manualStarting||!!activeRunId):(!c.autoMode||job?.status==='running');$('#stop-solving').hidden=!c.leetcode?.enabled;$('#stop-solving').disabled=!activeRunId||stopping;$('#stop-solving').textContent=stopping?'Stopping…':'■ Stop';
  const metrics=practiceMetrics(leetcodeRuns,leetcodeAccount);
  $('#accuracy-summary').textContent=`First-submit accepted: ${metrics.firstAccepted}/${metrics.firstTotal}${metrics.firstTotal?` (${Math.round(100*metrics.firstAccepted/metrics.firstTotal)}%)`:''} · Run Code failures before submit: ${metrics.preflightFailures}/${metrics.preflightRuns}.`;
  $('#provider-outcomes').textContent=Object.entries(metrics.providers).map(([name,result])=>`${name}: ${result.accepted} accepted, ${result.rejected} rejected`).join(' · ')||'Provider outcomes appear after a judged submission. Earlier sessions may not include these metrics.';
  const active=Object.values(leetcodeRuns).find(r=>(r.id||r.date)===activeRunId);
  const currentTask=active?.tasks.find(t=>['pending','drafting','checking','testing','submitting'].includes(t.status));
  const finished=active?.tasks.filter(t=>['accepted','review'].includes(t.status)).length||0;
  $('#session-progress').max=active?.target||1;$('#session-progress').value=finished;
  $('#session-step').textContent=active?`${finished}/${active.target} finished · ${currentTask?currentTask.problem.title+' · '+currentTask.status:active.status}`:job?.status==='review'?'Drafts ready for review; no judged submission was sent.':'No session is running';
  $('#live-session-status').textContent=stopping?'Stopping session':activeRunId?`${active?.mode==='manual'?'Manual':'Automatic'} session running`:leetcodeSession?.status==='unavailable'?'LeetCode login check unavailable':leetcodeSession?.status==='signed-out'?'Sign in to LeetCode in this browser profile':leetcodeAccount?`Last verified: ${leetcodeAccount}`:'LeetCode login not yet checked';
  $('#live-session-help').textContent=c.leetcode?.enabled&&!extension?'Open the Practice Ex. extension in your signed-in browser to run account submissions.':`Automatic: ${c.dailyStartTime} every day. Drafts pass syntax and LeetCode example tests before a judged submission.`;
  $('#daily-diagnosis').textContent=(extension&&c.leetcode?.enabled?(dailyDiagnostic?.message||'Waiting for the next scheduler check.'):'Browser schedule diagnostics appear in the extension dashboard.')+(nextTargetChanged?` Current allotment: ${c.dailyQuestionCount} questions.`:'');
  const nextQuestion=liveRun?.nextSubmissionAt&&liveRun.tasks.find(t=>t.problem?.titleSlug===liveRun.currentQuestion);
  if(nextQuestion){
    const time=formatDate(liveRun.nextSubmissionAt,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
    $('#daily-status').textContent=c.autoMode?'Next submission · '+time:'Auto paused';
    $('#daily-diagnosis').textContent='Next question: '+nextQuestion.problem.title+' · '+(nextQuestion.problem.difficulty||'Difficulty unavailable');
  }
  $('#next-retry').textContent=!nextQuestion&&dailyDiagnostic?.nextRetryAt?`Next retry: ${esc(formatDate(dailyDiagnostic.nextRetryAt,{hour:'2-digit',minute:'2-digit'}))} · ${c.timezone}`:'';
  $('#retry-daily').hidden=!extension||!c.leetcode?.enabled||!leetcodeAccount||!['blocked','failed','stopped','interrupted'].includes(liveRun?.status);
  const manual=Object.values(leetcodeRuns).filter(r=>r.mode==='manual'&&r.date===state.today&&r.username?.toLowerCase()===leetcodeAccount.toLowerCase()).sort((a,b)=>b.startedAt.localeCompare(a.startedAt))[0];
  manualProgress.render($('#manual-section'),c.leetcode?.enabled?manual:null,manualLaunch?.account===leetcodeAccount?manualLaunch:null);
  const day=state.plan?.days.find(d=>d.date===state.today);
  $('#today-tasks').innerHTML=job?`${job.selectionNote?`<p class="muted">${esc(job.selectionNote)}</p>`:''}${job.tasks.length?job.tasks.map(taskCard).join(''):`<article class="card"><p class="error-text">${esc(job.feedback||'Question discovery has not finished.')}</p></article>`}`:`<article class="card"><span class="eyebrow">DAILY PRACTICE</span><h3>${leetcodeAccount?'Scheduled for '+leetcodeAccount:'LeetCode login required'}</h3><p>${leetcodeAccount?`Questions will be selected at ${esc(c.dailyStartTime)}.`:'Sign in to LeetCode in this browser profile to start automatic practice.'}</p>${pill('Scheduled','pending')}</article>`;
  $('#notifications').innerHTML=state.notifications.length?state.notifications.slice(0,12).map(n=>`<div class="notice ${n.kind==='error'?'error':''}"><div><strong>${esc(n.title)}</strong><p>${esc(n.message)}</p></div><time>${esc(formatDate(n.createdAt,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}))}</time></div>`).join(''):'<p class="empty">Your next session will appear here.</p>';
  $('#plan-days').innerHTML=state.plan?.days.map(d=>`<article class="card plan-day ${d.date===state.today?'current':''}"><div class="task-head"><span class="date">${esc(dateOnly(d.date))}</span>${pill(state.jobs.find(j=>j.id==='daily:'+d.date)?.status||d.status,'pending')}</div><small>${esc(d.time)} · ${esc(c.timezone)}</small><ol>${d.qotd?'<li>QOTD — selected on the day</li>':''}${d.questions.map(p=>`<li>${esc(p.title)} ${p.review?'↻':''}<br><small>${esc(p.difficulty)} · ${esc(p.topic)}</small></li>`).join('')}</ol>${leetcodeContests.filter(t=>new Intl.DateTimeFormat('en-CA',{timeZone:c.timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(t.startAt))===d.date).map(t=>`<small>⚑ ${esc(t.title)} · ${esc(formatDate(t.startAt,{hour:'2-digit',minute:'2-digit'}))}</small>`).join('')}</article>`).join('')||'<p class="empty">Plan will be generated when the agent connects.</p>';
  const now=Date.now(),contestState=t=>now<Date.parse(t.startAt)?'Upcoming':now<Date.parse(t.endAt)?'Live':'Ended';
  const upcoming=leetcodeContests.filter(t=>contestState(t)!=='Ended').length,ended=leetcodeContests.length-upcoming;
  $('#auto-contest-summary').innerHTML=`<span class="eyebrow">OFFICIAL LEETCODE CALENDAR</span><h2>${upcoming} upcoming · ${ended} recent</h2><p>Checked ${contestCalendarUpdatedAt?esc(formatDate(contestCalendarUpdatedAt,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})):'not yet'} · automatic refresh about three times a week. The extension opens the contest page when it starts.</p>${contestCalendarError?`<p class="error-text">Latest refresh failed: ${esc(contestCalendarError)}. Saved events remain visible.</p>`:''}`;
  $('#contest-list').innerHTML=leetcodeContests.length?[...leetcodeContests].sort((a,b)=>(contestState(a)==='Ended')-(contestState(b)==='Ended')||Date.parse(a.startAt)-Date.parse(b.startAt)).map(t=>`<article class="card"><div class="task-head"><h2>${esc(t.title)}</h2>${pill(contestState(t),contestState(t)==='Upcoming'?'pending':'')}</div><p>${esc(formatDate(t.startAt,{weekday:'long',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}))} · ${esc(c.timezone)}<br>${Math.round((new Date(t.endAt)-new Date(t.startAt))/60000)} minutes${t.openedAt?' · opened at start':''}</p><a class="primary link-button" href="${esc(t.url)}" target="_blank" rel="noreferrer">Open contest</a></article>`).join(''):'<div class="card empty">No recent or upcoming contest found. Use Refresh contests to check LeetCode now.</div>';
  if(!$('#page-history details[open]'))$('#history').innerHTML=state.jobs.length?[...state.jobs].reverse().filter(historyMatches).map(j=>`<article class="card"><div class="task-head"><h2>${esc(j.contestName||'Daily · '+j.date)}</h2>${pill(j.status,j.status==='failed'||j.status==='blocked'?'error':'')}</div><small>${j.tasks.filter(t=>t.status==='accepted').length}/${j.target||j.tasks.length} accepted</small>${['failed','blocked'].includes(j.status)?` <button class="quiet" data-retry="${esc(j.id)}">Retry pending</button>`:''}<div class="task-grid">${j.tasks.map(taskCard).join('')}</div></article>`).join(''):'<div class="card empty">Your sessions will be saved here.</div>';
  if(extension&&c.leetcode?.enabled&&!$('#page-history details[open]')){
    const sessions=Object.values(leetcodeRuns).filter(historyMatches).sort((a,b)=>b.startedAt.localeCompare(a.startedAt));
    $('#history').innerHTML=sessions.map(r=>`<article class="card" data-run-id="${esc(r.id)}"><div class="task-head"><h2>${r.mode==='manual'?'Manual':'Automatic'} · ${esc(formatDate(r.startedAt,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}))}</h2>${pill(r.status,['failed','blocked','interrupted'].includes(r.status)?'error':'')}</div><small>${r.tasks.filter(t=>['ready','accepted'].includes(t.status)).length}/${r.target||c.dailyQuestionCount} accepted · ${esc(r.username||'account unknown')}</small>${r.skipCount?`<p class="muted">${r.skipCount}/3 questions skipped today. Replacements must be untouched Easy questions.</p>`:''}${r.qotdDisposition?`<p class="muted">${r.qotdDisposition==='already-accepted'?'QOTD was already solved; the allotted count uses other questions.':'QOTD was replaced after three unsuccessful approaches or draft preparation attempts.'}</p>`:''}${r.nextRetryAt&&r.status==='retrying'?`<p class="muted">Automatic retry: ${esc(formatDate(r.nextRetryAt,{hour:'2-digit',minute:'2-digit',second:'2-digit'}))}</p>`:''}${r.feedback?`<p class="error-text">${esc(r.feedback)}</p>`:''}<div class="task-grid">${r.tasks.map(taskCard).join('')}</div></article>`).join('')||'<div class="card empty">Manual and automatic practice drafts will appear here.</div>';
  }
  updateModelIndicators();
  if(!$('#page-settings').contains(document.activeElement))renderSettings();
}
const providerPresets=new Map([
  ['https://api.openai.com/v1','OpenAI (GPT)'],
  ['https://api.anthropic.com/v1','Anthropic (Claude)'],
  ['https://openrouter.ai/api/v1','OpenRouter'],
  ['https://generativelanguage.googleapis.com/v1beta','Google Gemini'],
  ['https://api.groq.com/openai/v1','Groq'],
  ['https://coarena.ai/api/v1','Coarena']
]);

function providerOptions(entries,selected){
  const saved=new Set(Object.values(entries).map(entry=>entry.baseUrl));
  const options=[...providerPresets,...[...saved].filter(url=>!providerPresets.has(url)).map(url=>[url,new URL(url).host+' · '+url])];
  return options.map(([url,label])=>`<option value="${esc(url)}" ${url===selected?'selected':''}>${esc(label)}</option>`).join('');
}

function modelForm(id='',entry={},rank=null,provider={}){
  const builtin=!!id&&!entry.baseUrl;
  const configured=provider.configured,pricing=entry.pricing;
  return `<form class="model-form" data-model-id="${esc(id)}">
    <div class="form-grid">
      ${builtin?'':`<label>Provider<select name="endpoint" required>
          <option value="" ${id?'':'selected'} disabled>Select provider</option>
          ${providerOptions(state.config.modelEntries||{},entry.baseUrl)}
          <option value="custom">Custom</option>
        </select></label>
        <label data-custom-endpoint hidden>API base URL<input name="baseUrl" type="url" disabled placeholder="https://provider.example/v1" value="${esc(entry.baseUrl||'')}"></label>
        <label>Label<input name="label" required maxlength="80" value="${esc(entry.label||'')}"></label>`}
      <label>Model ID<input name="model" required maxlength="200" list="models-${esc(id)}" value="${esc(provider.model||entry.model||'')}"><datalist id="models-${esc(id)}"></datalist></label>
      <label>Priority<input name="priority" type="number" min="0" step="1" placeholder="Fallback" value="${rank??''}"></label>
      <label>API key<input name="key" type="password" autocomplete="off" maxlength="1000" ${id?'':'required'} placeholder="${configured?'Saved · enter to replace':'Paste API key'}"></label>
      ${builtin?'':`<label>Input $ / 1M tokens<input name="inputPrice" type="number" step="any" min="0" max="10000" value="${pricing?.inputPerMillion??''}"></label>
        <label>Output $ / 1M tokens<input name="outputPrice" type="number" step="any" min="0" max="10000" value="${pricing?.outputPerMillion??''}"></label>
        <small class="muted" data-price-source="${pricing?.source||''}">${pricing?.source==='catalog'?'OpenRouter catalog pricing':pricing?'Manual pricing':''}</small>`}
      <label data-model-picker hidden>Available models<select name="catalogModel" aria-label="Available models"></select></label>
    </div>
    ${id?'<p class="model-test-detail muted" hidden></p>':''}
    <div class="checks"><button class="primary" type="submit">Save &amp; test</button><button type="button" data-model-action="catalog">Load models</button>
      ${id?`<button type="button" data-model-action="test">Test</button>
        ${builtin&&configured?'<button type="button" data-model-action="clear">Clear key</button>':''}<button type="button" data-model-action="remove">Remove</button>`:
        '<button type="button" data-model-action="cancel">Cancel</button>'}
    </div>
  </form>`;
}

let modelListSignature='';
function renderModelEntries(config){
  const root=$('#provider-cards');
  const entries=config.modelEntries||{},ranks=config.modelPriorities||{};
  const ids=[...new Set([...config.providerOrder,'groq','gemini','coarena',...Object.keys(entries)])].filter(id=>!config.removedBuiltinModels?.includes(id));
  const priority=id=>config.modelRouting?ranks[id]??null:config.providerOrder.includes(id)?config.providerOrder.indexOf(id)+1:null;
  ids.sort((a,b)=>(priority(a)||Infinity)-(priority(b)||Infinity));
  const signature=JSON.stringify(ids.map(id=>[id,entries[id],priority(id),state.providers[id]]));
  if(modelListSignature===signature||root.contains(document.activeElement))return;
  const opened=new Set([...root.querySelectorAll('details[open]')].map(item=>item.dataset.entry));
  root.innerHTML=ids.map(id=>{
    const rank=priority(id),provider=state.providers[id]||{},label=entries[id]?.label||({groq:'Groq',gemini:'Gemini',coarena:'Coarena'}[id]);
    return `<details class="model-entry" data-entry="${esc(id)}" ${opened.has(id)?'open':''}><summary><strong>${esc(label)}</strong> · ${esc(provider.model||'')} ${rank===0?'':`<span class="muted">· ${rank??'Fallback'}</span>`} <span class="model-status" role="status"></span></summary>${modelForm(id,entries[id],rank,provider)}</details>`;
  }).join('');
  modelListSignature=signature;
  updateModelIndicators();
}

const modelTests=new Map();
let testingAllModels=false;
function updateModelIndicators(){
  for(const row of $('#provider-cards').querySelectorAll('.model-entry')){
    const id=row.dataset.entry,health=state.providerHealth?.[id],pending=modelTests.get(id);
    const disabled=state.config.modelRouting&&state.config.modelPriorities?.[id]===0;
    const configured=state.providers[id]?.configured;
    const badge=row.querySelector('.model-status'),detail=row.querySelector('.model-test-detail');
    const test=row.querySelector('[data-model-action="test"]');
    let status='neutral',label=disabled?'Disabled':configured?'Untested':'Key needed',message='';
    if(configured&&health?.status){
      const ok=health.status==='working';
      status=ok?'pass':'fail';label=ok?'Working':'Failed';
      const checked=Date.parse(health.checkedAt);
      const time=Number.isFinite(checked)?' · '+formatDate(checked,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}):'';
      message=(ok?'Model responded successfully.':health.reason||'Model test failed.')+time;
    }
    if(disabled)label=health?.status?`${label} · Disabled`:'Disabled';
    if(pending?.testing){status='pending';label='Testing…';message='Checking the saved endpoint, key and model.';}
    else if(pending?.error&&pending.checkedAt===health?.checkedAt){
      status='fail';label='Failed';message=pending.error;
    }
    if(badge.textContent!==label)badge.textContent=label;
    badge.dataset.status=status;
    if(detail.textContent!==message)detail.textContent=message;
    detail.hidden=!message;
    test.disabled=testingAllModels||!!pending?.testing;
    row.querySelector('button[type="submit"]').disabled=!!pending?.testing;
    test.textContent=pending?.testing?'Testing…':'Test';
  }
}

const modelCatalogs=new WeakMap();

function showModelPrice(form,price){
  const {inputPrice,outputPrice}=form.elements;
  if(!inputPrice)return;
  inputPrice.value=price?.inputPerMillion??'';
  outputPrice.value=price?.outputPerMillion??'';
  const label=form.querySelector('[data-price-source]');
  label.dataset.priceSource=price?.source||'';
  label.textContent=price?.source==='catalog'?'OpenRouter catalog pricing':price?'Manual pricing':'';
}

function modelPayload(form){
  const f=form.elements;
  return {id:form.dataset.modelId||undefined,label:f.label?.value.trim(),baseUrl:f.endpoint?.value==='custom'?f.baseUrl.value.trim():f.endpoint?.value,
    model:f.model.value.trim(),priority:f.priority.value===''?null:Number(f.priority.value),key:f.key.value.trim(),
    ...(f.inputPrice?{pricing:f.inputPrice.value===''&&f.outputPrice.value===''?null:{
      inputPerMillion:f.inputPrice.valueAsNumber,outputPerMillion:f.outputPrice.valueAsNumber,
      source:form.querySelector('[data-price-source]').dataset.priceSource||'manual'
    }}:{})};
}

$('#add-model').addEventListener('click',()=>{
  const root=$('#new-model');
  if(!root.firstChild)root.innerHTML=modelForm();
  root.querySelector('input').focus();
});
async function testSavedModel(id,{announce=true}={}){
  if(modelTests.get(id)?.testing)return;
  const checkedAt=state.providerHealth?.[id]?.checkedAt;
  modelTests.set(id,{testing:true});updateModelIndicators();
  let passed=false;
  try{
    const result=await api('provider-test',{provider:id});
    modelTests.delete(id);
    if(announce)toast(result.message);
    passed=true;
  }catch(error){
    modelTests.set(id,{error:error.message,checkedAt});
  }
  await refresh();updateModelIndicators();
  return passed;
}

$('#test-all-models').addEventListener('click',async event=>{
  const button=event.currentTarget,status=$('#test-all-status'),startedConnection=connection;
  const ids=[...$('#provider-cards').querySelectorAll('[data-entry]')].map(row=>row.dataset.entry)
    .filter(id=>state?.providers[id]?.configured);
  status.hidden=false;
  if(!ids.length){status.textContent='Save a model with an API key first.';return;}
  if([...modelTests.values()].some(test=>test.testing)){status.textContent='A model test is already running.';return;}
  button.disabled=true;testingAllModels=true;updateModelIndicators();
  let passed=0,failed=0;
  try{
    for(const id of ids){
      if(connection!==startedConnection){
        status.textContent=`Connection changed · ${passed} passed · ${failed} failed`;
        return;
      }
      status.textContent=`Testing ${passed+failed+1}/${ids.length} · ${passed} passed · ${failed} failed`;
      if(await testSavedModel(id,{announce:false}))passed++;else failed++;
    }
    status.textContent=`${ids.length} models tested · ${passed} passed · ${failed} failed`;
  }finally{button.disabled=false;testingAllModels=false;updateModelIndicators();}
});

$('#model-heading').closest('section').addEventListener('change',event=>{
  if(event.target.name==='catalogModel'){
    if(event.target.value){
      const form=event.target.form;
      if(form.elements.model.value.trim()!==event.target.value){
        form.elements.model.value=event.target.value;
        showModelPrice(form,modelCatalogs.get(form)?.get(event.target.value));
      }
    }
    return;
  }
  if(event.target.name!=='endpoint')return;
  const form=event.target.form,url=event.target.value,custom=url==='custom';
  form.querySelector('[data-custom-endpoint]').hidden=!custom;
  form.elements.baseUrl.disabled=!custom;
  form.elements.baseUrl.required=custom;
  if(!custom&&!form.elements.label.value.trim()){
    form.elements.label.value=providerPresets.get(url)||new URL(url).host;
  }
});
$('#model-heading').closest('section').addEventListener('input',event=>{
  const {name,form}=event.target;
  if(!form)return;
  if(name==='inputPrice'||name==='outputPrice'){
    const label=form.querySelector('[data-price-source]');
    label.dataset.priceSource='manual';label.textContent='Manual pricing';
    return;
  }
  if(name==='model'){showModelPrice(form,modelCatalogs.get(form)?.get(event.target.value.trim()));return;}
  if(!['endpoint','baseUrl','key'].includes(name))return;
  modelCatalogs.delete(form);
  if(name!=='key')showModelPrice(form,null);
  form.querySelector('[data-model-picker]').hidden=true;
  form.querySelector('datalist').replaceChildren();
});
$('#model-heading').closest('section').addEventListener('submit',async event=>{
  event.preventDefault();
  const form=event.target,payload=modelPayload(form);
  if(modelTests.get(payload.id)?.testing)return;
  if(payload.pricing&&(!Number.isFinite(payload.pricing.inputPerMillion)||!Number.isFinite(payload.pricing.outputPerMillion))){
    toast('Fill both prices, or leave both blank.');return;
  }
  let savedId;
  await action(async()=>{
    const result=await api('model-entry',payload);
    savedId=result.id;
    modelTests.delete(savedId);form.elements.key.value='';
    if(!payload.id)$('#new-model').replaceChildren();
  });
  if(savedId&&!testingAllModels&&payload.priority!==0&&(payload.key||state.providers[savedId]?.configured)){
    await testSavedModel(savedId);
  }
});
$('#model-heading').closest('section').addEventListener('click',async event=>{
  const button=event.target.closest('[data-model-action]');
  if(!button)return;
  const kind=button.dataset.modelAction,form=button.closest('form'),id=form.dataset.modelId;
  if(kind==='cancel'){$('#new-model').replaceChildren();return;}
  if((kind==='remove'||kind==='clear')&&!confirm(kind==='remove'?'Remove this model and its saved key?':'Clear this saved key?'))return;
  if(kind==='test'){
    const entry=state.config.modelEntries?.[id],payload=modelPayload(form);
    if(payload.key||payload.model!==state.providers[id]?.model||entry&&payload.baseUrl!==entry.baseUrl){
      toast('Save the model changes before testing.');return;
    }
    await testSavedModel(id);
    return;
  }
  button.disabled=true;
  try{
    if(kind==='remove'||kind==='clear'){
      await api('model-entry',{...modelPayload(form),key:'',remove:kind==='remove',clearKey:kind==='clear'});
      modelTests.delete(id);button.blur();await refresh();return;
    }
    const {baseUrl,key}=modelPayload(form);
    const savedUrl=state.config.modelEntries?.[id]?.baseUrl;
    const isBuiltin=id&&!savedUrl;
    if(!isBuiltin&&!baseUrl)throw Error('Select a provider or enter a custom API base URL');
    const useDraft=!id||!isBuiltin&&(key||baseUrl!==savedUrl);
    if(useDraft&&!key)throw Error('Enter the API key to load models');
    if(isBuiltin&&key)throw Error('Save the replacement key first, then load models');
    button.textContent='Loading…';
    const catalog=await api('provider-models',useDraft?{baseUrl,key}:{provider:id});
    const {models,pricing={}}=catalog;
    const current=modelPayload(form);
    if(!form.isConnected||current.baseUrl!==baseUrl||current.key!==key)return;
    if(!models.length)throw Error('This provider returned no models. Enter a model ID manually.');
    modelCatalogs.set(form,new Map(Object.entries(pricing)));
    if(Object.hasOwn(pricing,current.model))showModelPrice(form,pricing[current.model]);
    else if(!useDraft&&current.model===state.config.modelEntries?.[id]?.model&&Object.hasOwn(catalog,'savedPricing'))showModelPrice(form,catalog.savedPricing);
    if(Object.hasOwn(catalog,'savedPricing')&&state.config.modelEntries?.[id]){
      state.config.modelEntries[id].pricing=catalog.savedPricing;
    }
    const options=models.map(model=>{
      const price=Object.hasOwn(pricing,model)?pricing[model]:null;
      const suffix=price?` · $${price.inputPerMillion} in / $${price.outputPerMillion} out per 1M`:'';
      return `<option value="${esc(model)}">${esc(model+suffix)}</option>`;
    }).join('');
    form.querySelector('datalist').innerHTML=options;
    form.elements.catalogModel.innerHTML='<option value="">Select a model</option>'+options;
    form.querySelector('[data-model-picker]').hidden=false;
    form.elements.catalogModel.focus();
    toast(`${models.length} models loaded${Object.keys(pricing).length?' with catalog pricing':''}`);
  }catch(error){toast(error.message);}finally{button.disabled=false;if(kind==='catalog')button.textContent='Load models';}
});

function renderSettings(){
  const c=state.config,f=$('#settings-form');
  for(const key of ['dailyStartTime','timezone','dailyQuestionCount','language','maxAttempts','dailyTokenBudget','notificationWebhook','automaticRetryMinutes'])f.elements[key].value=c[key];
  f.elements.submissionPacing.value=c.submissionPacing||'off';
  f.elements.submissionGapMinutes.value=c.submissionGapMinutes??40;
  f.elements.submissionSkillLevel.value=c.submissionSkillLevel||'intermediate';
  renderSubmissionWindow(f);
  f.elements.backgroundBrowser.value=c.leetcode?.browser||'chrome';
  f.elements.reviewBeforeSubmit.checked=!!c.reviewBeforeSubmit;f.elements.autoMode.checked=c.autoMode;f.elements.preferQuestionOfTheDay.checked=true;
  for(const d of ['Easy','Medium','Hard'])f.elements[d].checked=c.allowedDifficulties.includes(d);
  renderModelEntries(c);
  const activity=state.providerActivity, name=id=>c.modelEntries?.[id]?.label||id;
  $('#provider-fallback').textContent=activity?activity.fallbackFrom?`Last AI response used ${name(activity.provider)} after ${name(activity.fallbackFrom)} failed (${formatDate(activity.at,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})}).`:`Last AI response used ${name(activity.provider)} (${formatDate(activity.at,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})}).`:'No AI response recorded yet.';
}
function liveStreak(){const dates=new Set(Object.values(leetcodeRuns).filter(r=>r.mode!=='manual'&&['prepared','completed'].includes(r.status)&&r.username?.toLowerCase()===leetcodeAccount.toLowerCase()).map(r=>r.date));let date=state.today,count=0;if(!dates.has(date))date=previous(date);while(dates.has(date)){count++;date=previous(date);}return count;}
async function refresh(){if(!connection||busy)return;try{state=await api('state');if(extension){const local=await chrome.storage.local.get(['leetcodeRuns','leetcodeContests','contestCalendarUpdatedAt','contestCalendarError','leetcodeAccount','leetcodeSession','dailyDiagnostic']);leetcodeRuns=local.leetcodeRuns||{};leetcodeContests=local.leetcodeContests||[];contestCalendarUpdatedAt=local.contestCalendarUpdatedAt||0;contestCalendarError=local.contestCalendarError||'';leetcodeAccount=local.leetcodeAccount||'';leetcodeSession=local.leetcodeSession||null;dailyDiagnostic=local.dailyDiagnostic||null;liveRun=leetcodeRuns[`automatic:${state.today}:${leetcodeAccount.toLowerCase()}`]||((leetcodeRuns[state.today]?.username?.toLowerCase()===leetcodeAccount.toLowerCase())?leetcodeRuns[state.today]:null);const running=await chrome.runtime.sendMessage({type:'leetcode-run-status'});activeRunId=running?.activeId||null;stopping=!!running?.stopping;}render();openRunFromHash();}catch(e){$('#connection-dot').classList.remove('online');$('#connection-status').textContent='Connection unavailable';globalThis.reliabilityFeatures?.offline();toast(e.message);}}
let openedRunHash='';
function openRunFromHash(){if(!location.hash.startsWith('#run=')||openedRunHash===location.hash)return;let id;try{id=decodeURIComponent(location.hash.slice(5));}catch{return;}const card=[...document.querySelectorAll('#history [data-run-id]')].find(item=>item.dataset.runId===id);if(!card)return;openedRunHash=location.hash;document.querySelector('nav [data-page="history"]')?.click();requestAnimationFrame(()=>card.scrollIntoView({behavior:'smooth',block:'start'}));}
async function action(fn){if(busy)return;busy=true;try{await fn();document.activeElement?.blur();toast('Saved');}catch(e){toast(e.message);}finally{busy=false;await refresh();}}
document.querySelectorAll('nav button').forEach(b=>b.addEventListener('click',()=>{page=b.dataset.page;document.querySelectorAll('.page').forEach(p=>p.hidden=p.id!=='page-'+page);document.querySelectorAll('nav button').forEach(x=>x.classList.toggle('active',x===b));$('#breadcrumb').textContent='WORKSPACE / '+page.toUpperCase();window.scrollTo(0,0);if(page==='requests')globalThis.requestLogs?.refresh();}));
$('#connect-form').addEventListener('submit',async e=>{
  e.preventDefault();
  try{
    const url=agentConnection.serverUrl($('#server-url').value);
    if(extension){
      const parsed=new URL(url),local=parsed.protocol==='http:'&&['localhost','127.0.0.1'].includes(parsed.hostname);
      const origins=local?['http://localhost/*','http://127.0.0.1/*']:[url+'/*'];
      const allowed=await chrome.permissions.request({origins});
      if(!allowed)throw Error('Allow Practice Ex. to access this server address, then connect again');
    }
    const result=await agentConnection.connect(url,$('#connection-token').value);
    await saveConnection(result.connection);connection=result.connection;state=result.state;
    $('#server-url').value=connection.url;$('#connection-token').value='';await refresh();await checkSetup();
    toast('Agent connected: '+connection.url);
    api('catalog').then(items=>{catalog=items;populateCatalog();}).catch(error=>toast(`Question list unavailable: ${error.message}`));
    if(extension)chrome.runtime.sendMessage({type:'poll'}).catch(error=>toast(error.message));
  }catch(err){toast(err.message);}
});
function populateCatalog(){const select=$('#contest-questions');if(select)select.innerHTML=catalog.map(p=>`<option value="${esc(p.id)}">${esc(p.title)} — ${esc(p.difficulty)}</option>`).join('');}
$('#refresh').addEventListener('click',refresh);
$('#manual-count').addEventListener('input',()=>{$('#manual-count').value=getManualCount();$('#run-now').textContent=`▶ Solve & submit ${getManualCount()} now`;if(extension)chrome.storage.local.set({manualQuestionCount:getManualCount()});});
$('#run-now').addEventListener('click',async()=>{
  if(busy||manualStarting)return;
  if(!state.config.leetcode?.enabled){await action(()=>api('run',{}));return;}
  if(!extension){toast('Open the Practice Ex. extension in your signed-in browser to solve LeetCode questions');return;}
  const count=getManualCount();
  manualStarting=true;
  manualLaunch={count,account:leetcodeAccount,startedAt:new Date().toISOString()};
  manualProgress.render($('#manual-section'),null,manualLaunch);
  $('#run-now').disabled=true;
  try{
    const result=await chrome.runtime.sendMessage({type:'run-leetcode-now',count});
    if(!result?.ok)throw Error(result?.error||'Could not start');
    if(!result.started)throw Error(result.reason||'A session is already running');
    manualLaunch.id=result.id;
    toast(`Solving and submitting ${count} questions`);
  }catch(error){manualLaunch.error=error.message;manualProgress.render($('#manual-section'),null,manualLaunch);toast(error.message);}
  finally{manualStarting=false;await refresh();}
});
$('#retry-daily').addEventListener('click',async()=>{
  const button=$('#retry-daily');button.disabled=true;
  try{const result=await chrome.runtime.sendMessage({type:'retry-leetcode-today'});if(!result?.ok)throw Error(result?.error||'Could not retry');toast('Preparing today’s drafts again for '+leetcodeAccount);}catch(error){toast(error.message);}finally{button.disabled=false;await refresh();}
});
$('#stop-solving').addEventListener('click',async()=>{
  $('#stop-solving').disabled=true;
  try{const result=await chrome.runtime.sendMessage({type:'stop-leetcode'});if(!result?.ok)throw Error(result?.error||'Could not stop');toast(result.stopped?'Stop requested. No further drafts will be generated.':'No session is running');}catch(error){toast(error.message);}finally{await refresh();}
});
$('#refresh-plan').addEventListener('click',()=>action(()=>api('plan',{})));
$('#refresh-contests').addEventListener('click',async()=>{if(!extension){toast('Open the Practice Ex. extension to refresh contests');return;}try{const result=await chrome.runtime.sendMessage({type:'refresh-leetcode-contests'});if(!result?.ok)throw Error(result?.error||'Contest refresh failed');toast('LeetCode contest timetable refreshed');await refresh();}catch(error){toast(error.message);}});
function renderSubmissionWindow(form){
  const {submissionPacing,submissionGapMinutes,dailyStartTime,dailyQuestionCount}=form.elements;
  const custom=submissionPacing.value==='custom';
  $('#submission-gap-field').hidden=!custom;
  $('#submission-level-field').hidden=submissionPacing.value!=='auto';
  const hint=$('#submission-window');
  hint.textContent='';
  if(!custom||!dailyStartTime.value||!submissionGapMinutes.validity.valid||!dailyQuestionCount.validity.valid)return;
  const [hour,minute]=dailyStartTime.value.split(':').map(Number);
  const end=hour*60+minute+(Number(dailyQuestionCount.value)-1)*Number(submissionGapMinutes.value);
  hint.textContent=end>=1440?'The last slot falls after midnight. Use an earlier start or a shorter gap to fit today’s target.':
    `Earliest last slot: ${String(Math.floor(end/60)).padStart(2,'0')}:${String(end%60).padStart(2,'0')}.`;
}
$('#settings-form').addEventListener('input',e=>renderSubmissionWindow(e.currentTarget));
$('#settings-form').addEventListener('submit',e=>{
  e.preventDefault();
  const f=e.currentTarget,previousTime=state.config.dailyStartTime,previousTimezone=state.config.timezone;
  action(async()=>{
    await api('config',{dailyStartTime:f.elements.dailyStartTime.value,timezone:f.elements.timezone.value,dailyQuestionCount:Number(f.elements.dailyQuestionCount.value),language:f.elements.language.value,maxAttempts:Number(f.elements.maxAttempts.value),dailyTokenBudget:Number(f.elements.dailyTokenBudget.value),autoMode:f.elements.autoMode.checked,reviewBeforeSubmit:f.elements.reviewBeforeSubmit.checked,submissionPacing:f.elements.submissionPacing.value,submissionGapMinutes:Number(f.elements.submissionGapMinutes.value),submissionSkillLevel:f.elements.submissionSkillLevel.value,automaticRetryMinutes:Number(f.elements.automaticRetryMinutes.value),preferQuestionOfTheDay:true,allowedDifficulties:['Easy','Medium','Hard'].filter(d=>f.elements[d].checked),notificationWebhook:f.elements.notificationWebhook.value,leetcode:{enforceUsername:false,browser:f.elements.backgroundBrowser.value}});
    if(!extension)return;
    const scheduleChanged=previousTime!==f.elements.dailyStartTime.value||previousTimezone!==f.elements.timezone.value;
    if(scheduleChanged){
      const local=await chrome.storage.local.get('leetcodeRuns'),runs=local.leetcodeRuns||{},old=liveRun;
      if(old?.mode==='automatic'&&!['completed','review','discovering','running','stopping'].includes(old.status)){
        const archiveId=`automatic-history:${state.today}:${crypto.randomUUID()}`;
        runs[archiveId]={...old,id:archiveId};delete runs[old.id];
        await chrome.storage.local.set({leetcodeRuns:runs});
      }
    }
    let updated;
    try{updated=await chrome.runtime.sendMessage({type:'daily-schedule-updated',previousTime,previousTimezone});}catch{}
    if(!updated?.ok){
      const fallback=await chrome.runtime.sendMessage({type:'poll'}).catch(()=>null);
      if(fallback&&fallback.ok===false)throw Error(fallback.error||'Could not refresh the daily schedule');
    }
  });
});
$('#history').addEventListener('click',e=>{if(e.target.dataset.retry)action(()=>api('retry',{id:e.target.dataset.retry}));});
$('#disconnect').addEventListener('click',async()=>{await saveConnection(null);connection=null;$('#workspace').hidden=true;$('#connect-panel').hidden=false;$('#connection-dot').classList.remove('online');$('#connection-status').textContent='Not connected';});
async function init(){if(extension)await agentConnection.autoConnect().catch(error=>$('#auto-connect-status').textContent=error.message);connection=await loadConnection();if(extension&&!connection&&(await chrome.storage.local.get('autoConnectDisabled')).autoConnectDisabled)$('#auto-connect-status').textContent='Automatic connection is paused. Use Connect automatically to reconnect.';if(!extension){$('#server-url').value=location.origin;$('#auto-connect').hidden=true;$('#auto-connect-status').textContent='Open the Practice Ex. extension for automatic connection. Use Advanced below to connect this web dashboard.';}else{const{manualQuestionCount=2}=await chrome.storage.local.get('manualQuestionCount');$('#manual-count').value=Math.max(1,Math.min(100,Number(manualQuestionCount)||2));}if(connection){await refresh();await checkSetup();api('catalog').then(items=>{catalog=items;populateCatalog();}).catch(error=>toast(`Question list unavailable: ${error.message}`));}if(location.hash==='#contests')document.querySelector('nav [data-page="contests"]')?.click();setInterval(refresh,5000);if(extension)chrome.storage.onChanged.addListener((changes,area)=>{if(area==='local'&&changes.connection){connection=changes.connection.newValue||null;refresh();}else if(area==='local'&&(changes.leetcodeRuns||changes.leetcodeContests))refresh();});}
$('#auto-connect').addEventListener('click',autoConnect);
document.addEventListener('click',async e=>{
  const button=e.target.closest('[data-copy-slug]');if(!button)return;
  const code=button.nextElementSibling?.querySelector('pre')?.textContent;if(!code)return;
  try{await navigator.clipboard.writeText(code);toast('Code copied. Review it on LeetCode before submitting.');}catch{toast('Open Draft solution and copy the code from there.');}
});
$('#check-setup').addEventListener('click',checkSetup);
$('#recover-results').addEventListener('click',async()=>{try{const result=await chrome.runtime.sendMessage({type:'recover-leetcode-results'});if(!result?.ok)throw Error(result?.error||'Could not check pending results');toast('Saved submission results checked. No new submission was sent.');await refresh();}catch(error){toast(error.message);}});
$('#fix-setup').addEventListener('click',()=>document.querySelector('nav [data-page="settings"]').click());
$('#history-filters').addEventListener('input',()=>{document.querySelectorAll('#page-history details[open]').forEach(d=>d.open=false);render();});
init();
