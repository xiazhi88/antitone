/* 启动窗只绘制本地界面并交接主窗口。采集端连接与数据加载由主界面处理。 */
import { invoke } from './tauri.js';

function yushangStartWarp(yushangIsReduced) {
  const yushangCanvas = document.getElementById('warp');
  const yushangCtx = yushangCanvas.getContext('2d');
  if (!yushangCtx) return () => {};

  const yushangStreaks = Array.from({ length: 180 }, () => {
    const yushangAngle = Math.random() * Math.PI * 2;
    const yushangRadius = .18 + Math.random() * 1.25;
    return {
      x: Math.cos(yushangAngle) * yushangRadius,
      y: Math.sin(yushangAngle) * yushangRadius,
      depth: .15 + Math.random() * .85,
      alpha: .15 + Math.random() * .45,
    };
  });

  let yushangWidth = 1;
  let yushangHeight = 1;
  let yushangProgress = 0;
  let yushangPrevious = performance.now();

  function yushangDraw(yushangNow) {
    const yushangDelta = Math.min((yushangNow - yushangPrevious) / 1000, .05);
    yushangPrevious = yushangNow;
    yushangCtx.clearRect(0, 0, yushangWidth, yushangHeight);
    yushangCtx.strokeStyle = '#7fd8ff';
    const yushangSpeed = yushangProgress === 100 ? .46 : .15;
    for (const yushangStreak of yushangStreaks) {
      if (!yushangIsReduced) yushangStreak.depth -= yushangDelta * yushangSpeed;
      if (yushangStreak.depth < .12) yushangStreak.depth = 1;
      const yushangScale = .26 / yushangStreak.depth;
      const yushangTail = .26 / (yushangStreak.depth + .035);
      const yushangX = yushangStreak.x * yushangWidth;
      const yushangY = yushangStreak.y * yushangHeight;
      yushangCtx.globalAlpha = yushangStreak.alpha * (1 - yushangStreak.depth);
      yushangCtx.beginPath();
      yushangCtx.moveTo(yushangWidth * .4 + yushangX * yushangTail, yushangHeight * .5 + yushangY * yushangTail);
      yushangCtx.lineTo(yushangWidth * .4 + yushangX * yushangScale, yushangHeight * .5 + yushangY * yushangScale);
      yushangCtx.stroke();
    }
  }

  function yushangResize() {
    yushangWidth = Math.max(yushangCanvas.clientWidth, 1);
    yushangHeight = Math.max(yushangCanvas.clientHeight, 1);
    const yushangDpr = Math.min(window.devicePixelRatio || 1, 2);
    yushangCanvas.width = Math.round(yushangWidth * yushangDpr);
    yushangCanvas.height = Math.round(yushangHeight * yushangDpr);
    yushangCtx.setTransform(yushangDpr, 0, 0, yushangDpr, 0, 0);
    if (yushangIsReduced) yushangDraw(performance.now());
  }

  function yushangTick(yushangNow) {
    yushangDraw(yushangNow);
    requestAnimationFrame(yushangTick);
  }

  yushangResize();
  addEventListener('resize', yushangResize);
  if (!yushangIsReduced) requestAnimationFrame(yushangTick);
  return yushangValue => { yushangProgress = yushangValue; };
}

const yushangMsg = document.getElementById('bootMsg');
const yushangPct = document.getElementById('bootPct');
const yushangBar = document.getElementById('bootBar');
const yushangVersion = document.getElementById('bootVer');
const yushangReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let yushangWarpProgress = () => {};
try {
  yushangWarpProgress = yushangStartWarp(yushangReduced);
} catch (yushangError) {
  console.warn('[splash] Canvas 2D 不可用', yushangError);
}

function yushangSetProgress(yushangValue, yushangMessage) {
  yushangMsg.textContent = yushangMessage;
  yushangPct.textContent = yushangValue + '%';
  yushangBar.style.width = yushangValue + '%';
  yushangWarpProgress(yushangValue);
}

async function yushangCompleteBoot() {
  if (invoke) {
    await invoke('complete_boot', { payload: JSON.stringify({ mode: 'local' }) });
    return;
  }
  location.replace('index.html');
}

async function yushangBoot() {
  if (invoke) {
    invoke('app_version').then(yushangValue => {
      if (yushangValue) yushangVersion.textContent = 'V' + String(yushangValue);
    }).catch(() => {});
  }
  yushangSetProgress(30, '正在启动…');
  if (!yushangReduced) await new Promise(yushangResolve => setTimeout(yushangResolve, 1250));
  yushangSetProgress(100, '正在打开主界面…');
  yushangMsg.classList.add('ok');
  if (!yushangReduced) await new Promise(yushangResolve => setTimeout(yushangResolve, 350));
  await yushangCompleteBoot();
}

yushangBoot().catch(yushangError => {
  console.warn('[splash] 主窗口交接失败', yushangError);
  yushangMsg.classList.remove('ok');
  yushangMsg.textContent = '主窗口未打开，请重新启动应用';
});
