import {retryTime,temporaryFailure} from './retry-policy.js';
// A user-requested retry after increasing the output budget opens one new
// preparation window. Keep cumulative failures and all judged submission limits.
export function repairQotdPreparation(run,config){
  if(!['qotd-needs-repair','question-needs-repair'].includes(run?.reviewReason))return false;
  const task=run.tasks?.find(t=>t.status==='blocked'&&(!run.currentQuestion||t.problem?.titleSlug===run.currentQuestion));
  const limit=config.maxOutputTokens;
  const oldLimit=Math.max(task?.preparationOutputLimit||0,task?.preparationRepairOutputLimit||0);
  const expanded=limit===undefined?oldLimit>0&&!task.preparationRepair?.usesDailyBudget:limit>=8192&&limit>oldLimit;
  if(!task||!/truncat/i.test(task.feedback||'')||failedApproaches(task).length>=(task.approachLimit||APPROACH_LIMIT)||!expanded)return false;
  task.preparationLimit=(task.preparationFailures||0)+APPROACH_LIMIT;
  task.preparationRepairOutputLimit=limit;
  task.preparationRepair={reason:'increased-output-budget',outputLimit:limit,usesDailyBudget:limit===undefined,previousFailures:task.preparationFailures||0};
  return true;
}
function providerConfiguration(config){
  const legacy=(config.providerOrder||[]).map(provider=>[provider,config.models?.[provider]||'']);
  return JSON.stringify(config.modelRouting?[legacy,config.modelEntries||{},config.modelPriorities||{}]:legacy);
}
function exhaustedModels(task){
  const failures=new Map();
  for(const row of task.approachHistory||[]){
    if(!row.provider)continue;
    if(row.status==='rejected')failures.set(row.provider,3);
    if(['syntax-failed','test-failed','repeated'].includes(row.status))failures.set(row.provider,(failures.get(row.provider)||0)+1);
  }
  return [...failures].filter(([,count])=>count>=3).map(([id])=>id);
}
export function repairQuestionForProviderChange(run,config){
  if(!['qotd-needs-repair','question-needs-repair'].includes(run?.reviewReason))return false;
  const task=run.tasks?.find(item=>item.status==='blocked'&&(!run.currentQuestion||item.problem?.titleSlug===run.currentQuestion));
  if(!task)return false;
  const signature=providerConfiguration(config);
  if(task.preparationProviderConfiguration===signature||task.preparationRepairProviderConfiguration===signature)return false;
  // Legacy runs have no configuration snapshot. Coarena is a new provider for
  // those runs, so only its addition establishes a concrete preparation repair.
  if(!config.modelRouting&&!task.preparationProviderConfiguration&&(!(config.providerOrder||[]).includes('coarena')||task.provider==='coarena'))return false;
  if((task.submissionHistory||[]).some(row=>row.status==='unknown')||(task.submissionAttempts||0)>=DAILY_SUBMISSION_LIMIT)return false;
  task.preparationLimit=(task.preparationFailures||0)+APPROACH_LIMIT;
  task.approachLimit=failedApproaches(task).length+APPROACH_LIMIT;
  task.preparationRepairProviderConfiguration=signature;
  delete task.cachedDraft;
  return true;
}
export function manualRetryRun(runs,config,username,now=new Date()){
  if(!config.leetcode?.enabled||!username)return null;
  const date=localClock(config.timezone,now).date,ancestors=new Set(Object.values(runs).map(r=>r.resumedFrom).filter(Boolean));
  return Object.values(runs).filter(r=>r.mode==='manual'&&r.date===date&&r.username?.toLowerCase()===username.toLowerCase()&&!ancestors.has(r.id)&&r.status==='retrying'&&!r.reviewRequired&&Date.parse(r.nextRetryAt)<=now.getTime())
    .sort((a,b)=>(b.startedAt||'').localeCompare(a.startedAt||''))[0]||null;
}
export function unresolvedSubmission(runs,username,titleSlug){
  const rows=Object.values(runs).filter(run=>run.username?.toLowerCase()===username?.toLowerCase()).flatMap(run=>(run.tasks||[]).filter(task=>task.problem?.titleSlug===titleSlug).map(task=>({task,date:run.date})));
  const keys=(record,date)=>[record.submissionId?'id:'+record.submissionId:'',record.fingerprint&&record.at?`${date}:${record.at}:${record.fingerprint}`:''].filter(Boolean);
  const resolved=new Set(rows.flatMap(({task,date})=>(task.submissionHistory||[]).filter(r=>['accepted','rejected'].includes(r.status)).flatMap(r=>keys(r,date))));
  return rows.find(({task,date})=>{
    const record=task.submissionHistory?.at(-1);
    if(record?.status==='unknown')return !keys(record,date).some(key=>resolved.has(key));
    return !record&&(task.status==='submitting'||task.status==='blocked'&&/may have been sent before restart/i.test(task.feedback||''));
  })?.task;
}

const TERMINAL = new Set(['completed', 'prepared', 'review', 'failed', 'blocked', 'stopped', 'interrupted','waiting','retrying']);
const ACTIVE = new Set(['discovering', 'running', 'stopping']);
const DAILY_SUBMISSION_LIMIT = 3;
const APPROACH_LIMIT = 3;
const DAILY_SKIP_LIMIT = 3;
const codeFingerprint = code => {
  const normalized=String(code||'').trim().replace(/\r\n/g,'\n');
  let hash=2166136261;
  for(let i=0;i<normalized.length;i++)hash=Math.imul(hash^normalized.charCodeAt(i),16777619);
  return `${normalized.length}:${hash>>>0}`;
};
export const hasAcceptedQotd = run => (run?.tasks||[]).some(t=>t.problem?.selection==='QOTD'&&t.status==='accepted');
export const qotdSatisfied=run=>hasAcceptedQotd(run)||run?.qotdDisposition==='already-accepted';
const failedApproaches=task=>(task.approachHistory||[]).filter(row=>row.approach&&row.approach!=='unlabelled'&&['syntax-failed','test-failed','rejected'].includes(row.status));
function approachHistory(tasks){
  const records=new Map();for(const task of tasks)for(const row of task.approachHistory||[]){const key=row.status==='repeated'?`repeat:${row.provider}:${row.fingerprint}:${row.sequence}`:row.fingerprint;const old=records.get(key);if(!old||row.status!=='prepared')records.set(key,structuredClone(row));}return [...records.values()];
}
export function skippedDailyQuestions(runs,date,username){
  return new Set(Object.values(runs).filter(r=>r.mode==='automatic'&&r.date===date&&r.username?.toLowerCase()===username?.toLowerCase()).flatMap(r=>(r.tasks||[]).filter(t=>['three-approaches-failed','draft-preparation-failed'].includes(t.skipReason)).map(t=>t.problem?.titleSlug)).filter(Boolean));
}
export const automaticRunKey = (date, username) => username ? `automatic:${date}:${username.toLowerCase()}` : date;
export function dailyRunForAccount(runs, date, username) {
  if (!username) return runs[date] || null;
  return runs[automaticRunKey(date, username)] ||
    (runs[date]?.username?.toLowerCase() === username.toLowerCase() ? runs[date] : null);
}
export function latestArchivedAutomaticRun(runs,date,username) {
  if(!username)return null;
  return Object.values(runs).filter(run=>run.mode==='automatic'&&run.date===date&&
    run.username?.toLowerCase()===username.toLowerCase()&&run.id?.startsWith('automatic-history:')&&
    ['failed','blocked','waiting','retrying','interrupted','review','prepared','completed'].includes(run.status))
    .sort((a,b)=>(b.finishedAt||b.startedAt||'').localeCompare(a.finishedAt||a.startedAt||''))[0]||null;
}

