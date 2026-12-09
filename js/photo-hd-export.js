/* Single-coat rendering from an independently verified photo. */
(function (global) {
  'use strict';

  const haloRows = 6;
  const tileRows = 48;
  const maxPixels = 20_000_000;
  const maxSide = 8192;
  const limit = (value, low, high) => Math.min(high, Math.max(low, value));

  function assertDimensions(W, H) {
    if (!Number.isInteger(W) || !Number.isInteger(H) || W < 1 || H < 1 ||
      W > maxSide || H > maxSide || W * H > maxPixels)
      throw new Error('原图尺寸导出最多支持 2000 万像素，且最长边不超过 8192 像素');
  }

  function checkWorkingPixels(expected, actual) {
    if (expected.length !== actual.length || expected.some((value, i) => value !== actual[i]))
      throw new Error('这张原片和工程里的不是同一张（尺寸或内容对不上），请重新选当时导入的那张照片');
  }

  async function attach(file, dimensions, work, signal) {
    const { width, height } = dimensions;
    assertDimensions(width, height);
    signal.throwIfAborted();
    const url = URL.createObjectURL(file);
    const image = new Image();
    try {
      image.src = url;
      try { await image.decode(); }
      catch { throw new Error('无法解码所选原片'); }
    } finally { URL.revokeObjectURL(url); }
    signal.throwIfAborted();
    if (image.naturalWidth !== width || image.naturalHeight !== height)
      throw new Error('这张原片和工程里的不是同一张（尺寸或内容对不上），请重新选当时导入的那张照片');
    const canvas = makeCanvas(work.W, work.H), ctx = canvas.getContext('2d', { willReadFrequently: true });
    try {
      // Same EXIF-aware decoded image, interpolation and dimensions as ingest.
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(image, 0, 0, work.W, work.H);
      checkWorkingPixels(work.original, ctx.getImageData(0, 0, work.W, work.H).data);
      signal.throwIfAborted();
    } finally { canvas.width = canvas.height = 1; }
    return image;
  }

  function makeCanvas(W, H) {
    return Object.assign(document.createElement('canvas'), { width: W, height: H });
  }

  function stripAxis(size, workSize) {
    const near = new Int32Array(size), low = new Int32Array(size), fraction = new Float32Array(size);
    for (let x = 0; x < size; x++) {
      const position = limit((x + .5) * workSize / size - .5, 0, workSize - 1);
      near[x] = Math.round(position);
      low[x] = Math.floor(position);
      fraction[x] = position - low[x];
    }
    return { near, low, fraction };
  }

  function renderStrip(source, W, H, readTop, first, end, work, axes) {
    const stripHeight = source.length / (W * 4), N = W * stripHeight;
    const columns = axes?.columns || stripAxis(W, work.W), rows = axes?.rows || stripAxis(H, work.H);
    const sw = work.W, sh = work.H;
    const weights = new Uint8Array(N), references = new Uint16Array(N);
    const weight = p => work.protection?.[p] ? 0 : work.coverage[p];
    const fallback = Math.round(256 * (work.referenceY || 128));
    const cut0 = (first - readTop) * W, cut1 = (end - readTop) * W;
    for (let p = cut0; p < cut1; p++) {
      const x = p % W, y = readTop + (p / W | 0), nearest = rows.near[y] * sw + columns.near[x];
      const own = weight(nearest);
      if (!own) continue;
      const top = rows.low[y] * sw, bottom = Math.min(sh - 1, rows.low[y] + 1) * sw;
      const left = columns.low[x], right = Math.min(sw - 1, left + 1);
      const fx = columns.fraction[x], fy = rows.fraction[y];
      const upper = weight(top + left) * (1 - fx) + weight(top + right) * fx;
      const lower = weight(bottom + left) * (1 - fx) + weight(bottom + right) * fx;
      // A filled working pixel remains filled. Interpolate recorded partial
      // coverage without introducing an extra soft band into the solid coat.
      weights[p] = own === 255 ? 255 : Math.round(upper * (1 - fy) + lower * fy);
      // A reference belongs to the same working-photo material cell as the
      // selected pixel. Do not average across nearby lettering or folds.
      references[p] = work.reference?.[nearest] || fallback;
    }
    const out = new Uint8ClampedArray((cut1 - cut0) * 4);
    ColorRangeRecolor.selectiveColorTransfer(source, W, stripHeight, { weights }, work.target || 0x808080,
      work.swatch, { mode: 'paint', referenceSpace: 'photo', originalData: source,
        paintReferences: references, paintReferenceY: work.referenceY, out,
        patchBounds: { x0: 0, x1: W - 1, y0: first - readTop, y1: end - readTop - 1 } });
    return out;
  }

  function extraBytes(W, H, workW, workH) {
    // Decoded source and full output canvas. Readback, mapped coverage and
    // reference, output patch and ImageData are bounded by a single strip.
    return 8 * W * H + W * (tileRows + haloRows * 2) * 15 + 7 * workW * workH;
  }

  async function render(image, work, options) {
    const W = image.naturalWidth, H = image.naturalHeight;
    const { signal, onProgress, rows = tileRows } = options;
    assertDimensions(W, H);
    signal.throwIfAborted();
    const canvas = makeCanvas(W, H), ctx = canvas.getContext('2d');
    const buffered = makeCanvas(W, Math.min(H, rows + haloRows * 2));
    const stripe = buffered.getContext('2d', { willReadFrequently: true });
    const axes = { columns: stripAxis(W, work.W), rows: stripAxis(H, work.H) };
    try {
      for (let y = 0; y < H; y += rows) {
        signal.throwIfAborted();
        const end = Math.min(y + rows, H), readTop = Math.max(0, y - haloRows);
        const readHeight = Math.min(H, end + haloRows) - readTop;
        stripe.clearRect(0, 0, W, readHeight);
        stripe.drawImage(image, 0, readTop, W, readHeight, 0, 0, W, readHeight);
        const source = stripe.getImageData(0, 0, W, readHeight).data;
        const result = renderStrip(source, W, H, readTop, y, end, work, axes);
        ctx.putImageData(new ImageData(result, W, end - y), 0, y);
        onProgress?.(end, H);
        if (window.scheduler?.yield) await window.scheduler.yield();
        else await new Promise(resolve => setTimeout(resolve, 0));
      }
      signal.throwIfAborted();
      return canvas;
    } catch (error) {
      canvas.width = canvas.height = 1;
      throw error;
    } finally { buffered.width = buffered.height = 1; }
  }

  global.PhotoHDExport = { attach, assertDimensions, checkWorkingPixels, extraBytes, render, renderStrip };
})(globalThis);
