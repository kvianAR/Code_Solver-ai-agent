(() => {
  function render(){
    if(!state)return;
    const usage=state.usage?.[state.today]||{},rows=Object.entries(usage.providers||{});
    $('#usage-breakdown').innerHTML=rows.length?'<table><thead><tr><th>Provider</th><th>Calls</th><th>Tokens</th><th>Estimated USD</th></tr></thead><tbody>'+rows.map(([p,row])=>`<tr><td>${esc(state.config.modelEntries?.[p]?.label||p)}</td><td>${row.calls}</td><td>${row.tokens.toLocaleString()}</td><td>${(row.unpricedCalls||row.unpricedCalls===undefined&&row.calls)?'Unknown / partially priced':'$'+row.estimatedCostUSD.toFixed(4)}</td></tr>`).join('')+'</tbody></table>':'No provider breakdown recorded for this day yet.';
    const sessions=Object.entries(usage.sessions||{}).sort((a,b)=>(b[1].startedAt||'').localeCompare(a[1].startedAt||''));
    if(sessions.length)$('#usage-breakdown').insertAdjacentHTML('beforeend','<details><summary>Latest session usage</summary><table><thead><tr><th>Session</th><th>Calls</th><th>Tokens</th><th>Estimated USD</th></tr></thead><tbody>'+sessions.slice(0,5).map(([id,row])=>`<tr><td>${id.startsWith('learning:')?'Learning':id.startsWith('interview:')?'Mock interview':id.startsWith('automatic:')||id.startsWith('daily:')?'Daily practice':id.startsWith('provider-test:')||id==='local-test'?'Provider check':'Manual practice'}</td><td>${row.calls}</td><td>${row.tokens.toLocaleString()}</td><td>${(row.unpricedCalls||row.unpricedCalls===undefined&&row.calls)?'Unknown / partially priced':'$'+row.estimatedCostUSD.toFixed(4)}</td></tr>`).join('')+'</tbody></table></details>');
    const failure=globalThis.failureGuide.explain(dailyDiagnostic?.message||'');
    $('#failure-action').textContent=['blocked','waiting','retrying','failed','connection','login','provider'].includes(dailyDiagnostic?.kind)?failure.summary+' '+failure.action:'';
    $('#browser-self-check').disabled=!extension;
  }
  $('#browser-self-check').addEventListener('click',async()=>{
    $('#browser-self-check').disabled=true;
    try{const response=await chrome.runtime.sendMessage({type:'extension-self-check'});if(!response?.ok)throw Error(response?.error||'Browser check failed');$('#browser-check-result').textContent=response.report.checks.map(c=>`${c.id}: ${c.status}${c.message?' — '+c.message:''}`).join(' · ');}
    catch(error){toast(error.message);}finally{$('#browser-self-check').disabled=!extension;}
  });
  globalThis.advancedFeatures={render};
})();