// Keep the old attempt in history, but free today's date key when the user
// deliberately moves the schedule after a stopped/failed automatic test.
export function archiveRetryableAutomaticRun(runs, date, archiveId, allottedCount=null) {
  const run = runs[date];
  if (!run || run.mode !== 'automatic' || ACTIVE.has(run.status)) return false;
  const accepted=(run.tasks||[]).filter(t=>t.status==='accepted').length;
  const target=allottedCount??run.target;
  if(run.status==='review'&&Number.isInteger(target)&&accepted>=target&&qotdSatisfied(run))return false;
  if(['completed','prepared'].includes(run.status)&&!(Number.isInteger(allottedCount)&&(accepted<allottedCount||!qotdSatisfied(run))))return false;
  runs[archiveId] = {...run, id: archiveId};
  delete runs[date];
  return true;
}

export function shouldRetryForLaterSchedule(run, config, now = new Date()) {
  if (!run || run.mode !== 'automatic' || ['completed','prepared','review'].includes(run.status) || ACTIVE.has(run.status) || !run.startedAt) return false;
  const current = localClock(config.timezone, now);
  const started = localClock(config.timezone, new Date(run.startedAt));
  return started.date === current.date && started.time < config.dailyStartTime && current.time >= config.dailyStartTime;
}

function forbiddenRetryAt(now,task,retryAt){
  const failures=(task.preflightAccessFailures||0)+(task.submitAccessFailures||0);
  const delay=(failures>1?60:15)*60000;
  return new Date(Math.max(now+delay,Date.parse(retryAt||'')||0)).toISOString();
}

function scheduleForbiddenPreflight(run,task,now,retryAt){
  task.preflightAccessFailures=(task.preflightAccessFailures||0)+1;
  task.status='retrying';
  run.nextRetryAt=forbiddenRetryAt(now,task,retryAt);
}

export function recoverBlockedPreflight(run,now=Date.now()){
  if(run?.mode!=='automatic'||run.status!=='blocked'||!run.reviewRequired||run.reviewReason)return false;
  const task=run.tasks?.find(t=>t.status==='blocked'&&t.problem?.titleSlug===run.currentQuestion);
  if(!task||!/^Pre-submit check unavailable: LeetCode Run Code (?:result )?unavailable \(403\); no judged submission was sent$/.test(task.feedback||''))return false;
  if(run.tasks.some(t=>t.submissionHistory?.some(row=>row.status==='unknown')))return false;
  scheduleForbiddenPreflight(run,task,now);
  run.status='retrying';
  delete run.reviewRequired;
  return true;
}

export function recoverRefusedSubmission(run,now=Date.now()){
  if(run?.mode!=='automatic'||run.status!=='blocked'||run.reviewReason!=='uncertain-submission')return false;
  const task=run.tasks?.find(t=>t.status==='blocked'&&t.problem?.titleSlug===run.currentQuestion);
  if(!task||task.feedback!=='Submission result uncertain: LeetCode submission failed (403)'||task.submissionId)return false;
  const record=task.submissionHistory?.at(-1);
  // The old bridge emitted this exact message only for a refusal of the POST.
  // A timeout or error while reading a judge result must retain its guard.
  if(!record?.fingerprint||record.status!=='unknown'||record.submissionId||
    task.submittedCodeFingerprints?.at(-1)!==record.fingerprint||
    run.tasks.some(t=>t.submissionHistory?.some(row=>row!==record&&row.status==='unknown')))return false;
  task.submissionHistory.pop();
  task.submittedCodeFingerprints.pop();
  task.submissionAttempts=Math.max(0,(task.submissionAttempts||0)-1);
  task.submitAccessFailures=(task.submitAccessFailures||0)+1;
  task.status=run.status='retrying';
  task.feedback='LeetCode refused the submission request (403). Retrying the same question after cooldown.';
  run.nextRetryAt=forbiddenRetryAt(Date.parse(record.at)||now,task);
  delete run.reviewRequired;
  delete run.reviewReason;
  delete run.nextResultCheckAt;
  return true;
}

const submissionGaps={
  beginner:{Easy:30,Medium:45,Hard:60},
  intermediate:{Easy:20,Medium:35,Hard:50},
  advanced:{Easy:15,Medium:25,Hard:40}
};

function submissionGap(config,difficulty){
  if(config.submissionPacing==='custom')return config.submissionGapMinutes;
  const gaps=submissionGaps[config.submissionSkillLevel]||submissionGaps.intermediate;
  return gaps[difficulty]||gaps.Medium;
}

function lastJudgedSubmissionAt(runs){
  return runs.flatMap(run=>run.tasks||[]).reduce((latest,task)=>{
    for(const row of task.submissionHistory||[]){
      if(row.status==='accepted'||row.status==='rejected')latest=Math.max(latest,Date.parse(row.at)||0);
    }
    if(task.status==='accepted'&&!task.submissionHistory?.some(row=>row.status==='accepted')){
      latest=Math.max(latest,Date.parse(task.completedAt)||0);
    }
    return latest;
  },0);
}

