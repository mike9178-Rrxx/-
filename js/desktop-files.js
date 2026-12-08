/* Windows file dialogs and writes. The browser edition uses its existing file inputs. */
(() => {
  'use strict';
  const api = window.__TAURI__;
  if (!api?.core?.invoke || !api?.event?.listen) return;
  const invoke = api.core.invoke;
  let projectTarget = null;

  function release(target) {
    if (target) invoke('release_file', { handle: target.handle }).catch(() => {});
  }

  function setProjectTarget(target) {
    if (projectTarget?.handle !== target?.handle) release(projectTarget);
    projectTarget = target || null;
  }

  async function pick(kind) {
    const target = await invoke('pick_file', { kind });
    if (!target) return null;
    try {
      const bytes = await invoke('read_file', { handle: target.handle });
      const extension = target.name.split('.').pop().toLowerCase();
      const imageTypes = {
        png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', jpe: 'image/jpeg',
        webp: 'image/webp', avif: 'image/avif', gif: 'image/gif', bmp: 'image/bmp',
        svg: 'image/svg+xml', ico: 'image/x-icon', tif: 'image/tiff', tiff: 'image/tiff'
      };
      const type = kind === 'project' ? 'application/json' : imageTypes[extension] || '';
      return { file: new File([bytes], target.name, { type }), target };
    } catch (error) {
      release(target);
      throw error;
    }
  }

  function choose(kind, suggestedName, saveAs = false) {
    return invoke('choose_save_file', { kind, suggestedName, saveAs });
  }

  async function write(target, bytes) {
    try {
      await invoke('write_file', bytes, { headers: { 'x-file-handle': target.handle } });
    } catch (error) {
      throw new Error(target.name + '（' + (error.message || String(error)) + '）');
    }
  }

  async function exportPng(canvas, filename, signal) {
    const target = await choose('png', filename);
    if (!target) return null;
    try {
      const blob = await new Promise((resolve, reject) => canvas.toBlob(
        value => value ? resolve(value) : reject(new Error('无法生成 PNG')), 'image/png'));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      signal?.throwIfAborted();
      await write(target, bytes);
      return target.name;
    } finally {
      release(target);
    }
  }

  async function watchClose(onRequest) {
    await api.event.listen('desktop-close-requested', onRequest);
    await invoke('close_guard_ready');
  }

  window.DesktopFiles = {
    pick, choose, write, exportPng, release, setProjectTarget, watchClose,
    get projectTarget() { return projectTarget; },
    finishClose: () => invoke('finish_close')
  };
})();
