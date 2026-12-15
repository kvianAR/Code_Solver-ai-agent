(() => {
  function render(){
    if(!state)return;
    const c=state.config,f=$('#advanced-settings');
    if(!f.contains(document.activeElement)){
      for(const key of ['additionalChecks','adaptivePractice'])f.elements[key].checked=c[key]!==false;
      for(const key of ['sessionTokenBudget','maxSessionCalls','dailyCostBudgetUSD'])f.elements[key].value=c[key]??(key==='sessionTokenBudget'?300000:key==='maxSessionCalls'?32:0);
      for(const p of ['groq','gemini','coarena']){f.elements[p+'Input'].value=c.providerPricing?.[p]?.inputPerMillion??'';f.elements[p+'Output'].value=c.providerPricing?.[p]?.outputPerMillion??'';}
    }
    const usage=state.usage?.[state.today]||{},rows=Object.entries(usage.providers||{});
    $('#usage-breakdown').innerHTML=rows.length?'<table><thead><tr><th>Provider</th><th>Calls</th><th>Tokens</th><th>Estimated USD</th></tr></thead><tbody>'+rows.map(([p,row])=>`<tr><td>${esc(p)}</td><td>${row.calls}</td><td>${row.tokens.toLocaleString()}</td><td>${(row.unpricedCalls||row.unpricedCalls===undefined&&row.calls)?'Unknown / partially priced':'$'+row.estimatedCostUSD.toFixed(4)}</td></tr>`).join('')+'</tbody></table>':'No provider breakdown recorded for this day yet.';
    const sessions=Object.entries(usage.sessions||{}).sort((a,b)=>(b[1].startedAt||'').localeCompare(a[1].startedAt||''));
    $('#usage-breakdown').insertAdjacentHTML('beforeend',`<p class="muted">${sessions.length} recorded sessions · Current limit: ${c.sessionTokenBudget||300000} tokens and ${c.maxSessionCalls||32} AI calls per session.</p>`);
    if(sessions.length)$('#usage-breakdown').insertAdjacentHTML('beforeend','<details><summary>Latest session usage</summary><table><thead><tr><th>Session</th><th>Calls</th><th>Tokens</th><th>Estimated USD</th></tr></thead><tbody>'+sessions.slice(0,5).map(([id,row])=>`<tr><td>${id.startsWith('learning:')?'Learning':id.startsWith('interview:')?'Mock interview':id.startsWith('automatic:')||id.startsWith('daily:')?'Daily practice':id.startsWith('provider-test:')||id==='local-test'?'Provider check':'Manual practice'}</td><td>${row.calls}</td><td>${row.tokens.toLocaleString()}</td><td>${(row.unpricedCalls||row.unpricedCalls===undefined&&row.calls)?'Unknown / partially priced':'$'+row.estimatedCostUSD.toFixed(4)}</td></tr>`).join('')+'</tbody></table></details>');
    const failure=globalThis.failureGuide.explain(dailyDiagnostic?.message||'');
    $('#failure-action').textContent=['blocked','waiting','retrying','failed','connection','login','provider'].includes(dailyDiagnostic?.kind)?failure.summary+' '+failure.action:'';
    $('#browser-self-check').disabled=!extension;
  }
  $('#advanced-settings').addEventListener('submit',event=>{
    event.preventDefault();const f=event.currentTarget;
    action(async()=>{
      const pricing={};for(const p of ['groq','gemini','coarena']){const input=f.elements[p+'Input'].value,output=f.elements[p+'Output'].value;if((input==='')!==(output===''))throw Error('Enter both input and output prices, or leave both blank');pricing[p]=input===''?null:{inputPerMillion:Number(input),outputPerMillion:Number(output)};}
      await api('config',{additionalChecks:f.elements.additionalChecks.checked,adaptivePractice:f.elements.adaptivePractice.checked,sessionTokenBudget:Number(f.elements.sessionTokenBudget.value),maxSessionCalls:Number(f.elements.maxSessionCalls.value),dailyCostBudgetUSD:Number(f.elements.dailyCostBudgetUSD.value),providerPricing:pricing});
    });
  });
  $('#browser-self-check').addEventListener('click',async()=>{
    $('#browser-self-check').disabled=true;
    try{const response=await chrome.runtime.sendMessage({type:'extension-self-check'});if(!response?.ok)throw Error(response?.error||'Browser check failed');$('#browser-check-result').textContent=response.report.checks.map(c=>`${c.id}: ${c.status}${c.message?' — '+c.message:''}`).join(' · ');}
    catch(error){toast(error.message);}finally{$('#browser-self-check').disabled=!extension;}
  });
  globalThis.advancedFeatures={render};
})();
