const YUSHANG_SCHEMA = 'antitone.experience/v1';
const YUSHANG_DAY = 86400000;
const YUSHANG_SETTINGS_TAB = 'yushang-experience';
const YUSHANG_QUEUE = 'yushang.experience.queue.v1';
const YUSHANG_INVITE = 'yushang.experience.invited.v1';
const YUSHANG_WITHDRAWAL = 'yushang.experience.withdrawal.v1';
const YUSHANG_RETRY = [15 * 60000, 3600000, 4 * 3600000, 12 * 3600000];
const YUSHANG_COUNT_LABELS = Object.freeze({
  launch: '有操作的桌面会话启动', connect_attempt: '用户发起连接', connect_ok: '连接成功',
  news_ok: '新闻首屏成功', news_error: '新闻首屏失败', news_fast: '新闻首屏小于 1 秒',
  news_medium: '新闻首屏 1 秒至不足 3 秒', news_slow: '新闻首屏至少 3 秒',
  astock_ok: 'A 股事件请求成功（含合法空结果）', astock_error: 'A 股事件请求失败',
  market_open: '打开采集服务市场', view_radar: '打开情报雷达', view_loom: '打开叙事织机',
  view_gravity: '打开引力场', view_weather: '打开市场气象', view_picker: '打开选股工坊',
  view_stock: '打开个股工作台', unclean_exit: '上一桌面会话未观察到正常关闭',
});
const YUSHANG_ID = /^[a-f0-9]{32}$/;
const YUSHANG_DATE = /^\d{4}-\d{2}-\d{2}$/;
const YUSHANG_STAMP = 'consent_stamp';
const yushangDay = yushangTime => new Date(yushangTime + 8 * 3600000).toISOString().slice(0, 10);
const yushangRead = (yushangStore, yushangName) => { try { return yushangStore?.getItem(yushangName); } catch { return null; } };
const yushangWrite = (yushangStore, yushangName, yushangContent) => {
  try { if (!yushangStore) return false; yushangStore.setItem(yushangName, yushangContent); return true; } catch { return false; }
};
const yushangClear = yushangStore => { try { if (!yushangStore) return false; yushangStore.removeItem(YUSHANG_QUEUE); return true; } catch { return false; } };

function yushangSanitizeCounts(yushangObject) {
  return Object.fromEntries(Object.keys(YUSHANG_COUNT_LABELS)
    .filter(yushangName => Number.isInteger(yushangObject?.[yushangName]) && yushangObject[yushangName] > 0)
    .map(yushangName => [yushangName, Math.min(yushangObject[yushangName], 1000)]));
}

function yushangPayload(yushangRow, yushangState) {
  const yushangMonthId = yushangState?.months?.[yushangRow.date.slice(0, 7)];
  if (!YUSHANG_ID.test(yushangMonthId || '') || !/^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/.test(yushangState.version || '') ||
      !['macos', 'windows', 'linux'].includes(yushangState.platform)) return null;
  return {schema: YUSHANG_SCHEMA, month_id: yushangMonthId, date: yushangRow.date,
    version: yushangState.version, platform: yushangState.platform, seq: 1,
    active: yushangRow.active === true, counts: yushangSanitizeCounts(yushangRow.counts)};
}

