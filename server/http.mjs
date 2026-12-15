import {recordHeartbeat,extensionHealth} from './extension-monitor.mjs';
import {revisionDeck,answerRevision,weeklyReport} from './practice-insights.mjs';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import {modelBaseUrl,validateConfig,validateRequestLogRetention} from './config.mjs';
import {localTime} from './time.mjs';
import {buildPlan} from './planner.mjs';
import {publicProblem} from './catalog.mjs';
import {ProviderError,complete,decodeSolution,leetcodeSolutionPrompt,modelCatalog,learningPrompt} from './providers.mjs';
import {diagnostics,SERVER_VERSION} from './diagnostics.mjs';
import {refreshOfficialContests} from './contest-calendar.mjs';
import {activeContest} from '../extension/contest-calendar.js';
import {retainRequestLogs} from '../extension/request-log-retention.js';
import {allowPairing} from './pairing.mjs';
import {reserveUsage} from './usage.mjs';
import {verifyDraft} from './verification.mjs';
import {exportBackup,restoreBackup,supportReport} from './backup.mjs';
import {prepareRelease,listSnapshots,launchUpdate} from './releases.mjs';
import path from 'node:path';
import {dailyProtection,recordDailyProgress,dailyReadiness} from './daily-readiness.mjs';
import {providerOrder as generationProviders,providerAvailable,providerModel,cooldown,localModels} from './local-ai.mjs';
import {recordAssistance,recordAttempt,recordMistakes,editMistake,startInterview,interview,reserveInterviewHint,releaseInterviewHint,finishInterview,saveInterviewDraft,studySummary,interviewPrompt,parseInterviewFeedback} from './study.mjs';
const requestFailure={
  rate:'Rate limited',temporary:'Provider unavailable or timed out',key:'API key rejected',
  quota:'Quota or balance unavailable',request:'Provider rejected the request',
  output:'Missing, truncated or invalid model output',budget:'Usage budget reached'
};
function modelRequestLog(store,config,entry){
  const {provider,stage,started,sessionId,problem,result,usage,error}=entry;
  const count=n=>Number.isSafeInteger(n)&&n>=0?n:null;
  const inputTokens=count(result?.inputTokens),outputTokens=count(result?.outputTokens);
  const reportedTotal=count(result?.tokens)??(inputTokens!==null&&outputTokens!==null?inputTokens+outputTokens:null);
  const row={
    at:new Date().toISOString(),stage,durationMs:Date.now()-started,
    mode:stage==='Model test'?'Test':String(sessionId||'').startsWith('automatic:')?'Automatic':'Manual',
    question:typeof problem?.title==='string'?problem.title.slice(0,200):'',
    label:config.modelEntries?.[provider]?.label||provider,model:providerModel(config,provider),
    status:error?'Failed':'Passed',
    reason:error?(requestFailure[error.kind]||'Request failed'):'',
    httpStatus:Number.isInteger(error?.httpStatus)?error.httpStatus:null,
    inputTokens,outputTokens,totalTokens:reportedTotal??usage?.tokens??null,
    estimatedTotal:reportedTotal===null&&usage?.tokens!=null,
    cost:usage?.requestCostUSD??null,costSource:usage?.costSource??null
  };
  store.state.requestLogs=retainRequestLogs([row,...(store.state.requestLogs||[])],store.state.config.requestLogRetention,600);
  store.save();
}
function authorized(req,token) {const provided=(req.headers.authorization||'').replace(/^Bearer /,'');const a=Buffer.from(provided),b=Buffer.from(token);return a.length===b.length&&crypto.timingSafeEqual(a,b);}
async function rawBody(req,limit=150000){const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>limit)throw Error('Request too large');chunks.push(chunk);}return Buffer.concat(chunks);}
async function body(req,limit=150000){const data=(await rawBody(req,limit)).toString('utf8');return data?JSON.parse(data):{};}
export function createServer(store,platform,agent,options={}) {
  const modelTestsInFlight=new Set();
  return http.createServer(async(req,res)=>{
    const url=new URL(req.url,'http://localhost');
    const send=(code,value)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value));};
    // Extension host_permissions permits direct cross-origin fetch without wildcard CORS.
    if(req.method==='GET'&&url.pathname==='/health'){send(200,{ok:true});return;}
    if(req.method==='POST'&&url.pathname==='/api/extension-pair'){
      if(!allowPairing(req,options.pairingKey)){send(403,{error:'Local extension pairing required'});return;}
      send(200,{token:store.state.adminToken});return;
    }
    const assets={'/':'dashboard.html','/app.js':'app.js','/manual-progress.js':'manual-progress.js','/connection.js':'connection.js','/practice-plan.js':'practice-plan.js','/portable-data.js':'portable-data.js','/failure-guide.js':'failure-guide.js','/advanced.js':'advanced.js','/practice-plus.js':'practice-plus.js','/reliability-ui.js':'reliability-ui.js','/practice-metrics.js':'practice-metrics.js','/request-logs.js':'request-logs.js','/style.css':'style.css'};
    if(req.method==='GET'&&assets[url.pathname]){res.writeHead(200,{'Content-Type':url.pathname.endsWith('.js')?'text/javascript':url.pathname.endsWith('.css')?'text/css':'text/html','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"});res.end(fs.readFileSync(new URL('../extension/'+assets[url.pathname],import.meta.url)));return;}
    if(!authorized(req,store.state.adminToken)){send(401,{error:'Connection token required'});return;}
    let hintTicket=null;
    try {
      const route=`${req.method} ${url.pathname}`;
      if(route==='GET /api/request-logs'){
        store.pruneRequestLogs();
        send(200,{rows:store.state.requestLogs||[],retention:store.state.config.requestLogRetention});
      }else if(route==='POST /api/request-logs/retention'){
        const retention=validateRequestLogRetention(await body(req,2048));
        const previous=store.state.config;
        store.state.config={...previous,requestLogRetention:retention};
        try{if(!store.pruneRequestLogs())store.save();}
        catch{store.state.config=previous;throw Error('Could not save request log retention. Try again.');}
        send(200,{retention});
      }else if(route==='GET /api/state') {
        agent.chooseProvider(); // Recheck a previous day's quota block before the next scheduled run.
        const state=structuredClone(store.publicState());
        // The scheduler and solver share the server's provider order. Cooling
        // providers remain eligible so the solver can return their retry time.
        state.eligibleProviders=generationProviders(store.state.config).filter(id=>
          state.providers[id]?.configured&&!state.disabledProviders?.[id]);
        state.jobs=state.jobs.map(j=>({...j,tasks:j.tasks.map(t=>({...t,problem:publicProblem(t.problem)}))}));
        state.today=localTime(new Date(),store.state.config.timezone).date;
        state.serverVersion=SERVER_VERSION;state.apiVersion=1;state.extensionHealth=extensionHealth(store,SERVER_VERSION);state.dailyProtection=dailyProtection(store,state.today);state.dailyReadiness=Object.values(store.state.dailyReadiness).sort((a,b)=>b.checkedAt.localeCompare(a.checkedAt))[0]||null;
        send(200,state);
      }else if(route==='POST /api/extension/login-required'){
        const config=store.state.config;
        const date=localTime(new Date(),config.timezone).date;
        if(config.autoMode&&config.leetcode?.enabled&&store.state.lastLeetCodeLoginAlertDate!==date){
          store.state.lastLeetCodeLoginAlertDate=date;
          agent.notify('LeetCode sign-in required',
            'Open the Practice Ex VPS screen and sign in to LeetCode. Complete any verification prompt there. Daily practice will resume after sign-in.',
            'error','leetcode-login');
        }
        send(200,{ok:true});
      }else if(route==='POST /api/extension/heartbeat'){
        send(200,recordHeartbeat(store,await body(req,5000)));
      }else if(route==='GET /api/readiness'){
        const today=localTime(new Date(),store.state.config.timezone).date,tomorrow=new Date(Date.parse(today+'T00:00:00Z')+86400000).toISOString().slice(0,10),date=url.searchParams.get('date')||today;
        if(![today,tomorrow].includes(date))throw Error('Readiness checks cover today or the next local day');
        send(200,await dailyReadiness(store,date));
      }else if(route==='POST /api/leetcode/daily-progress'){
        recordDailyProgress(store,await body(req));send(200,{ok:true});
      }else if(route==='GET /api/local-ai/models'){
        send(200,{models:await localModels(store.state.config,store.secret('local'))});
      }else if(route==='POST /api/local-ai/test'){
        const c=store.state.config,date=localTime(new Date(),c.timezone).date;
        if(!c.localAI.enabled||!c.localAI.model)throw Error('Save and enable an installed local model first');
        const prompt=c.language==='python'?'Return only JSON with code: def solve(data): return data, explanation: identity, complexity: O(1)':'Return only JSON with code: function solve(data) { return data; }, explanation: identity, complexity: O(1)';
        const reservation=reserveUsage(store,date,'local','local-test',prompt,256,{priority:'readiness'});
        let generated=false;
        try{
          const result=await agent.complete('local',store.secret('local'),c.localAI.model,prompt,{...c,maxOutputTokens:256});generated=true;reservation.settle(result);
          const solution=decodeSolution(result.text),checked=await verifyDraft(solution.code,'',c.language,c.judge);
          if(!checked.ok)throw Error('Local structured output or syntax check failed');
        }catch(error){
          store.providerResult('local',generated?'request':error.kind||'temporary','Local capability check did not pass');
          if(generated){store.state.disabledProviders.local={kind:'request',reason:'Local structured output or syntax check failed',since:new Date().toISOString()};store.save();}else cooldown(store,'local',error);
          throw error;
        }
        delete store.state.disabledProviders.local;delete store.state.providerCooldowns.local;store.providerResult('local','working');
        send(200,{ok:true,message:'Local JSON generation and syntax passed. Coding quality is not certified.'});
      }else if(route==='GET /api/study'){
        send(200,studySummary(store,url.searchParams.get('username')));
      }else if(route==='GET /api/study/revision'){
      send(200,{questions:revisionDeck(store,url.searchParams.get('username'),localTime(new Date(),store.state.config.timezone).date)});
    }else if(route==='POST /api/study/revision'){
      send(200,answerRevision(store,await body(req),localTime(new Date(),store.state.config.timezone).date));
    }else if(route==='GET /api/study/weekly'){
      send(200,weeklyReport(store,url.searchParams.get('username'),localTime(new Date(),store.state.config.timezone).date));
    }else if(route==='POST /api/study/attempt'){
        send(200,recordAttempt(store,await body(req),localTime(new Date(),store.state.config.timezone).date));
      }else if(route==='POST /api/study/mistakes'){
        send(200,recordMistakes(store,await body(req,4e6)));
      }else if(route==='POST /api/study/note'){
        send(200,editMistake(store,await body(req)));
      }else if(route==='POST /api/interviews/start'){
        send(200,startInterview(store,await body(req,2e6)));
      }else if(route==='POST /api/interviews/finish'){
        send(200,finishInterview(store,await body(req,500000)));
      }else if(route==='POST /api/interviews/draft'){
        send(200,saveInterviewDraft(store,await body(req,500000)));
      }else if(route==='GET /api/backup'){
        send(200,exportBackup(store));
      }else if(route==='POST /api/restore'){
        if(agent.running.size)throw Error('Finish active sessions before restoring');
        send(200,restoreBackup(store,await body(req,50e6)));
      }else if(route==='GET /api/support-report'){
        send(200,supportReport(store,await diagnostics(store)));
      }else if(route==='GET /api/updates'){
        let status=null;try{status=JSON.parse(fs.readFileSync(path.join(store.dir,'update-status.json')));}catch{}
        send(200,{snapshots:listSnapshots(store.dir),status});
      }else if(route==='POST /api/updates/prepare'||route==='POST /api/updates/install'||route==='POST /api/updates/rollback'){
        if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)||! /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(req.headers.host||'')){send(403,{error:'Updates require a local connection'});return;}
        if(agent.running.size)throw Error('Finish active sessions before updating');
        if(route.endsWith('/prepare')){send(200,prepareRelease(store,await rawBody(req,50e6)));return;}
        const rollback=route.endsWith('/rollback');
        if(req.headers['x-practice-update']!==(rollback?'rollback':'install'))throw Error('Confirm the prepared update first');
        const {id}=await body(req);launchUpdate(store,id,rollback);send(202,{ok:true,message:'Local server is restarting. Reload the extension when it is ready.'});
      }else if(route==='GET /api/diagnostics'){
        send(200,await diagnostics(store));
      }else if(route==='POST /api/model-entry'){
        const input=await body(req),old=store.state.config;
        const id=input.id||'model-'+crypto.randomUUID().replaceAll('-','');
        const builtin=['groq','gemini','coarena'].includes(id);
        const existing=old.modelEntries[id];
        if(!builtin&&!/^model-[a-f0-9]{32}$/.test(id))throw Error('Invalid model entry');
        if(input.id&&!builtin&&!existing)throw Error('Model entry was not found');
        if(typeof input.key!=='string'||input.key.length>1000)throw Error('Invalid API key');
        const modelEntries={...old.modelEntries},modelPriorities={...old.modelPriorities},models={...old.models};
        const removedBuiltinModels=new Set(old.removedBuiltinModels);
        if(!old.modelRouting)old.providerOrder.forEach((provider,index)=>{modelPriorities[provider]=index+1;});
        if(input.remove){
          const wasRanked=modelPriorities[id]>0;
          if(builtin){removedBuiltinModels.add(id);modelPriorities[id]=0;}
          else {delete modelEntries[id];delete modelPriorities[id];}
          if(wasRanked){
            Object.entries(modelPriorities).filter(([,rank])=>rank>0)
              .sort((a,b)=>a[1]-b[1])
              .forEach(([provider],index)=>{modelPriorities[provider]=index+1;});
          }
        }else{
          if(builtin){models[id]=input.model;removedBuiltinModels.delete(id);}
          else{
            const baseUrl=modelBaseUrl(input.baseUrl);
            const sameModel=existing?.model===input.model&&existing.baseUrl===baseUrl;
            const pricing=input.pricing===undefined?(sameModel?existing.pricing:null):input.pricing;
            modelEntries[id]={label:input.label,model:input.model,baseUrl,...(pricing?{pricing}:{})};
          }
          const priority=input.priority??null,previous=modelPriorities[id];
          if(Number.isSafeInteger(priority)&&priority>0&&priority!==previous){
            const wasRanked=previous>0;
            for(const [other,rank] of Object.entries(modelPriorities)){
              if(other===id||!(rank>0))continue;
              if(rank>=priority&&(!wasRanked||rank<previous))modelPriorities[other]=rank+1;
              else if(wasRanked&&rank>previous&&rank<=priority)modelPriorities[other]=rank-1;
            }
          }
          modelPriorities[id]=priority;
        }
        const providerPricing={...old.providerPricing};
        if(builtin&&(input.remove||models[id]!==old.models[id]))providerPricing[id]=null;
        const updated=validateConfig({...old,modelEntries,modelPriorities,models,providerPricing,modelRouting:true,removedBuiltinModels:[...removedBuiltinModels]});
        if(!builtin&&!input.remove&&(!existing||new URL(existing.baseUrl).origin!==new URL(updated.modelEntries[id].baseUrl).origin)&&!input.key.trim())throw Error('Enter an API key for this endpoint');
        store.state.config=updated;
        if(input.remove||input.clearKey||input.key.trim())store.setSecret(id,input.remove||input.clearKey?'':input.key.trim());
        if(modelEntries[id]?.model!==existing?.model||modelEntries[id]?.baseUrl!==existing?.baseUrl||models[id]!==old.models[id]){
          delete store.state.disabledProviders[id];delete store.state.providerHealth[id];delete store.state.providerCooldowns[id];
        }
        store.state.dailyReadiness={};store.save();send(200,{ok:true,id});
      }else if(route==='POST /api/provider-models'||route==='GET /api/provider-models'){
        const input=route.startsWith('POST')?await body(req,8192):{provider:url.searchParams.get('provider')||''};
        const config=store.state.config;
        if(input.provider!==undefined){
          const id=input.provider,entry=config.modelEntries[id];
          if(!(['groq','gemini','coarena'].includes(id)||Object.hasOwn(config.modelEntries,id)))throw Error('Save a provider key first');
          const key=store.secret(id);
          if(!key)throw Error('Save a provider key first');
          const catalog=await modelCatalog(id,key,{...config,requestTimeoutSeconds:20});
          const current=store.state.config;
          if(route.startsWith('POST')&&entry&&catalog.pricing&&current.modelEntries[id]===entry&&store.secret(id)===key){
            const price=Object.hasOwn(catalog.pricing,entry.model)?catalog.pricing[entry.model]:null;
            if(price||entry.pricing?.source==='catalog'&&catalog.models.length){
              const updated={...entry};
              if(price)updated.pricing=price;else delete updated.pricing;
              store.state.config={...current,modelEntries:{...current.modelEntries,[id]:updated}};
              store.save();
              catalog.savedPricing=price;
            }
          }
          send(200,catalog);
        }else{
          const {baseUrl,key}=input;
          if(typeof key!=='string'||!key.trim()||key.length>1000)throw Error('Enter an API key to load models');
          const base=modelBaseUrl(baseUrl);
          send(200,await modelCatalog('preview',key.trim(),{...config,requestTimeoutSeconds:20,modelEntries:{preview:{baseUrl:base}}}));
        }
      }else if(route==='GET /api/leetcode/contests'){
        send(200,await refreshOfficialContests(store,{force:url.searchParams.get('force')==='1'}));
      }else if(route==='GET /api/catalog'){send(200,(await platform.problems()).map(publicProblem));}
      else if(route==='POST /api/config') {
        const input=await body(req);const old=store.state.config;
        delete input.modelEntries;
        if(agent.running.size&&(['language','platform'].some(k=>JSON.stringify(input[k]??old[k])!==JSON.stringify(old[k]))))throw Error('Pause and finish active work before changing language or platform');
        store.state.config=validateConfig({...old,...input,models:{...old.models,...input.models},platform:{...old.platform,...input.platform},judge:{...old.judge,...input.judge},providerPricing:{...old.providerPricing,...input.providerPricing},localAI:{...old.localAI,...input.localAI},leetcode:{...old.leetcode,...input.leetcode}});
        for(const provider of ['groq','gemini','coarena'])if(input.models?.[provider]&&input.models[provider]!==old.models[provider]){delete store.state.disabledProviders[provider];delete store.state.providerHealth[provider];delete store.state.providerCooldowns[provider];if(!input.providerPricing?.[provider])store.state.config.providerPricing[provider]=null;}
        if(input.groqBaseUrl&&input.groqBaseUrl!==old.groqBaseUrl){delete store.state.disabledProviders.groq;delete store.state.providerHealth.groq;delete store.state.providerCooldowns.groq;store.state.config.providerPricing.groq=null;}
        if(input.localAI){delete store.state.disabledProviders.local;delete store.state.providerCooldowns.local;delete store.state.providerHealth.local;}
        store.state.dailyReadiness={};store.save();
        await buildPlan(store,platform,localTime(new Date(),store.state.config.timezone).date);agent.resumeBlocked();send(200,{ok:true});
      }else if(route==='POST /api/keys') {
        const {provider,key}=await body(req);if(!['groq','gemini','coarena','platform','local'].includes(provider))throw Error('Unknown provider');
        if(typeof key!=='string'||key.length>1000)throw Error('Invalid key');
        store.setSecret(provider,key.trim());agent.resumeBlocked();send(200,{ok:true});
      }else if(route==='POST /api/provider-test') {
        const {provider}=await body(req);
        if(!(['groq','gemini','coarena'].includes(provider)||Object.hasOwn(store.state.config.modelEntries,provider)))throw Error('Unknown provider');
        if(modelTestsInFlight.has(provider)){send(409,{error:'A test is already running for this model'});return;}
        modelTestsInFlight.add(provider);
        try{
          // This explicit connection test is a paid API call and is counted against the budget.
          const c=store.state.config,d=localTime(new Date(),c.timezone).date;
          const key=store.secret(provider),model=providerModel(c,provider);
          const verifyCurrent=()=>{
            const current=store.state.config;
            if(key!==store.secret(provider)||model!==providerModel(current,provider)||
              c.groqBaseUrl!==current.groqBaseUrl&&provider==='groq'||
              c.modelEntries[provider]?.baseUrl!==current.modelEntries[provider]?.baseUrl){
              throw Error('Model settings changed during the test. Test the saved settings again.');
            }
          };
          const prompt='Return JSON {"ok":true}.';
          // Reasoning tokens count toward the output limit on some providers.
          const maxOutputTokens=512;
          const started=Date.now();
          let r,usage;
          try{
            if(!key)throw new ProviderError('Save a key first','key');
            const reservation=reserveUsage(store,d,provider,'provider-test:'+provider,prompt,maxOutputTokens,{priority:'readiness'});
            try{r=await complete(provider,key,model,prompt,{...c,maxOutputTokens});}
            catch(e){if(e.usage){r=e.usage;usage=reservation.settle(r);}verifyCurrent();store.providerResult(provider,e.kind||'temporary',e.message);cooldown(store,provider,e);throw e;}
            usage=reservation.settle(r);
            verifyCurrent();
          }catch(error){modelRequestLog(store,c,{provider,stage:'Model test',started,result:r,usage,error});throw error;}
          modelRequestLog(store,c,{provider,stage:'Model test',started,result:r,usage});
          delete store.state.disabledProviders[provider];delete store.state.providerCooldowns[provider];store.providerResult(provider,'working');agent.resumeBlocked();send(200,{ok:true,message:'Provider connected'});
        }finally{modelTestsInFlight.delete(provider);}
      }else if(route==='POST /api/run') {
        if(store.state.config.leetcode?.enabled)throw Error('Use the Practice Ex. extension in the signed-in browser to run the live LeetCode session');
        if(!store.state.config.autoMode)throw Error('Turn Auto Mode on first');
        const j=await agent.daily(localTime(new Date(),store.state.config.timezone).date);agent.pump();send(202,{id:j.id});
      }else if((route==='POST /api/leetcode/solve'||route==='POST /api/learning'||route==='POST /api/interviews/feedback')) {
        const input=await body(req,2e6),c=store.state.config;
        const interviewFeedback=route==='POST /api/interviews/feedback';let interviewRow=null;
        if(interviewFeedback){interviewRow=interview(store,input.id,input.username);if(interviewRow.status==='active')throw Error('Finish the interview before requesting feedback');input.problem=interviewRow.problem;input.sessionId='interview:'+interviewRow.id;input.stage='review';input.code=interviewRow.code;}
        const live=activeContest(store.state.contestCalendar?.events);
        if(live)throw Error(`${live.title} is live. AI solving is paused until the contest ends.`);
        agent.chooseProvider();
        if(!c.leetcode?.enabled)throw Error('LeetCode browser mode is off');
        if(!input.problem||typeof input.problem.title!=='string'||typeof input.problem.statement!=='string'||typeof input.problem.starterCode!=='string')throw Error('Invalid LeetCode problem');
        if(input.problem.statement.length>90000||input.problem.starterCode.length>30000)throw Error('LeetCode problem is too large');
        if(input.username!==undefined&&(typeof input.username!=='string'||!/^[\w-]{1,40}$/.test(input.username)))throw Error('Invalid practice account');
        const learning=route==='POST /api/learning'||interviewFeedback;
        if(learning&&input.interviewId){hintTicket=reserveInterviewHint(store,input.interviewId,input.username,input.stage);input.problem=hintTicket.row.problem;input.sessionId='interview:'+hintTicket.row.id;}
        if(learning&&!['hint','approach','review','solution','compare'].includes(input.stage))throw Error('Choose a learning stage');
        if(learning&&['review','compare'].includes(input.stage)&&(typeof input.code!=='string'||!input.code.trim()||input.code.length>60000))throw Error('Paste your code to review');
        let lastError,outputError;
        const deadline=Date.now()+(c.modelRouting?110000:150000);
        const excluded=new Set(Array.isArray(input.excludedModels)?input.excludedModels:[]);
        const providers=generationProviders(c,input.avoidProvider).filter(id=>!excluded.has(id));
        const preferred=c.modelRouting?providers.indexOf(input.preferredModel):-1;
        if(preferred>0)providers.unshift(...providers.splice(preferred,1));
        const resumeAt=c.modelRouting?providers.indexOf(input.resumeModel):-1;
        if(resumeAt>0)providers.push(...providers.splice(0,resumeAt));
        if(!providers.length)throw new ProviderError('All enabled models reached their attempt limit for this question','output');
        for(const provider of providers) {
          if(!providerAvailable(store,provider))continue;
          if(c.modelRouting&&Date.now()>=deadline){
            const error=new ProviderError('More model entries are queued for the next retry','temporary');
            error.resumeModel=provider;
            error.retryAt=new Date(Date.now()+60000).toISOString();throw error;
          }
          const prompt=interviewFeedback?interviewPrompt(interviewRow,c.language):learning?learningPrompt(input.problem,c.language,input.stage,input.code||''):leetcodeSolutionPrompt(input.problem,c.language,input.feedback||'',input.attemptPlan||{});
          const date=localTime(new Date(),c.timezone).date;
          let reservation;try{reservation=reserveUsage(store,date,provider,input.sessionId,prompt,c.maxOutputTokens,{priority:!learning&&(input.automatic||String(input.sessionId||'').startsWith('automatic:'))?'daily':'optional'});}catch(error){if(provider!=='local'&&providers.includes('local')&&/cost|prices/i.test(error.message)){lastError=error;continue;}throw error;}
          const started=Date.now(),log={provider,stage:learning?'Assistance':'Generate draft',started,sessionId:input.sessionId,problem:input.problem};
          try {
            const result=log.result=await agent.complete(provider,store.secret(provider),providerModel(c,provider),prompt,{...c,requestTimeoutSeconds:Math.max(1,Math.min(c.requestTimeoutSeconds,45,Math.ceil((deadline-Date.now())/1000)))});
            const usage=log.usage=reservation.settle(result);
            let solution;
            if(learning&&input.stage!=='solution'){let value;try{value=JSON.parse(result.text.trim().replace(/^```(?:json)?\s*/,'').replace(/\s*```$/,''));}catch{throw new ProviderError('Provider returned invalid learning JSON','output');}if(typeof value.text!=='string'||value.text.length>30000)throw new ProviderError('Provider returned invalid learning guidance','output');let feedback;if(interviewFeedback){try{feedback=parseInterviewFeedback(value);}catch{throw new ProviderError('Provider returned invalid interview rubric','output');}}solution={text:value.text,...(interviewFeedback?{feedback}:{})};}
            else solution=decodeSolution(result.text);
            store.state.providerActivity={provider,fallbackFrom:provider!==providers[0]?providers[0]:null,at:new Date().toISOString()};
            if(hintTicket){if(hintTicket.row.status!=='active'||Date.now()>=Date.parse(hintTicket.row.deadline))throw Error('Interview ended before the hint was ready');hintTicket.finished=true;}
            if(interviewFeedback){interviewRow.feedback=solution;store.save();}
            recordAssistance(store,date,input.username,input.problem,learning?input.stage:'solution');
            modelRequestLog(store,c,log);
            delete store.state.providerCooldowns[provider];store.providerResult(provider,'working');send(200,{...solution,provider,language:c.language,usage,...(learning?{stage:input.stage}:{})});return;
          }catch(e) {
            if(!log.result&&e.usage){log.result=e.usage;log.usage=reservation.settle(e.usage);}
            modelRequestLog(store,c,{...log,error:e});
            lastError=e;if(e.kind==='output')outputError=e;
            if(e.kind)store.providerResult(provider,e.kind,e.message);cooldown(store,provider,e);
            if(['key','quota','request'].includes(e.kind)) {
              store.state.disabledProviders[provider]={reason:e.message,kind:e.kind,since:new Date().toISOString()};
              agent.notify(`${provider} API needs attention`,e.message+(agent.chooseProvider()?' — trying the configured backup.':' — reconnect a key to resume.'),'error','leetcode');store.save();continue;
            }
            if(['temporary','rate','output'].includes(e.kind))continue;
            throw e;
          }
        }
        if(outputError&&providers.some(p=>providerAvailable(store,p)))throw outputError;
        const nextReady=providers.filter(p=>!store.state.disabledProviders?.[p]).map(p=>Date.parse(store.state.providerCooldowns?.[p]?.until||'')).filter(t=>t>Date.now()).sort((a,b)=>a-b)[0];
        if(nextReady&&(c.modelRouting||!lastError||['temporary','rate'].includes(lastError.kind))){const error=new ProviderError('Configured providers are cooling down','temporary');error.retryAt=new Date(nextReady).toISOString();throw error;}
        throw lastError||Error('No provider is ready. Check local model settings, keys and provider cooldowns.');
      }else if(route==='POST /api/leetcode/verify') {
        const input=await body(req),c=store.state.config;
        if(!c.leetcode?.enabled)throw Error('LeetCode browser mode is off');
        if(typeof input.code!=='string'||!input.code.trim()||input.code.length>60000)throw Error('Invalid draft code');
        send(200,await verifyDraft(input.code,String(input.starterCode||'').slice(0,30000),c.language,c.judge));
      }else if(route==='POST /api/leetcode/daily-completion') {
        const input=await body(req);
        if(!/^\d{4}-\d{2}-\d{2}$/.test(input.date)||!Number.isInteger(input.accepted)||!Number.isInteger(input.target)||input.target<1||input.target>10||input.accepted<input.target||typeof input.username!=='string'||!input.username)throw Error('Invalid daily completion');
        store.state.leetcodeDailyCompletion[input.date]={username:input.username.slice(0,40),accepted:input.accepted,target:input.target,completedAt:new Date().toISOString()};
        const cutoff=new Date(Date.parse(input.date+'T00:00:00Z')-14*86400000).toISOString().slice(0,10);
        for(const date of Object.keys(store.state.leetcodeDailyCompletion))if(date<cutoff)delete store.state.leetcodeDailyCompletion[date];
        store.save();send(200,{ok:true});
      }else if(route==='POST /api/retry') {const {id}=await body(req);send(202,agent.retry(id));}
      else if(route==='POST /api/plan'){send(200,await buildPlan(store,platform,localTime(new Date(),store.state.config.timezone).date));}
      else if(route==='POST /api/contests') {
        if(store.state.config.platform.type!=='sandbox')throw Error('Manage contests on your connected platform');
        const input=await body(req),start=new Date(input.startAt),end=new Date(input.endAt);
        if(!input.name||typeof input.name!=='string'||input.name.length>100||!Number.isFinite(+start)||!Number.isFinite(+end)||+end<=+start)throw Error('Contest name and valid start/end required');
        if(+start<Date.now()-60000)throw Error('Choose a future start time');
        const all=await platform.problems();
        if(!Array.isArray(input.problemIds)||!input.problemIds.length||input.problemIds.length>10||new Set(input.problemIds).size!==input.problemIds.length||input.problemIds.some(id=>!all.some(p=>p.id===id)))throw Error('Choose 1–10 unique catalog questions');
        const contest={id:crypto.randomUUID(),name:input.name,startAt:start.toISOString(),endAt:end.toISOString(),problemIds:input.problemIds};store.state.contests.push(contest);store.save();
        await buildPlan(store,platform,localTime(new Date(),store.state.config.timezone).date);send(201,contest);
      }else if(route==='DELETE /api/contests') {
        const {id}=await body(req);if(agent.running.has('contest:'+id))throw Error('Cannot delete a running contest');
        store.state.contests=store.state.contests.filter(c=>c.id!==id);store.save();await buildPlan(store,platform,localTime(new Date(),store.state.config.timezone).date);send(200,{ok:true});
      }else send(404,{error:'Not found'});
    }catch(e){releaseInterviewHint(store,hintTicket);if(url.pathname==='/api/provider-test')agent.notify('API connection failed',e.message,'error');send(['temporary','rate'].includes(e.kind)?503:400,{error:e.message,...(e.kind?{kind:e.kind}:{}),...(e.resumeModel?{resumeModel:e.resumeModel}:{}),...(['temporary','rate'].includes(e.kind)?{retryAt:e.retryAt||new Date(Date.now()+Math.max(e.retryAfter||0,store.state.config.providerCooldownSeconds||120)*1000).toISOString()}:{} )});}
  });
}
