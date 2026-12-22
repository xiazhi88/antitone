import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

// 模拟 DOM、时间和 IPC，不启动浏览器、采集端或桌面进程，也不发网络请求。
const yushangRead=yushangPath=>readFileSync(new URL(yushangPath,import.meta.url),'utf8');
const yushangModule=yushangRead('../src/js/yushang-updates.js');
const {yushangMountUpdates}=await import('data:text/javascript;base64,'+Buffer.from(yushangModule).toString('base64'));
const yushangHtml=yushangRead('../src/index.html');
const yushangMarkup=new Map([...yushangHtml.matchAll(/<\w+\b[^>]*\bid="(btnSettings|yushangUpdate\w+)"[^>]*>/g)].map(yushangMatch=>[yushangMatch[1],yushangMatch[0]]));
const YUSHANG_RELEASE='0.12.1';
const YUSHANG_RELEASE_REPLY={status:'available',current:'0.11.1',collector:'0.12.0',release:YUSHANG_RELEASE,
  version:'0.12.1',bytes:2*1024**2,notes:'改进新闻浏览。\n<img src="x" onerror="fixture">'};
const YUSHANG_CHECK=['yushang_desktop_update',{action:'check',release:null}];
const YUSHANG_INSTALL=['yushang_desktop_update',{action:'install',release:YUSHANG_RELEASE}];
const yushangFlush=()=>new Promise(yushangResolve=>setImmediate(yushangResolve));
function yushangDeferred(){
  let yushangResolve;
  const yushangPromise=new Promise(yushangDone=>{yushangResolve=yushangDone;});
  return {promise:yushangPromise,resolve:yushangResolve};
}
function yushangMock(yushangNative=true){
  const yushangElements=new Map(),yushangEvents=new Map(),yushangCalls=[],yushangReplies=[],yushangTimers=[];
  for(const [yushangId,yushangTag] of yushangMarkup){
    const yushangHandlers=new Map(),yushangAttributes=new Map();
    yushangElements.set(yushangId,{hidden:/\bhidden\b/.test(yushangTag),disabled:/\bdisabled\b/.test(yushangTag),
      textContent:'',dataset:{},open:false,showModal(){this.open=true;},close(){this.open=false;},focus(){this.focused=true;},
      setAttribute:(yushangKey,yushangValue)=>yushangAttributes.set(yushangKey,yushangValue),
      getAttribute:yushangKey=>yushangAttributes.get(yushangKey),
      addEventListener:(yushangType,yushangHandler)=>yushangHandlers.set(yushangType,yushangHandler),
      emit:(yushangType,yushangEvent)=>yushangHandlers.get(yushangType)?.(yushangEvent),
      set innerHTML(yushangValue){assert.fail(`版本信息禁止解析 HTML：${yushangValue}`);},
    });
  }
  const yushangWindow={navigator:{onLine:true},
    addEventListener:(yushangType,yushangHandler)=>yushangEvents.set(yushangType,yushangHandler),
    setInterval:(yushangHandler,yushangMs)=>yushangTimers.push({handler:yushangHandler,ms:yushangMs}),
  };
  let yushangUsable=true;
  const {yushangConnection}=yushangMountUpdates({yushangDocument:{getElementById:yushangId=>yushangElements.get(yushangId)},
    yushangWindow,yushangCanUse:()=>yushangUsable,yushangInvoke:yushangNative?async(...yushangArgs)=>{
      yushangCalls.push(yushangArgs);
      const yushangReply=yushangReplies.shift();
      return typeof yushangReply==='function'?yushangReply():yushangReply;
    }:null,
  });
  return {connection:yushangConnection,element:yushangName=>yushangElements.get('yushangUpdate'+yushangName),
    settings:yushangElements.get('btnSettings'),calls:yushangCalls,replies:yushangReplies,timers:yushangTimers,
    usable:yushangValue=>{yushangUsable=yushangValue;},
    online:yushangValue=>{yushangWindow.navigator.onLine=yushangValue;if(!yushangValue)yushangEvents.get('offline')();},
    tick:async()=>{yushangTimers[0].handler();await yushangFlush();},
  };
}