export function yushangExperienceEngine({yushangInvoke, yushangStore, yushangNow = Date.now, yushangVisible = () => true, yushangRender = () => {}}) {
  let yushangState = {enabled: false, status: 'loading', configured: false};
  let yushangLocal = {rows: {}, session: ''};
  let yushangEpoch = 0, yushangTicking = false, yushangChanging = false;
  let yushangBootObserved = false, yushangPreviousExit = false, yushangRequest = '';
  let yushangNotice = '';
  let yushangWithdrawing = yushangRead(yushangStore, YUSHANG_WITHDRAWAL) === '1';
  const yushangCall = (yushangAction, yushangSummary = null) => yushangInvoke('yushang_experience', {action: yushangAction, summary: yushangSummary});
  const yushangEnabled = () => yushangState.enabled === true && yushangState.configured === true &&
    YUSHANG_ID.test(yushangState[YUSHANG_STAMP] || '') && !yushangChanging && !yushangWithdrawing;
  const yushangPersist = () => yushangWrite(yushangStore, YUSHANG_QUEUE, JSON.stringify(yushangLocal));

  function yushangTrim() {
    const yushangTime = yushangNow();
    const yushangLower = yushangDay(yushangTime - 3 * YUSHANG_DAY), yushangUpper = yushangDay(yushangTime);
    for (const yushangDate of Object.keys(yushangLocal.rows)) {
      if (yushangDate < yushangLower || yushangDate > yushangUpper) delete yushangLocal.rows[yushangDate];
    }
  }
  function yushangReceive(yushangReply) {
    if (!yushangReply || !['ok', 'off', 'offline', 'unconfigured'].includes(yushangReply.status)) return;
    yushangState = yushangReply;
    if (yushangReply.enabled !== true || yushangReply.configured !== true || !YUSHANG_ID.test(yushangReply[YUSHANG_STAMP] || '')) {
      yushangLocal = {rows: {}, session: ''};
      yushangBootObserved = yushangPreviousExit = false;
      yushangRequest = '';
      yushangClear(yushangStore);
      return;
    }
    if (yushangLocal[YUSHANG_STAMP] !== yushangReply[YUSHANG_STAMP] || yushangLocal.version !== yushangReply.version) {
      yushangLocal = {consent_stamp: yushangReply[YUSHANG_STAMP], version: yushangReply.version, rows: {}, session: ''};
      yushangBootObserved = yushangPreviousExit = false;
      yushangRequest = '';
      try {
        const yushangSaved = JSON.parse(yushangRead(yushangStore, YUSHANG_QUEUE) || 'null');
        if (yushangSaved?.[YUSHANG_STAMP] === yushangLocal[YUSHANG_STAMP] && yushangSaved.version === yushangLocal.version) {
          for (const [yushangDate, yushangRow] of Object.entries(yushangSaved.rows || {})) {
            if (!YUSHANG_DATE.test(yushangDate) || !yushangRow) continue;
            yushangLocal.rows[yushangDate] = {date: yushangDate, active: yushangRow.active === true,
              counts: yushangSanitizeCounts(yushangRow.counts), attempts: Number.isInteger(yushangRow.attempts) ? Math.min(4, Math.max(0, yushangRow.attempts)) : 0,
              next: Number.isSafeInteger(yushangRow.next) ? yushangRow.next : 0};
          }
          const yushangAge = yushangNow() - (Date.parse(yushangSaved.session + 'T00:00:00+08:00') || 0);
          yushangPreviousExit = yushangAge >= 0 && yushangAge < 4 * YUSHANG_DAY;
        }
      } catch { /* Old, absent or corrupt local data are not migrated. */ }
    }
    yushangTrim();
    for (const yushangRecord of yushangReply.recent || []) delete yushangLocal.rows[yushangRecord?.summary?.date];
    yushangPersist();
  }
  function yushangRow() {
    const yushangDate = yushangDay(yushangNow());
    yushangTrim();
    return (yushangLocal.rows[yushangDate] ??= {date: yushangDate, active: false, counts: {}, attempts: 0, next: 0});
  }
  function yushangIncrement(yushangRowValue, yushangName) {
    yushangRowValue.counts[yushangName] = Math.min((yushangRowValue.counts[yushangName] || 0) + 1, 1000);
  }
  function yushangActive() {
    if (!yushangEnabled() || !yushangVisible()) return false;
    const yushangCurrent = yushangRow();
    yushangCurrent.active = true;
    if (!yushangBootObserved) {
      yushangIncrement(yushangCurrent, 'launch');
      if (yushangPreviousExit) yushangIncrement(yushangCurrent, 'unclean_exit');
      yushangBootObserved = true;
    }
    yushangLocal.session = yushangCurrent.date;
    yushangPersist();
    return true;
  }
  async function yushangTick() {
    if (yushangTicking || yushangChanging) return;
    yushangTicking = true;
    const yushangGeneration = yushangEpoch;
    try {
      if (yushangWithdrawing) {
        const yushangStop = await yushangCall('disable');
        if (yushangGeneration !== yushangEpoch) return;
        yushangReceive(yushangStop);
        if (yushangStop?.status === 'off' && yushangStop.enabled === false) {
          yushangWithdrawing = false;
          yushangWrite(yushangStore, YUSHANG_WITHDRAWAL, '0');
          yushangNotice = '已退出，桌面不再发送。不影响已汇总的统计。';
        } else yushangNotice = '退出写入未确认，请点击「再次确认退出」。';
        return;
      }
      const yushangInfo = await yushangCall('state');
      if (yushangGeneration !== yushangEpoch) return;
      yushangReceive(yushangInfo);
      if (!yushangEnabled() || yushangInfo?.status !== 'ok') return;
      const yushangTime = yushangNow(), yushangToday = yushangDay(yushangTime);
      const yushangCandidate = Object.values(yushangLocal.rows).sort((yushangA, yushangB) => yushangA.date.localeCompare(yushangB.date))
        .find(yushangItem => yushangItem.active && yushangItem.date < yushangToday && yushangItem.attempts < YUSHANG_RETRY.length && yushangItem.next <= yushangTime && yushangPayload(yushangItem, yushangState));
      if (!yushangCandidate) return;
      yushangCandidate.next = yushangTime + YUSHANG_RETRY[yushangCandidate.attempts++];
      if (!yushangPersist()) return;
      yushangRequest = '正在发送已结束的一天的汇总。';
      yushangRender();
      const yushangReply = await yushangCall('submit', {date: yushangCandidate.date, seq: 1, active: true, counts: yushangSanitizeCounts(yushangCandidate.counts)});
      if (yushangGeneration !== yushangEpoch) return;
      yushangReceive(yushangReply);
      yushangRequest = !yushangEnabled() ? '' : yushangReply?.recent?.some(yushangRecord => yushangRecord.summary.date === yushangCandidate.date)
        ? '' : '本次未收到接收确认。只在保留期内限次重试。';
    } catch {
      if (yushangGeneration === yushangEpoch) yushangRequest = yushangWithdrawing
        ? '退出写入未确认，请点击「再次确认退出」。'
        : '本机状态或统计服务暂不可用，使用桌面不受影响。';
    } finally {
      yushangTicking = false;
      yushangRender();
    }
  }
  async function yushangChange(yushangTurnOn) {
    if (yushangChanging || (yushangTurnOn && (yushangState.configured !== true || yushangEnabled() || yushangWithdrawing))) return false;
    if (yushangTurnOn && !yushangWrite(yushangStore, YUSHANG_WITHDRAWAL, '0')) {
      yushangNotice = '本机暂存不可用，未参加体验计划。';
      yushangRender();
      return false;
    }
    yushangChanging = true;
    ++yushangEpoch;
    yushangRequest = yushangNotice = '';
    if (!yushangTurnOn) {
      yushangWithdrawing = true;
      yushangWrite(yushangStore, YUSHANG_WITHDRAWAL, '1');
      yushangState = {...yushangState, enabled: false, months: {}, recent: []};
      yushangLocal = {rows: {}, session: ''};
      yushangBootObserved = yushangPreviousExit = false;
      if (!yushangClear(yushangStore)) yushangNotice = '本机暂存清除未确认。';
    }
    yushangRender();
    try {
      const yushangReply = await yushangCall(yushangTurnOn ? 'enable' : 'disable');
      yushangReceive(yushangReply);
      const yushangOK = yushangReply?.status === (yushangTurnOn ? 'ok' : 'off') && yushangReply.enabled === yushangTurnOn;
      if (yushangOK && !yushangTurnOn) {
        yushangWithdrawing = false;
        yushangWrite(yushangStore, YUSHANG_WITHDRAWAL, '0');
      }
      yushangNotice += yushangOK ? (yushangTurnOn ? '已自愿参加。不会补发加入前的活动。' : '已退出，桌面不再发送。不影响已汇总的统计。')
        : (yushangTurnOn ? '加入未完成，请稍后重试。' : '退出写入未确认，请点击「再次确认退出」。');
      return yushangOK;
    } catch {
      yushangNotice += yushangTurnOn ? '加入未完成，请稍后重试。' : '退出写入未确认，请点击「再次确认退出」。';
      return false;
    } finally {
      yushangChanging = false;
      yushangRender();
    }
  }
  return {
    active: yushangActive,
    count(yushangName) {
      if (!yushangEnabled() || !Object.hasOwn(YUSHANG_COUNT_LABELS, yushangName)) return;
      const yushangCurrent = yushangRow();
      yushangIncrement(yushangCurrent, yushangName);
      yushangPersist();
    },
    yushangTick, yushangChange,
    yushangClose() {
      if (!yushangEnabled() || !yushangLocal.session) return;
      yushangLocal.session = '';
      yushangPersist();
    },
    yushangModel() {
      yushangTrim();
      const yushangDate = yushangDay(yushangNow());
      const yushangToday = yushangPayload(yushangLocal.rows[yushangDate] || {date: yushangDate, active: false, counts: {}}, yushangState);
      const yushangPending = Object.values(yushangLocal.rows).sort((yushangA, yushangB) => yushangA.date.localeCompare(yushangB.date))
        .filter(yushangItem => yushangItem.active && yushangItem.date < yushangDate && yushangItem.attempts < YUSHANG_RETRY.length)
        .map(yushangItem => yushangPayload(yushangItem, yushangState)).filter(Boolean);
      return {state: yushangState, changing: yushangChanging, notice: yushangRequest || yushangNotice,
        preview: yushangEnabled() ? [...yushangPending, yushangToday].filter(Boolean) : [],
        example: {schema: YUSHANG_SCHEMA, month_id: '00000000000000000000000000000000', date: yushangDate, version: '1.0.0', platform: 'macos', seq: 1, active: true, counts: {launch: 1, view_radar: 1}}};
    },
  };
}

