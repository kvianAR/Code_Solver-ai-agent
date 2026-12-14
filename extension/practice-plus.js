(() => {
  let weekly=null;
  function render(){
    const c=state.config,p=state.dailyProtection,f=$('#reliability-settings');
    $('#protected-daily-budget').textContent=p?`${p.tokens.toLocaleString()} tokens reserved for ${p.remaining} remaining questions.`:'';
    $('#provider-recovery').textContent=Object.entries(state.providerCooldowns||{}).filter(([,row])=>Date.parse(row.until)>Date.now()).map(([name,row])=>`${c.modelEntries?.[name]?.label||name} retries at ${formatDate(row.until,{hour:'2-digit',minute:'2-digit'})}`).join(' · ');
    if(!f.contains(document.activeElement)){
      f.elements.dailyReservePerQuestion.value=c.dailyReservePerQuestion||6000;
      f.elements.providerCooldownSeconds.value=c.providerCooldownSeconds||120;
    }
    if(!$('#weekly-account').value)$('#weekly-account').value=leetcodeAccount||'';
    const readiness=state.dailyReadiness;
    if(readiness)$('#readiness-result').textContent=`Daily readiness: ${readiness.checks.map(row=>row.message).join(' · ')}`;
  }
  $('#readiness-check').addEventListener('click',async()=>{
    try{state.dailyReadiness=await api('readiness');render();}catch(error){toast(error.message);}
  });
  $('#reliability-settings').addEventListener('submit',event=>{
    event.preventDefault();
    const f=event.currentTarget;
    action(()=>api('config',{dailyReservePerQuestion:Number(f.elements.dailyReservePerQuestion.value),providerCooldownSeconds:Number(f.elements.providerCooldownSeconds.value)}));
  });
  $('#weekly-load').addEventListener('click',async()=>{
    try{
      const username=$('#weekly-account').value.trim();
      if(!username)throw Error('Enter a LeetCode account');
      weekly=await api('study/weekly?username='+encodeURIComponent(username));
      $('#weekly-report').replaceChildren(...(weekly.days||[]).map(day=>{
        const row=document.createElement('p');
        row.textContent=`${day.date}: ${day.accepted??'Unknown'} accepted${day.target?' / '+day.target:''}`;
        return row;
      }));
      $('#weekly-download').disabled=false;
    }catch(error){toast(error.message);}
  });
  $('#weekly-download').addEventListener('click',()=>{
    if(!weekly)return;
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([JSON.stringify(weekly,null,2)],{type:'application/json'}));
    link.download='practice-weekly.json';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  });
  globalThis.practicePlus={render};
})();
