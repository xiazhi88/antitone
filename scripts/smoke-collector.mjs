import yushangAssert from 'node:assert/strict';
import { spawn as yushangSpawn } from 'node:child_process';
import { createServer as yushangCreateServer } from 'node:http';
import { mkdtemp as yushangMkdtemp, readFile as yushangReadFile, realpath as yushangRealpath, rm as yushangRm } from 'node:fs/promises';
import { extname as yushangExtname, join as yushangJoin, sep as yushangSep } from 'node:path';
import { setTimeout as yushangDelay } from 'node:timers/promises';
import { fileURLToPath as yushangFileURLToPath } from 'node:url';
import { tmpdir as yushangTmpDir } from 'node:os';
import { parseArgs as yushangParseArgs } from 'node:util';

const YUSHANG_USAGE = `用法：
  node scripts/dev-sync.js
  node scripts/smoke-collector.mjs --base-url http://127.0.0.1:8101 \\
    --title '准确新闻标题' --event '准确所属事件标题或 ID' \\
    --source '准确媒体名' --source-url 'https://原文地址' [--id 'API 报道 ID'] \\
    [--expect-no-today | --expect-not-today] [--expect-not-live] \\
    [--expect-story-members 2] [--chrome '/path/to/chrome']

只读取已运行的回环采集端；不会启动采集端、访问原文或访问官方云。
如需采集端密钥，通过 COLLECTOR_API_KEY 环境变量注入，不传进浏览器。
--expect-no-today 校验 API 的今日页与桌面今日概览均为零。
--expect-not-today 校验目标报道早于今日且不在今日 API 页，允许其他报道在今日。
--expect-not-live 校验该报道未进入实时新闻流，但仍出现在最近采集中。
--expect-story-members N 另外验证目标报道所属事件（至少两个不同来源）：浏览器应显示
一个事件入口，以及与实际 /v1/stories 响应一致的 N 条时间线、数量、来源和原文链接。`;
const YUSHANG_REQUIRED = ['base-url', 'title', 'event', 'source', 'source-url'];
const YUSHANG_TYPES = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.jpg':'image/jpeg', '.webp':'image/webp', '.woff2':'font/woff2', '.woff':'font/woff', '.json':'application/json', '.webm':'video/webm', '.mp4':'video/mp4', '.wav':'audio/wav' };
const YUSHANG_RECENT_QUERY = '/v1/news?limit=50';
const YUSHANG_PROXY_PREFIX = '/collector-api';
const YUSHANG_CLI = Object.fromEntries([
  ...[...YUSHANG_REQUIRED, 'id', 'chrome', 'expect-story-members'].map(yushangName => [yushangName, {type:'string'}]),
  ...['help', 'expect-no-today', 'expect-not-today', 'expect-not-live'].map(yushangName => [yushangName, {type:'boolean'}]),
]);

function yushangLocalUrl(yushangRaw) {
  const yushangUrl = new URL(yushangRaw);
  yushangAssert.ok(['http:', 'https:'].includes(yushangUrl.protocol) && !yushangUrl.username && !yushangUrl.password && !yushangUrl.search && !yushangUrl.hash, '--base-url 必须是无凭据、查询或片段的 HTTP(S) URL');
  if (yushangUrl.hostname === 'localhost') yushangUrl.hostname = '127.0.0.1';
  yushangAssert.match(yushangUrl.hostname, /^(127(?:\.\d{1,3}){3}|\[::1\])$/, '--base-url 只接受本机回环地址');
  return yushangUrl.href.replace(/\/+$/, '');
}

function yushangNewsPage(yushangValue) {
  const yushangItems = Array.isArray(yushangValue) ? yushangValue : yushangValue?.items;
  yushangAssert.ok(Array.isArray(yushangItems), '/v1/news 未返回数组或 {items}');
  return yushangItems;
}

