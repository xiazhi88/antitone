/* 来源由原生桌面层按已保存配置决定。这里不持有端点、密钥或安装包 URL。 */
const YUSHANG_UPDATE_COMMAND='yushang_desktop_update';
const YUSHANG_UPDATE_INTERVAL=30*60e3;
const YUSHANG_UPDATE_REMIND=4*60*60e3;
const YUSHANG_UPDATE_LABELS=new Map([
  ['none',['没有可用更新','当前采集端未提供更新的桌面版本。']],
  ['incompatible',['暂无配套更新','当前采集端没有适用于此桌面的更新版本。']],
  ['unsupported',['未提供更新信息','当前连接未提供适用于此桌面的更新信息。']],
  ['unconfigured',['更新未配置','当前连接暂未配置桌面更新。']],
]);
function yushangUpdateText(yushangValue,yushangLimit,yushangMultiline=false){
  if(typeof yushangValue!=='string')return '';
  const yushangText=yushangValue.slice(0,yushangLimit).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,' ');
  return (yushangMultiline?yushangText:yushangText.replace(/\s+/g,' ')).trim();
}
function yushangUpdateReply(yushangReply){
  const yushangStatus=yushangReply?.status;
  if(yushangStatus!=='available'&&!YUSHANG_UPDATE_LABELS.has(yushangStatus))return null;
  const yushangCurrent=yushangUpdateText(yushangReply.current,100);
  const yushangCollector=yushangUpdateText(yushangReply.collector,100);
  const yushangVersion=yushangUpdateText(yushangReply.version,100);
  const yushangRelease=yushangReply.release;
  if(yushangStatus==='available'&&(!yushangVersion||typeof yushangRelease!=='string'||!yushangRelease.trim()))return null;
  return {status:yushangStatus,current:yushangCurrent,collector:yushangCollector,version:yushangVersion,
    release:yushangStatus==='available'?yushangRelease:null,notes:yushangUpdateText(yushangReply.notes,6000,true),
    bytes:Number.isSafeInteger(yushangReply.bytes)&&yushangReply.bytes>0?yushangReply.bytes:0};
}
function yushangUpdateSize(yushangBytes){
  if(!yushangBytes)return '';
  for(const [yushangFactor,yushangUnit] of [[1024**3,'GiB'],[1024**2,'MiB'],[1024,'KiB']]){
    if(yushangBytes>=yushangFactor)return `${(yushangBytes/yushangFactor).toFixed(1)} ${yushangUnit}`;
  }
  return `${yushangBytes} B`;
}

