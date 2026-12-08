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

  const clamp = function (v, a, b) { return v < a ? a : (v > b ? b : v); };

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
    if (opts.seeds) {
      const job = connectedSelection(imageData, W, H, opts);
      let step = job.next();
      while (!step.done) step = job.next();
      return step.value;
    }
    const src = imageData && imageData.data ? imageData.data : imageData;
    const target = toRgb(opts.target);
    const tolerance = clamp(opts.tolerance == null ? 40 : +opts.tolerance, 0, 100);
    const coverage = clamp(opts.coverage == null ? 70 : +opts.coverage, 0, 100);
    const t = tolerance / 100;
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
    const hueTol = 0.018 + 0.18 * t;     // 色相阈值（单位：圈）
    const satTol = 0.03 + 0.56 * t;      // 饱和度阈值（变鲜艳方向更严格）
    const desatTol = satTol * 2.2;       // 高光会让颜色变淡，允许更大的降饱和
    // 覆盖力度通过“局部生长 + 小洞填补”实现，而不是全局放大颜色阈值，
    // 否则背景里的孤立噪点也会被一起收进线框。
    const lightTol = 0.06 + 0.70 * t;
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

  // Bounded, source-only recovery. core is never changed and never replaced by a grown ring.
  function* recoverEdges(src, W, H, core, opts, corePixels) {
    const depth = clamp(Math.round(+opts.edgeExpand || 0), 0, 2);
    const weights = new Uint8Array(core), added = [];
    if (!depth) return { weights: weights, added: added };
    const sample = toRgb(opts.target);
    let sh = rgbToHsl(sample.r, sample.g, sample.b);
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
    function allowed(p) {
      return p >= 0 && src[p * 4 + 3] >= alphaMin && (!region || region[p]) &&
        (!opts.exclusionMask || !opts.exclusionMask[p]) && (!opts.allowRepair || opts.allowRepair(p));
    }
    const dirs = [[1,0],[-1,0],[0,1],[0,-1]];
    const pixels = corePixels || [];
    const anchorHsl = opts.ownerTargets && opts.ownerTargets.map(ref => rgbToHsl(ref.r, ref.g, ref.b));
    if (!corePixels) for (let p=0;p<core.length;p++) { if (++work % 1024 === 0) yield; if(core[p])pixels.push(p); }
    // Each ray is anchored two pixels deep in the original trusted core. No repeated dilation.
    for (const p of pixels) {
      if (++work % 256 === 0) yield;
      if (anchorHsl) sh = anchorHsl[opts.owners[p]];
      const x=p%W,y=(p/W)|0,a=rgb(p);
      for (const [dx,dy] of dirs) {
        const first=at(x+dx,y+dy),inner=at(x-dx,y-dy);
        if (!allowed(first) || core[first] || inner<0 || !core[inner]) continue;
        const inside=rgb(inner);
        if (!samePaint(inside,a,false)) continue;
        const strip=[];
        // A wide bevel continues beyond two pixels: reject rather than consume its first two rows.
        for(let d=1;d<=3;d++) {
          const q=at(x+dx*d,y+dy*d);
          // Read both sides even outside the ROI: clipping must not disguise a bevel or seam.
          if(q<0||src[q*4+3]<alphaMin||core[q]||!samePaint(a,rgb(q),false))break;
          strip.push(q);
        }
        if(strip.length===3)continue;
        let width=strip.length, mixedOnly=0;
        if (!width) {
          const background=at(x+dx*2,y+dy*2), beyond=at(x+dx*3,y+dy*3);
          if (background>=0 && beyond>=0 && src[background*4+3]>=alphaMin && src[beyond*4+3]>=alphaMin &&
              !core[background] && !core[beyond] && Math.hypot(...rgb(background).map((v,i)=>v-rgb(beyond)[i]))<0.035) {
            mixedOnly=mixture(a,rgb(first),rgb(background));
            if(mixedOnly){strip.push(first);width=1;}
          }
        }
        if (width===2) {
          const firstChange=Y(rgb(strip[0]))-Y(a), secondChange=Y(rgb(strip[1]))-Y(rgb(strip[0]));
          if(firstChange*secondChange<0 && Math.abs(firstChange)>0.025 && Math.abs(secondChange)>0.025)continue;
        }
        const outer=at(x+dx*(width+1),y+dy*(width+1));
        if(!width || (outer>=0 && core[outer])) continue;
        const hasOutside=outer>=0 && src[outer*4+3]>=alphaMin;
        const outside=hasOutside?rgb(outer):a,last=rgb(strip[width-1]);
        // There must be a visible outer boundary, not an arbitrary truncation in a smooth gradient.
        const jump=hasOutside?Math.hypot(...outside.map((v,i)=>v-last[i])):1;
        const innerJump=Math.hypot(...a.map((v,i)=>v-inside[i]));
        if(jump < Math.max(0.075,innerJump*2.0))continue;
        for(let ring=1;ring<=Math.min(depth,width);ring++) {
          const q=strip[ring-1];
          if(!allowed(q))break;
          if(opts.boundary && opts.boundary(ring===1?p:strip[ring-2],q))break;
          const c=rgb(q);
          if(ring===2 && (!weights[strip[0]] || !samePaint(a,c,true))) break;
          // Tangential support prevents isolated decal/noise pickup; ring two requires both sides.
          let support=0;
          for(const sign of [-1,1]) {
            const n=at(x+dx*ring-dy*sign,y+dy*ring+dx*sign);
            const anchor=at(x-dy*sign,y+dx*sign);
            if(allowed(n)&&anchor>=0&&core[anchor]&&(samePaint(rgb(anchor),rgb(n),ring===2)||(mixedOnly&&mixture(rgb(anchor),rgb(n),outside))))support++;
          }
          if(support<(ring===2?2:1))continue;
          if(opts.owners) {
            let conflict=false;
            const owner = opts.ownerRoot ? opts.ownerRoot(opts.owners[p]) : opts.owners[p];
            for (const [nx, ny] of dirs) {
              const n = at(q % W + nx, ((q / W) | 0) + ny);
              if (n >= 0 && core[n] && (opts.ownerRoot ? opts.ownerRoot(opts.owners[n]) : opts.owners[n]) !== owner) conflict = true;
            }
            if(conflict)continue;
          }
          let weight=mixedOnly?Math.round(mixedOnly*255):255;
          // Only soften a demonstrated mixture, not every confirmed paint edge.
          const v=a.map((n,i)=>n-outside[i]),den=v.reduce((sum,n)=>sum+n*n,0);
          const mix=den>0.0001?c.reduce((sum,n,i)=>sum+(n-outside[i])*v[i],0)/den:1;
          const residual=Math.hypot(...c.map((n,i)=>n-(outside[i]+mix*v[i])));
          const relativeChroma=(chroma(c)/Math.max(Y(c),0.04))/(chroma(a)/Math.max(Y(a),0.04));
          if(hasOutside && chroma(a)>0.10 && mix>0.25 && mix<0.92 && residual<0.025 && relativeChroma<0.78 && !samePaint(a,outside,false))weight=Math.round(mix*255);
          if(!weights[q])added.push(q,p);
          weights[q]=Math.max(weights[q],weight);
        }
      }
    }
    return { weights: weights, added: added };
  }

  function refineSelectionEdges(imageData,W,H,core,opts) {
    const src=imageData&&imageData.data?imageData.data:imageData;
    const job=recoverEdges(src,W,H,core,opts||{});let step=job.next();while(!step.done)step=job.next();return step.value;
  }

  // Check source color against the selected pixels bracketing this point in
  // both directions. A single incompatible pixel vetoes the whole cavity.
  function matchesHoleSurface(src, weights, p, W) {
    for (let axis = 0; axis < 2; axis++) {
      const stride = axis === 0 ? 1 : W;
      let before = 1, after = 1;
      while (!weights[p - before * stride]) before++;
      while (!weights[p + after * stride]) after++;
      const start = (p - before * stride) * 4, end = (p + after * stride) * 4;
      const t = before / (before + after), k = p * 4;
      const dr = src[k] - (src[start] + (src[end] - src[start]) * t);
      const dg = src[k + 1] - (src[start + 1] + (src[end + 1] - src[start + 1]) * t);
      const db = src[k + 2] - (src[start + 2] + (src[end + 2] - src[start + 2]) * t);
      if (Math.abs(luminance(dr, dg, db)) > 18 ||
          Math.max(Math.abs(dr - dg), Math.abs(db - dg)) > 11 ||
          Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db)) > 24) return false;
    }
    return true;
  }

  function* findEnclosedHoles(src, W, H, core, queue, count, owners, root, allowed, boundary) {
    const seen = new Uint8Array(core.length);
    const holes = [];
    const adjacent = new Int32Array(4);
    const maxArea = 16, maxSpan = 5;
    let work = 0;
    for (let i = 0; i < count; i++) {
      if (++work % 1024 === 0) yield;
      const p = queue[i], x = p % W, y = (p / W) | 0;
      adjacent[0] = x ? p - 1 : -1;
      adjacent[1] = x + 1 < W ? p + 1 : -1;
      adjacent[2] = y ? p - W : -1;
      adjacent[3] = y + 1 < H ? p + W : -1;
      for (const start of adjacent) {
        if (start < 0 || core[start] || seen[start] || !allowed(start)) continue;
        const owner = root(owners[p]);
        const cavity = [start];
        seen[start] = 1;
        let enclosed = true;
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
            if (!allowed(n) || (core[n] && root(owners[n]) !== owner)) {
              enclosed = false;
              break;
            }
            if (core[n]) {
              if (boundary && (!dx || !dy) && boundary(q,n)) { enclosed=false; break; }
              continue;
            }
            if (seen[n]) {
              // Reaching an earlier, abandoned flood cannot close a cavity.
              if (cavity.includes(n)) continue;
              enclosed = false;
              break;
            }
            seen[n] = 1;
            cavity.push(n);
            if (cavity.length > maxArea) {
              enclosed = false;
              break;
            }
          }
        }
        if (!enclosed || ((right === left || bottom === top) && cavity.length > 3)) continue;
        if (cavity.every(q => matchesHoleSurface(src, core, q, W))) {
          for (const q of cavity) holes.push(q, owner);
        }
      }
    }
    return holes;
  }

  // Learn a backdrop only when the great majority of the perimeter agrees.
  // Reachability on a coarse grid rules out isolated shadows of the same tone.
  function* learnBorderField(src, W, H, alphaMin) {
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
    const tiles = new Uint8Array(columns * rows);
    const queue = new Uint32Array(tiles.length);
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
    if (tail < tiles.length * .25) return null;
    return {
      distinct: (y, rg, bg) => !inBand(y, rg, bg, 8),
      contains: (p, y, rg, bg) => inBand(y, rg, bg) &&
        tiles[Math.floor((p / W | 0) / tile) * columns + Math.floor((p % W) / tile)] === 2
    };
  }

  // Auxiliary evidence only: neither sampling nor paint/texture reads these values.
  // Cache on demand, so a small pick does not require denoising the entire image.
  function selectionEvidence(src,W,H,allowed,edgeLimit,edgeChromaLimit) {
    let smooth = null;
    const edges = new Uint8Array(W*H);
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
      if(!smooth)smooth=new Float32Array(W*H);
      const choose=value=>Math.abs(value-referenceY)+4<Math.abs(Y(p)-referenceY)?value:Y(p);
      if(smooth[p])return choose(smooth[p]-1);
      const raw=Y(p),x=p%W,y=(p/W)|0;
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
      smooth[p]=value+1;return choose(value);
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
          if (step * jump > 0 && Math.abs(step) >= 3 && Math.abs(step) > Math.max(leftNoise, rightNoise) * 1.35 + .5) {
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

    function boundary(a,b) {
      const p=Math.min(a,b),q=Math.max(a,b),vertical=q-p===W;
      if(q-p!==1&&!vertical)return false;
      const done=vertical?2:1,blocked=vertical?8:4;
      if(edges[p]&done)return !!(edges[p]&blocked);
      edges[p]|=done;
      const yp = Y(p), yq = Y(q);
      const jump=yq-yp,cr=RG(q)-RG(p),cb=BG(q)-BG(p);
      const limit=Math.max(10,edgeLimit*.50),cLimit=Math.max(7,edgeChromaLimit*.70);
      const dx=vertical?0:1,dy=vertical?1:0,x=p%W,y=(p/W)|0,flat=Math.max(3,edgeLimit*.16);
      if (Math.max(yp, yq) <= 64 && neutral(p) && neutral(q) && darkBoundary(x, y, dx, dy, jump)) {
        edges[p] |= blocked;
        return true;
      }
      // A softened rim or fold may span several pixels. Compare its local
      // gradient with the flanks; a smooth ramp has no concentrated peak.
      if (Math.abs(jump) >= 4 && Math.abs(jump) <= edgeLimit) {
        let votes = 0;
        const contourLimit = Math.max(9, Math.min(14, edgeLimit * .30));
        for (let side = -1; side <= 1; side++) {
          const px = x - dy * side, py = y + dx * side;
          const ids = [];
          for (let step = -3; step <= 4; step++) ids.push(at(px + dx * step, py + dy * step));
          if (ids.some(i => i < 0 || src[i * 4 + 3] < 8)) continue;
          const ys = ids.map(Y), center = ys[4] - ys[3];
          const across = (ys[4] + ys[5] - ys[2] - ys[3]) / 2;
          const flank = Math.max(Math.abs(ys[2] - ys[0]), Math.abs(ys[7] - ys[5]));
          if (center * jump > 0 && Math.abs(center) >= 4 && across * jump > 0 &&
              Math.abs(across) >= contourLimit && Math.abs(across) > flank * 1.25 + 2) votes++;
        }
        if (votes >= 2) { edges[p] |= blocked; return true; }
      }
      if(Math.abs(jump)<limit*.65&&Math.max(Math.abs(cr),Math.abs(cb))<cLimit)return false;
      // Share the thin-line veto with hole and edge repair. Otherwise a short
      // seam rejected by denoising could be accepted later as an enclosed hole.
      if(Math.abs(jump)>edgeLimit&&Math.abs(jump)<=edgeLimit+18&&
         (diagonalLine(x,y,Y(p),Y(q))||diagonalLine(q%W,(q/W)|0,Y(q),Y(p)))) {
        edges[p]|=blocked;return true;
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
      if(support>=2&&(troughSupport!==support||troughSupport>=3))edges[p]|=blocked;
      return !!(edges[p]&blocked);
    }
    return {tone,boundary};
  }

  function* connectedSelection(imageData, W, H, opts) {
    const src = imageData && imageData.data ? imageData.data : imageData;
    const target = toRgb(opts.target);
    const tolerance = clamp(opts.tolerance == null ? 40 : +opts.tolerance, 0, 100);
    const coverage = clamp(opts.coverage == null ? 70 : +opts.coverage, 0, 100);
    const region = opts.regionMask;
    const exclusion = opts.exclusionMask;
    const labels = opts.labels;
    const backgroundMask = opts.backgroundMask;
    const alphaMin = Math.max(8, opts.alphaMin == null ? 8 : opts.alphaMin);
    const diagnostics = { count: 0, bbox: null, componentCount: 0, regionIds: [], backgroundOverlap: 0,
      selectionOverlap: 0, lowSaturationRatio: 0 };
    const result = { weights: null, count: 0, outline: null, diagnostics: diagnostics,
      tolerance: tolerance, target: target };
    if (!src || !W || !H || (opts.restrict && !region)) {
      result.reason = !src || !W || !H ? 'no-image' : 'no-region';
      return result;
    }

    const t = tolerance / 100, c = coverage / 100;
    const sampleY = luminance(target.r, target.g, target.b);
    // Tolerance sets both limits. Coverage widens the usable tonal range inside the edge barrier.
    const tonalLimit = 8 + 99 * t + 14 * c;
    const chromaLimit = 5 + 75 * t;
    const edgeLimit = 7 + 58 * t;
    const edgeChromaLimit = 5 + 32 * t;
    const N = W * H;
    let weights = result.weights = new Uint8Array(N);
    const owners = new Uint32Array(N);
    const queue = new Uint32Array(N);
    const parents = [0];
    const ownerTargets = [target];
    const regions = new Set();
    const hsl = { h: 0, s: 0, l: 0 };
    const neighbors = new Int32Array(4);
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

    function allowed(p) {
      return unprotected(p) && (!opts.restrict || region[p]);
    }

    // Structural contours are not relaxed by an unusually wide color slider.
    const trustedT = Math.min(t, .4), trustedC = Math.min(c, .7);
    const trustedLimits = {
      tonal: 8 + 99 * trustedT + 14 * trustedC, chroma: 5 + 75 * trustedT,
      edge: 7 + 58 * trustedT, edgeChroma: 5 + 32 * trustedT
    };
    const requestedLimits = { tonal: tonalLimit, chroma: chromaLimit, edge: edgeLimit, edgeChroma: edgeChromaLimit };
    const widerThanTrusted = t > trustedT || c > trustedC;
    const evidence = opts.structureAware !== false && t >= .1
      ? selectionEvidence(src, W, H, allowed, trustedLimits.edge, trustedLimits.edgeChroma) : null;
    const autoScope = opts.structureAware !== false && !opts.restrict && !opts.coreWeights;
    const field = evidence && !opts.restrict ? yield* learnBorderField(src, W, H, alphaMin) : null;
    function isFieldPixel(p) {
      const k = p * 4;
      return field && field.contains(p, luminance(src[k], src[k + 1], src[k + 2]),
        src[k] - src[k + 1], src[k + 2] - src[k + 1]);
    }
    let rejected = null;
    function repairAllowed(p, scope) { return allowed(p) && (scope[p] || !(isFieldPixel(p) || rejected && rejected[p])); }

    function measurePixel(p) {
      const x = p % W, y = (p / W) | 0, k = p * 4;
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
      weights[p] = 255;
      owners[p] = owner;
      queue[tail++] = p;
    }

    const seedGroups = new Map();
    for (const seed of opts.seeds || []) {
      if (++work % 4096 === 0) yield;
      if (!seed || !Number.isInteger(seed.x) || !Number.isInteger(seed.y) ||
          seed.x < 0 || seed.x >= W || seed.y < 0 || seed.y >= H) continue;
      const ref = seed.target == null ? target : toRgb(seed.target);
      const packed = packRGB(ref.r, ref.g, ref.b);
      if (!seedGroups.has(packed)) seedGroups.set(packed, []);
      seedGroups.get(packed).push(seed.y * W + seed.x);
    }

    const visited = new Uint32Array(N);
    const frontier = new Uint32Array(N);
    const separateScopes = Array.from(seedGroups.values()).reduce((n, starts) => n + starts.length, 0) > 1;
    const scopeMask = separateScopes ? new Uint8Array(N) : null;
    const scopeCoreUnion = separateScopes ? new Uint8Array(N) : null;
    let scopeHolesUnion = null;
    let clearance, shapeQueue;
    let stamp = 0;
    function setNeighbors(p) {
      const x = p % W;
      neighbors[0] = x > 0 ? p - 1 : -1;
      neighbors[1] = x + 1 < W ? p + 1 : -1;
      neighbors[2] = p >= W ? p - W : -1;
      neighbors[3] = p + W < N ? p + W : -1;
    }
    function reject(p) {
      if (!rejected) rejected = new Uint8Array(N);
      rejected[p] = 1;
    }

    // Test whether weak thin bridges lead to a disproportionately large lobe.
    // Image edges count as a crop, so a part that meets them is not eroded there.
    function* trimNarrowBridge(start, written) {
      const radius = Math.max(1, Math.min(4, Math.round(Math.min(W, H) / 650)));
      if (written < radius * radius * 32) return written;
      if (!clearance) { clearance = new Uint8Array(N); shapeQueue = new Uint32Array(N); }
      let size = 0;
      for (let i = 0; i < written; i++) {
        if (++work % 4096 === 0) yield;
        const p = frontier[i];
        setNeighbors(p);
        const outer = neighbors.some(q => q >= 0 && visited[q] !== stamp);
        clearance[p] = outer ? 1 : 0;
        if (outer) shapeQueue[size++] = p;
      }
      for (let i = 0; i < size; i++) {
        if (++work % 4096 === 0) yield;
        const p = shapeQueue[i];
        if (clearance[p] >= radius) break;
        setNeighbors(p);
        for (const q of neighbors) if (q >= 0 && visited[q] === stamp && !clearance[q]) {
          clearance[q] = clearance[p] + 1;
          shapeQueue[size++] = q;
        }
      }
      let anchor = start;
      if (clearance[start]) {
        // Frontier order is seed-geodesic order. Only borrow a nearby core if
        // the sample sits on its rim; thin isolated pieces keep their mask.
        const sx = start % W, sy = start / W | 0;
        let best = radius * 3 + 1;
        for (let i = 0; i < written; i++) {
          if (++work % 4096 === 0) yield;
          const p = frontier[i];
          const distance = Math.abs(p % W - sx) + Math.abs((p / W | 0) - sy);
          if (!clearance[p] && distance < best) { best = distance; anchor = p; }
        }
        if (clearance[anchor]) return written;
      }
      const totalCore = written - size;
      size = 1;
      shapeQueue[0] = anchor;
      clearance[anchor] = 255;
      for (let i = 0; i < size; i++) {
        if (++work % 4096 === 0) yield;
        const p = shapeQueue[i];
        setNeighbors(p);
        for (const q of neighbors) if (q >= 0 && visited[q] === stamp && !clearance[q]) {
          clearance[q] = 255;
          shapeQueue[size++] = q;
        }
      }
      if (totalCore - size <= Math.max(size * .55, radius * radius * 16)) return written;
      let head = 0;
      for (let layer = 0; layer < radius; layer++) {
        const limit = size;
        for (; head < limit; head++) {
          if (++work % 4096 === 0) yield;
          const p = shapeQueue[head];
          setNeighbors(p);
          for (const q of neighbors) if (q >= 0 && visited[q] === stamp && clearance[q] !== 255) {
            clearance[q] = 255;
            shapeQueue[size++] = q;
          }
        }
      }
      // The narrowed candidate must contain the user's actual clicked pixel.
      if (clearance[start] !== 255) return written;
      let kept = 0;
      for (let i = 0; i < written; i++) {
        if (++work % 4096 === 0) yield;
        const p = frontier[i];
        if (clearance[p] === 255) frontier[kept++] = p;
        else reject(p);
      }
      result.limited = true;
      return kept;
    }

    function* broadPerimeter(written) {
      if (written < N * .42) return false;
      const hits = [0, 0, 0, 0];
      for (let i = 0; i < written; i++) {
        if (++work % 4096 === 0) yield;
        const p = frontier[i], x = p % W;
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

    // Distinct samples can enter the same component by different tonal paths.
    // Sorting makes the outline and edge anchors stable when pick order changes.
    for (const [packed, starts] of Array.from(seedGroups).sort((a, b) => a[0] - b[0])) {
      starts.sort((a, b) => a - b);
      const ref = toRgb(packed), refY = luminance(ref.r, ref.g, ref.b);
      const refRG = ref.r - ref.g, refBG = ref.b - ref.g;
      const refSum = ref.r + ref.g + ref.b;
      const refChroma = Math.max(ref.r, ref.g, ref.b) - Math.min(ref.r, ref.g, ref.b);
      const protectField = field && field.distinct(refY, refRG, refBG);
      const useRelativeChroma = evidence && refY <= 96 && hasChromaSignal(refSum, refRG, refBG);
      const relativeRG = useRelativeChroma ? refRG / refSum : 0;
      const relativeBG = useRelativeChroma ? refBG / refSum : 0;
      // A few RGB levels of quantization matter more on a dark sample. Allow
      // a bounded ratio error only while both pixels still carry chroma.
      const relativeBand = (.04 + .075 * trustedT + .03 * clamp((144 - refSum) / 56, 0, 1)) * chromaConfidence(refSum);
      const neighborBand = .04 + .10 * trustedT;
      function eligible(p, y, rg, bg, relative, confidence, limits) {
        if ((opts.coreWeights && !opts.coreWeights[p]) || !allowed(p)) return false;
        if (Math.abs(y - refY) > limits.tonal * confidence) return false;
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
        // A darker, near-neutral field is weak evidence of lightly tinted paint.
        const chroma = Math.max(0, rg, bg) - Math.min(0, rg, bg);
        return !(refChroma >= 4 && refChroma <= 28 && chroma <= 2 && y < refY - 24 - 18 * trustedT);
      }
      function* expand(start, confidence, limits) {
        stamp++;
        let read = 0, written = 1;
        visited[start] = stamp;
        frontier[0] = start;
        while (read < written) {
          if (++work % 4096 === 0) yield;
          const p = frontier[read++], k = p * 4;
          const py = luminance(src[k], src[k + 1], src[k + 2]);
          const prg = src[k] - src[k + 1], pbg = src[k + 2] - src[k + 1];
          setNeighbors(p);
          for (const q of neighbors) {
            if (q < 0 || visited[q] === stamp) continue;
            const j = q * 4;
            const qy = luminance(src[j], src[j + 1], src[j + 2]);
            const qrg = src[j] - src[j + 1], qbg = src[j + 2] - src[j + 1];
            const relative = Math.max(Math.abs(qrg - refRG), Math.abs(qbg - refBG)) > limits.chroma * confidence;
            if (!eligible(q, qy, qrg, qbg, relative, confidence, limits) ||
                Math.max(Math.abs(qrg - prg), Math.abs(qbg - pbg)) > limits.edgeChroma) continue;
            if (relative) {
              const parentSum = 3 * src[k + 1] + prg + pbg;
              const nextSum = 3 * src[j + 1] + qrg + qbg;
              if (!hasChromaSignal(parentSum, prg, pbg) ||
                  Math.max(Math.abs(qrg / nextSum - prg / parentSum), Math.abs(qbg / nextSum - pbg / parentSum)) >
                    neighborBand * confidence) continue;
            }
            if (protectField && field.contains(q, qy, qrg, qbg)) { result.limited = true; continue; }
            const jump=Math.abs(qy-py);
            if(jump>limits.edge && (!evidence||jump>limits.edge+18||Math.abs(evidence.tone(q,refY)-evidence.tone(p,refY))>limits.edge))continue;
            if(evidence&&evidence.boundary(p,q))continue;
            visited[q] = stamp;
            frontier[written++] = q;
          }
        }
        return written;
      }
      function* localScope(start, limits) {
        let written = yield* expand(start, 1, limits);
        let clipped = false;
        if (autoScope) {
          const provisional = written;
          if (evidence) written = yield* trimNarrowBridge(start, written);
          clipped = written < provisional;
          if (Math.min(W, H) >= 32 && (yield* broadPerimeter(written))) {
            result.limited = true;
            clipped = true;
            for (let i = 0; i < written; i++) {
              if (++work % 4096 === 0) yield;
              reject(frontier[i]);
            }
            let broad = true;
            for (const confidence of [.53, .36, .25, .18]) {
              const previous = written;
              written = yield* expand(start, confidence, limits);
              if (evidence) written = yield* trimNarrowBridge(start, written);
              broad = yield* broadPerimeter(written);
              // When the smaller source band no longer opens onto the frame
              // and its area has stabilized, retain that confident surface.
              if (!broad && written >= previous * .78) break;
            }
            if (broad) {
              // The visible image still supplies no local boundary. Confirm
              // only the clicked source pixel and let the player draw a limit.
              frontier[0] = start;
              written = 1;
            }
          }
        }
        return { written, clipped };
      }
      for (const start of starts) {
        const k = start * 4, y = luminance(src[k], src[k + 1], src[k + 2]);
        const rg = src[k] - src[k + 1], bg = src[k + 2] - src[k + 1];
        const chromaDistance = Math.max(Math.abs(rg - refRG), Math.abs(bg - refBG));
        if (!eligible(start, y, rg, bg, chromaDistance > requestedLimits.chroma, 1, requestedLimits)) continue;
        if (separateScopes && rejected) rejected.fill(0);
        let scope;
        if (widerThanTrusted && autoScope &&
            eligible(start, y, rg, bg, chromaDistance > trustedLimits.chroma, 1, trustedLimits)) {
          // Check the same source at ordinary confidence first. A previously
          // evidenced narrow bridge or runaway backdrop is a fence, not a
          // path the next slider setting can approach from farther around.
          scope = yield* localScope(start, trustedLimits);
        }
        if (!scope || !scope.clipped) scope = yield* localScope(start, requestedLimits);
        const { written } = scope;
        const owner = owners[start] || parents.length;
        if (!owners[start]) {
          parents.push(owner);
          ownerTargets.push(ref);
          diagnostics.componentCount++;
        }
        function join(p, weight) {
          if (weights[p]) weights[p] = Math.max(weights[p], weight);
          else {
            enqueue(p, owner);
            weights[p] = weight;
            measurePixel(p);
          }
        }
        for (let i = 0; i < written; i++) {
          if (++work % 4096 === 0) yield;
          const p = frontier[i];
          join(p, 255);
          if (separateScopes) {
            scopeMask[p] = 255;
            scopeCoreUnion[p] = 255;
          }
        }
        if (separateScopes) {
          // Repair each confirmed surface before joining any repaired pixels.
          // Separate picks must not jointly fill a gap neither could fill alone.
          const scopeAllowed = p => repairAllowed(p, scopeMask);
          const holes = opts.fillHoles === false ? [] : yield* findEnclosedHoles(src, W, H,
            scopeMask, frontier, written, owners, () => 1, scopeAllowed, evidence && evidence.boundary);
          if (holes.length && !scopeHolesUnion) scopeHolesUnion = new Uint8Array(N);
          for (let i = 0; i < holes.length; i += 2) {
            const p = holes[i];
            scopeMask[p] = scopeHolesUnion[p] = 255;
            join(p, 255);
          }
          if (opts.edgeExpand > 0) {
            const recovered = yield* recoverEdges(src, W, H, scopeMask, Object.assign({}, opts, {
              target: ref, boundary: evidence && evidence.boundary, allowRepair: scopeAllowed
            }), frontier.subarray(0, written));
            for (let i = 0; i < recovered.added.length; i += 2) {
              if (++work % 4096 === 0) yield;
              const p = recovered.added[i];
              join(p, recovered.weights[p]);
            }
          }
          for (let i = 0; i < written; i++) {
            if (++work % 4096 === 0) yield;
            scopeMask[frontier[i]] = 0;
          }
          for (let i = 0; i < holes.length; i += 2) scopeMask[holes[i]] = 0;
        }
      }
    }

    result.coreWeights = weights;
    result.coreCount = tail;
    if (!separateScopes && opts.fillHoles !== false && tail) {
      const holes = yield* findEnclosedHoles(src, W, H, weights, queue, tail, owners, root,
        p => repairAllowed(p, weights), evidence && evidence.boundary);
      if (holes.length) weights = result.weights = new Uint8Array(weights);
      for (let i = 0; i < holes.length; i += 2) {
        if (++work % 4096 === 0) yield;
        enqueue(holes[i], holes[i + 1]);
        measurePixel(holes[i]);
      }
    }
    result.holeCount = tail - result.coreCount;
    if (!separateScopes && opts.edgeExpand > 0 && tail) {
      // Filled holes block rays, but never anchor expansion outside the core.
      const recovered = yield* recoverEdges(src, W, H, weights, Object.assign({}, opts, {
        owners: owners, ownerRoot: root, ownerTargets: ownerTargets, boundary:evidence&&evidence.boundary,
        allowRepair: p => repairAllowed(p, weights)
      }),
        queue.subarray(0, result.coreCount));
      weights = result.weights = recovered.weights;
      for(let i=0;i<recovered.added.length;i+=2) {
        if(++work%4096===0)yield;
        const p=recovered.added[i],anchor=recovered.added[i+1];
        owners[p]=owners[anchor];queue[tail++]=p;
        measurePixel(p);
      }
    }
    if (separateScopes) {
      result.coreWeights = scopeCoreUnion;
      result.coreCount = 0;
      result.holeCount = 0;
      for (let i = 0; i < tail; i++) {
        if (++work % 4096 === 0) yield;
        const p = queue[i];
        if (scopeCoreUnion[p]) result.coreCount++;
        else if (scopeHolesUnion && scopeHolesUnion[p]) result.holeCount++;
      }
      // Keep the original scope IDs. The diagnostic merge below only describes
      // the visible mask topology; touching scopes can be separate paint faces.
      if (parents.length > 2) result.faceIds = owners;
    }
    // The visible/write mask is a geometric union, so count its components
    // after both independent picks and their local repairs are committed.
    for (let i = 0; i < tail && diagnostics.componentCount > 1; i++) {
      if (++work % 4096 === 0) yield;
      const p = queue[i];
      setNeighbors(p);
      for (const q of neighbors) if (q >= 0 && owners[q]) {
        const a = root(owners[p]), b = root(owners[q]);
        if (a !== b) {
          parents[Math.max(a, b)] = Math.min(a, b);
          diagnostics.componentCount--;
        }
      }
    }
    result.edgeCount = tail - result.coreCount - result.holeCount;
    result.count = diagnostics.count = tail;
    diagnostics.bbox = tail ? { x0: minX, y0: minY, x1: maxX, y1: maxY } : null;
    diagnostics.lowSaturationRatio = tail ? lowSaturation / tail : 0;
    diagnostics.regionIds = Array.from(regions).sort(function (a, b) { return a - b; });

    // Use a raster preview if the complete contour would be too costly to draw.
    // A partial outline could hide some of the area that Apply will write.
    const maxCoordinates = 20000 * 4;
    const segments = [];
    for (let i = 0; i < tail && segments.length < maxCoordinates; i++) {
      if (++work % 4096 === 0) yield;
      const p = queue[i], x = p % W, y = (p / W) | 0;
      if (x === 0 || !weights[p - 1]) segments.push(x, y, x, y + 1);
      if (x + 1 === W || !weights[p + 1]) segments.push(x + 1, y, x + 1, y + 1);
      if (y === 0 || !weights[p - W]) segments.push(x, y, x + 1, y);
      if (y + 1 === H || !weights[p + W]) segments.push(x, y + 1, x + 1, y + 1);
    }
    if (segments.length >= maxCoordinates) {
      const overlay = result.rangeOverlay = new Uint8ClampedArray(N * 4);
      for (let i = 0; i < tail; i++) {
        if (++work % 4096 === 0) yield;
        const p = queue[i], k = p * 4;
        overlay[k] = 110; overlay[k + 1] = 211; overlay[k + 2] = 255;
        overlay[k + 3] = Math.max(1, Math.round(weights[p] * .32));
      }
    } else if (segments.length) {
      result.outline = new Float32Array(segments);
    }

    // Material membership is history. The current selection is the only write mask.
    const previousMaterial = opts.materialWeights;
    const materialWeights = result.materialWeights = previousMaterial ? new Uint8Array(N) : weights;
    result.paintWeights = weights;
    result.paintCount = tail;
    const histogram = result.materialHistogram = new Uint32Array(256);
    let trusted = 0, materialCount = 0;
    const materialLength = previousMaterial ? N : tail;
    for (let i = 0; i < materialLength; i++) {
      if (++work % 4096 === 0) yield;
      const p = previousMaterial ? i : queue[i];
      if (previousMaterial && src[p * 4 + 3] >= alphaMin) {
        materialWeights[p] = Math.max(previousMaterial[p] || 0, weights[p]);
      }
      const weight = materialWeights[p];
      if (!weight) continue;
      materialCount++;
      if (weight < 250) continue;
      const k = p * 4;
      histogram[Math.round(luminance(src[k], src[k + 1], src[k + 2]))]++;
      trusted++;
    }
    result.materialCount = materialCount;
    result.paintReferenceY = sampleY;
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

  async function runSelectionJob(job, isCancelled) {
    let deadline = 0;
    while (!isCancelled || !isCancelled()) {
      const step = job.next();
      if (step.done) return step.value;
      if (performance.now() >= deadline) {
        await new Promise(function (resume) { setTimeout(resume, 0); });
        deadline = performance.now() + 7;
      }
    }
    return null;
  }

  function buildConnectedSelectionAsync(imageData, W, H, opts) {
    opts = opts || {};
    return runSelectionJob(connectedSelection(imageData, W, H, opts), opts.isCancelled);
  }

  // One reference per visible connected face. In a repaired mask, attach new
  // pixels to the nearest automatic scope along the mask, retaining a separate
  // estimate for any independently brushed islands.
  function* paintReferences(src, W, H, weights, faceIds) {
    const N = W * H;
    if (!src || !weights || !N || weights.length !== N || src.length !== N * 4) return null;
    const references = new Uint16Array(N);
    const queue = new Uint32Array(N);
    const domains = faceIds && faceIds.length === N ? new Uint32Array(N) : null;
    const selected = p => weights[p] > 0 && src[p * 4 + 3] >= 8;
    let head = 0, tail = 0, work = 0;

    function neighbors(p, visit) {
      const x = p % W;
      if (x) visit(p - 1);
      if (x + 1 < W) visit(p + 1);
      if (p >= W) visit(p - W);
      if (p + W < N) visit(p + W);
    }

    if (domains) {
      for (let p = 0; p < N; p++) {
        if (++work % 4096 === 0) yield;
        if (faceIds[p] && selected(p)) {
          domains[p] = faceIds[p];
          queue[tail++] = p;
        }
      }
      let nearest = 0;
      const extend = q => {
        if (!domains[q] && selected(q)) {
          domains[q] = nearest;
          queue[tail++] = q;
        }
      };
      while (head < tail) {
        if (++work % 4096 === 0) yield;
        const p = queue[head++];
        nearest = domains[p];
        neighbors(p, extend);
      }
    }

    const inner = new Uint32Array(256), full = new Uint32Array(256), all = new Uint32Array(256);
    const blackMarker = 0xffff;
    let hasBlack = false, domain = 0;
    const sameFace = p => !domains || domains[p] === domain;
    const isFull = p => weights[p] >= 250 && src[p * 4 + 3] >= 8 && sameFace(p);
    const tone = p => {
      const k = p * 4;
      return luminance(src[k], src[k + 1], src[k + 2]);
    };
    const enqueue = p => {
      references[p] = 1;
      queue[tail++] = p;
    };
    const visit = q => { if (!references[q] && selected(q) && sameFace(q)) enqueue(q); };

    function median(histogram, count) {
      const low = Math.floor((count - 1) / 2), high = Math.floor(count / 2);
      let total = 0, first = -1;
      for (let y = 0; y < histogram.length; y++) {
        total += histogram[y];
        if (first < 0 && total > low) first = y;
        if (total > high) return (first + y) / 2;
      }
      return 0;
    }

    for (let start = 0; start < N; start++) {
      if (++work % 4096 === 0) yield;
      if (references[start] || !selected(start)) continue;
      domain = domains ? domains[start] : 0;
      head = tail = 0;
      enqueue(start);
      while (head < tail) {
        if (++work % 4096 === 0) yield;
        neighbors(queue[head++], visit);
      }

      let midpoint = tone(start);
      if (tail > 1) {
        inner.fill(0); full.fill(0); all.fill(0);
        let innerCount = 0, fullCount = 0, allWeight = 0;
        for (let i = 0; i < tail; i++) {
          if (++work % 4096 === 0) yield;
          const p = queue[i], weight = weights[p], y = Math.round(tone(p));
          all[y] += weight;
          allWeight += weight;
          if (weight < 250) continue;
          full[y]++;
          fullCount++;
          const x = p % W;
          if (x && x + 1 < W && p >= W && p + W < N &&
              isFull(p - 1) && isFull(p + 1) && isFull(p - W) && isFull(p + W)) {
            inner[y]++;
            innerCount++;
          }
        }
        // Favor the core once it has enough samples. Thin and soft-only
        // selections still get their own anchor from the pixels available.
        if (innerCount >= 5) midpoint = median(inner, innerCount);
        else if (fullCount) midpoint = median(full, fullCount);
        else midpoint = median(all, allWeight);
      }
      let encoded = Math.round(midpoint * 256);
      if (!encoded) { hasBlack = true; encoded = blackMarker; }
      for (let i = 0; i < tail; i++) {
        if (++work % 4096 === 0) yield;
        references[queue[i]] = encoded;
      }
    }
    if (hasBlack) {
      for (let p = 0; p < N; p++) {
        if (++work % 4096 === 0) yield;
        if (references[p] === blackMarker) references[p] = 0;
      }
    }
    return references;
  }

  function buildPaintReferencesAsync(imageData, W, H, weights, opts) {
    opts = opts || {};
    const src = imageData && imageData.data ? imageData.data : imageData;
    return runSelectionJob(paintReferences(src, W, H, weights, opts.faceIds), opts.isCancelled);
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
    const seen = new Uint8Array(N);
    const queue = new Int32Array(N);
    const regions = new Set();
    let count = 0, backgroundOverlap = 0, selectionOverlap = 0, lowSaturation = 0;
    let minX = W, minY = H, maxX = -1, maxY = -1;
    for (let p = 0; p < N; p++) {
      if ((p & 4095) === 0) yield;
      if (!weights[p]) continue;
      count++;
      const x = p % W, y = (p / W) | 0;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (labels && labels[p]) regions.add(labels[p]);
      if (backgroundMask ? backgroundMask[p] : (labels && labels[p] === 0)) backgroundOverlap++;
      if (selectionMask && !selectionMask[p]) selectionOverlap++;
      if (data && rgbToHsl(data[p * 4], data[p * 4 + 1], data[p * 4 + 2]).s < 0.2) lowSaturation++;
    }
    let componentCount = 0, visited = 0;
    for (let start = 0; start < N; start++) {
      if ((start & 4095) === 0) yield;
      if (!weights[start] || seen[start]) continue;
      componentCount++;
      let head = 0, tail = 0;
      queue[tail++] = start;
      seen[start] = 1;
      while (head < tail) {
        if ((++visited & 4095) === 0) yield;
        const p = queue[head++];
        const x = p % W, y = (p / W) | 0;
        const neighbors = [];
        if (x > 0) neighbors.push(p - 1);
        if (x + 1 < W) neighbors.push(p + 1);
        if (y > 0) neighbors.push(p - W);
        if (y + 1 < H) neighbors.push(p + W);
        for (let i = 0; i < neighbors.length; i++) {
          const q = neighbors[i];
          if (weights[q] && !seen[q]) { seen[q] = 1; queue[tail++] = q; }
        }
      }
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

  // A monotonic shoulder/toe curve. Its slope at the swatch is one in Y,
  // preserving local lighting differences without clipping deep shadows or
  // bright highlights when the source and replacement have unequal headroom.
  function paintToneFraction(distance, sourceRoom, swatchRoom) {
    if (distance <= 0 || sourceRoom <= 0 || swatchRoom <= 0) return 0;
    if (distance >= sourceRoom) return 1;
    const x = distance / sourceRoom;
    return x / (x + (1 - x) * swatchRoom / sourceRoom);
  }

  /* ---------------- Selective Color Transfer ----------------
   * 对蒙版内像素做选择性颜色迁移：
   *   H' = H + ΔH（完整迁移端点）
   *   S' = f(S, S_target, S_replace)（保留相对饱和度差异）
   *   最后按 weight 在原 RGB 与等亮度迁移端点之间混合，避免中间色相彩边。
   *   亮度锁定：在固定 H'/S' 下求 L'，使输出相对亮度 Y 等于原图 Y。
   *
   * HSL 的 L 并不等于人眼亮度，直接保留 L 在蓝→红这类换色时会明显变亮/变暗。
   * 这里利用“固定 H/S 时 RGB 与 L 分段线性”的性质，用 L=0.5 处的亮度直接解出 L'，
   * 既保住原图明暗梯度、高光与阴影，又不需要迭代。
   *
   * 饱和目标色使用比例映射，低饱和目标色（白/灰/黑）使用增量补色，
   * 这样白色装甲会被染成目标色，但高光仍然亮、阴影仍然暗。
   *
   * opts.out      : 可选输出 buffer（预览用，不修改原图）
   * opts.collect  : true 时收集 idx / old / new，供历史记录使用
   * opts.mode     : 'paint' 把每片漆面的中间调映射到色卡，默认保留亮度
   * opts.paintReferences : 各像素原图中间调，由 buildPaintReferencesAsync 生成
   * opts.paintReferenceY : 旧调用的全范围亮度基准（0–255）
   * opts.originalData    : 喷漆模式的原始 RGBA 数据，用于计算亮度和混合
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
    const faceReferences = paint && opts.paintReferences && opts.paintReferences.length === weights.length
      ? opts.paintReferences : null;
    const sampleY = paint && Number.isFinite(opts.paintReferenceY) ?
      clamp(opts.paintReferenceY, 0, 255) : luminance(targetRgb.r, targetRgb.g, targetRgb.b);
    const original = paint && opts.originalData && opts.originalData.length === src.length ? opts.originalData : src;
    const paintY = luminance(replaceRgb.r, replaceRgb.g, replaceRgb.b);
    const targetHsl = rgbToHsl(targetRgb.r, targetRgb.g, targetRgb.b, { h: 0, s: 0, l: 0 });
    const replaceHsl = rgbToHsl(replaceRgb.r, replaceRgb.g, replaceRgb.b, { h: 0, s: 0, l: 0 });

    let hueDelta = replaceHsl.h - targetHsl.h;
    if (hueDelta > 0.5) hueDelta -= 1;
    else if (hueDelta < -0.5) hueDelta += 1;

    const ratioMode = targetHsl.s >= 0.12;
    const satRatio = ratioMode ? replaceHsl.s / Math.max(targetHsl.s, 0.001) : 0;
    const replaceSat = replaceHsl.s;
    const coverage = clamp(opts.coverage == null ? 0 : +opts.coverage, 0, 100) / 100;

    const collect = !!opts.collect;
    const cap = collect ? Math.min(W * H, (selection && selection.count) || W * H) : 0;
    let idx = collect ? new Uint32Array(cap) : null;
    let oldArr = collect ? new Uint32Array(cap) : null;
    let newArr = collect ? new Uint32Array(cap) : null;

    const hsl = { h: 0, s: 0, l: 0 };
    let count = 0;
    let minX = W, minY = H, maxX = -1, maxY = -1;

    for (let p = 0, k = 0; p < weights.length; p++, k += 4) {
      const wi = weights[p];
      if (!wi) continue;
      const w = wi / 255;
      // Coverage affects saturation, never introduces a discontinuity at zero weight.
      const transferW = w;
      const a = src[k + 3];
      if (a < 8) continue;

      const oldPacked = packRGB(src[k], src[k + 1], src[k + 2]);
      const r = original[k], g = original[k + 1], b = original[k + 2];
      const sourceY = luminance(r, g, b);
      let full;
      if (paint) {
        let scale, highlight;
        if (faceReferences) {
          const midpoint = faceReferences[p] / 256;
          const delta = sourceY - midpoint;
          scale = 1 - paintToneFraction(-delta, midpoint, paintY);
          highlight = paintToneFraction(delta, 255 - midpoint, 255 - paintY);
        } else {
          scale = sourceY < sampleY ? sourceY / sampleY : 1;
          highlight = clamp((sourceY - sampleY) / Math.max(1, 255 - paintY), 0, 1);
        }
        full = packRGB(
          Math.round(replaceRgb.r * scale + (255 - replaceRgb.r) * highlight),
          Math.round(replaceRgb.g * scale + (255 - replaceRgb.g) * highlight),
          Math.round(replaceRgb.b * scale + (255 - replaceRgb.b) * highlight)
        );
      } else {
        rgbToHsl(r, g, b, hsl);
        let h;
        if (hsl.s < Math.max(0.12, targetHsl.s * 0.3)) {
          // 近灰色像素的原始色相没有意义，直接使用替换色色相。
          h = replaceHsl.h;
        } else {
          h = hsl.h + hueDelta;
          h = h - Math.floor(h);
        }

        let s = clamp(ratioMode ? hsl.s * satRatio : hsl.s + replaceSat * (1 - hsl.s), 0, 1);
        // 覆盖力度把低饱和的反光向替换色饱和度抬升，保留最终亮度。
        if (coverage > 0) {
          const lift = (replaceSat - s) * coverage * 1.35;
          if (lift > 0) s = clamp(s + lift, 0, 1);
        }

        // 固定 H/S 后，亮度随 L 在 [0,0.5]、[0.5,1] 两段线性变化。
        const mid = hslToRgb(h, s, 0.5);
        const midY = luminance((mid >>> 16) & 255, (mid >>> 8) & 255, mid & 255);
        let lOut;
        if (sourceY <= midY) {
          lOut = midY > 0.0001 ? 0.5 * sourceY / midY : 0;
        } else {
          lOut = 0.5 + 0.5 * (sourceY - midY) / Math.max(255 - midY, 0.0001);
        }
        full = hslToRgb(h, s, lOut);
      }
      // Blend RGB endpoints so that partial mask coverage fades continuously.
      const nr = Math.round(r + (((full >>> 16) & 255) - r) * transferW);
      const ng = Math.round(g + (((full >>> 8) & 255) - g) * transferW);
      const nb = Math.round(b + ((full & 255) - b) * transferW);
      const packed = packRGB(nr, ng, nb);

      if (packed === oldPacked) continue;

      dest[k] = nr;
      dest[k + 1] = ng;
      dest[k + 2] = nb;
      dest[k + 3] = a;

      const x = p % W;
      const y = (p / W) | 0;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;

      if (collect) {
        idx[count] = p;
        oldArr[count] = oldPacked;
        newArr[count] = packed;
      }
      count++;
    }

    if (collect && count < cap) {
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
    buildPaintReferencesAsync: buildPaintReferencesAsync,
    refineSelectionEdges: refineSelectionEdges,
    buildSelectionOutline: buildSelectionOutline,
    measureSelection: measureSelection,
    measureSelectionAsync: measureSelectionAsync,
    excludeComponent: excludeComponent,
    selectiveColorTransfer: selectiveColorTransfer,
    rgbToHsl: rgbToHsl,
    hslToRgb: hslToRgb,
    toRgb: toRgb,
    packRGB: packRGB
  };
})(typeof window !== 'undefined' ? window : globalThis);
