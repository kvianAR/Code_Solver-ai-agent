import {DEFAULT_REQUEST_LOG_RETENTION,retainRequestLogs} from '../extension/request-log-retention.js';
import {retryTime,bridgeError} from '../extension/retry-policy.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {acceptedDailyTasks,dailyQotdDisposition,deadlineNotice,connectionHealth} from '../extension/daily-recovery.js';
import {recoverBlockedPreflight,recoverRefusedSubmission,repairQuestionForProviderChange,manualRetryRun,qotdSatisfied,readinessTarget} from '../extension/leetcode-runner.js';

const source=readFileSync(new URL('../extension/background.js',import.meta.url),'utf8')
  .replace(/^import .*?;\n/gm,'');

  const clock=Date.parse('2026-10-06T06:30:00Z');
  class TestDate extends Date{
    constructor(...args){super(...(args.length?args:[clock]));}
    static now(){return clock;}
  }
async function runPoll(due,precheck=false,sessionResponse={ok:true,value:{signedIn:true,username:'TestUser'}},overrides={}){
  const requests=[],messages=[],tabs=[],created=[],removed=[],notifications=[],started=[],saved={connection:{url:'http://127.0.0.1:8787',token:'test'},
    leetcodeRuns:{},leetcodeAccount:'TestUser',contestCalendarVersion:2,
    contestCalendarUpdatedAt:TestDate.now(),leetcodeContests:[]};
  Object.assign(saved,overrides);
  const config={autoMode:true,dailyStartTime:due?'00:00':'23:59',timezone:'Asia/Kolkata',
    dailyQuestionCount:2,reviewBeforeSubmit:true,leetcode:{enabled:true}};
  const state={config,notifications:[],jobs:[],today:'2026-10-06'};
  let stateResponse=async()=>state;
  const chrome={
    storage:{local:{
      async get(keys){if(typeof keys==='string')return {[keys]:saved[keys]};
        if(Array.isArray(keys))return Object.fromEntries(keys.map(key=>[key,saved[key]]));
        return Object.fromEntries(Object.entries(keys).map(([key,value])=>[key,saved[key]??value]));},
      async set(value){Object.assign(saved,value);},async remove(key){delete saved[key];},
      async setAccessLevel(){} }},
    alarms:{async create(){},onAlarm:{addListener(){}}},
    notifications:{async create(id,details){notifications.push({id,...details});},onClicked:{addListener(){}}},
    runtime:{id:'test-extension',onInstalled:{addListener(){}},onStartup:{addListener(){}},
      onMessage:{addListener(listener){messages.push(listener);}},getURL:path=>`chrome-extension://test/${path}`},
    tabs:{async query(){return [...tabs];},async create(options){const tab={id:7,url:options.url,status:'complete'};
      tabs.push(tab);created.push(tab);return tab;},async get(id){const tab=tabs.find(tab=>tab.id===id);
      if(!tab)throw Error('Tab gone');return tab;},async remove(id){removed.push(id);tabs.splice(tabs.findIndex(tab=>tab.id===id),1);},
      async update(id,options){Object.assign(tabs.find(tab=>tab.id===id),options);},onUpdated:{addListener(){},removeListener(){}},async sendMessage(){return sessionResponse;}},
    action:{async setBadgeText(){},async setBadgeBackgroundColor(){}},
    scripting:{async executeScript(){}}
  };
  class Runner{
    constructor(){this.active=null;}
    async recover(){}
    start(...args){started.push(args);this.done=Promise.resolve();return {started:true,id:'automatic:2026-10-06:testuser'};}
  }
  runInNewContext(source,{DEFAULT_REQUEST_LOG_RETENTION,retainRequestLogs,retryTime,bridgeError,recoverBlockedPreflight,recoverRefusedSubmission,repairQuestionForProviderChange,manualRetryRun,qotdSatisfied,acceptedDailyTasks,dailyQotdDisposition,deadlineNotice,connectionHealth,readinessTarget,chrome,LeetCodeRunner:Runner,activeContest:()=>null,contestRefreshDue:()=>false,
    localClock:()=>({date:'2026-10-06',time:'12:00'}),dailyRunForAccount:()=>null,
    latestArchivedAutomaticRun:()=>null,automaticRetryDecision:()=>({due}),loginPrecheckDue:()=>precheck,
    archiveRetryableAutomaticRun:()=>false,shouldRetryForLaterSchedule:()=>false,
    fetch:async url=>{requests.push(url);return {ok:true,json:url.endsWith('/state')?stateResponse:async()=>state};},Date:TestDate,crypto:{randomUUID:()=>''},
    setInterval(){},setTimeout,clearTimeout,AbortSignal,URL});
  for(let i=0;i<20&&!saved.lastPollAt;i++)await new Promise(resolve=>setImmediate(resolve));
  for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.ok(saved.lastPollAt,'background poll finished');
  return {created,removed,tabs,saved,notifications,started,requests,setStateResponse(fn){stateResponse=()=>fn(state);},message:message=>new Promise(resolve=>messages[0](message,{id:chrome.runtime.id},resolve))};
}

