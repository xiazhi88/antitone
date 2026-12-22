import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
const yushangSource = await readFile(new URL('../src/js/yushang-experience.js', import.meta.url), 'utf8');
const {yushangExperienceEngine} = await import('data:text/javascript;base64,' + Buffer.from(yushangSource).toString('base64'));
const YUSHANG_KEY = 'yushang.experience.queue.v1';
const YUSHANG_EPOCH = Date.parse('2026-12-31T22:00:00+08:00');
const YUSHANG_DAY = 86400000;
const YUSHANG_OLD = 'a'.repeat(32), YUSHANG_NEW = 'b'.repeat(32);
const YUSHANG_STAMP = 'c'.repeat(32);

function yushangFixture(yushangWithConfig = true) {
  const yushangData = new Map(), yushangCalls = [];
  let yushangTime = YUSHANG_EPOCH, yushangEnabled = false, yushangVisible = true, yushangVersion = '0.11.1';
  let yushangRecent = [], yushangDelay, yushangOffline = false, yushangDisableError = false;
  const yushangStore = {getItem: yushangKey => yushangData.get(yushangKey), setItem: (yushangKey, yushangValue) => yushangData.set(yushangKey, yushangValue),
    removeItem: yushangKey => yushangData.delete(yushangKey)};
  const yushangState = (yushangStatus) => ({enabled: yushangEnabled, status: yushangStatus || (yushangWithConfig ? (yushangEnabled ? 'ok' : 'off') : 'unconfigured'),
    configured: yushangWithConfig, platform: 'macos', version: yushangVersion,
    ...(yushangEnabled ? {consent_stamp: YUSHANG_STAMP, months: {'2026-12': YUSHANG_OLD, '2027-01': YUSHANG_NEW}, recent: yushangRecent} : {})});
  const yushangOpts = {yushangStore, yushangNow: () => yushangTime, yushangVisible: () => yushangVisible,
    yushangInvoke: async (yushangCommand, yushangMessage) => {
      assert.equal(yushangCommand, 'yushang_experience');
      yushangCalls.push(yushangMessage);
      const {action: yushangAction, summary: yushangSummary} = yushangMessage;
      if (yushangAction === 'state') return yushangState();
      if (yushangAction === 'enable') { yushangEnabled = yushangWithConfig; return yushangState(); }
      if (yushangAction === 'disable') {
        if (yushangDisableError) throw new Error('fixture');
        yushangEnabled = false; yushangRecent = []; return yushangState('off');
      }
      if (yushangAction === 'submit') {
        const yushangSent = {schema: 'antitone.experience/v1', month_id: yushangState().months[yushangSummary.date.slice(0, 7)], version: yushangVersion,
          platform: 'macos', ...yushangSummary};
        if (yushangDelay) return yushangDelay(yushangSent);
        if (yushangOffline) return yushangState('offline');
        yushangRecent = [{sent_at: Math.floor(yushangTime / 1000), summary: yushangSent}, ...yushangRecent];
        return yushangState();
      }
      throw new Error('unknown action');
    }};
  return {yushangData, yushangStore, yushangOpts, yushangCalls, yushangState,
    yushangEngine: yushangExperienceEngine(yushangOpts),
    yushangAdvance: yushangDelta => { yushangTime += yushangDelta; },
    yushangSetVisible: yushangValue => { yushangVisible = yushangValue; },
    yushangSetDelay: yushangValue => { yushangDelay = yushangValue; },
    yushangSetOffline: yushangValue => { yushangOffline = yushangValue; },
    yushangSetVersion: yushangValue => { yushangVersion = yushangValue; },
    yushangSetDisableError: yushangValue => { yushangDisableError = yushangValue; }};
}

test('默认关闭，无上报无标识；未配置的版本也不允许同意', async () => {
  for (const yushangConfigured of [true, false]) {
    const {yushangEngine, yushangCalls, yushangData, yushangAdvance} = yushangFixture(yushangConfigured);
    await yushangEngine.yushangTick();
    assert.equal(yushangEngine.active(), false);
    yushangEngine.count('news_ok');
    yushangAdvance(YUSHANG_DAY);
    await yushangEngine.yushangTick();
    const yushangModel = yushangEngine.yushangModel();
    assert.deepEqual(yushangModel.preview, []);
    assert.equal(yushangModel.example.month_id, '0'.repeat(32));
    if (!yushangConfigured) assert.equal(await yushangEngine.yushangChange(true), false);
    assert.deepEqual(yushangCalls.map(yushangCall => yushangCall.action), ['state', 'state']);
    assert.equal(yushangData.has(YUSHANG_KEY), false);
  }
});

test('加入后只汇总有前台动作的已结束日，按北京时间月切换，原生收到纯白名单', async () => {
  const {yushangEngine, yushangCalls, yushangData, yushangAdvance, yushangSetVisible} = yushangFixture();
  await yushangEngine.yushangTick();
  assert.equal(await yushangEngine.yushangChange(true), true);
  yushangSetVisible(false);
  assert.equal(yushangEngine.active(), false);
  yushangEngine.count('news_ok');
  yushangSetVisible(true);
  yushangAdvance(YUSHANG_DAY);
  await yushangEngine.yushangTick();
  assert.equal(yushangCalls.filter(yushangCall => yushangCall.action === 'submit').length, 0);
  assert.equal(yushangEngine.active(), true);
  assert.equal(yushangEngine.active(), true);
  yushangEngine.count('view_radar'); yushangEngine.count('news_ok'); yushangEngine.count('news_fast');
  yushangEngine.count('api_key'); yushangEngine.count('symbol'); yushangEngine.count('__proto__');
  assert.ok(!yushangData.get(YUSHANG_KEY).includes('api_key'));
  assert.equal(yushangEngine.yushangModel().preview[0].month_id, YUSHANG_NEW);
  assert.equal(yushangEngine.yushangModel().preview[0].date, '2027-01-01');
  yushangAdvance(YUSHANG_DAY);
  await yushangEngine.yushangTick();
  assert.deepEqual(yushangCalls.find(yushangCall => yushangCall.action === 'submit').summary,
    {date: '2027-01-01', seq: 1, active: true, counts: {launch: 1, view_radar: 1, news_ok: 1, news_fast: 1}});
  assert.equal(yushangEngine.yushangModel().state.recent[0].summary.month_id, YUSHANG_NEW);
  assert.ok(!yushangData.get(YUSHANG_KEY).includes('view_radar'));
});

