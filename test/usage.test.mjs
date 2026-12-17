import test from 'node:test';
import assert from 'node:assert/strict';
import {reserveUsage} from '../server/usage.mjs';
const date='2026-10-28';
function store(extra={}){return {state:{config:{dailyTokenBudget:10000,sessionTokenBudget:1000,maxSessionCalls:2,providerPricing:{groq:{inputPerMillion:1,outputPerMillion:2}},dailyCostBudgetUSD:0,...extra},usage:{}},save(){}};}
test('drafts use the remaining daily allowance and release unused tokens',()=>{
 const s=store();
 const held=reserveUsage(s,date,'groq','run','abc');
 assert.equal(held.maxOutputTokens,9999);
 assert.throws(()=>reserveUsage(s,date,'groq','run','abc'),error=>error.kind==='temporary'&&/daily budget/.test(error.message));
 held.settle({tokens:15,inputTokens:10,outputTokens:5});
 const next=reserveUsage(s,date,'groq','run','abc',undefined,{modelLimit:8200});
 assert.equal(next.maxOutputTokens,8200);
 next.settle({},{incomplete:true});
 assert.equal(s.state.usage[date].tokens,16);
});
test('reported usage settles reservations exactly once and records provider cost',()=>{
  const s=store(),held=reserveUsage(s,date,'groq','run','abc',500);
  held.settle({tokens:15,inputTokens:10,outputTokens:5});held.settle({tokens:0,inputTokens:0,outputTokens:0});
  assert.equal(s.state.usage[date].tokens,15);assert.equal(s.state.usage[date].providers.groq.calls,1);
  assert.equal(s.state.usage[date].estimatedCostUSD,0.00002);
});
test('untrusted session identifiers do not modify object prototypes',()=>{
  const s=store();reserveUsage(s,date,'groq','__proto__','abc',128);
  assert.equal(Object.prototype.tokens,undefined);assert.equal(s.state.usage[date].sessions['manual:'+date].calls,1);
});

test('a denied first request does not create a charged usage record',()=>{
  const s=store({dailyTokenBudget:100});
  assert.throws(()=>reserveUsage(s,date,'groq','run','abc',128),/Daily token budget/);
  assert.equal(s.state.usage[date],undefined);
});

test('malformed provider token splits cannot erase a reserved cost',()=>{
  const s=store(),held=reserveUsage(s,date,'groq','run','abc',500);
  held.settle({tokens:15,inputTokens:-10,outputTokens:25});
  assert.ok(s.state.usage[date].estimatedCostUSD>0);assert.equal(s.state.usage[date].providers.groq.estimatedCalls,1);
});

test('legacy session limits do not block calls or erase usage history',()=>{
 const s=store({sessionTokenBudget:1000,maxSessionCalls:1});
 for(let i=0;i<3;i++)reserveUsage(s,date,'groq','session','abc',500);
 assert.equal(s.state.usage[date].sessions.session.tokens,1503);
 assert.equal(s.state.usage[date].sessions.session.calls,3);
});

test('unreported generation cost uses the estimated generated text instead of the full allowance',()=>{
 const s=store(),held=reserveUsage(s,date,'groq','run','abc');
 const usage=held.settle({text:'draft code'});
 assert.equal(usage.tokens,5);
 assert.equal(usage.estimatedCostUSD,0.000009);
 assert.equal(usage.requestCostUSD,null);
});