function yushangAllowedNews(yushangUrl) {
  if (yushangUrl.pathname === `${YUSHANG_PROXY_PREFIX}/v1/news`) {
    return Array.from(yushangUrl.searchParams.keys()).every(yushangKey => ['limit','published_from','cursor'].includes(yushangKey));
  }
  if (yushangUrl.pathname.startsWith(`${YUSHANG_PROXY_PREFIX}/v1/stories/`)) {
    const yushangSegment = yushangUrl.pathname.slice(`${YUSHANG_PROXY_PREFIX}/v1/stories/`.length);
    return !yushangUrl.search && !!yushangStoryId(decodeURIComponent(yushangSegment));
  }
  return /^\/collector-api\/v1\/news\/[\w.:@+=-]+$/.test(decodeURIComponent(yushangUrl.pathname))
    && Array.from(yushangUrl.searchParams.keys()).every(yushangKey => yushangKey === 'include_full_text');
}

function yushangStoryId(yushangValue) {
  if(typeof yushangValue!=='string'&&!(typeof yushangValue==='number'&&Number.isFinite(yushangValue))) return '';
  const yushangId = String(yushangValue);
  return yushangId.trim() && !/^[.]{1,2}$|[\/\\\u0000-\u001f\u007f\ud800-\udfff]/u.test(yushangId) ? yushangId : '';
}

function yushangStoryLink(yushangValue) {
  try {
    const yushangUrl = new URL(yushangValue);
    return /^https?:$/.test(yushangUrl.protocol) && !yushangUrl.username && !yushangUrl.password ? yushangUrl.href : null;
  } catch { return null; }
}

function yushangTimeLabelOf(yushangPublished,yushangSeconds=false) {
  return Number.isFinite(yushangPublished)
    ? new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:yushangSeconds?'medium':'short'}).format(yushangPublished)
    : '发布时间未提供';
}

function yushangAttachChrome(yushangChrome, yushangOrigin) {
  const yushangPending = new Map();
  const yushangErrors = [], yushangExternal = new Set();
  let yushangNext = 0, yushangBuffer = '', yushangDead;
  function yushangFail(yushangError) {
    yushangDead = yushangError;
    for (const {reject:yushangReject} of yushangPending.values()) yushangReject(yushangError);
    yushangPending.clear();
  }
  function yushangRpc(yushangMethod, yushangParams = {}, yushangSession) {
    return new Promise((yushangResolve, yushangReject) => {
      if (yushangDead) return yushangReject(yushangDead);
      const yushangId = ++yushangNext;
      yushangPending.set(yushangId, {resolve:yushangResolve, reject:yushangReject});
      yushangChrome.stdio[3].write(JSON.stringify({id:yushangId,method:yushangMethod,params:yushangParams,sessionId:yushangSession})+'\0');
    });
  }
  yushangChrome.on('error', yushangFail);
  yushangChrome.on('exit', (yushangCode, yushangSignal) => yushangFail(new Error(`Chrome 已退出（${yushangCode ?? yushangSignal}）`)));
  yushangChrome.stdio[3].on('error', yushangFail);
  yushangChrome.stdio[4].on('error', yushangFail);
  yushangChrome.stdio[4].setEncoding('utf8').on('data', yushangChunk => {
    yushangBuffer += yushangChunk;
    let yushangEnd;
    while ((yushangEnd = yushangBuffer.indexOf('\0')) >= 0) {
      const yushangMsg = JSON.parse(yushangBuffer.slice(0, yushangEnd));
      yushangBuffer = yushangBuffer.slice(yushangEnd+1);
      if (yushangMsg.id) {
        const yushangTask = yushangPending.get(yushangMsg.id);
        yushangPending.delete(yushangMsg.id);
        if (yushangTask) {
          if (yushangMsg.error) yushangTask.reject(new Error(yushangMsg.error.message));
          else yushangTask.resolve(yushangMsg.result);
        }
      } else if (yushangMsg.method === 'Fetch.requestPaused') {
        const {request:yushangRequest,requestId:yushangRequestId} = yushangMsg.params;
        const yushangUrl = new URL(yushangRequest.url);
        const yushangAllowed = yushangUrl.origin === yushangOrigin;
        if (!yushangAllowed) yushangExternal.add(yushangUrl.origin);
        const yushangCommand = yushangAllowed ? 'Fetch.continueRequest' : 'Fetch.failRequest';
        void yushangRpc(yushangCommand, {requestId:yushangRequestId,...(!yushangAllowed && {errorReason:'BlockedByClient'})}, yushangMsg.sessionId).catch(yushangFail);
      } else if (yushangMsg.method === 'Runtime.exceptionThrown') {
        const yushangDetails = yushangMsg.params.exceptionDetails;
        yushangErrors.push(yushangDetails.exception?.description || yushangDetails.text);
      } else if (['Network.requestWillBeSent','Network.webSocketCreated'].includes(yushangMsg.method)) {
        const yushangUrl = new URL(yushangMsg.params.request?.url || yushangMsg.params.url);
        if (/^(https?|wss?):$/.test(yushangUrl.protocol) && yushangUrl.origin.replace(/^ws/, 'http') !== yushangOrigin) {
          yushangExternal.add(yushangUrl.origin);
        }
      }
    }
  });
  return {rpc:yushangRpc, errors:yushangErrors, external:yushangExternal};
}