test('应用关闭重开时仍预览跨月待发摘要；更换版本不把旧汇总错标为新版', async () => {
  const {yushangEngine, yushangOpts, yushangSetOffline, yushangSetVersion, yushangAdvance, yushangCalls} = yushangFixture();
  await yushangEngine.yushangTick(); await yushangEngine.yushangChange(true);
  yushangEngine.active(); yushangEngine.count('view_loom'); yushangEngine.yushangClose();
  yushangAdvance(3 * 3600000);
  yushangSetOffline(true);
  const yushangRestart = yushangExperienceEngine(yushangOpts);
  await yushangRestart.yushangTick();
  assert.equal(yushangRestart.yushangModel().preview.find(yushangItem => yushangItem.date === '2026-12-31').month_id, YUSHANG_OLD);
  yushangSetVersion('0.11.2');
  yushangAdvance(3600000);
  await yushangRestart.yushangTick();
  assert.equal(yushangRestart.yushangModel().preview.length, 1);
  assert.equal(yushangRestart.yushangModel().preview[0].version, '0.11.2');
  assert.equal(yushangCalls.filter(yushangCall => yushangCall.action === 'submit').length, 1);
});

test('网络失败退避、到期丢弃；已经尝试仍不假称有回执', async () => {
  const {yushangEngine, yushangSetOffline, yushangAdvance, yushangCalls, yushangData} = yushangFixture();
  await yushangEngine.yushangTick(); await yushangEngine.yushangChange(true);
  yushangEngine.active(); yushangSetOffline(true);
  yushangAdvance(YUSHANG_DAY);
  await yushangEngine.yushangTick(); await yushangEngine.yushangTick();
  assert.equal(yushangCalls.filter(yushangCall => yushangCall.action === 'submit').length, 1);
  for (const yushangStep of [15, 60, 240]) { yushangAdvance(yushangStep * 60000); await yushangEngine.yushangTick(); }
  assert.equal(yushangCalls.filter(yushangCall => yushangCall.action === 'submit').length, 4);
  assert.deepEqual(yushangEngine.yushangModel().state.recent, []);
  yushangAdvance(4 * YUSHANG_DAY); await yushangEngine.yushangTick();
  assert.deepEqual(JSON.parse(yushangData.get(YUSHANG_KEY)).rows, {});
});

test('退出清除队列，忽略在途回复；断网重连没有补发', async () => {
  const {yushangEngine, yushangSetDelay, yushangAdvance, yushangCalls, yushangData} = yushangFixture();
  await yushangEngine.yushangTick(); await yushangEngine.yushangChange(true);
  yushangEngine.active(); yushangEngine.count('view_radar');
  yushangAdvance(YUSHANG_DAY);
  let yushangStarted;
  const yushangWait = new Promise(yushangResolve => { yushangStarted = yushangResolve; });
  let yushangReturn;
  yushangSetDelay(yushangPayload => new Promise(yushangResolve => { yushangStarted(yushangPayload); yushangReturn = yushangResolve; }));
  const yushangSend = yushangEngine.yushangTick();
  const yushangPayload = await yushangWait;
  assert.equal(await yushangEngine.yushangChange(false), true);
  yushangReturn({enabled: true, configured: true, status: 'ok', consent_stamp: YUSHANG_STAMP, recent: [{summary: yushangPayload}]});
  await yushangSend;
  yushangSetDelay(null);
  await yushangEngine.yushangTick();
  assert.equal(yushangEngine.yushangModel().state.enabled, false);
  assert.deepEqual(yushangEngine.yushangModel().preview, []);
  assert.equal(yushangData.has(YUSHANG_KEY), false);
  assert.equal(yushangCalls.filter(yushangCall => yushangCall.action === 'submit').length, 1);
});

test('退出桥接失败时，重启只确认退出，不查旧同意或发送；异常退出是估计的布尔代理', async () => {
  const {yushangEngine, yushangSetDisableError, yushangOpts, yushangCalls} = yushangFixture();
  await yushangEngine.yushangTick(); await yushangEngine.yushangChange(true); yushangEngine.active();
  const yushangRestart = yushangExperienceEngine(yushangOpts);
  await yushangRestart.yushangTick(); yushangRestart.active();
  assert.equal(yushangRestart.yushangModel().preview[0].counts.unclean_exit, 1);
  yushangSetDisableError(true);
  assert.equal(await yushangRestart.yushangChange(false), false);
  yushangSetDisableError(false);
  const yushangReturn = yushangExperienceEngine(yushangOpts);
  await yushangReturn.yushangTick();
  assert.equal(yushangCalls.at(-1).action, 'disable');
  assert.equal(yushangReturn.active(), false);
});
