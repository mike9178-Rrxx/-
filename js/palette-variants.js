/* 配色方案纯数据层：不访问 DOM，只保存可移植的正式图层和渲染参数。 */
(function (global) {
  'use strict';

  const VERSION = 1;
  const MAX_VARIANTS = 8;
  const DEFAULT_MAX_BYTES = 96 * 1024 * 1024;
  const MAX_DIM = 2000;
  const MAX_COLOR_BYTES = DEFAULT_MAX_BYTES;
  let idCounter = 0;

  function hasOwn(value, key) {
    return Object.prototype.hasOwnProperty.call(value, key);
  }

  function isObject(value) {
    return value !== null && typeof value === 'object';
  }

  function isUint32Array(value) {
    return value instanceof Uint32Array ||
      (Object.prototype.toString.call(value) === '[object Uint32Array]' &&
        value && value.BYTES_PER_ELEMENT === 4);
  }

  function isArrayBufferView(value) {
    return value && value.buffer && typeof value.byteLength === 'number' &&
      typeof value.byteOffset === 'number';
  }

  function bytesOf(view) {
    if (!isArrayBufferView(view)) throw new TypeError('expected an ArrayBuffer view');
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  }

  function encodeBase64(view) {
    const bytes = bytesOf(view);
    if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
    if (global.ProjectPersistence) return global.ProjectPersistence.encodeBytes(bytes);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    if (global && typeof global.btoa === 'function') return global.btoa(binary);
    if (typeof btoa === 'function') return btoa(binary);

    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let result = '';
    for (let i = 0; i < bytes.length; i += 3) {
      const a = bytes[i];
      const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
      const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
      const n = (a << 16) | (b << 8) | c;
      result += alphabet[(n >>> 18) & 63] + alphabet[(n >>> 12) & 63] +
        (i + 1 < bytes.length ? alphabet[(n >>> 6) & 63] : '=') +
        (i + 2 < bytes.length ? alphabet[n & 63] : '=');
    }
    return result;
  }

  function base64ByteLength(text) {
    if (typeof text !== 'string' || !text || text.length % 4 !== 0) {
      throw new Error('variant colors base64 data is invalid');
    }
    if (text.length > Math.ceil(MAX_COLOR_BYTES * 4 / 3) + 4) throw new Error('variant colors exceed the memory limit');
    const padding = text.endsWith('==') ? 2 : (text.endsWith('=') ? 1 : 0);
    if (/[^A-Za-z0-9+/=]/.test(text) || text.indexOf('=') !== (padding ? text.length - padding : -1)) {
      throw new Error('variant colors base64 data is invalid');
    }
    const byteLength = text.length / 4 * 3 - padding;
    if (byteLength > MAX_COLOR_BYTES) throw new Error('variant colors exceed the memory limit');
    return byteLength;
  }

  function encodedColors(value) {
    if (isUint32Array(value)) {
      return { type: 'Uint32Array', data: encodeBase64(value) };
    }
    if (isObject(value) && value.type === 'Uint32Array' && typeof value.data === 'string') {
      if (base64ByteLength(value.data) % Uint32Array.BYTES_PER_ELEMENT) {
        throw new Error('variant colors byte length is invalid');
      }
      const out = { type: 'Uint32Array', data: value.data };
      if (hasOwn(value, 'length')) out.length = value.length;
      return out;
    }
    throw new TypeError('variant colors must be a Uint32Array or encoded Uint32Array');
  }

  function colorLength(encoded) {
    if (isUint32Array(encoded)) return encoded.length;
    if (typeof encoded === 'string') return colorLength({ type: 'Uint32Array', data: encoded });
    const byteLength = base64ByteLength(encoded.data);
    if (byteLength % Uint32Array.BYTES_PER_ELEMENT) {
      throw new Error('variant colors byte length is invalid');
    }
    const length = byteLength / Uint32Array.BYTES_PER_ELEMENT;
    if (encoded.length != null && (!Number.isInteger(encoded.length) || encoded.length !== length)) {
      throw new Error('variant colors length is invalid');
    }
    return length;
  }

  function assertDimension(value, label, allowZero) {
    if (!Number.isInteger(value) || (allowZero ? value < 0 : value < 1) || value > MAX_DIM) {
      throw new Error(label + ' is outside the supported processing size');
    }
  }

  function dimensionsOf(source) {
    const dimensions = source && isObject(source.dimensions) ? source.dimensions : null;
    const width = source && source.width != null ? source.width :
      (source && source.W != null ? source.W : (dimensions && dimensions.width));
    const height = source && source.height != null ? source.height :
      (source && source.H != null ? source.H : (dimensions && dimensions.height));
    return {
      width: width == null ? 0 : width,
      height: height == null ? 0 : height
    };
  }

  function makeId() {
    try {
      if (global && global.crypto && typeof global.crypto.randomUUID === 'function') {
        return global.crypto.randomUUID();
      }
    } catch (error) { /* fall through to a portable ID */ }
    idCounter += 1;
    return 'palette-' + Date.now().toString(36) + '-' + idCounter.toString(36) + '-' +
      Math.random().toString(36).slice(2, 10);
  }

  function cloneValue(value, seen) {
    if (value == null || typeof value !== 'object') return value;
    if (isArrayBufferView(value)) return new value.constructor(value);
    if (typeof ArrayBuffer !== 'undefined' && value instanceof ArrayBuffer) return value.slice(0);
    seen = seen || [];
    for (let i = 0; i < seen.length; i++) if (seen[i][0] === value) return seen[i][1];
    if (Array.isArray(value)) {
      const array = [];
      seen.push([value, array]);
      for (let i = 0; i < value.length; i++) array[i] = cloneValue(value[i], seen);
      return array;
    }
    if (value instanceof Date) return new Date(value.getTime());
    const out = {};
    seen.push([value, out]);
    Object.keys(value).forEach(function (key) { out[key] = cloneValue(value[key], seen); });
    return out;
  }

  function textBytes(text) {
    if (typeof text !== 'string') return 0;
    if (!/[^\x00-\x7f]/.test(text)) return text.length;
    if (typeof TextEncoder === 'function') return new TextEncoder().encode(text).byteLength;
    let bytes = 0;
    for (let i = 0; i < text.length; i++) bytes += text.charCodeAt(i) > 0x7f ? 2 : 1;
    return bytes;
  }

  function payloadBytes(value, seen) {
    if (value == null) return 0;
    if (typeof value === 'string') return textBytes(value);
    if (typeof value === 'number' || typeof value === 'boolean') return 8;
    if (isArrayBufferView(value)) return value.byteLength;
    if (typeof ArrayBuffer !== 'undefined' && value instanceof ArrayBuffer) return value.byteLength;
    if (typeof value !== 'object') return 0;
    seen = seen || [];
    if (seen.indexOf(value) >= 0) return 0;
    seen.push(value);
    let total = 0;
    Object.keys(value).forEach(function (key) { total += textBytes(key) + payloadBytes(value[key], seen); });
    return total;
  }

  function validate(variant, W, H) {
    if (!isObject(variant)) throw new TypeError('variant must be an object');
    if (!Number.isInteger(variant.version) || variant.version < 1 || variant.version > VERSION) {
      throw new Error('unsupported palette variant version');
    }
    if (typeof variant.id !== 'string' || !variant.id.trim()) throw new Error('variant id is required');
    if (typeof variant.name !== 'string' || !variant.name.trim()) throw new Error('variant name must not be empty');
    if (variant.createdAt != null && typeof variant.createdAt !== 'string') throw new Error('variant createdAt is invalid');
    if (variant.updatedAt != null && typeof variant.updatedAt !== 'string') throw new Error('variant updatedAt is invalid');

    const width = variant.width == null ? 0 : variant.width;
    const height = variant.height == null ? 0 : variant.height;
    if (width === 0 && height === 0) {
      // Dimensions can be supplied by validate(variant, W, H) for older captures.
    } else {
      assertDimension(width, 'variant width', false);
      assertDimension(height, 'variant height', false);
    }
    let expectedWidth = W;
    let expectedHeight = H;
    if (expectedWidth != null || expectedHeight != null) {
      assertDimension(expectedWidth, 'processing width', false);
      assertDimension(expectedHeight, 'processing height', false);
      if (width && width !== expectedWidth || height && height !== expectedHeight) {
        throw new Error('variant dimensions do not match the current processing size');
      }
    } else if (width && height) {
      expectedWidth = width;
      expectedHeight = height;
    }

    if (!isUint32Array(variant.colors) && !(typeof variant.colors === 'string') &&
      !(isObject(variant.colors) && variant.colors.type === 'Uint32Array' && typeof variant.colors.data === 'string')) {
      throw new Error('variant colors must be encoded Uint32Array data');
    }
    const colorsLength = colorLength(variant.colors);
    if (expectedWidth && expectedHeight && colorsLength !== expectedWidth * expectedHeight) {
      throw new Error('variant colors length does not match the processing size');
    }
    if (variant.settings != null && !isObject(variant.settings)) throw new Error('variant settings must be an object');
    if (variant.recolorData != null && variant.recolorData !== '') {
      const prefix = 'data:image/png;base64,';
      if (typeof variant.recolorData !== 'string' || !variant.recolorData.startsWith(prefix)) throw new Error('variant recolor data must be a PNG data URL');
      base64ByteLength(variant.recolorData.slice(prefix.length));
    }
    if (variant.sourceProjectId != null && typeof variant.sourceProjectId !== 'string') {
      throw new Error('variant sourceProjectId is invalid');
    }
    return true;
  }

  function create(options) {
    const source = options || {};
    if (typeof source.name !== 'string' || !source.name.trim()) throw new Error('variant name must not be empty');
    const dimensions = dimensionsOf(source);
    if ((dimensions.width === 0) !== (dimensions.height === 0)) throw new Error('variant dimensions must include width and height');
    if (dimensions.width || dimensions.height) {
      assertDimension(dimensions.width, 'variant width', false);
      assertDimension(dimensions.height, 'variant height', false);
    }
    const now = new Date().toISOString();
    const variant = {
      version: VERSION,
      id: typeof source.id === 'string' && source.id.trim() ? source.id : makeId(),
      name: source.name.trim(),
      createdAt: typeof source.createdAt === 'string' ? source.createdAt : now,
      updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : now,
      width: dimensions.width,
      height: dimensions.height,
      sourceProjectId: source.sourceProjectId != null ? String(source.sourceProjectId) :
        (source.projectId != null ? String(source.projectId) : null),
      colors: encodedColors(source.colors),
      recolorData: source.recolorData == null ? null : cloneValue(source.recolorData),
      settings: source.settings == null ? {} : cloneValue(source.settings)
    };
    validate(variant);
    return variant;
  }

  function clone(variant) {
    validate(variant);
    return cloneValue(variant);
  }

  function estimateBytes(variant) {
    validate(variant);
    const colorsBytes = colorLength(variant.colors) * Uint32Array.BYTES_PER_ELEMENT;
    const metadata = {
      version: variant.version,
      id: variant.id,
      name: variant.name,
      createdAt: variant.createdAt,
      updatedAt: variant.updatedAt,
      width: variant.width,
      height: variant.height,
      sourceProjectId: variant.sourceProjectId
    };
    let total = colorsBytes + payloadBytes(variant.recolorData) + payloadBytes(variant.settings) + textBytes(JSON.stringify(metadata));
    // Keep the estimate finite even for hostile or cyclic caller supplied objects.
    if (!Number.isFinite(total) || total < 0) total = Number.MAX_SAFE_INTEGER;
    return total;
  }

  function limit(list, maxBytes) {
    if (!Array.isArray(list)) throw new TypeError('palette variants must be an array');
    const budget = maxBytes == null ? DEFAULT_MAX_BYTES : Number(maxBytes);
    if (!Number.isFinite(budget) || budget < 0) throw new Error('palette variant byte budget is invalid');
    if (list.length > MAX_VARIANTS) throw new Error('palette variants exceed the maximum count of ' + MAX_VARIANTS);
    const ids = Object.create(null);
    let total = 0;
    const result = [];
    for (let i = 0; i < list.length; i++) {
      const variant = list[i];
      validate(variant);
      if (ids[variant.id]) throw new Error('duplicate palette variant id: ' + variant.id);
      ids[variant.id] = true;
      total += estimateBytes(variant);
      if (total > budget) throw new Error('palette variants exceed the byte budget of ' + budget + ' bytes');
      result.push(variant);
    }
    return result;
  }

  global.PaletteVariants = {
    VERSION: VERSION,
    MAX_VARIANTS: MAX_VARIANTS,
    DEFAULT_MAX_BYTES: DEFAULT_MAX_BYTES,
    create: create,
    validate: validate,
    clone: clone,
    estimateBytes: estimateBytes,
    limit: limit
  };
})(typeof window !== 'undefined' ? window : globalThis);