test('idle scheduler does not open LeetCode; a due run closes its temporary tab',async()=>{
  const idle=await runPoll(false);
  assert.equal(idle.created.length,0);
  assert.equal(idle.saved.dailyDiagnostic.kind,'scheduled');
  const due=await runPoll(true);
  assert.equal(due.created.length,1);
  assert.deepEqual(due.removed,[7]);
  assert.equal(due.tabs.length,0);
  assert.equal(due.saved.browserRequestLogs[0].stage,'Daily scheduler');
});

test('early login check closes its temporary tab before the scheduled run',async()=>{
  const checked=await runPoll(false,true);
  assert.equal(checked.created.length,1);
  assert.deepEqual(checked.removed,[7]);
  assert.equal(checked.tabs.length,0);
});

test('temporary session check failure does not claim logout or start an unverified run',async()=>{
  const checked=await runPoll(true,false,{ok:false,error:'LeetCode connection failed (503)'});
  assert.equal(checked.saved.leetcodeAccount,'TestUser');
  assert.equal(checked.saved.leetcodeSession.status,'unavailable');
  assert.equal(checked.saved.dailyDiagnostic.kind,'connection');
  assert.equal(checked.started.length,0);
  assert.equal(checked.requests.some(url=>url.endsWith('/extension/login-required')),false);
  assert.deepEqual(checked.removed,[7]);
  assert.equal(checked.saved.browserRequestLogs[0].httpStatus,503);
});

test('a due run recovers from a temporary session check failure within five minutes',async()=>{
  const recentFailure={lastPollAt:TestDate.now()-60000,lastAgentLoginCheckAt:TestDate.now()-4*60000,
    leetcodeSession:{status:'unavailable'}};
  const early=await runPoll(true,false,undefined,recentFailure);
  assert.equal(early.created.length,0);
  assert.equal(early.saved.dailyDiagnostic.kind,'connection');
  const retried=await runPoll(true,false,undefined,{...recentFailure,lastAgentLoginCheckAt:TestDate.now()-5*60000});
  assert.equal(retried.started.length,1);
});

test('confirmed sign-out clears the account and asks for login once',async()=>{
  const checked=await runPoll(true,false,{ok:true,value:{signedIn:false,username:''}});
  assert.equal(checked.saved.leetcodeAccount,'');
  assert.equal(checked.saved.leetcodeSession.status,'signed-out');
  assert.equal(checked.saved.dailyDiagnostic.kind,'login');
  assert.equal(checked.started.length,0);
  assert.equal(checked.requests.filter(url=>url.endsWith('/extension/login-required')).length,1);
  assert.equal(checked.tabs[0]?.url,'https://leetcode.com/accounts/login/');
  await checked.message({type:'poll'});
  assert.equal(checked.requests.filter(url=>url.endsWith('/extension/login-required')).length,1);
});


test('a wake-up catch-up retains accepted archived work instead of starting the allotment from zero',async()=>{
  const run={mode:'automatic',date:'2026-10-06',username:'TestUser',tasks:[{status:'accepted',problem:{titleSlug:'daily-qotd',selection:'QOTD'}}]};
  const result=await runPoll(true,false,undefined,{lastPollAt:TestDate.now()-3600000,leetcodeRuns:{archive:run}});
  assert.equal(result.started.length,1);assert.equal(result.started[0][5].length,1);
  assert.equal(result.saved.wakeRecovery.acceptedRetained,1);assert.match(result.saved.dailyDiagnostic.message,/resumed after an interruption/);
});

