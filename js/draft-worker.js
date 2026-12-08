'use strict';
importScripts('project-persistence.js', 'palette-variants.js');

// Only fields produced by the project array encoder need conversion. Existing
// encoded variants and named photo parts retain their portable representation.
function encodeDraftArrays(value, historyBlobs) {
  if (!value || typeof value !== 'object' || ArrayBuffer.isView(value)) return;
  if (ArrayBuffer.isView(value.data) && value.type === value.data.constructor.name) {
    if (value.draftBlobId === undefined) {
      value.data = ProjectPersistence.encodeBytes(value.data);
    } else {
      const id = value.draftBlobId;
      historyBlobs[id] ||= ProjectPersistence.encodeDraftBlob(value.data);
      value.data = historyBlobs[id];
      delete value.draftBlobId;
    }
    return;
  }
  for (const child of Object.values(value)) encodeDraftArrays(child, historyBlobs);
}

self.onmessage = async ({ data: snapshot }) => {
  try {
    [snapshot.source.dataURL, snapshot.layers.recolorDataURL] = await Promise.all(
      [snapshot.source.dataURL, snapshot.layers.recolorDataURL].map(ProjectPersistence.draftPngURL));
    if (snapshot.layers.paintCoats) snapshot.layers.paintCoats = ProjectPersistence.encodePaintCoats(snapshot.layers.paintCoats);
    const historyBlobs = [];
    encodeDraftArrays(snapshot.layers, historyBlobs);
    encodeDraftArrays(snapshot.selection, historyBlobs);
    encodeDraftArrays(snapshot.history, historyBlobs);
    encodeDraftArrays(snapshot.settings.redoHistory, historyBlobs);
    let palette;
    if (snapshot.draftPaletteKey) {
      palette = { key: snapshot.draftPaletteKey, active: snapshot.currentVariantId, reuse: true };
      snapshot.currentVariantId = '';
    } else if (snapshot.variants?.length && snapshot.variants.every(v => typeof v?.id === 'string' && v.id.length < 64 * 1024)) {
      // Larger imported identifiers are externalized themselves; their ordinary
      // full-validation path can still save them without a palette lookup.
      palette = { key: Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-') };
    }
    // A new set goes through full count, budget, dimensions and current-id
    // validation. A hit reuses that same validated set in the write transaction.
    const project = ProjectPersistence.create(snapshot);
    await ProjectPersistence.writeIndexedDraft(project, palette);
    self.postMessage({ok: true, historyBlobs, paletteKey: palette?.key});
  } catch (error) {
    self.postMessage({ok: false, error: String(error.message || error), paletteMiss: error.name === 'DraftPaletteMiss'});
  }
};
