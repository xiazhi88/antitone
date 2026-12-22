// Only the news feed is federated. No write, quote, model or update capability here.
const YUSHANG_WIRE_ID=/^[A-Za-z0-9_-]{1,120}$/;
const YUSHANG_SERVICE_ID=/^[0-9a-f]{32}$/;
const YUSHANG_SCOPED=/^ysv_([0-9a-f]{32})_([A-Za-z0-9_-]{1,120})$/;
const YUSHANG_MAIN='primary';
export function yushangServiceRows(yushangRows=[]){
  return yushangRows.map(({id,name,base_url,enabled,api_key})=>({id,name,base_url,enabled,api_key:api_key||''}));
}
export function yushangValidateServices(yushangRows,yushangMain,yushangPrior,yushangSaved,yushangBase,yushangCheck){
  if(!Array.isArray(yushangRows)||yushangRows.length>5)throw new Error('最多添加 5 个附加新闻服务。');
  const yushangOrigins=new Set([new URL(yushangMain.base_url).origin]);
  const yushangIds=new Set();
  for(const yushangRow of yushangRows){
    const {id,name,base_url,enabled,api_key}=yushangRow;
    if(!YUSHANG_SERVICE_ID.test(id)||yushangIds.has(id)||typeof enabled!=='boolean'||typeof name!=='string'||!name.trim()||[...name].length>32||/[\x00-\x1f\x7f]/.test(name))throw new Error('请检查附加服务名称或重新添加服务。');
    const yushangOrigin=new URL(yushangBase(base_url)).origin;
    if(yushangOrigin!==base_url)throw new Error('附加服务请填写根地址，不带路径。');
    if(yushangOrigins.has(yushangOrigin))throw new Error('采集端地址重复，请为每个服务使用不同的地址。');
    if(enabled&&!api_key)throw new Error('启用附加服务前，请填写该服务的访问密钥。');
    if(api_key===yushangSaved){
      if(!yushangPrior.some(yushangOld=>yushangOld.id===id&&yushangOld.base_url===base_url&&yushangOld.api_key===yushangSaved))throw new Error('服务地址已变更，请重新填写访问密钥。');
    }else yushangCheck(base_url,api_key);
    yushangOrigins.add(yushangOrigin);yushangIds.add(id);
  }
  return yushangServiceRows(yushangRows);
}
export function yushangReadbackMatches(yushangRows,yushangLoaded,yushangSaved){
  const yushangExpected=yushangRows.map(yushangRow=>({...yushangRow,api_key:yushangRow.api_key?yushangSaved:''}));
  return JSON.stringify(yushangServiceRows(yushangExpected))===JSON.stringify(yushangServiceRows(yushangLoaded));
}
// Use the article URL, never the provider endpoint, headline alone or a bare row ID.
function yushangArticle(yushangRow){
  const yushangRaw=yushangRow.source?.url??yushangRow.source_url;
  if(typeof yushangRaw!=='string'||yushangRaw.length>3000)return '';
  try{
    const yushangUrl=new URL(yushangRaw);
    if(!['http:','https:'].includes(yushangUrl.protocol)||yushangUrl.username||yushangUrl.password)return '';
    if(yushangUrl.pathname==='/'&&!yushangUrl.search)return '';
    if(!yushangUrl.hash.startsWith('#/'))yushangUrl.hash='';
    for(const yushangKey of [...yushangUrl.searchParams.keys()])if(/^(utm_.+|gclid|fbclid)$/i.test(yushangKey))yushangUrl.searchParams.delete(yushangKey);
    return yushangUrl.href;
  }catch{return '';}
}
export function yushangRouteId(yushangId){
  const yushangMatch=YUSHANG_SCOPED.exec(String(yushangId));
  if(yushangMatch)return {service:yushangMatch[1],raw:yushangMatch[2]};
  if(String(yushangId).startsWith('ysv_'))throw new Error('服务编号无效');
  return {service:YUSHANG_MAIN,raw:String(yushangId)};
}
function yushangScoped(yushangService,yushangId){
  if(!['string','number'].includes(typeof yushangId)||!YUSHANG_WIRE_ID.test(yushangId)||String(yushangId).startsWith('ysv_')||/^stream$/i.test(yushangId))return '';
  return yushangService===YUSHANG_MAIN?String(yushangId):`ysv_${yushangService}_${yushangId}`;
}
export function yushangEndpoints(yushangConfig){
  const yushangAll=[{...yushangConfig.newshub,id:YUSHANG_MAIN,name:'主服务'}];
  for(const yushangService of yushangConfig.yushang_services||[]){
    if(yushangService.enabled===true&&YUSHANG_SERVICE_ID.test(yushangService.id))yushangAll.push(yushangService);
  }
  return yushangAll;
}
// One instance per settings generation. A single in-flight response can never revive a removed service.
export function yushangCreateNewsIndex(){
  const yushangByUrl=new Map(),yushangById=new Map();
  function yushangIndex(yushangBatches,yushangLimit=3000){
    const yushangOutput=new Map();
    for(const {service:yushangService,items:yushangItems} of yushangBatches){
      if(yushangService.id!==YUSHANG_MAIN&&!YUSHANG_SERVICE_ID.test(yushangService.id))continue;
      for(const yushangItem of yushangItems){
        if(!yushangItem||!(typeof yushangItem.title==='string'||typeof yushangItem.title_zh==='string')||yushangItem.id==null)continue;
        const yushangLocalId=yushangScoped(yushangService.id,yushangItem.id);
        if(!yushangLocalId)continue;
        const yushangStory=yushangItem.story_id==null?'':yushangScoped(yushangService.id,yushangItem.story_id);
        const yushangUrl=yushangArticle(yushangItem);
        let yushangGroup=yushangById.get(yushangLocalId);
        if(yushangGroup&&yushangGroup.url&&yushangUrl&&yushangGroup.url!==yushangUrl)continue;
        if(!yushangGroup&&yushangUrl)yushangGroup=yushangByUrl.get(yushangUrl);
        if(!yushangGroup)yushangGroup={id:yushangLocalId,url:yushangUrl,refs:new Map()};
        if(!yushangById.has(yushangLocalId)){
          if(yushangById.size>=36000){
            const yushangOld=yushangById.get(yushangById.keys().next().value);
            for(const yushangRef of yushangOld.refs.values())yushangById.delete(yushangRef.id);
            if(yushangOld.url)yushangByUrl.delete(yushangOld.url);
          }
          if(yushangGroup.refs.has(yushangService.id))continue;
          yushangById.set(yushangLocalId,yushangGroup);
          if(yushangUrl)yushangByUrl.set(yushangUrl,yushangGroup);
        }
        yushangGroup.refs.set(yushangService.id,{id:yushangLocalId,service:yushangService.id,name:yushangService.name,story:yushangStory});
        let yushangEntry=yushangOutput.get(yushangGroup.id);
        if(!yushangEntry){yushangEntry={group:yushangGroup,versions:[]};yushangOutput.set(yushangGroup.id,yushangEntry);}
        yushangEntry.versions.push({...yushangItem,id:yushangGroup.id,story_id:yushangStory||null,yushangOriginId:yushangLocalId});
      }
    }
    const yushangRows=[];
    for(const {group:yushangGroup,versions:yushangVersions} of yushangOutput.values()){
      // Prefer an annotated version; ties retain the primary/configuration order, not network order.
      const yushangWinner=yushangVersions.find(yushangRow=>yushangRow.ai_annotation||yushangRow.classification_status==='classified')||yushangVersions[0];
      const yushangRefs=Array.from(yushangGroup.refs.values());
      yushangRows.push({...yushangWinner,yushangRefs,story_id:yushangWinner.story_id||yushangRefs.find(yushangRef=>yushangRef.story)?.story||null});
    }
    return yushangRows.sort((yushangLeft,yushangRight)=>(Date.parse(yushangRight.published_at)||0)-(Date.parse(yushangLeft.published_at)||0)).slice(0,yushangLimit);
  }
  return {index:yushangIndex,refs:yushangId=>Array.from(yushangById.get(yushangId)?.refs.values()||[])};
}
// Each service paginates independently. Never forward a cursor, keyword or watch list to another endpoint.
export async function yushangReadBatch(yushangService,yushangRequest,yushangActive,{since,until,limit=3000,pages=12,first=150,onFirst,deadline=Infinity}={}){
  const yushangItems=[],yushangCursors=new Set(),yushangSeen=new Set();let yushangCursor='';
  for(let yushangPage=0;yushangPage<pages&&yushangItems.length<limit;yushangPage++){
    if(!yushangActive())throw new Error('服务配置已切换');
    if(yushangPage&&Date.now()>=deadline)break;
    const yushangQuery=new URLSearchParams({limit:String(Math.min(limit-yushangItems.length,yushangPage?300:first))});
    if(since)yushangQuery.set('published_from',since);
    if(until)yushangQuery.set('published_to',until);
    if(yushangCursor)yushangQuery.set('cursor',yushangCursor);
    const yushangReply=await yushangRequest(yushangService,'/v1/news?'+yushangQuery);
    if(!yushangActive())throw new Error('服务配置已切换');
    const yushangRows=Array.isArray(yushangReply)?yushangReply:yushangReply?.items;
    if(!Array.isArray(yushangRows))throw new Error('新闻响应格式无效');
    for(const yushangItem of yushangRows.slice(0,300)){
      if(yushangItem?.id==null||yushangSeen.has(yushangItem.id))continue;
      yushangSeen.add(yushangItem.id);yushangItems.push(yushangItem);
      if(yushangItems.length>=limit)break;
    }
    if(!yushangPage&&yushangItems.length)onFirst?.({service:yushangService,items:yushangItems.slice()});
    yushangCursor=yushangReply.next_cursor;
    if(!yushangReply.has_more||!yushangRows.length||!yushangCursor||typeof yushangCursor!=='string'||yushangCursor.length>4096||yushangCursors.has(yushangCursor))break;
    yushangCursors.add(yushangCursor);
  }
  return {service:yushangService,items:yushangItems};
}
