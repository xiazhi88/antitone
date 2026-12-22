// Settings UI only. Only the integration may persist a draft or send a test message.
const YUSHANG_NOTIFY_PLATFORMS={wecom:'企业微信',feishu:'飞书',dingtalk:'钉钉'};
const YUSHANG_NOTIFY_KINDS='watch,price,research,briefing,flash,pre,midday,post,close,major,sector,calendar,holding,watchlist,industry,chain,intel,pct,tp,sl,move,limit,common,weight,dayloss,drawdown,taskfail,offline'.split(',');
const YUSHANG_NOTIFY_PRIVACY=['cost','shares','pnl','account'];
const YUSHANG_NOTIFY_LIMITS={
  amount:[0,0,1e12,'账户金额'],single:[30,0.1,100,'单股占比'],sector:[50,0.1,100,'行业占比'],
  daily:[5,0.1,100,'单日亏损'],drawdown:[10,0.1,100,'组合回撤'],move:[3,0.1,100,'持仓价格异动'],
};
const yushangNotifySlot=yushangPlatform=>`__pulse_selfhosted_saved_webhook_${yushangPlatform}__`;
const yushangNotifySame=(yushangLeft,yushangRight)=>yushangLeft.length===yushangRight.length&&yushangLeft.every((yushangValue,yushangIndex)=>yushangValue===yushangRight[yushangIndex]);

function yushangNotifyEffectiveKinds(yushangKinds){
  const yushangSet=new Set(Array.isArray(yushangKinds)?yushangKinds:[]);
  if(yushangSet.delete('watch')){
    yushangSet.add('holding'); yushangSet.add('watchlist');
  }
  if(yushangSet.has('price'))yushangSet.delete('pct');
  return YUSHANG_NOTIFY_KINDS.filter(yushangKind=>yushangSet.has(yushangKind));
}

function yushangNotifyReadKinds(yushangBoxes,yushangPrevious,yushangOffline){
  const yushangSelected=yushangNotifyEffectiveKinds(yushangBoxes.filter(yushangBox=>yushangBox.checked).map(yushangBox=>yushangBox.dataset.yushangNotifyKind||yushangBox.dataset.yushangPushKind));
  // Preserve equivalent legacy sets, including a previously dormant offline entry. On a real
  // subscription edit use the explicit new kinds, so aliases never expand delivery silently.
  const yushangPreviousEffective=yushangNotifyEffectiveKinds(yushangPrevious).filter(yushangKind=>yushangKind!=='offline'||yushangOffline);
  if(yushangNotifySame(yushangSelected,yushangPreviousEffective)){
    return YUSHANG_NOTIFY_KINDS.filter(yushangKind=>yushangPrevious?.includes(yushangKind));
  }
  return yushangSelected;
}

function yushangNotifyNumber(yushangInput,yushangMin,yushangMax,yushangLabel,yushangInteger=false){
  const yushangValue=yushangInput.valueAsNumber;
  if(!Number.isFinite(yushangValue)||yushangValue<yushangMin||yushangValue>yushangMax||yushangInteger&&!Number.isInteger(yushangValue)){
    throw new Error(`${yushangLabel}请输入 ${yushangMin}–${yushangMax} 之间的${yushangInteger?'整数':'数值'}。`);
  }
  return yushangValue;
}

