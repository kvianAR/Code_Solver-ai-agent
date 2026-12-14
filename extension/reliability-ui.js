(() => {
  let healthAt=0,healthBusy=false;
  function healthRows(checks){$('#connection-health').innerHTML=checks.map(row=>`<p><strong>${row.ok?'✓':'○'} ${esc({extension:'Extension',server:'Agent server',login:'LeetCode login',ai:'AI providers'}[row.id]||row.id)}</strong> · ${esc(row.message)}</p>`).join('');}
  async function health(force=false){
    if(healthBusy||!force&&Date.now()-healthAt<15000)return;
    healthBusy=true;
    try{
      if(extension){
        const result=await chrome.runtime.sendMessage({type:'connection-health',refresh:force});if(!result?.ok)throw Error(result?.error||'Background health check unavailable');
        healthRows(result.checks);const r=result.recovery;
        $('#wake-recovery').textContent=r?`Last missed-run recovery: ${formatDate(r.resumedAt,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})}. Retained ${r.acceptedRetained} accepted daily questions for ${r.username}.`:'';
      }else healthRows([{id:'server',ok:!!state,message:state?'Connected through this dashboard':'Connection unavailable'},{id:'extension',ok:false,message:'Open the extension for browser login, background recovery and account checks'}]);
      healthAt=Date.now();
    }catch(e){healthRows([{id:'extension',ok:false,message:e.message}]);}
    finally{healthBusy=false;}
  }
  function render(){
    if(!state)return;
    $('#health-reconnect').disabled=!extension;
    const profiles=state.extensionHealth||[],latest=[...profiles].sort((a,b)=>b.seenAt.localeCompare(a.seenAt))[0];
    $('#installed-version-health').textContent=extension?`Installed extension ${chrome.runtime.getManifest().version} · Server ${state.serverVersion}. ${chrome.runtime.getManifest().version===state.serverVersion?'Versions match.':'Apply the installed update while no run is active.'}`:latest?`Last extension heartbeat: ${latest.version} · ${latest.fresh?'recent':'stale'} · ${latest.versionMatches?'version matches':'update required'} · ${latest.accepted}/${latest.target} accepted · ${latest.status} · ${latest.reason}.`:'No extension heartbeat received yet. Reload the installed extension; a server update alone does not reload Chrome.';
    if(page==='today')health().catch(e=>toast(e.message));
  }
  function offline(){healthAt=0;if(extension)health();else healthRows([{id:'server',ok:false,message:'Server connection unavailable. Start Practice Ex. and reconnect.'}]);}
  $('#health-check').addEventListener('click',()=>health(true));
  $('#health-reconnect').addEventListener('click',async()=>{
    const button=$('#health-reconnect');button.disabled=true;
    try{const result=await chrome.runtime.sendMessage({type:'connect-local-agent'});if(!result?.ok||!result.connected)throw Error(result?.error||'Start Practice Ex. on this Mac first');connection=await loadConnection();await health(true);await refresh();toast('Agent reconnected; daily safety checks remain active.');}catch(e){toast(e.message);}finally{button.disabled=!extension;}
  });
  globalThis.reliabilityFeatures={render,offline};
})();
