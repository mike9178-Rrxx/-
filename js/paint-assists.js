/* Local, uncommitted geometry for the hand-painted detail layer. */
(function () {
  'use strict';
  const FLAT_RGB = 0x01000000;
  const $ = id => document.getElementById(id);

  function intersect(a, b) {
    const x0 = Math.max(a.x0, b.x0), y0 = Math.max(a.y0, b.y0);
    const x1 = Math.min(a.x1, b.x1), y1 = Math.min(a.y1, b.y1);
    return x0 <= x1 && y0 <= y1 ? { x0, y0, x1, y1 } : null;
  }

  function boundsOf(points, pad) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const { x, y } of points) {
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    return { x0: Math.floor(x0 - pad), y0: Math.floor(y0 - pad),
      x1: Math.ceil(x1 + pad), y1: Math.ceil(y1 + pad) };
  }

  function create({ state: s, view, drawingWeight, drawingBounds, brushShade, renderBrushRect,
    drawPathOnCtx, penDraftPath, canAllocateProjectBytes, makeCanvas, pushHistory, setColor, markProjectDirty, requestRender, toast }) {
    const bar = $('assistBar'), mode = $('assistMode'), primary = $('assistA'), secondary = $('assistB');
    const strength = $('assistStrength'), scale = $('assistScale'), angle = $('assistAngle');
    const text = $('assistText'), light = $('assistLighting');
    const apply = $('assistApply'), cancelButton = $('assistCancel');
    let draft = null, patch = null, png = null, sourceGeneration = 0;
    let dragMask = null, fastCanvas = null;
    let previewSample = 1, budgetLimited = false;
    const hints = {
      tape: '拖出胶带边缘 · 反向拖动换边 · Shift 吸附 15°',
      gradient: '从主色拖向副色 · 重新拖动可调整方向',
      decal: '选择透明 PNG · 拖动定位',
      text: '输入文字后点击放置 · 拖动定位'
    };

    function update() {
      bar.hidden = !s.img || s.tool !== 'assist';
      primary.value = s.color;
      primary.parentElement.classList.toggle('assist-transparent', s.transparent);
      primary.title = s.transparent ? '当前主色为透明，点击选择颜色' : '主色';
      for (const control of bar.querySelectorAll('[data-assist]')) {
        control.hidden = !control.dataset.assist.split(' ').includes(mode.value);
      }
      for (const [input, suffix] of [[strength, '%'], [scale, '%'], [angle, '°']]) {
        input.nextElementSibling.value = input.value + suffix;
      }
      const ready = draft && (draft.center || (draft.end && Math.hypot(draft.end.x - draft.start.x, draft.end.y - draft.start.y) >= 1));
      apply.disabled = !ready || (mode.value === 'text' && !text.value.trim()) || Number(strength.value) <= 0;
      cancelButton.disabled = !draft;
      $('assistHint').textContent = hints[mode.value];
    }

    function invalidate() {
      patch = null;
      previewSample = 1;
      budgetLimited = false;
      update();
      requestRender();
    }

    function settings() {
      return { mode: mode.value, secondary: secondary.value, tapeSide: $('assistTapeSide').value, snap: $('assistSnap').checked,
        lighting: light.checked, scale: Number(scale.value), angle: Number(angle.value), strength: Number(strength.value),
        penPurpose: $('penPurpose').value, penMode: s.pen?.mode || 'curve', penAutoClose: s.pen?.autoClose !== false };
    }

    function restore(saved) {
      if (!saved || typeof saved !== 'object') return;
      if (Object.hasOwn(hints, saved.mode)) mode.value = saved.mode;
      if (/^#[0-9a-f]{6}$/i.test(saved.secondary)) secondary.value = saved.secondary;
      if (['paint','keep'].includes(saved.tapeSide)) $('assistTapeSide').value = saved.tapeSide;
      if (['boundary','detail'].includes(saved.penPurpose)) $('penPurpose').value = saved.penPurpose;
      if (s.pen && ['line','curve','rect','ellipse','arc'].includes(saved.penMode)) s.pen.mode = saved.penMode;
      if (s.pen && typeof saved.penAutoClose === 'boolean') s.pen.autoClose = saved.penAutoClose;
      if (typeof saved.snap === 'boolean') $('assistSnap').checked = saved.snap;
      if (typeof saved.lighting === 'boolean') light.checked = saved.lighting;
      for (const [key, input] of [['scale', scale], ['angle', angle], ['strength', strength]]) {
        if (Number.isFinite(saved[key])) input.value = Math.max(Number(input.min), Math.min(Number(input.max), saved[key]));
      }
      primary.value = s.color;
      invalidate();
    }

    function cancel() {
      if (s.drag?.type === 'assist') {
        const id = s.drag.pointerId;
        s.drag = null;
        if (view.hasPointerCapture(id)) view.releasePointerCapture(id);
      }
      sourceGeneration++;
      draft = null;
      dragMask = fastCanvas = null;
      invalidate();
    }

    function imageRange() {
      let rect = drawingBounds();
      if (rect && s.selMask && s.selPoints.length) rect = intersect(rect, boundsOf(s.selPoints, 1));
      return rect;
    }

    function centerMark() {
      const box = imageRange();
      if (!box) return;
      draft = { center: { x: (box.x0 + box.x1 + 1) / 2, y: (box.y0 + box.y1 + 1) / 2 } };
      invalidate();
    }

    async function loadDecal(file) {
      if (!file || !s.img || s.tool !== 'assist' || mode.value !== 'decal') return;
      const generation = ++sourceGeneration;
      try {
        const header = new Uint8Array(await file.slice(0, 24).arrayBuffer());
        if (header.length !== 24 || ![137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => value === header[i])) {
          throw new Error('请选择 PNG 图片');
        }
        const size = new DataView(header.buffer), width = size.getUint32(16), height = size.getUint32(20);
        if (generation !== sourceGeneration) return;
        if (!width || !height || !canAllocateProjectBytes(width * height * 4)) {
          toast('原尺寸贴花超过当前内存预算，请缩小贴花后导入');
          return;
        }
        const bitmap = await createImageBitmap(file);
        if (generation !== sourceGeneration) { bitmap.close(); return; }
        if (png) png.close();
        png = bitmap;
        scale.value = 100;
        angle.value = 0;
        centerMark();
      } catch (error) {
        if (generation === sourceGeneration) toast(error.message === '请选择 PNG 图片' ? error.message : '贴花图片读取失败');
      }
    }

    function reset(legacyProject) {
      cancel();
      if (png) png.close();
      png = null;
      if (legacyProject) restore(defaults);
    }

    function start(event, point) {
      if (event.button !== 0) return;
      const xy = { x: point.x, y: point.y };
      const decal = mode.value === 'text' || mode.value === 'decal';
      if (mode.value === 'decal' && !png) { toast('先选择本地 PNG 贴花'); return; }
      if (mode.value === 'text' && !text.value.trim()) { text.focus(); return; }
      // A drag keeps the initial grab point. A click anywhere else repositions the mark.
      const previous = draft;
      let offset = { x: 0, y: 0 };
      if (decal && draft?.center) {
        const mark = markGeometry();
        const dx = xy.x - draft.center.x, dy = xy.y - draft.center.y;
        const localX = dx * Math.cos(mark.rad) + dy * Math.sin(mark.rad);
        const localY = dy * Math.cos(mark.rad) - dx * Math.sin(mark.rad);
        if (Math.abs(localX) <= mark.width / 2 && Math.abs(localY) <= mark.height / 2) offset = { x: dx, y: dy };
      }
      draft = decal ? { center: { x: xy.x - offset.x, y: xy.y - offset.y } } : { start: xy, end: xy };
      s.drag = { type: 'assist', pointerId: event.pointerId, previous, offset };
      view.setPointerCapture(event.pointerId);
      invalidate();
    }

    function move(event, point) {
      if (!draft || event.pointerId !== s.drag?.pointerId) return;
      if (draft.center) {
        draft.center = { x: point.x - s.drag.offset.x, y: point.y - s.drag.offset.y };
      } else {
        const start = draft.start, dx = point.x - start.x, dy = point.y - start.y;
        if (event.shiftKey || (mode.value === 'tape' && $('assistSnap').checked)) {
          const direction = Math.round(Math.atan2(dy, dx) / (Math.PI / 12)) * Math.PI / 12;
          const length = Math.hypot(dx, dy);
          draft.end = { x: start.x + length * Math.cos(direction), y: start.y + length * Math.sin(direction) };
        } else draft.end = { x: point.x, y: point.y };
      }
      invalidate();
    }

    function end(event, point) {
      if (event.pointerId !== s.drag?.pointerId) return;
      if (event.type === 'pointerup') move(event, point);
      else draft = s.drag.previous;
      s.drag = null;
      dragMask = fastCanvas = null;
      if (view.hasPointerCapture(event.pointerId)) view.releasePointerCapture(event.pointerId);
      invalidate();
    }

    const measure = makeCanvas(1, 1).getContext('2d');
    function markGeometry() {
      const factor = Number(scale.value) / 100;
      const rad = Number(angle.value) * Math.PI / 180;
      let width, height, font;
      if (mode.value === 'decal') {
        const initial = Math.min(1, s.W * .42 / png.width, s.H * .42 / png.height);
        width = png.width * initial * factor; height = png.height * initial * factor;
      } else {
        const pixels = Math.max(8, Math.min(s.W, s.H) * .12) * factor;
        font = 'bold ' + pixels + 'px "Segoe UI", "Microsoft YaHei", sans-serif';
        measure.font = font;
        width = measure.measureText(text.value.trim()).width + 2;
        height = pixels * 1.45;
      }
      const a = Math.abs(Math.cos(rad)), b = Math.abs(Math.sin(rad));
      const hw = (a * width + b * height) / 2, hh = (b * width + a * height) / 2;
      const c = draft.center;
      return { width, height, rad, font, bounds: { x0: Math.floor(c.x - hw - 1), x1: Math.ceil(c.x + hw + 1),
        y0: Math.floor(c.y - hh - 1), y1: Math.ceil(c.y + hh + 1) } };
    }

    function raster(rect, paint, preserve, sample = 1) {
      if (!rect) return null;
      const w = rect.x1 - rect.x0 + 1, h = rect.y1 - rect.y0 + 1;
      const pixels = Math.ceil(w / sample) * Math.ceil(h / sample);
      if (!canAllocateProjectBytes(pixels * 13)) {
        budgetLimited = true;
        $('assistHint').textContent = '预览超过内存预算，请缩小绘画范围';
        return null;
      }
      const canvas = makeCanvas(Math.ceil(w / sample), Math.ceil(h / sample));
      const g = canvas.getContext('2d', { willReadFrequently: true });
      g.scale(canvas.width / w, canvas.height / h);
      g.translate(-rect.x0, -rect.y0);
      paint(g, rect, w, h);
      return { rect, w, h, canvas, g, preserve };
    }

    function draftRaster(sample = 1) {
      if (!draft || apply.disabled) return null;
      const box = imageRange();
      if (!box) return null;
      if (draft.center) {
        const mark = markGeometry();
        return raster(intersect(box, mark.bounds), g => {
          g.translate(draft.center.x, draft.center.y);
          g.rotate(mark.rad);
          if (mode.value === 'decal') g.drawImage(png, -mark.width / 2, -mark.height / 2, mark.width, mark.height);
          else {
            g.font = mark.font; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = s.transparent ? 'transparent' : primary.value;
            g.fillText(text.value.trim(), 0, 0);
          }
        }, 'default', sample);
      }
      const a = draft.start, b = draft.end, gradientMode = mode.value === 'gradient';
      return raster(box, (g, rect, w, h) => {
        let fill;
        if (gradientMode) {
          fill = g.createLinearGradient(a.x, a.y, b.x, b.y);
        } else {
          const len = Math.hypot(b.x - a.x, b.y - a.y);
          const nx = (a.y - b.y) / (2 * len), ny = (b.x - a.x) / (2 * len);
          fill = g.createLinearGradient(a.x - nx, a.y - ny, a.x + nx, a.y + ny);
        }
        fill.addColorStop(0, s.transparent ? 'transparent' : primary.value);
        fill.addColorStop(1, !gradientMode && $('assistTapeSide').value === 'keep' ? 'transparent' : secondary.value);
        g.fillStyle = fill;
        g.fillRect(rect.x0, rect.y0, w, h);
      }, gradientMode ? light.checked ? 'lit' : 'flat' : 'default', sample);
    }

    // Store the unshaded base whenever both paints follow the same lighting.
    // Mixed lighting needs the already-visible RGB, flagged in the existing Uint32 layer.
    function compositeBase(base, old, oldWeight, alpha, p) {
      if (!oldWeight) return base;
      let flag = base & FLAT_RGB;
      if ((old & FLAT_RGB) !== flag) {
        base = brushShade(base, p);
        old = brushShade(old, p);
        flag = FLAT_RGB;
      }
      const mix = oldWeight / (alpha + oldWeight);
      const channel = shift => {
        const incoming = (base >>> shift) & 255;
        return Math.round(incoming + (((old >>> shift) & 255) - incoming) * mix);
      };
      return flag | (channel(16) << 16) | (channel(8) << 8) | channel(0);
    }

    function buildPatch(raw, opacity) {
      if (!raw) return null;
      const { rect, w, h } = raw, pixels = raw.g.getImageData(0, 0, w, h), data = pixels.data;
      let count = 0;
      const bases = new Uint32Array(w * h), alphas = new Uint8Array(w * h);
      let x0 = s.W, y0 = s.H, x1 = -1, y1 = -1;
      for (let y = rect.y0, i = 0; y <= rect.y1; y++) {
        for (let x = rect.x0, p = y * s.W + x; x <= rect.x1; x++, p++, i++) {
          const k = i * 4, a = data[k + 3] / 255 * opacity * drawingWeight(p);
          const oldAlpha = s.brushAlpha[p], oldBase = s.brushBase[p];
          let nextAlpha = oldAlpha, nextBase = oldBase;
          if (a > 0) {
            let rgb = (data[k] << 16) | (data[k + 1] << 8) | data[k + 2];
            if (raw.preserve === 'flat') rgb |= FLAT_RGB;
            else if (raw.preserve === 'lit' && s.renderMode === 'flat' && s.gray) {
              rgb = FLAT_RGB | Vision.shadeColor(rgb, s.gray[p] / 255, .62, s.shading);
            }
            const oldWeight = (oldAlpha / 255) * (1 - a);
            nextAlpha = Math.round((a + oldWeight) * 255);
            nextBase = nextAlpha ? compositeBase(rgb, oldBase, oldWeight, a, p) : oldBase;
          }
          bases[i] = nextBase; alphas[i] = nextAlpha;
          if (nextAlpha !== oldAlpha || nextBase !== oldBase) {
            ++count;
            x0 = Math.min(x0, x); x1 = Math.max(x1, x);
            y0 = Math.min(y0, y); y1 = Math.max(y1, y);
          }
          data[k + 3] = nextAlpha;
          if (!nextAlpha) continue;
          const visible = brushShade(nextBase, p);
          data[k] = (visible >> 16) & 255;
          data[k + 1] = (visible >> 8) & 255;
          data[k + 2] = visible & 255;
        }
      }
      raw.g.putImageData(pixels, 0, 0);
      return { canvas: raw.canvas, rect, w, h, count, bases, alphas, dirty: { x0, y0, x1, y1 } };
    }

    function currentPatch() {
      if (!draft) return null;
      // The user can adjust a range or layer lighting while the tool stays open.
      const key = [s.drawingRange, s.selMask, s.focusRegion, s.focusMode, s.labels, s.history.at(-1), s.shading, s.renderMode, s.colorAlpha, s.transparent];
      if (!patch || key.some((value, i) => value !== patch.key[i])) {
        patch = null;
        patch = { key, result: buildPatch(draftRaster(), Number(strength.value) / 100 * s.colorAlpha) };
      }
      return patch.result;
    }

    // While moving a large area, sample the lighting at screen scale. Apply the
    // original full-resolution mask, including feathered edges and holes, last.
    function dragPreview() {
      if (s.drag?.type !== 'assist' || !draft.end || apply.disabled) return null;
      const rect = imageRange();
      if (!rect) return null;
      const w = rect.x1 - rect.x0 + 1, h = rect.y1 - rect.y0 + 1;
      if (w * h < 450000) return null;
      const lit = (mode.value === 'gradient' && light.checked) || (mode.value === 'tape' && s.renderMode === '3d');
      const sample = lit ? Math.max(1, Math.ceil(Math.sqrt(w * h / 110000))) : 1;
      const masked = s.drawingRange || s.selMask || (s.focusMode && s.focusRegion);
      const newMask = masked && (!dragMask || dragMask.range !== s.drawingRange || dragMask.sel !== s.selMask ||
        dragMask.focus !== s.focusRegion || dragMask.enabled !== s.focusMode || dragMask.labels !== s.labels);
      const newCanvas = !fastCanvas || fastCanvas.width !== w || fastCanvas.height !== h;
      const temporaryBytes = 4 * w * h * (Number(newCanvas) + (newMask ? 2 : 0));
      if (!canAllocateProjectBytes(temporaryBytes + 13 * Math.ceil(w / sample) * Math.ceil(h / sample))) {
        budgetLimited = true;
        $('assistHint').textContent = '预览超过内存预算，请缩小绘画范围';
        return null;
      }
      previewSample = sample;
      if (sample > 1) $('assistHint').textContent = '拖动明暗预览 1/' + sample + ' · 松手恢复全精度';
      const raw = draftRaster(sample);
      if (!raw) return null;
      const { canvas, g } = raw;
      if (lit && s.gray) {
        const pixels = g.getImageData(0, 0, canvas.width, canvas.height), data = pixels.data;
        for (let y = 0, i = 0; y < canvas.height; y++) {
          const row = (rect.y0 + Math.floor((y + .5) * h / canvas.height)) * s.W + rect.x0;
          for (let x = 0; x < canvas.width; x++, i += 4) {
            const p = row + Math.floor((x + .5) * w / canvas.width);
            const rgb = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
            const shaded = s.renderMode === '3d' ? brushShade(rgb, p) : Vision.shadeColor(rgb, s.gray[p] / 255, .62, s.shading);
            data[i] = (shaded >> 16) & 255; data[i + 1] = (shaded >> 8) & 255; data[i + 2] = shaded & 255;
          }
        }
        g.putImageData(pixels, 0, 0);
      }
      if (newCanvas) fastCanvas = makeCanvas(w, h);
      const paint = fastCanvas.getContext('2d');
      paint.globalCompositeOperation = 'copy';
      paint.globalAlpha = Number(strength.value) / 100 * s.colorAlpha;
      paint.drawImage(canvas, 0, 0, w, h);
      paint.globalAlpha = 1;
      if (masked) {
        if (newMask) {
          const mask = makeCanvas(w, h), context = mask.getContext('2d'), data = context.createImageData(w, h);
          for (let y = rect.y0, i = 3; y <= rect.y1; y++) {
            for (let x = rect.x0, p = y * s.W + x; x <= rect.x1; x++, p++, i += 4) data.data[i] = Math.round(255 * drawingWeight(p));
          }
          context.putImageData(data, 0, 0);
          dragMask = { range: s.drawingRange, sel: s.selMask, focus: s.focusRegion, enabled: s.focusMode, labels: s.labels, mask };
        }
        paint.globalCompositeOperation = 'destination-in';
        paint.drawImage(dragMask.mask, 0, 0);
      }
      paint.globalCompositeOperation = 'destination-over';
      paint.drawImage(s.brushCanvas, rect.x0, rect.y0, w, h, 0, 0, w, h);
      paint.globalCompositeOperation = 'source-over';
      return { canvas: fastCanvas, rect, w, h, count: 1 };
    }

    function writePatch(result) {
      if (!result?.count) {
        toast(budgetLimited ? '当前操作超出内存预算，请缩小绘图范围' : '当前范围内没有新笔迹');
        return false;
      }
      const transient = result === patch?.result ? 0 : result.w * result.h * 9;
      if (!canAllocateProjectBytes(transient + result.count * 14)) { toast('当前操作超出内存预算，请缩小绘图范围'); return false; }
      const n = result.count;
      const entry = { type: 'paint', idx: new Uint32Array(n), oldBase: new Uint32Array(n), oldAlpha: new Uint8Array(n),
        newBase: new Uint32Array(n), newAlpha: new Uint8Array(n) };
      const r = result.dirty;
      for (let y = r.y0, j = 0; y <= r.y1; y++) {
        let i = (y - result.rect.y0) * result.w + r.x0 - result.rect.x0;
        for (let x = r.x0, p = y * s.W + x; x <= r.x1; x++, i++, p++) {
          if (s.brushBase[p] === result.bases[i] && s.brushAlpha[p] === result.alphas[i]) continue;
          entry.idx[j] = p; entry.oldBase[j] = s.brushBase[p]; entry.oldAlpha[j] = s.brushAlpha[p];
          entry.newBase[j] = s.brushBase[p] = result.bases[i];
          entry.newAlpha[j] = s.brushAlpha[p] = result.alphas[i];
          j++;
        }
      }
      renderBrushRect(r.x0, r.y0, r.x1, r.y1);
      pushHistory(entry);
      requestRender();
      return true;
    }

    function confirm() {
      if (s.tool !== 'assist' || s.drag || s.processing || apply.disabled) return;
      if (writePatch(currentPatch())) cancel();
    }

    function decorativePatch(samples, closed, width, color) {
      const range = imageRange();
      if (!range || samples.length < 2) return null;
      const box = intersect(range, boundsOf(samples, width / 2 + 1));
      const raw = raster(box, g => drawPathOnCtx(g, samples, width, closed, color), 'default');
      return buildPatch(raw, s.colorAlpha);
    }

    function decoration(samples, closed, width, color) {
      writePatch(decorativePatch(samples, closed, width, color));
    }

    function drawPreview(ctx, x, y, w, h) {
      let result;
      if (s.tool === 'assist' && draft) result = dragPreview() || currentPatch();
      else if (s.tool === 'pen' && $('penPurpose').value === 'detail') {
        const path = penDraftPath();
        if (path) result = decorativePatch(path.samples, path.closed, s.lineWidth, s.penColor);
      }
      if (!result?.count) return false;
      const r = result.rect, dx = x + r.x0 * w / s.W, dy = y + r.y0 * h / s.H;
      const dw = result.w * w / s.W, dh = result.h * h / s.H;
      ctx.save();
      ctx.beginPath(); ctx.rect(x, y, w, h); ctx.rect(dx, dy, dw, dh);
      ctx.clip('evenodd');
      ctx.drawImage(s.brushCanvas, x, y, w, h);
      ctx.restore();
      ctx.drawImage(result.canvas, dx, dy, dw, dh);
      return true;
    }

    function drawGuide(ctx) {
      if (s.tool !== 'assist' || !draft?.end) return;
      const a = draft.start, b = draft.end;
      ctx.save();
      ctx.translate(s.panX, s.panY); ctx.scale(s.zoom, s.zoom);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = '#18202c'; ctx.lineWidth = 3 / s.zoom; ctx.stroke();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1 / s.zoom; ctx.setLineDash([4 / s.zoom, 4 / s.zoom]); ctx.stroke();
      ctx.setLineDash([]);
      for (const [pt, color] of [[a, primary.value], [b, secondary.value]]) {
        ctx.beginPath(); ctx.arc(pt.x, pt.y, 3.5 / s.zoom, 0, 2 * Math.PI);
        ctx.fillStyle = color; ctx.fill(); ctx.stroke();
      }
      ctx.restore();
    }

    mode.addEventListener('change', () => {
      cancel();
      if (mode.value === 'decal' && png) centerMark();
    });
    for (const input of [secondary, strength, scale, angle, light, text, $('assistTapeSide')]) {
      input.addEventListener('input', invalidate);
    }
    primary.addEventListener('input', () => setColor(primary.value));
    bar.addEventListener('change', e => {
      if (e.target !== text && e.target !== $('assistFile')) markProjectDirty('调整分色与贴花参数');
    });
    $('assistFileBtn').addEventListener('click', () => $('assistFile').click());
    $('assistFile').addEventListener('change', event => {
      const file = event.target.files[0];
      event.target.value = '';
      loadDecal(file);
    });
    apply.addEventListener('click', confirm);
    cancelButton.addEventListener('click', cancel);
    function useColor(color) {
      primary.value = color;
      if (s.tool === 'assist' || draft) invalidate();
    }
    function memoryBytes() {
      const bitmapBytes = bitmap => bitmap ? bitmap.width * bitmap.height * 4 : 0;
      const cached = patch?.result;
      return bitmapBytes(png) + bitmapBytes(fastCanvas) + bitmapBytes(dragMask?.mask) + (cached ? cached.w * cached.h * 9 : 0);
    }
    function diagnostics() {
      const result = patch?.result;
      return { mode: mode.value, pending: !!draft, previewScale: 1 / previewSample, previewSample,
        previewBounds: result ? { ...result.rect } : null, memoryBytes: memoryBytes() };
    }
    const defaults = settings();
    return { update, start, move, end, cancel, reset, decoration, drawPreview, drawGuide, settings, restore, useColor, diagnostics, memoryBytes,
      pending: () => !!draft, confirm };
  }
  window.PaintAssists = { create };
})();
