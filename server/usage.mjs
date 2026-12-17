const pendingByStore=new WeakMap();

// Reserve before awaiting a provider so concurrent requests cannot overspend a budget.
export function reserveUsage(store,date,provider,sessionId,prompt,outputLimit,{modelLimit}={}) {
  const c=store.state.config,input=Math.ceil(prompt.length/3);
  const usage=store.state.usage[date]||{tokens:0,calls:0};
  const remaining=c.dailyTokenBudget-(usage.tokens||0)-input;
  const maxOutputTokens=Math.min(outputLimit??remaining,remaining,modelLimit??Infinity);
  let pending=pendingByStore.get(store);
  if(maxOutputTokens<1||outputLimit!==undefined&&outputLimit>remaining){
    const held=pending?.get(date)||0;
    if(held&&remaining+held>=Math.max(1,outputLimit??1)){
      throw Object.assign(Error('Waiting for another AI request to finish using the daily budget'),{kind:'temporary'});
    }
    throw Error('Daily token budget reached');
  }
  const tokens=input+maxOutputTokens;
  usage.providers||={};usage.sessions||={};
  sessionId=typeof sessionId==='string'&&/^[\w:.-]{1,160}$/.test(sessionId)&&!['__proto__','constructor','prototype'].includes(sessionId)?sessionId:'manual:'+date;
  const session=usage.sessions[sessionId]||{tokens:0,calls:0,estimatedCostUSD:0,unpricedCalls:0,startedAt:new Date().toISOString()};
  const totals=usage.providers[provider]||{tokens:0,calls:0,estimatedCostUSD:0,estimatedCalls:0,unpricedCalls:0};
  const rate=provider==='local'?{inputPerMillion:0,outputPerMillion:0}:c.modelEntries?.[provider]?.pricing??c.providerPricing?.[provider];
  const priced=rate&&Number.isFinite(rate.inputPerMillion)&&Number.isFinite(rate.outputPerMillion);
  const cost=priced?(input*rate.inputPerMillion+maxOutputTokens*rate.outputPerMillion)/1e6:0;
  if(session.unpricedCalls===undefined)session.unpricedCalls=session.calls;
  store.state.usage[date]=usage;usage.sessions[sessionId]=session;usage.providers[provider]=totals;
  usage.tokens+=tokens;usage.calls++;usage.estimatedCostUSD=(usage.estimatedCostUSD||0)+cost;
  for(const item of [session,totals]){item.tokens+=tokens;item.calls++;item.estimatedCostUSD+=cost;}
  totals.estimatedCalls++;
  if(!priced){totals.unpricedCalls=(totals.unpricedCalls||0)+1;session.unpricedCalls=(session.unpricedCalls||0)+1;}
  store.save();
  if(!pending){pending=new Map();pendingByStore.set(store,pending);}
  pending.set(date,(pending.get(date)||0)+tokens);
  let settled=false;
  return {maxOutputTokens,settle(result,{incomplete=false}={}){
    if(settled)return;settled=true;
    const remainingHeld=pending.get(date)-tokens;
    if(remainingHeld)pending.set(date,remainingHeld);else pending.delete(date);
    const valid=value=>Number.isInteger(value)&&value>=0&&value<=1e7;
    const hasSplit=valid(result.inputTokens)&&valid(result.outputTokens);
    const estimatedOutput=outputLimit===undefined?Math.ceil((result.text?.length||0)/3):maxOutputTokens;
    const actual=valid(result.tokens)?result.tokens:hasSplit?result.inputTokens+result.outputTokens:input+(incomplete?0:estimatedOutput);
    const split=valid(result.inputTokens)&&valid(result.outputTokens)&&result.inputTokens+result.outputTokens<=actual;
    const reported=Number.isFinite(result.reportedCost)&&result.reportedCost>=0;
    const free=priced&&rate.inputPerMillion===0&&rate.outputPerMillion===0;
    const estimate=priced?(split?
      result.inputTokens*rate.inputPerMillion+result.outputTokens*rate.outputPerMillion:
      input*rate.inputPerMillion+(incomplete?0:estimatedOutput)*rate.outputPerMillion)/1e6:0;
    const actualCost=reported?result.reportedCost:estimate;
    if(reported&&!priced){totals.unpricedCalls--;session.unpricedCalls--;}
    for(const item of [usage,session,totals]){item.tokens=Math.max(0,item.tokens-tokens+actual);item.estimatedCostUSD=Math.max(0,item.estimatedCostUSD-cost+actualCost);}
    if(split)totals.estimatedCalls--;
    store.save();
    return {tokens:actual,estimatedCostUSD:priced||reported?actualCost:null,estimated:!split,
      requestCostUSD:reported||priced&&split||free?actualCost:null,
      costSource:reported?'reported':free?'free':priced&&split?'estimated':null};
  }};
}
