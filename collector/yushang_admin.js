(() => {
  'use strict';

  const yushangGet = (yushangId) => document.getElementById(`yushang-${yushangId}`);
  const yushangNav = [...document.querySelectorAll('[data-tab]')];
  const yushangGroups = [...document.querySelectorAll('[data-group]')];
  const yushangSubnav = [...document.querySelectorAll('[data-nav]')];
  const yushangPanels = [...document.querySelectorAll('[data-panel]')];
  const yushangAITabs = new Set(['models', 'prompts', 'tasks', 'ailogs']);
  const yushangKinds = { rss: 'RSS 订阅', channel: '国内直连', pack: '包内来源', file: '本机回放' };
  const yushangStatuses = { pending: '待采集', ok: '正常', error: '失败', disabled: '已停用', busy: '采集中', skipped: '已跳过' };
  const yushangNumbers = new Intl.NumberFormat('zh-CN');
  const yushangPrices = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  const yushangClock = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  });
  const yushangSourceDialog = yushangGet('source-dialog');
  const yushangStoryDialog = yushangGet('story-dialog');
  const yushangSourceDetails = yushangGet('source-detail-dialog');
  const yushangPackDialog = yushangGet('pack-dialog');
  const yushangPackText = yushangGet('pack-text');

  const yushangAuthorEntry = yushangGet('author-entry');
  const yushangAuthorDialog = yushangGet('author-dialog');
  const yushangAuthorStatus = yushangGet('author-status');
  yushangAuthorEntry.addEventListener('click', () => {
    yushangAuthorStatus.textContent = '';
    yushangAuthorEntry.focus();
    yushangAuthorDialog.showModal();
  });
  yushangGet('author-close').addEventListener('click', () => yushangAuthorDialog.close());
  yushangAuthorDialog.querySelectorAll('[data-yushang-author-copy]').forEach((yushangButton) => {
    yushangButton.addEventListener('click', async () => {
      const yushangValue = yushangGet(yushangButton.dataset.yushangAuthorCopy);
      if (!yushangValue || !yushangAuthorDialog.contains(yushangValue)) return;
      try {
        await navigator.clipboard.writeText(yushangValue.textContent);
        if (yushangAuthorDialog.open) yushangAuthorStatus.textContent = '已复制。';
      } catch {
        if (!yushangAuthorDialog.open) return;
        const yushangSelection = window.getSelection();
        if (yushangSelection) {
          const yushangRange = document.createRange();
          yushangRange.selectNodeContents(yushangValue);
          yushangSelection.removeAllRanges();
          yushangSelection.addRange(yushangRange);
          yushangAuthorStatus.textContent = '已选中，请手动复制。';
        } else yushangAuthorStatus.textContent = '复制失败，请手动选择内容并复制。';
      }
    });
  });

  let yushangState = null;
  let yushangStateError = '';
  let yushangStateTask = null;
  let yushangFresh = false;
  let yushangTab = '';
  let yushangActionBusy = false;
  let yushangEditor = null;
  let yushangProbeSequence = 0;
  let yushangProbeBusy = false;
  let yushangPreview = null;
  let yushangPreviewNotice = '';
  let yushangFileSequence = 0;
  let yushangPackFileRaw = null;
  let yushangStorySequence = 0;
  let yushangNoticeTimer = 0;
  let yushangExportBusy = false;

  function yushangEl(yushangTag, yushangClass, yushangText) {
    const yushangNode = document.createElement(yushangTag);
    if (yushangClass) yushangNode.className = yushangClass;
    if (yushangText != null) yushangNode.textContent = yushangText;
    return yushangNode;
  }

  const yushangList = (yushangValue) => Array.isArray(yushangValue) ? yushangValue : [];
  const yushangNum = (yushangValue) => Number.isFinite(yushangValue) ? yushangNumbers.format(yushangValue) : '—';
  const yushangTime = (yushangValue) => typeof yushangValue === 'string' && Number.isFinite(Date.parse(yushangValue)) ? yushangClock.format(new Date(yushangValue)) : '—';
  const yushangEmpty = (yushangMessage) => yushangEl('p', 'yushang-empty', yushangMessage);
  const yushangAlert = (yushangMessage) => yushangEl('p', 'yushang-alert', yushangMessage);
  const yushangMono = (yushangValue) => yushangEl('span', 'yushang-mono', yushangValue);
  const yushangText = (yushangValue) => typeof yushangValue === 'string' && yushangValue.trim() ? yushangValue : '—';
  const yushangPackRaw = () => yushangPackFileRaw ?? yushangPackText.value;

  function yushangIcon(yushangName) {
    const yushangNamespace = 'http://www.w3.org/2000/svg';
    const yushangSvg = document.createElementNS(yushangNamespace, 'svg');
    const yushangUse = document.createElementNS(yushangNamespace, 'use');
    yushangSvg.setAttribute('aria-hidden', 'true');
    yushangUse.setAttribute('href', `#yushang-icon-${yushangName}`);
    yushangSvg.append(yushangUse);
    return yushangSvg;
  }

  function yushangBadge(yushangLabel, yushangTone) {
    const yushangNode = yushangEl('span', 'yushang-badge', yushangLabel);
    if (yushangTone) yushangNode.dataset.tone = yushangTone;
    return yushangNode;
  }

  function yushangStatusBadge(yushangStatus) {
    return yushangBadge(yushangStatuses[yushangStatus] || '未知', yushangStatus === 'error' ? 'error' : yushangStatus === 'busy' ? 'attention' : '');
  }

  function yushangButton(yushangLabel, yushangHandler, yushangClass = '', yushangDisabled = false) {
    const yushangNode = yushangEl('button', `yushang-button ${yushangClass}`.trim(), yushangLabel);
    yushangNode.type = 'button';
    yushangNode.disabled = yushangDisabled;
    yushangNode.addEventListener('click', yushangHandler);
    return yushangNode;
  }

  function yushangNotify(yushangMessage, yushangIsError = false) {
    const yushangRoot = yushangGet('notices');
    yushangRoot.textContent = yushangMessage;
    yushangRoot.dataset.error = String(yushangIsError);
    window.clearTimeout(yushangNoticeTimer);
    yushangNoticeTimer = window.setTimeout(() => { yushangRoot.textContent = ''; }, yushangIsError ? 10000 : 5800);
  }

  function yushangSafeLink(yushangValue) {
    if (typeof yushangValue !== 'string' || !/^https?:\/\//i.test(yushangValue)) return null;
    try {
      const yushangURL = new URL(yushangValue);
      return yushangURL.username || yushangURL.password ? null : yushangURL;
    } catch { return null; }
  }

  function yushangPublicHttps(yushangValue) {
    const yushangURL = yushangSafeLink(yushangValue);
    if (!yushangURL || !yushangValue.startsWith('https://') || yushangURL.port || yushangValue.includes('#')) return false;
    const yushangHost = yushangURL.hostname.replace(/\.$/, '');
    return !yushangValue.includes('?') || (yushangURL.search === '?sc_lang=en' && (yushangHost === 'hkex.com.hk' || yushangHost.endsWith('.hkex.com.hk')));
  }

  const yushangInWorkspace = window.location.pathname === '/admin/merchant';
  async function yushangRequest(yushangPath, yushangBody, yushangSignal) {
    if (typeof yushangPath !== 'string' || !/^\/(?!\/)/.test(yushangPath) || yushangPath.includes('\\')) throw new Error('仅允许请求本机同源接口。');
    const yushangURL = new URL(yushangPath, window.location.origin);
    if (yushangURL.origin !== window.location.origin || !yushangURL.pathname.startsWith('/admin/api/')) throw new Error('仅允许请求本机管理接口。');
    if (yushangInWorkspace) yushangURL.pathname = '/admin/merchant' + yushangURL.pathname.slice('/admin'.length);
    const yushangOptions = { cache: 'no-store', credentials: 'same-origin', redirect: 'error', headers: { Accept: 'application/json' }, signal: yushangSignal };
    if (yushangBody !== undefined) {
      if (!yushangFresh || !yushangState?.csrf) throw new Error('状态未连接。请刷新状态后再试。');
      yushangOptions.method = 'POST';
      yushangOptions.headers['Content-Type'] = 'application/json';
      yushangOptions.headers['X-Antitone-CSRF'] = yushangState.csrf;
      yushangOptions.body = JSON.stringify(yushangBody);
    }
    let yushangResponse;
    try { yushangResponse = await fetch(yushangURL, yushangOptions); }
    catch { throw new Error('未连上本机接口，请检查采集端并重试。'); }
    let yushangPayload;
    try { yushangPayload = await yushangResponse.json(); }
    catch { throw Object.assign(new Error(`本机接口未返回有效 JSON（HTTP ${yushangResponse.status}）。`), { yushangHttpStatus: yushangResponse.status }); }
    if (!yushangResponse.ok && yushangInWorkspace && ['workspace_disabled','workspace_unavailable','port_in_use'].includes(yushangPayload?.error)) throw new Error('服务商工作区未连接，请从「系统 → 服务商管理」切回个人模式。');
    if (!yushangResponse.ok) throw Object.assign(new Error(typeof yushangPayload?.error === 'string' ? yushangPayload.error : `本机接口请求失败（HTTP ${yushangResponse.status}）。`), { yushangHttpStatus: yushangResponse.status });
    return yushangPayload;
  }

  async function yushangRefresh() {
    if (yushangStateTask) return yushangStateTask;
    yushangStateTask = (async () => {
      try {
        const yushangData = await yushangRequest('/admin/api/state');
        if (yushangData?.version !== 1 || typeof yushangData.csrf !== 'string' || !yushangData.csrf || yushangData.revision == null || !Array.isArray(yushangData.sources)) throw new Error('采集端未返回兼容的管理状态。');
        yushangState = yushangData;
        yushangStateError = '';
        yushangFresh = true;
        return true;
      } catch (yushangError) {
        yushangStateError = yushangError.message;
        yushangFresh = false;
        return false;
      } finally {
        yushangStateTask = null;
        yushangRenderState();
      }
    })();
    return yushangStateTask;
  }

  async function yushangAfterAction() {
    if (yushangStateTask) await yushangStateTask;
    return yushangRefresh();
  }

  function yushangPost(yushangAction, yushangFields = {}, yushangRevision = yushangState?.revision) {
    return yushangRequest('/admin/api/action', { action: yushangAction, revision: yushangRevision, ...yushangFields });
  }

  async function yushangMutate(yushangAction, yushangFields, yushangMessage, yushangOptions = {}) {
    if (yushangActionBusy) return;
    yushangActionBusy = true;
    if (yushangOptions.button) yushangOptions.button.disabled = true;
    yushangRenderControls();
    try {
      const yushangResult = await yushangPost(yushangAction, yushangFields, yushangOptions.revision);
      if (yushangOptions.done) yushangOptions.done(yushangResult);
      if (yushangMessage) yushangNotify(yushangMessage);
    } catch (yushangError) {
      if (yushangOptions.fail) yushangOptions.fail(yushangError.message);
      yushangNotify(yushangError.message, true);
    } finally {
      await yushangAfterAction();
      yushangActionBusy = false;
      yushangRenderControls();
      yushangRenderPack();
    }
  }

  function yushangTable(yushangCaption, yushangHeaders, yushangRows) {
    const yushangWrap = yushangEl('div', 'yushang-table-wrap');
    yushangWrap.tabIndex = 0;
    yushangWrap.setAttribute('role', 'region');
    yushangWrap.setAttribute('aria-label', yushangCaption);
    const yushangTableNode = yushangEl('table', 'yushang-table');
    const yushangHead = yushangTableNode.createTHead().insertRow();
    yushangHeaders.forEach((yushangLabel) => {
      const yushangTh = yushangEl('th', '', yushangLabel);
      yushangTh.scope = 'col';
      yushangHead.append(yushangTh);
    });
    const yushangBody = yushangTableNode.createTBody();
    yushangRows.forEach((yushangRow) => {
      const yushangTr = yushangBody.insertRow();
      yushangRow.forEach((yushangContent) => { yushangTr.insertCell().append(yushangContent); });
    });
    yushangWrap.append(yushangTableNode);
    return yushangWrap;
  }

  function yushangDataList(yushangPairs) {
    const yushangRoot = yushangEl('dl', 'yushang-data-list');
    yushangPairs.forEach(([yushangName, yushangValue]) => {
      const yushangLine = yushangEl('div', 'yushang-data-line');
      const yushangDetail = yushangEl('dd');
      yushangDetail.append(yushangValue);
      yushangLine.append(yushangEl('dt', '', yushangName), yushangDetail);
      yushangRoot.append(yushangLine);
    });
    return yushangRoot;
  }

  function yushangRenderControls() {
    const yushangDisabled = !yushangFresh || yushangActionBusy;
    document.querySelectorAll('.yushang-state-action').forEach((yushangControl) => { yushangControl.disabled = yushangDisabled; });
    yushangGet('export-pack').disabled = yushangDisabled || yushangExportBusy;
    const yushangPause = yushangGet('pause');
    yushangPause.disabled = yushangDisabled;
    yushangPause.textContent = yushangState?.paused ? '恢复采集' : '暂停采集';
    yushangPause.title = yushangSharedCollection() ? '同时影响个人与服务商视图' : '';
    yushangGet('save-source').disabled = yushangDisabled;
    yushangGet('probe-run').disabled = yushangDisabled || yushangProbeBusy;
    document.querySelectorAll('[data-source-action], [data-queue-action]').forEach((yushangControl) => {
      yushangControl.disabled = yushangDisabled || yushangControl.dataset.blocked === 'true' || yushangControl.dataset.queued === 'true';
    });
    yushangRenderManageControls();
  }

  const yushangSharedCollection = () => yushangState?.shared_collection === true;
  const yushangCollectionImpact = () => yushangSharedCollection() ? '此操作同时影响个人与服务商视图。' : '';
  const yushangInstanceMode = () => yushangSharedCollection() ? (yushangInWorkspace ? '服务商视图' : '个人视图') : yushangState?.merchant_mode ? '服务商模式' : yushangState?.mode === 'managed' ? '旧版兼容运行' : yushangState?.mode === 'standalone' ? '个人模式' : '';
  const yushangInstancePort = `:${window.location.port || (window.location.protocol === 'https:' ? '443' : '80')}`;
  const yushangInstanceLabel = () => [yushangInstanceMode(), yushangInstancePort].filter(Boolean).join(' · ');
  function yushangRenderState() {
    const yushangBanner = yushangGet('banner');
    yushangBanner.hidden = !yushangStateError;
    yushangBanner.textContent = yushangStateError ? `${yushangStateError}${yushangState ? ' 当前显示上次成功读取的状态；写入已停用。' : ''}` : '';
    const yushangConnection = yushangGet('connection');
    const yushangHasSources = yushangState?.sources.some((yushangSource) => yushangSource?.enabled === true);
    yushangConnection.textContent = yushangStateError ? '连接失败' : !yushangState ? '连接中' : yushangState.paused ? '采集已暂停' : yushangHasSources ? '采集中' : '无启用来源';
    yushangConnection.dataset.tone = yushangStateError ? 'error' : yushangState ? (yushangState.paused || !yushangHasSources ? 'attention' : 'connected') : '';
    yushangGet('instance-context').textContent = yushangInstanceLabel();
    document.querySelectorAll('[data-yushang-shared-note]').forEach((yushangNote) => { yushangNote.hidden = !yushangSharedCollection(); });
    yushangGet('protocol').textContent = yushangState ? `API v${yushangState.version}` : '';
    yushangRenderUpdateDot(yushangFresh && yushangState?.update_available === true);
    if (!yushangState) {
      ['health', 'health-metrics', 'stats-metrics', 'stats-hours', 'stats-sources', 'sources', 'domestic', 'jobs', 'logs', 'installed', 'instance'].forEach((yushangId) => {
        yushangGet(yushangId).replaceChildren(yushangEmpty('暂无可用状态。请刷新重试。'));
      });
      yushangGet('scheduler').textContent = '未连接';
    } else {
      yushangRenderStats();
      yushangRenderHealth();
      yushangRenderSourceOptions();
      yushangGet('scheduler').textContent = yushangState.paused ? '调度已暂停' : '调度未暂停';
      yushangGet('instance').replaceChildren(yushangDataList([
        ['运行方式', yushangInstanceMode() || '未知'],
        ...(yushangSharedCollection() ? [['数据范围', '个人与服务商共用来源、新闻、AI、简报、日历与行情；客户授权和预警隔离。']] : []),
        ['监听地址', yushangMono(yushangText(yushangState.address))], ['启动时间（北京时间）', yushangMono(yushangTime(yushangState.started_at))],
        ['调度状态', yushangState.paused ? '已暂停' : '未暂停'], ['管理接口版本', yushangMono(yushangNum(yushangState.version))]
      ]));
      yushangRenderSources();
      yushangRenderLogs();
      yushangRenderPacksInstalled();
    }
    yushangRenderControls();
    yushangSyncClassificationFilters();
    if (yushangTab === 'news') void yushangLoadTaxonomy();
    if (!yushangGet('pack-preview').contains(document.activeElement)) yushangRenderPack();
  }

  function yushangSourceFields(yushangSource, yushangEnabled = yushangSource.enabled, yushangPeriod = yushangSource.poll_seconds) {
    const yushangFields = { id: yushangSource.id, name: yushangSource.name, url: yushangSource.url, enabled: !!yushangEnabled, poll_seconds: yushangPeriod };
    if (yushangSource.kind === 'rss') {
      yushangFields.category = yushangSource.category ?? '';
      yushangFields.adapter = yushangSource.adapter || 'rss';
      yushangFields.lang = yushangSource.lang || 'auto';
      if (yushangFields.adapter === 'json') yushangFields.mapping = yushangSource.mapping;
    }
    return yushangFields;
  }

  function yushangSourceRow(yushangSource) {
    const yushangRow = yushangEl('li', 'yushang-source-row');
    const yushangIdentity = yushangEl('div', 'yushang-source-identity');
    const yushangHeading = yushangEl('h2', '', yushangText(yushangSource.name));
    const yushangKind = yushangSource.adapter === 'json' ? 'JSON' : yushangKinds[yushangSource.kind];
    const yushangLang = { zh: '中文', en: '英文' }[yushangSource.lang];
    const yushangMeta = [yushangSource.kind !== 'channel' && yushangKind, yushangSource.category, yushangLang, yushangSource.pack_id].filter(Boolean).join(' · ');
    yushangIdentity.append(yushangHeading);
    if (yushangMeta) yushangIdentity.append(yushangEl('p', 'yushang-sub', yushangMeta));
    const yushangTiming = yushangEl('dl', 'yushang-source-timing');
    yushangTiming.append(yushangEl('dt', '', '间隔'), yushangEl('dd', 'yushang-mono', `${yushangNum(yushangSource.poll_seconds)} 秒`),
      yushangEl('dt', '', '最近成功（北京）'), yushangEl('dd', 'yushang-mono', yushangTime(yushangSource.last_success)));
    yushangRow.append(yushangIdentity, yushangSourceState(yushangSource), yushangTiming, yushangSourceActions(yushangSource, true));
    return yushangRow;
  }

  function yushangSourceState(yushangSource) {
    const yushangNode = yushangEl('div');
    yushangNode.append(yushangStatusBadge(yushangSource.busy ? 'busy' : !yushangSource.enabled ? 'disabled' : yushangSource.status));
    if (yushangSource.error) yushangNode.append(yushangEl('small', 'yushang-sub yushang-error-text', yushangSource.error));
    return yushangNode;
  }

  function yushangSourceAction(yushangLabel, yushangHandler, yushangClass = '', yushangBlocked = false) {
    const yushangControl = yushangButton(yushangLabel, yushangHandler, yushangClass, !yushangFresh || yushangActionBusy || yushangBlocked);
    yushangControl.dataset.sourceAction = '';
    yushangControl.dataset.blocked = String(yushangBlocked);
    return yushangControl;
  }

  function yushangSourceShareControl(yushangSource) {
    const yushangAllowed = yushangSource.shareable === true;
    const yushangShared = yushangSource.customer_shared === true;
    const yushangLocal = yushangSource.kind === 'file' || (typeof yushangSource.url === 'string' && yushangSource.url.startsWith('file:'));
    const yushangReason = yushangLocal ? '本地来源不可提供' : '启用来源后可提供';
    const yushangSwitch = yushangSourceAction('', (yushangEvent) => yushangAskSourceShare(yushangSource, yushangEvent.currentTarget), 'yushang-quiet yushang-source-share', !yushangAllowed);
    yushangSwitch.dataset.yushangSourceShare = yushangSource.id;
    yushangSwitch.dataset.rowControl = `share:${yushangSource.id}`;
    yushangSwitch.setAttribute('role', 'switch');
    yushangSwitch.setAttribute('aria-checked', String(yushangShared));
    yushangSwitch.setAttribute('aria-label', `允许向客户提供：${yushangText(yushangSource.name)}`);
    if (yushangAllowed) {
      yushangSwitch.setAttribute('aria-haspopup', 'dialog');
      yushangSwitch.setAttribute('aria-controls', 'yushang-manage-confirm');
    } else {
      yushangSwitch.title = yushangReason;
      yushangSwitch.setAttribute('aria-description', yushangReason);
    }
    const yushangTrack = yushangEl('span', 'yushang-source-share-track');
    yushangTrack.setAttribute('aria-hidden', 'true');
    const yushangLabel = yushangEl('span', 'yushang-source-share-label', '允许向客户提供');
    if (!yushangAllowed) yushangLabel.append(yushangEl('small', '', yushangReason));
    yushangSwitch.append(yushangTrack, yushangLabel);
    return yushangSwitch;
  }

  function yushangAskSourceShare(yushangSource, yushangTrigger) {
    if (!yushangFresh || yushangActionBusy || !yushangSharedCollection() || yushangSource.shareable !== true) return;
    const yushangShared = yushangSource.customer_shared !== true;
    const yushangRevision = yushangState.revision;
    const yushangName = yushangText(yushangSource.name);
    const yushangPanel = yushangTrigger.closest('[data-panel]');
    yushangAskManage(yushangShared ? '允许向客户提供？' : '撤回客户访问？',
      yushangShared ? `已授权客户将能获取「${yushangName}」近 30 天及后续的新闻和相关标注。` :
        `已授权客户将不再获得「${yushangName}」的新闻和相关标注。个人使用不受影响；客户已下载的内容无法收回。`,
      yushangShared ? '确认提供' : '确认撤回', async () => {
        if (!yushangFresh || !yushangSharedCollection() || yushangRevision !== yushangState.revision) {
          yushangNotify('来源状态已变化，请刷新后重新确认。', true);
          return;
        }
        if (yushangTrigger.isConnected) yushangTrigger.focus({ preventScroll: true });
        await yushangMutate('source.share', { id: yushangSource.id, shared: yushangShared, confirm: true },
          yushangShared ? '已允许向客户提供此来源。' : '已撤回此来源的客户访问。', { revision: yushangRevision });
        if (yushangPanel && !yushangPanel.hidden && document.activeElement === document.body) {
          const yushangControl = [...yushangPanel.querySelectorAll('[data-yushang-source-share]')].find((yushangItem) => yushangItem.dataset.yushangSourceShare === String(yushangSource.id) && !yushangItem.disabled);
          (yushangControl || yushangPanel.querySelector('input[type="search"], summary') || yushangGet('content')).focus({ preventScroll: true });
        }
      }, !yushangShared, yushangShared);
  }

  function yushangToggleCollection(yushangSource, yushangRevision, yushangDone, yushangFail) {
    if (!yushangFresh || yushangActionBusy) return;
    const yushangEnabled = !yushangSource.enabled;
    const yushangName = yushangText(yushangSource.name);
    const yushangApply = async () => {
      if (!yushangFresh || yushangState?.revision !== yushangRevision) {
        yushangNotify('来源状态已变化，请刷新后重试。', true);
        return;
      }
      const yushangMessage = yushangEnabled ? (yushangState.paused ? '已启用。当前全局暂停，恢复采集后开始抓取。' : '已启用采集。') : '已停用采集。';
      await yushangMutate('source.toggle', {id:yushangSource.id, enabled:yushangEnabled}, yushangMessage,
        {revision:yushangRevision, done:yushangDone, fail:yushangFail});
      if (!yushangFresh || yushangSourceDetails.open) return;
      const yushangTarget = [...document.querySelectorAll('[data-yushang-toggle]')].find(yushangNode => yushangNode.dataset.yushangToggle === yushangSource.id);
      if (yushangTarget && !yushangTarget.closest('[hidden]')) yushangTarget.focus({preventScroll:true});
    };
    if (!yushangEnabled && yushangSource.customer_shared) {
      yushangAskManage('停用采集并撤回共享？', `「${yushangName}」将停止采集，已授权客户也将无法再读取此源。重新启用采集不会自动恢复共享。`, '停用并撤回', yushangApply, true);
    } else if (yushangEnabled && yushangSource.kind === 'channel') {
      yushangAskManage('启用采集？', `请确认可访问「${yushangName}」。本次仅启用采集，不改变客户共享权限。`, '启用采集', yushangApply);
    } else void yushangApply();
  }

  function yushangPresetActions(yushangId, yushangDomestic, yushangScope) {
    const yushangRows = yushangScope.filter(yushangRow => yushangRow.builtin === true);
    const yushangButton = yushangGet(`${yushangId}-presets`);
    const yushangLabel = yushangDomestic ? '国内源' : '基础源';
    const yushangPending = yushangRows.filter(yushangRow => !yushangRow.enabled || !yushangRow.customer_shared);
    const yushangActive = yushangScope.filter(yushangRow => yushangRow.enabled).length;
    const yushangShared = yushangScope.filter(yushangRow => yushangRow.customer_shared).length;
    yushangGet(`${yushangId}-count`).textContent = `已启用 ${yushangActive}/${yushangScope.length} · 允许向客户提供 ${yushangShared} 个。${yushangState.paused ? '当前采集已暂停。' : ''}仅向已授权客户提供，请核对分发权限。`;
    yushangButton.hidden = !yushangSharedCollection() || !yushangPending.length;
    yushangButton.dataset.sourceAction = '';
    yushangButton.dataset.blocked = String(yushangButton.hidden);
    yushangButton.disabled = yushangButton.hidden || !yushangFresh || yushangActionBusy;
    const yushangRevision = yushangState.revision;
    yushangButton.onclick = () => {
      if (yushangButton.hidden || yushangButton.disabled) return;
      const yushangNames = yushangPending.map(yushangRow => yushangRow.name).join('、');
      yushangAskManage(`启用并共享全部${yushangLabel}？`, `按本页全部内置来源处理，不限于搜索结果。将补开：${yushangNames}。已授权客户可读相关来源近 30 天及后续的新闻与标注。不会启用客户服务或新增客户。`, '启用并共享', async () => {
        if (!yushangFresh || !yushangSharedCollection() || yushangState.revision !== yushangRevision) {
          yushangNotify('来源状态已变化，请刷新后重新确认。', true); return;
        }
        await yushangMutate('source.presets', {kind:yushangDomestic ? 'channel' : 'rss', confirm:true}, `已启用并共享全部${yushangLabel}。${yushangState.paused ? '请恢复采集后开始抓取。' : ''}`, {revision:yushangRevision});
      }, false, true);
    };
  }

  function yushangSourceActions(yushangSource, yushangShowEdit = false) {
    const yushangActions = yushangEl('div', 'yushang-actions yushang-source-actions');
    if (yushangShowEdit) {
      const yushangRevision = yushangState.revision;
      const yushangToggle = yushangSourceAction(yushangSource.enabled ? '停用采集' : '启用采集',
        () => yushangToggleCollection(yushangSource, yushangRevision), `yushang-source-toggle${yushangSource.enabled ? '' : ' yushang-primary'}`);
      yushangToggle.dataset.yushangToggle = yushangSource.id;
      yushangToggle.dataset.rowControl = `toggle:${yushangSource.id}`;
      yushangToggle.setAttribute('aria-label', `${yushangToggle.textContent}：${yushangSource.name}`);
      yushangToggle.setAttribute('aria-pressed', String(yushangSource.enabled));
      yushangActions.append(yushangToggle);
    }
    if (yushangShowEdit && yushangSharedCollection()) {
      yushangActions.classList.add('yushang-source-sharing-actions');
      yushangActions.append(yushangSourceShareControl(yushangSource));
    }
    if (yushangShowEdit) {
      const yushangEdit = yushangSourceAction('编辑', () => yushangOpenEditor(yushangSource), 'yushang-quiet');
      yushangEdit.setAttribute('aria-label', `编辑 ${yushangText(yushangSource.name)}`);
      yushangEdit.setAttribute('aria-haspopup', 'dialog');
      yushangEdit.dataset.rowControl = `edit:${yushangSource.id}`;
      yushangActions.append(yushangEdit);
    }
    const yushangMore = yushangButton('', () => yushangOpenSourceDetails(yushangSource, yushangShowEdit), 'yushang-quiet yushang-icon-button');
    yushangMore.append(yushangIcon('more'));
    yushangMore.title = '来源详情与操作';
    yushangMore.setAttribute('aria-label', `详情：${yushangText(yushangSource.name)}`);
    yushangMore.setAttribute('aria-haspopup', 'dialog');
    yushangMore.dataset.rowControl = `detail:${yushangSource.id}`;
    yushangActions.append(yushangMore);
    return yushangActions;
  }

  function yushangOpenSourceDetails(yushangSource, yushangManage) {
    const yushangRevision = yushangState?.revision;
    const yushangError = yushangGet('source-detail-error');
    const yushangActions = yushangGet('source-detail-actions');
    const yushangRun = (yushangAction, yushangFields, yushangMessage) => {
      yushangError.hidden = true;
      void yushangMutate(yushangAction, yushangFields, yushangMessage, {
        revision: yushangRevision,
        done: () => yushangSourceDetails.close(),
        fail: (yushangMessage) => { yushangError.textContent = yushangMessage; yushangError.hidden = false; }
      });
    };
    yushangGet('source-detail-title').textContent = yushangText(yushangSource.name);
    yushangGet('source-detail-content').replaceChildren(yushangDataList([
      ['状态', yushangSourceState(yushangSource)], ['订阅网址', yushangText(yushangSource.url)],
      ['采集间隔', `${yushangNum(yushangSource.poll_seconds)} 秒`], ['最短间隔', `${yushangNum(yushangSource.min_seconds)} 秒`],
      ['最近成功（北京）', yushangMono(yushangTime(yushangSource.last_success))],
      ...(!yushangManage ? [
        ['最近检查（北京）', yushangMono(yushangTime(yushangSource.last_checked))],
        ['最新报道（北京）', yushangMono(yushangTime(yushangSource.latest_article))],
        ['新增 / 重复 / 跳过', yushangMono([yushangSource.inserted, yushangSource.duplicates, yushangSource.skipped].map(yushangNum).join(' / '))]
      ] : [])
    ]));
    yushangError.hidden = true;
    const yushangCollect = yushangSourceAction(yushangSource.busy ? '采集中' : '立即采集', () => {
      if (!window.confirm(`立即采集「${yushangSource.name}」？这会访问来源并保存有效报道。`)) return;
      yushangRun('collect', { id: yushangSource.id }, '已提交单源采集；结果请查看任务与日志。');
    }, 'yushang-primary', !!yushangSource.busy || !yushangSource.enabled || !!yushangState?.paused);
    const yushangCollectNote = !yushangSource.enabled ? '启用后可立即采集' : yushangState?.paused ? '恢复调度后可立即采集' : '';
    if (yushangCollectNote) yushangGet('source-detail-content').append(yushangEl('p', 'yushang-caption yushang-detail-note', yushangCollectNote));
    if (yushangManage && yushangSharedCollection()) yushangGet('source-detail-content').append(yushangEl('p', 'yushang-caption yushang-detail-note', '启用、停用或移除来源会同时影响个人与服务商视图。'));
    yushangActions.replaceChildren();
    if (yushangManage) {
      if (yushangSource.kind === 'rss') yushangActions.append(yushangSourceAction('移除', () => {
        if (!window.confirm(`移除「${yushangSource.name}」的订阅配置？已保存的报道会保留。${yushangCollectionImpact()}`)) return;
        yushangRun('source.remove', { id: yushangSource.id }, '已移除来源。');
      }, 'yushang-quiet yushang-danger'));
      yushangActions.append(yushangSourceAction(yushangSource.enabled ? '停用' : '启用', () => {
        yushangToggleCollection(yushangSource, yushangRevision, () => yushangSourceDetails.close(),
          yushangMessage => { yushangError.textContent = yushangMessage; yushangError.hidden = false; });
      }));
    }
    yushangActions.append(yushangCollect);
    yushangSourceDetails.showModal();
  }

  function yushangRenderSources() {
    if (!yushangState) return;
    const yushangFocusKey = document.activeElement?.dataset.rowControl;
    const yushangFocusPanel = document.activeElement?.closest('[data-panel]');
    for (const [yushangId, yushangDomestic] of [['sources', false], ['domestic', true]]) {
      const yushangRoot = yushangGet(yushangId);
      const yushangQuery = yushangGet(yushangDomestic ? 'domestic-filter' : 'source-filter').value.trim().toLowerCase();
      const yushangScope = yushangState.sources.filter((yushangSource) => (yushangSource.kind === 'channel') === yushangDomestic);
      yushangPresetActions(yushangId, yushangDomestic, yushangScope);
      const yushangMatches = yushangScope.filter((yushangSource) => [yushangSource.name, yushangSource.url, yushangSource.kind, yushangSource.category, yushangSource.adapter, yushangKinds[yushangSource.kind]].join(' ').toLowerCase().includes(yushangQuery));
      if (!yushangMatches.length) {
        yushangRoot.replaceChildren(yushangEmpty(yushangScope.length ? '未找到符合筛选条件的来源。' : yushangDomestic ? '此实例未报告任何国内固定来源。' : '暂无来源。可添加订阅，或在「信息源包」中导入。'));
        continue;
      }
      const yushangRows = yushangEl('ul', 'yushang-list yushang-source-list');
      yushangRows.setAttribute('role', 'list');
      yushangRows.append(...yushangMatches.map(yushangSourceRow));
      yushangRoot.replaceChildren(yushangRows);
    }
    const yushangJobs = yushangGet('jobs');
    const yushangSources = yushangState.sources;
    yushangJobs.replaceChildren(yushangSources.length ? yushangTable('按来源查看采集任务', ['来源', '状态', '最近检查', '最新报道', '新增 / 重复 / 跳过', '操作'], yushangSources.map((yushangSource) => [
      yushangEl('strong', '', yushangText(yushangSource.name)), yushangSourceState(yushangSource), yushangMono(yushangTime(yushangSource.last_checked)), yushangMono(yushangTime(yushangSource.latest_article)),
      yushangMono([yushangSource.inserted, yushangSource.duplicates, yushangSource.skipped].map(yushangNum).join(' / ')), yushangSourceActions(yushangSource)
    ])) : yushangEmpty('没有已配置的采集任务。'));
    if (yushangFocusKey && yushangFocusPanel && !yushangFocusPanel.hidden && !(yushangActionBusy && yushangFocusKey.startsWith('share:'))) {
      const yushangControl = [...yushangFocusPanel.querySelectorAll('[data-row-control]')].find((yushangItem) => yushangItem.dataset.rowControl === yushangFocusKey && !yushangItem.disabled);
      (yushangControl || yushangFocusPanel.querySelector('input[type="search"]') || yushangGet('content')).focus({ preventScroll: true });
    }
  }

  function yushangRenderMetrics(yushangRoot, yushangPairs) {
    yushangGet(yushangRoot).replaceChildren(...yushangPairs.map(([yushangLabel, yushangValue]) => {
      const yushangCell = yushangEl('div');
      yushangCell.append(yushangEl('span', '', yushangLabel), yushangEl('strong', '', yushangValue));
      return yushangCell;
    }));
  }

  function yushangRenderStats() {
    const yushangStats = yushangState.stats || {};
    yushangRenderMetrics('stats-metrics', [
      ['累计报道', yushangStats.total], ['今日报道', yushangStats.today], ['近 24 小时发布', yushangStats.last24h],
      ['事件簇', yushangStats.stories], ['同事件其他报道', yushangStats.duplicates], ['已标注', yushangStats.annotated],
      ['预警规则', yushangStats.rules], ['预警命中', yushangStats.hits]
    ].map(([yushangLabel, yushangValue]) => [yushangLabel, yushangNum(yushangValue)]));
    const yushangSources = yushangList(yushangStats.by_source);
    yushangGet('stats-sources').replaceChildren(yushangSources.length ? yushangTable('来源分布', ['来源', '累计', '今日发布', '已标注', '最新发布时间'], yushangSources.map((yushangSource) => [
      yushangEl('strong', '', yushangText(yushangSource.name)), yushangMono(yushangNum(yushangSource.total)),
      yushangMono(yushangNum(yushangSource.today)), yushangMono(yushangNum(yushangSource.annotated)), yushangMono(yushangTime(yushangSource.latest_article))
    ])) : yushangEmpty('暂无来源统计。'));
    const yushangHours = yushangList(yushangStats.hours);
    const yushangRoot = yushangGet('stats-hours');
    if (!yushangHours.length) { yushangRoot.replaceChildren(yushangEmpty('暂无时段统计。')); return; }
    const yushangPeak = Math.max(1, ...yushangHours.map((yushangHour) => Number.isFinite(yushangHour.count) ? yushangHour.count : 0));
    const yushangChart = yushangEl('div', 'yushang-hour-chart');
    yushangHours.forEach((yushangHour) => {
      const yushangBar = yushangEl('meter', 'yushang-hour-bar');
      const yushangLabel = `${yushangTime(yushangHour.at)} · ${yushangNum(yushangHour.count)} 条`;
      yushangBar.min = 0;
      yushangBar.max = yushangPeak;
      yushangBar.value = Number.isFinite(yushangHour.count) ? yushangHour.count : 0;
      yushangBar.title = yushangLabel;
      yushangBar.setAttribute('aria-label', yushangLabel);
      yushangChart.append(yushangBar);
    });
    const yushangAxis = yushangEl('div', 'yushang-hour-axis yushang-caption yushang-mono');
    yushangAxis.append(yushangEl('span', '', yushangTime(yushangHours[0].at)), yushangEl('span', '', yushangTime(yushangHours.at(-1).at)));
    yushangRoot.replaceChildren(yushangChart, yushangAxis);
  }

  function yushangRenderHealth() {
    if (!yushangState) return;
    const yushangSources = yushangState.sources;
    const yushangEnabled = yushangSources.filter((yushangSource) => yushangSource.enabled);
    const yushangPublished = new Map(yushangList(yushangState.stats?.by_source).map((yushangSource) => [yushangSource.name, yushangSource.latest_article]));
    const yushangRows = yushangSources.map((yushangSource) => {
      const yushangLatest = [yushangPublished.get(yushangSource.name), yushangSource.latest_article]
        .filter((yushangAt) => Number.isFinite(Date.parse(yushangAt)))
        .sort((yushangA, yushangB) => Date.parse(yushangB) - Date.parse(yushangA))[0];
      const yushangOld = yushangSource.enabled && (yushangSource.verdict === '源内容较旧，核对更新频率' || Date.now() - Date.parse(yushangLatest) > 14 * 86400000);
      const yushangDiagnosis = ['来源时间异常', '缺少有效发布时间', '有新内容未入库，检查映射'].includes(yushangSource.verdict);
      const yushangAttention = yushangSource.enabled && (yushangOld || yushangDiagnosis || yushangSource.status === 'error' || yushangSource.failures > 0);
      return { source: yushangSource, latest: yushangLatest, old: yushangOld, attention: yushangAttention };
    });
    yushangRenderMetrics('health-metrics', [
      ['已启用来源', `${yushangNum(yushangEnabled.length)} / ${yushangNum(yushangSources.length)}`],
      ['当前失败', yushangNum(yushangEnabled.filter((yushangSource) => yushangSource.status === 'error').length)],
      ['更新过旧', yushangNum(yushangRows.filter((yushangRow) => yushangRow.old).length)],
      ['近 24 小时发布', yushangNum(yushangState.stats?.last24h)]
    ]);
    const yushangAttentionOnly = yushangGet('health-filter').value === 'attention';
    const yushangShown = yushangAttentionOnly ? yushangRows.filter((yushangRow) => yushangRow.attention) : yushangRows;
    yushangGet('health').replaceChildren(yushangShown.length ? yushangTable('来源数据健康', ['来源', '健康结论', '最新发布', '最近入库', '24 小时入库', '失败次数', '最近检查 / 失败原因'], yushangShown.map(({ source: yushangSource, latest: yushangLatest, old: yushangOld, attention: yushangAttention }) => {
      const yushangStatus = yushangEl('div');
      const yushangVerdict = typeof yushangSource.verdict === 'string' && yushangSource.verdict.trim() ? yushangSource.verdict : yushangStatuses[yushangSource.status] || '未知';
      yushangStatus.append(yushangBadge(yushangVerdict, yushangSource.status === 'error' && yushangSource.enabled ? 'error' : yushangAttention ? 'attention' : ''));
      if (yushangOld && !yushangVerdict.includes('较旧')) yushangStatus.append(yushangEl('small', 'yushang-sub', '更新过旧'));
      const yushangCheck = yushangEl('div');
      yushangCheck.append(yushangMono(yushangTime(yushangSource.last_checked)));
      if (yushangSource.error) yushangCheck.append(yushangEl('small', 'yushang-sub yushang-error-text', yushangSource.error));
      return [yushangEl('strong', '', yushangText(yushangSource.name)), yushangStatus, yushangMono(yushangTime(yushangLatest)),
        yushangMono(yushangTime(yushangSource.last_ingested_at)), yushangMono(yushangNum(yushangSource.ingested_24h)), yushangMono(yushangNum(yushangSource.failures)), yushangCheck];
    })) : yushangEmpty(yushangAttentionOnly ? '当前没有需关注的启用来源。' : '还没有配置来源。'));
  }

  function yushangRenderSourceOptions() {
    const yushangNames = [...new Set([...yushangState.sources, ...yushangList(yushangState.stats?.by_source)].map((yushangSource) => yushangSource.name))]
      .filter((yushangName) => typeof yushangName === 'string' && yushangName.trim()).sort((yushangA, yushangB) => yushangA.localeCompare(yushangB, 'zh-CN'));
    yushangGet('news-source-options').replaceChildren(...yushangNames.map((yushangName) => {
      const yushangOption = yushangEl('option');
      yushangOption.value = yushangName;
      return yushangOption;
    }));
  }

  yushangGet('health-filter').addEventListener('change', yushangRenderHealth);

  function yushangRenderLogs() {
    if (!yushangState) return;
    const yushangLogs = yushangList(yushangState.logs);
    const yushangOrdered = [...yushangLogs].sort((yushangA, yushangB) => (Date.parse(yushangB.at) || 0) - (Date.parse(yushangA.at) || 0));
    const yushangErrorOnly = yushangGet('log-filter').value === 'error';
    const yushangRows = yushangErrorOnly ? yushangOrdered.filter((yushangLog) => yushangLog.status === 'error') : yushangOrdered;
    yushangGet('logs').replaceChildren(yushangRows.length ? yushangTable('采集日志', ['时间（北京时间）', '来源', '结果', '新增', '错误'], yushangRows.map((yushangLog) => [
      yushangMono(yushangTime(yushangLog.at)), yushangText(yushangLog.source), yushangStatusBadge(yushangLog.status), yushangMono(yushangNum(yushangLog.inserted)), yushangEl('span', yushangLog.error ? 'yushang-error-text' : 'yushang-sub', yushangText(yushangLog.error))
    ])) : yushangEmpty(yushangErrorOnly ? '当前日志中没有失败记录。' : '暂无采集日志。'));
  }

  const yushangMappingFields = [...document.querySelectorAll('[data-mapping]')];

  function yushangSyncMapping() {
    const yushangVisible = !yushangGet('source-adapter-fields').hidden && yushangGet('source-adapter').value === 'json';
    yushangGet('source-mapping').hidden = !yushangVisible;
    yushangGet('source-mapping').disabled = !yushangVisible;
  }

  function yushangReadAdapter() {
    const yushangAdapter = yushangGet('source-adapter').value;
    const yushangOptions = { adapter: yushangAdapter, lang: yushangGet('source-lang').value };
    if (yushangAdapter !== 'json') return yushangOptions;
    const yushangMapping = {};
    for (const yushangField of yushangMappingFields) {
      const yushangKey = yushangField.dataset.mapping;
      const yushangValue = yushangField.value.trim();
      if (yushangField.required && !yushangValue) throw new Error('请填写标题、原文链接和发布时间的字段路径。');
      if (yushangKey === 'naive_tz_offset_hours') {
        if (!yushangField.validity.valid) throw new Error('UTC 偏移必须在 −12 至 +14 小时之间。');
        if (yushangValue !== '') yushangMapping[yushangKey] = yushangField.valueAsNumber;
      } else if (yushangKey === 'items_path') {
        yushangMapping[yushangKey] = yushangValue || '$';
      } else if (yushangValue) {
        yushangMapping[yushangKey] = yushangValue;
      }
    }
    yushangOptions.mapping = yushangMapping;
    return yushangOptions;
  }

  function yushangResetProbe() {
    yushangProbeSequence += 1;
    yushangProbeBusy = false;
    yushangGet('probe-result').replaceChildren();
    yushangRenderControls();
  }

  function yushangOpenEditor(yushangSource) {
    if (!yushangFresh || yushangActionBusy) return;
    const yushangIsRSS = !yushangSource || yushangSource.kind === 'rss';
    const yushangMin = Number.isInteger(yushangSource?.min_seconds) && yushangSource.min_seconds > 0 ? yushangSource.min_seconds : 60;
    yushangEditor = { source: yushangSource, revision: yushangState.revision };
    yushangGet('source-title').textContent = yushangSource ? '编辑信息源' : '添加来源';
    yushangGet('source-constraints').textContent = yushangIsRSS ? '公开 HTTPS 订阅网址' : '来源网址';
    yushangGet('source-lang-field').hidden = !yushangIsRSS;
    yushangGet('source-options').hidden = !yushangIsRSS && !yushangSource?.category;
    yushangGet('source-options').open = false;
    yushangGet('source-name').value = yushangSource?.name ?? '';
    yushangGet('source-url').value = yushangSource?.url ?? '';
    yushangGet('source-category').value = yushangSource?.category ?? '';
    yushangGet('source-name').readOnly = !yushangIsRSS;
    yushangGet('source-url').readOnly = !yushangIsRSS;
    yushangGet('source-category').readOnly = !yushangIsRSS;
    yushangGet('probe').hidden = !yushangIsRSS;
    yushangGet('source-adapter-fields').hidden = !yushangIsRSS;
    yushangGet('source-adapter').value = yushangSource?.adapter === 'json' ? 'json' : 'rss';
    yushangGet('source-lang').value = ['zh', 'en'].includes(yushangSource?.lang) ? yushangSource.lang : 'auto';
    for (const yushangField of yushangMappingFields) {
      const yushangKey = yushangField.dataset.mapping;
      const yushangFallback = yushangKey === 'body_field' ? yushangSource?.mapping?.summary_field : '';
      yushangField.value = yushangSource?.mapping?.[yushangKey] ?? yushangFallback ?? '';
    }
    yushangSyncMapping();
    yushangGet('source-period').min = String(yushangMin);
    yushangGet('source-minimum').textContent = ` · 最短 ${yushangMin} 秒`;
    yushangGet('source-period').max = '86400';
    yushangGet('source-period').value = yushangSource?.poll_seconds ?? Math.max(yushangMin, 300);
    yushangGet('source-enabled').checked = yushangSource?.enabled ?? false;
    yushangGet('source-error').hidden = true;
    yushangResetProbe();
    yushangSourceDialog.showModal();
    (yushangIsRSS ? yushangGet('source-name') : yushangGet('source-period')).focus();
  }

  function yushangEditorError(yushangMessage) {
    yushangGet('source-error').textContent = yushangMessage;
    yushangGet('source-error').hidden = false;
  }

  yushangGet('source-form').addEventListener('submit', (yushangEvent) => {
    yushangEvent.preventDefault();
    if (!yushangEditor || !yushangFresh || yushangActionBusy) return;
    const { source: yushangSource, revision: yushangRevision } = yushangEditor;
    if (yushangRevision !== yushangState.revision) { yushangEditorError('来源配置已变化。请关闭后重新打开表单，避免覆盖新配置。'); return; }
    const yushangEnabled = yushangGet('source-enabled').checked;
    const yushangPeriod = yushangGet('source-period').valueAsNumber;
    let yushangFields;
    yushangGet('source-error').hidden = true;
    if (!yushangSource || yushangSource.kind === 'rss') {
      const yushangName = yushangGet('source-name').value.trim();
      const yushangURL = yushangGet('source-url').value.trim();
      const yushangCategory = yushangGet('source-category').value.trim();
      const yushangAddressChanged = !yushangSource || yushangURL !== yushangSource.url || yushangName !== yushangSource.name;
      if (!yushangName || [...yushangName].length > 120 || [...yushangCategory].length > 40 || (yushangAddressChanged && !yushangPublicHttps(yushangURL))) { yushangEditorError('请填写不超过 120 字的名称；新增或更改订阅须使用公开 HTTPS；分类不超过 40 字。'); return; }
      try {
        yushangFields = { ...(yushangSource ? { id: yushangSource.id } : {}), name: yushangName, url: yushangURL, enabled: yushangEnabled, poll_seconds: yushangPeriod, category: yushangCategory, ...yushangReadAdapter() };
      } catch (yushangError) {
        yushangEditorError(yushangError.message);
        return;
      }
    } else {
      yushangFields = yushangSourceFields(yushangSource, yushangEnabled, yushangPeriod);
    }
    const yushangSave = () => yushangMutate('source.save', yushangFields, '来源配置已保存。', {
      revision: yushangRevision, done: () => yushangSourceDialog.close(), fail: yushangEditorError
    });
    if (yushangSource?.kind === 'channel' && yushangEnabled && !yushangSource.enabled) {
      yushangAskManage('启用采集？', `请确认可访问「${yushangSource.name}」。本次仅启用采集，不改变客户共享权限。`, '启用采集', yushangSave);
    } else if (!yushangEnabled && yushangSource?.customer_shared) {
      yushangAskManage('停用采集并撤回共享？', `「${yushangSource.name}」将停止采集并撤回客户权限。重新启用采集不会自动恢复共享。`, '停用并撤回', yushangSave, true);
    } else void yushangSave();
  });

  yushangGet('add-source').addEventListener('click', () => yushangOpenEditor(null));
  yushangGet('source-close').addEventListener('click', () => yushangSourceDialog.close());
  yushangSourceDialog.addEventListener('close', () => { yushangEditor = null; yushangResetProbe(); });
  yushangGet('source-adapter').addEventListener('change', () => { yushangSyncMapping(); yushangResetProbe(); });
  yushangGet('source-lang').addEventListener('change', yushangResetProbe);
  yushangGet('source-url').addEventListener('input', yushangResetProbe);
  yushangMappingFields.forEach((yushangField) => yushangField.addEventListener('input', yushangResetProbe));
  yushangGet('source-filter').addEventListener('input', yushangRenderSources);
  yushangGet('domestic-filter').addEventListener('input', yushangRenderSources);
  yushangGet('log-filter').addEventListener('change', yushangRenderLogs);

  yushangGet('probe-run').addEventListener('click', async () => {
    const yushangURL = yushangGet('source-url').value.trim();
    const yushangRoot = yushangGet('probe-result');
    if (!yushangPublicHttps(yushangURL)) {
      yushangRoot.replaceChildren(yushangAlert('试抓仅支持公开 HTTPS 地址（标准端口，不含账号密码）。')); return;
    }
    if (yushangProbeBusy || !yushangFresh) return;
    const yushangSequence = ++yushangProbeSequence;
    yushangProbeBusy = true;
    yushangRenderControls();
    yushangRoot.replaceChildren(yushangEmpty('正在试抓；不会保存来源或报道…'));
    try {
      const yushangProbe = await yushangPost('probe', { url: yushangURL, ...yushangReadAdapter() });
      if (yushangSequence !== yushangProbeSequence) return;
      const yushangItems = yushangList(yushangProbe.items);
      const yushangListNode = yushangEl('ul', 'yushang-list');
      yushangItems.forEach((yushangItem) => {
        const yushangRow = yushangEl('li');
        yushangRow.append(yushangEl('strong', '', yushangText(yushangItem.title)), yushangEl('small', 'yushang-sub', yushangTime(yushangItem.published_at)));
        yushangListNode.append(yushangRow);
      });
      yushangRoot.replaceChildren(yushangEl('p', 'yushang-note', `试抓完成：${yushangNum(yushangProbe.count)} 条有效报道。最新发布（北京时间）：${yushangTime(yushangProbe.latest_article)}`), yushangItems.length ? yushangListNode : yushangEmpty('本次试抓没有可展示的报道。'));
    } catch (yushangError) {
      if (yushangSequence === yushangProbeSequence) yushangRoot.replaceChildren(yushangAlert(yushangError.message));
    } finally {
      if (yushangSequence === yushangProbeSequence) { yushangProbeBusy = false; yushangRenderControls(); }
    }
  });

  function yushangRenderPacksInstalled() {
    const yushangPacks = yushangList(yushangState?.packs);
    const yushangRoot = yushangGet('installed');
    if (!yushangPacks.length) { yushangRoot.replaceChildren(yushangEmpty('暂无已安装的信息源包。')); return; }
    const yushangRows = yushangEl('ul', 'yushang-list');
    const yushangOpen = new Set([...yushangRoot.querySelectorAll('details[open][data-yushang-pack]')].map((yushangPack) => yushangPack.dataset.yushangPack));
    const yushangFocus = yushangRoot.contains(document.activeElement) ? document.activeElement.dataset.rowControl : '';
    yushangPacks.forEach((yushangPack) => {
      const yushangRow = yushangEl('li');
      const yushangName = yushangText(yushangPack.name);
      const yushangMeta = yushangEl('small', 'yushang-sub yushang-mono', `${yushangText(yushangPack.id)} · v${yushangNum(yushangPack.version)}`);
      const yushangSources = yushangSharedCollection() ? yushangState.sources.filter((yushangSource) => yushangSource.pack_id === yushangPack.id) : [];
      if (yushangSources.length) {
        const yushangDetails = yushangEl('details', 'yushang-disclosure');
        yushangDetails.dataset.yushangPack = yushangPack.id;
        yushangDetails.open = yushangOpen.has(String(yushangPack.id));
        const yushangSummary = yushangEl('summary', '', yushangName);
        yushangSummary.dataset.rowControl = `pack:${yushangPack.id}`;
        const yushangMembers = yushangEl('ul', 'yushang-list yushang-pack-members');
        yushangMembers.setAttribute('role', 'list');
        for (const yushangSource of yushangSources) {
          const yushangMember = yushangEl('li');
          yushangMember.append(yushangEl('span', '', yushangText(yushangSource.name)), yushangSourceShareControl(yushangSource));
          yushangMembers.append(yushangMember);
        }
        yushangDetails.append(yushangSummary, yushangMeta, yushangMembers);
        yushangRow.classList.add('yushang-share-pack');
        yushangRow.append(yushangDetails);
      } else yushangRow.append(yushangEl('strong', '', yushangName), yushangMeta);
      yushangRows.append(yushangRow);
    });
    yushangRoot.replaceChildren(yushangRows);
    if (yushangFocus) [...yushangRoot.querySelectorAll('[data-row-control]')].find((yushangItem) => yushangItem.dataset.rowControl === yushangFocus && !yushangItem.disabled)?.focus({ preventScroll: true });
  }

  function yushangPackChanges(yushangLabel, yushangEntries) {
    const yushangSection = yushangEl('details');
    yushangSection.open = true;
    const yushangRows = yushangEl('ul', 'yushang-list');
    yushangSection.append(yushangEl('summary', '', `${yushangLabel} · ${yushangNum(yushangEntries.length)}`), yushangRows);
    yushangEntries.forEach((yushangEntry) => {
      const yushangRow = yushangEl('li');
      if (typeof yushangEntry === 'string') yushangRow.textContent = yushangEntry;
      else {
        yushangRow.append(yushangEl('strong', '', yushangText(yushangEntry?.name)));
        if (yushangEntry?.category) yushangRow.append(yushangEl('small', 'yushang-sub', `分类：${yushangEntry.category}`));
        if (yushangEntry?.old_url && yushangEntry.old_url !== yushangEntry.url) yushangRow.append(yushangEl('small', 'yushang-sub', `原地址：${yushangEntry.old_url}`));
        if (yushangEntry?.url) yushangRow.append(yushangEl('small', 'yushang-sub', yushangEntry.url));
      }
      yushangRows.append(yushangRow);
    });
    return yushangSection;
  }

  function yushangRenderPack() {
    const yushangRoot = yushangGet('pack-preview');
    if (!yushangPreview) {
      yushangRoot.replaceChildren(...(yushangPreviewNotice ? [yushangEmpty(yushangPreviewNotice)] : []));
      return;
    }
    const { preview: yushangDiff, raw: yushangRaw, revision: yushangRevision } = yushangPreview;
    const yushangConflicts = yushangList(yushangDiff.conflicts);
    const yushangStale = yushangRaw !== yushangPackRaw() || yushangRevision !== yushangState?.revision;
    const yushangAllow = yushangFresh && !yushangActionBusy && yushangState?.paused && yushangDiff.can_apply && !yushangDiff.unchanged && !yushangStale && !yushangConflicts.length;
    const yushangNodes = [yushangEl('h3', '', `${yushangText(yushangDiff.name)} · v${yushangNum(yushangDiff.version)}`), yushangEl('p', 'yushang-caption', yushangText(yushangDiff.id))];
    for (const [yushangLabel, yushangKey] of [['新增', 'added'], ['变更', 'changed'], ['移除', 'removed'], ['冲突', 'conflicts']]) {
      const yushangEntries = yushangList(yushangDiff[yushangKey]);
      if (yushangEntries.length) yushangNodes.push(yushangPackChanges(yushangLabel, yushangEntries));
    }
    if (yushangStale) yushangNodes.push(yushangAlert('配置已变化，此预览已失效。请重新预览。'));
    else if (yushangConflicts.length) yushangNodes.push(yushangAlert('存在冲突。请先修正信息源包或现有来源。'));
    else if (yushangDiff.unchanged) yushangNodes.push(yushangEmpty('此版本已经安装，无需更新。'));
    else if (!yushangState?.paused) {
      yushangNodes.push(yushangEmpty('请先暂停采集，再重新预览。'));
      yushangNodes.push(yushangButton('暂停采集', () => yushangChangePause(true, '已暂停采集。请重新预览。'), '', !yushangFresh || yushangActionBusy));
    } else if (!yushangDiff.can_apply) yushangNodes.push(yushangEmpty('尚未满足应用条件。请等待当前采集结束后重新预览。'));
    if (yushangDiff.can_apply && !yushangDiff.unchanged && !yushangStale && !yushangConflicts.length) {
      yushangNodes.push(yushangButton('应用此版本', () => {
        if (yushangRaw !== yushangPackRaw() || yushangRevision !== yushangState?.revision || !yushangState.paused) { yushangRenderPack(); return; }
        if (!window.confirm(`应用「${yushangDiff.name}」的信息源包变更？${yushangCollectionImpact()}`)) return;
        void yushangMutate('pack.apply', { pack: yushangRaw, preview_revision: yushangDiff.revision }, '信息源包已应用。', {
          revision: yushangRevision,
          done: () => { yushangPreview = null; yushangPreviewNotice = '已应用此版本，可在已安装列表中核对。'; },
          fail: () => { yushangPreview = null; yushangPreviewNotice = '未应用变更。请重新预览后再试。'; }
        });
      }, 'yushang-primary', !yushangAllow));
    }
    yushangRoot.replaceChildren(...yushangNodes);
  }

  function yushangClearPackPreview() {
    yushangPreview = null;
    yushangPreviewNotice = '';
    yushangRenderPack();
  }

  function yushangPackError(yushangMessage = '') {
    const yushangError = yushangGet('pack-error');
    yushangError.textContent = yushangMessage;
    yushangError.hidden = !yushangMessage;
  }

  yushangGet('open-pack').addEventListener('click', () => {
    yushangPackDialog.showModal();
    yushangPackText.focus();
  });

  yushangPackText.addEventListener('input', () => {
    yushangFileSequence += 1;
    yushangPackFileRaw = null;
    yushangGet('pack-file').value = '';
    yushangPackError();
    yushangClearPackPreview();
  });
  yushangGet('pack-file').addEventListener('change', async (yushangEvent) => {
    const yushangSequence = ++yushangFileSequence;
    const yushangFile = yushangEvent.target.files[0];
    if (!yushangFile) return;
    if (yushangFile.size > 65536) { yushangEvent.target.value = ''; yushangPackError('信息源包不能超过 64 KiB。'); return; }
    yushangPackError();
    try {
      const yushangValue = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await yushangFile.arrayBuffer());
      if (yushangSequence !== yushangFileSequence) return;
      yushangPackText.value = yushangValue;
      yushangPackFileRaw = yushangValue;
      yushangClearPackPreview();
    } catch {
      if (yushangSequence === yushangFileSequence) {
        yushangEvent.target.value = '';
        yushangPackError('未能读取源包。请选择 UTF-8 JSON 文件。');
      }
    }
  });

  yushangGet('pack-form').addEventListener('submit', async (yushangEvent) => {
    yushangEvent.preventDefault();
    if (yushangActionBusy || !yushangFresh) return;
    const yushangRaw = yushangPackRaw();
    if (!yushangRaw.trim() || new TextEncoder().encode(yushangRaw).length > 65536) { yushangPackError('请填写不超过 64 KiB 的信息源包 JSON。'); return; }
    yushangPackError();
    const yushangRevision = yushangState.revision;
    const yushangRoot = yushangGet('pack-preview');
    yushangPreview = null;
    yushangActionBusy = true;
    yushangRenderControls();
    yushangRoot.replaceChildren(yushangEmpty('正在预览差异…'));
    try {
      const yushangResult = await yushangPost('pack.preview', { pack: yushangRaw }, yushangRevision);
      if (yushangResult?.preview?.revision == null) throw new Error('没有收到有效的预览结果。');
      if (yushangRaw === yushangPackRaw()) yushangPreview = { preview: yushangResult.preview, raw: yushangRaw, revision: yushangRevision };
    } catch (yushangError) {
      yushangPreviewNotice = '';
      yushangRoot.replaceChildren(yushangAlert(yushangError.message));
      yushangNotify(yushangError.message, true);
      return;
    } finally {
      yushangActionBusy = false;
      yushangRenderControls();
    }
    yushangRenderPack();
  });

  yushangGet('export-pack').addEventListener('click', async () => {
    if (yushangExportBusy || !yushangFresh) return;
    yushangExportBusy = true;
    yushangRenderControls();
    try {
      const yushangPayload = await yushangRequest('/admin/api/export');
      if (yushangPayload?.schema !== 'antitone.sources/v1') throw new Error('本机接口未返回有效的公开 RSS 源包。');
      const yushangBlob = new Blob([`${JSON.stringify(yushangPayload, null, 2)}\n`], { type: 'application/json' });
      const yushangObjectURL = URL.createObjectURL(yushangBlob);
      const yushangLink = yushangEl('a');
      yushangLink.href = yushangObjectURL;
      yushangLink.download = 'antitone-public-rss.json';
      document.body.append(yushangLink);
      yushangLink.click();
      yushangLink.remove();
      window.setTimeout(() => URL.revokeObjectURL(yushangObjectURL), 30000);
      yushangNotify('已请求下载公开 RSS 源包。');
    } catch (yushangError) { yushangNotify(yushangError.message, true); }
    finally { yushangExportBusy = false; yushangRenderControls(); }
  });

  const yushangQueued = new Set();
  const yushangDate = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' });
  const yushangShortClock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const yushangMarketNames = { 'market.cn_equity': 'A 股', 'market.hk_equity': '港股', 'market.us_equity': '美股', 'market.cn_macro': '中国宏观' };
  const yushangLanguageNames = { zh: '中文', en: '英文', unknown: '未知语言' };
  const yushangClassificationNames = new Map([
    ['classified', '已分类'], ['unclassified', '待归类'], ['non_finance', '非财经'], ['unannotated', '未标注']
  ]);
  const yushangImpactNames = new Map([['direct', '直接影响'], ['spillover', '传导影响']]);
  const yushangEventNames = new Map(Object.entries({
    earnings: '定期财报', guidance: '业绩预告', operations: '经营动态', product_launch: '产品或技术进展',
    contract: '合同与订单', m_and_a: '并购重组', shareholder_change: '股东持股变动', buyback: '股份回购',
    dividend: '分红派息', ipo: '首次公开发行', financing: '融资', personnel: '人事变动', litigation: '诉讼与仲裁',
    listing_status: '上市状态变动', recall: '产品召回', accident: '事故与灾害', analyst_rating: '研报与评级',
    filing: '例行披露', policy: '政策发布与表态', regulatory_action: '监管执法', monetary_policy: '货币政策',
    rate_decision: '利率决议', inflation: '物价数据', employment: '就业数据', gdp: '国内生产总值',
    macro_data: '宏观数据', market_move: '行情变动', geopolitical_risk: '地缘风险', unclassified: '其他 / 未判定'
  }).map(([yushangKey, yushangLabel]) => [`event.${yushangKey}`, yushangLabel]));
  const yushangFlagNames = new Map(Object.entries({
    invalid_taxonomy_code: '含无效分类编码', taxonomy_cardinality: '分类数量超限', missing_topic: '缺少主题',
    invalid_event_type: '事件类型无效', invalid_theme_code: '题材编码无效', non_finance_taxonomy_conflict: '非财经分类冲突',
    theme_cross_industry: '题材与行业不符', theme_event_mismatch: '题材与事件类型不符',
    theme_market_wrap: '纯行情不计入题材', theme_no_source_evidence: '题材缺少原文依据',
    theme_direction_ambiguous: '题材方向不明确', theme_low_or_missing_confidence: '题材置信度不足',
    invalid_market_impact: '市场影响编码无效', spillover_without_rationale: '传导缺少依据',
    direct_without_native_evidence: '直接影响缺少归属依据', non_finance_market_conflict: '非财经市场标注冲突',
    invalid_finance_relevance: '财经相关度无效', invalid_importance: '重要度无效'
  }));
  const yushangTaxonomyLabels = new Map();
  const yushangStrings = (yushangValues) => [...new Set(yushangList(yushangValues).filter((yushangValue) => typeof yushangValue === 'string' && yushangValue.trim()))];
  const yushangClassificationAvailable = () => yushangState?.classification_version === 1;

  function yushangTaxonomyLabel(yushangCode) {
    return yushangTaxonomyLabels.get(yushangCode) || yushangEventNames.get(yushangCode) || (Object.hasOwn(yushangMarketNames, yushangCode) && yushangMarketNames[yushangCode]) || yushangCode;
  }

  function yushangCodeList(yushangCodes) {
    const yushangNode = yushangEl('span');
    yushangCodes.forEach((yushangCode, yushangIndex) => {
      if (yushangIndex) yushangNode.append('、');
      const yushangLabel = yushangEl('span', '', yushangTaxonomyLabel(yushangCode));
      yushangLabel.dataset.newsClassificationCode = yushangCode;
      yushangLabel.title = yushangCode;
      yushangNode.append(yushangLabel);
    });
    return yushangNode;
  }

  function yushangCodesFor(yushangItem, yushangKind) {
    const yushangCodes = yushangItem[`${yushangKind}_codes`] ?? yushangItem.taxonomy_codes;
    return yushangStrings(yushangCodes).filter((yushangCode) => yushangCode.startsWith(`${yushangKind}.`));
  }

  function yushangArticleFacts(yushangItem, yushangStatus, yushangHasResult) {
    const yushangFlags = yushangStrings(yushangItem.classification_flags);
    const yushangTopics = yushangCodesFor(yushangItem, 'topic');
    const yushangSectors = yushangCodesFor(yushangItem, 'sector');
    const yushangThemes = yushangCodesFor(yushangItem, 'theme');
    const yushangRows = yushangEl('div', 'yushang-news-facts');
    const yushangAddGroup = (yushangHeading, yushangFields) => {
      const yushangListNode = yushangEl('dl');
      for (const [yushangLabel, yushangValue] of yushangFields) {
        if (yushangValue == null || yushangValue === '') continue;
        const yushangLine = yushangEl('div');
        const yushangValueNode = yushangEl('dd');
        yushangValueNode.append(yushangValue);
        yushangLine.append(yushangEl('dt', '', yushangLabel), yushangValueNode);
        yushangListNode.append(yushangLine);
      }
      if (!yushangListNode.childElementCount) return;
      const yushangGroup = yushangEl('section');
      yushangGroup.append(yushangEl('h4', '', yushangHeading), yushangListNode);
      yushangRows.append(yushangGroup);
    };
    const yushangOrigin = typeof yushangItem.origin_market === 'string' ? yushangItem.origin_market : '';
    const yushangMarkets = yushangStrings(yushangItem.markets);
    const yushangSourceMarkets = yushangItem.market_basis === 'source_multiple' ? yushangMarkets
      : yushangOrigin && yushangItem.market_basis !== 'direct_text' ? [yushangOrigin] : [];
    const yushangSourceSectors = yushangStrings(yushangItem.source_sectors ?? (!yushangHasResult ? yushangItem.sectors : []));
    const yushangSourceTickers = yushangStrings(yushangItem.source_tickers ?? (!yushangHasResult ? yushangItem.tickers : []));
    const yushangSharedMarkets = yushangStrings([yushangOrigin, ...yushangMarkets]).filter((yushangCode) => !yushangSourceMarkets.includes(yushangCode));
    const yushangImpactMarkets = yushangList(yushangItem.impact_markets);
    const yushangRelations = yushangList(yushangItem.impact_relations);
    const yushangImpacts = yushangEl('span');
    yushangImpactMarkets.forEach((yushangMarket, yushangIndex) => {
      if (typeof yushangMarket !== 'string' || !yushangMarket) return;
      const yushangLink = yushangImpactNames.get(yushangRelations[yushangIndex]);
      if (yushangImpacts.childNodes.length) yushangImpacts.append('、');
      yushangImpacts.append(yushangCodeList([yushangMarket]), yushangLink ? `（${yushangLink}）` : '');
    });
    const yushangQuality = yushangEl('span');
    for (const yushangFlag of yushangFlags) {
      const [yushangReason, yushangCode] = yushangFlag.split(':', 2);
      if (yushangQuality.childNodes.length) yushangQuality.append('；');
      const yushangHint = yushangEl('span', '', yushangFlagNames.get(yushangReason) || yushangReason);
      yushangHint.title = yushangFlag;
      yushangQuality.append(yushangHint);
      if (yushangCode) yushangQuality.append('（', yushangCodeList([yushangCode]), '）');
    }
    const yushangImportance = yushangItem.importance;
    const yushangRawImportance = yushangItem.importance_raw;
    const yushangRelevance = yushangItem.finance_relevance;
    const yushangSentiment = yushangItem.sentiment;
    const yushangEvent = yushangItem.event_type;
    yushangAddGroup('来源信息', [
      ['语言', yushangLanguageNames[yushangItem.lang]],
      ['来源市场', yushangSourceMarkets.length ? yushangCodeList(yushangSourceMarkets) : null],
      ['来源行业', yushangSourceSectors.join('、')], ['来源证券', yushangSourceTickers.join('、')]
    ]);
    if (yushangStatus) {
      yushangAddGroup('分类与质量', [
        ['分类状态', yushangStatus], ['主题', yushangTopics.length ? yushangCodeList(yushangTopics) : '—'],
        ['板块', yushangSectors.length ? yushangCodeList(yushangSectors) : '—'], ['题材', yushangThemes.length ? yushangCodeList(yushangThemes) : '—'],
        ['事件类型', typeof yushangEvent === 'string' && yushangEvent ? yushangCodeList([yushangEvent]) : '—'],
        ['校验提示', yushangQuality.childNodes.length ? yushangQuality : null],
        ['重要度', Number.isFinite(yushangImportance) ? `${yushangImportance}/5` : null],
        ['AI 原评分', Number.isFinite(yushangRawImportance) && yushangRawImportance !== yushangImportance ? `${yushangRawImportance}/5` : null],
        ['财经相关度', Number.isFinite(yushangRelevance) ? yushangPercents.format(yushangRelevance) : null],
        ['情绪', Number.isFinite(yushangSentiment) ? `${yushangSentiment > 0 ? '+' : ''}${yushangSentiment}` : null]
      ]);
      const yushangRingName = {cn:'A 股核心', us:'外盘 · 美股', hk:'外盘 · 港股', macro:'全球宏观'};
      const yushangHold = {no_sector:'缺少行业依据', no_market:'缺少市场依据', ambiguous_market:'市场归属冲突', promo:'推广内容',non_finance:'非财经',unclassified:'缺少分类依据',unannotated:'待标注'};
      const yushangRadar = yushangItem.radar_eligible === true ? yushangRingName[yushangItem.radar_market] :
        yushangItem.radar_eligible === false ? '未上雷达 · '+(yushangHold[yushangItem.radar_basis]||'待核对') : null;
      yushangAddGroup('市场与证券', [
        ['雷达分区',yushangRadar], ['原生市场', yushangSharedMarkets.length ? yushangCodeList(yushangSharedMarkets) : null],
        ['影响市场', yushangImpacts.childNodes.length ? yushangImpacts : null],
        ['AI 标注证券', yushangStrings(yushangItem.ai_tickers).join('、')]
      ]);
    } else {
      yushangAddGroup(yushangHasResult ? '旧版标注 · 未经分类校验' : '市场与证券', [
        ['关联市场', yushangSharedMarkets.length ? yushangCodeList(yushangSharedMarkets) : null],
        ['AI 标注行业', yushangStrings(yushangItem.ai_sectors).join('、')], ['AI 标注证券', yushangStrings(yushangItem.ai_tickers).join('、')],
        ['重要度', Number.isFinite(yushangImportance) ? `${yushangImportance}/5` : null]
      ]);
    }
    return yushangRows.childElementCount ? yushangRows : null;
  }

  const yushangPercents = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });

  function yushangExternalLink(yushangValue, yushangLabel) {
    const yushangURL = yushangSafeLink(yushangValue);
    if (!yushangURL) return null;
    const yushangLink = yushangEl('a', 'yushang-external-link', yushangLabel);
    yushangLink.href = yushangURL.href;
    yushangLink.target = '_blank';
    yushangLink.rel = 'noopener noreferrer';
    yushangLink.append(yushangIcon('external'));
    return yushangLink;
  }

  function yushangArticle(yushangItem, yushangTimeline = false) {
    const yushangArticleNode = yushangEl('article', 'yushang-article');
    const yushangTimestamp = Date.parse(yushangItem.published_at);
    const yushangWhen = !Number.isFinite(yushangTimestamp) ? '—' : yushangTimeline ? yushangTime(yushangItem.published_at) : yushangShortClock.format(yushangTimestamp);
    const yushangTimeNode = yushangEl('time', 'yushang-news-time yushang-mono', yushangWhen);
    if (Number.isFinite(yushangTimestamp)) yushangTimeNode.dateTime = yushangItem.published_at;
    const yushangDetails = yushangEl('div', 'yushang-article-details');
    const yushangTitle = yushangText(yushangItem.title);
    const yushangSource = yushangText(yushangItem.source?.name);
    const yushangStatus = yushangClassificationNames.get(yushangItem.classification_status);
    const yushangHasResult = yushangItem.annotation_source === 'collector_ai' || !!yushangItem.ai_summary
      || !!yushangItem.ai_annotation || ['unclassified', 'non_finance'].includes(yushangItem.classification_status);
    const yushangTranslation = yushangStatus && typeof yushangItem.title_zh === 'string' ? yushangItem.title_zh.trim() : '';
    const yushangTranslated = !!yushangTranslation && yushangTranslation !== yushangTitle;
    const yushangDisplayTitle = yushangTranslated ? yushangTranslation : yushangTitle;
    const yushangActions = yushangEl('div', 'yushang-actions');
    if (yushangTimeline) {
      yushangDetails.append(yushangEl('h3', '', yushangDisplayTitle), yushangEl('p', 'yushang-article-meta', yushangTranslated ? `${yushangSource} · AI 译题` : yushangSource));
    }
    else if (typeof yushangItem.story_id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(yushangItem.story_id)) {
      const yushangStoryLabel = yushangItem.story_count > 1 ? `事件详情 · ${yushangNum(yushangItem.story_count)} 篇` : '事件详情';
      const yushangStoryButton = yushangButton(yushangStoryLabel, () => { void yushangOpenStory(yushangItem); }, 'yushang-quiet yushang-inline-action');
      yushangStoryButton.setAttribute('aria-haspopup', 'dialog');
      yushangStoryButton.setAttribute('aria-label', `${yushangStoryLabel}：${yushangTitle}`);
      yushangActions.append(yushangStoryButton);
    }
    if (yushangTranslated) yushangDetails.append(yushangEl('p', 'yushang-news-original', `原标题：${yushangTitle}`));
    if (yushangItem.summary) {
      const yushangSummary = yushangEl('p', 'yushang-news-summary');
      yushangSummary.append(yushangEl('span', 'yushang-caption', '来源摘要'), ` ${yushangItem.summary}`);
      yushangDetails.append(yushangSummary);
    }
    if (yushangItem.ai_summary) {
      const yushangSummary = yushangEl('p', 'yushang-news-summary');
      yushangSummary.append(yushangEl('span', 'yushang-article-ai', 'AI 摘要'), ` ${yushangItem.ai_summary}`);
      yushangDetails.append(yushangSummary);
    }
    if (yushangItem.is_original) yushangDetails.append(yushangEl('p', 'yushang-caption yushang-news-original', '事件代表'));
    const yushangFacts = yushangArticleFacts(yushangItem, yushangStatus, yushangHasResult);
    if (yushangFacts) yushangDetails.append(yushangFacts);
    if (yushangItem.ai_annotation && typeof yushangItem.ai_annotation === 'object') {
      const yushangRaw = yushangEl('details', 'yushang-news-raw');
      yushangRaw.append(yushangEl('summary', '', 'AI 原始标注（仅供核对）'));
      yushangRaw.addEventListener('toggle', () => {
        if (yushangRaw.open && yushangRaw.childElementCount === 1) {
          const yushangJson = yushangEl('pre', '', JSON.stringify(yushangItem.ai_annotation, null, 2));
          yushangJson.tabIndex = 0;
          yushangRaw.append(yushangJson);
        }
      });
      yushangDetails.append(yushangRaw);
    }
    if (!yushangTimeline && typeof yushangItem.id === 'string' && yushangItem.id) {
      const yushangIsQueued = yushangQueued.has(yushangItem.id);
      const yushangQueue = yushangButton(yushangIsQueued ? '已提交标注' : '标注此条', async () => {
        if (!yushangFresh || yushangActionBusy || yushangQueue.disabled) return;
        if (!window.confirm(`标注「${yushangText(yushangItem.title)}」？标题和摘要将发给已配置的模型，可能计费。`)) return;
        yushangQueue.disabled = true;
        yushangQueue.dataset.queued = 'true';
        try {
          await yushangRequest('/admin/api/ai', { action: 'queue', id: yushangItem.id });
          yushangQueued.add(yushangItem.id);
          yushangQueue.textContent = '已提交标注';
          yushangQueue.setAttribute('aria-label', `已提交标注：${yushangText(yushangItem.title)}`);
          yushangNotify('已提交单条标注。处理结果请查看「标注任务」。');
          await yushangAfterAction();
        } catch (yushangError) {
          yushangQueue.dataset.queued = 'false';
          yushangRenderControls();
          yushangNotify(yushangError.message, true);
        }
      }, 'yushang-quiet yushang-inline-action', !yushangFresh || yushangActionBusy || yushangIsQueued || yushangHasResult);
      yushangQueue.dataset.queueAction = '';
      yushangQueue.dataset.blocked = String(yushangHasResult);
      yushangQueue.dataset.queued = String(yushangIsQueued);
      if (!yushangHasResult) {
        yushangQueue.setAttribute('aria-label', `${yushangQueue.textContent}：${yushangText(yushangItem.title)}`);
        yushangActions.append(yushangQueue);
      }
    }
    const yushangOriginal = yushangExternalLink(yushangItem.source?.url, '原文');
    if (yushangOriginal) {
      yushangOriginal.setAttribute('aria-label', `原文：${yushangText(yushangItem.title)}（新窗口）`);
      yushangActions.append(yushangOriginal);
    }
    if (yushangTimeline) yushangArticleNode.append(yushangTimeNode, yushangDetails, yushangActions);
    else {
      const yushangEntry = yushangEl('details', 'yushang-news-entry');
      const yushangSummary = yushangEl('summary');
      const yushangHeadline = yushangEl('span');
      yushangHeadline.append(yushangEl('span', 'yushang-entry-title', yushangDisplayTitle));
      const yushangMeta = yushangEl('span', 'yushang-entry-meta');
      if (yushangStatus) {
        const yushangFlags = yushangStrings(yushangItem.classification_flags);
        const yushangStatusBadge = yushangBadge(yushangStatus, yushangFlags.length || yushangItem.classification_status === 'unclassified' ? 'attention' : '');
        if (yushangFlags.length) yushangStatusBadge.title = '展开查看校验提示';
        yushangMeta.append(yushangStatusBadge);
        const yushangPreviewCodes = [...new Set(['topic', 'sector', 'theme'].flatMap((yushangKind) => yushangCodesFor(yushangItem, yushangKind).slice(0, 1)))];
        if (yushangPreviewCodes.length) yushangMeta.append(yushangCodeList(yushangPreviewCodes.slice(0, 2)));
      }
      if (Number.isFinite(yushangItem.importance)) {
        const yushangScore = yushangEl('span', 'yushang-entry-score', `重要度 ${yushangItem.importance}/5`);
        if (yushangItem.importance >= 4) yushangScore.dataset.tone = 'attention';
        yushangMeta.append(yushangScore);
      }
      if (yushangTranslated) yushangMeta.append(yushangEl('span', 'yushang-article-ai', 'AI 译题'));
      if (yushangMeta.childElementCount) yushangHeadline.append(yushangMeta);
      yushangSummary.append(yushangTimeNode, yushangHeadline, yushangEl('span', 'yushang-entry-source', yushangSource));
      if (yushangActions.childElementCount) yushangDetails.append(yushangActions);
      yushangEntry.append(yushangSummary, yushangDetails);
      yushangArticleNode.classList.add('yushang-news-row');
      yushangArticleNode.append(yushangEntry);
    }
    return yushangArticleNode;
  }

  async function yushangOpenStory(yushangSelected) {
    const yushangSequence = ++yushangStorySequence;
    const yushangRoot = yushangGet('story-content');
    yushangRoot.replaceChildren(yushangEmpty('正在读取事件时间线…'));
    yushangGet('story-title').textContent = yushangSelected.story_title || '事件详情';
    if (!yushangStoryDialog.open) yushangStoryDialog.showModal();
    try {
      const yushangStory = await yushangRequest(`/admin/api/stories/${encodeURIComponent(yushangSelected.story_id)}`);
      if (yushangSequence !== yushangStorySequence || !yushangStoryDialog.open) return;
      yushangGet('story-title').textContent = yushangStory.title || '事件详情';
      const yushangEntries = yushangList(yushangStory.items);
      const yushangMeta = yushangEl('p', 'yushang-caption', `${yushangNum(yushangStory.item_count)} 篇报道 · ${yushangNum(yushangStory.source_count)} 个来源 · 按发布时间从早到晚`);
      const yushangTimeline = yushangEl('div', 'yushang-news-list yushang-story-timeline');
      yushangTimeline.append(...yushangEntries.map((yushangItem) => yushangArticle(yushangItem.id === yushangSelected.id
        ? { ...yushangItem, ...yushangSelected } : yushangItem, true)));
      yushangRoot.replaceChildren(yushangMeta, yushangEntries.length ? yushangTimeline : yushangEmpty('该事件暂无可展示的报道。'));
      if (yushangStory.items_truncated) yushangRoot.append(yushangEl('p', 'yushang-note yushang-results', '事件报道较多；只显示接口返回的前 200 条。'));
    } catch (yushangError) {
      if (yushangSequence === yushangStorySequence && yushangStoryDialog.open) yushangRoot.replaceChildren(yushangAlert(yushangError.message));
    }
  }

  yushangStoryDialog.addEventListener('close', () => { yushangStorySequence += 1; });

  function yushangBindQuery(yushangName, yushangLoading, yushangRun) {
    const yushangForm = yushangGet(`${yushangName}-form`);
    const yushangInput = yushangGet(`${yushangName}-query`);
    const yushangRoot = yushangGet(`${yushangName}-results`);
    let yushangSequence = 0;
    yushangForm.addEventListener('submit', async (yushangEvent) => {
      yushangEvent.preventDefault();
      const yushangCurrent = ++yushangSequence;
      yushangRoot.setAttribute('aria-busy', 'true');
      yushangRoot.replaceChildren(yushangEmpty(yushangLoading));
      try {
        const yushangResult = await yushangRun(yushangInput.value.trim());
        if (yushangCurrent === yushangSequence) yushangRoot.replaceChildren(...yushangResult);
      } catch (yushangError) {
        if (yushangCurrent === yushangSequence) yushangRoot.replaceChildren(yushangAlert(yushangError.message));
      } finally {
        if (yushangCurrent === yushangSequence) yushangRoot.removeAttribute('aria-busy');
      }
    });
  }

  const yushangNewsForm = yushangGet('news-form');
  const yushangNewsExtra = yushangGet('news-extra');
  const yushangNewsMore = yushangGet('news-more');
  const yushangNewsAdvancedForm = yushangGet('news-extra-form');
  const yushangExtraKeys = [...yushangNewsAdvancedForm.elements].map((yushangField) => yushangField.name).filter(Boolean);
  const yushangClassificationKeys = ['topic', 'theme', 'event_type', 'classification_status', 'min_importance'];
  let yushangNewsAdvanced = new FormData();
  let yushangTaxonomyTask = null;
  let yushangTaxonomyReady = false;

  function yushangSyncClassificationFilters() {
    const yushangEnabled = yushangClassificationAvailable();
    const yushangFieldset = yushangGet('news-classification-fields');
    if (yushangFieldset.disabled === !yushangEnabled) return;
    yushangFieldset.disabled = !yushangEnabled;
    yushangFieldset.hidden = !yushangEnabled;
    const yushangSector = yushangGet('news-sector-field');
    const yushangInput = yushangSector.querySelector('input');
    yushangGet('news-sector-label').textContent = yushangEnabled ? '板块' : '行业';
    yushangInput.placeholder = yushangEnabled ? '编码或中文名' : '如 半导体';
    if (yushangEnabled) yushangGet('news-taxonomy-fields').insertBefore(yushangSector, yushangGet('news-taxonomy-fields').children[1]);
    else {
      const yushangAnnotation = yushangGet('news-annotation-field');
      yushangAnnotation.before(yushangSector);
      const yushangHadClassification = yushangClassificationKeys.some((yushangKey) => yushangNewsAdvanced.get(yushangKey));
      yushangClassificationKeys.forEach((yushangKey) => {
        yushangNewsAdvanced.delete(yushangKey);
        yushangNewsAdvancedForm.elements.namedItem(yushangKey).value = '';
      });
      yushangTaxonomyReady = false;
      yushangTaxonomyTask = null;
      yushangTaxonomyLabels.clear();
      for (const yushangKind of ['topic', 'sector', 'theme', 'event']) yushangGet(`news-${yushangKind}-options`).replaceChildren();
      if (yushangHadClassification || yushangNewsSequence) void yushangSearchNews();
    }
  }

  function yushangLoadTaxonomy() {
    if (!yushangFresh || !yushangClassificationAvailable() || yushangTaxonomyReady || yushangTaxonomyTask) return yushangTaxonomyTask;
    const yushangNote = yushangGet('news-taxonomy-note');
    yushangNote.textContent = '正在读取分类选项…';
    yushangNote.hidden = false;
    const yushangTask = yushangRequest('/admin/api/taxonomy').then((yushangData) => {
      if (yushangTaxonomyTask !== yushangTask) return;
      if (!yushangData?.labels || typeof yushangData.labels !== 'object' || Array.isArray(yushangData.labels)
        || !Array.isArray(yushangData.event_types)) throw new Error('分类字典格式不兼容。');
      for (const [yushangCode, yushangLabel] of Object.entries(yushangData.labels)) {
        if (typeof yushangLabel === 'string' && yushangLabel.trim()) yushangTaxonomyLabels.set(yushangCode, yushangLabel);
      }
      const yushangEvents = [];
      for (const yushangEvent of yushangData.event_types) {
        const yushangCode = typeof yushangEvent === 'string' ? yushangEvent : yushangEvent?.code;
        if (typeof yushangCode !== 'string' || !yushangCode) continue;
        if (typeof yushangEvent?.label === 'string' && yushangEvent.label.trim()) yushangTaxonomyLabels.set(yushangCode, yushangEvent.label);
        yushangEvents.push(yushangCode);
      }
      for (const [yushangKind, yushangCodes] of [
        ...['topic', 'sector', 'theme'].map((yushangKind) => [yushangKind, [...yushangTaxonomyLabels.keys()].filter((yushangCode) => yushangCode.startsWith(`${yushangKind}.`))]),
        ['event', [...new Set(yushangEvents)]]
      ]) {
        yushangGet(`news-${yushangKind}-options`).replaceChildren(...yushangCodes.map((yushangCode) => {
          const yushangOption = yushangEl('option');
          yushangOption.value = yushangTaxonomyLabel(yushangCode);
          if (yushangOption.value !== yushangCode) yushangOption.label = yushangCode;
          yushangOption.dataset.code = yushangCode;
          return yushangOption;
        }));
      }
      document.querySelectorAll('[data-news-classification-code]').forEach((yushangLabel) => {
        yushangLabel.textContent = yushangTaxonomyLabel(yushangLabel.dataset.newsClassificationCode);
      });
      yushangTaxonomyReady = true;
      yushangNote.hidden = true;
    }).catch(() => {
      if (yushangTaxonomyTask === yushangTask) yushangNote.textContent = '暂未读到分类选项；仍可输入编码，板块也可输入中文名。';
    }).finally(() => {
      if (yushangTaxonomyTask === yushangTask) yushangTaxonomyTask = null;
    });
    yushangTaxonomyTask = yushangTask;
    return yushangTask;
  }

  yushangNewsMore.addEventListener('click', () => {
    void yushangLoadTaxonomy();
    for (const yushangKey of yushangExtraKeys) {
      const yushangField = yushangNewsAdvancedForm.elements.namedItem(yushangKey);
      if (yushangField.type === 'checkbox') yushangField.checked = yushangNewsAdvanced.has(yushangKey);
      else {
        yushangField.value = yushangNewsAdvanced.get(yushangKey) ?? '';
        yushangField.setCustomValidity('');
      }
    }
    yushangNewsExtra.showModal();
  });
  const yushangNewsPagers = ['', 'top-'].map((yushangPosition) => ({
    panel: yushangGet(`news-${yushangPosition}pages`), label: yushangGet(`news-${yushangPosition}page`),
    prev: yushangGet(`news-${yushangPosition}prev`), next: yushangGet(`news-${yushangPosition}next`)
  }));
  let yushangNewsSequence = 0;
  let yushangNewsCurrent = { params: new URLSearchParams(), cursors: [''], first: null, page: 0, next: '' };

  function yushangGroupNews(yushangItems) {
    const yushangRows = yushangEl('div', 'yushang-news-list');
    let yushangCurrentDate = null;
    let yushangDay;
    for (const yushangItem of yushangItems) {
      const yushangTimestamp = Date.parse(yushangItem.published_at);
      const yushangLabel = Number.isFinite(yushangTimestamp) ? yushangDate.format(yushangTimestamp) : '发布时间未知';
      if (yushangCurrentDate !== yushangLabel) {
        const yushangGroup = yushangEl('div', 'yushang-news-group');
        const yushangDateHeading = yushangEl('h2', 'yushang-news-date', yushangLabel);
        if (Number.isFinite(yushangTimestamp)) yushangDateHeading.title = '北京时间';
        yushangDay = yushangEl('div', 'yushang-news-day');
        yushangGroup.append(yushangDateHeading, yushangDay);
        yushangRows.append(yushangGroup);
        yushangCurrentDate = yushangLabel;
      }
      yushangDay.append(yushangArticle(yushangItem));
    }
    return yushangRows;
  }

  async function yushangLoadNews(yushangQuery, yushangPage, yushangMoveFocus = false) {
    const yushangSequence = ++yushangNewsSequence;
    const yushangParams = new URLSearchParams(yushangQuery.params);
    yushangParams.set('limit', '50');
    if (yushangQuery.cursors[yushangPage]) yushangParams.set('cursor', yushangQuery.cursors[yushangPage]);
    const yushangRoot = yushangGet('news-results');
    const yushangStatus = yushangGet('news-status');
    yushangStatus.textContent = '正在读取本机报道…';
    yushangRoot.setAttribute('aria-busy', 'true');
    yushangNewsPagers.forEach((yushangPager) => {
      yushangPager.prev.disabled = true;
      yushangPager.next.disabled = true;
    });
    try {
      const yushangResult = yushangPage === 0 && yushangQuery.first ? yushangQuery.first : await yushangRequest(`/admin/api/news?${yushangParams}`);
      if (yushangSequence !== yushangNewsSequence) return;
      if (!Array.isArray(yushangResult?.items)) throw new Error('本机接口未返回有效的报道列表。');
      const yushangItems = yushangResult.items;
      yushangNewsCurrent = { params: yushangQuery.params, cursors: yushangQuery.cursors, first: yushangPage === 0 ? yushangResult : yushangQuery.first, page: yushangPage,
        next: yushangResult.has_more && typeof yushangResult.next_cursor === 'string' ? yushangResult.next_cursor : '' };
      const yushangFilterCount = [...yushangQuery.params.keys()].length;
      const yushangAdvancedCount = yushangExtraKeys.filter((yushangKey) => yushangQuery.params.has(yushangKey)).length;
      const yushangCountBadge = yushangGet('news-more-count');
      yushangCountBadge.hidden = yushangAdvancedCount === 0;
      yushangCountBadge.textContent = yushangNum(yushangAdvancedCount);
      yushangGet('news-clear').hidden = yushangFilterCount === 0;
      yushangGet('news-filter-status').textContent = yushangFilterCount ? `${yushangFilterCount} 项筛选${yushangQuery.params.has('originals') ? ' · 每个事件仅显示代表条目' : ''}` : '';
      yushangStatus.textContent = `本页 ${yushangNum(yushangItems.length)} 条报道`;
      yushangRoot.replaceChildren(yushangItems.length ? yushangGroupNews(yushangItems) : yushangEmpty(yushangFilterCount ? '没有匹配的报道。可调整筛选后再搜索。' : '本机尚未收录报道。'));
      yushangNewsPagers.forEach((yushangPager) => {
        yushangPager.label.textContent = `第 ${yushangNum(yushangPage + 1)} 页`;
        yushangPager.panel.hidden = !yushangNewsCurrent.next && yushangPage === 0;
      });
      if (yushangMoveFocus && yushangTab === 'news') {
        yushangStatus.scrollIntoView({ block: 'start' });
        yushangStatus.focus({ preventScroll: true });
      }
    } catch (yushangError) {
      if (yushangSequence !== yushangNewsSequence) return;
      yushangStatus.textContent = '报道读取失败';
      yushangGet('news-filter-status').textContent = '';
      yushangGet('news-clear').hidden = yushangQuery.params.size === 0;
      yushangNewsPagers.forEach((yushangPager) => { yushangPager.panel.hidden = true; });
      yushangRoot.replaceChildren(yushangAlert(yushangError.message), yushangButton('重试', () => { void yushangLoadNews(yushangQuery, yushangPage); }));
    } finally {
      if (yushangSequence === yushangNewsSequence) {
        yushangRoot.removeAttribute('aria-busy');
        yushangNewsPagers.forEach((yushangPager) => {
          yushangPager.prev.disabled = yushangNewsCurrent.page === 0;
          yushangPager.next.disabled = !yushangNewsCurrent.next;
        });
      }
    }
  }

  function yushangFilterCode(yushangField, yushangValue) {
    if (!yushangClassificationAvailable()) return yushangValue;
    const yushangOptions = { topic: 'topic', sector: 'sector', theme: 'theme', event_type: 'event' };
    if (!Object.hasOwn(yushangOptions, yushangField)) return yushangValue;
    return [...yushangGet(`news-${yushangOptions[yushangField]}-options`).options]
      .find((yushangOption) => yushangOption.value === yushangValue)?.dataset.code ?? yushangValue;
  }

  function yushangSearchNews() {
    const yushangParams = new URLSearchParams();
    for (const [yushangKey, yushangValue] of [...new FormData(yushangNewsForm), ...yushangNewsAdvanced]) {
      if (!yushangClassificationAvailable() && yushangClassificationKeys.includes(yushangKey)) continue;
      if (typeof yushangValue === 'string' && yushangValue.trim()) yushangParams.set(yushangKey, yushangFilterCode(yushangKey, yushangValue.trim()));
    }
    return yushangLoadNews({ params: yushangParams, cursors: [''] }, 0);
  }

  yushangNewsAdvancedForm.querySelectorAll('[name="topic"], [name="theme"], [name="event_type"]').forEach((yushangField) => {
    yushangField.addEventListener('input', () => yushangField.setCustomValidity(''));
  });
  yushangNewsAdvancedForm.addEventListener('submit', (yushangEvent) => {
    yushangEvent.preventDefault();
    if (yushangClassificationAvailable()) {
      for (const yushangKey of ['topic', 'theme', 'event_type']) {
        const yushangField = yushangNewsAdvancedForm.elements.namedItem(yushangKey);
        const yushangValue = yushangFilterCode(yushangKey, yushangField.value.trim());
        if (yushangValue && !/^[A-Za-z0-9_.-]+$/.test(yushangValue)) {
          yushangField.setCustomValidity('请选择匹配的分类名称，或输入完整分类编码。');
          yushangField.reportValidity();
          return;
        }
      }
    }
    yushangNewsAdvanced = new FormData(yushangNewsAdvancedForm);
    yushangNewsExtra.close();
    void yushangSearchNews();
  });
  yushangNewsForm.addEventListener('submit', (yushangEvent) => { yushangEvent.preventDefault(); void yushangSearchNews(); });
  yushangNewsForm.addEventListener('reset', () => {
    yushangNewsAdvanced = new FormData();
    queueMicrotask(yushangSearchNews);
  });
  yushangNewsPagers.forEach((yushangPager) => {
    yushangPager.prev.addEventListener('click', () => {
      if (yushangNewsCurrent.page > 0) void yushangLoadNews(yushangNewsCurrent, yushangNewsCurrent.page - 1, true);
    });
    yushangPager.next.addEventListener('click', () => {
      const { page: yushangPage, next: yushangNext, cursors: yushangCursors } = yushangNewsCurrent;
      if (yushangNext) void yushangLoadNews({ ...yushangNewsCurrent, cursors: [...yushangCursors.slice(0, yushangPage + 1), yushangNext] }, yushangPage + 1, true);
    });
  });

  const yushangCalendarForm = yushangGet('calendar-form');
  const yushangCalendarMarkets = { cn: '中国', hk: '香港', us: '美国', global: '全球宏观' };
  const yushangCalendarCategories = { macro: '宏观', holiday: '休市', equity: '新股', unlock: '限售解禁', earnings: '财报' };
  const yushangCalendarStates = { scheduled: '待公布', released: '已发布', canceled: '已取消' };
  const yushangCalendarCoverage = { local: '本机导入', cn_holiday: '中国休市', cn_macro_nbs: '中国宏观', global_macro: '全球宏观', cn_ipo: '新股发行', cn_unlock: '限售解禁', cn_earnings: '财报', requested_scope: '所选范围', hk_us_market: '港股及美股' };
  let yushangCalendarSequence = 0;
  function yushangCalendarValue(yushangValue) {
    return Number.isFinite(yushangValue) ? yushangNumbers.format(yushangValue) : yushangText(yushangValue);
  }

  yushangCalendarForm.addEventListener('submit', async (yushangEvent) => {
    yushangEvent.preventDefault();
    const yushangSequence = ++yushangCalendarSequence;
    const yushangParams = new URLSearchParams({ limit: '60' });
    for (const [yushangKey, yushangValue] of new FormData(yushangCalendarForm)) {
      if (yushangValue) yushangParams.set(yushangKey, yushangValue);
    }
    const yushangRoot = yushangGet('calendar-results');
    yushangRoot.setAttribute('aria-busy', 'true');
    yushangRoot.replaceChildren(yushangEmpty('正在加载财经日历…'));
    try {
      const yushangResult = await yushangRequest(`/admin/api/calendar?${yushangParams}`);
      if (yushangSequence !== yushangCalendarSequence) return;
      const yushangItems = yushangList(yushangResult.items);
      const yushangNodes = [];
      const yushangCoverage = Object.entries(yushangResult.coverage || {}).filter(([, yushangInfo]) => yushangInfo?.status !== 'ok');
      if (yushangCoverage.length) {
        const yushangDetails = yushangEl('details', 'yushang-coverage');
        yushangDetails.open = !yushangItems.length;
        yushangDetails.append(yushangEl('summary', '', '部分日程覆盖有限'));
        const yushangNotes = yushangEl('ul', 'yushang-list');
        yushangCoverage.forEach(([yushangKey, yushangInfo]) => yushangNotes.append(yushangEl('li', '', `${yushangCalendarCoverage[yushangKey] || yushangKey} · ${yushangInfo?.reason || '来源覆盖有限'}`)));
        yushangDetails.append(yushangNotes);
        yushangNodes.push(yushangDetails);
      }
      if (yushangResult.window?.from && yushangResult.window?.to) yushangNodes.push(yushangEl('p', 'yushang-caption', `${yushangTime(yushangResult.window.from)} 至 ${yushangTime(yushangResult.window.to)}（北京时间）${yushangResult.truncated ? ' · 已达到 60 条上限' : ''}`));
      yushangNodes.push(yushangItems.length ? yushangTable('财经日历', ['时间（北京时间）', '事件 / 来源', '市场', '分类', '状态', '实际 / 预期 / 前值'], yushangItems.map((yushangItem) => {
        const yushangTitle = yushangEl('div', 'yushang-cell-primary');
        yushangTitle.append(yushangEl('strong', '', yushangText(yushangItem.title)));
        const yushangSource = yushangExternalLink(yushangItem.source_url, yushangText(yushangItem.source_name));
        if (yushangSource) yushangTitle.append(yushangSource);
        else if (yushangItem.source_name) yushangTitle.append(yushangEl('small', 'yushang-sub', yushangItem.source_name));
        if (yushangItem.notes || yushangItem.symbol) yushangTitle.append(yushangEl('small', 'yushang-sub', [yushangItem.symbol, yushangItem.notes].filter(Boolean).join(' · ')));
        const yushangTimeLabel = yushangTime(yushangItem.scheduled_at);
        return [yushangMono(yushangItem.date_only ? `${yushangTimeLabel.split(/\s/)[0]}（日期）` : yushangTimeLabel), yushangTitle, yushangCalendarMarkets[yushangItem.market] || yushangText(yushangItem.market),
          yushangCalendarCategories[yushangItem.calendar_category] || yushangText(yushangItem.calendar_category), yushangBadge(yushangCalendarStates[yushangItem.status] || yushangText(yushangItem.status)),
          yushangMono([yushangItem.actual_value, yushangItem.forecast_value, yushangItem.previous_value].map(yushangCalendarValue).join(' / '))];
      })) : yushangEmpty('当前范围没有返回可展示的日程。'));
      yushangRoot.replaceChildren(...yushangNodes);
    } catch (yushangError) {
      if (yushangSequence === yushangCalendarSequence) yushangRoot.replaceChildren(yushangAlert(yushangError.message));
    } finally {
      if (yushangSequence === yushangCalendarSequence) yushangRoot.removeAttribute('aria-busy');
    }
  });

  yushangBindQuery('quotes', '正在获取行情快照…', async (yushangQuery) => {
    const yushangSymbols = yushangQuery.split(/[,，]/).map((yushangSymbol) => yushangSymbol.trim());
    if (!yushangSymbols.length || yushangSymbols.length > 50 || yushangSymbols.some((yushangSymbol) => !/^[a-z0-9.]{1,18}$/i.test(yushangSymbol))) {
      throw new Error('请输入 1–50 个有效证券代码，用逗号分隔，例如 sh600519、sz300750（输入时用逗号）。');
    }
    const yushangResult = await yushangRequest(`/admin/api/quotes?${new URLSearchParams({ symbols: yushangSymbols.join(',') })}`);
    const yushangQuotes = yushangList(yushangResult.quotes);
    const yushangMissing = yushangList(yushangResult.missing);
    const yushangContents = [];
    if (yushangMissing.length) yushangContents.push(yushangAlert(`未返回：${yushangMissing.map(yushangText).join('、')}`));
    if (!yushangQuotes.length) return [...yushangContents, yushangEmpty('未取得所查证券的可用快照。')];
    yushangContents.push(yushangEl('p', 'yushang-note', `取数时间（北京时间）：${yushangTime(yushangResult.updated_at)}${yushangResult.stale ? ' · 部分报价可能滞后、处于休市状态或未返回' : ''}`));
    yushangContents.push(yushangTable('行情快照', ['证券', '价格', '涨跌幅', '昨收', '报价时间（北京时间）', '时效'], yushangQuotes.map((yushangQuote) => {
      const yushangSymbol = yushangEl('div', 'yushang-cell-primary');
      yushangSymbol.append(yushangEl('strong', '', yushangText(yushangQuote.name)), yushangEl('small', 'yushang-sub yushang-mono', yushangText(yushangQuote.symbol)));
      const yushangChange = yushangQuote.change_percent;
      const yushangChangeText = Number.isFinite(yushangChange) ? `${yushangChange > 0 ? '+' : ''}${yushangPrices.format(yushangChange)}%` : '—';
      return [yushangSymbol, yushangMono(Number.isFinite(yushangQuote.price) ? `${yushangPrices.format(yushangQuote.price)} ${yushangText(yushangQuote.currency)}` : '—'),
        yushangEl('span', `yushang-mono ${yushangChange > 0 ? 'yushang-up' : yushangChange < 0 ? 'yushang-down' : ''}`, yushangChangeText),
        yushangMono(Number.isFinite(yushangQuote.prev_close) ? yushangPrices.format(yushangQuote.prev_close) : '—'), yushangMono(yushangTime(yushangQuote.quote_time)),
        yushangBadge(yushangQuote.stale ? '非实时' : '近期快照', yushangQuote.stale ? 'gold' : '')];
    })));
    return yushangContents;
  });

  function yushangChangePause(yushangPaused, yushangMessage = '') {
    if (!yushangState || !yushangFresh || yushangActionBusy || yushangState.paused === yushangPaused) return;
    const yushangTextValue = yushangPaused ? '暂停采集？不再发起新的采集请求。' : '恢复采集？所有已启用来源将按配置轮询。';
    if ((!yushangPaused || yushangSharedCollection()) && !window.confirm(`${yushangTextValue}${yushangCollectionImpact()}`)) return;
    void yushangMutate('pause', { paused: yushangPaused }, yushangMessage || (yushangPaused ? '已暂停新采集请求。' : '已恢复调度。'));
  }
  yushangGet('pause').addEventListener('click', () => yushangChangePause(!yushangState?.paused));
  yushangGet('backup').addEventListener('click', () => {
    if (yushangActionBusy || !yushangFresh || !window.confirm('在此实例的本机数据目录创建 SQLite 备份？')) return;
    const yushangRoot = yushangGet('backup-result');
    yushangRoot.replaceChildren(yushangEmpty('正在创建备份…'));
    void yushangMutate('backup', {}, '', {
      done: (yushangResult) => {
        yushangRoot.replaceChildren(yushangEmpty(`本机备份已创建：${yushangText(yushangResult.name)}`));
        yushangNotify('本机备份已创建。');
      },
      fail: (yushangMessage) => { yushangRoot.replaceChildren(yushangAlert(`备份失败：${yushangMessage}`)); }
    });
  });

  // These are local admin endpoints; the issued data Key is never used by this page.
  const yushangManagement = {
    briefing: { data: null, fresh: false, busy: false, sequence: 0 },
    keys: { data: null, fresh: false, busy: false, sequence: 0 },
    push: { data: null, fresh: false, busy: false, task: null, timer: 0, delay: 5000 },
    updates: { data: null, fresh: false, busy: false, task: null, timer: 0, delay: 2000, upgrading: false, reload: false },
  };
  const yushangBriefTypes = new Map([['premarket', '早报'], ['midday', '午报'], ['postmarket', '晚报']]);
  const yushangBriefStatuses = new Map([
    ['ok', '已生成'], ['success', '已生成'], ['ready', '已生成'], ['generated', '已生成'], ['evidence', '仅存核对资料'],
    ['interrupted', '已中断'], ['pending', '等待生成'], ['running', '生成中'], ['error', '生成失败'], ['failed', '生成失败'], ['skipped', '已跳过']
  ]);
  const YUSHANG_BRIEF_RECEIPT_POLL_MS = 8 * 60 * 1000;
  const YUSHANG_BRIEF_RECEIPTS = 'yushang-brief-receipts';
  const yushangBriefDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
  const yushangBriefCost = '相关报道与行情会发送给模型服务商，可能多次计费。超时重试额度由同一期共用，最多额外重试 5 次；服务商余额或额度不足会直接失败。简报不受本机非简报日预算限制，也不占用该预算。';
  const yushangBriefDrafts = new Map();
  const yushangBriefDialog = yushangGet('briefing-dialog');
  const yushangBriefRetryDialog = yushangGet('briefing-retry-dialog');
  const yushangBriefRetryTracking = yushangReadBriefReceipts();
  let yushangBriefRetryChoice = null;
  let yushangBriefRetrySubmitting = null;
  let yushangBriefRetryTimer = 0;
  const yushangBriefFields = Object.fromEntries(['enabled', 'time', 'prompt', 'model'].map((yushangField) => [yushangField, yushangGet(`briefing-${yushangField}`)]));
  const yushangKeyDialog = yushangGet('key-dialog');
  const yushangKeySecret = yushangGet('key-secret');
  const yushangConfirmDialog = yushangGet('manage-confirm');
  let yushangBriefType = '';
  let yushangBriefBase = null;
  let yushangBriefModels = new Map();
  let yushangBriefModelsState = '';
  let yushangBriefModelsSequence = 0;
  let yushangConfirmAction = null;
  let yushangKeyRevealSequence = 0;

  function yushangManageError(yushangId, yushangMessage = '') {
    const yushangNode = yushangGet(yushangId);
    yushangNode.textContent = yushangMessage;
    yushangNode.hidden = !yushangMessage;
  }

  function yushangCanManage(yushangPage) {
    const yushangPageState = yushangManagement[yushangPage];
    return yushangFresh && !!yushangState?.csrf && yushangPageState.fresh && !yushangPageState.busy;
  }

  function yushangRenderManageControls() {
    yushangGet('key-add').disabled = !yushangCanManage('keys');
    yushangGet('key-create').disabled = !yushangCanManage('keys');
    const yushangCreating = yushangManagement.keys.busy && !yushangGet('key-form').hidden;
    for (const yushangId of ['key-close', 'key-name', 'key-scope']) yushangGet(yushangId).disabled = yushangCreating;
    for (const yushangButtonNode of document.querySelectorAll('[data-yushang-revoke]')) yushangButtonNode.disabled = !yushangCanManage('keys');
    for (const yushangButtonNode of document.querySelectorAll('[data-yushang-generate]')) {
      const yushangType = yushangButtonNode.dataset.yushangGenerate;
      const yushangKey = yushangTodayBriefKey(yushangType);
      const yushangNote = yushangGet(`plan-note-${yushangType}`);
      const yushangNoteText = yushangBriefRetryTracking.get(yushangKey)?.kind === 'generate' ? '正在核对本期提交结果，请勿重复提交。' :
        yushangFindBriefRetry(yushangKey) ? '今天已有记录，请在下方查看。' : '';
      yushangButtonNode.disabled = !yushangCanGenerateBrief(yushangType);
      yushangNote.hidden = !yushangNoteText;
      if (yushangNote.textContent !== yushangNoteText) yushangNote.textContent = yushangNoteText;
    }
    for (const yushangButtonNode of document.querySelectorAll('[data-yushang-brief-retry]')) yushangButtonNode.disabled = !yushangCanManage('briefing');
    yushangGet('briefing-save').disabled = !yushangCanManage('briefing');
    yushangSyncBriefRetryDialog();
    yushangRenderPushControls();
    yushangRenderUpdatesControls();
  }

  const yushangBriefTimeValid = (yushangValue) => typeof yushangValue === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(yushangValue);
  const yushangSameBrief = (yushangFirst, yushangSecond) => yushangFirst?.enabled === yushangSecond?.enabled && yushangFirst?.time === yushangSecond?.time && yushangFirst?.prompt === yushangSecond?.prompt && yushangFirst?.model_id === yushangSecond?.model_id;
  function yushangNormalizeBrief(yushangSettings) {
    return Object.fromEntries([...yushangBriefTypes.keys()].map((yushangType) => {
      const yushangConfig = yushangSettings?.[yushangType];
      if (typeof yushangConfig?.enabled !== 'boolean' || !yushangBriefTimeValid(yushangConfig.time) || typeof yushangConfig.prompt !== 'string' || typeof yushangConfig.model_id !== 'string') throw new Error('简报配置不完整。');
      const { enabled, time, prompt, model_id } = yushangConfig;
      return [yushangType, { enabled, time, prompt, model_id }];
    }));
  }

  async function yushangLoadManage(yushangPage, yushangCompletion = '', yushangQuiet = false) {
    const yushangView = yushangManagement[yushangPage];
    const yushangSequence = ++yushangView.sequence;
    const yushangStatus = yushangGet(`${yushangPage}-status`);
    if (yushangPage === 'briefing') window.clearTimeout(yushangBriefRetryTimer);
    if (!yushangQuiet) {
      yushangView.fresh = false;
      yushangStatus.textContent = yushangCompletion ? `${yushangCompletion}正在刷新…` : '正在读取本机记录…';
      yushangManageError(`${yushangPage}-error`);
      yushangRenderManageControls();
    }
    try {
      const yushangResult = await yushangRequest(`/admin/api/${yushangPage}`, undefined, yushangPage === 'briefing' ? AbortSignal.timeout(12000) : undefined);
      if (yushangSequence !== yushangView.sequence) return;
      if (!Array.isArray(yushangResult?.items)) throw new Error('记录不完整。');
      if (yushangPage === 'briefing') {
        const yushangItemsChanged = JSON.stringify(yushangView.data?.items) !== JSON.stringify(yushangResult.items);
        yushangView.data = { settings: yushangNormalizeBrief(yushangResult.settings), items: yushangResult.items };
        for (const [yushangKey, yushangTracked] of yushangBriefRetryTracking) {
          const yushangItem = yushangFindBriefRetry(yushangKey);
          if (yushangItem && (yushangTracked.kind === 'generate' || yushangItem.retry_running === true ||
              yushangLatestBriefAttempt(yushangItem) > yushangTracked.attempt)) yushangSetBriefReceipt(yushangKey);
        }
        const yushangClose = yushangResult.market_close;
        const yushangCloseNote = yushangGet('briefing-close-state');
        yushangCloseNote.hidden = !yushangClose;
        if (yushangClose) {
          const yushangPhase = ({ready:'已归档', partial:'部分已归档', pending:'等待归档', unavailable:'暂无归档'})[yushangClose.status] || '待核对';
          const yushangParts = [`${yushangClose.trade_date} 盘后行情`, yushangPhase];
          if (yushangClose.collected_at) yushangParts.push('采集于 ' + yushangTime(yushangClose.collected_at));
          if (yushangClose.paused) yushangParts.push('采集已暂停');
          else if (yushangClose.busy) yushangParts.push('正在复核');
          if (yushangClose.sector_basis === 'etf') yushangParts.push('板块为 ETF 代理');
          if (!yushangClose.busy && yushangClose.issues?.length) yushangParts.push(yushangClose.issues[0]);
          yushangCloseNote.textContent = yushangParts.join(' · ');
        }
        for (const [yushangType, yushangDraft] of yushangBriefDrafts) {
          if (yushangSameBrief(yushangDraft.value, yushangView.data.settings[yushangType])) yushangBriefDrafts.delete(yushangType);
        }
        if (yushangBriefDialog.open && !yushangBriefDrafts.has(yushangBriefType)) {
          const yushangSaved = yushangView.data.settings[yushangBriefType];
          if (!yushangSameBrief(yushangReadBriefFields(), yushangSaved)) yushangFillBriefFields(yushangSaved);
          yushangBriefBase = yushangSaved;
          yushangManageError('briefing-dialog-error');
        }
        if (!yushangQuiet || yushangItemsChanged || yushangBriefRetryTracking.size) yushangRenderBriefHistory();
        yushangSyncBriefDraftUI();
      } else {
        yushangView.data = {
          items: yushangResult.items.filter((yushangItem) => yushangItem && ['string', 'number'].includes(typeof yushangItem.id))
            .map(({ id, name, prefix, scope, created_at, revoked_at }) => ({ id, name, prefix, scope, created_at, revoked_at })),
          lan: yushangResult.lan === true, port: yushangResult.port
        };
      }
      if (yushangQuiet && !yushangView.fresh) yushangManageError(`${yushangPage}-error`);
      yushangView.fresh = true;
      if (!yushangQuiet) yushangStatus.textContent = yushangCompletion;
    } catch {
      if (yushangSequence !== yushangView.sequence) return;
      yushangView.fresh = false;
      if (!yushangQuiet) yushangStatus.textContent = yushangCompletion;
      yushangManageError(`${yushangPage}-error`, `读取失败。${yushangView.data ? '当前显示上次读取的记录；写入已暂停。' : ''}请使用顶部「刷新状态」重试。`);
    }
    if (yushangPage === 'briefing') {
      yushangRenderBriefPlans();
      if (!yushangView.data) yushangGet('briefing-history').replaceChildren(yushangEmpty('暂无可用记录。'));
      yushangScheduleBriefRetryPoll();
    } else yushangRenderKeys();
    yushangRenderManageControls();
  }

  const yushangShareConsent = yushangGet('source-share-consent');
  const yushangConfirmSubmit = yushangGet('manage-confirm-submit');
  yushangShareConsent.addEventListener('change', () => { yushangConfirmSubmit.disabled = !yushangShareConsent.checked; });

  function yushangAskManage(yushangTitle, yushangTextValue, yushangLabel, yushangAction, yushangDanger = false, yushangRequireConsent = false) {
    if (yushangConfirmDialog.open) return;
    yushangConfirmAction = yushangAction;
    yushangGet('manage-confirm-title').textContent = yushangTitle;
    yushangGet('manage-confirm-text').textContent = yushangTextValue;
    yushangGet('source-share-consent-label').hidden = !yushangRequireConsent;
    yushangShareConsent.checked = false;
    yushangShareConsent.disabled = !yushangRequireConsent;
    yushangShareConsent.required = yushangRequireConsent;
    yushangConfirmSubmit.disabled = yushangRequireConsent;
    yushangConfirmSubmit.textContent = yushangLabel;
    yushangConfirmSubmit.classList.toggle('yushang-primary', !yushangDanger);
    yushangConfirmSubmit.classList.toggle('yushang-danger', yushangDanger);
    yushangConfirmDialog.showModal();
    yushangGet('manage-confirm-cancel').focus();
  }

  yushangGet('manage-confirm-cancel').addEventListener('click', () => yushangConfirmDialog.close());
  // Consume Escape here so canceling a nested confirmation leaves the editor open.
  yushangConfirmDialog.addEventListener('keydown', (yushangEvent) => {
    if (yushangEvent.key !== 'Escape' || yushangEvent.isComposing) return;
    yushangEvent.preventDefault();
    yushangEvent.stopPropagation();
    if (!yushangEvent.repeat) yushangConfirmDialog.close();
  });
  yushangConfirmDialog.addEventListener('close', () => { if (!yushangConfirmDialog.open) yushangConfirmAction = null; });
  yushangGet('manage-confirm-form').addEventListener('submit', (yushangEvent) => {
    yushangEvent.preventDefault();
    if (!yushangShareConsent.disabled && !yushangShareConsent.checked) return;
    const yushangAction = yushangConfirmAction;
    yushangConfirmAction = null;
    yushangConfirmDialog.close();
    if (yushangAction) void yushangAction();
  });

  function yushangBriefModelLabel(yushangId) {
    if (!yushangId) return '继承新闻标注模型';
    return yushangBriefModels.get(yushangId) ?? (yushangBriefModelsState === 'ready' ? `模型不在列表（${yushangId}）` : `已选模型（${yushangId}）`);
  }

  function yushangBriefSelectedModel(yushangSelected) {
    const yushangOptions = new Map([['', yushangBriefModelLabel('')], ...yushangBriefModels]);
    if (yushangSelected && !yushangOptions.has(yushangSelected)) yushangOptions.set(yushangSelected, yushangBriefModelLabel(yushangSelected));
    yushangBriefFields.model.replaceChildren(...[...yushangOptions].map(([yushangId, yushangLabel]) => {
      const yushangOption = yushangEl('option', '', yushangLabel);
      yushangOption.value = yushangId;
      return yushangOption;
    }));
    yushangBriefFields.model.value = yushangSelected;
    yushangGet('briefing-model-note').textContent = yushangBriefModelsState === 'error' ? '模型列表读取失败；已选值仍保留，可刷新后重试。' :
      yushangBriefModelsState !== 'ready' ? '正在读取「AI 配置」中的模型…' :
      !yushangBriefModels.size ? '模型库为空。请到「AI 配置」添加可用模型。' : '模型选项来自「AI 配置」；继承时使用新闻标注模型。';
  }

  async function yushangLoadBriefModels() {
    const yushangSequence = ++yushangBriefModelsSequence;
    try {
      const yushangResult = await yushangRequest('/admin/api/ai');
      if (yushangSequence !== yushangBriefModelsSequence) return;
      if (!Array.isArray(yushangResult?.models)) throw new Error('模型列表不完整。');
      yushangBriefModels = new Map(yushangResult.models.filter((yushangModel) => typeof yushangModel?.id === 'string' && yushangModel.id)
        .map((yushangModel) => [yushangModel.id, `${yushangModel.name || yushangModel.model || yushangModel.id}${yushangModel.enabled === false ? '（已停用）' : ''}`]));
      yushangBriefModelsState = 'ready';
    } catch {
      if (yushangSequence !== yushangBriefModelsSequence) return;
      yushangBriefModelsState = 'error';
    }
    if (yushangBriefDialog.open) yushangBriefSelectedModel(yushangBriefFields.model.value);
    yushangRenderBriefPlans();
    yushangRenderManageControls();
  }

  function yushangRenderBriefPlans() {
    const yushangRoot = yushangGet('briefing-plans');
    const yushangSettings = yushangManagement.briefing.data?.settings;
    if (!yushangSettings) {
      yushangRoot.replaceChildren(yushangEmpty(yushangManagement.briefing.sequence && !yushangGet('briefing-error').hidden ? '暂无可用配置。' : '正在读取生成计划…'));
      return;
    }
    for (const [yushangType, yushangLabel] of yushangBriefTypes) {
      const yushangConfig = yushangSettings[yushangType];
      let yushangPlan = yushangGet(`plan-${yushangType}`);
      if (!yushangPlan) {
        yushangPlan = yushangEl('article', 'yushang-manage-card yushang-briefing-plan');
        yushangPlan.id = `yushang-plan-${yushangType}`;
        const yushangEdit = yushangButton('配置', () => yushangOpenBriefEditor(yushangType));
        yushangEdit.setAttribute('aria-label', `配置${yushangLabel}`);
        yushangEdit.setAttribute('aria-haspopup', 'dialog');
        yushangEdit.dataset.yushangBriefEdit = yushangType;
        const yushangGenerate = yushangButton('手动生成', () => yushangGenerateBrief(yushangType), 'yushang-quiet', true);
        yushangGenerate.setAttribute('aria-label', `手动生成${yushangLabel}`);
        yushangGenerate.setAttribute('aria-haspopup', 'dialog');
        yushangGenerate.dataset.yushangGenerate = yushangType;
        const yushangHeading = yushangEl('div', 'yushang-manage-row');
        yushangHeading.append(yushangEl('h3', '', yushangLabel), yushangBadge(''));
        const yushangActions = yushangEl('div', 'yushang-actions');
        yushangActions.append(yushangEdit, yushangGenerate);
        yushangPlan.append(yushangHeading, yushangEl('p', 'yushang-briefing-time yushang-mono'), yushangEl('p', 'yushang-caption'), yushangActions);
        const yushangPlanNote = yushangEl('p', 'yushang-caption yushang-briefing-plan-note');
        yushangPlanNote.hidden = true;
        yushangPlanNote.id = `yushang-plan-note-${yushangType}`;
        yushangGenerate.setAttribute('aria-describedby', yushangPlanNote.id);
        yushangPlan.append(yushangPlanNote);
        if (!yushangRoot.querySelector('article')) yushangRoot.replaceChildren();
        yushangRoot.append(yushangPlan);
      }
      const yushangBadgeNode = yushangPlan.querySelector('.yushang-badge');
      yushangBadgeNode.textContent = yushangConfig.enabled ? '自动已启用' : '自动未启用';
      yushangBadgeNode.dataset.tone = yushangConfig.enabled ? 'cyan' : '';
      yushangPlan.querySelector('.yushang-briefing-time').textContent = yushangConfig.time;
      yushangPlan.querySelector('.yushang-caption').textContent = `${yushangBriefModelLabel(yushangConfig.model_id)}${yushangBriefDrafts.has(yushangType) ? ' · 有未保存草稿' : ''}`;
      yushangPlan.querySelector('[data-yushang-brief-edit]').textContent = yushangConfig.enabled || yushangConfig.prompt || yushangConfig.model_id ? '编辑配置' : '配置';
    }
  }

  const yushangBriefKey = (yushangItem) => `${yushangItem.date}/${yushangItem.type}`;
  const yushangFindBriefRetry = (yushangKey) => yushangManagement.briefing.data?.items.find((yushangItem) => yushangItem && yushangBriefKey(yushangItem) === yushangKey);
  const yushangBriefRetryAttempts = (yushangItem) => yushangList(yushangItem.retry_history)
    .filter((yushangAttempt) => Number.isInteger(yushangAttempt?.attempt) && yushangAttempt.attempt > 0)
    .sort((yushangA, yushangB) => yushangB.attempt - yushangA.attempt);
  const yushangLatestBriefAttempt = (yushangItem) => yushangBriefRetryAttempts(yushangItem)[0]?.attempt ?? 0;
  const yushangBriefInProgress = (yushangItem) => yushangItem?.status === 'running' || yushangItem?.retry_running === true;
  const yushangBriefRetryAllowed = (yushangItem) => yushangItem?.retryable === true && !yushangBriefInProgress(yushangItem) &&
    typeof yushangItem.retry_token === 'string' && !!yushangItem.retry_token && /^\d{4}-\d{2}-\d{2}$/.test(yushangItem.date) &&
    yushangBriefTypes.has(yushangItem.type) && !yushangBriefRetryTracking.has(yushangBriefKey(yushangItem));
  const yushangTodayBriefKey = (yushangType) => `${yushangBriefDate.format(new Date())}/${yushangType}`;
  const yushangCanGenerateBrief = (yushangType) => {
    const yushangKey = yushangTodayBriefKey(yushangType);
    return yushangCanManage('briefing') && !yushangFindBriefRetry(yushangKey) && !yushangBriefRetryTracking.has(yushangKey);
  };

  function yushangReadBriefReceipts() {
    try {
      return new Map(JSON.parse(sessionStorage.getItem(YUSHANG_BRIEF_RECEIPTS) || '[]').filter(([yushangKey, yushangTrack]) =>
        /^\d{4}-\d{2}-\d{2}\/(?:premarket|midday|postmarket)$/.test(yushangKey) && yushangTrack &&
        ['generate', 'regenerate'].includes(yushangTrack.kind) && Number.isInteger(yushangTrack.attempt) && Number.isFinite(yushangTrack.until)));
    } catch { return new Map(); }
  }

  function yushangSetBriefReceipt(yushangKey, yushangTrack) {
    if (yushangTrack) yushangBriefRetryTracking.set(yushangKey, yushangTrack);
    else yushangBriefRetryTracking.delete(yushangKey);
    // No token or report data is stored; keep the same-tab lock on reload when the acknowledgement was lost.
    try { sessionStorage.setItem(YUSHANG_BRIEF_RECEIPTS, JSON.stringify([...yushangBriefRetryTracking])); } catch { /* in-memory guard remains */ }
  }

  function yushangBriefAttemptStatus(yushangAttempt) {
    // Historical attempts may use the old stored status names. Never present them as editions.
    if (['base', 'enhanced', 'full'].includes(yushangAttempt.status)) return / 原(?:记录已|稿)保留。$/.test(yushangAttempt.error ?? '') ? '生成失败' : '已生成';
    return yushangBriefStatuses.get(yushangAttempt.status) ?? '状态待核对';
  }

  // Render only fixed, operator-facing reasons; never echo a provider response or model trace.
  function yushangBriefReason(yushangValue) {
    if (typeof yushangValue !== 'string' || !yushangValue) return '';
    const yushangBaseError = yushangValue.replace(/(?: 原(?:记录已|稿)保留。)+$/, '');
    if (yushangBaseError !== yushangValue) return `${yushangBriefReason(yushangBaseError) || '本次未完成。'} 原记录已保留。`;
    const yushangReasons = [
      [/^窗口内没有可追溯新闻。$/, '新闻截止前没有可追溯报道。'],
      [/^(?:上次生成.*中断|简报请求线程未启动。$)/, '上次生成中断。'],
      [/^模型未返回完整用量，未续发。/, '模型未返回完整用量，未继续调用。请核对模型服务商账单。'],
      [/^(?:今日 AI 调用额度|总并发已满|AI 调用间隔|暂时无法预留 AI 调用|简报用量日志未能确认)/, '本次调用受限或未能确认用量记录。'],
      [/(?:余额|额度|欠费|insufficient[_\s-]quota|HTTP\s*402)/i, '模型 API 余额或额度不足，生成已停止。请到模型服务商处核对。'],
      [/超时.*已用完.*重试/, '生成超时，已用完本次超时重试额度。请核对模型服务商账单。'],
      [/(?:超时|分析时限|HTTP\s*(?:408|504))/i, '生成超时。请核对该期记录及模型服务商账单。'],
      [/^模型请求失败（HTTP 429）。$/, '模型服务暂时限制了请求，请核对服务商状态。'],
      [/^模型请求失败（HTTP (401|403|500|502|503)）。$/, '模型请求失败（HTTP $1）。'],
      [/^(?:模型请求失败|模型未返回兼容的生成响应)/, '模型服务未返回可用结果。'],
      [/^(?:指定简报模型不可用|没有可用的新闻标注模型路线|简报模型或凭据已变更)/, '模型不可用或配置已更改。'],
      [/^(?:简报格式无效|简报模型未返回兼容的 JSON)/, '模型未返回完整、可用的稿件。请检查模型兼容性和输出长度。'],
      [/^(?:简报|模型)(?:正文|响应|输出).*截断/, '模型输出被截断，本期未成稿。请检查模型输出上限。'],
      [/^简报未返回可发布的正文/, '模型没有返回正文。'],
      [/^简报工具请求无效/, '模型没有按本期工具目录请求资料。'],
      [/^(?:简报引用不匹配|简报含未经证据核对|简报正文或引用不符合证据|简报实证分析不完整|终稿局部修复未通过严格校验|简报正文未通过)/, '旧版内容检查未通过，未发布新稿。'],
      [/^(?:简报响应包含敏感内容|简报输入包含模型密钥)/, '生成所用内容未通过安全检查。'],
      [/^(?:排期窗口已结束|简报设置已变化|简报服务正在停止|AI 服务正在停止)/, '生成设置或服务状态已变化。']
    ];
    for (const [yushangPattern, yushangMessage] of yushangReasons) {
      const yushangMatch = yushangValue.match(yushangPattern);
      if (yushangMatch) return yushangMessage.replace('$1', yushangMatch[1] ?? '');
    }
    return '本次处理未通过；未显示原始模型错误。';
  }

  function yushangBriefReaderLine(yushangLine) {
    return yushangLine.replace(/\\([*#_~|!>=+\-.\[\]`<>\\])/g, '$1')
      .replace(/\[[^\]\n]*\]\(\s*(?:news:|https?:\/\/)[^\n)]*\)/gi, '')
      .replace(/(?:news:|https?:\/\/|www\.)[^\s，。；、！？（）【】〔〕\]）)]+/gi, '')
      // A market citation can contain nested parentheses in the provider name.
      // Match its own closing bracket, not the first ')' in the citation.
      .replace(/【\s*[MN]\d{2,8}(?=\s|｜|】)[^【】\r\n]*】/gi, '')
      .replace(/[（(]\s*核对标的[：:][^）)]*[）)]/g, '')
      .replace(/[【〔［\[（(]\s*(?:来源\s*\d+|[MN]\d{2,}(?![\w.]))[^】〕］\]）)]*[】〕］\]）)]/gi, '')
      .replace(/(?:\b[MN]\d{2,5}\b(?!\.\d)|〔链接省略〕)/gi, '')
      .replace(/^\s*(?:[-*+•]\s+|\d+(?:[.)]\s+|、\s*))/, '').replace(/[（(【〔［\[]\s*[）)】〕］\]]/g, '').trim();
  }

  function yushangBriefProse(yushangItem) {
    const yushangLines = typeof yushangItem.text === 'string' ? yushangItem.text.replace(/\r\n?/g, '\n').trim().split('\n') : [];
    const yushangHeadingLine = yushangLines[0]?.match(/^#\s+(.+)$/);
    if (yushangHeadingLine) yushangLines.shift();
    // Plain cutoff metadata identifies editor output; evidence stripping is only for older archives.
    const yushangPlain = !!yushangHeadingLine && /^(?:新闻|观察|行情补充观察)截止[：:]/.test(yushangLines.find((yushangLine) => yushangLine.trim())?.trim() ?? '');
    if (yushangPlain) {
      // The new archive contains only the host header and the writer's article. Legacy
      // appendix removal must never interpret a heading or a word in that article.
      const yushangBody = yushangLines.join('\n').trimStart().split('\n');
      const yushangTimes = [yushangBody.shift()];
      if (yushangTimes[0].startsWith('新闻截止')) {
        while (yushangBody[0] === '') yushangBody.shift();
        if (yushangBody[0]?.startsWith('行情补充观察截止')) yushangTimes.push(yushangBody.shift());
      }
      const yushangParts = [];
      for (const yushangChunk of yushangBody) {
        if (yushangChunk.startsWith('## ')) {
          yushangParts.push({ title: yushangChunk.slice(3), paragraphs: [] });
        } else if (yushangChunk.trim()) {
          if (!yushangParts.length) yushangParts.push({ title: '', paragraphs: [] });
          yushangParts[yushangParts.length - 1].paragraphs.push(yushangChunk);
        }
      }
      return { title: yushangHeadingLine[1], cutoffs: yushangTimes, sections: yushangParts, materials: false };
    }
    const yushangReadLine = yushangBriefReaderLine;
    const yushangTitle = yushangReadLine(yushangHeadingLine?.[1] ?? '');
    const yushangSections = [];
    let yushangSection = null;
    let yushangParagraph = [];
    let yushangHiddenSection = false;
    let yushangFence = false;
    const yushangCutoffs = [];
    let yushangFrontmatter = true;
    let yushangHadMaterials = false;
    const yushangFlush = () => {
      if (yushangParagraph.length) {
        if (!yushangSection) {
          yushangSection = { title: '', paragraphs: [] };
          yushangSections.push(yushangSection);
        }
        yushangSection.paragraphs.push(yushangParagraph.join(' '));
      }
      yushangParagraph = [];
    };
    for (const yushangRaw of yushangLines) {
      const yushangLine = yushangRaw.trim();
      if (/^(```|~~~)/.test(yushangLine)) {
        yushangFlush();
        yushangFence = !yushangFence;
        yushangHadMaterials = true;
        continue;
      }
      if (yushangFence) continue;
      // Older archives used a quoted cutoff preceded by a label; newer archives need neither.
      const yushangObservation = yushangLine.match(/^(?:>\s*(?:(?:基础版|增强版|深度版)\s*·\s*)?)?((?:新闻|观察|行情补充观察)截止[：:].+)$/);
      if (yushangFrontmatter && yushangObservation) {
        yushangCutoffs.push(yushangReadLine(yushangObservation[1]));
        continue;
      }
      if (yushangLine) yushangFrontmatter = false;
      const yushangHeading = yushangLine.match(/^##\s+(.+)$/);
      if (yushangHeading) {
        yushangFlush();
        const yushangName = yushangReadLine(yushangHeading[1]);
        yushangHiddenSection = /^(?:分析缺口|(?:行情|新闻|原始|事实|核心|市场)?证据(?:$|[\s（(：:清列与])|补充核[验对]材料|(?:报道|新闻|来源|事件)?时间线(?!与传导)|(?:报道|新闻|消息|参考)?来源(?:$|[\s（(：:清列索])|参考(?:报道|链接|资料)|(?:操作|生成|运行)(?:日志|历史|记录)|错误|诊断)/.test(yushangName);
        yushangHadMaterials ||= yushangHiddenSection;
        yushangSection = yushangHiddenSection ? null : { title: yushangName.replace(/^事件时间线与传导$/, '事件传导'), paragraphs: [] };
        if (yushangSection) yushangSections.push(yushangSection);
        continue;
      }
      if (!yushangLine) { yushangFlush(); continue; }
      if (yushangHiddenSection) continue;
      if (/^(?:仅归档可核实的材料|本期覆盖缺口|(?:分析|生成)(?:失败|中断|超时)[：:]|(?:错误|诊断|来源)[:：])/i.test(yushangLine) ||
          /^(?:[-*+]\s+)?(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}|[【〔［\[]\s*[MN]\d{2,}\b(?!\.\d)|来源\s*\d+\s*[：:·｜|]|\[来源\s*\d+\]\(news:)/i.test(yushangLine) || yushangObservation) {
        yushangFlush();
        yushangHadMaterials = true;
        continue;
      }
      const yushangClean = yushangReadLine(yushangLine);
      if (!yushangClean) continue;
      if (/^[-*+]\s+/.test(yushangLine)) yushangFlush();
      yushangParagraph.push(yushangClean);
      if (/^[-*+]\s+/.test(yushangLine)) yushangFlush();
    }
    yushangFlush();
    return { title: yushangTitle, cutoffs: yushangCutoffs, sections: yushangSections.filter((yushangPart) => yushangPart.paragraphs.length), materials: yushangHadMaterials };
  }

  function yushangBriefDisclosure(yushangLabel, yushangPart, yushangOpen, yushangFill) {
    const yushangDetails = yushangEl('details', 'yushang-briefing-disclosure');
    yushangDetails.dataset.yushangBriefPart = yushangPart;
    const yushangSummary = yushangEl('summary', '', yushangLabel);
    yushangSummary.dataset.yushangBriefFocus = yushangPart;
    yushangDetails.append(yushangSummary);
    // Populate on explicit expansion only; no links or raw archive in the default reader DOM.
    const yushangShow = () => {
      if (yushangDetails.open && yushangDetails.childElementCount === 1) yushangFill(yushangDetails);
    };
    yushangDetails.addEventListener('toggle', yushangShow);
    yushangDetails.open = yushangOpen?.has(yushangPart) === true;
    yushangShow();
    return yushangDetails;
  }

  function yushangBriefMaterials(yushangDetails, yushangItem, yushangOpen) {
    const yushangSources = yushangList(yushangItem.evidence);
    if (yushangSources.length) {
      yushangDetails.append(yushangEl('p', 'yushang-caption', '本期关联的新闻资料，不代表正文逐条引用。'));
      const yushangLinks = yushangEl('ol', 'yushang-briefing-sources');
      for (const [yushangIndex, yushangSource] of yushangSources.entries()) {
        if (!yushangSource || typeof yushangSource !== 'object') continue;
        const yushangHref = yushangSafeLink(yushangSource.url);
        const yushangLabel = yushangText(yushangSource.title || yushangSource.source);
        const yushangRow = yushangEl('li');
        if (yushangHref) {
          const yushangLink = yushangEl('a', '', yushangLabel);
          Object.assign(yushangLink, { href: yushangHref.href, target: '_blank', rel: 'noreferrer noopener' });
          yushangLink.dataset.yushangBriefFocus = `source-${yushangIndex}`;
          yushangRow.append(yushangLink);
        } else yushangRow.append(yushangEl('span', '', yushangLabel));
        const yushangAt = yushangTime(yushangSource.published_at);
        const yushangOrigin = typeof yushangSource.source === 'string' && yushangSource.source !== yushangLabel ? yushangSource.source : '';
        const yushangMeta = [yushangOrigin, yushangAt === '—' ? '' : `${yushangAt}（北京时间）`].filter(Boolean).join(' · ');
        if (yushangMeta) yushangRow.append(yushangEl('p', 'yushang-caption', yushangMeta));
        yushangLinks.append(yushangRow);
      }
      if (yushangLinks.childElementCount) yushangDetails.append(yushangLinks);
    }
    if (typeof yushangItem.text === 'string' && yushangItem.text.trim()) {
      yushangDetails.append(yushangBriefDisclosure('原存档文本', 'archive', yushangOpen, (yushangRaw) => {
        yushangRaw.append(yushangEl('pre', 'yushang-briefing-archive', yushangItem.text));
      }));
    }
    if (yushangDetails.childElementCount === 1) yushangDetails.append(yushangEl('p', 'yushang-caption', '这条记录未附核对资料。'));
  }

  function yushangRenderBriefHistory() {
    const yushangRoot = yushangGet('briefing-history');
    const yushangFilter = yushangGet('briefing-filter').value;
    const yushangOpen = new Map([...yushangRoot.querySelectorAll('[data-yushang-record]')].map((yushangRow) => [yushangRow.dataset.yushangRecord,
      new Set([...yushangRow.querySelectorAll('details[open]')].map((yushangEntry) => yushangEntry.dataset.yushangBriefPart))]));
    const yushangActive = document.activeElement;
    const yushangFocus = yushangActive?.closest('article[data-yushang-record]')?.dataset.yushangRecord;
    const yushangItems = yushangList(yushangManagement.briefing.data?.items).filter((yushangItem) => yushangBriefTypes.has(yushangItem?.type) && (!yushangFilter || yushangFilter === yushangItem.type))
      .sort((yushangA, yushangB) => String(yushangB.date ?? '').localeCompare(String(yushangA.date ?? '')) || (Date.parse(yushangB.generated_at) || 0) - (Date.parse(yushangA.generated_at) || 0));
    if (!yushangItems.length) {
      yushangRoot.replaceChildren(yushangEmpty(yushangFilter ? '这个时段暂无简报记录。' : '还没有生成记录。可配置定时生成，或手动生成一份。'));
      if (yushangFocus) yushangGet('briefing-filter').focus({ preventScroll: true });
      return;
    }
    const yushangRecords = yushangEl('div', 'yushang-manage-list');
    let yushangFocusNext = null;
    for (const yushangItem of yushangItems) {
      const yushangKey = yushangBriefKey(yushangItem);
      const yushangName = `${yushangText(yushangItem.date)} · ${yushangBriefTypes.get(yushangItem.type)}`;
      const yushangAttemptList = yushangBriefRetryAttempts(yushangItem);
      const yushangLatest = yushangAttemptList[0];
      const yushangTracked = yushangBriefRetryTracking.get(yushangKey);
      const yushangProse = yushangBriefProse(yushangItem);
      // The marker fallback is display-only for older records that lack evidence_only.
      const yushangEvidenceOnly = yushangItem.evidence_only === true || yushangItem.status === 'evidence' ||
        (yushangItem.evidence_only == null && (/^##\s+分析缺口\s*$/m.test(yushangItem.text ?? '') || (!yushangProse.sections.length && yushangProse.materials)));
      const yushangFinished = ['success', 'ok', 'ready', 'generated'].includes(yushangItem.status);
      const yushangHasProse = !yushangEvidenceOnly && yushangProse.sections.length > 0 &&
        (yushangFinished || (yushangItem.status === 'interrupted' && yushangTime(yushangItem.generated_at) !== '—'));
      const yushangFailed = ['error', 'failed', 'interrupted'].includes(yushangItem.status);
      const yushangRunning = yushangBriefInProgress(yushangItem);
      const yushangStatus = yushangRunning ? '生成中' : yushangEvidenceOnly && yushangFinished ? '仅存核对资料' :
        yushangFinished && !yushangHasProse ? '暂无可读分析' : yushangBriefStatuses.get(yushangItem.status) ?? '状态待核对';
      const yushangExpanded = yushangOpen.get(yushangKey);
      const yushangLatestStatus = yushangLatest && yushangBriefAttemptStatus(yushangLatest);
      const yushangRetryFailed = ['生成失败', '已中断', '已跳过', '仅存核对资料'].includes(yushangLatestStatus);
      const yushangCard = yushangEl('article', 'yushang-manage-card yushang-briefing-record');
      yushangCard.dataset.yushangRecord = yushangKey;
      const yushangDetails = yushangEl('details', 'yushang-briefing-entry');
      yushangDetails.dataset.yushangBriefPart = 'entry';
      yushangDetails.open = yushangExpanded?.has('entry') === true;
      const yushangSummary = yushangEl('summary');
      const yushangMeta = yushangEl('span', 'yushang-briefing-record-meta');
      yushangMeta.append(yushangEl('strong', '', yushangName));
      yushangMeta.append(yushangBadge(yushangStatus, yushangRunning ? 'attention' : yushangFailed ? 'error' : yushangStatus === '已生成' ? 'cyan' : yushangEvidenceOnly ? 'gold' : ''));
      if (yushangEvidenceOnly && yushangStatus !== '仅存核对资料') yushangMeta.append(yushangBadge('仅存核对资料', 'gold'));
      yushangSummary.append(yushangMeta);
      let yushangRetryState = '';
      if (yushangKey === yushangBriefRetrySubmitting) yushangRetryState = '正在提交重新生成…';
      else if (yushangItem.retry_running === true) yushangRetryState = yushangHasProse ? '整期重新生成中 · 当前仍显示原稿' : '整期重新生成中';
      else if (yushangTracked) yushangRetryState = yushangTracked.until > Date.now() ? '正在核对提交结果，请勿重复提交。' : '回执仍未知，请刷新核对；本页不会再次提交。';
      else if (yushangLatest && (yushangAttemptList.length > 1 || yushangLatest.attempt > 1)) {
        yushangRetryState = `最近一次重新生成：${yushangLatestStatus}${yushangRetryFailed && (yushangHasProse || yushangEvidenceOnly) ? ' · 已保留原稿' : ''}`;
      }
      if (yushangRetryState) yushangSummary.append(yushangEl('span', 'yushang-caption yushang-briefing-retry-state', yushangRetryState));
      yushangDetails.append(yushangSummary);
      if (yushangHasProse) {
        const yushangReader = yushangEl('div', 'yushang-briefing-reader');
        yushangReader.append(yushangEl('h3', '', yushangProse.title || yushangName));
        const yushangCutoffTime = yushangTime(yushangItem.cutoff_at);
        const yushangCutoffs = yushangProse.cutoffs.length ? yushangProse.cutoffs : yushangCutoffTime === '—' ? [] : [`观察截止：${yushangCutoffTime}（北京时间）`];
        for (const yushangCutoff of yushangCutoffs) yushangReader.append(yushangEl('p', 'yushang-caption yushang-briefing-cutoff', yushangCutoff));
        for (const yushangPart of yushangProse.sections) {
          const yushangSection = yushangEl('section', 'yushang-briefing-section');
          if (yushangPart.title) yushangSection.append(yushangEl('h4', '', yushangPart.title));
          for (const yushangParagraph of yushangPart.paragraphs) yushangSection.append(yushangEl('p', '', yushangParagraph));
          yushangReader.append(yushangSection);
        }
        yushangDetails.append(yushangReader);
      } else {
        const yushangEmptyNote = yushangEvidenceOnly ? '历史记录仅保留核对资料，没有可读正文。' : yushangRunning ? '正在生成，暂未有可读正文。' : '本期暂无可读正文。';
        yushangDetails.append(yushangEl('p', 'yushang-briefing-unavailable', yushangEmptyNote));
      }
      const yushangLastIssue = !yushangRunning && !yushangTracked && yushangRetryFailed ? yushangBriefReason(yushangLatest.error) : '';
      const yushangDiagnostic = yushangFailed || yushangItem.status === 'skipped' ? yushangBriefReason(yushangItem.error) : '';
      const yushangGeneratedAt = yushangTime(yushangItem.generated_at);
      const yushangSupplementary = yushangEl('div', 'yushang-briefing-supplementary');
      const yushangNote = yushangLastIssue || yushangDiagnostic;
      if (yushangNote) {
        const yushangDiagnosis = yushangEl('div', 'yushang-briefing-diagnosis');
        yushangDiagnosis.append(yushangEl('strong', '', yushangLastIssue ? '最近一次重新生成说明' : '生成说明'), yushangEl('p', 'yushang-caption', yushangNote));
        yushangSupplementary.append(yushangDiagnosis);
      }
      if (yushangGeneratedAt !== '—' || yushangItem.call_reserved === true || yushangAttemptList.length) {
        yushangSupplementary.append(yushangBriefDisclosure('操作历史', 'history', yushangExpanded, (yushangHistory) => {
          if (yushangGeneratedAt !== '—') yushangHistory.append(yushangEl('p', 'yushang-caption', `${yushangHasProse ? '当前稿生成于' : '记录归档于'} ${yushangGeneratedAt}（北京时间）`));
          if (yushangItem.call_reserved === true) yushangHistory.append(yushangEl('p', 'yushang-caption', '原记录已预留模型调用，实际费用以服务商为准。'));
          if (!yushangAttemptList.length) return;
          const yushangAttempts = yushangEl('ul', 'yushang-briefing-attempts');
          for (const yushangAttempt of yushangAttemptList) {
            const yushangAt = yushangTime(yushangAttempt.requested_at);
            const yushangDescription = [`第 ${yushangAttempt.attempt} 次 · ${yushangBriefAttemptStatus(yushangAttempt)}`, yushangAt === '—' ? '' : `${yushangAt}（北京时间）`,
              yushangBriefReason(yushangAttempt.error), yushangAttempt.call_reserved === true ? '已预留模型调用，可能计费' : '未预留模型调用'];
            yushangAttempts.append(yushangEl('li', 'yushang-caption', yushangDescription.filter(Boolean).join(' · ')));
          }
          yushangHistory.append(yushangAttempts);
        }));
      }
      if ((typeof yushangItem.text === 'string' && yushangItem.text.trim()) || yushangList(yushangItem.evidence).length || yushangEvidenceOnly) {
        yushangSupplementary.append(yushangBriefDisclosure('核对资料', 'materials', yushangExpanded, (yushangMaterials) => yushangBriefMaterials(yushangMaterials, yushangItem, yushangExpanded)));
      }
      if (yushangSupplementary.childElementCount) yushangDetails.append(yushangSupplementary);
      yushangCard.append(yushangDetails);
      let yushangRetry = null;
      if (yushangBriefRetryAllowed(yushangItem)) {
        yushangRetry = yushangButton('重新生成', () => yushangOpenBriefRetry(yushangKey), 'yushang-briefing-retry', !yushangCanManage('briefing'));
        yushangRetry.dataset.yushangBriefRetry = '';
        yushangRetry.setAttribute('aria-haspopup', 'dialog');
        yushangRetry.setAttribute('aria-controls', 'yushang-briefing-retry-dialog');
        yushangRetry.setAttribute('aria-label', `重新生成 ${yushangName}`);
        yushangCard.append(yushangRetry);
      }
      if (yushangFocus === yushangKey) {
        const yushangFocusPart = yushangActive.dataset.yushangBriefFocus;
        const yushangControl = [...yushangDetails.querySelectorAll('[data-yushang-brief-focus]')].find((yushangNode) => yushangNode.dataset.yushangBriefFocus === yushangFocusPart);
        yushangFocusNext = (yushangActive.matches('[data-yushang-brief-retry]') ? yushangRetry : yushangControl) ?? yushangSummary;
      }
      yushangRecords.append(yushangCard);
    }
    yushangRoot.replaceChildren(yushangRecords);
    if (yushangFocus) (yushangFocusNext ?? yushangGet('briefing-filter')).focus({ preventScroll: true });
  }

  function yushangScheduleBriefRetryPoll() {
    window.clearTimeout(yushangBriefRetryTimer);
    if (yushangTab !== 'briefing' || document.hidden || yushangManagement.briefing.busy) return;
    const yushangPending = [...yushangBriefRetryTracking.values()].some((yushangTracked) => yushangTracked.until > Date.now());
    if (!yushangPending && !yushangList(yushangManagement.briefing.data?.items).some(yushangBriefInProgress)) return;
    yushangBriefRetryTimer = window.setTimeout(() => {
      if (yushangTab === 'briefing' && !document.hidden && !yushangManagement.briefing.busy) void yushangLoadManage('briefing', '', true);
    }, yushangManagement.briefing.fresh ? 3000 : 8000);
  }

  function yushangSyncBriefRetryDialog() {
    if (!yushangBriefRetryDialog.open || !yushangBriefRetryChoice) return;
    const yushangItem = yushangFindBriefRetry(yushangBriefRetryChoice.key);
    const yushangChanged = !yushangBriefRetryAllowed(yushangItem) || yushangItem.retry_token !== yushangBriefRetryChoice.token ||
      yushangItem.supplement_at !== yushangBriefRetryChoice.supplement || yushangItem.cutoff_at !== yushangBriefRetryChoice.cutoff ||
      yushangItem.status !== yushangBriefRetryChoice.status;
    yushangGet('briefing-retry-submit').disabled = yushangChanged || !yushangCanManage('briefing');
    yushangManageError('briefing-retry-error', yushangChanged ? '该期状态已变化。请取消并核对最新记录。' : '');
  }

  function yushangOpenBriefRetry(yushangKey) {
    const yushangItem = yushangFindBriefRetry(yushangKey);
    if (yushangBriefRetryDialog.open || !yushangCanManage('briefing') || !yushangBriefRetryAllowed(yushangItem)) return;
    yushangBriefRetryChoice = { key: yushangKey, date: yushangItem.date, type: yushangItem.type, token: yushangItem.retry_token,
      supplement: yushangItem.supplement_at, cutoff: yushangItem.cutoff_at, status: yushangItem.status,
      attempt: yushangLatestBriefAttempt(yushangItem) };
    yushangGet('briefing-retry-title').textContent = `重新生成整期${yushangBriefTypes.get(yushangItem.type)}？`;
    yushangGet('briefing-retry-date').textContent = `简报日期：${yushangItem.date}`;
    yushangGet('briefing-retry-cost').textContent = yushangBriefCost;
    const yushangCutoffTime = yushangTime(yushangItem.cutoff_at);
    yushangGet('briefing-retry-cutoff').textContent = yushangCutoffTime === '—' ? '新闻仍按原来的截止时间取用。' : `新闻仍截止于 ${yushangCutoffTime}（北京时间）。`;
    const yushangSupplementTime = yushangTime(yushangItem.supplement_at);
    const yushangSupplement = yushangGet('briefing-retry-supplement');
    yushangSupplement.checked = false;
    yushangSupplement.disabled = yushangSupplementTime === '—';
    yushangGet('briefing-retry-supplement-label').hidden = yushangSupplement.disabled;
    yushangGet('briefing-retry-supplement-text').textContent = yushangSupplement.disabled ? '' : `可一并使用 ${yushangSupplementTime}（北京时间）补采的盘后行情`;
    yushangBriefRetryDialog.showModal();
    yushangSyncBriefRetryDialog();
  }

  yushangGet('briefing-retry-cancel').addEventListener('click', () => yushangBriefRetryDialog.close());
  yushangBriefRetryDialog.addEventListener('close', () => {
    if (yushangBriefRetryDialog.open) return;
    const yushangKey = yushangBriefRetryChoice?.key;
    yushangBriefRetryChoice = null;
    if (yushangTab !== 'briefing' || !yushangKey) return;
    const yushangCard = [...yushangGet('briefing-history').querySelectorAll('[data-yushang-record]')].find((yushangRow) => yushangRow.dataset.yushangRecord === yushangKey);
    (yushangCard?.querySelector('[data-yushang-brief-retry]:not(:disabled)') ?? yushangCard?.querySelector('summary') ?? yushangGet('briefing-filter')).focus({ preventScroll: true });
  });
  yushangGet('briefing-retry-form').addEventListener('submit', async (yushangEvent) => {
    yushangEvent.preventDefault();
    yushangSyncBriefRetryDialog();
    if (!yushangBriefRetryDialog.open || !yushangBriefRetryChoice || yushangGet('briefing-retry-submit').disabled) return;
    const { key, date, type, token, supplement, attempt } = yushangBriefRetryChoice;
    const yushangSupplement = yushangGet('briefing-retry-supplement');
    const yushangPayload = { action: 'regenerate', date, type, retry_token: token, supplement: !yushangSupplement.disabled && yushangSupplement.checked ? supplement : null, confirm: true };
    const yushangView = yushangManagement.briefing;
    const yushangName = `${date} ${yushangBriefTypes.get(type)}`;
    yushangView.busy = true;
    yushangBriefRetrySubmitting = key;
    yushangSetBriefReceipt(key, { kind: 'regenerate', attempt, until: Date.now() + YUSHANG_BRIEF_RECEIPT_POLL_MS });
    yushangBriefRetryDialog.close();
    yushangGet('briefing-status').textContent = `正在提交 ${yushangName}…`;
    yushangManageError('briefing-error');
    yushangRenderBriefHistory();
    yushangRenderManageControls();
    let yushangErrorMessage = '';
    try {
      const yushangResult = await yushangRequest('/admin/api/briefing', yushangPayload, AbortSignal.timeout(12000));
      if (yushangResult?.ok !== true || yushangResult.queued !== true || yushangResult.status !== 'running' || yushangResult.date !== date || yushangResult.type !== type) throw new Error('简报提交回执不完整。');
    } catch (yushangError) {
      const yushangHttp = yushangError.yushangHttpStatus;
      if ([400, 403, 409].includes(yushangHttp)) {
        yushangSetBriefReceipt(key);
        yushangErrorMessage = yushangHttp === 403 ? '管理校验未通过。请用顶部「刷新状态」更新后核对记录。' :
          '本机未接受重新生成。请核对该期是否仍可重新生成、选用的行情是否变化。';
      } else yushangErrorMessage = '未收到重新生成回执，正在核对记录；不会自动再次提交。';
    } finally {
      yushangBriefRetrySubmitting = null;
      await yushangLoadManage('briefing', yushangErrorMessage ? '' : `已受理 ${yushangName} 的重新生成。`);
      yushangView.busy = false;
      yushangRenderManageControls();
      if (yushangErrorMessage) yushangNotify(`${yushangName}：${yushangErrorMessage}`, true);
      yushangScheduleBriefRetryPoll();
    }
  });

  function yushangReadBriefFields() {
    const { enabled, time, prompt, model } = yushangBriefFields;
    return { enabled: enabled.checked, time: time.value, prompt: prompt.value, model_id: model.value };
  }

  function yushangFillBriefFields(yushangValue) {
    yushangBriefFields.enabled.checked = yushangValue.enabled;
    yushangBriefFields.time.value = yushangValue.time;
    yushangBriefFields.prompt.value = yushangValue.prompt;
    yushangBriefSelectedModel(yushangValue.model_id);
  }

  function yushangSyncBriefDraftUI() {
    if (!yushangBriefDialog.open) return;
    const yushangDraft = yushangBriefDrafts.get(yushangBriefType);
    yushangGet('briefing-discard').hidden = !yushangDraft;
    if (yushangDraft && !yushangSameBrief(yushangDraft.base, yushangManagement.briefing.data?.settings[yushangBriefType])) {
      yushangManageError('briefing-dialog-error', '服务端的这个时段配置已变化。草稿仍保留；请先复制需保留的内容，再放弃草稿并重新编辑。');
    }
  }

  function yushangOpenBriefEditor(yushangType) {
    const yushangValue = yushangBriefDrafts.get(yushangType)?.value ?? yushangManagement.briefing.data?.settings[yushangType];
    if (!yushangValue || yushangBriefDialog.open) return;
    yushangBriefType = yushangType;
    yushangBriefBase = yushangBriefDrafts.get(yushangType)?.base ?? yushangValue;
    yushangFillBriefFields(yushangValue);
    yushangGet('briefing-dialog-title').textContent = `${yushangBriefTypes.get(yushangType)}配置`;
    yushangManageError('briefing-dialog-error');
    yushangBriefDialog.showModal();
    yushangSyncBriefDraftUI();
  }

  yushangGet('briefing-form').addEventListener('input', () => {
    const yushangStored = yushangManagement.briefing.data?.settings[yushangBriefType];
    if (!yushangStored) return;
    const yushangValue = yushangReadBriefFields();
    if (yushangSameBrief(yushangValue, yushangStored)) {
      yushangBriefDrafts.delete(yushangBriefType);
      yushangBriefBase = yushangStored;
    } else yushangBriefDrafts.set(yushangBriefType, { base: yushangBriefBase, value: yushangValue });
    yushangManageError('briefing-dialog-error');
    yushangSyncBriefDraftUI();
    yushangRenderBriefPlans();
    yushangRenderManageControls();
  });
  yushangGet('briefing-close').addEventListener('click', () => yushangBriefDialog.close());
  yushangGet('briefing-filter').addEventListener('change', yushangRenderBriefHistory);
  yushangGet('briefing-discard').addEventListener('click', () => {
    const yushangType = yushangBriefType;
    yushangAskManage('放弃草稿？', '将恢复当前服务器上已保存的配置。', '放弃草稿', () => {
      yushangBriefDrafts.delete(yushangType);
      yushangBriefBase = yushangManagement.briefing.data.settings[yushangType];
      yushangFillBriefFields(yushangBriefBase);
      yushangManageError('briefing-dialog-error');
      yushangSyncBriefDraftUI();
      yushangRenderBriefPlans();
      yushangRenderManageControls();
      yushangBriefFields.time.focus();
    });
  });

  yushangGet('briefing-form').addEventListener('submit', (yushangEvent) => {
    yushangEvent.preventDefault();
    const yushangType = yushangBriefType;
    const yushangLabel = yushangBriefTypes.get(yushangType);
    const yushangConfig = yushangReadBriefFields();
    if (!yushangBriefDialog.open || !yushangCanManage('briefing') || !yushangBriefTimeValid(yushangConfig.time)) return;
    const yushangHasConflict = () => yushangBriefDrafts.has(yushangType) && !yushangSameBrief(yushangBriefDrafts.get(yushangType).base, yushangManagement.briefing.data?.settings[yushangType]);
    if (yushangHasConflict()) { yushangSyncBriefDraftUI(); return; }
    yushangAskManage(`保存${yushangLabel}配置？`, yushangConfig.enabled ? `在北京时间 ${yushangConfig.time} 自动生成${yushangLabel}，保存本身不试跑。${yushangBriefCost}` : `将保存${yushangLabel}配置并保持自动生成关闭。保存本身不试跑。`, '确认保存', async () => {
      if (!yushangCanManage('briefing') || yushangHasConflict()) { yushangSyncBriefDraftUI(); return; }
      const yushangView = yushangManagement.briefing;
      const yushangSettings = { ...yushangView.data.settings, [yushangType]: yushangConfig };
      yushangView.busy = true;
      yushangGet('briefing-form').setAttribute('aria-busy', 'true');
      yushangManageError('briefing-dialog-error');
      yushangRenderManageControls();
      try {
        await yushangRequest('/admin/api/briefing', { action: 'save', settings: yushangSettings, confirm: true });
        const yushangDraft = yushangBriefDrafts.get(yushangType);
        if (!yushangDraft || yushangSameBrief(yushangDraft.value, yushangConfig)) {
          yushangBriefDrafts.delete(yushangType);
          if (yushangBriefDialog.open && yushangBriefType === yushangType) yushangBriefDialog.close();
        } else {
          yushangDraft.base = yushangConfig;
          if (yushangBriefType === yushangType) yushangBriefBase = yushangConfig;
        }
        await yushangLoadManage('briefing', `${yushangLabel}配置已保存。`);
      } catch {
        await yushangLoadManage('briefing');
        const yushangMessage = yushangBriefDrafts.has(yushangType) ? '保存未获确认，草稿仍保留。请核对配置后重试。' : '保存未获确认，请核对当前配置。';
        if (yushangBriefDialog.open && yushangBriefType === yushangType) yushangManageError('briefing-dialog-error', yushangMessage);
        else yushangManageError('briefing-error', yushangMessage);
      } finally {
        yushangView.busy = false;
        yushangScheduleBriefRetryPoll();
        yushangGet('briefing-form').removeAttribute('aria-busy');
        yushangRenderManageControls();
        if (document.activeElement === document.body && yushangTab === 'briefing') {
          (yushangBriefDialog.open ? yushangGet('briefing-close') : yushangGet(`plan-${yushangType}`)?.querySelector('[data-yushang-brief-edit]'))?.focus({ preventScroll: true });
        }
      }
    });
  });

  function yushangGenerateBrief(yushangType) {
    if (!yushangCanGenerateBrief(yushangType)) return;
    const yushangLabel = yushangBriefTypes.get(yushangType);
    const yushangKey = yushangTodayBriefKey(yushangType);
    yushangAskManage(`手动生成${yushangLabel}？`, `使用已保存的配置生成当天简报。${yushangBriefCost}未保存的草稿不受影响。`, '确认生成', async () => {
      if (!yushangCanGenerateBrief(yushangType) || yushangTodayBriefKey(yushangType) !== yushangKey) return;
      const yushangView = yushangManagement.briefing;
      yushangView.busy = true;
      yushangSetBriefReceipt(yushangKey, { kind: 'generate', attempt: 0, until: Date.now() + YUSHANG_BRIEF_RECEIPT_POLL_MS });
      yushangManageError('briefing-error');
      yushangGet('briefing-status').textContent = `正在请求生成${yushangLabel}…`;
      yushangRenderManageControls();
      try {
        const yushangResult = await yushangRequest('/admin/api/briefing', { action: 'generate', type: yushangType, confirm: true }, AbortSignal.timeout(12000));
        if (yushangResult?.ok !== true || yushangResult.type !== yushangType || !/^\d{4}-\d{2}-\d{2}$/.test(yushangResult.date) ||
            typeof yushangResult.queued !== 'boolean' || typeof yushangResult.status !== 'string') throw new Error('简报提交回执不完整。');
        if (!yushangResult.queued && !yushangBriefStatuses.has(yushangResult.status)) yushangSetBriefReceipt(yushangKey);
        const yushangStatus = yushangResult.queued ? `已受理${yushangLabel}生成。` :
          `${yushangLabel}未另行安排生成${yushangBriefStatuses.has(yushangResult.status) ? `（${yushangBriefStatuses.get(yushangResult.status)}）` : ''}，请核对简报记录。`;
        await yushangLoadManage('briefing', yushangStatus);
      } catch (yushangError) {
        const yushangRejected = [400, 403, 409].includes(yushangError.yushangHttpStatus);
        if (yushangRejected) yushangSetBriefReceipt(yushangKey);
        await yushangLoadManage('briefing');
        yushangManageError('briefing-error', yushangRejected ? `本机未接受${yushangLabel}生成，请刷新后核对。` :
          `未收到${yushangLabel}生成回执，正在核对记录；不会自动再次提交。`);
      } finally {
        yushangView.busy = false;
        yushangScheduleBriefRetryPoll();
        yushangRenderManageControls();
        if (document.activeElement === document.body && yushangTab === 'briefing') {
          const yushangPlan = yushangGet(`plan-${yushangType}`);
          (yushangPlan?.querySelector('[data-yushang-generate]:not(:disabled)') ?? yushangPlan?.querySelector('[data-yushang-brief-edit]'))?.focus({ preventScroll: true });
        }
      }
    });
  }

  function yushangRenderKeys() {
    const yushangView = yushangManagement.keys.data;
    const yushangRoot = yushangGet('key-list');
    const yushangFocus = document.activeElement?.dataset.yushangRevoke;
    const yushangLan = yushangGet('key-lan');
    const yushangPort = Number.isInteger(yushangView?.port) && yushangView.port > 0 && yushangView.port <= 65535 ? ` · 端口 ${yushangView.port}` : '';
    yushangLan.textContent = !yushangView ? '未取得接入状态' : `${yushangView.lan ? '局域网接入已开启' : '局域网接入未开启'}${yushangPort}`;
    yushangLan.dataset.tone = yushangView?.lan ? 'cyan' : '';
    const yushangItems = yushangView?.items ?? [];
    if (!yushangItems.length) {
      yushangRoot.replaceChildren(yushangEmpty(yushangView ? '还没有 API Key。可为每台设备或客户端单独创建。' : '暂无可用记录。'));
    } else {
      const yushangRows = yushangEl('ul', 'yushang-list yushang-manage-list');
      yushangRows.setAttribute('role', 'list');
      for (const yushangItem of yushangItems) {
        const yushangRow = yushangEl('li', 'yushang-manage-card yushang-key-row');
        const yushangIdentity = yushangEl('div');
        const yushangPrefix = yushangText(yushangItem.prefix);
        yushangIdentity.append(yushangEl('strong', '', yushangText(yushangItem.name)), yushangEl('small', 'yushang-sub yushang-mono', `前缀：${yushangPrefix}`));
        const yushangAccess = yushangEl('div');
        yushangAccess.append(yushangBadge(yushangItem.revoked_at ? '已撤销' : '有效', yushangItem.revoked_at ? '' : 'cyan'),
          yushangEl('small', 'yushang-sub', yushangItem.scope === 'read' ? '只读' : yushangItem.scope === 'write' ? '读写（含预警写入）' : '权限未知'));
        const yushangDates = yushangEl('div', 'yushang-caption');
        yushangDates.append(yushangEl('p', '', `创建：${yushangTime(yushangItem.created_at)}`));
        if (yushangItem.revoked_at) yushangDates.append(yushangEl('p', '', `撤销：${yushangTime(yushangItem.revoked_at)}`));
        const yushangActions = yushangEl('div', 'yushang-actions');
        if (!yushangItem.revoked_at) {
          const yushangRevoke = yushangButton('撤销', () => yushangRevokeKey(yushangItem), 'yushang-quiet yushang-danger', !yushangCanManage('keys'));
          yushangRevoke.dataset.yushangRevoke = String(yushangItem.id);
          yushangRevoke.setAttribute('aria-label', `撤销 ${yushangText(yushangItem.name)}（前缀 ${yushangPrefix}）`);
          yushangRevoke.setAttribute('aria-haspopup', 'dialog');
          yushangActions.append(yushangRevoke);
        }
        yushangRow.append(yushangIdentity, yushangAccess, yushangDates, yushangActions);
        yushangRows.append(yushangRow);
      }
      yushangRoot.replaceChildren(yushangRows);
    }
    if (yushangFocus != null) {
      const yushangTarget = [...yushangRoot.querySelectorAll('[data-yushang-revoke]')].find((yushangButtonNode) => yushangButtonNode.dataset.yushangRevoke === yushangFocus && !yushangButtonNode.disabled);
      (yushangTarget ?? yushangGet('key-list-heading')).focus({ preventScroll: true });
    }
  }

  function yushangClearKeyReveal() {
    yushangKeyRevealSequence += 1;
    yushangKeySecret.value = '';
    yushangGet('key-copy-status').textContent = '';
    yushangGet('key-reveal').hidden = true;
  }

  function yushangCloseKeyDialog() {
    yushangClearKeyReveal();
    if (yushangKeyDialog.open) yushangKeyDialog.close();
  }

  yushangGet('key-add').addEventListener('click', () => {
    if (!yushangCanManage('keys')) return;
    yushangClearKeyReveal();
    yushangGet('key-dialog-title').textContent = '新建 API Key';
    yushangGet('key-form').hidden = false;
    yushangGet('key-form').reset();
    yushangManageError('key-dialog-error');
    yushangKeyDialog.showModal();
  });
  yushangGet('key-close').addEventListener('click', yushangCloseKeyDialog);
  yushangGet('key-finish').addEventListener('click', yushangCloseKeyDialog);
  yushangKeyDialog.addEventListener('cancel', (yushangEvent) => {
    yushangEvent.preventDefault();
    if (!yushangGet('key-close').disabled) yushangCloseKeyDialog();
  });
  yushangKeyDialog.addEventListener('close', () => { if (!yushangKeyDialog.open) yushangClearKeyReveal(); });
  window.addEventListener('pagehide', yushangCloseKeyDialog);

  yushangGet('key-copy').addEventListener('click', async () => {
    if (!yushangKeySecret.value || !yushangKeyDialog.open) return;
    const yushangSequence = yushangKeyRevealSequence;
    try {
      await navigator.clipboard.writeText(yushangKeySecret.value);
      if (yushangSequence === yushangKeyRevealSequence) yushangGet('key-copy-status').textContent = '已复制到剪贴板。';
    } catch {
      if (yushangSequence !== yushangKeyRevealSequence) return;
      yushangKeySecret.focus();
      yushangKeySecret.select();
      yushangGet('key-copy-status').textContent = '浏览器未允许直接复制。Key 已选中，请用系统快捷键复制。';
    }
  });

  yushangGet('key-form').addEventListener('submit', async (yushangEvent) => {
    yushangEvent.preventDefault();
    if (!yushangCanManage('keys') || !yushangKeyDialog.open) return;
    const yushangName = yushangGet('key-name').value.trim();
    if (!yushangName) { yushangManageError('key-dialog-error', '请填写名称。'); yushangGet('key-name').focus(); return; }
    const yushangView = yushangManagement.keys;
    const yushangSequence = yushangKeyRevealSequence;
    const yushangScope = yushangGet('key-scope').value === 'write' ? 'write' : 'read';
    yushangView.busy = true;
    yushangManageError('key-dialog-error');
    yushangGet('key-form').setAttribute('aria-busy', 'true');
    yushangGet('key-create').textContent = '正在创建…';
    yushangRenderManageControls();
    try {
      const { api_key: yushangSecret } = await yushangRequest('/admin/api/keys', { action: 'create', name: yushangName, scope: yushangScope });
      if (typeof yushangSecret !== 'string' || !yushangSecret) throw new Error('创建响应缺少 Key。');
      if (yushangKeyDialog.open && yushangSequence === yushangKeyRevealSequence) {
        yushangGet('key-form').hidden = true;
        yushangGet('key-dialog-title').textContent = 'API Key 已创建';
        yushangKeySecret.value = yushangSecret;
        yushangGet('key-reveal').hidden = false;
        yushangGet('key-copy').focus();
      } else yushangNotify('Key 已创建，但一次性显示已关闭。请在列表中撤销后重新创建。');
    } catch {
      // Never surface server error text or the raw create response: either can contain the secret.
      yushangManageError(yushangKeyDialog.open ? 'key-dialog-error' : 'keys-error', '创建未获确认。请先关闭弹窗、刷新列表并核对，再决定是否重试。');
    } finally {
      yushangGet('key-create').textContent = '创建 Key';
      yushangGet('key-form').removeAttribute('aria-busy');
      yushangView.busy = false;
      yushangRenderManageControls();
      if (yushangKeyDialog.open && yushangGet('key-form').hidden) {
        await yushangLoadManage('keys', 'API Key 已创建。');
      } else if (yushangKeyDialog.open) {
        await yushangLoadManage('keys');
        if (yushangKeyDialog.open) yushangGet('key-name').focus();
      } else await yushangLoadManage('keys');
    }
  });

  function yushangRevokeKey(yushangItem) {
    if (!yushangCanManage('keys')) return;
    yushangAskManage('撤销 API Key？', `「${yushangText(yushangItem.name)}」（前缀 ${yushangText(yushangItem.prefix)}）撤销后，使用它的客户端将失去访问权限。这个操作不可撤回。`, '确认撤销', async () => {
      if (!yushangCanManage('keys') || !yushangManagement.keys.data.items.some((yushangLive) => yushangLive.id === yushangItem.id && !yushangLive.revoked_at)) return;
      const yushangView = yushangManagement.keys;
      yushangView.busy = true;
      yushangGet('keys-status').textContent = '正在撤销…';
      yushangRenderManageControls();
      try {
        const yushangResult = await yushangRequest('/admin/api/keys', { action: 'revoke', id: yushangItem.id, confirm: true });
        if (yushangResult?.ok !== true) throw new Error('撤销响应未确认。');
        await yushangLoadManage('keys', 'API Key 已撤销。');
      } catch {
        await yushangLoadManage('keys');
        yushangManageError('keys-error', '撤销未获确认，请核对列表状态。');
      } finally {
        yushangView.busy = false;
        yushangRenderManageControls();
        if (document.activeElement === document.body && yushangTab === 'keys') yushangGet('key-list-heading').focus({ preventScroll: true });
      }
    });
  }

  const YUSHANG_PUSH_API = '/admin/api/push';
  const yushangPushView = yushangManagement.push;
  const yushangPushPlatforms = new Map([['wecom', '企业微信'], ['feishu', '飞书'], ['dingtalk', '钉钉'], ['custom', '自定义 Webhook']]);
  const yushangPushKinds = new Map([...yushangBriefTypes, ['alert', '重大情报'], ['theme', '题材异动'], ['calendar', '重要日历'], ['sentiment', '市场情绪'], ['ops', '运行通知'], ['update', '软件更新']]);
  const yushangPushStorage = new Map([['saved', '系统凭据库'], ['session', '仅本次运行'], ['missing', '未配置地址'], ['unavailable', '地址暂不可用'], ['env', '服务器环境变量']]);
  const yushangPushStatuses = new Map([
    ['queued', ['待发送', 'attention']], ['sending', ['发送中', 'attention']], ['retry', ['等待重试', 'attention']],
    ['sent', ['已发送', 'cyan']], ['failed', ['发送失败', 'error']], ['unknown', ['结果未知', 'attention']], ['skipped', ['已跳过', '']]
  ]);
  const yushangPushPending = new Set(['queued', 'sending', 'retry']);
  const yushangPushDialog = yushangGet('push-dialog');
  const yushangPushForm = yushangGet('push-form');
  const yushangPushFields = Object.fromEntries(['platform', 'enabled', 'url', 'remember', 'clear', 'start', 'end'].map((yushangName) => [yushangName, yushangGet(`push-${yushangName}`)]));
  const yushangPushChecks = [...yushangGet('push-kinds').querySelectorAll('input')];
  let yushangPushBase = null;

  function yushangNormalizePush(yushangResult) {
    const yushangSettings = yushangResult?.settings;
    if (!yushangSettings || typeof yushangSettings.enabled !== 'boolean' || typeof yushangSettings.has_url !== 'boolean'
        || !yushangPushPlatforms.has(yushangSettings.platform) || !yushangPushStorage.has(yushangSettings.storage)
        || !Number.isSafeInteger(yushangSettings.revision) || !Array.isArray(yushangResult.items)
        || !Array.isArray(yushangSettings.kinds) || !yushangSettings.kinds.every((yushangKind) => yushangPushKinds.has(yushangKind))
        || !yushangBriefTimeValid(yushangSettings.start) || !yushangBriefTimeValid(yushangSettings.end)) throw new Error('推送设置不完整。');
    const { enabled, platform, kinds, start, end, revision, storage, has_url, vault } = yushangSettings;
    // Keep only the documented, non-secret response fields; never populate the address input from a response.
    return { settings: { enabled, platform, kinds, start, end, revision, storage, has_url, vault: vault === 'macos' || vault === 'windows' ? vault : 'memory' },
      items: yushangResult.items.filter((yushangItem) => Number.isSafeInteger(yushangItem?.id)).map((yushangItem) => {
        const { id, kind, created_at, updated_at, status, attempts, code, next_at, can_retry } = yushangItem;
        return { id, kind, created_at, updated_at, status, attempts, code, next_at, can_retry };
      }) };
  }

  function yushangPushScope(yushangSettings) {
    const yushangHours = yushangSettings.start === yushangSettings.end ? '全天' : `${yushangSettings.start}–${yushangSettings.end}${yushangSettings.end < yushangSettings.start ? '（跨午夜）' : ''}`;
    return `${yushangHours}（北京时间） · ${yushangSettings.kinds.map((yushangKind) => yushangPushKinds.get(yushangKind)).join('、') || '未选分类'}`;
  }

  function yushangRenderPush() {
    const yushangSettings = yushangPushView.data?.settings;
    const yushangEnabled = yushangGet('push-enabled-status');
    yushangEnabled.textContent = !yushangSettings ? '未取得推送状态' : !yushangSettings.enabled ? '自动推送已关闭' : yushangSettings.has_url ? '自动推送已开启' : '自动推送已开启 · 地址不可用';
    yushangEnabled.dataset.tone = !yushangSettings?.enabled ? '' : yushangSettings.has_url ? 'cyan' : 'attention';
    yushangGet('push-channel').textContent = yushangSettings ? `${yushangPushPlatforms.get(yushangSettings.platform)} · ${yushangPushStorage.get(yushangSettings.storage)}` : '';
    const yushangSummary = yushangGet('push-summary');
    yushangSummary.hidden = !yushangSettings;
    yushangSummary.textContent = yushangSettings ? yushangPushScope(yushangSettings) : '';
    const yushangRoot = yushangGet('push-history');
    const yushangFocus = document.activeElement?.dataset.yushangPushRetry;
    const yushangItems = yushangPushView.data?.items ?? [];
    if (!yushangItems.length) {
      yushangRoot.replaceChildren(yushangEmpty(yushangSettings ? '还没有推送记录。' : '暂无可用记录。'));
      return;
    }
    const yushangRows = yushangEl('ul', 'yushang-list yushang-manage-list');
    yushangRows.setAttribute('role', 'list');
    for (const yushangItem of yushangItems) {
      const yushangRow = yushangEl('li', 'yushang-manage-card yushang-push-record');
      const yushangKind = yushangItem.kind === 'test' ? '通道测试' : (yushangPushKinds.get(yushangItem.kind) ?? '推送');
      const yushangIdentity = yushangEl('div');
      const [yushangLabel, yushangTone] = yushangPushStatuses.get(yushangItem.status) ?? ['状态未知', 'attention'];
      const yushangTitle = yushangEl('div', 'yushang-actions');
      yushangTitle.append(yushangEl('strong', '', `${yushangKind} #${yushangItem.id}`), yushangBadge(yushangLabel, yushangTone));
      yushangIdentity.append(yushangTitle);
      if (typeof yushangItem.code === 'string' && yushangItem.code) yushangIdentity.append(yushangEl('small', 'yushang-sub', yushangItem.code));
      const yushangDates = yushangEl('div', 'yushang-caption');
      yushangDates.append(yushangEl('p', '', `创建：${yushangTime(yushangItem.created_at)} · 尝试 ${yushangNum(yushangItem.attempts)} 次`));
      if (yushangItem.updated_at !== yushangItem.created_at) yushangDates.append(yushangEl('p', '', `更新：${yushangTime(yushangItem.updated_at)}`));
      if (yushangItem.next_at) yushangDates.append(yushangEl('p', '', `下次尝试：${yushangTime(yushangItem.next_at)}`));
      const yushangActions = yushangEl('div', 'yushang-actions');
      if (yushangItem.can_retry === true) {
        const yushangRetry = yushangButton('重试', () => yushangRetryPush(yushangItem.id, yushangKind), 'yushang-quiet', !yushangCanManage('push'));
        yushangRetry.dataset.yushangPushRetry = String(yushangItem.id);
        yushangRetry.setAttribute('aria-label', `重试${yushangKind} #${yushangItem.id}`);
        yushangRetry.setAttribute('aria-haspopup', 'dialog');
        yushangActions.append(yushangRetry);
      }
      yushangRow.append(yushangIdentity, yushangDates, yushangActions);
      yushangRows.append(yushangRow);
    }
    yushangRoot.replaceChildren(yushangRows);
    if (yushangFocus != null) (yushangRoot.querySelector(`[data-yushang-push-retry="${yushangFocus}"]:not(:disabled)`) ?? yushangGet('push-history-heading')).focus({ preventScroll: true });
  }

  function yushangStopPushPoll() {
    window.clearTimeout(yushangPushView.timer);
    yushangPushView.timer = 0;
  }

  function yushangPlanPushPoll() {
    yushangStopPushPoll();
    if (yushangTab !== 'push' || document.hidden || yushangPushDialog.open || yushangConfirmDialog.open
        || yushangPushView.busy || !yushangPushView.data?.items.some((yushangItem) => yushangPushPending.has(yushangItem.status))) return;
    yushangPushView.timer = window.setTimeout(() => {
      if (yushangTab === 'push' && !document.hidden && !yushangPushDialog.open && !yushangConfirmDialog.open && !yushangPushView.busy) void yushangLoadPush(true);
    }, yushangPushView.delay);
  }

  function yushangLoadPush(yushangQuiet = false, yushangCompletion = '') {
    if (yushangPushView.task) return yushangPushView.task;
    yushangStopPushPoll();
    const yushangStatus = yushangGet('push-status');
    if (!yushangQuiet) {
      yushangPushView.delay = 5000;
      yushangPushView.fresh = false;
      yushangStatus.textContent = '正在读取推送设置和历史…';
      yushangManageError('push-error');
      yushangRenderPushControls();
    }
    yushangPushView.task = (async () => {
      try {
        yushangPushView.data = yushangNormalizePush(await yushangRequest(YUSHANG_PUSH_API));
        yushangPushView.fresh = true;
        if (!yushangQuiet) yushangStatus.textContent = yushangCompletion;
        yushangManageError('push-error');
        yushangRenderPush();
      } catch {
        yushangPushView.fresh = false;
        yushangStatus.textContent = yushangCompletion;
        yushangManageError('push-error', yushangPushView.data ? '读取失败，当前为上次记录，操作已暂停。请刷新状态。' : '未读取到移动推送接口，请检查采集端版本后刷新状态。');
        if (!yushangPushView.data) yushangRenderPush();
      } finally {
        if (yushangQuiet) yushangPushView.delay = Math.min(30000, yushangPushView.delay * 2);
        yushangPushView.task = null;
        yushangRenderPushControls();
        yushangPlanPushPoll();
      }
    })();
    return yushangPushView.task;
  }

  function yushangPushUsesVault(yushangSettings) {
    return yushangSettings.vault !== 'memory' && yushangSettings.storage !== 'env';
  }
  const yushangPushBaseCurrent = () => yushangPushBase && yushangPushView.data?.settings.revision === yushangPushBase.revision
    && yushangPushView.data.settings.storage === yushangPushBase.storage && yushangPushView.data.settings.has_url === yushangPushBase.has_url;

  function yushangRenderPushControls() {
    const yushangSettings = yushangPushView.data?.settings;
    const yushangCanWrite = yushangTab === 'push' && yushangCanManage('push');
    yushangGet('push-edit').disabled = !yushangCanWrite;
    yushangGet('push-test').disabled = !yushangCanWrite || !yushangSettings?.has_url;
    for (const yushangRetry of yushangGet('push-history').querySelectorAll('[data-yushang-push-retry]')) yushangRetry.disabled = !yushangCanWrite;
    if (!yushangPushDialog.open || !yushangPushBase) return;
    const yushangEnv = yushangPushBase.storage === 'env';
    const yushangCanClear = !yushangEnv && (yushangPushBase.has_url || yushangPushBase.storage === 'unavailable');
    const yushangClear = yushangCanClear && yushangPushFields.clear.checked;
    const yushangLocked = !yushangCanWrite || !yushangPushBaseCurrent();
    yushangGet('push-save').disabled = yushangLocked;
    for (const yushangField of [yushangPushFields.platform, yushangPushFields.start, yushangPushFields.end, ...yushangPushChecks]) yushangField.disabled = yushangLocked;
    yushangPushFields.enabled.disabled = yushangLocked || yushangClear;
    yushangPushFields.url.disabled = yushangLocked || yushangEnv || yushangClear;
    yushangPushFields.clear.disabled = yushangLocked || !yushangCanClear;
    yushangPushFields.remember.disabled = yushangLocked || yushangClear || !yushangPushUsesVault(yushangPushBase) || !yushangPushFields.url.value.trim();
    if (yushangPushView.fresh && !yushangPushView.busy && !yushangPushBaseCurrent()) {
      yushangPushFields.url.value = '';
      yushangManageError('push-dialog-error', '设置已变化，请关闭弹窗后重新打开。');
    }
  }

  function yushangOpenPushDialog() {
    if (!yushangCanManage('push') || yushangTab !== 'push') return;
    yushangStopPushPoll();
    yushangPushForm.reset();
    yushangPushBase = yushangPushView.data.settings;
    const yushangEnv = yushangPushBase.storage === 'env';
    yushangPushFields.platform.value = yushangPushBase.platform;
    yushangPushFields.enabled.checked = yushangPushBase.enabled;
    yushangPushFields.start.value = yushangPushBase.start;
    yushangPushFields.end.value = yushangPushBase.end;
    yushangPushFields.remember.checked = yushangPushBase.storage === 'saved';
    for (const yushangCheck of yushangPushChecks) yushangCheck.checked = yushangPushBase.kinds.includes(yushangCheck.value);
    yushangGet('push-address').hidden = yushangEnv;
    yushangGet('push-clear-label').hidden = yushangEnv || (!yushangPushBase.has_url && yushangPushBase.storage !== 'unavailable');
    yushangGet('push-remember-label').hidden = !yushangPushUsesVault(yushangPushBase);
    yushangGet('push-url-hint').textContent = `仅 HTTPS；自定义地址须为公网。${yushangPushBase.has_url ? '留空保留原地址。' : ''}${yushangPushUsesVault(yushangPushBase) ? '' : '新地址仅本次运行可用。'}`;
    const yushangEnvHint = yushangGet('push-env');
    yushangEnvHint.replaceChildren(yushangEnv ? '地址由服务器环境变量 ' : '服务器可用环境变量 ', yushangEl('code', 'yushang-mono', 'ANTITONE_PUSH_WEBHOOK'), yushangEnv ? ' 管理，网页不可替换或清除。首次使用请先保存设置，再测试通道。' : ' 配置地址。');
    yushangManageError('push-dialog-error');
    yushangPushDialog.showModal();
    yushangRenderPushControls();
  }

  function yushangClosePushDialog() {
    yushangPushFields.url.value = '';
    yushangPushBase = null;
    if (yushangPushDialog.open) yushangPushDialog.close();
  }

  function yushangPushPublicHost(yushangHost) {
    const yushangName = yushangHost.toLowerCase().replace(/\.$/, '');
    if (yushangName.startsWith('[')) return /^\[[23][0-9a-f]{3}:/i.test(yushangName) && !/^\[(?:2001:db8:|2002:|3fff:)/i.test(yushangName);
    if (/^(?:\d+\.){3}\d+$/.test(yushangName)) {
      const [yushangA, yushangB, yushangC] = yushangName.split('.').map(Number);
      return !([0, 10, 127].includes(yushangA) || yushangA >= 224 || (yushangA === 100 && yushangB >= 64 && yushangB <= 127)
        || (yushangA === 169 && yushangB === 254) || (yushangA === 172 && yushangB >= 16 && yushangB <= 31)
        || (yushangA === 192 && (yushangB === 168 || (yushangB === 0 && [0, 2].includes(yushangC))))
        || (yushangA === 198 && ([18, 19].includes(yushangB) || (yushangB === 51 && yushangC === 100)))
        || (yushangA === 203 && yushangB === 0 && yushangC === 113));
    }
    // This is only pre-validation; the server must enforce public DNS/IP and outbound request restrictions.
    return yushangName.includes('.') && !/(?:^|\.)(?:localhost|local|localdomain|internal|lan|home|invalid|test)$|(?:^|\.)home\.arpa$/.test(yushangName);
  }

  function yushangReadPushSave() {
    if (!yushangPushDialog.open || !yushangCanManage('push') || !yushangPushBaseCurrent()) return null;
    const { platform: yushangPlatform, enabled: yushangEnabled, url: yushangUrl, remember: yushangRemember, clear: yushangClear, start: yushangStart, end: yushangEnd } = yushangPushFields;
    const yushangIsEnv = yushangPushBase.storage === 'env';
    const yushangIsClear = !yushangIsEnv && !yushangClear.disabled && yushangClear.checked;
    const yushangAddress = yushangIsEnv || yushangIsClear ? '' : yushangUrl.value.trim();
    const yushangAuto = !yushangIsClear && yushangEnabled.checked;
    const yushangKindsSelected = yushangPushChecks.filter((yushangCheck) => yushangCheck.checked).map((yushangCheck) => yushangCheck.value);
    let yushangMessage = '';
    let yushangField = null;
    if (!yushangBriefTimeValid(yushangStart.value) || !yushangBriefTimeValid(yushangEnd.value)) {
      yushangMessage = '请填写有效的开始和结束时间。';
      yushangField = !yushangBriefTimeValid(yushangStart.value) ? yushangStart : yushangEnd;
    } else if (yushangAuto && !yushangKindsSelected.length) {
      yushangMessage = '开启自动推送前请至少选择一个分类。';
      yushangField = yushangPushChecks[0];
    } else if (yushangAddress) {
      const yushangParsed = yushangSafeLink(yushangAddress);
      if (!yushangParsed || yushangParsed.protocol !== 'https:' || /[\s\\#]/u.test(yushangAddress)) yushangMessage = '请输入有效的 HTTPS 地址，不含用户名、密码或片段。';
      else if (yushangPlatform.value === 'custom' && !yushangPushPublicHost(yushangParsed.hostname)) yushangMessage = '自定义 Webhook 必须使用公网 HTTPS 地址。';
      yushangField = yushangUrl;
    } else if (!yushangIsEnv && !yushangIsClear && yushangPushBase.platform !== yushangPlatform.value
        && (yushangPushBase.has_url || yushangPushBase.storage === 'unavailable')) {
      yushangMessage = '更换机器人平台时请填写新地址。';
      yushangField = yushangUrl;
    } else if (yushangAuto && !yushangPushBase.has_url) {
      yushangMessage = yushangIsEnv ? '服务器地址不可用，请检查环境变量或关闭自动推送。' : '启用自动推送前请填写机器人地址。';
      yushangField = yushangIsEnv ? yushangEnabled : yushangUrl;
    }
    yushangManageError('push-dialog-error', yushangMessage);
    if (yushangMessage) { yushangField?.focus(); return null; }
    return {
      action: 'save', confirm: true, revision: yushangPushBase.revision, enabled: yushangAuto, platform: yushangPlatform.value,
      kinds: yushangKindsSelected, start: yushangStart.value, end: yushangEnd.value,
      url: yushangAddress, remember: !yushangIsClear && (yushangAddress ? yushangPushUsesVault(yushangPushBase) && yushangRemember.checked : yushangPushBase.storage === 'saved'), clear: yushangIsClear
    };
  }

  async function yushangWritePush(yushangBody, yushangSuccess) {
    if (yushangTab !== 'push' || yushangPushView.busy) return;
    if (!yushangCanManage('push') || yushangPushView.data.settings.revision !== yushangBody.revision) {
      yushangManageError('push-error', '设置已变化或连接已中断，请刷新状态并核对后再操作。');
      return;
    }
    yushangPushView.busy = true;
    yushangStopPushPoll();
    yushangManageError('push-error');
    yushangGet('push-status').textContent = '正在提交…';
    yushangRenderPushControls();
    let yushangCompletion = '';
    let yushangRejected = '';
    try {
      const yushangRequestTask = yushangRequest(YUSHANG_PUSH_API, yushangBody);
      // The request helper serializes the body synchronously. Do not retain a password draft.
      if (yushangBody.action === 'save') yushangBody.url = '';
      const yushangResult = await yushangRequestTask;
      if (yushangResult?.ok !== true) throw new Error('操作未获确认。');
      yushangCompletion = yushangSuccess;
      if (yushangBody.action === 'save') yushangClosePushDialog();
    } catch (yushangError) {
      // Only translate known fixed codes; never surface unexpected errors or re-send automatically.
      yushangRejected = new Map([
        ['设置已变化，请刷新', '设置已变化，已重新读取。请核对后再操作。'],
        ['请先保存可用的机器人地址', '尚无可用的机器人地址，请检查并保存设置。'],
        ['测试间隔至少 10 秒', '距离上次测试太近，请至少间隔 10 秒。'],
        ['记录过期、设置已变更或当前不可重试', '这条记录已过期、设置已变更或当前不可重试。'],
        ['有消息正在发送，请待回执后再保存', '有消息正在发送，请等待回执后再保存。'],
        ['请检查平台与 HTTPS 地址、域名和必要参数', '请检查机器人平台、HTTPS 地址与必要参数。'],
        ['保存到系统凭据库失败，原配置未变', '系统凭据库保存失败，原设置未变。']
      ]).get(yushangError.message) ?? '';
    } finally {
      if (yushangPushView.task) await yushangPushView.task;
      await yushangLoadPush(false, yushangCompletion);
      yushangPushView.busy = false;
      yushangRenderPushControls();
      yushangPlanPushPoll();
      if (!yushangCompletion) {
        const yushangMessage = yushangRejected || '未收到操作确认，请先核对设置和历史，避免重复提交。';
        yushangManageError('push-error', yushangMessage);
        if (yushangPushDialog.open && yushangPushBaseCurrent()) yushangManageError('push-dialog-error', yushangMessage);
      }
      if (yushangTab === 'push' && document.activeElement === document.body) {
        (yushangPushDialog.open ? yushangGet('push-close') : yushangBody.action === 'save' && !yushangGet('push-edit').disabled ? yushangGet('push-edit') : yushangGet('push-history-heading')).focus({ preventScroll: true });
      }
    }
  }

  function yushangRetryPush(yushangId, yushangLabel) {
    if (!yushangCanManage('push') || yushangTab !== 'push') return;
    const yushangRevision = yushangPushView.data.settings.revision;
    yushangAskManage('重试推送？', `将重新提交${yushangLabel} #${yushangId}，发往当前公共机器人。此前可能已送达，请先核对群消息，避免重复。`, '确认重试', () => {
      if (yushangPushView.data?.items.some((yushangItem) => yushangItem.id === yushangId && yushangItem.can_retry === true)) {
        void yushangWritePush({ action: 'retry', confirm: true, id: yushangId, revision: yushangRevision }, '已提交重试，请查看推送历史。');
      } else yushangManageError('push-error', '这条记录当前不可重试，请核对推送历史。');
    });
  }

  yushangGet('push-edit').addEventListener('click', yushangOpenPushDialog);
  yushangGet('push-close').addEventListener('click', yushangClosePushDialog);
  yushangPushDialog.addEventListener('cancel', (yushangEvent) => { yushangEvent.preventDefault(); yushangClosePushDialog(); });
  yushangPushDialog.addEventListener('close', () => { if (!yushangPushDialog.open) { yushangClosePushDialog(); yushangPlanPushPoll(); } });
  yushangConfirmDialog.addEventListener('close', yushangPlanPushPoll);
  yushangPushFields.url.addEventListener('input', yushangRenderPushControls);
  yushangPushFields.clear.addEventListener('change', () => {
    if (yushangPushFields.clear.checked) { yushangPushFields.enabled.checked = false; yushangPushFields.url.value = ''; }
    yushangRenderPushControls();
  });
  yushangPushForm.addEventListener('submit', (yushangEvent) => {
    yushangEvent.preventDefault();
    const yushangConfig = yushangReadPushSave();
    if (!yushangConfig) return;
    if (!yushangConfig.clear && !yushangConfig.enabled) {
      yushangPushFields.url.value = '';
      void yushangWritePush(yushangConfig, '推送设置已保存。');
      return;
    }
    const yushangTitle = yushangConfig.clear ? '清除机器人地址？' : yushangPushBase.enabled ? '应用自动推送设置？' : '开启自动推送？';
    const yushangCopy = yushangConfig.clear ? '将删除已配置的机器人地址并关闭自动推送。推送历史会保留。' : `将自动发往${yushangPushPlatforms.get(yushangConfig.platform)}公共机器人：${yushangPushScope(yushangConfig)}。不含个人持仓。`;
    const yushangLabel = yushangConfig.clear ? '确认清除' : yushangPushBase.enabled ? '确认应用' : '确认开启';
    yushangConfig.url = '';
    yushangAskManage(yushangTitle, yushangCopy, yushangLabel, () => {
      const yushangConfirmed = yushangReadPushSave();
      if (!yushangConfirmed) return;
      yushangPushFields.url.value = '';
      void yushangWritePush(yushangConfirmed, yushangConfirmed.clear ? '机器人地址已清除，自动推送已关闭。' : '推送设置已保存。');
    }, yushangConfig.clear);
  });
  yushangGet('push-test').addEventListener('click', () => {
    if (!yushangCanManage('push') || yushangTab !== 'push' || !yushangPushView.data.settings.has_url) return;
    const { platform: yushangPlatform, revision: yushangRevision } = yushangPushView.data.settings;
    yushangAskManage('发送测试消息？', `将向当前配置的${yushangPushPlatforms.get(yushangPlatform)}公共机器人发送一条测试消息，不会开启自动推送。`, '确认发送', () => {
      if (yushangPushView.data?.settings.has_url) void yushangWritePush({ action: 'test', confirm: true, revision: yushangRevision }, '已提交通道测试，请查看推送历史。');
    });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) yushangStopPushPoll();
    else if (yushangTab === 'push' && !yushangPushView.busy && !yushangPushDialog.open && !yushangConfirmDialog.open) void yushangLoadPush(true);
  });
  window.addEventListener('pagehide', () => { yushangStopPushPoll(); yushangClosePushDialog(); });

  const YUSHANG_UPDATES_API = '/admin/api/updates';
  const yushangUpdatesView = yushangManagement.updates;
  const yushangUpdatesDialog = yushangGet('updates-dialog');
  const yushangUpdateDot = yushangGet('update-dot');
  const yushangUpdateNavLabel = yushangUpdateDot.parentElement.getAttribute('aria-label');
  const yushangUpdateModes = new Map([['source', '源码运行'], ['managed', '旧版兼容运行'], ['standalone', '独立部署']]);
  const yushangUpdateStatuses = new Map([
    ['unconfigured', ['未配置发布源', '']], ['idle', ['待检查', '']], ['checking', ['检查中', 'attention']],
    ['current', ['已是最新', 'connected']], ['available', ['有可用发布', 'cyan']], ['applying', ['处理中', 'attention']],
    ['failed', ['失败', 'error']], ['released', ['已放行', 'connected']], ['blocked', ['未放行', 'attention']]
  ]);
  const yushangUpdateStatusCopy = new Map([
    ['unconfigured', '此实例未配置发布源，无法检查更新。请向采集端管理员核对安装版本。'], ['idle', '还没有检查结果。点击「检查发布」查看最新版本。'],
    ['checking', '正在检查发布，稍后会自动刷新结果。'], ['current', '此实例没有待处理的更新。'],
    ['applying', '采集端正在处理，请勿重复提交。若服务重启，请在恢复后刷新页面。'],
    ['failed', '本次操作失败，未放行新的桌面版本。'], ['released', '配套桌面版本已放行。'],
    ['blocked', '此发布未放行，当前实例不可应用。']
  ]);
  const yushangUpdatePlatforms = new Map([
    ['darwin-aarch64', 'macOS · Apple 芯片'], ['darwin-x86_64', 'macOS · Intel'],
    ['windows-x86_64', 'Windows · x64'], ['windows-aarch64', 'Windows · ARM64'],
    ['linux-x86_64', 'Linux · x64'], ['linux-aarch64', 'Linux · ARM64']
  ]);
  const yushangUpdatesPending = (yushangStatus) => yushangStatus === 'checking' || yushangStatus === 'applying';
  let yushangUpdatesNotesTarget = '';
  const yushangUpdateVersion = (yushangValue) => typeof yushangValue === 'string' && yushangValue.length <= 80
    && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/.test(yushangValue) ? yushangValue : null;

  function yushangUpdatePublicText(yushangValue, yushangLimit) {
    if (typeof yushangValue !== 'string') return '';
    // Accept only display fields. Keep even URLs and incidental diagnostics out of the UI.
    return yushangValue.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
      .replace(/\b(?:https?|file):\/\/[^\s<>"'，。；、）]+/gi, '[地址已隐藏]')
      .replace(/(?:^|[\s(（:：=])(?:[a-z]:[\\/]|~?[\\/](?=[\w.]))[^\s<>"'，。；、）]+/gim, ' [路径已隐藏]')
      .replace(/\b(?:Bearer\s+|(?:token|api[_ -]?key|authorization|secret|password|signature|csrf)\s*[:=]\s*)(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s，。；、]+)/gi, '[凭据已隐藏]')
      .trim().slice(0, yushangLimit);
  }

  function yushangUpdateRelease(yushangValue) {
    const yushangRelease = yushangUpdateVersion(yushangValue?.release);
    return yushangRelease ? { release: yushangRelease, collector: yushangUpdateVersion(yushangValue.collector), desktop: yushangUpdateVersion(yushangValue.desktop) } : null;
  }

  function yushangNormalizeUpdates(yushangValue) {
    const yushangCurrent = yushangUpdateVersion(yushangValue?.current);
    if (yushangValue?.api !== 1 || typeof yushangValue.configured !== 'boolean' || !yushangUpdateModes.has(yushangValue.mode)
        || !yushangCurrent || !yushangUpdateStatuses.has(yushangValue.status) || !Array.isArray(yushangValue.history)) throw new Error('更新状态不兼容。');
    const yushangConfigured = yushangValue.configured && yushangValue.status !== 'unconfigured';
    const yushangRaw = yushangValue.candidate;
    const yushangCandidate = yushangConfigured && yushangUpdateRelease(yushangRaw);
    const yushangHistory = yushangValue.history.filter((yushangItem) => typeof yushangItem?.status === 'string')
      .sort((yushangA, yushangB) => (Date.parse(yushangB.at) || 0) - (Date.parse(yushangA.at) || 0)).slice(0, 30)
      .map(({ at, release, status, message }) => ({ at: yushangTime(at), release: yushangUpdateVersion(release), status, message: yushangUpdatePublicText(message, 360) }));
    return { configured: yushangConfigured, current: yushangCurrent, mode: yushangValue.mode, status: yushangConfigured ? yushangValue.status : 'unconfigured',
      message: yushangUpdatePublicText(yushangValue.message, 360), checked: yushangTime(yushangValue.checked_at), active: yushangUpdateRelease(yushangValue.active), history: yushangHistory,
      candidate: yushangCandidate ? { ...yushangCandidate, action: ['upgrade', 'approve', 'manual'].includes(yushangRaw.action) ? yushangRaw.action : '', notes: yushangUpdatePublicText(yushangRaw.notes, 6000),
        platforms: [...new Set(yushangList(yushangRaw.platforms).map((yushangPlatform) => yushangUpdatePlatforms.get(yushangPlatform)).filter(Boolean))],
        bytes: Number.isSafeInteger(yushangRaw.bytes) && yushangRaw.bytes >= 0 ? yushangRaw.bytes : null } : null };
  }

  function yushangUpdateAction(yushangData) {
    const yushangCandidate = yushangData?.candidate;
    if (!yushangData?.configured || yushangData.status !== 'available' || !yushangCandidate?.action) return '';
    if (yushangCandidate.action === 'manual') return 'manual';
    if (yushangCandidate.collector && yushangCandidate.collector !== yushangData.current && yushangData.mode === 'source') return 'manual';
    if (yushangCandidate.action === 'approve' && yushangCandidate.collector === yushangData.current && yushangCandidate.desktop) return 'approve';
    if (yushangCandidate.action === 'upgrade' && yushangData.mode !== 'source' && yushangCandidate.collector && yushangCandidate.collector !== yushangData.current) return 'upgrade';
    return '';
  }

  function yushangUpdateActionCopy(yushangData, yushangAction) {
    if (yushangAction === 'upgrade') return '采集端先备份，再升级并重启；升级成功后才会放行配套桌面版本。';
    if (yushangAction === 'approve') return '仅放行与当前采集端配套的已签名桌面版本，不升级采集端。';
    if (yushangAction === 'manual') {
      if (yushangData.mode === 'source') return '请按原部署方式备份数据、更新采集端源码并重启，然后回来检查发布。';
      return '请按原部署方式备份数据、手动升级采集端并重启，然后回来检查发布。';
    }
    return '当前不可执行此发布。';
  }

  function yushangUpdateFacts(yushangPairs) {
    const yushangFacts = yushangEl('dl', 'yushang-update-facts');
    for (const [yushangName, yushangValue] of yushangPairs) {
      const yushangPair = yushangEl('div');
      yushangPair.append(yushangEl('dt', '', yushangName), yushangEl('dd', 'yushang-mono', yushangValue ?? '—'));
      yushangFacts.append(yushangPair);
    }
    return yushangFacts;
  }

  const yushangCanCheckUpdates = (yushangData) => yushangData?.configured && yushangData.status !== 'blocked' && !yushangUpdatesPending(yushangData.status);

  function yushangRenderUpdatesControls() {
    const yushangData = yushangUpdatesView.data;
    const yushangWritable = yushangTab === 'updates' && yushangCanManage('updates') && !yushangUpdatesView.reload && !yushangUpdatesView.task;
    const yushangCheck = yushangGet('updates-check');
    yushangCheck.hidden = yushangUpdatesView.reload;
    yushangCheck.disabled = !yushangWritable || !yushangCanCheckUpdates(yushangData);
    yushangGet('updates-reload').hidden = !yushangUpdatesView.reload;
    yushangGet('updates-notes').disabled = yushangUpdatesView.busy || !!yushangUpdatesView.task;
    const yushangAction = yushangUpdateAction(yushangData);
    const yushangApply = yushangGet('updates-apply');
    yushangGet('updates-dialog-actions').hidden = yushangAction !== 'upgrade' && yushangAction !== 'approve';
    yushangApply.disabled = !yushangWritable || yushangGet('updates-dialog-actions').hidden || yushangUpdatesNotesTarget !== yushangUpdatesTarget(yushangData);
    yushangApply.textContent = yushangAction === 'approve' ? '仅放行桌面补丁' : '备份并升级采集端';
  }

  function yushangRenderUpdates() {
    const yushangData = yushangUpdatesView.data;
    const yushangMode = yushangGet('updates-mode');
    yushangMode.textContent = yushangUpdateModes.get(yushangData?.mode) ?? '';
    yushangMode.hidden = !yushangData;
    yushangGet('updates-current').textContent = yushangData?.current ?? '—';
    yushangGet('updates-active').textContent = yushangData?.active?.desktop ?? (yushangData ? '尚未放行' : '—');
    yushangGet('updates-checked').textContent = `上次检查：${yushangData?.checked === '—' || !yushangData ? '尚未检查' : `${yushangData.checked}（北京时间）`}`;
    const yushangBadgeNode = yushangGet('updates-state');
    const [yushangLabel, yushangTone] = yushangUpdateStatuses.get(yushangData?.status) ?? ['状态不可用', ''];
    yushangBadgeNode.textContent = yushangLabel;
    yushangBadgeNode.dataset.tone = yushangTone;
    const yushangCandidate = yushangData?.candidate;
    if (yushangUpdatesDialog.open && yushangUpdatesNotesTarget !== yushangUpdatesTarget(yushangData)) {
      yushangGet('updates-action-note').textContent = '发布状态已变化。请关闭说明后重新查看。';
    }
    const yushangCandidateRoot = yushangGet('updates-candidate');
    yushangCandidateRoot.hidden = !yushangCandidate;
    yushangCandidateRoot.replaceChildren(...(yushangCandidate ? [yushangUpdateFacts([['发布版本', yushangCandidate.release], ['采集端', yushangCandidate.collector], ['桌面端', yushangCandidate.desktop]])] : []));
    yushangGet('updates-actions').hidden = !yushangCandidate;
    const yushangAction = yushangUpdateAction(yushangData);
    const yushangStatus = yushangGet('updates-status');
    const yushangCopy = yushangUpdateStatusCopy.get(yushangData?.status) ?? (yushangCandidate ? yushangUpdateActionCopy(yushangData, yushangAction) : '暂未返回可用发布。');
    if (yushangStatus.textContent !== yushangCopy) yushangStatus.textContent = yushangCopy;
    yushangManageError('updates-message', yushangData?.message === yushangCopy ? '' : yushangData?.message);
    const yushangHistory = yushangGet('updates-history');
    if (!yushangData?.history.length) yushangHistory.replaceChildren(yushangEmpty(yushangData ? '暂无更新记录。' : '暂未读取到更新记录。'));
    else {
      const yushangRows = yushangEl('ol', 'yushang-list yushang-manage-list');
      for (const yushangItem of yushangData.history) {
        const yushangRow = yushangEl('li', 'yushang-manage-card yushang-update-record');
        const [yushangRecordLabel, yushangRecordTone] = yushangUpdateStatuses.get(yushangItem.status) ?? ['状态未知', ''];
        yushangRow.append(yushangEl('span', '', [yushangItem.at, yushangItem.release].filter(Boolean).join(' · ')), yushangBadge(yushangRecordLabel, yushangRecordTone));
        if (yushangItem.message) yushangRow.append(yushangEl('p', 'yushang-caption', yushangItem.message));
        yushangRows.append(yushangRow);
      }
      yushangHistory.replaceChildren(yushangRows);
    }
    yushangRenderUpdatesControls();
  }

  function yushangAcceptUpdates(yushangData) {
    const yushangPrevious = yushangUpdatesView.data;
    if (yushangData.status === 'applying' && yushangData.mode === 'standalone' && yushangData.candidate?.action === 'upgrade') yushangUpdatesView.upgrading = true;
    if ((yushangUpdatesView.upgrading && yushangData.status === 'released') || (yushangPrevious && yushangData.current !== yushangPrevious.current)) {
      yushangUpdatesView.reload = true;
      yushangManageError('updates-error', '采集端状态已变化，请刷新页面以重新连接并核对放行结果。');
    }
    if (!yushangUpdatesPending(yushangData.status)) yushangUpdatesView.upgrading = false;
    yushangUpdatesView.data = yushangData;
    yushangUpdatesView.fresh = true;
    yushangUpdatesView.delay = 2000;
  }

  function yushangStopUpdatesPoll() {
    window.clearTimeout(yushangUpdatesView.timer);
    yushangUpdatesView.timer = 0;
  }

  function yushangPlanUpdatesPoll() {
    yushangStopUpdatesPoll();
    if (yushangTab !== 'updates' || document.hidden || yushangUpdatesView.busy || yushangUpdatesView.reload || !yushangUpdatesPending(yushangUpdatesView.data?.status)) return;
    yushangUpdatesView.timer = window.setTimeout(() => { void yushangLoadUpdates(); }, yushangUpdatesView.delay);
  }

  const yushangReadUpdates = async () => yushangNormalizeUpdates(await yushangRequest(YUSHANG_UPDATES_API, undefined, AbortSignal.timeout(12000)));

  async function yushangLoadUpdates() {
    if (yushangUpdatesView.task) return yushangUpdatesView.task;
    if (yushangUpdatesView.busy || yushangUpdatesView.reload) return;
    yushangUpdatesView.fresh = false;
    yushangRenderUpdatesControls();
    yushangUpdatesView.task = (async () => {
      try {
        const yushangData = await yushangReadUpdates();
        const yushangWasPending = yushangUpdatesPending(yushangUpdatesView.data?.status);
        yushangManageError('updates-error');
        yushangAcceptUpdates(yushangData);
        if (yushangWasPending && !yushangUpdatesPending(yushangData.status)) void yushangRefreshUpdateDot();
      } catch {
        if (yushangUpdatesView.upgrading || yushangUpdatesView.data?.status === 'applying') {
          yushangUpdatesView.reload = true;
          yushangManageError('updates-error', '采集端连接中断，可能正在重启。待服务恢复后刷新页面，核对采集端版本和放行结果；请勿重复提交。');
        } else {
          yushangManageError('updates-error', yushangUpdatesView.data ? '读取失败，当前为上次记录，操作已暂停。请刷新状态后核对。' : '暂时读取不到版本更新接口，请刷新状态或检查采集端版本。');
          yushangUpdatesView.delay = Math.min(30000, yushangUpdatesView.delay * 2);
        }
      } finally {
        yushangUpdatesView.task = null;
        yushangRenderUpdates();
        yushangPlanUpdatesPoll();
      }
    })();
    return yushangUpdatesView.task;
  }

  function yushangOpenUpdatesNotes() {
    const yushangData = yushangUpdatesView.data;
    const yushangCandidate = yushangData?.candidate;
    if (!yushangCandidate || yushangTab !== 'updates' || yushangUpdatesView.busy || yushangUpdatesView.task) return;
    yushangGet('updates-dialog-title').textContent = `发布说明 · ${yushangCandidate.release}`;
    const yushangSize = yushangCandidate.bytes ? `${yushangNum(yushangCandidate.bytes)} 字节` : '—';
    yushangGet('updates-detail').replaceChildren(yushangDataList([
      ['采集端 / 桌面端', `${yushangCandidate.collector ?? '—'} / ${yushangCandidate.desktop ?? '—'}`],
      ['桌面平台', yushangCandidate.platforms.join('、') || '未列出'], ['采集升级包大小', yushangSize]
    ]));
    yushangGet('updates-notes-text').textContent = yushangCandidate.notes || '此发布没有附带说明。';
    yushangGet('updates-action-note').textContent = yushangUpdateActionCopy(yushangData, yushangUpdateAction(yushangData));
    yushangUpdatesNotesTarget = yushangUpdatesTarget(yushangData);
    yushangRenderUpdatesControls();
    yushangUpdatesDialog.showModal();
  }

  const yushangUpdatesTarget = (yushangData) => JSON.stringify([yushangData?.current, yushangData?.mode, yushangData?.candidate, yushangUpdateAction(yushangData)]);

  async function yushangWriteUpdates(yushangAction, yushangExpected) {
    const yushangBefore = yushangUpdatesView.data;
    if (yushangTab !== 'updates' || !yushangCanManage('updates') || yushangUpdatesView.reload || !yushangCanCheckUpdates(yushangBefore)) return;
    const yushangApply = yushangAction !== 'check';
    if (yushangApply && (yushangExpected !== yushangUpdatesTarget(yushangBefore) || yushangAction !== yushangUpdateAction(yushangBefore))) {
      yushangUpdatesDialog.close();
      yushangManageError('updates-error', '发布已变化，本次未提交。请重新查看说明并确认。');
      return;
    }
    yushangUpdatesView.busy = true;
    yushangStopUpdatesPoll();
    yushangManageError('updates-error');
    if (yushangApply) yushangUpdatesDialog.close();
    const yushangStatus = yushangGet('updates-status');
    yushangStatus.textContent = yushangApply ? '正在核对已确认的发布…' : '正在提交检查…';
    yushangRenderUpdatesControls();
    yushangStatus.focus({ preventScroll: true });
    let yushangPosted = false;
    try {
      if (yushangApply) {
        const yushangLatest = await yushangReadUpdates();
        yushangAcceptUpdates(yushangLatest);
        if (yushangTab !== 'updates' || yushangUpdatesView.reload || !yushangFresh) return;
        if (yushangExpected !== yushangUpdatesTarget(yushangLatest)) {
          yushangManageError('updates-error', '发布已变化，本次未提交。请重新查看说明并确认。');
          return;
        }
        yushangUpdatesView.upgrading = yushangAction === 'upgrade';
      }
      yushangPosted = true;
      const yushangBody = yushangApply ? { action: 'apply', confirm: true, release: yushangBefore.candidate.release } : { action: 'check' };
      yushangAcceptUpdates(yushangNormalizeUpdates(await yushangRequest(YUSHANG_UPDATES_API, yushangBody, AbortSignal.timeout(12000))));
    } catch (yushangError) {
      yushangUpdatesView.fresh = false;
      yushangUpdatesView.upgrading = false;
      const yushangCode = yushangError.yushangHttpStatus;
      yushangUpdatesView.reload = yushangPosted && (yushangCode === 403 || (yushangAction === 'upgrade' && !(yushangCode >= 400 && yushangCode < 500)));
      yushangManageError('updates-error', yushangUpdatesView.reload ? '操作未获确认。待采集端可访问后刷新页面核对结果，请勿重复提交。' :
        !yushangPosted ? '未能核对发布，本次未提交。请刷新状态。' : '操作未获确认。请刷新状态核对结果，再决定是否重试。');
    } finally {
      yushangUpdatesView.busy = false;
      yushangRenderUpdates();
      yushangPlanUpdatesPoll();
      if (yushangPosted && !yushangUpdatesPending(yushangUpdatesView.data?.status)) void yushangRefreshUpdateDot();
    }
  }

  yushangGet('updates-check').addEventListener('click', () => { void yushangWriteUpdates('check'); });
  yushangGet('updates-reload').addEventListener('click', () => window.location.reload());
  yushangGet('updates-notes').addEventListener('click', yushangOpenUpdatesNotes);
  yushangGet('updates-apply').addEventListener('click', () => {
    if (yushangGet('updates-apply').disabled || !yushangUpdatesDialog.open) return;
    const yushangData = yushangUpdatesView.data;
    const yushangAction = yushangUpdateAction(yushangData);
    const yushangExpected = yushangUpdatesTarget(yushangData);
    const yushangUpgrade = yushangAction === 'upgrade';
    yushangAskManage(yushangUpgrade ? '备份并升级采集端？' : '放行桌面补丁？',
      `发布 ${yushangData.candidate.release}。${yushangUpdateActionCopy(yushangData, yushangAction)}${yushangUpgrade ? '服务可能短时断开；恢复后请刷新页面。' : ''}失败不会放行新版本。`,
      yushangUpgrade ? '确认升级' : '确认放行', () => yushangWriteUpdates(yushangAction, yushangExpected), yushangUpgrade);
  });

  function yushangRenderUpdateDot(yushangAvailable) {
    yushangUpdateDot.hidden = !yushangAvailable;
    yushangUpdateDot.parentElement.setAttribute('aria-label', `${yushangUpdateNavLabel}${yushangAvailable ? '（有可用更新）' : ''}`);
  }

  // A state-only refresh keeps the system navigation indicator current without opening an update dialog.
  let yushangUpdateDotTimer = 0;
  let yushangUpdateDotRequest = null;
  function yushangPlanUpdateDot() {
    window.clearTimeout(yushangUpdateDotTimer);
    if (document.hidden) return;
    yushangUpdateDotTimer = window.setTimeout(yushangRefreshUpdateDot, 30000);
  }

  async function yushangRefreshUpdateDot() {
    if (document.hidden || yushangUpdateDotRequest) return;
    const yushangPrevious = yushangState;
    const yushangController = new AbortController();
    yushangUpdateDotRequest = yushangController;
    const yushangTimeout = window.setTimeout(() => yushangController.abort(), 12000);
    try {
      const yushangLatest = await yushangRequest('/admin/api/state', undefined, yushangController.signal);
      if (yushangPrevious === yushangState && !yushangStateTask && !document.hidden) yushangRenderUpdateDot(yushangLatest?.version === 1 && yushangLatest.update_available === true);
    } catch { /* The regular state refresh owns the connection banner. */ }
    finally { window.clearTimeout(yushangTimeout); yushangUpdateDotRequest = null; yushangPlanUpdateDot(); }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { yushangStopUpdatesPoll(); window.clearTimeout(yushangUpdateDotTimer); yushangUpdateDotRequest?.abort(); }
    else {
      void yushangRefreshUpdateDot();
      if (yushangTab === 'updates' && !yushangUpdatesDialog.open && !yushangConfirmDialog.open) void yushangLoadUpdates();
      else yushangPlanUpdatesPoll();
    }
  });
  window.addEventListener('pagehide', () => { yushangStopUpdatesPoll(); window.clearTimeout(yushangUpdateDotTimer); yushangUpdateDotRequest?.abort(); });

  const yushangAIContext = { request: yushangRequest, notify: yushangNotify, refresh: yushangRefresh, instanceLabel: yushangInstanceLabel };
  function yushangOpenTab(yushangEvent) {
    const yushangRequestedTab = window.location.hash.slice(1);
    const yushangHash = yushangInWorkspace && (!yushangRequestedTab || yushangRequestedTab === 'keys') ? 'merchant' : yushangRequestedTab === 'overview' ? 'health' : yushangRequestedTab;
    if (yushangHash === 'yushang-content') return;
    const yushangCurrentNav = yushangNav.find((yushangLink) => yushangLink.dataset.tab === yushangHash) ?? yushangNav.find((yushangLink) => yushangLink.dataset.tab === 'news');
    const yushangNewTab = yushangCurrentNav.dataset.tab;
    if (yushangNewTab === yushangTab) {
      if (yushangEvent) yushangCurrentNav.focus({ preventScroll: true });
      return;
    }
    const yushangHadTab = !!yushangTab;
    for (const yushangDialog of [yushangConfirmDialog, yushangSourceDialog, yushangSourceDetails, yushangPackDialog, yushangStoryDialog, yushangNewsExtra, yushangBriefDialog, yushangBriefRetryDialog, yushangUpdatesDialog]) {
      if (yushangDialog.open) yushangDialog.close();
    }
    if (yushangKeyDialog.open) yushangCloseKeyDialog();
    if (yushangTab === 'briefing') window.clearTimeout(yushangBriefRetryTimer);
    if (yushangTab === 'push') { yushangStopPushPoll(); yushangClosePushDialog(); }
    if (yushangTab === 'updates') yushangStopUpdatesPoll();
    yushangTab = yushangNewTab;
    const yushangIsAI = yushangAITabs.has(yushangNewTab);
    const yushangGroup = yushangCurrentNav.closest('[data-nav]')?.dataset.nav ?? yushangNewTab;
    yushangGroups.forEach((yushangLink) => {
      if (yushangLink.dataset.group === yushangGroup) yushangLink.setAttribute('aria-current', yushangLink.dataset.tab ? 'page' : 'true');
      else yushangLink.removeAttribute('aria-current');
    });
    yushangSubnav.forEach((yushangMenu) => { yushangMenu.hidden = yushangMenu.dataset.nav !== yushangGroup; });
    yushangNav.filter((yushangLink) => !yushangLink.dataset.group).forEach((yushangLink) => {
      if (yushangLink === yushangCurrentNav) yushangLink.setAttribute('aria-current', 'page');
      else yushangLink.removeAttribute('aria-current');
    });
    yushangPanels.forEach((yushangPanel) => { yushangPanel.hidden = yushangPanel.dataset.panel !== (yushangIsAI ? 'ai' : yushangNewTab); });
    if (yushangHadTab) {
      window.scrollTo(0, 0);
      yushangCurrentNav.focus({ preventScroll: true });
      if (yushangSharedCollection() && ['sources', 'domestic', 'packs'].includes(yushangNewTab)) void yushangRefresh();
    }
    if (yushangNewTab === 'news') {
      void yushangLoadTaxonomy();
      if (!yushangNewsSequence) void yushangSearchNews();
    }
    if (yushangNewTab === 'briefing' || yushangNewTab === 'keys') void yushangLoadManage(yushangNewTab);
    if (yushangNewTab === 'push' && !yushangPushView.busy) void yushangLoadPush();
    if (yushangNewTab === 'updates') void yushangLoadUpdates();
    if (yushangNewTab === 'briefing') void yushangLoadBriefModels();
    if (yushangIsAI) {
      const yushangRoot = yushangGet('ai-root');
      Promise.resolve().then(() => {
        if (yushangTab !== yushangNewTab) return;
        if (typeof window.yushangRenderAI !== 'function') throw new Error('AI 页面未加载，请刷新管理台后重试。');
        return window.yushangRenderAI(yushangRoot, yushangAIContext, yushangNewTab);
      }).catch((yushangError) => {
        if (yushangTab === yushangNewTab) yushangRoot.replaceChildren(yushangAlert(yushangError.message || 'AI 页面加载失败。'));
      });
    }
  }
  yushangGet('refresh').addEventListener('click', async () => {
    const yushangControl = yushangGet('refresh');
    yushangControl.disabled = true;
    try {
      const yushangPage = yushangTab;
      const yushangTasks = [yushangRefresh()];
      if (yushangPage === 'keys' || yushangPage === 'briefing') yushangTasks.push(yushangLoadManage(yushangPage));
      if (yushangPage === 'push' && !yushangPushView.busy) yushangTasks.push(yushangLoadPush());
      if (yushangPage === 'updates') yushangTasks.push(yushangLoadUpdates());
      if (yushangPage === 'briefing') yushangTasks.push(yushangLoadBriefModels());
      const [yushangConnected] = await Promise.all(yushangTasks);
      if (yushangConnected) yushangNotify('已刷新本机状态。');
    } finally { yushangControl.disabled = false; }
  });
  document.querySelector('.yushang-skip').addEventListener('click', (yushangEvent) => {
    yushangEvent.preventDefault();
    yushangGet('content').focus({ preventScroll: true });
  });
  window.addEventListener('hashchange', yushangOpenTab);
  window.addEventListener('pageshow', (yushangEvent) => { if (yushangEvent.persisted && yushangSharedCollection()) void yushangRefresh(); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && yushangSharedCollection()) void yushangRefresh();
    yushangScheduleBriefRetryPoll();
  });
  yushangGet('instance-context').textContent = yushangInstancePort;
  yushangOpenTab();
  void yushangRefresh();
  yushangPlanUpdateDot();
})();