async function yushangRun(yushangOptions) {
  for (const yushangKey of YUSHANG_REQUIRED) yushangAssert.ok(yushangOptions[yushangKey]?.trim(), `缺少 --${yushangKey}（使用 --help 查看用法）`);
  const yushangUpstream = yushangLocalUrl(yushangOptions['base-url']);
  const yushangExpectedLink = new URL(yushangOptions['source-url']);
  yushangAssert.match(yushangExpectedLink.protocol, /^https?:$/, '--source-url 必须是 HTTP(S) 原文链接');
  const yushangHeaders = process.env.COLLECTOR_API_KEY ? {'X-API-Key':process.env.COLLECTOR_API_KEY} : {};
  function yushangFetchLocal(yushangPath) {
    return fetch(yushangUpstream+yushangPath, {headers:yushangHeaders, redirect:'error', signal:AbortSignal.timeout(6500)});
  }
  async function yushangReadLocal(yushangPath) {
    let yushangReply;
    try { yushangReply = await yushangFetchLocal(yushangPath); }
    catch (yushangError) { throw new Error(`读取实际采集端失败：${yushangUpstream}${yushangPath}（${yushangError.cause?.code || yushangError.message}）`); }
    yushangAssert.ok(yushangReply.ok, `实际采集端 ${yushangPath} 返回 HTTP ${yushangReply.status}`);
    return yushangReply.json();
  }
  async function yushangReadNews(yushangPath) {
    return yushangNewsPage(await yushangReadLocal(yushangPath));
  }
  const yushangRawItems = await yushangReadNews(YUSHANG_RECENT_QUERY);
  const yushangCandidates = yushangRawItems.filter(yushangItem =>
    (yushangItem?.title_zh || yushangItem?.title) === yushangOptions.title
    && (!yushangOptions.id || String(yushangItem.id) === yushangOptions.id));
  yushangAssert.equal(yushangCandidates.length, 1, `最近页预期匹配一条新闻，实际 ${yushangCandidates.length} 条（同标题请指定 --id）`);
  const yushangNews = yushangCandidates[0];
  yushangAssert.ok(yushangNews.id, '/v1/news 报道缺少 id');
  yushangAssert.equal(yushangNews.story_title || yushangNews.story_id, yushangOptions.event, 'API 所属事件不一致');
  yushangAssert.equal(yushangNews.source?.name, yushangOptions.source, 'API 原文来源名不一致');
  yushangAssert.equal(new URL(yushangNews.source?.url).href, yushangExpectedLink.href, 'API 原文链接不一致');
  const yushangPublished = Date.parse(yushangNews.published_at || yushangNews.event_time || '');
  const yushangTimeLabel = yushangTimeLabelOf(yushangPublished);
  let yushangExpectedStory, yushangStoryPath, yushangStoryPreview;
  if (yushangOptions['expect-story-members'] !== undefined) {
    const yushangN = Number(yushangOptions['expect-story-members']);
    yushangAssert.ok(/^\d+$/.test(yushangOptions['expect-story-members']) && Number.isSafeInteger(yushangN) && yushangN>=2, '--expect-story-members 必须是至少为 2 的整数');
    const yushangId = yushangStoryId(yushangNews.story_id);
    yushangAssert.ok(yushangId, '目标报道缺少有效的 story_id，不适用 --expect-story-members');
    const yushangSameStory = yushangRawItems.filter(yushangItem=>yushangStoryId(yushangItem?.story_id)===yushangId);
    yushangStoryPreview = {id:yushangId,count:new Set(yushangSameStory.filter(yushangItem=>yushangItem.id!=null).map(yushangItem=>String(yushangItem.id))).size,title:yushangSameStory.find(yushangItem=>yushangItem.story_title)?.story_title||yushangId};
    yushangStoryPath = '/v1/stories/'+encodeURIComponent(yushangId);
    const yushangStory = await yushangReadLocal(yushangStoryPath);
    yushangAssert.equal(yushangStoryId(yushangStory.id), yushangId, 'API 事件身份不一致');
    yushangAssert.ok(Number.isInteger(yushangStory.item_count) && yushangStory.item_count>=yushangN, 'API 事件报道总数不合法');
    yushangAssert.ok(Number.isInteger(yushangStory.source_count) && yushangStory.source_count>=2, 'API 事件未包含至少两个来源');
    yushangAssert.ok(Array.isArray(yushangStory.items), 'API 事件缺少 items 数组');
    yushangAssert.equal(yushangStory.items.length, yushangN, 'API 返回的事件报道明细条数不一致');
    const yushangMemberTimes = yushangStory.items.map(yushangItem=>Date.parse(yushangItem.published_at||''));
    yushangAssert.ok(yushangMemberTimes.every((yushangAt,yushangIndex)=>Number.isFinite(yushangAt) && (!yushangIndex || yushangMemberTimes[yushangIndex-1]<=yushangAt)), '事件 API 的报道发布时间缺失或未按时间升序');
    yushangAssert.ok(yushangStory.items.every(yushangItem=>yushangItem.id!=null && String(yushangItem.id)), 'API 事件报道缺少 ID');
    const yushangMemberIds = new Set(yushangStory.items.map(yushangItem=>String(yushangItem.id)));
    yushangAssert.equal(yushangMemberIds.size,yushangN,'API 事件报道 ID 重复');
    const yushangTruncated = !!(yushangStory.truncated || yushangStory.items_truncated) || yushangStory.item_count>yushangN;
    if (!yushangTruncated) yushangAssert.ok(yushangMemberIds.has(String(yushangNews.id)), 'API 事件未包含所选报道');
    yushangExpectedStory = {
      title:yushangStory.title||yushangStoryPreview.title,
      counts:`${yushangStory.item_count} 条报道 · ${yushangStory.source_count} 个来源`,
      truncated:yushangTruncated,
      members:yushangStory.items.map((yushangItem,yushangIndex)=>({
        id:String(yushangItem.id),title:yushangItem.title_zh||yushangItem.title||'（无标题）',
        source:yushangItem.source?.name||'来源未提供',time:yushangTimeLabelOf(yushangMemberTimes[yushangIndex],true),
        published_at:yushangItem.published_at,link:yushangStoryLink(yushangItem.source?.url),
      })),
    };
    yushangAssert.ok(new Set(yushangExpectedStory.members.map(yushangItem=>yushangItem.source).filter(yushangSource=>yushangSource!=='来源未提供')).size>=2, 'API 返回的明细未包含至少两个不同来源名');
  }
  if (yushangOptions['expect-no-today'] || yushangOptions['expect-not-today']) {
    const yushangToday = new Date();
    yushangToday.setHours(0,0,0,0);
    yushangAssert.ok(yushangPublished < +yushangToday, '目标报道的真实发布时间不早于今日');
    const yushangTodayItems = await yushangReadNews('/v1/news?'+new URLSearchParams({limit:'150',published_from:yushangToday.toISOString()}));
    yushangAssert.ok(!yushangTodayItems.some(yushangItem=>String(yushangItem?.id)===String(yushangNews.id)), '目标报道出现在采集端的今日页');
    if (yushangOptions['expect-no-today']) yushangAssert.equal(yushangTodayItems.length, 0, '采集端按 published_from 查询后并非今日空列表');
  }

  const yushangBuild = await yushangRealpath(yushangFileURLToPath(new URL('../src-tauri/frontend/', import.meta.url)));
  await yushangReadFile(yushangJoin(yushangBuild, 'js', 'bundle.js'));
  const yushangIndexHtml = await yushangReadFile(yushangJoin(yushangBuild, 'index.html'),'utf8');
  yushangAssert.match(yushangIndexHtml, /id="yushangRecentOpen"/, '构建产物未更新，请先运行 node scripts/dev-sync.js');
  if (yushangStoryPath) yushangAssert.match(yushangIndexHtml, /id="yushangStoriesOpen"/, '构建产物缺少按事件入口，请先运行 node scripts/dev-sync.js');
  const yushangServedNews = [];
  let yushangOrigin;
  const yushangServer = yushangCreateServer(async (yushangReq, yushangRes) => {
    try {
      if (yushangReq.method !== 'GET') { yushangRes.writeHead(405).end(); return; }
      const yushangUrl = new URL(yushangReq.url, yushangOrigin);
      if (yushangUrl.origin !== yushangOrigin) { yushangRes.writeHead(400).end(); return; }
      if (yushangUrl.pathname.startsWith(YUSHANG_PROXY_PREFIX+'/')) {
        if (!yushangAllowedNews(yushangUrl)) { yushangRes.writeHead(404).end(); return; }
        const yushangPath = yushangUrl.pathname.slice(YUSHANG_PROXY_PREFIX.length)+yushangUrl.search;
        const yushangReply = await yushangFetchLocal(yushangPath);
        const yushangBody = await yushangReply.text();
        yushangServedNews.push({path:yushangPath,status:yushangReply.status});
        yushangRes.writeHead(yushangReply.status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}).end(yushangBody);
        return;
      }
      if (yushangUrl.pathname !== '/index.html' && !/^\/(assets|css|fonts|js|vendor)\//.test(yushangUrl.pathname)) {
        yushangRes.writeHead(404).end(); return;
      }
      const yushangFile = await yushangRealpath(yushangJoin(yushangBuild, '.'+decodeURIComponent(yushangUrl.pathname)));
      if (!yushangFile.startsWith(yushangBuild+yushangSep)) { yushangRes.writeHead(404).end(); return; }
      const yushangData = await yushangReadFile(yushangFile);
      const yushangCsp = "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' " + yushangOrigin.replace(/^http/, 'ws') + "; object-src 'none'; base-uri 'none'";
      yushangRes.writeHead(200, {'Content-Type':YUSHANG_TYPES[yushangExtname(yushangFile)] || 'application/octet-stream','Cache-Control':'no-store','Content-Security-Policy':yushangCsp}).end(yushangData);
    } catch (yushangError) {
      if (!yushangRes.headersSent) yushangRes.writeHead(yushangReq.url?.startsWith(YUSHANG_PROXY_PREFIX+'/') ? 502 : 404);
      yushangRes.end();
    }
  });
  yushangServer.on('upgrade', (_yushangReq,yushangSocket) => yushangSocket.destroy());
  yushangServer.on('connect', (_yushangReq,yushangSocket) => yushangSocket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'));
  let yushangChrome, yushangProfile, yushangTimer;
  try {
    await new Promise((yushangResolve,yushangReject) => {
      yushangServer.once('error',yushangReject).listen(0,'127.0.0.1',yushangResolve);
    });
    yushangOrigin = `http://127.0.0.1:${yushangServer.address().port}`;
    yushangProfile = await yushangMkdtemp(yushangJoin(yushangTmpDir(), 'antitone-smoke-chrome-'));
    const yushangExecutable = yushangOptions.chrome || process.env.CHROME || (process.platform === 'darwin'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : process.platform === 'win32' ? 'chrome.exe' : 'google-chrome');
    yushangChrome = yushangSpawn(yushangExecutable,[
      '--headless','--window-size=1440,900','--no-first-run','--disable-background-networking','--disable-component-update',
      '--disable-sync','--no-default-browser-check','--remote-debugging-pipe','--user-data-dir='+yushangProfile,
      '--proxy-server='+yushangOrigin,'--proxy-bypass-list=<-loopback>;127.0.0.1:'+yushangServer.address().port,
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','about:blank',
    ],{stdio:['ignore','ignore','ignore','pipe','pipe']});
    const yushangCdp = yushangAttachChrome(yushangChrome,yushangOrigin);
    const yushangDeadline = new Promise((_yushangResolve,yushangReject) => {
      yushangTimer = setTimeout(() => yushangReject(new Error('Chrome smoke 超过 30 秒')),30000);
    });
    const yushangBrowser = async () => {
      const {targetId:yushangTarget} = await yushangCdp.rpc('Target.createTarget',{url:'about:blank'});
      const {sessionId:yushangSession} = await yushangCdp.rpc('Target.attachToTarget',{targetId:yushangTarget,flatten:true});
      const yushangCmd = (yushangMethod,yushangParams) => yushangCdp.rpc(yushangMethod,yushangParams,yushangSession);
      await yushangCmd('Runtime.enable'); await yushangCmd('Page.enable'); await yushangCmd('Network.enable');
      await yushangCmd('Fetch.enable',{patterns:[{urlPattern:'http*'}]});
      const yushangConfig = JSON.stringify({newshub:{base_url:yushangOrigin+YUSHANG_PROXY_PREFIX}});
      await yushangCmd('Page.addScriptToEvaluateOnNewDocument',{source:`localStorage.setItem('pulse_selfhosted_cfg',${JSON.stringify(yushangConfig)})`});
      const yushangNavigation = await yushangCmd('Page.navigate',{url:yushangOrigin+'/index.html?debug'});
      yushangAssert.ok(!yushangNavigation.errorText,yushangNavigation.errorText);
      async function yushangEval(yushangExpression) {
        try {
          const yushangResult = await yushangCmd('Runtime.evaluate',{expression:yushangExpression,returnByValue:true});
          if (yushangResult.exceptionDetails) throw new Error(yushangResult.exceptionDetails.exception?.description || yushangResult.exceptionDetails.text);
          return yushangResult.result.value;
        } catch (yushangError) {
          if (/context (?:was destroyed|with specified id)|Cannot find default execution context/.test(yushangError.message)) return null;
          throw yushangError;
        }
      }
      async function yushangWait(yushangExpression,yushangLabel) {
        for (let yushangAttempt=0; yushangAttempt<80; yushangAttempt++) {
          const yushangValue = await yushangEval(yushangExpression);
          if (yushangValue) return yushangValue;
          await yushangDelay(125);
        }
        throw new Error(yushangLabel+'超时：'+JSON.stringify(await yushangEval(`({status:document.querySelector('#feCount')?.textContent, error:document.querySelector('#errBox')?.textContent, list:document.querySelector('#feList')?.textContent.slice(0,180)})`)));
      }
      async function yushangClick(yushangElement,yushangLabel) {
        const yushangPoint = await yushangWait(`(()=>{const el=${yushangElement}; if(!el||!el.getClientRects().length)return null; el.scrollIntoView({block:'nearest'});const r=el.getBoundingClientRect(); const x=r.x+r.width/2, y=r.y+r.height/2; return el.contains(document.elementFromPoint(x,y))?{x,y}:null})()`,yushangLabel);
        for (const yushangType of ['mousePressed','mouseReleased']) await yushangCmd('Input.dispatchMouseEvent',{...yushangPoint,type:yushangType,button:'left',clickCount:1});
      }
      await yushangWait(`document.readyState==='complete' && !!document.querySelector('#yushangRecentOpen')?.onclick && !!document.querySelector('#focusBody .dg-stat b')`,'桌面构建启动');
      for (let yushangAttempt=0; !yushangServedNews.some(yushangItem=>yushangItem.status===200&&yushangItem.path.includes('published_from=')); yushangAttempt++) {
        if (yushangAttempt>=80) throw new Error('桌面启动时没有从实际采集端成功拉取今日新闻');
        await yushangDelay(125);
      }
      await yushangWait(`!document.querySelector('#focusBody').textContent.includes('正在连接采集端') && !document.querySelector('#focusBody').textContent.includes('采集端未连接')`,'今日新闻渲染');
      const yushangTodayCount = await yushangEval(`document.querySelector('#focusBody .dg-stat b')?.textContent`);
      if (yushangOptions['expect-no-today']) yushangAssert.match(yushangTodayCount || '', /^0(?:\+\d+昨)?$/, '今日概览未保持为空');
      if (yushangOptions['expect-not-live']) {
        await yushangClick(`document.querySelector('#fpExpand')`,'打开实时流');
        await yushangWait(`document.querySelector('#pageLayer').classList.contains('on') && document.querySelector('#yushangFeedLive').getAttribute('aria-pressed')==='true'`,'实时流打开');
        const yushangLiveTitles = await yushangEval(`[...document.querySelectorAll('#feList .fe-row > span')].map(el=>el.textContent)`);
        yushangAssert.ok(!yushangLiveTitles.includes(yushangOptions.title), '这条报道出现在实时流，当前样本不适用 --expect-not-live');
        await yushangClick(`document.querySelector('#yushangFeedRecent')`,'切换最近采集');
      } else await yushangClick(`document.querySelector('#yushangRecentOpen')`,'打开最近采集');
      const yushangId = String(yushangNews.id);
      const yushangRow = `[...document.querySelectorAll('.yushang-recent-row')].find(el=>el.dataset.id===${JSON.stringify(yushangId)})`;
      const yushangList = await yushangWait(`(()=>{const el=${yushangRow}; if(!el?.getClientRects().length)return null;return {title:el.querySelector('.yushang-recent-title').textContent,source:el.querySelector('.yushang-recent-source').textContent,event:el.querySelector('.yushang-recent-event span').textContent,time:el.querySelector('.yushang-recent-time').textContent}})()`,'最近采集列表出现预期 ID');
      const yushangExpected = {title:yushangOptions.title,source:yushangOptions.source,event:yushangOptions.event,time:yushangTimeLabel};
      yushangAssert.deepEqual(yushangList,yushangExpected,'最近采集与 API 对拍失败');
      await yushangClick(yushangRow,'打开报道详情');
      const yushangDetail = await yushangWait(`(()=>{const el=document.querySelector('#focusBody .f-title'); if(!el?.checkVisibility())return null;return {title:el.textContent,source:document.querySelector('#focusBody .yushang-news-source')?.textContent,event:document.querySelector('#focusBody .yushang-news-event')?.textContent,time:document.querySelector('#focusBody .f-time')?.textContent,link:document.querySelector('#focusBody .f-meta a[data-url]')?.href}})()`,'报道详情');
      yushangAssert.deepEqual(yushangDetail,{...yushangExpected,link:yushangExpectedLink.href},'报道详情与 API 对拍失败');
      let yushangStoryDetail;
      if (yushangStoryPath) {
        await yushangClick(`document.querySelector('#pageBack3')`,'关闭最近采集面板');
        await yushangClick(`document.querySelector('#yushangStoriesOpen')`,'从桌面打开按事件');
        const yushangRows = `[...document.querySelectorAll('#feList .yushang-story-row')].filter(el=>el.dataset.storyId===${JSON.stringify(yushangStoryPreview.id)}&&el.checkVisibility())`;
        const yushangPreview = await yushangWait(`(()=>{const rows=${yushangRows}; if(document.querySelector('#yushangFeedStories')?.getAttribute('aria-pressed')!=='true'||!rows.length)return null; return rows.map(el=>({id:el.dataset.storyId,count:Number(el.dataset.previewCount),title:el.querySelector('.yushang-story-list-title')?.textContent}))})()`,'按事件列表出现预期事件');
        yushangAssert.deepEqual(yushangPreview,[yushangStoryPreview],'最近页同一事件必须聚合成唯一入口');
        await yushangClick(`(${yushangRows})[0]`,'打开跨来源事件');
        yushangStoryDetail = await yushangWait(`(()=>{
          const panel=document.querySelector('#yushangStoryPanel');
          if(!panel?.checkVisibility())return null;
          const alert=panel.querySelector('[role="alert"]');
          if(alert)throw new Error(alert.textContent);
          const counts=panel.querySelector('.yushang-story-counts');
          if(!counts)return null;
          return {title:panel.querySelector('.yushang-story-title')?.textContent,counts:counts.textContent,
            truncated:!!panel.querySelector('.yushang-story-truncated'),
            members:[...panel.querySelectorAll('.yushang-story-member')].filter(el=>el.checkVisibility()).map(el=>({
              id:el.dataset.id,title:el.querySelector('.yushang-story-member-title')?.textContent,
              source:el.querySelector('.yushang-story-member-source')?.textContent,
              time:el.querySelector('.yushang-story-member-time')?.textContent,
              published_at:el.querySelector('time')?.getAttribute('datetime'),link:el.querySelector('a')?.href||null,
            }))};
        })()`,'真实事件详情');
        yushangAssert.deepEqual(yushangStoryDetail,yushangExpectedStory,'跨来源事件详情与 API 对拍失败');
        yushangAssert.ok(yushangServedNews.some(yushangItem=>yushangItem.path===yushangStoryPath&&yushangItem.status===200),'Chrome 未通过同源代理读取实际事件明细');
        await yushangClick(`document.querySelector('#yushangFeedRecent')`,'返回最近采集');
        await yushangWait(`!!(${yushangRow})?.checkVisibility() && !!document.querySelector('#yushangStoryPanel')?.hidden`,'事件视图返回单条列表');
      }
      yushangAssert.ok(yushangServedNews.some(yushangItem=>yushangItem.path===YUSHANG_RECENT_QUERY&&yushangItem.status===200),'Chrome 没有通过本机同源代理请求真实最近新闻');
      yushangAssert.deepEqual(yushangCdp.errors,[],'Chrome 页面存在运行时异常');
      const yushangOfficial = [...yushangCdp.external].filter(yushangValue=>/(?:^|\.)(?:antione\.cc|antitone\.cc|desicterminal\.com)\.*$/i.test(new URL(yushangValue).hostname));
      yushangAssert.deepEqual(yushangOfficial,[],'桌面尝试连接官方云（已阻断）');
      console.log(JSON.stringify({status:'PASS',collector:yushangUpstream,artifact:yushangBuild,id:yushangNews.id,apiRows:yushangRawItems.length,todayCount:yushangTodayCount,detail:yushangDetail,...(yushangStoryDetail&&{story:{id:yushangStoryPreview.id,previewCount:yushangStoryPreview.count,...yushangStoryDetail}}),proxied:yushangServedNews,externalBlocked:[...yushangCdp.external]},null,2));
    };
    await Promise.race([yushangBrowser(),yushangDeadline]);
  } finally {
    clearTimeout(yushangTimer);
    if (yushangChrome?.pid && yushangChrome.exitCode === null && yushangChrome.signalCode === null) {
      const yushangClosed = new Promise(yushangResolve=>yushangChrome.once('close',yushangResolve));
      yushangChrome.kill();
      await Promise.race([yushangClosed,yushangDelay(2000)]);
    }
    yushangServer.close();
    yushangServer.closeAllConnections();
    if (yushangProfile) await yushangRm(yushangProfile,{recursive:true,force:true,maxRetries:3,retryDelay:150});
  }
}

try {
  const {values:yushangOptions} = yushangParseArgs({options:YUSHANG_CLI});
  if (yushangOptions.help) console.log(YUSHANG_USAGE);
  else await yushangRun(yushangOptions);
} catch (yushangError) {
  console.error('collector smoke FAIL:',yushangError.message);
  process.exitCode = 1;
}
