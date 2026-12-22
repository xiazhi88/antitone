// dev 同步（跨平台：macOS / Windows / Linux，纯 Node API，不依赖 shell 命令）：
// esbuild 打包 js/app.js -> bundle + 拷贝到 src-tauri/frontend，随后 touch Rust 源文件触发重编译重嵌前端
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

// 1) esbuild 打包（JS API，避免 pnpm exec / shell 差异）
require('esbuild').buildSync({
  entryPoints: [path.join(root, 'src/js/app.js')],
  bundle: true,
  minify: true,
  keepNames: true, /* 压缩保留函数名：errBox 报错堆栈可读（s is not a function → 真实名） */
  format: 'iife',
  external: ['@opentelemetry/api'],
  outfile: path.join(root, 'src/js/bundle.js'),
});
// 1b) 启动窗脚本单独打包（K1：splash.html 不再有内联 importmap / 模块脚本）
require('esbuild').buildSync({
  entryPoints: [path.join(root, 'src/js/splash.js')],
  bundle: true,
  minify: true,
  format: 'iife',
  outfile: path.join(root, 'src/js/splash-bundle.js'),
});

// 2) src/ -> src-tauri/frontend/（js 目录只保留 bundle.js / splash-bundle.js / platform.js）
const fe = path.join(root, 'src-tauri', 'frontend');
fs.rmSync(fe, { recursive: true, force: true });
fs.cpSync(path.join(root, 'src'), fe, { recursive: true });
fs.rmSync(path.join(fe, 'js'), { recursive: true, force: true });
fs.mkdirSync(path.join(fe, 'js'), { recursive: true });
for (const f of ['bundle.js', 'splash-bundle.js', 'platform.js']) {
  fs.copyFileSync(path.join(root, 'src/js', f), path.join(fe, 'js', f));
}

// 3) tauri-build 只监听 tauri.conf.json/capabilities，不监听 frontend/：必须 touch build.rs 强制
// 构建脚本重跑（重处理前端资产到 OUT_DIR），touch main.rs 再触发 crate 重编译重嵌新 blob。
function touch(file) {
  const t = new Date();
  try {
    fs.utimesSync(file, t, t);
  } catch (e) {
    fs.appendFileSync(file, ''); // 兜底：文件不存在时创建
  }
}
touch(path.join(root, 'src-tauri', 'build.rs'));
touch(path.join(root, 'src-tauri', 'src', 'main.rs'));
console.log('[dev-sync] frontend -> src-tauri/frontend + main.rs touched (force reembed)');