const YUSHANG_SETTINGS_HTML = `
  <h2>体验改进计划</h2>
  <p class="yushang-experience-intro">自愿分享少量使用统计，帮助发现连接和加载问题。默认关闭，不影响使用。不会分享持仓、搜索内容或密钥。</p>
  <div class="yushang-experience-choice">
    <p class="yushang-experience-state" role="status"></p>
    <div class="yushang-experience-actions">
      <button class="yushang-experience-join" type="button" hidden disabled>自愿参加</button>
      <button class="yushang-experience-leave" type="button" hidden>退出并清除本机待发统计</button>
    </div>
  </div>
  <details class="yushang-experience-disclosure">
    <summary>查看详细说明</summary>
    <p>接收方：Antitone 维护者。参加后，统计用于排查连接和加载问题，并了解参与统计的活跃安装数，不代表总用户数。接收地址：antione.cc/experience/v1/summary。<span class="yushang-experience-region"></span></p>
    <p>统计只在参加后按北京时间逐日汇总，不上传逐条操作。仅在参加后创建每月更换的随机标识，不关联硬件、账号、供应商或跨月身份，但并非完全匿名。接收入口使用来源 IP 限制短时间内的请求频率，统计库不保存原始 IP。</p>
    <p>已结束日的摘要最多等待 72 小时，限次重试。可关联的日明细最多保留 35 天，此后仅保留趋势汇总。</p>
    <p>退出会停止尝试发送，并清除本机的待发统计、月标识和发送记录；已经在途的请求可能已抵达。退出不会删除已接收的历史。要删除仍可关联的记录，请先在「发送记录与删除」记下月份和标识，再联系维护者。</p>
    <details class="yushang-experience-group">
      <summary>记录哪些字段</summary>
      <p>摘要包含协议版本、月随机标识、日期、应用版本、系统大类、序号、当日是否有前台操作及下列计数。同一天的同一标识按序号去重。加载耗时只分段，不记单次时刻；未观察到正常关闭不等于发生崩溃。</p>
      <p>不会发送持仓、自选、证券代码、搜索词、新闻、提示词、原始错误文本、截图、设备指纹、服务地址或密钥。</p>
      <ul class="yushang-experience-fields"></ul>
    </details>
    <details class="yushang-experience-preview yushang-experience-group">
      <summary>本机待发统计</summary>
      <p class="yushang-experience-preview-note">没有待发统计。</p>
      <pre class="yushang-experience-preview-data" tabindex="0" hidden></pre>
      <p class="yushang-experience-today-note" hidden>今天的汇总尚未结束，不在待发队列中：</p>
      <pre class="yushang-experience-today-data" tabindex="0" hidden></pre>
    </details>
    <details class="yushang-experience-group">
      <summary>统计示例</summary>
      <p>这是示例，不是你的数据，不会发送。</p>
      <pre class="yushang-experience-example-data" tabindex="0"></pre>
    </details>
    <details class="yushang-experience-history yushang-experience-group">
      <summary>发送记录与删除</summary>
      <p>最近收到接收确认的记录（最多 5 条）：</p>
      <div class="yushang-experience-receipts"></div>
      <p>要删除仍可关联的记录，请在退出前记下月份和随机标识，通过邮件仅向 <a href="mailto:xiazhi888@hotmail.com">Antitone 维护者</a>提供。已经无法按标识回查的汇总不能按安装删除。</p>
      <div class="yushang-experience-delete"></div>
    </details>
  </details>`;

