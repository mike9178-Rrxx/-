/* One pixel path for the Worker and the chunked main-thread backend. */
'use strict';
globalThis.runRecolorRange = async function (source, options, isCancelled, timings, workBudgetBytes, onMemory) {
  const started = performance.now();
  let retained = 0, lastPhase, lastPhaseBytes = 0;
  timings.workingAllocatedBytes = 0;
  function observe(sample) {
    if (lastPhase !== sample.phase) {
      lastPhase = sample.phase;
      lastPhaseBytes = 0;
    }
    // Positive changes count instrumented typed-array allocations, including
    // arrays replaced within a phase. Peak counts simultaneously held buffers.
    timings.workingAllocatedBytes += Math.max(0, sample.bytes - lastPhaseBytes);
    lastPhaseBytes = sample.bytes;
    const bytes = retained + sample.bytes;
    timings.workingPhaseBytes[sample.phase] = Math.max(timings.workingPhaseBytes[sample.phase] || 0, bytes);
    timings.workingPeakBytes = Math.max(timings.workingPeakBytes, retained + sample.peakBytes, bytes);
    if (onMemory) onMemory(bytes, sample.phase);
  }
  function checkAllocation(nextLiveBytes) {
    if (nextLiveBytes + retained > workBudgetBytes) {
      const error = new Error('选区工作缓冲区超过当前内存预算');
      error.code = 'RANGE_MEMORY_BUDGET';
      throw error;
    }
  }
  const deferWideMaps = !!ColorRangeRecolor.packRangeMaps && (options.scope === 'global' || options.scope === 'region');
  const runOptions = Object.assign({}, options, { isCancelled, deferWideMaps, onWorkingMemory: observe,
    onBeforeWorkingAllocation: checkAllocation });
  try {
    const result = await ColorRangeRecolor.buildConnectedSelectionAsync(source.data, source.W, source.H, runOptions);
    if (!result || isCancelled()) return null;
    // Some result fields alias the same buffer (e.g. paintWeights and weights).
    if (ColorRangeRecolor.rangeMapBytes) retained = ColorRangeRecolor.rangeMapBytes(result);
    else {
      const buffers = new Set();
      for (const value of Object.values(result)) if (ArrayBuffer.isView(value)) buffers.add(value.buffer);
      for (const buffer of buffers) retained += buffer.byteLength;
    }
    timings.resultBytes = retained;
    timings.workingPeakBytes = Math.max(timings.workingPeakBytes, retained);
    if (result.count && ColorRangeRecolor.buildPaintReferencesAsync) {
      const restricted = options.scope === 'region' || options.scope !== 'global' && options.restrict;
      const field = key => ColorRangeRecolor.peekRangeMap ? ColorRangeRecolor.peekRangeMap(result, key) : result[key];
      result.paintReferences = await ColorRangeRecolor.buildPaintReferencesAsync(source.data, source.W, source.H,
        field('weights'), { referenceSpace: 'photo', faceIds: field('faceIds'), completeOwnership: true,
          regionMask: restricted ? options.regionMask : null, deferWideMaps,
          weightsBBox: result.diagnostics?.bbox, exclusionMask: options.exclusionMask,
          isCancelled, onWorkingMemory: observe, onBeforeWorkingAllocation: checkAllocation });
      if (isCancelled()) return null;
      timings.resultBytes = ColorRangeRecolor.rangeMapBytes ? ColorRangeRecolor.rangeMapBytes(result) :
        retained + (result.paintReferences?.byteLength || 0);
      timings.workingPeakBytes = Math.max(timings.workingPeakBytes, timings.resultBytes);
    }
    return result;
  } finally { timings.computeMs = performance.now() - started; }
};
