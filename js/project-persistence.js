/* 工程文件数据层：只处理可移植数据，不访问 DOM。 */
(function (global) {
  'use strict';

  const VERSION = 1;
  const FORMAT = 'gundam-paint-project';
  const MAX_DIM = 2000;
  const MAX_DECODE_BYTES = 64 * 1024 * 1024;
  let projectIdCounter = 0;
  const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

  function bytesOf(view) {
    if (!view || typeof view.byteLength !== 'number' || !view.buffer) {
      throw new TypeError('encodeBytes requires an ArrayBuffer view');
    }
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }

  function encodeBytes(view) {
    const bytes = bytesOf(view);
    if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
    if (typeof btoa === 'function' || typeof global.btoa === 'function') {
      const encode = typeof global.btoa === 'function' ? global.btoa.bind(global) : btoa;
      const chunks = [];
      // Multiples of three leave padding only in the final chunk.
      for (let i = 0; i < bytes.length; i += 24576) {
        chunks.push(encode(String.fromCharCode(...bytes.subarray(i, i + 24576))));
      }
      return chunks.join('');
    }
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
      const a = bytes[i];
      const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
      const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
      const n = (a << 16) | (b << 8) | c;
      out += alphabet[(n >>> 18) & 63] + alphabet[(n >>> 12) & 63] +
        (i + 1 < bytes.length ? alphabet[(n >>> 6) & 63] : '=') +
        (i + 2 < bytes.length ? alphabet[n & 63] : '=');
    }
    return out;
  }

  function decodeBase64(text) {
    const value = String(text == null ? '' : text).trim();
    if (!value || value.length % 4 !== 0) {
      throw new Error('invalid base64 bytes');
    }
    if (value.length > Math.ceil(MAX_DECODE_BYTES * 4 / 3) + 4) throw new Error('base64 payload exceeds memory limit');
    const padding = value.endsWith('==') ? 2 : (value.endsWith('=') ? 1 : 0);
    if (/[^A-Za-z0-9+/=]/.test(value) || value.indexOf('=') !== (padding ? value.length - padding : -1)) {
      throw new Error('invalid base64 bytes');
    }
    if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(value);
    if (typeof global.atob === 'function') {
      const binary = global.atob(value);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return bytes;
    }
    if (typeof atob === 'function') {
      const binary = atob(value);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return bytes;
    }
    const table = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const out = [];
    for (let i = 0; i < value.length; i += 4) {
      const a = table.indexOf(value[i]);
      const b = table.indexOf(value[i + 1]);
      const c = value[i + 2] === '=' ? 0 : table.indexOf(value[i + 2]);
      const d = value[i + 3] === '=' ? 0 : table.indexOf(value[i + 3]);
      if (a < 0 || b < 0 || c < 0 || d < 0) throw new Error('invalid base64 bytes');
      const n = (a << 18) | (b << 12) | (c << 6) | d;
      out.push((n >>> 16) & 255);
      if (value[i + 2] !== '=') out.push((n >>> 8) & 255);
      if (value[i + 3] !== '=') out.push(n & 255);
    }
    return new Uint8Array(out);
  }

  function decodeBytes(text, Type) {
    if (typeof Type !== 'function' || !Type.BYTES_PER_ELEMENT) throw new TypeError('decodeBytes requires a TypedArray constructor');
    const bytes = decodeBase64(text);
    if (bytes.byteLength > MAX_DECODE_BYTES) throw new Error('decoded bytes exceed memory limit');
    if (bytes.byteLength % Type.BYTES_PER_ELEMENT) throw new Error('base64 byte length does not match typed array');
    // Each decoding path returns a fresh Uint8Array spanning its entire buffer.
    return new Type(bytes.buffer, bytes.byteOffset, bytes.byteLength / Type.BYTES_PER_ELEMENT);
  }

  function canvasToDataURL(canvas) {
    if (!canvas || typeof canvas.toDataURL !== 'function') throw new TypeError('canvas is required');
    return canvas.toDataURL('image/png');
  }

  // Send native PNG blobs to the draft worker. Portable files and older
  // recovery readers still receive their original data URL representation.
  function draftPngURL(value) {
    if (!(value instanceof Blob)) return value;
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error);
      reader.onload = () => resolve(reader.result);
      reader.readAsDataURL(value);
    });
  }

  function dataURLToImage(dataURL) {
    if (typeof dataURL !== 'string' || !/^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(dataURL)) {
      return Promise.reject(new Error('invalid image data URL'));
    }
    if (typeof Image !== 'function') return Promise.reject(new Error('Image is unavailable'));
    return new Promise(function (resolve, reject) {
      const image = new Image();
      image.onload = function () { resolve(image); };
      image.onerror = function () { reject(new Error('image data URL could not be decoded')); };
      image.src = dataURL;
    });
  }

  function assertSize(value, label, allowZero) {
    if (!Number.isInteger(value) || (allowZero ? value < 0 : value < 1) || value > MAX_DIM) {
      throw new Error(label + ' is outside the supported processing size');
    }
  }

  function makeProjectId() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') return global.crypto.randomUUID();
    projectIdCounter += 1;
    return 'project-' + Date.now().toString(36) + '-' + projectIdCounter.toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function validate(project) {
    if (!project || typeof project !== 'object') throw new Error('project must be an object');
    if (project.format !== FORMAT) throw new Error('unsupported project format');
    if (project.id != null && (typeof project.id !== 'string' || !project.id.trim())) throw new Error('project id is invalid');
    if (!Number.isInteger(project.version) || project.version < 1 || project.version > VERSION) throw new Error('unsupported project version');
    if (!hasOwn(project, 'source')) throw new Error('project source is required');
    if (project.source != null) {
      if (typeof project.source !== 'object') throw new Error('project source must be an object');
      if (typeof project.source.dataURL !== 'string' || !project.source.dataURL) throw new Error('project source data is required');
      assertSize(project.source.width, 'source width', false);
      assertSize(project.source.height, 'source height', false);
      if (project.source.originalWidth != null && (!Number.isInteger(project.source.originalWidth) || project.source.originalWidth < 1)) throw new Error('source original width is invalid');
      if (project.source.originalHeight != null && (!Number.isInteger(project.source.originalHeight) || project.source.originalHeight < 1)) throw new Error('source original height is invalid');
    }
    if (project.name != null && typeof project.name !== 'string') throw new Error('project name is invalid');
    for (const key of ['settings', 'layers', 'selection']) {
      if (project[key] != null && typeof project[key] !== 'object') throw new Error('project ' + key + ' is invalid');
    }
    if (!Array.isArray(project.penPaths)) throw new Error('project penPaths is invalid');
    if (!Array.isArray(project.history)) throw new Error('project history is invalid');
    if (project.variants != null && !Array.isArray(project.variants)) throw new Error('project variants is invalid');
    const variants = project.variants || [];
    if (variants.length) {
      if (!global.PaletteVariants) throw new Error('palette variant validation is unavailable');
      if (!project.source) throw new Error('project variants require a source image');
      global.PaletteVariants.limit(variants);
      variants.forEach(function (variant) {
        global.PaletteVariants.validate(variant, project.source.width, project.source.height);
      });
    }
    const currentVariantId = project.currentVariantId == null ? '' : project.currentVariantId;
    if (typeof currentVariantId !== 'string' || (currentVariantId && !variants.some(function (variant) { return variant.id === currentVariantId; }))) {
      throw new Error('project currentVariantId is invalid');
    }
    return true;
  }

  function create(snapshot) {
    const src = snapshot || {};
    return normalize({
      format: FORMAT,
      version: VERSION,
      id: src.id == null ? makeProjectId() : src.id,
      savedAt: new Date().toISOString(),
      name: src.name || '',
      source: src.source == null ? null : src.source,
      settings: src.settings || {},
      layers: src.layers || {},
      selection: src.selection || {},
      penPaths: Array.isArray(src.penPaths) ? src.penPaths : [],
      history: Array.isArray(src.history) ? src.history : [],
      variants: src.variants == null ? [] : src.variants,
      currentVariantId: src.currentVariantId == null ? '' : src.currentVariantId
    });
  }

  function normalize(project) {
    const value = Object.assign({
      format: FORMAT,
      version: VERSION,
      savedAt: new Date().toISOString(),
      name: '',
      source: null,
      settings: {},
      layers: {},
      selection: {},
      penPaths: [],
      history: [],
      variants: [],
      currentVariantId: ''
    }, project || {});
    if (value.id == null) value.id = makeProjectId();
    if (!value.savedAt) value.savedAt = new Date().toISOString();
    if (!value.name) value.name = '未命名工程';
    if (!Array.isArray(value.penPaths)) value.penPaths = [];
    if (!Array.isArray(value.history)) value.history = [];
    if (!value.settings || typeof value.settings !== 'object') value.settings = {};
    if (!value.layers || typeof value.layers !== 'object') value.layers = {};
    if (!value.selection || typeof value.selection !== 'object') value.selection = {};
    if (value.variants == null) value.variants = [];
    if (value.currentVariantId == null) value.currentVariantId = '';
    validate(value);
    return value;
  }


  const PROJECT_AUTOSAVE_DB = 'gundam-paint-lab';
  const PROJECT_AUTOSAVE_STORE = 'drafts';
  const PROJECT_AUTOSAVE_KEY = 'latest';

  // Store continuous spans of equal coverage together. A full panel usually needs
  // one span per scanline. Packed starts fit the image limit of 2000 × 2000.
  function coatChangeList() {
    let spans = new Uint32Array(192), length = 0;
    return {
      add(p, weight, old) {
        if (length && spans[length - 2] === p && (spans[length - 3] & 255) === weight && spans[length - 1] === old) {
          spans[length - 2]++;
          return;
        }
        if (length === spans.length) {
          const grown = new Uint32Array(spans.length * 2);
          grown.set(spans); spans = grown;
        }
        spans[length++] = p * 256 + weight;
        spans[length++] = p + 1;
        spans[length++] = old;
      },
      get length() { return length; },
      finish() { return length ? spans.slice(0, length) : null; }
    };
  }

  function encodePaintCoats(coats) {
    if (!coats) return null;
    const spans = coatChangeList();
    for (let p = 0; p < coats.length; p++) {
      if (!coats[p]) continue;
      spans.add(p, 0, coats[p]);
      if (spans.length >= coats.length) return { pixels: { type: 'Uint32Array', data: encodeBytes(coats) } };
    }
    return spans.length ? { spans: { type: 'Uint32Array', data: encodeBytes(spans.finish()) } } : null;
  }

  function openAutosaveDatabase(mode) {
    if (!global.indexedDB) return Promise.reject(new Error('IndexedDB unavailable'));
    return new Promise(function (resolve, reject) {
      let request;
      try { request = global.indexedDB.open(PROJECT_AUTOSAVE_DB, 1); }
      catch (error) { reject(error); return; }
      request.onupgradeneeded = function () {
        if (!request.result.objectStoreNames.contains(PROJECT_AUTOSAVE_STORE)) request.result.createObjectStore(PROJECT_AUTOSAVE_STORE);
      };
      request.onerror = function () { reject(request.error || new Error('IndexedDB open failed')); };
      request.onsuccess = function () {
        const db = request.result;
        const tx = db.transaction(PROJECT_AUTOSAVE_STORE, mode || 'readonly');
        resolve({ db: db, store: tx.objectStore(PROJECT_AUTOSAVE_STORE), tx: tx });
      };
    });
  }

  // Chromium bounds the inline structured-clone message. Blob contents live outside
  // that message but still commit with the owning record in one IndexedDB transaction.
  function indexedDraftRecord(project, forceBlobs) {
    let chars = 0, hasBlob = false;
    function scan(object) {
      for (const value of Object.values(object)) {
        if (typeof value === 'string') {
          chars += value.length;
        } else if (value instanceof Blob) {
          hasBlob = true;
          chars += value.size;
        }
        else if (value && typeof value === 'object') scan(value);
      }
    }
    if (!forceBlobs) scan(project);
    if (!forceBlobs && chars < 60 * 1024 * 1024) {
      return hasBlob ? {id: project.id, savedAt: project.savedAt, textBlobProject: project} : project;
    }
    function externalize(object) {
      const copy = Array.isArray(object) ? [] : {};
      for (const [key, value] of Object.entries(object)) {
        if (typeof value === 'string' && value.length >= 64 * 1024) {
          // Store the literal JSON string to preserve all supported project text.
          copy[key] = new Blob([JSON.stringify(value)]);
        } else copy[key] = value && typeof value === 'object' && !(value instanceof Blob) ? externalize(value) : value;
      }
      return copy;
    }
    return {id: project.id, savedAt: project.savedAt, textBlobProject: externalize(project)};
  }

  async function unpackIndexedDraft(record) {
    if (!record?.textBlobProject) return record;
    async function restore(object) {
      for (const [key, value] of Object.entries(object)) {
        if (value instanceof Blob) object[key] = JSON.parse(await value.text());
        else if (value && typeof value === 'object') await restore(value);
      }
    }
    await restore(record.textBlobProject);
    return record.textBlobProject;
  }

  function writeIndexedDraft(project, palette) {
    const record = indexedDraftRecord(project, !!palette);
    if (palette && !palette.reuse) record.paletteKey = palette.key;
    return openAutosaveDatabase('readwrite').then(function (ctx) {
      return new Promise(function (resolve, reject) {
        const put = () => ctx.store.put(record, PROJECT_AUTOSAVE_KEY);
        ctx.tx.oncomplete = function () { ctx.db.close(); resolve(); };
        ctx.tx.onabort = function () { ctx.db.close(); reject(ctx.tx.error || new Error('IndexedDB write transaction aborted')); };
        ctx.tx.onerror = function () { ctx.db.close(); reject(ctx.tx.error || new Error('IndexedDB write transaction failed')); };
        if (!palette?.reuse) { put(); return; }
        // Read and replace the sole recovery record in the same transaction.
        // A discarded draft or a different window can invalidate the key.
        const request = ctx.store.get(PROJECT_AUTOSAVE_KEY);
        request.onsuccess = () => {
          const previous = request.result, old = previous?.textBlobProject;
          if (previous?.paletteKey !== palette.key || previous.id !== project.id ||
              old?.source?.width !== project.source.width || old?.source?.height !== project.source.height ||
              !Array.isArray(old?.variants) || (palette.active && !old.variants.some(v => v.id === palette.active))) {
            const error = new Error('已保存的方案集已变更');
            error.name = 'DraftPaletteMiss';
            reject(error); ctx.tx.abort(); return;
          }
          record.paletteKey = palette.key;
          record.textBlobProject.variants = old.variants;
          record.textBlobProject.currentVariantId = palette.active;
          try { put(); } catch (error) { reject(error); ctx.tx.abort(); }
        };
      });
    });
  }

  global.ProjectPersistence = {
    openAutosaveDatabase,
    // The draft reader expects a JSON string. Base64 contains no quotation marks.
    encodeDraftBlob: view => new Blob(['"', encodeBytes(view), '"']),
    unpackIndexedDraft,
    writeIndexedDraft,
    coatChangeList,
    encodePaintCoats,
    VERSION: VERSION,
    FORMAT: FORMAT,
    encodeBytes: encodeBytes,
    decodeBytes: decodeBytes,
    canvasToDataURL: canvasToDataURL,
    draftPngURL,
    dataURLToImage: dataURLToImage,
    validate: validate,
    create: create,
    normalize: normalize
  };
})(typeof window !== 'undefined' ? window : globalThis);