export function yushangCreateNotifyUI({validateTarget:yushangValidateTarget,testRoute:yushangTestRoute,changed:yushangChanged}){
  const yushangRoot=document.querySelector('[data-c="push"]');
  const yushangGet=yushangId=>yushangRoot.querySelector('#'+yushangId);
  const yushangMainPlatform=yushangGet('pushPlatform');
  const yushangMainKinds=yushangGet('yushangNotifyKinds');
  const yushangMainBoxes=[...yushangMainKinds.querySelectorAll('[data-yushang-push-kind]')];
  const yushangExtraBox=yushangGet('yushangNotifyRoutes');
  const yushangAddPlatform=yushangGet('yushangNotifyAddPlatform');
  const yushangAddButton=yushangGet('yushangNotifyAdd');
  const yushangRouteChanges=yushangGet('yushangNotifyRouteChanges');
  const yushangTemplate=yushangGet('yushangNotifyRouteTemplate');
  const yushangLevel=yushangGet('yushangNotifyLevel');
  const yushangReport=yushangGet('yushangNotifyReport');
  const yushangRiskMode=yushangGet('yushangNotifyRiskMode');
  const yushangInterestsField=yushangGet('yushangNotifyInterests');
  const yushangPrivacyField=yushangKey=>yushangRoot.querySelector(`[data-yushang-notify-privacy="${yushangKey}"]`);
  const yushangRiskField=yushangKey=>yushangRoot.querySelector(`[data-yushang-notify-risk="${yushangKey}"]`);
  const yushangRoutes=new Map(), yushangRemoved=new Set();
  let yushangTestsEnabled=false;

  function yushangFillKinds(yushangBoxes,yushangValue,yushangOffline){
    const yushangKinds=yushangNotifyEffectiveKinds(yushangValue);
    for(const yushangBox of yushangBoxes){
      const yushangKind=yushangBox.dataset.yushangNotifyKind||yushangBox.dataset.yushangPushKind;
      yushangBox.checked=yushangKinds.includes(yushangKind)&&(yushangKind!=='offline'||yushangOffline);
    }
  }

  function yushangSyncKinds(yushangBoxes){
    const yushangFind=yushangKind=>yushangBoxes.find(yushangBox=>(yushangBox.dataset.yushangNotifyKind||yushangBox.dataset.yushangPushKind)===yushangKind);
    yushangFind('pct').disabled=yushangFind('price').checked;
  }

  function yushangRefreshRoute(yushangPlatform,yushangRoute){
    const yushangConflict=yushangPlatform===yushangMainPlatform.value;
    const yushangTyped=!!yushangRoute.yushangAddress.value.trim();
    yushangRoute.yushangNode.dataset.conflict=yushangConflict?'true':'false';
    yushangRoute.yushangHint.textContent=yushangConflict?'该平台已选为主渠道。请先移除本附加渠道，地址不会迁移。':
      yushangRoute.yushangSaved&&yushangTyped?'保存后替换此渠道的地址；清空输入可保留原地址。':
      yushangRoute.yushangSaved?'地址已保存且不显示；留空保留，输入新地址可替换。':
      '输入此平台的机器人地址，再点击底部「保存」。';
    const yushangCanTest=yushangTestsEnabled&&yushangRoute.yushangSaved&&!yushangTyped&&!yushangConflict;
    yushangRoute.yushangTest.disabled=!yushangCanTest||yushangRoute.yushangPending;
    yushangRoute.yushangTestHint.textContent=yushangRoute.yushangPending?'正在处理测试…':yushangCanTest?
      '手动确认后发送；结果见主渠道与近期记录。':yushangRoute.yushangSaved&&!yushangTyped&&!yushangConflict?
      '当前不可测试；如有修改，请先保存。':'请先保存此渠道及地址。';
  }

  function yushangRefresh(){
    const yushangPick=yushangAddPlatform.value;
    const yushangAvailable=yushangRoutes.size>=2?[]:Object.keys(YUSHANG_NOTIFY_PLATFORMS).filter(yushangPlatform=>yushangPlatform!==yushangMainPlatform.value&&!yushangRoutes.has(yushangPlatform));
    const yushangOptions=[['','选择平台'],...yushangAvailable.map(yushangPlatform=>[yushangPlatform,YUSHANG_NOTIFY_PLATFORMS[yushangPlatform]])];
    if(!yushangNotifySame([...yushangAddPlatform.options].map(yushangOption=>yushangOption.value),yushangOptions.map(([yushangValue])=>yushangValue))){
      yushangAddPlatform.replaceChildren(...yushangOptions.map(([yushangValue,yushangLabel])=>{
        const yushangOption=document.createElement('option');
        yushangOption.value=yushangValue; yushangOption.textContent=yushangLabel;
        return yushangOption;
      }));
      yushangAddPlatform.value=yushangAvailable.includes(yushangPick)?yushangPick:'';
    }
    yushangAddPlatform.disabled=!yushangAvailable.length;
    yushangAddButton.disabled=!yushangAddPlatform.value||yushangAddPlatform.disabled;
    const yushangRemovedNames=Object.keys(YUSHANG_NOTIFY_PLATFORMS).filter(yushangPlatform=>yushangRemoved.has(yushangPlatform)).map(yushangPlatform=>YUSHANG_NOTIFY_PLATFORMS[yushangPlatform]);
    yushangRouteChanges.textContent=[
      yushangRoutes.has(yushangMainPlatform.value)?'主渠道与附加渠道重复，请先移除冲突的附加渠道。':'',
      yushangRemovedNames.length?`待移除原地址：${yushangRemovedNames.join('、')}。保存后生效；再次添加需输入地址。`:'',
    ].filter(Boolean).join(' ');
    for(const [yushangPlatform,yushangRoute] of yushangRoutes)yushangRefreshRoute(yushangPlatform,yushangRoute);
    yushangSyncKinds(yushangMainBoxes);
    for(const yushangRoute of yushangRoutes.values())yushangSyncKinds(yushangRoute.yushangBoxes);
    yushangReport.disabled=yushangLevel.value==='minimal';
    if(yushangReport.disabled)yushangReport.value='notice';
    yushangRiskField('amount').disabled=yushangRiskMode.value==='none';
  }

  function yushangBuildRoute(yushangPlatform,yushangSaved,yushangKinds=[],yushangOffline=false){
    const yushangNode=yushangTemplate.content.firstElementChild.cloneNode(true);
    const yushangFind=yushangPart=>yushangNode.querySelector(`[data-yushang-notify-${yushangPart}]`);
    const yushangName=YUSHANG_NOTIFY_PLATFORMS[yushangPlatform];
    const yushangTitle=yushangFind('route-title'),yushangAddress=yushangFind('address'),yushangHint=yushangFind('route-hint');
    const yushangTest=yushangFind('test'),yushangTestHint=yushangFind('test-hint'),yushangRemove=yushangFind('remove');
    yushangNode.dataset.yushangNotifyRoute=yushangPlatform;
    yushangTitle.id=`yushangNotifyTitle-${yushangPlatform}`;
    yushangTitle.textContent=yushangName;
    yushangNode.setAttribute('aria-labelledby',yushangTitle.id);
    yushangAddress.value='';
    yushangAddress.placeholder=yushangSaved?'地址已保存 · 留空保留':'https://群机器人地址';
    yushangAddress.setAttribute('aria-label',yushangName+' Webhook 地址');
    yushangHint.id=`yushangNotifyRouteHint-${yushangPlatform}`;
    yushangAddress.setAttribute('aria-describedby',yushangHint.id);
    yushangTestHint.id=`yushangNotifyTestHint-${yushangPlatform}`;
    yushangTest.setAttribute('aria-describedby',yushangTestHint.id);
    yushangTest.setAttribute('aria-controls','pushResult');
    yushangTest.setAttribute('aria-label','向'+yushangName+'发送测试消息');
    yushangRemove.setAttribute('aria-label','移除'+yushangName+'渠道');
    yushangNode.querySelector('summary').textContent=yushangName+'订阅';

    const yushangGroups=yushangMainKinds.cloneNode(true);
    yushangGroups.removeAttribute('id');
    const yushangBoxes=[...yushangGroups.querySelectorAll('[data-yushang-push-kind]')];
    for(const yushangBox of yushangBoxes){
      yushangBox.dataset.yushangNotifyKind=yushangBox.dataset.yushangPushKind;
      delete yushangBox.dataset.yushangPushKind;
    }
    yushangFillKinds(yushangBoxes,yushangKinds,yushangOffline);
    yushangFind('route-kinds').append(yushangGroups);
    const yushangRoute={yushangNode,yushangAddress,yushangSaved,yushangBoxes,yushangTest,yushangHint,yushangTestHint,yushangPending:false};
    yushangRoutes.set(yushangPlatform,yushangRoute);
    const yushangNext=Object.keys(YUSHANG_NOTIFY_PLATFORMS).slice(Object.keys(YUSHANG_NOTIFY_PLATFORMS).indexOf(yushangPlatform)+1)
      .find(yushangLater=>yushangRoutes.has(yushangLater));
    yushangExtraBox.insertBefore(yushangNode,yushangRoutes.get(yushangNext)?.yushangNode||null);

    yushangRemove.addEventListener('click',()=>{
      if(yushangRoute.yushangSaved)yushangRemoved.add(yushangPlatform);
      yushangAddress.value='';
      yushangRoutes.delete(yushangPlatform); yushangNode.remove();
      yushangRefresh();
      (yushangAddPlatform.disabled?yushangMainPlatform:yushangAddPlatform).focus();
      yushangChanged();
    });
    yushangTest.addEventListener('click',async()=>{
      if(yushangTest.disabled)return;
      yushangRoute.yushangPending=true;
      yushangRefreshRoute(yushangPlatform,yushangRoute);
      try{ await yushangTestRoute(yushangPlatform); }
      catch{
        const yushangResult=yushangGet('pushResult');
        yushangResult.className='m-result err';
        yushangResult.textContent='测试结果未知，请到目标群核对。';
      }finally{
        yushangRoute.yushangPending=false;
        if(yushangRoutes.get(yushangPlatform)===yushangRoute)yushangRefreshRoute(yushangPlatform,yushangRoute);
      }
    });
    return yushangRoute;
  }

  function yushangFill(yushangCfg){
    for(const yushangRoute of yushangRoutes.values())yushangRoute.yushangAddress.value='';
    yushangTestsEnabled=false;
    yushangRoutes.clear(); yushangRemoved.clear(); yushangExtraBox.replaceChildren();
    yushangAddPlatform.value='';
    const yushangPrefs=yushangCfg?.yushang_prefs||{},yushangRisk=yushangPrefs.risk||{};
    yushangFillKinds(yushangMainBoxes,yushangCfg?.kinds,yushangPrefs.offline===true);
    const yushangSavedRoutes=Array.isArray(yushangCfg?.yushang_routes)?yushangCfg.yushang_routes:[];
    for(const yushangPlatform of Object.keys(YUSHANG_NOTIFY_PLATFORMS)){
      if(yushangPlatform===yushangCfg?.platform)continue;
      const yushangRoute=yushangSavedRoutes.find(yushangItem=>yushangItem?.platform===yushangPlatform);
      if(yushangRoute)yushangBuildRoute(yushangPlatform,yushangRoute.url===yushangNotifySlot(yushangPlatform),yushangRoute.kinds,yushangPrefs.offline===true);
    }
    yushangLevel.value=yushangPrefs.level||'minimal';
    yushangReport.value=yushangPrefs.report||'notice';
    yushangGet('yushangNotifyImportance').value=String(yushangPrefs.importance??4);
    yushangGet('yushangNotifyMerge').value=String(yushangPrefs.mergeMinutes??30);
    yushangGet('yushangNotifyCalendar').value=String(yushangPrefs.calendarMinutes??15);
    yushangGet('yushangNotifyCatchup').checked=yushangPrefs.catchup===true;
    yushangInterestsField.value=Array.isArray(yushangPrefs.interests)?yushangPrefs.interests.join('、'):'';
    for(const yushangKey of YUSHANG_NOTIFY_PRIVACY)yushangPrivacyField(yushangKey).checked=yushangPrefs.privacy?.[yushangKey]===true;
    yushangRiskMode.value=yushangRisk.mode||'none';
    for(const [yushangKey,[yushangDefault]] of Object.entries(YUSHANG_NOTIFY_LIMITS))yushangRiskField(yushangKey).value=String(yushangRisk[yushangKey]??yushangDefault);
    yushangRefresh();
  }

  function yushangDraft(yushangCurrent){
    const yushangPlatform=yushangMainPlatform.value;
    if(!Object.hasOwn(YUSHANG_NOTIFY_PLATFORMS,yushangPlatform))throw new Error('请选择主渠道平台。');
    if(yushangRoutes.has(yushangPlatform))throw new Error('主渠道与附加渠道平台重复，请先移除冲突的附加渠道。');
    const yushangPrefs=yushangCurrent?.yushang_prefs||{},yushangCurrentOffline=yushangPrefs.offline===true;
    const yushangOfflineBox=yushangBox=>yushangBox.checked&&(yushangBox.dataset.yushangNotifyKind||yushangBox.dataset.yushangPushKind)==='offline';
    const yushangOffline=yushangMainBoxes.some(yushangOfflineBox)||[...yushangRoutes.values()].some(yushangRoute=>yushangRoute.yushangBoxes.some(yushangOfflineBox));
    const yushangKeepOffline=yushangCurrentOffline||!yushangOffline;
    const yushangRead=yushangPrevious=>{
      const yushangKinds=yushangNotifyReadKinds(yushangPrevious.yushangBoxes,yushangPrevious.yushangKinds,yushangCurrentOffline);
      return yushangKeepOffline||yushangPrevious.yushangBoxes.some(yushangOfflineBox)?yushangKinds:yushangKinds.filter(yushangKind=>yushangKind!=='offline');
    };
    const yushangKinds=yushangRead({yushangBoxes:yushangMainBoxes,yushangKinds:yushangCurrent?.kinds});
    const yushangOldRoutes=Array.isArray(yushangCurrent?.yushang_routes)?yushangCurrent.yushang_routes:[];
    const yushangDraftRoutes=Object.keys(YUSHANG_NOTIFY_PLATFORMS).filter(yushangName=>yushangRoutes.has(yushangName)).map(yushangName=>{
      const yushangRoute=yushangRoutes.get(yushangName),yushangSlot=yushangNotifySlot(yushangName);
      const yushangOld=yushangOldRoutes.find(yushangItem=>yushangItem?.platform===yushangName);
      const yushangTyped=yushangRoute.yushangAddress.value.trim();
      let yushangUrl=yushangTyped;
      if(yushangTyped){
        let yushangValid=false;
        try{ yushangValid=!yushangTyped.startsWith('__pulse_selfhosted_saved_webhook')&&yushangValidateTarget(yushangName,yushangTyped)===true; }
        catch{ /* The validator may contain credential text in its exceptions. */ }
        if(!yushangValid)throw new Error(`请填写与${YUSHANG_NOTIFY_PLATFORMS[yushangName]}匹配的 HTTPS 群机器人地址。`);
      }else if(yushangRoute.yushangSaved&&yushangOld?.url===yushangSlot&&yushangCurrent?.platform!==yushangName){
        yushangUrl=yushangSlot;
      }else throw new Error(`请填写${YUSHANG_NOTIFY_PLATFORMS[yushangName]}附加渠道的机器人地址，或移除该渠道。`);
      return {platform:yushangName,url:yushangUrl,kinds:yushangRead({yushangBoxes:yushangRoute.yushangBoxes,yushangKinds:yushangRoute.yushangSaved?yushangOld?.kinds:[]})};
    });
    const yushangTerms=yushangInterestsField.value.split(/[、，,]/u).map(yushangTerm=>yushangTerm.trim()).filter(Boolean);
    if(yushangTerms.some(yushangTerm=>!/^[-\p{L}\p{N} ._+&]{1,32}$/u.test(yushangTerm)))throw new Error('每项关注行业须为 1–32 个字符，只用中文、字母、数字、空格或 . - _ + &。');
    let yushangInterests=[...new Set(yushangTerms)];
    if(yushangInterests.length>20)throw new Error('关注行业最多填写 20 项。');
    if(!yushangNotifySame(yushangInterests,yushangPrefs.interests||[]))yushangInterests=yushangInterests.sort();
    const yushangLevelValue=yushangLevel.value, yushangReportValue=yushangLevelValue==='minimal'?'notice':yushangReport.value;
    const yushangImportance=yushangGet('yushangNotifyImportance').value;
    const yushangRiskModeValue=yushangRiskMode.value;
    if(!['minimal','standard','detail'].includes(yushangLevelValue)||!['notice','summary','full'].includes(yushangReportValue)||!['4','5'].includes(yushangImportance)||!['none','cash','total'].includes(yushangRiskModeValue))throw new Error('请选择有效的消息详情、报告方式、重要度和账户口径。');
    const yushangRisk={mode:yushangRiskModeValue};
    for(const [yushangKey,[yushangDefault,yushangMin,yushangMax,yushangLabel]] of Object.entries(YUSHANG_NOTIFY_LIMITS)){
      const yushangField=yushangRiskField(yushangKey);
      // Inactive account amounts are not edited or sent. Keep a previously saved value as-is.
      yushangRisk[yushangKey]=yushangKey==='amount'&&yushangRiskModeValue==='none'?
        (yushangPrefs.risk?.amount??yushangDefault):yushangNotifyNumber(yushangField,yushangMin,yushangMax,yushangLabel);
    }
    return {kinds:yushangKinds,yushang_routes:yushangDraftRoutes,yushang_prefs:{
      level:yushangLevelValue,report:yushangReportValue,importance:Number(yushangImportance),offline:yushangOffline,
      catchup:yushangGet('yushangNotifyCatchup').checked,
      mergeMinutes:yushangNotifyNumber(yushangGet('yushangNotifyMerge'),0,240,'同类提醒合并间隔',true),interests:yushangInterests,
      privacy:Object.fromEntries(YUSHANG_NOTIFY_PRIVACY.map(yushangKey=>[yushangKey,yushangPrivacyField(yushangKey).checked])),risk:yushangRisk,
      calendarMinutes:yushangNotifyNumber(yushangGet('yushangNotifyCalendar'),1,1440,'财经日历提前提醒',true),
    }};
  }

  yushangAddPlatform.addEventListener('change',yushangRefresh);
  yushangAddButton.addEventListener('click',()=>{
    const yushangPlatform=yushangAddPlatform.value;
    if(!Object.hasOwn(YUSHANG_NOTIFY_PLATFORMS,yushangPlatform)||yushangPlatform===yushangMainPlatform.value||yushangRoutes.has(yushangPlatform)||yushangRoutes.size>=2)return;
    const yushangRoute=yushangBuildRoute(yushangPlatform,false);
    yushangAddPlatform.value='';
    yushangRefresh(); yushangRoute.yushangAddress.focus(); yushangChanged();
  });
  // Text/number and password edits are immediate; selection controls use change so a single
  // native checkbox/select edit does not refresh twice.
  const yushangOnEdit=yushangEvent=>{
    const yushangTarget=yushangEvent.target;
    if(!yushangTarget.matches('#pushPlatform, [id^="yushangNotify"], [data-yushang-push-kind], [data-yushang-notify-kind], [data-yushang-notify-address], [data-yushang-notify-risk], [data-yushang-notify-privacy]')||yushangTarget===yushangAddPlatform)return;
    const yushangContinuous=yushangTarget.matches('input[type="text"],input[type="number"],input[type="password"]');
    if((yushangEvent.type==='input')!==yushangContinuous)return;
    yushangRefresh(); yushangChanged();
  };
  yushangRoot.addEventListener('input',yushangOnEdit);
  yushangRoot.addEventListener('change',yushangOnEdit);
  return {fill:yushangFill,draft:yushangDraft,syncTest(yushangEnabled){
    yushangTestsEnabled=yushangEnabled===true;
    for(const [yushangPlatform,yushangRoute] of yushangRoutes)yushangRefreshRoute(yushangPlatform,yushangRoute);
  }};
}
