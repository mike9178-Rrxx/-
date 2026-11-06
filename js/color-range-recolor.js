/* ============================================================
 * color-range-recolor.js — ColorRangeRecolor
 * 选择性改色（Selective Recolor）的底层模块。
 *
 * 核心子逻辑：
 *   Color Range Selection — 按取色点与 Tolerance（容差）生成颜色范围蒙版；
 *   开启 Restrict To Region（Localized Color Clusters）时，只接受预选区域内的像素。
 *
 * 换色算法：
 *   Selective Color Transfer — 在 HSL 空间里只迁移色相（Hue）与饱和度
 *   （Saturation），逐像素把输出相对亮度锁定到原图亮度。
 *   因此明暗梯度、高光、阴影、漆面纹理与面板线不会被平铺色块抹平。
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
     * 默认 0 表示不做清理，界面层会传入 minComponent: 12。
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

    /* 覆盖力度：先填补被选中区域包围的小洞，再沿颜色边界局部生长 1–2px。
     * 只从已有颜色范围向邻域扩展，不会把背景里远处的同色噪点带进来。
     */
    if (coverage > 0) {
      if (!ccSeen || ccSeen.length !== N) {
        ccSeen = new Uint8Array(N);
        ccQueue = new Int32Array(N);
      }

      const maxHole = coverage >= 80 ? N : coverage >= 60 ? 5000 : Math.round(coverage * 8);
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
            // 小洞必须是“同色系”或“低饱和高光/暗线”，不能把洞里的红色/绿色细节也填进来
            let good = 0;
            const lowSatLimit = Math.max(0.12, targetS * 0.35);
            for (let i = 0; i < tail; i++) {
              const k = queue[i] * 4;
              rgbToHsl(src[k], src[k + 1], src[k + 2], hsl);
              if (hsl.s <= lowSatLimit) {
                good++;
              } else {
                let hd = Math.abs(hsl.h - targetH);
                if (hd > 0.5) hd = 1 - hd;
                if (hd <= hueTol * 0.9) good++;
              }
            }
            if (good >= tail * 0.7) {
              for (let i = 0; i < tail; i++) {
                weights[queue[i]] = fillWeight;
                count++;
              }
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
            if (dist2 <= edge2) add.push(p);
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
            // 高饱和且色相明显不同的细节（红色贴纸、绿色反光）不要靠密度补进来
            rgbToHsl(src[k], src[k + 1], src[k + 2], hsl);
            if (hsl.s > Math.max(0.2, targetS * 0.5)) {
              let hd = Math.abs(hsl.h - targetH);
              if (hd > 0.5) hd = 1 - hd;
              if (hd > hueTol * 1.6) continue;
            }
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

  /* ---------------- Color Range Selection 线框 ----------------
   * 根据 Color Range Selection 的 weights 生成等值线（marching squares）。
   * 返回 [x0,y0,x1,y1, ...] 的 Float32Array，单位为图片像素坐标。
   * 只用于界面上的“线框标记”，不参与换色本身。
   */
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

  /* ---------------- Selective Color Transfer ----------------
   * 对蒙版内像素做选择性颜色迁移：
   *   H' = H + ΔH * weight
   *   S' = f(S, S_target, S_replace) * weight（保留相对饱和度差异）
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
      // Coverage 只增强已命中的边缘权重，不扩大远处颜色范围；这样能覆盖漆面反光/压缩边缘，
      // 同时不会把背景中相似颜色整片染掉。核心区域仍保持原始权重。
      const transferW = clamp(w + (coverage * 0.32) * (1 - w), 0, 1);
      const a = src[k + 3];
      if (a < 8) continue;

      const r = src[k], g = src[k + 1], b = src[k + 2];
      const oldPacked = packRGB(r, g, b);
      rgbToHsl(r, g, b, hsl);

      let h;
      if (hsl.s < Math.max(0.12, targetHsl.s * 0.3)) {
        // 近灰色像素的原始色相没有意义，直接使用替换色色相，避免把高光噪点放大成绿色/杂色
        h = replaceHsl.h;
      } else {
        h = hsl.h + hueDelta * transferW;
        h = h - Math.floor(h);
      }

      let s;
      if (ratioMode) s = hsl.s * satRatio;
      else s = hsl.s + replaceSat * (1 - hsl.s);
      s = hsl.s + (clamp(s, 0, 1) - hsl.s) * transferW;

      // 覆盖力度：把低饱和的高光/反光向替换色饱和度再抬一点，
      // 只改 S，不改最终亮度；不会把高光压成死白或死黑。
      if (coverage > 0) {
        const lift = (replaceSat - s) * coverage * 1.35 * transferW;
        if (lift > 0) s = clamp(s + lift, 0, 1);
      }

      // 原图相对亮度（0–255）
      const targetY = r * 0.299 + g * 0.587 + b * 0.114;
      // 固定 H/S 后，亮度随 L 在 [0,0.5]、[0.5,1] 两段线性变化
      const mid = hslToRgb(h, s, 0.5);
      const midY = ((mid >>> 16) & 255) * 0.299 + ((mid >>> 8) & 255) * 0.587 + (mid & 255) * 0.114;
      let lOut;
      if (targetY <= midY) {
        lOut = midY > 0.0001 ? 0.5 * targetY / midY : 0;
      } else {
        lOut = 0.5 + 0.5 * (targetY - midY) / Math.max(255 - midY, 0.0001);
      }

      const packed = hslToRgb(h, s, lOut);
      const nr = (packed >>> 16) & 255;
      const ng = (packed >>> 8) & 255;
      const nb = packed & 255;

      if (nr === r && ng === g && nb === b) continue;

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
    buildSelectionOutline: buildSelectionOutline,
    selectiveColorTransfer: selectiveColorTransfer,
    rgbToHsl: rgbToHsl,
    hslToRgb: hslToRgb,
    toRgb: toRgb,
    packRGB: packRGB
  };
})(typeof window !== 'undefined' ? window : globalThis);
