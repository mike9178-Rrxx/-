/* Render one applied photo edit from its independently verified original. */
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

  const linear = Float64Array.from({ length: 256 }, (_, i) => {
    const s = i / 255;
    return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
  });

  function addLinearDifference(value, before, after) {
    if (before === after) return value;
    const v = limit(linear[value] + linear[after] - linear[before], 0, 1);
    return Math.round(255 * (v <= .0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - .055));
  }

  function renderStrip(source, W, H, readTop, first, end, work, axes) {
    const sw = work.W, sh = work.H, stripHeight = source.length / (W * 4);
    const columns = axes?.columns || stripAxis(W, sw), rows = axes?.rows || stripAxis(H, sh);
    const cut0 = (first - readTop) * W, cut1 = (end - readTop) * W;
    const baked = work.mode === 'baked';
    const out = new Uint8ClampedArray(source.subarray(4 * cut0, 4 * cut1));
    if (!baked) {
      // Contour fitting reads up to five neighbouring rows. Supply coverage across
      // the full read halo and publish only the centre stripe.
      const weights = new Uint8Array(stripHeight * W);
      for (let row = 0; row < stripHeight; row++) {
        const y = readTop + row, near = rows.near[y] * sw, top = rows.low[y] * sw;
        const bottom = Math.min(sh - 1, rows.low[y] + 1) * sw, fy = rows.fraction[y];
        for (let x = 0; x < W; x++) {
          const own = work.coverage[near + columns.near[x]], p = row * W + x;
          if (own === 0 || own === 255) { weights[p] = own; continue; }
          const left = columns.low[x], right = Math.min(sw - 1, left + 1), fx = columns.fraction[x];
          const upper = work.coverage[top + left] * (1 - fx) + work.coverage[top + right] * fx;
          const lower = work.coverage[bottom + left] * (1 - fx) + work.coverage[bottom + right] * fx;
          weights[p] = Math.round(upper * (1 - fy) + lower * fy);
        }
      }
      ColorRangeRecolor.selectiveColorTransfer(source, W, stripHeight, { weights, surfaceWeights: weights },
        work.target, work.swatch, { mode: 'color-filter', filterExposure: work.filterExposure,
          referenceSpace: 'photo', originalData: source, out,
          patchBounds: { x0: 0, x1: W - 1, y0: first - readTop, y1: end - readTop - 1 } });
    }

    // Old coats own final pixels only. For new filters keep any difference from the
    // working replay (e.g. a hand-erased matte) without applying its coverage twice.
    const basis = baked ? work.original : work.replay;
    if (basis && work.painted) {
      for (let y = first, i = 0; y < end; y++) {
        const near = rows.near[y] * sw;
        for (let x = 0; x < W; x++, i += 4) {
          const p = near + columns.near[x];
          if (!work.coverage[p] || out[i + 3] < 8) continue;
          for (let c = 0; c < 3; c++) out[i+c] = addLinearDifference(out[i+c], basis[4*p+c], work.painted[4*p+c]);
        }
      }
    }
    return out;
  }

  async function workingFilterReplay(work, signal) {
    const { W, H, original } = work, replay = new Uint8ClampedArray(original.length);
    const axes = { columns: stripAxis(W, W), rows: stripAxis(H, H) };
    for (let y = 0; y < H; y += tileRows) {
      signal.throwIfAborted();
      const end = Math.min(H, y + tileRows), top = Math.max(0, y - haloRows);
      const source = original.subarray(top * W * 4, Math.min(H, end + haloRows) * W * 4);
      replay.set(renderStrip(source, W, H, top, y, end, work, axes), y * W * 4);
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    return replay;
  }

  function extraBytes(W, H, workW, workH) {
    // Decoded source and full output canvas. Readback, mapped coverage and
    // output patch and ImageData are bounded by a single strip. Working pixels, coverage and replay are retained.
    return 8 * W * H + W * (tileRows + haloRows * 2) * 15 + 9 * workW * workH;
  }

  async function render(image, work, options) {
    const W = image.naturalWidth, H = image.naturalHeight;
    const { signal, onProgress, rows = tileRows } = options;
    assertDimensions(W, H);
    signal.throwIfAborted();
    if (work.painted && work.mode === 'color-filter') work = { ...work, replay: await workingFilterReplay(work, signal) };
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
