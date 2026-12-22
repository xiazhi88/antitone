// Validate the desktop's real configuration helpers without sending data or reading saved settings.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const yushangSrc=await readFile(new URL('../src/js/app.js',import.meta.url),'utf8');
const yushangMethods=['yushangHttpBase','yushangLoopback','yushangCheckTransport','yushangCollectorHttp','yushangCollectorBase','yushangCheckCollectorTransport','yushangIsCollectorApi'];
const yushangBody=yushangMethods.map(yushangName=>{
  const yushangMatch=yushangSrc.match(new RegExp('^function '+yushangName+'\\([^]*?^\\}', 'm'));
  assert.ok(yushangMatch,yushangName);return yushangMatch[0];
}).join('\n');
const YUSHANG_DATA_KEY='att_'+'3'.repeat(64);
const YUSHANG_STORED='__pulse_selfhosted_saved_key__';
const yushangFixture={base_url:'http://feed.example.invalid:8101',api_key:YUSHANG_STORED};
const yushangApi=new Function('state','isTauri','yushangEndpoints','YUSHANG_SAVED_KEY',yushangBody+'\nreturn {'+yushangMethods.join(',')+'};')({cfg:{}},true,()=>[yushangFixture],YUSHANG_STORED);
test('主服务和附加服务可填 HTTP 域名、带端口的公网 IP 与原内网地址',()=>{
  for(const yushangAddress of ['http://feed.example.invalid:8101','http://172.32.0.2:9000','http://[2606:4700::1111]:8080','http://192.168.1.2:8101']){
    const yushangBase=yushangApi.yushangCollectorBase(yushangAddress+'/');
    assert.equal(yushangBase,yushangAddress);
    yushangApi.yushangCheckCollectorTransport(yushangBase,YUSHANG_DATA_KEY);
    assert.throws(()=>yushangApi.yushangCheckCollectorTransport(yushangBase,'not-a-data-key'));
    assert.throws(()=>yushangApi.yushangCheckTransport(yushangBase,YUSHANG_DATA_KEY));
  }
});
test('同一保存地址可复用占位符，换端口、换协议或换服务不得复用',()=>{
  yushangApi.yushangCheckCollectorTransport(yushangFixture.base_url,YUSHANG_STORED);
  for(const yushangOther of ['https://feed.example.invalid:8101','http://feed.example.invalid:8102','http://other.example.invalid:8101']){
    assert.throws(()=>yushangApi.yushangCheckCollectorTransport(yushangOther,YUSHANG_STORED));
    assert.equal(yushangApi.yushangIsCollectorApi(yushangOther+'/v1/news',yushangFixture.base_url),false);
  }
});
test('拒绝官方根域、子域及旧域名；不接受带凭据、查询参数或异常地址',()=>{
  for(const yushangAddr of ['https://antione.cc','http://API.antione.cc.','https://antitone.cc','http://old.desicterminal.com','http://a:b@news.example.invalid','http://a.invalid?secret=1','http://a.invalid#fragment','ftp://demo.invalid','http://10.8','http://169.254.169.254','http://0.0.0.0']){
    assert.throws(()=>yushangApi.yushangCollectorBase(yushangAddr));
  }
});
test('HTTP 例外仅用于自建数据 API，不改变模型传输或管理范围',()=>{
  assert.ok(yushangApi.yushangIsCollectorApi(yushangFixture.base_url+'/v1/news',yushangFixture.base_url));
  assert.ok(!yushangApi.yushangIsCollectorApi(yushangFixture.base_url+'/admin/api/keys',yushangFixture.base_url));
  yushangApi.yushangCheckTransport('http://127.0.0.1:8300','fixture');
  yushangApi.yushangCheckTransport('https://ai.example.invalid','fixture');
  assert.throws(()=>yushangApi.yushangCheckTransport('http://ai.example.invalid','fixture'));
});
