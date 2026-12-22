// dev 前端热同步：监听 src/ 变更 → 打包 bundle → 拷贝到 src-tauri/frontend → touch main.rs 触发 Tauri 重建
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const root = path.join(__dirname, '..');
let timer = null;
function sync() {
  try {
    execSync('node scripts/dev-sync.js', { cwd: root, stdio: 'inherit' });
  } catch (e) { /* esbuild 报错已打印 */ }
}
fs.watch(path.join(root, 'src'), { recursive: true }, (ev, file) => {
  if (!file || file.includes('bundle.js')) return;
  clearTimeout(timer);
  timer = setTimeout(sync, 300);
});
console.log('[dev-watch] watching src/ ...');
sync();
