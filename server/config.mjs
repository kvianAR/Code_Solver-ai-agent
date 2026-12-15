import fs from 'node:fs';
import {localBase} from './local-ai.mjs';
import {DEFAULT_REQUEST_LOG_RETENTION} from '../extension/request-log-retention.js';
export const DEFAULT = JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url)));
export function modelBaseUrl(value) {
  if(typeof value!=='string'||value.length>2048)throw Error('Enter an HTTPS API base URL');
  const url=new URL(value);
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.hostname==='localhost'||url.hostname.endsWith('.localhost'))throw Error('Use an HTTPS API base URL without credentials or query parameters');
  return url.href.replace(/\/+$/,'');
}
export function validateRequestLogRetention(value){
  const {enabled,days}=value||{};
  if(typeof enabled!=='boolean'||!Number.isSafeInteger(days)||days<1)throw Error('Enter a whole number of days greater than zero');
  return {enabled,days};
}
export function validateConfig(input) {
  const c = structuredClone(input);
  c.requestLogRetention=validateRequestLogRetention(c.requestLogRetention??DEFAULT_REQUEST_LOG_RETENTION);
  if(!c.models?.coarena&&Array.isArray(c.providerOrder)&&!c.providerOrder.includes('coarena')){
    c.providerOrder.push('coarena');
  }
  c.models={coarena:'claude-fable-5-2',...c.models};
  c.providerPricing={coarena:null,...c.providerPricing};
  c.modelRouting ??= false;
  c.modelEntries ??= {};
  c.modelPriorities ??= {};
  c.removedBuiltinModels ??= [];
  if(!Array.isArray(c.removedBuiltinModels)||c.removedBuiltinModels.some(id=>!['groq','gemini','coarena'].includes(id)))throw Error('Invalid removed built-in models');
  if(typeof c.modelRouting!=='boolean')throw Error('Invalid model routing');
  for(const [id,entry] of Object.entries(c.modelEntries)){
    if(!/^model-[a-f0-9]{32}$/.test(id)||!entry||typeof entry.label!=='string'||!entry.label.trim()||entry.label.length>80||
      typeof entry.model!=='string'||!/^[a-zA-Z0-9._:/-]{1,200}$/.test(entry.model))throw Error('Invalid model entry');
    entry.baseUrl=modelBaseUrl(entry.baseUrl);
    if(entry.pricing!=null){
      const rate=entry.pricing;
      if(!['manual','catalog'].includes(rate.source)||!['inputPerMillion','outputPerMillion'].every(k=>Number.isFinite(rate[k])&&rate[k]>=0&&rate[k]<=10000))throw Error('Enter valid input and output prices');
      entry.pricing={inputPerMillion:rate.inputPerMillion,outputPerMillion:rate.outputPerMillion,source:rate.source};
    }
  }
  for(const [id,rank] of Object.entries(c.modelPriorities)){
    if(!(['groq','gemini','coarena'].includes(id)||Object.hasOwn(c.modelEntries,id))||
      (rank!==null&&(!Number.isSafeInteger(rank)||rank<0)))throw Error('Invalid model priority');
  }
  c.reviewBeforeSubmit ??= false;
  c.automaticRetryMinutes ??= 60;
  c.submissionPacing ??= 'off';
  c.submissionGapMinutes ??= 40;
  c.submissionSkillLevel ??= 'intermediate';
  if(!['off','auto','custom'].includes(c.submissionPacing))throw Error('Invalid submission pacing mode');
  if(!Number.isInteger(c.submissionGapMinutes)||c.submissionGapMinutes<5||c.submissionGapMinutes>180)throw Error('Submission gap must be 5–180 minutes');
  if(!['beginner','intermediate','advanced'].includes(c.submissionSkillLevel))throw Error('Invalid practice skill level');
  c.groqBaseUrl ??= 'https://api.groq.com/openai/v1';
  c.additionalChecks ??= true;c.adaptivePractice ??= true;
  c.sessionTokenBudget ??= 300000;c.maxSessionCalls ??= 32;c.dailyCostBudgetUSD ??= 0;
  c.providerPricing ??= {groq:null,gemini:null};
  c.dailyReservePerQuestion??=6000;c.providerCooldownSeconds??=120;
  c.localAI={enabled:false,backend:'ollama',baseUrl:'http://127.0.0.1:11434',model:'',cloudFallback:true,preference:'local-first',...c.localAI};
  if(!Number.isInteger(c.dailyReservePerQuestion)||c.dailyReservePerQuestion<1000||c.dailyReservePerQuestion>100000||!Number.isInteger(c.providerCooldownSeconds)||c.providerCooldownSeconds<30||c.providerCooldownSeconds>1800)throw Error('Invalid daily reserve or provider cooldown');
  if(typeof c.localAI.enabled!=='boolean'||typeof c.localAI.cloudFallback!=='boolean'||!['ollama','lmstudio'].includes(c.localAI.backend)||!['local-first','cloud-first'].includes(c.localAI.preference)||typeof c.localAI.model!=='string'||c.localAI.model.length>160)throw Error('Invalid local AI settings');
  localBase(c);
  if(typeof c.additionalChecks!=='boolean'||typeof c.adaptivePractice!=='boolean')throw Error('Invalid practice controls');
  if(!Number.isInteger(c.sessionTokenBudget)||c.sessionTokenBudget<1000||c.sessionTokenBudget>1000000||!Number.isInteger(c.maxSessionCalls)||c.maxSessionCalls<1||c.maxSessionCalls>1000)throw Error('Invalid session budget');
  if(!Number.isFinite(c.dailyCostBudgetUSD)||c.dailyCostBudgetUSD<0||c.dailyCostBudgetUSD>10000)throw Error('Invalid cost budget');
  for(const p of ['groq','gemini','coarena'])if(c.providerPricing[p]!==null&&c.providerPricing[p]!==undefined){const rate=c.providerPricing[p];if(!rate||!['inputPerMillion','outputPerMillion'].every(k=>Number.isFinite(rate[k])&&rate[k]>=0&&rate[k]<=10000))throw Error('Enter valid input and output prices');}
  if(typeof c.reviewBeforeSubmit!=='boolean')throw Error('Invalid review setting');
  if(!Number.isInteger(c.automaticRetryMinutes)||c.automaticRetryMinutes<15||c.automaticRetryMinutes>240)throw Error('Retry interval must be 15–240 minutes');
  const base=new URL(c.groqBaseUrl);
  if(base.username||base.password||base.search||base.hash||!(base.protocol==='https:'||base.protocol==='http:'&&['127.0.0.1','localhost'].includes(base.hostname)))throw Error('Use HTTPS or a local HTTP proxy for Groq');
  new Intl.DateTimeFormat('en', { timeZone: c.timezone });
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(c.dailyStartTime)) throw Error('Time must be HH:MM');
  for (const [key, min, max] of [['dailyQuestionCount',1,10],['planLengthDays',1,28],['maxAttempts',1,8],['retryBaseSeconds',1,60],['maxRetrySeconds',1,600],['dailyTokenBudget',1000,1000000],['maxOutputTokens',128,16384],['requestTimeoutSeconds',5,180],['autoContestDurationMinutes',5,360],['autoContestQuestionCount',1,10]]) {
    if (!Number.isInteger(c[key]) || c[key] < min || c[key] > max) throw Error(`Invalid ${key}`);
  }
  if (!['python','javascript'].includes(c.language)) throw Error('Language must be python or javascript');
  if (!['natural','direct'].includes(c.ownedSolutionStyle)) throw Error('Invalid owned test solution style');
  if (!Array.isArray(c.allowedDifficulties) || !c.allowedDifficulties.length || c.allowedDifficulties.some(x=>!['Easy','Medium','Hard'].includes(x))) throw Error('Choose at least one difficulty');
  if (!Array.isArray(c.providerOrder) || !c.providerOrder.length || new Set(c.providerOrder).size !== c.providerOrder.length || c.providerOrder.some(x=>!['groq','gemini','coarena'].includes(x))) throw Error('Invalid providers');
  for (const p of ['groq','gemini','coarena']) if (typeof c.models?.[p] !== 'string' || !/^[a-zA-Z0-9._\/-]{1,120}$/.test(c.models[p])) throw Error(`Invalid ${p} model`);
  if (!['sandbox','http'].includes(c.platform?.type)) throw Error('Unknown platform');
  if (c.platform.type === 'http' && !/^https?:\/\//.test(c.platform.baseUrl)) throw Error('Platform URL required');
  if (c.notificationWebhook && !c.notificationWebhook.startsWith('https://')) throw Error('Webhook must use HTTPS');
  if (c.planRefreshDay !== 'Monday') throw Error('Plan refresh day must be Monday');
  if (![c.autoMode,c.contestMode,c.preferQuestionOfTheDay,c.autoWeeklyContest].every(x=>typeof x==='boolean')) throw Error('Invalid switches');
  if(c.leetcode&&typeof c.leetcode.enforceUsername!=='boolean')c.leetcode.enforceUsername=false;
  if (typeof c.leetcode?.enabled!=='boolean'||typeof c.leetcode?.username!=='string'||!/^[a-zA-Z0-9_-]{1,40}$/.test(c.leetcode.username)||typeof c.leetcode.enforceUsername!=='boolean') throw Error('Invalid LeetCode browser settings');
  if(!['chrome','brave'].includes(c.leetcode.browser))throw Error('Choose Chrome or Brave for background wake');
  if (!['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'].includes(c.autoContestDay)) throw Error('Invalid auto contest day');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(c.autoContestTime)) throw Error('Auto contest time must be HH:MM');
  if (!Number.isInteger(c.judge?.timeoutSeconds) || c.judge.timeoutSeconds < 1 || c.judge.timeoutSeconds > 30 || !Number.isInteger(c.judge.memoryMB) || c.judge.memoryMB<64 || c.judge.memoryMB>512 || typeof c.judge.cpus!=='number' || c.judge.cpus<0.1 || c.judge.cpus>2) throw Error('Invalid judge limits');
  return c;
}
