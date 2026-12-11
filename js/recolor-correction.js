/* Local brush corrections for the most recent applied photo coat. */
(function (global) {
  'use strict';

  const linear = Float64Array.from({ length: 256 }, (_, n) => {
    const v = n / 255;
    return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
  });
  const read = (map, p) => (map?.get ? map.get(p) : map?.[p]) || 0;
  const toSrgb = y => 255 * (y <= .0031308 ? 12.92 * y : 1.055 * y ** (1 / 2.4) - .055);

  function renderPatch(session, bounds, weightAt, strengthAt) {
    const { W, H, before, original, applied, current = applied, appliedWeights, target, replacement,
      coverage, edgeSamples, regionMask, correctedReferences, filterExposure } = session;
    const { x0, y0, x1, y1 } = bounds;
    const width = x1 - x0 + 1, size = width * (y1 - y0 + 1);
    const pixels = new Uint8ClampedArray(size * 4), references = new Uint16Array(size);
    const renderWeights = new Uint8Array(size);
    const intended = new Int16Array(size);
    intended.fill(-1);
    const index = p => ((p / W | 0) - y0) * width + p % W - x0;
    let hasRenderWeights = false;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const p = y * W + x, i = (y - y0) * width + x - x0;
      const strength = strengthAt(p);
      const corrected = read(correctedReferences, p);
      references[i] = corrected;
      if (!strength) continue;
      const initialWeight = read(appliedWeights, p);
      const weight = weightAt(p);
      intended[i] = weight;
      // Preserve correction behavior for recalled patches with old metadata.
      if (!weight || (!corrected && weight <= initialWeight)) continue;
      renderWeights[i] = Math.max(weight, initialWeight);
      hasRenderWeights = true;
    }
    if (hasRenderWeights) {
      const map = array => ({ length: W * H, get: p => array[index(p)] });
      ColorRangeRecolor.selectiveColorTransfer(before, W, H,
        { weights: map(renderWeights), surfaceWeights: appliedWeights, edgeSamples },
        target, replacement, { out: pixels, patchBounds: bounds, coverage, filterExposure,
          originalData: original, referenceSpace: 'photo', regionMask });
    }
    // The immutable history stores only changed RGB, in absolute scanline order.
    // Seek once per brush row and read unchanged pixels from the undercoat.
    const changes = !applied && session.entry, fixed = applied || before;
    let cursor = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const p = y * W + x, i = (y - y0) * width + x - x0;
      if (x === x0 && changes && changes.idx[cursor] < p) {
        let hi = changes.idx.length;
        while (cursor < hi) {
          const mid = (cursor + hi) >>> 1;
          if (changes.idx[mid] < p) cursor = mid + 1;
          else hi = mid;
        }
      }
      const rgb = changes && changes.idx[cursor] === p ? changes.new[cursor++] : -1;
      const b = p * 4, k = i * 4, w = intended[i];
      if (w < 0) {
        if (current || rgb < 0) {
          const base = current || fixed;
          for (let c = 0; c < 4; c++) pixels[k + c] = base[b + c];
        }
        else {
          pixels[k] = rgb >>> 16; pixels[k + 1] = (rgb >>> 8) & 255; pixels[k + 2] = rgb & 255;
          pixels[k + 3] = before[b + 3];
        }
        continue;
      }
      const renderedWeight = renderWeights[i] || read(appliedWeights, p);
      const opacity = renderedWeight ? w / renderedWeight : 0;
      for (let c = 0; c < 3; c++) {
        const start = before[b + c], end = renderWeights[i] ? pixels[k + c] :
          rgb < 0 ? fixed[b + c] : (rgb >>> (16 - 8 * c)) & 255;
        const mixed = opacity > 0 && opacity < 1 ?
          toSrgb(linear[start] + (linear[end] - linear[start]) * opacity) : start + (end - start) * opacity;
        pixels[k + c] = Math.round(mixed);
      }
      pixels[k + 3] = before[b + 3];
    }
    return { pixels, references };
  }

  global.PhotoRecolorCorrection = { renderPatch };
})(typeof window !== 'undefined' ? window : globalThis);
