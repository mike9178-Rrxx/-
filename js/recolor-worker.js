'use strict';
importScripts('color-range-recolor.js', 'recolor-range-job.js');

let source = null, context = {}, active = null;
self.onmessage = async function (event) {
  const m = event.data;
  if (m.type === 'cancel') {
    if (active && active.id === m.id) active.cancelled = true;
    else self.postMessage({ id: m.id, version: m.version, cancelled: true });
    return;
  }
  if (m.type === 'context') {
    if (m.data) {
      source = { data: m.data, W: m.W, H: m.H, sourceId: m.sourceId };
      context = {};
    }
    Object.assign(context, m.options);
    return;
  }
  if (m.type === 'photo-background') {
    const image = source;
    if (!image || m.sourceId !== image.sourceId) return;
    let peak = 0, lastUpdate = -Infinity;
    try {
      const map = await ColorRangeRecolor.buildPhotoBackgroundAsync(image.data, image.W, image.H, {
        isCancelled: () => source !== image,
        onBeforeWorkingAllocation(bytes) { if (bytes > m.budget) throw Error('背景分析超过当前内存预算'); },
        onWorkingMemory(sample) {
          peak = Math.max(peak, sample.peakBytes || sample.bytes);
          if (performance.now() - lastUpdate < 50) return;
          lastUpdate = performance.now();
          self.postMessage({ type: 'photo-memory', sourceId: m.sourceId, bytes: sample.bytes });
        }
      });
      if (image !== source) return;
      const mapBytes = Object.values(map || {}).reduce((n, v) => n + (ArrayBuffer.isView(v) ? v.byteLength : 0), 0);
      if (2 * mapBytes > m.budget) throw Error('传回背景保护图超过当前内存预算');
      peak = Math.max(peak, 2 * mapBytes);
      context.photoBackground = map;
      self.postMessage({ type: 'photo-background', sourceId: m.sourceId, map, peak });
    } catch (error) {
      self.postMessage({ type: 'photo-background', sourceId: m.sourceId, error: error.message });
    }
    return;
  }
  if (m.type !== 'range') return;
  if (active || !source || source.sourceId !== m.sourceId) {
    self.postMessage({ id: m.id, version: m.version, error: '选区计算上下文已失效' });
    return;
  }
  const task = active = { id: m.id, cancelled: false };
  const timings = { queueMs: Math.max(0, performance.timeOrigin + performance.now() - m.queuedAt),
    workingPhaseBytes: {}, workingPeakBytes: 0 };
  let response, transfers = [];
  let lastMemoryUpdate = -Infinity, lastPhase;
  function memoryUpdate(bytes, phase) {
    const now = performance.now();
    if (phase === lastPhase && now - lastMemoryUpdate < 50) return;
    lastPhase = phase;
    lastMemoryUpdate = now;
    self.postMessage({ type: 'memory', id: m.id, version: m.version, bytes });
  }
  try {
    const result = await runRecolorRange(source, Object.assign({}, context, m.options),
      () => task.cancelled, timings, m.workBudgetBytes, memoryUpdate);
    response = { id: m.id, version: m.version, result: result, timings: timings };
    if (result && ColorRangeRecolor.packRangeMaps) {
      const packed = ColorRangeRecolor.packRangeMaps(result);
      response.result = packed.result;
      transfers = packed.transfers;
    } else if (result) transfers = Array.from(new Set(Object.values(result).filter(ArrayBuffer.isView).map(view => view.buffer)));
  } catch (error) {
    response = { id: m.id, version: m.version, error: error.message, code: error.code, timings: timings };
  } finally {
    active = null;
  }
  // Acknowledge only after selection and reference preparation have unwound.
  self.postMessage(response, transfers);
};
