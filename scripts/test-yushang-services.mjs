import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
const yushangModule=await readFile(new URL('../src/js/yushang-services.js',import.meta.url),'utf8');
const {yushangRouteId,yushangReadBatch,yushangCreateNewsIndex,yushangValidateServices,yushangReadbackMatches,yushangEndpoints}=await import('data:text/javascript;base64,'+Buffer.from(yushangModule).toString('base64'));
const yushangMain={id:'primary',base_url:'http://127.0.0.1:8101',name:'主服务'};
const yushangFirst={id:'a'.repeat(32),name:'甲',base_url:'https://first.invalid',api_key:'fixture-a',enabled:true};
const yushangSecond={id:'b'.repeat(32),name:'乙',base_url:'https://second.invalid',api_key:'fixture-b',enabled:true};
const yushangItem=(id,url,story_id='s1')=>({id,story_id,title:'同题异文',source:{url},published_at:'2026-12-11T06:45:00Z'});
const yushangBatch=(service,...items)=>({service,items});
const yushangSaved='saved';
const yushangValidate=(yushangRows,yushangOld=[])=>yushangValidateServices(yushangRows,yushangMain,yushangOld,yushangSaved,yushangRaw=>new URL(yushangRaw).origin,()=>{});
test('同号报道、同号事件不能跨服务误并，且不能用伪造前缀拼接目标',()=>{
  const yushangIndex=yushangCreateNewsIndex();
  const yushangRows=yushangIndex.index([yushangBatch(yushangFirst,yushangItem('48','https://x.invalid/1')),yushangBatch(yushangSecond,yushangItem('48','https://x.invalid/2'))]);
  assert.equal(yushangRows.length,2);assert.notEqual(yushangRows[0].story_id,yushangRows[1].story_id);
  assert.deepEqual(yushangRouteId(yushangRows[1].id),{service:yushangSecond.id,raw:'48'});
  assert.equal(yushangIndex.index([yushangBatch(yushangFirst,...['../admin','stream',yushangRows[1].id,null,{},'a'.repeat(161)].map(yushangId=>yushangItem(yushangId,'')))]).length,0);
});
test('相同原文忽略跟踪参数保留双服务来源，功能查询参数不同则不并',()=>{
  const yushangIndex=yushangCreateNewsIndex();const yushangUrl='https://a.invalid/article?id=11';
  const yushangRows=yushangIndex.index([yushangBatch(yushangMain,yushangItem('main1',yushangUrl+'#intro')),yushangBatch(yushangFirst,{...yushangItem('first1',yushangUrl+'&utm_source=alpha'),classification_status:'classified'},yushangItem('first2',yushangUrl+'2'))]);
  assert.equal(yushangRows.length,2);assert.equal(yushangRows[0].id,'main1');assert.equal(yushangRows[0].classification_status,'classified');
  assert.deepEqual(yushangRows[0].yushangRefs.map(yushangRef=>yushangRef.name),['主服务','甲']);
  assert.equal(yushangIndex.index([yushangBatch(yushangFirst,yushangItem('first1',yushangUrl))])[0].id,'main1');
  assert.equal(yushangIndex.index([yushangBatch(yushangFirst,yushangItem('first1','https://x.invalid/changed'))]).length,0);
});
test('只有标题相同或来源首页相同，不做推测去重',()=>{
  for(const yushangUrl of ['','https://example.invalid/','javascript:void(0)']){
    const yushangRows=yushangCreateNewsIndex().index([yushangBatch(yushangFirst,yushangItem('1',yushangUrl)),yushangBatch(yushangSecond,yushangItem('1',yushangUrl))]);assert.equal(yushangRows.length,2);
  }
});
test('配置切换后索引不复用，停用项不进入请求计划',()=>{
  const yushangRow=yushangItem('one','https://x.invalid/p');
  const yushangOld=yushangCreateNewsIndex().index([yushangBatch(yushangFirst,yushangRow)])[0];
  assert.equal(yushangCreateNewsIndex().refs(yushangOld.id).length,0);
  assert.deepEqual(yushangEndpoints({newshub:yushangMain,yushang_services:[yushangFirst,{...yushangSecond,enabled:false}]}).map(yushangService=>yushangService.id),['primary',yushangFirst.id]);
});
test('拒绝地址、身份、占位符错配；真实密钥不接受明文回读',()=>{
  const yushangOld=[{...yushangFirst,api_key:yushangSaved}];
  assert.deepEqual(yushangValidate(yushangOld,yushangOld),yushangOld);
  for(const yushangPatch of [{base_url:yushangMain.base_url},{base_url:yushangSecond.base_url},{id:yushangSecond.id},{api_key:''},{name:' '}])assert.throws(()=>yushangValidate([{...yushangOld[0],...yushangPatch}],yushangOld));
  assert.throws(()=>yushangValidate([yushangFirst,{...yushangSecond,id:yushangFirst.id}]));
  assert.throws(()=>yushangValidate([yushangFirst,{...yushangSecond,base_url:yushangFirst.base_url}]));
  assert.ok(yushangReadbackMatches([yushangFirst],yushangOld,yushangSaved));assert.ok(!yushangReadbackMatches([yushangFirst],[yushangFirst],yushangSaved));
});
test('分页游标、停止条件与单路失败均隔离；迟到响应不得入场',async()=>{
  const yushangRead=async(yushangService,yushangPath)=>{
    if(yushangService.id==='primary')throw new Error('fixture offline');
    const yushangQuery=new URL(yushangPath,yushangService.base_url).searchParams;
    const yushangAfter=yushangQuery.get('cursor');if(yushangAfter)assert.equal(yushangAfter,yushangService.name);
    return {items:[yushangItem(yushangAfter?'2':'1','')],has_more:true,next_cursor:yushangService.name};
  };
  const yushangResults=await Promise.allSettled([yushangMain,yushangFirst,yushangSecond].map(yushangService=>yushangReadBatch(yushangService,yushangRead,()=>true)));
  assert.deepEqual(yushangResults.map(yushangResult=>yushangResult.value?.items.length),[undefined,2,2]);
  let yushangActive=true;await assert.rejects(yushangReadBatch(yushangFirst,async()=>{yushangActive=false;return [];},()=>yushangActive),/切换/);
});
