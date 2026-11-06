/* 后台分区：与主线程共用 Vision 算法，保证结果一致。 */
'use strict';
importScripts('vision.js');
self.onmessage = function (event) {
  const { id, input } = event.data;
  try {
    let mask = input.mask;
    const bgMask = input.protectBg
      ? Vision.backgroundMask(mask, input.rgb, input.W, input.H, input.manualOnly ? 999 : 4) : null;
    if (bgMask) {
      mask = new Uint8Array(mask);
      for (let p = 0; p < mask.length; p++) if (bgMask[p]) mask[p] = 1;
    }
    const seg = Vision.segment(mask, input.rgb, input.W, input.H, input.minArea, input.colorTol);
    const transfer = [seg.labels.buffer, seg.pixels.buffer, seg.starts.buffer];
    if (bgMask) transfer.push(bgMask.buffer);
    self.postMessage({ id: id, result: { bgMask: bgMask, seg: seg } }, transfer);
  } catch (error) {
    self.postMessage({ id: id, error: error.message || String(error) });
  }
};
