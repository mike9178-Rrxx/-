/* ============================================================
 * color-range-recolor.js — ColorRangeRecolor
 * 选择性改色（Selective Recolor）的底层模块。
 *
 * 核心子逻辑：
 *   Color Range Selection — 从取色点出发，按原始参考色和相邻像素色差生成连通蒙版；
 *   开启 Restrict To Region（Localized Color Clusters）时，只接受预选区域内的像素。
 *
 * 换色算法：
 *   Selective Color Transfer — 默认保持原图亮度。喷漆模式把取样亮度映射到
 *   替换色亮度，并保留阴影和高光的顺序。
 *
 * 该文件不依赖 DOM，可单独在 Node 中测试。
 * ============================================================ */
(function (global) {
  'use strict';

  const VERSION = '1.0.0';
  const cardinalDirections = [[1, 0], [-1, 0], [0, 1], [0, -1]];

  const clamp = function (v, a, b) { return v < a ? a : (v > b ? b : v); };

  const MAX_TOLERANCE = 500;
  function toleranceFraction(value, fallback) {
    const t = clamp(value == null || !Number.isFinite(+value) ? fallback : +value, 0, MAX_TOLERANCE) / 100;
    if (t <= 1) return t;
    const u = (t - 1) / 4;
    return 1 + 4 * u * (1.3 - .3 * u);
  }

  function hueToleranceRange(t) {
    return t <= 1 ? .018 + .18 * t : .198 + .302 * ((t - 1) / 4);
  }

  function extendedToneLimit(light, coverage) {
    return light <= 1 ? 8 + 99 * light + 14 * coverage :
      107 + 14 * coverage + (148 - 14 * coverage) * Math.pow((light - 1) / 4, 1.4);
  }

  // Color Range Selection 的连通域清理缓冲区（按图像尺寸复用）
  let ccSeen = null;
  let ccQueue = null;
  let coverIntegral = null;

  function toRgb(color) {
    if (color == null) return { r: 0, g: 0, b: 0 };
    if (typeof color === 'number') {
      return {
        r: (color >>> 16) & 255,
        g: (color >>> 8) & 255,
        b: color & 255
      };
    }
    if (typeof color === 'string') {
      let h = color.trim().replace(/^#/, '');
      if (/^[0-9a-f]{3}$/i.test(h)) h = h.split('').map(function (c) { return c + c; }).join('');
      if (!/^[0-9a-f]{6}$/i.test(h)) return { r: 0, g: 0, b: 0 };
      const n = parseInt(h, 16);
      return { r: (n >>> 16) & 255, g: (n >>> 8) & 255, b: n & 255 };
    }
    return {
      r: clamp(color.r | 0, 0, 255),
      g: clamp(color.g | 0, 0, 255),
      b: clamp(color.b | 0, 0, 255)
    };
  }

  function packRGB(r, g, b) {
    return (((r & 255) << 16) | ((g & 255) << 8) | (b & 255)) >>> 0;
  }

  /* ---------------- HSL ----------------
   * 统一使用 H ∈ [0,1)、S ∈ [0,1]、L ∈ [0,1]。
   * Selective Color Transfer 只迁移 H/S，再用亮度锁定解出输出 L。
   */
  function rgbToHsl(r, g, b, out) {
    out = out || { h: 0, s: 0, l: 0 };
    r /= 255; g /= 255; b /= 255;
    const max = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const min = r < g ? (r < b ? r : b) : (g < b ? g : b);
    const l = (max + min) / 2;
    let h = 0;
    let s = 0;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h /= 6;
    }
    out.h = h;
    out.s = s;
    out.l = l;
    return out;
  }

  function hueChannel(p, q, t) {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  }

  function hslToRgb(h, s, l) {
    h = h - Math.floor(h);
    s = clamp(s, 0, 1);
    l = clamp(l, 0, 1);
    if (s <= 0.0001) {
      const v = Math.round(l * 255);
      return packRGB(v, v, v);
    }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    return packRGB(
      Math.round(hueChannel(p, q, h + 1 / 3) * 255),
      Math.round(hueChannel(p, q, h) * 255),
      Math.round(hueChannel(p, q, h - 1 / 3) * 255)
    );
  }

  /* ---------------- Color Range Selection ----------------
   * 颜色距离用 HSL 的 Hue / Saturation 为主、Lightness 为辅：
   *   - 色相与饱和度权重高，负责区分“蓝装甲 / 红装甲”；
   *   - 亮度只作为低权重参考，使同一块零件的亮部、暗部、高光仍被收进同一范围；
   *   - 低饱和目标（白 / 灰 / 黑）自动降低色相项的影响，改由饱和度与亮度判断。
   *   - 高光会比中间调更淡：只对“更亮且饱和度下降”的像素放宽饱和度阈值，
   *     避免把黑色结构、灰色背景一起选进来。
   * 这样 Tolerance 调大时颜色范围会沿明暗梯度扩展，而不是只抓某一个色阶。
   *
   * Restrict To Region 为 true 时，regionMask[p] 为 0 的像素直接跳过，
   * 对应 Localized Color Clusters 的“只在用户框选范围内做颜色筛选”。
   *
   * Coverage 控制覆盖力度：只向已有颜色范围附近做局部生长、补小洞和邻域密度补色，
   * 不全局放宽容差，避免把背景里的同名色噪点一起选进来。
   *
   * 返回 weights（Uint8Array，0–255 的边缘羽化权重）与 count。
   */
  function buildColorRangeMask(imageData, W, H, opts) {
    opts = opts || {};
    if (opts.seeds || opts.scope === 'region' || opts.scope === 'global') {
      const job = connectedSelection(imageData, W, H, opts);
      let step = job.next();
      while (!step.done) step = job.next();
      return step.value;
    }
    const src = imageData && imageData.data ? imageData.data : imageData;
    const target = toRgb(opts.target);
    const tolerance = clamp(opts.tolerance == null ? 40 : +opts.tolerance, 0, MAX_TOLERANCE);
    const coverage = clamp(opts.coverage == null ? 70 : +opts.coverage, 0, 100);
    const restrict = !!opts.restrict;
    const regionMask = opts.regionMask || null;

    if (!src || !W || !H) {
      return { weights: null, count: 0, tolerance: tolerance, target: target, reason: 'no-image' };
    }
    if (restrict && !regionMask) {
      return { weights: null, count: 0, tolerance: tolerance, target: target, reason: 'no-region' };
    }

    const targetHsl = rgbToHsl(target.r, target.g, target.b, { h: 0, s: 0, l: 0 });
    const targetH = targetHsl.h;
    const targetS = targetHsl.s;
    const targetL = targetHsl.l;

    // Tolerance 0 时仍然接受轻微噪点；100 时接近全图。
    const hueTol = hueToleranceRange(toleranceFraction(opts.hueTolerance, tolerance));
    const satTol = 0.03 + 0.56 * toleranceFraction(opts.satTolerance, tolerance);
    const desatTol = satTol * 2.2;       // 高光会让颜色变淡，允许更大的降饱和
    // 覆盖力度通过“局部生长 + 小洞填补”实现，而不是全局放大颜色阈值，
    // 否则背景里的孤立噪点也会被一起收进线框。
    const lightTol = 0.06 + 0.70 * toleranceFraction(opts.lightTolerance, tolerance);
    const lightWeight = 0.3;
    const fullDist = 0.8;                // 以内 100% 选中
    const edgeDist = 1.18;               // 以外完全不选，中间做平滑羽化
    const full2 = fullDist * fullDist;
    const edge2 = edgeDist * edgeDist;

    const N = W * H;
    const weights = new Uint8Array(N);
    const alphaMin = opts.alphaMin == null ? 8 : opts.alphaMin;
    const hsl = { h: 0, s: 0, l: 0 };
    let count = 0;

    function canRecover(p) {
      const k = p * 4;
      rgbToHsl(src[k], src[k + 1], src[k + 2], hsl);
      // Neighborhood density is not evidence that neutral dark structures are armor.
      if (targetS >= 0.12 && hsl.s < targetS * 0.35 && hsl.l < targetL) return false;
      let hd = Math.abs(hsl.h - targetH);
      if (hd > 0.5) hd = 1 - hd;
      if (hsl.s > 0.2 && hd > hueTol) return false;
      const hue = hd / hueTol * (0.25 + 0.75 * Math.min(hsl.s, targetS));
      const sat = (targetS - hsl.s) / (hsl.l >= targetL ? desatTol : satTol);
      const light = (hsl.l - targetL) / lightTol;
      return hue * hue + sat * sat + lightWeight * light * light <= edge2 * 1.25;
    }

    for (let p = 0, k = 0; p < N; p++, k += 4) {
      if (src[k + 3] < alphaMin) continue;
      if (restrict && !regionMask[p]) continue;

      rgbToHsl(src[k], src[k + 1], src[k + 2], hsl);

      let hueDiff = Math.abs(hsl.h - targetH);
      if (hueDiff > 0.5) hueDiff = 1 - hueDiff;
      // 任意一方接近灰色时，色相没有意义，自动降低这项的权重
      const hueWeight = 0.25 + 0.75 * Math.min(hsl.s, targetS);
      const hueTerm = (hueDiff / hueTol) * hueWeight;
      const satTerm = (targetS > hsl.s
        ? (targetS - hsl.s) / (hsl.l >= targetL ? desatTol : satTol)
        : (hsl.s - targetS) / satTol);
      const lightTerm = Math.abs(hsl.l - targetL) / lightTol;
      const dist2 = hueTerm * hueTerm + satTerm * satTerm + lightWeight * lightTerm * lightTerm;
      if (dist2 >= edge2) continue;

      let w;
      if (dist2 <= full2) {
        w = 1;
      } else {
        const d = Math.sqrt(dist2);
        const u = (edgeDist - d) / (edgeDist - fullDist);
        w = u * u * (3 - 2 * u);
      }
      const wi = Math.round(w * 255);
      if (!wi) continue;
      weights[p] = wi;
      count++;
    }

    /* 清理孤立的颜色噪点：只保留足够大的连通域。
     * 这一步只影响“颜色范围”，不改变 Selective Color Transfer 的亮度规则。
     * 默认与界面均不按面积清理；调用者仍可显式传入 minComponent。
     */
    const minComponent = opts.minComponent == null ? 0 : opts.minComponent;
    if (minComponent > 1) {
      if (!ccSeen || ccSeen.length !== N) {
        ccSeen = new Uint8Array(N);
        ccQueue = new Int32Array(N);
      }
      const seen = ccSeen;
      const queue = ccQueue;
      seen.fill(0);
      for (let p = 0; p < N; p++) {
        if (!weights[p] || seen[p]) continue;
        let head = 0;
        let tail = 0;
        queue[tail++] = p;
        seen[p] = 1;
        while (head < tail) {
          const v = queue[head++];
          const x = v % W;
          const y = (v / W) | 0;
          if (x > 0) {
            const q = v - 1;
            if (weights[q] && !seen[q]) { seen[q] = 1; queue[tail++] = q; }
          }
          if (x < W - 1) {
            const q = v + 1;
            if (weights[q] && !seen[q]) { seen[q] = 1; queue[tail++] = q; }
          }
          if (y > 0) {
            const q = v - W;
            if (weights[q] && !seen[q]) { seen[q] = 1; queue[tail++] = q; }
          }
          if (y < H - 1) {
            const q = v + W;
            if (weights[q] && !seen[q]) { seen[q] = 1; queue[tail++] = q; }
          }
        }
        if (tail < minComponent) {
          for (let i = 0; i < tail; i++) {
            const q = queue[i];
            if (weights[q]) {
              weights[q] = 0;
              count--;
            }
          }
        }
      }
    }

    /* 覆盖力度：先填补被选中区域包围的小洞，再沿颜色边界做有颜色约束的局部生长。
     * 只从已有颜色范围向邻域扩展，不会把背景里远处的同色噪点带进来。
     */
    if (coverage > 0) {
      if (!ccSeen || ccSeen.length !== N) {
        ccSeen = new Uint8Array(N);
        ccQueue = new Int32Array(N);
      }

      const maxHole = Math.round(coverage * 4);
      if (maxHole >= 8) {
        const seen = ccSeen;
        const queue = ccQueue;
        seen.fill(0);
        const fillWeight = Math.min(230, 170 + Math.round(coverage * 0.6));
        for (let p = 0; p < N; p++) {
          if (weights[p] || seen[p]) continue;
          let head = 0;
          let tail = 0;
          let touchBorder = false;
          let hasTransparent = false;
          let hasOutsideRegion = false;
          queue[tail++] = p;
          seen[p] = 1;
          while (head < tail) {
            const v = queue[head++];
            const x = v % W;
            const y = (v / W) | 0;
            if (x === 0 || y === 0 || x === W - 1 || y === H - 1) touchBorder = true;
            if (src[v * 4 + 3] < alphaMin) hasTransparent = true;
            if (restrict && !regionMask[v]) hasOutsideRegion = true;
            if (x > 0) {
              const q = v - 1;
              if (!weights[q] && !seen[q]) { seen[q] = 1; queue[tail++] = q; }
            }
            if (x < W - 1) {
              const q = v + 1;
              if (!weights[q] && !seen[q]) { seen[q] = 1; queue[tail++] = q; }
            }
            if (y > 0) {
              const q = v - W;
              if (!weights[q] && !seen[q]) { seen[q] = 1; queue[tail++] = q; }
            }
            if (y < H - 1) {
              const q = v + W;
              if (!weights[q] && !seen[q]) { seen[q] = 1; queue[tail++] = q; }
            }
          }
          if (!touchBorder && !hasTransparent && !hasOutsideRegion && tail <= maxHole) {
            // A majority cannot authorize a decal or panel line: check every pixel.
            for (let i = 0; i < tail; i++) {
              const p = queue[i];
              if (!canRecover(p)) continue;
              weights[p] = fillWeight;
              count++;
            }
          }
        }
      }

      const passes = coverage <= 0 ? 0 : Math.max(1, Math.round((coverage / 100) * 8));
      if (passes > 0) {
        const growHueTol = hueTol * 1.08;
        const growSatTol = satTol * 1.1;
        const growDesatTol = desatTol * 1.1;
        const growLightTol = lightTol * 1.1;
        const growWeight = Math.min(255, 170 + Math.round(coverage * 0.5));
        for (let pass = 0; pass < passes; pass++) {
          const add = [];
          for (let p = 0; p < N; p++) {
            if (weights[p]) continue;
            if (restrict && !regionMask[p]) continue;
            const k = p * 4;
            if (src[k + 3] < alphaMin) continue;
            const x = p % W;
            const y = (p / W) | 0;
            let adjacent = false;
            if (x > 0 && weights[p - 1]) adjacent = true;
            else if (x < W - 1 && weights[p + 1]) adjacent = true;
            else if (y > 0 && weights[p - W]) adjacent = true;
            else if (y < H - 1 && weights[p + W]) adjacent = true;
            if (!adjacent) continue;

            rgbToHsl(src[k], src[k + 1], src[k + 2], hsl);
            let hueDiff = Math.abs(hsl.h - targetH);
            if (hueDiff > 0.5) hueDiff = 1 - hueDiff;
            const hueWeight = 0.25 + 0.75 * Math.min(hsl.s, targetS);
            const hueTerm = (hueDiff / growHueTol) * hueWeight;
            const satTerm = (targetS > hsl.s
              ? (targetS - hsl.s) / (hsl.l >= targetL ? growDesatTol : growSatTol)
              : (hsl.s - targetS) / growSatTol);
            const lightTerm = Math.abs(hsl.l - targetL) / growLightTol;
            const dist2 = hueTerm * hueTerm + satTerm * satTerm + lightWeight * lightTerm * lightTerm;
            if (dist2 <= edge2 && canRecover(p)) add.push(p);
          }
          if (!add.length) break;
          for (let i = 0; i < add.length; i++) {
            weights[add[i]] = growWeight;
            count++;
          }
        }
      }

      /* 局部密度补色：只补“周围大部分已经是选中色”的像素。
       * 小面积高光/反光会被收进范围；大面积白色贴纸的中心不会被强行涂掉。
       */
      const radius = coverage >= 80 ? 3 : coverage >= 40 ? 2 : 1;
      const densityThreshold = 0.72 - coverage * 0.003;
      const iw = W + 1;
      const iSize = iw * (H + 1);
      if (!coverIntegral || coverIntegral.length !== iSize) coverIntegral = new Uint32Array(iSize);
      const I = coverIntegral;
      I.fill(0);
      let bx0 = W, by0 = H, bx1 = -1, by1 = -1;
      for (let y = 0; y < H; y++) {
        const row = y * W;
        const base = (y + 1) * iw;
        const prev = y * iw;
        let rowSum = 0;
        for (let x = 0; x < W; x++) {
          if (weights[row + x]) {
            rowSum++;
            if (x < bx0) bx0 = x;
            if (x > bx1) bx1 = x;
            if (y < by0) by0 = y;
            if (y > by1) by1 = y;
          }
          I[base + x + 1] = I[prev + x + 1] + rowSum;
        }
      }

      if (bx1 >= 0) {
        const xa = Math.max(0, bx0 - radius - 1);
        const xb = Math.min(W - 1, bx1 + radius + 1);
        const ya = Math.max(0, by0 - radius - 1);
        const yb = Math.min(H - 1, by1 + radius + 1);
        const addP = [];
        const addW = [];
        for (let y = ya; y <= yb; y++) {
          const row = y * W;
          const y0 = Math.max(0, y - radius);
          const y1 = Math.min(H, y + radius + 1);
          for (let x = xa; x <= xb; x++) {
            const p = row + x;
            if (weights[p]) continue;
            if (restrict && !regionMask[p]) continue;
            const k = p * 4;
            if (src[k + 3] < alphaMin) continue;
            const x0 = Math.max(0, x - radius);
            const x1 = Math.min(W, x + radius + 1);
            const sum =
              I[y1 * iw + x1] - I[y0 * iw + x1] -
              I[y1 * iw + x0] + I[y0 * iw + x0];
            const area = (x1 - x0) * (y1 - y0);
            const density = sum / area;
            if (density < densityThreshold) continue;
            if (!canRecover(p)) continue;
            const w = Math.min(220, Math.round(((density - densityThreshold) / (1 - densityThreshold)) * 220));
            if (w <= 0) continue;
            addP.push(p);
            addW.push(w);
          }
        }
        for (let i = 0; i < addP.length; i++) {
          weights[addP[i]] = addW[i];
          count++;
        }
      }
    }

    return {
      weights: weights,
      count: count,
      tolerance: tolerance,
      coverage: coverage,
      target: target,
      restricted: restrict
    };
  }

  function luminance(r, g, b) {
    return 0.299 * r + 0.587 * g + 0.114 * b;
  }

  function decodeSrgb(value) {
    const v = value / 255;
    return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
  }

  const linearSrgb = Float64Array.from({ length: 256 }, (_, value) => decodeSrgb(value));

  function encodeSrgb(value) {
    return 255 * (value <= .0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - .055);
  }

  function paintLuminance(r, g, b) {
    return .2126 * linearSrgb[r] + .7152 * linearSrgb[g] + .0722 * linearSrgb[b];
  }

  function neutralLightGain(src, lo, hi, primary) {
    // The dominant pigment channel may already be clipped. Infer reflected
    // white light from the remaining channels, treating clips as bounds.
    const a = (primary + 1) % 3, b = (primary + 2) % 3;
    const a0 = linearSrgb[src[lo + a]], a1 = linearSrgb[src[hi + a]];
    const b0 = linearSrgb[src[lo + b]], b1 = linearSrgb[src[hi + b]];
    const da = a1 - a0, db = b1 - b0;
    if (Math.max(da, db) < .025 || da < -.01 || db < -.01) return false;
    if (a1 > .95 || b1 > .95) {
      if (a1 > .95 && b1 > .95) return false;
      return a1 > .95 ? a0 + db >= .90 : b0 + da >= .90;
    }
    const fa = da / (1 - a0), fb = db / (1 - b0);
    return Math.abs(da - db) <= .012 + .4 * Math.max(da, db) ||
      Math.abs(fa - fb) <= .016 + .4 * Math.max(fa, fb);
  }

  // Bounded, source-only recovery. core is never changed and never replaced by a grown ring.
  // Count live typed-array backing stores owned by one algorithm call. Inputs and
  // JS heap objects are outside this metric. Queues and tiles report actual capacity.
  function workingStorage(options, phase) {
    const report = options && options.onWorkingMemory;
    const beforeAllocation = options && options.onBeforeWorkingAllocation;
    let bytes = 0, peakBytes = 0;
    function add(delta) {
      if (!report && !beforeAllocation) return;
      bytes += delta;
      peakBytes = Math.max(peakBytes, bytes);
      if (report) report({ phase, bytes, peakBytes });
    }
    return {
      array(Type, length) {
        if (beforeAllocation) {
          const count = typeof length === 'number' ? length : length.length;
          beforeAllocation(bytes + count * Type.BYTES_PER_ELEMENT);
        }
        const data = new Type(length);
        add(data.byteLength);
        return data;
      },
      release(bytes) { add(-bytes); }
    };
  }

  // Tiles cover 256x256 image pixels. Edge tiles allocate only in-image cells.
  class PixelTiles {
    constructor(Type, W, H, storage) {
      this.Type = Type;
      this.length = W * H;
      this.W = W;
      this.H = H;
      this.columns = Math.ceil(W / 256);
      this.tiles = [];
      this.bytes = 0;
      this.storage = storage;
    }
    get(p) {
      const y = (p / this.W) | 0, x = p - y * this.W;
      const tile = this.tiles[(y >>> 8) * this.columns + (x >>> 8)];
      return tile ? tile.data[(y & 255) * tile.width + (x & 255)] : 0;
    }
    set(p, value) {
      const y = (p / this.W) | 0, x = p - y * this.W;
      const id = (y >>> 8) * this.columns + (x >>> 8);
      let tile = this.tiles[id];
      if (!tile) {
        if (!value) return;
        const width = Math.min(256, this.W - (x & ~255));
        const height = Math.min(256, this.H - (y & ~255));
        const data = this.storage.array(this.Type, width * height);
        this.bytes += data.byteLength;
        tile = this.tiles[id] = { width, data };
      }
      tile.data[(y & 255) * tile.width + (x & 255)] = value;
    }
    clear() {
      this.tiles = [];
      this.storage.release(this.bytes);
      this.bytes = 0;
    }
    copy() {
      const copy = new PixelTiles(this.Type, this.W, this.H, this.storage);
      this.tiles.forEach((tile, id) => {
        const data = this.storage.array(this.Type, tile.data);
        copy.tiles[id] = { width: tile.width, data };
        copy.bytes += data.byteLength;
      });
      return copy;
    }
    get byteLength() { return this.bytes; }
    dense(Type = this.Type) {
      const data = this.storage.array(Type, this.W * this.H);
      this.tiles.forEach((tile, id) => {
        let p = ((id / this.columns | 0) * this.W + id % this.columns) * 256;
        for (let offset = 0; offset < tile.data.length; offset += tile.width, p += this.W)
          data.set(tile.data.subarray(offset, offset + tile.width), p);
      });
      return data;
    }
  }

  // Wide raster scans revisit adjacent linear indices. A sparse run of 1024
  // consecutive pixels avoids a 2D coordinate conversion on every access.
  // Local floods retain spatial tiles for narrow features crossing many rows.
  class RasterRuns extends PixelTiles {
    constructor(Type, W, H, storage) {
      super(Type, W, H, storage);
      this.runs = [];
      this.slab = null;
      this.used = 0;
    }
    get(p) {
      const run = this.runs[p >>> 10];
      return run ? run[p & 1023] : 0;
    }
    set(p, value) {
      const id = p >>> 10;
      let run = this.runs[id];
      if (!run) {
        if (!value) return;
        run = this.allocateRun(id);
      }
      run[p & 1023] = value;
    }
    allocateRun(id) {
      const length = Math.min(1024, this.length - id * 1024);
      if (!this.slab || this.used + length > this.slab.length) {
        this.slab = this.storage.array(this.Type, Math.min(this.length, 16384));
        this.bytes += this.slab.byteLength;
        this.used = 0;
      }
      const run = this.runs[id] = this.slab.subarray(this.used, this.used + length);
      this.used += length;
      return run;
    }
    clear() {
      this.slab = null;
      this.runs = [];
      super.clear();
    }
    copy() {
      const copy = new RasterRuns(this.Type, this.W, this.H, this.storage);
      this.runs.forEach((run, id) => {
        copy.allocateRun(id).set(run);
      });
      return copy;
    }
    dense(Type = this.Type) {
      const data = this.storage.array(Type, this.length);
      this.runs.forEach((run, id) => data.set(run, id * 1024));
      return data;
    }
  }

  // Only boundary adapters expose dense indexable arrays. Worker computation
  // and structured clone operate on tile descriptors and their backing buffers.
  const rangeFields = ['weights', 'coreWeights', 'materialWeights', 'paintWeights',
    'faceIds', 'edgeSamples', 'paintReferences'];
  const lazyRangeFields = new WeakMap();

  function peekRangeMap(result, name) {
    const slot = lazyRangeFields.get(result)?.get(name);
    return slot ? slot.map : result[name];
  }

  class LazyRangeMap extends PixelTiles {
    get(p) { return this.full ? this.full[p] : super.get(p); }
    get byteLength() { return this.full ? this.full.byteLength : this.bytes; }
    dense() {
      if (!this.full) {
        this.full = super.dense();
        this.clear();
      }
      return this.full;
    }
  }

  class LazyRangeRuns extends RasterRuns {
    get(p) { return this.full ? this.full[p] : super.get(p); }
    get byteLength() { return this.full ? this.full.byteLength : this.bytes; }
    dense() {
      if (!this.full) {
        this.full = super.dense();
        this.clear();
      }
      return this.full;
    }
  }

  function rangeBuffers(value, buffers = new Set()) {
    if (!value || typeof value !== 'object') return buffers;
    if (ArrayBuffer.isView(value)) buffers.add(value.buffer);
    else if (value instanceof PixelTiles) {
      if (value.full) buffers.add(value.full.buffer);
      else if (value instanceof RasterRuns) value.runs.forEach(run => buffers.add(run.buffer));
      else value.tiles.forEach(tile => buffers.add(tile.data.buffer));
    } else for (const key of Object.keys(value)) {
      if (key === 'rangeOverlay' && value.deferredRangeOverlay) {
        const rendered = lazyRangeFields.get(value)?.get(key)?.rendered;
        if (rendered) buffers.add(rendered.buffer);
      } else rangeBuffers(peekRangeMap(value, key), buffers);
    }
    return buffers;
  }

  function rangeMapBytes(result) {
    let bytes = 0;
    for (const buffer of rangeBuffers(result)) bytes += buffer.byteLength;
    return bytes;
  }

  function packRangeMaps(result) {
    if (!result) return { result, transfers: [] };
    const packed = {}, descriptors = [], indices = new Map();
    function encodeMap(value) {
      let index = indices.get(value);
      if (index !== undefined) return { tileMap: index };
      index = descriptors.length;
      indices.set(value, index);
      const descriptor = { W: value.W, H: value.H, kind: value.Type.name, bytes: value.bytes };
      if (value instanceof RasterRuns) {
        descriptor.runs = [];
        value.runs.forEach((data, id) => descriptor.runs.push({ id, data }));
      } else {
        descriptor.tiles = [];
        value.tiles.forEach((tile, id) => descriptor.tiles.push({ id, data: tile.data }));
      }
      descriptors.push(descriptor);
      return { tileMap: index };
    }
    for (const key of Object.keys(result)) {
      if (key === 'rangeOverlay' && result.deferredRangeOverlay) continue;
      const value = peekRangeMap(result, key);
      if (!(value instanceof PixelTiles)) { packed[key] = value; continue; }
      if (value.full) { packed[key] = value.full; continue; }
      packed[key] = encodeMap(value);
    }
    // captureStages is opt-in and can share the final weight map.
    if (packed.stages && packed.stages.repaired instanceof PixelTiles) {
      packed.stages = Object.assign({}, packed.stages, { repaired: encodeMap(packed.stages.repaired) });
    }
    if (descriptors.length) packed.tileMaps = descriptors;
    return { result: packed, transfers: Array.from(rangeBuffers(packed)) };
  }

  function hydrateRangeMaps(result) {
    if (!result || lazyRangeFields.has(result)) return result;
    const types = { Uint8Array, Uint16Array, Uint32Array };
    const storage = workingStorage(null, 'display');
    const decoded = result.tileMaps?.map(descriptor => {
      if (descriptor.runs) {
        const map = new LazyRangeRuns(types[descriptor.kind], descriptor.W, descriptor.H, storage);
        for (const { id, data } of descriptor.runs) map.runs[id] = data;
        map.bytes = descriptor.bytes;
        return map;
      }
      const map = new LazyRangeMap(types[descriptor.kind], descriptor.W, descriptor.H, storage);
      for (const { id, data } of descriptor.tiles) {
        const width = Math.min(256, descriptor.W - (id % map.columns) * 256);
        map.tiles[id] = { width, data };
        map.bytes += data.byteLength;
      }
      return map;
    });
    if (decoded) delete result.tileMaps;
    const local = new Map();
    function adopt(object, key) {
      const value = object[key];
      if (!value) return;
      let map;
      if (value instanceof PixelTiles) {
        map = local.get(value);
        if (!map) {
          const Type = value instanceof RasterRuns ? LazyRangeRuns : LazyRangeMap;
          map = new Type(value.Type, value.W, value.H, storage);
          if (value instanceof RasterRuns) map.runs = value.runs;
          else map.tiles = value.tiles;
          map.bytes = value.bytes;
          local.set(value, map);
        }
      } else if (decoded && Number.isInteger(value.tileMap)) map = decoded[value.tileMap];
      if (!map) return;
      let fields = lazyRangeFields.get(object);
      if (!fields) lazyRangeFields.set(object, fields = new Map());
      fields.set(key, { map });
      Object.defineProperty(object, key, { configurable: true, enumerable: true, get: () => map.dense(),
        set(next) { fields.delete(key); Object.defineProperty(object, key, { configurable: true, enumerable: true, writable: true, value: next }); } });
    }
    for (const key of rangeFields) adopt(result, key);
    if (result.stages) adopt(result.stages, 'repaired');
    if (result.deferredRangeOverlay) {
      const map = peekRangeMap(result, 'weights');
      const slot = { rendered: null };
      lazyRangeFields.get(result).set('rangeOverlay', slot);
      Object.defineProperty(result, 'rangeOverlay', { enumerable: true, configurable: true, get() {
        if (slot.rendered) return slot.rendered;
        const pixels = new Uint8ClampedArray(map.length * 4);
        for (const id of result.activeTiles) {
          const x0 = (id % map.columns) * 256, y0 = (id / map.columns | 0) * 256;
          for (let y = y0; y < Math.min(y0 + 256, map.H); y++) for (let x = x0; x < Math.min(x0 + 256, map.W); x++) {
            const p = y * map.W + x, k = p * 4, weight = map.get(p);
            if (!weight) continue;
            pixels[k] = 110; pixels[k + 1] = 211; pixels[k + 2] = 255;
            pixels[k + 3] = Math.max(1, Math.round(weight * .32));
          }
        }
        return slot.rendered = pixels;
      } });
    }
    return result;
  }

  function pixelReader(map) {
    return typeof map.get === 'function' ? p => map.get(p) : p => map[p];
  }
  function pixelWriter(map) {
    return map instanceof PixelTiles ? (p, value) => map.set(p, value) : (p, value) => { map[p] = value; };
  }
  function copyWeightMap(map, storage) {
    return map instanceof PixelTiles ? map.copy() : storage.array(Uint8Array, map);
  }
  function outputMap(Type, W, H, sparse, storage) {
    return sparse ? new RasterRuns(Type, W, H, storage) : storage.array(Type, W * H);
  }

  // Spatially unrelated BFS indices share contiguous chunks in insertion order.
  class PixelQueue {
    constructor(limit, storage) {
      this.limit = limit;
      this.storage = storage;
      this.chunks = [];
    }
    set(i, value) {
      const chunk = i >>> 12;
      let data = this.chunks[chunk];
      if (!data) {
        data = this.storage.array(Uint32Array, Math.min(4096, this.limit - chunk * 4096));
        this.chunks[chunk] = data;
      }
      data[i & 4095] = value;
    }
    get(i) { return this.chunks[i >>> 12][i & 4095]; }
    clear() {
      for (const chunk of this.chunks) this.storage.release(chunk.byteLength);
      this.chunks = [];
    }
    *first(count) {
      for (let i = 0; i < count; i++) yield this.get(i);
    }
  }

  // Scan only rows and columns containing possible starts, preserving raster
  // order. The mask restricts starts only. All evidence still reads the source.
  function* maskRowRanges(mask, W, H, bounds, storage, rgbaAlphaMin) {
    const left = bounds ? Math.max(0, bounds.x0) : 0, right = bounds ? Math.min(W, bounds.x1 + 1) : W;
    const top = bounds ? Math.max(0, bounds.y0) : 0, bottom = bounds ? Math.min(H, bounds.y1 + 1) : H;
    const ranges = storage.array(Uint32Array, Math.max(0, bottom - top) * 2);
    const maskAt = pixelReader(mask);
    let used = 0, work = 0;
    for (let y = top; y < bottom; y++) {
      let start = y * W + left, end = y * W + right;
      if (rgbaAlphaMin === undefined) {
        while (start < end && !maskAt(start)) { start++; if (++work % 8192 === 0) yield; }
        if (start >= end) continue;
        while (!maskAt(end - 1)) { end--; if (++work % 8192 === 0) yield; }
      } else {
        while (start < end && mask[start * 4 + 3] < rgbaAlphaMin) { start++; if (++work % 8192 === 0) yield; }
        if (start >= end) continue;
        while (mask[(end - 1) * 4 + 3] < rgbaAlphaMin) { end--; if (++work % 8192 === 0) yield; }
      }
      ranges[used++] = start;
      ranges[used++] = end;
    }
    return ranges.subarray(0, used);
  }


  // Pixel-center coordinates on a cross-section of the contour. Require a
  // coherent luminance/chroma step on a nearby parallel cross-section too;
  // an isolated fleck must not become the line used to snap a stroke.
  function findContourEdge(imageData, W, H, x, y, nx, ny, radius) {
    const src = imageData?.data || imageData;
    const normal = Math.hypot(nx, ny);
    if (!src || !normal || !Number.isFinite(radius) || radius <= 0) return null;
    nx /= normal; ny /= normal;
    const bound = Math.min(80, radius);
    function interpolate(px, py, rgb, index) {
      const ix = Math.floor(px), iy = Math.floor(py);
      if (ix < 0 || iy < 0 || ix + 1 >= W || iy + 1 >= H) return false;
      const a = (iy * W + ix) * 4, b = a + 4, c = a + W * 4, d = c + 4;
      const tx = px - ix, ty = py - iy;
      const wa = (1 - tx) * (1 - ty), wb = tx * (1 - ty), wc = (1 - tx) * ty, wd = tx * ty;
      if (wa * src[a + 3] + wb * src[b + 3] + wc * src[c + 3] + wd * src[d + 3] < 200) return false;
      for (let ch = 0; ch < 3; ch++) rgb[index + ch] = wa * src[a + ch] + wb * src[b + ch] + wc * src[c + ch] + wd * src[d + ch];
      return true;
    }
    const sample = new Float64Array(6);
    function delta(px, py, reach = .5) {
      if (!interpolate(px - nx * reach, py - ny * reach, sample, 0) ||
          !interpolate(px + nx * reach, py + ny * reach, sample, 3)) return false;
      for (let ch = 0; ch < 3; ch++) sample[ch] = sample[ch + 3] - sample[ch];
      return true;
    }
    function contrast(r, g, b) {
      return Math.max(Math.abs(luminance(r, g, b)), .68 * Math.max(Math.abs(r - g), Math.abs(b - g)));
    }
    let best = null, bestScore = 0;
    const steps = Math.floor(bound * 2);
    for (let step = -steps; step <= steps; step++) {
      const offset = step * .5;
      const px = x + offset * nx, py = y + offset * ny;
      if (!delta(px, py)) continue;
      const r = sample[0], g = sample[1], b = sample[2];
      const strength = contrast(r, g, b);
      if (strength < 16) continue;
      const energy = r * r + g * g + b * b;
      // A fine recessed line returns to the same surface across the wider
      // span. Prefer edges that separate two persistent surfaces.
      if (!delta(px, py, 3.25) || r * sample[0] + g * sample[1] + b * sample[2] < energy * .45 ||
          contrast(sample[0], sample[1], sample[2]) < strength * .45) continue;
      let support = 0;
      for (let side = -1; side <= 1; side += 2) {
        if (!delta(px - ny * side, py + nx * side)) continue;
        if (r * sample[0] + g * sample[1] + b * sample[2] < energy * .35) continue;
        support = Math.max(support, contrast(sample[0], sample[1], sample[2]));
      }
      if (support < Math.max(9, strength * .40)) continue;
      const score = strength * .8 + Math.min(strength, support) * .2 - Math.abs(offset) * .8;
      if (score <= bestScore) continue;
      best = { x: px, y: py, offset, strength };
      bestScore = score;
    }
    return best;
  }

  function* recoverEdges(src, W, H, core, opts, getCorePixels, storage, sparseOutput = false) {
    const requestedDepth = opts.edgeDepth == null ? +opts.edgeExpand || 0 : +opts.edgeDepth;
    const explicit = +opts.edgeExpand || 0;
    const mixedDepth = explicit > 2 || (explicit > 0 && opts.preciseSelection === true)
      ? clamp(Math.round(requestedDepth), 0, 5) : 0;
    // Keep automatic and legacy recovery unchanged at their existing settings.
    const depth = mixedDepth ? (opts.preciseSelection === true ? 0 : 2)
      : clamp(Math.round(requestedDepth), 0, opts.adaptiveEdgeBand ? 4 : 2);
    // A public refinement returns its own buffer. Internal refinement only
    // copies the immutable anchor mask when a ray actually writes a change.
    const internal = !!storage;
    storage ||= workingStorage(opts, 'recoverEdges');
    const coreAt = pixelReader(core);
    const patches = sparseOutput ? new PixelTiles(Uint8Array, W, H, storage) : null;
    let weights = internal ? core : storage.array(Uint8Array, core);
    let weightAt = patches ? p => patches.get(p) || coreAt(p) : pixelReader(weights);
    let setWeight = pixelWriter(weights);
    const added = [];
    let edgeSamples = null;
    if (!depth && !mixedDepth) return { weights: weights, added: added };
    const sample = toRgb(opts.target);
    let sh = rgbToHsl(sample.r, sample.g, sample.b);
    const unitRgb = ref => [ref.r / 255, ref.g / 255, ref.b / 255];
    const defaultSeed = unitRgb(sample);
    const region = opts.restrict ? opts.regionMask : null;
    const alphaMin = Math.max(8, opts.alphaMin || 8);
    let work = 0;
    const rgb = p => [src[p * 4] / 255, src[p * 4 + 1] / 255, src[p * 4 + 2] / 255];
    const Y = c => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
    const chroma = c => Math.max(...c) - Math.min(...c);
    const hueDistance = (a, b) => Math.min(Math.abs(a - b), 1 - Math.abs(a - b));
    function samePaint(a, b, strict) {
      const ay = Y(a), by = Y(b), ac = chroma(a), bc = chroma(b);
      const ah = rgbToHsl(a[0]*255, a[1]*255, a[2]*255), bh = rgbToHsl(b[0]*255, b[1]*255, b[2]*255);
      // Hue evidence is trusted only when both pixels have measurable normalized chroma.
      if (Math.abs(ay - by) > (strict ? 0.25 : 0.34) || by < ay * (strict ? 0.64 : 0.55)) return false;
      if (ac > 0.10 && bc > 0.06) {
        const hueLimit = strict ? 0.055 : 0.075;
        const relative = (bc / Math.max(by, 0.04)) / (ac / Math.max(ay, 0.04));
        return hueDistance(ah.h, bh.h) <= hueLimit && relative >= (strict ? 0.70 : 0.58) && relative <= (strict ? 1.40 : 1.65) &&
          (sh.s < 0.16 || hueDistance(bh.h, sh.h) <= hueLimit * 1.2);
      }
      // Neutral paint/highlights: hue is undefined. Require tighter local Y and chroma continuity.
      return ac <= 0.10 && bc <= 0.10 && Math.abs(ac - bc) <= (strict ? 0.035 : 0.05) &&
        Math.abs(ay - by) <= (strict ? 0.18 : 0.22) && by - ay <= 0.035 && by >= ay * (strict ? 0.73 : 0.65);
    }
    function mixture(a, c, outside) {
      if (chroma(a) <= 0.10 || samePaint(a, outside, false)) return 0;
      const v = a.map((n,i) => n-outside[i]), den = v.reduce((sum,n) => sum+n*n,0);
      if (den < 0.0001) return 0;
      const amount = c.reduce((sum,n,i) => sum+(n-outside[i])*v[i],0)/den;
      const error = Math.hypot(...c.map((n,i) => n-(outside[i]+amount*v[i])));
      return amount > 0.25 && amount < 0.95 && error < 0.025 ? amount : 0;
    }
    function at(x, y) { return x < 0 || y < 0 || x >= W || y >= H ? -1 : y * W + x; }
    function isBoundary(a, b) {
      if (opts.boundary && opts.boundary(a, b)) return true;
      if (!opts.adaptiveEdgeBand) return false;
      const ax = a % W, ay = (a / W) | 0, bx = b % W, by = (b / W) | 0;
      const dx = bx - ax, dy = by - ay;
      if (Math.abs(dx) + Math.abs(dy) !== 1) return true;
      const before = at(ax - dx, ay - dy), after = at(bx + dx, by + dy);
      if (before < 0 || after < 0 || !allowed(before) || !allowed(after)) return true;
      const cross = Y(rgb(b)) - Y(rgb(a));
      const flankLeft = Y(rgb(a)) - Y(rgb(before)), flankRight = Y(rgb(after)) - Y(rgb(b));
      if (Math.abs(cross) < 2.5 || Math.abs(cross) < Math.max(Math.abs(flankLeft), Math.abs(flankRight)) * 1.55 + 1) return false;
      let support = 0;
      for (const offset of [-2, -1, 1, 2]) {
        const x0 = ax - dy * offset, y0 = ay + dx * offset;
        const x1 = bx - dy * offset, y1 = by + dx * offset;
        const p = at(x0, y0), q = at(x1, y1);
        if (p < 0 || q < 0 || !allowed(p) || !allowed(q)) continue;
        const jump = Y(rgb(q)) - Y(rgb(p));
        if (jump * cross > 0 && Math.abs(jump) >= Math.max(2, Math.abs(cross) * .42)) support++;
      }
      return support >= 2;
    }
    function allowed(p) {
      return p >= 0 && src[p * 4 + 3] >= alphaMin && (!region || region[p]) &&
        (!opts.exclusionMask || !opts.exclusionMask[p]) && (!opts.allowRepair || opts.allowRepair(p));
    }
    const ownerAt = opts.ownerAt || (opts.owners && (p => opts.owners[p]));
    const dirs = [[1,0],[-1,0],[0,1],[0,-1]];
    const maxDelta = (a, b) => Math.max(Math.abs(a[0]-b[0]), Math.abs(a[1]-b[1]), Math.abs(a[2]-b[2]));
    const visible = p => p >= 0 && src[p * 4 + 3] >= alphaMin;
    const mayMix = p => visible(p) && (!region || region[p]) &&
      (!opts.exclusionMask || !opts.exclusionMask[p]) &&
      (opts.allowMixedRepair ? opts.allowMixedRepair(p) : !opts.allowRepair || opts.allowRepair(p));

    function conflicts(q, anchor, bySample = false) {
      if (!ownerAt) return false;
      const owner = p => opts.ownerRoot ? opts.ownerRoot(ownerAt(p)) : ownerAt(p);
      const selected = owner(anchor), x = q % W, y = (q / W) | 0;
      return dirs.some(([dx, dy]) => {
        const n = at(x + dx, y + dy);
        if (n < 0 || !coreAt(n)) return false;
        const adjacent = owner(n);
        return adjacent !== selected && (!bySample || opts.ownerTargets[adjacent] !== opts.ownerTargets[selected]);
      });
    }

    function writeEdge(q, anchor, weight) {
      if (weight <= weightAt(q)) return;
      if (!weightAt(q)) added.push(q, anchor);
      if (patches) patches.set(q, weight);
      else {
        if (weights === core) {
          weights = copyWeightMap(core, storage);
          weightAt = pixelReader(weights);
          setWeight = pixelWriter(weights);
        }
        setWeight(q, weight);
      }
      if (weight < 255) {
        edgeSamples ||= sparseOutput || core instanceof PixelTiles ? new PixelTiles(Uint32Array, W, H, storage) : storage.array(Uint32Array, W * H);
        const sample = edgeSample(src, anchor, weight);
        if (edgeSamples instanceof PixelTiles) edgeSamples.set(q, sample);
        else edgeSamples[q] = sample;
      }
    }


    function fitMixedCoverage(a, b) {
      const axis = a.map((v, i) => v - b[i]);
      const power = axis.reduce((sum, v) => sum + v * v, 0);
      if (power < .0001) return () => 0;
      return function amount(c) {
        const t = c.reduce((sum, v, i) => sum + (v - b[i]) * axis[i], 0) / power;
        if (t < .10 || t > .94 || maxDelta(c, b.map((v, i) => v + t * axis[i])) > 16/255 ||
            Math.min(maxDelta(c, a), maxDelta(c, b)) < 8/255) return 0;
        return t;
      };
    }

    // A reflection can tint a narrow silhouette even when both bulk materials
    // are nearly neutral. Estimate coverage from the normal light gradient;
    // require the inferred tint and both flanks to repeat along the contour.
    function recoverReflectedFringe(ray, a, b, strip, seed) {
      const width = strip.length, anchor = ray(0), contrast = Y(a) - Y(b);
      if (width > Math.min(2, mixedDepth) || coreAt(anchor) < 224 || coreAt(ray(-1)) < 224 ||
          !samePaint(seed, a, true) || chroma(a) > .13 || chroma(b) > .10 || contrast < .38) return;
      const end = width + 1;
      // A short dark trough between two painted surfaces is not an exterior.
      for (let d = end; d <= end + 2; d++) {
        const q = ray(d);
        if (!visible(q) || coreAt(q) || maxDelta(rgb(q), b) > 7/255) return;
      }
      const axis = a.map((v,k) => v - b[k]);
      const power = axis.reduce((sum,v) => sum + v*v, 0);
      const colors = strip.map(rgb), weights = [];
      function permitted(q, i) {
        if (mayMix(q)) return true;
        if (!i || !visible(q) || !opts.opticalEdgeIndex) return false;
        const index = opts.opticalEdgeIndex(q);
        if (index < 0) return false;
        // The background model must independently resolve this outer sample
        // against the preceding colored rim and the same measured exterior.
        const donor = opts.photoBackground.edgeAnchors[index];
        if (!mayMix(donor) || maxDelta(rgb(donor), colors[i-1]) > 8/255) return false;
        const amount = opts.photoBackground.edgeWeights[index] / 255, ref = rgb(donor);
        return rgb(q).every((v,k) => Math.abs(v - b[k] - amount*(ref[k]-b[k])) <= 5/255);
      }
      let foreground, previous = 1;
      for (let i = 0; i < width; i++) {
        const q = strip[i], c = colors[i];
        const t = c.reduce((sum,v,k) => sum + (v-b[k])*axis[k], 0) / power;
        if (!permitted(q, i) || conflicts(q, anchor) || t < (i ? .25 : .55) || t > .94 || t > previous - .09) return;
        if (!i) {
          foreground = c.map((v,k) => b[k] + (v - b[k]) / t);
          if (foreground.some(v => v < -1/255 || v > 1+1/255) ||
              maxDelta(foreground, a) > Math.min(34/255, contrast * .19) || chroma(foreground) > .15) return;
        } else if (c.some((v,k) => Math.abs(v - b[k] - t * (foreground[k] - b[k])) > 6/255)) return;
        previous = t;
        weights.push(Math.round(t * 255));
      }
      function matchingProfile(side, shift) {
        const inner = ray(shift, side), outer = ray(end + shift, side);
        if (!visible(inner) || coreAt(inner) < 224 || maxDelta(rgb(inner), a) > 12/255 ||
            !visible(outer) || coreAt(outer) || maxDelta(rgb(outer), b) > 8/255) return false;
        return colors.every((c, i) => {
          const q = ray(shift + i + 1, side);
          return permitted(q, i) && !coreAt(q) && maxDelta(rgb(q), c) <= 12/255;
        });
      }
      for (const side of [-1,1]) {
        const followsEdge = [0,-1,1].some(shift => matchingProfile(side, shift) &&
          [0,-1,1].some(next => matchingProfile(2*side, shift+next)));
        if (!followsEdge) return;
      }
      for (let i = 0; i < width; i++) if (!weightAt(strip[i])) writeEdge(strip[i], anchor, weights[i]);
    }


    // Find the first real exterior colour, not an arbitrary point on a ramp.
    // It is either a stable flat neighbour or the dark centre of a groove.
    // Look ahead even at 2px so the inferred weights do not change with the menu setting.
    function recoverMixedRay(p, x, y, dx, dy, a, seed) {
      const ray = (d, side = 0) => at(x + dx * d - dy * side, y + dy * d + dx * side);
      const strip = [];
      // A global scan can give the already-selected mixed rim a separate
      // component ID. Only a verified matte of the same sample may span it.
      let separateComponents = false;
      function incompatible(q) {
        if (!conflicts(q, p)) return false;
        if (!opts.ownerTargets || (opts.scope !== 'global' && opts.scope !== 'region') || conflicts(q, p, true)) return true;
        separateComponents = true;
        return false;
      }
      // A wider tolerance can move the core onto a partially mixed pixel.
      // Refit from the nearest stable pair inside that same core instead of
      // treating its new boundary as a cut in the photograph.
      let origin = 0;
      while (true) {
        const inner = ray(origin - 1);
        if (!visible(inner) || !coreAt(inner) || incompatible(inner)) return;
        const color = rgb(inner);
        if (maxDelta(a, color) <= 18/255) break;
        if (--origin < -4) return;
        a = color;
      }
      for (let d = origin + 1; d <= origin + 6; d++) {
        const q = ray(d), next = ray(d + 1);
        if (!visible(q) || (d > 0 && coreAt(q))) return;
        if (!visible(next)) return;
        const b = rgb(q), after = rgb(next);
        const flat = d > 0 && !coreAt(next) && maxDelta(b, after) <= 6/255;
        const recess = d > 0 && !coreAt(next) && Y(b) <= Y(a) * .5 && Y(after) - Y(b) >= 8/255 &&
          strip.length && Y(rgb(strip[strip.length - 1])) - Y(b) >= 8/255;
        if (!flat && !recess) {
          strip.push(q);
          continue;
        }
        if (!strip.length || maxDelta(a, b) < 30/255) return;
        const amount = fitMixedCoverage(a, b);
        if (!flat && !amount(after)) return;
        // A dark outer part is not paint coverage. A proven groove minimum
        // is different: it is kept as an endpoint, with paint on both flanks.
        const darkExterior = flat && Y(b) <= Math.min(.25, Y(seed) * .44);
        const seedAxis = darkExterior && seed.map((v, i) => v - b[i]);
        const seedPower = seedAxis && seedAxis.reduce((sum, v) => sum + v * v, 0);
        const weights = [];
        let previous = 1;
        for (let i = 0; i < strip.length; i++) {
          const t = amount(rgb(strip[i]));
          if (!t) {
            if (opts.preciseSelection === true && opts.contourSnap !== false && flat && origin === 0 && !separateComponents) {
              recoverReflectedFringe(ray, a, b, strip, seed);
            }
            return;
          }
          if (t > previous - .025) return;
          previous = t;
          weights.push(Math.round(255 * t));
        }
        // A dark-side sample needs a pigment signal above the RGB fitting
        // noise. Brightness alone cannot distinguish a pale rim from dark trim.
        const coloredRamp = darkExterior && weights.length >= 2 && weights[0] >= 128 &&
          samePaint(seed, a, true);
        function measuredPhotoEdge(q, t) {
          if (!coloredRamp || !opts.opticalEdgeIndex) return false;
          const index = opts.opticalEdgeIndex(q);
          if (index < 0) return false;
          // The background model may have measured this tail against the
          // next mixed pixel rather than pure paint. Both estimates must
          // reconstruct the same local foreground and dark endpoint.
          const fraction = opts.photoBackground.edgeWeights[index] / 255;
          const inner = t / fraction;
          if (inner > 1.04 || inner <= t) return false;
          const reference = rgb(opts.photoBackground.edgeAnchors[index]);
          return reference.every((v, ch) => Math.abs(v - b[ch] - inner * (a[ch] - b[ch])) <= 6/255);
        }
        function hasPigmentTail(c, t, depth) {
          const delta = c.map((v, ch) => v - b[ch]);
          if (!coloredRamp || chroma(delta) <= 16/255 ||
              c.some((v, ch) => Math.abs(v - b[ch] - t * (a[ch] - b[ch])) > 5/255)) return false;
          // Verify the same mixture and exterior on both adjacent profiles.
          return [-1, 1].every(side => [-1, 0, 1].some(step => {
            const q = ray(depth + step, side), end = ray(d + step, side);
            return visible(q) && (mayMix(q) || measuredPhotoEdge(q, t)) && visible(end) && !coreAt(end) &&
              maxDelta(rgb(q), c) <= 6/255 && maxDelta(rgb(end), b) <= 6/255;
          }));
        }
        for (let i = -origin; i < Math.min(mixedDepth - origin, strip.length); i++) {
          const pixel = strip[i];
          const photoEdge = !mayMix(pixel);
          if (incompatible(pixel) || photoEdge && !measuredPhotoEdge(pixel, weights[i] / 255)) return;
          // Disallow isolated lookalikes, allowing 1px lateral steps on diagonal outlines.
          const c = rgb(pixel);
          const supported = [-1, 1].some(side => [-1, 0, 1].some(step => {
            const n = ray(origin + i + 1 + step, side);
            return visible(n) && maxDelta(c, rgb(n)) <= 14/255;
          }));
          if (!supported) return;
          if ((photoEdge || separateComponents || darkExterior && (weights[i] < 128 || !seedPower ||
              c.reduce((sum, v, channel) => sum + (v - b[channel]) * seedAxis[channel], 0) < seedPower * .5)) &&
              !hasPigmentTail(c, weights[i] / 255, origin + i + 1)) break;
          writeEdge(pixel, ray(origin), weights[i]);
        }
        return; // the outside endpoint is never written
      }
    }


    // A uniform or slowly shaded rim can sit before the real discontinuity,
    // so it is not always a color mixture. Require a hard exterior step, a
    // same-pigment interior anchor and lateral support; stop before that step.
    // The existing mixture pass remains authoritative for fractional pixels.
    function snapPaintRim(p, x, y, dx, dy, a, seed) {
      const inner = at(x - dx, y - dy), first = at(x + dx, y + dy);
      if (!allowed(first) || !samePaint(a, rgb(first), true) || !allowed(inner) || !coreAt(inner) || !samePaint(rgb(inner), a, true)) return;
      const extent = Math.min(5, Math.max(3, mixedDepth));
      const edge = findContourEdge(src, W, H, x, y, dx, dy, extent);
      if (!edge || edge.offset < 1.25 || edge.offset >= extent || edge.strength < 22) return;
      let outside = -1, outsideDistance = 0;
      for (let d = Math.ceil(edge.offset); d <= extent; d++) {
        const q = at(x + dx * d, y + dy * d), next = at(x + dx * (d + 1), y + dy * (d + 1));
        if (!visible(q) || !visible(next) || coreAt(q) || coreAt(next)) break;
        if (samePaint(a, rgb(q), false) || maxDelta(rgb(q), rgb(next)) > 6/255) continue;
        outside = q; outsideDistance = d; break;
      }
      if (outside < 0 || maxDelta(a, rgb(outside)) < 30/255) return;
      const b = rgb(outside), amount = fitMixedCoverage(a, b);
      const dark = Y(b) <= Math.min(.25, Y(seed) * .44);
      const darkAmount = dark && fitMixedCoverage(seed, b);
      let previous = 1;
      for (let d = 1; d <= Math.min(2, mixedDepth, outsideDistance - 1); d++) {
        const q = at(x + d * dx, y + d * dy);
        if (!mayMix(q) || coreAt(q) || conflicts(q, p)) break;
        const c = rgb(q);
        const mixed = amount(c);
        const solid = !mixed && allowed(q) && d <= edge.offset - .35 && samePaint(a, c, true);
        if (!solid && (!mixed || mixed > previous - .025 || dark && (mixed < .5 || darkAmount(c) < .5))) break;
        // Honor an existing mixed sample rather than flattening its weight.
        if (!solid) previous = mixed;
        if (weightAt(q)) continue;
        let supported = false;
        for (const side of [-1, 1]) {
          const flank = at(x + d * dx - dy * side, y + d * dy + dx * side);
          const flankAnchor = at(x - dy * side, y + dx * side);
          if (mayMix(flank) && flankAnchor >= 0 && coreAt(flankAnchor) &&
              !conflicts(flankAnchor, p) && (solid ? samePaint(a, rgb(flank), true) :
                Math.abs(mixed - amount(rgb(flank))) <= .1)) {
            supported = true; break;
          }
        }
        if (!supported) break;
        writeEdge(q, p, solid ? 255 : Math.round(mixed * 255));
      }
    }

    const anchorHsl = opts.ownerTargets && opts.ownerTargets.map(ref => rgbToHsl(ref.r, ref.g, ref.b));
    function* rasterPixels() {
      for (let p = 0; p < W * H; p++) {
        if (++work % 1024 === 0) yield -1;
        if (coreAt(p)) yield p;
      }
    }
    // Both passes read the original anchors, even when their source is a queue iterator.
    const anchors = getCorePixels || rasterPixels;
    // Each ray is anchored two pixels deep in the original trusted core. No repeated dilation.
    if (depth) for (const p of anchors()) {
      if (p === -1) { yield; continue; }
      if (++work % 256 === 0) yield;
      const x = p % W, y = (p / W) | 0;
      // Rays require an exterior neighbor. Interior pixels cannot change coverage.
      if ((!x || coreAt(p - 1)) && (x + 1 === W || coreAt(p + 1)) &&
          (!y || coreAt(p - W)) && (y + 1 === H || coreAt(p + W))) continue;
      if (anchorHsl) sh = anchorHsl[ownerAt(p)];
      const a = rgb(p);
      for (const [dx,dy] of dirs) {
        const first=at(x+dx,y+dy),inner=at(x-dx,y-dy);
        if (first < 0 || coreAt(first) || inner < 0 || !coreAt(inner)) continue;
        if (!allowed(first)) continue;
        const inside=rgb(inner);
        if (!samePaint(inside,a,false)) continue;
        const strip=[];
        // A wide bevel continues beyond two pixels: reject rather than consume its first two rows.
        for(let d=1;d<=3;d++) {
          const q=at(x+dx*d,y+dy*d);
          // Read both sides even outside the ROI: clipping must not disguise a bevel or seam.
          if(q<0||src[q*4+3]<alphaMin||coreAt(q)||!samePaint(a,rgb(q),false))break;
          strip.push(q);
        }
        if(strip.length===3)continue;
        let width=strip.length, mixedOnly=0;
        if (!width) {
          const background=at(x+dx*2,y+dy*2), beyond=at(x+dx*3,y+dy*3);
          if (background>=0 && beyond>=0 && src[background*4+3]>=alphaMin && src[beyond*4+3]>=alphaMin &&
              !coreAt(background) && !coreAt(beyond) && Math.hypot(...rgb(background).map((v,i)=>v-rgb(beyond)[i]))<0.035) {
            mixedOnly=mixture(a,rgb(first),rgb(background));
            if(mixedOnly){strip.push(first);width=1;}
          }
        }
        if (width===2) {
          const firstChange=Y(rgb(strip[0]))-Y(a), secondChange=Y(rgb(strip[1]))-Y(rgb(strip[0]));
          if(firstChange*secondChange<0 && Math.abs(firstChange)>0.025 && Math.abs(secondChange)>0.025)continue;
        }
        const outer=at(x+dx*(width+1),y+dy*(width+1));
        if(!width || (outer>=0 && coreAt(outer))) continue;
        const hasOutside=outer>=0 && src[outer*4+3]>=alphaMin;
        const outside=hasOutside?rgb(outer):a,last=rgb(strip[width-1]);
        // There must be a visible outer boundary, not an arbitrary truncation in a smooth gradient.
        const jump=hasOutside?Math.hypot(...outside.map((v,i)=>v-last[i])):1;
        const innerJump=Math.hypot(...a.map((v,i)=>v-inside[i]));
        if(jump < Math.max(0.075,innerJump*2.0))continue;
        for(let ring=1;ring<=Math.min(depth,width);ring++) {
          const q=strip[ring-1];
          if(!allowed(q))break;
          if(isBoundary(ring===1?p:strip[ring-2],q))break;
          const c=rgb(q);
          if(ring===2 && (!weightAt(strip[0]) || !samePaint(a,c,true))) break;
          // Tangential support prevents isolated decal/noise pickup; ring two requires both sides.
          let support=0;
          for(const sign of [-1,1]) {
            const n=at(x+dx*ring-dy*sign,y+dy*ring+dx*sign);
            const anchor=at(x-dy*sign,y+dx*sign);
            if(allowed(n)&&anchor>=0&&coreAt(anchor)&&(samePaint(rgb(anchor),rgb(n),ring===2)||(mixedOnly&&mixture(rgb(anchor),rgb(n),outside))))support++;
          }
          if(support<(ring===2?2:1))continue;
          if (conflicts(q, p)) continue;
          let weight=mixedOnly?Math.round(mixedOnly*255):255;
          // Only soften a demonstrated mixture, not every confirmed paint edge.
          const v=a.map((n,i)=>n-outside[i]),den=v.reduce((sum,n)=>sum+n*n,0);
          const mix=den>0.0001?c.reduce((sum,n,i)=>sum+(n-outside[i])*v[i],0)/den:1;
          const residual=Math.hypot(...c.map((n,i)=>n-(outside[i]+mix*v[i])));
          const relativeChroma=(chroma(c)/Math.max(Y(c),0.04))/(chroma(a)/Math.max(Y(a),0.04));
          if(hasOutside && chroma(a)>0.10 && mix>0.25 && mix<0.92 && residual<0.025 && relativeChroma<0.78 && !samePaint(a,outside,false))weight=Math.round(mix*255);
          writeEdge(q, p, weight);
        }
      }
    }
    // Finish legacy repair first: the wider band cannot change its anchors
    // or the weights it already wrote. In precise mode only this pass runs.
    if (mixedDepth) for (const p of anchors()) {
      if (p === -1) { yield; continue; }
      if (++work % 256 === 0) yield;
      const x = p % W, y = (p / W) | 0;
      if ((!x || coreAt(p - 1)) && (x + 1 === W || coreAt(p + 1)) &&
          (!y || coreAt(p - W)) && (y + 1 === H || coreAt(p + W))) continue;
      const owner = anchorHsl ? ownerAt(p) : 0;
      const seed = anchorHsl ? unitRgb(opts.ownerTargets[owner]) : defaultSeed;
      if (anchorHsl) sh = anchorHsl[owner];
      const a = rgb(p);
      for (const [dx, dy] of dirs) {
        const first = at(x + dx, y + dy), inner = at(x - dx, y - dy);
        if (mayMix(first) && !coreAt(first) && inner >= 0 && coreAt(inner)) {
          recoverMixedRay(p, x, y, dx, dy, a, seed);
          if (opts.preciseSelection === true && opts.contourSnap !== false && !weightAt(first)) snapPaintRim(p, x, y, dx, dy, a, seed);
        }
      }
    }
    return { weights: patches || weights, added: added, edgeSamples: edgeSamples };
  }

  function refineSelectionEdges(imageData,W,H,core,opts) {
    const src=imageData&&imageData.data?imageData.data:imageData;
    const job=recoverEdges(src,W,H,core,opts||{});let step=job.next();while(!step.done)step=job.next();return step.value;
  }

  // Check source color against the selected pixels bracketing this point in
  // both directions. A single incompatible pixel vetoes the whole cavity.
  function matchesHoleSurface(src, coreAt, p, W, compact, needsApron) {
    for (let axis = 0; axis < 2; axis++) {
      const stride = axis === 0 ? 1 : W;
      let before = 1, after = 1;
      while (!coreAt(p - before * stride)) before++;
      while (!coreAt(p + after * stride)) after++;
      const start = (p - before * stride) * 4, end = (p + after * stride) * 4;
      const t = before / (before + after), k = p * 4;
      const dr = src[k] - (src[start] + (src[end] - src[start]) * t);
      const dg = src[k + 1] - (src[start + 1] + (src[end + 1] - src[start + 1]) * t);
      const db = src[k + 2] - (src[start + 2] + (src[end + 2] - src[start + 2]) * t);
      const difference = luminance(dr, dg, db);
      const chromaError = Math.max(Math.abs(dr - dg), Math.abs(db - dg));
      const rgbError = Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db));
      if (!needsApron && Math.abs(difference) <= 18 && chromaError <= 11 && rgbError <= 24) continue;
      // For a tiny highlight, require a rise towards the hole from both
      // selected flanks along both axes. A mark on a flat field lacks that apron.
      if (!compact || difference <= (needsApron ? 8 : 0) || chromaError > 7 || rgbError > 37 ||
          Math.min(src[k], src[k + 1], src[k + 2]) >= 251) return false;
      const left = start / 4, right = end / 4;
      if ((!axis && (left % W === 0 || right % W === W - 1)) ||
          !(coreAt(left - stride) >= 250 && coreAt(right + stride) >= 250)) return false;
      const rise = (inner, outer) => luminance(src[inner] - src[outer],
        src[inner + 1] - src[outer + 1], src[inner + 2] - src[outer + 2]);
      const leftRise = rise(start, start - stride * 4);
      const rightRise = rise(end, end + stride * 4);
      if (Math.min(leftRise, rightRise) < 3 ||
          difference > 18 + Math.min(15, .6 * (leftRise + rightRise))) return false;
    }
    return true;
  }

  // A pinhole that closes only after contour/reflection repair must agree
  // with the original colours on both sides. Four axes distinguish a small
  // miss in a shaded face from a dark engraved line or an isolated white mark.
  function matchesPoreSurface(src, coreAt, p, W) {
    const k = p * 4;
    if (Math.min(src[k], src[k + 1], src[k + 2]) >= 244) return false;
    let closeAxes = 0;
    for (const stride of [1, W, W + 1, W - 1]) {
      let left = 1, right = 1;
      while (!coreAt(p - left * stride)) left++;
      while (!coreAt(p + right * stride)) right++;
      const a = (p - left * stride) * 4, b = (p + right * stride) * 4;
      const t = left / (left + right);
      const dr = src[k] - (src[a] + (src[b] - src[a]) * t);
      const dg = src[k+1] - (src[a+1] + (src[b+1] - src[a+1]) * t);
      const db = src[k+2] - (src[a+2] + (src[b+2] - src[a+2]) * t);
      const tone = Math.abs(luminance(dr, dg, db));
      const tint = Math.max(Math.abs(dr - dg), Math.abs(db - dg));
      if (tone > 13 || tint > 12) return false;
      if (tone <= 4 && tint <= 7) closeAxes++;
    }
    return closeAxes >= 2;
  }

  function* findEnclosedHoles(src, W, H, core, queue, count, owners, root, allowed, boundary, storage, finalStart = null, originalCore = null, surfaceSpecks = false) {
    const weightAt = pixelReader(core);
    const finalPass = finalStart !== null;
    const coreAt = finalPass ? p => weightAt(p) >= 250 : weightAt;
    const originalAt = originalCore && pixelReader(originalCore);
    // A narrow neighbouring lip may already carry a few selected samples.
    // Optional pore repair needs a path from the cavity into a broad patch
    // of original, same-owner paint. Existing thin geometry is never pruned.
    function hasPaintInterior(p, owner, cavity) {
      const cx = p % W, cy = (p / W) | 0;
      return [[1,0],[-1,0],[0,1],[0,-1]].some(([dx, dy]) => {
        let trusted = 0;
        for (let d = 1; d <= 10; d++) {
          const halfWidth = d < 5 ? 0 : 5;
          for (let j = -halfWidth; j <= halfWidth; j++) {
            const x = cx + dx * d - dy * j, y = cy + dy * d + dx * j, n = y * W + x;
            if (x < 0 || x >= W || y < 0 || y >= H || !allowed(n)) return false;
            if (d < 5 && cavity.includes(n)) continue;
            if (!j && (!coreAt(n) || root(owners.get(n)) !== owner)) return false;
            if (d >= 5 && originalAt(n) >= 250 && root(owners.get(n)) === owner) trusted++;
          }
        }
        return trusted >= 55; // Five sixths of an 11 by 6 pixel interior.
      });
    }
    const seen = new PixelTiles(Uint8Array, W, H, storage);
    const holes = [];
    const adjacent = storage.array(Int32Array, finalPass ? 8 : 4);
    const maxArea = finalPass ? 8 : surfaceSpecks ? 49 : 16, maxSpan = surfaceSpecks ? 8 : 5;
    let work = 0;
    for (let i = finalStart || 0; i < count; i++) {
      if (++work % 1024 === 0) yield;
      const p = queue.get(i), x = p % W, y = (p / W) | 0;
      if (finalPass && !coreAt(p)) continue;
      adjacent[0] = x ? p - 1 : -1;
      adjacent[1] = x + 1 < W ? p + 1 : -1;
      adjacent[2] = y ? p - W : -1;
      adjacent[3] = y + 1 < H ? p + W : -1;
      if (finalPass) {
        adjacent[4] = x && y ? p - W - 1 : -1;
        adjacent[5] = x + 1 < W && y ? p - W + 1 : -1;
        adjacent[6] = x && y + 1 < H ? p + W - 1 : -1;
        adjacent[7] = x + 1 < W && y + 1 < H ? p + W + 1 : -1;
      }
      for (let direction = 0; direction < adjacent.length; direction++) {
        const start = adjacent[direction];
        if (start < 0 || coreAt(start) || seen.get(start) || !allowed(start)) continue;
        const owner = root(owners.get(p));
        if (finalPass && weightAt(start) && root(owners.get(start)) !== owner) continue;
        const cavity = [start];
        seen.set(start, 1);
        let enclosed = true, crossesEdge = false;
        let left = W, right = -1, top = H, bottom = -1;
        for (let head = 0; enclosed && head < cavity.length; head++) {
          if (++work % 1024 === 0) yield;
          const q = cavity[head], qx = q % W, qy = (q / W) | 0;
          left = Math.min(left, qx);
          right = Math.max(right, qx);
          top = Math.min(top, qy);
          bottom = Math.max(bottom, qy);
          if (!qx || qx === W - 1 || !qy || qy === H - 1 ||
              right - left >= maxSpan || bottom - top >= maxSpan) {
            enclosed = false;
            break;
          }
          // A diagonal route out is enough to make this an open gap.
          for (let dy = -1; enclosed && dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const n = q + dy * W + dx;
            if (!allowed(n) || ((coreAt(n) || finalPass && weightAt(n)) && root(owners.get(n)) !== owner)) {
              enclosed = false;
              break;
            }
            if (coreAt(n)) {
              if (boundary && (!dx || !dy) && boundary(q, n)) crossesEdge = true;
              continue;
            }
            if (seen.get(n)) {
              // Reaching an earlier, abandoned flood cannot close a cavity.
              if (cavity.includes(n)) continue;
              enclosed = false;
              break;
            }
            seen.set(n, 1);
            cavity.push(n);
            if (cavity.length > maxArea) {
              enclosed = false;
              break;
            }
          }
        }
        if (!enclosed || ((right === left || bottom === top) && cavity.length > 3)) continue;
        // Extra room is only for compact blemishes on a continuous face.
        // Never use it to bridge a line, a foreign surface or a real corner.
        const expanded = surfaceSpecks && (cavity.length > 16 || right-left >= 5 || bottom-top >= 5);
        if (expanded && (crossesEdge || Math.min(right-left, bottom-top) < 2)) continue;
        if (cavity.every(q => finalPass ? matchesPoreSurface(src, coreAt, q, W) :
            matchesHoleSurface(src, coreAt, q, W, cavity.length <= 4, crossesEdge)) &&
            (!finalPass || cavity.some(q => hasPaintInterior(q, owner, cavity)))) {
          for (const q of cavity) holes.push(q, owner);
        }
      }
    }
    seen.clear();
    storage.release(adjacent.byteLength);
    return holes;
  }

  // The photo model is independent of paint samples, slider settings and ROI.
  // Grid statistics identify plausible exterior surfaces; the grid never
  // supplies a pixel label. Native four-connected runs certify the exterior.
  function* photoBackgroundModel(src, W, H, storage) {
    if (!src || !W || !H || src.length !== W * H * 4) return null;
    const classes = storage.array(Uint8Array, W * H);
    const result = {width: W, height: H, classes, reliable: false};
    if (Math.min(W, H) < 8) { classes.fill(1); return result; }
    const cell = clamp(Math.round(Math.min(W, H) / 185), 4, 12);
    const cols = Math.ceil(W / cell), rows = Math.ceil(H / cell), cells = cols * rows;
    const tone = storage.array(Float32Array, cells), rg = storage.array(Float32Array, cells);
    const bg = storage.array(Float32Array, cells), texture = storage.array(Float32Array, cells);
    const valid = storage.array(Uint8Array, cells);
    const step = cell >= 7 ? 2 : 1;
    let work = 0;
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      if (++work % 256 === 0) yield;
      const a = j * cols + i;
      let n = 0, count = 0, sum = 0, red = 0, blue = 0, variance = 0;
      const x1 = Math.min(W,(i+1)*cell), y1 = Math.min(H,(j+1)*cell);
      for (let y = j*cell; y < y1; y += step) for (let x = i*cell; x < x1; x += step) {
        const k = 4*(y*W+x);
        count++;
        if (src[k+3] < 8) continue;
        const v = luminance(src[k],src[k+1],src[k+2]);
        sum += v; variance += v*v; red += src[k]-src[k+1]; blue += src[k+2]-src[k+1]; n++;
      }
      if (n < count * .8) continue;
      valid[a] = 1;
      tone[a] = sum/n; rg[a] = red/n; bg[a] = blue/n;
      texture[a] = Math.sqrt(Math.max(0,variance/n-(sum/n)**2));
    }

    // Learn separate profiles along the four sides. A cropped subject on one
    // side must be corroborated on a distant side before it can seed a flood.
    const sides = [[],[],[],[]];
    for (let i=0;i<cols;i++) { sides[0].push(i); sides[2].push((rows-1)*cols+i); }
    for (let j=0;j<rows;j++) { sides[1].push(j*cols+cols-1); sides[3].push(j*cols); }
    const credible = storage.array(Uint8Array,cells);
    function compatible(a,b) {
      return valid[b] && Math.abs(tone[a]-tone[b]) <= 12 + Math.min(8,texture[b]) &&
        Math.max(Math.abs(rg[a]-rg[b]),Math.abs(bg[a]-bg[b])) <= 7 &&
        Math.abs(texture[a]-texture[b]) <= 5 + Math.min(texture[a],texture[b])*.65;
    }
    for (let side=0;side<4;side++) for (const a of sides[side]) {
      if (++work % 128 === 0) yield;
      if (!valid[a] || texture[a]>32) continue;
      let sideCount=0, opposed=false;
      for (let other=0;other<4;other++) {
        if (other===side) continue;
        let matches=0, samples=0;
        const indices=sides[other], stride=Math.max(1,Math.floor(indices.length/48));
        for (let n=0;n<indices.length;n+=stride) {
          const b=indices[n];
          if (Math.abs((a%cols)-(b%cols)) / cols + Math.abs((a/cols|0)-(b/cols|0)) / rows < .45) continue;
          samples++;
          if (compatible(a,b)) matches++;
        }
        if (matches >= Math.max(2,samples*.12)) {
          sideCount++;
          if ((side+2)%4===other) opposed=true;
        }
      }
      if (opposed || sideCount>=2) credible[a]=1;
    }

    // An asymmetric studio light can make an entire stretch of one side
    // brighter than every other border. Extend an established border profile
    // along that side only when its inward parallel profile also continues.
    // A part cut off by the frame normally introduces a step on both lines.
    for (let side=0;side<4;side++) {
      const cellsOnSide=sides[side];
      const inward=[cols,-1,-cols,1][side];
      const depth=Math.min(2,(side%2 ? cols : rows)-1);
      for(const direction of [1,-1]) {
        for(let n=direction===1 ? 1 : cellsOnSide.length-2;
            n>=0 && n<cellsOnSide.length;n+=direction) {
          const a=cellsOnSide[n-direction], b=cellsOnSide[n];
          if (!credible[a] || credible[b]) continue;
          let smooth=true;
          for(let d=0;d<=depth;d++) {
            const p=a+d*inward, q=b+d*inward;
            if (!valid[p] || !valid[q] ||
                Math.abs(tone[p]-tone[q])>4+Math.min(4,texture[p],texture[q]) ||
                Math.max(Math.abs(rg[p]-rg[q]),Math.abs(bg[p]-bg[q]))>3.5 ||
                Math.abs(texture[p]-texture[q])>3+Math.min(texture[p],texture[q])*.45) {smooth=false;break;}
          }
          if (smooth) credible[b]=1;
        }
      }
    }

    // At a given location prefer a model from its own scanline/column. This
    // follows a graded sweep without accepting every hue found on the frame.
    const reference = storage.array(Int32Array,cells); reference.fill(-1);
    const state = storage.array(Uint8Array,cells), queue=storage.array(Int32Array,cells);
    let tail=0;
    for (let j=0;j<rows;j++) for (let i=0;i<cols;i++) {
      if (++work % 1024===0) yield;
      const a=j*cols+i;
      if (!valid[a]) continue;
      let best=-1, bestCost=Infinity;
      for (let side=0;side<4;side++) {
        const horizontal=side%2===0, length=horizontal?cols:rows, pos=horizontal?i:j;
        const offset=Math.max(1,Math.round(length/25));
        for (let delta=-1;delta<=1;delta++) {
          const b=sides[side][clamp(pos+delta*offset,0,length-1)];
          if (!credible[b]) continue;
          const noise=Math.min(18,texture[b]);
          const cost=Math.max(Math.abs(tone[a]-tone[b])/(15+noise),
            Math.abs(rg[a]-rg[b])/(5+noise*.24), Math.abs(bg[a]-bg[b])/(5+noise*.24),
            Math.abs(texture[a]-texture[b])/(4+noise*.7));
          if (cost<bestCost) { bestCost=cost; best=b; }
        }
      }
      if (best<0 || bestCost>1.4) continue;
      reference[a]=best; state[a]=1;
      if (credible[a]) { state[a]=2; queue[tail++]=a; }
    }
    function visitCell(a,b) {
      if (state[b]!==1) return;
      const noise=Math.min(texture[a],texture[b],12);
      if (Math.abs(tone[a]-tone[b])>10+noise*1.6 ||
          Math.max(Math.abs(rg[a]-rg[b]),Math.abs(bg[a]-bg[b]))>5+noise*.6) return;
      state[b]=2; queue[tail++]=b;
    }
    for (let head=0;head<tail;head++) {
      if (++work % 2048===0) yield;
      const a=queue[head], x=a%cols;
      if (x) visitCell(a,a-1);
      if (x+1<cols) visitCell(a,a+1);
      if (a>=cols) visitCell(a,a-cols);
      if (a+cols<cells) visitCell(a,a+cols);
    }
    if (tail < cells*.04 || (tail===cells && classes.length>0 && tone.every((v,a)=>!valid[a] ||
      Math.abs(v-tone[0])<2 && Math.abs(rg[a]-rg[0])<2 && Math.abs(bg[a]-bg[0])<2))) {
      classes.fill(1); return result;
    }
    // In a mixed cell use a nearby certified floor sample, including for a
    // one-pixel-wide foreground feature entirely below the grid resolution.
    const boundary = storage.array(Uint8Array,cells);
    let candidates=0;
    for (let j=0;j<rows;j++) for (let i=0;i<cols;i++) {
      if (++work % 256===0) yield;
      const a=j*cols+i;
      let model=-1, score=Infinity, nearSubject=false;
      for (let yy=Math.max(0,j-1);yy<=Math.min(rows-1,j+1);yy++) for (let xx=Math.max(0,i-1);xx<=Math.min(cols-1,i+1);xx++) {
        const b=yy*cols+xx;
        if (state[b]!==2) {nearSubject=true; continue;}
        const ref=reference[b];
        const cost=Math.abs(rg[b]-rg[ref])+Math.abs(bg[b]-bg[ref])+
          .18*Math.abs(tone[b]-tone[ref])+.5*Math.abs(texture[b]-texture[ref])+.65*(Math.abs(xx-i)+Math.abs(yy-j));
        if (cost<score) {score=cost;model=b;}
      }
      if (model<0) continue;
      const ref=reference[model], noise=Math.min(18,Math.max(texture[ref],texture[model]));
      const nativeTone=tone[model], nativeRG=rg[model], nativeBG=bg[model];
      const yLimit=8+noise*2.8, cLimit=4.5+noise*.8;

      // Estimate the local color of the sweep from independent frame sides.
      // A consistent tint inside the model must not become background solely
      // because some distant region of the frame contains that tint.
      let predR=0,predB=0,predW=0;
      let maxR=-Infinity,minR=Infinity,maxB=-Infinity,minB=Infinity;
      for (let side=0;side<4;side++) {
        const horizontal=side%2===0, pos=horizontal?i:j, extent=horizontal?cols:rows;
        let sumR=0,sumB=0,n=0;
        const increment=Math.max(1,Math.round(extent/100));
        for(let d=-3;d<=3;d++) {
          const v=sides[side][clamp(pos+d*increment,0,extent-1)];
          if (!credible[v]) continue;
          sumR+=rg[v]; sumB+=bg[v]; n++;
        }
        if(n<3) continue;
        const r=sumR/n,b=sumB/n;
        const distance=[(j+.5)/rows,(cols-.5-i)/cols,(rows-.5-j)/rows,(i+.5)/cols][side];
        const w=1/(.12+distance);
        predR+=w*r;predB+=w*b;predW+=w;
        maxR=Math.max(maxR,r);minR=Math.min(minR,r);maxB=Math.max(maxB,b);minB=Math.min(minB,b);
      }
      predR/=predW;predB/=predW;
      const spatialLimit=3.4+Math.min(4,noise)*.33+Math.max(maxR-minR,maxB-minB)*.55;
      let rejected=0;
      for (let y=j*cell;y<Math.min(H,(j+1)*cell);y++) for (let x=i*cell;x<Math.min(W,(i+1)*cell);x++) {
        const p=y*W+x,k=p*4;
        if(src[k+3]<8) continue;
        if (Math.abs(luminance(src[k],src[k+1],src[k+2])-nativeTone)>yLimit ||
            Math.max(Math.abs(src[k]-src[k+1]-nativeRG),Math.abs(src[k+2]-src[k+1]-nativeBG))>cLimit) {
          rejected++; continue;
        }

        if (predW && x>1 && y>1 && x+2<W && y+2<H &&
            Math.max(Math.abs(src[k]-src[k+1]-predR),Math.abs(src[k+2]-src[k+1]-predB))>spatialLimit) {
          let r=src[k]-src[k+1], b=src[k+2]-src[k+1], n=1;
          for(const stride of [-8,8,-8*W,8*W]) {
            const a=k+stride;
            if (src[a+3]<8 || Math.max(Math.abs(src[k]-src[a]),Math.abs(src[k+1]-src[a+1]),Math.abs(src[k+2]-src[a+2]))>12) continue;
            r+=src[a]-src[a+1];b+=src[a+2]-src[a+1];n++;
          }
          const tint2=predR*predR+predB*predB;
          const gain=tint2>2 ? clamp((r*predR+b*predB)/(n*tint2),.4,2.4) : 1;
          if(n>=2 && Math.max(Math.abs(r/n-gain*predR),Math.abs(b/n-gain*predB))>spatialLimit) { rejected++; continue; }
        }
        classes[p]=3; candidates++;
      }
      if (nearSubject || rejected) boundary[a]=1;
    }
    if (candidates===W*H || !candidates) {classes.fill(1);return result;}

    // Native scanline flood. Each stack entry begins one horizontal run;
    // classes[ ] also holds the work marks, avoiding a full native pixel queue.
    const spans=new PixelQueue(W*H,storage);
    let size=0;
    function schedule(p) { if (classes[p]===3) {classes[p]=4;spans.set(size++,p);} }
    for (let x=0;x<W;x++) {
      if (credible[Math.floor(x/cell)]) schedule(x);
      if (credible[(rows-1)*cols+Math.floor(x/cell)]) schedule((H-1)*W+x);
    }
    for (let y=0;y<H;y++) {
      if (credible[Math.floor(y/cell)*cols]) schedule(y*W);
      if (credible[Math.floor(y/cell)*cols+cols-1]) schedule(y*W+W-1);
    }
    let exterior=0;
    while(size) {
      const p=spans.get(--size);
      if (classes[p]===2) continue;
      const row=p-p%W, end=row+W;
      let left=p,right=p+1;
      while(left>row && classes[left-1]>=3) left--;
      while(right<end && classes[right]>=3) right++;
      exterior+=right-left;
      for(let q=left;q<right;q++) {
        if (++work % 8192===0) yield;
        classes[q]=2;
        if (row && classes[q-W]===3 && (q===left || classes[q-W-1]<3)) schedule(q-W);
        if (end<W*H && classes[q+W]===3 && (q===left || classes[q+W-1]<3)) schedule(q+W);
      }
    }
    spans.clear();
    if(exterior<W*H*.025) {classes.fill(1);return result;}
    for(let p=0;p<classes.length;p++) {
      if (++work % 32768===0) yield;
      if(classes[p]>=3) classes[p]=0; // similar color enclosed inside the model
    }
    result.reliable=true;

    // Fit a real pixel mixture across two independently stable sides. The
    // native result can split a grid cell at any pixel. A fractional sample
    // is evidence for painting only, never for admitting another pixel.
    const edgePixels=[], edgeWeights=[], edgeAnchors=[];
    const dirs=[[1,0],[0,1],[1,1],[1,-1]];
    function rgbDelta(a,b) {
      const ka=a*4,kb=b*4;
      return Math.max(Math.abs(src[ka]-src[kb]),Math.abs(src[ka+1]-src[kb+1]),Math.abs(src[ka+2]-src[kb+2]));
    }
    for (let y=1;y<H-1;y++) for (let x=1;x<W-1;x++) {
      const p=y*W+x;
      if (++work % 8192===0) yield;
      if (!boundary[(y/cell|0)*cols+(x/cell|0)] || src[4*p+3]<8) continue;
      let best=Infinity, weight=0, anchor=-1;
      for(const [dx,dy] of dirs) {
        const step=dx+dy*W, l=p-step,r=p+step;
        if(classes[l]===classes[r]) continue;
        const sign=classes[l]===2?1:-1;
        const stride=step*sign, f=p+stride,b=p-stride;
        if(classes[f]!==0 || classes[b]!==2 || x<2*dx || x+2*dx>=W || y<2*Math.abs(dy) || y+2*Math.abs(dy)>=H) continue;
        if(classes[f+stride]!==0 || classes[b-stride]!==2 || src[(f+stride)*4+3]<8 || src[(b-stride)*4+3]<8) continue;
        const driftF=rgbDelta(f,f+stride), driftB=rgbDelta(b,b-stride);
        const pk=p*4, fk=f*4,bk=b*4;
        const dr=src[fk]-src[bk], dg=src[fk+1]-src[bk+1], db=src[fk+2]-src[bk+2];
        const span=dr*dr+dg*dg+db*db;
        if(span<160 || Math.max(driftF,driftB)>Math.min(12,Math.sqrt(span)*.22)) continue;
        const pr=src[pk]-src[bk], pg=src[pk+1]-src[bk+1], pb=src[pk+2]-src[bk+2];
        const fpart=(pr*dr+pg*dg+pb*db)/span;
        if(fpart<.085 || fpart>.92) continue;
        const err=Math.max(Math.abs(pr-fpart*dr),Math.abs(pg-fpart*dg),Math.abs(pb-fpart*db));
        if(err>2.5+Math.min(2,Math.sqrt(span)*.025) ||
            rgbDelta(p,b)<Math.max(2,driftB*1.25) || rgbDelta(p,f)<Math.max(2,driftF*1.25)) continue;
        const cost=err+.38*(driftB+driftF);
        if(cost<best) {best=cost;weight=Math.round(fpart*255);anchor=f;}
      }
      if(weight) {edgePixels.push(p);edgeWeights.push(weight);edgeAnchors.push(anchor);}
    }
    for (const p of edgePixels) classes[p]=1;
    result.edgePixels=storage.array(Uint32Array,edgePixels);
    result.edgeWeights=storage.array(Uint8Array,edgeWeights);
    result.edgeAnchors=storage.array(Uint32Array,edgeAnchors);
    return result;
  }

  function buildPhotoBackgroundAsync(imageData,W,H,options={}) {
    const src=imageData?.data || imageData;
    return runSelectionJob(photoBackgroundModel(src,W,H,workingStorage(options,'photoBackground')),options.isCancelled);
  }

  function photoBackgroundClass(map,x,y,edits) {
    if (!map || !Number.isInteger(x) || !Number.isInteger(y) || x<0 || y<0 || x>=map.width || y>=map.height) return 1;
    if (edits) for (let i=edits.length-1;i>=0;i--) {
      const e=edits[i];
      if ((e.kind==='protect' || e.kind==='keep') && (x-e.x)**2+(y-e.y)**2<=e.radius**2) return e.kind==='protect'?2:0;
    }
    return map.classes[y*map.width+x];
  }

  // Learn a backdrop only when the great majority of the perimeter agrees.
  // Reachability on a coarse grid rules out isolated shadows of the same tone.
  function* learnBorderField(src, W, H, alphaMin, storage, traceCastShadows) {
    if (Math.min(W, H) < 32) return null;
    const luminances = [], redGreen = [], blueGreen = [];
    const stride = Math.max(1, Math.floor(Math.max(W, H) / 192));
    function sample(p) {
      const k = p * 4;
      if (src[k + 3] < alphaMin) return;
      luminances.push(luminance(src[k], src[k + 1], src[k + 2]));
      redGreen.push(src[k] - src[k + 1]);
      blueGreen.push(src[k + 2] - src[k + 1]);
    }
    for (let x = 0; x < W; x += stride) { sample(x); sample((H - 1) * W + x); }
    for (let y = 0; y < H; y += stride) { sample(y * W); sample(y * W + W - 1); }
    if (luminances.length < (W + H) / stride * 1.6) return null;
    function band(values, padding) {
      values.sort((a, b) => a - b);
      const last = values.length - 1;
      return [values[Math.floor(last * .05)] - padding, values[Math.ceil(last * .95)] + padding];
    }
    const [minY, maxY] = band(luminances, 4);
    const [minRG, maxRG] = band(redGreen, 3);
    const [minBG, maxBG] = band(blueGreen, 3);
    if (maxY - minY > 43 || maxRG - minRG > 18 || maxBG - minBG > 18) return null;
    function inBand(y, rg, bg, margin = 0) {
      return y >= minY - margin && y <= maxY + margin &&
        rg >= minRG - margin && rg <= maxRG + margin && bg >= minBG - margin && bg <= maxBG + margin;
    }
    function matches(p) {
      const k = p * 4;
      return src[k + 3] >= alphaMin && inBand(luminance(src[k], src[k + 1], src[k + 2]),
        src[k] - src[k + 1], src[k + 2] - src[k + 1]);
    }
    const tile = Math.max(2, Math.min(8, Math.round(Math.min(W, H) / 180)));
    const columns = Math.ceil(W / tile), rows = Math.ceil(H / tile);
    const tiles = storage.array(Uint8Array, columns * rows);
    const queue = storage.array(Uint32Array, tiles.length);
    let tail = 0;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < columns; x++) {
        const i = y * columns + x;
        if (i % 2048 === 0) yield;
        const x0 = x * tile, y0 = y * tile;
        const x1 = Math.min(W - 1, x0 + tile - 1), y1 = Math.min(H - 1, y0 + tile - 1);
        if (!matches(Math.floor((y0 + y1) / 2) * W + Math.floor((x0 + x1) / 2))) continue;
        const corners = +matches(y0 * W + x0) + +matches(y0 * W + x1) +
          +matches(y1 * W + x0) + +matches(y1 * W + x1);
        if (corners < 2) continue;
        if (!x || !y || x + 1 === columns || y + 1 === rows) { tiles[i] = 2; queue[tail++] = i; }
        else tiles[i] = 1;
      }
    }
    function visit(i) {
      if (tiles[i] === 1) { tiles[i] = 2; queue[tail++] = i; }
    }
    for (let head = 0; head < tail; head++) {
      if (head % 4096 === 0) yield;
      const i = queue[head], x = i % columns, y = (i / columns) | 0;
      if (x) visit(i - 1);
      if (x + 1 < columns) visit(i + 1);
      if (y) visit(i - columns);
      if (y + 1 < rows) visit(i + columns);
    }
    // Small matching patches on the crop are not enough to assert a backdrop.
    if (tail < tiles.length * .25) {
      storage.release(queue.byteLength + tiles.byteLength);
      return null;
    }
    // A shadow can have the hue of the studio backdrop at much lower light.
    // Follow continuous penumbrae from the measured backdrop. A sharp step or
    // a different tint leaves a separate dark object available to the click.
    const midRG = redGreen[redGreen.length >> 1], midBG = blueGreen[blueGreen.length >> 1];
    const tinted = traceCastShadows && minY >= 140 && Math.hypot(midRG, midBG) >= 14;
    const sameTint = (rg, bg) => rg >= minRG && rg <= maxRG && bg >= minBG && bg <= maxBG;
    const tileAt = p => Math.floor((p / W | 0) / tile) * columns + Math.floor((p % W) / tile);
    if (tinted) {
      function center(i) {
        const x = Math.min(W - 1, (i % columns) * tile + (tile >> 1));
        const y = Math.min(H - 1, (i / columns | 0) * tile + (tile >> 1));
        return y * W + x;
      }
      function inShade(p) {
        const k = 4 * p, green = src[k+1];
        return src[k+3] >= alphaMin && green >= minY * .22 && sameTint(src[k] - green, src[k+2] - green);
      }
      function extendShade(i, j) {
        if (tiles[j] >= 2) return;
        const p = center(i), q = center(j), horizontal = p % W !== q % W;
        const step = Math.sign(q - p) * (horizontal ? 1 : W), across = horizontal ? W : 1;
        const side = horizontal ? q / W | 0 : q % W, extent = horizontal ? H : W;
        if (side < 1 || side + 1 >= extent || !inShade(q - across) || !inShade(q + across)) return;
        for (let k = p; k !== q; k += step) {
          if (!inShade(k + step) || Math.abs(src[4*(k+step)+1] - src[4*k+1]) > 9) return;
        }
        tiles[j] = 3;
        queue[tail++] = j;
      }
      for (let head = 0; head < tail; head++) {
        if (head % 4096 === 0) yield;
        const i = queue[head], x = i % columns, y = i / columns | 0;
        if (x) extendShade(i, i - 1);
        if (x + 1 < columns) extendShade(i, i + 1);
        if (y) extendShade(i, i - columns);
        if (y + 1 < rows) extendShade(i, i + columns);
      }
    }
    storage.release(queue.byteLength);
    return {
      distinct: (y, rg, bg) => !inBand(y, rg, bg, 8),
      contains: (p, y, rg, bg) => inBand(y, rg, bg) && tiles[tileAt(p)] === 2,
      opposesTint: (rg, bg) => tinted && rg * midRG + bg * midBG <= 0,
      shaded: (p, rg, bg) => sameTint(rg, bg) && tiles[tileAt(p)] === 3
    };
  }

  // Auxiliary evidence only: neither sampling nor paint/texture reads these values.
  // Cache on demand, so a small pick does not require denoising the entire image.
  function selectionEvidence(src,W,H,allowed,edgeLimit,edgeChromaLimit,stitchGaps,storage,precise = false) {
    let smooth = null;
    const EvidenceMap = stitchGaps ? PixelTiles : RasterRuns;
    const edges = new EvidenceMap(Uint8Array, W, H, storage);
    const Y=p=>luminance(src[p*4],src[p*4+1],src[p*4+2]);
    const RG=p=>src[p*4]-src[p*4+1], BG=p=>src[p*4+2]-src[p*4+1];
    const at=(x,y)=>x<0||y<0||x>=W||y>=H?-1:y*W+x;
    function diagonalLine(x,y,raw,mean) {
      for(const dy of [-1,1]) {
        // Require a three-pixel run with clear flanks. Checkerboard noise has
        // matching pixels on both diagonals, so it does not form a thin line.
        const onLine=(cx,cy)=>{
          const p=at(cx,cy),a=at(cx-1,cy+dy),b=at(cx+1,cy-dy);
          return p>=0&&a>=0&&b>=0&&allowed(p)&&allowed(a)&&allowed(b)&&
            Math.abs(Y(p)-raw)<=6&&Math.abs(Y(a)-mean)<=6&&Math.abs(Y(b)-mean)<=6;
        };
        if(!onLine(x,y))continue;
        let count=1;
        for(const sign of [-1,1])for(let step=1;step<=2;step++) {
          if(!onLine(x+sign*step,y+dy*sign*step))break;
          count++;
        }
        if(count>=3)return true;
      }
      return false;
    }
    function tone(p,referenceY) {
      if(!smooth)smooth=new EvidenceMap(Float32Array, W, H, storage);
      const raw = Y(p), cached = smooth.get(p);
      const choose=value=>Math.abs(value-referenceY)+4<Math.abs(raw-referenceY)?value:raw;
      if(cached)return choose(cached-1);
      const x=p%W,y=(p/W)|0;
      let value=raw;
      if(x>0&&x+1<W&&y>0&&y+1<H) {
        const ns=[p-1,p+1,p-W,p+W];
        if(ns.every(allowed)) {
          const ys=ns.map(Y),mean=(ys[0]+ys[1]+ys[2]+ys[3])/4;
          // All four neighbors must agree. A one-pixel line has neighbors along
          // the line too, so it is not smoothed across like a lone noise sample.
          if(Math.max(...ys)-Math.min(...ys)<=6&&Math.abs(raw-mean)<=18&&
             ns.every(q=>Math.abs(RG(q)-RG(p))<=6&&Math.abs(BG(q)-BG(p))<=6)) {
            const diagonal=[p-W-1,p-W+1,p+W-1,p+W+1];
            if(diagonal.every(q=>allowed(q)&&Math.abs(Y(q)-mean)<=18&&Math.abs(RG(q)-RG(p))<=6&&Math.abs(BG(q)-BG(p))<=6)&&
               !diagonalLine(x,y,raw,mean))
              value=(mean*4+diagonal.reduce((sum,q)=>sum+Y(q),0))/8;
          }
        }
      }
      smooth.set(p, value+1);return choose(value);
    }

    // Dark neutral materials can have real boundaries at only a few levels of
    // luminance. Compare a step to its own flanks and require support along the
    // edge so a speckle or a gradual change in light does not become a contour.
    function darkBoundary(x, y, dx, dy, jump) {
      const stride = dy ? W : 1;
      const leftTexture = [], rightTexture = [];
      let stepVotes = 0;
      let leftRise = 0, leftFall = 0, rightRise = 0, rightFall = 0;
      const strongStep = 36;
      for (let ray = -3; ray <= 3; ray++) {
        const px = x - dy * ray, py = y + dx * ray;
        const first = at(px - 3 * dx, py - 3 * dy);
        if (first < 0 || at(px + 4 * dx, py + 4 * dy) < 0) continue;
        let opaque = true;
        for (let i = 0; i < 8; i++) {
          if (src[(first + i * stride) * 4 + 3] < 8) { opaque = false; break; }
        }
        if (!opaque) continue;

        const a = Y(first), b = Y(first + stride), c = Y(first + 2 * stride), d = Y(first + 3 * stride);
        const e = Y(first + 4 * stride), f = Y(first + 5 * stride), g = Y(first + 6 * stride), h = Y(first + 7 * stride);
        if (Math.abs(jump) >= 2 && (e - d) * jump > 0 && Math.abs(e - d) >= 2) {
          const step = (e + f + g - b - c - d) / 3;
          const leftNoise = Math.max(b, c, d) - Math.min(b, c, d);
          const rightNoise = Math.max(e, f, g) - Math.min(e, f, g);
          // At low luminance a 1/2-level quantized ramp can mimic a seam on
          // every ray. Subtract its flank slope before counting step evidence.
          const stepSignal = precise ? step - .75 * (d - b + g - e) : step;
          if (stepSignal * jump > 0 && Math.abs(stepSignal) >= 3 &&
              Math.abs(stepSignal) > Math.max(leftNoise, rightNoise) * 1.35 + .5) {
            if (++stepVotes >= 4) return true;
          }
        }
        // Variation of the slope measures texture while cancelling a smooth
        // linear shade. The median of parallel rays ignores isolated marks.
        const ab = b - a, bc = c - b, cd = d - c;
        const ef = f - e, fg = g - f, gh = h - g;
        leftTexture.push(Math.abs(bc - ab) + Math.abs(cd - bc));
        rightTexture.push(Math.abs(fg - ef) + Math.abs(gh - fg));
        if (Math.max(ab, bc, cd) >= strongStep) leftRise++;
        if (Math.min(ab, bc, cd) <= -strongStep) leftFall++;
        if (Math.max(ef, fg, gh) >= strongStep) rightRise++;
        if (Math.min(ef, fg, gh) <= -strongStep) rightFall++;
      }
      // The standard detector already handles a nearby strong step. Avoid
      // mistaking that step's variation for a second edge inside the paint.
      if (leftTexture.length < 3 || Math.max(leftRise, leftFall, rightRise, rightFall) >= 4) return false;
      const middle = leftTexture.length >> 1;
      const left = leftTexture.sort((a, b) => a - b)[middle];
      const right = rightTexture.sort((a, b) => a - b)[middle];
      const smooth = Math.min(left, right), rough = Math.max(left, right);
      return smooth <= 6 && rough >= 12 && rough >= smooth * 3;
    }

    function neutral(p) {
      const rg = RG(p), bg = BG(p);
      const span = Math.max(0, rg, bg) - Math.min(0, rg, bg);
      const sum = 3 * src[p * 4 + 1] + rg + bg;
      // A small absolute span can still carry a clear tint in deep shadows.
      return span <= 24 && span <= sum * .30 + 2;
    }

    function baseBoundary(a,b) {
      const p=Math.min(a,b),q=Math.max(a,b),vertical=q-p===W;
      if(q-p!==1&&!vertical)return false;
      const done=vertical?2:1,blocked=vertical?8:4;
      const cached = edges.get(p);
      if(cached & done)return !!(cached & blocked);
      const checked = cached | done;
      edges.set(p, checked);
      const yp = Y(p), yq = Y(q);
      const jump=yq-yp,cr=RG(q)-RG(p),cb=BG(q)-BG(p);
      const limit=Math.max(10,edgeLimit*.50),cLimit=Math.max(7,edgeChromaLimit*.70);
      const dx=vertical?0:1,dy=vertical?1:0,x=p%W,y=(p/W)|0,flat=Math.max(3,edgeLimit*.16);
      if (Math.max(yp, yq) <= 64 && neutral(p) && neutral(q) && darkBoundary(x, y, dx, dy, jump)) {
        edges.set(p, checked | blocked);
        return true;
      }
      // A softened rim or fold may span several pixels. Compare its local
      // gradient with the flanks; a smooth ramp has no concentrated peak.
      if (Math.abs(jump) >= 4 && Math.abs(jump) <= edgeLimit) {
        let votes = 0;
        const contourLimit = Math.max(9, Math.min(14, edgeLimit * .30));
        for (let side = -1; side <= 1; side++) {
          const px = x - dy * side, py = y + dx * side;
          const first = at(px - 3*dx, py - 3*dy), last = at(px + 4*dx, py + 4*dy);
          if (first < 0 || last < 0) continue;
          const step = vertical ? W : 1;
          const left = Y(first + 3*step), right = Y(first + 4*step), center = right-left;
          if (center*jump <= 0 || Math.abs(center) < 4) continue;
          const before = Y(first + 2*step), after = Y(first + 5*step);
          const across = (right + after - before - left) / 2;
          if (across*jump <= 0 || Math.abs(across) < contourLimit) continue;
          const flank = Math.max(Math.abs(before - Y(first)), Math.abs(Y(last) - after));
          if (Math.abs(across) <= flank * 1.25 + 2) continue;
          let i = first;
          while (i <= last && src[i*4+3] >= 8) i += step;
          if (i > last) votes++;
        }
        if (votes >= 2) { edges.set(p, checked | blocked); return true; }
      }
      if(Math.abs(jump)<limit*.65&&Math.max(Math.abs(cr),Math.abs(cb))<cLimit)return false;
      // Share the thin-line veto with hole and edge repair. Otherwise a short
      // seam rejected by denoising could be accepted later as an enclosed hole.
      if(Math.abs(jump)>edgeLimit&&Math.abs(jump)<=edgeLimit+18&&
         (diagonalLine(x,y,Y(p),Y(q))||diagonalLine(q%W,(q/W)|0,Y(q),Y(p)))) {
        edges.set(p, checked | blocked);return true;
      }
      let support=0,troughSupport=0;
      for(const side of [-1,0,1,-2,2]) {
        const extended=Math.abs(side)>1;
        // Two adjacent chips can mimic two trough rays. Require a third
        // aligned trough, probing past the endpoint of a longer panel line.
        if(extended&&!(support===2&&troughSupport===2))continue;
        const px=x-dy*side,py=y+dx*side;
        const ids=[at(px-dx,py-dy),at(px,py),at(px+dx,py+dy),at(px+2*dx,py+2*dy),at(px+3*dx,py+3*dy)];
        if(ids.some(n=>n<0||src[n*4+3]<8))continue;
        const ys=ids.map(Y),local=ys[2]-ys[1];
        const aligned=local*jump>0&&Math.abs(local)>=limit*.65;
        const trough=aligned&&Math.abs(local)>=limit&&Math.abs(ys[3]-ys[1])<=flat&&Math.abs(ys[0]-ys[1])<=flat;
        const stable=Math.abs(ys[0]-ys[1])<=flat&&Math.max(...ys.slice(2))-Math.min(...ys.slice(2))<=flat;
        const tonal=aligned&&Math.abs((ys[2]+ys[3]+ys[4])/3-(ys[0]+ys[1])/2)>=limit;
        const chromatic=[RG,BG].some((channel,i)=>{
          const ds=ids.map(channel),d=ds[2]-ds[1],center=i?cb:cr;
          return d*center>0&&Math.abs(d)>=cLimit&&Math.abs(ds[0]-ds[1])<=4&&Math.max(...ds.slice(2))-Math.min(...ds.slice(2))<=4;
        });
        if(trough){support++;troughSupport++;}
        else if(!extended&&stable&&(tonal||chromatic))support++;
      }
      if(support>=2&&(troughSupport!==support||troughSupport>=3)) {
        edges.set(p, checked | blocked);
        return true;
      }
      return false;
    }

    const gap = clamp(Math.round(Math.min(W, H) / 430), 3, 6);
    function gapBoundary(p, q, vertical) {
      if (Math.abs(Y(q) - Y(p)) < 2.5 && Math.abs(RG(q) - RG(p)) < 3 && Math.abs(BG(q) - BG(p)) < 3) return false;
      const dx = vertical ? 0 : 1, dy = 1 - dx;
      const x = p % W, y = p / W | 0;
      const before = at(x - dx, y - dy), after = at(x + 2 * dx, y + 2 * dy);
      if (before < 0 || after < 0 || !allowed(before) || !allowed(after)) return false;
      // Probe across the candidate seam. A gradual ramp has the same slope
      // on its flanks, while a weak seam concentrates it in the middle.
      for (const channel of [Y, RG, BG]) {
        const crossing = channel(q) - channel(p);
        const sign = Math.sign(crossing);
        const flank = Math.max(0, sign * (channel(p) - channel(before)), sign * (channel(after) - channel(q)));
        if (Math.abs(crossing) < (channel === Y ? 2.5 : 3) || Math.abs(crossing) < flank * 1.35 + 1) continue;
        const endpoint = (distance, offset) => {
          const px = x + dx * offset - dy * distance, py = y + dy * offset + dx * distance;
          const a = at(px, py), b = at(px + dx, py + dy);
          return a >= 0 && b >= 0 && allowed(a) && allowed(b) &&
            sign * (channel(b) - channel(a)) >= (channel === Y ? 8 : 7) && baseBoundary(a, b);
        };
        for (const offset of [0, -1, 1]) {
          for (let left = 1; left < gap; left++) {
            if (!endpoint(-left, offset) || !endpoint(-left - 1, offset)) continue;
            for (let right = 1; left + right <= gap + 1; right++) {
              if (endpoint(right, -offset) && endpoint(right + 1, -offset)) return true;
            }
          }
        }
      }
      return false;
    }

    function boundary(a, b) {
      if (baseBoundary(a, b)) return true;
      if (!stitchGaps) return false;
      const p = Math.min(a, b), q = Math.max(a, b), vertical = q - p === W;
      const done = vertical ? 32 : 16, blocked = vertical ? 128 : 64;
      const cached = edges.get(p);
      if (cached & done) return !!(cached & blocked);
      edges.set(p, cached | done);
      if (!gapBoundary(p, q, vertical)) return false;
      // Probing this gap can populate other directions in the same cache byte.
      edges.set(p, edges.get(p) | blocked);
      return true;
    }

    return { tone, boundary, baseBoundary, clear() { edges.clear(); if (smooth) smooth.clear(); } };
  }

  function* connectedSelection(imageData, W, H, opts) {
    const scope = opts.scope === 'region' || opts.scope === 'global' ? opts.scope : 'local';
    const wide = scope !== 'local';
    const autoEdgeBand = !wide && opts.autoEdgeBand === true;
    const allowGradualShading = !wide && opts.allowGradualShading === true;
    const localBoundaryModel = !wide && opts.localBoundaryModel === true;
    const precise = localBoundaryModel && opts.preciseSelection === true && opts.structureAware !== false;
    const autoEdgeDepth = clamp(Math.round(Math.min(W, H) / 900), 1, 3);
    opts = Object.assign({}, opts, { restrict: scope === 'region' || scope === 'local' && !!opts.restrict });
    const src = imageData && imageData.data ? imageData.data : imageData;
    const target = toRgb(opts.target);
    const tolerance = clamp(opts.tolerance == null ? 40 : +opts.tolerance, 0, MAX_TOLERANCE);
    const coverage = clamp(opts.coverage == null ? 70 : +opts.coverage, 0, 100);
    const region = opts.regionMask;
    const exclusion = opts.exclusionMask;
    const labels = opts.labels;
    const backgroundMask = opts.backgroundMask;
    const alphaMin = Math.max(8, opts.alphaMin == null ? 8 : opts.alphaMin);
    const diagnostics = { count: 0, bbox: null, componentCount: 0, regionIds: [], backgroundOverlap: 0,
      selectionOverlap: 0, lowSaturationRatio: 0 };
    const result = { weights: null, count: 0, outline: null, diagnostics: diagnostics,
      tolerance: tolerance, target: target, scope: scope };
    const trace = opts.debugTrace ? { firstBoundary: null, firstGap: null } : null;
    if (trace) result.trace = trace;
    if (!src || !W || !H || (opts.restrict && (!region || region.length !== W * H))) {
      result.reason = !src || !W || !H ? 'no-image' : 'no-region';
      return result;
    }
    const storage = workingStorage(opts, 'connectedSelection');
    const guard = scope !== 'global' || opts.includeBackground === false;
    let photo = opts.photoBackground;
    if (photo && (photo.width !== W || photo.height !== H || photo.classes?.length !== W*H)) photo=null;
    if (!photo && opts.includeBackground === false) photo = yield* photoBackgroundModel(src,W,H,storage);
    const trust = guard && photo?.reliable !== false ? photo?.classes : null;
    let edits=null;
    if (opts.photoBackgroundEdits?.length) {
      edits=new PixelTiles(Uint8Array,W,H,storage);
      for (const stroke of opts.photoBackgroundEdits) {
        const {kind,x,y,radius}=stroke;
        if ((kind!=='protect' && kind!=='keep') || !Number.isFinite(x+y+radius) || radius<0) continue;
        for(let yy=Math.max(0,Math.ceil(y-radius));yy<=Math.min(H-1,Math.floor(y+radius));yy++) {
          const dx=Math.sqrt(Math.max(0,radius**2-(yy-y)**2));
          for(let xx=Math.max(0,Math.ceil(x-dx));xx<=Math.min(W-1,Math.floor(x+dx));xx++) {
            if ((xx & 8191)===0) yield;
            edits.set(yy*W+xx,kind==='protect'?2:1);
          }
        }
      }
    }
    // An intentional click on a disputed surface can reconsider a small
    // local patch. Opposed samples of plausible paint must support each
    // released pixel. A click on open ground has no such samples.
    let seedSupport=null;
    const mixedAnchors=new Map();
    if (trust) for (const seed of opts.seeds || []) {
      if (!seed || !Number.isInteger(seed.x) || !Number.isInteger(seed.y) ||
          seed.x<0 || seed.y<0 || seed.x>=W || seed.y>=H) continue;
      const start=seed.y*W+seed.x;
      if (!trust[start] || edits?.get(start) || !readable(start)) continue;
      if (trust[start]===1 && photo.edgePixels) {
        const lo = photoEdgeIndex(start);
        if (lo >= 0 && readable(photo.edgeAnchors[lo]) && edits?.get(photo.edgeAnchors[lo])!==2) {
          mixedAnchors.set(start,photo.edgeAnchors[lo]);
          continue;
        }
      }
      const radius=clamp(Math.round(Math.min(W,H)/85),5,22);
      const anchor=4*start;
      function bracketed(x,y) {
        const k=4*(y*W+x);
        if (Math.max(Math.abs(src[k]-src[anchor]),Math.abs(src[k+1]-src[anchor+1]),Math.abs(src[k+2]-src[anchor+2]))>20) return false;
        for (const [dx,dy] of [[1,0],[0,1],[1,1],[1,-1]]) {
          let flanks=0;
          for (const sign of [-1,1]) {
            let support=0;
            for (let n=1;n<=radius;n++) {
              const xx=x+sign*dx*n, yy=y+sign*dy*n;
              if (xx<0 || yy<0 || xx>=W || yy>=H) break;
              const q=yy*W+xx, j=4*q;
              if (!readable(q) || edits?.get(q)===2) break;
              const delta=Math.max(Math.abs(src[j]-src[anchor]),Math.abs(src[j+1]-src[anchor+1]),Math.abs(src[j+2]-src[anchor+2]));
              if (delta>35) break;
              if (!trust[q] && delta<=29 && ++support===2) {flanks++;break;}
            }
          }
          if (flanks===2) return true;
        }
        return false;
      }
      if (!bracketed(seed.x,seed.y)) continue;
      seedSupport ||= new PixelTiles(Uint8Array,W,H,storage);
      for(let yy=Math.max(0,seed.y-radius);yy<=Math.min(H-1,seed.y+radius);yy++) {
        yield;
        for(let xx=Math.max(0,seed.x-radius);xx<=Math.min(W-1,seed.x+radius);xx++) {
          const p=yy*W+xx;
          if (trust[p]===2 && (xx-seed.x)**2+(yy-seed.y)**2<=radius**2 && bracketed(xx,yy)) seedSupport.set(p,1);
        }
      }
    }
    let scanRanges;
    if (scope === 'region') {
      scanRanges = yield* maskRowRanges(region, W, H, null, storage);
      if (!scanRanges.length) { result.reason = 'no-region'; return result; }
    }

    const light = toleranceFraction(opts.lightTolerance, tolerance);
    const sat = toleranceFraction(opts.satTolerance, tolerance);
    const hue = toleranceFraction(opts.hueTolerance, tolerance);
    // Three linked sliders are the legacy control, including when explicitly supplied.
    const linked = toleranceFraction(tolerance, 40);
    const independent = light !== linked || sat !== linked || hue !== linked;
    const c = coverage / 100;
    const sampleY = luminance(target.r, target.g, target.b);
    const tonalLimit = extendedToneLimit(light, c);
    const chromaLimit = 5 + 75 * sat;
    // canCross tests the luminance jump and the opponent-channel step separately.
    const edgeLimit = 7 + 58 * light;
    const edgeChromaLimit = 5 + 32 * hue;
    const N = W * H;
    const tileColumns = Math.ceil(W / 256);
    const touched = storage.array(Uint8Array, tileColumns * Math.ceil(H / 256));
    const sparse = wide && opts.deferWideMaps === true;
    let weights = result.weights = outputMap(Uint8Array, W, H, sparse, storage);
    let weightAt = pixelReader(weights), setWeight = pixelWriter(weights);
    function replaceWeights(map) {
      weights = result.weights = map;
      weightAt = pixelReader(map);
      setWeight = pixelWriter(map);
    }
    const stages = opts.captureStages ? { connected: storage.array(Uint8Array, N), holes: storage.array(Uint8Array, N) } : null;
    const queue = new PixelQueue(N, storage);
    const parents = [0];
    const ownerTargets = [target];
    const regions = new Set();
    const hsl = { h: 0, s: 0, l: 0 };
    const neighbors = storage.array(Int32Array, 4);
    let tail = 0, work = 0, lowSaturation = 0;
    let minX = W, minY = H, maxX = -1, maxY = -1;

    function root(id) {
      while (parents[id] !== id) {
        parents[id] = parents[parents[id]];
        id = parents[id];
      }
      return id;
    }

    function unprotected(p) {
      return src[p * 4 + 3] >= alphaMin && (!exclusion || !exclusion[p]);
    }

    function readable(p) {
      return unprotected(p) && (!opts.restrict || region[p]);
    }

    let expansionFence = null;
    function allowed(p) {
      if (!readable(p) || expansionFence?.get(p)) return false;
      const edit=edits && edits.get(p);
      if (edit) return edit===1;
      return !trust || trust[p]===0 || !!seedSupport?.get(p);
    }

    // Structural contours are not relaxed by an unusually wide color slider.
    function trustedChannel(value) {
      return Math.min(value, .4) + (independent || value > 1 ? Math.max(0, value - .4) / 3 : 0);
    }
    const trustedLight = trustedChannel(light), trustedC = Math.min(c, .7);
    const trustedSat = trustedChannel(sat), trustedHue = trustedChannel(hue);
    const trustedLimits = {
      tonal: 8 + 99 * trustedLight + 14 * trustedC, chroma: 5 + 75 * trustedSat,
      edge: 7 + 58 * trustedLight, edgeChroma: 5 + 32 * trustedHue
    };
    const requestedLimits = { tonal: tonalLimit, chroma: chromaLimit, edge: edgeLimit, edgeChroma: edgeChromaLimit };
    const widerThanTrusted = light > trustedLight || sat > trustedSat || hue > trustedHue || c > trustedC;
    // A wider pigment/lighting envelope must not redefine physical seams.
    const seamTone = 7 + 58 * Math.min(light, .4);
    const seamChroma = 5 + 32 * Math.min(hue, .4);
    const evidence = opts.structureAware !== false && (independent || Math.max(light, sat, hue) >= .1)
      ? selectionEvidence(src, W, H, readable, seamTone, seamChroma, !wide, storage, precise) : null;
    const autoScope = !wide && opts.structureAware !== false && !opts.restrict && !opts.coreWeights;
    const field = !wide && evidence && !opts.restrict
      ? yield* learnBorderField(src, W, H, alphaMin, storage, autoScope && localBoundaryModel) : null;
    function isFieldPixel(p) {
      const k = p * 4;
      return field && !(edits && edits.get(p)===1) && !seedSupport?.get(p) && field.contains(p, luminance(src[k], src[k + 1], src[k + 2]),
        src[k] - src[k + 1], src[k + 2] - src[k + 1]);
    }
    let rejected = null;
    function repairAllowed(p, scope) { return allowed(p) && ((scope instanceof PixelTiles ? scope.get(p) : scope[p]) || !(isFieldPixel(p) || rejected && rejected.get(p))); }

    function photoEdgeIndex(p) {
      const pixels = photo.edgePixels;
      let lo = 0, hi = pixels.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (pixels[mid] < p) lo = mid + 1;
        else hi = mid;
      }
      return pixels[lo] === p ? lo : -1;
    }

    // Only a source-measured mixed edge can request a fractional write
    // outside the flood. Preserve explicit masks, crop rejections and edits.
    function opticalEdgeIndex(p) {
      if (trust?.[p] !== 1 || !photo.edgePixels || isFieldPixel(p)) return -1;
      const permitted = q => readable(q) && edits?.get(q) !== 2 && !rejected?.get(q) &&
        (!opts.coreWeights || opts.coreWeights[q]);
      const i = photoEdgeIndex(p);
      if (i < 0 || !permitted(p)) return -1;
      const anchor = photo.edgeAnchors[i];
      return trust[anchor] !== 2 && permitted(anchor) ? i : -1;
    }

    function measurePixel(p) {
      const x = p % W, y = (p / W) | 0, k = p * 4;
      touched[(y >>> 8) * tileColumns + (x >>> 8)] = 1;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      if (labels && labels[p]) regions.add(labels[p]);
      if (backgroundMask ? backgroundMask[p] : (labels && labels[p] === 0)) diagnostics.backgroundOverlap++;
      if (region && !region[p]) diagnostics.selectionOverlap++;
      if (rgbToHsl(src[k], src[k + 1], src[k + 2], hsl).s < 0.2) lowSaturation++;
    }

    function enqueue(p, owner) {
      setWeight(p, 255);
      owners.set(p, owner);
      queue.set(tail++, p);
    }

    // A pale bevel can lose enough chroma for the weak-tint guard to reject
    // its own paint. Three cuts across the ridge must agree on a gradual
    // transition into a broad pigmented face and a narrower outer lip.
    function bevelPaintReference(start, ref, fromLip = null) {
      const refY = luminance(ref.r, ref.g, ref.b);
      const refRG = ref.r-ref.g, refBG = ref.b-ref.g;
      const refSpan = Math.max(0,refRG,refBG)-Math.min(0,refRG,refBG);
      if (refSpan < 16) return null;
      const x = start % W, y = start / W | 0;
      function read(xx, yy) {
        if (xx < 0 || xx >= W || yy < 0 || yy >= H) return null;
        const p = yy*W+xx, k = p*4;
        if (!allowed(p) || isFieldPixel(p)) return null;
        const r=src[k], g=src[k+1], b=src[k+2];
        return {r,g,b, light:luminance(r,g,b), rg:r-g, bg:b-g,
          span:Math.max(r,g,b)-Math.min(r,g,b)};
      }
      const center = read(x,y);
      if (!center || Math.abs(center.light-refY) > 10 ||
          Math.max(Math.abs(center.rg-refRG),Math.abs(center.bg-refBG)) > 8) return null;
      const seedTint = {rg:refRG,bg:refBG};
      const followsTint = (s,tint=seedTint) => s && s.rg*tint.rg+s.bg*tint.bg > 0 &&
        Math.abs(s.rg*tint.bg-s.bg*tint.rg) <= Math.hypot(tint.rg,tint.bg)*(5+.20*s.span);
      function inwardFromLip() {
        const edge = trustedLimits.edge;
        function terminalAt(xx, yy, dx, dy) {
          const lip = read(xx, yy);
          if (!followsTint(lip) || Math.abs(lip.light-center.light)>edge*.5) return false;
          for (let d=1; d<=4; d++) {
            const s=read(xx-d*dx, yy-d*dy);
            if (!s) return false;
            if (lip.light-s.light > edge && s.span < lip.span*.60) return true;
          }
          return false;
        }
        function gradient(a,b) {
          if (!a || !followsTint(b) || b.light<a.light-8 || b.light-a.light>edge) return false;
          return Math.max(Math.abs(a.rg-b.rg),Math.abs(a.bg-b.bg))<=trustedLimits.edgeChroma;
        }
        for (const [dx,dy] of cardinalDirections) {
          if (![0,-2,2].every(offset=>terminalAt(x-offset*dy,y+offset*dx,dx,dy))) continue;
          for (const lateral of [0,-1,1]) {
            const sx=dx-lateral*dy, sy=dy+lateral*dx;
            let xx=x, yy=y, prev=center;
            const crests=[];
            for (let d=1; d<=8; d++) {
              const next=read(xx+sx,yy+sy);
              if (!next) break;
              if (sx && sy) {
                // Check a four-connected route: a diagonal must not skip a
                // one-pixel seam or the corner of an exclusion.
                if (![read(xx+sx,yy),read(xx,yy+sy)].some(s=>gradient(prev,s)&&gradient(s,next))) break;
              } else if (!gradient(prev,next)) break;
              xx+=sx; yy+=sy; prev=next;
              const crest=next.light-center.light>edge && next.span<=center.span*.75 &&
                next.span<=Math.max(25,next.light*.22);
              if (crest) crests.push({at:yy*W+xx,sample:next});
            }
            // A rising lobe reaches its most diluted pigment at the crest.
            // Certify at most two hypotheses, each using the full three cuts.
            crests.sort((a,b)=>a.sample.span/a.sample.light-b.sample.span/b.sample.light);
            for (const crest of crests.slice(0,2)) {
              const paint=bevelPaintReference(crest.at,crest.sample,{dx,dy,lip:center});
              if (paint) return paint;
            }
          }
        }
        return null;
      }
      if (refSpan > Math.max(25,refY*.22)) return fromLip ? null : inwardFromLip();


      function profile(xx, yy, dx, dy, inner, tint=seedTint) {
        const crest = read(xx, yy);
        if (!followsTint(crest) || Math.abs(crest.light-refY) > 10 ||
            Math.abs(crest.span-refSpan) > 9) return null;
        let peak = crest.light, previous = peak, largestDrop = 0, steps = 0;
        const settled = [];
        let surface = null;
        // Count resolved slopes after the crest. A blurred two-colour edge
        // with one dominant step cannot establish the source paint.
        for (let d=1; d<=10; d++) {
          const s=read(xx+dx*d, yy+dy*d);
          if (!followsTint(s,tint)) break;
          const drop = previous - s.light;
          if (surface && (Math.abs(s.light-surface.light) > trustedLimits.edge ||
              Math.abs(s.span-surface.span) > trustedLimits.edgeChroma)) return null;
          if (surface && d >= 9) return surface;
          if (peak-previous > trustedLimits.edge && drop < -trustedLimits.edge*.5) return null;
          if (s.light >= peak) { peak=s.light; steps=0; largestDrop=0; }
          if (drop >= 4) steps++;
          largestDrop=Math.max(largestDrop,drop);
          previous = s.light;
          const depth=peak-s.light;
          const pigment = s.span >= refSpan+12 && s.span > Math.max(25,s.light*.22);
          if (depth >= 21 && (!inner || depth <= trustedLimits.tonal) && pigment && steps>=2 &&
              largestDrop < depth*.70) {
            while (settled.some(t => Math.abs(s.light-t.light)>16 || Math.abs(s.span-t.span)>12)) settled.shift();
            settled.push(s);
            if (settled.length === (inner ? 4 : 2)) {
              surface = settled[0];
              if (!inner || d >= 9) return surface;
            }
          } else settled.length = 0;
        }
        return null;
      }
      for (const [dx,dy] of cardinalDirections) {
        if (fromLip && (dx !== fromLip.dx || dy !== fromLip.dy)) continue;
        const candidates=[];
        for (const offset of [0,-3,3]) {
          const xx=x-offset*dy, yy=y+offset*dx;
          if (offset && ![1,2].every(i=>{
            const s=read(x-Math.sign(offset)*i*dy,y+Math.sign(offset)*i*dx);
            return followsTint(s) && Math.abs(s.light-refY)<=10;
          })) break;
          const face=profile(xx,yy,dx,dy,true), lip=face && profile(xx,yy,-dx,-dy,false,face);
          if (!face || !lip || Math.abs(face.span-lip.span) > Math.max(16,face.span*.40)) break;
          if (fromLip && offset===0 && (Math.abs(lip.light-fromLip.lip.light)>trustedLimits.edge ||
              Math.abs(lip.span-fromLip.lip.span)>trustedLimits.edgeChroma)) break;
          // Through an internal bright stripe the body pigment persists on
          // both sides. A lip must end while the inward face continues.
          const farLip=read(xx-dx*9,yy-dy*9), farFace=read(xx+dx*9,yy+dy*9);
          if (!farLip || !followsTint(farFace) || farFace.span < refSpan+10 ||
              followsTint(farLip) && Math.abs(farLip.light-lip.light)<=trustedLimits.tonal) break;
          if (candidates.some(s=>Math.max(Math.abs(s.r-face.r),Math.abs(s.g-face.g),
              Math.abs(s.b-face.b)) > 20)) break;
          candidates.push(face);
        }
        if (candidates.length === 3) return candidates.sort((a,b)=>a.light-b.light)[1];
      }
      return null;
    }


    const seedGroups = new Map();
    const wholePartSeeds = new Set();
    const seedEntryAnchors = new Map();
    const strokeTipStarts = new Set();
    for (const seed of opts.seeds || []) {
      if (++work % 4096 === 0) yield;
      if (!seed || !Number.isInteger(seed.x) || !Number.isInteger(seed.y) ||
          seed.x < 0 || seed.x >= W || seed.y < 0 || seed.y >= H) continue;
      const clicked=seed.y*W+seed.x, mixedAnchor=mixedAnchors.get(clicked);
      const ref = mixedAnchor==null ? (seed.target == null ? target : toRgb(seed.target)) :
        {r:src[4*mixedAnchor],g:src[4*mixedAnchor+1],b:src[4*mixedAnchor+2]};
      const face = autoScope && localBoundaryModel && evidence && allowGradualShading &&
        trustedLight >= .28 && mixedAnchor == null && !seed.wholePart && !seed.sampleAnchor &&
        !seed.detailDirection ? bevelPaintReference(clicked,ref) : null;
      const packed = face ? packRGB(face.r,face.g,face.b) : packRGB(ref.r,ref.g,ref.b);
      if (!seedGroups.has(packed)) seedGroups.set(packed, []);
      const start = mixedAnchor ?? clicked;
      seedGroups.get(packed).push(start);
      if (seed.wholePart) wholePartSeeds.add(start);
      if (seed.sampleAnchor && Number.isInteger(seed.sampleAnchor.x) && Number.isInteger(seed.sampleAnchor.y)) {
        seedEntryAnchors.set(start, seed.sampleAnchor);
      }
      // The sampled terminal pixel may contain more ground than the stroke
      // body. Admit just the verified adjoining ink pixel to the first flood.
      const direction = seed.detailDirection;
      if (!wide && !seed.wholePart && start === clicked && direction &&
          Number.isInteger(direction.x) && Number.isInteger(direction.y) &&
          Math.max(Math.abs(direction.x), Math.abs(direction.y)) === 1) {
        seedEntryAnchors.set(start, { x: seed.x + direction.x, y: seed.y + direction.y });
        strokeTipStarts.add(start);
      }
    }
    if (wide && !opts.seeds) seedGroups.set(packRGB(target.r, target.g, target.b), []);
    if (scope === 'global') {
      // A clipped sample may lie outside the core while its explicit anchor is
      // inside. Every sample group must still test that start in raster order.
      scanRanges = opts.coreWeights && !seedEntryAnchors.size
        ? yield* maskRowRanges(opts.coreWeights, W, H, null, storage)
        : yield* maskRowRanges(src, W, H, null, storage, alphaMin);
    }

    const seedCount = Array.from(seedGroups.values()).reduce((n, starts) => n + starts.length, 0);
    // One seed can retry at five confidence levels for each of two tonal
    // limits. A byte stamp suffices when all possible attempts fit in it.
    const ScratchMap = wide ? RasterRuns : PixelTiles;
    const visited = new ScratchMap(!wide && seedCount <= 25 ? Uint8Array : Uint32Array, W, H, storage);
    const owners = new ScratchMap(!wide && seedCount <= 255 ? Uint8Array : Uint32Array, W, H, storage);
    const pathTone = allowGradualShading && evidence ? new PixelTiles(Float32Array, W, H, storage) : null;
    const pathDepth = localBoundaryModel && autoScope && evidence ? new PixelTiles(Uint16Array, W, H, storage) : null;
    const traceParent = opts.debugTrace ? new PixelTiles(Uint32Array, W, H, storage) : null;
    const frontier = new PixelQueue(N, storage);
    const separateScopes = precise || !wide && seedCount > 1;
    const scopeMask = separateScopes ? new PixelTiles(Uint8Array, W, H, storage) : null;
    const scopeCoreUnion = separateScopes ? storage.array(Uint8Array, N) : null;
    let scopeHolesUnion = null;
    let clearance, shapeQueue, surfaceLinks;
    let sourceScope;
    let reflectionPeaks, reflections;
    let stamp = 0;
    function setNeighbors(p) {
      const x = p % W;
      neighbors[0] = x > 0 ? p - 1 : -1;
      neighbors[1] = x + 1 < W ? p + 1 : -1;
      neighbors[2] = p >= W ? p - W : -1;
      neighbors[3] = p + W < N ? p + W : -1;
    }
    function reject(p) {
      if (!rejected) rejected = new PixelTiles(Uint8Array, W, H, storage);
      rejected.set(p, 1);
    }

    // Test whether weak thin bridges lead to a disproportionately large lobe.
    // Image edges count as a crop, so a part that meets them is not eroded there.
    function* trimNarrowBridge(start, written, linksAcross, dimNeutral = false, pass = 'normal') {
      const radius = Math.max(1, Math.min(4, Math.round(Math.min(W, H) / 650)));
      if (written < radius * radius * 32) return written;
      if (!clearance) { clearance = new PixelTiles(Uint8Array, W, H, storage); shapeQueue = new PixelQueue(N, storage); }
      // A leak around the end of a seam puts pixels on both sides into the
      // same mask. Adjacent mask pixels across that seam are not a wide bridge.
      // Store right/down links, leaving gradual bevels connected for this test.
      if (linksAcross) {
        surfaceLinks ||= new PixelTiles(Uint8Array, W, H, storage);
        surfaceLinks.clear();
        for (let i = 0; i < written; i++) {
          if (++work % 4096 === 0) yield;
          surfaceLinks.set(frontier.get(i), 4);
        }
        for (let i = 0; i < written; i++) {
          if (++work % 4096 === 0) yield;
          const p = frontier.get(i);
          let links = 4;
          if (p % W + 1 < W && surfaceLinks.get(p + 1) && linksAcross(p, p + 1)) links |= 1;
          if (p + W < N && surfaceLinks.get(p + W) && linksAcross(p, p + W)) links |= 2;
          surfaceLinks.set(p, links);
        }
      }
      function linked(p, q) {
        if (q < 0) return false;
        if (!linksAcross) return visited.get(q) === stamp;
        const first = Math.min(p, q);
        return (surfaceLinks.get(first) & (Math.abs(q - p) === W ? 2 : 1)) !== 0;
      }
      let size = 0;
      for (let i = 0; i < written; i++) {
        if (++work % 4096 === 0) yield;
        const p = frontier.get(i);
        setNeighbors(p);
        let outer = false;
        for (let direction = 0; direction < 4; direction++) {
          const q = neighbors[direction];
          if (q >= 0 && !linked(p, q)) { outer = true; break; }
        }
        clearance.set(p, outer ? 1 : 0);
        if (outer) shapeQueue.set(size++, p);
      }
      for (let i = 0; i < size; i++) {
        if (++work % 4096 === 0) yield;
        const p = shapeQueue.get(i);
        if (clearance.get(p) >= radius) break;
        setNeighbors(p);
        for (let direction = 0; direction < 4; direction++) {
          const q = neighbors[direction];
          if (!linked(p, q) || clearance.get(q)) continue;
          clearance.set(q, clearance.get(p) + 1);
          shapeQueue.set(size++, q);
        }
      }
      let anchor = start;
      if (clearance.get(start)) {
        const sx = start % W, sy = start / W | 0;
        let best = radius * 3 + 1;
        for (let i = 0; i < written; i++) {
          if (++work % 4096 === 0) yield;
          const p = frontier.get(i);
          if (clearance.get(p)) continue;
          const distance = Math.abs(p % W - sx) + Math.abs((p / W | 0) - sy);
          if (distance < best) { best = distance; anchor = p; }
          // On folded surfaces the first interior along the traversed graph
          // is on the clicked side. Euclidean distance can cross a closed seam.
          if (linksAcross) break;
        }
        if (clearance.get(anchor)) return written;
      }
      const totalCore = written - size;
      size = 1;
      shapeQueue.set(0, anchor);
      clearance.set(anchor, 255);
      for (let i = 0; i < size; i++) {
        if (++work % 4096 === 0) yield;
        const p = shapeQueue.get(i);
        setNeighbors(p);
        for (let direction = 0; direction < 4; direction++) {
          const q = neighbors[direction];
          if (!linked(p, q) || clearance.get(q)) continue;
          clearance.set(q, 255);
          shapeQueue.set(size++, q);
        }
      }
      const competingSize = Math.max(radius * radius * 16, size * .55);
      const minorCompetition = totalCore - size <= competingSize;
      const minorCoreMinimum = Math.max(32, radius * radius * 16, size / 32);
      if (minorCompetition && (!linksAcross || pass !== 'normal' || totalCore - size < minorCoreMinimum)) return written;
      if (linksAcross) {
        // Only substantial, coherent interiors compete with the clicked face.
        // Speckles, shallow highlights, and a taper have no competing interior.
        const seedSize = size;
        // Erosion may leave only a sliver around a click on a shaded rim.
        // Keep track of nearby competing interiors only in this ambiguous case.
        if (!minorCompetition && pass === 'normal' && seedSize >= 3 && seedSize <= 4 * radius * radius) {
          // Fast links accept modest tone steps inside a broad paint surface.
          // With only a small rim to identify a side, use the native contour
          // evidence even on those steps before adopting a larger interior.
          const confirmed = (p,q,reconstruct) => linksAcross(p,q,reconstruct) &&
            (reconstruct || !evidence.baseBoundary(p,q));
          const attached = yield* trimNarrowBridge(start,written,confirmed,dimNeutral,'rim');
          if (attached < written) return attached;
          return yield* trimNarrowBridge(start,written,linksAcross,dimNeutral,'original');
        }
        // Small tips normally belong to the clicked surface. A competing interior
        // separated from it by a dark groove has no paint-level path back:
        // every route dips below the tones of both the click and that interior.
        function* separatedByGroove(begin, end) {
          const tone = p => luminance(src[4 * p], src[4 * p + 1], src[4 * p + 2]);
          let sum = 0;
          for (let i = begin; i < end; i++) {
            if (++work % 4096 === 0) yield;
            const p = shapeQueue.get(i);
            sum += tone(p);
            surfaceLinks.set(p, surfaceLinks.get(p) | 8);
          }
          const flank = Math.min(tone(start), sum / (end - begin));
          // On neutral paint a dark neighboring joint can itself have lit
          // patches. A path back to the clicked interior must remain above
          // the measured trough, allowing for native noise on its dim flank.
          const floor = flank - (dimNeutral ? 2 + Math.sqrt(flank)*.8 : trustedLimits.edge * .8);
          let tail = end, reachesInterior = false;
          for (let i = begin; i < tail && !reachesInterior; i++) {
            if (++work % 4096 === 0) yield;
            const p = shapeQueue.get(i);
            if (tone(p) < floor) continue;
            setNeighbors(p);
            for (const q of neighbors) {
              if (!linked(p, q) || (surfaceLinks.get(q) & 8) || tone(q) < floor) continue;
              if (dimNeutral && clearance.get(q) === 254) continue;
              // A separately rejected joint cannot establish the clicked surface.
              if (clearance.get(q) >= 254) { reachesInterior = true; break; }
              surfaceLinks.set(q, surfaceLinks.get(q) | 8);
              shapeQueue.set(tail++, q);
            }
          }
          for (let i = begin; i < tail; i++) {
            if (++work % 4096 === 0) yield;
            const p = shapeQueue.get(i);
            surfaceLinks.set(p, surfaceLinks.get(p) & ~8);
          }
          return !reachesInterior;
        }
        // A small neighbouring part can meet the clicked plate at a step in
        // brightness without a dark groove. Compare eroded interiors across
        // the actual photographic edge, before assigning its narrow fringe.
        // surfaceLinks already stores the graph (bits 0–2) and groove visit (3).
        const acceptedInterior = 16, detachedFace = 32;
        let detached = null, detachedCount = 0;
        function interiorAt(p) {
          const links = surfaceLinks.get(p), depth = clearance.get(p);
          return !!(links & 4) && (depth === 0 || depth >= 254 || !!(links & acceptedInterior));
        }
        function* acrossPaintEdge(begin, end) {
          const level = p => luminance(src[4*p], src[4*p+1], src[4*p+2]);
          const at = (x, y) => x < 0 || y < 0 || x >= W || y >= H ? -1 : y*W+x;
          const profiles = cardinalDirections.map(() => ({ contacts: 0, rising: 0, falling: 0 }));
          for (let i = begin; i < end; i++) {
            if (++work % 4096 === 0) yield;
            const p = shapeQueue.get(i), x = p % W, y = p / W | 0;
            for (let dir = 0; dir < cardinalDirections.length; dir++) {
              const [dx, dy] = cardinalDirections[dir], step = dx + dy*W;
              const inner = at(x-dx,y-dy), outer = at(x+dx,y+dy);
              if (inner < 0 || outer < 0 || clearance.get(inner) !== 254 || clearance.get(outer) === 254) continue;
              for (let n = 1; n <= 2*radius + 6; n++) {
                const q = at(x+n*dx,y+n*dy);
                if (q < 0 || !allowed(q)) break;
                if (!interiorAt(q) || clearance.get(q) === 254) continue;
                const far = at(x+(n+1)*dx,y+(n+1)*dy);
                if (far < 0 || !interiorAt(far) || clearance.get(far) === 254) break;
                const profile = profiles[dir];
                profile.contacts++;
                const a = level(p), b = level(q), change = b-a, contrast = Math.abs(change);
                if (contrast < Math.max(20, trustedLimits.edge * .75) ||
                    Math.max(Math.abs(a-level(inner)), Math.abs(b-level(far))) > contrast * .27) break;
                let confirmed = false, concentrated = false;
                for (let j = 0; j < n; j++) {
                  const k = p+j*step;
                  confirmed ||= evidence.baseBoundary(k,k+step);
                  if (Math.sign(change) * (level(p+Math.min(n,j+3)*step)-level(k)) > contrast*.70) concentrated = true;
                }
                if (confirmed && concentrated) {
                  if (change > 0) profile.rising++;
                  else profile.falling++;
                }
                break;
              }
            }
          }
          return profiles.some(({contacts,rising,falling}) =>
            Math.max(rising,falling) >= Math.max(2*radius+3,contacts*.7));
        }
        function* removeDetachedFringe(count) {
          if (!detached) return count;
          // Only the detected component and its near fringe are removed.
          // Other eroded interiors stay owned by their original surface.
          let head = 0;
          for (let depth = 0; depth < 2*radius+1 && head < detachedCount; depth++) {
            const stop = detachedCount;
            for (; head < stop; head++) {
              if (++work % 4096 === 0) yield;
              const p = detached.get(head);
              setNeighbors(p);
              for (const q of neighbors) {
                if (q < 0 || !linked(p,q) || (surfaceLinks.get(q) & detachedFace) ||
                    interiorAt(q) || evidence.boundary(p,q)) continue;
                surfaceLinks.set(q,surfaceLinks.get(q) | detachedFace);
                detached.set(detachedCount++,q);
              }
            }
          }
          detached.clear();
          if (surfaceLinks.get(start) & detachedFace) return count;
          let kept = 0;
          for (let i = 0; i < count; i++) {
            if (++work % 4096 === 0) yield;
            const p = frontier.get(i);
            if (surfaceLinks.get(p) & detachedFace) reject(p);
            else frontier.set(kept++,p);
          }
          if (kept < count) result.limited = true;
          return kept;
        }
        const rimCandidates = pass === 'rim' ? [] : null;
        let competingFaces = 0;
        for (let i = 0; i < written; i++) {
          if (++work % 4096 === 0) yield;
          const first = frontier.get(i);
          if (clearance.get(first)) continue;
          const begin = size;
          shapeQueue.set(size++, first);
          clearance.set(first, 254);
          let sx = 0, sy = 0, xx = 0, yy = 0, xy = 0;
          for (let head = begin; head < size; head++) {
            if (++work % 4096 === 0) yield;
            const p = shapeQueue.get(head);
            const x = p % W - first % W, y = (p / W | 0) - (first / W | 0);
            sx += x; sy += y;
            xx += x * x; yy += y * y; xy += x * y;
            setNeighbors(p);
            for (let direction = 0; direction < 4; direction++) {
              const q = neighbors[direction];
              if (!linked(p, q) || clearance.get(q)) continue;
              clearance.set(q, 254);
              shapeQueue.set(size++, q);
            }
          }
          const area = size - begin;
          // A subordinate, elongated interior can be the ridge or tip of the
          // same panel. Covariance measures its aspect in any orientation.
          const vx = xx - sx * sx / area, vy = yy - sy * sy / area, cov = xy - sx * sy / area;
          const sum = vx + vy, spread = Math.hypot(vx - vy, 2 * cov);
          const narrowFacet = area < seedSize * .3 && sum + spread > 9 * (sum - spread);
          const competing = minorCompetition
            ? area >= minorCoreMinimum && (yield* separatedByGroove(begin, size))
            : !narrowFacet && area >= Math.max(32, radius * radius * 12, seedSize * .06);
          if (!competing) {
            const separate = pass === 'normal' && !narrowFacet && area >= minorCoreMinimum &&
              (yield* acrossPaintEdge(begin, size));
            if (separate && !detached) detached = new PixelQueue(N, storage);
            for (let j = begin; j < size; j++) {
              if (++work % 4096 === 0) yield;
              const p = shapeQueue.get(j);
              if (pass === 'normal') {
                surfaceLinks.set(p, surfaceLinks.get(p) | acceptedInterior | (separate ? detachedFace : 0));
                if (separate) detached.set(detachedCount++,p);
              }
              clearance.set(p, 1);
            }
            size = begin;
          } else {
            competingFaces++;
            if (rimCandidates) rimCandidates.push([begin, size]);
          }
        }
        written = yield* removeDetachedFringe(written);
        if (size === seedSize) return written;
        // Erosion can turn a shaded flange into a tiny island. When the strict
        // contour pass could not assign it, test the actual paint between its
        // interior and a single competing face. Each step needs three adjacent
        // lanes, including a lane without a native contour. A single opening
        // in a groove or a coherent edge across the strip supplies no route.
        if (pass === 'original' && competingFaces === 1) {
          let tone = 0, rg = 0, bg = 0;
          const pending = [];
          for (let i = 0; i < seedSize; i++) {
            const p = shapeQueue.get(i), k = 4*p;
            pending.push(p);
            tone += luminance(src[k], src[k+1], src[k+2]);
            rg += src[k]-src[k+1]; bg += src[k+2]-src[k+1];
          }
          tone /= seedSize; rg /= seedSize; bg /= seedSize;
          const floor = tone - (2 + Math.sqrt(tone)*.8);
          function samePaint(p) {
            const k = 4*p, y = luminance(src[k],src[k+1],src[k+2]);
            return y >= floor && y <= tone + trustedLimits.tonal &&
              Math.max(Math.abs(src[k]-src[k+1]-rg),Math.abs(src[k+2]-src[k+1]-bg)) <= trustedLimits.chroma;
          }
          function supported(p,q) {
            const horizontal = Math.abs(q-p) === 1, normal = horizontal ? W : 1;
            if (horizontal ? p<W || p>=N-W : p%W===0 || p%W===W-1) return false;
            let openLane = false;
            for (let side = -1; side <= 1; side++) {
              const a=p+side*normal, b=q+side*normal;
              if (!linked(a,b) || !linksAcross(a,b,true) || !samePaint(a) || !samePaint(b)) return false;
              if (side && !linked(p,a) && !linked(q,b)) return false;
              if (!evidence.baseBoundary(a,b)) openLane = true;
            }
            return openLane;
          }
          const seen = new Set(pending);
          let head = 0, contacts = 0;
          for (let depth=0; depth<4*radius+4 && head<pending.length && contacts<2; depth++) {
            const stop=pending.length;
            for (; head<stop; head++) {
              if (++work % 4096 === 0) yield;
              const p=pending[head];
              setNeighbors(p);
              for (const q of neighbors) {
                if (q<0 || seen.has(q) || !supported(p,q)) continue;
                seen.add(q);
                if (clearance.get(q) === 254) contacts++;
                else pending.push(q);
              }
            }
          }
          if (contacts >= 2) {
            for (let i=seedSize; i<size; i++) {
              if (++work % 4096 === 0) yield;
              clearance.set(shapeQueue.get(i),255);
            }
          }
        }
        if (rimCandidates?.length) {
          // Choose the closest well-supported continuation from the real click.
          // Each step needs a parallel lane on the same paint. Both lanes stay
          // within the range of the two ends, so a trough separating surfaces
          // cannot act as a shortcut to the larger panel behind it.
          const reach = radius * 6 + 4;
          const sx = start % W, sy = start / W | 0;
          const distance = p => Math.abs(p % W - sx) + Math.abs((p / W | 0) - sy);
          const tone = p => luminance(src[p*4], src[p*4+1], src[p*4+2]);
          const clickTone = tone(start), noise = Math.min(12, 4 + Math.sqrt(clickTone) * .5);
          let winner, best = Infinity, second = Infinity;
          for (const [begin, end] of rimCandidates) {
            const nearby = new Set();
            let nearest = Infinity;
            for (let i = begin; i < end; i++) {
              if (++work % 4096 === 0) yield;
              const p = shapeQueue.get(i), d = distance(p);
              if (d <= reach) { nearby.add(p); nearest = Math.min(nearest, d); }
            }
            if (nearby.size < 2) continue;
            let sum = 0, samples = 0;
            for (const p of nearby) if (distance(p) <= nearest + radius) { sum += tone(p); samples++; }
            const inside = sum / samples;
            const lo = Math.min(inside, clickTone) - noise, hi = Math.max(inside, clickTone) + noise;
            const compatible = p => {
              if (p < 0 || p >= N || !surfaceLinks.get(p)) return false;
              const y = tone(p);
              return y >= lo && y <= hi;
            };
            const seen = new Set([start]), pending = [start];
            let contacts = 0, head = 0;
            for (let depth = 1; head < pending.length && depth <= reach && contacts < 2; depth++) {
              const stop = pending.length;
              for (; head < stop && contacts < 2; head++) {
                const p = pending[head];
                setNeighbors(p);
                for (const q of neighbors) {
                  if (!linked(p,q) || seen.has(q) || !compatible(q) || !linksAcross(p,q,true)) continue;
                  const acrossRow = Math.abs(q - p) === 1, normal = acrossRow ? W : 1;
                  const lane = offset => {
                    const a = p + offset * normal, b = q + offset * normal;
                    if (!acrossRow && (p / W | 0) !== (a / W | 0)) return false;
                    return compatible(a) && compatible(b) && linked(a,b) && linksAcross(a,b,true);
                  };
                  if (!lane(-1) && !lane(1)) continue;
                  seen.add(q);
                  if (nearby.has(q)) { if (++contacts >= 2) break; }
                  else if (clearance.get(q) !== 254) pending.push(q);
                }
              }
              if (contacts >= 2) {
                if (depth < best) { second = best; best = depth; winner = [begin, end]; }
                else second = Math.min(second, depth);
              }
            }
          }
          // Two equally near supported faces leave the player's click ambiguous.
          if (!winner || second - best <= radius) return written;
          for (let i = winner[0]; i < winner[1]; i++) {
            if (++work % 4096 === 0) yield;
            clearance.set(shapeQueue.get(i), 255);
          }
        }
      }
      let head = 0;
      // Reconstruct both competing interiors through the original graph.
      // An unopposed thin tip thus remains attached all the way to its end.
      for (let layer = 0; head < size && (linksAcross || layer < radius); layer++) {
        const limit = size;
        for (; head < limit; head++) {
          if (++work % 4096 === 0) yield;
          const p = shapeQueue.get(head);
          setNeighbors(p);
          for (let direction = 0; direction < 4; direction++) {
            const q = neighbors[direction];
            if (!linked(p, q) || clearance.get(q) >= 254 ||
                linksAcross && !linksAcross(p, q, true)) continue;
            clearance.set(q, clearance.get(p));
            shapeQueue.set(size++, q);
          }
        }
      }
      // The narrowed candidate must contain the user's actual clicked pixel.
      if (clearance.get(start) !== 255) return written;
      let kept = 0;
      for (let i = 0; i < written; i++) {
        if (++work % 4096 === 0) yield;
        const p = frontier.get(i);
        if (clearance.get(p) === 255) frontier.set(kept++, p);
        else reject(p);
      }
      result.limited = true;
      return kept;
    }

    // A same-colour neighbour can open through a narrow neck into a much
    // larger component. Keep the seed-side lobe when the BFS layer growth
    // shows that transition. This uses local topology and path depth instead
    // of a global pixel-count cap, so a genuinely broad face can continue.
    function* pruneSuddenLobe(start, written) {
      if (written < 128) return written;
      const layerCounts = storage.array(Uint32Array, Math.min(65536, written + 1));
      let maxDepth = 0;
      for (let i = 0; i < written; i++) {
        if (++work % 4096 === 0) yield;
        const depth = Math.min(layerCounts.length - 1, pathDepth.get(frontier.get(i)));
        layerCounts[depth]++;
        maxDepth = Math.max(maxDepth, depth);
      }
      let splitDepth = -1;
      for (let depth = 2; depth <= maxDepth; depth++) {
        const previous = layerCounts[depth - 1], current = layerCounts[depth];
        if (previous < 4 || current < Math.max(48, previous * 3)) continue;
        let seamSupport = 0;
        for (let i = 0; i < written; i++) {
          const p = frontier.get(i);
          if (pathDepth.get(p) !== depth) continue;
          setNeighbors(p);
          if (neighbors.some(q => q >= 0 && visited.get(q) === stamp && pathDepth.get(q) < depth &&
              evidence.baseBoundary && evidence.baseBoundary(p, q))) seamSupport++;
          if (seamSupport >= 2) break;
        }
        if (seamSupport >= 2 || current >= previous * 5) {
          splitDepth = depth;
          break;
        }
      }
      storage.release(layerCounts.byteLength);
      if (splitDepth < 0) return written;
      let kept = 0;
      for (let i = 0; i < written; i++) {
        if (++work % 4096 === 0) yield;
        const p = frontier.get(i);
        if (pathDepth.get(p) < splitDepth) frontier.set(kept++, p);
        else reject(p);
      }
      if (kept && pathDepth.get(start) < splitDepth) result.limited = true;
      return kept || written;
    }

    function* broadPerimeter(written) {
      if (written < N * .42) return false;
      const hits = [0, 0, 0, 0];
      for (let i = 0; i < written; i++) {
        if (++work % 4096 === 0) yield;
        const p = frontier.get(i), x = p % W;
        if (p < W) hits[0]++;
        if (p >= N - W) hits[1]++;
        if (!x) hits[2]++;
        if (x + 1 === W) hits[3]++;
      }
      return hits.every((count, i) => count >= (i < 2 ? W : H) * .36);
    }

    function hasChromaSignal(sum, rg, bg) {
      const span = Math.max(0, rg, bg) - Math.min(0, rg, bg);
      return sum >= 48 && span >= Math.max(18, sum * .22);
    }

    function chromaConfidence(sum) {
      return clamp((sum - 40) / 24, 0, 1);
    }

    // A specular strip can divide one connected shaft into two selected rails.
    // Prove paint on both sides of every run before restoring it. This pass
    // never supplies an entrance for another flood or extends the silhouette.
    function* repairScopeStructure(written, start, limits, eligibleRepair) {
      if (written < 20) return written;
      sourceScope ||= new ScratchMap(Uint8Array, W, H, storage);
      for (let i = 0; i < written; i++) {
        if (++work % 4096 === 0) yield;
        sourceScope.set(frontier.get(i), 1);
      }
      const maxGap = clamp(Math.round(Math.min(W, H) / 135), 5, 12);
      const maxJump = clamp(limits.edge * .58, 11, 18);
      const chromaTolerance = clamp(limits.edgeChroma * .57, 6, 12);
      const Y = p => luminance(src[p * 4], src[p * 4 + 1], src[p * 4 + 2]);
      const RG = p => src[p * 4] - src[p * 4 + 1];
      const BG = p => src[p * 4 + 2] - src[p * 4 + 1];
      const at = (x, y) => x < 0 || y < 0 || x >= W || y >= H ? -1 : y * W + x;
      const marked = p => p >= 0 && sourceScope.get(p) === 1;
      function strip(x, y, dx, dy) {
        const p = at(x, y), flank = at(x - dx, y - dy);
        if (!marked(p) || !marked(flank)) return 0;
        const stride = dy ? W : 1;
        let width = 0;
        for (let d = 1; d <= maxGap + 1; d++) {
          const q = at(x + d * dx, y + d * dy);
          if (q < 0) return 0;
          if (marked(q)) { width = d - 1; break; }
          if (!repairAllowed(q, sourceScope) || eligibleRepair && !eligibleRepair(q, q - stride)) return 0;
        }
        if (width < 2) return 0;
        const q = p + (width + 1) * stride;
        const endFlank = at(x + (width + 2) * dx, y + (width + 2) * dy);
        if (!marked(endFlank)) return 0;
        const left = Y(p), right = Y(q);
        if (Math.abs(left - right) > 20 || Math.abs(left - Y(flank)) > maxJump ||
            Math.abs(right - Y(endFlank)) > maxJump) return 0;
        const rg = RG(p), bg = BG(p), endRG = RG(q), endBG = BG(q);
        if (Math.max(Math.abs(rg - endRG), Math.abs(bg - endBG)) > chromaTolerance) return 0;
        let peak = Math.max(left, right), previous = left, falling = false;
        for (let d = 1; d <= width; d++) {
          const candidate = p + d * stride;
          const tone = Y(candidate), fraction = d / (width + 1);
          if (Math.abs(tone - previous) > maxJump || tone < Math.min(left, right) - 3 ||
              Math.abs(RG(candidate) - (rg + fraction * (endRG - rg))) > chromaTolerance ||
              Math.abs(BG(candidate) - (bg + fraction * (endBG - bg))) > chromaTolerance) return 0;
          if (tone < previous - 3) falling = true;
          if (falling && tone > previous + 4) return 0;
          peak = Math.max(peak, tone);
          previous = tone;
        }
        return peak >= Math.max(left, right) + 8 && Math.abs(right - previous) <= maxJump ? width : 0;
      }
      let added = 0;
      for (let i = 0; i < written; i++) {
        if (++work % 1024 === 0) yield;
        const p = frontier.get(i), x = p % W, y = p / W | 0;
        for (let axis = 0; axis < 2; axis++) {
          const dx = 1 - axis, dy = axis;
          const next = at(x + dx, y + dy);
          if (next < 0 || sourceScope.get(next)) continue;
          const width = strip(x, y, dx, dy);
          if (!width) continue;
          // Two parallel rays distinguish a continuous highlight from a
          // bright speck, a sticker or a line ending at a cutout.
          const left = strip(x - dy, y + dx, dx, dy);
          const right = strip(x + dy, y - dx, dx, dy);
          if (!left || !right || Math.max(Math.abs(left - width), Math.abs(right - width)) > 2) continue;
          const stride = axis ? W : 1;
          for (let d = 1; d <= width; d++) {
            const q = p + d * stride;
            if (sourceScope.get(q) === 2) continue;
            sourceScope.set(q, 2);
            frontier.set(written + added++, q);
          }
        }
      }
      // A terminal pixel that agrees with all three exterior samples and
      // disagrees with its sole paint neighbor is an unsupported spur.
      let kept = 0;
      const pruned = [];
      for (let i = 0; i < written; i++) {
        if (++work % 4096 === 0) yield;
        const p = frontier.get(i);
        setNeighbors(p);
        let link = -1, exterior = 0;
        // With two existing links the unsupported-spur test cannot prune p.
        if ((neighbors[0] >= 0 && neighbors[1] >= 0 && sourceScope.get(neighbors[0]) && sourceScope.get(neighbors[1])) ||
            (neighbors[2] >= 0 && neighbors[3] >= 0 && sourceScope.get(neighbors[2]) && sourceScope.get(neighbors[3]))) {
          frontier.set(kept++, p);
          continue;
        }
        if (p !== start && neighbors.every(q => q >= 0 && allowed(q))) {
          for (let direction = 0; direction < 4; direction++) {
            const q = neighbors[direction];
            if (sourceScope.get(q)) {
              if (link >= 0) { link = -1; break; }
              link = q;
            } else if (Math.abs(Y(p) - Y(q)) <= 4 &&
                       Math.abs(RG(p) - RG(q)) <= 4 && Math.abs(BG(p) - BG(q)) <= 4) exterior++;
          }
        }
        if (link >= 0 && exterior === 3 && (Math.abs(Y(p) - Y(link)) >= 14 ||
            Math.max(Math.abs(RG(p) - RG(link)), Math.abs(BG(p) - BG(link))) >= 12)) {
          sourceScope.set(p, 3);
          pruned.push(p);
          reject(p);
        } else frontier.set(kept++, p);
      }
      for (let i = 0; i < kept; i++) {
        if (++work % 4096 === 0) yield;
        sourceScope.set(frontier.get(i), 0);
      }
      // Clear pruned marks from the original scope before processing the next
      // independent seed. The stencil above still treated them as selected.
      for (const p of pruned) {
        if (++work % 4096 === 0) yield;
        sourceScope.set(p, 0);
      }
      for (let i = 0; i < added; i++) {
        if (++work % 4096 === 0) yield;
        const p = frontier.get(written + i);
        sourceScope.set(p, 0);
        frontier.set(kept++, p);
      }
      return kept;
    }

    // Distinct samples can enter the same component by different tonal paths.
    // Sorting makes the outline and edge anchors stable when pick order changes.
    for (const [packed, starts] of Array.from(seedGroups).sort((a, b) => a[0] - b[0])) {
      starts.sort((a, b) => a - b);
      const ref = toRgb(packed), refY = luminance(ref.r, ref.g, ref.b);
      const refRG = ref.r - ref.g, refBG = ref.b - ref.g;
      const refSum = ref.r + ref.g + ref.b;
      const refChroma = Math.max(ref.r, ref.g, ref.b) - Math.min(ref.r, ref.g, ref.b);
      // A wide search can start a new component without ever crossing its seam.
      // Distance to the sampled pigment ray discounts changes in pigment strength.
      const checkHue = !precise && (hue < sat || independent && hue === 0) && refChroma >= 8;
      const hueBand = (5 + 75 * hue) * (Math.abs(refRG) + Math.abs(refBG));
      const weakTint = refChroma <= Math.max(25, refY * .22);
      // The ordinary colour window on dim, weakly tinted paint can include a
      // joint at half the sampled light level. Its boundary needs independent
      // spatial evidence before starting another connected run.
      const ambiguousShade = weakTint && refY > trustedLimits.tonal && refY * .5 < trustedLimits.tonal;
      const protectField = field && field.distinct(refY, refRG, refBG);
      const protectCastShade = protectField && field.opposesTint(refRG, refBG);
      const useRelativeChroma = evidence && refY <= 96 && hasChromaSignal(refSum, refRG, refBG);
      const relativeRG = useRelativeChroma ? refRG / refSum : 0;
      const relativeBG = useRelativeChroma ? refBG / refSum : 0;
      // A few RGB levels of quantization matter more on a dark sample. Allow
      // a bounded ratio error only while both pixels still carry chroma.
      const relativeBand = (.04 + .075 * (independent ? sat : trustedSat) + .03 * clamp((144 - refSum) / 56, 0, 1)) * chromaConfidence(refSum);
      const neighborBand = .04 + .10 * (independent ? hue : trustedHue);
      const shadeAllowance = independent ? Math.min(1, light / .4) : 1;
      const preciseHue = precise ? rgbToHsl(ref.r, ref.g, ref.b).h : 0;
      const preciseHueLimit = hueToleranceRange(hue);
      // Give a continuous shade path more headroom, but keep its ceiling tied
      // to the slider. The allowance vanishes at 0 and rejoins the curve at 100.
      const shadeExtra = allowGradualShading && light < 1 ? Math.min(86 * light, 68 * (1 - light)) : 0;
      // When explicitly recovering edges from pale paint, a smooth descent
      // into a near-black part must not make that part an opaque flood seed.
      const paleEdgeGuard = precise && opts.edgeExpand > 0 && refY >= 128 && refChroma <= refY * .24;
      const darkFloor = paleEdgeGuard ? Math.min(90, refY * .50) : 0;
      function preciseCandidate(p, y, rg, bg, limits, confidence, fromY, travel) {
        if (!allowed(p) || opts.coreWeights && !opts.coreWeights[p]) return false;
        if (y < darkFloor) return false;
        const difference = Math.abs(y - refY), tonal = limits.tonal * confidence;
        if (difference > tonal && (fromY == null || Math.abs(fromY - y) > Math.min(8, limits.edge * .5) ||
            Math.max(difference, travel) > tonal + shadeExtra * confidence)) return false;
        const span = Math.max(0, rg, bg) - Math.min(0, rg, bg);
        // On a pale neutral surface, hue can swing while the RGB pigment
        // differences are only a few levels. Keep the pigment test below,
        // and still honor an explicit hue-zero constraint.
        const reliableHue = hue === 0 || !paleEdgeGuard || (refChroma >= refY * .20 && span >= y * .15);
        if (reliableHue && refChroma >= 8 && span >= 5 && preciseHueLimit < .5) {
          const k = 4 * p;
          const dh = Math.abs(rgbToHsl(src[k], src[k + 1], src[k + 2], hsl).h - preciseHue);
          if (Math.min(dh, 1 - dh) > preciseHueLimit) return false;
        }
        // Multiplicative shadow lowers the pigment signal with luminance;
        // additive highlights keep that signal unchanged. Keep either on the
        // same seed pigment, without letting many tiny steps shift the hue.
        const scale = (y + 8) / (refY + 8);
        const signal = Math.min(Math.max(Math.abs(rg - refRG), Math.abs(bg - refBG)),
          Math.max(Math.abs(rg - refRG * scale), Math.abs(bg - refBG * scale)));
        return signal <= limits.chroma * confidence;
      }
      function preciseRepair(p, anchor) {
        if (anchor != null && evidence?.boundary(anchor, p)) return false;
        const k = 4 * p;
        return preciseCandidate(p, sourceLevel(p), src[k] - src[k+1], src[k+2] - src[k+1], requestedLimits, 1);
      }
      // A specular highlight adds light while retaining the tint direction.
      const referenceChroma2 = refRG * refRG + refBG * refBG;
      const quantizationMargin = 3 * Math.sqrt(referenceChroma2);
      function matchesBrightReflection(y, rg, bg, limits) {
        if (y - refY <= limits.tonal * .88) return false;
        const projection = (rg * refRG + bg * refBG) / referenceChroma2;
        return projection >= .05 && projection <= 1.15 &&
          Math.max(Math.abs(rg - projection * refRG), Math.abs(bg - projection * refBG)) <= 6;
      }
      // Shade scales the pigment signal. A neutral reflection can also raise
      // all three channels. Both change RGB/sum, but preserve the direction
      // of (R-G,B-G). Require an actual smooth surface leading to the pixel.
      const sourceLevel = p => luminance(src[4*p], src[4*p+1], src[4*p+2]);
      function followsPigmentRamp(p, q, py, qy, qrg, qbg, limits) {
        const slope = qy - py;
        const chroma = Math.max(0, qrg, qbg) - Math.min(0, qrg, qbg);
        if (chroma < Math.max(28, qy * .32) || Math.abs(slope) > limits.edge * .53) return false;
        const projection = qrg * refRG + qbg * refBG;
        if (projection <= 0 || Math.abs(qrg * refBG - qbg * refRG) >
            projection * (.22 + .23 * trustedHue) + quantizationMargin) return false;
        const step = q - p, alongX = Math.abs(step) === 1;
        const axis = alongX ? p % W : Math.floor(p / W), span = alongX ? W : H;
        const across = alongX ? W : 1;
        const side = alongX ? Math.floor(p / W) : p % W, breadth = alongX ? H : W;
        if ((step > 0 ? axis < 1 : axis >= span - 1) || !allowed(p-step)) return false;
        const preceding = py - sourceLevel(p-step);
        if (Math.abs(slope - preceding) > 5 + Math.abs(preceding) * .45) return false;
        for (const sign of [-1, 1]) {
          if (side + sign < 0 || side + sign >= breadth) continue;
          const a = p + sign * across, b = q + sign * across;
          if (!allowed(a) || !allowed(b) || evidence.boundary(a, b) ||
              evidence.boundary(p, a) || Math.abs(sourceLevel(a) - py) > 9) continue;
          const bk = 4*b, ak = 4*a;
          const delta = Math.max(Math.abs(src[bk] - src[ak]), Math.abs(src[bk+1] - src[ak+1]),
            Math.abs(src[bk+2] - src[ak+2]));
          if (delta <= limits.edge && Math.abs(sourceLevel(b) - sourceLevel(a) - slope) <= 6) return true;
        }
        return false;
      }
      // Every extra link must pass the lighting and contour checks, even when
      // it returns to the original seed colour beyond a bright or dark band.
      function* extendPigmentRamp(written, limits) {
        if (refChroma < Math.max(32, refY * .32) || written < 24) return written;
        let total = written;
        for (let i = 0; i < total; i++) {
          if (++work % 4096 === 0) yield;
          const p = frontier.get(i), k = 4*p, py = sourceLevel(p);
          setNeighbors(p);
          for (const q of neighbors) {
            if (q < 0 || visited.get(q) === stamp || !allowed(q) || rejected?.get(q)) continue;
            const j = 4*q, qy = sourceLevel(q);
            const rg = src[j] - src[j+1], bg = src[j+2] - src[j+1];
            if (!followsPigmentRamp(p, q, py, qy, rg, bg, limits) ||
                !canCross(p, py, src[k]-src[k+1], src[k+2]-src[k+1], q, qy, rg, bg, limits, false)) continue;
            visited.set(q, stamp);
            if (traceParent) traceParent.set(q, p);
            pathDepth.set(q, Math.min(65535, pathDepth.get(p) + 1));
            pathTone.set(q, pathTone.get(p) + Math.abs(qy - py));
            frontier.set(total++, q);
          }
        }
        return total;
      }
      function matchesSeedHue(rg, bg, confidence) {
        return Math.abs(rg * refBG - bg * refRG) <= hueBand * confidence &&
          (rg * refRG + bg * refBG >= 0 ||
           Math.max(Math.abs(rg - refRG), Math.abs(bg - refBG)) <= (5 + 75 * hue) * confidence);
      }
      function foreignPigment(y, chroma, paintChroma) {
        return evidence && weakTint && chroma >= 28 &&
          chroma - paintChroma > 8 + 10 * trustedSat + Math.max(0, y - refY) * .25;
      }
      function eligible(p, y, rg, bg, relative, confidence, limits) {
        if ((opts.coreWeights && !opts.coreWeights[p]) || !allowed(p)) return false;
        if (Math.abs(y - refY) > limits.tonal * confidence) return false;
        if (checkHue && !matchesSeedHue(rg, bg, confidence)) return false;
        if (relative) {
          if (!useRelativeChroma) return false;
          const sum = 3 * src[p * 4 + 1] + rg + bg;
          if (!hasChromaSignal(sum, rg, bg)) return false;
          const distance = Math.max(Math.abs(rg / sum - relativeRG), Math.abs(bg / sum - relativeBG));
          if (distance > relativeBand * chromaConfidence(sum) * confidence) return false;
        }
        // An absolute tolerance can encompass black when the sampled paint is
        // dark. Neutral paint also needs a relative reference floor; saturated
        // paint already has stronger chromatic evidence and keeps its shadows.
        if(evidence&&refChroma<=20&&y<refY*(.40-.12*trustedC))return false;
        const chroma = Math.max(0, rg, bg) - Math.min(0, rg, bg);
        // A lightly tinted sample should not acquire a stronger pigment in
        // shade, even where each of the intervening channel steps is small.
        const paintChroma = refChroma * Math.min(1, y / Math.max(refY, 1));
        if (foreignPigment(y, chroma, paintChroma)) return false;
        const neutralLight = independent && limits === requestedLimits ? light : trustedLight;
        return !(refChroma >= 4 && refChroma <= 28 && chroma <= 2 && y < refY - 24 - 18 * neutralLight);
      }
      function supportedNeutralStep(q, qy, qrg, qbg, limits) {
        // Chroma subsampling can flip a pale surface's tint without a step in
        // illumination. Require two already reached neighbours to predict the
        // candidate's light level. The original sample still bounds its tint.
        if (!localBoundaryModel || !allowGradualShading || !weakTint || refY < 105 ||
            Math.max(0,qrg,qbg)-Math.min(0,qrg,qbg) > Math.min(26, refChroma + limits.edgeChroma) ||
            Math.abs(qy-refY) > limits.tonal) return false;
        const x=q%W, y=q/W|0;
        let votes=0;
        for(const [dx,dy] of cardinalDirections) {
          const nx=x+dx, ny=y+dy, fx=nx+dx, fy=ny+dy;
          if(fx<0 || fy<0 || fx>=W || fy>=H) continue;
          const near=ny*W+nx, far=fy*W+fx;
          if(visited.get(near)!==stamp || visited.get(far)!==stamp || evidence.boundary(near,q)) continue;
          const nk=4*near, fk=4*far;
          const nearY=luminance(src[nk],src[nk+1],src[nk+2]);
          const farY=luminance(src[fk],src[fk+1],src[fk+2]);
          const slope=clamp(nearY-farY,-8,8);
          const residual = 6 + Math.min(6, 3*Math.abs(slope));
          if(Math.abs(qy-nearY-slope)<=residual && Math.abs(qy-nearY)<=14 && ++votes===2) return true;
        }
        return false;
      }
      // A photographed boundary may span several pixels, with no single
      // forbidden step. Two parallel profiles must have stable, distinct
      // flanks and a concentrated slope of the same sign between them.
      function crossesSoftBoundary(p, q, py, qy) {
        if (Math.abs(qy - py) < 7) return false;
        const start = Math.min(p, q), stride = Math.abs(q - p), vertical = stride === W;
        const x = start % W, y = start / W | 0;
        const axis = vertical ? y : x, extent = vertical ? H : W;
        if (axis < 3 || axis + 4 >= extent) return false;
        const tangent = vertical ? 1 : W, side = vertical ? x : y, span = vertical ? W : H;
        const sign = Math.sign(q > p ? qy - py : py - qy);
        let votes = 0;
        for (let offset = -1; offset <= 1; offset++) {
          if (side + offset < 0 || side + offset >= span) continue;
          const at = start + offset * tangent;
          let supported = true;
          for (let i = -3; i <= 4; i++) if (!allowed(at + i * stride)) { supported = false; break; }
          if (!supported) continue;
          const left = sourceLevel(at - 2 * stride), right = sourceLevel(at + 3 * stride);
          const farLeft = sourceLevel(at - 3 * stride), farRight = sourceLevel(at + 4 * stride);
          const contrast = sign * (right + farRight - left - farLeft) * .5;
          if (contrast >= 54 && sign * (sourceLevel(at + stride) - sourceLevel(at)) >= 5 &&
              sign * (sourceLevel(at + 2 * stride) - sourceLevel(at - stride)) >= contrast * .46 &&
              sign * (right - left) >= contrast * .78 &&
              Math.max(Math.abs(farLeft - left), Math.abs(right - farRight)) < contrast * .33 &&
              ++votes === 2) return true;
        }
        return false;
      }
      function canCross(p, py, prg, pbg, q, qy, qrg, qbg, limits, wholePart, growing = false) {
        if (precise && !wholePart && evidence?.boundary(p, q)) return false;
        if (checkHue && !matchesSeedHue(qrg, qbg, 1)) return false;
        const chromaStep=Math.max(Math.abs(qrg-prg),Math.abs(qbg-pbg));
        if (chromaStep > limits.edgeChroma && (!growing || chromaStep > limits.edgeChroma*1.8 ||
            !supportedNeutralStep(q,qy,qrg,qbg,limits))) return false;
        if (protectField && !(edits && edits.get(q)===1) && !seedSupport?.get(q) &&
            (field.contains(q, qy, qrg, qbg) || (!wholePart && protectCastShade && field.shaded(q, qrg, qbg)))) {
          result.limited = true;
          return false;
        }
        const jump = Math.abs(qy - py);
        if (growing && !wholePart && localBoundaryModel && allowGradualShading && ambiguousShade &&
            crossesSoftBoundary(p, q, py, qy)) return false;
        if (jump > limits.edge && (!evidence || jump > limits.edge + 18 ||
            Math.abs(evidence.tone(q, refY) - evidence.tone(p, refY)) > limits.edge)) return false;
        if (!evidence) return true;
        const px = p % W, pyIndex = (p / W) | 0;
        const qx = q % W, qyIndex = (q / W) | 0;
        const dx = qx - px, dy = qyIndex - pyIndex;
        let localSeam = false;
        if (jump >= 2.5 && localBoundaryModel && Math.abs(dx) + Math.abs(dy) === 1) {
          const before = px - dx >= 0 && px - dx < W && pyIndex - dy >= 0 && pyIndex - dy < H
            ? (pyIndex - dy) * W + px - dx : -1;
          const after = qx + dx >= 0 && qx + dx < W && qyIndex + dy >= 0 && qyIndex + dy < H
            ? (qyIndex + dy) * W + qx + dx : -1;
          if (before >= 0 && after >= 0 && allowed(before) && allowed(after)) {
            const yBefore = luminance(src[before * 4], src[before * 4 + 1], src[before * 4 + 2]);
            const yAfter = luminance(src[after * 4], src[after * 4 + 1], src[after * 4 + 2]);
            const cross = qy - py;
            const left = py - yBefore, right = yAfter - qy;
            const concentrated = Math.abs(cross) >= 2.5 &&
              Math.abs(cross) >= Math.max(Math.abs(left), Math.abs(right)) * 1.55 + 1;
            if (concentrated) {
              let support = 0;
              for (const offset of [-2, -1, 1, 2]) {
                const tx = px - dy * offset, ty = pyIndex + dx * offset;
                const ux = qx - dy * offset, uy = qyIndex + dx * offset;
                if (tx < 0 || ty < 0 || ux < 0 || uy < 0 || tx >= W || ty >= H || ux >= W || uy >= H) continue;
                const a = ty * W + tx, b = uy * W + ux;
                if (!allowed(a) || !allowed(b)) continue;
                const tangentJump = luminance(src[b * 4], src[b * 4 + 1], src[b * 4 + 2]) -
                  luminance(src[a * 4], src[a * 4 + 1], src[a * 4 + 2]);
                if (tangentJump * cross > 0 && Math.abs(tangentJump) >= Math.max(2, Math.abs(cross) * .42)) support++;
              }
              localSeam = support >= 2;
            }
          }
        }
        const structuralBoundary = evidence.boundary(p, q) || localSeam;
        if (trace && structuralBoundary && !trace.firstBoundary) {
          const path = [q, p];
          let cursor = p;
          while (traceParent && path.length < 64) {
            const parent = traceParent.get(cursor);
            if (parent === cursor) break;
            path.push(parent);
            cursor = parent;
          }
          trace.firstBoundary = { from: p, to: q, path: path.reverse(), blocked: !!(!wholePart || !evidence.baseBoundary || evidence.baseBoundary(p, q)),
            kind: evidence.baseBoundary && evidence.baseBoundary(p, q) ? 'hard' : 'local' };
        }
        if (!structuralBoundary) return true;
        // Explicit whole-part expansion may cross a soft fold that is not a
        // confirmed seam. Hard contours continue to stop the flood.
        return !!(wholePart && evidence.baseBoundary && !evidence.baseBoundary(p, q) &&
          jump <= limits.edge * .82 &&
          Math.max(Math.abs(qrg - prg), Math.abs(qbg - pbg)) <= limits.edgeChroma * .82);
      }
      function inwardSeedNeighbor(p, limits, stranded) {
        // A stranded click may be a JPEG colour outlier or the bright lip of
        // a silhouette. Establish an interior from a small two-dimensional
        // patch before handing back to ordinary four-connected growth.
        if (!localBoundaryModel || !allowGradualShading || !autoScope || refY < 125 || !weakTint) return -1;
        const px=p%W, py=p/W|0, k=p*4;
        const Y=q=>luminance(src[4*q],src[4*q+1],src[4*q+2]);
        const at=(x,y)=>x<0 || y<0 || x>=W || y>=H ? -1 : y*W+x;
        const center=Y(p), rg=src[k]-src[k+1], bg=src[k+2]-src[k+1];
        const colorOutlier=stranded && Math.max(Math.abs(rg-refRG),Math.abs(bg-refBG)) > limits.edgeChroma*.70;
        const brightLip=trust && center>=205 && Math.max(Math.abs(rg),Math.abs(bg))<=12;
        if (!colorOutlier && !brightLip) return -1;
        let best=-1, bestCost=Infinity;
        for(const [dx,dy] of cardinalDirections) {
          const q=at(px+dx,py+dy);
          if(q<0 || visited.get(q)===stamp || !allowed(q)) continue;
          const level=Y(q);
          let rim=false;
          if(brightLip && center>level) {
            for(let n=1;n<=5;n++) {
              const back=at(px-dx*n,py-dy*n);
              if(back<0) break;
              if(trust[back]===2 && center-Y(back)>=65) { rim=true; break; }
            }
            if(rim) rim=[-1,1].every(sign=>[-2,-1,0,1,2].some(n=>{
              const edge=at(px+dx*n-dy*sign,py+dy*n+dx*sign);
              if(edge<0 || !allowed(edge) || Math.abs(Y(edge)-center)>16) return false;
              const ex=edge%W, ey=edge/W|0;
              return [2,3,4,5].some(d=>{
                const back=at(ex-dx*d,ey-dy*d);
                return back>=0 && trust[back]===2 && center-Y(back)>=65;
              });
            }));
          }
          if(!rim && (!colorOutlier || Math.abs(center-level)>16 || evidence.boundary(p,q))) continue;
          if(rim && (center-level > limits.edge*1.6 || level < refY-limits.tonal*.6)) continue;
          if (rim && (!stranded || center-refY<8)) {
            const next=at(px+2*dx,py+2*dy);
            // A printed white stripe beside flat gray paint has one abrupt
            // step. A highlight on the paint itself also falls on its inside.
            if(next<0 || level-Y(next)<Math.max(4,(center-level)*.18)) continue;
          }
          // The first pixel, the next row and both flanks must all have the
          // clicked paint's tint, with no sustained tone step inside the patch.
          let cost=0, coherent=true;
          for(const [d,s] of [[1,0],[2,0],[3,0],[2,-1],[2,1]]) {
            const a=at(px+dx*d-dy*s,py+dy*d+dx*s);
            if(a<0 || !allowed(a)) {coherent=false;break;}
            const j=a*4, ad=Y(a);
            const tintDiff=Math.max(Math.abs(src[j]-src[j+1]-refRG),Math.abs(src[j+2]-src[j+1]-refBG));
            if(tintDiff>limits.edgeChroma*.85 || Math.abs(ad-level)>limits.edge*.72 || Math.abs(ad-refY)>limits.tonal) {
              coherent=false;break;
            }
            cost+=Math.abs(ad-level)+tintDiff;
          }
          if(coherent && cost<bestCost) {bestCost=cost;best=q;}
        }
        return best;
      }
      function* expand(start, confidence, limits, wholePart, reflectionAnchor) {
        const legacyDrift = limits.tonal * 1.7 + Math.min(30, refY * .25);
        const driftLimit = shadeAllowance === 1 ? legacyDrift : limits.tonal + shadeAllowance * (legacyDrift - limits.tonal);
        stamp++;
        let read = 0, written = 1;
        visited.set(start, stamp);
        if (pathTone) pathTone.set(start, 0);
        if (pathDepth) pathDepth.set(start, 0);
        if (traceParent) traceParent.set(start, start);
        frontier.set(0, start);
        // Keep a clipped highlight attached to the clicked pixel. The sampler
        // has already verified a short monotonic path to this nearby source
        // sample, so it can support the first flood without moving its origin.
        if (!precise && reflectionAnchor) {
          const sx = start % W, sy = start / W | 0;
          const ax = reflectionAnchor.x | 0, ay = reflectionAnchor.y | 0;
          const distance = Math.max(Math.abs(ax - sx), Math.abs(ay - sy));
          const dx = Math.sign(ax - sx), dy = Math.sign(ay - sy);
          if (distance > 0 && distance <= 6) {
            for (let step = 1; step <= distance; step++) {
              const qx = sx + dx * step, qy = sy + dy * step;
              if (qx < 0 || qy < 0 || qx >= W || qy >= H) break;
              const q = qy * W + qx;
              if (!allowed(q) || (opts.coreWeights && !opts.coreWeights[q])) break;
              visited.set(q, stamp);
              if (traceParent) traceParent.set(q, step === 1 ? start : frontier.get(written - 1));
              if (pathDepth) pathDepth.set(q, step);
              frontier.set(written++, q);
            }
          }
        }
        while (read < written) {
          if (++work % 4096 === 0) yield;
          const p = frontier.get(read++), k = p * 4;
          const py = luminance(src[k], src[k + 1], src[k + 2]);
          const prg = src[k] - src[k + 1], pbg = src[k + 2] - src[k + 1];
          setNeighbors(p);
          for (let direction = 0; direction < 4; direction++) {
            const q = neighbors[direction];
            if (q < 0 || visited.get(q) === stamp) continue;
            const j = q * 4;
            const qy = luminance(src[j], src[j + 1], src[j + 2]);
            const qrg = src[j] - src[j + 1], qbg = src[j + 2] - src[j + 1];
            const relative = Math.max(Math.abs(qrg - refRG), Math.abs(qbg - refBG)) > limits.chroma * confidence;
            const travel = precise && pathTone ? pathTone.get(p) + Math.abs(qy - py) : 0;
            let candidate = precise ? preciseCandidate(q, qy, qrg, qbg, limits, confidence, pathTone ? py : null, travel) :
              eligible(q, qy, qrg, qbg, relative, confidence, limits);
            if (!precise && !candidate && allowGradualShading && evidence && allowed(q) && !evidence.boundary(p, q) &&
                Math.abs(qy - py) <= limits.edge * .65 &&
                Math.max(Math.abs(qrg - prg), Math.abs(qbg - pbg)) <= limits.edgeChroma * .9) {
              // Permit a bounded, smooth shade ramp to continue past the
              // original sample tone. The accumulated path cost prevents a
              // gradual backdrop from becoming an unlimited bridge.
              const drift = pathTone.get(p) + Math.abs(qy - py);
              let tangent = 0;
              const px = p % W, pyIndex = (p / W) | 0;
              const qx = q % W, qyIndex = (q / W) | 0;
              const dx = qx - px, dy = qyIndex - pyIndex;
              for (const offset of [-1, 1]) {
                const tx = px - dy * offset, ty = pyIndex + dx * offset;
                const ux = qx - dy * offset, uy = qyIndex + dx * offset;
                if (tx < 0 || ty < 0 || ux < 0 || uy < 0 || tx >= W || ty >= H || ux >= W || uy >= H) continue;
                const a = ty * W + tx, b = uy * W + ux;
                if (visited.get(a) !== stamp || !allowed(b)) continue;
                const ak = a * 4, bk = b * 4;
                if (Math.abs(luminance(src[ak], src[ak + 1], src[ak + 2]) - luminance(src[bk], src[bk + 1], src[bk + 2])) <= limits.edge * .8 &&
                    Math.max(Math.abs(src[ak] - src[ak + 1] - (src[bk] - src[bk + 1])),
                      Math.abs(src[ak + 2] - src[ak + 1] - (src[bk + 2] - src[bk + 1]))) <= limits.edgeChroma) tangent++;
              }
              const brightReflection = refChroma >= 24 && matchesBrightReflection(qy, qrg, qbg, limits);
              const qSum = 3 * src[j + 1] + qrg + qbg;
              const hueConsistent = !useRelativeChroma || (hasChromaSignal(qSum, qrg, qbg) &&
                Math.max(Math.abs(qrg / qSum - relativeRG), Math.abs(qbg / qSum - relativeBG)) <= relativeBand * 1.5);
              const qChroma = Math.max(src[j], src[j + 1], src[j + 2]) - Math.min(src[j], src[j + 1], src[j + 2]);
              const expectedChroma = refChroma * Math.min(1, qy / Math.max(refY, 1));
              const chromaConsistent = refChroma < 24
                ? !independent || !foreignPigment(qy, qChroma, expectedChroma)
                : Math.abs(qChroma - expectedChroma) <= 12 + refChroma * .12;
              const next = qx + dx >= 0 && qx + dx < W && qyIndex + dy >= 0 && qyIndex + dy < H
                ? (qyIndex + dy) * W + qx + dx : -1;
              const silhouetteAhead = next >= 0 && allowed(next) && visited.get(next) !== stamp &&
                Math.abs(luminance(src[next * 4], src[next * 4 + 1], src[next * 4 + 2]) - qy) > limits.edge * .7;
              candidate = !brightReflection && hueConsistent && chromaConsistent && tangent >= 1 &&
                !silhouetteAhead && drift <= driftLimit && Math.abs(qy - refY) <= driftLimit;
            }
            if (!candidate) continue;
            if (!precise && relative) {
              const parentSum = 3 * src[k + 1] + prg + pbg;
              const nextSum = 3 * src[j + 1] + qrg + qbg;
              if (!hasChromaSignal(parentSum, prg, pbg) ||
                  Math.max(Math.abs(qrg / nextSum - prg / parentSum), Math.abs(qbg / nextSum - pbg / parentSum)) >
                    neighborBand * confidence) continue;
            }
            if (!canCross(p, py, prg, pbg, q, qy, qrg, qbg, limits, wholePart, true)) continue;
            visited.set(q, stamp);
            if (traceParent) traceParent.set(q, p);
            if (pathTone) pathTone.set(q, pathTone.get(p) + Math.abs(qy - py));
            if (pathDepth) pathDepth.set(q, Math.min(65535, pathDepth.get(p) + 1));
            frontier.set(written++, q);
          }
          if (!precise && p===start && confidence===1 && !reflectionAnchor && !wholePart) {
            const q=inwardSeedNeighbor(start,limits,written===1);
            if(q>=0) {
              visited.set(q,stamp);
              if(pathTone) pathTone.set(q,Math.abs(luminance(src[4*q],src[4*q+1],src[4*q+2])-py));
              if(pathDepth) pathDepth.set(q,1);
              if(traceParent) traceParent.set(q,start);
              frontier.set(written++,q);
            }
          }
        }
        return written;
      }
      // Continue paint on the other side of a narrow, dark engraved line.
      // These are explicit jumps between matching flanks: dark pixels never
      // enter the queue or become stepping stones for the normal growth.
      function* continueAcrossGrooves(written) {
        const startCount = written;
        const at = (x, y) => x >= 0 && x < W && y >= 0 && y < H ? y * W + x : -1;
        const paintAt = p => p >= 0 && !rejected?.get(p) && !isFieldPixel(p) && preciseRepair(p);
        const nearFlank = p => {
          if (!paintAt(p)) return false;
          const k = 4 * p, tone = sourceLevel(p);
          return Math.abs(tone - refY) <= 26 &&
            Math.max(Math.abs(src[k] - src[k + 1] - refRG), Math.abs(src[k + 2] - src[k + 1] - refBG)) <= 16;
        };
        function ridge(x, y, dx, dy) {
          const from = at(x, y);
          if (!nearFlank(from)) return -1;
          const fromY = sourceLevel(from);
          let deepest = 255;
          for (let step = 1; step <= 4; step++) {
            const q = at(x + dx * step, y + dy * step);
            if (q < 0 || !readable(q) || edits?.get(q) === 2) return -1;
            const level = sourceLevel(q);
            if (level <= Math.min(darkFloor, fromY - 42)) {
              deepest = Math.min(deepest, level);
              continue;
            }
            if (step === 1 || level - deepest < 42 || !nearFlank(q) || Math.abs(level - fromY) > 23 ||
                !nearFlank(at(x + dx * (step + 1), y + dy * (step + 1)))) return -1;
            return q;
          }
          return -1;
        }
        stamp++;
        for (let i = 0; i < written; i++) {
          if (++work % 4096 === 0) yield;
          visited.set(frontier.get(i), stamp);
        }
        for (let i = 0; i < written; i++) {
          if (++work % 4096 === 0) yield;
          const p = frontier.get(i), x = p % W, y = p / W | 0;
          const py = sourceLevel(p), k = 4 * p;
          for (const [dx, dy] of cardinalDirections) {
            const next = at(x + dx, y + dy);
            if (next < 0 || visited.get(next) === stamp) continue;
            if (i >= startCount && paintAt(next)) {
              const j = 4 * next;
              if (canCross(p, py, src[k] - src[k + 1], src[k + 2] - src[k + 1],
                  next, sourceLevel(next), src[j] - src[j + 1], src[j + 2] - src[j + 1], requestedLimits, false, true)) {
                visited.set(next, stamp); frontier.set(written++, next);
              }
              continue;
            }
            if (sourceLevel(next) >= darkFloor || !nearFlank(p)) continue;
            const q = ridge(x, y, dx, dy);
            if (q < 0 || visited.get(q) === stamp) continue;
            const supported = [-1, 1].some(side => [-1, 0, 1].some(along => {
              const flank = ridge(x - dy * side + dx * along, y + dx * side + dy * along, dx, dy);
              return flank >= 0 && Math.abs((flank % W - q % W) * dx + ((flank / W | 0) - (q / W | 0)) * dy) <= 1;
            }));
            if (supported) { visited.set(q, stamp); frontier.set(written++, q); }
          }
        }
        return written;
      }

      // Four-connectivity keeps a diagonal corner contact from joining two
      // panels, but leaves one-pixel slanted printing disconnected. Continue
      // only a narrow, contrasting stroke. Added pixels never seed a panel flood.
      function* extendThinStroke(start, written, limits) {
        const band = Math.min(24, limits.edgeChroma);
        const distance = p => Math.max(Math.abs(src[4 * p] - ref.r),
          Math.abs(src[4 * p + 1] - ref.g), Math.abs(src[4 * p + 2] - ref.b));
        function ink(p) {
          if (distance(p) > band || rejected?.get(p) || isFieldPixel(p)) return false;
          const k = 4 * p, rg = src[k] - src[k + 1], bg = src[k + 2] - src[k + 1];
          const relative = Math.max(Math.abs(rg - refRG), Math.abs(bg - refBG)) > limits.chroma;
          return eligible(p, sourceLevel(p), rg, bg, relative, 1, limits);
        }
        const at = (x, y) => x < 0 || y < 0 || x >= W || y >= H ? -1 : y * W + x;
        function contrast(p) {
          if (p < 0 || exclusion?.[p] || (opts.restrict && !region[p]) || edits?.get(p) === 2) return 0;
          // An alpha boundary contributes shape, never a hidden RGB sample.
          return src[4 * p + 3] < alphaMin ? 255 : distance(p);
        }
        function narrow(p) {
          const x = p % W, y = p / W | 0;
          let same = 0, exterior = 0;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const q = at(x + dx, y + dy);
            if (q < 0) continue;
            if (ink(q)) {
              if (++same > 3) return false;
            } else if (contrast(q) > band * 1.5) exterior++;
          }
          return same > 0 && exterior >= 2;
        }
        if (!ink(start) || !narrow(start)) return written;
        const traced = new PixelTiles(Uint8Array, W, H, storage), stroke = new PixelQueue(N, storage);
        traced.set(start, 1);
        stroke.set(0, start);
        let length = 1;
        for (let i = 0; i < length; i++) {
          if (++work % 4096 === 0) yield;
          const p = stroke.get(i), x = p % W, y = p / W | 0;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const q = at(x + dx, y + dy);
            if (q < 0 || traced.get(q) || !ink(q) || !narrow(q)) continue;
            if (dx && dy) {
              const flank = Math.min(contrast(p + dx), contrast(p + dy * W));
              if (flank <= Math.max(band * 1.5, 3 * Math.max(distance(p), distance(q)))) continue;
              // Either end must continue forward along the digital stroke.
              // Two same-colour specks touching only at a corner are insufficient.
              const continuation = [at(x - dx, y - dy), at(x - dx, y), at(x, y - dy),
                at(x + 2 * dx, y + 2 * dy), at(x + 2 * dx, y + dy), at(x + dx, y + 2 * dy)];
              if (!continuation.some(r => r >= 0 && ink(r))) continue;
            } else if (evidence?.boundary(p, q)) continue;
            traced.set(q, 1);
            stroke.set(length++, q);
            if (visited.get(q) !== stamp) {
              visited.set(q, stamp);
              if (traceParent) traceParent.set(q, p);
              frontier.set(written++, q);
            }
          }
        }
        stroke.clear();
        traced.clear();
        return written;
      }
      function* collectReflections(written, limits, owner) {
        let total = written;
        // This traversal can trace the highlight uphill from the confirmed
        // core. It never relays another ordinary flood over a bright ridge.
        for (let i = 0; i < total; i++) {
          if (++work % 4096 === 0) yield;
          const p = frontier.get(i), k = p * 4;
          const py = luminance(src[k], src[k + 1], src[k + 2]);
          if (py < refY + limits.tonal * .88 - limits.edge - 18) continue;
          const peak = i < written ? py : reflectionPeaks.get(p);
          const prg = src[k] - src[k + 1], pbg = src[k + 2] - src[k + 1];
          setNeighbors(p);
          for (let direction = 0; direction < 4; direction++) {
            const q = neighbors[direction];
            if (q < 0 || visited.get(q) === stamp || !allowed(q) || rejected?.get(q)) continue;
            const j = q * 4;
            const qy = luminance(src[j], src[j + 1], src[j + 2]);
            if (qy < peak - 4) continue;
            const qrg = src[j] - src[j + 1], qbg = src[j + 2] - src[j + 1];
            if (!matchesBrightReflection(qy, qrg, qbg, limits)) continue;
            const relative = Math.max(Math.abs(qrg - refRG), Math.abs(qbg - refBG)) > limits.chroma;
            if (eligible(q, qy, qrg, qbg, relative, 1, limits) ||
                !canCross(p, py, prg, pbg, q, qy, qrg, qbg, limits)) continue;
            reflectionPeaks ||= new ScratchMap(Uint8Array, W, H, storage);
            reflectionPeaks.set(q, Math.floor(Math.max(qy, peak)));
            visited.set(q, stamp);
            frontier.set(total++, q);
          }
        }
        if (total === written) return;
        if (autoScope && Math.min(W, H) >= 32 && (yield* broadPerimeter(total))) {
          result.limited = true;
          return;
        }
        reflections ||= new Map();
        for (let i = written; i < total; i++) {
          if (++work % 4096 === 0) yield;
          const p = frontier.get(i);
          if (!reflections.has(p)) reflections.set(p, owner);
        }
      }
      // A small neutral part can contain two different light levels joined by
      // a broad, noisy fold. Measure that fold before accepting its other flank.
      function* extendSmallFold(start, written, limits) {
        // This is a bounded second look at a small core. An open surface that
        // exhausts the work budget falls back to the original local selection.
        const maxPatch = 1024;
        if (written < 24 || written > maxPatch / 2 || refChroma > 20 || refY < 100) return written;
        const strides = [1, -1, W, -W];
        const maxStep = limits.edge * .6;
        const original = new Set(), darkMarks = new Set(), median = new Map();
        const luminanceAt = p => luminance(src[4*p], src[4*p+1], src[4*p+2]);
        for (let i = 0; i < written; i++) original.add(frontier.get(i));

        // Median filtering removes isolated JPEG spikes. A dark stroke can also
        // disappear into its brighter surroundings, so retain aligned troughs
        // from the unfiltered source as exclusions for every later repair.
        function isDarkStroke(p, x, y) {
          if (x < 4 || y < 4 || x + 4 >= W || y + 4 >= H) return false;
          const center = luminanceAt(p);
          for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
            const normal = dx + W*dy, tangent = dy - W*dx;
            function trough(q) {
              const level = luminanceAt(q);
              if (Math.abs(level - center) > limits.edge * .24) return false;
              for (const width of [1, 2]) {
                const flank = Math.min(luminanceAt(q - width*normal), luminanceAt(q + width*normal));
                if (flank - level > limits.edge * .58) return true;
              }
              return false;
            }
            if (!trough(p)) continue;
            let run = 1;
            for (const sign of [-1, 1]) {
              for (let n = 1; n <= 2 && trough(p + sign*n*tangent); n++) run++;
            }
            if (run >= 3) return true;
          }
          return false;
        }
        function toneAt(p) {
          if (median.has(p)) return median.get(p);
          const x = p % W, y = p / W | 0, k = 4*p;
          let tone = 0;
          if (x > 0 && y > 0 && x+1 < W && y+1 < H && allowed(p) && !isFieldPixel(p) && !rejected?.get(p)) {
            const r = src[k], g = src[k+1], b = src[k+2], raw = luminanceAt(p);
            if (Math.max(r,g,b) - Math.min(r,g,b) <= limits.chroma * .8 && raw >= limits.tonal + 12) {
              const samples = [];
              for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) samples.push(luminanceAt(p + j*W + i));
              tone = samples.sort((a, b) => a - b)[4];
              if (tone - raw > limits.edge * .58 && isDarkStroke(p, x, y)) darkMarks.add(p);
            }
          }
          median.set(p, tone);
          return tone;
        }

        // This trial supplies local tone statistics only. It never writes weights.
        if (!toneAt(start)) return written;
        const trial = [start], reached = new Set(trial);
        let originalOverlap = 0;
        for (let read = 0; read < trial.length; read++) {
          if (read && !(read % 128)) yield;
          if (trial.length > Math.min(maxPatch, written * 5)) return written;
          const p = trial[read], level = toneAt(p);
          if (original.has(p)) originalOverlap++;
          for (const stride of strides) {
            const q = p + stride;
            if (reached.has(q)) continue;
            const next = toneAt(q);
            if (!next || Math.abs(next - level) > maxStep || evidence.baseBoundary(p, q)) continue;
            reached.add(q);
            trial.push(q);
          }
        }
        if (trial.length < written * 1.3 || originalOverlap < written * .65) return written;
        const levels = trial.map(toneAt).sort((a, b) => a - b);
        const dark = levels[levels.length >> 2], light = levels[(3*levels.length) >> 2], contrast = light - dark;
        if (contrast < limits.tonal || (Math.abs(refY-dark) > limits.edge && Math.abs(refY-light) > limits.edge * 1.5)) return written;
        const seedIsLight = Math.abs(refY-light) < Math.abs(refY-dark);
        const floor = dark - maxStep * .75, ceiling = light + maxStep * 1.5;
        const inside = p => reached.has(p) && !darkMarks.has(p) && toneAt(p) >= floor && toneAt(p) <= ceiling;
        const progress = p => seedIsLight ? light - toneAt(p) : toneAt(p) - dark;
        const farFlank = p => inside(p) && progress(p) >= contrast * .25;

        // Two parallel rays must leave the original surface, passing through
        // several intermediate tones and ending on a different stable level.
        function rampLength(p, stride) {
          if (!original.has(p) || !inside(p) || progress(p) > contrast * .16) return 0;
          let previous = progress(p), intermediate = 0;
          for (let n = 1; n <= 14; n++) {
            const q = p + n*stride;
            if (!inside(q) || evidence.baseBoundary(q-stride, q)) return 0;
            const level = progress(q);
            if (level - previous > Math.min(limits.edge, contrast * .36) || level < previous - 5) return 0;
            if (level > contrast * .20 && level < contrast * .75) intermediate++;
            if (level >= contrast * .88) return intermediate >= 3 && !original.has(q) ? n : 0;
            previous = level;
          }
          return 0;
        }
        const accepted = new Set(), frontierFar = [];
        function accept(p) {
          if (accepted.has(p)) return;
          accepted.add(p);
          if (farFlank(p)) frontierFar.push(p);
        }
        for (const p of original) {
          if (++work % 128 === 0) yield;
          for (const stride of strides) {
            const length = rampLength(p, stride);
            if (!length) continue;
            const tangent = Math.abs(stride) === 1 ? W : 1;
            if (!rampLength(p+tangent, stride) && !rampLength(p-tangent, stride)) continue;
            for (let n = 1; n <= length; n++) accept(p + n*stride);
          }
        }
        if (!frontierFar.length) return written;

        // Relay only through a two-dimensional interior on the witnessed side.
        // A narrow neck cannot carry the flood to another part of the same tint.
        function hasInterior(p) {
          for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
            if (!farFlank(p + j*W + i)) return false;
          }
          return true;
        }
        const linked = (p, q) => Math.abs(toneAt(q) - toneAt(p)) <= maxStep && !evidence.baseBoundary(p, q);
        for (let read = 0; read < frontierFar.length; read++) {
          if (read && !(read % 128)) yield;
          const p = frontierFar[read];
          if (!hasInterior(p)) continue;
          for (const stride of strides) {
            const q = p + stride;
            if (farFlank(q) && linked(p, q)) accept(q);
          }
        }
        // Restore a terminal rim supported by two existing neighbours.
        const rim = [];
        for (const p of trial) {
          if (!inside(p) || original.has(p) || accepted.has(p)) continue;
          let votes = 0, fromExtension = false;
          for (const stride of strides) {
            const q = p + stride;
            if ((!accepted.has(q) && !original.has(q)) || !linked(p, q)) continue;
            votes++;
            fromExtension ||= accepted.has(q);
          }
          if (votes >= 2 && fromExtension) rim.push(p);
        }
        for (const p of rim) accepted.add(p);
        for (const p of darkMarks) if (!original.has(p)) reject(p);
        for (const p of accepted) if (!original.has(p)) {
          visited.set(p, stamp);
          frontier.set(written++, p);
        }
        return written;
      }

      // The first flood measures tonal travel along its first path to a pixel.
      // A long trip around a bevel can exhaust that allowance on a smooth
      // face. Finish only its outlying shade band. It cannot open a second
      // flood at the seed colour on the other side of a seam.
      function* finishContinuousShade(start, written, limits) {
        if (!ambiguousShade || written < 32) return written;
        const lower = limits.tonal - 4, upper = limits.tonal * 1.7 + Math.min(30, refY * .25);
        const sx = start % W, sy = start / W | 0, seedLight = sourceLevel(start);
        function staysOnFace(q, light) {
          const x = q % W, y = q / W | 0, steps = Math.max(Math.abs(sx-x), Math.abs(sy-y));
          const low = Math.min(seedLight, light), high = Math.max(seedLight, light), margin = 4 + low * .08;
          for (let n = 1; n < steps; n++) {
            const p = Math.round(y + (sy-y)*n/steps) * W + Math.round(x + (sx-x)*n/steps);
            const level = sourceLevel(p);
            if (!allowed(p) || (light >= seedLight ? level < low-margin : level > high+margin)) return false;
          }
          return true;
        }
        for (let i = 0; i < written; i++) {
          if (++work % 4096 === 0) yield;
          const p = frontier.get(i), k = 4*p, light = sourceLevel(p), drift = light-refY;
          if (Math.abs(drift) < lower-8 || Math.abs(drift) > upper) continue;
          setNeighbors(p);
          for (const q of neighbors) {
            if (q < 0 || visited.get(q) === stamp || rejected?.get(q) || !allowed(q)) continue;
            const next = sourceLevel(q), shade = (next-refY)*Math.sign(drift);
            if (shade < lower || shade > upper) continue;
            const j = 4*q, tolerance = 4 + Math.min(light,next)*.045;
            if (Math.max(Math.abs(src[j]-src[k]), Math.abs(src[j+1]-src[k+1]), Math.abs(src[j+2]-src[k+2])) > tolerance ||
                Math.max(Math.abs(src[j]-src[j+1]-refRG), Math.abs(src[j+2]-src[j+1]-refBG)) > limits.edgeChroma ||
                evidence.boundary(p,q)) continue;
            const horizontal = Math.abs(q-p) === 1, normal = horizontal ? W : 1;
            const side = horizontal ? p/W|0 : p%W, extent = horizontal ? H : W;
            if (side < 1 || side+1 >= extent) continue;
            // Both adjacent rows (or columns) must show the same continuous paint.
            let supported = true;
            for (const offset of [-normal, normal]) {
              const a = p+offset, b = q+offset;
              if (!allowed(a) || !allowed(b) || evidence.boundary(a,b) ||
                  Math.max(Math.abs(sourceLevel(a)-light), Math.abs(sourceLevel(b)-next),
                    Math.abs((sourceLevel(b)-sourceLevel(a))-(next-light))) > tolerance) { supported = false; break; }
            }
            if (!supported || !staysOnFace(q,next)) continue;
            visited.set(q,stamp);
            frontier.set(written++,q);
          }
        }
        return written;
      }
      function* localScope(start, limits, wholePart, reflectionAnchor) {
        let written = yield* expand(start, 1, limits, wholePart, reflectionAnchor);
        function sourceTone(p) {
          const k = p * 4;
          return luminance(src[k], src[k + 1], src[k + 2]);
        }
        function weakPigment(p, rg, bg) {
          const sum = 3 * src[4 * p + 1] + rg + bg;
          return (rg * refRG + bg * refBG) * refSum < referenceChroma2 * sum * .5;
        }
        // With little pigment contrast a rounded rim can be soft at any one pixel.
        // A supported contour with a local peak above both flanks distinguishes
        // this case from a smooth lighting ramp on one continuous surface.
        function crossesReflectiveRim(p, q, py, qy) {
          // Absolute chroma alone can make dark green (or blue) look neutral.
          if (refChroma > refY * .22 || Math.abs(qy - py) < 5) return false;
          const step = q - p;
          const axis = step === 1 ? p % W : Math.floor(p / W);
          const extent = step === 1 ? W : H;
          if (axis < 3 || axis + 4 >= extent) return false;
          const near = p - 3 * step, far = q + 3 * step;
          const a = sourceTone(near), b = sourceTone(far);
          if (Math.abs(b - a) < 18 || (qy - py) * (b - a) <= 0) return false;
          const peak = Math.max(py, qy, sourceTone(p - step), sourceTone(q + step));
          return peak > Math.max(a, b) + 4 && allowed(near) && allowed(far) && evidence.baseBoundary(p, q);
        }
        function linksAcross(p, q, reconstruct) {
          const k = 4 * p, j = 4 * q;
          const py = sourceTone(p), qy = sourceTone(q);
          if (precise) return !evidence.boundary(p,q) && !crossesSoftBoundary(p,q,py,qy);
          if (reconstruct) {
            // Reconstructing the rim can reach a tiny neighbouring facet with
            // no erosion-resistant interior of its own. A steep step spread
            // over several pixels is still a boundary when parallel profiles
            // share flat flanks. A gradual lighting ramp has no such flanks.
            return !crossesSoftBoundary(p,q,py,qy);
          }
          const prg = src[k] - src[k + 1], pbg = src[k + 2] - src[k + 1];
          const qrg = src[j] - src[j + 1], qbg = src[j + 2] - src[j + 1];
          if (ambiguousShade && allowGradualShading &&
              (evidence.boundary(p,q) || crossesSoftBoundary(p,q,py,qy))) return false;
          // A transition out of a strongly tinted shadow can have small RGB
          // steps. Once the normalized pigment projection has halved, honor
          // the native seam before treating those steps as a wide connection.
          if (useRelativeChroma && (weakPigment(p, prg, pbg) || weakPigment(q, qrg, qbg)) &&
              evidence.baseBoundary(p, q)) return false;
          if (Math.abs(qy - py) < seamTone * .9 &&
              Math.max(Math.abs(qrg - prg), Math.abs(qbg - pbg)) < seamChroma)
            return !crossesReflectiveRim(p, q, py, qy);
          return canCross(p, py, prg, pbg, q, qy, qrg, qbg, limits, false);
        }
        let clipped = false;
        if (autoScope) {
          if (!precise && localBoundaryModel && allowGradualShading && evidence && !wholePart && trustedLight >= .28) {
            written = yield* extendPigmentRamp(written, trustedLimits);
          }
          const provisional = written;
          if (evidence && localBoundaryModel && !wholePart) written = yield* pruneSuddenLobe(start, written);
          if (evidence && !wholePart) written = yield* trimNarrowBridge(start, written, localBoundaryModel && linksAcross,
            localBoundaryModel && allowGradualShading && ambiguousShade);
          clipped ||= written < provisional;
          if (Math.min(W, H) >= 32 && (yield* broadPerimeter(written))) {
            result.limited = true;
            clipped = true;
            for (let i = 0; i < written; i++) {
              if (++work % 4096 === 0) yield;
              reject(frontier.get(i));
            }
            let broad = true;
            for (const confidence of [.53, .36, .25, .18]) {
              const previous = written;
              written = yield* expand(start, confidence, limits, wholePart, reflectionAnchor);
              if (evidence && localBoundaryModel && !wholePart) written = yield* pruneSuddenLobe(start, written);
              if (evidence && !wholePart) written = yield* trimNarrowBridge(start, written, localBoundaryModel && linksAcross,
                localBoundaryModel && allowGradualShading && ambiguousShade);
              broad = yield* broadPerimeter(written);
              // When the smaller source band no longer opens onto the frame
              // and its area has stabilized, retain that confident surface.
              if (!broad && written >= previous * .78) break;
            }
            if (broad) {
              // The visible image still supplies no local boundary. Confirm
              // only the clicked source pixel and let the player draw a limit.
              frontier.set(0, start);
              written = 1;
            }
          }
        }
        return { written, clipped };
      }
      // Wide modes discover new components without using a selected component
      // as a spatial bridge. Each candidate still matches the original sample.
      const ranges = scanRanges || [];
      for (let range = -2; range < ranges.length; range += 2) {
        const begin = range < 0 ? 0 : ranges[range], end = range < 0 ? starts.length : ranges[range + 1];
        for (let i = begin; i < end; i++) {
          if (++work % 4096 === 0) yield;
          let start = range < 0 ? starts[i] : i;
          if (range >= 0 && (!allowed(start) || opts.coreWeights && !opts.coreWeights[start] && !seedEntryAnchors.has(start))) continue;
          if (wide && weightAt(start)) continue;
          const wholePart = !wide && wholePartSeeds.has(start);
          const k = start * 4, y = luminance(src[k], src[k + 1], src[k + 2]);
          const rg = src[k] - src[k + 1], bg = src[k + 2] - src[k + 1];
          const chromaDistance = Math.max(Math.abs(rg - refRG), Math.abs(bg - refBG));
          const startMatches = precise ? preciseCandidate(start,y,rg,bg,requestedLimits,1) :
            eligible(start, y, rg, bg, chromaDistance > requestedLimits.chroma, 1, requestedLimits);
          const sampleAnchor = seedEntryAnchors.get(start);
          let reflectionStart = false;
          if (sampleAnchor && (!startMatches || !precise && strokeTipStarts.has(start))) {
            const ax = sampleAnchor.x | 0, ay = sampleAnchor.y | 0;
            if (ax >= 0 && ay >= 0 && ax < W && ay < H &&
                Math.abs(ax - (start % W)) + Math.abs(ay - (start / W | 0)) <= 6) {
              const ap = ay * W + ax, ak = ap * 4;
              const ayTone = luminance(src[ak], src[ak + 1], src[ak + 2]);
              const arg = src[ak] - src[ak + 1], abg = src[ak + 2] - src[ak + 1];
              if (precise) {
                // The sampler proved a nearby paint reference for this reflected
                // click. Begin on the verified paint, not through the blown-out
                // path, so pixels rejected by the envelope do not become seeds.
                if (allowed(start) && preciseCandidate(ap, ayTone, arg, abg, requestedLimits, 1)) {
                  start = ap;
                  reflectionStart = true;
                }
              } else {
                reflectionStart = allowed(start) && allowed(ap) &&
                  eligible(ap, ayTone, arg, abg,
                    Math.max(Math.abs(arg - refRG), Math.abs(abg - refBG)) > requestedLimits.chroma,
                    1, requestedLimits);
              }
            }
          }
          if (!startMatches && !reflectionStart) continue;
          if (separateScopes && rejected) rejected.clear();
          let scope;
          if (!precise && widerThanTrusted && autoScope &&
              eligible(start, y, rg, bg, chromaDistance > trustedLimits.chroma, 1, trustedLimits)) {
            // Check the same source at ordinary confidence first. A previously
            // evidenced narrow bridge or runaway backdrop is a fence, not a
            // path the next slider setting can approach from farther around.
            scope = yield* localScope(start, trustedLimits, wholePart, reflectionStart ? sampleAnchor : null);
          }
          // A confirmed seam stays closed while the wider lighting range explores the retained side.
          const broadenClipped = scope?.clipped && independent && light > trustedLight &&
            rejected && !rejected.get(start);
          if (!scope || !scope.clipped || broadenClipped) {
            if (broadenClipped) expansionFence = rejected;
            scope = yield* localScope(start, requestedLimits, wholePart, reflectionStart ? sampleAnchor : null);
            expansionFence = null;
          }
          let { written } = scope;
          if (!precise && localBoundaryModel && !opts.coreWeights && !wholePart && !scope.clipped) {
            written = yield* extendThinStroke(start, written, trustedLimits);
          }
          if (!precise && autoScope && evidence && allowGradualShading && localBoundaryModel && !wholePart && trustedLight >= .28) {
            if (!scope.clipped) written = yield* extendSmallFold(start, written, trustedLimits);
            written = yield* finishContinuousShade(start, written, trustedLimits);
          }
          if (stages) for (let i = 0; i < written; i++) {
            if (++work % 4096 === 0) yield;
            stages.connected[frontier.get(i)] = 255;
          }
          const owner = owners.get(start) || parents.length;
          if (!owners.get(start)) {
            parents.push(owner);
            ownerTargets.push(ref);
            diagnostics.componentCount++;
          }
          if (!precise && !scope.clipped && evidence && !opts.coreWeights && trustedLight >= .28 && refChroma >= 24 && refY >= 65) {
            yield* collectReflections(written, requestedLimits, owner);
          }
          if (evidence && !opts.coreWeights && (precise || trustedLight >= .2) && opts.repairStructure !== false) {
            written = yield* repairScopeStructure(written, start, precise ? requestedLimits : trustedLimits,
              precise ? preciseRepair : null);
          }
          if (paleEdgeGuard && !wholePart) written = yield* continueAcrossGrooves(written);
          function join(p, weight) {
            if (weightAt(p)) setWeight(p, Math.max(weightAt(p), weight));
            else {
              enqueue(p, owner);
              setWeight(p, weight);
              measurePixel(p);
            }
          }
          for (let i = 0; i < written; i++) {
            if (++work % 4096 === 0) yield;
            const p = frontier.get(i);
            if (!precise) join(p, 255);
            if (separateScopes) {
              scopeMask.set(p, 255);
              scopeCoreUnion[p] = 255;
            }
          }
          if (separateScopes) {
            // Repair each confirmed surface before joining any repaired pixels.
            // Separate picks must not jointly fill a gap neither could fill alone.
            const scopeAllowed = p => repairAllowed(p, scopeMask) && (!precise || scopeMask.get(p) || preciseRepair(p));
            // A previous seed has no say in another seed's topology or weights.
            const scopeOwners = precise ? { get: () => owner } : owners;
            const holes = opts.fillHoles === false ? [] : yield* findEnclosedHoles(src, W, H,
              scopeMask, frontier, written, scopeOwners, () => 1, scopeAllowed, evidence && evidence.boundary, storage,
              null, null, precise && opts.contourSnap !== false);
            let scopeCount = written;
            if (holes.length && !scopeHolesUnion) scopeHolesUnion = new PixelTiles(Uint8Array, W, H, storage);
            for (let i = 0; i < holes.length; i += 2) {
              const p = holes[i];
              scopeMask.set(p, 255);
              scopeHolesUnion.set(p, 255);
              if (stages) stages.holes[p] = 255;
              if (precise) frontier.set(scopeCount++, p);
              else join(p, 255);
            }
            if (precise) {
              // Smooth coverage of the already admitted surface. Contour
              // smoothing cannot invent a new pixel or reconnect a rejected edge.
              const contour = evidence && opts.antialias !== false ? yield* refineContourCoverage(src, W, H,
                scopeMask, frontier.first(scopeCount), scopeOwners, readable, () => false,
                null, storage, localBoundaryModel, null, null, tonalLimit, true) : null;
              const read = contour ? pixelReader(contour.weights) : p => scopeMask.get(p);
              const sample = contour?.edgeSamples && pixelReader(contour.edgeSamples);
              for (let i = 0; i < scopeCount; i++) {
                if (++work % 4096 === 0) yield;
                const p = frontier.get(i), w = read(p);
                if (!w || w <= weightAt(p)) continue;
                if (sample && sample(p)) {
                  result.edgeSamples ||= storage.array(Uint32Array, N);
                  result.edgeSamples[p] = sample(p);
                } else if (result.edgeSamples) result.edgeSamples[p] = 0;
                join(p, w);
              }
              if (contour?.weights !== scopeMask) contour?.weights.clear();
              contour?.edgeSamples?.clear();
              result.contourCount = (result.contourCount || 0) + (contour?.changed || 0);
            }
            if (opts.edgeExpand > 0 || autoEdgeBand) {
              const recovered = yield* recoverEdges(src, W, H, scopeMask, Object.assign({}, opts, {
                target: ref, boundary: evidence && evidence.boundary, allowRepair: scopeAllowed,
                allowMixedRepair: p => repairAllowed(p, scopeMask),
                opticalEdgeIndex, photoBackground: photo,
                edgeDepth: opts.edgeExpand > 0 ? opts.edgeExpand : autoEdgeDepth,
                adaptiveEdgeBand: autoEdgeBand
              }), () => frontier.first(written), storage, true);
              for (let i = 0; i < recovered.added.length; i += 2) {
                if (++work % 4096 === 0) yield;
                const p = recovered.added[i];
                const weight = recovered.weights.get(p), sample = recovered.edgeSamples?.get(p);
                if (weight > weightAt(p)) {
                  if (sample) {
                    result.edgeSamples ||= storage.array(Uint32Array, N);
                    result.edgeSamples[p] = sample;
                  } else if (precise && result.edgeSamples) result.edgeSamples[p] = 0;
                }
                join(p, weight);
              }
              recovered.weights.clear();
              if (recovered.edgeSamples) recovered.edgeSamples.clear();
            }
            scopeMask.clear();
          }
        }
      }
    }

    // These flood buffers can be released before allocating output maps or
    // refining contours. Evidence and ownership are still needed for repair.
    visited.clear();
    frontier.clear();
    for (const field of [pathTone, pathDepth, traceParent, clearance, shapeQueue, surfaceLinks, sourceScope, reflectionPeaks])
      if (field) field.clear();
    result.coreWeights = weights;
    result.coreCount = tail;
    if (!separateScopes && opts.fillHoles !== false && tail) {
      const holes = yield* findEnclosedHoles(src, W, H, weights, queue, tail, owners, root,
        p => repairAllowed(p, weights), evidence && evidence.boundary, storage);
      if (holes.length) replaceWeights(copyWeightMap(weights, storage));
      for (let i = 0; i < holes.length; i += 2) {
        if (++work % 4096 === 0) yield;
        if (stages) stages.holes[holes[i]] = 255;
        enqueue(holes[i], holes[i + 1]);
        measurePixel(holes[i]);
      }
    }
    result.holeCount = tail - result.coreCount;
    if (!separateScopes && (opts.edgeExpand > 0 || autoEdgeBand) && tail) {
      // Filled holes block rays, but never anchor expansion outside the core.
      const recovered = yield* recoverEdges(src, W, H, weights, Object.assign({}, opts, {
        ownerAt: p => owners.get(p), ownerRoot: root, ownerTargets: ownerTargets, boundary:evidence&&evidence.boundary,
        allowRepair: p => repairAllowed(p, weights), opticalEdgeIndex, photoBackground: photo,
        edgeDepth: opts.edgeExpand > 0 ? opts.edgeExpand : autoEdgeDepth,
        adaptiveEdgeBand: autoEdgeBand
      }),
        () => queue.first(result.coreCount), storage);
      replaceWeights(recovered.weights);
      result.edgeSamples = recovered.edgeSamples;
      for(let i=0;i<recovered.added.length;i+=2) {
        if(++work%4096===0)yield;
        const p=recovered.added[i],anchor=recovered.added[i+1];
        owners.set(p, owners.get(anchor));queue.set(tail++, p);
        measurePixel(p);
      }
    }
    if (separateScopes) {
      result.coreWeights = scopeCoreUnion;
      result.coreCount = 0;
      result.holeCount = 0;
      for (let i = 0; i < tail; i++) {
        if (++work % 4096 === 0) yield;
        const p = queue.get(i);
        if (scopeCoreUnion[p]) result.coreCount++;
        else if (scopeHolesUnion && scopeHolesUnion.get(p)) result.holeCount++;
      }
      // Keep the original scope IDs. The diagnostic merge below only describes
      // the visible mask topology; touching scopes can be separate paint faces.
      if (parents.length > 2) result.faceIds = true;
    }
    if (wide && parents.length > 2) result.faceIds = true;
    result.edgeCount = tail - result.coreCount - result.holeCount;
    if (stages) {
      stages.repaired = weights;
      result.stages = stages;
    }
    if (!precise && evidence && tail && opts.antialias !== false) {
      let seedPaint = null;
      if (localBoundaryModel && allowGradualShading && !wholePartSeeds.size) {
        seedPaint = ownerTargets.map(ref => {
          const rg = ref.r - ref.g, bg = ref.b - ref.g, level = luminance(ref.r, ref.g, ref.b);
          const span = Math.max(0, rg, bg) - Math.min(0, rg, bg);
          return { level, rg, bg, power: rg * rg + bg * bg, pigmented: span > Math.max(25, level * .22), starts: [] };
        });
        for (const starts of seedGroups.values()) for (const start of starts) {
          const owner = owners.get(start);
          if (owner) seedPaint[owner].starts.push(start);
        }
      }
      const contour = yield* refineContourCoverage(src, W, H, weights, queue.first(tail),
        owners, readable, (p, anchor) => (!opts.coreWeights || opts.coreWeights[p]) && repairAllowed(p, weights) &&
          (anchor == null || !evidence.boundary(anchor, p)), result.edgeSamples, storage, localBoundaryModel,
        localBoundaryModel && trust ? p => trust[p] === 2 && edits?.get(p) !== 1 : null,
        seedPaint, tonalLimit);
      replaceWeights(contour.weights);
      result.edgeSamples = contour.edgeSamples;
      for (const [p, anchor] of contour.added) {
        if (++work % 4096 === 0) yield;
        owners.set(p, owners.get(anchor));
        queue.set(tail++, p);
        measurePixel(p);
      }
      result.contourCount = contour.changed;
    }
    if (reflections) for (const [p, owner] of reflections) {
      if (++work % 4096 === 0) yield;
      if (weightAt(p)) continue;
      if (weights === result.coreWeights || weights === stages?.repaired) replaceWeights(copyWeightMap(weights, storage));
      enqueue(p, owner);
      measurePixel(p);
      result.reflectionCount = (result.reflectionCount || 0) + 1;
    }
    if (!precise && localBoundaryModel && evidence && opts.fillHoles !== false && opts.antialias !== false &&
        (result.contourCount || result.reflectionCount) && tail > result.coreCount) {
      // The late passes can close a previously open gap. Inspect their
      // neighbourhood once, with all writes deferred until classification ends.
      const pores = yield* findEnclosedHoles(src, W, H, weights, queue, tail, owners, root,
        p => (!opts.coreWeights || opts.coreWeights[p]) && repairAllowed(p, weights),
        null, storage, separateScopes ? 0 : result.coreCount, result.coreWeights);
      if (pores.length && (weights === result.coreWeights || weights === stages?.repaired)) replaceWeights(copyWeightMap(weights, storage));
      for (let i = 0; i < pores.length; i += 2) {
        if (++work % 4096 === 0) yield;
        const p = pores[i];
        if (weightAt(p)) setWeight(p, 255);
        else { enqueue(p, pores[i+1]); measurePixel(p); }
      }
      result.contourCount = (result.contourCount || 0) + pores.length / 2;
    }
    // Only the measured foreground endpoint can authorize a mixed pixel.
    // Fractional writes happen after every flood and repair, so neither a
    // Shift union nor a repaired rim can relay this coverage onto the floor.
    if (!precise && trust && photo.edgePixels && tail && opts.antialias!==false) {
      const originalAt=pixelReader(result.coreWeights);
      for(let i=0;i<photo.edgePixels.length;i++) {
        if (++work%4096===0) yield;
        const p=photo.edgePixels[i], anchor=photo.edgeAnchors[i];
        if (!readable(p) || (edits && edits.get(p)) || weightAt(p) || (opts.coreWeights && !opts.coreWeights[p]) ||
            originalAt(anchor)!==255 || !owners.get(anchor)) continue;
        if (weights===result.coreWeights || weights===stages?.repaired) replaceWeights(copyWeightMap(weights,storage));
        const w=photo.edgeWeights[i];
        setWeight(p,w);
        owners.set(p,owners.get(anchor)); queue.set(tail++,p); measurePixel(p);
        result.edgeSamples ||= outputMap(Uint32Array,W,H,sparse,storage);
        if (result.edgeSamples instanceof PixelTiles) result.edgeSamples.set(p,edgeSample(src,anchor,w));
        else result.edgeSamples[p]=edgeSample(src,anchor,w);
        result.contourCount=(result.contourCount||0)+1;
      }
    }
    if (edits) edits.clear();
    if (seedSupport) seedSupport.clear();
    if (evidence) evidence.clear();
    if (rejected) rejected.clear();
    // The visible/write mask is a geometric union, so count its components
    // after both independent picks and their local repairs are committed.
    for (let i = 0; i < tail && diagnostics.componentCount > 1; i++) {
      if (++work % 4096 === 0) yield;
      const p = queue.get(i), owner = owners.get(p);
      // Every 4-connected pair is tested once, when visiting its lower/right
      // endpoint. Only the final component count uses this diagnostic union.
      for (let direction = 0; direction < 2; direction++) {
        const adjacent = direction ? (p >= W ? owners.get(p - W) : 0) : (p % W ? owners.get(p - 1) : 0);
        if (!adjacent || adjacent === owner) continue;
        const a = root(owner), b = root(adjacent);
        if (a !== b) {
          parents[Math.max(a, b)] = Math.min(a, b);
          diagnostics.componentCount--;
        }
      }
    }
    if (result.faceIds) result.faceIds = sparse ? owners : owners.dense(Uint32Array);
    if (!sparse || !result.faceIds) owners.clear();
    result.count = diagnostics.count = tail;
    if (trace && !trace.firstGap) {
      for (let i = 0; i < tail && !trace.firstGap; i++) {
        const p = queue.get(i);
        setNeighbors(p);
        for (const q of neighbors) {
          if (q < 0 || !allowed(q) || weightAt(q)) continue;
          const pk = p * 4, qk = q * 4;
          trace.firstGap = { from: p, to: q,
            source: [src[pk], src[pk + 1], src[pk + 2]],
            candidate: [src[qk], src[qk + 1], src[qk + 2]],
            luminanceDelta: luminance(src[qk], src[qk + 1], src[qk + 2]) - luminance(src[pk], src[pk + 1], src[pk + 2]) };
          break;
        }
      }
    }
    result.activeTiles = [];
    for (let i = 0; i < touched.length; i++) if (touched[i]) result.activeTiles.push(i);
    diagnostics.bbox = tail ? { x0: minX, y0: minY, x1: maxX, y1: maxY } : null;
    diagnostics.lowSaturationRatio = tail ? lowSaturation / tail : 0;
    diagnostics.regionIds = Array.from(regions).sort(function (a, b) { return a - b; });

    // Use a raster preview if the complete contour would be too costly to draw.
    // A partial outline could hide some of the area that Apply will write.
    const maxCoordinates = 20000 * 4;
    const segments = [];
    for (let i = 0; i < tail && segments.length < maxCoordinates; i++) {
      if (++work % 4096 === 0) yield;
      const p = queue.get(i), x = p % W, y = (p / W) | 0;
      if (x === 0 || !weightAt(p - 1)) segments.push(x, y, x, y + 1);
      if (x + 1 === W || !weightAt(p + 1)) segments.push(x + 1, y, x + 1, y + 1);
      if (y === 0 || !weightAt(p - W)) segments.push(x, y, x + 1, y);
      if (y + 1 === H || !weightAt(p + W)) segments.push(x, y + 1, x + 1, y + 1);
    }
    if (segments.length >= maxCoordinates && sparse) result.deferredRangeOverlay = true;
    else if (segments.length >= maxCoordinates) {
      const overlay = result.rangeOverlay = storage.array(Uint8ClampedArray, N * 4);
      for (let i = 0; i < tail; i++) {
        if (++work % 4096 === 0) yield;
        const p = queue.get(i), k = p * 4;
        overlay[k] = 110; overlay[k + 1] = 211; overlay[k + 2] = 255;
        overlay[k + 3] = Math.max(1, Math.round(weightAt(p) * .32));
      }
    } else if (segments.length) {
      result.outline = storage.array(Float32Array, segments);
    }

    // Material membership is history. The current selection is the only write mask.
    const previousMaterial = opts.materialWeights;
    const materialWeights = result.materialWeights = previousMaterial ? outputMap(Uint8Array, W, H, sparse, storage) : weights;
    const materialAt = pixelReader(materialWeights), setMaterial = pixelWriter(materialWeights);
    result.paintWeights = weights;
    result.paintCount = tail;
    const histogram = result.materialHistogram = storage.array(Uint32Array, 256);
    let trusted = 0, materialCount = 0;
    const materialLength = previousMaterial ? N : tail;
    for (let i = 0; i < materialLength; i++) {
      if (++work % 4096 === 0) yield;
      const p = previousMaterial ? i : queue.get(i);
      if (previousMaterial && src[p * 4 + 3] >= alphaMin) {
        setMaterial(p, Math.max(previousMaterial[p] || 0, weightAt(p)));
      }
      const weight = materialAt(p);
      if (!weight) continue;
      materialCount++;
      if (weight < 250) continue;
      const k = p * 4;
      histogram[Math.round(encodeSrgb(paintLuminance(src[k], src[k + 1], src[k + 2])))]++;
      trusted++;
    }
    result.materialCount = materialCount;
    result.paintReferenceY = encodeSrgb(paintLuminance(target.r, target.g, target.b));
    // Keep the established anchor so an added member can use the same paint
    // mapping without having to rewrite pixels from earlier applications.
    if (previousMaterial && Number.isFinite(opts.materialReferenceY)) {
      result.paintReferenceY = opts.materialReferenceY;
    } else if (trusted) {
      const lower = Math.floor((trusted - 1) / 2), upper = Math.floor(trusted / 2);
      let cumulative = 0, first = -1;
      for (let y = 0; y < histogram.length; y++) {
        cumulative += histogram[y];
        if (first < 0 && cumulative > lower) first = y;
        if (cumulative > upper) {
          result.paintReferenceY = (first + y) / 2;
          break;
        }
      }
    }
    return result;
  }

  // Estimate coverage only where the photograph itself contains a mixture of
  // two stable flanks. Use the unmodified mask for every probe so the band
  // cannot grow from its own output.
  // Store the inferred coverage and the original unmixed paint RGB together.
  function edgeSample(src, foreground, weight) {
    const k = foreground * 4;
    return (weight << 24) | packRGB(src[k], src[k + 1], src[k + 2]);
  }

  function* refineContourCoverage(src, W, H, core, pixels, owners, allowed, canAdd, edgeSamples, storage, localBoundaryModel, photoExterior, seedPaint, tonalLimit, keepFootprint = false) {
    const coreAt = pixelReader(core);
    const dirs = cardinalDirections;
    const at = (x, y) => x < 0 || y < 0 || x >= W || y >= H ? -1 : y * W + x;
    const readable = p => p >= 0 && allowed(p);
    const inside = (p, owner) => p >= 0 && coreAt(p) >= 250 && owners.get(p) === owner && allowed(p);
    const outside = p => p >= 0 && !coreAt(p) && allowed(p);
    const distance2 = (a, b) => {
      const k = a * 4, j = b * 4;
      return (src[k] - src[j]) ** 2 + (src[k + 1] - src[j + 1]) ** 2 + (src[k + 2] - src[j + 2]) ** 2;
    };
    const chromaShift = (a, b) => {
      const k = a * 4, j = b * 4;
      return Math.max(Math.abs((src[k] - src[k + 1]) - (src[j] - src[j + 1])),
        Math.abs((src[k + 2] - src[k + 1]) - (src[j + 2] - src[j + 1])));
    };
    const added = new Map();
    const crestFlanks = new Set();
    let softened = null, softenedAt, setSoftened, changed = 0, work = 0;

    function tangentSupport(x, y, dx, dy, depth, fore, back, owner, match, required) {
      // A parallel ray may move a pixel normal to a staircase edge.
      let support = 0;
      for (const sign of [-1, 1]) {
        for (const offset of [0, -1, 1]) {
          const a = at(x - dy * sign + dx * (offset - 1), y + dx * sign + dy * (offset - 1));
          const b = at(x - dy * sign + dx * (offset + depth), y + dx * sign + dy * (offset + depth));
          if (inside(a, owner) && outside(b) && distance2(a, fore) <= match && distance2(b, back) <= match) {
            if (++support >= required) return true;
            break;
          }
        }
      }
      return false;
    }

    const lightness = p => luminance(src[p * 4], src[p * 4 + 1], src[p * 4 + 2]);
    const tint = p => Math.max(src[p * 4], src[p * 4 + 1], src[p * 4 + 2]) -
      Math.min(src[p * 4], src[p * 4 + 1], src[p * 4 + 2]);
    const maxChannel = p => Math.max(src[p * 4], src[p * 4 + 1], src[p * 4 + 2]);

    // Keep a shaded groove continuous where automatic colour matching
    // alternates between accepting and rejecting its floor. Look for the
    // *already selected trough*, as well as paint on both sides. The original
    // core is immutable here, so these repairs cannot grow along an ink line.
    function finishGrooveGap(x, y, dx, dy, anchor, owner, destination) {
      const p = at(x,y);
      const flankDistance=3, span=2*flankDistance;
      const flank = (xx,yy,sign) => at(xx+flankDistance*sign*dx,yy+flankDistance*sign*dy);
      const left = flank(x,y,-1), right = flank(x,y,1);
      if (!inside(left,owner) || !inside(right,owner)) return;
      const floor = lightness(p), low = Math.min(lightness(left),lightness(right));
      const high = Math.max(lightness(left),lightness(right));
      if (floor < high*.46 || floor > low*.84 || high-low > 6+low*.16 ||
          chromaShift(left,right)>14 || chromaShift(p,left)>15 || chromaShift(p,right)>15) return;
      if (destination!==p) {
        const direction = destination-p, targetLight=lightness(destination);
        if (targetLight<floor || targetLight>lightness(p+flankDistance*direction)-3) return;
        // Follow the unpainted antialiased shoulder out of this trough. Allow
        // a small bright lip further out on the fully selected surface.
        for (let n=1;n<=flankDistance;n++) {
          const here=p+n*direction;
          if (lightness(here)<(n===1 ? floor : targetLight)-5 || chromaShift(here,p)>16) return;
        }
      }
      for (const sign of [-1,1]) for (let n=1;n<flankDistance;n++) {
        const q=at(x+sign*n*dx,y+sign*n*dy);
        if (!readable(q) || (!coreAt(q) && !canAdd(q))) return;
      }
      // A printed dot can also be darker than both flanks. Check the original
      // trough over several profile widths before treating it as a groove.
      function traceGroove(direction) {
        let shift=0, matches=0, length=0;
        for (let n=1;n<=4*span;n++) {
          const tx=x-dy*direction*n, ty=y+dx*direction*n;
          let lowest=Infinity, position=-1, nextShift=shift;
          for (let offset=shift-1;offset<=shift+1;offset++) {
            const xx=tx+dx*offset, yy=ty+dy*offset, q=at(xx,yy);
            const a=flank(xx,yy,-1), b=flank(xx,yy,1);
            if (!readable(q) || !inside(a,owner) || !inside(b,owner) || (!coreAt(q) && !canAdd(q))) continue;
            const value=lightness(q);
            if (value>=lowest || value>Math.min(lightness(a),lightness(b))*.85 ||
                Math.abs(value-floor)>12+(low-floor)*.45 || chromaShift(p,q)>13) continue;
            lowest=value; position=q; nextShift=offset;
          }
          if (position<0) break;
          shift=nextShift; length++;
          if (inside(position,owner)) matches++;
        }
        return {matches,length};
      }
      const before=traceGroove(-1), after=traceGroove(1);
      if (before.length+after.length>=3*span &&
          (before.matches>=3 || after.matches>=3 || (before.matches && after.matches)) &&
          (hasSeedSide(x-flankDistance*dx,y-flankDistance*dy,owner,true) ||
           hasSeedSide(x+flankDistance*dx,y+flankDistance*dy,owner,true)))
        write(destination,255,anchor,destination);
    }

    // A previous flood can already contain part of a neighbour or a cast
    // shadow. Two locally matching samples there cannot establish the paint.
    // Changes in exposure scale a pigment, and reflections dilute it. Neither
    // creates an opposite tint. Leave uncertain, near-neutral reflections on
    // strongly coloured paint to the existing specular-edge estimator.
    function matchesPigment(p, ref) {
      const k = p * 4, rg = src[k] - src[k + 1], bg = src[k + 2] - src[k + 1];
      const gain = lightness(p) / Math.max(1, ref.level);
      const projection = ref.power ? (rg * ref.rg + bg * ref.bg) / ref.power : 0;
      if (ref.pigmented && projection < Math.min(1, gain) * .5) return false;
      const scale = clamp(projection, 0, 2.5);
      return Math.abs(rg - scale * ref.rg) <= 8 && Math.abs(bg - scale * ref.bg) <= 8;
    }

    // One-sided shade lacks an independently selected far flank. A visible
    // chord of original paint back to an actual click supplies that evidence.
    // Allow a subpixel edge or an isolated gap, but not an intervening plate.
    function hasSeedSide(x, y, owner, continuous=false) {
      for (const start of seedPaint[owner].starts) {
        const vx = start % W - x, vy = (start / W | 0) - y;
        const steps = Math.max(Math.abs(vx), Math.abs(vy));
        let gap = 0, previous=at(x,y);
        for (let i = 1; i <= steps; i++) {
          const q = Math.round(y + vy * i / steps) * W + Math.round(x + vx * i / steps);
          if (continuous && (!inside(q,owner) || Math.abs(lightness(q)-lightness(previous))>10+Math.min(lightness(q),lightness(previous))*.075 ||
              chromaShift(q,previous)>12)) break;
          previous=q;
          if (inside(q, owner)) gap = 0;
          else if (++gap > 2) break;
          if (i === steps) return true;
        }
        if (!steps) return true;
      }
      return false;
    }

    // A seed's brightness cutoff can run along a bevel, leaving a band even
    // where the photographic surface is continuous. Read the immutable flanks
    // across the band and corroborate them along it before writing any paint.
    function finishInteriorBand(x, y, dx, dy, p, fore, owner) {
      const first = at(x + dx, y + dy);
      if (!canAdd(first)) return;
      const py = lightness(p), firstY = lightness(first);
      const ceiling = seedPaint[owner].level + tonalLimit;
      const apron = py - lightness(fore);
      const nearColour = distance2(first, p) <= 84;
      // A lit lip can start immediately after the bottom of an engraved
      // groove. The selected slope must rise out of that valley and agree
      // with the visible rise in the next sample.
      const deep = at(x - 2 * dx, y - 2 * dy);
      const inner = at(x - 3 * dx, y - 3 * dy);
      let slope = apron;
      if (inside(deep, owner) && lightness(deep) <= lightness(fore) + 3) {
        slope = Math.max(slope, (py - lightness(deep)) / 2);
        if (inside(inner, owner) && lightness(inner) <= lightness(deep) + 3) {
          slope = Math.max(slope, (py - lightness(inner)) / 3);
        }
      }
      const valley = inside(deep, owner) && apron > 10 && lightness(deep) > lightness(fore) + 6;
      const brightLip = firstY >= ceiling - 8 && firstY <= ceiling + 14 &&
        firstY - py <= Math.max(5, Math.min(valley ? 52 : 32, 2 * slope + 5));
      const risingApron = apron >= 3 && firstY > py && firstY - py <= Math.min(23, 2 * slope + 5);
      if (!nearColour && !brightLip && !risingApron) return;

      let back = -1, depth = 1, peak = first, peakOffset = 1;
      for (; depth <= (risingApron ? 24 : 14); depth++) {
        const q = at(x + dx * depth, y + dy * depth);
        if (!readable(q)) return;
        if (coreAt(q) >= 250) {
          if (!inside(q, owner)) return;
          back = q;
          break;
        }
        if (!canAdd(q) || (coreAt(q) && owners.get(q) !== owner) || chromaShift(q, p) > 12) return;
        if (lightness(q) > lightness(peak)) {
          peak = q;
          peakOffset = depth;
        }
      }
      if (back < 0 || depth < 2 || !matchesPigment(back, seedPaint[owner])) return;
      const endY = lightness(back), peakY = lightness(peak);
      if (![1, 2, 3].some(d => inside(at(x + dx * (depth + d), y + dy * (depth + d)), owner))) return;
      let smooth = nearColour && Math.abs(endY - py) <= 13;
      const crest = brightLip && peakY >= ceiling - 1 && peakY <= ceiling + 14 &&
        maxChannel(peak) < 249 &&
        tint(peak) + 2 >= Math.min(15, tint(fore)) * .65 &&
        (slope >= 2 || Math.abs(firstY - py) <= 3);
      // Accumulated contrast on the route from the seed can leave both ramps
      // unselected. Look for a single rounded crest with several measured
      // intermediate tones on each side. A flat printed stripe with abrupt
      // sides, even at exactly the same peak RGB, has no such profile.
      const farApron = at(x + dx * (depth + 1), y + dy * (depth + 1));
      let rounded = risingApron && inside(farApron, owner) && endY - lightness(farApron) >= 3 &&
        peakY >= Math.max(py, endY) + 8 && matchesPigment(peak, seedPaint[owner]) &&
        maxChannel(peak) < 249;
      if (rounded) {
        let rise = 0, fall = 0, last = py;
        for (let d = 1; d <= depth; d++) {
          const q = at(x + dx * d, y + dy * d), level = lightness(q);
          const step = (d <= peakOffset ? 1 : -1) * (level - last);
          if (step < -2 || step > 23 || !matchesPigment(q, seedPaint[owner])) {
            rounded = false;
            break;
          }
          if (step >= 2 && d <= peakOffset) rise++;
          if (step >= 2 && d > peakOffset) fall++;
          last = level;
        }
        rounded = rounded && rise >= 3 && fall >= 3;
      }
      if (!smooth && !crest && !rounded) return;
      const pk = 4 * p, bk = 4 * back;
      for (let d = 1; d < depth && smooth; d++) {
        const k = 4 * at(x + dx * d, y + dy * d);
        for (let ch = 0; ch < 3; ch++) {
          const expected = src[pk + ch] + (src[bk + ch] - src[pk + ch]) * d / depth;
          if (Math.abs(src[k + ch] - expected) > 4) {
            smooth = false;
            break;
          }
        }
      }
      if (!smooth && !crest && !rounded) return;
      // The same flanks and crest must exist on both nearby normals. Allow
      // their position to shift with a diagonal or gently curving contour.
      for (const sign of [-1, 1]) {
        let support = false;
        for (const offset of [0, -1, 1, -2, 2]) {
          const fx = x - 2 * dy * sign + dx * offset, fy = y + 2 * dx * sign + dy * offset;
          const h = at(fx + dx * peakOffset, fy + dy * peakOffset);
          if (!readable(h) || distance2(h, peak) > 265) continue;
          if (rounded && ![peakOffset >> 1, (peakOffset + depth) >> 1].every(d => {
            const q = at(fx + dx * d, fy + dy * d);
            return readable(q) && distance2(q, at(x + dx * d, y + dy * d)) <= 360;
          })) continue;
          const supports = (depth, step, anchor) => {
            for (let n = 0; n <= 4; n++) {
              const a = at(fx + dx * (depth + step * n), fy + dy * (depth + step * n));
              if (inside(a, owner) && chromaShift(a, anchor) <= 10 &&
                  Math.abs(lightness(a) - lightness(anchor)) <= (smooth ? 13 : 36)) return true;
            }
            return false;
          };
          if (supports(0, -1, p) && supports(depth, 1, back)) {
            support = true;
            break;
          }
        }
        if (!support) return;
      }
      for (let d = 1; d < depth; d++) {
        const q = at(x + dx * d, y + dy * d);
        // A dark groove beside the bright bevel is a separate feature. Paint
        // only the clipped shoulder of the profile, up to its downward step.
        if ((!smooth && !rounded && lightness(q) < Math.max(py - 3, ceiling - 11)) ||
            !matchesPigment(q, seedPaint[owner])) break;
        write(q, 255, p, p);
      }
      if (rounded) {
        crestFlanks.add(p);
        crestFlanks.add(back);
      }
    }

    // A one-sided tonal cutoff is not sufficient evidence for another face.
    // Follow a measured gradient from paint to a separately visible contour.
    // Parallel profiles must end on the same edge. Stop on the paint side;
    // existing antialiasing owns the mixed boundary samples.
    function finishShadedContour(x, y, dx, dy, p, owner) {
      const start = lightness(p), paint = seedPaint[owner];
      const sign = start >= paint.level ? 1 : -1, bound = paint.level + sign * tonalLimit;
      if (Math.abs(start - bound) > (sign > 0 ? 29 : 5)) return;
      const along = (depth, side = 0) => at(x + dx * depth - dy * side, y + dy * depth + dx * side);
      const inner = along(-2), first = along(1);
      if (!inside(inner, owner) || !readable(first) || !canAdd(first)) return;
      const firstY = lightness(first);
      const slope = sign > 0 ? Math.max(start - lightness(along(-1)), (start - lightness(inner)) / 2) :
        (start - lightness(inner)) / 2;
      const rising = sign > 0 && firstY > start && slope >= 2 &&
        firstY - start <= Math.min(24, 2 * slope + 6);
      if (Math.min(Math.abs(start - bound), rising ? Math.abs(firstY - bound) : Infinity) > 5 ||
          Math.abs(firstY - bound) > (sign > 0 ? 15 : 5) || sign * slope < -1) return;
      const maxDepth = Math.min(48, Math.max(10, Math.round(Math.min(W, H) / 40)));
      let extreme = start, last = start, previous = p, end = 0;
      // A photographed edge can span several pixels. A reversal near the foot
      // of the measured ramp may be its first mixed sample.
      for (let d = 1; d <= maxDepth; d++) {
        const q = along(d);
        if (!readable(q)) return;
        const level = lightness(q);
        if ((Math.abs(level - last) > 12 && !(d === 1 && rising)) || chromaShift(previous, q) > 10 ||
            sign * (extreme - level) > 5 || !matchesPigment(q, paint) || !canAdd(q, sign < 0 ? previous : undefined)) {
          end = d - 1;
          break;
        }
        if ((coreAt(q) && owners.get(q) !== owner) || chromaShift(p, q) > 10 ||
            sign * (level - bound) > (sign > 0 ? 24 : 27) ||
            (sign > 0 && (maxChannel(q) >= 249 ||
              (tint(inner) > 24 && tint(q) < tint(inner) * .6)))) return;
        if (sign * (level - extreme) > 0) extreme = level;
        previous = q;
        last = level;
      }
      if (!end || (sign < 0 && end < 2) || sign * (extreme - start) < 3) return;
      function edgeContrast(depth, side) {
        const a = along(depth, side);
        if (!readable(a) || distance2(a, previous) > 540) return 0;
        let contrast = 0;
        for (let step = 1; step <= 4; step++) {
          const b = along(depth + step, side);
          if (!readable(b)) break;
          const diff = lightness(b) - lightness(a);
          if (sign > 0 && (diff >= 0 || coreAt(b))) continue;
          if (Math.abs(diff) > Math.abs(contrast)) contrast = diff;
        }
        return contrast;
      }
      const contrast = edgeContrast(end, 0);
      if (Math.abs(contrast) < (sign > 0 ? 55 : 20)) return;
      let matching = false;
      for (const side of [-2, 2]) {
        const mid = Math.floor(end / 2), parallel = along(mid, side);
        if (![1, 2, 3, 4, 5].some(n => inside(along(-n, side), owner)) ||
            !readable(parallel) || distance2(parallel, along(mid)) > 280) return;
        let supported = false;
        for (const offset of [0, -1, 1, -2, 2, -3, 3]) {
          const step = edgeContrast(end + offset, side);
          if (Math.abs(step) >= (sign > 0 ? 40 : 16)) {
            supported = true;
            if (step * contrast > 0) matching = true;
          }
        }
        if (!supported) return;
      }
      if (!matching || !hasSeedSide(x, y, owner)) return;
      for (let d = 1; d <= end; d++) write(along(d), 255, p, p);
      // The cutoff can be jagged from JPEG noise. Compare the original RGB
      // profile on adjacent normals too, starting each one in its own core.
      // A different material, a mixed edge or a diverging slope ends that ray.
      for (const side of [-2, -1, 1, 2]) {
        let d = 0;
        while (d >= -4 && !inside(along(d, side), owner)) d--;
        if (d < -4) continue;
        let prev = along(d, side);
        if (distance2(prev, along(d)) > 144) continue;
        for (d++; d <= end; d++) {
          const q = along(d, side), normal = along(d);
          if (!readable(q) || !canAdd(q, sign < 0 ? prev : undefined) ||
              (coreAt(q) && owners.get(q) !== owner) || distance2(q, normal) > 108 ||
              chromaShift(q, normal) > 6 || !matchesPigment(q, paint)) break;
          write(q, 255, p, p);
          prev = q;
        }
      }
    }

    // A shallow raised stripe can lose its bright centre to both tonal
    // cutoffs. Restore it only between independently selected flanks of one
    // surface. The source must rise from both sides, retain the paint tint,
    // and repeat the same profile along the stripe.
    function fillPaintCrest(x, y, dx, dy, p, fore, owner) {
      const startY = lightness(p), outerY = lightness(fore);
      if (startY - outerY < 3 || startY - outerY > 22) return;
      let peak = p, peakDepth = 0, previousY = startY;
      for (let d = 1; d <= 6; d++) {
        const q = at(x + dx * d, y + dy * d);
        if (!readable(q)) return;
        const level = lightness(q);
        if (Math.abs(level - previousY) > 21 || chromaShift(q, p) > 13) return;
        if (coreAt(q) >= 250) {
          const deep = at(x + dx * (d + 1), y + dy * (d + 1));
          if (d < 3 || !peakDepth || !inside(q, owner) || !inside(deep, owner)) return;
          const endY = lightness(deep), peakY = lightness(peak);
          if (level - endY < 3 || level - endY > 22 || Math.abs(endY - outerY) > 24 ||
              peakY < Math.max(startY, level) + 5 || peakY - Math.min(outerY, endY) > 40) return;
          const k = peak * 4;
          if (Math.max(src[k], src[k+1], src[k+2]) >= 250 ||
              tint(peak) < Math.max(tint(fore), tint(deep)) * .55) return;
          const supported = [-1, 1].every(sign => [0, -1, 1].some(offset => {
            const fx = x - dy * sign + dx * offset, fy = y + dx * sign + dy * offset;
            const a = at(fx, fy), b = at(fx + dx * d, fy + dy * d);
            const apex = at(fx + dx * peakDepth, fy + dy * peakDepth);
            return inside(a, owner) && inside(b, owner) && readable(apex) &&
              distance2(a, p) <= 600 && distance2(b, q) <= 600 && distance2(apex, peak) <= 320;
          }));
          if (!supported) return;
          for (let i = 1; i < d; i++) write(at(x + dx * i, y + dy * i), 255, p, p);
          crestFlanks.add(p);
          crestFlanks.add(q);
          return;
        }
        if (!canAdd(q) || (coreAt(q) && owners.get(q) !== owner) || level < Math.min(startY, previousY) - 3) return;
        // A second rise after a distinct dip is not a single reflection.
        if (previousY < lightness(peak) - 5 && level > previousY + 4) return;
        if (level > lightness(peak)) { peak = q; peakDepth = d; }
        previousY = level;
      }
    }

    // The projection estimates the original paint contribution along a local
    // RGB segment. A coloured marking outside that segment is not a mixture.
    function fraction(q, foreground, background, residualLimit) {
      const a = foreground * 4, b = background * 4, k = q * 4;
      const dr = src[a] - src[b], dg = src[a + 1] - src[b + 1], db = src[a + 2] - src[b + 2];
      const r = src[k] - src[b], g = src[k + 1] - src[b + 1], blue = src[k + 2] - src[b + 2];
      const t = (r * dr + g * dg + blue * db) / (dr * dr + dg * dg + db * db);
      const residual = (r - t * dr) ** 2 + (g - t * dg) ** 2 + (blue - t * db) ** 2;
      return residual <= residualLimit && t >= -.08 && t <= 1.08 ? t : NaN;
    }

    // A short dark slot may end in two antialiased samples. Fit the paint
    // fraction along its length only if the parallel tip agrees, and the
    // original core brackets the slot on both sides. No ink pixel is a seed.
    function finishSlotTip(x,y,dx,dy,p,owner) {
      const tip=at(x+dx,y+dy), ink=at(x+2*dx,y+2*dy);
      if (!outside(tip) || !outside(ink) || lightness(p)-lightness(ink)<65 ||
          !canAdd(tip) || coreAt(tip)) return;
      function proportion(offset) {
        const xx=x-dy*offset, yy=y+dx*offset;
        const surface=at(xx,yy), q=at(xx+dx,yy+dy), b=at(xx+2*dx,yy+2*dy), deep=at(xx+3*dx,yy+3*dy);
        if (!inside(surface,owner) || !outside(q) || !outside(b) || !outside(deep)) return NaN;
        const contrast=lightness(surface)-lightness(b);
        if (contrast<65 || tint(b)>28 || chromaShift(surface,p)>16 ||
            Math.abs(lightness(b)-lightness(deep))>contrast*.22 ||
            chromaShift(b,deep)>12) return NaN;
        return fraction(q,surface,b,100);
      }
      const amount=proportion(0);
      if (!(amount>=.25 && amount<=.78)) return;
      const bracketed=sign=>[1,2,3].some(d=>{
        const xx=x-sign*dy*d, yy=y+sign*dx*d;
        // A conservative crop may stop just short of the lip. Two successive
        // full-coverage samples farther along the slot still identify its side.
        return [1,2,3].some(depth=>inside(at(xx+depth*dx,yy+depth*dy),owner) &&
          inside(at(xx+(depth+1)*dx,yy+(depth+1)*dy),owner));
      });
      if (!bracketed(-1) || !bracketed(1)) return;
      const twin=[-1,1].some(side=>{
        const other=proportion(side);
        return other>=.25 && other<=.78 && Math.abs(amount-other)<=.15 &&
          (inside(at(x-dx,y-dy),owner) || inside(at(x-dx-dy*side,y-dy+dx*side),owner));
      });
      if(twin) write(tip,Math.round(amount*255),p,p);
    }

    // A fold between two selected paint faces has full geometric coverage.
    // Only close a narrow interruption with an RGB profile between its two
    // selected flanks. An actual dark seam or bright marking is an extremum.
    function fillFold(x, y, dx, dy, p, owner) {
      const first = at(x + dx, y + dy);
      if (!readable(first) || coreAt(first) >= 250 || !canAdd(first)) return;
      for (let depth = 2; depth <= 3; depth++) {
        const back = at(x + dx * depth, y + dy * depth);
        if (!readable(back)) return;
        const oppositeOwner = owners.get(back);
        if (!oppositeOwner || !inside(back, oppositeOwner)) {
          if (coreAt(back) || !canAdd(back)) return;
          continue;
        }
        const beyond = at(x + dx * (depth + 1), y + dy * (depth + 1));
        if (!inside(beyond, oppositeOwner)) return;
        const brightest = Math.max(lightness(p), lightness(back));
        const darkest = Math.min(lightness(p), lightness(back));
        if (brightest - darkest < 15 || darkest < brightest * .55) return;
        if (chromaShift(p, back) > 21) return;
        let mixed = false;
        for (let d = 1, previous = 1; d < depth; d++) {
          const q = at(x + dx * d, y + dy * d);
          const t = fraction(q, p, back, 156);
          if (!(t >= -.04 && t <= previous + .06)) return;
          if (t > .08 && t < .92) mixed = true;
          previous = t;
        }
        if (!mixed) return;
        const supported = [-1, 1].every(sign => [0, -1, 1].some(offset => {
          const fx = x - dy * sign + dx * offset, fy = y + dx * sign + dy * offset;
          const a = at(fx, fy);
          if (!inside(a, owner) || distance2(a, p) >= 800) return false;
          // The adjacent normal may contain one more transition sample.
          return [depth, depth + 1].some(d => {
            const b = at(fx + dx * d, fy + dy * d);
            return inside(b, oppositeOwner) && distance2(b, back) < 800;
          });
        }));
        if (supported) for (let d = 1; d < depth; d++) write(at(x + dx * d, y + dy * d), 255, p, p);
        return;
      }
    }

    const rimRay = [], rimCoverage = [];
    // The core may stop before a reflective silhouette. Read one complete
    // normal profile from the immutable input: at most two rising paint
    // samples, then at most two mixed samples against a stable dark field.
    function reflectiveRim(x, y, dx, dy, p, fore, deep, owner) {
      const ray = rimRay;
      ray[0] = p;
      for (let d = 1; d <= 7; d++) {
        const q = at(x + dx * d, y + dy * d);
        if (!readable(q)) return false;
        const weight = coreAt(q);
        if (weight && (d > 4 || weight >= 250 || owners.get(q) !== owner)) return false;
        ray[d] = q;
      }
      const back = ray[5], backY = lightness(back), frontY = lightness(fore);
      if (backY > 86 || frontY - backY < 65 || lightness(p) < frontY - 6 ||
          distance2(back, ray[6]) > 550 || distance2(back, ray[7]) > 550 ||
          distance2(fore, deep) > 1600 || chromaShift(back, fore) > 36) return false;
      let peak = 0;
      while (peak < 2 && lightness(ray[peak + 1]) > lightness(ray[peak])) peak++;
      const paint = ray[peak], peakY = lightness(paint);
      // A bright bevel can rise more than an ordinary interior fold. Verify
      // the same rim between paint and photographic exterior on both flanks.
      const brightBevel = peak > 0 && photoExterior && photoExterior(back) && frontY >= 128 &&
        tint(fore) <= 22 && tint(paint) <= 22 &&
        peakY-frontY <= (frontY-backY)*.46 && [-1,1].every(sign => {
          const tx=x-dy*sign, ty=y+dx*sign;
          const inner=at(tx-dx,ty-dy), outer=at(tx+5*dx,ty+5*dy);
          if (!inside(inner,owner) || outer<0 || !photoExterior(outer)) return false;
          for (let d=0;d<=3;d++) {
            const rim=at(tx+d*dx,ty+d*dy);
            if (readable(rim) && Math.abs(lightness(rim)-peakY)<=16 && chromaShift(rim,paint)<=12) return true;
          }
          return false;
        });
      if (peakY < frontY || (peakY > frontY + 48 && !brightBevel) || chromaShift(paint, fore) > 21 ||
          !tangentSupport(x, y, dx, dy, 5, fore, back, owner, 1600, 2)) return false;
      let covered = 0, previous = 1;
      for (let d = 1; d <= 4; d++) {
        const q = ray[d];
        let amount = 1;
        if (d <= peak) {
          if (chromaShift(q, fore) > 21) return false;
        } else {
          amount = Math.abs(lightness(q) - backY) <= 14 ? 0 : fraction(q, paint, back, 420);
          if (!(amount >= -.08 && amount <= previous + .06)) return false;
          if (previous < .14 && amount >= .14) return false;
          if (d > peak + 2 && amount >= .14) return false;
        }
        previous = amount;
        if (amount >= .14) {
          if (!canAdd(q)) {
            // A protected mixed sample outside the peak cannot invalidate an
            // already verified inner bevel. The background matte owns it.
            if (brightBevel && d > peak && covered >= peak) break;
            return false;
          }
          rimCoverage[d] = Math.min(255, Math.round(amount * 255));
          covered = d;
        }
      }
      for (let d = 1; d <= covered; d++) {
        // A clipped neutral apex over a darker face contains no reliable
        // pigment sample. Its neighbours keep their measured coverage.
        const k = ray[d] * 4;
        if (d <= peak && Math.min(src[k], src[k+1], src[k+2]) >= 248 &&
            Math.max(src[k], src[k+1], src[k+2]) >= 254 && lightness(ray[d]) >= frontY + 16) continue;
        write(ray[d], rimCoverage[d], p, paint);
      }
      return covered > 0;
    }

    function write(p, weight, anchor, foreground) {
      if (weight === coreAt(p) || keepFootprint && !coreAt(p)) return;
      if (!softened) {
        softened = copyWeightMap(core, storage);
        softenedAt = pixelReader(softened);
        setSoftened = pixelWriter(softened);
      }
      const firstChange = softenedAt(p) === coreAt(p);
      if (firstChange) changed++;
      // Keep the strongest supported coverage and its source face at corners.
      if (firstChange || weight > softenedAt(p)) {
        setSoftened(p, weight);
        if (weight < 255) {
          edgeSamples ||= outputMap(Uint32Array, W, H, core instanceof PixelTiles, storage);
          const sample = edgeSample(src, foreground, weight);
          if (edgeSamples instanceof PixelTiles) edgeSamples.set(p, sample);
          else edgeSamples[p] = sample;
        }
        if (!coreAt(p)) added.set(p, anchor);
      }
    }

    for (const p of pixels) {
      if (++work % 1024 === 0) yield;
      if (coreAt(p) !== 255) continue;
      const x = p % W, y = (p / W) | 0, interiorMinimum = localBoundaryModel ? 250 : 1;
      const interior = (!x || coreAt(p - 1) >= interiorMinimum) && (x + 1 === W || coreAt(p + 1) >= interiorMinimum) &&
        (!y || coreAt(p - W) >= interiorMinimum) && (y + 1 === H || coreAt(p + W) >= interiorMinimum);
      if (interior) continue;
      const owner = owners.get(p);
      for (const [dx, dy] of dirs) {
        const first = at(x + dx, y + dy);
        if (seedPaint && outside(first) && canAdd(first)) {
          // The centre of a three-pixel dip need not border a painted pixel.
          for (let n=1;n<=2;n++) {
            const q=at(x+n*dx,y+n*dy);
            if (!outside(q) || !canAdd(q)) break;
            const xx=x+n*dx, yy=y+n*dy;
            if (!added.has(q)) finishGrooveGap(xx,yy,dx,dy,p,owner,q);
            for (const sign of [-1,1]) {
              if (added.has(q)) break;
              const trough=at(xx+sign*dx,yy+sign*dy);
              if (readable(trough) && (inside(trough,owner) || (!coreAt(trough) && canAdd(trough))) &&
                  lightness(trough)<lightness(q))
                finishGrooveGap(xx+sign*dx,yy+sign*dy,dx,dy,p,owner,q);
            }
          }
        }
        if (localBoundaryModel && readable(first) && !coreAt(first)) finishSlotTip(x, y, dx, dy, p, owner);
        if (localBoundaryModel && readable(first) && coreAt(first) < 250 && inside(at(x - dx, y - dy), owner)) {
          fillFold(x, y, dx, dy, p, owner);
          fillPaintCrest(x, y, dx, dy, p, at(x - dx, y - dy), owner);
          if (seedPaint && matchesPigment(p, seedPaint[owner])) {
            finishInteriorBand(x, y, dx, dy, p, at(x - dx, y - dy), owner);
            finishShadedContour(x, y, dx, dy, p, owner);
          }
        }
        if (!readable(first) || coreAt(first) >= 250) continue;
        const fore = at(x - dx, y - dy), deep = at(x - dx * 2, y - dy * 2);
        // Keep thin lines and tips full strength. Both inside samples must
        // belong to this scope, even when painting several faces together.
        if (!inside(fore, owner) || !inside(deep, owner)) continue;
        if (localBoundaryModel && reflectiveRim(x, y, dx, dy, p, fore, deep, owner)) continue;
        if (!outside(first)) continue;
        const second = at(x + dx * 2, y + dy * 2);
        if (localBoundaryModel && outside(second)) {
          const optical = pigmentContourWeight(src, W, H, p, dx, dy, null);
          if (optical) write(p, optical, p, fore);
        }
        for (const depth of [2, 3]) {
          const back = at(x + dx * depth, y + dy * depth);
          const farther = at(x + dx * (depth + 1), y + dy * (depth + 1));
          if (!outside(back) || !outside(farther) || depth === 3 && !outside(second)) continue;
          const span = distance2(fore, back);
          const match = Math.max(48, Math.min(324, span * .06));
          if (span < 300) continue;
          const foregroundY = lightness(fore), outsideY = lightness(back);
          const darkBoundary = outsideY <= 56 && foregroundY - outsideY >= 28;
          // A stronger pigment on the outside can be a colored frame carrying
          // reflected light. Its pale fringe is insufficient paint evidence.
          const exteriorPigment = tint(back) > Math.max(24, tint(fore) * Math.min(1, outsideY / foregroundY) + 12);
          // An extended dark flank establishes a silhouette independently
          // from the mixed pixel. A narrow dark line can lead back to paint.
          const darkExterior = outsideY <= 86 && foregroundY - outsideY >= 55 && [2, 3].every(offset => {
            const q = at(x + dx * (depth + offset), y + dy * (depth + offset));
            return outside(q) && lightness(q) <= Math.min(86, outsideY + 15);
          });
          const flankMatch = darkExterior ? Math.max(match, Math.min(1600, span * .03)) : match;
          if (distance2(fore, deep) > flankMatch || distance2(back, farther) > flankMatch) continue;
          // If only one plane of a fold was picked, its contribution ends
          // between two stable paint tones. A small JPEG undershoot on the
          // selected rim can otherwise make the centre projection exceed 1.
          const planeContrast = Math.abs(foregroundY - outsideY);
          if (localBoundaryModel && chromaShift(fore, back) <= 21 && Math.min(foregroundY, outsideY) >= 86 &&
              planeContrast >= 26 && planeContrast <= 100 && [2, 3].every(offset => {
                const q = at(x + dx * (depth + offset), y + dy * (depth + offset));
                return outside(q) && distance2(q, back) <= 450;
              }) && tangentSupport(x, y, dx, dy, depth, fore, back, owner, 450, 2)) {
            const overshoot = (lightness(p) - foregroundY) * Math.sign(foregroundY - outsideY);
            const paint = overshoot > 0 && overshoot <= 13 ? p : fore;
            const center = fraction(p, paint, back, match), near = fraction(first, paint, back, match);
            const far = depth === 3 ? fraction(second, paint, back, match) : 0;
            if (center >= .23 && near >= -.08 && near <= 1.03 && center + .04 >= near &&
                far >= -.08 && near + .04 >= far && (depth === 2 || near - far >= .13)) {
              if (center < .97) write(p, Math.round(center * 255), p, paint);
              if (near >= .12 && canAdd(first)) write(first, Math.min(255, Math.round(near * 255)), p, paint);
              if (far >= .12 && canAdd(second)) write(second, Math.round(far * 255), p, paint);
              break;
            }
          }
          const center = fraction(p, fore, back, match), near = fraction(first, fore, back, match);
          // A tonal cutoff can fall a pixel before the real edge. Recover
          // pure paint only when the same silhouette appears on both sides.
          if (depth === 2 && center >= .97 && near >= .97 && distance2(fore, first) <= match && canAdd(first, p)) {
            const continuousRim = [-1, 1].every(sign => {
              const fx = x - dy * sign, fy = y + dx * sign;
              const inner = at(fx - dx, fy - dy), rim = at(fx + dx, fy + dy), exterior = at(fx + dx * 2, fy + dy * 2);
              return inside(inner, owner) && readable(rim) && outside(exterior) &&
                distance2(rim, fore) <= match && distance2(exterior, back) <= match;
            });
            if (continuousRim) { write(first, 255, p, fore); break; }
          }
          if (!(center >= .52 && center - near >= .10 && near <= .82)) continue;
          const far = depth === 3 ? fraction(second, fore, back, match) : 0;
          if (depth === 3 && !(center >= .82 && near >= .53 && far >= .18 && far <= .49 && near - far >= .16)) continue;
          const adjustCenter = center < .965;
          // A dark flank beside brighter paint can be a seam or printed
          // mark. Color mixing alone cannot justify extending onto it.
          const adjustNear = !exteriorPigment && (!darkBoundary || darkExterior) && near >= .17 && canAdd(first);
          const adjustFar = depth === 3 && adjustNear && canAdd(second);
          if ((!adjustCenter && !adjustNear) ||
              !tangentSupport(x, y, dx, dy, depth, fore, back, owner, flankMatch, darkExterior ? 2 : 1)) continue;
          if (adjustCenter) write(p, Math.round(center * 255), p, fore);
          if (adjustNear) write(first, Math.round(near * 255), p, fore);
          if (adjustFar) write(second, Math.round(far * 255), p, fore);
          break;
        }
      }
    }
    if (softened) for (const p of crestFlanks) {
      const current = softenedAt(p);
      if (current < 255) {
        if (coreAt(p) === 255) changed--;
        else if (coreAt(p) === current) changed++;
        setSoftened(p, 255);
      }
    }
    return { weights: softened || core, added: added, changed: changed, edgeSamples: edgeSamples };
  }

  async function runSelectionJob(job, isCancelled) {
    let deadline = 0;
    while (!isCancelled || !isCancelled()) {
      const step = job.next();
      if (step.done) return step.value;
      if (performance.now() >= deadline) {
        // A posted task gives pending input/Worker cancellation a turn without
        // the nested-timer clamp. Keep the timer path on older browsers.
        if (global.scheduler?.postTask) await global.scheduler.postTask(() => {});
        else await new Promise(function (resume) { setTimeout(resume, 0); });
        deadline = performance.now() + 7;
      }
    }
    return null;
  }

  function buildConnectedSelectionAsync(imageData, W, H, opts) {
    opts = opts || {};
    return runSelectionJob(connectedSelection(imageData, W, H, opts), opts.isCancelled);
  }

  // Scope ownership describes how the user selected pixels. The paint
  // reference follows the original material across supported scope boundaries.
  function* paintReferences(src, W, H, weights, faceIds, automatic, options) {
    const N = W * H;
    if (!src || !weights || !N || weights.length !== N || src.length !== N * 4) return null;
    const storage = workingStorage(options, 'paintReferences');
    // Compact outputs already know the exact allocated runs. Traverse their
    // union in raster order without rediscovering a bounding box from pixels.
    let ranges;
    if (weights instanceof RasterRuns) {
      ranges = [];
      weights.runs.forEach((run, id) => {
        const start = id * 1024, end = start + run.length;
        if (ranges.length && ranges[ranges.length - 1] === start) ranges[ranges.length - 1] = end;
        else ranges.push(start, end);
      });
    } else ranges = yield* maskRowRanges(weights, W, H, options.weightsBBox, storage);
    const references = outputMap(Uint16Array, W, H, !!options.deferWideMaps, storage);
    const weightAt = pixelReader(weights), faceAt = faceIds && pixelReader(faceIds);
    const referenceAt = pixelReader(references), setReference = pixelWriter(references);
    const queue = new PixelQueue(N, storage);
    const reuse = automatic?.weights?.length === N && automatic?.references?.length === N;
    let domains = !reuse && faceIds && faceIds.length === N ? new RasterRuns(Uint32Array, W, H, storage) : null;
    const selected = p => weightAt(p) > 0 && src[p * 4 + 3] >= 8;
    const blackMarker = 0xffff;
    const materialFaces = [null];
    const maxGap = Math.max(1, Math.min(4, Math.round(Math.min(W, H) / 480)));
    const rayDirections = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const positiveDirections = [[1, 0], [0, 1]];
    const region = options.regionMask, exclusion = options.exclusionMask;
    const canRead = p => src[p * 4 + 3] >= 8 && (!region || !!region[p]) && (!exclusion || !exclusion[p]);
    const tone = p => {
      const k = p * 4;
      return luminance(src[k], src[k + 1], src[k + 2]);
    };
    // Bin linear luminance in sRGB code units to keep the existing compact
    // reference map and the same precision in shadows as in the source.
    const paintLightness = p => {
      const k = p * 4;
      return encodeSrgb(paintLuminance(src[k], src[k + 1], src[k + 2]));
    };
    const redGreen = p => src[p * 4] - src[p * 4 + 1];
    const blueGreen = p => src[p * 4 + 2] - src[p * 4 + 1];
    let hasBlack = false;
    let head = 0, tail = 0, work = 0;

    function neighbors(p, visit) {
      const x = p % W;
      if (x) visit(p - 1);
      if (x + 1 < W) visit(p + 1);
      if (p >= W) visit(p - W);
      if (p + W < N) visit(p + W);
    }

    function matchingTint(ay, ar, ab, by, br, bb, shadow = false) {
      const shade = Math.min(ay, by);
      if (Math.max(Math.abs(ar - br), Math.abs(ab - bb)) <= 7 + shade * .055) return true;
      if (shade < (shadow ? 12 : 25)) return false;
      const floor = shadow ? 16 : 48;
      const a = Math.max(floor, ay), b = Math.max(floor, by);
      return Math.max(Math.abs(ar / a - br / b), Math.abs(ab / a - bb / b)) <= .105;
    }

    function continuousPaint(p, q) {
      if (!canRead(p) || !canRead(q)) return false;
      const py = tone(p), qy = tone(q);
      if (Math.abs(py - qy) > 20 + Math.min(py, qy) * .23) return false;
      return matchingTint(py, redGreen(p), blueGreen(p), qy, redGreen(q), blueGreen(q));
    }

    function step(p, dx, dy) {
      const x = p % W + dx, y = (p / W | 0) + dy;
      return x >= 0 && x < W && y >= 0 && y < H ? y * W + x : -1;
    }

    function continuesPaintRamp(p, q, dx, dy) {
      const before = step(p, -dx, -dy), after = step(q, dx, dy);
      if (before < 0 || after < 0 || domains.get(before) !== domains.get(p) || domains.get(after) !== domains.get(q) ||
          weightAt(before) < 250 || weightAt(after) < 250 || !canRead(before) || !canRead(after)) return false;
      const py = tone(p), qy = tone(q);
      const left = py - tone(before), right = tone(after) - qy;
      const jump = qy - py, trend = (left + right) * .5;
      // A real step sits between flatter flanks. A smoothly lit surface
      // keeps changing in the same direction on both sides of the split.
      return Math.abs(left) >= 2 && Math.abs(right) >= 2 && left * right > 0 && jump * trend > 0 &&
        Math.abs(jump) <= 16 && Math.abs(jump - trend) <= Math.max(4, Math.abs(trend) * .45) &&
        Math.max(Math.abs(redGreen(p) - redGreen(q)), Math.abs(blueGreen(p) - blueGreen(q))) <= 14;
    }

    // Average both ends of a short, fully covered flank. At low exposures a
    // JPEG step can vanish between two adjacent pixels of a continuous ramp.
    function flankChange(p, dx, dy) {
      const face = domains && domains.get(p);
      let near = tone(p), far = 0;
      for (let d = 1; d <= 5; d++) {
        p = step(p, dx, dy);
        if (p < 0 || weightAt(p) < 250 || !canRead(p) || (domains && domains.get(p) !== face)) return NaN;
        if (d <= 2) near += tone(p);
        else far += tone(p);
      }
      return (far - near) / 3;
    }

    function reflectionAcross(p, q, dx, dy, direction) {
      // Follow the light through both interiors. A printed edge may have a
      // smooth antialiased contact but has no rising flanks on either side.
      if (!(-direction * flankChange(p, -dx, -dy) >= 1 && direction * flankChange(q, dx, dy) >= 1)) return false;
      for (let d = 0; d < 5; d++) { p = step(p, -dx, -dy); q = step(q, dx, dy); }
      const low = (direction > 0 ? p : q) * 4, high = (direction > 0 ? q : p) * 4;
      let gains = 0, smallest = Infinity, largest = 0, minFraction = Infinity, maxFraction = 0;
      for (let c = 0; c < 3; c++) {
        const a = linearSrgb[src[low + c]], b = linearSrgb[src[high + c]];
        if (b + .012 < a) return false;
        if (src[high + c] >= 249) continue; // The sensor cannot measure the excess in this channel.
        const gain = b - a, fraction = gain / (1 - a);
        smallest = Math.min(smallest, gain); largest = Math.max(largest, gain);
        minFraction = Math.min(minFraction, fraction); maxFraction = Math.max(maxFraction, fraction);
        gains++;
      }
      return gains >= 2 && smallest > .008 && (largest - smallest <= .008 + largest * .40 ||
        maxFraction - minFraction <= .012 + maxFraction * .40);
    }

    // Reflected scenery can have a sharp front on a glossy curved surface.
    // Look for further, sustained neutral light *inside* the bright branch.
    // A flat printed stripe and a dark groove fail different parts of this test.
    function reflectedFront(dark, bright, dx, dy) {
      const lowDomain = domains.get(dark), highDomain = domains.get(bright);
      let base = dark;
      for (let d = 0; d < 2; d++) {
        base = step(base, -dx, -dy);
        if (base < 0 || domains.get(base) !== lowDomain || weightAt(base) < 250 || !canRead(base)) return null;
      }
      const low = base * 4, high = bright * 4;
      let primary = src[low] >= src[low + 1] ? 0 : 1;
      if (src[low + 2] > src[low + primary]) primary = 2;
      const floor = src[low + primary] * .80;
      if (src[dark * 4 + primary] < floor || src[high + primary] < floor || !neutralLightGain(src,low,high,primary)) return false;
      let samples = 0, rise = 0;
      for (let d = 1; d <= 10; d++) {
        bright = step(bright, dx, dy);
        if (bright < 0 || domains.get(bright) !== highDomain || weightAt(bright) < 250 || !canRead(bright)) break;
        const k = bright * 4;
        if (src[k + primary] < floor) break;
        samples++;
        if (d < 3) continue;
        rise = neutralLightGain(src,high,k,primary) && neutralLightGain(src,low,k,primary) ? rise + 1 : 0;
        if (rise >= 2) return true;
      }
      return samples >= 4 ? false : null;
    }

    function* contextualMidpoint(midpoint) {
      const reach = Math.max(6, Math.min(14, Math.round(Math.min(W, H) / 145)));
      const deep = midpoint < 26;
      const evidence = new Map();
      let darkRays = 0;
      if (deep) all.fill(0);
      for (let i = 0; i < tail; i++) {
        if (++work % 1024 === 0) yield;
        const start = queue.get(i), origin = paintLightness(start);
        if (weightAt(start) < 250 || !canRead(start)) continue;
        for (const [dx, dy] of rayDirections) {
          const next = step(start, dx, dy);
          if (next < 0 || weightAt(next) || !canRead(next)) continue;
          if (deep && !(flankChange(start, -dx, -dy) < -1)) continue;
          let at = start, previous = origin, rising = 0, supported = 0, floor = 255;
          let best = -1, brightest = 0;
          for (let d = 1; d <= reach; d++) {
            if (++work % 1024 === 0) yield;
            const q = step(at, dx, dy);
            if (q < 0 || weightAt(q) || !canRead(q)) break;
            const value = paintLightness(q), jump = value - previous;
            if (jump > 10 + Math.min(previous, value) * .11 || jump < -9 ||
                !matchingTint(origin, redGreen(start), blueGreen(start), value, redGreen(q), blueGreen(q), deep)) break;
            if (jump >= (deep ? 2 : 3)) rising++;
            if (value >= midpoint + 16 && value < 246) {
              if (supported === 3) { supported = 0; floor = 255; }
              floor = Math.min(floor, value);
              if (++supported === 3 && rising >= 2 && floor > brightest) { best = q; brightest = floor; }
            } else { supported = 0; floor = 255; }
            at = q;
            previous = value;
          }
          if (best >= 0 && (!deep || brightest >= origin + 4)) {
            if (deep) { all[Math.round(brightest)]++; darkRays++; }
            else evidence.set(best, Math.max(evidence.get(best) || 0, brightest));
          }
        }
      }
      // An isolated shadow may be broad. Count the boundary rays in the
      // existing histogram instead of retaining an entry for every pixel.
      if (deep) return darkRays >= 12 ? median(all, darkRays) : midpoint;
      if (evidence.size < 4) return midpoint;
      const candidates = [...evidence.values()].sort((a, b) => a - b);
      return Math.round(candidates[candidates.length >> 1]);
    }

    if (reuse) {
      // Re-added original pixels retain their automatic face reference, even
      // when a later erase stroke separates them from the rest of the face.
      for (let row = 0; row < ranges.length; row += 2) for (let p = ranges[row]; p < ranges[row + 1]; p++) {
        if (++work % 4096 === 0) yield;
        if (!automatic.weights[p] || !selected(p)) continue;
        const reference = automatic.references[p];
        if (!reference) hasBlack = true;
        setReference(p, reference || blackMarker);
        queue.set(tail++, p);
      }
      let nearest = 0;
      const inherit = q => {
        if (!referenceAt(q) && selected(q)) {
          setReference(q, nearest);
          queue.set(tail++, q);
        }
      };
      while (head < tail) {
        if (++work % 4096 === 0) yield;
        const p = queue.get(head++);
        nearest = referenceAt(p);
        neighbors(p, inherit);
      }
    } else if (domains) {
      // All automatic members normally have an owner. Only a manually supplied
      // partial map needs the second multi-source flood (in stable raster order).
      let missing = false;
      if (options.completeOwnership && faceIds instanceof RasterRuns) domains = faceIds.copy();
      else {
        for (let row = 0; row < ranges.length; row += 2) for (let p = ranges[row]; p < ranges[row + 1]; p++) {
          if (++work % 4096 === 0) yield;
          if (!selected(p)) continue;
          const owner = faceAt(p);
          if (owner) domains.set(p, owner);
          else missing = true;
        }
      }
      if (missing) {
        for (let row = 0; row < ranges.length; row += 2) for (let p = ranges[row]; p < ranges[row + 1]; p++) {
          if (++work % 4096 === 0) yield;
          if (domains.get(p)) queue.set(tail++, p);
        }
        let nearest = 0;
        const extend = q => {
          if (!domains.get(q) && selected(q)) {
            domains.set(q, nearest);
            queue.set(tail++, q);
          }
        };
        while (head < tail) {
          if (++work % 4096 === 0) yield;
          const p = queue.get(head++);
          nearest = domains.get(p);
          neighbors(p, extend);
        }
      }
    }

    const inner = storage.array(Uint32Array, 256), full = storage.array(Uint32Array, 256), all = storage.array(Uint32Array, 256);
    let domain = 0;
    const sameFace = p => !domains || domains.get(p) === domain;
    const isFull = p => weightAt(p) >= 250 && src[p * 4 + 3] >= 8 &&
      (!domains || referenceAt(p) === 1); // 1 is the current BFS marker. Final byte-derived references encode black as 0xffff or at least 18.
    const enqueue = p => {
      setReference(p, 1);
      queue.set(tail++, p);
    };
    const visit = q => { if (!referenceAt(q) && selected(q) && sameFace(q)) enqueue(q); };

    function histogramRank(histogram, rank, from = 0, to = 255) {
      let total = 0;
      for (let y = from; y <= to; y++) {
        total += histogram[y];
        if (total > rank) return y;
      }
      return 0;
    }

    function median(histogram, count, from = 0, to = 255) {
      return (histogramRank(histogram, Math.floor((count - 1) / 2), from, to) +
        histogramRank(histogram, Math.floor(count / 2), from, to)) / 2;
    }

    function bodyMidpoint(histogram, count) {
      const unclipped = count - histogram[0] - histogram[255];
      if (unclipped < 8 || unclipped * 2 < count) return median(histogram, count);
      const lower = histogramRank(histogram, Math.floor((unclipped - 1) * .25), 1, 254);
      const upper = histogramRank(histogram, Math.floor((unclipped - 1) * .75), 1, 254);
      // Quartile fences discard deep creases and extreme highlights only if
      // a body of credible tones remains. The floor tolerates quiet JPEG noise.
      const spread = Math.max(6, (upper - lower) * 1.5);
      const from = Math.max(1, Math.ceil(lower - spread));
      const to = Math.min(254, Math.floor(upper + spread));
      let inliers = 0;
      for (let y = from; y <= to; y++) inliers += histogram[y];
      return inliers >= 5 && inliers * 2 >= count ? median(histogram, inliers, from, to) : median(histogram, count);
    }

    for (let row = 0; row < ranges.length; row += 2) for (let start = ranges[row]; start < ranges[row + 1]; start++) {
      if (++work % 4096 === 0) yield;
      if (referenceAt(start) || !selected(start)) continue;
      domain = domains ? domains.get(start) : 0;
      head = tail = 0;
      enqueue(start);
      while (head < tail) {
        if (++work % 4096 === 0) yield;
        neighbors(queue.get(head++), visit);
      }

      let midpoint = paintLightness(start);
      let count = 0, innerCount = 0, rg = 0, bg = 0, innerRg = 0, innerBg = 0, nearClip = 0;
      if (tail > 1) {
        inner.fill(0); full.fill(0); all.fill(0);
        let allWeight = 0;
        for (let i = 0; i < tail; i++) {
          if (++work % 4096 === 0) yield;
          const p = queue.get(i), weight = weightAt(p), y = Math.round(paintLightness(p));
          all[y] += weight;
          allWeight += weight;
          if (weight < 250) continue;
          full[y]++;
          count++;
          if (domains) {
            rg += redGreen(p); bg += blueGreen(p);
            const k = p * 4;
            if (Math.max(src[k], src[k + 1], src[k + 2]) >= 248) nearClip++;
          }
          const x = p % W;
          if (x && x + 1 < W && p >= W && p + W < N &&
              isFull(p - 1) && isFull(p + 1) && isFull(p - W) && isFull(p + W)) {
            inner[y]++;
            innerCount++;
            if (domains) { innerRg += redGreen(p); innerBg += blueGreen(p); }
          }
        }
        // Favor the core once it has enough samples. Thin and soft-only
        // selections still get their own anchor from the pixels available.
        if (innerCount >= 5) midpoint = bodyMidpoint(inner, innerCount);
        else if (count) midpoint = bodyMidpoint(full, count);
        else midpoint = median(all, allWeight);
      } else if (weightAt(start) >= 250) {
        count = 1;
        if (domains) { rg = redGreen(start); bg = blueGreen(start); }
      }

      const measuredMidpoint = midpoint;
      // A clipped plateau cannot describe the original paint level. Use
      // the unclipped shoulder of the same selected surface when supported.
      if (midpoint >= 251) {
        const histogram = innerCount >= 5 ? inner : full;
        const sampleCount = innerCount >= 5 ? innerCount : count;
        const from = Math.round(midpoint) - 40;
        let usable = 0;
        for (let y = from; y <= 250; y++) usable += histogram[y];
        if (usable >= Math.max(8, sampleCount * .12)) midpoint = median(histogram, usable, from, 250);
      }
      // The first pick can land on a narrow occluded facet. Only a small
      // patch with a well-supported nearby rise borrows original-source
      // samples; those samples never acquire paint weight.
      const deepPick = !domains && midpoint < 26;
      const narrowPick = tail <= 512 && (tail <= 128 || innerCount < 12) && midpoint >= 26 && midpoint < 156;
      if (!reuse && count && (deepPick || narrowPick))
        midpoint = yield* contextualMidpoint(midpoint);

      let inherited = -1;
      // Ordinary brush propagation follows the edited mask. A small detached
      // patch can also inherit, but only across a short continuous source ray.
      // A manual erasure remains zero weight regardless of the reference.
      if (reuse && tail <= 96) {
        let closest = maxGap + 2, ambiguous = false;
        for (let i = 0; i < tail; i++) {
          for (const [dx, dy] of rayDirections) {
            let p = queue.get(i);
            for (let d = 1; d <= Math.min(closest, maxGap + 1); d++) {
              const q = step(p, dx, dy);
              if (q < 0 || !continuousPaint(p, q)) break;
              if (automatic.weights[q] >= 250) {
                const anchor = automatic.references[q];
                if (d < closest) { closest = d; inherited = anchor; ambiguous = false; }
                else if (anchor !== inherited) ambiguous = true;
                break;
              }
              p = q;
            }
          }
        }
        if (ambiguous) inherited = -1;
      }
      const face = materialFaces.length;
      if (domains) {
        const trusted = innerCount >= 5 ? innerCount : count;
        materialFaces.push({
          midpoint, measuredMidpoint, count, owner: domain, nearClip,
          support: innerCount >= 5 ? innerCount : count / 4,
          rg: trusted ? (innerCount >= 5 ? innerRg : rg) / trusted : 0,
          bg: trusted ? (innerCount >= 5 ? innerBg : bg) / trusted : 0
        });
      }
      let encoded = inherited < 0 ? Math.round(midpoint * 256) : inherited;
      if (!encoded) { hasBlack = true; encoded = blackMarker; }
      for (let i = 0; i < tail; i++) {
        if (++work % 4096 === 0) yield;
        const p = queue.get(i);
        setReference(p, encoded);
        // The scope label is no longer needed once this component was visited.
        if (domains) domains.set(p, face);
      }
    }
    if (reuse) {
      // Cached anchors remain fixed until a correction joins them through
      // supported original paint. Reuse their values, not new brush medians.
      domains = new RasterRuns(Uint32Array, W, H, storage);
      const cached = new Map();
      materialFaces.length = 1;
      for (let row = 0; row < ranges.length; row += 2) for (let p = ranges[row]; p < ranges[row + 1]; p++) {
        if (++work % 4096 === 0) yield;
        if (!selected(p)) continue;
        const encoded = referenceAt(p);
        let face = cached.get(encoded);
        if (!face) {
          face = materialFaces.length;
          cached.set(encoded, face);
          const midpoint = encoded === blackMarker ? 0 : encoded / 256;
          materialFaces.push({ midpoint, measuredMidpoint: midpoint, count: 0, support: 0, rg: 0, bg: 0 });
        }
        domains.set(p, face);
        if (weightAt(p) < 250) continue;
        const info = materialFaces[face];
        info.count++;
        info.rg += redGreen(p);
        info.bg += blueGreen(p);
        info.support++;
      }
      for (const info of materialFaces.slice(1)) {
        if (!info.count) continue;
        info.rg /= info.count;
        info.bg /= info.count;
      }
    }
    if (domains && materialFaces.length > 2) {
      const links = new Map();
      const tightPaint = (p, q) => Math.abs(tone(p) - tone(q)) <= 8 &&
        Math.max(Math.abs(redGreen(p) - redGreen(q)), Math.abs(blueGreen(p) - blueGreen(q))) <= 7;
      for (let row = 0; row < ranges.length; row += 2) for (let p = ranges[row]; p < ranges[row + 1]; p++) {
        if (++work % 4096 === 0) yield;
        const a = domains.get(p);
        if (!a || weightAt(p) < 250) continue;
        if ((p % W === W - 1 || domains.get(p + 1) === a) &&
            (p + W >= N || domains.get(p + W) === a)) continue;
        for (const [dx, dy] of positiveDirections) {
          let from = p, continuous = true, tightRay = true;
          for (let d = 1; d <= maxGap + 1; d++) {
            const q = step(from, dx, dy);
            if (q < 0 || !canRead(q)) break;
            const b = domains.get(q);
            if (a === b) break;
            continuous &&= continuousPaint(from, q);
            tightRay &&= tightPaint(from, q);
            if (!b || weightAt(q) < 250) {
              if (!continuous) break;
              from = q;
              continue;
            }
            const key = Math.min(a, b) * materialFaces.length + Math.max(a, b);
            let link = links.get(key);
            if (!link) {
              const one = materialFaces[a], two = materialFaces[b];
              const [dark, bright] = one.measuredMidpoint < two.measuredMidpoint ? [one, two] : [two, one];
              const chroma = f => Math.max(Math.abs(f.rg), Math.abs(f.bg), Math.abs(f.rg-f.bg));
              const canReflect = !reuse && dark.support >= 5 && bright.support >= 5 &&
                bright.measuredMidpoint > dark.measuredMidpoint + 8 && bright.nearClip >= bright.count * .20 &&
                chroma(dark) >= 32 && chroma(bright) < chroma(dark) * .90;
              link = { a, b, count: 0, matched: 0, direct: 0, directMatched: 0, tight: 0, tightRay: 0,
                ramp: 0, shadowSamples: 0, shadowRamp: 0, reflection: canReflect ? (bright === one ? a : b) : 0,
                lightRays: 0, fronts: 0, litFronts: 0, corrected: 0, supported: 0 };
              links.set(key, link);
            }
            link.count++;
            if (tightRay) link.tightRay++;
            if (d === 1) {
              link.direct++;
              if (link.reflection) {
                const front = link.reflection === b ? reflectedFront(p, q, dx, dy) : reflectedFront(q, p, -dx, -dy);
                if (front !== null) link.fronts++;
                if (front) link.litFronts++;
              }
            }
            if (continuous) {
              link.matched++;
              if (link.reflection && reflectionAcross(p, q, dx, dy, link.reflection === b ? 1 : -1)) link.lightRays++;
              if (d === 1) {
                link.directMatched++;
                const tight = tightRay;
                const ramp = continuesPaintRamp(p, q, dx, dy);
                if (tight) link.tight++;
                const fromY = materialFaces[a].measuredMidpoint, toY = materialFaces[b].measuredMidpoint;
                if (tight && Math.min(fromY, toY) < 25 && Math.abs(fromY - toY) > 16) {
                  const direction = Math.sign(toY - fromY);
                  const left = -direction * flankChange(p, -dx, -dy);
                  const right = direction * flankChange(q, dx, dy);
                  if (Number.isFinite(left + right)) link.shadowSamples++;
                  if (left >= 1 && right >= 1 && left + right >= 5) link.shadowRamp++;
                }
                if (ramp) {
                  link.ramp++;
                  if (reuse && (!automatic.weights[p] || !automatic.weights[q])) link.corrected++;
                }
                if (tight || ramp) link.supported++;
              }
            }
            break;
          }
        }
      }

      const parents = materialFaces.map((_, i) => i);
      function root(face) {
        while (parents[face] !== face) {
          parents[face] = parents[parents[face]];
          face = parents[face];
        }
        return face;
      }
      for (const { a, b, count, matched, direct, directMatched, tight, ramp, shadowSamples, shadowRamp,
          reflection, lightRays, fronts, litFronts, corrected, supported } of links.values()) {
        if (++work % 4096 === 0) yield;
        const left = materialFaces[a], right = materialFaces[b];
        const sharpReflection = litFronts >= 6 && litFronts * 2 > fronts;
        if (!sharpReflection && (matched < Math.min(3, left.count, right.count) || matched * 2 < count)) continue;
        if (reuse && (corrected < 6 || supported * 2 < direct)) continue;
        const highlight = reflection && (sharpReflection || lightRays >= 6 && lightRays * 3 >= count);
        if (!highlight && !matchingTint(left.measuredMidpoint, left.rg, left.bg, right.measuredMidpoint, right.rg, right.bg)) {
          // Clipping erases tint. A broad, smooth contact takes precedence
          // over the average tint of the highlight and shadow separately.
          const fromClippedPaint = left.measuredMidpoint >= 251 && left.midpoint < 251 ||
            right.measuredMidpoint >= 251 && right.midpoint < 251;
          // A deep shadow can reduce tint magnitude without changing its
          // direction. Require convincing evidence along a directly shared edge.
          const aTint = left.rg ** 2 + left.bg ** 2, bTint = right.rg ** 2 + right.bg ** 2;
          const dot = left.rg * right.rg + left.bg * right.bg;
          const darkTint = Math.min(aTint, bTint);
          const shadedContact = shadowRamp >= 6 && shadowRamp * 3 >= shadowSamples && tight * 2 >= direct;
          const sameDarkTint = Math.min(left.measuredMidpoint, right.measuredMidpoint) < 25 &&
            (darkTint >= 64 || darkTint >= 9 && shadedContact) && dot > 0 && dot * dot >= .94 ** 2 * aTint * bTint;
          const smoothRamp = ramp >= 6 && supported * 2 >= direct;
          if (directMatched < 6 || directMatched < direct * .85 ||
              !(sameDarkTint || smoothRamp || fromClippedPaint && tight >= 6 && tight * 3 >= direct)) continue;
        }
        if (highlight) materialFaces[reflection].highlight = true;
        parents[root(b)] = root(a);
      }
      const strongest = storage.array(Float64Array, materialFaces.length);
      const anchor = storage.array(Float64Array, materialFaces.length).fill(-1);
      for (let i = 1; i < materialFaces.length; i++) {
        if (++work % 4096 === 0) yield;
        const group = root(i);
        if (!materialFaces[i].highlight) strongest[group] = Math.max(strongest[group], materialFaces[i].support);
      }
      for (let i = 1; i < materialFaces.length; i++) {
        if (++work % 4096 === 0) yield;
        const group = root(i), face = materialFaces[i];
        // A clipped glint or a few bright edge pixels cannot replace the
        // normal broad surface. Supported lit facets outrank occluded ones.
        const minimum = Math.max(Math.min(5, strongest[group]), strongest[group] * .18);
        if (!face.highlight && face.support >= minimum && face.midpoint < 251)
          anchor[group] = Math.max(anchor[group], face.midpoint);
      }
      if (!reuse) {
        // A few detached pixels with the same pick owner have no independent
        // diffuse reference. Borrow across a short uninterrupted source ramp.
        // A fragment cannot join two otherwise independent paint groups.
        for (let i = 1; i < materialFaces.length; i++) {
          if (++work % 4096 === 0) yield;
          const group = root(i), face = materialFaces[i];
          if (group === i || face.support < 5) continue;
          const body = materialFaces[group];
          (body.joinedOwners ||= new Set()).add(face.owner);
        }
        for (const link of links.values()) {
          if (++work % 4096 === 0) yield;
          const l = materialFaces[link.a], r = materialFaces[link.b];
          if (!link.tightRay || link.tightRay !== link.count) continue;
          const small = l.count < r.count ? link.a : link.b, large = small === link.a ? link.b : link.a;
          if (materialFaces[small].count > 4 || materialFaces[large].support < 5 || root(small) !== small ||
              strongest[small] > 1) continue;
          const source = root(large), face = materialFaces[small];
          if (l.owner !== r.owner) {
            const body = materialFaces[source];
            if (link.tight < 3 || !(body.owner === face.owner && body.support >= 5 || body.joinedOwners?.has(face.owner))) continue;
          }
          if (face.neighbor === undefined) face.neighbor = source;
          else if (face.neighbor !== source) face.neighbor = -1;
        }
        for (let i = 1; i < materialFaces.length; i++) {
          if (++work % 4096 === 0) yield;
          const group = materialFaces[i].neighbor;
          if (group > 0 && anchor[group] >= 0) anchor[i] = anchor[group];
        }
      }
      for (let row = 0; row < ranges.length; row += 2) for (let p = ranges[row]; p < ranges[row + 1]; p++) {
        if (++work % 4096 === 0) yield;
        if (!domains.get(p)) continue;
        const midpoint = anchor[root(domains.get(p))];
        if (midpoint < 0) continue;
        const encoded = Math.round(midpoint * 256);
        if (!encoded) hasBlack = true;
        setReference(p, encoded || blackMarker);
      }
    }
    if (hasBlack) {
      for (let row = 0; row < ranges.length; row += 2) for (let p = ranges[row]; p < ranges[row + 1]; p++) {
        if (++work % 4096 === 0) yield;
        if (referenceAt(p) === blackMarker) setReference(p, 0);
      }
    }
    return references;
  }

  // A smooth contact with the set can give a coloured surface the exposure
  // of a neutral backdrop. Look for that failure before sharing an exposure:
  // several separate painted faces must independently support the same level.
  function* backdropPaintReferences(src, groups, pixel, light) {
    const bands = 24;
    function hue(cell) {
      const k = 4 * pixel(cell), r = src[k], g = src[k+1], b = src[k+2];
      const high = Math.max(r,g,b), chroma = high - Math.min(r,g,b);
      if (chroma < Math.max(16, high*.18)) return -1;
      const sector = high === r ? (g-b)/chroma : high === g ? 2+(b-r)/chroma : 4+(r-g)/chroma;
      return ((sector+6)*4) % bands;
    }
    function distance(a,b) {
      const gap = Math.abs(a-b);
      return Math.min(gap, bands-gap);
    }
    const suspects = new Map();
    for (const group of groups.values()) {
      const sites = group.samples, n = sites.length;
      if (n < 128 || group.litLimit < group.diffuse + 30 ||
          hue(sites[Math.floor((n-1)*.5)]) >= 0 || hue(sites[Math.floor((n-1)*.75)]) >= 0) continue;
      const votes = new Uint32Array(bands);
      for (let j = 0; j < n; j++) {
        if (j % 2048 === 0) yield;
        const cell = sites[j];
        if (light[cell] <= group.diffuse + 30) continue;
        const h = hue(cell);
        if (h >= 0) votes[Math.round(h) % bands]++;
      }
      for (let band = 0; band < bands; band++) {
        if (votes[band] < Math.max(24, n*.012)) continue;
        if (!suspects.has(band)) suspects.set(band, {band, mixed:new Set()});
        suspects.get(band).mixed.add(group);
      }
    }
    const materials = [];
    for (const material of suspects.values()) {
      const areaAt = new Float64Array(256), facesAt = new Uint32Array(256);
      let total = 0, visited = 0;
      for (const group of groups.values()) {
        if (++visited % 1024 === 0) yield;
        const sites = group.samples, n = sites.length;
        if (n < 64 || material.mixed.has(group) || !group.hasInterior || group.mixedExposure) continue;
        // Test the middle half of the exposure distribution. A few tinted
        // glints on otherwise unrelated paint are insufficient corroboration.
        let matches = 0;
        for (let j = 0; j < 7; j++) {
          const h = hue(sites[Math.floor((n-1)*(.35+j*.07))]);
          if (h >= 0 && distance(h,material.band) < 1.25) matches++;
        }
        if (matches >= 6) {
          const area = Math.min(n,512);
          areaAt[group.diffuse] += area;
          facesAt[group.diffuse]++;
          total += area;
        }
      }
      // Work in the 256 chart levels, independent of how many parts the
      // photograph contains. One large panel cannot outvote all the others.
      let bestArea = 0, first = 0, last = 0;
      for (let level = 0; level < 256; level++) {
        if (!facesAt[level]) continue;
        const radius = Math.floor(Math.max(8,level*.085));
        const lo = Math.max(0,level-radius), hi = Math.min(255,level+radius);
        let area = 0, count = 0;
        for (let j = lo; j <= hi; j++) { area += areaAt[j]; count += facesAt[j]; }
        if (count >= 3 && area > bestArea) { bestArea = area; first = lo; last = hi; }
      }
      if (!bestArea || bestArea < total*.5) continue;
      let accumulated = 0;
      for (let j = first; j <= last; j++) {
        accumulated += areaAt[j];
        if (accumulated >= bestArea*.5) { material.level = j; break; }
      }
      materials.push(material);
    }
    if (!materials.length) return null;
    return function forSurface(group, donor, anchor) {
      // The lit tail on a shaded face must actually reach the independently
      // measured paint exposure. A dark piece with a similar hue alone does
      // not qualify. Use the whole face so its fold and glint stay continuous.
      const options = [];
      for (const material of materials) {
        if (anchor >= material.level - Math.max(22, material.level*.12)) continue;
        if (material.mixed.has(group) || material.mixed.has(donor)) {
          options.push(material);
          continue;
        }
        if (group.samples.length < 8 || group.litLimit < material.level-10) continue;
        const middle = hue(group.samples[(group.samples.length-1)>>1]);
        const bright = hue(group.samples[Math.floor((group.samples.length-1)*.92)]);
        if (middle >= 0 && bright >= 0 && distance(middle,material.band) < 1.25 &&
            distance(bright,material.band) < 1.25) return () => material.level;
      }
      if (!options.length) return null;
      return (cell, original) => {
        const h = hue(cell);
        if (h < 0) return original;
        let weight = 0, level = original;
        for (const material of options) {
          const affinity = clamp((2-distance(h,material.band)) / .9,0,1);
          if (affinity > weight) { weight = affinity; level = material.level; }
        }
        return original + (level-original)*weight*weight*(3-2*weight);
      };
    };
  }

  // Calibrate photographic paint from the immutable exposure. Pick owners and
  // painted weights tell us where to apply a swatch, not how the scene was lit.
  function* photoPaintChart(src, W, H, storage, region) {
    // Keep narrow bevels and their two flanks represented in the exposure
    // chart, even when the player imports a high-resolution photograph.
    const stride = Math.max(1, Math.min(4, Math.ceil(Math.max(W, H) / 144)));
    const cols = Math.ceil(W / stride), rows = Math.ceil(H / stride), size = cols * rows;
    const offset = stride >> 1;
    const pixel = i => Math.min(H - 1, (i / cols | 0) * stride + offset) * W +
      Math.min(W - 1, i % cols * stride + offset);
    const parent = storage.array(Int32Array, size), light = storage.array(Uint8Array, size);
    const links = storage.array(Uint8Array, size), interior = storage.array(Uint8Array, size);
    const reference = storage.array(Uint16Array, size);
    const surface = storage.array(Uint8Array, size);
    const supportArea = storage.array(Uint16Array, size);
    const inheritedFold = storage.array(Uint8Array, size);
    function root(i) {
      while (i !== parent[i]) { parent[i] = parent[parent[i]]; i = parent[i]; }
      return i;
    }
    function connected(a, b, step) {
      const end = pixel(b);
      for (let p = pixel(a); p < end; p += step) {
        const k = p * 4, q = (p + step) * 4;
        if (src[k+3] < 8 || src[q+3] < 8 || region && (!region[p] || !region[p+step])) return;
        const dr = src[k] - src[q], dg = src[k+1] - src[q+1], db = src[k+2] - src[q+2];
        // Inspect the actual intervening pixels. A thin groove can disappear
        // entirely between two samples with the same endpoint colours.
        const jump = Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db));
        if (jump > 8 + Math.min(src[k+1], src[q+1]) * .055 || Math.max(Math.abs(dr-dg), Math.abs(db-dg)) > 7) {
          // A shadow on coloured paint can change several camera codes in a
          // single step while retaining the pigment channel ratios.
          const lit = Math.max(src[k],src[k+1],src[k+2]), next = Math.max(src[q],src[q+1],src[q+2]);
          if (Math.min(lit,next) < 12 || lit-Math.min(src[k],src[k+1],src[k+2]) < lit*.35 ||
              jump > 14 + Math.min(lit,next)*.24 || Math.max(Math.abs(src[k]/lit-src[q]/next),
                Math.abs(src[k+1]/lit-src[q+1]/next), Math.abs(src[k+2]/lit-src[q+2]/next)) > .14) return;
          // In bright saturated paint, a change in just one secondary channel
          // is evidence of a dye boundary rather than extra incident light.
          if (Math.min(lit,next)>128) {
            const primary = pigmentChannel(k);
            for (let c=0;c<3;c++) if (c!==primary && src[k+c]===src[q+c] && src[k+c]<249) return;
          }
        }
      }
      return true;
    }
    for (let i = 0; i < size; i++) {
      if (!(i % 256)) yield;
      parent[i] = i;
      const k = 4 * pixel(i);
      light[i] = Math.round(encodeSrgb(paintLuminance(src[k], src[k+1], src[k+2])));
      if (i % cols && connected(i-1,i,1)) { links[i-1] |= 1; links[i] |= 2; }
      if (i >= cols && connected(i-cols,i,W)) { links[i-cols] |= 4; links[i] |= 8; }
    }

    // A few low-contrast pixels at a cast shadow can connect the entire table
    // to the model. Establish interiors first. Boundary samples may inherit an
    // interior but must never weld two independent calibration surfaces together.
    const fringe = storage.array(Int32Array,size);
    let first=0, last=0;
    for (let i=0;i<size;i++) {
      const available=(i%cols+1<cols?1:0)|(i%cols?2:0)|(i+cols<size?4:0)|(i>=cols?8:0);
      if (links[i]!==available) continue;
      interior[i]=1; fringe[last++]=i;
      if (i%cols && interior[i-1]) parent[root(i-1)]=root(i);
      if (i>=cols && interior[i-cols]) parent[root(i-cols)]=root(i);
    }
    const extend=(i,j)=>{ if (!interior[j]) { interior[j]=1; parent[j]=root(i); fringe[last++]=j; } };
    while(first<last) {
      if (!(first%1024)) yield;
      const i=fringe[first++], bits=links[i];
      if(bits&1) extend(i,i+1); if(bits&2) extend(i,i-1);
      if(bits&4) extend(i,i+cols); if(bits&8) extend(i,i-cols);
    }
    for(let i=0;i<size;i++) if(!interior[i]) {
      if(links[i]&2) parent[root(i-1)]=root(i);
      if(links[i]&8) parent[root(i-cols)]=root(i);
    }

    const groups = new Map();
    for (let i = 0; i < size; i++) {
      if (!(i % 1024)) yield;
      const r = root(i);
      const p = pixel(i);
      if (src[4*p + 3] < 8 || region && !region[p]) continue;
      if (!groups.has(r)) groups.set(r, { samples: [], neighbours: new Set() });
      groups.get(r).samples.push(i);
    }
    for (const group of groups.values()) {
      group.samples.sort((a,b) => light[a] - light[b]);
      const samples = group.samples;
      let good = samples.length;
      while (good && light[samples[good-1]] >= 250) good--;
      if (good < Math.max(3, samples.length * .14)) good = samples.length;
      // A diffuse, supported lit flank is a better paint reference than the
      // middle of a narrow shadow. Sparse glints do not set the exposure.
      const median = light[samples[(good-1) >> 1]];
      const low = light[samples[Math.floor((good-1)*.35)]], high = light[samples[Math.ceil((good-1)*.65)]];
      // A broad, flat middle tone is direct evidence of the diffuse colour.
      // Moving its anchor up the highlight flank would miss the chosen swatch.
      group.diffuse = high-low <= 3 ? median : light[samples[Math.floor((good-1)*.75)]];
      group.diffuseSpread = high - low;
      group.litLimit = light[samples[Math.floor((good-1)*.95)]];
      // A chart component that spans both camera black and clipped white can
      // include the backdrop. It supplies little evidence for borrowing light
      // beyond the brightest supported part of a separate diffuse surface.
      group.mixedExposure = high-low > 48 &&
        light[samples[Math.floor((samples.length-1)*.05)]] < 40 &&
        light[samples[Math.floor((samples.length-1)*.95)]] > 245;
      if (high-low > 24 && good >= 64) {
        // Measure the channel ordering around the chosen diffuse percentile.
        // Smooth contacts can put two opposing pigments in one chart component.
        const mean = [0, 0, 0];
        for (let j=0; j<9; j++) {
          const k = 4*pixel(samples[Math.floor((good-1)*(.65+j*.025))]);
          for (let c=0; c<3; c++) mean[c] += src[k+c]/9;
        }
        const highChannel = mean.indexOf(Math.max(...mean));
        const lowChannel = mean.indexOf(Math.min(...mean));
        if (mean[highChannel]-mean[lowChannel] > Math.max(20, mean[highChannel]*.24)) {
          const levels = new Uint32Array(256);
          let count = 0;
          for (let j=0; j<good; j++) {
            const cell = samples[j], k = 4*pixel(cell);
            if (src[k+lowChannel]-src[k+highChannel] > Math.max(10, src[k+lowChannel]*.24)) {
              levels[light[cell]]++;
              count++;
            }
          }
          if (count >= Math.max(16, good*.025)) {
            const rank = Math.floor((count-1)*.75);
            let level = 0, cumulative = levels[0];
            while (cumulative <= rank && level < 255) cumulative += levels[++level];
            if (level < group.diffuse-10) group.otherPigment = { highChannel, lowChannel, level };
          }
        }
      }
      group.hasInterior = samples.some(i => (links[i]&3) && (links[i]&12));
      group.donor = group;
    }
    function neighbour(i,j) {
      const a = root(i), b = root(j);
      if (a === b) return;
      const left = groups.get(a), right = groups.get(b);
      if (!left || !right) return;
      left.neighbours.add(right); right.neighbours.add(left);
      if (Math.abs(i%cols-j%cols) <= 1 && Math.abs((i/cols|0)-(j/cols|0)) <= 1) {
        if (light[i] < light[j]) foldContact(left,right,i,j);
        else foldContact(right,left,j,i);
      }
    }
    // A fold can have two well sampled plateaus: fitting a diffuse exposure to
    // each would remove the fold. Look for repeated one-way illumination ramps
    // between their interiors. A shared hue or a single point of contact is
    // insufficient. A trough, separate pigment or clipped front breaks the ray.
    function foldContact(dark, lit, i, j) {
      if (!dark.hasInterior || !lit.hasInterior || dark.mixedExposure || lit.mixedExposure ||
          dark.samples.length < 6 || lit.samples.length < Math.max(12, dark.samples.length*.16) ||
          lit.diffuseSpread > 18 || lit.diffuse >= 242 || dark.diffuse < .48*lit.diffuse ||
          lit.diffuse-dark.diffuse < 18) return;
      const p = pixel(i), end = pixel(j), k = 4*p, q = 4*end;
      const rise = src[q+1]-src[k+1];
      if (rise < 16 || Math.abs(light[i]-dark.diffuse) > 12+.15*rise ||
          Math.abs(light[j]-lit.diffuse) > 12+.15*rise) return;
      const dx = end%W-p%W, dy = (end/W|0)-(p/W|0);
      const steps = Math.max(Math.abs(dx),Math.abs(dy));
      // Channel differences stay close under neutral incident light; channel
      // ratios are more stable on pigmented matte paint in a cast shadow.
      const scale = (src[q+1]+8)/(src[k+1]+8);
      const tintError = Math.max(Math.abs(src[q]-src[k]-rise), Math.abs(src[q+2]-src[k+2]-rise));
      const ratioError = Math.max(Math.abs(src[q]+8-(src[k]+8)*scale),Math.abs(src[q+2]+8-(src[k+2]+8)*scale));
      if (Math.min(tintError,ratioError) > 5+.08*rise) return;
      let intermediate = false, previous = src[k+1];
      for (let s=1; s<steps; s++) {
        const at = (Math.floor(p/W)+Math.round(dy*s/steps))*W + p%W+Math.round(dx*s/steps), t=4*at;
        if (src[t+3]<8 || region && !region[at]) return;
        const level = src[t+1], f=(level-src[k+1])/rise;
        if (level < previous-6 || level > src[q+1]+6 || f < -.10 ||
            Math.abs(src[t]-(src[k]+f*(src[q]-src[k]))) > 9 ||
            Math.abs(src[t+2]-(src[k+2]+f*(src[q+2]-src[k+2]))) > 9) return;
        if (f>.15 && f<.85) intermediate=true;
        previous=level;
      }
      if (!intermediate) return;
      dark.folds ||= new Map();
      let contact=dark.folds.get(lit);
      if (!contact) { contact={count:0,first:i,span:0}; dark.folds.set(lit,contact); }
      contact.count++;
      contact.span=Math.max(contact.span,Math.abs(i%cols-contact.first%cols),
        Math.abs((i/cols|0)-(contact.first/cols|0)));
    }
    function pigmentChannel(k) {
      const c = src[k] >= src[k+1] ? 0 : 1;
      return src[k+2] > src[k+c] ? 2 : c;
    }
    // Lobes of one curved surface can grow from different chart interiors.
    // A stable diffuse body may calibrate a lobe dominated by highlights or
    // shadow when independent, native-resolution colour paths join them.
    function paintContact(i,j) {
      let lobe=groups.get(root(i)), body=groups.get(root(j));
      if (!lobe || !body || lobe===body) return;
      if (lobe.diffuseSpread<body.diffuseSpread) [lobe,body]=[body,lobe];
      if (lobe.diffuseSpread<8 || body.diffuseSpread>4 || !body.hasInterior ||
          body.samples.length<Math.max(8,lobe.samples.length*.8)) return;
      const a=4*pixel(i), b=4*pixel(j);
      const hi=Math.max(src[a],src[a+1],src[a+2]), next=Math.max(src[b],src[b+1],src[b+2]);
      if (Math.min(hi,next)<32 || hi-Math.min(src[a],src[a+1],src[a+2])<hi*.4 ||
          next-Math.min(src[b],src[b+1],src[b+2])<next*.4 || pigmentChannel(a)!==pigmentChannel(b)) return;
      for (let c=0;c<3;c++) {
        if (Math.abs(src[a+c]-src[b+c])>14+Math.min(hi,next)*.07 || Math.abs(src[a+c]/hi-src[b+c]/next)>.12) return;
      }
      lobe.continuous ||= new Map();
      let contact=lobe.continuous.get(body);
      if (!contact) { lobe.continuous.set(body,{first:i,second:j,count:1}); return; }
      if (i!==contact.first && i!==contact.second && j!==contact.first && j!==contact.second) contact.count++;
    }
    function bevelContact(i,j) {
      const raised=groups.get(root(i)), body=groups.get(root(j));
      if (!raised || !body || raised===body || body.samples.length < Math.max(12,raised.samples.length*3) ||
          raised.diffuse<body.diffuse+12 || raised.diffuse>body.diffuse*1.8+6 || raised.diffuse>=245) return;
      const start=pixel(i), end=pixel(j), a=4*start, b=4*end;
      const hi=Math.max(src[a],src[a+1],src[a+2]), lo=Math.max(src[b],src[b+1],src[b+2]);
      if (hi-Math.min(src[a],src[a+1],src[a+2])>hi*.30+3 || lo-Math.min(src[b],src[b+1],src[b+2])>lo*.30+3) return;
      // A one-sided illumination step can divide two faces of matte paint.
      // A trough, printed stripe, or isolated contact cannot establish it.
      raised.contacts ||= new Map();
      let evidence=raised.contacts.get(body);
      if (!evidence) {evidence={total:0,clear:0,rays:[]}; raised.contacts.set(body,evidence);}
      evidence.total++;
      if (light[i]<light[j]+4) return;
      const step=Math.sign(end-start)*(Math.abs(i-j)===cols?W:1);
      for (let p=start;p!==end;p+=step) for (let c=0;c<3;c++) {
        const v=src[4*p+c];
        if (src[4*p+3]<8 || region && !region[p] || v<Math.min(src[a+c],src[b+c])-6 || v>Math.max(src[a+c],src[b+c])+6) return;
      }
      evidence.clear++;
      evidence.rays.push(i,i-j);
    }
    function supportedBevel(raised,body,evidence) {
      // A silhouette can supply dozens of clean consecutive edges against
      // the background. Count the raised surface explained by those sections.
      // The observed body must itself supply the exposure at their entrances.
      if (body.donor!==body) return false;
      const covered=new Set(), id=root(raised.samples[0]);
      for (let r=0;r<evidence.rays.length;r+=2) {
        const start=evidence.rays[r], step=evidence.rays[r+1], flank=start-step;
        if (Math.abs(light[flank]-body.diffuse)>8+.12*body.diffuse) continue;
        const horizontal=Math.abs(step)===1 && cols>1, row=start/cols|0;
        const bit=horizontal ? (step>0?1:2) : (step>0?4:8);
        let depth=0, lastRise=0, crest=light[start];
        for (;;depth++) {
          const i=start+depth*step;
          if (i<0 || i>=size || horizontal && (i/cols|0)!==row || root(i)!==id) {
            // The full width of the lip is visible in this section.
            for(let d=0;d<depth;d++) covered.add(start+d*step);
            break;
          }
          // Follow a measured rise. A long plateau beyond the rise is an
          // independent diffuse face, and a second edge cannot extend a ray.
          const noise=3+.015*crest;
          if (depth>2*(lastRise+1) || light[i]<crest-noise || depth && !(links[i-step]&bit)) break;
          if (light[i]>crest+noise) { crest=light[i]; lastRise=depth; }
        }
      }
      // Allow one grid cell at irregular ends. No remote patch of the
      // recipient may inherit a boundary exposure through mere connectivity.
      return raised.samples.every(i=>covered.has(i) ||
        (links[i]&1) && covered.has(i+1) || (links[i]&2) && covered.has(i-1) ||
        (links[i]&4) && covered.has(i+cols) || (links[i]&8) && covered.has(i-cols));
    }
    function reflectedFront(i,j) {
      const bright = groups.get(root(i)), diffuse = groups.get(root(j));
      if (!bright || !diffuse || bright === diffuse || bright.diffuse <= diffuse.diffuse+12 ||
          bright.samples.length < 6 || !diffuse.hasInterior || diffuse.mixedExposure || diffuse.otherPigment) return;
      const hi = 4*pixel(i), lo = 4*pixel(j), channel = pigmentChannel(lo);
      if (src[lo+channel]-Math.min(src[lo],src[lo+1],src[lo+2]) < 32 ||
          src[hi+channel] < src[lo+channel]*.8 || !neutralLightGain(src,lo,hi,channel)) return;
      const direction = i-j, startX = i%cols;
      for (let d = 1; d <= 6; d++) {
        const n = i+d*direction;
        if (n<0 || n>=size || Math.abs(direction)===1 && Math.abs(n%cols-startX)!==d || root(n)!==root(i)) return;
        const k = 4*pixel(n);
        if (d >= 2 && neutralLightGain(src,hi,k,channel) && neutralLightGain(src,lo,k,channel)) {
          // Keep the actual location and normal. One edge vote has no spatial
          // authority elsewhere on a large connected surface.
          const side = direction===1 ? 0 : direction===-1 ? 1 : direction===cols ? 2 : 3;
          (bright.fronts ||= new Set()).add(4*i+side);
          return;
        }
      }
    }
    for (let i = 0; i < size; i++) {
      if (!(i % 512)) yield;
      const x = i % cols;
      if (x) { neighbour(i,i-1); reflectedFront(i,i-1); reflectedFront(i-1,i); bevelContact(i,i-1); bevelContact(i-1,i); }
      if (links[i]&2) paintContact(i,i-1);
      if (x >= 2) neighbour(i,i-2);
      if (i >= cols) {
        if (links[i]&8) paintContact(i,i-cols);
        neighbour(i,i-cols); reflectedFront(i,i-cols); reflectedFront(i-cols,i); bevelContact(i,i-cols); bevelContact(i-cols,i);
        if (x) neighbour(i,i-cols-1);
        if (x+1 < cols) neighbour(i,i-cols+1);
      }
      if (i >= 2*cols) neighbour(i,i-2*cols);
    }
    // A bevel may be separated by a casting line. Borrow only if the larger
    // surface actually exhibits the smaller surface's colours under its own
    // lighting. Equal hue alone would confuse white armour with a black joint.
    function exhibits(group, other) {
      let matched = 0;
      const a = group.evidence || group.samples, b = other.samples, checks = Math.min(7, a.length);
      for (let s = 0; s < checks; s++) {
        const i = a[Math.floor(a.length*(s+.5)/checks)], k = 4 * pixel(i), y = light[i];
        const band = 5 + y * .045;
        let lo = 0, hi = b.length;
        while (lo < hi) { const mid = (lo+hi) >>> 1; if (light[b[mid]] < y-band) lo = mid+1; else hi = mid; }
        const start = lo;
        hi = b.length;
        while (lo < hi) { const mid = (lo+hi) >>> 1; if (light[b[mid]] <= y+band) lo = mid+1; else hi = mid; }
        const end = lo, count = Math.min(7, end-start);
        for (let t = 0; t < count; t++) {
          const q = 4 * pixel(b[start+Math.floor((end-start)*(t+.5)/count)]);
          const dg = src[k+1]-src[q+1];
          if (Math.max(Math.abs(src[k]-src[q]-dg), Math.abs(src[k+2]-src[q+2]-dg)) <= 5 + y * .04) {
            matched++; break;
          }
        }
      }
      return matched >= Math.ceil(checks * .7);
    }
    let visited = 0;
    for (const group of groups.values()) if (group.diffuse < 24) {
      // Sensor-floor samples carry almost no information about pigment. Use
      // the measurable coloured flank of a shadow when matching its lit side.
      const coloured=group.samples.filter(i=>{
        const k=4*pixel(i), top=Math.max(src[k],src[k+1],src[k+2]);
        return top>=20 && top-Math.min(src[k],src[k+1],src[k+2])>=top*.4;
      });
      if (coloured.length>=3 && coloured.length*6>=group.samples.length) group.evidence=coloured;
    }
    for (const group of groups.values()) {
      for (const other of group.neighbours) {
        if (!(++visited % 256)) yield;
        if (other.diffuse <= group.donor.diffuse || other.samples.length < Math.max(8, group.samples.length) ||
            !exhibits(group, other)) continue;
        group.donor = other;
      }
    }
    for (const group of groups.values()) if (group.continuous) {
      let strongest=Math.max(1,Math.floor(Math.sqrt(group.samples.length)*.35));
      for (const [body,contact] of group.continuous) {
        if (contact.count>strongest && exhibits(group,body)) { group.continuousBody=body; strongest=contact.count; }
      }
    }
    for (const group of groups.values()) if (group.folds) {
      let strongest=2;
      for (const [body,contact] of group.folds) {
        if (contact.count>strongest && contact.span>=2) {
          group.foldBody=body;
          strongest=contact.count;
        }
      }
    }
    for (let i = 0; i < size; i++) {
      if (!(i % 512)) yield;
      const group = groups.get(root(i));
      if (!group) continue;
      // A thin bright ridge has no diffuse interior to measure. Look through
      // it in the normal direction for two flanks of the same source surface.
      for (const gap of [1, cols]) {
        if (i < gap || i+gap >= size || gap === 1 && (i%cols === 0 || i%cols === cols-1)) continue;
        const flank = groups.get(root(i-gap));
        if (!flank || flank === group || root(i-gap) !== root(i+gap) || flank.samples.length < group.samples.length*4) continue;
        const rise = light[i] - (light[i-gap]+light[i+gap])*.5;
        if (rise < 8 || Math.abs(light[i-gap]-light[i+gap]) > 10) continue;
        const k = pixel(i)*4, a = pixel(i-gap)*4, b = pixel(i+gap)*4;
        const dr = src[k]-(src[a]+src[b])*.5, dg = src[k+1]-(src[a+1]+src[b+1])*.5, db = src[k+2]-(src[a+2]+src[b+2])*.5;
        const smoothGlint = rise<=48 && Math.max(dr,dg,db)-Math.min(dr,dg,db) <= 4+rise*.3;
        const channel = pigmentChannel(a);
        if (!smoothGlint && !(src[a+channel]-Math.min(src[a],src[a+1],src[a+2]) >= 32 &&
            neutralLightGain(src,a,k,channel) && neutralLightGain(src,b,k,channel))) continue;
        group.glints ||= new Map();
        group.glints.set(flank, (group.glints.get(flank)||0)+1);
        break;
      }
    }
    const materialReference = yield* backdropPaintReferences(src, groups, pixel, light);
    for (const group of groups.values()) {
      if (!(++visited % 128)) yield;
      let donor = (group.continuousBody || group).donor;
      if (donor===group && group.contacts) {
        let strongest=5;
        for (const [body,evidence] of group.contacts) if (evidence.clear>strongest &&
            evidence.clear>=evidence.total*.65 && supportedBevel(group,body,evidence)) {
          donor=body; strongest=evidence.clear;
        }
      }
      if (group.glints) for (const [flank, support] of group.glints) {
        if (support > group.samples.length*.6) { donor = flank.donor; break; }
      }
      while (donor !== donor.donor && exhibits(group, donor.donor)) donor = donor.donor;
      const limitExposure = donor !== group && donor.mixedExposure &&
        donor.samples.length > 16*group.samples.length && group.samples.length >= 12 &&
        group.hasInterior && group.diffuseSpread < 32 && group.diffuse > 60 && group.litLimit < donor.diffuse;
      // Sites already assigned to that shadow must use its new calibration as
      // well. Resolve once, after measuring all contacts, in source coordinates.
      const body = donor.foldBody || group.foldBody;
      if (!limitExposure && !donor.otherPigment && body && body.diffuse>donor.diffuse) donor=body;
      const lit = limitExposure ? group.litLimit : donor.diffuse;
      const correctExposure = !limitExposure && materialReference && materialReference(group, donor, lit);
      for (const i of group.samples) {
        let anchor = lit;
        if (donor.otherPigment) {
          const {highChannel, lowChannel, level} = donor.otherPigment, k = 4*pixel(i);
          const ratio = (src[k+lowChannel]-src[k+highChannel])/Math.max(16, src[k+lowChannel]);
          const fraction = clamp((ratio-.08)/.16, 0, 1);
          anchor += (level-anchor)*fraction*fraction*(3-2*fraction);
        }
        if (correctExposure) anchor = correctExposure(i, anchor);
        reference[i] = Math.round(anchor*256);
        if (body && donor === body && donor !== group && !limitExposure) inheritedFold[i] = 1;
        // 2 marks a surface with its own measured upper limit.
        surface[i] = limitExposure ? 2 : donor.hasInterior ? 1 : 0;
        const measured = limitExposure ? group : donor;
        if (measured.hasInterior && (!measured.mixedExposure || limitExposure))
          supportArea[i] = Math.min(4096, measured.samples.length);
      }
    }
    // A shallow engraving can split one shaded plane into two chart regions.
    // Look across the relief in the original photo. A measured fold on one
    // bank supplies the diffuse exposure; the valley itself never supplies it.
    function engravedContact(i,j,dx,dy) {
      const p=pixel(i), end=pixel(j), a=4*p, b=4*end;
      const steps=Math.max(Math.abs(end%W-p%W), Math.abs((end/W|0)-(p/W|0)));
      if (steps<3 || p%W+steps*dx!==end%W || (p/W|0)+steps*dy!==(end/W|0)) return false;
      const low=Math.min(light[i],light[j]), tolerance=5+.045*low;
      const dr=src[b]-src[a], dg=src[b+1]-src[a+1], db=src[b+2]-src[a+2];
      if (Math.abs(light[j]-light[i])>tolerance || Math.max(Math.abs(dr-dg),Math.abs(db-dg))>5+.025*low) return false;
      const step=dx+W*dy;
      // Continue the background gradient outside each bank. A nearby bevel
      // or a printed border with differently coloured shoulders stops the ray.
      for(let k=1;k<=2;k++) {
        const x0=p%W-k*dx,y0=(p/W|0)-k*dy,x1=end%W+k*dx,y1=(end/W|0)+k*dy;
        if(x0<0||x0>=W||x1<0||x1>=W||y0<0||y0>=H||y1<0||y1>=H) return false;
        const u=p-k*step,v=end+k*step;
        if(src[4*u+3]<8 || src[4*v+3]<8 || region && (!region[u]||!region[v])) return false;
        for(let c=0;c<3;c++) if(Math.abs(src[4*u+c]-src[a+c])>tolerance ||
            Math.abs(src[4*v+c]-src[b+c])>tolerance) return false;
      }
      let depth=0, width=0, left=-1, right=-1, last=0;
      for(let k=1;k<steps;k++) {
        const at=p+k*step,q=4*at,f=k/steps;
        if(src[q+3]<8 || region && !region[at]) return false;
        const r=src[a]+f*dr, g=src[a+1]+f*dg, blue=src[a+2]+f*db;
        const dip=g-src[q+1];
        const scale=(src[q+1]+8)/(g+8);
        const additive=Math.max(Math.abs(r-src[q]-dip),Math.abs(blue-src[q+2]-dip));
        const ratio=Math.max(Math.abs(src[q]+8-(r+8)*scale),Math.abs(src[q+2]+8-(blue+8)*scale));
        if(dip < -tolerance || dip>g*.60 || Math.min(additive,ratio)>5+.20*Math.abs(dip)) return false;
        if(dip>tolerance) {
          if(right>=0) return false;
          if(left<0) left=k;
          width++;
        } else if(left>=0) right=k;
        if(dip>depth && last<depth-tolerance) return false;
        depth=Math.max(depth,dip); last=dip;
      }
      return depth>=Math.max(9,.07*low) && width>0 && width<=2*stride && width<=steps-2;
    }
    if (inheritedFold.includes(1)) {
      const contacts=new Map();
      const rays=[[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,-1],[-1,1],[1,-1]];
      for(let i=0;i<size;i++) {
        if(!(i%512)) yield;
        if(!inheritedFold[i] || !supportArea[i]) continue;
        const gx=i%cols,gy=i/cols|0;
        for(const [dx,dy] of rays) {
          for(let gap=1;gap<=3;gap++) {
            const xx=gx+dx*gap,yy=gy+dy*gap;
            if(xx<0||xx>=cols||yy<0||yy>=rows) break;
            const j=yy*cols+xx;
            if(inheritedFold[j] || !supportArea[j] || reference[i]-reference[j]<12*256) continue;
            const bank=groups.get(root(j));
            if(!bank || bank.mixedExposure || bank.otherPigment || bank.diffuseSpread>20 ||
                Math.abs(reference[j]/256-bank.diffuse)>5 || Math.abs(light[j]-bank.diffuse)>16) continue;
            if(!engravedContact(i,j,dx,dy)) continue;
            let contact=contacts.get(bank);
            if(!contact) contacts.set(bank,contact={from:new Set(),to:new Set(),area:0});
            contact.from.add(i);
            contact.to.add(j);
            contact.area=Math.max(contact.area,supportArea[i]);
            break;
          }
        }
      }
      // Distinct sites on both sides must corroborate one diffuse exposure.
      // Read every donor before updating any bank, so new banks never relay votes.
      for(const [bank,evidence] of contacts) {
        if(!(++visited%128)) yield;
        const witnesses=Math.min(evidence.from.size,evidence.to.size);
        if(witnesses<Math.max(3,Math.ceil(Math.sqrt(bank.samples.length)*.40))) continue;
        let sum=0, lo=65535, hi=0;
        for(const donor of evidence.from) {
          const value=reference[donor];
          sum+=value; lo=Math.min(lo,value); hi=Math.max(hi,value);
        }
        if(hi-lo>256*3+.025*lo) continue;
        const gray=Math.round(sum/evidence.from.size);
        for(const cell of bank.samples) {
          reference[cell]=gray; supportArea[cell]=evidence.area; inheritedFold[cell]=1;
        }
      }
    }
    // A band of reflected light has two diffuse flanks. Measure both locally:
    // a chromatic pixel on an insert touching a neutral backdrop cannot certify
    // the backdrop's diffuse exposure. Never resolve a flank through its donor.
    function diffuseFlank(site, step) {
      const back=site+step;
      const link=step===1 ? 1 : step===-1 ? 2 : step===cols ? 4 : 8;
      if (!(links[site]&link) || root(back)!==root(site) || !surface[site]) return null;
      const a=4*pixel(site), b=4*pixel(back), normal=(light[site]+light[back])*.5;
      if (Math.abs(normal-reference[site]/256)>6+.07*normal) return null;
      const color=[];
      for (let c=0;c<3;c++) {
        if (Math.abs(src[a+c]-src[b+c])>6+.06*src[a+c]) return null;
        color[c]=(linearSrgb[src[a+c]]+linearSrgb[src[b+c]])*.5;
      }
      return {color,normal};
    }
    function sameDiffusePaint(a,b) {
      return a && b && Math.abs(a.normal-b.normal)<=6+.08*Math.min(a.normal,b.normal) &&
        a.color.every((v,c)=>Math.abs(v-b.color[c])<=.018+.12*Math.min(v,b.color[c]));
    }
    function opticalGain(k,left,right,t,darkest) {
      // Linear RGB predicts either added neutral radiance or a mixture with
      // the illuminant. Clipping is an upper bound on the recorded radiance.
      const floor=left[darkest]+t*(right[darkest]-left[darkest]);
      const gain=linearSrgb[src[k+darkest]]-floor;
      if (gain<-.02) return NaN;
      const f=gain/(1-floor);
      let addError=0,mixError=0;
      for(let c=0;c<3;c++) {
        const base=left[c]+t*(right[c]-left[c]),observed=linearSrgb[src[k+c]];
        addError=Math.max(addError,Math.abs(observed-Math.min(1,base+gain)));
        mixError=Math.max(mixError,Math.abs(observed-(base+(1-base)*f)));
      }
      return Math.min(addError,mixError)<=.018+.10*Math.max(0,gain) ? gain : NaN;
    }
    function reflectionSection(start,end,step) {
      const left=diffuseFlank(start-step,-step), right=diffuseFlank(end+step,step);
      if (!sameDiffusePaint(left,right)) return null;
      const darkest=left.color.indexOf(Math.min(...left.color));
      const a=pixel(start-step), b=pixel(end+step), increment=step===1?1:W;
      let peak=0, lowAfterPeak=0;
      for (let p=a;p<=b;p+=increment) {
        const k=4*p, t=(p-a)/(b-a);
        if (src[k+3]<8 || region && !region[p]) return null;
        const gain=opticalGain(k,left.color,right.color,t,darkest);
        const noise=.018+.10*Math.max(0,gain);
        if (!Number.isFinite(gain) || peak-lowAfterPeak>noise && gain-lowAfterPeak>noise) return null;
        if (gain>=peak) { peak=gain; lowAfterPeak=gain; } else lowAfterPeak=Math.min(lowAfterPeak,gain);
      }
      return {start,end,step,left,right};
    }
    function risingReflection(start,step) {
      const site=start-step, flank=diffuseFlank(site,-step);
      if (!flank) return null;
      const a=flank.color,primary=a.indexOf(Math.max(...a)),darkest=a.indexOf(Math.min(...a));
      const advance=Math.sign(step)*(Math.abs(step)===1?1:W);
      // After one channel clips the others still measure the shape of the
      // lobe. A jump straight to a white marking supplies no such rising path.
      let end=site, peak=0, previousStop=0, stops=0, lastRise=0, clippedRise=false;
      for(let i=start,d=1; i>=0 && i<size && (Math.abs(step)!==1 || (i/cols|0)===(start/cols|0)) &&
          root(i)===root(start);i+=step,d++) {
        const last=pixel(i);
        let valid=true;
        for(let p=pixel(end)+advance;;p+=advance) {
          const k=4*p,gain=opticalGain(k,a,a,0,darkest);
          if (src[k+3]<8 || region && !region[p] || !Number.isFinite(gain) || gain<peak-.025) {valid=false;break;}
          if (d>1 && gain>previousStop+.025) {
            stops++; previousStop=gain; lastRise=d;
            if(src[k+primary]>=250 && src[k+darkest]<240) clippedRise=true;
          }
          peak=Math.max(peak,gain);
          if (p===last) break;
        }
        // Beyond the last measurable rise a flat plateau can also be a
        // different, equally bright surface. Bound extrapolation by the
        // length of the rising flank that was actually seen.
        if(!valid || d>3*Math.max(4,lastRise)) break;
        end=i;
      }
      if(!clippedRise || stops<3 || lastRise<4) return null;
      return {start,end,step,left:flank,right:flank};
    }
    // The back of a clipped reflection can disappear behind a silhouette.
    // Look for exposed pigment connected to the visible front. A remote chart
    // donor, even one with a plausible brightness, is never sampled here.
    const chartSteps=[1,-1,cols,-cols];
    function exposedPigment(site) {
      const k=4*pixel(site), rgb=[src[k],src[k+1],src[k+2]];
      const hi=rgb.indexOf(Math.max(...rgb)), lo=rgb.indexOf(Math.min(...rgb)), mid=3-hi-lo;
      const tint=(rgb[mid]-rgb[lo])/(rgb[hi]-rgb[lo]);
      const seen=new Set([site]), queue=[site], measured=[];
      for (let j=0;j<queue.length;j++) {
        const i=queue[j], q=4*pixel(i);
        const chroma=src[q+hi]-src[q+lo];
        if (chroma<20 || Math.abs((src[q+mid]-src[q+lo])/chroma-tint)>.25) continue;
        if ((links[i]&3) && (links[i]&12)) measured.push(i);
        for (let side=0;side<4;side++) {
          const next=i+chartSteps[side];
          if (!(links[i]&(1<<side)) || seen.has(next) || root(next)!==root(site) ||
              Math.abs(next%cols-site%cols)+Math.abs((next/cols|0)-(site/cols|0))>8) continue;
          seen.add(next); queue.push(next);
        }
      }
      if (measured.length<6) return null;
      // Coming from the specular shoulder, the upper tail still includes lit
      // pigment. Take a supported lower quartile, well above isolated dark pits.
      measured.sort((a,b)=>light[a]-light[b]);
      return {gray:light[measured[(measured.length-1)>>2]],tint,hi,lo,measured};
    }
    function clippedRays(group) {
      const samples=group.samples;
      // A broad region with its own ordinary diffuse interior keeps that
      // exposure. Here the camera has actually lost the body colour in the core.
      if (group.fronts.size<3 || light[samples[samples.length>>1]]<248) return [];
      const rays=[];
      for (const front of group.fronts) {
        const pos=Math.floor(front/4), side=front%4, step=chartSteps[side];
        const base=pos-step, paint=exposedPigment(base);
        if (!paint) continue;
        let end=pos, clips=0;
        do {
          const q=4*pixel(end);
          if (Math.min(src[q],src[q+1],src[q+2])>=238 && Math.max(src[q],src[q+1],src[q+2])>=250) clips++;
          const next=end+step;
          // Without an opposite flank the evidence runs out. A long white
          // plate beyond this local clipped lobe cannot inherit its exposure.
          if (Math.abs((next-pos)/step)>24 || next<0 || next>=size || Math.abs(step)===1 && (next/cols|0)!==(pos/cols|0) ||
              root(next)!==root(pos)) break;
          end=next;
        } while (true);
        if (clips>=2) rays.push({pos,end,paint});
      }
      return rays;
    }
    const reflectedSites=new Map(), reflectionArea=new Map();
    for(const group of groups.values()) if(group.fronts) {
      const sections=new Map();
      for(const front of group.fronts) {
        if(!(++visited%256)) yield;
        const side=front%4;
        const start=Math.floor(front/4), step=chartSteps[side];
        let section;
        if(!(side%2)) {
          let end=start;
          while(end+step<size && (step!==1 || end%cols<cols-1) && root(end+step)===root(start)) end+=step;
          if(group.fronts.has(4*end+side+1)) section=reflectionSection(start,end,step);
        }
        section ||= risingReflection(start,step);
        if(!section) continue;
        // Index the cells actually crossed. Parallel sections on neighbouring
        // scan lines must independently witness the same part of the band.
        for(let i=start;;i+=step) {
          const key=i*2+(side>>1);
          if(!sections.has(key) || section.left!==section.right) sections.set(key,section);
          if(i===section.end) break;
        }
      }
      for(const [key,s] of sections) {
        if(!(++visited%512)) yield;
        const i=Math.floor(key/2), across=Math.abs(s.step)===1?cols:1;
        const corroborated=[-across,across].some(offset=>{
          if(across===1 && (i/cols|0)!==((i+offset)/cols|0)) return false;
          const other=sections.get(key+2*offset);
          return other && sameDiffusePaint(s.left,other.left) && sameDiffusePaint(s.right,other.right);
        });
        if(!corroborated) continue;
        const fraction=(i-s.start+s.step)/(s.end-s.start+2*s.step);
        const gray=s.left.normal+fraction*(s.right.normal-s.left.normal);
        const prior=reflectedSites.get(i);
        if(prior===undefined) reflectedSites.set(i,gray);
        else reflectedSites.set(i,Math.abs(gray-prior)<=10 ? .5*(gray+prior) : NaN);
      }
      const rays=clippedRays(group);
      if (rays.length<3) continue;
      // Estimate one exposure per locally observed pigment. Otherwise
      // independently credible rays can draw stripes across a saturated crest.
      // Index entrances in local tiles. Work on a large white backdrop stays
      // proportional to the nearby witnesses, even with many coloured inserts.
      const tiles=new Map(), tileCols=Math.ceil(cols/24);
      for (const ray of rays) {
        const tile=Math.floor((ray.pos%cols)/24)+tileCols*Math.floor((ray.pos/cols|0)/24);
        if (!tiles.has(tile)) tiles.set(tile,[]);
        tiles.get(tile).push(ray);
      }
      function nearbyRays(i,radius) {
        const x=i%cols,y=i/cols|0,out=[];
        for(let ty=Math.floor(Math.max(0,y-radius)/24);ty<=Math.floor(Math.min(rows-1,y+radius)/24);ty++) {
          for(let tx=Math.floor(Math.max(0,x-radius)/24);tx<=Math.floor(Math.min(cols-1,x+radius)/24);tx++) {
            const neighbours=tiles.get(ty*tileCols+tx);
            if (neighbours) for (const r of neighbours) out.push(r);
          }
        }
        return out;
      }
      const sameTint=(a,b)=>a.hi===b.hi && a.lo===b.lo && Math.abs(a.tint-b.tint)<.22;
      for (const ray of rays) {
        if (!(++visited%128)) yield;
        const nearby=nearbyRays(ray.pos,24).filter(r=>sameTint(r.paint,ray.paint) &&
          Math.max(Math.abs(ray.pos%cols-r.pos%cols),Math.abs((ray.pos/cols|0)-(r.pos/cols|0)))<=24);
        const levels=nearby.map(r=>r.paint.gray).sort((a,b)=>a-b);
        const median=levels[(levels.length-1)>>1];
        const peers=nearby.filter(r=>Math.abs(r.paint.gray-median)<=32);
        if (new Set(peers.map(r=>r.pos)).size<3 || !peers.includes(ray)) continue;
        ray.normal=median;
      }
      // Independent pigment-to-clip paths must agree on the pigment and pass
      // near the site itself. A few votes on one insert cannot represent a plate.
      for (const i of group.samples) {
        if (!(++visited%256)) yield;
        if (reflectedSites.has(i)) continue;
        const x=i%cols,y=i/cols|0, near=[];
        for (const ray of nearbyRays(i,30)) {
          if (ray.normal===undefined) continue;
          const x1=ray.pos%cols,x2=ray.end%cols,y1=ray.pos/cols|0,y2=ray.end/cols|0;
          const dx=Math.max(0,Math.min(x1,x2)-x,x-Math.max(x1,x2));
          const dy=Math.max(0,Math.min(y1,y2)-y,y-Math.max(y1,y2));
          if (dx*dx+dy*dy<=36) near.push(ray);
        }
        if (near.length<2) continue;
        let best=[];
        for (const ray of near) {
          const a=ray.paint;
          const agree=near.filter(({paint:b})=>sameTint(a,b) && Math.abs(a.gray-b.gray)<=32);
          if (agree.length>best.length) best=agree;
        }
        if (new Set(best.map(r=>r.pos)).size<2) continue;
        const grays=best.map(r=>r.normal).sort((a,b)=>a-b);
        const gray=grays[(grays.length-1)>>1];
        const normals=new Set();
        for (const r of best) for (const bank of r.paint.measured) normals.add(bank);
        reflectionArea.set(i,normals.size);
        reflectedSites.set(i,gray);
        // These are the very same exposed pigment sites used to calibrate the
        // clipping shoulder. Resolve both sides of the optical path together.
        for (const bank of normals) {
          if (!reflectionArea.has(bank) || reflectionArea.get(bank)<normals.size) {
            reflectionArea.set(bank,normals.size);
            reflectedSites.set(bank,gray);
          }
        }
      }
    }
    // Resolve after measuring every group: no reflected site can become
    // another band's diffuse flank. Two sections observed two sites per flank.
    for(const [i,gray] of reflectedSites) if(Number.isFinite(gray)) {
      reference[i]=Math.round(gray*256);
      surface[i]=1;
      supportArea[i]=Math.min(4096,reflectionArea.get(i)||8);
      inheritedFold[i]=1;
    }
    // These temporary chart arrays have finished their last read. The window
    // pass can reuse their storage without increasing the request's budget.
    return { stride, cols, rows, pixel, reference, surface, supportArea, inheritedFold,
      windowStorage: parent.buffer, windowLinks: links };
  }

  // Measure a pigment edge in the original photograph. Keep the camera's
  // residual colour in the composite and replace only its foreground term.
  function pigmentContourWeight(src, W, H, p, dx, dy, region) {
    const x = p % W, y = Math.floor(p / W);
    if (x < 3 || x >= W - 3 || y < 3 || y >= H - 3) return 0;
    const step = dx + dy * W, tangent = dy - dx * W;
    const front = p - step, back = p + step;
    const usable = q => src[4 * q + 3] >= 8 && (!region || region[q]);
    const distance = (a, b) => Math.max(
      Math.abs(src[4 * a] - src[4 * b]),
      Math.abs(src[4 * a + 1] - src[4 * b + 1]),
      Math.abs(src[4 * a + 2] - src[4 * b + 2])
    );
    const strength = distance(front, back);
    if (strength < 72 || !usable(front) || !usable(back) || !usable(front - step) || !usable(back + step)) return 0;
    const fk = 4 * front, bk = 4 * back, k = 4 * p;
    const dr = src[fk] - src[bk], dg = src[fk + 1] - src[bk + 1], db = src[fk + 2] - src[bk + 2];
    if (Math.max(dr, dg, db) - Math.min(dr, dg, db) < 60 ||
        Math.max(distance(front, front - step), distance(back, back + step)) > strength * .30) return 0;
    const r = src[k] - src[bk], g = src[k + 1] - src[bk + 1], b = src[k + 2] - src[bk + 2];
    const alpha = (r * dr + g * dg + b * db) / (dr * dr + dg * dg + db * db);
    const residual = Math.max(Math.abs(r - alpha * dr), Math.abs(g - alpha * dg), Math.abs(b - alpha * db));
    if (alpha < .15 || alpha > .85 || residual > Math.min(16, 2 + .09 * strength)) return 0;
    // The same two flanks must recur on both adjacent scanlines. A sloped
    // contour may shift one pixel across a scanline.
    for (const side of [-1, 1]) {
      let matched = false;
      for (const offset of [0, -1, 1]) {
        const delta = side * tangent + offset * step;
        if (usable(front + delta) && usable(back + delta) &&
            Math.max(distance(front, front + delta), distance(back, back + delta)) <= Math.max(15, .15 * strength)) {
          matched = true;
          break;
        }
      }
      if (!matched) return 0;
    }
    return Math.round(255 * alpha);
  }

  // At a physical antialiased edge the photographed RGB is w * foreground +
  // (1-w) * background. Resolve its two original flanks independently of the
  // pick that produced the mask. Return the pixel itself if its two flanks
  // do not supply evidence for that mixture.
  const matteDirections = [[1,0],[0,1],[1,1],[1,-1]];
  function photoEdgeForeground(src, W, H, p, weight, region, contourSupport, matte, continued) {
    const x=p%W, y=Math.floor(p/W), k=p*4, w=weight/255;
    let foreground=p, background=-1, best=Infinity, bevel=p, bevelBackground=-1, bestBevel=Infinity;
    const distance=(i,j)=>Math.max(Math.abs(src[i]-src[j]),Math.abs(src[i+1]-src[j+1]),Math.abs(src[i+2]-src[j+2]));
    for (const [dx,dy] of matteDirections) {
      const step=dx+dy*W;
      if (x-dx<0 || x+dx>=W || y-Math.abs(dy)<0 || y+Math.abs(dy)>=H) continue;
      // A broad lighting ramp has no step to decompose.
      if (Math.max(distance(k,k-4*step),distance(k,k+4*step))<5) continue;
      let left=0, right=0;
      for (let d=1;d<=4;d++) {
        const px=x-d*dx, py=y-d*dy, q=p-d*step;
        if(px<0 || px>=W || py<0 || py>=H || src[4*q+3]<8 || region && !region[q]) break;
        left=d;
      }
      for (let d=1;d<=4;d++) {
        const px=x+d*dx, py=y+d*dy, q=p+d*step;
        if(px<0 || px>=W || py<0 || py>=H || src[4*q+3]<8 || region && !region[q]) break;
        right=d;
      }
      if(left<2 || right<2) continue;
      for(let a=1;a<left;a++) for(let b=1;b<right;b++) {
        const i=4*(p-a*step), j=4*(p+b*step), span=distance(i,j);
        // Around exactly half coverage the two orientations can predict the
        // same 8-bit photograph. Leave that ambiguous mixture in place.
        if(span<20 || Math.abs(2*w-1)*span<1) continue;
        const rough=distance(i,i-4*step)+distance(j,j+4*step);
        for(let side=0;side<2;side++) {
          const f=side?j:i, back=side?i:j;
          // A manual brush can leave a fractional weight anywhere on a panel.
          // Keep an optical mixture on a later stroke only if the earlier mask
          // actually ends here, across these same two photographed flanks.
          if (contourSupport && contourSupport(f/4) - contourSupport(back/4) < 128) continue;
          let error=0;
          for(let c=0;c<3;c++) error=Math.max(error,Math.abs(src[k+c]-src[back+c]-w*(src[f+c]-src[back+c])));
          const score=error+.34*rough+.20*(a+b);
          if (continued) {
            if (span < 36 || error > Math.min(20, 2 + span*.12) ||
                contourSupport(f/4) < 224 || contourSupport(back/4) > 32) continue;
            const fx=f/4%W, fy=f/(4*W)|0, bx=back/4%W, by=back/(4*W)|0;
            const tolerance=Math.max(15, span*.16);
            let alignment=1;
            for (const {front,back:outside} of continued) {
              const nx=front/4%W-outside/4%W, ny=(front/(4*W)|0)-(outside/(4*W)|0);
              if (distance(front,f)>tolerance || distance(outside,back)>tolerance) { alignment=0; break; }
              alignment=Math.min(alignment,((fx-bx)*nx+(fy-by)*ny)/(Math.hypot(fx-bx,fy-by)*Math.hypot(nx,ny)));
            }
            const continuedScore=score+(1-alignment)*span*.22;
            if (alignment>.45 && continuedScore<best) {
              best=continuedScore; foreground=f/4; background=back;
            }
            continue;
          }
          if(error>1.5+span*.035) continue;
          if(rough<=3+span*.12) {
            if(score<best) { best=score; foreground=f/4; background=back; }
          } else if (span>=64 && score<bestBevel) {
            // A one-pixel bevel can change sharply inward. Require a stable
            // exterior and the same two flanks on both sides along the rim.
            const inward=side ? 4*step : -4*step;
            if (distance(back,back-inward)>3+span*.08) continue;
            let crest=0;
            for (let c=0;c<3;c++) crest+=(src[f+c]-src[f+inward+c])*(src[f+c]-src[back+c]);
            if (crest<=0) continue;
            let supported=true;
            for (const flank of [f,back]) {
              const fx=(flank/4)%W, fy=Math.floor(flank/(4*W));
              if (fx-Math.abs(dy)<0 || fx+Math.abs(dy)>=W || fy-Math.abs(dx)<0 || fy+Math.abs(dx)>=H) {
                supported=false; break;
              }
              for (const sign of [-1,1]) {
                const q=flank+4*sign*(dy-dx*W);
                if (src[q+3]<8 || region && !region[q/4] || distance(flank,q)>3+span*.085) supported=false;
              }
              if (!supported) break;
            }
            if (supported) { bestBevel=score; bevel=f/4; bevelBackground=back; }
          }
        }
      }
    }
    if (!continued && foreground === p && bevel === p && Math.abs(weight - 127.5) > 2) {
      for (const [dx, dy] of cardinalDirections) {
        const step = dx + dy * W, front = p - step;
        if (pigmentContourWeight(src, W, H, p, dx, dy, region) !== weight) continue;
        if (contourSupport && contourSupport(front) - contourSupport(p + step) < 128) continue;
        if (matte) matte.back = 4*(p+step);
        return front;
      }
    }
    if (matte) matte.back = foreground===p ? bevelBackground : background;
    return foreground===p ? bevel : foreground;
  }

  // A reflected silhouette can have the right fractional coverage even
  // when the source contains a small cast rather than a strict RGB mixture.
  // Start with the automatic edge sample; no manual fractional brush can
  // create this evidence. Fit the real flanks again before using its matte.
  function reflectedPhotoMatte(src,W,H,p,weight,region,support,edge,matte) {
    if (!edge || edge>>>24!==weight || weight<64 || weight>240 || !support || support(p)!==weight) return p;
    const anchor=edge&0xffffff, x=p%W, y=p/W|0, k=4*p, mix=weight/255;
    const variation=q=>Math.max(src[q],src[q+1],src[q+2])-Math.min(src[q],src[q+1],src[q+2]);
    const red=anchor>>>16, green=anchor>>>8&255, blue=anchor&255;
    if (Math.max(red,green,blue)-Math.min(red,green,blue)>33) return p;
    const index=(x,y)=>x>=0 && x<W && y>=0 && y<H ? y*W+x : -1;
    const visible=q=>q>=0 && src[4*q+3]>=8 && (!region || region[q]);
    const distance=(a,b)=>Math.max(Math.abs(src[a]-src[b]),Math.abs(src[a+1]-src[b+1]),Math.abs(src[a+2]-src[b+2]));
    let best=Infinity, foreground=p;
    for (const [dx,dy] of cardinalDirections) {
      const along=(d,t=0)=>index(x+dx*d-dy*t,y+dy*d+dx*t);
      for (let a=1;a<=2;a++) for (let b=1;b<=2;b++) {
        const f=along(-a), back=along(b), far=along(b+1);
        if (!visible(f) || !visible(back) || !visible(far) || support(f)<224 || support(back)>32 || support(far)>32) continue;
        const i=4*f, j=4*back;
        if (variation(j)>25 || distance(j,4*far)>8 || variation(i)>33 ||
            Math.max(Math.abs(src[i]-red),Math.abs(src[i+1]-green),Math.abs(src[i+2]-blue))>14) continue;
        const dr=src[i]-src[j], dg=src[i+1]-src[j+1], db=src[i+2]-src[j+2];
        if (.299*dr+.587*dg+.114*db<96) continue;
        const delta=[src[k]-src[j],src[k+1]-src[j+1],src[k+2]-src[j+2]], axis=[dr,dg,db];
        const fit=(delta[0]*dr+delta[1]*dg+delta[2]*db)/(dr*dr+dg*dg+db*db);
        if (Math.abs(fit-mix)>.055 || fit<.24 || fit>.95) continue;
        const inferred=delta.map((v,c)=>src[j+c]+v/fit);
        if (inferred.some((v,c)=>v<-1 || v>256 || Math.abs(v-src[i+c])>34) ||
            Math.max(...inferred)-Math.min(...inferred)>39) continue;
        function side(t,n) {
          const q=along(n,t), f1=along(n-a,t), b1=along(n+b,t);
          return visible(q) && visible(f1) && visible(b1) && support(q)>0 &&
            Math.abs(support(q)-weight)<32 && support(f1)>=224 && support(b1)<=32 &&
            distance(k,4*q)<=13 && distance(i,4*f1)<=13 && distance(j,4*b1)<=9;
        }
        if (![-1,1].every(t=>[0,-1,1].some(n=>side(t,n) && [0,-1,1].some(m=>side(2*t,n+m))))) continue;
        const score=Math.abs(fit-mix)*32+(a+b)*.25+distance(j,4*far)*.2;
        if (score<best) { best=score; foreground=f; matte.back=j; }
      }
    }
    return foreground;
  }

  // A single raster site on a textured contour can miss the strict RGB fit
  // even though the same matte is confirmed on both sides along the edge.
  // Falling back to opacity over the original mixture there creates a bright
  // notch and can reverse the local slope. Only bridge a one-site fit gap.
  function filterContourForeground(src, W, H, p, weight, region, support, matte) {
    const first = photoEdgeForeground(src,W,H,p,weight,region,support,matte);
    if (first !== p || support(p) !== weight || weight < 48 || weight > 247) return first;
    const x=p%W, y=p/W|0;
    const neighborMatte = { back:-1 };
    for (const [dx,dy] of matteDirections) {
      if (x-Math.abs(dx)<0 || x+Math.abs(dx)>=W || y-Math.abs(dy)<0 || y+Math.abs(dy)>=H) continue;
      const step=dx+dy*W, a=p-step, b=p+step, wa=support(a), wb=support(b);
      if (wa<48 || wb<48 || wa>247 || wb>247 || Math.max(Math.abs(wa-weight),Math.abs(wb-weight))>56 ||
          src[4*a+3]<8 || src[4*b+3]<8 || region && (!region[a] || !region[b])) continue;
      const left = photoEdgeForeground(src,W,H,a,wa,region,support,neighborMatte);
      if (left===a) continue;
      const leftBack=neighborMatte.back;
      const right = photoEdgeForeground(src,W,H,b,wb,region,support,neighborMatte);
      if (right===b) continue;
      const front=photoEdgeForeground(src,W,H,p,weight,region,support,matte,
        [{front:4*left,back:leftBack},{front:4*right,back:neighborMatte.back}]);
      if (front!==p) return front;
    }
    return p;
  }

  function* photoPaintReferences(src, W, H, weights, options) {
    if (!src || !weights || !W || !H || weights.length !== W*H || src.length !== 4*W*H) return null;
    const storage = workingStorage(options, 'paintReferences');
    const region = options.regionMask;
    const chart = yield* photoPaintChart(src, W, H, storage, region);
    const {stride, cols, rows, pixel, reference, surface, supportArea, inheritedFold} = chart;
    const refs = outputMap(Uint16Array, W, H, !!options.deferWideMaps, storage);
    const write = pixelWriter(refs), weight = pixelReader(weights);
    const automaticWeight = options.automatic?.weights && pixelReader(options.automatic.weights);
    const ranges = yield* maskRowRanges(weights, W, H, options.weightsBBox, storage);
    const offset = stride >> 1;
    function flankSite(p) {
      if (stride === 1) return surface[p] ? p : -1;
      const x = Math.floor(clamp((p%W-offset)/stride, 0, cols-1));
      const y = Math.floor(clamp(((p/W|0)-offset)/stride, 0, rows-1));
      const k = p*4;
      let best = 12+src[k+1]*.08, found = -1;
      for (let j=y; j<=y+1 && j<rows; j++) for (let i=x; i<=x+1 && i<cols; i++) {
        const cell=j*cols+i, sample=pixel(cell), q=4*sample;
        if (!surface[cell] || src[q+3]<8 || region && !region[sample]) continue;
        const distance=Math.max(Math.abs(src[k]-src[q]),Math.abs(src[k+1]-src[q+1]),Math.abs(src[k+2]-src[q+2]));
        if (distance<best) { best=distance; found=cell; }
      }
      return found;
    }

    // A narrow groove or glint has no diffuse interior of its own. Match
    // the two flanks in the original photo, across the feature's normal.
    // They must independently supply the same exposure on intact material.
    const directions=[[1,0],[0,1],[1,1],[1,-1]];
    // The slope beside a glint can fall between every chart sample. Same
    // exposure on two independently reachable flanks is still evidence for
    // that exposure, even when neither endpoint has the RGB of the slope.
    function gradualLightPath(p, sample) {
      const x=p%W, y=p/W|0, dx=sample%W-x, dy=(sample/W|0)-y;
      const steps=Math.max(Math.abs(dx),Math.abs(dy)), start=4*p, end=4*sample;
      if (steps<2) return false;
      const dr=src[end]-src[start], dg=src[end+1]-src[start+1], db=src[end+2]-src[start+2];
      const span=Math.max(Math.abs(dr),Math.abs(dg),Math.abs(db));
      const channel=Math.abs(dg)===span ? 1 : Math.abs(dr)===span ? 0 : 2;
      if (!span) return false;
      let previous=start, variation=0;
      for (let t=1;t<=steps;t++) {
        const at=(y+Math.round(t*dy/steps))*W+x+Math.round(t*dx/steps), q=4*at;
        if (src[q+3]<8 || region && !region[at]) return false;
        const jump=Math.max(Math.abs(src[q]-src[previous]),Math.abs(src[q+1]-src[previous+1]),Math.abs(src[q+2]-src[previous+2]));
        if (jump>6+span*.48) return false;
        variation+=Math.abs(src[q+channel]-src[previous+channel]);
        const fraction=(src[q+channel]-src[start+channel])/(src[end+channel]-src[start+channel]);
        if (Math.max(Math.abs(src[q]-src[start]-fraction*dr),Math.abs(src[q+1]-src[start+1]-fraction*dg),
            Math.abs(src[q+2]-src[start+2]-fraction*db))>8+span*.08) return false;
        previous=q;
      }
      return variation<=span*1.4+8;
    }
    function shadedPigmentReference(p,gx,gy) {
      const k=4*p, top=Math.max(src[k],src[k+1],src[k+2]), low=Math.min(src[k],src[k+1],src[k+2]);
      const chroma=top-low, light=encodeSrgb(paintLuminance(src[k],src[k+1],src[k+2]));
      if (light>55 || top<16 || chroma<Math.max(10,top*.38)) return -1;
      let found=-1, paths=0;
      for (let ring=0;ring<=2;ring++) {
        for (let j=Math.max(0,gy-ring);j<=Math.min(rows-1,gy+1+ring);j++) {
          for (let i=Math.max(0,gx-ring);i<=Math.min(cols-1,gx+1+ring);i++) {
            if (ring && j>=gy-ring+1 && j<=gy+ring && i>=gx-ring+1 && i<=gx+ring) continue;
            const cell=j*cols+i, sample=pixel(cell), q=4*sample;
            if (!surface[cell] || reference[cell] < (light+8)*256) continue;
            const high=Math.max(src[q],src[q+1],src[q+2]), floor=Math.min(src[q],src[q+1],src[q+2]);
            if (high<top*1.25 || high-floor<high*.38) continue;
            let hue=0;
            for(let c=0;c<3;c++) hue=Math.max(hue,Math.abs((src[k+c]-low)/chroma-(src[q+c]-floor)/(high-floor)));
            if (hue>.25 || !gradualLightPath(p,sample)) continue;
            if (found>=0 && found!==reference[cell]) return -1;
            found=reference[cell]; paths++;
          }
        }
        if (paths>=2) return found;
      }
      return -1;
    }
    let reliefArea = 0, contourVote = false;
    // A chord through the tip of a separate insert can encounter the same
    // surrounding face twice. Look across the chord in the original photo.
    // Two independently reached chart sites on each side must continue two
    // different diffuse surfaces. A real ridge continues on its other side.
    function wrapsSmallFace(p, dx, dy, flank, flankArea) {
      const windowCells = (2 * spacing / stride + 1) ** 2;
      if (flankArea <= windowCells) return false;
      const x = p % W, y = Math.floor(p / W), step = dy - dx * W;
      if (x < 2*stride*Math.abs(dy) || x+2*stride*Math.abs(dy) >= W ||
          y < 2*stride*Math.abs(dx) || y+2*stride*Math.abs(dx) >= H) return false;
      let backdrop = false, face = false;
      for (const sign of [-1, 1]) {
        const near = p + sign*stride*step;
        let far = near + sign*stride*step;
        const a = flankSite(near);
        let b = flankSite(far);
        // Both samples can choose the same good corner in a uniform plane.
        // Follow its original pixels to the next independent matching site.
        if (a >= 0 && a === b) {
          const fx=x+3*sign*stride*dy, fy=y-3*sign*stride*dx;
          if (fx<0 || fx>=W || fy<0 || fy>=H) return false;
          far=fy*W+fx; b=flankSite(far);
        }
        if (a < 0 || b < 0 || a === b || !supportArea[a] || !supportArea[b] ||
            inheritedFold[a] || inheritedFold[b] || reference[a] !== reference[b]) return false;
        const tolerance = 10 + .08 * src[4*near+1];
        if (nativeDeviation(near,far,tolerance) >= tolerance ||
            nativeDeviation(near,pixel(a),tolerance) >= tolerance ||
            nativeDeviation(far,pixel(b),tolerance) >= tolerance) return false;
        // The crest itself must continue into the small face. A glint above
        // both midtones, or two similarly photographed materials, leaves the
        // origin of its light unresolved and keeps its original vote.
        if (reference[a] === flank) {
          const i=4*p, j=4*near;
          if (Math.max(Math.abs(src[i]-src[j]),Math.abs(src[i+1]-src[j+1]),Math.abs(src[i+2]-src[j+2]))<=tolerance) return false;
          backdrop = true;
        }
        else if (Math.abs(reference[a]-flank) > bandwidth*256 &&
            Math.max(supportArea[a],supportArea[b]) <= windowCells &&
            Math.max(supportArea[a],supportArea[b])*4 < flankArea &&
            nativeDeviation(p,near,tolerance) < tolerance) face = true;
      }
      return backdrop && face;
    }
    // A chord tangent to a silhouette can leave and re-enter the backdrop.
    // Check the two adjacent native transects: along a silhouette they stay
    // on opposite faces for the entire chord, even when its endpoints match.
    function followsSilhouette(a,b,dx,dy,depth) {
      const sx=dy, sy=-dx, shift=sx+sy*W;
      for(const p of [a,b]) {
        const x=p%W,y=p/W|0;
        if(x<Math.abs(sx)||x+Math.abs(sx)>=W||y<Math.abs(sy)||y+Math.abs(sy)>=H) return false;
      }
      let lowA=255,highA=0,lowB=255,highB=0;
      for(let p=a;;p+=dx+dy*W) {
        const u=4*(p-shift),v=4*(p+shift);
        if(src[u+3]<8||src[v+3]<8||region&&(!region[p-shift]||!region[p+shift])) return false;
        lowA=Math.min(lowA,src[u+1]); highA=Math.max(highA,src[u+1]);
        lowB=Math.min(lowB,src[v+1]); highB=Math.max(highB,src[v+1]);
        if(p===b) break;
      }
      return Math.max(lowA-highB,lowB-highA)>4+.25*depth;
    }
    function reliefReference(p) {
      reliefArea = 0;
      const k=p*4, x=p%W, y=p/W|0, radius=Math.max(4,2*stride);
      let groove = -1;
      for (let d=1; d<=radius; d=Math.min(radius,d<4 ? d+1 : d*2)) {
        for (const [dx,dy] of directions) {
          if (x-d*dx<0 || x+d*dx>=W || y-d*Math.abs(dy)<0 || y+d*Math.abs(dy)>=H) continue;
          const step=dy*W+dx, a=p-d*step, b=p+d*step, i=4*a, j=4*b;
          const first=src[i+1]-src[k+1], second=src[j+1]-src[k+1];
          if (first*second<=0 || Math.min(Math.abs(first),Math.abs(second))<3+src[k+1]*.02) continue;
          // Shading can change all channels by different amounts on coloured
          // paint. A switch in pigment between either flank and the feature
          // must not turn an independent stripe into a shadow on its neighbour.
          let compatible=true;
          for (const q of [i,j]) {
            const dg=src[q+1]-src[k+1], dr=src[q]-src[k], db=src[q+2]-src[k+2];
            if (Math.max(Math.abs(dr-dg),Math.abs(db-dg))>10+Math.abs(dg)*.48) { compatible=false; break; }
          }
          if (!compatible) continue;
          const dg=src[i+1]-src[j+1];
          if (Math.max(Math.abs(src[i]-src[j]-dg),Math.abs(src[i+2]-src[j+2]-dg))>10+Math.abs(dg)*.30) continue;
          const firstSite=flankSite(a), secondSite=flankSite(b);
          if (firstSite<0 || secondSite<0) continue;
          const left=reference[firstSite], right=reference[secondSite];
          // Flanks several chart spacings away may be on the next fold.
          // Their sampled area is still evidence, discounted by the footprint.
          const reach=Math.min(1,stride/d);
          const area=Math.min(supportArea[firstSite],supportArea[secondSite])*reach*reach;
          if (left!==right) {
            // Matching photo flanks can belong to different diffuse chart
            // cells. A shallow engraving must remain below both when painted.
            const drop=Math.min(first,second);
            if (drop<12 || drop>.36*Math.min(src[i+1],src[j+1]) ||
                Math.abs(dg)>4+drop*.25 || Math.abs(left-right)>20*256) continue;
          }
          // An antialiased shoulder is part of the same original trough or
          // crest. Locate its extremum first: a ray from the shoulder itself
          // legitimately passes through a darker or brighter sample.
          const sign=Math.sign(first);
          let extreme=p, minimum=sign*src[k+1];
          for (let n=-d;n<=d;n++) {
            const at=p+n*step, q=4*at, value=sign*src[q+1];
            if (src[q+3]<8 || region && !region[at]) { compatible=false; break; }
            if (value<minimum) { minimum=value; extreme=at; }
          }
          const depth=Math.min(sign*src[i+1],sign*src[j+1])-minimum;
          if (depth<7+src[4*extreme+1]*.035) continue;
          const eg=src[4*extreme+1]-src[k+1];
          if (Math.max(Math.abs(src[4*extreme]-src[k]-eg),Math.abs(src[4*extreme+2]-src[k+2]-eg))>10+Math.abs(eg)*.48) continue;
          // A short engraved flank can catch a highlight on its lip.
          const backtrack = sign>0 && d<=4 ? 8+depth*.22 : 8;
          for (let at=a;compatible && at!==b;at+=step) {
            const towardFlank=(at-extreme)*step<0 ? -1 : 1;
            if ((src[4*(at+step)+1]-src[4*at+1])*sign*towardFlank < -backtrack) compatible=false;
          }
          if (compatible) {
            if (sign>0 && Math.max(left,right)>=groove) {
              const gray=Math.max(left,right);
              reliefArea=gray===groove?Math.max(reliefArea,area):area;
              groove=gray;
            } else if (sign<0 && groove<0) {
              // A small diffuse face can look like a bright crest when a chord
              // exits the object into the same dark background at both ends.
              // Require a measured face between two abrupt silhouette steps.
              // Shading can reduce the chroma of the same pigment. Reversal
              // of a resolved channel ordering on both dark flanks is stronger
              // evidence of a differently colored backdrop.
              let otherPigment = false;
              if (d >= stride && left === right && depth > 64) {
                for (let c=0;c<3;c++) for (let n=c+1;n<3;n++) {
                  const order=src[k+c]-src[k+n], sign=Math.sign(order);
                  if (Math.abs(order)>=8 && sign*(src[i+c]-src[i+n])<=-5 &&
                      sign*(src[j+c]-src[j+n])<=-5) otherPigment = true;
                }
              }
              if (otherPigment) {
                let rise = 0, fall = 0, diffuseSites = 0, firstDiffuse = -1;
                for (let at = a; at !== b; at += step) {
                  const jump = src[4*(at+step)+1] - src[4*at+1];
                  rise = Math.max(rise,jump); fall = Math.max(fall,-jump);
                  if (src[4*at+1] < src[4*extreme+1] - depth*.23) continue;
                  const site = flankSite(at);
                  if (site < 0 || !supportArea[site] || inheritedFold[site] ||
                      supportArea[site] > (2*radius/stride+1)**2 ||
                      reference[site] < left + depth*128) continue;
                  if (firstDiffuse < 0) { firstDiffuse = site; diffuseSites = 1; }
                  else if (firstDiffuse !== site && reference[firstDiffuse] === reference[site]) diffuseSites = 2;
                }
                if (diffuseSites >= 2 && Math.min(rise,fall) > depth*.4) continue;
              }
              // Near a silhouette the two endpoints of an apparent crest can
              // both face the backdrop. Weight the measured area by the actual
              // paths from these native flanks to their proposed chart sites.
              reliefArea=area;
              if(area>((2*d+1)/stride)**2 && Math.abs(dg)>4+.25*depth &&
                  followsSilhouette(a,b,dx,dy,depth)) {
                const ta=14+src[i+1]*.09, tb=14+src[j+1]*.09;
                const visible=Math.min(1-nativeDeviation(a,pixel(firstSite),ta)/ta,
                  1-nativeDeviation(b,pixel(secondSite),tb)/tb);
                reliefArea*=visible*visible;
              }
              contourVote = stride>1 && wrapsSmallFace(p,dx,dy,left,reliefArea);
              return left;
            }
          }
        }
        if (d===radius) break;
      }
      return groove;
    }
    // Compare against the original center along the whole ray. A transparent or
    // excluded sample blocks the ray even if its far endpoint matches the center.
    function nativeDeviation(p, sample, tolerance) {
      const k = 4*p, dx = sample%W-p%W, dy = Math.floor(sample/W)-Math.floor(p/W);
      const steps = Math.max(Math.abs(dx), Math.abs(dy));
      let difference = 0;
      for (let t=1; t<=steps && difference<tolerance; t++) {
        const at = p + Math.round(dy*t/steps)*W + Math.round(dx*t/steps), q = 4*at;
        if (src[q+3]<8 || region && !region[at]) return tolerance;
        difference = Math.max(difference, Math.abs(src[q]-src[k]), Math.abs(src[q+1]-src[k+1]), Math.abs(src[q+2]-src[k+2]));
      }
      return difference;
    }
    // Pack the Q8 gray reference and its measured area. One prior vote keeps a
    // lone valid fallback usable when no measured surface reaches the feature.
    function observation(gray, mass) {
      return Math.round(gray) + (1+Math.min(4096,Math.round(mass)))*65536;
    }
    function observe(p) {
      contourVote = false;
      const k = p*4;
      const gx = clamp((p%W-offset)/stride, 0, cols-1), gy = clamp(((p/W|0)-offset)/stride, 0, rows-1);
      const x = Math.floor(gx), y = Math.floor(gy), fx = gx-x, fy = gy-y;
      const corner = y*cols+x;
      let total = 0, sum = 0, confidence = 0, first = -1, agree = true, strongest = 0;
      let onSurface = true, limitSupport = 0, litLimit = 0, evidence = 0, measuredSum = 0;
      const top = Math.max(src[k],src[k+1],src[k+2]), low = Math.min(src[k],src[k+1],src[k+2]);
      const chroma = top-low;
      // Only the exposure estimate is interpolated. Source RGBA, masks and
      // subpixel foreground/background composition remain at native resolution.
      for (let dy = 0; dy <= 1 && y+dy < rows; dy++) for (let dx = 0; dx <= 1 && x+dx < cols; dx++) {
        const j = corner + dy*cols + dx, sample = pixel(j), q = sample*4;
        if (src[q+3] < 8 || region && !region[sample]) continue;
        const d = Math.max(Math.abs(src[q]-src[k]), Math.abs(src[q+1]-src[k+1]), Math.abs(src[q+2]-src[k+2]));
        const spatial = (dx ? fx : 1-fx) * (dy ? fy : 1-fy);
        if (!spatial) continue;
        if (!surface[j]) onSurface=false;
        if (first < 0) first = reference[j];
        else if (first !== reference[j]) agree = false;
        let affinity = Math.max(0, 1-d/(14 + src[k+1]*.09));
        // Exposure can move the dominant channel by many codes on saturated
        // paint, while its pigment and its lighting reference stay the same.
        if (chroma > 16 && chroma > .35*top) {
          const qTop = Math.max(src[q],src[q+1],src[q+2]), qLow = Math.min(src[q],src[q+1],src[q+2]);
          const qChroma = qTop-qLow;
          if (qChroma>16 && qChroma>.35*qTop) {
            let hueDistance=0;
            for(let c=0;c<3;c++) hueDistance=Math.max(hueDistance,Math.abs((src[k+c]-low)/chroma-(src[q+c]-qLow)/qChroma));
            const hue = Math.max(0, 1-hueDistance/.18);
            const saturation = Math.max(0, 1-Math.abs(chroma/top-qChroma/qTop)/.24);
            const exposure = clamp((Math.min(top,qTop)/Math.max(top,qTop)-.4)/.4,0,1);
            affinity=Math.max(affinity,hue*saturation*exposure);
          }
        }
        const vote = spatial * affinity ** (chroma > .35*top && chroma>16 ? 5 : 2);
        strongest = Math.max(strongest,affinity);
        confidence += spatial*affinity;
        sum += vote * reference[j]; total += vote;
        if (vote && supportArea[j]) {
          const tolerance = 14+src[k+1]*.09;
          const affinityOnRay = Math.max(0, 1-nativeDeviation(p, sample, tolerance)/tolerance);
          const direct = vote*supportArea[j]*affinityOnRay**2;
          measuredSum+=direct*reference[j];
          evidence+=direct;
        }
        if (vote && surface[j] === 2) {
          limitSupport += vote;
          litLimit = Math.max(litLimit, reference[j]);
        }
      }
      // Where the object is thinner than the sample spacing, four chart
      // neighbours can all be background or transparent. Fade to supported
      // source samples inside this footprint, avoiding a nearest-cell seam.
      const support = agree ? strongest : confidence;
      let estimate = (sum+measuredSum)/(total+evidence || 1);
      if (support<.08 && agree && onSurface && first>=0) {
        let paths=0;
        // Search one more ring when the nearest chart rectangle straddles a
        // bend in the highlight. The evidence should survive a cell boundary.
        for (let ring=0;ring<=1 && paths<2;ring++) {
          for (let j=Math.max(0,y-ring);j<=Math.min(rows-1,y+1+ring) && paths<2;j++) {
            for (let i=Math.max(0,x-ring);i<=Math.min(cols-1,x+1+ring) && paths<2;i++) {
              if (ring && j>=y && j<=y+1 && i>=x && i<=x+1) continue;
              const cell=j*cols+i;
              if (surface[cell] && reference[cell]===first && gradualLightPath(p,pixel(cell))) paths++;
            }
          }
        }
        if (paths>=2) return observation(first, 32);
      }
      // A narrow engraved line can fit between samples that agree about
      // only one flank. Check the native photo across it as well.
      const px=p%W, py=p/W|0, green=src[k+1], dip=green+Math.max(12,green*.09);
      const trough=(px>=3 && px+3<W && Math.min(src[k+1-12],src[k+1+12])>=dip) ||
        (py>=3 && py+3<H && Math.min(src[k+1-12*W],src[k+1+12*W])>=dip);
      if (!agree || !onSurface || support < .08 || trough) {
        const relief=reliefReference(p);
        if (relief>=0) {
          // A groove sharing the calibrated diffuse face inherits its bound.
          // A remotely matched bright flank can otherwise reverse a dark line.
          const capped = confidence > .12 && total && limitSupport >= .9*total;
          const paired = capped ? Math.min(relief,litLimit) : relief;
          const pairedMass = reliefArea;
          if (evidence+pairedMass)
            return observation((estimate*evidence+paired*pairedMass)/(evidence+pairedMass), evidence+pairedMass);
          return observation(paired,0);
        }
      }
      if (support < .08) {
        // A narrow coloured shadow beside another material can miss every
        // grid sample. Two brighter flanks reached through the actual gradual
        // shadow still establish its exposure. A hard border breaks the path.
        const shadow=shadedPigmentReference(p,x,y);
        if (shadow>=0) return observation(shadow, 32);
        let samples = 0, light = 0;
        const x0 = p%W, y0 = p/W|0, step = Math.max(1, stride>>2);
        const tolerance = 8 + src[k+1]*.08;
        for (let y1 = y0-step; y1 <= y0+step; y1 += step) for (let x1 = x0-step; x1 <= x0+step; x1 += step) {
          if (x1<0 || y1<0 || x1>=W || y1>=H) continue;
          const q=4*(y1*W+x1);
          if (src[q+3]<8 || region && !region[y1*W+x1] || Math.max(Math.abs(src[q]-src[k]), Math.abs(src[q+1]-src[k+1]),
              Math.abs(src[q+2]-src[k+2])) > tolerance) continue;
          light += paintLuminance(src[q],src[q+1],src[q+2]); samples++;
        }
        const local = 256 * encodeSrgb(light/samples);
        estimate = local+(estimate-local)*(support/.08);
      }
      return observation(estimate,evidence);
    }
    // Each window measures the original photo, including the unselected flanks.
    // Overlapping windows and tone bands share evidence without moving RGB or coverage.
    const spacing = 4 * stride, side = 2 * spacing + 1, capacity = side * side;
    const tileRows = Array.from({length: 4}, () => ({cy: -1, windows: new Map()}));
    let builtWindows = 0;
    const queue = storage.array(Int32Array, 2 * capacity);
    const seen = storage.array(Uint8Array, 2 * capacity);
    const east = storage.array(Uint8Array, capacity), south = storage.array(Uint8Array, capacity);
    const initial = storage.array(Uint32Array, capacity), bands = storage.array(Uint8Array, capacity);
    const membership = storage.array(Float32Array, 2 * capacity);
    const histogram = storage.array(Float64Array, 256);
    const bandwidth = 16; // sRGB gray codes between two neighboring band centers
    const cacheHeight = Math.min(H, 4 * spacing + 9);
    const observedRows = storage.array(Int32Array, cacheHeight).fill(-1);
    const observed = storage.array(Uint32Array, cacheHeight * W);
    const levelHeight = Math.min(H, side), levelCount = W*levelHeight;
    const levels = 8*levelCount <= chart.windowStorage.byteLength && levelCount <= chart.windowLinks.length
      ? new Float64Array(chart.windowStorage, 0, levelCount) : null;
    const links = levels && chart.windowLinks;
    const levelRows = levels && new Array(levelHeight).fill(-1);

    function sampleAt(p) {
      const y = Math.floor(p/W), row = y % cacheHeight, start = row*W;
      if (observedRows[row] !== y) {
        observed.fill(0, start, start+W);
        observedRows[row] = y;
      }
      const index = start + p%W;
      if (!observed[index] && src[4*p+3] >= 8 && (!region || region[p])) {
        const raw = observe(p), separateFaces = contourVote;
        const qualified = qualifyObservation(p,raw);
        // Retain the local exposure but do not broadcast the entire measured
        // area of the surrounding surface through this ambiguous contour.
        observed[index] = separateFaces ? 65536 + (qualified & 65535) : qualified;
      }
      return observed[index];
    }

    function connectedSource(a, b) {
      const k = 4*a, j = 4*b;
      if (src[k+3] < 8 || src[j+3] < 8 || region && (!region[a] || !region[b])) return false;
      const dr = src[k]-src[j], dg = src[k+1]-src[j+1], db = src[k+2]-src[j+2];
      const difference = Math.max(Math.abs(.2126*dr+.7152*dg+.0722*db), .65*Math.abs(dr-dg), .65*Math.abs(db-dg));
      return difference < 14 + .10*Math.min(src[k+1], src[j+1]);
    }

    function windowAt(cx, cy) {
      const row = tileRows[(cy/spacing) % tileRows.length];
      if (row.cy !== cy) {
        for (const old of row.windows.values()) if (old.field) storage.release(old.field.byteLength);
        row.windows.clear();
        row.cy = cy;
      }
      const cached = row.windows.get(cx);
      if (cached) return cached;
      builtWindows++;
      const x0 = Math.max(0, cx-spacing), y0 = Math.max(0, cy-spacing);
      const width = Math.min(W, cx+spacing+1)-x0, height = Math.min(H, cy+spacing+1)-y0;
      let firstGray = -1, constant = true;
      for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
        const sample = sampleAt((y0+y)*W+x0+x);
        initial[y*width+x] = sample;
        if (!sample) continue;
        const gray = sample & 65535;
        if (firstGray < 0) firstGray = gray;
        else if (firstGray !== gray) constant = false;
      }
      if (constant) {
        const tile = {constant: Math.max(0, firstGray)/256};
        row.windows.set(cx, tile);
        return tile;
      }

      // Overlapping windows use exactly the same native luminance and two
      // adjacencies. Keep them with their observation rows, then clip each
      // window's last column and row as before.
      for (let y=0; y<height; y++) {
        const py = y0+y, start = py*W+x0, row = py%levelHeight, cache = row*W+x0;
        if (levels && levelRows[row] !== py) {
          links.fill(0,row*W,(row+1)*W);
          levelRows[row] = py;
        }
        for (let x=0; x<width; x++) {
          const p=start+x, i=y*width+x, at=cache+x;
          let flags = links && links[at], level;
          if (flags) level = levels[at];
          else {
            const k=4*p;
            level = encodeSrgb(paintLuminance(src[k], src[k+1], src[k+2])) / bandwidth;
            const right = x0+x+1 < W && connectedSource(p, p+1);
            const below = py+1 < H && connectedSource(p, p+W);
            flags = 4 | (right ? 1 : 0) | (below ? 2 : 0);
            if (levels) { levels[at] = level; links[at] = flags; }
          }
          bands[i] = Math.floor(level);
          const fraction = level-bands[i];
          membership[2*i] = 1-fraction;
          membership[2*i+1] = fraction;
          east[i] = x+1<width && !!(flags & 1);
          south[i] = y+1<height && !!(flags & 2);
        }
      }
      const field = storage.array(Float32Array, width*height);
      seen.fill(0, 0, 2*field.length);
      // Each native pixel belongs to at most two overlapping bands. Intervening
      // hard edges, other pigments or a route that leaves a band break connectivity.
      for (let seed=0; seed<2*field.length; seed++) {
        if (seen[seed] || !initial[seed>>1] || !membership[seed]) continue;
        const band = bands[seed>>1] + (seed&1);
        let head = 0, tail = 1, total = 0, lo = 255, hi = 0;
        queue[0] = seed;
        seen[seed] = 1;
        function visit(i) {
          const layer = band-bands[i], tag = 2*i+layer;
          if (layer<0 || layer>1 || seen[tag] || !membership[tag]) return;
          seen[tag] = 1;
          queue[tail++] = tag;
        }
        while (head<tail) {
          const tag = queue[head++], i = tag>>1, sample = initial[i];
          const gray = Math.round((sample & 65535)/256), mass = (sample>>>16)*membership[tag];
          histogram[gray] += mass;
          total += mass;
          lo = Math.min(lo, gray);
          hi = Math.max(hi, gray);
          if (i%width && east[i-1]) visit(i-1);
          if (east[i]) visit(i+1);
          if (i>=width && south[i-width]) visit(i-width);
          if (south[i]) visit(i+width);
        }
        // Small or conflicting flanks have limited influence on the measured diffuse level.
        let median = lo, cumulative = histogram[lo];
        while (median<hi && cumulative*2<total) cumulative += histogram[++median];
        let sum = 0;
        for (let gray=lo; gray<=hi; gray++) {
          sum += histogram[gray] * clamp(gray, median-8, median+8);
          histogram[gray] = 0;
        }
        const referenceGray = sum/total;
        for (let j=0; j<tail; j++) {
          const tag = queue[j];
          field[tag>>1] += referenceGray * membership[tag];
        }
      }
      const tile = {x0, y0, width, field};
      row.windows.set(cx, tile);
      return tile;
    }

    // A measured fold has already been calibrated across several independent contacts.
    // Only source-compatible native paths may carry that calibration back from a site.
    const hasMeasuredFold = inheritedFold.includes(1);
    function foldConstraint(p, shared) {
      if (!hasMeasuredFold) return shared;
      const px = p%W, py = Math.floor(p/W), gx = (px-offset)/stride, gy = (py-offset)/stride;
      const x0 = Math.max(0,Math.ceil(gx-2)), x1 = Math.min(cols-1,Math.floor(gx+2));
      const y0 = Math.max(0,Math.ceil(gy-2)), y1 = Math.min(rows-1,Math.floor(gy+2));
      let nearFold = false;
      for (let y=y0; y<=y1 && !nearFold; y++) {
        for (let x=x0; x<=x1; x++) if (inheritedFold[y*cols+x]) { nearFold = true; break; }
      }
      if (!nearFold) return shared;
      const k = 4*p, tolerance = 18+.10*src[k+1];
      let foldMass = 0, foldSum = 0, otherMass = 0, otherSum = 0;
      for (let y=y0; y<=y1; y++) for (let x=x0; x<=x1; x++) {
        const cell = y*cols+x;
        if (!supportArea[cell]) continue;
        const sample = pixel(cell), q = 4*sample;
        const distance = Math.max(Math.abs(sample%W-px), Math.abs(Math.floor(sample/W)-py));
        const spatial = Math.max(0, 1-distance/(2*stride));
        if (!spatial) continue;
        let affinity = Math.max(0, 1-nativeDeviation(p, sample, tolerance)/tolerance);
        // Gradual shading may bridge different camera codes of the same pigment.
        // A single ramp has at most one sixteenth of a matching site's vote.
        if (affinity<.25 && distance>1 && gradualLightPath(p,sample)) {
          const dr = src[k]-src[q], dg = src[k+1]-src[q+1], db = src[k+2]-src[q+2];
          const pigment = Math.max(Math.abs(dr-dg), Math.abs(db-dg));
          const span = Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db));
          affinity = Math.max(affinity, .25*Math.max(0, 1-pigment/(10+.30*span)));
        }
        const mass = spatial*affinity**2;
        if (inheritedFold[cell]) { foldMass += mass; foldSum += mass*reference[cell]; }
        else { otherMass += mass; otherSum += mass*reference[cell]; }
      }
      if (!foldMass) return shared;
      const foldGray = foldSum/foldMass;
      const difference = otherMass ? Math.min(1, Math.abs(otherSum/otherMass-foldGray)/(bandwidth*256)) : 0;
      const unresolved = .01+otherMass*difference;
      return (shared*unresolved+foldSum)/(foldMass+unresolved);
    }

    function sharedReference(p) {
      const px = p%W, py = Math.floor(p/W), x = px-px%spacing, y = py-py%spacing;
      const fx = (px-x)/spacing, fy = (py-y)/spacing;
      let gray = 0;
      for (let dy=0; dy<2; dy++) for (let dx=0; dx<2; dx++) {
        const weight = (dx ? fx : 1-fx) * (dy ? fy : 1-fy);
        if (!weight) continue;
        const tile = windowAt(x+dx*spacing, y+dy*spacing);
        const at = tile.field ? tile.field[(py-tile.y0)*tile.width+px-tile.x0] : tile.constant;
        gray += weight * at;
      }
      return Math.round(foldConstraint(p,256*gray));
    }

    // A mirror reflection carries the illuminant towards white. A single edge
    // on a white marking is insufficient: follow both sides of a native crest
    // into midtones, stopping at a rebound, a missing pixel or a pigment change.
    const shoulderRadius = Math.max(8, 6*stride);
    function reflectionBank(p, dx, dy, peak) {
      const x=p%W, y=Math.floor(p/W);
      let previous=peak, bottom=peak, greatestStep=0, descent=0;
      let end=0, lastPigment=-1;
      for (let d=1; d<=shoulderRadius; d++) {
        const xx=x+dx*d, yy=y+dy*d;
        if (xx<0 || xx>=W || yy<0 || yy>=H) break;
        const at=yy*W+xx, q=4*at;
        if (src[q+3]<8 || region && !region[at]) break;
        const level=encodeSrgb(paintLuminance(src[q],src[q+1],src[q+2]));
        if (level-bottom>Math.max(20,(peak-bottom)*.28)) break;
        const rg=src[q]-src[q+1], bg=src[q+2]-src[q+1];
        if (Math.max(Math.abs(rg),Math.abs(bg))>24 && level>24) {
          if (lastPigment>=0) {
            const a=src[lastPigment]-src[lastPigment+1], b=src[lastPigment+2]-src[lastPigment+1];
            if (a*rg+b*bg < -.15*Math.hypot(a,b)*Math.hypot(rg,bg)) break;
          }
          lastPigment=q;
        }
        if (level<bottom) {
          bottom=level; end=d;
          greatestStep=Math.max(greatestStep,previous-level);
          descent+=Math.max(0,previous-level);
        }
        previous=level;
        if (bottom<18) break;
      }
      const fall=peak-bottom;
      if (fall<36 || end<2 || greatestStep>fall*.85 || descent>fall*1.45) return null;
      // Use a measured shoulder between the crest and the trough. A shadow
      // at the very end of the ray is not itself a diffuse reference either.
      // Work in stops between the lowest resolvable flank and the crest.
      const lowY=decodeSrgb(Math.max(26,bottom)), peakY=decodeSrgb(peak);
      const stops=Math.log2(peakY/lowY);
      const target=encodeSrgb(lowY*(peakY/lowY)**.25);
      let nearest=Infinity, bank=-1, gray=0;
      for (let d=1;d<=end;d++) {
        const q=4*(p+(dy*W+dx)*d);
        const level=encodeSrgb(paintLuminance(src[q],src[q+1],src[q+2]));
        const error=Math.abs(level-target);
        if (level>=26 && error<nearest) {bank=q; gray=level; nearest=error;}
      }
      if (bank<0 || gray>peak-.25*fall) return null;
      const confidence=clamp((stops-1)/1.5,0,1)*clamp((1-greatestStep/fall)/.30,0,1);
      if (!confidence) return null;
      const evidence=observe(bank/4), normal=(evidence&65535)/256, area=(evidence>>>16)-1;
      if (area && normal>=32 && normal<240) gray+=(normal-gray)*Math.min(1,area/12);
      return {gray,rg:src[bank]-src[bank+1],bg:src[bank+2]-src[bank+1],confidence};
    }

    // A window never needs to retain the crests of the entire photograph.
    const ridgeHeight=Math.min(rows,Math.ceil(cacheHeight/stride)+8);
    const ridgeRows=storage.array(Int32Array,ridgeHeight).fill(-1);
    const ridgeConfidence=storage.array(Float32Array,ridgeHeight*cols);
    const ridgeGray=storage.array(Float32Array,ridgeHeight*cols);
    const ridgePixel=storage.array(Int32Array,ridgeHeight*cols);
    function reflectionSite(cell) {
      const cx=cell%cols, cy=Math.floor(cell/cols), row=cy%ridgeHeight, index=row*cols+cx;
      if (ridgeRows[row]!==cy) {
        ridgeRows[row]=cy;
        ridgeConfidence.fill(-1,row*cols,(row+1)*cols);
      }
      if (ridgeConfidence[index]>=0) return index;
      ridgeConfidence[index]=0;
      let crest=-1, peak=0;
      const x=cx*stride, y=cy*stride;
      for(let j=y;j<Math.min(y+stride,H);j++) for(let i=x;i<Math.min(x+stride,W);i++) {
        const at=j*W+i, k=4*at;
        if (src[k+3]<8 || region && !region[at]) continue;
        const low=Math.min(src[k],src[k+1],src[k+2]);
        if (low<178) continue;
        const level=encodeSrgb(paintLuminance(src[k],src[k+1],src[k+2]));
        if (level>peak && level-low<42) {peak=level; crest=at;}
      }
      if (peak<=210) return index;
      // A measured matte surface already accounts for illumination. A
      // reflection needs an alternative only where the chart repeatedly
      // self-calibrates different camera levels, or clips at white.
      let tested=0, unanchored=0;
      for (let j=Math.max(0,cy-2);j<=Math.min(rows-1,cy+2);j++) {
        for(let i=Math.max(0,cx-2);i<=Math.min(cols-1,cx+2);i++) {
          const site=j*cols+i, at=pixel(site), q=4*at;
          if(src[q+3]<8 || region && !region[at]) continue;
          tested++;
          const gray=reference[site]/256;
          if (gray>=244 || !supportArea[site] &&
              Math.abs(gray-encodeSrgb(paintLuminance(src[q],src[q+1],src[q+2])))<16) unanchored++;
        }
      }
      const unresolved=clamp((unanchored/(tested||1)-.45)/.35,0,1);
      if (!unresolved) return index;
      let area=0, light=0, confidence=0;
      for (const [dx,dy] of directions) {
        const a=reflectionBank(crest,dx,dy,peak);
        if (!a) continue;
        const b=reflectionBank(crest,-dx,-dy,peak);
        if (!b) continue;
        const sizeA=Math.hypot(a.rg,a.bg), sizeB=Math.hypot(b.rg,b.bg);
        if (Math.min(sizeA,sizeB)>16 && a.rg*b.rg+a.bg*b.bg < .35*sizeA*sizeB) continue;
        const mass=Math.min(a.confidence,b.confidence);
        area+=mass; light+=mass*(a.gray+b.gray)*.5;
        confidence=Math.max(confidence,mass);
      }
      if (area) {
        ridgePixel[index]=crest; ridgeGray[index]=light/area;
        ridgeConfidence[index]=confidence*unresolved*clamp((peak-210)/30,0,1);
      }
      return index;
    }

    function reflectiveReference(p, measured, area) {
      const x=p%W,y=Math.floor(p/W), radius=3*stride;
      let sum=0,mass=0;
      for (let j=Math.max(0,Math.floor((y-radius)/stride));j<rows && j*stride<=y+radius;j++) {
        for (let i=Math.max(0,Math.floor((x-radius)/stride));i<cols && i*stride<=x+radius;i++) {
          const site=reflectionSite(j*cols+i);
          if (!ridgeConfidence[site] || ridgeGray[site]>=measured) continue;
          const crest=ridgePixel[site], dx=crest%W-x, dy=Math.floor(crest/W)-y;
          const spatial=1-(dx*dx+dy*dy)/(radius*radius);
          if (spatial<=0) continue;
          const visible=Math.max(0,1-nativeDeviation(p,crest,120)/120);
          const weight=spatial*spatial*visible*ridgeConfidence[site];
          mass+=weight; sum+=weight*ridgeGray[site];
        }
      }
      if (!mass) return measured;
      // A small unmeasured fragment can still be part of a well calibrated
      // neighbouring face. A reachable diffuse interior already explaining
      // the observed exposure takes precedence over a nearby glint.
      let body=0;
      const tolerance=18+.15*src[p*4+1];
      for (let j=Math.max(0,Math.floor((y-radius)/stride));j<rows && j*stride<=y+radius;j++) {
        for (let i=Math.max(0,Math.floor((x-radius)/stride));i<cols && i*stride<=x+radius;i++) {
          const cell=j*cols+i;
          if (!supportArea[cell]) continue;
          const sameExposure=Math.max(0,1-Math.abs(reference[cell]/256-measured)/48);
          if (!sameExposure) continue;
          const at=pixel(cell), dx=at%W-x, dy=Math.floor(at/W)-y;
          const spatial=Math.max(0,1-(dx*dx+dy*dy)/(radius*radius));
          if (!spatial) continue;
          const visible=Math.max(0,1-nativeDeviation(p,at,tolerance)/tolerance);
          body+=spatial*visible*visible*sameExposure*supportArea[cell];
        }
      }
      const confidence=Math.min(1,mass)*Math.max(0,1-Math.sqrt(body/24))*(1-area/64)**2;
      return measured+confidence*(sum/mass-measured);
    }

    const shadowPrior=encodeSrgb(8*linearSrgb[16]);
    function qualifyObservation(p, raw) {
      const measured=(raw&65535)/256, area=(raw>>>16)-1;
      // Below the camera toe, a large flat count mostly measures black level
      // and JPEG noise. Regularise the exposure itself. A dark pixel with a
      // supported diffuse reference still uses that measured reference.
      let qualified=measured;
      if (measured<40) {
        // Even dark paint can provide a diffuse measurement above the toe.
        // Trust a resolved, supported pigment sooner than a patch of black.
        const k=4*p, high=Math.max(src[k],src[k+1],src[k+2]);
        const chroma=high-Math.min(src[k],src[k+1],src[k+2]);
        const pigment=clamp((high-16)/16,0,1)*clamp((chroma-8)/16,0,1)*Math.min(1,area/12);
        const t=clamp((measured-8)/32,0,1), shadow=(1-t*t*(3-2*t))*(1-pigment);
        qualified+=shadow*(shadowPrior-qualified);
      } else if (measured>145 && area<64) {
        qualified=reflectiveReference(p,measured,area);
      }
      return raw-(raw&65535)+Math.round(qualified*256);
    }
    let work = 0, lastYield = 0;
    for (let i = 0; i < ranges.length; i += 2) for (let dest = ranges[i]; dest < ranges[i+1]; dest++) {
      if (!(++work % 2048)) yield;
      const coverage = weight(dest);
      if (!coverage || src[dest*4+3] < 8 || region && !region[dest]) continue;
      // A brush can cover a camera edge completely. Use the optical foreground
      // for its light reference as well as for its RGB in the compositor.
      const prior = automaticWeight ? automaticWeight(dest) : coverage;
      const matte = prior > 0 && prior < 255 && prior !== coverage
        ? photoEdgeForeground(src, W, H, dest, prior, region) : dest;
      const p = matte !== dest || coverage === 255 ? matte : photoEdgeForeground(src, W, H, dest, coverage, region);
      if (stride===1) {
        // At native chart resolution every source pixel already has a measured
        // site. Preserve that calibration and the matching banks of fine lines.
        const relief=reliefReference(p);
        const raw=observation(relief<0?reference[p]:relief,relief<0?supportArea[p]:reliefArea);
        write(dest,qualifyObservation(p,raw)&65535);
      } else {
        write(dest,sharedReference(p));
      }
      if (builtWindows-lastYield>=4) { lastYield=builtWindows; yield; }
    }
    return refs;
  }

  function buildPaintReferencesAsync(imageData, W, H, weights, opts) {
    opts = opts || {};
    const src = imageData && imageData.data ? imageData.data : imageData;
    const job = opts.referenceSpace === 'photo' ? photoPaintReferences(src, W, H, weights, opts) :
      paintReferences(src, W, H, weights, opts.faceIds, opts.automatic, opts);
    return runSelectionJob(job, opts.isCancelled);
  }

  /* 返回 marching squares 等值线 [x1,y1,x2,y2, ...]。 */
  function buildSelectionOutline(weights, W, H, opts) {
    opts = opts || {};
    if (!weights || !W || !H) return null;
    const threshold = opts.threshold == null ? 16 : opts.threshold;
    const maxSegments = opts.maxSegments || 140000;

    let minX = W, minY = H, maxX = -1, maxY = -1;
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        if (weights[row + x] > threshold) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return null;

    const x0 = Math.max(0, minX - 1);
    const y0 = Math.max(0, minY - 1);
    const x1 = Math.min(W - 1, maxX);
    const y1 = Math.min(H - 1, maxY);

    const out = [];
    let segCount = 0;
    const add = function (ax, ay, bx, by) {
      out.push(ax, ay, bx, by);
      segCount++;
    };

    for (let y = y0; y <= y1; y++) {
      const row = y * W;
      const rowDown = row + W;
      for (let x = x0; x <= x1; x++) {
        const i = row + x;
        const v00 = weights[i];
        const v10 = x + 1 < W ? weights[i + 1] : 0;
        const v11 = (x + 1 < W && y + 1 < H) ? weights[i + W + 1] : 0;
        const v01 = y + 1 < H ? weights[rowDown + x] : 0;
        const a = v00 > threshold;
        const b = v10 > threshold;
        const c = v11 > threshold;
        const d = v01 > threshold;
        const code = (a ? 1 : 0) | (b ? 2 : 0) | (c ? 4 : 0) | (d ? 8 : 0);
        if (!code || code === 15) continue;

        // 亚像素等值线：在相邻像素中心之间按 weights 线性插值，
        // 边界会跟随羽化权重平滑过渡，不再出现台阶。
        let T = null, R = null, B = null, L = null;
        if (a !== b) {
          const u = (threshold - v00) / (v10 - v00);
          T = [x + 0.5 + u, y + 0.5];
        }
        if (b !== c) {
          const u = (threshold - v10) / (v11 - v10);
          R = [x + 1.5, y + 0.5 + u];
        }
        if (c !== d) {
          const u = (threshold - v01) / (v11 - v01);
          B = [x + 0.5 + u, y + 1.5];
        }
        if (d !== a) {
          const u = (threshold - v00) / (v01 - v00);
          L = [x + 0.5, y + 0.5 + u];
        }

        switch (code) {
          case 1: add(L[0], L[1], T[0], T[1]); break;
          case 2: add(T[0], T[1], R[0], R[1]); break;
          case 3: add(L[0], L[1], R[0], R[1]); break;
          case 4: add(R[0], R[1], B[0], B[1]); break;
          case 5: add(L[0], L[1], T[0], T[1]); add(R[0], R[1], B[0], B[1]); break;
          case 6: add(T[0], T[1], B[0], B[1]); break;
          case 7: add(L[0], L[1], B[0], B[1]); break;
          case 8: add(B[0], B[1], L[0], L[1]); break;
          case 9: add(T[0], T[1], B[0], B[1]); break;
          case 10: add(T[0], T[1], R[0], R[1]); add(B[0], B[1], L[0], L[1]); break;
          case 11: add(R[0], R[1], B[0], B[1]); break;
          case 12: add(L[0], L[1], R[0], R[1]); break;
          case 13: add(T[0], T[1], R[0], R[1]); break;
          case 14: add(L[0], L[1], T[0], T[1]); break;
          default: break;
        }
        if (segCount >= maxSegments) return new Float32Array(out);
      }
    }
    return out.length ? new Float32Array(out) : null;
  }

  function* selectionMeasurement(weights, labels, W, H, options) {
    options = options || {};
    const N = W * H;
    const data = options.data || null;
    const backgroundMask = options.backgroundMask || null;
    const selectionMask = options.selectionMask || null;
    const storage = workingStorage(options, 'selectionMeasurement');
    const bounds = options.weightsBBox;
    const left = bounds ? Math.max(0, bounds.x0) : 0, right = bounds ? Math.min(W, bounds.x1 + 1) : W;
    const top = bounds ? Math.max(0, bounds.y0) : 0, bottom = bounds ? Math.min(H, bounds.y1 + 1) : H;
    const width = Math.max(0, right - left);
    // Only components on the preceding row can touch the current row. Reuse
    // compact labels after each row, so fragmented masks still need O(W) memory.
    let previous = storage.array(Uint32Array, width + 1);
    let current = storage.array(Uint32Array, width + 1);
    const parents = storage.array(Uint32Array, width + 2);
    const compact = storage.array(Uint32Array, width + 2);
    const regions = new Set(), hsl = {};
    let count = 0, componentCount = 0, backgroundOverlap = 0, selectionOverlap = 0, lowSaturation = 0;
    let minX = W, minY = H, maxX = -1, maxY = -1, labelCount = 0, work = 0;
    function root(label) {
      while (parents[label] !== label) {
        parents[label] = parents[parents[label]];
        label = parents[label];
      }
      return label;
    }
    for (let y = top; y < bottom; y++) {
      let rowCount = 0;
      for (let x = left, p = y * W + left; x < right; x++, p++) {
        if (++work % 8192 === 0) yield;
        const i = x - left + 1;
        if (!weights[p]) { current[i] = 0; continue; }
        count++;
        rowCount++;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        if (labels && labels[p]) regions.add(labels[p]);
        if (backgroundMask ? backgroundMask[p] : (labels && labels[p] === 0)) backgroundOverlap++;
        if (selectionMask && !selectionMask[p]) selectionOverlap++;
        if (data && rgbToHsl(data[p * 4], data[p * 4 + 1], data[p * 4 + 2], hsl).s < .2) lowSaturation++;
        const above = previous[i], before = current[i - 1];
        if (!above && !before) {
          current[i] = ++labelCount;
          parents[labelCount] = labelCount;
          componentCount++;
        } else if (above && before && above !== before) {
          const a = root(above), b = root(before);
          if (a !== b) { parents[b] = a; componentCount--; }
          current[i] = a;
        } else current[i] = above || before;
      }
      if (rowCount) { minY = Math.min(minY, y); maxY = y; }
      compact.fill(0, 0, labelCount + 1);
      labelCount = 0;
      if (rowCount) for (let i = 1; i <= width; i++) {
        if (!current[i]) continue;
        const label = root(current[i]);
        current[i] = compact[label] || (compact[label] = ++labelCount);
      }
      for (let i = 1; i <= labelCount; i++) parents[i] = i;
      const swap = previous; previous = current; current = swap;
    }
    return { count: count, bbox: maxX >= 0 ? { x0: minX, y0: minY, x1: maxX, y1: maxY } : null,
      componentCount: componentCount, regionIds: Array.from(regions).sort(function (a, b) { return a - b; }),
      backgroundOverlap: backgroundOverlap, selectionOverlap: selectionOverlap,
      lowSaturationRatio: count ? lowSaturation / count : 0 };
  }

  function measureSelection(weights, labels, W, H, options) {
    const job = selectionMeasurement(weights, labels, W, H, options);
    let step = job.next();
    while (!step.done) step = job.next();
    return step.value;
  }

  function measureSelectionAsync(weights, labels, W, H, options) {
    return runSelectionJob(selectionMeasurement(weights, labels, W, H, options), options?.isCancelled);
  }

  function excludeComponent(weights, W, H, x, y) {
    const out = new Uint8Array(weights);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= W || y >= H) return out;
    const start = (y | 0) * W + (x | 0);
    if (!out[start]) return out;
    const queue = new Int32Array(W * H), seen = new Uint8Array(W * H);
    let head = 0, tail = 0;
    queue[tail++] = start; seen[start] = 1;
    while (head < tail) {
      const p = queue[head++]; out[p] = 0;
      const px = p % W, py = (p / W) | 0, neighbors = [];
      if (px > 0) neighbors.push(p - 1);
      if (px + 1 < W) neighbors.push(p + 1);
      if (py > 0) neighbors.push(p - W);
      if (py + 1 < H) neighbors.push(p + W);
      for (let i = 0; i < neighbors.length; i++) {
        const q = neighbors[i];
        if (weights[q] && !seen[q]) { seen[q] = 1; queue[tail++] = q; }
      }
    }
    return out;
  }

  function shadowRimReference(src, W, H, p, readWeight, readReference, referenceY, observedY) {
    // A dark transition at the edge does not form its own lit surface. Only
    // borrow across a witnessed dark-gap / rim / paint sequence in the photo.
    if (referenceY > observedY * 1.35) return referenceY;
    const x = p % W, y = p / W | 0;
    let best = referenceY;
    const light = q => {
      const k = q * 4;
      return paintLuminance(src[k], src[k + 1], src[k + 2]);
    };
    for (const [dx, dy] of matteDirections) {
      for (const sign of [-1, 1]) {
        const sx = sign * dx, sy = sign * dy;
        if (x - sx < 0 || x - sx >= W || y - sy < 0 || y - sy >= H ||
            x + 2 * sx < 0 || x + 2 * sx >= W || y + 2 * sy < 0 || y + 2 * sy >= H) continue;
        const step = sx + sy * W, gap = p - step, inner = p + step, further = inner + step;
        if (readWeight(gap) || readWeight(inner) !== 255 || readWeight(further) !== 255 ||
            src[4 * gap + 3] < 8 || src[4 * inner + 3] < 8 || src[4 * further + 3] < 8) continue;
        if (light(gap) > observedY * .60 ||
            Math.min(light(inner), light(further)) < observedY * 1.40) continue;
        // Two neighbors on the selected flank must agree that the reference
        // for the rim is too low. Use the more conservative of their values.
        let donor = decodeSrgb(Math.min(readReference(inner), readReference(further)) / 256);
        const tx = x + 3 * sx, ty = y + 3 * sy;
        if (tx >= 0 && tx < W && ty >= 0 && ty < H) {
          const beyond = further + step;
          // A narrow bright stripe can occupy both immediate donors. Where the
          // selected surface continues, cap their estimate at the diffuse flank.
          if (readWeight(beyond) === 255 && src[4*beyond+3] >= 8 &&
              light(beyond) < .75 * Math.min(light(inner), light(further))) {
            const flank = readReference(beyond);
            if (flank) donor = Math.min(donor, decodeSrgb(flank / 256));
          }
        }
        if (donor > referenceY * 1.60) best = Math.max(best, donor);
      }
    }
    return best;
  }

  function paintLinearTone(sourceY, referenceY, swatchY, photo) {
    if (sourceY < referenceY) {
      const relative = sourceY / referenceY;
      const toe = Math.min(referenceY, linearSrgb[16]);
      const noiseGain = swatchY / referenceY;
      let mapped = swatchY * relative;
      if (sourceY < toe && noiseGain > 16) {
        const t = sourceY / toe;
        const fade = t * t * (3 - 2 * t);
        mapped = relative * (referenceY * 16 + (swatchY - referenceY * 16) * fade);
      }
      if (!photo || noiseGain <= 1 || relative >= 0.5 || sourceY <= linearSrgb[8]) return mapped;
      // Keep detail within the shadow range when increasing diffuse exposure.
      // Deep occlusions, the upper half of the tone curve and reflections keep their anchors.
      const headroom = 1 - 2 * relative;
      const exposure = (sourceY - linearSrgb[8]) / (sourceY + linearSrgb[16]);
      const fill = Math.min(0.12, swatchY - referenceY) * 0.24;
      const lift = fill * exposure * relative / (relative + 0.05) * headroom * headroom;
      return mapped + Math.min(swatchY * 0.01, lift);
    }

    const excess = sourceY - referenceY;
    const referenceFloor = Math.max(referenceY, linearSrgb[16]);
    const gain = swatchY / referenceFloor;
    // Cap amplification of reflected light above the diffuse paint level.
    // Ease from the diffuse gain so the reference itself has no tone step.
    const slope = Math.min(1, gain);
    const transition = referenceFloor * .10;
    const reflected = swatchY === 0 ? excess * .12 :
      excess * (slope + (gain - slope) * transition / (transition + excess));
    const room = (1 - swatchY) * .5;
    const knee = 1 - room;
    const above = swatchY + reflected - knee;
    return above <= 0 ? swatchY + reflected : knee + room * above / (room + above);
  }

  // Keep the diffuse swatch anchored and retain contrast at both ends.
  // This curve is only used by the editor’s opt-in photo paint finish.
  function finishPaintTone(sourceY, referenceY, swatchY, photo) {
    const mapped = paintLinearTone(sourceY, referenceY, swatchY, photo);
    if (sourceY >= referenceY) return swatchY + (mapped - swatchY) * .82;
    const shade = 1 - sourceY / referenceY;
    return Math.max(swatchY * .28, mapped + swatchY * .28 * shade * shade);
  }

  // When taking a black material to a much brighter paint, the photo’s
  // tiny light differences (and its per-face references) can divide one
  // coat into several apparent colours. Roll those differences into a
  // narrow sRGB lightness interval around the chosen paint, without
  // losing the ordering of its light and shade.
  function balanceDarkCoat(mappedY, swatchTone, strength) {
    const delta = encodeSrgb(mappedY) - swatchTone;
    const softLimit = 17 / (20 + Math.abs(delta));
    return decodeSrgb(swatchTone + delta * (1 - strength + strength * softLimit));
  }

  function smoothPaintLuminance(src, W, H, p, k, measured, readSurface, steps, region) {
    const x = p % W, y = p / W | 0;
    if (!x || x === W - 1 || !y || y === H - 1 || readSurface(p) !== 255) return measured;
    const r = src[k], g = src[k+1], b = src[k+2];
    let sum = measured * 2;
    // A flat four-neighbor footprint suppresses texture without borrowing
    // light from a contour, engraved line, different pigment, or brush edge.
    for (const step of steps) {
      const q = p + step, j = 4 * q;
      if (src[j+3] < 8 || readSurface(q) !== 255 || (region && !region[q])) return measured;
      const dr = src[j] - r, dg = src[j+1] - g, db = src[j+2] - b;
      if (Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db)) > 18 ||
          Math.max(Math.abs(dr - dg), Math.abs(db - dg)) > 8) return measured;
      sum += paintLuminance(src[j], src[j+1], src[j+2]);
    }
    return sum / 6;
  }

  // Include the edge foreground and the smoothing ray.
  const paintToneHalo = 24;
  const paintProbeRays = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,-1],[1,-1],[-1,1]];
  function paintCode(src, k) {
    return .2126 * src[k] + .7152 * src[k+1] + .0722 * src[k+2];
  }

  // All reads are from the original photo and the unmodified surface mask.
  // A finite footprint makes tiles, comparison crops and commit strips agree.
  function probePaintSurface(src, W, H, readSurface, region) {
    const supported = (q, min) => readSurface(q) >= min && src[4*q+3] >= 8 && (!region || region[q]);
    const inside = (x,y) => x >= 0 && x < W && y >= 0 && y < H;
    const lowSamples = [];
    return function (p, measured) {
      const x = p % W, y = p / W | 0, k = 4*p, center = paintCode(src,k);
      const core = readSurface(p) >= 224;
      let comparable = 0;
      lowSamples.length = 0;
      for (const [dx,dy] of paintProbeRays) {
        let n = 0, value = center, q;
        for (let d = 1; d <= 3; d++) {
          if (!inside(x+d*dx,y+d*dy)) break;
          q = p+d*(dx+dy*W);
          if (!supported(q,core ? 224 : 96)) break;
          if (!core && Math.abs(readSurface(p)-readSurface(q)) > 80) break;
          value = paintCode(src,4*q);
          n = d;
        }
        if (!n) continue;
        if (value < center-24) lowSamples.push(value);
        else if (value >= center-11) comparable++;
      }
      // A single pixel or a tiny cluster has no continuing lit flank. A
      // real highlight face, bevel, or highlight line has multiple such flanks.
      const spot = (core ? lowSamples.length >= 4 : lowSamples.length >= 3) && comparable <= 1;
      if (spot) lowSamples.sort((a,b)=>a-b);
      const mid = lowSamples.length >> 1;
      const base = spot ? (lowSamples[mid]+lowSamples[(lowSamples.length-1)>>1])*.5 : center;
      let crease = 0;
      if (core && !spot && center < 135) {
        for (let i = 0; i < paintProbeRays.length; i += 2) {
          const [dx,dy] = paintProbeRays[i], step = dx+dy*W;
          let shoulders = 0, contrast = 255;
          for (const sign of [-1,1]) {
            for (let d = 1; d <= 3; d++) {
              if (!inside(x+sign*d*dx,y+sign*d*dy)) break;
              const q = p+sign*d*step;
              if (!supported(q,224)) break;
              const v = paintCode(src,4*q);
              if (v > center+35) { shoulders++; contrast=Math.min(contrast,v-center); break; }
              if (v < center-13) break;
            }
          }
          if (shoulders === 2) crease = Math.max(crease,contrast);
        }
        // A deep selected rim beside a real gap is not diffuse shadow.
        if (!crease && center < 78) for (const [dx,dy] of paintProbeRays) {
          if (!inside(x-dx,y-dy) || !inside(x+2*dx,y+2*dy)) continue;
          const step = dx+dy*W, gap = p-step, first=p+step, second=p+2*step;
          if (!readSurface(gap) && paintCode(src,4*gap) < center*.65 &&
              supported(first,224) && supported(second,224) &&
              Math.min(paintCode(src,4*first),paintCode(src,4*second)) > center+34) {
            crease = Math.min(paintCode(src,4*first),paintCode(src,4*second))-center; break;
          }
        }
      }
      if (!core || crease) return { y: spot ? decodeSrgb(base) : measured, spot: center-base, crease };
      let sum = base * 2, total = 2;
      const rr = src[k]-src[k+1], bb = src[k+2]-src[k+1];
      // Walk from adjacent pixel to adjacent pixel. Even inside a mask,
      // luminance/chroma steps interrupt support; never jump across a line.
      for (let i = 0; i < 4; i++) {
        const [dx,dy] = paintProbeRays[i], step = dx+dy*W;
        let last = base;
        for (let d = 1; d <= 8; d++) {
          if (!inside(x+d*dx,y+d*dy)) break;
          const q = p+d*step, j=4*q;
          if (!supported(q,224)) break;
          const v=paintCode(src,j);
          if (Math.abs(v-last)>43 || Math.abs(v-base)>55 ||
              Math.abs(src[j]-src[j+1]-rr)>15 || Math.abs(src[j+2]-src[j+1]-bb)>15) break;
          sum += v; total++;
          last = v;
        }
      }
      const delta = sum/total-base;
      // Strong local mottling is more visible with the uncompressed diffuse
      // curve. Recover a little more of the already edge-limited estimate.
      const smoothing = .92 + .07*clamp((Math.abs(delta)-4)/10,0,1);
      const tone = spot ? base+delta : encodeSrgb(measured) + delta*smoothing;
      return { y: decodeSrgb(clamp(tone,0,255)), spot:center-base, crease:false };
    };
  }

  function cleanPaintGlint(src,W,H,p,weight,support,probe) {
    const x=p%W, y=p/W|0;
    for (const [dx,dy] of cardinalDirections) {
      if (x-dx<0||x-dx>=W||y-dy<0||y-dy>=H||x+dx<0||x+dx>=W||y+dy<0||y+dy>=H) continue;
      const step=dx+dy*W, q=p+step, back=p-step;
      if (support(q)<224 || support(back) || src[4*back+3]<8) continue;
      const k=4*q;
      const surface=probe(q,paintLuminance(src[k],src[k+1],src[k+2]));
      // Exterior only provides the original antialiasing, not light on the coat.
      if (surface.spot || surface.crease) {
        if (x+2*dx<0||x+2*dx>=W||y+2*dy<0||y+2*dy>=H||support(q+step)<224) continue;
        const j=4*(q+step);
        return { surface:probe(q+step,paintLuminance(src[j],src[j+1],src[j+2])), back:4*back, amount:weight/255 };
      }
      return { surface, back:4*back, amount:weight/255 };
    }
    return null;
  }

  function unpaintedPhotoHighlight(original, current, k, swatch) {
    const r = original[k], g = original[k+1], b = original[k+2];
    const low = Math.min(r,g,b), high = Math.max(r,g,b);
    if (original[k+3] < 8 || low < 220 || high - low > 18 ||
        Math.max(Math.abs(current[k]-r), Math.abs(current[k+1]-g), Math.abs(current[k+2]-b)) > 2) return false;
    return Math.max(Math.abs((swatch >>> 16) - r), Math.abs((swatch >>> 8 & 255) - g), Math.abs((swatch & 255) - b)) >= 42;
  }

  // Project the requested tint onto the source's linear-sRGB luminance plane.
  // At the gamut boundary move toward neutral. Blending two colours on that
  // same plane also preserves luminance at intermediate mask weights.
  function sceneLightTint(r, g, b, tint, weight) {
    const sr = linearSrgb[r], sg = linearSrgb[g], sb = linearSrgb[b];
    const tr = linearSrgb[tint >>> 16], tg = linearSrgb[(tint >>> 8) & 255], tb = linearSrgb[tint & 255];
    const y = .2126 * sr + .7152 * sg + .0722 * sb;
    const ty = .2126 * tr + .7152 * tg + .0722 * tb;
    const room = Math.max(tr, tg, tb) - ty;
    const scale = ty > 0 ? Math.min(y / ty, room > 0 ? (1 - y) / room : Infinity) : 0;
    return packRGB(
      Math.round(encodeSrgb(sr + weight * (y + (tr - ty) * scale - sr))),
      Math.round(encodeSrgb(sg + weight * (y + (tg - ty) * scale - sg))),
      Math.round(encodeSrgb(sb + weight * (y + (tb - ty) * scale - sb)))
    );
  }

  // Filter recolor is independent of photo paint. Cache a lightness lookup
  // for the selected reference and swatch, shared by every tile in the fill.
  const filterToneSteps = 512;
  let filterToneCache;

  function filterToneBins(tones) {
    // A luminance index avoids a per-pixel binary search for either table.
    const bins = new Uint16Array(filterToneSteps);
    for (let i = 0, k = 0; i < bins.length; i++) {
      while (tones[k+4] < i/bins.length) k += 4;
      bins[i] = k;
    }
    return bins;
  }

  function filterToneBracket(y, tones, bins) {
    let k = bins[Math.min(bins.length-1, Math.floor(y*bins.length))];
    while (tones[k+4] < y && k < tones.length-8) k += 4;
    return k;
  }

  // Same sRGB/D65 CIELAB convention as paint-match.js. The render worker
  // stays self-contained and never loads the UI paint catalog or matcher.
  const filterLabPivot = 6/29;
  function filterLabF(y) {
    return y > filterLabPivot**3 ? Math.cbrt(y) : y/(3*filterLabPivot**2)+4/29;
  }
  function filterLabInv(f) {
    return f > filterLabPivot ? f*f*f : 3*filterLabPivot**2*(f-4/29);
  }
  function filterLabRgb(fy, y, a, b, chroma) {
    const x = .95047*filterLabInv(fy + a*chroma/500);
    const z = 1.08883*filterLabInv(fy - b*chroma/200);
    return [3.2404542*x - 1.5371385*y - .4985314*z,
      -.9692660*x + 1.8760108*y + .0415560*z,
      .0556434*x - .2040259*y + 1.0572252*z];
  }

  function filterRgbInGamut(rgb) {
    return rgb.every(channel => channel >= -1e-6 && channel <= 1+1e-6);
  }

  function filterLabShade(light, a, b, scale) {
    if (light <= 0) return [0,0,0];
    if (light >= 100) return [1,1,1];
    const fy = (light+16)/116, y = filterLabInv(fy);
    let rgb = filterLabRgb(fy,y,a,b,scale);
    if (!filterRgbInGamut(rgb)) {
      // Reduce a* and b* together, rather than clipping RGB or changing L*.
      let low = 0, high = scale;
      for (let i = 0; i < 12; i++) {
        const mid = (low+high)*.5;
        if (filterRgbInGamut(filterLabRgb(fy,y,a,b,mid))) low = mid;
        else high = mid;
      }
      rgb = filterLabRgb(fy,y,a,b,low);
    }
    // Only round-off at the boundary; the search already mapped chroma.
    return rgb.map(channel => clamp(channel,0,1));
  }

  function filterEdgeFraction(light, limit, sourceLight) {
    const linear = light/limit;
    // In the reserved four points, spend more codes around the sampled
    // surface. Otherwise a nearly white part darkened beyond black loses
    // even tiny grooves to 8-bit rounding, although the curve has no plateau.
    const first = Math.max(0,sourceLight-8);
    const last = Math.min(100,limit,sourceLight+8);
    const width = last-first;
    if (width <= 0) return linear;
    const emphasis = .75*Math.min(1,width/12);
    return linear + emphasis*(clamp((light-first)/width,0,1)-linear);
  }

  function filterShiftLight(light, shift, sourceLight) {
    // Translate in L* units wherever the request fits. Compress only the
    // reserve at black and white, not the movement of the whole surface.
    const edge = 4, toe = edge-shift, shoulder = 100-edge-shift;
    if (light < toe) return edge*filterEdgeFraction(light,toe,sourceLight);
    if (light > shoulder) return 100-edge*filterEdgeFraction(100-light,100-shoulder,100-sourceLight);
    return light+shift;
  }

  function filterExposureTones(swatch, r, g, b, sourceLight, offset) {
    if (filterToneCache?.swatch === swatch && filterToneCache.sourceLight === sourceLight &&
        filterToneCache.offset === offset) return filterToneCache;
    const x = filterLabF((.4124564*r + .3575761*g + .1804375*b)/.95047);
    const y = filterLabF(.2126729*r + .7151522*g + .0721750*b);
    const z = filterLabF((.0193339*r + .1191920*g + .9503041*b)/1.08883);
    const a = 500*(x-y), bStar = 200*(y-z);
    const swatchLight = 116*y-16;
    const anchor = swatchLight-sourceLight;
    // Populate at 0.1 L* steps, not per pixel. Around the picked surface
    // the original lightness differences ride on top of the paint swatch.
    const tones = new Float64Array(1001*4);
    for (let i = 0; i <= 1000; i++) {
      const light = i/10, base = filterShiftLight(light,anchor,sourceLight);
      const next = filterShiftLight(light,anchor+offset,sourceLight);
      // Brightening cannot add chroma. For either direction, only reduce it
      // further when needed to stay in sRGB at the same L* and hue.
      const scale = offset > 0 && base < 100 ? 1-.08*(next-base)/(100-base) : 1;
      const rgb = filterLabShade(next,a,bStar,scale);
      tones.set([filterLabInv((light+16)/116),...rgb],i*4);
    }
    return filterToneCache = {swatch, sourceLight, offset, tones, bins:filterToneBins(tones)};
  }

  // Stage 3 (optional): mix selection/detail coverage in linear light, not
  // display RGB. Soft edges transition from the original to the chosen L*.
  // Stage 1 (the selection) lives in the normal transfer loop above this call.
  function filterComposite(src, k, { tones, bins }, weight, back = k) {
    const r = linearSrgb[src[k]], g = linearSrgb[src[k+1]], b = linearSrgb[src[k+2]];
    const y = .2126*r + .7152*g + .0722*b;
    const i = filterToneBracket(y,tones,bins);
    const t = Math.max(0, Math.min(1,(y-tones[i])/(tones[i+4]-tones[i])));
    const br = back===k ? r : linearSrgb[src[back]];
    const bg = back===k ? g : linearSrgb[src[back+1]];
    const bb = back===k ? b : linearSrgb[src[back+2]];
    return packRGB(
      Math.round(encodeSrgb(br+weight*(tones[i+1]+t*(tones[i+5]-tones[i+1])-br))),
      Math.round(encodeSrgb(bg+weight*(tones[i+2]+t*(tones[i+6]-tones[i+2])-bg))),
      Math.round(encodeSrgb(bb+weight*(tones[i+3]+t*(tones[i+7]-tones[i+3])-bb)))
    );
  }

  function mixPaintChannel(base, paint, opacity) {
    return Math.round(encodeSrgb(linearSrgb[base] + opacity * (linearSrgb[paint] - linearSrgb[base])));
  }

  function brushOverPaint(photo, formal, k, full, weight, priorSameWeight) {
    if (priorSameWeight >= weight) return packRGB(formal[k], formal[k+1], formal[k+2]);
    const fr = full >>> 16, fg = (full >>> 8) & 255, fb = full & 255;
    let base = formal, opacity = weight / 255;
    if (priorSameWeight) {
      const old = priorSameWeight / 255;
      // If the previous coat was directly on the photo, evaluate the larger
      // coverage once to avoid quantizing the previous RGB a second time.
      const direct = formal[k] === mixPaintChannel(photo[k], fr, old) &&
        formal[k+1] === mixPaintChannel(photo[k+1], fg, old) && formal[k+2] === mixPaintChannel(photo[k+2], fb, old);
      // Earlier projects recorded the same direct coat in display RGB.
      const legacyDirect = formal[k] === Math.round(photo[k] + old*(fr-photo[k])) &&
        formal[k+1] === Math.round(photo[k+1] + old*(fg-photo[k+1])) &&
        formal[k+2] === Math.round(photo[k+2] + old*(fb-photo[k+2]));
      if (direct || legacyDirect) base = photo;
      else opacity = (weight-priorSameWeight)/(255-priorSameWeight);
    }
    return packRGB(mixPaintChannel(base[k], fr, opacity),
      mixPaintChannel(base[k+1], fg, opacity), mixPaintChannel(base[k+2], fb, opacity));
  }

  function matchesOpaquePaint(data, offset, swatch) {
    const r = data[offset], g = data[offset+1], b = data[offset+2];
    const projected = sceneLightTint(r, g, b, swatch, 1);
    // The original exposure may be unknown in an older project. A fully
    // painted pixel still belongs to this swatch at its measured luminance.
    return Math.abs(r - (projected >>> 16)) <= 3 && Math.abs(g - (projected >>> 8 & 255)) <= 3 &&
      Math.abs(b - (projected & 255)) <= 3;
  }

  /* ---------------- Selective Color Transfer ----------------
   * 对蒙版内像素做选择性颜色迁移：
   * 换漆按照片光影重建目标漆的色调；滤镜把色卡色相和饱和度映射到原图亮度。
   * 滤镜可通过 filterExposure 调整感知明度。
   *
   * opts.out      : 可选输出 buffer（预览用，不修改原图）
   * opts.collect  : true 时收集 idx / old / new，供历史记录使用
   * opts.mode     : 'paint' 按色卡明暗，'color-filter'（低层接口默认）按原图亮度着色
   * opts.paintReferences : 各像素原图受光基准（线性亮度以 sRGB 中性灰码存储）
   * opts.paintReferenceY : 全范围受光基准的 sRGB 灰码（0–255）
   * opts.originalData    : 喷漆模式的原始 RGBA 数据，用于计算亮度、识别照片轮廓
   * opts.referenceSpace  : 'photo' 按原图两侧的前景和背景解释部分覆盖，与照片受光基准配套
   * opts.paintFinish     : 照片换漆使用暗部托底与轻度亮度降噪；读取无副作用的 surfaceWeights
   */
  function selectiveColorTransfer(imageData, W, H, selection, target, replacement, opts) {
    opts = opts || {};
    const src = imageData && imageData.data ? imageData.data : imageData;
    const weights = selection && selection.weights ? selection.weights : selection;
    const dest = opts.out || src;

    if (!src || !weights || !W || !H) {
      return { count: 0, idx: null, old: null, new: null, bounds: null };
    }

    const targetRgb = toRgb(target);
    const replaceRgb = toRgb(replacement);
    const paint = opts.mode === 'paint';
    const filter = !paint;
    const photo = paint && opts.referenceSpace === 'photo';
    const filterPhoto = filter && opts.referenceSpace === 'photo';
    const finish = photo && opts.paintFinish === true;
    const shape = finish && opts.paintShape === true;
    const paintSurface = finish && pixelReader(selection.surfaceWeights || weights);
    const matte = shape ? { back:-1 } : null;
    const lightSteps = finish && !shape && [-1, 1, -W, W];
    const edgeSamples = selection.edgeSamples;
    const faceReferences = paint && opts.paintReferences && opts.paintReferences.length === weights.length
      ? opts.paintReferences : null;
    const readWeight = pixelReader(weights);
    const readReference = faceReferences && pixelReader(faceReferences);
    const readEdge = edgeSamples && pixelReader(edgeSamples);
    const autoWeight = photo && selection.automaticWeights && pixelReader(selection.automaticWeights);
    const priorMaterial = photo && opts.materialWeights && pixelReader(opts.materialWeights);
    const coatColor = paint && packRGB(replaceRgb.r, replaceRgb.g, replaceRgb.b);
    const sampleY = paint && Number.isFinite(opts.paintReferenceY) ?
      decodeSrgb(clamp(opts.paintReferenceY, 0, 255)) : paintLuminance(targetRgb.r, targetRgb.g, targetRgb.b);
    const anchorTone = shape ? encodeSrgb(sampleY) : 0;
    const basis = opts.originalData && opts.originalData.length === src.length ? opts.originalData : src;
    // Photo edges read neighbouring pixels. Direct in-place callers may use
    // the destination itself as the original image.
    const aliasesOutput = basis === dest || basis.buffer && basis.buffer === dest.buffer;
    const original = (photo || filterPhoto) && aliasesOutput && !opts.rendered ? new Uint8ClampedArray(basis) : basis;
    // A recalled part replaces its paint on the photograph. The formal layer still
    // supplies unchanged pixels and the exact undo colours, including other parts.
    const replacePart = photo && opts.replacePhotoPaint;
    const underlay = replacePart ? original : src;
    const probe = shape && !opts.rendered && probePaintSurface(original, W, H, paintSurface, opts.regionMask);
    const shapeSupport = shape && (p => !opts.regionMask || opts.regionMask[p] ? paintSurface(p) : 0);
    const paintY = paintLuminance(replaceRgb.r, replaceRgb.g, replaceRgb.b);
    const sourcePeak = Math.max(targetRgb.r, targetRgb.g, targetRgb.b);
    const sourceChroma = sourcePeak - Math.min(targetRgb.r, targetRgb.g, targetRgb.b);
    const sourceSwatchY = finish ? paintLuminance(targetRgb.r, targetRgb.g, targetRgb.b) : 0;
    const darkCoatStrength = finish && sourceChroma <= 24 && sourcePeak < 76
      ? clamp((76 - sourcePeak) / 24, 0, 1) *
        clamp((paintY / Math.max(sourceSwatchY, linearSrgb[16]) - 2.5) / 3.5, 0, 1) : 0;
    const swatchTone = darkCoatStrength ? encodeSrgb(paintY) : 0;
    const paintR = linearSrgb[replaceRgb.r], paintG = linearSrgb[replaceRgb.g], paintB = linearSrgb[replaceRgb.b];
    const chromaRoom = Math.max(paintR, paintG, paintB) - paintY;
    const filterExposure = Number.isFinite(opts.filterExposure) ? clamp(opts.filterExposure,-60,60) : 0;
    const filterTones = filter && !opts.rendered && filterExposureTones(
      packRGB(replaceRgb.r, replaceRgb.g, replaceRgb.b),paintR,paintG,paintB,
      116*filterLabF(paintLuminance(targetRgb.r, targetRgb.g, targetRgb.b))-16,filterExposure);
    const filterDetail = filter && (Number.isFinite(opts.filterDetailWeight) ? clamp(opts.filterDetailWeight,0,1) : 1);
    const filterSupport = filterTones && filterDetail === 1 && filterPhoto &&
      pixelReader(selection.surfaceWeights || weights);
    const filterMatte = filterSupport && { back:-1 };

    const collect = !!opts.collect;
    const groups = opts.affectedFaces, faces = opts.faceIds;
    let lastFace = -1;
    const cap = collect ? Math.min(W * H, (selection && selection.count) || W * H) : 0;
    const record = opts.historyDraft;
    let idx = record?.idx || (collect ? new Uint32Array(cap) : null);
    let oldArr = record?.old || (collect ? new Uint32Array(cap) : null);
    let newArr = record?.new || (collect ? new Uint32Array(cap) : null);

    let count = 0;
    let minX = W, minY = H, maxX = -1, maxY = -1;

    // Each span uses original pixel indices, including contour samples and undo records.
    const patch = opts.patchBounds;
    const area = patch || opts.bounds;
    const firstRow = area ? area.y0 : 0;
    const lastRow = area ? area.y1 : 0;
    for (let row = firstRow; row <= lastRow; row++) {
      const start = area ? row * W + area.x0 : 0;
      const end = area ? row * W + area.x1 + 1 : weights.length;
      const outputOffset = patch ? ((row - firstRow) * (end - start) - start) * 4 : 0;
      if (patch) dest.set(src.subarray(start * 4, end * 4), start * 4 + outputOffset);
      for (let p = start, k = start * 4; p < end; p++, k += 4) {
        const wi = readWeight(p);
        if (!wi || (filter && (original[k+3] < 8 || opts.regionMask && !opts.regionMask[p] || (!opts.rendered && filterDetail === 0)))) continue;
        const w = wi / 255;
        const transferW = w;
        const a = src[k + 3];
        if (!filter && a < 8) continue;
        if (groups && faces) {
          const face = faces.get ? faces.get(p) : faces[p];
          if (face !== lastFace) { groups.add(face); lastFace = face; }
        }

        const oldPacked = packRGB(src[k], src[k + 1], src[k + 2]);
        let nr, ng, nb;
        if (opts.rendered) {
          nr = opts.rendered[k]; ng = opts.rendered[k + 1]; nb = opts.rendered[k + 2];
        } else if (filter) {
          // A stronger dark coat must not leave the original bright pigment
          // in a verified photo edge. Reuse its existing coverage and the two
          // measured flanks; an ordinary fractional brush keeps its underlay.
          let front = filterMatte && wi < 255
            ? 4*filterContourForeground(original,W,H,p,wi,opts.regionMask,filterSupport,filterMatte) : k;
          if (filterMatte && front===k && wi<255 && readEdge) {
            front=4*reflectedPhotoMatte(original,W,H,p,wi,opts.regionMask,filterSupport,readEdge(p),filterMatte);
          }
          const pixel = filterComposite(original,front,filterTones,transferW*filterDetail,
            front === k ? k : filterMatte.back);
          nr = pixel >>> 16; ng = (pixel >>> 8) & 255; nb = pixel & 255;
        } else {
          const r = original[k], g = original[k + 1], b = original[k + 2];
          const edge = !photo && readEdge && readEdge(p);
          const mixed = edge && edge >>> 24 === wi;
          const automatic = autoWeight ? autoWeight(p) : wi;
          const repaired = automatic !== wi;
          const needsEdge = photo && (repaired || wi < 255);
          const coat = needsEdge && !replacePart && opts.paintCoats?.[p] || 0;
          const priorWeight = coat >>> 24;
          // A real photographic edge can remain fractional under a full brush.
          // Look for independent coverage in an automatic mask or a confirmed
          // earlier coat. A coincidental fit at the new brush opacity alone
          // cannot reintroduce the camera background through existing paint.
          const paintedUnderlay = needsEdge && !replacePart && oldPacked !== packRGB(r,g,b);
          const autoMatte = repaired && automatic > 0 && automatic < 255;
          const priorMatte = repaired && paintedUnderlay && priorWeight > 0 && priorWeight < 255;
          const matteWeight = autoMatte ? automatic : priorMatte ? priorWeight : wi;
          const contourSupport = repaired && (autoMatte ? autoWeight : priorMatte ? priorMaterial : null);
          const edgeSupport = contourSupport || (shape && !repaired ? shapeSupport : null);
          let front = photo && matteWeight < 255 && (!repaired || contourSupport)
            ? 4*photoEdgeForeground(original, W, H, p, matteWeight, opts.regionMask, edgeSupport, matte) : k;
          if (shape && !repaired && front===k && wi<255 && readEdge) {
            front=4*reflectedPhotoMatte(original,W,H,p,wi,opts.regionMask,edgeSupport,readEdge(p),matte);
          }
          const pr = mixed ? (edge >>> 16) & 255 : photo ? original[front] : r;
          const pg = mixed ? (edge >>> 8) & 255 : photo ? original[front+1] : g;
          const pb = mixed ? edge & 255 : photo ? original[front+2] : b;
          let edgeGlint = 0, cleanEdge = null;
          const storedReference = readReference && readReference(p);
          const referenceY = readReference && (storedReference || !finish) ? decodeSrgb(storedReference / 256) : sampleY;
          const observedY = paintLuminance(pr, pg, pb);
          const rimY = photo && !shape && readReference && front === k && wi === 255
            ? shadowRimReference(original, W, H, p, readWeight, readReference, referenceY, observedY) : referenceY;
          const quietY = finish && !shape && wi === 255 && front === k && rimY === referenceY
            ? smoothPaintLuminance(original, W, H, p, k, observedY, paintSurface, lightSteps, opts.regionMask) : observedY;
          let surface = probe && probe(front / 4, observedY);
          if (probe && wi < 255 && readWeight(p) === paintSurface(p)) {
            edgeGlint = front === k ? surface.spot : probe(p, paintLuminance(r,g,b)).spot;
            if (edgeGlint && !repaired) {
              cleanEdge = cleanPaintGlint(original,W,H,p,wi,shapeSupport,probe);
              if (cleanEdge) surface = cleanEdge.surface;
            }
          }
          // Do not borrow a local face reference through a recess. Bound
          // automatic references around the selected diffuse swatch; an
          // explicit reference is still honored by the editor.
          const limitedReference = sampleY > 0 && !opts.fixedPaintLight ?
            decodeSrgb(anchorTone + .25*clamp(encodeSrgb(referenceY)-anchorTone,-14,14)) : referenceY;
          const shapeReference = Math.max(limitedReference,linearSrgb[1]);
          // The surface probe has already separated diffuse shading, glare and recesses.
          // Preserve its measured light ratio, with the existing noise toe and highlight shoulder.
          const mappedY = surface ? paintLinearTone(surface.y, shapeReference, paintY, false) :
            finish ? finishPaintTone(quietY, rimY, paintY, photo) : paintLinearTone(observedY, rimY, paintY, photo);
          const basePaintY = rimY > referenceY ? Math.min(mappedY, observedY) : mappedY;
          // A pale highlight or separately appended light panel should
          // not inherit the leveling of the sampled black material.
          const localBalance = darkCoatStrength && !surface?.crease && darkCoatStrength *
            clamp((linearSrgb[122] - observedY) / (linearSrgb[122] - linearSrgb[90]), 0, 1);
          const paintedY = localBalance ? balanceDarkCoat(basePaintY, swatchTone, localBalance) : basePaintY;
          // Keep the swatch tint until a channel runs out of headroom, then
          // move towards neutral at the same luminance rather than clip channels.
          const scale = paintY ? Math.min(paintedY / paintY, chromaRoom > 0 ? (1 - paintedY) / chromaRoom : Infinity) : 0;
          const full = packRGB(
            Math.round(encodeSrgb(paintedY + (paintR - paintY) * scale)),
            Math.round(encodeSrgb(paintedY + (paintG - paintY) * scale)),
            Math.round(encodeSrgb(paintedY + (paintB - paintY) * scale))
          );
          if (photo && wi < 255 && (priorWeight === 255 || (front === k && !cleanEdge))) {
            // Without an optical matte, partial coverage is opacity over the
            // current layer, whether it came from a click or a brush.
            const sameWeight = opts.materialWeights?.[p] && (coat & 0xffffff) === coatColor ? priorWeight : 0;
            const pixel = brushOverPaint(original, underlay, k, full, wi, sameWeight);
            nr = pixel >>> 16; ng = (pixel >>> 8) & 255; nb = pixel & 255;
          } else {
            const amount = front !== k && repaired ? matteWeight / 255 : transferW;
            if (cleanEdge || matte && front !== k) {
              // Reuse the original contour evidence and its actual backdrop.
              // Compositing over the mixed photo pixel would apply coverage twice.
              const back = cleanEdge ? cleanEdge.back : matte.back;
              const alpha = cleanEdge ? cleanEdge.amount : amount;
              nr = mixPaintChannel(original[back], full >>> 16, alpha);
              ng = mixPaintChannel(original[back+1], full >>> 8 & 255, alpha);
              nb = mixPaintChannel(original[back+2], full & 255, alpha);
            } else {
              const glint = edgeGlint * (front === k ? 1-amount : 1);
              nr = clamp(Math.round(r - glint + (((full >>> 16) & 255) - pr) * amount), 0, 255);
              ng = clamp(Math.round(g - glint + (((full >>> 8) & 255) - pg) * amount), 0, 255);
              nb = clamp(Math.round(b - glint + ((full & 255) - pb) * amount), 0, 255);
            }
            if (front !== k && repaired && wi < 255 && (autoMatte ? wi < automatic : priorMatte)) {
              // The optical matte above is complete; only brush opacity remains.
              nr = mixPaintChannel(underlay[k], nr, w);
              ng = mixPaintChannel(underlay[k+1], ng, w);
              nb = mixPaintChannel(underlay[k+2], nb, w);
            }
          }
        }
        const packed = packRGB(nr, ng, nb);

        if (packed === oldPacked) continue;

        if (!record) {
          const outputIndex = k + outputOffset;
          dest[outputIndex] = nr;
          dest[outputIndex + 1] = ng;
          dest[outputIndex + 2] = nb;
          dest[outputIndex + 3] = a;
        }

        const x = p % W;
        const y = (p / W) | 0;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;

        if (collect) {
          const i = record ? record.count + count : count;
          idx[i] = p;
          oldArr[i] = oldPacked;
          newArr[i] = packed;
        }
        count++;
      }
    }

    if (collect && !record && count < cap) {
      idx = idx.slice(0, count);
      oldArr = oldArr.slice(0, count);
      newArr = newArr.slice(0, count);
    }

    return {
      count: count,
      idx: idx,
      old: oldArr,
      new: newArr,
      bounds: maxX >= 0 ? { x0: minX, y0: minY, x1: maxX, y1: maxY } : null
    };
  }

  global.ColorRangeRecolor = {
    VERSION: VERSION,
    buildColorRangeMask: buildColorRangeMask,
    buildConnectedSelectionAsync: buildConnectedSelectionAsync,
    buildPhotoBackgroundAsync, photoBackgroundClass,
    packRangeMaps, hydrateRangeMaps, peekRangeMap, rangeMapBytes,
    buildPaintReferencesAsync: buildPaintReferencesAsync,
    refineSelectionEdges: refineSelectionEdges,
    findContourEdge,
    buildSelectionOutline: buildSelectionOutline,
    measureSelection: measureSelection,
    measureSelectionAsync: measureSelectionAsync,
    excludeComponent: excludeComponent,
    selectiveColorTransfer: selectiveColorTransfer,
    paintToneHalo: paintToneHalo,
    matchesOpaquePaint, unpaintedPhotoHighlight,
    rgbToHsl: rgbToHsl,
    hslToRgb: hslToRgb,
    toRgb: toRgb,
    packRGB: packRGB
  };
})(typeof window !== 'undefined' ? window : globalThis);
