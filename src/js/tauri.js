/* Tauri API 统一入口（K1，2026-09-29）：withGlobalTauri 已关闭，页面上不再有 window.__TAURI__。
   invoke / listen / emit / 当前窗口一律从 @tauri-apps/api 取（esbuild 打进 bundle）；
   浏览器预览（非 Tauri）下 IS_TAURI=false、invoke=null，调用点沿用原有的降级分支。 */
import { invoke as _invoke, isTauri as _isTauri } from '@tauri-apps/api/core';
import { listen as _listen, emit as _emit } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';

export const IS_TAURI = (() => { try { return !!(_isTauri() || (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke)); } catch (e) { return false; } })();
export const invoke = IS_TAURI ? _invoke : null;
export const listen = (ev, fn) => IS_TAURI ? _listen(ev, fn) : Promise.resolve(() => {});
export const emit = (ev, payload) => IS_TAURI ? _emit(ev, payload) : Promise.resolve();
export function curWin() { try { return IS_TAURI ? getCurrentWindow() : null; } catch (e) { return null; } }
