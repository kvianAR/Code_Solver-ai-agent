(() => {
  const section=$('#page-requests');
  const list=$('#request-rows'),modelFilter=$('#request-model');
  let rows=[],limit=50,loading=false;
  const failure=row=>['Failed','Rejected'].includes(row.status);
  const token=n=>Number.isFinite(n)?n.toLocaleString():'—';

  function requestCost(row){
    if(!Number.isFinite(row.cost))return ['Model test','Generate draft','Assistance'].includes(row.stage)?'Unknown':'—';
    const amount=row.cost===0?'$0.00':row.cost<0.00000001?'$'+row.cost.toExponential(2):'$'+row.cost.toFixed(8);
    const source={reported:'Actual',estimated:'Est.',free:'Free'}[row.costSource]||'Est.';
    return `${amount}<small>${source}</small>`;
  }

  function render(){
    const day=new Intl.DateTimeFormat('en-CA',{timeZone:state.config.timezone,dateStyle:'short'});
    const today=day.format(new Date());
    const activity=$('#request-activity').value,model=modelFilter.value;
    const question=$('#request-question').value.trim().toLowerCase();
    const filtered=rows.filter(row=>
      ($('#request-period').value==='all'||day.format(new Date(row.at))===today)&&
      (!activity||row.stage===activity)&&(!model||row.model===model)&&
      (!question||row.question?.toLowerCase().includes(question))&&(!$('#request-errors').checked||failure(row)));
    const groups=Map.groupBy(filtered.slice(0,limit),row=>row.question|| (row.stage==='Model test'?'Model tests':'General activity'));
    list.innerHTML=[...groups].map(([question,events])=>
      `<tr class="request-group"><th colspan="9" scope="rowgroup">${esc(question)}</th></tr>`+events.map(row=>{
      const statusClass=failure(row)?'fail':['Accepted','Passed'].includes(row.status)?'pass':'pending';
      const time=formatDate(row.at,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',second:'2-digit'});
      return `<tr><td>${esc(time)}</td>
        <td><strong>${esc(row.stage)}</strong><small>${esc([row.question,row.mode].filter(Boolean).join(' · '))}</small></td>
        <td>${esc(row.label||'—')}${row.model&&row.model!==row.label?`<small>${esc(row.model)}</small>`:''}</td>
        <td><span class="model-status" data-status="${statusClass}">${esc(row.status)}${row.httpStatus?' · '+Number(row.httpStatus):''}</span>
          ${row.reason?`<small>${esc(row.reason)}</small>`:''}
          ${row.retryAt?`<small>Scheduled ${esc(formatDate(row.retryAt,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}))}</small>`:''}</td>
        <td>${token(row.inputTokens)}</td><td>${token(row.outputTokens)}</td>
        <td>${row.estimatedTotal?'~':''}${token(row.totalTokens)}</td>
        <td>${Number.isFinite(row.durationMs)?(row.durationMs/1000).toFixed(1)+' s':'—'}</td>
        <td>${requestCost(row)}</td></tr>`;
    }).join('')).join('');
    $('#request-count').textContent=filtered.length?`Showing ${Math.min(filtered.length,limit)} of ${filtered.length} events · ${state.config.timezone}`:'No requests match these filters.';
    $('#request-more').hidden=filtered.length<=limit;
  }

  async function refresh(){
    if(loading||!connection||!state)return;
    loading=true;
    $('#request-refresh').disabled=true;
    $('#request-count').textContent='Loading requests…';
    try{
      const [{rows:serverRows},local]=await Promise.all([api('request-logs'),
        extension?chrome.storage.local.get('browserRequestLogs'):{}]);
      rows=[...serverRows,...(local.browserRequestLogs||[]).map(row=>{
        const id=row.provider,entry=state.config.modelEntries?.[id];
        return {...row,label:row.label||entry?.label||id,model:row.model||entry?.model||state.config.models?.[id]};
      })].filter(row=>Number.isFinite(Date.parse(row.at))).sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
      const selected=modelFilter.value;
      const models=[...new Set(rows.map(row=>row.model).filter(Boolean))].sort();
      modelFilter.replaceChildren(new Option('All models',''),...models.map(model=>new Option(model,model)));
      modelFilter.value=models.includes(selected)?selected:'';
      render();
    }catch(error){$('#request-count').textContent=error.message;}
    finally{loading=false;$('#request-refresh').disabled=false;}
  }
  section.addEventListener('input',()=>{limit=50;if(state)render();});
  $('#request-refresh').addEventListener('click',refresh);
  $('#request-more').addEventListener('click',()=>{limit+=50;render();});
  setInterval(()=>{if(page==='requests')refresh();},15000);
  globalThis.requestLogs={refresh};
})();
