(() => {
  'use strict';

  const YUSHANG_AI_PATH = '/admin/api/ai';
  const YUSHANG_AI_PAGES = { models: '模型库', prompts: '提示词', tasks: '标注任务', ailogs: 'AI 请求日志' };
  const YUSHANG_AI_LEGACY_DEFAULTS = { temperature: 0.2, max_tokens: 800, interval_seconds: 15, daily_limit: 100 };
  const YUSHANG_AI_SAMPLE = { title: '', summary: '' };
  const YUSHANG_AI_QUEUE_DRAFT = { id: '', limit: '10', source: '' };
  const YUSHANG_AI_STATUS = {
    pending: '等待标注', queued: '等待标注', running: '正在标注',
    failed: '标注失败', done: '已标注', canceled: '已取消', cancelled: '已取消',
  };
  let yushangPromptDraft = null;
  let yushangAIActive = null;
  let yushangAIBusy = false;

  function yushangEl(yushangTag, yushangClass, ...yushangChildren) {
    const yushangNode = document.createElement(yushangTag);
    if (yushangClass) yushangNode.className = yushangClass;
    yushangNode.append(...yushangChildren.filter((yushangChild) => yushangChild != null));
    return yushangNode;
  }

  function yushangText(yushangValue, yushangMax = 2000) {
    return typeof yushangValue === 'string' ? yushangValue.slice(0, yushangMax) : '';
  }

  function yushangError(yushangValue, yushangSecret) {
    const yushangMessage = yushangText(yushangValue, 500);
    if (!yushangMessage || (yushangSecret && typeof yushangValue === 'string' && yushangValue.includes(yushangSecret)) ||
        /(?:bearer\s+\S+|(?:api[_ -]?key|token|authorization|password)\s*[:=]\s*\S+|\bsk-[\w-]{8,}|https?:\/\/)/i.test(yushangMessage)) {
      return '操作未完成，请检查本机配置后重试。';
    }
    return yushangMessage.replace(/^今日 AI 调用额度已用完（UTC 零点恢复）。$/, '今日非简报调用额度已用完（北京时间 08:00 恢复）。');
  }

  function yushangEndpoint(yushangValue) {
    try {
      if (typeof yushangValue !== 'string' || !/^https?:\/\/[^/?#]+(?:\/[a-z0-9._~/-]*)?$/i.test(yushangValue) ||
          /[?#\\@]/.test(yushangValue) || /\/(?:\.{1,2})(?:\/|$)/.test(yushangValue)) return '';
      const yushangURL = new URL(yushangValue);
      if (yushangURL.protocol === 'http:' && !/^(?:localhost|\[::1\]|127(?:\.\d{1,3}){3})$/.test(yushangURL.hostname)) return '';
      return yushangURL.href.replace(/\/+$/, '');
    } catch { return ''; }
  }

  function yushangDate(yushangValue) {
    if (typeof yushangValue !== 'string' || !yushangValue) return '时间未记录';
    const yushangWhen = new Date(yushangValue);
    if (!Number.isFinite(yushangWhen.valueOf())) return '时间未记录';
    return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short', hour12: false }).format(yushangWhen);
  }

  function yushangCount(yushangValue) {
    return Number.isSafeInteger(yushangValue) && yushangValue >= 0 ? String(yushangValue) : '—';
  }

  function yushangLimitLabel(yushangValue) {
    return yushangValue === 0 ? '不限' : yushangCount(yushangValue);
  }

  function yushangCostCopy(yushangDailyLimit) {
    if (!Number.isSafeInteger(yushangDailyLimit) || yushangDailyLimit < 0) return '';
    const yushangLocal = yushangDailyLimit === 0 ? '本机非简报调用每日不限次' : `各模型的非简报调用共享每日 ${yushangDailyLimit} 次上限`;
    return `${yushangLocal}。标注、回填、模型测试和获取模型列表均计入；简报不受该上限限制，也不占用该预算。模型服务商仍可能限流或计费。`;
  }

  function yushangPositiveCap(yushangValue, yushangFallback) {
    return Number.isSafeInteger(yushangValue) && yushangValue > 0 ? yushangValue : yushangFallback;
  }

  function yushangVersion(yushangValue) {
    return Number.isSafeInteger(yushangValue) && yushangValue >= 0 ? `v${yushangValue}` : '版本未记录';
  }

  function yushangButton(yushangLabel, yushangHandler, yushangKind = '', yushangDisabled = false) {
    const yushangControl = yushangEl('button', `yushang-ai-button${yushangKind ? ` yushang-ai-${yushangKind}` : ''}`, yushangLabel);
    yushangControl.type = 'button';
    yushangControl.disabled = yushangDisabled;
    if (yushangHandler) yushangControl.addEventListener('click', yushangHandler);
    return yushangControl;
  }

  function yushangField(yushangName, yushangLabel, yushangValue, yushangAttrs = {}, yushangHint = '') {
    const { multiline: yushangMultiline, options: yushangChoices, ...yushangProps } = yushangAttrs;
    const yushangControl = yushangEl(yushangChoices ? 'select' : yushangMultiline ? 'textarea' : 'input', 'yushang-ai-input');
    Object.assign(yushangControl, { name: yushangName, ...yushangProps });
    for (const [yushangOptionValue, yushangOptionText] of yushangChoices || []) {
      const yushangOption = yushangEl('option', '', yushangOptionText);
      yushangOption.value = yushangOptionValue;
      yushangControl.append(yushangOption);
    }
    yushangControl.value = yushangValue ?? '';
    const yushangRow = yushangEl('label', 'yushang-ai-field',
      yushangEl('span', 'yushang-ai-label', yushangLabel), yushangControl,
      yushangHint ? yushangEl('span', 'yushang-ai-hint', yushangHint) : null);
    return { row: yushangRow, control: yushangControl };
  }

  function yushangForm(yushangView, yushangLabel, yushangHandler, ...yushangChildren) {
    const yushangSubmit = yushangButton(yushangLabel, null, 'primary');
    yushangSubmit.type = 'submit';
    const yushangSet = yushangEl('fieldset', 'yushang-ai-fieldset', ...yushangChildren,
      yushangEl('div', 'yushang-ai-actions', yushangSubmit));
    const yushangFormNode = yushangEl('form', '', yushangSet);
    yushangFormNode.addEventListener('submit', (yushangEvent) => {
      yushangEvent.preventDefault();
      if (!yushangAIBusy && yushangAIActive === yushangView) yushangHandler();
    });
    return { form: yushangFormNode, submit: yushangSubmit };
  }

  function yushangMessage(yushangView, yushangValue = '', yushangIsError = false, yushangPageOnly = false) {
    const yushangStatus = (!yushangPageOnly && yushangView.editor?.message) || yushangView.message;
    yushangStatus.textContent = yushangValue;
    yushangStatus.classList.toggle('yushang-ai-message-error', yushangIsError);
    yushangStatus.hidden = !yushangValue;
  }

  function yushangDialog(yushangView, { title, name, content, trigger, initial, dirty, confirm, onClose }) {
    const yushangSlot = confirm ? 'confirmation' : 'editor';
    if (yushangView[yushangSlot] || !yushangVisible(yushangView)) return null;
    const yushangNode = yushangEl('dialog', 'yushang-ai-dialog');
    yushangNode.dataset.aiDialog = name;
    const yushangHeading = yushangEl('h2', '', title);
    yushangHeading.id = `yushang-ai-dialog-${name}`;
    yushangNode.setAttribute('aria-labelledby', yushangHeading.id);
    if (confirm) yushangNode.setAttribute('aria-describedby', content.firstElementChild.id);
    const yushangStatus = yushangEl('p', 'yushang-ai-message');
    yushangStatus.setAttribute('role', 'status');
    yushangStatus.hidden = true;
    const yushangOpener = trigger || document.activeElement;
    const yushangUnload = (yushangEvent) => {
      if (!dirty?.()) return;
      yushangEvent.preventDefault();
      yushangEvent.returnValue = '';
    };
    const yushangEntry = { node: yushangNode, message: yushangStatus, opener: yushangOpener, dirty, finish: yushangFinish, dismiss: yushangDismiss };
    async function yushangDismiss() {
      if (yushangAIBusy || yushangView.confirmation) return false;
      if (dirty?.() && !await yushangConfirm(yushangView, '放弃未保存的更改？', '本次编辑尚未保存。关闭后将丢弃这些更改。', '放弃更改')) return false;
      yushangFinish();
      return true;
    }
    function yushangFinish(yushangResult = false, yushangRestore = true) {
      if (yushangView[yushangSlot] !== yushangEntry) return;
      yushangView[yushangSlot] = null;
      if (dirty) window.removeEventListener('beforeunload', yushangUnload);
      if (yushangNode.open) yushangNode.close();
      yushangNode.remove();
      if (yushangRestore && yushangVisible(yushangView) && yushangOpener?.isConnected) yushangOpener.focus({ preventScroll: true });
      onClose?.(yushangResult);
    }
    const yushangClose = confirm ? null : yushangButton('×', yushangDismiss, 'quiet');
    if (yushangClose) {
      yushangClose.classList.add('yushang-ai-dialog-close');
      yushangClose.setAttribute('aria-label', '关闭');
      yushangClose.dataset.aiAction = 'close-dialog';
    }
    const yushangInstance = yushangView.api.instanceLabel?.();
    yushangNode.append(yushangEl('header', 'yushang-ai-dialog-heading',
      yushangEl('div', '', yushangHeading, yushangInstance ? yushangEl('p', 'yushang-ai-dialog-instance', yushangInstance) : null),
      yushangClose), yushangStatus, content);
    function yushangCancelDialog(yushangEvent) {
      yushangEvent.preventDefault();
      if (confirm) yushangFinish();
      else void yushangDismiss();
    }
    yushangNode.addEventListener('cancel', yushangCancelDialog);
    yushangNode.addEventListener('keydown', (yushangEvent) => {
      if (confirm && yushangEvent.key === 'Escape' && !yushangEvent.defaultPrevented) yushangCancelDialog(yushangEvent);
    });
    yushangNode.addEventListener('close', () => yushangFinish(), { once: true });
    yushangView[yushangSlot] = yushangEntry;
    yushangView.root.append(yushangNode);
    if (initial && !initial.disabled) initial.autofocus = true;
    else if (yushangClose) yushangClose.autofocus = true;
    yushangNode.showModal();
    if (dirty) window.addEventListener('beforeunload', yushangUnload);
    return yushangEntry;
  }

  function yushangVisible(yushangView) {
    return yushangAIActive === yushangView && yushangView.root.isConnected && !yushangView.root.closest('[hidden]');
  }

  function yushangConfirm(yushangView, yushangTitle, yushangCopy, yushangLabel) {
    if (yushangAIBusy || yushangView.confirmation) return Promise.resolve(false);
    return new Promise((yushangResolve) => {
      const yushangCancel = yushangButton('取消', () => yushangEntry.finish());
      yushangCancel.dataset.aiAction = 'cancel-confirm';
      const yushangAccept = yushangButton(yushangLabel, () => yushangEntry.finish(true), 'primary');
      yushangAccept.dataset.aiAction = 'accept-confirm';
      const yushangCopyNode = yushangEl('p', 'yushang-ai-muted', yushangCopy);
      yushangCopyNode.id = 'yushang-ai-confirm-copy';
      const yushangEntry = yushangDialog(yushangView, { title: yushangTitle, name: 'confirm', confirm: true, initial: yushangCancel,
        content: yushangEl('div', 'yushang-ai-confirm', yushangCopyNode, yushangEl('div', 'yushang-ai-actions', yushangCancel, yushangAccept)),
        onClose: (yushangAccepted) => yushangResolve(yushangAccepted && yushangVisible(yushangView)) });
      if (!yushangEntry) yushangResolve(false);
    });
  }

  function yushangFormDirty(yushangFormNode, yushangExtra) {
    const yushangRead = () => JSON.stringify([...yushangFormNode.elements].filter((yushangField) => yushangField.name &&
      !['api_key', 'remember_key', 'catalog'].includes(yushangField.name)).map((yushangField) =>
      yushangField.type === 'checkbox' ? yushangField.checked : yushangField.value));
    const yushangInitial = yushangRead();
    return () => Boolean(yushangExtra?.() || yushangRead() !== yushangInitial);
  }

  function yushangSetText(yushangNode, yushangValue) {
    if (yushangNode && yushangNode.textContent !== yushangValue) yushangNode.textContent = yushangValue;
  }

  function yushangSetHidden(yushangNode, yushangHidden) {
    if (yushangNode.hidden !== yushangHidden) yushangNode.hidden = yushangHidden;
  }

  function yushangDisable(yushangNode, yushangDisabled) {
    if (!yushangNode) return;
    // Keep a focused control in place until the user moves on; the handler still checks readiness.
    if (yushangDisabled && document.activeElement === yushangNode && !yushangNode.disabled) {
      if (yushangNode.getAttribute('aria-disabled') === 'true') return;
      yushangNode.setAttribute('aria-disabled', 'true');
      yushangNode.addEventListener('blur', () => {
        if (yushangNode.getAttribute('aria-disabled') === 'true') yushangNode.disabled = true;
      }, { once: true });
    } else {
      if (yushangNode.disabled !== yushangDisabled) yushangNode.disabled = yushangDisabled;
      if (!yushangDisabled) yushangNode.removeAttribute('aria-disabled');
    }
  }

  // has_key is a compatibility fallback for the same connection only.
  function yushangKeyStorage(yushangConnection) {
    const yushangStorage = yushangConnection?.key_storage;
    return ['missing', 'session', 'saved', 'unavailable'].includes(yushangStorage) ? yushangStorage :
      yushangConnection?.has_key === true ? 'session' : 'missing';
  }

  function yushangKeyReady(yushangConnection) {
    return ['session', 'saved'].includes(yushangKeyStorage(yushangConnection));
  }

  function yushangKeyLabel(yushangConnection) {
    return { missing: '本实例未配置', session: '仅本次', saved: '系统已保存', unavailable: '系统密钥暂不可读' }[yushangKeyStorage(yushangConnection)];
  }

  function yushangKeyEditor(yushangConnection, yushangScheduler) {
    const yushangKey = yushangField('api_key', 'API 密钥', '',
      { type: 'password', maxLength: 2048, autocomplete: 'new-password', spellcheck: false });
    const yushangLabel = yushangEl('p', 'yushang-ai-key-state');
    yushangLabel.setAttribute('role', 'status');
    const yushangHint = yushangEl('p', 'yushang-ai-hint');
    const yushangRemember = yushangEl('input', 'yushang-ai-checkbox');
    Object.assign(yushangRemember, { type: 'checkbox', name: 'remember_key' });
    const yushangToggle = yushangEl('label', 'yushang-ai-toggle yushang-ai-key-toggle', yushangRemember, '保存到系统，下次启动自动加载');
    const yushangRow = yushangEl('div', 'yushang-ai-key', yushangKey.row, yushangLabel, yushangToggle, yushangHint);
    let yushangStorage, yushangVault, yushangChanged = false;
    const yushangSupportsVault = () => ['macos', 'windows'].includes(yushangVault);
    const yushangDefaultRemember = () => yushangStorage !== 'session';
    function yushangSync() {
      const yushangSupports = yushangSupportsVault();
      const yushangTyped = Boolean(yushangKey.control.value.trim());
      if (!yushangChanged) yushangRemember.checked = yushangSupports && yushangDefaultRemember();
      yushangToggle.hidden = !yushangSupports;
      const yushangDisabled = !yushangSupports || (!yushangTyped && yushangStorage === 'unavailable');
      // Don't drop focus when a background read changes availability.
      yushangRemember.setAttribute('aria-disabled', String(yushangDisabled));
      yushangKey.control.placeholder = yushangStorage === 'missing' ? '输入密钥' : '留空保留原密钥';
      yushangLabel.dataset.keyStorage = yushangStorage;
      yushangSetText(yushangLabel, yushangKeyLabel({ key_storage: yushangStorage }));
      yushangSetText(yushangHint, yushangStorage === 'unavailable' && !yushangTyped ?
        '原保管项保留。可重新填写，或在确认后清除。' : !yushangSupports ?
        '新密钥仅在本次运行有效，重启后需重填。' : yushangRemember.checked ?
        '保存在此系统账户中，不会复制到其他实例。' : '仅在本次运行有效，重启后需重填。');
    }
    function yushangRefreshKey(yushangLatest, yushangLatestScheduler) {
      const yushangNext = yushangKeyStorage(yushangLatest);
      if (yushangStorage === yushangNext && yushangVault === yushangLatestScheduler?.vault) return;
      yushangStorage = yushangNext;
      yushangVault = yushangLatestScheduler?.vault;
      yushangSync();
    }
    yushangRemember.addEventListener('click', (yushangEvent) => {
      if (yushangRemember.getAttribute('aria-disabled') === 'true') yushangEvent.preventDefault();
    });
    yushangRemember.addEventListener('change', () => { yushangChanged = true; yushangSync(); });
    yushangKey.control.addEventListener('input', yushangSync);
    yushangRefreshKey(yushangConnection, yushangScheduler);
    const yushangPreference = () => yushangSupportsVault() && (yushangKey.control.value.trim() ||
      (yushangChanged && yushangRemember.checked !== yushangDefaultRemember() && ['session', 'saved'].includes(yushangStorage)))
      ? yushangRemember.checked : undefined;
    return { row: yushangRow, control: yushangKey.control, refresh: yushangRefreshKey, preference: yushangPreference,
      dirty: () => Boolean(yushangKey.control.value) || (yushangChanged && yushangPreference() !== undefined),
      copy: (yushangRememberKey) => {
        const yushangReplace = yushangStorage === 'unavailable' && yushangKey.control.value.trim() ? '新密钥将替换原系统保管项。' : '';
        const yushangPersist = yushangRememberKey === true ?
          '密钥将保存到系统，采集端重启后自动加载，已配置的付费任务可能恢复运行并产生费用。' :
          yushangRememberKey === false ? '密钥仅本次运行有效，重启后需重新填写。原系统保存项（如有）将移除。' : '';
        return `${yushangReplace}${yushangPersist}`;
      } };
  }

  function yushangFocusAfter(yushangView, yushangAnchor) {
    if (!yushangVisible(yushangView)) return;
    const yushangNext = yushangAnchor?.isConnected ? yushangAnchor :
      yushangAnchor?.dataset.aiFocus && Array.from(yushangView.root.querySelectorAll('[data-ai-focus]')).find((yushangControl) => yushangControl.dataset.aiFocus === yushangAnchor.dataset.aiFocus);
    (yushangNext && !yushangNext.disabled ? yushangNext : yushangView.root.querySelector('h1'))?.focus({ preventScroll: true });
  }

  function yushangApplyUsage(yushangView, yushangLatest) {
    if (typeof yushangLatest?.enabled !== 'boolean') return;
    // Keep the form's configuration snapshot; expose live route/credential metadata separately.
    yushangView.live = { ...yushangView.state, enabled: yushangLatest.enabled, auto_backfill: yushangLatest.auto_backfill,
      models: yushangLatest.models, bindings: yushangLatest.bindings, base_url: yushangLatest.base_url, model: yushangLatest.model,
      key_storage: yushangLatest.key_storage, has_key: yushangLatest.has_key, scheduler: yushangLatest.scheduler };
    yushangView.updateUsage?.(yushangLatest);
    yushangView.editor?.updateUsage?.(yushangView.live);
  }

  function yushangLock(yushangView) {
    yushangView.body.inert = yushangView.toolbar.inert = yushangAIBusy;
    yushangView.body.setAttribute('aria-busy', String(yushangAIBusy));
    if (yushangView.editor) {
      const { node: yushangNode } = yushangView.editor;
      yushangNode.querySelector('.yushang-ai-dialog-content').inert = yushangNode.querySelector('.yushang-ai-dialog-close').inert = yushangAIBusy;
    }
  }

  async function yushangLoad(yushangView) {
    const yushangLoadNumber = ++yushangView.loadNumber;
    try {
      const [yushangPayload, yushangSources] = await Promise.all([
        yushangView.api.request(YUSHANG_AI_PATH),
        yushangView.tab === 'tasks' ? Promise.resolve().then(() => yushangView.api.request('/admin/api/state')).then((yushangAdminState) => {
          if (!Array.isArray(yushangAdminState?.sources)) return null;
          const yushangNames = yushangAdminState.sources.map((yushangSource) => yushangSource?.name)
            .filter((yushangName) => typeof yushangName === 'string' && yushangName.trim());
          return [...new Set(yushangNames)].sort((yushangLeft, yushangRight) => yushangLeft.localeCompare(yushangRight, 'zh-CN'));
        }).catch(() => null) : null,
      ]);
      if (yushangAIActive !== yushangView || yushangLoadNumber !== yushangView.loadNumber) return false;
      if (!yushangPayload || typeof yushangPayload !== 'object' || typeof yushangPayload.enabled !== 'boolean') {
        throw new Error('本机返回的 AI 配置不完整。');
      }
      const { enabled, auto_backfill, coverage, base_url, model, key_storage, has_key, temperature, max_tokens, interval_seconds, daily_limit,
        prompt, default_prompt, version, history, pending, failed, done, today_calls, jobs, models, bindings, logs, scheduler } = yushangPayload;
      yushangView.state = { enabled, auto_backfill, coverage, base_url, model, key_storage, has_key, temperature, max_tokens, interval_seconds, daily_limit,
        prompt, default_prompt, version, history, pending, failed, done, today_calls, jobs, models, bindings, logs, scheduler };
      yushangView.live = yushangView.state;
      yushangView.sources = yushangSources;
      yushangView.updateUsage = null;
      yushangView.body.replaceChildren(YUSHANG_AI_RENDERERS[yushangView.tab](yushangView));
      if (yushangView.updateUsage) {
        yushangWatchUsage(yushangView, yushangLoadNumber);
      }
      return true;
    } catch (yushangFailure) {
      if (yushangAIActive !== yushangView || yushangLoadNumber !== yushangView.loadNumber) return false;
      yushangMessage(yushangView, yushangError(yushangFailure?.message), true);
      if (!yushangView.state) yushangView.body.replaceChildren(yushangEl('div', 'yushang-ai-empty',
        yushangEl('p', '', '读取失败。可以重新连接本机采集端后重试。'),
        yushangButton('重新读取', async () => {
          yushangMessage(yushangView, '正在读取 AI 配置…');
          if (await yushangLoad(yushangView)) yushangMessage(yushangView);
        })));
      return false;
    }
  }

  // Patch live labels/counters in place. A tab switch or a new snapshot retires the watcher.
  function yushangWatchUsage(yushangView, yushangLoadNumber) {
    const yushangCurrent = () => yushangAIActive === yushangView && yushangView.loadNumber === yushangLoadNumber
      && yushangView.root.isConnected && !yushangView.root.closest('[hidden]');
    async function yushangTick() {
      if (!yushangCurrent()) return;
      if (!document.hidden && !yushangAIBusy) {
        try {
          const yushangLatest = await yushangView.api.request(YUSHANG_AI_PATH);
          if (yushangCurrent() && !yushangAIBusy) yushangApplyUsage(yushangView, yushangLatest);
        } catch { /* 保留上次读数；后台刷新不改变页面和编辑状态。 */ }
      }
      if (yushangCurrent()) window.setTimeout(yushangTick, 4000);
    }
    window.setTimeout(yushangTick, 4000);
  }

  async function yushangReload(yushangView, yushangSuccess) {
    if (yushangAIBusy || yushangAIActive !== yushangView) return;
    const yushangAnchor = document.activeElement;
    yushangAIBusy = true;
    yushangLock(yushangView);
    yushangMessage(yushangView, '正在读取最新状态…');
    try {
      if (await yushangLoad(yushangView)) yushangMessage(yushangView, yushangSuccess);
    } finally {
      yushangAIBusy = false;
      if (yushangAIActive) yushangLock(yushangAIActive);
      yushangFocusAfter(yushangView, yushangAnchor);
    }
  }

  async function yushangPost(yushangView, yushangBody, yushangOptions) {
    if (yushangAIBusy || yushangAIActive !== yushangView || yushangView.root.closest('[hidden]')) return;
    const yushangEditor = yushangView.editor;
    const yushangAnchor = document.activeElement;
    yushangAIBusy = true;
    yushangLock(yushangView);
    yushangMessage(yushangView, yushangOptions.working || '正在提交到本机采集端…');
    try {
      const yushangResponse = await yushangView.api.request(YUSHANG_AI_PATH, yushangBody);
      if (yushangOptions.local) {
        const yushangSuccess = yushangOptions.local(yushangResponse);
        if (yushangAIActive === yushangView) yushangMessage(yushangView, yushangSuccess);
        return;
      }
      if (yushangOptions.preview) {
        if (!yushangResponse?.result || typeof yushangResponse.result !== 'object' || Array.isArray(yushangResponse.result)) {
          throw new Error('没有收到有效标注结果。');
        }
        yushangView.testResult = yushangResponse.result;
        if (yushangAIActive === yushangView) {
          yushangOptions.preview(yushangResponse.result);
          yushangMessage(yushangView, '试跑完成。结果未写入报道库。');
        }
        return;
      }
      if (yushangResponse?.ok !== true) throw new Error(yushangResponse?.error || '本机未确认操作成功。');
      yushangOptions.committed?.();
      yushangEditor?.finish(true, false);
      const yushangSuccess = typeof yushangOptions.success === 'function' ? yushangOptions.success(yushangResponse) : yushangOptions.success;
      const yushangCurrent = yushangAIActive;
      const yushangLoaded = await yushangLoad(yushangCurrent);
      if (yushangAIActive === yushangCurrent && !yushangLoaded && yushangCurrent.state) {
        yushangCurrent.body.replaceChildren(yushangEl('div', 'yushang-ai-empty',
          yushangEl('p', '', '操作已完成，但未取到新状态。重新读取前不会再次提交。'),
          yushangButton('重新读取', async () => {
            if (await yushangLoad(yushangCurrent)) yushangMessage(yushangCurrent);
          })));
      }
      if (yushangAIActive === yushangCurrent && yushangLoaded) yushangMessage(yushangCurrent, yushangSuccess);
      if (!yushangView.root.isConnected || yushangView.root.closest('[hidden]')) yushangView.api.notify?.(yushangSuccess);
      try { await yushangView.api.refresh?.(); } catch { /* 本地操作已完成。 */ }
    } catch (yushangFailure) {
      if (yushangAIActive === yushangView) {
        yushangMessage(yushangView, yushangError(yushangFailure?.message, yushangBody.api_key), true);
      }
      if (yushangAIActive !== yushangView || yushangView.root.closest('[hidden]')) yushangView.api.notify?.('AI 操作失败', true);
    } finally {
      if ((yushangOptions.local || yushangOptions.preview) && yushangAIActive === yushangView && yushangView.updateUsage) {
        try {
          const yushangLatest = await yushangView.api.request(YUSHANG_AI_PATH);
          if (yushangAIActive === yushangView) yushangApplyUsage(yushangView, yushangLatest);
        } catch { /* 保留上次读数，不重绘草稿。 */ }
      }
      yushangAIBusy = false;
      if (yushangAIActive) yushangLock(yushangAIActive);
      yushangFocusAfter(yushangView, yushangEditor && !yushangView.editor ? yushangEditor.opener : yushangAnchor);
    }
  }

  function yushangModelValues(yushangState) {
    const yushangValues = {
      base_url: yushangEndpoint(yushangState.base_url), model: yushangText(yushangState.model, 200),
      enabled: yushangState.enabled,
    };
    for (const [yushangName, yushangLegacyDefault] of Object.entries(YUSHANG_AI_LEGACY_DEFAULTS)) {
      yushangValues[yushangName] = yushangState[yushangName] ?? yushangState.scheduler?.defaults?.[yushangName] ?? yushangLegacyDefault;
    }
    return yushangValues;
  }

  function yushangModelRoute(yushangState, yushangTask = 'annotation') {
    const yushangBinding = yushangState.bindings?.[yushangTask];
    const yushangIds = yushangBinding?.model_ids;
    if (yushangBinding?.needs_confirmation) return { ready: false, mode: 'review', label: '分配待确认，暂不发送' };
    if (Array.isArray(yushangIds) && yushangIds.length) {
      const yushangOrdered = yushangIds.map((yushangId) => Array.isArray(yushangState.models)
        ? yushangState.models.find((yushangEntry) => yushangEntry?.id === yushangId) : null);
      const yushangCandidates = ['priority', 'round_robin'].includes(yushangBinding.strategy) ? yushangOrdered : yushangOrdered.slice(0, 1);
      const yushangEligible = yushangCandidates.filter((yushangEntry) => yushangEntry?.enabled && yushangEntry.model && yushangEndpoint(yushangEntry.base_url));
      const yushangTargets = yushangEligible.filter(yushangKeyReady);
      const yushangWaiting = yushangEligible.map(yushangKeyLabel).filter(Boolean);
      const yushangKeyIssue = yushangTargets.length ? '' : [...new Set(yushangWaiting)].join(' / ');
      return { ready: yushangTargets.length > 0, mode: 'bound', target: yushangTargets.map((yushangEntry) =>
        `${yushangText(yushangEntry.name, 160) || yushangText(yushangEntry.model, 160)} · ${yushangEndpoint(yushangEntry.base_url)}`).join('；'),
        label: yushangTargets.length ? '独立分配' : yushangKeyIssue ? `已绑定模型不可用：${yushangKeyIssue}` : '已绑定模型不可用，不改投其他路线' };
    }
    if (yushangTask === 'backfill' && yushangState.auto_backfill === true) {
      const yushangAnnotation = yushangModelRoute(yushangState);
      return { ...yushangAnnotation, mode: 'inherit', label: yushangAnnotation.ready ? '沿用新闻标注路线' : `沿用新闻标注路线 · ${yushangAnnotation.label}` };
    }
    const yushangURL = yushangEndpoint(yushangState.base_url);
    if (yushangURL && yushangState.model) {
      if (yushangKeyReady(yushangState)) {
        return { ready: true, mode: 'legacy', label: '旧版默认连接', target: `${yushangText(yushangState.model, 160)} · ${yushangURL}` };
      }
      return { ready: false, mode: 'legacy', label: `旧版默认连接：${yushangKeyLabel(yushangState)}` };
    }
    return { ready: false, mode: 'legacy', label: '未分配模型，旧版默认连接也未就绪' };
  }

  function yushangRouteCopy(yushangRoute) {
    return yushangRoute.target ? `${yushangRoute.label}：${yushangRoute.target}` : yushangRoute.label;
  }

  function yushangAutomation(yushangView) {
    const yushangBadges = [['自动标注', 'annotation', 'enabled'], ...(typeof yushangView.state.auto_backfill === 'boolean' ?
      [['自动回填', 'backfill', 'auto_backfill']] : [])].map(([yushangLabel, yushangTask, yushangFlag]) =>
      [yushangLabel, yushangTask, yushangFlag, yushangEl('span', 'yushang-ai-auto-state')]);
    const yushangPrevious = yushangView.updateUsage;
    yushangView.updateUsage = (yushangLatest) => {
      yushangPrevious?.(yushangLatest);
      for (const [yushangLabel, yushangTask, yushangFlag, yushangBadge] of yushangBadges) {
        const yushangReady = yushangModelRoute(yushangView.live, yushangTask).ready;
        const yushangEnabled = yushangLatest[yushangFlag];
        const yushangStatus = !yushangEnabled ? '关闭' : !yushangLatest.enabled ? '暂停（标注关闭）' : yushangReady ? '开启' : '开启，等待模型';
        yushangSetText(yushangBadge, `${yushangLabel}：${yushangStatus}`);
        yushangBadge.toggleAttribute('data-active', Boolean(yushangLatest.enabled && yushangEnabled && yushangReady));
      }
    };
    yushangView.updateUsage(yushangView.state);
    return yushangEl('div', 'yushang-ai-automation', ...yushangBadges.map(([, , , yushangBadge]) => yushangBadge));
  }

  function yushangDialogButton(yushangLabel, yushangAction, yushangHandler, yushangKind) {
    const yushangTrigger = yushangButton(yushangLabel, (yushangEvent) => yushangHandler(yushangEvent.currentTarget), yushangKind);
    yushangTrigger.dataset.aiAction = yushangTrigger.dataset.aiFocus = yushangAction;
    yushangTrigger.setAttribute('aria-haspopup', 'dialog');
    return yushangTrigger;
  }

  function yushangOpenSettings(yushangView, yushangTrigger, yushangFocusKey = false) {
    const yushangState = yushangView.state;
    const yushangSaved = yushangModelValues(yushangState);
    const yushangScheduler = yushangState.scheduler;
    const yushangDefaults = yushangScheduler?.defaults;
    const yushangCap = yushangPositiveCap(yushangScheduler?.concurrency_max, 0);
    const yushangHasGlobal = yushangCap > 0 && Number.isSafeInteger(yushangScheduler.global_limit ?? yushangDefaults?.global_limit);
    const yushangSupportsBackfill = typeof yushangState.auto_backfill === 'boolean';
    const yushangModernToken = yushangPositiveCap(yushangScheduler?.max_tokens_max, 0);
    const yushangModernDaily = yushangPositiveCap(yushangScheduler?.daily_limit_max, 0);
    const yushangIntervalMin = yushangSupportsBackfill || yushangScheduler?.interval_min === 0 ? 0 : 5;
    const yushangURLField = yushangField('base_url', 'API 基础地址', yushangSaved.base_url,
      { type: 'url', placeholder: 'https://api.example.com/v1', autocomplete: 'off', spellcheck: false, maxLength: 512 });
    const yushangModelField = yushangField('model', '模型 ID', yushangSaved.model,
      { autocomplete: 'off', spellcheck: false, maxLength: 200 });
    const yushangKeyField = yushangKeyEditor(yushangView.live, yushangView.live.scheduler);
    const yushangHint = yushangEl('p', 'yushang-ai-note');
    yushangHint.setAttribute('role', 'status');
    function yushangMakeToggle(yushangName, yushangLabel, yushangChecked) {
      const yushangInput = yushangEl('input', 'yushang-ai-checkbox');
      Object.assign(yushangInput, { type: 'checkbox', name: yushangName, checked: yushangChecked });
      return { control: yushangInput, row: yushangEl('label', 'yushang-ai-toggle', yushangInput, yushangLabel) };
    }
    const yushangSwitch = yushangMakeToggle('enabled', '自动标注新报道', yushangSaved.enabled);
    const yushangBackfill = yushangSupportsBackfill ? yushangMakeToggle('auto_backfill', '自动回填历史缺口', yushangState.auto_backfill) : null;
    const yushangModelCap = yushangPositiveCap(yushangDefaults?.concurrency, 0);
    const yushangApplyModels = yushangSupportsBackfill && yushangModelCap && yushangState.models?.length
      ? yushangMakeToggle('apply_model_concurrency', `同时将已有模型并发统一调到 ${yushangModelCap}`, false) : null;
    const yushangRanges = [
      ...(yushangHasGlobal ? [['global_limit', '总并发', 1, yushangCap, 1, `1–${yushangCap}`]] : []),
      ['interval_seconds', '全局发起间隔（秒）', yushangIntervalMin, 3600, 1,
        yushangSupportsBackfill ? '0（不限）至 3600' : yushangIntervalMin === 0 ? '0（不限）或 5–3600' : '5–3600'],
      ['daily_limit', '每日非简报调用上限（次）', yushangModernDaily ? 0 : 1, yushangModernDaily || 5000, 1,
        yushangModernDaily ? '0 不限 · 北京时间 08:00 重置' : '1–5000 · 北京时间 08:00 重置'],
      ['temperature', '温度', 0, 1, 'any', ''],
      ['max_tokens', '最大输出 Token', yushangModernToken ? 0 : 256, yushangModernToken || 4096, 1,
        yushangModernToken ? '0 不限，由上游决定' : '256–4096'],
    ];
    const yushangBudget = new Map(yushangRanges.map(([yushangName, yushangLabel, yushangMin, yushangMax, yushangStep, yushangRangeHint]) => {
      const yushangValue = yushangName === 'global_limit' ? (yushangScheduler.global_limit ?? yushangDefaults?.global_limit) : yushangSaved[yushangName];
      const yushangFieldSet = yushangField(yushangName, yushangLabel, yushangValue,
        { type: 'number', min: yushangMin, max: yushangMax, step: yushangStep, required: true }, yushangRangeHint);
      const yushangInput = yushangFieldSet.control;
      const yushangGap = yushangName === 'max_tokens' && yushangModernToken ? 256 :
        yushangName === 'interval_seconds' && !yushangSupportsBackfill && yushangIntervalMin === 0 ? 5 : 0;
      function yushangCheckRange() {
        const yushangNumber = yushangInput.valueAsNumber;
        yushangInput.setCustomValidity(yushangNumber > 0 && yushangNumber < yushangGap ? `请输入 0 或至少 ${yushangGap}。` : '');
      }
      yushangInput.addEventListener('input', yushangCheckRange);
      yushangCheckRange();
      return [yushangName, yushangFieldSet];
    }));
    const yushangFee = yushangEl('p', 'yushang-ai-hint');
    function yushangShowFee() {
      yushangFee.textContent = yushangCostCopy(yushangBudget.get('daily_limit').control.valueAsNumber);
      yushangFee.hidden = !yushangFee.textContent;
    }
    yushangBudget.get('daily_limit').control.addEventListener('input', yushangShowFee);
    yushangShowFee();
    const yushangRecommend = yushangDefaults && yushangSupportsBackfill ? yushangButton('使用推荐值', () => {
      for (const [yushangName, { control: yushangInput }] of yushangBudget) {
        if (!Number.isFinite(yushangDefaults[yushangName])) continue;
        yushangInput.value = yushangDefaults[yushangName];
        yushangInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
      yushangSwitch.control.checked = yushangDefaults.enabled === true;
      yushangBackfill.control.checked = yushangDefaults.auto_backfill === true;
      yushangMessage(yushangView, '已填入推荐值，保存后才生效。');
    }) : null;
    if (yushangRecommend) yushangRecommend.dataset.aiAction = 'apply-defaults';

    function yushangModelHints() {
      const yushangNext = yushangEndpoint(yushangURLField.control.value.trim());
      const yushangChanged = Boolean((yushangSaved.base_url || yushangKeyStorage(yushangView.live) !== 'missing') && yushangNext && yushangSaved.base_url !== yushangNext);
      yushangKeyField.control.required = yushangChanged;
      yushangHint.hidden = !yushangChanged && !yushangNext.startsWith('http:');
      yushangHint.textContent = [yushangChanged ? '地址已更改，请填写新密钥。' : '',
        yushangNext.startsWith('http:') ? '本机 HTTP 不加密。' : ''].filter(Boolean).join(' ');
    }

    yushangURLField.control.addEventListener('input', yushangModelHints);
    yushangModelHints();

    const yushangClear = yushangButton('清除默认密钥', async () => {
      if (yushangKeyStorage(yushangView.live) === 'missing') return;
      if (!await yushangConfirm(yushangView, '清除旧版默认密钥？',
        `将从本实例移除密钥及对应的系统保存项（如有）。使用默认连接的任务将失去模型访问。${yushangDirty() ? '未保存的其他设置也将丢弃。' : ''}`, '确认清除')) return;
      await yushangPost(yushangView, { action: 'settings', clear_key: true }, { success: '默认密钥已清除。' });
    }, 'quiet');
    yushangClear.dataset.aiAction = 'clear-default-key';
    yushangClear.disabled = yushangKeyStorage(yushangView.live) === 'missing';

    const yushangSettings = yushangForm(yushangView, '保存运行设置', async () => {
      const yushangTypedURL = yushangURLField.control.value.trim();
      const yushangNextURL = yushangEndpoint(yushangTypedURL);
      const yushangModel = yushangModelField.control.value.trim();
      const yushangKey = yushangKeyField.control.value.trim();
      const yushangEnabled = yushangSwitch.control.checked;
      const yushangLive = yushangView.live;
      const yushangCurrentURL = yushangEndpoint(yushangLive.base_url);
      const yushangChanged = Boolean((yushangCurrentURL || yushangKeyStorage(yushangLive) !== 'missing') && yushangNextURL && yushangCurrentURL !== yushangNextURL);
      if ((yushangTypedURL && !yushangNextURL) || (!yushangNextURL && (yushangKey || yushangSaved.base_url))) {
        yushangMessage(yushangView, '请输入 HTTPS 或本机回环 HTTP 基础地址，不含账号、密码、查询参数或片段。', true);
        yushangLegacy.open = true;
        yushangURLField.control.focus();
        return;
      }
      if (yushangKey && !yushangModel) {
        yushangMessage(yushangView, '请填写旧版默认连接的模型 ID。', true);
        yushangLegacy.open = true;
        yushangModelField.control.focus();
        return;
      }
      if ((yushangChanged || yushangCurrentURL !== yushangSaved.base_url) && !yushangKey) {
        yushangMessage(yushangView, '请填写新地址对应的密钥。', true);
        yushangLegacy.open = true;
        yushangKeyField.control.focus();
        return;
      }
      const yushangBody = { action: 'settings', base_url: yushangNextURL, model: yushangModel, enabled: yushangEnabled };
      for (const [yushangName, { control: yushangInput }] of yushangBudget) {
        const yushangNumber = yushangInput.valueAsNumber;
        if (!yushangInput.reportValidity() || !Number.isFinite(yushangNumber)) return;
        yushangBody[yushangName] = yushangNumber;
      }
      if (yushangKey && (yushangNextURL.includes(yushangKey) || yushangModel.includes(yushangKey))) {
        yushangMessage(yushangView, '请将密钥单独填入 API 密钥字段。', true);
        return;
      }
      if (yushangBackfill) yushangBody.auto_backfill = yushangBackfill.control.checked;
      if (yushangApplyModels?.control.checked) yushangBody.apply_model_concurrency = true;
      const yushangRemember = yushangKeyField.preference();
      if (yushangRemember !== undefined) yushangBody.remember_key = yushangRemember;
      const yushangProposed = { ...yushangLive, ...yushangBody,
        key_storage: yushangKey ? (yushangRemember === true ? 'saved' : 'session') : yushangKeyStorage(yushangLive) };
      const yushangAnnotation = yushangModelRoute(yushangProposed);
      const yushangHistory = yushangModelRoute(yushangProposed, 'backfill');
      const yushangAutoCopy = yushangEnabled ? `自动标注新报道：${yushangRouteCopy(yushangAnnotation)}。` :
        '自动标注关闭，不发起新的自动请求；在途请求和先前手动提交的任务仍可能继续。';
      const yushangBackfillCopy = !yushangBackfill ? '' : !yushangBody.auto_backfill ? '自动回填关闭。' : yushangEnabled ?
        `自动回填历史缺口：${yushangRouteCopy(yushangHistory)}。` : '自动回填已勾选，标注总开关关闭时暂停。';
      const yushangKeyCopy = yushangKey && (yushangAnnotation.mode === 'legacy' || yushangHistory.mode === 'legacy')
        ? `保存密钥后，等待中的任务可能立即向旧版默认模型 ${yushangModel} · ${yushangNextURL} 发送报道标题、摘要与提示词，并产生费用。` : '';
      const yushangSendCopy = yushangEnabled && !yushangKeyCopy ?
        '就绪的任务会把报道标题、摘要与提示词发送给所选模型，可能产生费用。' : '';
      const yushangCopy = [yushangAutoCopy, yushangBackfillCopy, yushangKeyCopy, yushangSendCopy, yushangKeyField.copy(yushangRemember),
        yushangCostCopy(yushangBody.daily_limit),
        yushangBody.apply_model_concurrency ? `同时把 ${yushangState.models.length} 个已有模型的并发统一设为 ${yushangModelCap}。` : '']
        .filter(Boolean).join(' ');
      if (!await yushangConfirm(yushangView, '保存运行设置？', yushangCopy, '确认保存')) return;
      if (yushangKey) yushangBody.api_key = yushangKey;
      await yushangPost(yushangView, yushangBody, { success: '运行设置已保存。' });
    }, yushangEl('div', 'yushang-ai-settings-options',
      yushangEl('div', 'yushang-ai-actions', yushangSwitch.row, yushangBackfill?.row), yushangRecommend),
    yushangEl('div', `yushang-ai-grid yushang-ai-budget-grid${yushangSupportsBackfill ? ' yushang-ai-flow-budget' : ''}`,
      ...Array.from(yushangBudget.values(), ({ row }) => row)),
    yushangFee, yushangApplyModels?.row);
    const yushangLegacy = yushangEl('details', 'yushang-ai-details yushang-ai-legacy',
      yushangEl('summary', '', '旧版默认连接'),
      yushangEl('div', 'yushang-ai-grid', yushangURLField.row, yushangModelField.row),
      yushangKeyField.row, yushangHint, yushangEl('div', 'yushang-ai-actions', yushangClear));
    yushangLegacy.open = yushangFocusKey || !Array.isArray(yushangState.models);
    yushangSettings.form.dataset.aiForm = 'settings';
    yushangSettings.form.firstElementChild.insertBefore(yushangLegacy, yushangSettings.form.firstElementChild.lastElementChild);
    yushangSettings.form.addEventListener('invalid', (yushangEvent) => {
      if (yushangLegacy.contains(yushangEvent.target)) yushangLegacy.open = true;
    }, true);
    const yushangDirty = yushangFormDirty(yushangSettings.form, yushangKeyField.dirty);
    const yushangEditor = yushangDialog(yushangView, { name: 'settings', title: '运行设置', trigger: yushangTrigger,
      initial: yushangFocusKey ? yushangKeyField.control : yushangSwitch.control, dirty: yushangDirty,
      content: yushangEl('div', 'yushang-ai-dialog-content', yushangSettings.form) });
    if (yushangEditor) yushangEditor.updateUsage = (yushangLive) => {
      yushangKeyField.refresh(yushangLive, yushangLive.scheduler);
      yushangDisable(yushangClear, yushangKeyStorage(yushangLive) === 'missing');
    };
  }

  function yushangRenderBudgets(yushangView) {
    const yushangState = yushangView.state;
    const yushangUsage = yushangEl('dl', 'yushang-ai-usage');
    function yushangUsageValue(yushangName) {
      const yushangValue = yushangEl('dd', '');
      yushangUsage.append(yushangEl('div', '', yushangEl('dt', '', yushangName), yushangValue));
      return yushangValue;
    }
    const yushangGlobal = yushangState.scheduler ? yushangUsageValue('占用 / 总并发') : null;
    const yushangCalls = yushangUsageValue('今日总调用（含简报）');
    const yushangDailyLimit = yushangUsageValue('非简报上限');
    const yushangInterval = typeof yushangState.auto_backfill === 'boolean' ? yushangUsageValue('发起间隔') : null;
    const yushangUpdateUsage = yushangView.updateUsage;
    yushangView.updateUsage = (yushangLatest) => {
      yushangUpdateUsage?.(yushangLatest);
      yushangSetText(yushangGlobal, `${yushangCount(yushangLatest.scheduler?.active)} / ${yushangCount(yushangLatest.scheduler?.global_limit)}`);
      yushangSetText(yushangCalls, yushangCount(yushangLatest.today_calls));
      yushangSetText(yushangDailyLimit, yushangLimitLabel(yushangLatest.daily_limit));
      if (yushangInterval) {
        const yushangText = yushangLimitLabel(yushangLatest.interval_seconds);
        yushangSetText(yushangInterval, Number.isSafeInteger(yushangLatest.interval_seconds) && yushangLatest.interval_seconds > 0 ? `${yushangText} 秒` : yushangText);
      }
    };
    yushangView.updateUsage(yushangState);
    const yushangSettingsButton = yushangButton('运行设置', (yushangEvent) => yushangOpenSettings(yushangView, yushangEvent.currentTarget));
    yushangSettingsButton.setAttribute('aria-haspopup', 'dialog');
    yushangSettingsButton.dataset.aiAction = yushangSettingsButton.dataset.aiFocus = 'open-settings';
    return yushangEl('section', 'yushang-ai-controls', yushangUsage,
      yushangEl('div', 'yushang-ai-actions yushang-ai-control-actions', yushangAutomation(yushangView), yushangSettingsButton));
  }

  function yushangRenderCoverage(yushangView) {
    if (!yushangView.state.coverage || typeof yushangView.state.coverage !== 'object') return null;
    const yushangHeading = yushangEl('h2', '', '标注覆盖');
    const yushangMetrics = yushangEl('dl', 'yushang-ai-coverage-metrics');
    const yushangHint = yushangEl('p', 'yushang-sr', '缺口指没有标注结果的报道，包含排队、失败、取消与未扫描。');
    yushangHint.id = 'yushang-ai-missing-definition';
    const yushangItems = [['annotated', '已覆盖 / 新闻总量'], ['missing', '未标注缺口'], ['backfill_pending', '历史补标待处理（含在途）'], ['retrying', '待重试']];
    const yushangValues = new Map(yushangItems.map(([yushangName, yushangLabel]) => {
      const yushangValue = yushangEl('dd', '');
      const yushangRow = yushangEl('div', '', yushangEl('dt', '', yushangLabel), yushangValue);
      yushangRow.dataset.aiCoverage = yushangName;
      if (yushangName === 'missing') yushangValue.setAttribute('aria-describedby', yushangHint.id);
      yushangMetrics.append(yushangRow);
      return [yushangName, yushangValue];
    }));
    const yushangPrevious = yushangView.updateUsage;
    yushangView.updateUsage = (yushangLatest) => {
      yushangPrevious?.(yushangLatest);
      if (!yushangLatest.coverage) return;
      for (const [yushangName, yushangNode] of yushangValues) {
        const yushangCountText = yushangCount(yushangLatest.coverage[yushangName]);
        const yushangValue = yushangName === 'annotated' ? `${yushangCountText} / ${yushangCount(yushangLatest.coverage.total)}` : yushangCountText;
        if (yushangNode.textContent !== yushangValue) yushangNode.textContent = yushangValue;
      }
    };
    yushangView.updateUsage(yushangView.state);
    return yushangEl('section', 'yushang-ai-coverage', yushangHeading, yushangMetrics, yushangHint);
  }

  function yushangResult(yushangResultData) {
    const yushangSummary = yushangText(yushangResultData.summary, 6000);
    const yushangImportance = yushangResultData.importance;
    const yushangSentiment = yushangResultData.sentiment;
    const yushangTickers = Array.isArray(yushangResultData.tickers)
      ? yushangResultData.tickers.filter((yushangItem) => typeof yushangItem === 'string' && /^\d{6}$/.test(yushangItem)).slice(0, 25) : [];
    const yushangSectors = Array.isArray(yushangResultData.sectors)
      ? yushangResultData.sectors.slice(0, 20).map((yushangItem) => yushangText(yushangItem, 100)).filter(Boolean) : [];
    const yushangConfidence = yushangResultData.direction_confidence ?? yushangResultData.confidence;
    const yushangKeywords = Array.isArray(yushangResultData.keywords)
      ? yushangResultData.keywords.slice(0, 20).map((yushangItem) => yushangText(yushangItem, 80)).filter(Boolean) : [];
    const yushangItems = [
      ['重要度', Number.isInteger(yushangImportance) && yushangImportance >= 1 && yushangImportance <= 5 ? `${yushangImportance} / 5` : '—'],
      ['情绪', Number.isFinite(yushangSentiment) && Math.abs(yushangSentiment) <= 1 ? new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3, signDisplay: 'exceptZero' }).format(yushangSentiment) : '—'],
      ['证券代码', yushangTickers.join('、') || '—'], ['板块', yushangSectors.join('、') || '—'],
    ];
    if (Number.isFinite(yushangConfidence) && yushangConfidence >= 0 && yushangConfidence <= 1) {
      yushangItems.push(['方向置信度', new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 }).format(yushangConfidence)]);
    }
    if (yushangKeywords.length) yushangItems.push(['关键词', yushangKeywords.join('、')]);
    const yushangOptional = [];
    const yushangPercent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });
    const yushangScore = (yushangValue) => Number.isFinite(yushangValue) && yushangValue >= 0 && yushangValue <= 1;
    const yushangExtraText = (yushangLabel, yushangValue) => {
      const yushangClean = yushangText(yushangValue, 6000).trim();
      if (yushangClean) yushangOptional.push([yushangLabel, yushangClean]);
    };
    yushangExtraText('重要度理由', yushangResultData.importance_reason);
    if (yushangScore(yushangResultData.finance_relevance)) yushangOptional.push(['财经相关性', yushangPercent.format(yushangResultData.finance_relevance)]);
    yushangExtraText('事件标题', yushangResultData.story_title);
    yushangExtraText('事件摘要', yushangResultData.story_digest);
    yushangExtraText('地区', yushangResultData.region);
    yushangExtraText('事件类型', yushangResultData.event_type);
    const yushangCodes = Array.isArray(yushangResultData.taxonomy_codes) ? yushangResultData.taxonomy_codes.slice(0, 30)
      .map((yushangCode) => yushangText(yushangCode, 120).trim()).filter(Boolean) : [];
    if (yushangCodes.length) yushangOptional.push(['分类代码', yushangCodes.join('、')]);
    const yushangThemes = Array.isArray(yushangResultData.themes) ? yushangResultData.themes.slice(0, 30).flatMap((yushangTheme) => {
      const yushangCode = yushangText(yushangTheme?.code, 120).trim();
      return yushangCode ? [yushangEl('li', '', yushangCode,
        yushangScore(yushangTheme.confidence) ? ` · 置信度 ${yushangPercent.format(yushangTheme.confidence)}` : '')] : [];
    }) : [];
    if (yushangThemes.length) yushangOptional.push(['主题', yushangEl('ul', '', ...yushangThemes)]);
    const yushangFacts = (yushangClass, yushangRows) => yushangEl('dl', yushangClass, ...yushangRows.map(([yushangLabel, yushangValue]) =>
      yushangEl('div', '', yushangEl('dt', '', yushangLabel), yushangEl('dd', '', yushangValue))));
    const yushangDetails = yushangOptional.length ? yushangEl('details', 'yushang-ai-result-extra',
      yushangEl('summary', '', '更多标注详情'), yushangFacts('yushang-ai-extra-facts', yushangOptional)) : null;
    if (yushangDetails) yushangDetails.dataset.aiResult = 'extra';
    return yushangEl('div', 'yushang-ai-result', yushangEl('p', 'yushang-ai-copy', yushangSummary || '未返回摘要。'),
      yushangFacts('yushang-ai-result-facts', yushangItems), yushangDetails);
  }

  function yushangRenderPrompts(yushangView) {
    const yushangState = yushangView.state;
    const yushangSavedPrompt = yushangText(yushangState.prompt, 8000);
    let yushangRoute = yushangModelRoute(yushangView.live);
    const yushangValues = yushangPromptDraft || { prompt: yushangSavedPrompt, version: yushangState.version };
    const yushangEditor = yushangField('prompt', '指令草稿', yushangValues.prompt,
      { multiline: true, rows: 12, spellcheck: false, required: true, maxLength: 8000 });
    const yushangSampleTitle = yushangField('title', '样例标题', YUSHANG_AI_SAMPLE.title,
      { required: true, autocomplete: 'off', maxLength: 1000 });
    const yushangSampleSummary = yushangField('summary', '样例摘要（选填）', YUSHANG_AI_SAMPLE.summary,
      { multiline: true, rows: 4, maxLength: 10000 });
    const yushangVersionText = yushangEl('p', 'yushang-ai-metadata');
    const yushangExpanded = yushangEl('pre', 'yushang-ai-copy');
    const yushangPreview = yushangEl('details', 'yushang-ai-details', yushangEl('summary', '', '预览变量替换'), yushangExpanded);
    const yushangResultPanel = yushangEl('div', 'yushang-ai-test-result');
    const yushangDialogResult = yushangEl('div', 'yushang-ai-test-result');
    yushangDialogResult.setAttribute('aria-live', 'polite');

    function yushangShowTest(yushangData) {
      for (const yushangPanel of [yushangResultPanel, yushangDialogResult]) {
        yushangPanel.replaceChildren(yushangEl('h3', '', '最近试跑结果'), yushangResult(yushangData));
      }
    }
    if (yushangView.testResult) yushangShowTest(yushangView.testResult);

    const yushangStale = yushangEl('p', 'yushang-ai-note', '草稿基于旧版本。请对照当前发布版后，确认以当前版本继续编辑。');
    const yushangRebase = yushangButton('以当前版本继续编辑', async () => {
      if (!await yushangConfirm(yushangView, '更新草稿的发布基准',
        '保留草稿内容，将发布基准改为当前版本；这一步不发布提示词。', '以当前版本继续编辑')) return;
      yushangValues.version = yushangState.version;
      yushangPromptDraft = yushangValues;
      yushangSyncPrompt();
    });
    const yushangPromptOpen = yushangDialogButton('查看完整原文', 'open-prompt-source', (yushangTrigger) => {
      const yushangOriginal = yushangEl('pre', 'yushang-ai-copy yushang-ai-prompt-original', yushangSavedPrompt || '暂无发布版。');
      yushangOriginal.tabIndex = 0;
      yushangDialog(yushangView, { name: 'prompt-source', title: `提示词原文 · ${yushangVersion(yushangState.version)}`,
        trigger: yushangTrigger, content: yushangEl('div', 'yushang-ai-dialog-content', yushangOriginal) });
    });
    const yushangLead = yushangSavedPrompt.trim().split(/(?<=。|！|？)|\r?\n/, 2).join('').trim();
    const yushangExcerpt = yushangLead.length > 135 ? `${yushangLead.slice(0, 135)}…` : yushangLead;
    const yushangLivePrompt = yushangEl('section', 'yushang-ai-prompt-published',
      yushangEl('h2', '', '发布版 ', yushangEl('span', 'yushang-ai-version-pill', yushangVersion(yushangState.version))),
      yushangEl('p', '', (yushangExcerpt || '暂无发布版。').replace(/\*\*([^*]+)\*\*/g, '$1')),
      yushangSavedPrompt ? yushangPromptOpen : null);
    const yushangVariables = yushangEl('div', 'yushang-ai-actions yushang-ai-variables',
      ...[['{{title}}', '标题'], ['{{summary}}', '摘要']].map(([yushangToken, yushangLabel]) => {
        const yushangInsert = yushangButton(yushangToken, () => {
          const yushangInput = yushangEditor.control;
          yushangInput.setRangeText(yushangToken, yushangInput.selectionStart, yushangInput.selectionEnd, 'end');
          yushangInput.focus();
          yushangUpdateDraft();
        });
        yushangInsert.setAttribute('aria-label', `插入${yushangLabel}变量 ${yushangToken}`);
        yushangInsert.classList.add('yushang-ai-token');
        return yushangInsert;
      }));

    const yushangPublish = yushangForm(yushangView, '发布新版本', async () => {
      const yushangDraft = yushangEditor.control.value;
      if (yushangValues.version !== yushangState.version || !Number.isSafeInteger(yushangValues.version) || !yushangDraft.trim()) return;
      if (!await yushangConfirm(yushangView, '发布新的标注提示词',
        '新版本将用于后续标注任务，不会改写已有结果。当前发布版会保留在版本历史中。', '发布新版本')) return;
      await yushangPost(yushangView, { action: 'prompt', prompt: yushangDraft, version: yushangValues.version }, {
        success: '提示词新版本已发布。', committed: () => { yushangPromptDraft = null; },
      });
    }, yushangEditor.row, yushangVariables, yushangStale, yushangRebase);
    yushangPublish.form.dataset.aiForm = 'prompt';

    function yushangSyncPrompt() {
      const yushangIsStale = yushangValues.version !== yushangState.version;
      yushangStale.hidden = yushangRebase.hidden = !yushangIsStale;
      yushangPublish.submit.disabled = yushangIsStale || !Number.isSafeInteger(yushangValues.version) ||
        !yushangEditor.control.value.trim() || yushangEditor.control.value === yushangSavedPrompt;
      yushangVersionText.textContent = yushangEditor.control.value === yushangSavedPrompt && !yushangIsStale
        ? '' : `未发布 · 基于 ${yushangVersion(yushangValues.version)}`;
      yushangExpanded.textContent = yushangEditor.control.value.trim().replace(/\{\{(title|summary)\}\}/g, (_, yushangName) => {
        return yushangName === 'title' ? yushangSampleTitle.control.value.trim() : yushangSampleSummary.control.value.trim();
      }) || '请先填写指令草稿。';
    }

    function yushangUpdateDraft() {
      yushangValues.prompt = yushangEditor.control.value;
      yushangPromptDraft = yushangValues.prompt === yushangSavedPrompt && yushangValues.version === yushangState.version
        ? null : yushangValues;
      yushangSyncPrompt();
    }

    function yushangRestoreDraft(yushangNewPrompt) {
      yushangEditor.control.value = yushangNewPrompt;
      yushangValues.version = yushangState.version;
      yushangUpdateDraft();
      yushangEditor.control.focus();
      yushangMessage(yushangView, '已载入草稿。发布后才会更新正式提示词。');
    }

    function yushangConfirmRestore(yushangLabel, yushangNewPrompt) {
      return async () => {
        if (yushangEditor.control.value !== yushangSavedPrompt && yushangEditor.control.value !== yushangNewPrompt &&
            !await yushangConfirm(yushangView, '替换未发布的草稿', `将用${yushangLabel}替换编辑区内容，不改变当前发布版。`, '替换草稿')) return;
        yushangRestoreDraft(yushangNewPrompt);
      };
    }

    yushangEditor.control.addEventListener('input', yushangUpdateDraft);
    for (const [yushangName, yushangFieldRef] of [['title', yushangSampleTitle], ['summary', yushangSampleSummary]]) {
      yushangFieldRef.control.addEventListener('input', () => {
        YUSHANG_AI_SAMPLE[yushangName] = yushangFieldRef.control.value;
        yushangSyncPrompt();
      });
    }
    yushangSyncPrompt();

    const yushangTest = yushangForm(yushangView, '试跑当前草稿', async () => {
      const yushangTitle = yushangSampleTitle.control.value.trim();
      const yushangSummary = yushangSampleSummary.control.value.trim();
      const yushangDraft = yushangEditor.control.value;
      if (!yushangTitle || !yushangDraft.trim()) {
        yushangMessage(yushangView, '请填写样例标题和指令草稿。', true);
        return;
      }
      const yushangConfirmedRoute = yushangRoute;
      if (!yushangConfirmedRoute.ready || !await yushangConfirm(yushangView, '将样例发给模型试跑？',
        `采集端将按新闻标注的分配发送样例标题、摘要和当前草稿。${yushangRouteCopy(yushangConfirmedRoute)}。试跑可能产生费用，不发布提示词，也不写入报道库。`, '确认发送样例')) return;
      if (!yushangRoute.ready || yushangRouteCopy(yushangRoute) !== yushangRouteCopy(yushangConfirmedRoute)) {
        return yushangMessage(yushangView, '试跑路线已变更，请重新确认。', true);
      }
      await yushangPost(yushangView, { action: 'test', title: yushangTitle, summary: yushangSummary, prompt: yushangDraft },
        { working: '已提交试跑，正在等待模型…', preview: yushangShowTest });
    }, yushangSampleTitle.row, yushangSampleSummary.row, yushangPreview);
    yushangTest.form.dataset.aiForm = 'test';
    yushangTest.submit.disabled = !yushangRoute.ready;

    const yushangVersions = Array.isArray(yushangState.history) ? yushangState.history.slice(0, 100) : [];
    const yushangHistoryList = yushangEl('div', 'yushang-ai-history');
    for (const yushangEntry of yushangVersions) {
      if (!yushangEntry || yushangEntry.version === yushangState.version || !Number.isSafeInteger(yushangEntry.version) || typeof yushangEntry.prompt !== 'string') continue;
      const yushangHistoricalPrompt = yushangText(yushangEntry.prompt, 8000);
      const yushangName = yushangVersion(yushangEntry.version);
      yushangHistoryList.append(yushangEl('details', 'yushang-ai-details', yushangEl('summary', '',
        yushangEl('strong', '', yushangName), yushangEl('span', 'yushang-ai-metadata', yushangDate(yushangEntry.at))),
      yushangEl('pre', 'yushang-ai-copy', yushangHistoricalPrompt || '此版本没有指令。'),
      yushangButton('恢复到草稿', yushangConfirmRestore(yushangName, yushangHistoricalPrompt))));
    }
    const yushangDefault = yushangText(yushangState.default_prompt, 8000);
    const yushangHistory = yushangEl('details', 'yushang-ai-details', yushangEl('summary', '', '版本历史'),
      yushangHistoryList.childElementCount ? yushangHistoryList : yushangEl('p', 'yushang-ai-muted', '暂无历史版本。'),
      yushangDefault ? yushangEl('details', 'yushang-ai-details', yushangEl('summary', '', '默认提示词'),
        yushangEl('pre', 'yushang-ai-copy', yushangDefault),
        yushangButton('载入默认草稿', yushangConfirmRestore('默认提示词', yushangDefault))) : null);
    const yushangSampleStatus = yushangEl('p', 'yushang-ai-muted');
    yushangSampleStatus.setAttribute('role', 'status');
    const yushangSamplePanel = yushangEl('details', 'yushang-ai-details', yushangEl('summary', '', '样例试跑'),
      yushangSampleStatus, yushangTest.form, yushangDialogResult);
    yushangView.updateUsage = () => {
      yushangRoute = yushangModelRoute(yushangView.live);
      yushangSetText(yushangSampleStatus, yushangRoute.ready ? '' : yushangRoute.label);
      yushangSetHidden(yushangSampleStatus, !yushangSampleStatus.textContent);
      yushangDisable(yushangTest.submit, !yushangRoute.ready);
    };
    yushangView.updateUsage();
    function yushangOpenPrompt(yushangTrigger, yushangSample = false) {
      const { prompt: yushangOriginal, version: yushangBase } = yushangValues;
      yushangEditor.control.autofocus = yushangSampleTitle.control.autofocus = false;
      if (!yushangSample) {
        yushangEditor.control.setSelectionRange(0, 0);
        yushangEditor.control.scrollTop = 0;
      }
      yushangSamplePanel.open = yushangSample;
      yushangDialog(yushangView, { name: 'prompt', title: '编辑提示词', trigger: yushangTrigger,
        initial: yushangSample ? yushangSampleTitle.control : yushangEditor.control,
        dirty: () => yushangEditor.control.value !== yushangOriginal || yushangValues.version !== yushangBase,
        content: yushangEl('div', 'yushang-ai-dialog-content', yushangVersionText, yushangPublish.form, yushangSamplePanel, yushangHistory),
        onClose: (yushangAccepted) => {
          if (yushangAccepted) return;
          yushangEditor.control.value = yushangOriginal;
          yushangValues.version = yushangBase;
          yushangUpdateDraft();
        } });
    }
    const yushangRefresh = yushangButton('刷新版本', () => yushangReload(yushangView, '发布版本已刷新。'), 'quiet');
    yushangRefresh.dataset.aiFocus = 'refresh-prompt';
    yushangView.toolbar.replaceChildren(yushangRefresh,
      yushangDialogButton('样例试跑', 'open-test', (yushangTrigger) => yushangOpenPrompt(yushangTrigger, true)),
      yushangDialogButton('编辑提示词', 'open-prompt', yushangOpenPrompt, 'primary'));
    return yushangEl('div', 'yushang-ai-columns yushang-ai-prompt-columns', yushangLivePrompt, yushangResultPanel);
  }

  function yushangRenderTasks(yushangView) {
    const yushangState = yushangView.state;
    let yushangRoute = yushangModelRoute(yushangView.live);
    let yushangBackfillRoute = yushangModelRoute(yushangView.live, 'backfill');
    const yushangRetryButtons = [];
    const yushangTargetField = yushangField('id', '报道 ID', YUSHANG_AI_QUEUE_DRAFT.id,
      { required: true, maxLength: 200, autocomplete: 'off', spellcheck: false });
    yushangTargetField.control.addEventListener('input', () => { YUSHANG_AI_QUEUE_DRAFT.id = yushangTargetField.control.value; });
    const yushangBackfillMax = yushangPositiveCap(yushangState.scheduler?.backfill_max, 50);
    const yushangLimitField = yushangField('limit', '最多补标报道数', YUSHANG_AI_QUEUE_DRAFT.limit,
      { type: 'number', required: true, min: 1, max: yushangBackfillMax, step: 1 }, `每次 1–${yushangBackfillMax} 条`);
    yushangLimitField.control.addEventListener('input', () => { YUSHANG_AI_QUEUE_DRAFT.limit = yushangLimitField.control.value; });

    async function yushangSingle(yushangId, yushangIsRetry, yushangJobTask) {
      const yushangRetryBackfill = yushangIsRetry && yushangJobTask === 'backfill';
      const yushangTarget = yushangRetryBackfill ? yushangBackfillRoute : yushangRoute;
      if (!yushangTarget.ready || !yushangId) return;
      const yushangVerb = yushangIsRetry ? '重试' : '标注';
      if (!await yushangConfirm(yushangView, `确认${yushangVerb}单条报道`,
        `报道 ${yushangId} 的标题、摘要与当前发布的提示词将按${yushangRetryBackfill ? '历史补标' : '新闻标注'}路线发送。${yushangRouteCopy(yushangTarget)}。可能产生费用。${yushangView.live.enabled ? '' : '自动标注仍保持关闭。'}`,
        `确认${yushangVerb}`)) return;
      const yushangCurrentRoute = yushangRetryBackfill ? yushangBackfillRoute : yushangRoute;
      if (!yushangCurrentRoute.ready || yushangRouteCopy(yushangCurrentRoute) !== yushangRouteCopy(yushangTarget)) {
        return yushangMessage(yushangView, '任务路线已变更，请重新确认。', true);
      }
      await yushangPost(yushangView, { action: yushangIsRetry ? 'retry' : 'queue', id: yushangId },
        { success: (yushangResponse) => yushangIsRetry ? '重试请求已提交。' : yushangResponse.queued === 0
          ? '该报道已在任务队列中或已有结果，没有重复创建任务。' : '单条报道已提交。' });
    }

    const yushangManual = yushangForm(yushangView, '标注单条', () => {
      const yushangID = yushangTargetField.control.value.trim();
      if (!yushangID) return yushangMessage(yushangView, '请输入报道 ID。', true);
      return yushangSingle(yushangID, false);
    }, yushangTargetField.row);
    yushangManual.form.dataset.aiForm = 'queue';
    const yushangSources = yushangView.sources;
    const yushangChosenSource = YUSHANG_AI_QUEUE_DRAFT.source;
    const yushangMissingSource = yushangChosenSource && !yushangSources?.includes(yushangChosenSource);
    const yushangSourceField = yushangField('source', '来源（选填）', yushangChosenSource, {
      options: [['', '不限来源'], ...(yushangMissingSource ? [[yushangChosenSource, `${yushangChosenSource}（当前不可选）`]] : []),
        ...(yushangSources || []).map((yushangName) => [yushangName, yushangName])],
    }, !yushangSources ? '来源未加载，请刷新队列。' : '');
    const yushangBackfillAllowed = () => yushangBackfillRoute.ready && yushangView.live.enabled && yushangSources !== null;
    const yushangIncludeFailed = yushangState.scheduler?.can_retry_failed === true ? yushangEl('input', 'yushang-ai-checkbox') : null;
    if (yushangIncludeFailed) Object.assign(yushangIncludeFailed, { type: 'checkbox', name: 'include_failed' });
    const yushangBackfill = yushangForm(yushangView, '批量补标', async () => {
      const yushangLimit = Number(yushangLimitField.control.value);
      const yushangSource = yushangSourceField.control.value;
      if (!yushangBackfillAllowed() || (yushangSource && !yushangSources.includes(yushangSource)) ||
          !Number.isInteger(yushangLimit) || yushangLimit < 1 || yushangLimit > yushangBackfillMax) return;
      const yushangScope = yushangSource ? `来源「${yushangSource}」` : '不限来源';
      const yushangRetryFailures = yushangIncludeFailed?.checked === true;
      const yushangConfirmedRoute = yushangBackfillRoute;
      if (!await yushangConfirm(yushangView, '确认批量补标历史报道',
        [`${yushangScope}，最多 ${yushangLimit} 条。可重新提交曾取消的历史任务，已有结果不会重复提交。`,
          `标题、摘要与当前提示词将发送给模型。${yushangRouteCopy(yushangConfirmedRoute)}。可能产生费用。`,
          yushangRetryFailures ? '本次包含失败任务，将按补标路线重新发送，可能重复计费。' : '',
          yushangCostCopy(yushangState.daily_limit)].filter(Boolean).join(' '), '确认批量补标')) return;
      if (!yushangBackfillAllowed() || yushangRouteCopy(yushangBackfillRoute) !== yushangRouteCopy(yushangConfirmedRoute)) {
        return yushangMessage(yushangView, '补标路线已变更，请重新确认。', true);
      }
      const yushangBody = { action: 'backfill', limit: yushangLimit };
      if (yushangSource) yushangBody.source = yushangSource;
      if (yushangRetryFailures) yushangBody.include_failed = true;
      await yushangPost(yushangView, yushangBody, { success: (yushangResponse) => Number.isSafeInteger(yushangResponse.queued)
        ? `已提交 ${yushangResponse.queued} 条补标任务。` : '补标请求已提交，结果以任务状态为准。' });
    }, yushangSourceField.row, yushangLimitField.row, yushangIncludeFailed ?
      yushangEl('label', 'yushang-ai-toggle', yushangIncludeFailed, '包含失败任务') : null);
    yushangBackfill.form.dataset.aiForm = 'backfill';
    function yushangSyncBackfillSubmit() {
      const yushangChosen = yushangSourceField.control.value;
      yushangDisable(yushangBackfill.submit, !yushangBackfillAllowed() || Boolean(yushangChosen && !yushangSources?.includes(yushangChosen)));
    }
    yushangSourceField.control.addEventListener('change', () => {
      YUSHANG_AI_QUEUE_DRAFT.source = yushangSourceField.control.value;
      yushangSyncBackfillSubmit();
    });

    const yushangJobs = yushangEl('div', 'yushang-ai-jobs');
    for (const yushangJob of Array.isArray(yushangState.jobs) ? yushangState.jobs.slice(0, 100) : []) {
      if (!yushangJob || typeof yushangJob !== 'object') continue;
      const yushangId = yushangText(yushangJob.id, 256);
      const yushangHasResult = yushangJob.result && typeof yushangJob.result === 'object' && !Array.isArray(yushangJob.result);
      const yushangStatusText = Object.hasOwn(YUSHANG_AI_STATUS, yushangJob.status) ? YUSHANG_AI_STATUS[yushangJob.status] : '状态未知';
      const yushangMeta = [yushangDate(yushangJob.at), Number.isSafeInteger(yushangJob.version) ? yushangVersion(yushangJob.version) : null].filter(Boolean).join(' · ');
      const yushangJobDetails = yushangHasResult || yushangId ? yushangEl('details', 'yushang-ai-details yushang-ai-job-details',
        yushangEl('summary', '', yushangHasResult ? '查看标注结果' : '任务详情'),
        yushangHasResult ? yushangResult(yushangJob.result) : null,
        yushangId ? yushangEl('p', 'yushang-ai-job-id', '报道 ID ', yushangEl('code', '', yushangId)) : null) : null;
      const yushangRetry = yushangJob.status === 'failed' && yushangId ?
        yushangButton('重试', () => yushangSingle(yushangId, true, yushangJob.task)) : null;
      if (yushangRetry) yushangRetryButtons.push([yushangJob.task, yushangRetry]);
      yushangJobs.append(yushangEl('article', 'yushang-ai-job', yushangEl('div', 'yushang-ai-job-head',
        yushangEl('h3', '', yushangText(yushangJob.title) || '未命名报道'),
        yushangEl('span', `yushang-ai-state${yushangJob.status === 'failed' ? ' yushang-ai-state-failed' : ''}`, yushangStatusText)),
      yushangEl('p', 'yushang-ai-metadata', yushangMeta),
      yushangJob.status === 'failed' ? yushangEl('p', 'yushang-ai-job-error', yushangJob.error
        ? yushangError(yushangJob.error) : '这条报道未完成标注。') : null,
      yushangRetry ? yushangEl('div', 'yushang-ai-actions', yushangRetry) : null,
      yushangJobDetails));
    }

    const yushangMetrics = yushangEl('dl', 'yushang-ai-metrics');
    const yushangTaskValues = [['pending', '未完成（含在途）'], ['failed', '失败'], ['done', '已完成'], ['today_calls', '今日总调用（含简报）']]
      .map(([yushangName, yushangLabel]) => {
        const yushangValue = yushangEl('dd', '', yushangCount(yushangState[yushangName]));
        yushangMetrics.append(yushangEl('div', '', yushangEl('dt', '', yushangLabel), yushangValue));
        return [yushangName, yushangValue];
      });
    const yushangRefresh = yushangButton('刷新队列', () => yushangReload(yushangView, '任务状态已更新。'), 'quiet');
    yushangRefresh.dataset.aiAction = yushangRefresh.dataset.aiFocus = 'refresh-tasks';
    const yushangQueueNote = yushangEl('p', 'yushang-ai-muted');
    const yushangBackfillNote = yushangEl('p', 'yushang-ai-muted');
    for (const yushangNote of [yushangQueueNote, yushangBackfillNote]) yushangNote.setAttribute('role', 'status');
    function yushangTaskButton(yushangLabel, yushangAction, yushangFormNode, yushangInitial, yushangExplanation, yushangKind) {
      return yushangDialogButton(yushangLabel, yushangAction, (yushangTrigger) => {
        const yushangOriginal = { ...YUSHANG_AI_QUEUE_DRAFT };
        yushangDialog(yushangView, { name: yushangFormNode.dataset.aiForm, title: yushangLabel, initial: yushangInitial, trigger: yushangTrigger,
          content: yushangEl('div', 'yushang-ai-dialog-content', yushangExplanation, yushangFormNode),
          dirty: yushangFormDirty(yushangFormNode), onClose: (yushangAccepted) => {
            if (yushangAccepted) return;
            Object.assign(YUSHANG_AI_QUEUE_DRAFT, yushangOriginal);
            yushangTargetField.control.value = yushangOriginal.id;
            yushangLimitField.control.value = yushangOriginal.limit;
            yushangSourceField.control.value = yushangOriginal.source;
            yushangSourceField.control.dispatchEvent(new Event('change'));
            if (yushangFormNode === yushangBackfill.form && yushangIncludeFailed) yushangIncludeFailed.checked = false;
          } });
      }, yushangKind);
    }
    yushangView.toolbar.replaceChildren(yushangRefresh,
      yushangTaskButton('单条标注', 'open-queue', yushangManual.form, yushangTargetField.control, yushangQueueNote),
      yushangTaskButton('批量补标', 'open-backfill', yushangBackfill.form, yushangLimitField.control, yushangBackfillNote, 'primary'));
    let yushangPending = yushangState.pending;
    const yushangCancelPending = yushangButton('取消待处理任务', async () => {
      if (yushangPending === 0) return;
      if (!await yushangConfirm(yushangView, '取消队列中尚未处理的任务',
        `只取消尚未开始的任务；已发给模型的请求不会撤回，已有结果保留。${typeof yushangState.auto_backfill === 'boolean'
          ? '不会关闭自动标注或自动回填；已取消的报道不会被自动补标。' : '此操作不会关闭自动标注。'}`, '确认取消待处理任务')) return;
      await yushangPost(yushangView, { action: 'cancel' }, { success: (yushangResponse) => Number.isSafeInteger(yushangResponse.canceled)
        ? `取消 ${yushangResponse.canceled} 条待处理任务。在途请求不受影响。` : '取消请求已完成，在途请求不受影响。' });
    }, '', yushangState.pending === 0);
    const yushangRecent = yushangEl('section', 'yushang-ai-section',
      yushangEl('div', 'yushang-ai-section-heading', yushangEl('h2', '', '最近任务'), yushangCancelPending),
      yushangJobs.childElementCount ? yushangJobs : yushangEl('p', 'yushang-ai-empty', '暂无任务。'));
    const yushangCoverage = yushangRenderCoverage(yushangView);
    const yushangTaskRoute = yushangEl('span', 'yushang-ai-hint');
    const yushangTaskBackfill = typeof yushangState.auto_backfill === 'boolean' ? yushangEl('span', 'yushang-ai-hint') : null;
    const yushangFlow = yushangEl('div', 'yushang-ai-task-flow', yushangAutomation(yushangView), yushangTaskRoute, yushangTaskBackfill);
    const yushangUpdateUsage = yushangView.updateUsage;
    yushangView.updateUsage = (yushangLatest) => {
      yushangUpdateUsage?.(yushangLatest);
      yushangRoute = yushangModelRoute(yushangView.live);
      yushangBackfillRoute = yushangModelRoute(yushangView.live, 'backfill');
      yushangSetText(yushangTaskRoute, `新闻标注：${yushangRoute.label}`);
      yushangSetText(yushangTaskBackfill, `历史补标：${yushangBackfillRoute.label}`);
      yushangSetText(yushangQueueNote, yushangRoute.ready ? '' : yushangRoute.label);
      yushangSetHidden(yushangQueueNote, !yushangQueueNote.textContent);
      yushangSetText(yushangBackfillNote, !yushangView.live.enabled ? '请先在模型库开启自动标注。' : yushangRouteCopy(yushangBackfillRoute));
      yushangDisable(yushangManual.submit, !yushangRoute.ready);
      yushangSyncBackfillSubmit();
      for (const [yushangTask, yushangButton] of yushangRetryButtons) {
        yushangDisable(yushangButton, !(yushangTask === 'backfill' ? yushangBackfillRoute.ready : yushangRoute.ready));
      }
      for (const [yushangName, yushangNode] of yushangTaskValues) yushangSetText(yushangNode, yushangCount(yushangLatest[yushangName]));
      yushangPending = yushangLatest.pending;
      yushangDisable(yushangCancelPending, yushangPending === 0);
    };
    yushangView.updateUsage(yushangState);
    return yushangEl('div', '', yushangFlow, yushangCoverage, yushangMetrics, yushangRecent);
  }

  const YUSHANG_UI_HELPERS = Object.freeze({ el: yushangEl, text: yushangText, error: yushangError,
    endpoint: yushangEndpoint, count: yushangCount, date: yushangDate, button: yushangButton, field: yushangField,
    dialog: yushangDialog, dirty: yushangFormDirty, confirm: yushangConfirm, message: yushangMessage,
    post: yushangPost, reload: yushangReload, budgets: yushangRenderBudgets, coverage: yushangRenderCoverage,
    route: yushangModelRoute, routeCopy: yushangRouteCopy, costCopy: yushangCostCopy, setText: yushangSetText,
    keyReady: yushangKeyReady, keyStorage: yushangKeyStorage, keyLabel: yushangKeyLabel, keyEditor: yushangKeyEditor,
    disable: yushangDisable, setHidden: yushangSetHidden, openSettings: yushangOpenSettings });
  const YUSHANG_AI_RENDERERS = {
    models: (yushangView) => window.yushangAIPool?.models(yushangView, YUSHANG_UI_HELPERS) ||
      yushangEl('div', '', yushangRenderBudgets(yushangView), yushangRenderCoverage(yushangView)),
    prompts: yushangRenderPrompts, tasks: yushangRenderTasks,
    ailogs: (yushangView) => window.yushangAIPool?.ailogs(yushangView, YUSHANG_UI_HELPERS) ||
      yushangEl('p', 'yushang-ai-empty', '日志面板未加载。请刷新管理台。'),
  };

  // Guard browser back/hash changes before the shell swaps the mounted panel.
  window.addEventListener('hashchange', (yushangEvent) => {
    const yushangView = yushangAIActive;
    if (!yushangView || !yushangVisible(yushangView)) return;
    if (new URL(yushangEvent.newURL).hash === `#${yushangView.tab}`) return;
    const yushangEditor = yushangView.editor;
    if (yushangEditor && (yushangAIBusy || yushangView.confirmation || yushangEditor.dirty?.())) {
      yushangEvent.stopImmediatePropagation();
      history.replaceState(history.state, '', yushangEvent.oldURL);
      if (!yushangAIBusy && !yushangView.confirmation) {
        void yushangEditor.dismiss().then((yushangClosed) => {
          if (yushangClosed && yushangVisible(yushangView)) location.hash = new URL(yushangEvent.newURL).hash;
        });
      }
      return;
    }
    yushangView.confirmation?.finish(false, false);
    yushangEditor?.finish(false, false);
  }, true);

  window.yushangRenderAI = function yushangRenderAI(yushangContainer, yushangApi, yushangTab) {
    if (!Object.hasOwn(YUSHANG_AI_PAGES, yushangTab)) return;
    const yushangPrevious = yushangAIActive;
    yushangPrevious?.confirmation?.finish(false, false);
    yushangPrevious?.editor?.finish(false, false);
    const yushangToolbar = yushangEl('div', 'yushang-ai-actions yushang-ai-page-actions');
    const yushangHeading = yushangEl('h1', '', YUSHANG_AI_PAGES[yushangTab]);
    yushangHeading.tabIndex = -1;
    const yushangRoot = yushangEl('section', 'yushang-ai', yushangEl('header', 'yushang-page-heading yushang-ai-page-heading', yushangHeading, yushangToolbar));
    yushangRoot.dataset.aiPage = yushangTab;
    const yushangLive = yushangEl('p', 'yushang-ai-message');
    yushangLive.setAttribute('role', 'status');
    const yushangContent = yushangEl('div', 'yushang-ai-content');
    yushangRoot.append(yushangLive, yushangContent);
    const yushangView = { root: yushangRoot, body: yushangContent, toolbar: yushangToolbar, message: yushangLive, api: yushangApi, tab: yushangTab, loadNumber: 0,
      logFilters: yushangPrevious?.logFilters, testResult: yushangPrevious?.testResult };
    yushangAIActive = yushangView;
    yushangContainer.replaceChildren(yushangRoot);
    yushangLock(yushangView);
    yushangMessage(yushangView, '正在读取 AI 配置…');
    yushangView.loading = yushangLoad(yushangView).then((yushangLoaded) => {
      if (yushangLoaded && yushangAIActive === yushangView && yushangView.message.textContent === '正在读取 AI 配置…') {
        yushangMessage(yushangView);
      }
    });
    return yushangView.loading;
  };
})();
