/* Sparse hand-painted pixels for a saved scheme. */
(function (global) {
  'use strict';

  const size = 32, area = size * size, alphaUnit = 0x100000000;
  const recordSize = 9;

  class Layer {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      this.columns = Math.ceil(width / size);
      this.tiles = new Map();
      this.count = 0;
    }

    pixel(p) {
      const x = p % this.width, y = Math.floor(p / this.width);
      const tile = this.tiles.get((y >> 5) * this.columns + (x >> 5));
      const index = (y & 31) * size + (x & 31);
      return tile ? tile.base[index] + tile.alpha[index] * alphaUnit : 0;
    }

    write(p, base, alpha) {
      const x = p % this.width, y = Math.floor(p / this.width);
      const id = (y >> 5) * this.columns + (x >> 5);
      let tile = this.tiles.get(id);
      if (!tile) {
        if (!alpha) return;
        tile = { x: x - (x & 31), y: y - (y & 31), count: 0,
          base: new Uint32Array(area), alpha: new Uint8Array(area) };
        this.tiles.set(id, tile);
      }
      const index = (y & 31) * size + (x & 31);
      const delta = Number(!!alpha) - Number(!!tile.alpha[index]);
      tile.count += delta;
      this.count += delta;
      tile.base[index] = alpha ? base : 0;
      tile.alpha[index] = alpha;
      if (!tile.count) this.tiles.delete(id);
    }

    storageBytes() {
      return this.tiles.size * (area * 5 + 96);
    }

    toBytes() {
      const bytes = new Uint8Array(this.count * recordSize);
      const view = new DataView(bytes.buffer);
      let offset = 0;
      for (const id of Array.from(this.tiles.keys()).sort((a, b) => a - b)) {
        const { x, y, alpha, base } = this.tiles.get(id);
        for (let i = 0; i < area; i++) {
          if (!alpha[i]) continue;
          const p = (y + (i >> 5)) * this.width + x + (i & 31);
          view.setUint32(offset, p, true);
          view.setUint32(offset + 4, base[i], true);
          bytes[offset + 8] = alpha[i];
          offset += recordSize;
        }
      }
      return bytes;
    }

    static visitBytes(width, height, bytes, visit) {
      if (!(bytes instanceof Uint8Array) || bytes.length % recordSize || bytes.length > width * height * recordSize)
        throw new Error('方案专属细节记录无效');
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const columns = Math.ceil(width / size);
      let previous = -1;
      for (let i = 0; i < bytes.length; i += recordSize) {
        const p = view.getUint32(i, true), base = view.getUint32(i + 4, true), alpha = bytes[i + 8];
        const x = p % width, y = Math.floor(p / width);
        const ordinal = ((y >> 5) * columns + (x >> 5)) * area + (y & 31) * size + (x & 31);
        if (p >= width * height || base > 0x01ffffff || !alpha || ordinal <= previous)
          throw new Error('方案专属细节记录无效');
        previous = ordinal;
        if (visit) visit(p, base, alpha);
      }
    }

    static fromBytes(width, height, bytes) {
      const layer = new Layer(width, height);
      Layer.visitBytes(width, height, bytes, (p, base, alpha) => layer.write(p, base, alpha));
      return layer;
    }
  }

  global.VariantDetail = { Layer, size, baseOf: value => value >>> 0, alphaOf: value => Math.floor(value / alphaUnit) };
})(typeof window !== 'undefined' ? window : globalThis);