export function yushangMountUpdates({yushangDocument,yushangWindow,yushangInvoke,yushangCanUse}){
  const yushangFind=yushangName=>yushangDocument.getElementById('yushangUpdate'+yushangName);
  const yushangDialog=yushangFind('Dialog');
  if(typeof yushangInvoke!=='function'||typeof yushangDialog?.showModal!=='function')return {yushangConnection(){}};
  const yushangEntry=yushangFind('Entry'),yushangDot=yushangFind('Dot'),yushangSettings=yushangDocument.getElementById('btnSettings');
  const yushangLater=yushangFind('Later'),yushangInstall=yushangFind('Install'),yushangStatus=yushangFind('Status');
  const yushangRows=['Current','Collector','Version','Size'].map(yushangName=>[yushangFind(yushangName+'Row'),yushangFind(yushangName)]);
  let yushangConnected=false,yushangEpoch=0,yushangChecking=false,yushangInstalling=false,yushangNativeBusy=false;
  let yushangReport=null,yushangSnooze=null,yushangOpened='',yushangInstallFailed=false;
  const yushangUsable=()=>yushangConnected&&yushangWindow.navigator.onLine!==false&&yushangCanUse();
  const yushangAvailable=()=>yushangReport?.status==='available';
  const yushangHasOpened=()=>yushangAvailable()&&yushangOpened===yushangReport.release;
  const yushangIsSnoozed=()=>yushangAvailable()&&yushangSnooze?.release===yushangReport.release&&Date.now()<yushangSnooze.until;
  function yushangRender(){
    const yushangAvailableNow=yushangAvailable(),yushangHasOpenedNow=yushangHasOpened(),yushangSnoozed=yushangIsSnoozed();
    const yushangAttention=yushangAvailableNow&&!yushangSnoozed&&!yushangHasOpenedNow;
    const yushangLabels=YUSHANG_UPDATE_LABELS.get(yushangReport?.status);
    yushangDot.hidden=!yushangAttention;
    yushangSettings.setAttribute('aria-label',yushangAttention?'设置 · 有配套桌面更新':'设置');
    yushangEntry.hidden=!yushangReport;
    yushangEntry.dataset.attention=String(yushangAttention);
    yushangFind('Summary').textContent=yushangAvailableNow?
      (yushangHasOpenedNow?'安装器已打开':yushangSnoozed?'已设为稍后提醒':'有可用更新'):(yushangLabels?.[0]||'');
    yushangFind('Title').textContent=yushangAvailableNow?'有配套桌面更新':'配套版本';
    const yushangValues=[yushangReport?.current,yushangReport?.collector,yushangReport?.version,yushangUpdateSize(yushangReport?.bytes)];
    yushangRows.forEach(([yushangRow,yushangValue],yushangIndex)=>{
      yushangRow.hidden=!yushangValues[yushangIndex]; yushangValue.textContent=yushangValues[yushangIndex]||'';
    });
    yushangFind('Versions').hidden=!yushangValues.some(Boolean);
    const yushangNotes=yushangAvailableNow?yushangReport.notes:'';
    yushangFind('NotesSection').hidden=!yushangNotes;
    yushangFind('Notes').textContent=yushangNotes;
    yushangInstall.hidden=!yushangAvailableNow||yushangHasOpenedNow;
    yushangInstall.disabled=yushangInstall.hidden||yushangChecking||yushangInstalling;
    yushangLater.textContent=yushangAttention&&!yushangInstalling?'稍后提醒':'关闭';
    const yushangMessage=yushangInstalling?'正在准备并打开系统安装器…'
      :yushangInstallFailed?'本次未能打开安装器。版本信息已清除，稍后会重新检查。'
      :yushangHasOpenedNow?'系统安装器已打开，请按系统提示完成安装。'
      :yushangAvailableNow?'确认后将打开系统安装器，请按系统提示完成安装。'
      :yushangLabels?.[1]||'';
    if(yushangMessage!==yushangStatus.textContent)yushangStatus.textContent=yushangMessage;
  }
  async function yushangCheck(){
    if(!yushangUsable()||yushangNativeBusy)return;
    const yushangRequest=yushangEpoch;
    yushangNativeBusy=yushangChecking=true; yushangRender();
    let yushangNext=null;
    try{yushangNext=yushangUpdateReply(await yushangInvoke(YUSHANG_UPDATE_COMMAND,{action:'check',release:null}));}
    catch{} // 旧采集端、旧桌面桥、鉴权和网络失败均静默；不复用旧结果。
    yushangNativeBusy=false;
    // 原生层串行保存最近一次检查的授权：旧请求结束后，才为仍连接的新来源补查。
    if(yushangRequest!==yushangEpoch){void yushangCheck();return;}
    yushangChecking=false;
    if(!yushangUsable())yushangNext=null;
    if(yushangDialog.open&&(!yushangNext||yushangNext.status!==yushangReport?.status||
      yushangNext.release!==yushangReport?.release||yushangNext.version!==yushangReport?.version))yushangDialog.close();
    yushangReport=yushangNext; yushangOpened=''; yushangInstallFailed=false;
    yushangRender();
  }
  function yushangConnection(yushangIsConnected,yushangSourceChanged=false){
    if(yushangSourceChanged){yushangSnooze=null; yushangOpened='';}
    if(yushangSourceChanged||!yushangIsConnected||yushangWindow.navigator.onLine===false){
      ++yushangEpoch;
      yushangConnected=yushangChecking=yushangInstalling=yushangInstallFailed=false; yushangReport=null;
      if(yushangDialog.open)yushangDialog.close();
      yushangRender();
    }
    if(yushangIsConnected&&!yushangConnected&&yushangCanUse()&&yushangWindow.navigator.onLine!==false){
      yushangConnected=true;
      void yushangCheck();
    }
  }
  function yushangDismiss(){
    if(!yushangInstalling&&yushangAvailable()&&!yushangHasOpened()&&!yushangIsSnoozed())
      yushangSnooze={release:yushangReport.release,until:Date.now()+YUSHANG_UPDATE_REMIND};
    yushangDialog.close(); yushangRender();
  }
  yushangEntry.addEventListener('click',()=>{
    if(yushangUsable()&&yushangReport&&!yushangDialog.open)yushangDialog.showModal();
  });
  yushangLater.addEventListener('click',yushangDismiss);
  yushangDialog.addEventListener('keydown',yushangEvent=>yushangEvent.stopPropagation());
  yushangDialog.addEventListener('cancel',yushangEvent=>{yushangEvent.preventDefault();yushangDismiss();});
  yushangInstall.addEventListener('click',async()=>{
    if(!yushangDialog.open||!yushangUsable()||!yushangAvailable()||yushangHasOpened()||yushangNativeBusy)return;
    const yushangRequest=yushangEpoch,yushangRelease=yushangReport.release;
    yushangNativeBusy=yushangInstalling=true; yushangLater.focus(); yushangRender();
    let yushangOpenedInstaller=false;
    try{yushangOpenedInstaller=(await yushangInvoke(YUSHANG_UPDATE_COMMAND,{action:'install',release:yushangRelease}))?.status==='opened';}
    catch{}
    yushangNativeBusy=false;
    if(yushangRequest!==yushangEpoch){void yushangCheck();return;}
    yushangInstalling=false;
    if(yushangOpenedInstaller&&yushangUsable()){
      yushangOpened=yushangRelease;
      // 本次检查的授权已被原生层消费，等下次自动复查才重新开放确认。
      yushangSnooze={release:yushangRelease,until:Date.now()+YUSHANG_UPDATE_REMIND};
    }else{yushangReport=null; yushangInstallFailed=true;}
    yushangRender();
  });
  yushangWindow.addEventListener('offline',()=>yushangConnection(false));
  yushangWindow.setInterval(()=>{yushangRender(); void yushangCheck();},YUSHANG_UPDATE_INTERVAL);
  return {yushangConnection};
}
