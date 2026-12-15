export const DEFAULT_REQUEST_LOG_RETENTION={enabled:true,days:7};

export function retainRequestLogs(rows,retention,limit,now=Date.now()){
  const cutoff=now-retention.days*86400000;
  const recent=retention.enabled?rows.filter(row=>Date.parse(row?.at)>cutoff):rows;
  return recent.length===rows.length&&rows.length<=limit?rows:recent.slice(0,limit);
}