export function yushangExperiencePanel({invoke: yushangInvoke, isTauri: yushangIsTauri} = {}) {
  const yushangNoop = {count() {}, active() {}};
  const yushangDoc = globalThis.document;
  const yushangOverlay = yushangDoc?.querySelector('#setOverlay');
  const yushangNav = yushangOverlay?.querySelector('.set-nav');
  const yushangBody = yushangOverlay?.querySelector('.set-body');
  if (!yushangNav || !yushangBody) return yushangNoop;
  let yushangStore;
  try { if (yushangIsTauri) yushangStore = globalThis.localStorage; } catch { /* No local storage. */ }
  const yushangTab = yushangDoc.createElement('button');
  yushangTab.type = 'button';
  yushangTab.className = 'set-tab';
  yushangTab.dataset.t = YUSHANG_SETTINGS_TAB;
  yushangTab.dataset.name = '隐私与体验';
  yushangTab.innerHTML = '<svg class="si" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 3 4.5 6.3v5.4c0 4.4 3.3 7.5 7.5 9.3 4.2-1.8 7.5-4.9 7.5-9.3V6.3L12 3Z"/><path d="m9 12 2 2 4-4"/></svg>隐私与体验';
  const yushangCard = yushangDoc.createElement('section');
  yushangCard.className = 'set-card yushang-experience';
  yushangCard.dataset.c = YUSHANG_SETTINGS_TAB;
  yushangCard.setAttribute('aria-label', '隐私与体验');
  yushangCard.innerHTML = YUSHANG_SETTINGS_HTML;
  yushangNav.append(yushangTab);
  yushangBody.append(yushangCard);
  const yushangPart = yushangName => yushangCard.querySelector(`.yushang-experience-${yushangName}`);
  const yushangJoin = yushangPart('join'), yushangLeave = yushangPart('leave');
  const yushangFields = yushangPart('fields');
  for (const [yushangKey, yushangLabel] of Object.entries(YUSHANG_COUNT_LABELS)) {
    const yushangField = yushangDoc.createElement('li');
    const yushangCode = yushangDoc.createElement('code');
    yushangCode.textContent = yushangKey;
    yushangField.append(yushangCode, ` · ${yushangLabel}`);
    yushangFields.append(yushangField);
  }
  let yushangEngine, yushangInvitation, yushangInviteSeen = false, yushangInvitedAction = false;
  let yushangLastReceipts = '', yushangLastCodes = '';
  function yushangActivateTab() {
    if (!yushangOverlay.classList.contains('on')) yushangDoc.querySelector('#btnSettings')?.click();
    for (const yushangButton of yushangNav.querySelectorAll('.set-tab')) yushangButton.classList.toggle('on', yushangButton === yushangTab);
    for (const yushangSection of yushangBody.querySelectorAll('.set-card')) yushangSection.classList.toggle('on', yushangSection === yushangCard);
    const yushangTitle = yushangOverlay.querySelector('#setMainTitle');
    if (yushangTitle) yushangTitle.textContent = '隐私与体验';
    yushangBody.scrollTop = 0;
    // A user who opens the privacy tab has already seen the choice; do not re-invite after withdrawal.
    yushangInviteSeen = true;
    if (yushangIsTauri) yushangWrite(yushangStore, YUSHANG_INVITE, '1');
    yushangNoInvite();
    yushangRender();
  }
  yushangTab.addEventListener('click', yushangActivateTab);
  function yushangNoInvite() {
    yushangInvitation?.remove();
    yushangInvitation = null;
  }
  function yushangMaybeInvite(yushangState) {
    if (!yushangInvitedAction || yushangDoc.hidden || yushangInviteSeen || yushangState.enabled || !yushangState.configured ||
        yushangState.status !== 'off' || yushangRead(yushangStore, YUSHANG_INVITE) || yushangOverlay.classList.contains('on')) return;
    if (!yushangWrite(yushangStore, YUSHANG_INVITE, '1')) return;
    yushangInviteSeen = true;
    yushangInvitation = yushangDoc.createElement('aside');
    yushangInvitation.className = 'yushang-experience-invite';
    yushangInvitation.setAttribute('aria-label', '体验改进计划邀请');
    yushangInvitation.innerHTML = '<strong>帮助改进 Antitone</strong><p>自愿分享少量应用使用计数，默认关闭。不会发送持仓、搜索内容或密钥，不参加不影响功能。</p><div class="yushang-experience-actions"><button type="button">查看计划</button><button type="button">暂不参加</button></div>';
    const [yushangReview, yushangDecline] = yushangInvitation.querySelectorAll('button');
    yushangReview.addEventListener('click', () => { yushangActivateTab(); yushangTab.focus(); });
    yushangDecline.addEventListener('click', yushangNoInvite);
    yushangDoc.body.append(yushangInvitation);
  }
  function yushangRender() {
    if (!yushangEngine) return;
    const {state: yushangState, preview: yushangPreview, example: yushangExample, changing: yushangChanging, notice: yushangNotice} = yushangEngine.yushangModel();
    const yushangRetryDisable = !yushangState.enabled && yushangNotice.includes('再次确认退出');
    const yushangStatus = yushangRetryDisable ? '已停止发送。'
      : yushangChanging ? '正在保存本机选择…'
      : yushangState.enabled ? '已参加。'
      : yushangState.status === 'offline' ? '暂时读不到参加状态。'
      : yushangState.status === 'loading' ? (yushangNotice ? '暂时读不到参加状态。' : '正在读取本机选择…')
      : !yushangState.configured ? '此版本未启用统计服务，不会发送数据。'
      : '未参加，不会发送统计。';
    const yushangHeadline = yushangNotice.startsWith('已自愿参加。') && yushangState.enabled
      ? yushangStatus + yushangNotice.slice('已自愿参加。'.length)
      : yushangNotice.startsWith('已退出，') && !yushangState.enabled && yushangState.configured && yushangState.status === 'off'
        ? yushangNotice
        : yushangStatus + (yushangNotice ? ` ${yushangNotice}` : '');
    if (yushangPart('state').textContent !== yushangHeadline) yushangPart('state').textContent = yushangHeadline;
    yushangPart('region').textContent = yushangState.storage_region ? `统计库存储地区：${yushangState.storage_region}。` : '统计服务未启用。';
    yushangJoin.hidden = yushangState.configured !== true || yushangState.enabled || yushangRetryDisable;
    yushangJoin.disabled = yushangJoin.hidden || yushangChanging || yushangState.status !== 'off';
    yushangLeave.hidden = !yushangState.enabled && !yushangRetryDisable;
    yushangLeave.disabled = yushangChanging;
    yushangLeave.textContent = yushangRetryDisable ? '再次确认退出' : '退出并清除本机待发统计';
    const yushangPending = yushangPreview.filter(yushangRow => yushangRow.date < yushangExample.date);
    const yushangToday = yushangPreview.find(yushangRow => yushangRow.date === yushangExample.date);
    yushangPart('preview-note').textContent = yushangPending.length ? '以下是有前台操作且日期已结束的待发摘要。' : '没有待发统计。';
    yushangPart('preview-data').hidden = yushangPending.length === 0;
    yushangPart('preview-data').textContent = yushangPending.length ? JSON.stringify(yushangPending, null, 2) : '';
    yushangPart('today-note').hidden = !yushangToday;
    yushangPart('today-data').hidden = !yushangToday;
    yushangPart('today-data').textContent = yushangToday ? JSON.stringify(yushangToday, null, 2) : '';
    yushangPart('example-data').textContent = JSON.stringify(yushangExample, null, 2);
    const yushangCodes = JSON.stringify(yushangState.enabled ? yushangState.months || {} : {});
    if (yushangCodes !== yushangLastCodes) {
      yushangLastCodes = yushangCodes;
      const yushangCodesBox = yushangPart('delete');
      yushangCodesBox.replaceChildren();
      for (const [yushangMonth, yushangId] of Object.entries(JSON.parse(yushangCodes)).reverse()) {
        if (!/^\d{4}-\d{2}$/.test(yushangMonth) || !YUSHANG_ID.test(yushangId)) continue;
        const yushangCodeRow = yushangDoc.createElement('p');
        const yushangCodeText = yushangDoc.createElement('code');
        yushangCodeText.textContent = yushangMonth + ' ' + yushangId;
        yushangCodeRow.append('删除凭证（仅提交给维护者）：', yushangCodeText);
        yushangCodesBox.append(yushangCodeRow);
      }
    }
    const yushangRecent = JSON.stringify(yushangState.enabled ? yushangState.recent || [] : []);
    if (yushangRecent !== yushangLastReceipts) {
      yushangLastReceipts = yushangRecent;
      const yushangHistory = yushangPart('receipts');
      yushangHistory.replaceChildren();
      const yushangRecords = JSON.parse(yushangRecent);
      if (!yushangRecords.length) yushangHistory.textContent = '本机没有已确认发送的记录。';
      for (const yushangRow of yushangRecords) {
        const yushangItem = yushangDoc.createElement('details');
        const yushangWhen = yushangDoc.createElement('summary');
        const yushangBodyText = yushangDoc.createElement('pre');
        yushangWhen.textContent = yushangRow.summary.date + ' 汇总 · ' + new Date(yushangRow.sent_at * 1000).toLocaleString('zh-CN', {timeZone: 'Asia/Shanghai'}) + '（北京时间）接收确认';
        yushangBodyText.textContent = JSON.stringify(yushangRow.summary, null, 2);
        yushangItem.append(yushangWhen, yushangBodyText);
        yushangHistory.append(yushangItem);
      }
    }
    if (yushangState.enabled || !yushangState.configured || yushangOverlay.classList.contains('on')) yushangNoInvite();
    yushangMaybeInvite(yushangState);
  }
  if (!yushangIsTauri || typeof yushangInvoke !== 'function') {
    yushangPart('state').textContent = '网页预览不采集，也不发送。';
    yushangPart('region').textContent = '当前无法确认统计服务状态。';
    yushangPart('example-data').textContent = JSON.stringify({schema: YUSHANG_SCHEMA, month_id: '00000000000000000000000000000000', date: yushangDay(Date.now()), version: '1.0.0', platform: 'macos', seq: 1, active: true, counts: {view_radar: 1}}, null, 2);
    yushangPart('receipts').textContent = '没有发送记录。';
    return yushangNoop;
  }
  yushangEngine = yushangExperienceEngine({yushangInvoke, yushangStore, yushangVisible: () => !yushangDoc.hidden, yushangRender});
  async function yushangChoose(yushangEvent, yushangTurnOn) {
    if (!yushangEvent.isTrusted) return;
    const yushangButton = yushangEvent.currentTarget;
    const yushangHadFocus = yushangDoc.activeElement === yushangButton;
    await yushangEngine.yushangChange(yushangTurnOn);
    if (!yushangHadFocus || !yushangCard.classList.contains('on') || !yushangOverlay.classList.contains('on') ||
        ![yushangDoc.body, yushangButton].includes(yushangDoc.activeElement)) return;
    (yushangButton.hidden ? (yushangTurnOn ? yushangLeave : yushangJoin) : yushangButton).focus({preventScroll: true});
  }
  yushangJoin.addEventListener('click', yushangEvent => { void yushangChoose(yushangEvent, true); });
  yushangLeave.addEventListener('click', yushangEvent => { void yushangChoose(yushangEvent, false); });
  function yushangActive() {
    if (yushangDoc.hidden) return;
    yushangInvitedAction = true;
    if (yushangEngine.active() && yushangCard.classList.contains('on')) yushangRender();
    else yushangMaybeInvite(yushangEngine.yushangModel().state);
  }
  yushangDoc.addEventListener('click', yushangEvent => {
    if (!yushangEvent.isTrusted) return;
    const yushangTarget = yushangEvent.target;
    if (yushangTarget.closest?.('#nhTest,#cfgSave,#yushangMarketTab') || yushangTarget.closest?.('label')?.control?.id === 'yushangMarketTab' ||
        (yushangTarget.closest?.('#main,#topbar') && !yushangTarget.closest?.('input,textarea,[contenteditable],#btnSettings,#winCtrls'))) yushangActive();
  }, {capture: true, passive: true});
  globalThis.addEventListener?.('pagehide', () => yushangEngine.yushangClose());
  globalThis.addEventListener?.('online', () => { void yushangEngine.yushangTick(); });
  setInterval(() => { void yushangEngine.yushangTick(); }, 60000);
  yushangRender();
  void yushangEngine.yushangTick();
  return {active: yushangActive, count: yushangEngine.count};
}