export function automaticRetryDecision(run, config, now = new Date()) {
  const clock = localClock(config.timezone, now);
  if (!config.autoMode || !config.leetcode?.enabled) return {due:false, reason:'Auto Mode is off'};
  if (clock.time < config.dailyStartTime) return {due:false, reason:`Scheduled for ${config.dailyStartTime}`};
  if (!run) return {due:true, reason:'Scheduled time passed; starting now'};
  if (run.reviewRequired&&['qotd-needs-repair','question-needs-repair'].includes(run.reviewReason)) return {due:false,reason:'This question remains pending. Repair the reported draft failure and use Retry today; judged submission limits still apply.'};
  if (run.reviewRequired) return {due:false, reason:run.reviewReason==='daily-skip-limit'?'Three questions were skipped today; automatic work is paused. Check the notification.':'Submission safety needs attention; review this question before trying again'};
  if ((run.tasks || []).filter(t=>t.status==='accepted').length >= config.dailyQuestionCount&&qotdSatisfied(run)) return {due:false, reason:'Daily target completed'};
  if (['review','prepared','completed'].includes(run.status)) return {due:true,reason:'The full daily allotment still needs accepted results; resuming remaining questions.'};
  if (ACTIVE.has(run.status)) return {due:false, reason:'Daily run is in progress'};
  if (run.status === 'stopped') return {due:false, reason:'Stopped manually; use Retry today to resume'};
  if (!['failed','blocked','waiting','retrying','interrupted'].includes(run.status)) return {due:false, reason:'Daily run is already scheduled'};
  if (run.nextSubmissionAt && now < new Date(run.nextSubmissionAt)) {
    return {due:false,reason:'Next submission scheduled',nextAt:run.nextSubmissionAt};
  }
  const oldSessionBudget=(run.tasks||[]).some(task=>task.status==='blocked'&&/^Session budget reached:/i.test(task.feedback||''));
  if(oldSessionBudget&&config.sessionTokenBudget===undefined&&config.maxSessionCalls===undefined){
    return {due:true,reason:'The previous session budget was removed; resuming today’s run'};
  }
  if (run.status === 'interrupted') return {due:true, reason:'Interrupted run found; resuming after browser restart'};
  const nextAt=run.nextRetryAt || (run.finishedAt?new Date(new Date(run.finishedAt).getTime()+(config.automaticRetryMinutes||60)*60000).toISOString():'');
  return !nextAt || now >= new Date(nextAt)
    ? {due:true, reason:'Scheduled retry is due', nextAt}
    : {due:false, reason:`Retry at ${new Intl.DateTimeFormat('en-IN',{timeZone:config.timezone,hour:'2-digit',minute:'2-digit'}).format(new Date(nextAt))}`, nextAt};
}

export function nextHourlyRetryAt(config, now = new Date()) {
  const clock=localClock(config.timezone,now);
  const minutes=clock.time.split(':').map(Number),start=config.dailyStartTime.split(':').map(Number);
  const elapsed=minutes[0]*60+minutes[1]-start[0]*60-start[1];
  const interval=config.automaticRetryMinutes||60;
  const untilNext=elapsed<0?-elapsed:interval-elapsed%interval;
  return new Date(now.getTime()-now.getSeconds()*1000-now.getMilliseconds()+untilNext*60000).toISOString();
}

