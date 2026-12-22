/* 自建附加服务：只维护设置草稿。不读取凭据库、发网络请求或写存储。 */
const YUSHANG_SERVICE_LIMIT=5;
const YUSHANG_SERVICE_ID=/^[0-9a-f]{32}$/;
const YUSHANG_SERVICE_STATES=new Map([
  ['loading','读取中'],['ok','已连接'],['error','读取失败'],['empty','暂无新闻'],['offline','离线'],
]);

export function yushangMountServicePanel({yushangBase,yushangCheck,yushangOnChange,yushangSavedKey,yushangNative}){
  const yushangGet=yushangId=>document.getElementById(yushangId);
  const yushangSelfTab=yushangGet('yushangServicesTab'),yushangMarketTab=yushangGet('yushangMarketTab');
  const yushangPrimary=yushangGet('yushangConnectionBox'),yushangMarket=yushangGet('yushangMarketList');
  const yushangSection=yushangGet('yushangServiceSection'),yushangAdd=yushangGet('yushangServiceAdd');
  const yushangList=yushangGet('yushangServiceList'),yushangEmpty=yushangGet('yushangServiceEmpty');
  const yushangNotice=yushangGet('yushangServiceNotice'),yushangDialog=yushangGet('yushangServiceDialog');
  const yushangForm=yushangGet('yushangServiceForm'),yushangTitle=yushangGet('yushangServiceDialogTitle');
  const yushangName=yushangGet('yushangServiceName'),yushangAddress=yushangGet('yushangServiceBase');
  const yushangKey=yushangGet('yushangServiceKey'),yushangEnabled=yushangGet('yushangServiceEnabled');
  const yushangApply=yushangGet('yushangServiceApply'),yushangError=yushangGet('yushangServiceError');
  const yushangKeyHint=yushangGet('yushangServiceKeyHint');
  const yushangRemoveDialog=yushangGet('yushangServiceRemoveDialog');
  const yushangRemoveMessage=yushangGet('yushangServiceRemoveMessage');
  const yushangRemoveConfirm=yushangGet('yushangServiceRemoveConfirm');
  const yushangViews=new Map(),yushangStatuses=new Map(),yushangSavedEndpoints=new Map(),yushangReadConnections=new Map();
  let yushangRows=[],yushangLocked=false,yushangInMarket=false,yushangEdit=null,yushangRemoveId=null;
  const yushangFind=yushangId=>yushangRows.find(yushangRow=>yushangRow.id===yushangId);
  const yushangCanEdit=()=>yushangNative&&!yushangLocked&&!yushangInMarket;
  const yushangCopy=yushangRow=>({id:yushangRow.id,name:yushangRow.name,base_url:yushangRow.base_url,
    enabled:yushangRow.enabled,api_key:yushangRow.api_key});
  const yushangIsSaved=yushangValue=>!!yushangValue&&yushangValue===yushangSavedKey;

  function yushangNormalize(yushangRaw){
    const yushangValue=yushangRaw.trim();
    if(!/^https?:\/\/[^/?#@\\\s\u0000-\u001f\u007f]+\/?$/i.test(yushangValue))
      throw new Error('请填写 HTTP 或 HTTPS 根地址，不带路径、账号或参数。');
    let yushangResult,yushangUrl;
    try{yushangResult=yushangBase(yushangValue);yushangUrl=new URL(yushangResult);}catch{
      throw new Error('服务地址无效，请核对主机名和端口。');
    }
    if(yushangResult!==yushangUrl.origin||!['http:','https:'].includes(yushangUrl.protocol))
      throw new Error('请填写采集端根地址。');
    return yushangResult;
  }
  function yushangMaybeAddress(){
    try{return yushangNormalize(yushangAddress.value);}catch{return '';}
  }
  function yushangKeyValid(yushangId,yushangEndpoint,yushangValue){
    if(!yushangValue)throw new Error('启用服务前，请填写该地址对应的访问密钥。');
    if(yushangIsSaved(yushangValue)){
      if(yushangSavedEndpoints.get(yushangId)!==yushangEndpoint)throw new Error('此地址需要重新填写访问密钥。');
      return;
    }
    try{yushangCheck(yushangEndpoint,yushangValue);}catch{
      // 不回显外部异常，避免意外将凭据放进 DOM 或日志。
      throw new Error('请核对服务地址及由该采集端签发的密钥。');
    }
  }
  function yushangNewId(){
    for(let yushangAttempt=0;yushangAttempt<3;yushangAttempt++){
      const yushangBytes=globalThis.crypto.getRandomValues(new Uint8Array(16));
      const yushangId=Array.from(yushangBytes,yushangByte=>yushangByte.toString(16).padStart(2,'0')).join('');
      if(!yushangFind(yushangId)&&!yushangSavedEndpoints.has(yushangId))return yushangId;
    }
    throw new Error('生成服务标识失败，请重试。');
  }
  function yushangSetNotice(yushangText='',yushangFailed=false){
    yushangNotice.dataset.error=String(yushangFailed);
    yushangNotice.hidden=!yushangText;
    yushangNotice.textContent=yushangText;
  }
  function yushangReadiness(){
    const yushangAtLimit=yushangRows.length>=YUSHANG_SERVICE_LIMIT;
    yushangAdd.disabled=!yushangCanEdit()||yushangAtLimit;
    yushangEmpty.hidden=!!yushangRows.length;
  }
  function yushangPaintRow(yushangRow){
    const yushangView=yushangViews.get(yushangRow.id);
    if(!yushangView)return;
    yushangView.yushangBox.checked=yushangRow.enabled;
    const yushangState=!yushangRow.enabled?'disabled':!yushangRow.api_key?'no-key':yushangStatuses.get(yushangRow.id)||'pending';
    yushangView.yushangState.dataset.status=yushangState;
    yushangView.yushangState.textContent=YUSHANG_SERVICE_STATES.get(yushangState)||
      (yushangState==='disabled'?'已停用':yushangState==='no-key'?'缺少密钥':'待连接');
    const yushangDisabled=!yushangCanEdit();
    yushangView.yushangBox.disabled=yushangView.yushangEditButton.disabled=yushangView.yushangRemoveButton.disabled=yushangDisabled;
  }
  function yushangMake(yushangTag,yushangClass='',yushangText=''){
    const yushangElement=document.createElement(yushangTag);
    if(yushangClass)yushangElement.className=yushangClass;
    if(yushangText)yushangElement.textContent=yushangText;
    return yushangElement;
  }
  function yushangAction(yushangText,yushangRow,yushangRun){
    const yushangButton=yushangMake('button','yushang-service-button',yushangText);
    yushangButton.type='button';
    yushangButton.setAttribute('aria-label',`${yushangText}：${yushangRow.name}`);
    yushangButton.addEventListener('click',()=>{
      if(yushangCanEdit()&&!yushangButton.disabled)yushangRun(yushangRow.id,yushangButton);
    });
    return yushangButton;
  }
  function yushangRender(){
    yushangViews.clear();
    const yushangFragment=document.createDocumentFragment();
    for(const yushangRow of yushangRows){
      const yushangItem=yushangMake('li','yushang-service-row');
      yushangItem.dataset.serviceId=yushangRow.id;
      const yushangPick=yushangMake('label','yushang-service-pick');
      const yushangBox=yushangMake('input');
      yushangBox.type='checkbox';
      yushangBox.setAttribute('aria-label',`启用：${yushangRow.name}`);
      const yushangInfo=yushangMake('span','yushang-service-info');
      yushangInfo.append(yushangMake('span','yushang-service-name',yushangRow.name),
        yushangMake('span','yushang-service-address',yushangRow.base_url));
      yushangPick.append(yushangBox,yushangInfo);
      const yushangTools=yushangMake('div','yushang-service-row-tools');
      const yushangState=yushangMake('span','yushang-service-state');
      const yushangActions=yushangMake('div','yushang-service-row-actions');
      const yushangEditButton=yushangAction('编辑',yushangRow,yushangOpenEdit);
      const yushangRemoveButton=yushangAction('移除',yushangRow,yushangOpenRemoval);
      yushangActions.append(yushangEditButton,yushangRemoveButton);
      yushangTools.append(yushangState,yushangActions);
      yushangItem.append(yushangPick,yushangTools);
      yushangViews.set(yushangRow.id,{yushangBox,yushangState,yushangEditButton,yushangRemoveButton});
      yushangBox.addEventListener('change',()=>yushangToggle(yushangRow.id,yushangBox.checked));
      yushangPaintRow(yushangRow);
      yushangFragment.append(yushangItem);
    }
    yushangList.replaceChildren(yushangFragment);
    yushangReadiness();
  }
  function yushangToggle(yushangId,yushangValue){
    const yushangRow=yushangFind(yushangId);
    if(!yushangRow)return;
    if(!yushangCanEdit()||yushangValue===yushangRow.enabled){yushangPaintRow(yushangRow);return;}
    if(yushangValue){
      try{yushangKeyValid(yushangId,yushangRow.base_url,yushangRow.api_key);}catch(yushangIssue){
        yushangPaintRow(yushangRow);
        yushangSetNotice('请点「编辑」。'+yushangIssue.message,true);
        return;
      }
    }
    yushangRow.enabled=yushangValue;
    yushangStatuses.delete(yushangId);
    yushangPaintRow(yushangRow);
    yushangSetNotice();
    yushangOnChange();
  }
  function yushangSetError(yushangText='',yushangField=null){
    for(const yushangInput of [yushangName,yushangAddress,yushangKey]){
      yushangInput.removeAttribute('aria-invalid');
      yushangInput.removeAttribute('aria-errormessage');
    }
    yushangError.textContent=yushangText;
    if(!yushangField)return;
    yushangField.setAttribute('aria-invalid','true');
    yushangField.setAttribute('aria-errormessage','yushangServiceError');
    yushangField.focus();
  }
  function yushangShowKeyHint(){
    yushangKeyHint.textContent=yushangEdit.yushangRetainedKey?
      (yushangIsSaved(yushangEdit.yushangRetainedKey)?'密钥已保存，留空保持不变。':'已有待保存密钥，留空保持不变。'):
      yushangEdit.yushangCleared?'地址已修改，原密钥已清空。请填写新地址对应的密钥。':'请填写该采集端签发的密钥。';
  }
  function yushangFollowAddress(yushangEndpoint){
    if(yushangEndpoint===yushangEdit.yushangEndpoint)return;
    yushangEdit.yushangCleared ||= Boolean(yushangKey.value||yushangEdit.yushangRetainedKey);
    yushangEdit.yushangEndpoint=yushangEndpoint;
    yushangEdit.yushangRetainedKey='';
    yushangKey.value='';
    yushangShowKeyHint();
  }
  function yushangOpenEdit(yushangId,yushangTrigger){
    if(!yushangCanEdit()||yushangDialog.open||yushangRemoveDialog.open)return;
    const yushangRow=yushangFind(yushangId);
    if(!yushangRow&&(yushangId!==null||yushangRows.length>=YUSHANG_SERVICE_LIMIT))return;
    yushangSetNotice();
    yushangEdit={yushangId,yushangEndpoint:yushangRow?.base_url||'',yushangRetainedKey:yushangRow?.api_key||'',yushangCleared:false};
    yushangTitle.textContent=yushangRow?'编辑新闻服务':'添加新闻服务';
    yushangApply.textContent=yushangRow?'应用修改':'添加到列表';
    yushangName.value=yushangRow?.name||'';
    yushangAddress.value=yushangRow?.base_url||'';
    yushangKey.value='';
    yushangEnabled.checked=yushangRow?.enabled??true;
    yushangSetError();
    yushangShowKeyHint();
    yushangTrigger.focus();
    yushangDialog.showModal();
  }
  function yushangCloseEdit(){
    yushangEdit=null;
    yushangKey.value='';
    if(yushangDialog.open)yushangDialog.close();
  }
  function yushangApplyEdit(yushangEvent){
    yushangEvent.preventDefault();
    if(!yushangCanEdit()||!yushangDialog.open||!yushangEdit)return;
    const yushangNameValue=yushangName.value.trim();
    if(!yushangNameValue||[...yushangNameValue].length>32||/[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(yushangNameValue)){
      yushangSetError('请输入 1–32 个可显示字符作为名称。',yushangName);
      return;
    }
    let yushangEndpoint;
    try{yushangEndpoint=yushangNormalize(yushangAddress.value);}catch(yushangIssue){
      yushangSetError(yushangIssue.message,yushangAddress);
      return;
    }
    yushangFollowAddress(yushangEndpoint);
    const yushangEditedId=yushangEdit.yushangId;
    if(yushangRows.some(yushangRow=>yushangRow.id!==yushangEditedId&&yushangRow.base_url===yushangEndpoint)){
      yushangSetError('此采集端已在附加服务列表中。',yushangAddress);
      return;
    }
    const yushangInputKey=yushangKey.value.trim();
    if(yushangIsSaved(yushangInputKey)){
      yushangSetError('请填写服务实际签发的密钥。',yushangKey);
      return;
    }
    const yushangApiKey=yushangInputKey||yushangEdit.yushangRetainedKey;
    try{
      if(yushangApiKey||yushangEnabled.checked)yushangKeyValid(yushangEditedId,yushangEndpoint,yushangApiKey);
    }catch(yushangIssue){yushangSetError(yushangIssue.message,yushangKey);return;}
    const yushangOld=yushangFind(yushangEditedId);
    if(!yushangOld&&(yushangEditedId!==null||yushangRows.length>=YUSHANG_SERVICE_LIMIT))return;
    let yushangId=yushangEditedId;
    if(!yushangOld){
      try{yushangId=yushangNewId();}catch{yushangSetError('无法生成服务标识，请重试。');return;}
    }
    const yushangNext={id:yushangId,name:yushangNameValue,base_url:yushangEndpoint,enabled:yushangEnabled.checked,api_key:yushangApiKey};
    yushangCloseEdit();
    if(yushangOld&&Object.keys(yushangNext).every(yushangField=>yushangOld[yushangField]===yushangNext[yushangField]))return;
    if(yushangOld){
      if(yushangOld.base_url!==yushangEndpoint||yushangOld.api_key!==yushangApiKey||yushangOld.enabled!==yushangNext.enabled)yushangStatuses.delete(yushangId);
      Object.assign(yushangOld,yushangNext);
    }else yushangRows.push(yushangNext);
    yushangRender();
    (yushangOld?yushangViews.get(yushangId).yushangEditButton:yushangAdd.disabled?yushangViews.get(yushangId).yushangBox:yushangAdd).focus();
    yushangOnChange();
  }
  function yushangOpenRemoval(yushangId,yushangTrigger){
    const yushangRow=yushangFind(yushangId);
    if(!yushangRow||yushangDialog.open||yushangRemoveDialog.open)return;
    yushangRemoveId=yushangId;
    yushangRemoveMessage.textContent=`将「${yushangRow.name}」从列表移除。保存配置后生效。`;
    yushangTrigger.focus();
    yushangRemoveDialog.showModal();
  }
  function yushangCloseRemoval(){
    yushangRemoveId=null;
    if(yushangRemoveDialog.open)yushangRemoveDialog.close();
  }
  function yushangApplyRemoval(){
    if(!yushangCanEdit()||!yushangRemoveDialog.open)return;
    const yushangId=yushangRemoveId,yushangIndex=yushangRows.findIndex(yushangRow=>yushangRow.id===yushangId);
    yushangCloseRemoval();
    if(yushangIndex<0)return;
    yushangRows.splice(yushangIndex,1);
    yushangStatuses.delete(yushangId);
    yushangSetNotice();
    yushangRender();
    const yushangNeighbor=yushangRows[yushangIndex]||yushangRows[yushangIndex-1];
    (yushangViews.get(yushangNeighbor?.id)?.yushangRemoveButton||yushangAdd).focus();
    yushangOnChange();
  }
  function yushangSetMarket(yushangShow){
    yushangInMarket=yushangShow;
    yushangSelfTab.checked=!yushangShow;
    yushangMarketTab.checked=yushangShow;
    yushangPrimary.hidden=yushangSection.hidden=yushangShow;
    yushangMarket.hidden=!yushangShow;
    if(yushangShow){yushangCloseEdit();yushangCloseRemoval();}
    yushangRefreshControls();
  }
  function yushangRefreshControls(){
    for(const yushangRow of yushangRows)yushangPaintRow(yushangRow);
    yushangReadiness();
  }
  function yushangCloseOnEscape(yushangPanel,yushangClose){
    yushangPanel.addEventListener('keydown',yushangEvent=>{
      yushangEvent.stopPropagation();
      if(yushangEvent.isComposing||yushangEvent.keyCode===229)return;
      if(yushangEvent.key==='Escape'){
        yushangEvent.preventDefault();
        yushangClose();
      }
    });
    yushangPanel.addEventListener('cancel',yushangEvent=>{yushangEvent.preventDefault();yushangClose();});
  }
  yushangSelfTab.addEventListener('change',()=>{if(yushangSelfTab.checked)yushangSetMarket(false);});
  yushangMarketTab.addEventListener('change',()=>{if(yushangMarketTab.checked)yushangSetMarket(true);});
  yushangAdd.addEventListener('click',()=>yushangOpenEdit(null,yushangAdd));
  yushangName.addEventListener('input',()=>yushangSetError());
  yushangAddress.addEventListener('input',()=>{yushangFollowAddress(yushangMaybeAddress());yushangSetError();});
  yushangKey.addEventListener('input',()=>yushangSetError());
  yushangEnabled.addEventListener('change',()=>yushangSetError());
  yushangForm.addEventListener('submit',yushangApplyEdit);
  yushangGet('yushangServiceCancel').addEventListener('click',yushangCloseEdit);
  yushangRemoveConfirm.addEventListener('click',yushangApplyRemoval);
  yushangGet('yushangServiceRemoveCancel').addEventListener('click',yushangCloseRemoval);
  yushangCloseOnEscape(yushangDialog,yushangCloseEdit);
  yushangCloseOnEscape(yushangRemoveDialog,yushangCloseRemoval);
  yushangDialog.addEventListener('close',()=>{if(!yushangDialog.open)yushangCloseEdit();});
  yushangRemoveDialog.addEventListener('close',()=>{if(!yushangRemoveDialog.open)yushangCloseRemoval();});
  yushangSetMarket(false);
  if(!yushangNative)yushangSetNotice('连接为只读。请在桌面应用中添加或修改服务。');
  return {
    fill(yushangInputRows){
      yushangCloseEdit();yushangCloseRemoval();
      const yushangSource=Array.isArray(yushangInputRows)?yushangInputRows:[];
      const yushangPrevious=new Map(yushangRows.map(yushangRow=>[yushangRow.id,yushangRow]));
      yushangRows=yushangSource.filter(yushangRow=>typeof yushangRow?.id==='string'&&YUSHANG_SERVICE_ID.test(yushangRow.id)).map(yushangCopy);
      yushangSavedEndpoints.clear();
      yushangReadConnections.clear();
      for(const yushangId of yushangStatuses.keys()){
        const yushangBefore=yushangPrevious.get(yushangId),yushangAfter=yushangFind(yushangId);
        if(!yushangBefore||!yushangAfter||yushangBefore.base_url!==yushangAfter.base_url||yushangBefore.api_key!==yushangAfter.api_key||yushangBefore.enabled!==yushangAfter.enabled)
          yushangStatuses.delete(yushangId);
      }
      for(const yushangRow of yushangRows){
        if(yushangIsSaved(yushangRow.api_key))yushangSavedEndpoints.set(yushangRow.id,yushangRow.base_url);
        yushangReadConnections.set(yushangRow.id,yushangCopy(yushangRow));
      }
      if(yushangNative)yushangSetNotice();
      yushangRender();
    },
    draft(){return yushangRows.map(yushangCopy);},
    lock(yushangValue){
      yushangLocked=Boolean(yushangValue);
      if(yushangLocked){yushangCloseEdit();yushangCloseRemoval();}
      yushangRefreshControls();
    },
    status(yushangId,yushangState){
      const yushangRow=yushangFind(yushangId);
      if(!yushangRow||!YUSHANG_SERVICE_STATES.has(yushangState))return;
      const yushangRead=yushangReadConnections.get(yushangId);
      // 丢弃仍属于旧地址、旧密钥或旧启用状态的读取结果。
      if(yushangRead&&(yushangRead.base_url!==yushangRow.base_url||yushangRead.api_key!==yushangRow.api_key||yushangRead.enabled!==yushangRow.enabled))return;
      yushangStatuses.set(yushangId,yushangState);
      yushangPaintRow(yushangRow);
    },
    showHome(){yushangSetMarket(false);},
    resetView(){yushangCloseEdit();yushangCloseRemoval();if(yushangNative)yushangSetNotice();yushangSetMarket(false);},
    isMarket(){return yushangInMarket;},
  };
}