test('an active LeetCode cooldown suppresses all browser requests and arms an exact automatic retry',async()=>{
  const until=new Date(TestDate.now()+120000).toISOString();
  const result=await runPoll(true,false,undefined,{leetcodeCooldown:{until,failures:1}});
  assert.equal(result.started.length,0);assert.equal(result.created.length,0);assert.equal(result.saved.dailyDiagnostic.kind,'retrying');assert.equal(result.saved.dailyDiagnostic.nextRetryAt,until);
});

test('due manual batches verify login and resume before the daily schedule time',async()=>{
 const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const f=await runPoll(false,false,{ok:true,value:{signedIn:true,username:'TestUser'}},{leetcodeRuns:{pending:{id:'pending',date,mode:'manual',username:'TestUser',target:5,status:'retrying',reviewBeforeSubmit:false,nextRetryAt:new Date(TestDate.now()-60000).toISOString(),tasks:[]}}});
 assert.equal(f.started.length,1);assert.equal(f.started[0][1],true);assert.equal(f.started[0][2],5);assert.equal(f.started[0][3],'TestUser');assert.equal(f.started[0][0].reviewBeforeSubmit,false);
});


test('the manual solve button submits even while saved learning review mode is enabled',async()=>{
 const f=await runPoll(false);const response=await f.message({type:'run-leetcode-now',count:2});
 assert.equal(response.ok,true);assert.equal(f.started.length,1);assert.equal(f.started[0][0].reviewBeforeSubmit,false);assert.equal(f.started[0][1],true);assert.equal(f.started[0][2],2);
});

test('Solve this question submits the active unsolved LeetCode tab even when learning review is enabled',async()=>{
 const f=await runPoll(false,false,{ok:true,value:{signedIn:true,username:'TestUser'}},{leetcodeAccount:'OldUser'});f.tabs.push({id:19,url:'https://leetcode.com/problems/two-sum/description/',status:'complete',active:true});
 const response=await f.message({type:'solve-current-question'});
 assert.equal(response.ok,true,response.error);assert.equal(response.started,true);assert.equal(f.started.length,1);
 assert.equal(f.started[0][0].reviewBeforeSubmit,false);assert.equal(f.started[0][2],1);assert.equal(f.started[0][3],'TestUser');assert.equal(f.started[0][4],'two-sum');assert.equal(f.saved.leetcodeAccount,'TestUser');assert.equal(f.saved.leetcodeSession.status,'signed-in');
});
test('scheduled current-question recovery retains its exact slug and submission mode',async()=>{
 const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const f=await runPoll(false,false,{ok:true,value:{signedIn:true,username:'TestUser'}},{leetcodeRuns:{pending:{id:'pending-current',date,mode:'manual',username:'TestUser',target:1,requestedSlug:'two-sum',reviewBeforeSubmit:false,status:'retrying',nextRetryAt:new Date(TestDate.now()-60000).toISOString(),tasks:[]}}});
 assert.equal(f.started.length,1);assert.equal(f.started[0][4],'two-sum');assert.equal(f.started[0][0].reviewBeforeSubmit,false);
});


test('an in-flight browser poll cannot re-enable cleanup after auto-clean is turned off',async()=>{
  const fixture=await runPoll(false);
  const old={at:new Date(TestDate.now()-2*86400000).toISOString()};
  fixture.saved.browserRequestLogs=[old];
  const requested=Promise.withResolvers(),resume=Promise.withResolvers();
  fixture.setStateResponse(async state=>{
    requested.resolve();
    await resume.promise;
    return {...state,config:{...state.config,requestLogRetention:{enabled:true,days:1}}};
  });
  const poll=fixture.message({type:'poll'});
  try{
    await requested.promise;
    await fixture.message({type:'request-log-retention',retention:{enabled:false,days:1}});
  }finally{resume.resolve();}
  await poll;
  assert.deepEqual(fixture.saved.browserRequestLogs,[old]);
  assert.equal(fixture.saved.requestLogRetention.enabled,false);
});
