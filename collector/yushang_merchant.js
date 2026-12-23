(() => {
  'use strict';
  const yushangRoot = document.getElementById('yushang-merchant');
  if (!yushangRoot) return;
  const yushangKeys = document.querySelector('[data-panel="keys"]');
  const yushangSubspace = location.pathname === '/admin/merchant';
  const yushangEndpoint = yushangSubspace ? '/admin/merchant/api/merchant' : '/admin/api/merchant';
  const YUSHANG_DAY = 86400;
  const yushangNode = (yushangTag, yushangText, yushangClass) => {
    const yushangEl = document.createElement(yushangTag);
    if (yushangText != null) yushangEl.textContent = yushangText;
    if (yushangClass) yushangEl.className = yushangClass;
    return yushangEl;
  };
  const yushangButton = (yushangLabel, yushangAction, yushangTone = 'yushang-quiet') => {
    const yushangEl = yushangNode('button', yushangLabel, `yushang-button ${yushangTone}`);
    yushangEl.type = 'button';
    if (yushangAction) yushangEl.addEventListener('click', yushangAction);
    return yushangEl;
  };
  const yushangSubmitButton = (yushangLabel, yushangTone = 'yushang-primary') => {
    const yushangEl = yushangButton(yushangLabel, null, yushangTone);
    yushangEl.type = 'submit';
    return yushangEl;
  };
  const yushangMessage = {
    invalid_request:'请核对填写内容。', invalid_reference:'编号须以字母或数字开头，其他字符仅可用 . _ : -，最多 80 位。',
    invalid_expiry:'请选择有效期限。', invalid_duration:'请输入有效的天数。', extension_must_increase:'续期必须延长有效期；长期客户无须续期。',
    customer_exists:'该客户编号已存在，请在列表中查找。', customer_not_found:'该客户不存在，请刷新列表。', customer_revoked:'已撤销权益不可恢复。',
    plan_not_found:'指定套餐不存在。', invalid_plan:'请核对套餐名称和限额。', plan_limit:'套餐数量已达上限。', event_conflict:'操作编号有冲突，请刷新后重试。',
    rate_limited:'操作太频繁，请稍后重试。', invalid_admin_origin_or_csrf:'管理页已过期，请刷新后重试。', merchant_disabled:'服务商模式未启用。',
    workspace_busy:'客户服务正忙。请等待客户会话及正在处理的请求结束后重试。',
    port_in_use:'服务商所需端口被占用，请释放后重试。', workspace_unavailable:'服务商工作区未连接。',
    workspace_disabled:'服务商模式已停用。'
  };
  const yushangNames = { open:'开通客户', extend:'续期', pause:'暂停', resume:'恢复', revoke:'撤销', reset:'重置密钥',
    end_sessions:'结束会话', set_plan:'更换套餐', save_plan:'保存套餐', takeover:'接管' };
  const yushangStates = { all:'全部状态', active:'有效', expiring:'即将到期', expired:'已到期', paused:'已暂停', revoked:'已撤销', online:'当前在线' };
  const yushangDateFormatter = new Intl.DateTimeFormat('zh-CN', { dateStyle:'medium', timeStyle:'short', timeZone:'Asia/Shanghai' });
  const yushangNumberFormatter = new Intl.NumberFormat('zh-CN');
  const yushangTime = (yushangSeconds) => Number.isFinite(yushangSeconds) ? yushangDateFormatter.format(new Date(yushangSeconds * 1000)) : '—';
  const yushangNumber = (yushangValue) => Number.isFinite(yushangValue) ? yushangNumberFormatter.format(yushangValue) : '—';
  const yushangSeats = (yushangValue) => yushangValue === 0 ? '不限' : yushangNumber(yushangValue);
  const yushangUsage = (yushangUsed, yushangLimit) => `${yushangNumber(yushangUsed)} / ${yushangLimit}`;
  const yushangId = () => [...crypto.getRandomValues(new Uint8Array(16))].map(yushangByte => yushangByte.toString(16).padStart(2,'0')).join('');
  const yushangNote = yushangNode('p',null,'yushang-merchant-mode yushang-manage-note');
  const yushangLink = yushangNode('a','前往服务商管理');
  yushangLink.href='#merchant';
  yushangNote.append('个人密钥供自己的设备和程序使用。要按套餐给客户开通服务？',yushangLink);
  yushangNote.hidden = true;
  yushangKeys?.prepend(yushangNote);
  const yushangHeader = yushangNode('div',null,'yushang-page-heading');
  const yushangTitle = yushangNode('h1','服务商管理');
  yushangTitle.id = 'yushang-merchant-title';
  yushangRoot.setAttribute('aria-labelledby', yushangTitle.id);
  const yushangHeaderActions = yushangNode('div',null,'yushang-merchant-ops');
  const yushangRefreshButton = yushangButton('刷新',() => void yushangLoad(yushangAfter));
  yushangRefreshButton.id = 'yushang-merchant-refresh';
  yushangHeaderActions.append(yushangRefreshButton);
  if (yushangSubspace) {
    const yushangBack = yushangButton('切回个人模式',() => location.assign('/admin#merchant'));
    yushangBack.id = 'yushang-merchant-return';
    yushangBack.title = '仅切换管理页面，客户服务继续运行';
    yushangHeaderActions.prepend(yushangBack);
    yushangSetKeys(true);
  }
  yushangHeader.append(yushangTitle,yushangHeaderActions);
  const yushangFeedback = yushangNode('p','', 'yushang-caption yushang-merchant-feedback');
  yushangFeedback.setAttribute('role','status');
  const yushangContent = yushangNode('div',null,'yushang-merchant-body');
  const yushangDialog = yushangNode('dialog',null,'yushang-dialog yushang-merchant-dialog');
  yushangDialog.id = 'yushang-merchant-dialog';
  yushangDialog.setAttribute('aria-labelledby','yushang-merchant-dialog-title');
  yushangRoot.append(yushangHeader,yushangFeedback,yushangContent,yushangDialog);
  let yushangState = null;
  let yushangBusy = false;
  let yushangAfter = '';
  let yushangQuery = '';
  let yushangFilter = 'all';
  let yushangEpoch = 0;
  let yushangLoadId = 0;
  let yushangLoading = false;
  let yushangTrigger = null;
  const yushangVisible = () => !yushangRoot.hidden;
  const yushangClose = (yushangRestore = true) => {
    if (yushangDialog.open) yushangDialog.close();
    yushangDialog.replaceChildren();
    yushangDialog.removeAttribute('data-view');
    if (yushangRestore && yushangTrigger?.isConnected) yushangTrigger.focus();
    yushangTrigger = null;
  };
  yushangDialog.addEventListener('cancel', (yushangEvent) => {
    yushangEvent.preventDefault();
    if (!yushangBusy) yushangClose();
  });
  window.addEventListener('pagehide', () => { yushangEpoch++; yushangLoadId++; yushangClose(false); });
  window.addEventListener('pageshow', (yushangEvent) => { if (yushangEvent.persisted) void yushangLoad(yushangAfter); });

  function yushangSetKeys(yushangHide) {
    const yushangKeysNav = document.querySelector('[data-tab="keys"]');
    if (yushangKeysNav) yushangKeysNav.hidden = yushangHide;
    const yushangManageLink = document.querySelector('[data-panel="system"] a[href="#keys"], [data-panel="system"] a[href="#merchant"]');
    if (yushangManageLink) {
      yushangManageLink.href = yushangHide ? '#merchant' : '#keys';
      yushangManageLink.textContent = yushangHide ? '管理客户' : '管理 API Key';
    }
    const yushangManual = document.querySelector('[data-panel="system"] a[href="/docs"]');
    if (yushangManual) yushangManual.hidden = yushangHide;
    yushangNote.hidden = yushangHide;
    if (yushangHide && location.hash === '#keys') location.replace('#merchant');
  }
  async function yushangRequest(yushangSuffix, yushangBody) {
    const yushangOptions = { cache:'no-store', credentials:'same-origin', redirect:'error', headers:{ Accept:'application/json' } };
    if (yushangBody) {
      yushangOptions.method = 'POST';
      yushangOptions.headers['Content-Type'] = 'application/json';
      yushangOptions.headers['X-Antitone-CSRF'] = yushangState?.csrf ?? '';
      yushangOptions.body = JSON.stringify(yushangBody);
    }
    const yushangResponse = await fetch(yushangEndpoint+yushangSuffix,yushangOptions);
    const yushangValue = await yushangResponse.json();
    if (!yushangResponse.ok) {
      const yushangError = new Error(yushangMessage[yushangValue?.error] || '操作未完成，请刷新后核对结果。');
      yushangError.yushangCode = yushangValue?.error;
      throw yushangError;
    }
    return yushangValue;
  }
  async function yushangLoad(yushangCursor = '') {
    const yushangRequestId = ++yushangLoadId;
    const yushangParams = new URLSearchParams();
    if (yushangCursor) yushangParams.set('after',yushangCursor);
    if (yushangQuery) yushangParams.set('q',yushangQuery);
    if (yushangFilter !== 'all') yushangParams.set('state',yushangFilter);
    yushangLoading = true;
    yushangRefreshButton.disabled = true;
    yushangContent.setAttribute('aria-busy','true');
    try {
      const yushangData = await yushangRequest(yushangParams.size ? `?${yushangParams}` : '');
      if (yushangRequestId !== yushangLoadId) return;
      if (typeof yushangData?.enabled !== 'boolean') throw new Error();
      if (yushangSubspace && !yushangData.enabled) {
        yushangUnavailable('服务商模式已停用。请切回个人模式。');
        return;
      }
      if (yushangState && yushangState.enabled !== yushangData.enabled) yushangClose(false);
      yushangState = yushangData;
      yushangAfter = yushangCursor;
      yushangSetKeys(yushangData.enabled);
      if (yushangVisible()) {
        if (yushangFeedback.dataset.disconnected) { yushangFeedback.textContent=''; delete yushangFeedback.dataset.disconnected; }
        if (yushangData.enabled) yushangRender(); else yushangRenderPersonal();
      }
    } catch (yushangError) {
      if (yushangRequestId === yushangLoadId && yushangVisible()) {
        const yushangDisabled = ['merchant_disabled','workspace_disabled'].includes(yushangError.yushangCode);
        yushangUnavailable(yushangSubspace
          ? `${yushangDisabled ? '服务商模式已停用。' : '服务商工作区未连接。'}可以切回个人模式。`
          : '服务商管理未连接，请刷新重试。');
      }
    } finally {
      if (yushangRequestId === yushangLoadId) {
        yushangLoading = false;
        yushangRefreshButton.disabled = yushangBusy;
        yushangContent.removeAttribute('aria-busy');
      }
    }
  }
  function yushangUnavailable(yushangText) {
    yushangState = null;
    yushangTitle.textContent = '服务商管理';
    if (yushangDialog.dataset.view !== 'key') yushangClose(false);
    yushangContent.replaceChildren();
    yushangFeedback.dataset.disconnected = '1';
    yushangFeedback.textContent = yushangText;
  }
  function yushangModal(yushangView, yushangLabel, ...yushangChildren) {
    const yushangHeading = yushangNode('h2',yushangLabel);
    yushangHeading.id = 'yushang-merchant-dialog-title';
    yushangHeading.tabIndex = -1;
    if (!yushangDialog.open) yushangTrigger = document.activeElement;
    yushangDialog.dataset.view = yushangView;
    yushangDialog.replaceChildren(yushangHeading,...yushangChildren);
    if (!yushangDialog.open) yushangDialog.showModal();
    yushangHeading.focus();
  }
  function yushangOps(...yushangChildren) {
    const yushangActions = yushangNode('div',null,'yushang-merchant-ops');
    yushangActions.append(...yushangChildren);
    return yushangActions;
  }
  function yushangTable(yushangLabels,yushangRows,yushangEmpty) {
    if (!yushangRows.length) return yushangNode('p',yushangEmpty,'yushang-empty');
    const yushangWrap = yushangNode('div',null,'yushang-merchant-scroll');
    const yushangTableEl = yushangNode('table');
    yushangTableEl.setAttribute('role','table');
    const yushangHeadGroup = yushangTableEl.createTHead();
    yushangHeadGroup.setAttribute('role','rowgroup');
    const yushangHead = yushangHeadGroup.insertRow();
    yushangHead.setAttribute('role','row');
    for (const yushangLabel of yushangLabels) {
      const yushangCell = yushangNode('th',yushangLabel);
      yushangCell.setAttribute('role','columnheader');
      yushangCell.scope = 'col';
      yushangHead.append(yushangCell);
    }
    const yushangBody = yushangTableEl.createTBody();
    yushangBody.setAttribute('role','rowgroup');
    for (const yushangRow of yushangRows) {
      const yushangEl = yushangBody.insertRow();
      yushangEl.setAttribute('role','row');
      for (const [yushangIndex,yushangValue] of yushangRow.entries()) {
        const yushangCell = yushangEl.insertCell();
        yushangCell.setAttribute('role','cell');
        const yushangCaption = yushangNode('span',yushangLabels[yushangIndex],'yushang-merchant-cell-caption');
        yushangCaption.setAttribute('aria-hidden','true');
        const yushangCellValue = yushangNode('div',null,'yushang-merchant-cell-value');
        if (yushangValue instanceof Node) yushangCellValue.append(yushangValue);
        else yushangCellValue.textContent = yushangValue ?? '—';
        yushangCell.append(yushangCaption,yushangCellValue);
      }
    }
    yushangWrap.append(yushangTableEl);
    return yushangWrap;
  }
  async function yushangSwitch(yushangAction) {
    if (yushangBusy || !yushangVisible() || yushangSubspace || yushangState?.enabled !== false) return;
    yushangBusy = true;
    const yushangVisit = yushangEpoch;
    yushangRefreshButton.disabled = true;
    for (const yushangControl of yushangContent.querySelectorAll('button')) yushangControl.disabled = true;
    yushangFeedback.textContent = yushangAction === 'enter' ? '正在打开服务商视图…' : '正在停用客户服务…';
    yushangClose(false);
    let yushangLeaving = false;
    try {
      const yushangReply = await yushangRequest('/workspace',{action:yushangAction,confirm:true});
      if (!yushangVisible() || yushangVisit !== yushangEpoch) return;
      if (yushangAction === 'enter' && yushangReply.running === true) {
        location.assign('/admin/merchant#merchant');
        yushangLeaving = true;
        return;
      }
      if (yushangAction !== 'disable' || yushangReply.running !== false) throw new Error('请刷新后核对运行状态。');
      yushangFeedback.textContent = '客户服务已停用，客户和套餐已保留。个人采集不变。';
    } catch (yushangError) {
      yushangFeedback.textContent = yushangError.message || '未能确认结果，请刷新重试。';
    } finally {
      yushangBusy = false;
      yushangRefreshButton.disabled = false;
      if (!yushangLeaving && yushangVisible() && yushangVisit === yushangEpoch) void yushangLoad();
    }
  }
  function yushangConfirmMode(yushangAction) {
    if (yushangBusy || yushangState?.enabled !== false) return;
    const yushangStart = yushangAction === 'enter';
    const yushangCancel = yushangButton('取消',() => yushangClose());
    const yushangAccept = yushangButton(yushangStart ? '启用并切换' : '确认停用',() => void yushangSwitch(yushangAction),yushangStart ? 'yushang-primary' : 'yushang-danger');
    yushangAccept.id = 'yushang-merchant-mode-confirm';
    yushangModal(yushangAction,yushangStart ? '启用客户服务？' : '停用客户服务？',
      yushangNode('p',yushangStart ? '两个视图共用一套来源。全新实例的内置来源默认允许提供给已授权客户，包括近 30 天的新闻。请先在「信息源」和「国内源」核对分发权限；启用服务不会自动创建客户。' : '只关闭客户业务入口，客户和套餐会保留。请等待客户会话和请求结束，无需暂停采集；个人采集不受影响。'),
      yushangOps(yushangCancel,yushangAccept));
    yushangCancel.focus();
  }
  function yushangRenderPersonal() {
    yushangTitle.textContent = '服务商管理';
    const yushangWorkspace = yushangState.workspace;
    const yushangReady = yushangWorkspace?.running === true;
    const yushangSection = yushangNode('section',null,'yushang-merchant-entry');
    yushangSection.append(yushangNode('h2',yushangReady ? '客户服务正在运行' : '客户服务未启用'),
      yushangNode('p',yushangReady ? '切换视图不会中断采集或客户服务。' : '在服务商视图管理客户、套餐和期限，沿用现有采集。'));
    if (yushangWorkspace) {
      if (yushangWorkspace.problem && !yushangFeedback.textContent) yushangSection.append(yushangNode('p',yushangMessage[yushangWorkspace.problem] || '服务商工作区未连接，请重试。','yushang-alert'));
      const yushangEnter = yushangButton('切换到服务商模式',() => yushangReady ? void yushangSwitch('enter') : yushangConfirmMode('enter'),'yushang-primary');
      yushangEnter.id = 'yushang-merchant-enter';
      const yushangActions = yushangOps(yushangEnter);
      if (yushangReady || yushangWorkspace.problem) {
        const yushangDisable = yushangButton('停用服务商模式',() => yushangConfirmMode('disable'));
        yushangDisable.id = 'yushang-merchant-disable';
        yushangActions.append(yushangDisable);
      }
      yushangSection.append(yushangActions);
    } else yushangSection.append(yushangNode('p','请使用独立采集端启动后再切换。'));
    const yushangContact = yushangNode('a','联系项目方申请市场入驻');
    yushangContact.href = 'mailto:xiazhi888@hotmail.com?subject=Antitone%20服务商入驻';
    const yushangMarket = yushangNode('p',null,'yushang-caption');
    yushangMarket.append('向外部用户提供本软件的功能，须先取得书面授权。目录展示另行审核。 ', yushangContact);
    yushangSection.append(yushangMarket);
    yushangContent.replaceChildren(yushangSection);
  }
  function yushangGetPlan(yushangPlanId) {
    return yushangState?.plans.find(yushangPlan => yushangPlan.plan_id === yushangPlanId);
  }
  function yushangCanRenew(yushangRow) {
    return yushangRow.status !== 'revoked' && Number.isFinite(yushangRow.expires_at);
  }
  function yushangExpiry(yushangRow) {
    const yushangWrap = yushangNode('div',null,'yushang-merchant-cell-stack');
    if (yushangRow.expires_at == null) {
      yushangWrap.append(yushangNode('span','长期有效'));
      return yushangWrap;
    }
    yushangWrap.append(yushangNode('span',yushangTime(yushangRow.expires_at),'yushang-merchant-date'));
    const yushangRemaining = yushangRow.expires_at - yushangState.now;
    if (yushangRow.status === 'active' && yushangRemaining > 0 && yushangRemaining <= 7 * YUSHANG_DAY) {
      const yushangSoon = yushangNode('span',yushangRemaining < YUSHANG_DAY ? '不足 1 天' : `${Math.ceil(yushangRemaining / YUSHANG_DAY)} 天内到期`,'yushang-badge');
      yushangSoon.dataset.tone = 'attention';
      yushangWrap.append(yushangSoon);
    }
    return yushangWrap;
  }
  function yushangStatus(yushangStatusValue) {
    const yushangBadge = yushangNode('span',yushangStates[yushangStatusValue] || '—','yushang-badge');
    if (yushangStatusValue === 'expired') yushangBadge.dataset.tone = 'attention';
    return yushangBadge;
  }
  function yushangRowButton(yushangLabel,yushangAction,yushangRow,yushangTone) {
    const yushangEl = yushangButton(yushangLabel,yushangAction,yushangTone);
    yushangEl.setAttribute('aria-label',`${yushangLabel} · ${yushangRow.customer_ref}`);
    yushangEl.setAttribute('aria-haspopup','dialog');
    return yushangEl;
  }
  function yushangRender() {
    yushangTitle.textContent = '客户运营';
    const yushangFocused = document.activeElement;
    const yushangFocusID = yushangContent.contains(yushangFocused) ? yushangFocused.id : '';
    const yushangDraft = yushangContent.querySelector('#yushang-merchant-q')?.value ?? yushangQuery;
    const yushangCustomers = yushangNode('section',null,'yushang-panel yushang-merchant-customers');
    yushangCustomers.setAttribute('aria-label','客户列表');
    const yushangSummary = yushangNode('div',null,'yushang-merchant-summary');
    yushangSummary.id = 'yushang-merchant-summary';
    for (const [yushangKey,yushangLabel] of [['all','客户总数'],['active','有效'],['expiring','即将到期'],['expired','已到期'],['online','在线客户']]) {
      const yushangMetric = yushangButton('',() => {
        yushangFilterInput.value = yushangKey;
        yushangApplySearch();
      });
      const yushangStat = yushangKey === 'all' ? 'total' : yushangKey;
      yushangMetric.dataset.stat = yushangStat;
      yushangMetric.id = `yushang-merchant-stat-${yushangStat}`;
      yushangMetric.setAttribute('aria-pressed',String(yushangKey === yushangFilter));
      yushangMetric.append(yushangNode('span',yushangKey === 'expiring' ? '7 天内到期' : yushangLabel),yushangNode('strong',yushangNumber(yushangState.summary?.[yushangStat])));
      if (yushangKey === 'expiring') yushangMetric.title = '有效且未来 7 天内到期';
      yushangSummary.append(yushangMetric);
    }
    const yushangToolbar = yushangNode('form',null,'yushang-merchant-toolbar');
    yushangToolbar.id = 'yushang-merchant-search';
    yushangToolbar.setAttribute('role','search');
    const yushangSearch = yushangField(yushangToolbar,'客户编号','search',yushangDraft,false);
    yushangSearch.id = 'yushang-merchant-q';
    yushangSearch.name = 'q';
    yushangSearch.maxLength = 80;
    yushangSearch.placeholder = '搜索客户编号';
    yushangSearch.parentElement.firstElementChild.classList.add('yushang-sr');
    const yushangFilterInput = yushangField(yushangToolbar,'客户状态','select');
    yushangFilterInput.id = 'yushang-merchant-state';
    yushangFilterInput.name = 'state';
    yushangFilterInput.parentElement.firstElementChild.classList.add('yushang-sr');
    for (const [yushangKey,yushangLabel] of Object.entries(yushangStates)) yushangOption(yushangFilterInput,yushangKey,yushangLabel);
    yushangFilterInput.value = yushangFilter;
    const yushangFind = yushangSubmitButton('搜索','');
    yushangFind.id = 'yushang-merchant-find';
    yushangToolbar.append(yushangFind);
    const yushangApplySearch = () => {
      yushangQuery = yushangSearch.value.trim();
      yushangFilter = yushangFilterInput.value;
      yushangFeedback.textContent = '';
      void yushangLoad();
    };
    yushangFilterInput.addEventListener('change',yushangApplySearch);
    yushangToolbar.addEventListener('submit', (yushangEvent) => {
      yushangEvent.preventDefault();
      yushangApplySearch();
    });
    if (yushangQuery || yushangFilter !== 'all') {
      const yushangClear = yushangButton('清除筛选',() => {
        yushangSearch.value = yushangQuery = '';
        yushangFilterInput.value = yushangFilter = 'all';
        yushangSearch.focus();
        void yushangLoad();
      });
      yushangToolbar.append(yushangClear);
    }
    const yushangCreate = yushangButton('开通客户',() => yushangOpenForm('open'),'yushang-primary');
    yushangCreate.id = 'yushang-merchant-open';
    yushangCreate.setAttribute('aria-haspopup','dialog');
    const yushangTools = yushangNode('div',null,'yushang-merchant-tools');
    const yushangMore = yushangNode('details',null,'yushang-merchant-tools-menu');
    const yushangMoreTitle = yushangNode('summary','更多','yushang-button yushang-quiet');
    const yushangMoreActions = yushangNode('div');
    for (const [yushangKey,yushangLabel,yushangAction] of [
      ['audit','操作审计',yushangShowAudit], ['connection','接入详情',yushangShowConnection]
    ]) {
      const yushangItem = yushangButton(yushangLabel,() => { yushangAction(); yushangMore.open = false; yushangTrigger = yushangMoreTitle; });
      yushangItem.dataset.view = yushangKey;
      yushangItem.setAttribute('aria-haspopup','dialog');
      yushangMoreActions.append(yushangItem);
    }
    yushangMore.append(yushangMoreTitle,yushangMoreActions);
    const yushangPlans = yushangButton('套餐管理',yushangShowPlans);
    yushangPlans.setAttribute('aria-haspopup','dialog');
    yushangPlans.dataset.view = 'plans';
    yushangTools.append(yushangToolbar,yushangOps(yushangMore,yushangPlans,yushangCreate));
    const yushangRows = yushangState.customers.map(yushangRow => {
      const yushangPlan = yushangGetPlan(yushangRow.plan_id);
      const yushangIdentity = yushangRowButton(yushangRow.customer_ref,() => yushangShowCustomer(yushangRow),yushangRow,'yushang-merchant-customer-link');
      yushangIdentity.dataset.customerRef = yushangRow.customer_ref;
      yushangIdentity.title = '查看客户详情';
      yushangIdentity.setAttribute('aria-label',`客户详情 · ${yushangRow.customer_ref}`);
      const yushangPackage = yushangNode('div',null,'yushang-merchant-cell-stack');
      yushangPackage.append(yushangNode('span',yushangPlan?.name || yushangRow.plan_id),yushangStatus(yushangRow.status));
      const yushangRenew = yushangCanRenew(yushangRow) ? yushangRowButton('续期',() => yushangOpenForm('extend',yushangRow),yushangRow,'yushang-quiet yushang-merchant-renew') : '—';
      if (yushangRenew instanceof Node) yushangRenew.dataset.renew = yushangRow.customer_ref;
      return [yushangIdentity,yushangPackage,yushangExpiry(yushangRow),
        yushangNode('span',yushangUsage(yushangRow.online,yushangSeats(yushangPlan?.seats)),'yushang-mono'),
        yushangNode('span',yushangUsage(yushangRow.limits?.used,yushangNumber(yushangPlan?.rpm)),'yushang-mono'),yushangRenew];
    });
    const yushangFiltered = yushangQuery || yushangFilter !== 'all';
    const yushangList = yushangTable(['客户编号','套餐 / 状态','到期 · 北京时间','在线 / 席位','当分钟 / 额度','操作'],yushangRows,
      yushangFiltered ? '没有符合条件的客户。' : '还没有客户。开通第一位客户即可发放接入密钥。');
    yushangList.id = 'yushang-merchant-customers';
    yushangList.classList.add('yushang-merchant-customer-list');
    const yushangPage = yushangNode('div',null,'yushang-merchant-page');
    const yushangMatched = yushangNode('span',`匹配 ${yushangNumber(yushangState.summary?.matched)} 位客户`,'yushang-caption');
    yushangMatched.id = 'yushang-merchant-matched';
    yushangMatched.setAttribute('role','status');
    const yushangPageActions = yushangOps();
    if (yushangAfter) yushangPageActions.append(yushangButton('返回首页',() => void yushangLoad()));
    if (yushangState.next_cursor) {
      const yushangNext = yushangButton('下一页',() => void yushangLoad(yushangState.next_cursor));
      yushangNext.id = 'yushang-merchant-next';
      yushangPageActions.append(yushangNext);
    }
    yushangPage.append(yushangMatched,yushangPageActions);
    yushangCustomers.append(yushangSummary,yushangTools,yushangList,yushangPage);
    const yushangSharedCount = yushangState.shared_count;
    if (yushangState.shared_collection === true && Number.isSafeInteger(yushangSharedCount) && yushangSharedCount >= 0) {
      const yushangSourceNote = yushangNode('div',null,'yushang-merchant-sharing');
      yushangSourceNote.id = 'yushang-merchant-shared-sources';
      yushangSourceNote.dataset.empty = String(yushangSharedCount === 0);
      const yushangSourceLink = yushangNode('a','管理可提供来源');
      yushangSourceLink.href = '#sources';
      yushangSourceNote.append(yushangNode('span',yushangSharedCount ? `已允许向授权客户提供 ${yushangNumber(yushangSharedCount)} 个来源` : '未选择可提供来源，客户不会收到新闻。'),yushangSourceLink);
      yushangContent.replaceChildren(yushangSourceNote,yushangCustomers);
    } else yushangContent.replaceChildren(yushangCustomers);
    if (yushangFocusID && !yushangDialog.open) document.getElementById(yushangFocusID)?.focus({preventScroll:true});
  }
  function yushangFacts(yushangPairs) {
    const yushangList = yushangNode('dl',null,'yushang-data-list yushang-merchant-facts');
    for (const [yushangLabel,yushangValue] of yushangPairs) {
      const yushangPair = yushangNode('div',null,'yushang-data-line');
      const yushangDetail = yushangNode('dd');
      if (yushangValue instanceof Node) yushangDetail.append(yushangValue);
      else yushangDetail.textContent = yushangValue ?? '—';
      yushangPair.append(yushangNode('dt',yushangLabel),yushangDetail);
      yushangList.append(yushangPair);
    }
    return yushangList;
  }
  function yushangShowCustomer(yushangRow) {
    if (yushangBusy || yushangLoading || !yushangState?.enabled) return;
    const yushangPlan = yushangGetPlan(yushangRow.plan_id);
    const yushangLimits = yushangRow.limits;
    const yushangDetails = yushangFacts([
      ['客户状态',yushangStatus(yushangRow.status)], ['套餐',yushangPlan?.name || yushangRow.plan_id], ['到期 · 北京时间',yushangExpiry(yushangRow)],
      ['在线 / 席位',yushangUsage(yushangRow.online,yushangSeats(yushangPlan?.seats))], ['当分钟 / 额度',yushangUsage(yushangLimits?.used,yushangNumber(yushangPlan?.rpm))],
      ['累计受理',yushangNumber(yushangLimits?.accepted)], ['累计频率限流',yushangNumber(yushangLimits?.rate_limited)], ['累计并发限流',yushangNumber(yushangLimits?.parallel_limited)]
    ]);
    const yushangSessions = yushangNode('section',null,'yushang-merchant-detail-section');
    yushangSessions.append(yushangNode('h3','在线会话'),yushangTable(['会话标识','开始时间','租约到期 · 北京时间'],(yushangRow.session_details || []).map(yushangSession => [
      yushangSession.session_id?.slice(0,8),yushangTime(yushangSession.opened_at),yushangTime(yushangSession.lease_until)
    ]),'暂无在线会话。'));
    const yushangActions = yushangOps(yushangButton('关闭',() => yushangClose()));
    const yushangMore = yushangNode('details',null,'yushang-merchant-detail-more');
    if (yushangRow.status !== 'revoked') {
      const yushangMenu = yushangOps();
      for (const yushangAction of ['set_plan','reset','end_sessions',yushangRow.status === 'paused' ? 'resume' : 'pause','revoke']) {
        const yushangItem = yushangButton(yushangNames[yushangAction],() => yushangOpenForm(yushangAction,yushangRow),yushangAction === 'revoke' ? 'yushang-danger' : 'yushang-quiet');
        yushangItem.dataset.action = yushangAction;
        yushangMenu.append(yushangItem);
      }
      yushangMore.append(yushangNode('summary','更多操作'),yushangMenu);
      if (yushangCanRenew(yushangRow)) {
        const yushangRenew = yushangButton('续期',() => yushangOpenForm('extend',yushangRow),'yushang-primary');
        yushangRenew.dataset.action = 'extend';
        yushangActions.append(yushangRenew);
      }
    }
    yushangModal('customer',yushangRow.customer_ref,yushangDetails,yushangSessions,yushangMore,yushangActions);
    yushangMore.hidden = !yushangMore.childElementCount;
  }
  function yushangShowPlans() {
    if (yushangBusy || yushangLoading || !yushangState?.enabled) return;
    const yushangList = yushangNode('div',null,'yushang-merchant-plan-list');
    for (const yushangPlan of yushangState.plans) {
      const yushangItem = yushangNode('section',null,'yushang-merchant-plan-card');
      const yushangHeading = yushangNode('div',null,'yushang-merchant-plan-heading');
      const yushangName = yushangNode('h3',yushangPlan.name);
      yushangName.append(yushangNode('small',yushangPlan.plan_id,'yushang-caption'));
      const yushangEdit = yushangButton('编辑',() => yushangOpenForm('save_plan',null,yushangPlan));
      yushangEdit.dataset.plan = yushangPlan.plan_id;
      yushangHeading.append(yushangName,yushangEdit);
      yushangItem.append(yushangHeading,yushangPlanFacts(yushangPlan));
      yushangList.append(yushangItem);
    }
    if (!yushangList.childElementCount) yushangList.append(yushangNode('p','暂无套餐。','yushang-empty'));
    const yushangAdd = yushangButton('新增套餐',() => yushangOpenForm('save_plan'),'yushang-primary');
    yushangAdd.id = 'yushang-merchant-add-plan';
    yushangModal('plans','套餐管理',yushangList,yushangOps(yushangButton('关闭',() => yushangClose()),yushangAdd));
  }
  function yushangShowAudit() {
    if (yushangBusy || yushangLoading || !yushangState?.enabled) return;
    yushangModal('audit','操作审计 · 最近 100 条',yushangTable(['北京时间','入口','操作','客户或套餐','事件编号'],yushangState.audit.map(yushangEvent => [
      yushangTime(yushangEvent.at),{ local:'本机后台', automation:'私有接口', customer:'客户会话' }[yushangEvent.actor],
      yushangNames[yushangEvent.action] || yushangEvent.action,yushangEvent.customer_id || yushangEvent.plan_id,yushangEvent.event_id
    ]),'暂无授权变更或接管记录。'),yushangOps(yushangButton('关闭',() => yushangClose())));
  }
  function yushangShowConnection() {
    if (yushangBusy || yushangLoading || !yushangState?.enabled) return;
    const yushangPort = yushangState.gateway_port;
    const yushangGateway = Number.isInteger(yushangPort) && yushangPort > 0 && yushangPort <= 65535 ? `http://127.0.0.1:${yushangPort}` : '—';
    yushangModal('connection','接入详情',yushangFacts([
      ['本机业务地址',yushangNode('code',yushangGateway)], ['自动授权',yushangState.automation ? '已配置' : '未配置'],
      ...(yushangState.manage_port ? [['私有授权端口',yushangNumber(yushangState.manage_port)]] : [])
    ]),yushangNode('p','本机地址用于业务接入，不是管理入口。部署公网代理时只转发业务，不转发管理或授权接口。','yushang-caption'),
    yushangOps(yushangButton('关闭',() => yushangClose())));
  }
  function yushangField(yushangForm,yushangLabel,yushangType,yushangValue='',yushangRequired=true) {
    const yushangWrap = yushangNode('label',null,'yushang-field');
    yushangWrap.append(yushangNode('span',yushangLabel));
    const yushangInput = yushangNode(yushangType === 'select' ? 'select' : 'input');
    if (yushangType !== 'select') yushangInput.type = yushangType;
    if (yushangType === 'checkbox') {
      yushangWrap.classList.add('yushang-check');
      yushangInput.checked = Boolean(yushangValue);
      yushangWrap.prepend(yushangInput);
    } else {
      if (yushangType !== 'select') yushangInput.value = yushangValue;
      yushangInput.required = yushangRequired;
      yushangWrap.append(yushangInput);
    }
    yushangInput.autocomplete = 'off';
    yushangForm.append(yushangWrap);
    return yushangInput;
  }
  function yushangOption(yushangSelect,yushangValue,yushangLabel) {
    const yushangEl = yushangNode('option',yushangLabel);
    yushangEl.value = yushangValue;
    yushangSelect.append(yushangEl);
  }
  function yushangPlanFacts(yushangPlan) {
    if (!yushangPlan) return yushangNode('p','选择套餐后显示对应权益。','yushang-caption');
    const yushangList = yushangNode('ul',null,'yushang-merchant-plan-facts');
    for (const [yushangLabel,yushangValue] of [
      ['在线席位',yushangSeats(yushangPlan.seats)],['每分钟请求',yushangNumber(yushangPlan.rpm)],['并行请求',yushangNumber(yushangPlan.parallel)],
      ['预警权限',yushangPlan.signals_write ? '可写入' : '只读'],['手动接管',yushangPlan.takeover ? '允许' : '不允许']
    ]) {
      const yushangFact = yushangNode('li');
      yushangFact.append(yushangNode('span',yushangLabel),yushangNode('strong',yushangValue));
      yushangList.append(yushangFact);
    }
    return yushangList;
  }
  function yushangTermFields(yushangForm,yushangAction,yushangCustomer) {
    const yushangTerm = yushangField(yushangForm,yushangAction === 'open' ? '有效期' : '续期天数','select');
    yushangTerm.name = 'term';
    yushangTerm.id = 'yushang-merchant-term';
    for (const [yushangValue,yushangLabel] of [['7','7 日'],['30','30 日'],['90','90 日'],['custom','自定义天数'],['long','长期有效']]) yushangOption(yushangTerm,yushangValue,yushangLabel);
    yushangTerm.value = '30';
    const yushangDays = yushangField(yushangForm,'自定义天数','number','',false);
    yushangDays.id = 'yushang-merchant-days';
    yushangDays.min = 1;
    yushangDays.max = 36500;
    yushangDays.step = 1;
    const yushangLong = yushangField(yushangForm,'确认设为长期有效','checkbox');
    yushangLong.id = 'yushang-merchant-long-confirm';
    const yushangHint = yushangNode('p',null,'yushang-caption');
    yushangHint.id = 'yushang-merchant-term-hint';
    yushangHint.setAttribute('role','status');
    yushangTerm.setAttribute('aria-describedby',yushangHint.id);
    yushangForm.append(yushangHint);
    const yushangUpdate = () => {
      const yushangCustom = yushangTerm.value === 'custom';
      const yushangPermanent = yushangTerm.value === 'long';
      yushangDays.parentElement.hidden = !yushangCustom;
      yushangDays.disabled = !yushangCustom;
      yushangDays.required = yushangCustom;
      yushangLong.parentElement.hidden = !yushangPermanent;
      yushangLong.disabled = !yushangPermanent;
      yushangLong.required = yushangPermanent;
      yushangLong.checked = false;
      const yushangPaused = yushangCustomer?.status === 'paused' ? '暂停状态不变。' : '';
      yushangHint.textContent = yushangPermanent ? `长期有效，没有到期日。${yushangAction === 'extend' ? `原密钥${yushangPaused ? '和暂停状态' : ''}不变。` : ''}`
        : yushangAction === 'extend' ? `每 24 小时计 1 天。从现有到期日与服务器当前时间中较晚者起算。原密钥不变。${yushangPaused}`
          : '从开通时刻起按天计算，每 24 小时计 1 天，不按日历月。';
    };
    yushangTerm.addEventListener('change',yushangUpdate);
    yushangUpdate();
    return () => {
      if (yushangTerm.value === 'long' && yushangLong.checked) return { expires_at:null };
      const yushangDuration = yushangTerm.value === 'custom' ? yushangDays.valueAsNumber : Number(yushangTerm.value);
      if (Number.isSafeInteger(yushangDuration) && yushangDuration > 0) return { duration_days:yushangDuration };
      return null;
    };
  }
  function yushangOpenForm(yushangAction,yushangCustomer=null,yushangPlan=null) {
    if (yushangBusy || yushangLoading || !yushangVisible() || !yushangState?.enabled) return;
    const yushangForm = yushangNode('form',null,'yushang-merchant-form');
    yushangForm.id = 'yushang-merchant-form';
    yushangForm.dataset.action = yushangAction;
    const yushangPrevious = yushangDialog.dataset.view;
    const yushangCancel = () => {
      if (yushangBusy) return;
      if (yushangPrevious === 'customer') yushangShowCustomer(yushangCustomer);
      else if (yushangPrevious === 'plans') yushangShowPlans();
      else yushangClose();
    };
    const yushangInputs = {};
    const yushangDescriptions = { revoke:'立即作废密钥和在线会话；不可恢复。', reset:'旧密钥和在线会话立即失效，新密钥只显示一次。',
      end_sessions:'立即结束在线会话；客户仍可用原密钥重新连接。', pause:'停止客户的数据服务和在线会话。',
      resume:'恢复后可用原密钥连接，已到期客户仍需续期。', set_plan:'更换套餐会结束当前会话，客户可用原密钥重新连接。',
      save_plan:'修改会影响该套餐的所有客户，收紧席位将结束他们的当前会话。' };
    if (yushangDescriptions[yushangAction] && (yushangAction !== 'save_plan' || yushangPlan)) yushangForm.append(yushangNode('p',yushangDescriptions[yushangAction],'yushang-caption'));
    if (yushangAction === 'open') {
      yushangInputs.customer_ref = yushangField(yushangForm,'客户编号','text');
      yushangInputs.customer_ref.maxLength = 80;
      yushangInputs.customer_ref.placeholder = '例如：order-1001';
      yushangInputs.customer_ref.setAttribute('aria-description','不要填写手机号、邮箱或密钥。');
    }
    if (yushangAction === 'open' || yushangAction === 'set_plan') {
      const yushangSelect = yushangInputs.plan_id = yushangField(yushangForm,'选择套餐','select');
      for (const yushangItem of yushangState.plans) yushangOption(yushangSelect,yushangItem.plan_id,`${yushangItem.name} · ${yushangItem.plan_id}`);
      const yushangDefault = yushangCustomer?.plan_id || 'default';
      if (yushangGetPlan(yushangDefault)) yushangSelect.value = yushangDefault;
      const yushangEntitlements = yushangNode('div',null,'yushang-merchant-entitlements');
      yushangEntitlements.id = 'yushang-merchant-entitlements';
      const yushangUpdate = () => yushangEntitlements.replaceChildren(yushangPlanFacts(yushangGetPlan(yushangSelect.value)));
      yushangSelect.addEventListener('change',yushangUpdate);
      yushangForm.append(yushangEntitlements);
      yushangUpdate();
    }
    if (yushangAction === 'extend') yushangForm.append(yushangFacts([['现有到期 · 北京时间',yushangTime(yushangCustomer.expires_at)]]));
    const yushangReadTerm = (yushangAction === 'open' || yushangAction === 'extend') ? yushangTermFields(yushangForm,yushangAction,yushangCustomer) : null;
    if (yushangAction === 'save_plan') {
      yushangInputs.plan_id = yushangField(yushangForm,'套餐编号','text',yushangPlan?.plan_id);
      yushangInputs.plan_id.maxLength = 80;
      yushangInputs.plan_id.readOnly = !!yushangPlan;
      yushangInputs.name = yushangField(yushangForm,'套餐名','text',yushangPlan?.name);
      yushangInputs.name.maxLength = 60;
      for (const [yushangName,yushangLabel,yushangMinimum,yushangMaximum,yushangDefault] of [
        ['seats','在线席位（0 = 不限）',0,32,1],['rpm','每分钟请求数',1,3600,120],['parallel','并行请求数',1,24,6]
      ]) {
        yushangInputs[yushangName] = yushangField(yushangForm,yushangLabel,'number',yushangPlan?.[yushangName] ?? yushangDefault);
        yushangInputs[yushangName].min = yushangMinimum;
        yushangInputs[yushangName].max = yushangMaximum;
      }
      yushangInputs.signals_write = yushangField(yushangForm,'允许客户写入自己的预警','checkbox',yushangPlan?.signals_write);
      yushangInputs.takeover = yushangField(yushangForm,'允许手动接管','checkbox',yushangPlan?.takeover ?? true);
    }
    for (const [yushangName,yushangInput] of Object.entries(yushangInputs)) yushangInput.name = yushangName;
    const yushangError = yushangNode('p','', 'yushang-merchant-form-error');
    yushangError.setAttribute('role','alert');
    const yushangSubmit = yushangSubmitButton(yushangAction === 'open' ? '开通并生成密钥' : `确认${yushangNames[yushangAction]}`,yushangAction === 'revoke' ? 'yushang-danger' : 'yushang-primary');
    yushangSubmit.id = 'yushang-merchant-confirm';
    const yushangCancelButton = yushangButton('取消',yushangCancel);
    yushangForm.append(yushangError,yushangOps(yushangCancelButton,yushangSubmit));
    let yushangLastPayload = '';
    let yushangEventId = '';
    yushangForm.addEventListener('submit',async (yushangEvent) => {
      yushangEvent.preventDefault();
      if (yushangBusy || yushangLoading || !yushangState?.enabled) return;
      const yushangBody = { action:yushangAction };
      if (yushangCustomer) yushangBody.customer_ref = yushangCustomer.customer_ref;
      for (const [yushangName,yushangInput] of Object.entries(yushangInputs)) {
        yushangBody[yushangName] = yushangInput.type === 'checkbox' ? yushangInput.checked : yushangInput.type === 'number' ? yushangInput.valueAsNumber : yushangInput.value.trim();
      }
      if (yushangReadTerm) {
        const yushangTerm = yushangReadTerm();
        if (!yushangTerm) { yushangError.textContent = '请选择有效期限或填写正整数天数。'; return; }
        Object.assign(yushangBody,yushangTerm);
      }
      const yushangPayload = JSON.stringify(yushangBody);
      if (yushangPayload !== yushangLastPayload) { yushangEventId = yushangId(); yushangLastPayload = yushangPayload; }
      const yushangVisit = yushangEpoch;
      yushangBusy = true;
      yushangSubmit.disabled = true;
      yushangCancelButton.disabled = true;
      yushangError.textContent = '';
      try {
        const yushangResult = await yushangRequest('',{ ...yushangBody,event_id:yushangEventId });
        if (yushangVisit !== yushangEpoch || !yushangVisible() || !yushangDialog.contains(yushangForm)) return;
        const yushangIssued = yushangAction === 'open' || yushangAction === 'reset';
        if (yushangIssued && yushangResult.api_key) {
          yushangFeedback.textContent = '';
          yushangShowKey(yushangResult);
        } else {
          yushangClose();
          yushangFeedback.textContent = yushangIssued && yushangResult.replayed ? '操作已成功。若未保存密钥，请重置。'
            : yushangAction === 'extend' ? `续期成功 · ${yushangResult.expires_at == null ? '长期有效' : `${yushangTime(yushangResult.expires_at)} 到期`} · 原密钥不变` : '已完成。';
        }
        if (yushangAction === 'open') {
          yushangFilter = 'all';
          yushangQuery = yushangState.summary?.total >= 100 ? yushangBody.customer_ref : '';
          const yushangSearch = document.getElementById('yushang-merchant-q');
          if (yushangSearch) yushangSearch.value = yushangQuery;
        }
        void yushangLoad(yushangAction === 'open' ? '' : yushangAfter);
      } catch (yushangFailure) {
        if (!yushangFailure.yushangCode || yushangFailure.yushangCode === 'workspace_unavailable') {
          // Keep this form and its event ID for an idempotent retry after a lost reply.
          yushangError.textContent = '结果未确认。保持填写内容不变可重试；关闭后请先核对客户状态，避免重复续期。';
        } else if (yushangSubspace && ['workspace_disabled','merchant_disabled'].includes(yushangFailure.yushangCode)) {
          yushangUnavailable('服务商工作区未连接。可以切回个人模式。');
        } else yushangError.textContent = yushangFailure.message || '未能确认结果，可以原参数重试。';
      } finally {
        yushangBusy = false;
        yushangSubmit.disabled = false;
        yushangCancelButton.disabled = false;
      }
    });
    const yushangLabel = yushangAction === 'save_plan' ? (yushangPlan ? '编辑套餐' : '新增套餐') : yushangNames[yushangAction];
    yushangModal(yushangAction,`${yushangLabel}${yushangCustomer ? ` · ${yushangCustomer.customer_ref}` : ''}`,yushangForm);
    if (yushangAction === 'revoke' || yushangAction === 'reset') yushangCancelButton.focus();
  }
  function yushangShowKey(yushangResult) {
    const yushangPlan = yushangGetPlan(yushangResult.plan_id);
    const yushangReceipt = yushangFacts([
      ['客户编号',yushangResult.customer_ref],['套餐',yushangPlan?.name || yushangResult.plan_id],
      ['到期 · 北京时间',yushangResult.expires_at == null ? '长期有效' : yushangTime(yushangResult.expires_at)],
      ['在线席位',yushangSeats(yushangPlan?.seats)]
    ]);
    const yushangFieldWrap = yushangNode('div');
    const yushangValue = yushangField(yushangFieldWrap,'本次签发的完整客户密钥','text',yushangResult.api_key,false);
    const yushangFieldLabel = yushangValue.parentElement;
    yushangValue.id = 'yushang-merchant-issued-key';
    yushangValue.readOnly = true;
    yushangValue.spellcheck = false;
    const yushangFeedbackEl = yushangNode('p','', 'yushang-caption');
    yushangFeedbackEl.setAttribute('role','status');
    const yushangActions = yushangOps(yushangButton('复制密钥',async () => {
      try { await navigator.clipboard.writeText(yushangValue.value); yushangFeedbackEl.textContent = '已复制。'; }
      catch { yushangValue.select(); yushangFeedbackEl.textContent = '已选中，请手动复制。'; }
    },'yushang-primary'),yushangButton('我已保存，关闭',() => yushangClose()));
    yushangModal('key','密钥仅显示一次',yushangReceipt,yushangFieldLabel,yushangNode('p','请通过安全渠道交给对应客户，关闭后不再显示。','yushang-caption'),yushangActions,yushangFeedbackEl);
  }
  new MutationObserver(() => {
    if (yushangVisible()) void yushangLoad(yushangAfter);
    else { yushangEpoch++; yushangClose(false); }
  }).observe(yushangRoot,{ attributes:true,attributeFilter:['hidden'] });
  void yushangLoad();
})();