test('仅桌面且已由采集端确认连接后才查询；配套信息用纯文本显示',async()=>{
  const yushangPreview=yushangMock(false);
  yushangPreview.connection(true);
  assert.equal(yushangPreview.timers.length,0);
  assert.equal(yushangPreview.element('Entry').hidden,true);
  const yushangApp=yushangMock();
  yushangApp.connection(false);
  yushangApp.usable(false);yushangApp.connection(true);
  assert.deepEqual(yushangApp.calls,[]);
  yushangApp.usable(true);yushangApp.replies.push(YUSHANG_RELEASE_REPLY);
  yushangApp.connection(true);yushangApp.connection(true);
  await yushangFlush();
  assert.deepEqual(yushangApp.calls,[YUSHANG_CHECK]);
  assert.deepEqual(yushangApp.timers.map(yushangTimer=>yushangTimer.ms),[30*60e3]);
  assert.equal(yushangApp.element('Dot').hidden,false);
  assert.match(yushangApp.settings.getAttribute('aria-label'),/有配套桌面更新/);
  assert.equal(yushangApp.element('Dialog').open,false,'后台检查不弹窗');
  yushangApp.element('Entry').emit('click');
  assert.equal(yushangApp.element('Dialog').open,true);
  for(const [yushangName,yushangExpected] of [['Current','0.11.1'],['Collector','0.12.0'],['Version','0.12.1'],['Size','2.0 MiB'],['Notes',YUSHANG_RELEASE_REPLY.notes]])
    assert.equal(yushangApp.element(yushangName).textContent,yushangExpected);
  assert.deepEqual(yushangApp.calls,[YUSHANG_CHECK],'打开配套版本信息不单独发请求');
});

test('稍后提醒按版本收起，四小时后恢复；新版本和新来源不继承推迟',async yushangTest=>{
  let yushangNow=100000;
  yushangTest.mock.method(Date,'now',()=>yushangNow);
  const yushangApp=yushangMock();
  yushangApp.replies.push(YUSHANG_RELEASE_REPLY);yushangApp.connection(true);await yushangFlush();
  const yushangLater=yushangApp.element('Later');
  yushangApp.element('Entry').emit('click');
  assert.equal(yushangLater.textContent,'稍后提醒');
  yushangLater.emit('click');
  assert.equal(yushangApp.element('Dialog').open,false);
  assert.equal(yushangApp.element('Entry').hidden,false);
  yushangNow+=30*60e3;
  yushangApp.replies.push(YUSHANG_RELEASE_REPLY);await yushangApp.tick();
  assert.equal(yushangApp.element('Dot').hidden,true);
  yushangNow+=4*60*60e3;
  yushangApp.replies.push(YUSHANG_RELEASE_REPLY);await yushangApp.tick();
  assert.equal(yushangApp.element('Dot').hidden,false);
  yushangApp.element('Entry').emit('click');
  let yushangCanceled=false;
  yushangApp.element('Dialog').emit('cancel',{preventDefault:()=>{yushangCanceled=true;}});
  assert.equal(yushangCanceled,true);
  assert.equal(yushangApp.element('Dot').hidden,true);
  const yushangNewRelease={...YUSHANG_RELEASE_REPLY,version:'0.12.2',release:'0.12.2'};
  yushangApp.element('Entry').emit('click');
  yushangApp.replies.push(yushangNewRelease);await yushangApp.tick();
  assert.equal(yushangApp.element('Dot').hidden,false);
  assert.equal(yushangApp.element('Dialog').open,false,'新发布替换时不延续旧确认框');
  yushangApp.element('Entry').emit('click');yushangLater.emit('click');
  yushangApp.replies.push(yushangNewRelease);yushangApp.connection(true,true);await yushangFlush();
  assert.equal(yushangApp.element('Dot').hidden,false);
});

test('明确确认后传回最新 release；只报告系统安装器已打开，不重复触发',async()=>{
  const yushangApp=yushangMock();
  const yushangOpen=yushangDeferred();
  yushangApp.replies.push(YUSHANG_RELEASE_REPLY,()=>yushangOpen.promise);yushangApp.connection(true);await yushangFlush();
  const yushangInstall=yushangApp.element('Install');
  await yushangInstall.emit('click');
  assert.deepEqual(yushangApp.calls,[YUSHANG_CHECK]);
  yushangApp.element('Entry').emit('click');
  assert.match(yushangApp.element('Status').textContent,/按系统提示完成安装/);
  const yushangPending=yushangInstall.emit('click');
  await yushangInstall.emit('click');
  await yushangApp.tick();
  assert.equal(yushangInstall.disabled,true);
  assert.deepEqual(yushangApp.calls,[YUSHANG_CHECK,YUSHANG_INSTALL]);
  yushangOpen.resolve({status:'opened'});await yushangPending;
  assert.equal(yushangApp.element('Status').textContent,'系统安装器已打开，请按系统提示完成安装。');
  assert.equal(yushangApp.element('Dot').hidden,true);
  assert.equal(yushangInstall.hidden,true);
  await yushangInstall.emit('click');
  assert.deepEqual(yushangApp.calls,[YUSHANG_CHECK,YUSHANG_INSTALL]);
  yushangApp.replies.push(YUSHANG_RELEASE_REPLY);await yushangApp.tick();
  assert.equal(yushangApp.element('Dot').hidden,true);
  assert.equal(yushangInstall.disabled,false,'原生重新签发检查授权后才允许确认');
});

