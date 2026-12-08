/* ============================================================
 * vision.js — 线条提取 / 区域分割 / 图层绘制
 * 纯 typed array + Canvas2D，无任何依赖。
 * ============================================================ */
(function (global) {
  'use strict';

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  /* ---------------- 灰度 ---------------- */
  function toGray(rgba) {
    const n = rgba.length >>> 2;
    const g = new Uint8ClampedArray(n);
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      g[i] = (rgba[p] * 0.299 + rgba[p + 1] * 0.587 + rgba[p + 2] * 0.114 + 0.5) | 0;
    }
    return g;
  }

  /* ---------------- RGB 模糊（颜色连续性用） ---------------- */
  function blurRGB(rgba, W, H, r) {
    const N = W * H;
    const R = new Uint8ClampedArray(N);
    const G = new Uint8ClampedArray(N);
    const B = new Uint8ClampedArray(N);
    for (let i = 0, p = 0; i < N; i++, p += 4) {
      R[i] = rgba[p];
      G[i] = rgba[p + 1];
      B[i] = rgba[p + 2];
    }
    return { r: blur(R, W, H, r), g: blur(G, W, H, r), b: blur(B, W, H, r) };
  }

  function luma(rgb) {
    const n = rgb.r.length;
    const out = new Uint8ClampedArray(n);
    for (let i = 0; i < n; i++) {
      out[i] = (rgb.r[i] * 0.299 + rgb.g[i] * 0.587 + rgb.b[i] * 0.114 + 0.5) | 0;
    }
    return out;
  }

  /* 粗略判断图片是否有明显颜色：线稿接近 0，彩色 3D 图明显大于 0 */
  function colorfulness(rgba) {
    const n = rgba.length >>> 2;
    const step = Math.max(1, Math.floor(n / 24000));
    let sum = 0;
    let count = 0;
    for (let i = 0; i < n; i += step) {
      const p = i << 2;
      if (rgba[p + 3] < 16) continue;
      const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
      const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
      sum += mx - mn;
      count++;
    }
    return count ? sum / count : 0;
  }

  /* ---------------- 可分离滑动窗口模糊 ---------------- */
  function blur(gray, W, H, r) {
    r = r | 0;
    if (r <= 0) return gray;
    const N = W * H;
    const tmp = new Uint8ClampedArray(N);
    const out = new Uint8ClampedArray(N);
    const d = r * 2 + 1;

    for (let y = 0; y < H; y++) {
      const row = y * W;
      let sum = 0;
      for (let x = -r; x <= r; x++) {
        sum += gray[row + (x < 0 ? 0 : (x >= W ? W - 1 : x))];
      }
      for (let x = 0; x < W; x++) {
        tmp[row + x] = sum / d;
        const xa = x - r;
        const xb = x + r + 1;
        sum -= gray[row + (xa < 0 ? 0 : xa)];
        sum += gray[row + (xb >= W ? W - 1 : xb)];
      }
    }

    for (let x = 0; x < W; x++) {
      let sum = 0;
      for (let y = -r; y <= r; y++) {
        sum += tmp[(y < 0 ? 0 : (y >= H ? H - 1 : y)) * W + x];
      }
      for (let y = 0; y < H; y++) {
        out[y * W + x] = sum / d;
        const ya = y - r;
        const yb = y + r + 1;
        sum -= tmp[(ya < 0 ? 0 : ya) * W + x];
        sum += tmp[(yb >= H ? H - 1 : yb) * W + x];
      }
    }
    return out;
  }

  /* ---------------- 积分图 ---------------- */
  function integral(g, W, H) {
    const iw = W + 1;
    const I = new Int32Array(iw * (H + 1));
    for (let y = 0; y < H; y++) {
      let rowSum = 0;
      const row = y * W;
      const i0 = (y + 1) * iw;
      const i1 = y * iw;
      for (let x = 0; x < W; x++) {
        rowSum += g[row + x];
        I[i0 + x + 1] = I[i1 + x + 1] + rowSum;
      }
    }
    return I;
  }

  /* ---------------- 线条掩膜：强边缘 + 细暗线 ----------------
   * 3D 图里大面积的光影渐变不应该被当成线，所以 Sobel 阈值取得比较高，
   * 主要靠“局部均值差”抓细暗线（面板线），再让颜色连续性去分色块。
   */
  function buildMask(b, W, H, params) {
    const sens = clamp(+params.sensitivity || 0, 0, 100);
    const thr = 18 + 202 * Math.pow(1 - sens / 100, 1.5);
    const dark = clamp(+params.dark || 0, 0, 100);
    const darkOff = 2 + (100 - dark) * 0.22;
    const hr = 6;                                 // 局部窗口半径（13×13）
    const I = integral(b, W, H);
    const iw = W + 1;
    const mask = new Uint8Array(W * H);

    for (let y = 1; y < H - 1; y++) {
      let p = y * W + 1;
      for (let x = 1; x < W - 1; x++, p++) {
        const gx = (b[p + 1 - W] + 2 * b[p + 1] + b[p + 1 + W])
                 - (b[p - 1 - W] + 2 * b[p - 1] + b[p - 1 + W]);
        const gy = (b[p + W - 1] + 2 * b[p + W] + b[p + W + 1])
                 - (b[p - W - 1] + 2 * b[p - W] + b[p - W + 1]);
        const m = Math.sqrt(gx * gx + gy * gy) * 0.25;

        let isLine = m >= thr;

        if (!isLine && dark > 0) {
          const x0 = x > hr ? x - hr : 0;
          const y0 = y > hr ? y - hr : 0;
          const x1 = x + hr < W - 1 ? x + hr : W - 1;
          const y1 = y + hr < H - 1 ? y + hr : H - 1;
          const area = (x1 - x0 + 1) * (y1 - y0 + 1);
          const sum = I[(y1 + 1) * iw + x1 + 1] - I[y0 * iw + x1 + 1]
                    - I[(y1 + 1) * iw + x0] + I[y0 * iw + x0];
          if (sum / area - b[p] > darkOff) isLine = true;
        }

        if (isLine) mask[p] = 1;
      }
    }

    // 图像四周不额外画线：画面边缘本身就构成连通区域的边界，
    // 这样导出时不会出现一圈多余的黑框。

    const t = clamp(params.thickness | 0, 0, 4);
    return t > 0 ? dilate(mask, W, H, t) : mask;
  }

  /* ---------------- 8 邻域膨胀 ---------------- */
  function dilate(mask, W, H, iters) {
    const N = W * H;
    let src = mask;
    let dst = new Uint8Array(N);

    for (let it = 0; it < iters; it++) {
      dst.fill(0);
      for (let y = 0; y < H; y++) {
        const row = y * W;
        const hasUp = y > 0;
        const hasDown = y < H - 1;
        for (let x = 0; x < W; x++) {
          const p = row + x;
          if (!src[p]) continue;
          dst[p] = 1;
          if (x > 0) dst[p - 1] = 1;
          if (x < W - 1) dst[p + 1] = 1;
          if (hasUp) {
            dst[p - W] = 1;
            if (x > 0) dst[p - W - 1] = 1;
            if (x < W - 1) dst[p - W + 1] = 1;
          }
          if (hasDown) {
            dst[p + W] = 1;
            if (x > 0) dst[p + W - 1] = 1;
            if (x < W - 1) dst[p + W + 1] = 1;
          }
        }
      }
      const t = src; src = dst; dst = t;
    }
    return src;
  }

  function labelPass(mask, W, H, rgb, tol2) {
    const N = W * H;
    const labels = new Uint32Array(N);
    const queue = new Int32Array(N);
    const pixels = new Uint32Array(N);
    const starts = [0];
    let count = 0;
    let cursor = 0;

    const rr = rgb && tol2 > 0 ? rgb.r : null;
    const gg = rr ? rgb.g : null;
    const bb = rr ? rgb.b : null;
    // 相邻像素颜色足够接近才连通：渐变的阴影能连成一片，
    // 白/红分界、面板线等颜色突变会自然断开。
    const colorOk = rr
      ? function (a, b) {
          const dr = rr[a] - rr[b];
          const dg = gg[a] - gg[b];
          const db = bb[a] - bb[b];
          return dr * dr + dg * dg + db * db <= tol2;
        }
      : null;

    for (let i = 0; i < N; i++) {
      if (mask[i] || labels[i]) continue;

      const id = ++count;
      let head = 0;
      let tail = 0;
      const sx = i % W;
      const sy = (i / W) | 0;
      queue[tail++] = (sy << 16) | sx;
      labels[i] = id;

      while (head < tail) {
        const v = queue[head++];
        const x = v & 0xffff;
        const y = v >>> 16;
        const p = y * W + x;
        let q;

        if (x > 0) {
          q = p - 1;
          if (!mask[q] && !labels[q] && (!colorOk || colorOk(p, q))) {
            labels[q] = id; queue[tail++] = (y << 16) | (x - 1);
          }
        }
        if (x < W - 1) {
          q = p + 1;
          if (!mask[q] && !labels[q] && (!colorOk || colorOk(p, q))) {
            labels[q] = id; queue[tail++] = (y << 16) | (x + 1);
          }
        }
        if (y > 0) {
          q = p - W;
          if (!mask[q] && !labels[q] && (!colorOk || colorOk(p, q))) {
            labels[q] = id; queue[tail++] = ((y - 1) << 16) | x;
          }
        }
        if (y < H - 1) {
          q = p + W;
          if (!mask[q] && !labels[q] && (!colorOk || colorOk(p, q))) {
            labels[q] = id; queue[tail++] = ((y + 1) << 16) | x;
          }
        }
      }

      for (let k = 0; k < tail; k++) pixels[cursor + k] = queue[k];
      cursor += tail;
      starts.push(cursor);
    }

    return {
      labels: labels,
      pixels: pixels,
      starts: Uint32Array.from(starts),
      regionCount: count
    };
  }

  /* ---------------- 从画面边缘漫水识别背景 ----------------
   * 只沿颜色缓慢变化的区域扩散，遇到面板线/主体轮廓就停。
   * 用于“保护背景”，避免白底背景和白色装甲连成一块。
   */
  function backgroundMask(mask, rgb, W, H, tol) {
    const N = W * H;
    const bg = new Uint8Array(N);
    const queue = new Int32Array(N);
    const rr = rgb.r, gg = rgb.g, bb = rgb.b;
    const tol2 = tol * tol;
    let head = 0;
    let tail = 0;

    const seed = function (p) {
      if (!mask[p] && !bg[p]) {
        bg[p] = 1;
        queue[tail++] = (Math.floor(p / W) << 16) | (p % W);
      }
    };
    for (let x = 0; x < W; x++) {
      seed(x);
      seed((H - 1) * W + x);
    }
    for (let y = 0; y < H; y++) {
      seed(y * W);
      seed(y * W + W - 1);
    }

    while (head < tail) {
      const v = queue[head++];
      const x = v & 0xffff;
      const y = v >>> 16;
      const p = y * W + x;
      const pr = rr[p], pg = gg[p], pb = bb[p];
      let q;

      if (x > 0) {
        q = p - 1;
        if (!mask[q] && !bg[q]) {
          let dr = pr - rr[q], dg = pg - gg[q], db = pb - bb[q];
          if (dr * dr + dg * dg + db * db <= tol2) {
            bg[q] = 1; queue[tail++] = (y << 16) | (x - 1);
          }
        }
      }
      if (x < W - 1) {
        q = p + 1;
        if (!mask[q] && !bg[q]) {
          let dr = pr - rr[q], dg = pg - gg[q], db = pb - bb[q];
          if (dr * dr + dg * dg + db * db <= tol2) {
            bg[q] = 1; queue[tail++] = (y << 16) | (x + 1);
          }
        }
      }
      if (y > 0) {
        q = p - W;
        if (!mask[q] && !bg[q]) {
          let dr = pr - rr[q], dg = pg - gg[q], db = pb - bb[q];
          if (dr * dr + dg * dg + db * db <= tol2) {
            bg[q] = 1; queue[tail++] = ((y - 1) << 16) | x;
          }
        }
      }
      if (y < H - 1) {
        q = p + W;
        if (!mask[q] && !bg[q]) {
          let dr = pr - rr[q], dg = pg - gg[q], db = pb - bb[q];
          if (dr * dr + dg * dg + db * db <= tol2) {
            bg[q] = 1; queue[tail++] = ((y + 1) << 16) | x;
          }
        }
      }
    }
    return bg;
  }

  /* ---------------- 连通区域分割 ----------------
   * mask=1 为线条屏障，其余像素按 4 邻域聚成区域；
   * 相邻颜色差超过 colorTol 时也会断开（适合 3D/实拍图）。
   * 小于 minArea 的碎块（线条交叉处的针孔、噪点）会并入线条，
   * 避免点击时选中一个看不见的 1px 区域。
   */
  function segment(mask, rgb, W, H, minArea, colorTol) {
    const tol2 = colorTol > 0 ? colorTol * colorTol : 0;
    let res = labelPass(mask, W, H, rgb, tol2);
    minArea = minArea | 0;
    if (minArea > 1 && res.regionCount > 0) {
      const starts = res.starts;
      const pixels = res.pixels;
      let changed = false;
      for (let id = 1; id <= res.regionCount; id++) {
        if (starts[id] - starts[id - 1] >= minArea) continue;
        for (let i = starts[id - 1]; i < starts[id]; i++) {
          const v = pixels[i];
          mask[((v >>> 16) * W) + (v & 0xffff)] = 1;
        }
        changed = true;
      }
      if (changed) res = labelPass(mask, W, H, rgb, tol2);
    }
    return res;
  }

  /* ---------------- 生成填色图层（含扩边） ----------------
   * colors[p] = 0 表示未上色，否则 0xRRGGBB。
   */
  let bleedScratch = null;
  let edgeRegionScratch = null;

  /* 单个像素的立体光影着色：与油漆桶填色共用同一套算法。 */
  function shadeColor(rgb, L, M, strength) {
    rgb = rgb >>> 0;
    let r = (rgb >> 16) & 255;
    let g = (rgb >> 8) & 255;
    let b = rgb & 255;
    const rel = (L - M) / (M + 0.18);
    const abs = Math.pow((L + 0.04) / 0.66, 0.7) - 1;
    const diff = rel * 0.25 + abs * 0.75;
    let f = 1 + strength * diff;
    if (f < 0.5) f = 0.5; else if (f > 1.55) f = 1.55;
    r *= f;
    g *= f;
    b *= f;
    if (diff > 0) {
      let hi = (diff / (1 - M + 0.08)) * strength * 0.35;
      if (hi > 0.6) hi = 0.6;
      r += (255 - r) * hi;
      g += (255 - g) * hi;
      b += (255 - b) * hi;
    }
    r = r > 255 ? 255 : r | 0;
    g = g > 255 ? 255 : g | 0;
    b = b > 255 ? 255 : b | 0;
    return ((r << 16) | (g << 8) | b) >>> 0;
  }

  function paintFills(img, labels, colors, mask, W, H, expand, preview, regionCount, opts) {
    opts = opts || {};
    const N = W * H;
    const d = img.data;
    d.fill(0);

    if (preview) {
      const alpha = opts.previewAlpha == null ? 255 : opts.previewAlpha;
      const pal = new Uint32Array(regionCount + 1);
      for (let id = 1; id <= regionCount; id++) {
        pal[id] = hslToRgb((id * 0.61803398875) % 1, 0.55, 0.82);
      }
      for (let p = 0, k = 0; p < N; p++, k += 4) {
        const c = pal[labels[p]];
        if (c) {
          d[k] = (c >> 16) & 255;
          d[k + 1] = (c >> 8) & 255;
          d[k + 2] = c & 255;
          d[k + 3] = alpha;
        }
      }
      return true;
    }

    const shaded = !!opts.shaded;
    let hasPaint = false;
    const gray = opts.gray;
    const mean = opts.regionMean;
    const strength = clamp(opts.strength == null ? 0.75 : opts.strength, 0, 1.5);
    const globalRef = 0.62;
    let absShade = null;
    if (shaded && gray) {
      // 预计算 256 级绝对明暗系数，避免每个像素都做 pow
      absShade = new Float32Array(256);
      for (let i = 0; i < 256; i++) {
        const L = i / 255;
        absShade[i] = Math.pow((L + 0.04) / (globalRef + 0.04), 0.7) - 1;
      }
    }

    for (let p = 0, k = 0; p < N; p++, k += 4) {
      const c = colors[p];
      if (c === 0 || labels[p] === 0) continue;
      hasPaint = true;

      let r = (c >> 16) & 255;
      let g = (c >> 8) & 255;
      let b = c & 255;

      if (shaded && gray && mean) {
        // 同时参考“整张图的中间亮度”和“该区域平均亮度”：
        // 前者保证深色区域整体变暗（不会因为整块都在阴影里就填成亮色），
        // 后者保留区域内部的高光/阴影对比。
        const L = gray[p] / 255;
        const M = mean[labels[p]] / 255;
        const rel = (L - M) / (M + 0.18);
        const abs = absShade ? absShade[gray[p]] : 0;
        const diff = rel * 0.25 + abs * 0.75;
        let f = 1 + strength * diff;
        if (f < 0.5) f = 0.5; else if (f > 1.55) f = 1.55;
        r *= f;
        g *= f;
        b *= f;

        // 高光处向白色混一点，金属/深色件不会变成死黑
        if (diff > 0) {
          let hi = (diff / (1 - M + 0.08)) * strength * 0.35;
          if (hi > 0.6) hi = 0.6;
          r += (255 - r) * hi;
          g += (255 - g) * hi;
          b += (255 - b) * hi;
        }
        r = r > 255 ? 255 : r | 0;
        g = g > 255 ? 255 : g | 0;
        b = b > 255 ? 255 : b | 0;
      }

      d[k] = r;
      d[k + 1] = g;
      d[k + 2] = b;
      d[k + 3] = (c >>> 24) || 255;
    }

    expand = expand | 0;
    if (expand <= 0 || !hasPaint) return hasPaint;

    if (!bleedScratch || bleedScratch.length !== N) bleedScratch = new Uint8Array(N);
    const lv = bleedScratch;
    lv.fill(0);

    let eReg = null;
    if (opts.lightEdge) {
      if (!edgeRegionScratch || edgeRegionScratch.length !== N) edgeRegionScratch = new Int32Array(N);
      eReg = edgeRegionScratch;
    }

    for (let pass = 1; pass <= expand; pass++) {
      let changed = false;
      for (let y = 1; y < H - 1; y++) {
        const row = y * W;
        for (let x = 1; x < W - 1; x++) {
          const p = row + x;
          if (!mask[p] || lv[p] !== 0) continue;
          const k = p << 2;
          if (d[k + 3] !== 0) continue;

          let src = -1;
          for (let oy = -1; oy <= 1 && src < 0; oy++) {
            const rr = p + oy * W;
            for (let ox = -1; ox <= 1; ox++) {
              if (!ox && !oy) continue;
              const q = rr + ox;
              // 同一轮新填的像素不作为种子，避免颜色沿一个方向“拖尾”
              if (lv[q] < pass && d[(q << 2) + 3] !== 0) { src = q; break; }
            }
          }
          if (src >= 0 && opts.lightEdge && gray && mean && eReg) {
            // 只把颜色扩进浅色边缘，保留深色面板线
            let sl = labels[src];
            if (!sl) sl = eReg[src];
            if (!sl || gray[p] < mean[sl] * 0.6) src = -1;
          }
          if (src >= 0) {
            const sk = src << 2;
            d[k] = d[sk];
            d[k + 1] = d[sk + 1];
            d[k + 2] = d[sk + 2];
            d[k + 3] = d[sk + 3];
            lv[p] = pass;
            if (eReg) eReg[p] = labels[src] || eReg[src] || 0;
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
    return hasPaint;
  }

  /* ---------------- 区域轮廓（悬停高亮用） ---------------- */
  function boundary(labels, pixels, start, end, W, H) {
    const out = [];
    for (let i = start; i < end; i++) {
      const v = pixels[i];
      const x = v & 0xffff;
      const y = v >>> 16;
      const p = y * W + x;
      const id = labels[p];
      if (
        x === 0 || labels[p - 1] !== id ||
        x === W - 1 || labels[p + 1] !== id ||
        y === 0 || labels[p - W] !== id ||
        y === H - 1 || labels[p + W] !== id
      ) {
        out.push((y << 16) | x);
      }
    }
    return Uint32Array.from(out);
  }

  /* ---------------- 线条图层 ---------------- */
  function buildLineImage(mask, gray, W, H) {
    const N = W * H;
    const img = new ImageData(W, H);
    const d = img.data;
    for (let p = 0, k = 0; p < N; p++, k += 4) {
      if (!mask[p]) continue;
      const dark = 255 - gray[p];
      d[k] = 20;
      d[k + 1] = 24;
      d[k + 2] = 32;
      d[k + 3] = 205 + ((dark * 50 / 255) | 0);
    }
    return img;
  }

  function measureSegmentation(labels, mask, W, H, regionCount) {
    const counts = new Uint32Array((regionCount | 0) + 1);
    let backgroundPixels = 0;
    for (let p = 0; p < W * H; p++) {
      const id = labels[p] | 0;
      if (!id || (mask && mask[p])) backgroundPixels++;
      else if (id < counts.length) counts[id]++;
    }
    let nonEmptyRegions = 0;
    for (let id = 1; id < counts.length; id++) if (counts[id]) nonEmptyRegions++;
    return { regionCount: regionCount | 0, nonEmptyRegions: nonEmptyRegions, backgroundPixels: backgroundPixels, regionSizes: counts };
  }

  /* ---------------- 工具 ---------------- */
  function hslToRgb(h, s, l) {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hue = function (t) {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    const r = Math.round(hue(h + 1 / 3) * 255);
    const g = Math.round(hue(h) * 255);
    const b = Math.round(hue(h - 1 / 3) * 255);
    return (r << 16) | (g << 8) | b;
  }

  global.Vision = {
    toGray: toGray,
    blur: blur,
    blurRGB: blurRGB,
    luma: luma,
    colorfulness: colorfulness,
    buildMask: buildMask,
    backgroundMask: backgroundMask,
    segment: segment,
    paintFills: paintFills,
    shadeColor: shadeColor,
    boundary: boundary,
    buildLineImage: buildLineImage,
    measureSegmentation: measureSegmentation
  };
})(typeof window !== 'undefined' ? window : self);