export function localClock(timeZone, now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
    minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(now).filter(p => p.type !== 'literal').map(p => [p.type, p.value]));
  return {date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}`};
}
export function readinessTarget(config,now=new Date()){
  const clock=localClock(config.timezone,now),current=Number(clock.time.slice(0,2))*60+Number(clock.time.slice(3)),start=Number(config.dailyStartTime.slice(0,2))*60+Number(config.dailyStartTime.slice(3));
  const until=(start-current+1440)%1440;
  if(until>0&&until<=10&&current>start)return new Date(Date.parse(clock.date+'T00:00:00Z')+86400000).toISOString().slice(0,10);
  return current>=start-10?clock.date:null;
}

export function loginPrecheckDue(config, now = new Date(), lastCheckAt = 0) {
  if (!config.autoMode || !config.leetcode?.enabled) return false;
  const clock=localClock(config.timezone,now);
  const [hour,minute]=clock.time.split(':').map(Number);
  const [startHour,startMinute]=config.dailyStartTime.split(':').map(Number);
  const minutesUntilStart=startHour*60+startMinute-hour*60-minute;
  if(minutesUntilStart<1||minutesUntilStart>10)return false;
  if(!lastCheckAt)return true;
  const last=localClock(config.timezone,new Date(lastCheckAt));
  return last.date!==clock.date||last.time<clock.time&&
    (startHour*60+startMinute-Number(last.time.slice(0,2))*60-Number(last.time.slice(3)))>10;
}

// Daily runs retain the date key for compatibility. Each manual click has a
// separate key and cannot replace the automatic daily result.
export class LeetCodeRunner {
  constructor(io) { this.io = io; this.active = null; }

  async recover(retryResults=false,username='') {
    const runs = await this.io.load();
    for (const run of Object.values(runs)) {
      if(username&&run.username?.toLowerCase()!==username.toLowerCase())continue;
      if (!ACTIVE.has(run.status)&&!(retryResults&&(run.tasks||[]).some(t=>['blocked','stopped','waiting','retrying'].includes(t.status)&&t.submissionId&&t.submissionHistory?.at(-1)?.status==='unknown'))) continue;
      const wasStopped=run.status==='stopped';
      run.status = wasStopped?'stopped':'interrupted';
      const uncertain=run.reviewReason==='uncertain-submission'||(run.tasks||[]).some(t=>t.submissionId&&t.submissionHistory?.at(-1)?.status==='unknown');
      run.feedback = 'Browser restarted during this session. Automatic work will resume after the next poll.';
      for (const task of run.tasks || []) {
        let recoveryRetryAt='';
        if((task.status==='submitting'||retryResults&&['blocked','stopped','waiting','retrying'].includes(task.status)&&task.submissionId&&task.submissionHistory?.at(-1)?.status==='unknown')&&this.io.result){
          const record=task.submissionHistory?.at(-1);
          // Older runs could save the ID only on the task. Trust it only
          // when there is no previous attempt it could belong to.
          const submissionId=record?.submissionId||
            ((task.submissionHistory?.length||0)<=1?task.submissionId:null);
          if(!submissionId)delete task.submissionId;
          if(submissionId){
            try{
              const judged=await this.io.result(submissionId,run.username,task);
              task.submissionId=submissionId;
              task.status=judged.accepted?'accepted':'failed';task.feedback=judged.feedback||'';
              if(judged.accepted)task.completedAt=this.io.now().toISOString();
              if(record){record.status=judged.accepted?'accepted':'rejected';record.submissionId=task.submissionId;}
              const attempt=task.approachHistory?.find(a=>a.fingerprint===record?.fingerprint);if(attempt)attempt.status=judged.accepted?'accepted':'rejected';
              continue;
            }catch(error){task.feedback='Result recovery needs attention: '+error.message;recoveryRetryAt=temporaryFailure(error)?retryTime(error,this.io.now().getTime()):'';}
          }else task.feedback='Submission may have been sent before restart. Check LeetCode submission history before retrying.';
          task.status=wasStopped?'stopped':'blocked';run.status=wasStopped?'stopped':'blocked';run.reviewRequired=true;run.nextResultCheckAt=recoveryRetryAt||new Date(this.io.now().getTime()+5*60000).toISOString();continue;
        }
        if (['solving', 'drafting', 'checking', 'testing', 'submitting'].includes(task.status)) task.status = 'interrupted';
      }
      if(uncertain&&!run.tasks.some(t=>t.submissionHistory?.at(-1)?.status==='unknown'||t.status==='blocked')){delete run.reviewRequired;delete run.reviewReason;delete run.nextResultCheckAt;}
      if(run.target&&run.tasks.filter(t=>t.status==='accepted').length===run.target&&(run.mode==='manual'||qotdSatisfied(run))){run.status='completed';delete run.reviewRequired;run.finishedAt=this.io.now().toISOString();run.feedback='Recovered LeetCode results after browser restart';}
      await this.io.save(run);
    }
    for(const run of Object.values(runs)){
      if(username&&run.username?.toLowerCase()!==username.toLowerCase())continue;
      if(run.reviewReason!=='uncertain-submission')continue;
      let changed=false;
      for(const task of run.tasks||[])if(task.status==='blocked'&&/^An earlier submission result/.test(task.feedback||'')&&!unresolvedSubmission(runs,run.username,task.problem?.titleSlug)){
        task.status='interrupted';task.feedback='Earlier judge result was recovered. Remaining work can resume.';changed=true;
      }
      if(changed&&!run.tasks.some(t=>t.status==='blocked')){run.status='interrupted';delete run.reviewRequired;delete run.reviewReason;delete run.nextResultCheckAt;await this.io.save(run);}
    }
  }
  async recordSubmission(slug,submissionId,username){
    const run=this.currentRun;
    if(!run||run.username?.toLowerCase()!==username?.toLowerCase())throw Error('Submission account does not match the active run');
    const task=run.tasks.find(t=>t.problem.titleSlug===slug&&t.status==='submitting');
    if(!task||!/^[a-zA-Z0-9_-]+$/.test(submissionId))throw Error('No matching active submission');
    task.submissionId=submissionId;
    if(task.submissionHistory?.length)task.submissionHistory.at(-1).submissionId=submissionId;
    await this.io.save(run);
  }

  start(config, manual = false, requestedCount = 2, accountUsername = '', requestedSlug = '', resumeTasks = [], retryNumber = 1) {
    if (this.active) return {started: false, reason: 'A session is already running', id: this.active.id};
    if (!config.leetcode?.enabled) throw Error('Enable LeetCode browser mode first');
    if (requestedSlug && (!manual || !/^[a-z0-9-]+$/.test(requestedSlug))) throw Error('Invalid current LeetCode question');
    const manualTarget = Math.max(1, Math.min(100, Math.trunc(Number(requestedCount) || 2)));
    const clock = localClock(config.timezone, this.io.now());
    const id = manual ? `manual:${clock.date}:${this.io.uuid()}` : automaticRunKey(clock.date, accountUsername);
    const controller = new AbortController();
    const active = {id, stop: false, controller};
    this.active = active; // Lock before any asynchronous operation.
    this.done = this.execute(config, manual, clock, active, manualTarget, accountUsername, requestedSlug, resumeTasks, retryNumber).finally(() => {
      if (this.active === active) this.active = null;
      if(this.currentRun?.id===active.id)this.currentRun=null;
    });
    // Keep failures from becoming unhandled if the dashboard has already closed.
    this.done.catch(() => {});
    return {started: true, id};
  }

  stop() {
    if (!this.active) return {stopped: false};
    this.active.stop = true;
    this.active.controller.abort();
    // A submission already sent to LeetCode is polled to a final result. No new
    // generation or submission may begin after this flag has been set.
    return {stopped: true, id: this.active.id};
  }

  async execute(config, manual, clock, active, manualTarget, accountUsername, requestedSlug = '', resumeTasks = [], retryNumber = 1) {
    let run;
    try {
      const runs = await this.io.load();
      if (!manual && (!config.autoMode || clock.time < config.dailyStartTime || TERMINAL.has(dailyRunForAccount(runs,clock.date,accountUsername)?.status))) return;
      const resumedIds=new Set(Object.values(runs).map(r=>r.resumedFrom).filter(Boolean));
      const previousManual=manual&&accountUsername?Object.values(runs)
        .filter(r=>!resumedIds.has(r.id)&&(r.requestedSlug||'')===requestedSlug&&r.mode==='manual'&&r.date===clock.date&&r.username?.toLowerCase()===accountUsername.toLowerCase()&&r.target===manualTarget&&['blocked','retrying','waiting','interrupted','failed',...(!config.reviewBeforeSubmit?['review']:[])].includes(r.status))
        .sort((a,b)=>(b.startedAt||'').localeCompare(a.startedAt||''))[0]:null;
      const manualResume=(previousManual?.tasks||[]).filter(task=>task.status==='accepted'||String(task.problem?.status).toLowerCase()!=='ac').map(task=>{
        if(task.status==='accepted'||config.reviewBeforeSubmit&&task.status==='review')return structuredClone(task);
        return {...structuredClone(task),status:'pending',attempts:0,submissionAttempts:0,submissionHistory:[],submittedCodeFingerprints:[],
          cachedDraft:task.solution?.code&&task.verification?.ok?{...task.solution,provider:task.provider}:null};
      });
      const acceptedResume=structuredClone(resumeTasks).filter(t=>t.status==='accepted');
      const resumeLimit=config.dailyQuestionCount;
      run = {id: active.id, date: clock.date, mode: manual ? 'manual' : 'automatic',
        target: requestedSlug ? 1 : manual ? manualTarget : config.dailyQuestionCount, status: 'discovering',
        startedAt: this.io.now().toISOString(), username:accountUsername, retryNumber, timezone:config.timezone,
        tasks: manual ? manualResume : acceptedResume.slice(0,resumeLimit),resumedFrom:previousManual?.id||'',requestedSlug,reviewBeforeSubmit:!!config.reviewBeforeSubmit};
      const previousDaily=accountUsername?Object.values(runs).filter(r=>r.mode==='automatic'&&r.date===clock.date&&r.username?.toLowerCase()===accountUsername.toLowerCase()):[];
      const modelRouting=config.modelRouting===true;
      const modelAttemptLimit=3*(3+Object.keys(config.modelEntries||{}).length);
      const paced=!manual&&['auto','custom'].includes(config.submissionPacing);
      let lastSubmissionAt=paced?lastJudgedSubmissionAt([...previousDaily,run]):0;
      run.qotdDisposition=previousDaily.find(r=>r.qotdDisposition==='already-accepted')?.qotdDisposition||'';
      const skipped=skippedDailyQuestions(runs,clock.date,accountUsername);run.skipCount=skipped.size;
      this.currentRun=run;
      await this.io.save(run);
      if (active.stop) return await this.finishStopped(run);
      if(!manual&&skipped.size>=DAILY_SKIP_LIMIT){run.status='blocked';run.reviewRequired=true;run.reviewReason='daily-skip-limit';run.feedback='Three questions were skipped today. No more replacements are allowed; review is needed.';await this.io.save(run);await this.notifySummary(run);return run;}
      const accountRuns = Object.values(runs).filter(r => !accountUsername || r.username?.toLowerCase() === accountUsername.toLowerCase());
      // Extension storage can return archived run keys in any order.
      const todayRuns=accountRuns.filter(r=>r.date===clock.date).sort((a,b)=>
        (a.startedAt||'').localeCompare(b.startedAt||'')||(a.retryNumber||0)-(b.retryNumber||0));
      const priorTasksFor = slug => todayRuns.flatMap(r=>r.tasks||[]).filter(t=>t.problem?.titleSlug===slug);
      const excludeSlugs = new Set(accountRuns.flatMap(r =>
        (r.tasks || []).filter(t=>!(r.date===clock.date&&['pending','queued'].includes(t.status)&&!t.attempts&&!t.submissionAttempts&&!t.submissionHistory?.length)).map(t => t.problem?.titleSlug)).filter(Boolean));
      const acceptedTodaySlugs = new Set(accountRuns.filter(r=>r.date===clock.date).flatMap(r=>
        (r.tasks||[]).filter(t=>t.status==='accepted').map(t=>t.problem?.titleSlug)).filter(Boolean));
      const retrySlugs=!manual?[...new Set(previousDaily.sort((a,b)=>(b.finishedAt||b.startedAt||'').localeCompare(a.finishedAt||a.startedAt||'')).flatMap(r=>(r.tasks||[]).filter(t=>t.status!=='accepted'&&!t.skipReason&&!acceptedTodaySlugs.has(t.problem?.titleSlug)).map(t=>t.problem?.titleSlug)).filter(Boolean))]:[];
      const completedCount = accountRuns.reduce((n, r) =>
        n + (r.tasks || []).filter(t => t.status === 'accepted').length, 0);
      const discoverMore = async (count, preferQuestionOfTheDay, replacement=false) => {
        const easyOnly=replacement||!manual&&skipped.size>0&&qotdSatisfied(run);
        const requireQotd=!manual&&!qotdSatisfied(run)&&!run.tasks.some(t=>t.problem?.selection==='QOTD');
        const discovered = await this.io.discover({username: accountUsername, count,
          enforceUsername: !!accountUsername, adaptivePractice:!easyOnly&&config.adaptivePractice,timezone:config.timezone,
          language: config.language, allowedDifficulties:easyOnly?['Easy']:config.allowedDifficulties,
          preferQuestionOfTheDay:easyOnly?false:preferQuestionOfTheDay, requireQotd:easyOnly?false:requireQotd, skipAcceptedQotd:true, untouchedOnly:true, selectionMode:easyOnly?'random':manual?'roadmap':'random', requestedSlug:replacement?'':requestedSlug,
          retrySlugs:replacement?[]:retrySlugs.filter(slug=>!skipped.has(slug)&&!run.tasks.some(t=>t.problem.titleSlug===slug)),excludeSlugs:[...excludeSlugs], acceptedTodaySlugs:[...acceptedTodaySlugs], completedCount});
        if (active.stop) return false;
        if (accountUsername && discovered.username.toLowerCase() !== accountUsername.toLowerCase()) throw Error('LeetCode account changed during this run. Retry with the account currently signed in.');
        run.username = discovered.username;
        if(discovered.qotdNote)run.selectionNote=discovered.qotdNote;
        if(discovered.qotdAlreadyAccepted&&!hasAcceptedQotd(run)){run.qotdDisposition='already-accepted';run.qotdEvidence={titleSlug:discovered.qotdAlreadyAccepted,verifiedAt:this.io.now().toISOString()};}
        const fresh = [];
        for (const problem of discovered.questions || []) {
          if (easyOnly&&(problem.difficulty!=='Easy'||problem.status==='ac'))continue;
          if ((!requestedSlug&&String(problem?.status).toLowerCase()==='ac') || !problem?.titleSlug || (skipped.has(problem.titleSlug)&&problem.selection!=='QOTD') || run.tasks.some(task => task.problem.titleSlug === problem.titleSlug) ||
            fresh.some(item => item.titleSlug === problem.titleSlug)) continue;
          if (requestedSlug !== problem.titleSlug && excludeSlugs.has(problem.titleSlug) &&
            !(problem.selection==='RETRY'&&retrySlugs.includes(problem.titleSlug))&&!(problem.selection==='QOTD'&&(!manual||!acceptedTodaySlugs.has(problem.titleSlug)))&&!(problem.selection==='REVISION'&&!acceptedTodaySlugs.has(problem.titleSlug))) continue;
          fresh.push(problem);
        }
        for (const problem of fresh.slice(0, replacement?count:run.target-run.tasks.filter(t=>t.status!=='skipped').length)) {
          excludeSlugs.add(problem.titleSlug);
          const prior=problem.selection==='QOTD'&&problem.alreadyAcceptedToday?accountRuns.flatMap(r=>r.date===clock.date?r.tasks||[]:[]).find(t=>t.status==='accepted'&&t.problem?.titleSlug===problem.titleSlug):null;
          const previousTasks=priorTasksFor(problem.titleSlug),previous=previousTasks.at(-1);
          const cached=!(previous?.preparationRepairProviderConfiguration===providerConfiguration(config)&&previous?.preparationProviderConfiguration!==providerConfiguration(config))&&previous?.solution&&previous.verification?.ok&&!previousTasks.some(t=>(t.submittedCodeFingerprints||[]).includes(codeFingerprint(previous.solution.code)))&&['review','retrying','waiting','blocked','interrupted','stopped'].includes(previous.status);
          run.tasks.push(prior?{...structuredClone(prior),problem,status:'accepted'}:{problem,status:'pending',attempts:0,approachHistory:approachHistory(previousTasks),preparationFailures:Math.max(0,...previousTasks.map(t=>t.preparationFailures||0)),preparationLimit:Math.max(APPROACH_LIMIT,...previousTasks.map(t=>t.preparationLimit||0)),approachLimit:Math.max(APPROACH_LIMIT,...previousTasks.map(t=>t.approachLimit||0)),preparationProviderConfiguration:previous?.preparationProviderConfiguration,preparationRepairProviderConfiguration:previous?.preparationRepairProviderConfiguration,preparationRepairOutputLimit:Math.max(0,...previousTasks.map(t=>t.preparationRepairOutputLimit||0)),preparationRepair:previousTasks.findLast(t=>t.preparationRepair)?.preparationRepair,preflightCheckpoint:cached?previous.preflightCheckpoint:null,preflightAccessFailures:previous?.preflightAccessFailures||0,submitAccessFailures:previous?.submitAccessFailures||0,feedback:previous?.feedback&&previous.status!=='queued'?`Previous attempt: ${previous.feedback}${previous.solution?.code?'\nPrevious draft:\n'+previous.solution.code.slice(0,3000):''}`:'',previousProvider:previous?.provider,resumeModel:previous?.resumeModel,cachedDraft:cached?{...previous.solution,provider:previous.provider}:null});
        }
        if (!fresh.length) return false;
        await this.io.save(run);
        return true;
      };
      for (let pass = 0; run.tasks.length < run.target && pass < 3; pass++) {
        const found = await discoverMore(run.target - run.tasks.length,
          !requestedSlug && pass === 0 && (manual?config.preferQuestionOfTheDay:true));
        if (!found) break;
      }
      if(!manual&&!qotdSatisfied(run)&&!run.tasks.some(t=>t.problem?.selection==='QOTD'))throw Error('QOTD was not selected; daily target will retry instead of counting random questions');
      if (!run.tasks.length) throw Error('No eligible LeetCode question found');
      if (active.stop) return await this.finishStopped(run);
      if(!manual)run.tasks.sort((a,b)=>Number(b.problem?.selection==='QOTD')-Number(a.problem?.selection==='QOTD'));
      run.status = 'running';
      await this.io.save(run);
      for (const task of run.tasks) {
        if(run.tasks.filter(t=>t.status==='accepted').length>=run.target)break;
        if(task.status==='accepted'||task.status==='skipped'||manual&&config.reviewBeforeSubmit&&task.status==='review')continue;
        run.currentQuestion=task.problem.titleSlug;
        const reviewTask=config.reviewBeforeSubmit&&manual;
        const uncertain=unresolvedSubmission(runs,run.username,task.problem.titleSlug);
        if(uncertain){
          task.status='blocked';task.feedback='An earlier submission result is still unknown. Recover its judge result or check LeetCode submission history before retrying.';
          run.reviewRequired=true;run.reviewReason='uncertain-submission';await this.io.save(run);break;
        }
        const priorTasks=priorTasksFor(task.problem.titleSlug);
        const priorSubmissionKeys=new Set(priorTasks.flatMap(t=>(t.submissionHistory||[]).map(a=>
          a.submissionId?`id:${a.submissionId}`:`attempt:${a.at}:${a.fingerprint}`)));
        const legacySubmissions=priorTasks.filter(t=>!t.submissionHistory?.length).reduce((total,t)=>total+Math.max(0,Number(t.submissionAttempts??t.attempts)||0),0);
        const priorSubmissions=priorSubmissionKeys.size+legacySubmissions;
        const submittedCodes=new Set(priorTasks.flatMap(t=>t.submittedCodeFingerprints||[]));
        task.submissionAttempts ||= 0;
        task.submittedCodeFingerprints ||= [];
        while (task.status !== 'accepted' && task.attempts < (modelRouting?modelAttemptLimit:manual?config.maxAttempts:Math.max(3,config.maxAttempts))) {
          if (active.stop) return await this.finishStopped(run);
          if(!manual&&!modelRouting&&(failedApproaches(task).length>=(task.approachLimit||APPROACH_LIMIT)||(task.preparationFailures||0)>=(task.preparationLimit||APPROACH_LIMIT)))break;
          if(!reviewTask&&priorSubmissions+task.submissionAttempts>=DAILY_SUBMISSION_LIMIT){
            task.status='failed';task.feedback=`Submission safety limit (${DAILY_SUBMISSION_LIMIT} per question per day) reached. Review the solution before another submission.`;
            run.reviewRequired=true;break;
          }
          if(paced&&lastSubmissionAt){
            const nextAt=lastSubmissionAt+submissionGap(config,task.problem.difficulty)*60000;
            if(nextAt>this.io.now().getTime()){
              run.status='retrying';
              run.nextSubmissionAt=run.nextRetryAt=new Date(nextAt).toISOString();
              run.finishedAt=this.io.now().toISOString();
              for(const pending of run.tasks)if(pending.status==='pending')pending.status='queued';
              await this.io.save(run);
              return run;
            }
          }
          if (accountUsername && this.io.session && (await this.io.session()).toLowerCase() !== accountUsername.toLowerCase()) throw Error('LeetCode account changed during this run. Retry with the account currently signed in.');
          const cachedDraft=task.cachedDraft;delete task.cachedDraft;
          if(!cachedDraft)task.attempts++;else task.reusedDrafts=(task.reusedDrafts||0)+1;
          task.status = 'drafting';
          await this.io.save(run);
          if (active.stop) return await this.finishStopped(run);
          let solution;
          if(config.maxOutputTokens!==undefined)task.preparationOutputLimit=config.maxOutputTokens;
          task.preparationProviderConfiguration=providerConfiguration(config);
          try {
            const rejectedCode=modelRouting||task.submittedCodeFingerprints.length?task.solution?.code:'';
            const feedback=rejectedCode?`${task.feedback}\nPreviously rejected code (do not repeat):\n${rejectedCode.slice(0,3000)}`:task.feedback;
            solution = cachedDraft||await this.io.solve(task.problem, feedback, active.controller.signal,
              modelRouting?'':task.attempts>1?task.provider:task.previousProvider||'',run.id,{username:run.username,automatic:!manual,excludedModels:modelRouting?exhaustedModels(task):undefined,preferredModel:modelRouting?task.provider||task.previousProvider:undefined,resumeModel:task.resumeModel,attemptPlan:{number:failedApproaches(task).length+1,priorApproaches:failedApproaches(task).map(r=>r.approach)}});
            if (active.stop) return await this.finishStopped(run);
            delete task.resumeModel;
            task.provider = solution.provider;
            task.solution = {code: solution.code, explanation: solution.explanation, complexity: solution.complexity,approach:solution.approach||'',testCases:solution.testCases||[]};
          } catch (error) {
            if (active.stop) return await this.finishStopped(run);
            task.feedback = error.message;
            task.status = 'pending';
            task.resumeModel=error.resumeModel;
            // The server's error kind is authoritative: transport failures can also mention
            // JSON, while invalid model output can contain words such as "network".
            task.retryKind=error.kind==='output'?'solution':['key','quota','request'].includes(error.kind)?'provider':temporaryFailure(error)?'network':/key|quota|budget/i.test(error.message)?'provider':/login|session|csrf|account/i.test(error.message)?'login':/rate|429|temporary|unavailable|network|timed out|timeout|connection/i.test(error.message)?'network':'solution';
            if (task.retryKind!=='solution'||/contest.*is live/i.test(error.message)) {
              task.status = task.retryKind==='network'?'retrying':'blocked';
              if(task.status==='retrying')run.nextRetryAt=retryTime(error,this.io.now().getTime());
              break;
            }
            task.preparationFailures=(task.preparationFailures||0)+1;
            if(modelRouting&&(error.message==='All enabled models reached their attempt limit for this question'||task.preparationFailures>=APPROACH_LIMIT)){
              task.status='blocked';run.reviewRequired=true;run.reviewReason=task.problem.selection==='QOTD'?'qotd-needs-repair':'question-needs-repair';
              await this.io.save(run);break;
            }
            await this.io.save(run);
            continue;
          }
          const approach=String(solution.approach||'').trim().toLowerCase().replace(/\s+/g,' ').slice(0,160)||'unlabelled',draftFingerprint=codeFingerprint(solution.code);
          task.approachHistory||=[];
          if(!manual&&task.approachHistory.filter(row=>['syntax-failed','test-failed','rejected'].includes(row.status)).some(row=>row.fingerprint===draftFingerprint||row.approach===approach||approach==='unlabelled')){
            task.feedback='Choose a genuinely different algorithm, name it in approach, and change the code. Previously failed approaches: '+failedApproaches(task).map(r=>r.approach).join(', ');
            if(modelRouting)task.approachHistory.push({approach,fingerprint:draftFingerprint,provider:task.provider,status:'repeated',sequence:task.approachHistory.length,at:this.io.now().toISOString()});
            task.repeatedApproaches=(task.repeatedApproaches||0)+1;task.status='pending';await this.io.save(run);
            task.preparationFailures=(task.preparationFailures||0)+1;await this.io.save(run);
            if(!modelRouting&&task.preparationFailures>=(task.preparationLimit||APPROACH_LIMIT)){task.feedback='Draft preparation could not produce a distinct usable approach. This question remains pending.';break;}continue;
          }
          let attempt=task.approachHistory.find(row=>row.fingerprint===draftFingerprint);
          if(!attempt||attempt.provider!==task.provider&&modelRouting){attempt={approach,fingerprint:draftFingerprint,provider:task.provider,status:'prepared',at:this.io.now().toISOString()};task.approachHistory.push(attempt);}
          task.status='checking';await this.io.save(run);
          try {
            task.verification=await this.io.verify(task.problem,solution.code,active.controller.signal);
            if(!task.verification.ok){attempt.status='syntax-failed';task.feedback=task.verification.feedback;task.status='pending';await this.io.save(run);continue;}
          }catch(error){
            if(active.stop)return await this.finishStopped(run);
            task.verification={ok:false,feedback:`Local syntax check unavailable: ${error.message}`};
            task.feedback=task.verification.feedback;
            if(temporaryFailure(error)){task.status='retrying';run.nextRetryAt=retryTime(error,this.io.now().getTime());}
            else {task.status='blocked';run.reviewRequired=true;}
            await this.io.save(run);break;
          }
          if(active.stop)return await this.finishStopped(run);
          task.status='testing';await this.io.save(run);
          try{
            task.preflightRuns=(task.preflightRuns||0)+1;
            const checked=await this.io.preflight({...task.problem,additionalTestcases:config.additionalChecks?solution.testCases||[]:[],preflightCheckpoint:task.preflightCheckpoint||null},solution.code,run.username,active.controller.signal);
            if(active.stop)return await this.finishStopped(run);
            delete task.preflightCheckpoint;
            task.preflight={ok:!!checked?.ok,extraCases:checked?.extraCases||0,extraStatus:checked?.extraStatus||'',feedback:checked?.feedback||''};
            if(!checked?.ok){
              task.preflightFailures=(task.preflightFailures||0)+1;
              attempt.status='test-failed';
              task.feedback=`Run Code failed: ${checked?.feedback||'LeetCode examples did not pass'}`;
              task.status='pending';await this.io.save(run);continue;
            }
          }catch(error){
            if(active.stop)return await this.finishStopped(run);
            task.feedback=`Pre-submit check unavailable: ${error.message}`;task.status='blocked';
            // Rate limits and temporary network failures did not send a judged
            // submission. Use the server cooldown and a precise retry alarm after
            // recovery; do not postpone this draft to the unrelated hourly slot.
            if(!manual&&error.kind==='preflight-forbidden'){
              scheduleForbiddenPreflight(run,task,this.io.now().getTime(),error.retryAt);
            }else if(temporaryFailure(error)){
              task.status='retrying';run.nextRetryAt=retryTime(error,this.io.now().getTime());
            }else run.reviewRequired=true;
            if(task.status==='retrying'&&error.checkpoint)task.preflightCheckpoint=error.checkpoint;
            await this.io.save(run);break;
          }
          const fingerprint=codeFingerprint(solution.code);
          if(reviewTask){
            task.status='review';task.feedback='Syntax and examples passed. Review this draft and submit it yourself on LeetCode.';
            await this.io.save(run);break;
          }
          if(submittedCodes.has(fingerprint)){
            task.feedback=`Generated code repeats an earlier submission. ${task.feedback||'Use a different approach.'}`;
            task.repeatedDrafts=(task.repeatedDrafts||0)+1;
            task.status='pending';await this.io.save(run);
            if(task.repeatedDrafts>=2){task.status='failed';run.reviewRequired=true;break;}
            continue;
          }
          if(paced&&localClock(config.timezone,this.io.now()).date!==clock.date){
            task.status='queued';run.status='interrupted';
            run.feedback='The daily window ended before this submission.';
            await this.io.save(run);return run;
          }
          task.status='submitting';
          delete task.submissionId;
          task.submissionAttempts++;
          task.submittedCodeFingerprints.push(fingerprint);
          submittedCodes.add(fingerprint);
          task.submissionHistory ||= [];
          const submissionRecord={at:this.io.now().toISOString(),provider:task.provider||'unknown',fingerprint,status:'unknown'};
          task.submissionHistory.push(submissionRecord);
          await this.io.save(run);
          try{
            const judged=await this.io.submit(task.problem,solution.code,run.username,active.controller.signal);
            if(paced)lastSubmissionAt=Date.parse(submissionRecord.at);
            delete task.preflightAccessFailures;
            delete task.submitAccessFailures;
            attempt.status=judged.accepted?'accepted':'rejected';
            submissionRecord.status=judged.accepted?'accepted':'rejected';submissionRecord.submissionId=judged.submissionId||task.submissionId||'';
            task.feedback=judged.feedback||'';
            task.submissionId=judged.submissionId||task.submissionId||'';
            if(judged.accepted){task.status='accepted';task.completedAt=this.io.now().toISOString();await this.io.save(run);continue;}
            task.status='pending';await this.io.save(run);
          }catch(error){
            if(active.stop)return await this.finishStopped(run);
            if(error.submissionSent===false){
              task.submissionHistory.pop();task.submissionAttempts--;task.submittedCodeFingerprints.pop();submittedCodes.delete(fingerprint);
              task.submissionTransportFailures=(task.submissionTransportFailures||0)+1;task.status='retrying';task.feedback='LeetCode did not accept the submission request. Automatic retry after the server cooldown.';
              if(error.kind==='submit-forbidden'){
                task.feedback='LeetCode refused the submission request (403). Retrying the same question after cooldown.';
                task.submitAccessFailures=(task.submitAccessFailures||0)+1;
                run.nextRetryAt=forbiddenRetryAt(this.io.now().getTime(),task,error.retryAt);
              }else run.nextRetryAt=retryTime(error,this.io.now().getTime());
              await this.io.save(run);break;
            }
            task.feedback=`Submission result uncertain: ${error.message}`;task.status='blocked';run.reviewRequired=true;run.reviewReason='uncertain-submission';run.nextResultCheckAt=new Date(this.io.now().getTime()+5*60000).toISOString();
            await this.io.save(run);
            break;
          }
        }
        if(!manual&&task.status!=='accepted'&&(modelRouting?task.attempts>=modelAttemptLimit:failedApproaches(task).length>=(task.approachLimit||APPROACH_LIMIT)||(task.preparationFailures||0)>=(task.preparationLimit||APPROACH_LIMIT))){
          task.status='blocked';delete task.skipReason;
          run.reviewRequired=true;run.reviewReason=task.problem.selection==='QOTD'?'qotd-needs-repair':'question-needs-repair';
          task.feedback='Question remains pending. Three approaches or draft preparation attempts failed. Repair is needed to resume this same question. Last failure: '+task.feedback;
          await this.io.save(run);break;
        }
        if (!['accepted','blocked','retrying','review'].includes(task.status)) task.status = manual?'failed':'retrying';
        await this.io.save(run);
        if (['blocked','retrying'].includes(task.status)) break;
        if(!manual&&task.problem?.selection==='QOTD'&&task.status!=='accepted')break;
      }
      const readyCount=run.tasks.filter(t=>t.status==='accepted').length;
      run.status=readyCount>=run.target&&(manual||qotdSatisfied(run))?'completed':run.reviewRequired||run.tasks.some(t=>t.status==='blocked')?'blocked':run.tasks.some(t=>t.status==='retrying')?'retrying':'failed';
      if(config.reviewBeforeSubmit&&manual&&run.tasks.length===run.target&&run.tasks.some(t=>t.status==='review')&&run.tasks.every(t=>['review','accepted'].includes(t.status)))run.status='review';
      if(run.status!=='completed')for(const task of run.tasks)if(task.status==='pending'){task.status='queued';task.feedback='Waiting for the current question or service to recover. This question has not been tried or skipped.';}
      run.finishedAt = this.io.now().toISOString();
      if (!manual && !['completed','review'].includes(run.status)&&!run.reviewRequired) run.nextRetryAt ||= run.status==='retrying'?retryTime({},this.io.now().getTime()):nextHourlyRetryAt(config,this.io.now());
      await this.io.save(run);
      await this.notifySummary(run);
      return run;
    } catch (error) {
      if (active.stop && run) return await this.finishStopped(run);
      if (run) {
        run.status = temporaryFailure(error)?'retrying':'blocked'; run.feedback = error.message;
        if(run.status==='retrying')run.nextRetryAt=retryTime(error,this.io.now().getTime());
        for (const task of run.tasks) if (['pending','drafting'].includes(task.status)) {task.status=task.problem?.titleSlug===run.currentQuestion?run.status:'queued';task.feedback=task.status==='blocked'?error.message:'Not attempted; waiting for the active question or session to recover.';}
        run.finishedAt = this.io.now().toISOString();
        if (!manual) run.nextRetryAt ||= run.status==='retrying'?retryTime({},this.io.now().getTime()):nextHourlyRetryAt(config,this.io.now());
        await this.io.save(run);
      }
      if (run) await this.notifySummary(run);
      else await this.io.notify('leetcode-error', 'LeetCode agent needs attention', error.message);
      return run;
    }
  }

  async notifySummary(run) {
    const accepted=run.tasks.filter(t=>t.status==='accepted').length;
    const failed=run.tasks.find(t=>['blocked','retrying','failed','skipped'].includes(t.status));
    const reason=failed?.feedback||run.feedback||'';
    const detail=failed?.problem?.title ? `${failed.problem.title}: ${reason}` : reason;
    const retry=run.status==='retrying'?` Automatic retry at ${new Intl.DateTimeFormat('en-IN',{timeZone:run.timezone||'Asia/Kolkata',hour:'2-digit',minute:'2-digit',second:'2-digit'}).format(new Date(run.nextRetryAt||this.io.now()))}.`:run.reviewReason==='daily-skip-limit'?' Three daily skips reached. Automatic work is paused; check this run.':run.status==='review'?' Drafts are ready for your review; submit them yourself on LeetCode.':run.reviewRequired?' Automatic retries are paused pending review.':run.mode==='automatic'&&run.status!=='completed'?' A retry is scheduled.':'';
    await this.io.notify(`leetcode-run:${run.id}`,`${accepted}/${run.target} accepted · ${run.mode==='manual'?'Manual':'Daily'}`,
      `${run.username||'LeetCode'} · ${run.status}.${detail?' '+detail.slice(0,220):''}${retry}`);
  }

  async finishStopped(run) {
    run.status = 'stopped'; run.finishedAt = this.io.now().toISOString();
    for (const task of run.tasks) {
      if (!['ready','accepted','skipped'].includes(task.status)) task.status = 'stopped';
    }
    await this.io.save(run);
    return run;
  }
}