test('安装失败清空旧提示；下次成功检查后可再次确认',async()=>{
  const yushangApp=yushangMock();
  yushangApp.replies.push(YUSHANG_RELEASE_REPLY,null);yushangApp.connection(true);await yushangFlush();
  const yushangInstall=yushangApp.element('Install');
  yushangApp.element('Entry').emit('click');
  await yushangInstall.emit('click');
  assert.match(yushangApp.element('Status').textContent,/未能打开安装器/);
  assert.equal(yushangApp.element('Entry').hidden,true);
  assert.equal(yushangInstall.hidden,true);
  assert.equal(yushangApp.element('Notes').textContent,'');
  yushangApp.replies.push(YUSHANG_RELEASE_REPLY);await yushangApp.tick();
  assert.equal(yushangApp.element('Dot').hidden,false);
});

test('来源切换、鉴权与离线使过期 IPC 结果失效，并清除旧版本详情',async()=>{
  const yushangApp=yushangMock();
  const yushangOldCheck=yushangDeferred();
  yushangApp.replies.push(()=>yushangOldCheck.promise,{...YUSHANG_RELEASE_REPLY,version:'0.13.0',release:'other-collector'});
  yushangApp.connection(true);yushangApp.connection(false,true);yushangApp.connection(true);await yushangFlush();
  assert.deepEqual(yushangApp.calls,[YUSHANG_CHECK]);
  assert.equal(yushangApp.element('Entry').hidden,true);
  yushangOldCheck.resolve(YUSHANG_RELEASE_REPLY);await yushangFlush();
  assert.deepEqual(yushangApp.calls,[YUSHANG_CHECK,YUSHANG_CHECK]);
  assert.equal(yushangApp.element('Version').textContent,'0.13.0');
  yushangApp.element('Entry').emit('click');
  const yushangOldInstall=yushangDeferred();
  const yushangInstall=yushangApp.element('Install');
  yushangApp.replies.push(()=>yushangOldInstall.promise);
  const yushangPending=yushangInstall.emit('click');
  assert.deepEqual(yushangApp.calls.at(-1),['yushang_desktop_update',{action:'install',release:'other-collector'}]);
  yushangApp.connection(false); // 采集端 REST 鉴权失败。
  yushangOldInstall.resolve({status:'opened'});await yushangPending;
  assert.equal(yushangApp.element('Dialog').open,false);
  assert.equal(yushangApp.element('Status').textContent,'');
  assert.equal(yushangApp.element('Version').textContent,'');
  const yushangOfflineCheck=yushangDeferred();
  yushangApp.replies.push(()=>yushangOfflineCheck.promise);yushangApp.connection(true);
  yushangApp.online(false);yushangOfflineCheck.resolve(YUSHANG_RELEASE_REPLY);await yushangFlush();
  assert.equal(yushangApp.element('Entry').hidden,true);
  yushangApp.online(true);await yushangApp.tick();
  assert.deepEqual(yushangApp.calls.map(([,yushangArgs])=>yushangArgs.action),['check','check','install','check']);
});

test('旧桥 null、旧采集端、缺字段、网络和鉴权失败都不残留可用更新',async()=>{
  for(const yushangReply of [null,{status:'none'},{status:'incompatible'},{status:'unsupported'},
    {status:'unconfigured'},{status:'available'},{status:'available',version:'0.12.1',release:{id:'bad'}},
    ()=>Promise.reject('HTTP 401'),()=>Promise.reject(new Error('offline'))]){
    const yushangApp=yushangMock();
    yushangApp.replies.push(YUSHANG_RELEASE_REPLY,yushangReply);yushangApp.connection(true);await yushangFlush();
    yushangApp.element('Entry').emit('click');
    await yushangApp.tick();
    assert.deepEqual(yushangApp.calls,[YUSHANG_CHECK,YUSHANG_CHECK]);
    assert.equal(yushangApp.element('Dialog').open,false);
    assert.equal(yushangApp.element('Dot').hidden,true);
    assert.equal(yushangApp.element('Install').hidden,true);
    if(['none','incompatible','unsupported','unconfigured'].includes(yushangReply?.status)){
      assert.equal(yushangApp.element('Entry').hidden,false);
      yushangApp.element('Entry').emit('click');
      assert.equal(yushangApp.element('Dialog').open,true);
    }else assert.equal(yushangApp.element('Entry').hidden,true);
  }
});
