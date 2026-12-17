(() => {
  function render(){
    const c=state.config,p=state.dailyProtection;
    $('#protected-daily-budget').textContent=p?`${p.remaining} daily questions remaining.`:'';
    $('#provider-recovery').textContent=Object.entries(state.providerCooldowns||{}).filter(([,row])=>Date.parse(row.until)>Date.now()).map(([name,row])=>`${c.modelEntries?.[name]?.label||name} retries at ${formatDate(row.until,{hour:'2-digit',minute:'2-digit'})}`).join(' · ');
    const readiness=state.dailyReadiness;
    if(readiness)$('#readiness-result').textContent=`Daily readiness: ${readiness.checks.map(row=>row.message).join(' · ')}`;
  }
  $('#readiness-check').addEventListener('click',async()=>{
    try{state.dailyReadiness=await api('readiness');render();}catch(error){toast(error.message);}
  });
  globalThis.practicePlus={render};
})();
