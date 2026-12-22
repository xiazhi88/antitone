(() => {
  'use strict';

  const YUSHANG_PROTOCOLS = [
    ['openai_chat', 'OpenAI Chat'], ['openai_responses', 'OpenAI Responses'], ['vllm_chat', 'vLLM Chat'],
  ];
  const YUSHANG_BINDINGS = [['annotation', '新闻标注'], ['backfill', '历史补标']];
  const YUSHANG_STRATEGIES = [['priority', '按优先级'], ['single', '固定首位'], ['round_robin', '轮询']];
  const YUSHANG_TASK_NAMES = { annotation: '新闻标注', backfill: '历史补标', test: '提示词试跑', 'model.test': '连接测试', model_test: '连接测试', 'model.list': '拉取模型', model_list: '拉取模型' };
  const YUSHANG_LOG_STATUSES = [
    ['success', '成功'], ['failed', '失败'], ['running', '进行中'], ['cancelled', '已取消'],
  ];

  function yushangProtocol(yushangValue) {
    return YUSHANG_PROTOCOLS.find(([yushangId]) => yushangId === yushangValue)?.[1] || '未记录';
  }

  function yushangTable(yushangUI, yushangTitle, yushangHeaders, yushangClass) {
    const { el: yushangEl } = yushangUI;
    const yushangHead = yushangEl('thead', '', yushangEl('tr', '', ...yushangHeaders.map((yushangHeader) => {
      const yushangCell = yushangEl('th', '', yushangHeader);
      yushangCell.scope = 'col';
      return yushangCell;
    })));
    const yushangBody = yushangEl('tbody', '');
    const yushangTableNode = yushangEl('table', 'yushang-ai-table', yushangHead, yushangBody);
    const yushangWrap = yushangEl('div', `yushang-ai-table-wrap ${yushangClass}`, yushangTableNode);
    yushangWrap.tabIndex = 0;
    yushangWrap.setAttribute('role', 'region');
    yushangWrap.setAttribute('aria-label', yushangTitle);
    return { wrap: yushangWrap, table: yushangTableNode, head: yushangHead, body: yushangBody };
  }

  function yushangPool(yushangView, yushangUI) {
    const { el: yushangEl, button: yushangButton, field: yushangField, confirm: yushangConfirm,
      post: yushangPost, message: yushangMessage, text: yushangText, endpoint: yushangEndpoint,
      reload: yushangReload, budgets: yushangBudgets, coverage: yushangCoverage, count: yushangCount, dialog: yushangDialog, dirty: yushangDirty,
      route: yushangModelRoute, routeCopy: yushangRouteCopy, costCopy: yushangCostCopy, setText: yushangSetText,
      keyReady: yushangKeyReady, keyStorage: yushangKeyStorage, keyLabel: yushangKeyLabel, keyEditor: yushangKeyEditor,
      disable: yushangDisable, setHidden: yushangSetHidden, openSettings: yushangOpenSettings } = yushangUI;
    const yushangState = yushangView.state;
    const yushangModels = Array.isArray(yushangState.models) ? yushangState.models.filter((yushangModel) => typeof yushangModel?.id === 'string') : [];
    const yushangSupported = Array.isArray(yushangState.models);
    const yushangCap = yushangState.scheduler?.concurrency_max;
    const yushangCanSetConcurrency = Number.isSafeInteger(yushangCap) && yushangCap >= 1;
    const yushangOffered = yushangState.scheduler?.strategies;
    const yushangStrategies = YUSHANG_STRATEGIES.filter(([yushangId]) => Array.isArray(yushangOffered)
      ? yushangOffered.includes(yushangId) : yushangId !== 'priority');
    const yushangById = new Map(yushangModels.map((yushangModel) => [yushangModel.id, yushangModel]));
    const yushangModelControls = new Map();
    const yushangRouteUpdates = [];
    const yushangLiveModel = (yushangId) => Array.isArray(yushangView.live.models) ?
      yushangView.live.models.find((yushangModel) => yushangModel?.id === yushangId) : undefined;
    const yushangModelReady = (yushangEntry) => Boolean(yushangEntry?.enabled && yushangKeyReady(yushangEntry) && yushangEntry.model && yushangEndpoint(yushangEntry.base_url));
    function yushangOpenEditor(yushangEntry, yushangTrigger, yushangFieldName = 'name') {
      const yushangSavedUrl = yushangEndpoint(yushangEntry?.base_url);
      const yushangName = yushangField('name', '显示名称', yushangEntry?.name, { required: true, maxLength: 200 });
      const yushangURL = yushangField('base_url', 'API 基础地址', yushangSavedUrl,
        { required: true, type: 'url', maxLength: 512, placeholder: 'https://api.example.com/v1', autocomplete: 'off', spellcheck: false });
      const yushangModelId = yushangField('model', '模型 ID', yushangEntry?.model,
        { spellcheck: false, maxLength: 200, autocomplete: 'off' });
      const yushangKey = yushangKeyEditor(yushangEntry, yushangView.live.scheduler);
      const yushangProtocolField = yushangField('protocol', '请求协议', yushangEntry?.protocol || 'openai_chat', { options: YUSHANG_PROTOCOLS });
      const yushangTimeout = yushangField('timeout', '超时（秒）', yushangEntry?.timeout ?? 12,
        { required: true, type: 'number', step: 1, min: 1, max: 120 });
      const yushangConcurrency = yushangCanSetConcurrency ? yushangField('concurrency', '模型并发',
        yushangEntry?.concurrency ?? yushangState.scheduler?.defaults?.concurrency ?? 1,
        { required: true, type: 'number', step: 1, min: 1, max: yushangCap }, `1–${yushangCap}，同时受总并发限制`) : null;
      const yushangEnabled = yushangEl('input', 'yushang-ai-checkbox');
      Object.assign(yushangEnabled, { type: 'checkbox', name: 'model_enabled', checked: yushangEntry?.enabled ?? true });
      const yushangChoices = yushangEl('div', 'yushang-pool-catalog');
      const yushangKeyHint = yushangEl('p', 'yushang-ai-note');
      yushangKeyHint.setAttribute('role', 'status');
      const yushangUpdate = () => {
        const yushangURLValue = yushangEndpoint(yushangURL.control.value.trim());
        const yushangChanged = Boolean(yushangEntry && yushangURLValue && yushangURLValue !== yushangSavedUrl);
        yushangKey.control.required = yushangChanged;
        yushangKeyHint.textContent = [yushangChanged ? '地址已更改，请填写新密钥。' : '',
          yushangURLValue.startsWith('http:') ? '本机 HTTP 不加密。' : ''].filter(Boolean).join(' ');
        yushangKeyHint.hidden = !yushangKeyHint.textContent;
      };
      function yushangShowCatalog(yushangIds) {
        const yushangFieldRef = yushangField('catalog', '网关返回的模型', '', {
          options: [['', '选择并填入模型 ID'], ...yushangIds.map((yushangId) => [yushangId, yushangId])],
        });
        yushangFieldRef.control.addEventListener('change', () => {
          if (!yushangFieldRef.control.value) return;
          yushangModelId.control.value = yushangFieldRef.control.value;
          yushangModelId.control.focus();
        });
        yushangChoices.replaceChildren(yushangIds.length ? yushangFieldRef.row : yushangEl('p', 'yushang-ai-hint', '网关没有返回模型。可手动填写模型 ID。'));
      }
      const yushangList = yushangEntry ? yushangButton('拉取模型列表', async () => {
        const yushangCurrent = yushangLiveModel(yushangEntry.id);
        if (!yushangKeyReady(yushangCurrent) || yushangEndpoint(yushangCurrent.base_url) !== yushangSavedUrl) return;
        if (!await yushangConfirm(yushangView, '从已保存的网关拉取模型？',
          `采集端将访问 ${yushangSavedUrl} 的模型列表接口。只用已保存的地址和密钥，不携带新闻内容或表单中的密钥。`, '确认拉取')) return;
        const yushangLatest = yushangLiveModel(yushangEntry.id);
        if (!yushangKeyReady(yushangLatest) || yushangEndpoint(yushangLatest.base_url) !== yushangSavedUrl) {
          return yushangMessage(yushangView, '已保存的网关或密钥状态已变更，请重新确认。', true);
        }
        await yushangPost(yushangView, { action: 'model.list', id: yushangEntry.id }, {
          working: '正在拉取模型列表…',
          local: (yushangResponse) => {
            if (!Array.isArray(yushangResponse?.models)) throw new Error('网关没有返回可用的模型列表。');
            const yushangIds = [...new Set(yushangResponse.models.filter((yushangId) => typeof yushangId === 'string' && yushangId.trim() && yushangId.length <= 200))];
            yushangShowCatalog(yushangIds);
            return yushangIds.length ? `取到 ${yushangIds.length} 个模型。选择后保存才生效。` : '网关返回了空的模型列表。';
          },
        });
      }) : null;
      const yushangClear = yushangEntry ? yushangButton('清除密钥', async () => {
        if (yushangKeyStorage(yushangLiveModel(yushangEntry.id)) === 'missing') return;
        if (!await yushangConfirm(yushangView, '清除此模型密钥？',
          `将从本实例移除密钥及对应的系统保存项（如有）。使用此模型的任务可能暂停。${yushangIsDirty() ? '未保存的其他修改也将丢弃。' : ''}`, '确认清除')) return;
        await yushangPost(yushangView, { action: 'model.save', id: yushangEntry.id, clear_key: true }, { success: '模型密钥已清除。' });
      }, 'quiet') : null;
      if (yushangClear) yushangClear.dataset.aiAction = 'clear-model-key';
      const yushangCancel = yushangButton('取消', () => yushangView.editor?.dismiss(), 'quiet');
      yushangCancel.dataset.aiAction = 'cancel-model';
      const yushangSave = yushangButton('保存模型', null, 'primary');
      yushangSave.type = 'submit';
      const yushangForm = yushangEl('form', 'yushang-ai-fieldset',
        yushangEl('div', 'yushang-ai-grid', yushangName.row, yushangModelId.row), yushangURL.row, yushangKey.row, yushangKeyHint,
        yushangEl('div', 'yushang-ai-grid yushang-pool-parameters', yushangProtocolField.row, yushangTimeout.row, yushangConcurrency?.row),
        yushangEl('div', 'yushang-pool-heading', yushangEl('label', 'yushang-ai-toggle', yushangEnabled, '允许任务分配'),
          yushangEntry ? yushangEl('div', 'yushang-ai-actions', yushangList, yushangClear) : null),
        yushangChoices, yushangEl('div', 'yushang-ai-actions yushang-ai-dialog-footer', yushangCancel, yushangSave));
      yushangForm.dataset.aiForm = 'model';
      yushangURL.control.addEventListener('input', yushangUpdate);
      yushangForm.addEventListener('submit', async (yushangEvent) => {
        yushangEvent.preventDefault();
        const yushangAddress = yushangEndpoint(yushangURL.control.value.trim());
        const yushangSecret = yushangKey.control.value.trim();
        const yushangFields = { name: yushangName.control.value.trim(), base_url: yushangAddress,
          model: yushangModelId.control.value.trim(), protocol: yushangProtocolField.control.value,
          timeout: Number(yushangTimeout.control.value), enabled: yushangEnabled.checked };
        if (!yushangAddress || /\/(?:chat\/completions|responses|models)\/?$/i.test(yushangAddress)) {
          yushangMessage(yushangView, '请填写 HTTPS 或本机回环 HTTP 基础地址，不含具体接口、账号、查询参数或片段。', true);
          yushangURL.control.focus();
          return;
        }
        if (!yushangFields.name) return yushangMessage(yushangView, '请填写显示名称。', true);
        if (yushangEntry && yushangSavedUrl !== yushangAddress && !yushangSecret) return yushangMessage(yushangView, '更换地址时必须填写新的 API 密钥。', true);
        if (yushangSecret && [yushangAddress, yushangFields.model, yushangFields.name].some((yushangValue) => yushangValue.includes(yushangSecret))) {
          return yushangMessage(yushangView, '请将密钥单独填入 API 密钥字段。', true);
        }
        const yushangLive = yushangView.live;
        const yushangCurrent = yushangEntry && yushangLiveModel(yushangEntry.id);
        if (yushangEntry && (!yushangCurrent || (yushangEndpoint(yushangCurrent.base_url) !== yushangSavedUrl && !yushangSecret))) {
          return yushangMessage(yushangView, '模型或地址已在其他页面变更。请刷新后核对配置；密钥不会自动换用到其他地址。', true);
        }
        const yushangRemember = yushangKey.preference();
        const yushangAffected = YUSHANG_BINDINGS.filter(([yushangTask]) => yushangEntry && yushangLive.bindings?.[yushangTask]?.model_ids?.includes(yushangEntry.id));
        const yushangRouteChanged = yushangEntry && (yushangSavedUrl !== yushangAddress || yushangEntry.model !== yushangFields.model || yushangEntry.protocol !== yushangFields.protocol);
        const yushangAffectedNames = yushangAffected.map(([, yushangLabel]) => yushangLabel).join('、');
        const yushangInherits = yushangModelRoute(yushangLive, 'backfill').mode === 'inherit' && yushangAffected.some(([yushangTask]) => yushangTask === 'annotation');
        const yushangSelected = yushangAffected.some(([yushangTask]) => {
          const yushangBinding = yushangLive.bindings[yushangTask];
          return !yushangBinding.needs_confirmation && (yushangBinding.strategy !== 'single' || yushangBinding.model_ids[0] === yushangEntry.id);
        });
        const yushangReady = yushangFields.enabled && yushangFields.model && (yushangSecret || yushangKeyReady(yushangCurrent));
        const yushangDestination = `${yushangFields.name} · ${yushangAddress}`;
        const yushangCopy = [yushangAffected.length ? `此模型已分配给${yushangAffectedNames}${yushangInherits ? '，历史补标沿用新闻标注路线' : ''}。` :
          '保存只更新本机配置，不向模型发送请求，也不会自动分配给任务。'];
        if (yushangRouteChanged && yushangAffected.length) {
          yushangCopy.push('端点、模型 ID 或协议有变更，受影响的任务分配需重新确认才会发送。');
        } else if (yushangSelected && yushangReady) {
          yushangCopy.push(`${yushangSecret ? '保存密钥后，等待中的任务可能立即继续。' : ''}就绪任务可能向 ${yushangDestination} 发送报道标题、摘要与提示词并产生费用。`,
            yushangCostCopy(yushangState.daily_limit));
          if (!yushangState.enabled) yushangCopy.push('自动标注已关闭，仍可能发送先前手动提交的任务。');
        } else if (yushangAffected.length) {
          yushangCopy.push(yushangReady ? '当前分配未确认或不会选用此模型，保存不会使该路线立即就绪。' : '此模型未就绪；停用、缺少模型 ID 或有效密钥时不会发送请求。');
        }
        yushangCopy.push(yushangKey.copy(yushangRemember));
        if (!await yushangConfirm(yushangView, '保存模型配置？', yushangCopy.filter(Boolean).join(' '), '确认保存')) return;
        const yushangBody = { action: 'model.save', ...yushangFields };
        if (yushangConcurrency) yushangBody.concurrency = yushangConcurrency.control.valueAsNumber;
        if (yushangEntry) yushangBody.id = yushangEntry.id;
        if (yushangSecret) yushangBody.api_key = yushangSecret;
        if (yushangRemember !== undefined) yushangBody.remember_key = yushangRemember;
        await yushangPost(yushangView, yushangBody, { success: '模型已保存。' });
      });
      yushangUpdate();
      const yushangIsDirty = yushangDirty(yushangForm, yushangKey.dirty);
      const yushangEditor = yushangDialog(yushangView, { name: 'model', title: yushangEntry ? '编辑模型' : '新增模型', trigger: yushangTrigger,
        content: yushangEl('div', 'yushang-ai-dialog-content', yushangForm), dirty: yushangIsDirty,
        initial: yushangFieldName === 'api_key' ? yushangKey.control : yushangFieldName === 'concurrency' ? yushangConcurrency?.control : yushangName.control });
      if (yushangEditor) {
        yushangEditor.updateUsage = (yushangLive) => {
          const yushangCurrent = yushangEntry && yushangLiveModel(yushangEntry.id);
          yushangKey.refresh(yushangCurrent, yushangLive.scheduler);
          yushangDisable(yushangList, !yushangKeyReady(yushangCurrent));
          yushangDisable(yushangClear, yushangKeyStorage(yushangCurrent) === 'missing');
        };
        yushangEditor.updateUsage(yushangView.live);
      }
    }

    function yushangControl(yushangButtonNode, yushangAction, yushangKey = '', yushangDialogTrigger = true) {
      if (yushangDialogTrigger) yushangButtonNode.setAttribute('aria-haspopup', 'dialog');
      yushangButtonNode.dataset.aiAction = yushangAction;
      yushangButtonNode.dataset.aiFocus = yushangKey ? `${yushangAction}:${yushangKey}` : yushangAction;
      return yushangButtonNode;
    }
    const yushangList = yushangTable(yushangUI, '模型库', ['模型', '网关', ...(yushangCanSetConcurrency ? ['占用 / 并发'] : []), '操作'], 'yushang-pool-model-table');
    yushangList.wrap.removeAttribute('tabindex');
    for (const yushangModel of yushangModels) {
      const yushangName = yushangText(yushangModel.name, 160) || '未命名模型';
      const yushangAddress = yushangEndpoint(yushangModel.base_url);
      const yushangEditModel = (yushangEvent, yushangFieldName) => {
        const yushangCurrent = yushangLiveModel(yushangModel.id);
        if (yushangCurrent) yushangOpenEditor(yushangCurrent, yushangEvent.currentTarget, yushangFieldName);
      };
      const yushangEdit = yushangControl(yushangButton('编辑', yushangEditModel), 'edit-model', yushangModel.id);
      const yushangUsage = yushangCanSetConcurrency ? yushangControl(yushangButton('', (yushangEvent) =>
        yushangEditModel(yushangEvent, 'concurrency'), 'quiet'), 'edit-concurrency', yushangModel.id) : null;
      const yushangRefill = yushangControl(yushangButton('重新填写', (yushangEvent) => yushangEditModel(yushangEvent, 'api_key'), 'quiet'), 'refill-model-key', yushangModel.id);
      yushangRefill.setAttribute('aria-label', `重新填写「${yushangName}」密钥`);
      const yushangTest = yushangButton('测试', async () => {
        const yushangCurrent = yushangLiveModel(yushangModel.id);
        if (!yushangKeyReady(yushangCurrent) || !yushangCurrent?.model || !yushangEndpoint(yushangCurrent.base_url)) return;
        if (!await yushangConfirm(yushangView, '发送连接测试？',
          `测试将向 ${yushangCurrent.name} · ${yushangEndpoint(yushangCurrent.base_url)} 发送一条固定样例，不使用新闻库中的内容。连接测试计入本机非简报日预算，并可能产生服务商费用。`, '确认测试')) return;
        const yushangLatest = yushangLiveModel(yushangModel.id);
        if (!yushangKeyReady(yushangLatest) || yushangLatest.base_url !== yushangCurrent.base_url || yushangLatest.model !== yushangCurrent.model) {
          return yushangMessage(yushangView, '测试模型或密钥状态已变更，请重新确认。', true);
        }
        await yushangPost(yushangView, { action: 'model.test', id: yushangModel.id }, {
          working: `正在测试「${yushangName}」…`, local: (yushangReply) => {
            if (yushangReply?.ok !== true) throw new Error(yushangReply?.error || '连接测试未通过。');
            const yushangMs = yushangReply.elapsed_ms ?? yushangReply.latency_ms;
            return `「${yushangName}」连接成功${Number.isFinite(yushangMs) ? `，耗时 ${yushangMs} ms` : ''}。`;
          },
        });
      });
      const yushangRemove = yushangButton('移除', async () => {
        if (!await yushangConfirm(yushangView, '移除模型？',
          `将从模型库移除「${yushangName}」及其密钥（含对应的系统保存项，如有）。已产出的标注和日志保留，受影响的任务会等待你重新分配或确认使用默认连接。`, '确认移除')) return;
        await yushangPost(yushangView, { action: 'model.remove', id: yushangModel.id }, { success: '模型已移除。' });
      }, 'quiet');
      yushangEdit.setAttribute('aria-label', `编辑「${yushangName}」`);
      yushangTest.setAttribute('aria-label', `测试「${yushangName}」`);
      yushangControl(yushangTest, 'test-model', yushangModel.id);
      yushangControl(yushangRemove, 'remove-model', yushangModel.id);
      yushangRemove.setAttribute('aria-label', `移除「${yushangName}」`);
      const yushangStatus = yushangEl('span', 'yushang-pool-status yushang-pool-key-status');
      const yushangEnabledStatus = yushangEl('span', 'yushang-ai-hint');
      const yushangNameText = yushangEl('div', 'yushang-pool-identity', yushangEl('strong', '', yushangName), yushangEnabledStatus);
      yushangModelControls.set(yushangModel.id, { usage: yushangUsage, status: yushangStatus, enabled: yushangEnabledStatus, test: yushangTest, refill: yushangRefill });
      const yushangRow = yushangEl('tr', '',
        yushangEl('td', 'yushang-pool-model-name', yushangNameText, yushangEl('div', 'yushang-pool-id', yushangText(yushangModel.model, 200) || '—'),
          yushangEl('div', 'yushang-pool-key-line', yushangStatus, yushangRefill)),
        yushangEl('td', 'yushang-pool-model-endpoint', yushangEl('div', 'yushang-pool-id', yushangAddress || '—'),
          yushangEl('div', 'yushang-ai-hint', yushangProtocol(yushangModel.protocol))),
        yushangUsage ? yushangEl('td', 'yushang-pool-model-usage', yushangEl('span', 'yushang-pool-usage-label', '占用 / 模型并发'), yushangUsage) : null,
        yushangEl('td', 'yushang-pool-model-actions', yushangEl('div', 'yushang-ai-actions yushang-pool-row-actions', yushangEdit, yushangTest, yushangRemove)));
      yushangRow.dataset.modelId = yushangModel.id;
      yushangList.body.append(yushangRow);
    }
    yushangView.updateUsage = (yushangLatest) => {
      for (const yushangModel of Array.isArray(yushangLatest.models) ? yushangLatest.models : []) {
        const yushangControls = yushangModelControls.get(yushangModel?.id);
        if (!yushangControls) continue;
        const { usage: yushangUsage, status: yushangStatus, enabled: yushangEnabled, test: yushangTest, refill: yushangRefill } = yushangControls;
        const yushangValue = `${yushangCount(yushangModel.active)} / ${yushangCount(yushangModel.concurrency)}`;
        yushangSetText(yushangUsage, yushangValue);
        if (yushangUsage) {
          const yushangLabel = `编辑「${yushangModel.name || '未命名模型'}」并发，当前占用 / 模型并发 ${yushangValue}`;
          if (yushangUsage.getAttribute('aria-label') !== yushangLabel) yushangUsage.setAttribute('aria-label', yushangLabel);
        }
        yushangSetText(yushangStatus, yushangKeyLabel(yushangModel));
        if (yushangStatus.dataset.keyStorage !== yushangKeyStorage(yushangModel)) yushangStatus.dataset.keyStorage = yushangKeyStorage(yushangModel);
        yushangSetText(yushangEnabled, !yushangModel.enabled ? '已停用' : !yushangModel.model || !yushangEndpoint(yushangModel.base_url) ? '未就绪' : '');
        yushangDisable(yushangTest, !yushangKeyReady(yushangModel) || !yushangModel.model || !yushangEndpoint(yushangModel.base_url));
        const yushangHideRefill = yushangKeyReady(yushangModel);
        if (yushangHideRefill && (document.activeElement === yushangRefill || yushangView.editor?.opener === yushangRefill)) {
          yushangRefill.onblur = () => yushangSetHidden(yushangRefill, yushangKeyReady(yushangLiveModel(yushangModel.id)));
        } else { yushangSetHidden(yushangRefill, yushangHideRefill); }
      }
      for (const yushangSync of yushangRouteUpdates) yushangSync();
    };
    yushangView.updateUsage(yushangState);
    const yushangAdd = yushangControl(yushangButton('新增模型', (yushangEvent) => yushangOpenEditor(null, yushangEvent.currentTarget), 'primary'), 'add-model');
    const yushangPlus = yushangEl('span', 'yushang-pool-plus', '+');
    yushangPlus.setAttribute('aria-hidden', 'true');
    yushangAdd.prepend(yushangPlus);
    const yushangRefresh = yushangControl(yushangButton('刷新', () => yushangReload(yushangView, '模型与任务分配已刷新。'), 'quiet'), 'refresh-models', '', false);
    yushangView.toolbar.replaceChildren(yushangRefresh, ...(yushangSupported ? [yushangAdd] : []));
    const yushangLibrary = yushangEl('section', 'yushang-pool-library', yushangModels.length ? yushangList.wrap :
      yushangEl('div', 'yushang-pool-empty', yushangEl('p', '', yushangSupported ? '暂无模型' : '此采集端仅支持旧版默认连接。')));
    yushangLibrary.setAttribute('aria-label', '模型库');
    if (yushangModels.length) {
      yushangList.table.setAttribute('role', 'table');
      for (const yushangGroup of [yushangList.head, yushangList.body]) {
        yushangGroup.setAttribute('role', 'rowgroup');
        for (const yushangRow of yushangGroup.rows) {
          yushangRow.setAttribute('role', 'row');
          for (const yushangCell of yushangRow.cells) yushangCell.setAttribute('role', yushangCell.tagName === 'TH' ? 'columnheader' : 'cell');
        }
      }
    }

    function yushangOpenBinding(yushangTask, yushangLabel, yushangTrigger) {
      const yushangSaved = yushangState.bindings?.[yushangTask];
      const yushangInitial = Array.isArray(yushangSaved?.model_ids) ? [...yushangSaved.model_ids] : [];
      const yushangStrategyAllowed = (yushangId) => yushangStrategies.some(([yushangValue]) => yushangValue === yushangId);
      const yushangInitialStrategy = yushangStrategyAllowed(yushangSaved?.strategy) ? yushangSaved.strategy : (yushangStrategies[0]?.[0] || 'single');
      const yushangNeedsConfirmation = yushangSaved?.needs_confirmation === true;
      let yushangIds = [...yushangInitial];
      const yushangStrategy = yushangField('strategy', '分配策略', yushangInitialStrategy, { options: yushangStrategies });
      const yushangDirty = () => JSON.stringify(yushangIds) !== JSON.stringify(yushangInitial) || yushangStrategy.control.value !== yushangInitialStrategy;
      const yushangRows = yushangEl('ol', 'yushang-pool-order');
      yushangRows.setAttribute('role', 'list');
      const yushangSelect = yushangField('available', '待分配模型', '', { options: [] });
      const yushangAddModel = yushangButton('加入', () => {
        const yushangId = yushangSelect.control.value;
        if (!yushangById.has(yushangId) || yushangIds.includes(yushangId)) return;
        yushangIds.push(yushangId);
        yushangSync();
        (yushangRows.lastElementChild?.querySelector('button[data-move]:not(:disabled)') || yushangStrategy.control).focus();
      });
      yushangAddModel.dataset.aiAction = 'add-binding';
      const yushangPicker = yushangEl('div', 'yushang-pool-picker', yushangSelect.row, yushangAddModel);
      const yushangSave = yushangButton('保存分配', async () => {
        if (yushangSave.disabled) return;
        const yushangStrategyValue = yushangStrategy.control.value;
        const yushangBody = { action: 'binding', task: yushangTask, model_ids: [...yushangIds], strategy: yushangStrategyValue };
        const yushangRoute = yushangPreviewRoute();
        const yushangInherits = yushangTask === 'annotation' && yushangModelRoute(yushangState, 'backfill').mode === 'inherit';
        const yushangCopy = [
          `保存后，${yushangLabel}${yushangInherits ? '与沿用该路线的历史补标' : ''}使用${yushangRouteCopy(yushangRoute)}。`,
          yushangRoute.ready ? '等待中的任务可能立即把报道标题、摘要与提示词发送给模型，并产生费用。' :
            '当前没有可用的模型；绑定中的模型就绪后，等待任务可能立即发送报道标题、摘要与提示词，并产生费用。',
          yushangInherits && yushangState.enabled ? '自动回填也会发送历史缺口。' : '',
          !yushangState.enabled ? '自动标注当前关闭；先前手动提交的任务仍可能发送。' : '',
          yushangCostCopy(yushangState.daily_limit),
        ].filter(Boolean).join(' ');
        if (!await yushangConfirm(yushangView, `保存「${yushangLabel}」的模型分配？`, yushangCopy, '确认分配')) return;
        await yushangPost(yushangView, yushangBody, { success: `「${yushangLabel}」分配已保存。` });
      }, 'primary');
      const yushangRoute = yushangEl('p', 'yushang-ai-hint');
      yushangRoute.setAttribute('role', 'status');
      const yushangOrderStatuses = new Map();
      yushangSave.dataset.aiAction = 'save-binding';

      function yushangPreviewRoute() {
        return yushangModelRoute({ ...yushangView.live, bindings: { ...yushangView.live.bindings,
          [yushangTask]: { model_ids: yushangIds, strategy: yushangStrategy.control.value } } }, yushangTask);
      }
      function yushangSyncReadiness() {
        const yushangPreview = yushangPreviewRoute();
        yushangSetText(yushangRoute, [yushangNeedsConfirmation ? '原分配已暂停。' : '',
          !yushangIds.length || !yushangPreview.ready ? `保存后：${yushangRouteCopy(yushangPreview)}。` : ''].filter(Boolean).join(' '));
        yushangSetHidden(yushangRoute, !yushangRoute.textContent);
        for (const [yushangId, yushangStatus] of yushangOrderStatuses) {
          const yushangEntry = yushangLiveModel(yushangId);
          yushangSetText(yushangStatus, yushangModelReady(yushangEntry) ? '' : `（${yushangEntry && !yushangKeyReady(yushangEntry) ? yushangKeyLabel(yushangEntry) : '未就绪'}）`);
        }
      }
      function yushangSync() {
        const yushangPreview = yushangPreviewRoute();
        yushangSave.disabled = !yushangStrategies.length || (!yushangDirty() && !yushangNeedsConfirmation);
        yushangSave.textContent = yushangNeedsConfirmation && !yushangIds.length ?
          (yushangPreview.mode === 'inherit' ? '确认沿用新闻标注' : '确认使用默认连接') : '保存分配';
        yushangStrategy.row.hidden = yushangStrategy.control.disabled = yushangIds.length === 0;
        yushangRows.dataset.strategy = yushangStrategy.control.value;
        const yushangChoices = yushangModels.filter((yushangModel) => yushangModel.enabled && yushangModel.model && !yushangIds.includes(yushangModel.id));
        const yushangSelectValue = yushangSelect.control.value;
        yushangSelect.control.replaceChildren();
        for (const [yushangId, yushangName] of [['', '选择模型'], ...yushangChoices.map((yushangModel) => [yushangModel.id, `${yushangModel.name} · ${yushangModel.model}`])]) {
          const yushangOption = yushangEl('option', '', yushangName);
          yushangOption.value = yushangId;
          yushangSelect.control.append(yushangOption);
        }
        yushangSelect.control.value = yushangChoices.some((yushangModel) => yushangModel.id === yushangSelectValue) ? yushangSelectValue : '';
        yushangPicker.hidden = yushangSelect.control.disabled = !yushangChoices.length;
        yushangAddModel.disabled = !yushangSelect.control.value;
        yushangRows.hidden = yushangIds.length === 0;
        yushangOrderStatuses.clear();
        yushangRows.replaceChildren(...yushangIds.map((yushangId, yushangIndex) => {
          const yushangModel = yushangById.get(yushangId);
          const yushangName = yushangModel?.name || '模型已移除';
          const yushangMove = (yushangDelta, yushangCaption) => {
            const yushangDestination = yushangIndex + yushangDelta;
            const yushangControl = yushangButton(yushangCaption, () => {
              [yushangIds[yushangIndex], yushangIds[yushangDestination]] = [yushangIds[yushangDestination], yushangIds[yushangIndex]];
              yushangSync();
              const yushangMoved = yushangRows.children[yushangDestination];
              (yushangMoved?.querySelector(`button[data-move="${yushangDelta}"]:not(:disabled)`) || yushangMoved?.querySelector('button:not(:disabled)'))?.focus();
            }, 'quiet', yushangDestination < 0 || yushangDestination >= yushangIds.length);
            yushangControl.dataset.move = yushangDelta;
            yushangControl.title = yushangCaption;
            yushangControl.textContent = yushangDelta < 0 ? '↑' : '↓';
            yushangControl.setAttribute('aria-label', `${yushangCaption}「${yushangName}」`);
            return yushangControl;
          };
          const yushangUnbind = yushangButton('解绑', () => {
            yushangIds = yushangIds.filter((yushangValue) => yushangValue !== yushangId);
            yushangSync();
            const yushangNeighbor = yushangRows.children[Math.min(yushangIndex, yushangIds.length - 1)];
            (yushangNeighbor?.querySelector('button:not(:disabled)') || (!yushangPicker.hidden ? yushangSelect.control : yushangSave)).focus();
          }, 'quiet');
          yushangUnbind.dataset.aiAction = 'unbind';
          yushangUnbind.setAttribute('aria-label', `解绑「${yushangName}」`);
          const yushangStatus = yushangEl('span', 'yushang-pool-paused');
          yushangOrderStatuses.set(yushangId, yushangStatus);
          const yushangItem = yushangEl('li', '', yushangEl('span', 'yushang-pool-position', String(yushangIndex + 1).padStart(2, '0')),
            yushangEl('span', '', yushangName, yushangStatus),
            yushangEl('div', 'yushang-ai-actions', yushangMove(-1, '上移'), yushangMove(1, '下移'), yushangUnbind));
          yushangItem.dataset.modelId = yushangId;
          return yushangItem;
        }));
        yushangSyncReadiness();
      }
      yushangStrategy.control.addEventListener('change', yushangSync);
      yushangSelect.control.addEventListener('change', () => { yushangAddModel.disabled = !yushangSelect.control.value; });
      yushangSync();
      const yushangCancel = yushangButton('取消', () => yushangView.editor?.dismiss(), 'quiet');
      const yushangBindingPanel = yushangEl('div', 'yushang-ai-dialog-content yushang-pool-binding',
        yushangRoute, yushangRows, yushangPicker, yushangStrategy.row,
        yushangEl('div', 'yushang-ai-actions yushang-ai-dialog-footer', yushangCancel, yushangSave));
      yushangBindingPanel.dataset.aiTask = yushangTask;
      const yushangEditor = yushangDialog(yushangView, { name: 'binding', title: `分配${yushangLabel}`, content: yushangBindingPanel, trigger: yushangTrigger,
        initial: !yushangPicker.hidden ? yushangSelect.control : !yushangStrategy.row.hidden ? yushangStrategy.control : yushangCancel, dirty: yushangDirty });
      if (yushangEditor) yushangEditor.updateUsage = yushangSyncReadiness;
    }

    function yushangRouteSummary(yushangTask, yushangLabel) {
      const yushangSaved = yushangState.bindings?.[yushangTask];
      const yushangIds = yushangSaved?.model_ids || [];
      const yushangTargetIds = yushangSaved?.strategy === 'single' ? yushangIds.slice(0, 1) : yushangIds;
      const yushangPaused = yushangSaved?.needs_confirmation === true;
      const yushangStrategy = YUSHANG_STRATEGIES.find(([yushangId]) => yushangId === yushangSaved?.strategy)?.[1];
      const yushangRoute = yushangEl('div', 'yushang-pool-route');
      const yushangStatuses = new Map();
      const yushangEdit = yushangControl(yushangButton('分配', (yushangEvent) => yushangOpenBinding(yushangTask, yushangLabel, yushangEvent.currentTarget), 'quiet'), 'open-binding', yushangTask);
      yushangEdit.dataset.aiRoute = yushangTask;
      yushangEdit.setAttribute('aria-label', `分配${yushangLabel}模型`);
      yushangRoute.append(yushangEl('div', 'yushang-pool-route-head', yushangEl('h3', '', yushangLabel), yushangEdit));
      const yushangRouteLabel = yushangEl('p', 'yushang-ai-hint');
      yushangRoute.append(yushangRouteLabel);
      if (yushangTargetIds.length) {
        const yushangTrack = yushangEl('ol', 'yushang-pool-track', ...yushangTargetIds.map((yushangId, yushangIndex) => {
          const yushangModel = yushangById.get(yushangId);
          const yushangStatus = yushangEl('span', 'yushang-pool-paused');
          yushangStatuses.set(yushangId, yushangStatus);
          return yushangEl('li', '', yushangEl('span', 'yushang-pool-position', String(yushangIndex + 1).padStart(2, '0')),
            yushangModel?.name || '模型已移除', yushangStatus);
        }));
        yushangTrack.setAttribute('role', 'list');
        yushangRoute.append(yushangTrack);
      }
      function yushangSyncRoute() {
        const yushangEffective = yushangModelRoute({ ...yushangView.live, bindings: yushangState.bindings }, yushangTask);
        if (yushangRoute.dataset.aiRouteMode !== yushangEffective.mode) yushangRoute.dataset.aiRouteMode = yushangEffective.mode;
        yushangSetText(yushangRouteLabel, yushangPaused || !yushangTargetIds.length ? yushangEffective.label :
          [yushangStrategy, yushangEffective.ready ? '' : yushangEffective.label].filter(Boolean).join(' · '));
        yushangSetHidden(yushangRouteLabel, !yushangRouteLabel.textContent);
        yushangRouteLabel.classList.toggle('yushang-pool-paused', Boolean(yushangPaused || (!yushangEffective.ready && yushangTargetIds.length)));
        for (const [yushangId, yushangStatus] of yushangStatuses) {
          const yushangModel = yushangLiveModel(yushangId);
          yushangSetText(yushangStatus, yushangPaused || yushangModelReady(yushangModel) ? '' :
            yushangModel && !yushangKeyReady(yushangModel) ? yushangKeyLabel(yushangModel) : '未就绪');
        }
      }
      yushangSyncRoute();
      yushangRouteUpdates.push(yushangSyncRoute);
      return yushangRoute;
    }

    const yushangLegacyStatus = yushangEl('span', 'yushang-pool-status yushang-pool-key-status');
    const yushangLegacyButton = yushangControl(yushangButton('填写默认密钥', (yushangEvent) =>
      yushangOpenSettings(yushangView, yushangEvent.currentTarget, true), 'quiet'), 'refill-default-key');
    const yushangLegacy = yushangEl('div', 'yushang-pool-legacy-status', yushangEl('strong', '', '旧版默认连接'), yushangLegacyStatus, yushangLegacyButton);
    yushangLibrary.append(yushangLegacy);
    yushangRouteUpdates.push(() => {
      const yushangLive = yushangView.live;
      const yushangStorage = yushangKeyStorage(yushangLive);
      yushangSetHidden(yushangLegacy, yushangSupported && !yushangLive.base_url && !yushangLive.model && yushangStorage === 'missing' &&
        document.activeElement !== yushangLegacyButton && yushangView.editor?.opener !== yushangLegacyButton);
      yushangSetText(yushangLegacyStatus, yushangKeyLabel(yushangLive));
      if (yushangLegacyStatus.dataset.keyStorage !== yushangStorage) yushangLegacyStatus.dataset.keyStorage = yushangStorage;
      yushangSetText(yushangLegacyButton, yushangKeyReady(yushangLive) ? '更换默认密钥' : '填写默认密钥');
    });
    const yushangAssignments = yushangSupported ? yushangEl('aside', 'yushang-pool-assignments', yushangEl('h2', '', '任务分配'),
      ...YUSHANG_BINDINGS.map((yushangArgs) => yushangRouteSummary(...yushangArgs))) : null;
    return yushangEl('div', 'yushang-pool', yushangBudgets(yushangView), yushangCoverage(yushangView),
      yushangEl('div', 'yushang-pool-workspace', yushangLibrary, yushangAssignments));
  }

  function yushangLogs(yushangView, yushangUI) {
    const { el: yushangEl, button: yushangButton, field: yushangField, date: yushangDate,
      count: yushangCount, error: yushangError, text: yushangText, reload: yushangReload } = yushangUI;
    const yushangRows = Array.isArray(yushangView.state.logs) ? yushangView.state.logs.filter((yushangRow) => yushangRow && typeof yushangRow === 'object') : [];
    const yushangFilters = yushangView.logFilters ||= { status: '', task: '', page: 0 };
    const yushangStatus = yushangField('status', '状态', yushangFilters.status, { options: [['', '全部状态'], ...YUSHANG_LOG_STATUSES] });
    const yushangTaskKeys = [...new Set(yushangRows.map((yushangRow) => yushangText(yushangRow.task, 80)).filter(Boolean))];
    if (yushangFilters.task && !yushangTaskKeys.includes(yushangFilters.task)) yushangTaskKeys.push(yushangFilters.task);
    const yushangTaskName = (yushangValue) => Object.hasOwn(YUSHANG_TASK_NAMES, yushangValue) ? YUSHANG_TASK_NAMES[yushangValue] : yushangText(yushangValue, 80) || '未记录';
    const yushangTask = yushangField('task', '任务', yushangFilters.task, { options: [['', '全部任务'], ...yushangTaskKeys.map((yushangName) => [yushangName, yushangTaskName(yushangName)])] });
    const yushangRefresh = yushangButton('刷新日志', () => yushangReload(yushangView, '请求日志已更新。'));
    const yushangPrev = yushangButton('上一页', () => { yushangFilters.page--; yushangDraw(); });
    const yushangNext = yushangButton('下一页', () => { yushangFilters.page++; yushangDraw(); });
    const yushangSummary = yushangEl('span', 'yushang-ai-hint');
    yushangSummary.setAttribute('role', 'status');
    const yushangEmpty = yushangEl('p', 'yushang-ai-empty');
    const yushangPagination = yushangEl('div', 'yushang-pool-heading yushang-pool-pagination', yushangSummary,
      yushangEl('div', 'yushang-ai-actions', yushangPrev, yushangNext));
    const yushangData = yushangTable(yushangUI, 'AI 调用日志', ['时间（北京）', '模型 / 任务', '状态', '耗时', 'Token 入 / 出', '条目', '失败信息'], 'yushang-pool-logs-table');
    const yushangStatusKey = (yushangStatusValue) => ({ ok: 'success', error: 'failed', canceled: 'cancelled' })[yushangStatusValue] || yushangStatusValue;

    function yushangDraw() {
      const yushangMatching = yushangRows.filter((yushangRow) => (!yushangFilters.status || yushangStatusKey(yushangRow.status) === yushangFilters.status) &&
        (!yushangFilters.task || yushangRow.task === yushangFilters.task));
      const YUSHANG_PAGE_SIZE = 20;
      const yushangPages = Math.max(1, Math.ceil(yushangMatching.length / YUSHANG_PAGE_SIZE));
      yushangFilters.page = Math.max(0, Math.min(yushangFilters.page, yushangPages - 1));
      const yushangStart = yushangFilters.page * YUSHANG_PAGE_SIZE;
      yushangData.body.replaceChildren(...yushangMatching.slice(yushangStart, yushangStart + YUSHANG_PAGE_SIZE).map((yushangRow) => {
        const yushangKey = yushangStatusKey(yushangRow.status);
        const yushangLabel = YUSHANG_LOG_STATUSES.find(([yushangId]) => yushangId === yushangKey)?.[1] || '未知';
        const yushangMessage = yushangRow.error ? yushangError(yushangRow.error) : '';
        return yushangEl('tr', '',
          yushangEl('td', 'yushang-pool-number yushang-pool-time', yushangDate(yushangRow.at)),
          yushangEl('td', '', yushangEl('strong', 'yushang-pool-log-model', yushangText(yushangRow.model_name, 200).trim() || yushangText(yushangRow.model, 200) || '—'),
            yushangEl('div', 'yushang-ai-hint', [yushangTaskName(yushangRow.task), YUSHANG_PROTOCOLS.find(([yushangId]) => yushangId === yushangRow.protocol)?.[1]].filter(Boolean).join(' · '))),
          yushangEl('td', '', yushangEl('span', `yushang-pool-status${yushangKey === 'failed' ? ' yushang-pool-status-failed' : yushangKey === 'success' ? ' yushang-pool-status-on' : ''}`, yushangLabel)),
          yushangEl('td', 'yushang-pool-number', Number.isFinite(yushangRow.elapsed_ms) && yushangRow.elapsed_ms >= 0 ? `${yushangRow.elapsed_ms} ms` : '—'),
          yushangEl('td', 'yushang-pool-number', `${yushangCount(yushangRow.input_tokens)} / ${yushangCount(yushangRow.output_tokens)}`),
          yushangEl('td', 'yushang-pool-number', yushangCount(yushangRow.count)),
          yushangEl('td', '', yushangMessage ? yushangEl('details', 'yushang-pool-log-detail',
            yushangEl('summary', '', '查看原因'), yushangEl('p', '', yushangMessage)) : '—'));
      }));
      yushangPrev.disabled = yushangFilters.page === 0;
      yushangNext.disabled = yushangFilters.page + 1 >= yushangPages;
      yushangPrev.hidden = yushangNext.hidden = yushangPages === 1;
      yushangSummary.textContent = yushangPages === 1 ? `${yushangMatching.length} 条` : `第 ${yushangFilters.page + 1} / ${yushangPages} 页 · ${yushangMatching.length} 条`;
      yushangEmpty.hidden = yushangMatching.length > 0;
      yushangPagination.hidden = yushangData.wrap.hidden = !yushangMatching.length;
      yushangEmpty.textContent = !Array.isArray(yushangView.state.logs) ? '此采集端未提供日志。'
        : yushangRows.length ? '没有匹配的日志。' : '暂无调用记录。';
    }
    for (const [yushangName, yushangFieldRef] of [['status', yushangStatus], ['task', yushangTask]]) {
      yushangFieldRef.control.addEventListener('change', () => {
        yushangFilters[yushangName] = yushangFieldRef.control.value;
        yushangFilters.page = 0;
        yushangDraw();
      });
    }
    yushangDraw();
    yushangView.toolbar.replaceChildren(yushangRefresh);
    return yushangEl('section', 'yushang-ai-section', yushangEl('div', 'yushang-pool-filters', yushangStatus.row, yushangTask.row),
      yushangEmpty, yushangData.wrap, yushangPagination);
  }

  window.yushangAIPool = Object.freeze({ models: yushangPool, ailogs: yushangLogs });
})();
