/* 工程文件数据层：只处理可移植数据，不访问 DOM。 */
(function (global) {
  'use strict';

  const VERSION = 1;
  const FORMAT = 'gundam-paint-project';
  const MAX_DIM = 2000;
  const MAX_DECODE_BYTES = 64 * 1024 * 1024;
  const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

  function bytesOf(view) {
    if (!view || typeof view.byteLength !== 'number' || !view.buffer) {
      throw new TypeError('encodeBytes requires an ArrayBuffer view');
    }
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }

  function encodeBytes(view) {
    const bytes = bytesOf(view);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    if (typeof global.btoa === 'function') return global.btoa(binary);
    if (typeof btoa === 'function') return btoa(binary);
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
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const paddingAt = value.indexOf('=');
    const contentEnd = paddingAt < 0 ? value.length : paddingAt;
    if (paddingAt >= 0 && paddingAt < value.length - 2 && value.slice(paddingAt).replace(/=/g, '') !== '') throw new Error('invalid base64 bytes');
    if (paddingAt >= 0 && value.length - paddingAt > 2) throw new Error('invalid base64 bytes');
    for (let i = 0; i < contentEnd; i++) if (alphabet.indexOf(value[i]) < 0) throw new Error('invalid base64 bytes');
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
    const buffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(buffer).set(bytes);
    return new Type(buffer);
  }

  function canvasToDataURL(canvas) {
    if (!canvas || typeof canvas.toDataURL !== 'function') throw new TypeError('canvas is required');
    return canvas.toDataURL('image/png');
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

  function validate(project) {
    if (!project || typeof project !== 'object') throw new Error('project must be an object');
    if (project.format !== FORMAT) throw new Error('unsupported project format');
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
    return true;
  }

  function create(snapshot) {
    const src = snapshot || {};
    return normalize({
      format: FORMAT,
      version: VERSION,
      savedAt: new Date().toISOString(),
      name: src.name || '',
      source: src.source == null ? null : src.source,
      settings: src.settings || {},
      layers: src.layers || {},
      selection: src.selection || {},
      penPaths: Array.isArray(src.penPaths) ? src.penPaths : [],
      history: Array.isArray(src.history) ? src.history : []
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
      history: []
    }, project || {});
    if (!value.savedAt) value.savedAt = new Date().toISOString();
    if (!value.name) value.name = '未命名工程';
    if (!Array.isArray(value.penPaths)) value.penPaths = [];
    if (!Array.isArray(value.history)) value.history = [];
    if (!value.settings || typeof value.settings !== 'object') value.settings = {};
    if (!value.layers || typeof value.layers !== 'object') value.layers = {};
    if (!value.selection || typeof value.selection !== 'object') value.selection = {};
    validate(value);
    return value;
  }

  global.ProjectPersistence = {
    VERSION: VERSION,
    FORMAT: FORMAT,
    encodeBytes: encodeBytes,
    decodeBytes: decodeBytes,
    canvasToDataURL: canvasToDataURL,
    dataURLToImage: dataURLToImage,
    validate: validate,
    create: create,
    normalize: normalize
  };
})(typeof window !== 'undefined' ? window : globalThis);
