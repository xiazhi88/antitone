import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const yushangModule=await readFile(new URL('../src/js/yushang-provider-primary.js',import.meta.url));
const {yushangEffectivePrimary,yushangSerializePrimary,yushangPrimaryLabel}=await import('data:text/javascript;base64,'+yushangModule.toString('base64'));
const yushangSaved='qa_saved',yushangSelf={base_url:'http://127.0.0.1:8101',api_key:yushangSaved};
const yushangInput={yushang_provider:{id:'alpha',api_key:yushangSaved},yushang_providers:[{id:'alpha',name:'模拟服务',primary:true,signals_write:false,base_url:'https://unknown.invalid',api_key:'private'}]};
function yushangLoad(yushangOverrides={},yushangNative=true){return yushangEffectivePrimary({...yushangInput,...yushangOverrides},yushangSelf,yushangNative,yushangSaved);}
test('没有原生目录的浏览器和旧配置保留自建，不接受市场地址',()=>{
  const yushangBrowser=yushangLoad({},false);
  assert.deepEqual(yushangBrowser.newshub,yushangSelf);
  assert.deepEqual(yushangBrowser.yushang_providers,[]);
  assert.deepEqual(yushangLoad({yushang_provider:{}}).newshub,yushangSelf);
});
test('显示名称而非地址，普通配置保存保留原自建及附加设置，剔除虚拟连接与目录',()=>{
  const yushangActive=yushangLoad();
  assert.equal(yushangPrimaryLabel(yushangActive),'模拟服务');
  assert.equal(yushangActive.newshub.base_url,'https://alpha.antitone-provider.invalid');
  assert.doesNotMatch(JSON.stringify(yushangActive),/unknown|private/);
  const yushangExtra={yushang_services:[{name:'新闻'}],ai:{model:'demo'},watchlist:[{code:'600519'}]};
  assert.deepEqual(yushangSerializePrimary({...yushangActive,...yushangExtra}),{...yushangExtra,newshub:yushangSelf,yushang_provider:yushangInput.yushang_provider});
});
test('供应商被撤下、权限被收回或凭据不是原生占位符时，不发旧密钥、不暗中切回',()=>{
  for(const yushangOverride of [{yushang_providers:[]},{yushang_providers:[{...yushangInput.yushang_providers[0],primary:false}]},{yushang_provider:{id:'alpha',api_key:'not-a-placeholder'}},{yushang_provider:{id:'invalid/path',api_key:yushangSaved}}]){
    const yushangActive=yushangLoad(yushangOverride);
    assert.equal(yushangActive.newshub.api_key,'');assert.notEqual(yushangActive.newshub.base_url,yushangSelf.base_url);
    assert.equal(yushangActive.yushang_self,yushangSelf);
    assert.doesNotMatch(yushangActive.newshub.base_url,/invalid\/path/);
  }
});
