/* Suggest a removal inside an existing weighted range. The caller owns the preview and commit. */
(function (root) {
  'use strict';

  // This runs on a pointer click. Bound both the flood and the storage for a
  // long, sparse component. The caller can still offer manual repair.
  const maxPixels = 180000;

  function indexOf(point, width, height) {
    if (Number.isInteger(point)) return point >= 0 && point < width * height ? point : -1;
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
        point.x < 0 || point.x >= width || point.y < 0 || point.y >= height) return -1;
    return Math.floor(point.y) * width + Math.floor(point.x);
  }

  function bounds(indices, width) {
    let minX = width, maxX = -1, minY = Infinity, maxY = -1;
    for (const p of indices) {
      const x = p % width, y = Math.floor(p / width);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    return { minX, minY, maxX, maxY };
  }

  function selectedComponent(weights, width, start) {
    const count = weights.length;
    const seen = new Uint8Array(Math.ceil(count / 8));
    const queue = new Uint32Array(Math.min(count, maxPixels));
    let tail = 1;
    queue[0] = start;
    seen[start >>> 3] |= 1 << (start & 7);
    function add(p) {
      if (!weights[p] || (seen[p >>> 3] & (1 << (p & 7)))) return;
      seen[p >>> 3] |= 1 << (p & 7);
      if (tail < queue.length) queue[tail] = p;
      tail++;
    }
    for (let head = 0; head < tail; head++) {
      const p = queue[head], x = p % width;
      if (x > 0) add(p - 1);
      if (x + 1 < width) add(p + 1);
      if (p >= width) add(p - width);
      if (p + width < count) add(p + width);
      if (tail > queue.length) return null;
    }
    return queue.subarray(0, tail);
  }

  // Padded local coordinates keep both distance fields proportional to the
  // component. Distances are offset by one so zero means unvisited.
  function distances(mask, start, steps, queue) {
    const dist = new Int32Array(mask.length);
    dist[start] = 1;
    queue[0] = start;
    let tail = 1;
    for (let head = 0; head < tail; head++) {
      const p = queue[head];
      for (let i = 0; i < steps.length; i++) {
        const q = p + steps[i];
        if (mask[q] && !dist[q]) {
          dist[q] = dist[p] + 1;
          queue[tail++] = q;
        }
      }
    }
    return dist;
  }

  // The difference of two 4-neighbor geodesic distances changes by zero or
  // two across a selected edge. Dividing by two gives cross-sections between
  // the clicks. Side branches get the level of their attachment point.
  function neck(component, bbox, rgba, width, keep, remove) {
    const stride = bbox.maxX - bbox.minX + 3;
    const area = stride * (bbox.maxY - bbox.minY + 3);
    if (area > 4 * maxPixels) return null;
    const mask = new Uint8Array(area), queue = new Uint32Array(component.length);
    const toLocal = p => (Math.floor(p / width) - bbox.minY + 1) * stride + (p % width - bbox.minX + 1);
    for (const p of component) mask[toLocal(p)] = 1;
    const steps = [-1, 1, -stride, stride];
    const fromRemove = distances(mask, toLocal(remove), steps, queue);
    const length = fromRemove[toLocal(keep)] - 1;
    if (length < 7) return null;
    const fromKeep = distances(mask, toLocal(keep), steps, queue);
    const level = p => (length + fromRemove[p] - fromKeep[p]) / 2;
    const layerSize = new Uint32Array(length + 1);
    const cross = new Uint32Array(length), supported = new Uint32Array(length);
    const horizontal = new Uint32Array(length), horizontalSupport = new Uint32Array(length);
    const minX = new Int32Array(length).fill(width), maxX = new Int32Array(length);
    const minY = new Int32Array(length).fill(bbox.maxY + 1), maxY = new Int32Array(length);
    function measureEdge(p, q, localP, localQ) {
      if (!mask[localQ]) return;
      const a = level(localP), b = level(localQ);
      if (a === b) return;
      const cut = Math.min(a, b), x = p % width, y = Math.floor(p / width);
      cross[cut]++;
      if (q === p + 1) horizontal[cut]++;
      minX[cut] = Math.min(x, minX[cut]);
      maxX[cut] = Math.max(x, maxX[cut]);
      minY[cut] = Math.min(y, minY[cut]);
      maxY[cut] = Math.max(y, maxY[cut]);
      const i = p * 4, j = q * 4;
      if (Math.min(rgba[i + 3], rgba[j + 3]) > 16 &&
          Math.max(Math.abs(rgba[i] - rgba[j]), Math.abs(rgba[i + 1] - rgba[j + 1]),
            Math.abs(rgba[i + 2] - rgba[j + 2])) >= 16) {
        supported[cut]++;
        if (q === p + 1) horizontalSupport[cut]++;
      }
    }
    for (const p of component) {
      const local = toLocal(p);
      layerSize[level(local)]++;
      measureEdge(p, p + 1, local, local + 1);
      measureEdge(p, p + width, local, local + stride);
    }

    const widestAhead = new Uint32Array(length);
    for (let i = length - 2; i >= 0; i--) widestAhead[i] = Math.max(widestAhead[i + 1], cross[i + 1]);
    let widestBehind = 0, removeCount = 0, best = -1, bestScore = 0;
    for (let cut = 0; cut < length; cut++) {
      removeCount += layerSize[cut];
      const span = cross[cut], near = Math.min(removeCount, component.length - removeCount);
      const lobeWidth = Math.min(widestBehind, widestAhead[cut]);
      widestBehind = Math.max(widestBehind, span);
      // A narrow line alone can be a decal on a flat panel. A narrow shape
      // alone can be a feature of one panel. Require both at the same cut.
      if (cut < 2 || length - cut < 3 || !span || span > 14 ||
          span * 2 > lobeWidth || near < Math.max(16, 4 * span * span) ||
          removeCount > component.length * 2 / 3 || supported[cut] * 2 < span ||
          Math.max(maxX[cut] - minX[cut], maxY[cut] - minY[cut]) > span * 1.5) continue;
      // Staircase risers may lie along the image edge. Require support on
      // most crossings of a principal axis and on at least half the full cut.
      const acrossX = horizontal[cut], acrossY = span - acrossX;
      const edgeX = horizontalSupport[cut], edgeY = supported[cut] - edgeX;
      if (!(acrossX >= acrossY && edgeX * 3 >= acrossX * 2) &&
          !(acrossY >= acrossX && edgeY * 3 >= acrossY * 2)) continue;
      const score = (supported[cut] / span) / span;
      if (score > bestScore) { best = cut; bestScore = score; }
    }
    if (best < 0) return null;
    const indices = component.filter(p => level(toLocal(p)) <= best);
    return { indices, bbox: bounds(indices, width), kind: 'neck' };
  }

  function componentAt(weights, width, height, point) {
    if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1 ||
        !weights || weights.length !== width * height) return null;
    const start = indexOf(point, width, height);
    if (start < 0 || !weights[start]) return null;
    const indices = selectedComponent(weights, width, start);
    return indices ? { indices, bbox: bounds(indices, width), kind: 'component' } : null;
  }

  function propose(weights, rgba, width, height, keepSeed, removePoint) {
    const keep = indexOf(keepSeed, width, height), remove = indexOf(removePoint, width, height);
    if (keep < 0 || keep === remove || !weights || !weights[keep]) return null;
    const component = componentAt(weights, width, height, remove);
    if (!component || !component.indices.includes(keep)) return component;
    if (!rgba || rgba.length !== 4 * weights.length) return null;
    return neck(component.indices, component.bbox, rgba, width, keep, remove);
  }

  const api = { propose, componentAt };
  root.RecolorSubtract = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
