/* Local brush corrections for the most recent applied photo coat. */
(function (global) {
  'use strict';

  const tileSize = 32;
  const halo = 24;
  const evidenceCache = new WeakMap();
  const linear = Float64Array.from({ length: 256 }, (_, n) => {
    const v = n / 255;
    return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
  });
  const directions = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  const read = (map, p) => (map?.get ? map.get(p) : map?.[p]) || 0;
  const toSrgb = y => 255 * (y <= .0031308 ? 12.92 * y : 1.055 * y ** (1 / 2.4) - .055);

  function grayAt(data, p) {
    const k = 4 * p;
    const y = .2126 * linear[data[k]] + .7152 * linear[data[k + 1]] + .0722 * linear[data[k + 2]];
    return toSrgb(y);
  }

  function compatible(data, p, q, edgeSample = false) {
    const a = p * 4, b = q * 4;
    const dr = data[a] - data[b], dg = data[a + 1] - data[b + 1], db = data[a + 2] - data[b + 2];
    const step = Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db));
    const slope = Math.min(data[a + 1], data[b + 1]);
    return step <= (edgeSample ? 31 : 11) + slope * .06 &&
      Math.max(Math.abs(dr - dg), Math.abs(db - dg)) <= 6 + step * .22;
  }

  function materialTile(session, tx, ty) {
    let cache = evidenceCache.get(session);
    if (!cache) evidenceCache.set(session, cache = new Map());
    const { W, H, original, appliedWeights, regionMask } = session;
    const key = ty * Math.ceil(W / tileSize) + tx;
    if (cache.has(key)) return cache.get(key);
    const x0 = Math.max(0, tx * tileSize - halo), y0 = Math.max(0, ty * tileSize - halo);
    const width = Math.min(W, (tx + 1) * tileSize + halo) - x0;
    const height = Math.min(H, (ty + 1) * tileSize + halo) - y0;
    const labels = new Uint16Array(width * height);
    const pixels = new Uint32Array(labels.length);
    const queue = new Uint16Array(labels.length);
    const histogram = new Uint16Array(256);
    const references = [0];
    for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
      const p = (y0 + j) * W + x0 + i, k = j * width + i;
      pixels[k] = p;
      // A softly covered outline alone cannot vouch for the photographed material.
      if (read(appliedWeights, p) < 224 || original[4 * p + 3] < 8 || (regionMask && !read(regionMask, p)))
        labels[k] = 65535;
    }
    for (let seed = 0; seed < labels.length; seed++) {
      if (labels[seed]) continue;
      const id = references.length;
      labels[seed] = id;
      queue[0] = seed;
      let end = 1, samples = 0;
      for (let head = 0; head < end; head++) {
        const k = queue[head], p = pixels[k], x = k % width, y = k / width | 0;
        let neighbors = 0;
        for (const [dx, dy] of directions) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const next = ny * width + nx;
          if (labels[next] === 65535 || (labels[next] && labels[next] !== id) ||
              !compatible(original, p, pixels[next])) continue;
          neighbors++;
          if (!labels[next]) { labels[next] = id; queue[end++] = next; }
        }
        // Leave engraving, crests and individual optical edge samples out of
        // the diffuse estimate. Their individual RGB still drives the render.
        if (neighbors >= 3) {
          histogram[Math.round(grayAt(original, p))]++;
          samples++;
        }
      }
      let raw = 0;
      if (samples >= 12) {
        let gray = 0, count = histogram[0];
        while (count < samples * .75) count += histogram[++gray];
        raw = gray * 256;
      }
      histogram.fill(0);
      references.push(raw);
    }
    const tile = { x0, y0, width, height, labels, references };
    // Nearby tiles are reused for pointer frames and by subsequent strokes.
    // Bound the evidence retained after travelling around a large photo.
    if (cache.size >= 96) cache.delete(cache.keys().next().value);
    cache.set(key, tile);
    return tile;
  }

  function localReference(session, tile, p) {
    const { W, original, paintReferences } = session;
    const x = p % W - tile.x0, y = (p / W | 0) - tile.y0;
    const k = y * tile.width + x, label = tile.labels[k];
    if (label !== 65535) return tile.references[label] || 0;
    // New paint on a missed edge can take its basis from a nearby solid
    // patch, when the original pigment matches and the nearby patches agree.
    let chosen = 0, votes = 0, donorVotes = 0, donorSum = 0, donorLow = Infinity, donorHigh = 0;
    for (const [dx, dy] of directions) for (let step = 1; step <= 3; step++) {
      const nx = x + dx * step, ny = y + dy * step;
      if (nx < 0 || nx >= tile.width || ny < 0 || ny >= tile.height) break;
      const q = p + (dy * W + dx) * step;
      if (!compatible(original, p, q, true)) break;
      const reference = tile.references[tile.labels[ny * tile.width + nx]];
      if (!reference) continue;
      if (chosen && Math.abs(chosen - reference) > 8 * 256) return 0;
      if (!chosen) chosen = reference;
      votes++;
      const established = read(paintReferences, q);
      // Nearby existing paint can identify this surface as the shadow side of
      // a fold. Keep its consistent higher reference without importing a
      // reference below the measured diffuse level, which can create a pale edge.
      if (established >= reference && established <= reference + 64 * 256) {
        donorVotes++;
        donorSum += established;
        donorLow = Math.min(donorLow, established);
        donorHigh = Math.max(donorHigh, established);
      }
    }
    if (donorVotes >= 2 && donorHigh - donorLow <= 8 * 256) return Math.round(donorSum / donorVotes);
    return votes >= 2 ? chosen : 0;
  }

  function unchangedCoatHighlight(session, p) {
    const { original, applied, entry, before, replacement } = session;
    if (applied) return ColorRangeRecolor.unpaintedPhotoHighlight(original, applied, p * 4, replacement);
    const ids = entry?.idx;
    if (!ids || !ColorRangeRecolor.unpaintedPhotoHighlight(original, before, p * 4, replacement)) return false;
    // The original commit stores only changed pixels, in scanline order.
    // Its absence is stable evidence across the live brush preview and commit.
    let low = 0, high = ids.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (ids[mid] < p) low = mid + 1;
      else high = mid;
    }
    return ids[low] !== p;
  }

  function renderPatch(session, bounds, weightAt, strengthAt, options = {}) {
    const { W, H, before, original, applied, current = applied, appliedWeights, paintReferences, paintReferenceY, target, replacement,
      coverage, mode = 'paint', automaticWeights, edgeSamples, regionMask, correctedReferences, coatsBefore,
      materialBefore, tintBase, replacePhotoPaint } = session;
    const { x0, y0, x1, y1 } = bounds;
    const width = x1 - x0 + 1, size = width * (y1 - y0 + 1);
    const pixels = new Uint8ClampedArray(size * 4), references = new Uint16Array(size);
    const renderWeights = new Uint8Array(size), renderReferences = new Uint16Array(size);
    const intended = new Int16Array(size);
    intended.fill(-1);
    const baseTint = tintBase ? [] : null;
    const photo = mode === 'paint';
    const targetRGB = ColorRangeRecolor.toRgb(target);
    const fallback = Math.round((Number.isFinite(paintReferenceY) ? Math.max(0, Math.min(255, paintReferenceY)) :
      grayAt([targetRGB.r, targetRGB.g, targetRGB.b], 0)) * 256);
    const index = p => ((p / W | 0) - y0) * width + p % W - x0;
    let tintIndex = 0, hasRenderWeights = false;
    let tile = null, lastX = -1, lastY = -1;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const p = y * W + x, i = (y - y0) * width + x - x0;
      const strength = strengthAt(p);
      let corrected = read(correctedReferences, p);
      if (!strength) { references[i] = corrected; continue; }
      const initialWeight = read(appliedWeights, p);
      const weight = weightAt(p);
      intended[i] = weight;
      const previousReference = read(paintReferences, p) || fallback;
      if (photo && weight && !session.fixedLightReference && options.precise && !options.erase && original[4 * p + 3] >= 8) {
        const tx = Math.floor(x / tileSize), ty = Math.floor(y / tileSize);
        if (tx !== lastX || ty !== lastY) { tile = materialTile(session, tx, ty); lastX = tx; lastY = ty; }
        const evidence = localReference(session, tile, p);
        if (evidence) {
          // Repair the supported diffuse under-estimate. A reflection much
          // brighter than the diffuse level already has independent evidence.
          if (!initialWeight) corrected = evidence + 1;
          else if (evidence > previousReference + 8 * 256 && grayAt(original, p) < evidence / 256 + 16) {
            const estimate = previousReference + Math.round((evidence - previousReference) * strength / 255);
            corrected = Math.max(corrected, estimate + 1);
          }
        }
      }
      references[i] = corrected;
      renderReferences[i] = corrected ? corrected - 1 : previousReference;
      // A deliberate solid brush may repair an old coat that kept the
      // original near-white pixel despite already claiming full coverage.
      const refreshHighlight = photo && session.paintFinish && !options.erase && strength === 255 &&
        weight === 255 && initialWeight === 255 &&
        unchangedCoatHighlight(session, p);
      if (!weight || (!corrected && weight <= initialWeight && !refreshHighlight)) continue;
      renderWeights[i] = Math.max(weight, initialWeight);
      hasRenderWeights = true;
      if (baseTint) {
        while (tintIndex < tintBase.length && tintBase[tintIndex] < p) tintIndex += 2;
        const k = p * 4;
        baseTint.push(p, tintBase[tintIndex] === p ? tintBase[tintIndex + 1] :
          ColorRangeRecolor.packRGB(before[k], before[k + 1], before[k + 2]));
      }
    }
    if (hasRenderWeights) {
      const map = array => ({ length: W * H, get: p => array[index(p)] });
      ColorRangeRecolor.selectiveColorTransfer(before, W, H,
        { weights: map(renderWeights), surfaceWeights: appliedWeights, automaticWeights: automaticWeights || appliedWeights, edgeSamples },
        target, replacement, { out: pixels, patchBounds: bounds, coverage, mode, paintFinish: session.paintFinish, paintShape: session.paintShape,
          flatShade: session.flatShade, filterExposure: session.filterExposure, fixedPaintLight: session.fixedLightReference, originalData: original,
          paintReferenceY, paintReferences: map(renderReferences), referenceSpace: 'photo', regionMask, replacePhotoPaint,
          preserveLinearY: !photo, tintBase: baseTint, paintCoats: coatsBefore, materialWeights: materialBefore });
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
        const mixed = !photo && opacity > 0 && opacity < 1 ?
          toSrgb(linear[start] + (linear[end] - linear[start]) * opacity) : start + (end - start) * opacity;
        pixels[k + c] = Math.round(mixed);
      }
      pixels[k + 3] = before[b + 3];
    }
    return { pixels, references };
  }

  global.PhotoRecolorCorrection = { renderPatch };
})(typeof window !== 'undefined' ? window : globalThis);
