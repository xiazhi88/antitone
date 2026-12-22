/* 平台标记（需早于首屏绘制，index.html / splash.html 在 <head> 同步引入）：
   macOS 顶栏左侧为红绿灯留 88px；Windows/Linux 无边框无系统按钮占位 / 启动窗全窗覆盖防黑边。
   K1：原为两页各自的内联 <script>，CSP script-src 'self' 下外置为独立文件（dev-sync 原样拷贝，不进 bundle）。 */
(function(){
  var p='';
  try{p=((navigator.userAgentData&&navigator.userAgentData.platform)||navigator.platform||navigator.userAgent||'').toLowerCase();}catch(e){}
  var c=p.indexOf('win')>-1?'os-win':(p.indexOf('mac')>-1?'os-mac':'os-linux');
  function mark(){if(document.body)document.body.classList.add(c);}
  document.documentElement.classList.add(c);
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mark);else mark();
})();
