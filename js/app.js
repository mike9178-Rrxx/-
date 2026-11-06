/* ============================================================
 * app.js — 涂装工坊 主程序
 * ============================================================ */
(function () {
  'use strict';

  const MAX_DIM = 2000;          // 处理分辨率上限（长边）
  const BARRIER = 0;

  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const clamp = (v, a, b) => (v < a ? a : (v > b ? b : v));
  const debounce = (fn, ms) => {
    let t = 0;
    return function () {
      const args = arguments;
      clearTimeout(t);
      t = setTimeout(() => fn.apply(null, args), ms);
    };
  };

  /* ===================== 状态 ===================== */
  const S = {
    img: null,
    name: '',
    W: 0, H: 0, origW: 0, origH: 0,

    srcCanvas: null, srcData: null, gray: null, guideCanvas: null,
    rgb: null, grayBlur: null, regionMean: null,
    mask: null, labels: null, pixels: null, starts: null, regionCount: 0,
    colors: null,

    fillCanvas: null, fillCtx: null, fillImage: null,
    lineCanvas: null, lineCtx: null,

    brushCanvas: null, brushCtx: null, brushImage: null,
    brushBase: null, brushAlpha: null,

    // Selective Recolor / ColorRangeRecolor 图层
    recolorCanvas: null, recolorCtx: null, recolorImage: null,
    recolorPreviewCanvas: null, recolorPreviewCtx: null, recolorPreviewImage: null,
    recolorOutline: null,
    recolorOutlineCount: 0,
    recolor: {
      target: null,           // 取色点颜色 0xRRGGBB；null = 尚未取色
      targetHex: '',
      tolerance: 40,
      coverage: 70,           // 覆盖力度：同色亮部/暗部的收入程度
      restrict: false,        // Restrict To Region / Localized Color Clusters
      picking: false,
      mode: 'pick',           // pick | rect | lasso
      weights: null,          // Color Range Selection 结果
      count: 0,
      showRange: true,        // 显示 Color Range Selection 线框
      maskPending: false,     // 容差 / 选区变化后，旧线框尚未重算完
      previewOn: false,       // 只有显式预览后才更新改色预览层
      previewCount: 0,
      dirty: false,           // recolorCanvas 是否已修改过原图
      status: '尚未拾取颜色',
      statusKind: ''
    },

    renderMode: 'flat',          // flat = 平涂线稿；3d = 保留光影改色
    shading: 0.75,
    manualOnly: false,
    protectBg: false,
    bgMask: null,

    zoom: 1, panX: 0, panY: 0, userZoomed: false,

    tool: 'fill',
    color: '#f2f2f2',
    colorAlpha: 1,
    transparent: false,
    brushSize: 10,
    lineWidth: 8,
    penColor: '#141821',
    pen: null,
    penPaths: [],
    penId: 0,
    penCanvas: null,
    penCtx: null,
    expand: 1,

    showGuide: true,
    showLines: true,
    showRegions: false,
    transparentExport: false,

    compareLocked: false,
    compareHold: false,
    focusMode: false,
    focusRegion: 0,
    focusCanvas: null, focusCtx: null, focusImage: null,
    selMask: null, selPoints: [], selKind: '', selMode: 'rect',
    brushOpacity: 1,
    brushHardness: 0.75,

    params: { sensitivity: 55, dark: 45, thickness: 1, smooth: 1, colorTol: 30 },

    history: [],
    redo: [],
    historyBytes: 0,

    processing: false,
    pending: null,
    pendingFill: null,
    pendingProjectRestore: null,
    projectName: '',
    projectDirty: false,
    projectSavedAt: '',
    autosaveTimer: 0,
    autosaveBusy: false,
    autosaveDraft: null,
    autosaveRevision: 0,
    autosaveWritePromise: null,
    autosaveQueued: false,
    restoreInProgress: false,
    runtimeBytes: 0,
    memoryBudgetBytes: 512 * 1024 * 1024,
    pipelineCancelReason: '',
    projectOpenGen: 0,

    hoverLabel: 0,
    boundaryCache: new Map(),
    recents: [],

    pointer: { x: 0, y: 0, inside: false },
    drag: null,
    fillGroup: null,
    spaceDown: false
  };

  /* ===================== DOM ===================== */
  const view = $('#view');
  const vctx = view.getContext('2d');
  let viewW = 0, viewH = 0, dpr = 1;
  let renderQueued = false;
  let pipelineGen = 0;
  let loadGen = 0;
  let segmentWorker = null;
  let workerDisabled = false;
  let workerRequest = 0;
  const workerJobs = new Map();

  // file:// 对 Worker 的限制因浏览器而异，失败时保留同步处理。
  function segmentAsync(input, generation) {
    if (workerDisabled || !window.Worker) return Promise.resolve(segmentLocal(input));
    return new Promise(function (resolve, reject) {
      const fallback = function () {
        workerDisabled = true;
        if (segmentWorker) segmentWorker.terminate();
        segmentWorker = null;
        for (const job of workerJobs.values()) {
          clearTimeout(job.timer);
          try { job.resolve(segmentLocal(job.input)); }
          catch (error) { job.reject(error); }
        }
        workerJobs.clear();
      };
      try {
        if (!segmentWorker) {
          segmentWorker = new Worker('js/segment-worker.js');
          segmentWorker.onerror = function (event) { event.preventDefault(); fallback(); };
          segmentWorker.onmessage = function (event) {
            const job = workerJobs.get(event.data.id);
            if (!job) return;
            if (event.data.error) { fallback(); return; }
            clearTimeout(job.timer);
            workerJobs.delete(event.data.id);
          if (job.generation !== pipelineGen) job.resolve({ cancelled: true });
          else job.resolve(event.data.result);
          };
        }
        const id = ++workerRequest;
        workerJobs.set(id, { resolve: resolve, reject: reject, input: input, generation: generation, timer: setTimeout(fallback, 30000) });
        segmentWorker.postMessage({ id: id, input: input });
      } catch (error) {
        if (workerJobs.size) fallback();
        else { workerDisabled = true; resolve(segmentLocal(input)); }
      }
    });
  }

  function segmentLocal(input) {
    let mask = input.mask;
    const bgMask = input.protectBg
      ? Vision.backgroundMask(mask, input.rgb, input.W, input.H, input.manualOnly ? 999 : 4) : null;
    if (bgMask) {
      mask = new Uint8Array(mask);
      for (let p = 0; p < mask.length; p++) if (bgMask[p]) mask[p] = 1;
    }
    return { bgMask: bgMask, seg: Vision.segment(mask, input.rgb, input.W, input.H, input.minArea, input.colorTol) };
  }

  const el = {
    stage: $('#stage'),
    empty: $('#empty'),
    drop: $('#dropOverlay'),
    busy: $('#busy'),
    busyText: $('#busyText'),
    toast: $('#toast'),
    badge: $('#toolBadge'),

    openBtn: $('#openBtn'),
    sampleBtn: $('#sampleBtn'),
    exportBtn: $('#exportBtn'),
    saveProjectBtn: $('#saveProjectBtn'),
    openProjectBtn: $('#openProjectBtn'),
    emptyOpen: $('#emptyOpen'),
    emptySample: $('#emptySample'),
    fileInput: $('#fileInput'),
    projectInput: $('#projectInput'),
    projectDirtyDot: $('#projectDirtyDot'),
    recoveryNotice: $('#recoveryNotice'),
    recoveryTitle: $('#recoveryTitle'),
    recoveryText: $('#recoveryText'),
    restoreProjectBtn: $('#restoreProjectBtn'),
    dismissRecoveryBtn: $('#dismissRecoveryBtn'),

    zoomOut: $('#zoomOut'),
    zoomIn: $('#zoomIn'),
    zoomFit: $('#zoomFit'),
    zoomLabel: $('#zoomLabel'),

    tools: $$('.tool[data-tool]'),
    railUndo: $('#railUndo'),
    railRedo: $('#railRedo'),
    railBrush: $('#railBrush'),

    compareBtn: $('#compareBtn'),
    compareBadge: $('#compareBadge'),
    chkFocus: $('#chkFocus'),
    selBar: $('#selBar'),
    selRect: $('#selRect'),
    selLasso: $('#selLasso'),
    selClear: $('#selClear'),

    penBar: $('#penBar'),
    penModeLine: $('#penModeLine'),
    penModeCurve: $('#penModeCurve'),
    penGeom: $('#penGeom'),
    penWidth: $('#penWidth'),
    penWidthVal: $('#penWidthVal'),
    penColor: $('#penColor'),
    penHint: $('#penBar .pen-hint'),
    penAutoClose: $('#penAutoClose'),
    penClose: $('#penClose'),
    penFinish: $('#penFinish'),
    penCancel: $('#penCancel'),
    brushBar: $('#brushBar'),
    brushBarTitle: $('#brushBarTitle'),
    brushBarHint: $('#brushBarHint'),
    paintSize: $('#paintSize'),
    paintSizeVal: $('#paintSizeVal'),
    brushOpacity: $('#brushOpacity'),
    brushOpacityVal: $('#brushOpacityVal'),
    brushHardness: $('#brushHardness'),
    brushHardnessVal: $('#brushHardnessVal'),
    brushSize: $('#brushSize'),
    brushSizeVal: $('#brushSizeVal'),
    currentSwatch: $('#currentSwatch'),
    hexInput: $('#hexInput'),
    colorInput: $('#colorInput'),
    colorAlpha: $('#colorAlpha'),
    colorAlphaVal: $('#colorAlphaVal'),
    transparentBtn: $('#transparentBtn'),
    palette: $('#palette'),
    recents: $('#recents'),
    recentsLabel: $('#recentsLabel'),

    recolorPickBtn: $('#recolorPickBtn'),
    recolorTargetSwatch: $('#recolorTargetSwatch'),
    recolorTargetHex: $('#recolorTargetHex'),
    recolorTargetHint: $('#recolorTargetHint'),
    recolorTolerance: $('#recolorTolerance'),
    recolorToleranceVal: $('#recolorToleranceVal'),
    recolorCoverage: $('#recolorCoverage'),
    recolorCoverageVal: $('#recolorCoverageVal'),
    chkRecolorRestrict: $('#chkRecolorRestrict'),
    chkRecolorRange: $('#chkRecolorRange'),
    recolorStatus: $('#recolorStatus'),
    recolorPreviewBtn: $('#recolorPreviewBtn'),
    recolorApplyBtn: $('#recolorApplyBtn'),
    recolorResetBtn: $('#recolorResetBtn'),
    recolorBar: $('#recolorBar'),
    recolorModePick: $('#recolorModePick'),
    recolorModeRect: $('#recolorModeRect'),
    recolorModeLasso: $('#recolorModeLasso'),
    recolorRegionClear: $('#recolorRegionClear'),
    recolorPreviewBtnBar: $('#recolorPreviewBtnBar'),
    recolorApplyBtnBar: $('#recolorApplyBtnBar'),
    recolorBarInfo: $('#recolorBarInfo'),

    presetLineart: $('#presetLineart'),
    presetPhoto: $('#presetPhoto'),
    sensitivity: $('#sensitivity'),
    sensVal: $('#sensVal'),
    thickness: $('#thickness'),
    thickVal: $('#thickVal'),
    smooth: $('#smooth'),
    smoothVal: $('#smoothVal'),
    dark: $('#dark'),
    darkVal: $('#darkVal'),
    colorTol: $('#colorTol'),
    colorTolVal: $('#colorTolVal'),

    mode3d: $('#mode3d'),
    modeFlat: $('#modeFlat'),
    shading: $('#shading'),
    shadingVal: $('#shadingVal'),
    shadingField: $('#shadingField'),
    modeHint: $('#modeHint'),
    linesLabel: $('#linesLabel'),
    guideCheck: $('#guideCheck'),
    transparentCheck: $('#transparentCheck'),
    chkManual: $('#chkManual'),
    autoDetectBody: $('#autoDetectBody'),
    manualHint: $('#manualHint'),

    chkGuide: $('#chkGuide'),
    chkLines: $('#chkLines'),
    chkRegions: $('#chkRegions'),
    chkFocus: $('#chkFocus'),
    chkProtect: $('#chkProtect'),
    chkTransparent: $('#chkTransparent'),    expand: $('#expand'),
    expandVal: $('#expandVal'),

    clearBtn: $('#clearBtn'),
    rerunBtn: $('#rerunBtn'),

    statSize: $('#statSize'),
    statRegions: $('#statRegions'),
    statZoom: $('#statZoom')
  };

  /* ===================== 工具函数 ===================== */
  const PRESETS = [
    '#ffffff', '#f2f2f2', '#c8cbd0', '#9aa0a8', '#6c737d', '#414852', '#252a31', '#101216', '#d9dde2',
    '#123a6b', '#1c4f9c', '#2f7fd0', '#5ab4e8', '#0f6e6e', '#2e9c8a', '#c8102e', '#e8474f', '#f2a7b3',
    '#f2c200', '#ff8a3d', '#c9a227', '#8a5a2b', '#2e7d4f', '#7ac142', '#6d4fa1', '#b58ad6', '#a9b7c6'
  ];

  const PRESET_LINEART = { sensitivity: 55, dark: 45, thickness: 1, smooth: 1, colorTol: 30 };
  const PRESET_3D = { sensitivity: 55, dark: 35, thickness: 0, smooth: 2, colorTol: 18 };
  const PEN_CLOSE_PX = 28;

  function packColor(rgb, alpha) {
    const a = alpha == null ? 255 : clamp(Math.round(alpha), 0, 255);
    return ((a << 24) | (rgb & 0xffffff)) >>> 0;
  }

  function hexToRgb(hex) {
    hex = normalizeHex(hex).slice(1);
    return parseInt(hex, 16);
  }

  function rgbToHex(rgb) {
    return '#' + ((rgb | 0) & 0xffffff).toString(16).padStart(6, '0');
  }

  function normalizeHex(hex) {
    let h = String(hex == null ? '' : hex).trim().replace(/^#/, '');
    if (/^[0-9a-f]{3}$/i.test(h)) h = h.split('').map(c => c + c).join('');
    if (!/^[0-9a-f]{6}$/i.test(h)) return '#f2f2f2';
    return '#' + h.toLowerCase();
  }

  function toast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.toast.classList.remove('show'), 2100);
  }

  /* ===================== 工程保存 / 自动恢复 ===================== */
  const PROJECT_AUTOSAVE_DB = 'gundam-paint-lab';
  const PROJECT_AUTOSAVE_STORE = 'drafts';
  const PROJECT_AUTOSAVE_KEY = 'latest';
  const PROJECT_AUTOSAVE_LOCAL_KEY = 'gundam-paint-lab:latest';
  const HISTORY_LIMIT = 150 * 1024 * 1024;

  function estimateHistoryBytes(history) {
    if (!Array.isArray(history)) return 0;
    let total = 0;
    for (let i = 0; i < history.length; i++) {
      try { total += entryBytes(history[i]); } catch (error) { /* 忽略损坏条目 */ }
    }
    return total;
  }

  function estimateImageBytes(width, height) {
    const pixels = Math.max(0, (width | 0) * (height | 0));
    // 当前管线的像素数组、ImageData 和画布后备存储的保守上限。
    return pixels * 80;
  }

  function estimateRuntimeBytes() {
    if (!S.img || !S.W || !S.H) return 0;
    let total = 0;
    const views = [
      S.srcData && S.srcData.data, S.gray, S.rgb && S.rgb.r, S.rgb && S.rgb.g, S.rgb && S.rgb.b,
      S.grayBlur, S.regionMean, S.mask, S.labels, S.pixels, S.starts, S.bgMask, S.colors,
      S.fillImage && S.fillImage.data, S.brushImage && S.brushImage.data, S.brushBase, S.brushAlpha,
      S.focusImage && S.focusImage.data, S.recolorImage && S.recolorImage.data,
      S.recolorPreviewImage && S.recolorPreviewImage.data, S.selMask
    ];
    for (let i = 0; i < views.length; i++) if (views[i] && typeof views[i].byteLength === 'number') total += views[i].byteLength;
    const canvases = [S.srcCanvas, S.fillCanvas, S.lineCanvas, S.brushCanvas, S.focusCanvas, S.penCanvas, S.recolorCanvas, S.recolorPreviewCanvas];
    for (let i = 0; i < canvases.length; i++) if (canvases[i]) total += canvases[i].width * canvases[i].height * 4;
    total += estimateHistoryBytes(S.history) + estimateHistoryBytes(S.redo);
    S.runtimeBytes = total;
    return total;
  }

  function canAllocateProjectBytes(extraBytes) {
    const extra = Math.max(0, Number(extraBytes) || 0);
    return estimateRuntimeBytes() + extra <= S.memoryBudgetBytes;
  }

  function cancelPendingPipeline(reason) {
    pipelineGen++;
    S.pipelineCancelReason = reason || 'cancelled';
    S.pending = null;
    S.pendingFill = null;
    S.pendingProjectRestore = null;
    S.restoreInProgress = false;
    S.processing = false;
    for (const job of workerJobs.values()) {
      clearTimeout(job.timer);
      try { job.resolve({ cancelled: true }); } catch (error) { /* ignore */ }
    }
    workerJobs.clear();
    if (segmentWorker) {
      segmentWorker.terminate();
      segmentWorker = null;
    }
    showBusy(false);
    updateHistoryUI();
  }

  function typedArrayTypeName(view) {
    return view && view.constructor && view.constructor.name;
  }

  function encodeProjectArray(view) {
    if (!view) return null;
    return { type: typedArrayTypeName(view), data: ProjectPersistence.encodeBytes(view) };
  }

  function encodedByteLength(text) {
    if (typeof text !== 'string' || !text || text.length % 4 !== 0) throw new Error('工程 base64 数据无效');
    const padding = text.endsWith('==') ? 2 : (text.endsWith('=') ? 1 : 0);
    return Math.floor(text.length * 3 / 4) - padding;
  }

  function decodeProjectArray(value, expectedLength) {
    if (!value) return null;
    const types = { Uint8Array: Uint8Array, Uint32Array: Uint32Array, Int32Array: Int32Array, Float32Array: Float32Array };
    const Type = types[value.type];
    if (!Type || typeof value.data !== 'string') throw new Error('工程数组类型或数据无效');
    const bytes = encodedByteLength(value.data);
    if (bytes > 64 * 1024 * 1024) throw new Error('工程数组超过单层内存限制');
    if (expectedLength != null && bytes !== expectedLength * Type.BYTES_PER_ELEMENT) throw new Error('工程数组尺寸无效');
    return ProjectPersistence.decodeBytes(value.data, Type);
  }

  function validateProjectArray(value, expectedLength) {
    if (!value) return 0;
    const sizes = { Uint8Array: 1, Uint32Array: 4, Int32Array: 4, Float32Array: 4 };
    const elementBytes = sizes[value.type];
    if (!elementBytes || typeof value.data !== 'string') throw new Error('工程数组类型或数据无效');
    const bytes = encodedByteLength(value.data);
    if (bytes > 64 * 1024 * 1024 || (expectedLength != null && bytes !== expectedLength * elementBytes)) throw new Error('工程数组尺寸无效');
    return bytes;
  }

  function serializeHistoryEntry(entry) {
    const out = { type: entry.type };
    ['idx', 'old', 'value', 'new', 'oldBase', 'oldAlpha', 'newBase', 'newAlpha', 'colorIdx', 'colorOld', 'brushIdx', 'brushOldBase', 'brushOldAlpha', 'path'].forEach(function (key) {
      if (entry[key] == null) return;
      out[key] = ArrayBuffer.isView(entry[key]) ? encodeProjectArray(entry[key]) : entry[key];
    });
    if (entry.patches) out.patches = entry.patches.map(serializeHistoryEntry);
    return out;
  }

  function deserializeHistoryEntry(entry) {
    const out = { type: entry.type };
    ['idx', 'old', 'new', 'oldBase', 'oldAlpha', 'newBase', 'newAlpha', 'colorIdx', 'colorOld', 'brushIdx', 'brushOldBase', 'brushOldAlpha'].forEach(function (key) {
      if (entry[key] != null) out[key] = decodeProjectArray(entry[key]);
    });
    if (entry.value != null) out.value = entry.value;
    if (entry.path) out.path = entry.path;
    if (entry.patches) out.patches = entry.patches.map(deserializeHistoryEntry);
    return out;
  }

  function validateSerializedHistory(list) {
    (list || []).forEach(function (entry) {
      let decoded;
      try { decoded = deserializeHistoryEntry(entry); } catch (error) { throw new Error('工程历史记录无效'); }
      const required = function (key) {
        if (!decoded[key] || typeof decoded[key].byteLength !== 'number') throw new Error('工程历史记录无效');
      };
      if (entry.type === 'recolor') { required('idx'); required('old'); required('new'); }
      else if (entry.type === 'color') { required('idx'); required('old'); if (!Number.isFinite(decoded.value)) throw new Error('工程历史记录无效'); }
      else if (entry.type === 'colorGroup') {
        if (!Array.isArray(decoded.patches)) throw new Error('工程历史记录无效');
        decoded.patches.forEach(function (patch) { if (!patch.idx || !patch.old) throw new Error('工程历史记录无效'); });
      } else if (entry.type === 'paint') {
        ['idx', 'oldBase', 'oldAlpha', 'newBase', 'newAlpha'].forEach(required);
      } else if (entry.type === 'clearAll') {
        if (decoded.colorIdx) { required('colorIdx'); required('colorOld'); }
        if (decoded.brushIdx) { required('brushIdx'); required('brushOldBase'); required('brushOldAlpha'); }
      } else if (entry.type === 'mask' || entry.type === 'pen') {
        required('idx'); required('old');
      } else {
        throw new Error('工程历史记录类型无效');
      }
      try { entryBytes(decoded); } catch (error) { throw new Error('工程历史记录无效'); }
    });
  }

  function normalizeRestoredHistory(list) {
    const history = [];
    let bytes = 0;
    for (let i = 0; i < list.length; i++) {
      let entry;
      try { entry = deserializeHistoryEntry(list[i]); }
      catch (error) { continue; }
      const size = entryBytes(entry);
      if (size > HISTORY_LIMIT) continue;
      history.push(entry);
      bytes += size;
      while (history.length > 60 || bytes > HISTORY_LIMIT) {
        bytes -= entryBytes(history.shift());
      }
    }
    return { history: history, bytes: bytes };
  }

  function collectProjectSnapshot() {
    if (!S.img || !S.srcCanvas || !S.srcData) throw new Error('当前没有可保存的图片');
    if (!canAllocateProjectBytes(Math.max(8 * 1024 * 1024, Math.ceil(estimateRuntimeBytes() * 0.35)))) {
      throw new Error('工程快照所需内存超过当前预算');
    }
    const source = {
      dataURL: ProjectPersistence.canvasToDataURL(S.srcCanvas),
      width: S.W,
      height: S.H,
      originalWidth: S.origW,
      originalHeight: S.origH,
      name: S.name
    };
    const settings = {
      renderMode: S.renderMode,
      shading: S.shading,
      manualOnly: S.manualOnly,
      protectBg: S.protectBg,
      params: Object.assign({}, S.params),
      showGuide: S.showGuide,
      showLines: S.showLines,
      showRegions: S.showRegions,
      transparentExport: S.transparentExport,
      expand: S.expand,
      brushSize: S.brushSize,
      lineWidth: S.lineWidth,
      penColor: S.penColor,
      color: S.color,
      colorAlpha: S.colorAlpha,
      transparent: S.transparent,
      brushOpacity: S.brushOpacity,
      brushHardness: S.brushHardness,
      focusMode: S.focusMode,
      focusRegion: S.focusRegion,
      selMode: S.selMode,
      recolor: { tolerance: S.recolor.tolerance, coverage: S.recolor.coverage, restrict: S.recolor.restrict, dirty: S.recolor.dirty },
      redoHistory: S.redo.map(serializeHistoryEntry)
    };
    const layers = {
      colors: encodeProjectArray(S.colors),
      brushBase: encodeProjectArray(S.brushBase),
      brushAlpha: encodeProjectArray(S.brushAlpha),
      mask: encodeProjectArray(S.mask),
      recolorDataURL: S.recolorCanvas ? ProjectPersistence.canvasToDataURL(S.recolorCanvas) : '',
      recolorDirty: !!S.recolor.dirty
    };
    const selection = {
      mask: encodeProjectArray(S.selMask),
      points: Array.isArray(S.selPoints) ? S.selPoints.map(function (point) { return { x: point.x, y: point.y }; }) : [],
      kind: S.selKind,
      mode: S.selMode
    };
    return ProjectPersistence.create({
      name: S.projectName || S.name || '未命名工程',
      source: source,
      settings: settings,
      layers: layers,
      selection: selection,
      penPaths: (S.penPaths || []).map(function (path) { return JSON.parse(JSON.stringify(path)); }),
      history: S.history.map(serializeHistoryEntry)
    });
  }

  function updateProjectUI() {
    if (el.saveProjectBtn) el.saveProjectBtn.disabled = !S.img || S.processing || S.restoreInProgress;
    if (el.projectDirtyDot) el.projectDirtyDot.hidden = !S.projectDirty;
    if (S.projectDirty) document.title = (S.projectName || S.name || '未命名工程') + ' · 未保存 — 涂装工坊';
    else if (S.img) document.title = (S.projectName || S.name || '未命名工程') + ' — 涂装工坊';
  }

  function markProjectDirty(reason) {
    if (!S.img || S.restoreInProgress) return;
    S.projectDirty = true;
    S.autosaveRevision++;
    updateProjectUI();
    scheduleAutosave(reason || '编辑');
  }

  function markProjectSaved(savedAt) {
    S.projectDirty = false;
    S.projectSavedAt = savedAt || new Date().toISOString();
    updateProjectUI();
  }

  function openAutosaveDatabase(mode) {
    if (!window.indexedDB) return Promise.reject(new Error('IndexedDB unavailable'));
    return new Promise(function (resolve, reject) {
      let request;
      try { request = window.indexedDB.open(PROJECT_AUTOSAVE_DB, 1); }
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

  function readAutosaveDraft() {
    return openAutosaveDatabase('readonly').then(function (ctx) {
      return new Promise(function (resolve, reject) {
        const request = ctx.store.get(PROJECT_AUTOSAVE_KEY);
        let value = null;
        request.onsuccess = function () { value = request.result || null; };
        request.onerror = function () { reject(request.error || new Error('IndexedDB read failed')); };
        ctx.tx.oncomplete = function () { ctx.db.close(); resolve(value); };
        ctx.tx.onabort = function () { ctx.db.close(); reject(ctx.tx.error || new Error('IndexedDB read transaction aborted')); };
        ctx.tx.onerror = function () { ctx.db.close(); reject(ctx.tx.error || new Error('IndexedDB read transaction failed')); };
      });
    }).catch(function () {
      try {
        const raw = localStorage.getItem(PROJECT_AUTOSAVE_LOCAL_KEY);
        return raw ? JSON.parse(raw) : null;
      } catch (error) { return null; }
    });
  }

  function writeAutosaveDraft(project) {
    return openAutosaveDatabase('readwrite').then(function (ctx) {
      return new Promise(function (resolve, reject) {
        const request = ctx.store.put(project, PROJECT_AUTOSAVE_KEY);
        request.onerror = function () { reject(request.error || new Error('IndexedDB write failed')); };
        ctx.tx.oncomplete = function () { ctx.db.close(); resolve(); };
        ctx.tx.onabort = function () { ctx.db.close(); reject(ctx.tx.error || new Error('IndexedDB write transaction aborted')); };
        ctx.tx.onerror = function () { ctx.db.close(); reject(ctx.tx.error || new Error('IndexedDB write transaction failed')); };
      });
    }).catch(function () {
      const light = {
        format: project.format,
        version: project.version,
        savedAt: project.savedAt,
        name: project.name,
        source: project.source,
        settings: project.settings,
        layers: {},
        selection: {},
        penPaths: [],
        history: []
      };
      localStorage.setItem(PROJECT_AUTOSAVE_LOCAL_KEY, JSON.stringify(light));
    });
  }

  function scheduleAutosave() {
    clearTimeout(S.autosaveTimer);
    if (!S.img || S.restoreInProgress) return;
    S.autosaveTimer = setTimeout(function () {
      const save = function () {
        if (!S.img || !S.projectDirty) return;
        if (S.autosaveBusy) { S.autosaveQueued = true; return; }
        const revision = S.autosaveRevision;
        let project;
        try { project = collectProjectSnapshot(); }
        catch (error) { return; }
        S.autosaveBusy = true;
        const queued = (S.autosaveWritePromise || Promise.resolve()).then(function () {
          return writeAutosaveDraft(project);
        }).then(function () {
          S.autosaveDraft = project;
          if (S.autosaveRevision !== revision) S.autosaveQueued = true;
        }).catch(function () {
          toast('自动恢复保存失败，请手动保存工程');
        }).finally(function () {
          S.autosaveBusy = false;
          S.autosaveWritePromise = null;
          if (S.autosaveQueued) {
            S.autosaveQueued = false;
            scheduleAutosave();
          }
        });
        S.autosaveWritePromise = queued;
      };
      if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(save, { timeout: 500 });
      else setTimeout(save, 0);
    }, 1200);
  }

  function showRecoveryNotice(project) {
    if (!project || S.img || !el.recoveryNotice) return;
    S.autosaveDraft = project;
    el.recoveryTitle.textContent = '发现可恢复工程：' + (project.name || '未命名工程');
    el.recoveryText.textContent = '上次编辑内容保存在本机，恢复前不会覆盖当前图片。';
    el.recoveryNotice.hidden = false;
  }

  function hideRecoveryNotice() {
    if (el.recoveryNotice) el.recoveryNotice.hidden = true;
  }

  function checkAutosaveOnStartup() {
    readAutosaveDraft().then(function (project) {
      if (!S.img && project && project.format === 'gundam-paint-project' && project.source) showRecoveryNotice(project);
    });
  }

  function applyProjectSettings(settings) {
    settings = settings || {};
    if (settings.renderMode === 'flat' || settings.renderMode === '3d') S.renderMode = settings.renderMode;
    if (Number.isFinite(settings.shading)) S.shading = clamp(settings.shading, 0, 1);
    if (typeof settings.manualOnly === 'boolean') S.manualOnly = settings.manualOnly;
    if (typeof settings.protectBg === 'boolean') S.protectBg = settings.protectBg;
    if (settings.params && typeof settings.params === 'object') S.params = Object.assign({}, S.params, settings.params);
    ['showGuide', 'showLines', 'showRegions', 'transparentExport', 'focusMode'].forEach(function (key) {
      if (typeof settings[key] === 'boolean') S[key] = settings[key];
    });
    ['expand', 'brushSize', 'lineWidth'].forEach(function (key) {
      if (Number.isFinite(settings[key])) S[key] = settings[key];
    });
    if (typeof settings.penColor === 'string') S.penColor = normalizeHex(settings.penColor);
    if (typeof settings.color === 'string') S.color = normalizeHex(settings.color);
    if (Number.isFinite(settings.colorAlpha)) S.colorAlpha = clamp(settings.colorAlpha, 0, 1);
    if (typeof settings.transparent === 'boolean') S.transparent = settings.transparent;
    if (Number.isFinite(settings.brushOpacity)) S.brushOpacity = clamp(settings.brushOpacity, 0.05, 1);
    if (Number.isFinite(settings.brushHardness)) S.brushHardness = clamp(settings.brushHardness, 0, 1);
    if (typeof settings.focusRegion === 'number') S.focusRegion = settings.focusRegion | 0;
    if (settings.recolor && typeof settings.recolor === 'object') {
      if (Number.isFinite(settings.recolor.tolerance)) S.recolor.tolerance = clamp(settings.recolor.tolerance, 0, 100);
      if (Number.isFinite(settings.recolor.coverage)) S.recolor.coverage = clamp(settings.recolor.coverage, 0, 100);
      if (typeof settings.recolor.restrict === 'boolean') S.recolor.restrict = settings.recolor.restrict;
    }
  }

  async function restoreProjectSnapshot(project, gen) {
    ProjectPersistence.validate(project);
    if (!S.img || !S.srcData || !project.source || project.source.width !== S.W || project.source.height !== S.H) {
      throw new Error('工程尺寸与当前处理尺寸不一致');
    }
    const layers = project.layers || {};
    const colors = decodeProjectArray(layers.colors);
    const brushBase = decodeProjectArray(layers.brushBase);
    const brushAlpha = decodeProjectArray(layers.brushAlpha);
    const mask = decodeProjectArray(layers.mask);
    if (colors && colors.length !== S.W * S.H) throw new Error('工程填色层尺寸无效');
    if (brushBase && brushBase.length !== S.W * S.H) throw new Error('工程涂色层尺寸无效');
    if (brushAlpha && brushAlpha.length !== S.W * S.H) throw new Error('工程涂色透明度尺寸无效');
    if (mask && mask.length !== S.W * S.H) throw new Error('工程线条掩膜尺寸无效');
    const selection = project.selection || {};
    const selMask = decodeProjectArray(selection.mask);
    if (selMask && selMask.length !== S.W * S.H) throw new Error('工程选区尺寸无效');
    const restoredHistory = normalizeRestoredHistory(project.history || []);
    const redoList = project.settings && Array.isArray(project.settings.redoHistory) ? normalizeRestoredHistory(project.settings.redoHistory) : { history: [], bytes: 0 };
    let totalHistoryBytes = restoredHistory.bytes + redoList.bytes;
    const history = restoredHistory.history.slice();
    const redo = redoList.history.slice();
    while (totalHistoryBytes > HISTORY_LIMIT && redo.length) {
      totalHistoryBytes -= entryBytes(redo.shift());
    }
    while (totalHistoryBytes > HISTORY_LIMIT && history.length > 1) {
      totalHistoryBytes -= entryBytes(history.shift());
    }

    let restoredRecolorImage = null;
    if (layers.recolorDataURL) {
      restoredRecolorImage = await ProjectPersistence.dataURLToImage(layers.recolorDataURL);
    }

    if (gen !== pipelineGen) return;
    if (colors) S.colors = colors;
    if (brushBase) S.brushBase = brushBase;
    if (brushAlpha) S.brushAlpha = brushAlpha;
    if (mask) S.mask = mask;
    S.penPaths = Array.isArray(project.penPaths) ? project.penPaths.map(function (path) { return JSON.parse(JSON.stringify(path)); }) : [];
    S.penId = S.penPaths.reduce(function (max, path) { return Math.max(max, path.id | 0); }, 0);
    S.selMask = selMask;
    S.selPoints = Array.isArray(selection.points) ? selection.points.map(function (point) { return { x: +point.x || 0, y: +point.y || 0 }; }) : [];
    S.selKind = selection.kind || '';
    S.selMode = selection.mode === 'lasso' ? 'lasso' : 'rect';
    S.history = history;
    S.historyBytes = estimateHistoryBytes(history);
    S.redo = redo;

    clearRecolorPreviewLayers();
    clearRecolorOutline();
    if (restoredRecolorImage) {
      S.recolorCtx.clearRect(0, 0, S.W, S.H);
      S.recolorCtx.drawImage(restoredRecolorImage, 0, 0, S.W, S.H);
      S.recolorImage = S.recolorCtx.getImageData(0, 0, S.W, S.H);
    }
    S.recolor.dirty = !!layers.recolorDirty || !!(project.settings && project.settings.recolor && project.settings.recolor.dirty);
    S.recolor.target = null;
    S.recolor.targetHex = '';
    S.recolor.weights = null;
    S.recolor.count = 0;
    S.recolor.previewOn = false;
    S.recolor.previewCount = 0;
    S.recolor.mode = 'pick';
    S.recolor.maskPending = false;

    applyProjectSettings(project.settings);
    syncParamsUI();
    updateRecolorUI();
    updatePenBar();
    updateBrushBar();
    updateSelBar();
    if (S.mask) {
      S.lineCtx.putImageData(Vision.buildLineImage(S.mask, S.gray, S.W, S.H), 0, 0);
      drawStoredPensToLineCtx();
    }
    paintFills();
    rebuildBrushCanvas();
    rebuildFocusOverlay();
    S.projectName = project.name || S.name;
    S.projectSavedAt = project.savedAt || '';
    markProjectSaved(S.projectSavedAt);
    render();
    estimateRuntimeBytes();
    toast('工程已恢复：' + S.projectName);
  }

  async function openProjectFile(file) {
    if (!file) return;
    const generation = ++S.projectOpenGen;
    let project;
    try {
      const text = await file.text();
      project = ProjectPersistence.normalize(JSON.parse(text));
      if (!project.source) throw new Error('空工程没有可恢复的图片');
      validateProjectLayerPayload(project);
      const image = await ProjectPersistence.dataURLToImage(project.source.dataURL);
      if (project.layers && project.layers.recolorDataURL) await ProjectPersistence.dataURLToImage(project.layers.recolorDataURL);
      if (generation !== S.projectOpenGen) return;
      hideRecoveryNotice();
      ingest(image, project.source.name || project.name || '已打开工程', project);
    } catch (error) {
      if (generation === S.projectOpenGen) toast('工程打开失败：' + (error.message || '文件无效'));
    }
  }

  function validateProjectLayerPayload(project) {
    if (!project.source) return;
    const n = project.source.width * project.source.height;
    const layers = project.layers || {};
    let encodedBytes = 0;
    ['colors', 'brushBase', 'brushAlpha', 'mask'].forEach(function (key) {
      if (!layers[key]) return;
      encodedBytes += validateProjectArray(layers[key], n);
    });
    const selection = project.selection || {};
    if (selection.mask) {
      encodedBytes += validateProjectArray(selection.mask, n);
    }
    if (layers.recolorDataURL && typeof layers.recolorDataURL !== 'string') throw new Error('工程改色层无效');
    if (typeof project.source.dataURL === 'string') encodedBytes += Math.floor(project.source.dataURL.length * 3 / 4);
    if (typeof layers.recolorDataURL === 'string') encodedBytes += Math.floor(layers.recolorDataURL.length * 3 / 4);
    const historyBytes = function (entries) {
      let total = 0;
      (entries || []).forEach(function (entry) {
        ['idx', 'old', 'new', 'oldBase', 'oldAlpha', 'newBase', 'newAlpha', 'colorIdx', 'colorOld', 'brushIdx', 'brushOldBase', 'brushOldAlpha'].forEach(function (key) {
          if (entry[key]) total += encodedByteLength(entry[key].data);
        });
        (entry.patches || []).forEach(function (patch) { total += historyBytes([patch]); });
      });
      return total;
    };
    validateSerializedHistory(project.history);
    validateSerializedHistory(project.settings && project.settings.redoHistory);
    encodedBytes += historyBytes(project.history);
    encodedBytes += historyBytes(project.settings && project.settings.redoHistory);
    if (encodedBytes > S.memoryBudgetBytes) throw new Error('工程数据超过当前内存预算');
  }

  async function restoreAutosaveDraft() {
    const project = S.autosaveDraft;
    if (!project || S.img) return;
    const generation = ++S.projectOpenGen;
    try {
      const normalized = ProjectPersistence.normalize(project);
      if (!normalized.source) throw new Error('自动恢复记录没有图片');
      validateProjectLayerPayload(normalized);
      const image = await ProjectPersistence.dataURLToImage(normalized.source.dataURL);
      if (normalized.layers && normalized.layers.recolorDataURL) await ProjectPersistence.dataURLToImage(normalized.layers.recolorDataURL);
      if (generation !== S.projectOpenGen) return;
      hideRecoveryNotice();
      ingest(image, normalized.source.name || normalized.name || '自动恢复工程', normalized);
    } catch (error) {
      if (generation === S.projectOpenGen) {
        hideRecoveryNotice();
        toast('自动恢复失败：' + (error.message || '记录无效'));
      }
    }
  }

  async function saveProject() {
    if (!S.img || S.processing || S.restoreInProgress) return;
    try {
      const project = collectProjectSnapshot();
      const text = JSON.stringify(project);
      const blob = new Blob([text], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = (project.name || 'gundam-paint-project').replace(/[\\/:*?"<>|]+/g, '_') + '.gundam-paint.json';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      const revision = S.autosaveRevision;
      S.autosaveBusy = true;
      const write = (S.autosaveWritePromise || Promise.resolve()).then(function () {
        return writeAutosaveDraft(project);
      });
      S.autosaveWritePromise = write;
      await write;
      S.autosaveDraft = project;
      if (S.autosaveRevision === revision) markProjectSaved(project.savedAt);
      toast('工程已保存（' + S.W + ' × ' + S.H + '）');
    } catch (error) {
      toast('工程保存失败：' + (error.message || '无法写入文件'));
    } finally {
      S.autosaveBusy = false;
      S.autosaveWritePromise = null;
      if (S.autosaveQueued) {
        S.autosaveQueued = false;
        scheduleAutosave();
      }
    }
  }

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, w);
    c.height = Math.max(1, h);
    return c;
  }

  function paintRange(input) {
    const min = +input.min || 0;
    const max = +input.max || 100;
    const pct = ((+input.value - min) / (max - min)) * 100;
    input.style.background =
      'linear-gradient(90deg, var(--accent) 0%, var(--accent) ' + pct + '%, #242c3a ' + pct + '%, #242c3a 100%)';
  }

  function requestRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      render();
    });
  }

  /* ===================== 视图 / 渲染 ===================== */
  function resizeView() {
    const r = el.stage.getBoundingClientRect();
    const w = Math.max(1, Math.floor(r.width));
    const h = Math.max(1, Math.floor(r.height));
    const nextDpr = Math.min(2, window.devicePixelRatio || 1);
    if (w === viewW && h === viewH && dpr === nextDpr && view.width) return;
    viewW = w;
    viewH = h;
    dpr = nextDpr;
    view.width = Math.round(w * dpr);
    view.height = Math.round(h * dpr);
    view.style.width = w + 'px';
    view.style.height = h + 'px';
    if (S.img && !S.userZoomed) fitView();
    else render();
  }

  function fitView() {
    if (!S.img || !viewW || !viewH) {
      render();
      return;
    }
    const pad = 34;
    S.zoom = clamp(Math.min((viewW - pad * 2) / S.W, (viewH - pad * 2) / S.H), 0.02, 8);
    S.panX = (viewW - S.W * S.zoom) / 2;
    S.panY = (viewH - S.H * S.zoom) / 2;
    updateZoomLabel();
    render();
  }

  function zoomAt(z, cx, cy) {
    if (!S.img) return;
    const old = S.zoom;
    z = clamp(z, 0.02, 16);
    if (Math.abs(z - old) < 1e-6) return;
    const ix = (cx - S.panX) / old;
    const iy = (cy - S.panY) / old;
    S.zoom = z;
    S.panX = cx - ix * z;
    S.panY = cy - iy * z;
    S.userZoomed = true;
    updateZoomLabel();
    requestRender();
  }

  function updateZoomLabel() {
    const txt = S.img ? Math.round(S.zoom * 100) + '%' : '—';
    el.zoomLabel.textContent = txt;
    if (S.img) el.statZoom.textContent = '缩放 ' + txt;
    else el.statZoom.textContent = '—';
  }

  function compareActive() {
    return S.img && (S.compareLocked || S.compareHold);
  }

  function updateCompareUI() {
    const on = compareActive();
    el.compareBtn.classList.toggle('active', on);
    el.compareBtn.setAttribute('aria-pressed', String(on));
    el.compareBtn.disabled = !S.img;
    el.compareBadge.hidden = !on;
  }

  function rebuildFocusOverlay() {
    if (!S.focusCtx || !S.focusImage) return;
    const d = S.focusImage.data;
    d.fill(0);
    if (!S.focusMode || !S.focusRegion || !S.labels) {
      S.focusCtx.clearRect(0, 0, S.W, S.H);
      return;
    }
    const labels = S.labels;
    const focus = S.focusRegion;
    for (let p = 0, k = 0; p < labels.length; p++, k += 4) {
      if (labels[p] === focus) continue;
      d[k] = 7;
      d[k + 1] = 10;
      d[k + 2] = 16;
      d[k + 3] = 158;
    }
    S.focusCtx.putImageData(S.focusImage, 0, 0);
  }

  function setFocusRegion(id) {
    S.focusRegion = id | 0;
    rebuildFocusOverlay();
    render();
  }

  function render() {
    if (!viewW || !viewH) return;
    vctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    vctx.clearRect(0, 0, viewW, viewH);
    if (!S.img) return;

    const x = S.panX;
    const y = S.panY;
    const w = S.W * S.zoom;
    const h = S.H * S.zoom;

    vctx.save();
    vctx.shadowColor = 'rgba(0,0,0,.6)';
    vctx.shadowBlur = 26;
    vctx.shadowOffsetY = 7;
    vctx.fillStyle = '#ffffff';
    vctx.fillRect(x, y, w, h);
    vctx.restore();

    vctx.save();
    vctx.beginPath();
    vctx.rect(x, y, w, h);
    vctx.clip();
    vctx.imageSmoothingEnabled = S.zoom < 4;
    if (vctx.imageSmoothingQuality) vctx.imageSmoothingQuality = 'high';

    if (compareActive()) {
      if (S.srcCanvas) vctx.drawImage(S.srcCanvas, x, y, w, h);
      vctx.restore();
      return;
    }

    const is3d = S.renderMode === '3d';

    if (is3d) {
      // 立体改色：选择性改色底图（没有改色时就是原图）作为底，只替换已上色区域
      const base = S.recolorCanvas || S.guideCanvas;
      if (base) vctx.drawImage(base, x, y, w, h);
      // ColorRangeRecolor：显式预览的 Selective Color Transfer 结果
      if (S.recolor.weights && S.recolorPreviewCanvas) {
        vctx.drawImage(S.recolorPreviewCanvas, x, y, w, h);
      }
      if (S.fillCanvas) vctx.drawImage(S.fillCanvas, x, y, w, h);
      if (S.brushCanvas) vctx.drawImage(S.brushCanvas, x, y, w, h);
      if (S.showLines && S.lineCanvas) {
        vctx.globalAlpha = 0.38;
        vctx.drawImage(S.lineCanvas, x, y, w, h);
        vctx.globalAlpha = 1;
      }
      if (S.penCanvas) vctx.drawImage(S.penCanvas, x, y, w, h);
    } else {
      if (S.showGuide) {
        const base = S.recolorCanvas || S.guideCanvas;
        if (base) {
          vctx.globalAlpha = 0.34;
          vctx.drawImage(base, x, y, w, h);
          if (S.recolor.weights && S.recolorPreviewCanvas) {
            vctx.drawImage(S.recolorPreviewCanvas, x, y, w, h);
          }
          vctx.globalAlpha = 1;
        }
      }
      if (S.fillCanvas) vctx.drawImage(S.fillCanvas, x, y, w, h);
      if (S.brushCanvas) vctx.drawImage(S.brushCanvas, x, y, w, h);
      if (S.showLines && S.lineCanvas) vctx.drawImage(S.lineCanvas, x, y, w, h);
      if (S.penCanvas) vctx.drawImage(S.penCanvas, x, y, w, h);
    }
    drawRecolorOutline();
    if (S.focusMode && S.focusRegion && S.focusCanvas) {
      vctx.drawImage(S.focusCanvas, x, y, w, h);
    }
    vctx.restore();

    drawSelectionOverlay();
    if (S.tool === 'fill' && S.hoverLabel && !S.showRegions && S.labels && !S.manualOnly) {
      drawHoverBoundary();
    }
    drawBrushCursor();
    drawColorLoupe();
    if (S.tool === 'pen') drawPenPreview();
  }

  function getBoundary(id) {
    if (!S.labels || !S.starts || id <= 0) return null;
    if (S.boundaryCache.has(id)) return S.boundaryCache.get(id);
    const s = S.starts[id - 1];
    const e = S.starts[id];
    const pts = Vision.boundary(S.labels, S.pixels, s, e, S.W, S.H);
    if (S.boundaryCache.size > 80) {
      const first = S.boundaryCache.keys().next().value;
      S.boundaryCache.delete(first);
    }
    S.boundaryCache.set(id, pts);
    return pts;
  }

  function drawHoverBoundary() {
    const pts = getBoundary(S.hoverLabel);
    if (!pts || !pts.length) return;
    const z = S.zoom;
    const ox = S.panX;
    const oy = S.panY;
    const dot = clamp(z * 1.6, 1.6, 3.2);
    const step = pts.length > 90000 ? 2 : 1;

    vctx.save();
    vctx.fillStyle = 'rgba(255,138,61,.92)';
    vctx.beginPath();
    for (let i = 0; i < pts.length; i += step) {
      const v = pts[i];
      const px = v & 0xffff;
      const py = v >>> 16;
      vctx.rect(ox + px * z - dot / 2, oy + py * z - dot / 2, dot, dot);
    }
    vctx.fill();
    vctx.restore();
  }

  /* 取色放大镜：显示当前底图的真实像素，不参与导出。放大后仍按最近邻显示，
   * 让用户能避开面板线、高光边缘和压缩噪点，精确落在想取的材质区域。 */
  function drawColorLoupe() {
    if (!S.recolor || !S.recolor.picking || !S.recolorImage || !S.pointer.inside) return;
    const radius = 5;
    const size = 13;
    const cell = 10;
    const pad = 6;
    const total = size * cell + pad * 2;
    const cx = S.panX + S.pointer.x * S.zoom;
    const cy = S.panY + S.pointer.y * S.zoom;
    let lx = cx + 22;
    let ly = cy - total - 22;
    if (lx + total > viewW - 8) lx = cx - total - 22;
    if (ly < 8) ly = cy + 22;
    lx = clamp(lx, 8, Math.max(8, viewW - total - 8));
    ly = clamp(ly, 8, Math.max(8, viewH - total - 8));

    vctx.save();
    vctx.fillStyle = 'rgba(9,13,19,.96)';
    vctx.strokeStyle = 'rgba(255,255,255,.9)';
    vctx.lineWidth = 1;
    vctx.shadowColor = 'rgba(0,0,0,.5)';
    vctx.shadowBlur = 12;
    vctx.beginPath();
    vctx.roundRect(lx, ly, total, total, 8);
    vctx.fill();
    vctx.shadowBlur = 0;
    const d = S.recolorImage.data;
    for (let oy = -radius; oy <= radius; oy++) {
      for (let ox = -radius; ox <= radius; ox++) {
        const ix = clamp(Math.round(S.pointer.x) + ox, 0, S.W - 1);
        const iy = clamp(Math.round(S.pointer.y) + oy, 0, S.H - 1);
        const k = (iy * S.W + ix) * 4;
        vctx.fillStyle = `rgba(${d[k]},${d[k + 1]},${d[k + 2]},${(d[k + 3] || 255) / 255})`;
        vctx.fillRect(lx + pad + (ox + radius) * cell, ly + pad + (oy + radius) * cell, cell + .25, cell + .25);
      }
    }
    const mid = lx + pad + radius * cell;
    const midY = ly + pad + radius * cell;
    vctx.strokeStyle = '#ff8a3d';
    vctx.lineWidth = 2;
    vctx.strokeRect(mid + 1, midY + 1, cell - 2, cell - 2);
    const k = (clamp(Math.round(S.pointer.y), 0, S.H - 1) * S.W + clamp(Math.round(S.pointer.x), 0, S.W - 1)) * 4;
    const hex = rgbToHex((d[k] << 16) | (d[k + 1] << 8) | d[k + 2]).toUpperCase();
    vctx.font = '600 11px ui-monospace, Consolas, monospace';
    vctx.fillStyle = '#f2f5fa';
    vctx.fillText('#' + hex.slice(1), lx + pad, ly + total - 7);
    vctx.restore();
  }

  function drawBrushCursor() {
    if (S.recolor.picking) return;
    if ((S.tool !== 'brush' && S.tool !== 'paintbrush' && S.tool !== 'eraser') || !S.pointer.inside || !S.img) return;
    const r = Math.max(2, Math.max(1, S.brushSize / 2) * S.zoom);
    if (r < 1) return;
    const cx = S.panX + S.pointer.x * S.zoom;
    const cy = S.panY + S.pointer.y * S.zoom;
    vctx.save();
    if (S.tool === 'paintbrush' || S.tool === 'eraser') {
      vctx.globalAlpha = 0.28;
      vctx.fillStyle = S.tool === 'eraser' ? '#ffffff' : (S.transparent ? '#ffffff' : S.color);
      vctx.beginPath();
      vctx.arc(cx, cy, r, 0, Math.PI * 2);
      vctx.fill();
      vctx.globalAlpha = 1;
      if (S.tool === 'eraser') {
        vctx.beginPath();
        vctx.moveTo(cx - r * 0.55, cy + r * 0.55);
        vctx.lineTo(cx + r * 0.55, cy - r * 0.55);
        vctx.lineWidth = 1.4;
        vctx.strokeStyle = 'rgba(20,24,33,.8)';
        vctx.stroke();
      }
    }
    vctx.beginPath();
    vctx.arc(cx, cy, r, 0, Math.PI * 2);
    vctx.lineWidth = 3;
    vctx.strokeStyle = 'rgba(0,0,0,.55)';
    vctx.stroke();
    vctx.lineWidth = 1;
    vctx.strokeStyle = 'rgba(255,255,255,.95)';
    vctx.stroke();
    vctx.restore();
  }

  function drawSelectionOverlay() {
    let pts = S.selPoints;
    let closed = true;
    if (S.drag && S.drag.type === 'selRect') {
      pts = [
        { x: S.drag.x0, y: S.drag.y0 },
        { x: S.drag.x1, y: S.drag.y0 },
        { x: S.drag.x1, y: S.drag.y1 },
        { x: S.drag.x0, y: S.drag.y1 }
      ];
    } else if (S.drag && S.drag.type === 'selLasso') {
      pts = S.drag.points;
      closed = false;
    }
    if (!pts || pts.length < 2) return;
    const z = S.zoom, ox = S.panX, oy = S.panY;
    vctx.save();
    vctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const sx = ox + pts[i].x * z;
      const sy = oy + pts[i].y * z;
      if (i) vctx.lineTo(sx, sy); else vctx.moveTo(sx, sy);
    }
    if (closed) vctx.closePath();
    vctx.setLineDash([7, 5]);
    vctx.lineWidth = 3;
    vctx.strokeStyle = 'rgba(0,0,0,.62)';
    vctx.stroke();
    vctx.lineDashOffset = 6;
    vctx.lineWidth = 1;
    vctx.strokeStyle = 'rgba(255,255,255,.95)';
    vctx.stroke();
    vctx.restore();
  }

  function clearSelection(quiet) {
    S.selMask = null;
    S.selPoints = [];
    S.selKind = '';
    if (S.recolor.restrict) {
      S.recolor.restrict = false;
      updateRecolorUI();
      if (S.recolor.target != null) refreshRecolorSelection();
    }
    if (!quiet) toast('已清除选区');
    if (!quiet) markProjectDirty('清除选区');
    requestRender();
  }

  function applyRectSelection(x0, y0, x1, y1, quiet) {
    const ax = Math.min(x0, x1), bx = Math.max(x0, x1);
    const ay = Math.min(y0, y1), by = Math.max(y0, y1);
    x0 = clamp(Math.round(ax), 0, S.W - 1);
    x1 = clamp(Math.round(bx), 0, S.W - 1);
    y0 = clamp(Math.round(ay), 0, S.H - 1);
    y1 = clamp(Math.round(by), 0, S.H - 1);
    if (x1 <= x0 || y1 <= y0) {
      clearSelection(true);
      return;
    }
    const mask = new Uint8Array(S.W * S.H);
    for (let y = y0; y <= y1; y++) {
      const row = y * S.W;
      mask.fill(1, row + x0, row + x1 + 1);
    }
    S.selMask = mask;
    S.selKind = 'rect';
    S.selPoints = [
      { x: x0, y: y0 }, { x: x1 + 1, y: y0 },
      { x: x1 + 1, y: y1 + 1 }, { x: x0, y: y1 + 1 }
    ];
    if (!quiet) toast('选区已建立：填色 / 涂色笔只作用在选区内');
    if (!quiet) markProjectDirty('建立选区');
    onRecolorRegionChanged();
    requestRender();
  }

  function applyLassoSelection(points, quiet) {
    if (!points || points.length < 3) {
      clearSelection(true);
      return;
    }
    const c = makeCanvas(S.W, S.H);
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff';
    g.beginPath();
    for (let i = 0; i < points.length; i++) {
      if (i) g.lineTo(points[i].x, points[i].y);
      else g.moveTo(points[i].x, points[i].y);
    }
    g.closePath();
    g.fill();
    const data = g.getImageData(0, 0, S.W, S.H).data;
    const mask = new Uint8Array(S.W * S.H);
    let count = 0;
    for (let p = 0, k = 0; p < mask.length; p++, k += 4) {
      if (data[k + 3] > 0) {
        mask[p] = 1;
        count++;
      }
    }
    if (!count) {
      clearSelection(true);
      return;
    }
    S.selMask = mask;
    S.selKind = 'lasso';
    S.selPoints = points.map(function (p) { return { x: p.x, y: p.y }; });
    if (!quiet) toast('选区已建立：填色 / 涂色笔只作用在选区内');
    if (!quiet) markProjectDirty('建立选区');
    onRecolorRegionChanged();
    requestRender();
  }

  function finishRecolorRegion() {
    S.recolor.mode = 'pick';
    if (!S.selMask) {
      S.recolor.restrict = false;
      setRecolorStatus('区域为空：请重新拖动框选', 'warn');
      updateRecolorUI();
      applyCursor();
      return;
    }
    setRecolorStatus(S.recolor.target != null
      ? '区域已建立：正在重新计算颜色范围…'
      : '区域已建立：点击画面上的颜色生成线框');
    updateRecolorUI();
    applyCursor();
    toast('区域已建立：颜色范围只在区域内生效');
  }

  function updateSelBar() {
    const show = S.tool === 'select';
    el.selBar.hidden = !show;
    if (!show) return;
    el.selRect.classList.toggle('active', S.selMode === 'rect');
    el.selLasso.classList.toggle('active', S.selMode === 'lasso');
  }

  /* ===================== 识别流水线 ===================== */
  function runPipeline(opts) {
    opts = opts || {};
    if (!S.img) return;
    if (S.processing) {
      S.pending = Object.assign({}, S.pending, opts, { detect: opts.detect !== false || !!(S.pending && S.pending.detect !== false) });
      return;
    }
    S.processing = true;
    const gen = ++pipelineGen;
    showBusy(true, opts.message || '正在处理…');
    updateHistoryUI();

    setTimeout(async () => {
      if (gen !== pipelineGen) return;
      let err = null;
      try {
        await doPipeline(opts, gen);
        if (S.pendingProjectRestore && gen === pipelineGen && !S.pending) {
          const project = S.pendingProjectRestore;
          S.pendingProjectRestore = null;
          await restoreProjectSnapshot(project, gen);
          S.restoreInProgress = false;
          S.projectDirty = false;
          updateProjectUI();
        }
      } catch (ex) {
        console.error(ex);
        err = ex;
        S.pendingProjectRestore = null;
        S.restoreInProgress = false;
      }
      if (gen !== pipelineGen) return;
      S.processing = false;
      updateHistoryUI();
      if (S.pending) {
        const p = S.pending;
        S.pending = null;
        runPipeline(p);
      } else {
        showBusy(false);
        if (S.pendingFill && !err) {
          const pf = S.pendingFill;
          S.pendingFill = null;
          fillAt(pf.x, pf.y, pf.global, pf.erase);
        }
      }
      if (err) {
        S.pendingFill = null;
        toast('处理失败：' + (err.message || err));
      }
    }, 30);
  }

  function applyPenPathsToMask() {
    if (!S.penPaths || !S.penPaths.length) return;
    for (let i = 0; i < S.penPaths.length; i++) {
      const path = S.penPaths[i];
      const r = penMaskRadius(path.width);
      const dense = densifyPath(path.samples, Math.max(0.6, Math.min(1.5, path.width * 0.4)));
      for (let k = 0; k < dense.length; k++) {
        stampPenDisc(dense[k].x, dense[k].y, r, null, null);
      }
    }
  }

  async function doPipeline(opts, gen) {
    const W = S.W, H = S.H;

    if (S.manualOnly) {
      if (opts.detect !== false || !S.rgb || !S.mask) {
        S.rgb = Vision.blurRGB(S.srcData.data, W, H, S.params.smooth);
        S.grayBlur = Vision.luma(S.rgb);
        S.mask = new Uint8Array(W * H);
        applyPenPathsToMask();
      }
    } else if (opts.detect !== false || !S.rgb) {
      S.rgb = Vision.blurRGB(S.srcData.data, W, H, S.params.smooth);
      S.grayBlur = Vision.luma(S.rgb);
      S.mask = Vision.buildMask(S.grayBlur, W, H, S.params);
      applyPenPathsToMask();
    }
    if (!S.mask) return;

    const minArea = Math.max(S.renderMode === '3d' ? 10 : 6,
      Math.round(W * H * (S.renderMode === '3d' ? 0.000025 : 0.000008)));

    const result = await segmentAsync({
      mask: S.mask, rgb: S.rgb, W: W, H: H, minArea: minArea,
      protectBg: S.protectBg, manualOnly: S.manualOnly,
      colorTol: S.manualOnly ? 0 : S.params.colorTol
    }, gen);
    if (!result || result.cancelled) return;
    if (gen !== pipelineGen) return;
    // 有待处理的参数时不展示过期结果，也不提前执行排队填色。
    if (S.pending) return;
    S.bgMask = result.bgMask;
    const seg = result.seg;
    S.labels = seg.labels;
    S.pixels = seg.pixels;
    S.starts = seg.starts;
    S.regionCount = seg.regionCount;
    S.regionMean = computeRegionMean();
    S.boundaryCache.clear();
    S.hoverLabel = 0;
    // 分区编号会重新分配，旧编号不能继续代表原来的区域。
    S.focusRegion = 0;
    rebuildFocusOverlay();

    S.lineCtx.putImageData(Vision.buildLineImage(S.mask, S.gray, W, H), 0, 0);
    drawStoredPensToLineCtx();
    paintFills();
    rebuildBrushCanvas();
    updateStats();
    render();
    estimateRuntimeBytes();
  }

  function computeRegionMean() {
    const mean = new Float32Array(S.regionCount + 1);
    if (!S.regionCount || !S.grayBlur) return mean;
    const sums = new Float64Array(S.regionCount + 1);
    const counts = new Uint32Array(S.regionCount + 1);
    const g = S.grayBlur;
    const labels = S.labels;
    for (let p = 0; p < g.length; p++) {
      const id = labels[p];
      if (id) {
        sums[id] += g[p];
        counts[id]++;
      }
    }
    for (let id = 1; id <= S.regionCount; id++) {
      mean[id] = counts[id] ? sums[id] / counts[id] : 128;
    }
    return mean;
  }

  function paintFills() {
    if (!S.img || !S.labels) return;
    const is3d = S.renderMode === '3d';
    Vision.paintFills(
      S.fillImage, S.labels, S.colors, S.mask,
      S.W, S.H, S.manualOnly ? 0 : (is3d ? 1 : S.expand), S.showRegions, S.regionCount,
      {
        shaded: is3d,
        gray: S.gray,
        regionMean: S.regionMean,
        strength: S.shading,
        lightEdge: is3d,
        previewAlpha: is3d ? 130 : 255
      }
    );
    S.fillCtx.putImageData(S.fillImage, 0, 0);
  }

  /* 点击时按当前线条掩膜重新漫水，保证刚补的线立刻生效 */
  let floodSeen = null;
  let floodQueue = null;

  function floodAt(ix, iy) {
    const W = S.W, H = S.H, N = W * H;
    const p0 = iy * W + ix;
    if (S.mask[p0]) return null;
    if (S.protectBg && S.bgMask && S.bgMask[p0]) return null;
    if (!S.rgb) return null;
    if (!floodSeen || floodSeen.length !== N) {
      floodSeen = new Uint8Array(N);
      floodQueue = new Int32Array(N);
    }
    const seen = floodSeen;
    const queue = floodQueue;
    seen.fill(0);
    const rr = S.rgb.r, gg = S.rgb.g, bb = S.rgb.b;
    const tol2 = (!S.manualOnly && S.params.colorTol > 0) ? S.params.colorTol * S.params.colorTol : 0;
    const bg = S.protectBg ? S.bgMask : null;
    let head = 0, tail = 0;
    queue[tail++] = (iy << 16) | ix;
    seen[p0] = 1;

    while (head < tail) {
      const v = queue[head++];
      const x = v & 0xffff;
      const y = v >>> 16;
      const p = y * W + x;
      const pr = rr[p], pg = gg[p], pb = bb[p];

      if (x > 0) {
        const q = p - 1;
        if (!S.mask[q] && !seen[q] && !(bg && bg[q])) {
          if (tol2 <= 0) {
            seen[q] = 1; queue[tail++] = (y << 16) | (x - 1);
          } else {
            const dr = rr[q] - pr, dg = gg[q] - pg, db = bb[q] - pb;
            if (dr * dr + dg * dg + db * db <= tol2) {
              seen[q] = 1; queue[tail++] = (y << 16) | (x - 1);
            }
          }
        }
      }
      if (x < W - 1) {
        const q = p + 1;
        if (!S.mask[q] && !seen[q] && !(bg && bg[q])) {
          if (tol2 <= 0) {
            seen[q] = 1; queue[tail++] = (y << 16) | (x + 1);
          } else {
            const dr = rr[q] - pr, dg = gg[q] - pg, db = bb[q] - pb;
            if (dr * dr + dg * dg + db * db <= tol2) {
              seen[q] = 1; queue[tail++] = (y << 16) | (x + 1);
            }
          }
        }
      }
      if (y > 0) {
        const q = p - W;
        if (!S.mask[q] && !seen[q] && !(bg && bg[q])) {
          if (tol2 <= 0) {
            seen[q] = 1; queue[tail++] = ((y - 1) << 16) | x;
          } else {
            const dr = rr[q] - pr, dg = gg[q] - pg, db = bb[q] - pb;
            if (dr * dr + dg * dg + db * db <= tol2) {
              seen[q] = 1; queue[tail++] = ((y - 1) << 16) | x;
            }
          }
        }
      }
      if (y < H - 1) {
        const q = p + W;
        if (!S.mask[q] && !seen[q] && !(bg && bg[q])) {
          if (tol2 <= 0) {
            seen[q] = 1; queue[tail++] = ((y + 1) << 16) | x;
          } else {
            const dr = rr[q] - pr, dg = gg[q] - pg, db = bb[q] - pb;
            if (dr * dr + dg * dg + db * db <= tol2) {
              seen[q] = 1; queue[tail++] = ((y + 1) << 16) | x;
            }
          }
        }
      }
    }
    return { queue: queue, count: tail };
  }

  function showFillStat(count) {
    el.statRegions.textContent = '区域 ' + S.regionCount.toLocaleString() +
      ' · 当前 ' + count.toLocaleString() + ' px';
  }

  function showBusy(flag, text) {
    el.busy.classList.toggle('show', !!flag);
    el.busy.setAttribute('aria-busy', flag ? 'true' : 'false');
    if (text) el.busyText.textContent = text;
    if (S.img) updateHistoryUI();
  }

  /* ===================== 载入图片 ===================== */
  function loadFile(file) {
    if (!file) return;
    const typeOk = /^image\//.test(file.type || '');
    const extOk = /\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(file.name || '');
    if (!typeOk && !extOk) {
      toast('请选择图片文件');
      return;
    }
    S.projectOpenGen++;
    const generation = ++loadGen;
    const url = URL.createObjectURL(file);
    const im = new Image();
    im.onload = function () {
      URL.revokeObjectURL(url);
      if (generation !== loadGen) return;
      ingest(im, file.name || '图片');
    };
    im.onerror = function () {
      URL.revokeObjectURL(url);
      if (generation === loadGen) toast('图片读取失败');
    };
    im.src = url;
  }

  function ingest(source, name, project) {
    loadGen++;
    const sw = source.naturalWidth || source.width;
    const sh = source.naturalHeight || source.height;
    if (!sw || !sh) {
      toast('无法读取这张图片');
      return;
    }

    const scale = Math.min(1, MAX_DIM / Math.max(sw, sh));
    const W = Math.max(1, Math.round(sw * scale));
    const H = Math.max(1, Math.round(sh * scale));
    if (estimateImageBytes(W, H) > S.memoryBudgetBytes) {
      toast('图片处理所需内存超过预算，请先缩小图片');
      return;
    }

    cancelPendingPipeline('替换图片');
    S.processing = false;
    S.pending = null;
    S.pendingFill = null;
    S.pendingProjectRestore = project || null;
    S.restoreInProgress = !!project;
    showBusy(false);

    S.origW = sw;
    S.origH = sh;
    S.W = W;
    S.H = H;
    S.name = name;

    S.srcCanvas = makeCanvas(W, H);
    const sctx = S.srcCanvas.getContext('2d', { willReadFrequently: true });
    sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(source, 0, 0, W, H);
    S.srcData = sctx.getImageData(0, 0, W, H);
    S.gray = Vision.toGray(S.srcData.data);
    S.guideCanvas = S.srcCanvas;

    // ColorRangeRecolor 的底图层与预览层，全部在本地像素上工作
    resetRecolorRuntime();
    updateRecolorUI();

    // 彩色图（3D 渲染 / 实拍）自动用立体改色，黑白线稿用平涂
    const colorful = Vision.colorfulness(S.srcData.data) > 6;
    S.renderMode = colorful ? '3d' : 'flat';
    S.params = Object.assign({}, colorful ? PRESET_3D : PRESET_LINEART);
    S.showLines = !colorful;
    S.showGuide = true;
    S.shading = 0.75;
    S.protectBg = colorful;
    S.manualOnly = colorful;
    S.focusMode = false;
    S.focusRegion = 0;
    S.selMask = null;
    S.selPoints = [];
    S.selKind = '';
    if (project) applyProjectSettings(project.settings);
    setPresetChips(colorful ? 'photo' : 'lineart');
    syncParamsUI();

    S.colors = new Uint32Array(W * H);

    S.fillCanvas = makeCanvas(W, H);
    S.fillCtx = S.fillCanvas.getContext('2d', { willReadFrequently: true });
    S.fillImage = S.fillCtx.createImageData(W, H);

    S.brushCanvas = makeCanvas(W, H);
    S.brushCtx = S.brushCanvas.getContext('2d', { willReadFrequently: true });
    S.brushImage = S.brushCtx.createImageData(W, H);
    S.brushBase = new Uint32Array(W * H);
    S.brushAlpha = new Uint8Array(W * H);

    S.focusCanvas = makeCanvas(W, H);
    S.focusCtx = S.focusCanvas.getContext('2d', { willReadFrequently: true });
    S.focusImage = S.focusCtx.createImageData(W, H);

    S.lineCanvas = makeCanvas(W, H);
    S.lineCtx = S.lineCanvas.getContext('2d', { willReadFrequently: true });

    S.penCanvas = makeCanvas(W, H);
    S.penCtx = S.penCanvas.getContext('2d', { willReadFrequently: true });
    S.penPaths = [];
    S.penId = 0;
    if (S.pen) {
      S.pen.points.length = 0;
      S.pen.preview = null;
      S.pen.nearStart = false;
    }
    if (project && Array.isArray(project.penPaths)) {
      S.penPaths = project.penPaths.map(function (path) { return JSON.parse(JSON.stringify(path)); });
      S.penId = S.penPaths.reduce(function (max, path) { return Math.max(max, path.id | 0); }, 0);
    }

    S.mask = null;
    S.rgb = null;
    S.grayBlur = null;
    S.regionMean = null;
    S.bgMask = null;
    S.labels = null;
    S.pixels = null;
    S.starts = null;
    S.regionCount = 0;
    S.history = [];
    S.redo = [];
    S.historyBytes = 0;
    S.hoverLabel = 0;
    S.boundaryCache.clear();
    S.userZoomed = false;
    S.drag = null;
    S.fillGroup = null;
    S.img = true;
    S.compareLocked = false;
    S.compareHold = false;
    updateCompareUI();
    updatePenBar();
    updateBrushBar();
    updateSelBar();
    updateRecolorUI();
    if (S.manualOnly) {
      setTool('pen');
      toast('手动分区：用「画线」围出区域后再填色');
    }

    el.empty.classList.add('hidden');
    el.railBrush.hidden = false;
    el.exportBtn.disabled = false;
    el.clearBtn.disabled = false;
    el.rerunBtn.disabled = false;
    S.projectName = project ? (project.name || name) : name;
    S.projectDirty = !project;
    document.title = name + ' — 涂装工坊';
    updateHistoryUI();
    updateStats();
    estimateRuntimeBytes();

    fitView();
    runPipeline({ detect: true, message: '正在识别线条…' });
    el.exportBtn.title = '导出 PNG（' + W + ' × ' + H + '）';
    if (scale < 1) toast('图片已缩小至 ' + W + ' × ' + H + '，导出使用此尺寸');
    updateProjectUI();
  }

  /* ===================== 填色 ===================== */
  function fillAt(ix, iy, global, erase, groupMode) {
    if (S.processing || !S.img || !S.labels) return;
    const x = ix | 0;
    const y = iy | 0;
    if (x < 0 || y < 0 || x >= S.W || y >= S.H) return;

    const p = y * S.W + x;
    const id = S.labels[p];
    if (id === BARRIER) {
      if (!global) {
        toast(S.bgMask && S.bgMask[p] ? '这里是受保护的背景，可在「显示」里关闭' : '这里是线条，请点在区域内部');
      }
      return;
    }
    if (S.selMask && !S.selMask[p]) {
      toast('点击位置不在选区内');
      return;
    }
    if (S.focusMode && S.focusRegion && id !== S.focusRegion) {
      return;
    }

    const target = (erase || S.transparent || S.colorAlpha <= 0)
      ? 0
      : packColor(hexToRgb(S.color), Math.round(clamp(S.colorAlpha, 0, 1) * 255));
    if (groupMode && !global) {
      if (!S.fillGroup || S.fillGroup.value !== target) {
        flushFillGroup();
        S.fillGroup = { value: target, patches: [] };
      }
    }

    let filledCount = 0;

    if (global) {
      // Shift 点击：全图范围内，把与被点区域相同的颜色一并替换
      const base = S.colors[p];
      if (base === target) return;
      const useSel = !!S.selMask;
      let count = 0;
      for (let i = 0; i < S.colors.length; i++) {
        if (S.colors[i] === base && (!useSel || S.selMask[i])) count++;
      }
      if (!count) return;
      const idx = new Uint32Array(count);
      const old = new Uint32Array(count);
      let k = 0;
      for (let i = 0; i < S.colors.length; i++) {
        if (S.colors[i] === base && (!useSel || S.selMask[i])) {
          idx[k] = i;
          old[k] = base;
          S.colors[i] = target;
          k++;
        }
      }
      pushHistory({ type: 'color', idx: idx, old: old, value: target });
    } else {
      const flood = floodAt(x, y);
      if (!flood) {
        toast(S.mask && S.mask[p] ? '这里是线条，请点在区域内部' : '这里无法填色');
        return;
      }
      const n0 = flood.count;
      if (!n0) return;
      let selected = null;
      let n = n0;
      if (S.selMask) {
        selected = new Uint32Array(n0);
        n = 0;
        for (let k = 0; k < n0; k++) {
          const v = flood.queue[k];
          const pi = (v >>> 16) * S.W + (v & 0xffff);
          if (S.selMask[pi]) selected[n++] = pi;
        }
        if (!n) {
          toast('选区内没有可填色的像素');
          return;
        }
      }
      filledCount = n;
      const idx = new Uint32Array(n);
      const old = new Uint32Array(n);
      let same = true;
      for (let k = 0; k < n; k++) {
        const pi = selected
          ? selected[k]
          : ((flood.queue[k] >>> 16) * S.W + (flood.queue[k] & 0xffff));
        idx[k] = pi;
        const c = S.colors[pi];
        old[k] = c;
        if (c !== target) {
          same = false;
          S.colors[pi] = target;
        }
      }
      if (same) return;
      if (groupMode) {
        S.fillGroup.patches.push({ idx: idx, old: old, value: target });
      } else {
        pushHistory({ type: 'color', idx: idx, old: old, value: target });
      }
    }

    paintFills();
    render();
    if (target !== 0) rememberColor(S.color);
    if (global) updateRegionStat(id);
    else showFillStat(filledCount);
  }

  function flushFillGroup() {
    const g = S.fillGroup;
    S.fillGroup = null;
    if (!g || !g.patches.length) return;
    pushHistory({ type: 'colorGroup', patches: g.patches, value: g.value });
    updateHistoryUI();
  }

  function pickColor(ix, iy) {
    if (!S.img) return;
    const x = ix | 0;
    const y = iy | 0;
    if (x < 0 || y < 0 || x >= S.W || y >= S.H) return;
    const p = y * S.W + x;
    const c = S.colors[p];
    const brushA = S.brushAlpha ? S.brushAlpha[p] : 0;
    let hex;
    let pickedAlpha = 1;
    if (brushA > 8) {
      hex = rgbToHex(S.brushBase[p] & 0xffffff);
      pickedAlpha = brushA / 255;
    } else if (c !== 0) {
      hex = rgbToHex(c & 0xffffff);
      pickedAlpha = (c >>> 24) / 255 || 1;
    } else {
      const k = p * 4;
      const d = (S.recolorImage && S.recolorImage.data) ? S.recolorImage.data : S.srcData.data;
      hex = rgbToHex((d[k] << 16) | (d[k + 1] << 8) | d[k + 2]);
    }
    S.colorAlpha = clamp(pickedAlpha, 0, 1);
    setColor(hex);
    updateColorAlphaUI();
    rememberColor(hex);
    toast('已取色 ' + hex.toUpperCase());
  }

  /* ===================== 颜色 UI ===================== */
  function setColor(hex) {
    hex = normalizeHex(hex);
    S.color = hex;
    S.transparent = false;
    el.colorInput.value = hex;
    el.hexInput.value = hex.slice(1).toUpperCase();
    el.hexInput.placeholder = 'RRGGBB';
    el.currentSwatch.classList.remove('transparent');
    el.transparentBtn.classList.remove('active');
    updateColorSwatch();
    markActiveSwatches();
    if (S.recolor.previewOn && S.recolor.weights) scheduleRecolorPreview(0);
    else updateRecolorUI();
    markProjectDirty('选择颜色');
  }

  function setTransparent() {
    S.transparent = true;
    updateColorSwatch();
    el.hexInput.value = '';
    el.hexInput.placeholder = '透明';
    el.transparentBtn.classList.add('active');
    markActiveSwatches();
    if (S.recolor.weights) {
      clearRecolorPreviewLayers();
      setRecolorStatus('替换色为透明：请选择颜色后再预览或应用', 'warn');
      updateRecolorUI();
      requestRender();
    } else {
      updateRecolorUI();
    }
    markProjectDirty('选择透明色');
  }

  function updateColorSwatch() {
    const sw = el.currentSwatch;
    sw.classList.toggle('transparent', !!S.transparent);
    sw.classList.toggle('alpha', !S.transparent && S.colorAlpha < 0.999);
    sw.style.background = '';
    if (S.transparent) {
      sw.style.backgroundColor = '';
      return;
    }
    const rgb = hexToRgb(S.color);
    const r = (rgb >> 16) & 255;
    const g = (rgb >> 8) & 255;
    const b = rgb & 255;
    if (S.colorAlpha < 0.999) {
      sw.style.backgroundColor = 'rgba(' + r + ',' + g + ',' + b + ',' + S.colorAlpha.toFixed(3) + ')';
    } else {
      sw.style.backgroundColor = S.color;
    }
  }

  function updateColorAlphaUI() {
    if (!el.colorAlpha) return;
    const pct = Math.round(clamp(S.colorAlpha, 0, 1) * 100);
    el.colorAlpha.value = pct;
    el.colorAlphaVal.textContent = pct + '%';
    paintRange(el.colorAlpha);
    updateColorSwatch();
  }

  function commitHex() {
    const raw = String(el.hexInput.value || '').trim().replace(/^#/, '');
    if (/^[0-9a-f]{3}$/i.test(raw) || /^[0-9a-f]{6}$/i.test(raw)) {
      setColor(raw);
    } else {
      toast('请输入 3 或 6 位十六进制颜色');
      setColor(S.color);
    }
  }

  function markActiveSwatches() {
    $$('.swatch[data-color]').forEach(function (b) {
      b.classList.toggle('active', !S.transparent && b.dataset.color === S.color);
    });
    el.transparentBtn.classList.toggle('active', S.transparent);
  }

  function buildPalette() {
    el.palette.innerHTML = '';
    PRESETS.forEach(function (hex) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch';
      b.style.background = hex;
      b.dataset.color = hex;
      b.title = hex.toUpperCase();
      b.addEventListener('click', function () { setColor(hex); });
      el.palette.appendChild(b);
    });
    markActiveSwatches();
  }

  function rememberColor(hex) {
    hex = normalizeHex(hex);
    S.recents = [hex].concat(S.recents.filter(function (c) { return c !== hex; })).slice(0, 12);
    renderRecents();
  }

  function renderRecents() {
    el.recents.innerHTML = '';
    if (!S.recents.length) {
      el.recents.hidden = true;
      el.recentsLabel.hidden = true;
      return;
    }
    el.recents.hidden = false;
    el.recentsLabel.hidden = false;
    S.recents.forEach(function (hex) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch';
      b.style.background = hex;
      b.dataset.color = hex;
      b.title = hex.toUpperCase();
      b.addEventListener('click', function () { setColor(hex); });
      el.recents.appendChild(b);
    });
    markActiveSwatches();
  }

  /* ===================== 选择性改色（ColorRangeRecolor） ===================== */
  const RECOLOR_DEFAULT_TOLERANCE = 40;
  let recolorPreviewTimer = 0;
  let recolorRebuildTimer = 0;

  function recolorPack(r, g, b) {
    return (((r & 255) << 16) | ((g & 255) << 8) | (b & 255)) >>> 0;
  }

  function setRecolorStatus(text, kind) {
    S.recolor.status = text;
    S.recolor.statusKind = kind || '';
    if (!el.recolorStatus) return;
    el.recolorStatus.textContent = text;
    el.recolorStatus.classList.toggle('warn', kind === 'warn');
    el.recolorStatus.classList.toggle('ok', kind === 'ok');
  }

  function clearRecolorPreviewLayers() {
    clearTimeout(recolorPreviewTimer);
    recolorPreviewTimer = 0;
    if (S.recolorPreviewCtx) S.recolorPreviewCtx.clearRect(0, 0, S.W, S.H);
    if (S.recolorPreviewImage) S.recolorPreviewImage.data.fill(0);
    S.recolor.previewCount = 0;
    S.recolor.previewOn = false;
  }

  function clearRecolorOutline() {
    S.recolorOutline = null;
    S.recolorOutlineCount = 0;
  }

  /* 新图载入时重建 ColorRangeRecolor 的工作图层 */
  function resetRecolorRuntime() {
    clearTimeout(recolorPreviewTimer);
    clearTimeout(recolorRebuildTimer);
    if (!S.W || !S.H || !S.srcCanvas) return;
    const wasPicking = S.recolor.picking;

    S.recolorCanvas = makeCanvas(S.W, S.H);
    S.recolorCtx = S.recolorCanvas.getContext('2d', { willReadFrequently: true });
    S.recolorCtx.drawImage(S.srcCanvas, 0, 0);
    S.recolorImage = S.recolorCtx.getImageData(0, 0, S.W, S.H);

    S.recolorPreviewCanvas = makeCanvas(S.W, S.H);
    S.recolorPreviewCtx = S.recolorPreviewCanvas.getContext('2d', { willReadFrequently: true });
    S.recolorPreviewImage = S.recolorPreviewCtx.createImageData(S.W, S.H);

    S.recolor.target = null;
    S.recolor.targetHex = '';
    S.recolor.tolerance = RECOLOR_DEFAULT_TOLERANCE;
    S.recolor.coverage = 70;
    S.recolor.restrict = false;
    S.recolor.picking = false;
    S.recolor.mode = 'pick';
    S.recolor.weights = null;
    S.recolor.count = 0;
    S.recolor.previewCount = 0;
    S.recolor.previewOn = false;
    S.recolor.maskPending = false;
    S.recolor.showRange = true;
    S.recolor.dirty = false;
    clearRecolorOutline();
    setRecolorStatus('尚未拾取颜色');
    if (wasPicking) {
      el.badge.textContent = TOOL_HINTS[S.tool] || '';
      applyCursor();
    }
  }

  function updateRecolorUI() {
    if (!el.recolorPickBtn) return;
    const hasImg = !!S.img;
    const target = S.recolor.target;
    const hasTarget = target != null;
    const hasRange = !!(S.recolor.weights && S.recolor.count);
    const canPreview = hasRange && !S.recolor.maskPending && !S.transparent && !S.processing && hasImg;

    el.recolorPickBtn.disabled = !hasImg || S.processing;
    el.recolorPickBtn.classList.toggle('active', !!S.recolor.picking);
    el.recolorPickBtn.title = S.recolor.picking ? '点击画面拾取目标颜色（Esc 取消）' : '在画面上拾取目标颜色';

    el.recolorTargetSwatch.classList.toggle('empty', !hasTarget);
    el.recolorTargetSwatch.style.background = hasTarget ? rgbToHex(target) : '';
    el.recolorTargetHex.textContent = hasTarget ? rgbToHex(target).slice(1).toUpperCase() : '—';
    if (el.recolorTargetHint) {
      el.recolorTargetHint.textContent = !hasTarget
        ? '取色后先用线框标记色块，再在「颜色」里选替换色，最后预览或应用。'
        : (hasRange
          ? '已生成颜色范围线框；在「颜色」里选替换色，再点预览或应用改色。'
          : '点击画面重新取色，或调整容差重新生成线框。');
    }

    const tol = S.recolor.tolerance;
    el.recolorTolerance.value = tol;
    el.recolorToleranceVal.textContent = tol;
    paintRange(el.recolorTolerance);

    const cov = S.recolor.coverage;
    el.recolorCoverage.value = cov;
    el.recolorCoverageVal.textContent = cov;
    paintRange(el.recolorCoverage);

    el.chkRecolorRestrict.checked = !!S.recolor.restrict;
    el.chkRecolorRange.checked = !!S.recolor.showRange;

    el.recolorPreviewBtn.disabled = !canPreview;
    el.recolorApplyBtn.disabled = !canPreview;
    el.recolorResetBtn.disabled = !hasImg || S.processing || !S.recolor.dirty;

    if (el.recolorStatus) {
      el.recolorStatus.textContent = S.recolor.status;
      el.recolorStatus.classList.toggle('warn', S.recolor.statusKind === 'warn');
      el.recolorStatus.classList.toggle('ok', S.recolor.statusKind === 'ok');
    }
    updateRecolorBar();
  }

  /* 画布上方的选择性改色工具条 */
  function updateRecolorBar() {
    if (!el.recolorBar) return;
    const show = !!S.img && S.tool === 'recolor';
    el.recolorBar.hidden = !show;
    if (!show) return;

    const mode = S.recolor.mode;
    const hasRange = !!(S.recolor.weights && S.recolor.count);
    const canUse = hasRange && !S.recolor.maskPending && !S.transparent && !S.processing;

    el.recolorModePick.classList.toggle('active', mode === 'pick');
    el.recolorModeRect.classList.toggle('active', mode === 'rect');
    el.recolorModeLasso.classList.toggle('active', mode === 'lasso');

    el.recolorRegionClear.disabled = !S.selMask;
    el.recolorPreviewBtnBar.disabled = !canUse;
    el.recolorApplyBtnBar.disabled = !canUse;

    let info;
    if (S.recolor.maskPending) {
      info = '正在更新颜色范围线框…';
    } else if (S.recolor.target == null) {
      info = mode === 'pick' ? '点击画面上的颜色生成线框' : '拖动框选区域';
    } else if (!hasRange) {
      info = '点击画面重新取色，或调整容差重新标记';
    } else {
      info = '已标记 ' + S.recolor.count.toLocaleString() + ' px · ' +
        S.recolor.targetHex.toUpperCase() + (S.recolor.restrict ? ' · 限选区' : '');
    }
    el.recolorBarInfo.textContent = info;

    if (mode === 'pick') {
      if (S.recolor.maskPending) {
        el.badge.textContent = '选择性改色 · 正在更新颜色范围线框…';
      } else if (S.recolor.picking) {
        el.badge.textContent = '选择性改色 · 点击画面拾取目标颜色（Esc 取消）';
      } else if (hasRange) {
        el.badge.textContent = '选择性改色 · 已标记 ' + S.recolor.count.toLocaleString() + ' px，选择替换色后预览/应用';
      } else {
        el.badge.textContent = '选择性改色 · 点击画面上的颜色生成线框';
      }
    } else {
      el.badge.textContent = '选择性改色 · 拖动' + (mode === 'rect' ? '矩形' : '套索') + '区域';
    }
  }

  function setRecolorMode(mode) {
    if (!S.img) return;
    if (S.tool !== 'recolor') setTool('recolor');
    S.recolor.mode = mode === 'rect' || mode === 'lasso' ? mode : 'pick';
    S.recolor.picking = false;
    S.hoverLabel = 0;
    if (S.recolor.mode === 'pick') {
      setRecolorStatus(S.recolor.target != null
        ? '点击画面重新取色；当前线框仍可预览或应用'
        : '点击画面上的颜色生成线框');
    } else {
      setRecolorStatus('拖动' + (S.recolor.mode === 'rect' ? '矩形' : '套索') + '区域：颜色范围只在区域内生效');
    }
    updateRecolorUI();
    applyCursor();
    requestRender();
  }

  function clearRecolorRegion() {
    if (!S.img) return;
    clearTimeout(recolorRebuildTimer);
    recolorRebuildTimer = 0;
    S.recolor.maskPending = false;
    S.recolor.restrict = false;
    S.recolor.mode = 'pick';
    clearSelection(true);
    if (S.recolor.target != null) {
      refreshRecolorSelection();
      toast('已清除区域限制：颜色范围恢复全图');
    } else {
      setRecolorStatus('区域已清除；点击画面上的颜色生成线框');
      updateRecolorUI();
      requestRender();
      toast('已清除区域');
    }
    applyCursor();
  }

  function startRecolorPick() {
    if (!S.img || S.processing) return;
    if (S.renderMode !== '3d') {
      setRenderMode('3d');
      toast('已切换到立体改色：选择性改色需要保留原图光影');
    }
    if (S.tool !== 'recolor') setTool('recolor');
    if (S.pen && S.pen.points.length) cancelPen(true);
    S.recolor.mode = 'pick';
    S.recolor.picking = true;
    S.hoverLabel = 0;
    setRecolorStatus('取色中：点击画面上的目标颜色，Esc 取消');
    updateRecolorUI();
    applyCursor();
    requestRender();
  }

  function stopRecolorPick(quiet) {
    if (!S.recolor.picking) return;
    S.recolor.picking = false;
    el.badge.textContent = TOOL_HINTS[S.tool] || '';
    if (S.recolor.weights) {
      setRecolorStatus('已取消取色；当前线框标记仍可预览或应用');
    } else {
      setRecolorStatus(S.recolor.target != null ? '已取消取色；可重新取色或调整容差' : '尚未拾取颜色');
    }
    updateRecolorUI();
    applyCursor();
    if (!quiet) toast('已取消取色');
  }

  function recolorMedian(values) {
    values.sort(function (a, b) { return a - b; });
    return values[(values.length - 1) >> 1];
  }

  /* 取色时取 5×5 邻域里最接近点击像素的 9 个像素做中位数，
   * 避免点在噪点、反光边缘或压缩伪影上导致颜色范围偏掉。 */
  function sampleRecolorColor(d, W, H, x, y) {
    const radius = 2;
    const centerK = (y * W + x) * 4;
    const cr = d[centerK], cg = d[centerK + 1], cb = d[centerK + 2];
    const list = [];
    const x0 = Math.max(0, x - radius);
    const x1 = Math.min(W - 1, x + radius);
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(H - 1, y + radius);
    for (let yy = y0; yy <= y1; yy++) {
      const row = yy * W;
      for (let xx = x0; xx <= x1; xx++) {
        const k = (row + xx) * 4;
        if (d[k + 3] < 8) continue;
        const dr = d[k] - cr, dg = d[k + 1] - cg, db = d[k + 2] - cb;
        list.push({ r: d[k], g: d[k + 1], b: d[k + 2], dist: dr * dr + dg * dg + db * db });
      }
    }
    if (!list.length) return null;
    list.sort(function (a, b) { return a.dist - b.dist; });
    const take = Math.min(9, list.length);
    // 返回邻域中的真实像素（medoid），避免分别取 RGB 中值后拼出一个画面里不存在的颜色。
    // 这样取色既抗压缩噪声，又不会因为通道独立中值改变材质的色相。
    let best = list[0];
    let bestScore = Infinity;
    for (let i = 0; i < take; i++) {
      let score = 0;
      for (let j = 0; j < take; j++) {
        const dr = list[i].r - list[j].r;
        const dg = list[i].g - list[j].g;
        const db = list[i].b - list[j].b;
        score += dr * dr + dg * dg + db * db;
      }
      if (score < bestScore) { bestScore = score; best = list[i]; }
    }
    return { r: best.r, g: best.g, b: best.b };
  }

  function sampleRecolorAt(ix, iy) {
    if (!S.img || S.processing || !S.recolorImage) return;
    const x = ix | 0;
    const y = iy | 0;
    if (x < 0 || y < 0 || x >= S.W || y >= S.H) return;
    const k = (y * S.W + x) * 4;
    const d = S.recolorImage.data;
    if (d[k + 3] < 8) {
      toast('该位置是透明像素，请换一个位置取色');
      return;
    }

    const sampled = sampleRecolorColor(d, S.W, S.H, x, y);
    if (!sampled) {
      toast('该位置无法取色，请换一个位置');
      return;
    }
    S.recolor.target = recolorPack(sampled.r, sampled.g, sampled.b);
    S.recolor.targetHex = rgbToHex(S.recolor.target);
    S.recolor.picking = false;
    S.recolor.mode = 'pick';
    S.hoverLabel = 0;

    if (S.renderMode !== '3d') {
      S.renderMode = '3d';
      S.showGuide = true;
      S.showLines = false;
      updateModeUI();
      paintFills();
    }

    clearRecolorPreviewLayers();
    clearRecolorOutline();
    S.recolor.weights = null;
    S.recolor.count = 0;
    el.badge.textContent = TOOL_HINTS[S.tool] || '';
    applyCursor();
    refreshRecolorSelection();
    toast('已取色 #' + S.recolor.targetHex.toUpperCase().slice(1) + '（5×5 邻域真实像素）并标记颜色范围');
  }

  function refreshRecolorSelection() {
    S.recolor.maskPending = false;
    if (!S.img || S.processing || S.recolor.target == null || !S.recolorImage) {
      updateRecolorUI();
      return;
    }
    if (!window.ColorRangeRecolor) {
      setRecolorStatus('ColorRangeRecolor 模块未载入', 'warn');
      updateRecolorUI();
      return;
    }
    if (S.recolor.restrict && !S.selMask) {
      S.recolor.weights = null;
      S.recolor.count = 0;
      clearRecolorPreviewLayers();
      clearRecolorOutline();
      setRecolorStatus('已开启「限定在当前选区」：请先用「选区」(S) 框选区域', 'warn');
      updateRecolorUI();
      requestRender();
      return;
    }

    clearRecolorPreviewLayers();
    clearRecolorOutline();
    const result = ColorRangeRecolor.buildColorRangeMask(
      S.recolorImage.data, S.W, S.H,
      {
        target: S.recolor.target,
        tolerance: S.recolor.tolerance,
        coverage: S.recolor.coverage,
        restrict: !!S.recolor.restrict,
        regionMask: S.recolor.restrict ? S.selMask : null,
        minComponent: 32
      }
    );
    S.recolor.weights = result.weights;
    S.recolor.count = result.count || 0;

    if (!S.recolor.count) {
      setRecolorStatus(
        S.recolor.restrict
          ? '选区内没有相似颜色：提高容差或重新取色'
          : '没有找到相似颜色：提高容差或重新取色',
        'warn'
      );
      updateRecolorUI();
      requestRender();
      return;
    }

    rebuildRecolorOutline();
    setRecolorStatus(
      '已标记颜色范围 ' + S.recolor.count.toLocaleString() + ' px' +
      (S.recolor.restrict ? '（限当前选区）' : '') +
      ' · 在「颜色」里选择替换色，再点「预览」或「应用改色」'
    );
    updateRecolorUI();
    requestRender();
  }

  function scheduleRecolorPreview(delay) {
    clearTimeout(recolorPreviewTimer);
    recolorPreviewTimer = setTimeout(function () {
      recolorPreviewTimer = 0;
      renderRecolorPreview();
    }, delay == null ? 80 : delay);
  }

  function scheduleRecolorRebuild(delay) {
    clearTimeout(recolorRebuildTimer);
    S.recolor.maskPending = true;
    updateRecolorUI();
    recolorRebuildTimer = setTimeout(function () {
      recolorRebuildTimer = 0;
      refreshRecolorSelection();
    }, delay == null ? 110 : delay);
  }

  /* 颜色变化 / 选区变化后，局部重新计算 Color Range Selection */
  function onRecolorRegionChanged() {
    if (S.recolor.target == null) return;
    // 选区变化后旧线框/预览立即失效，避免“刚框完就点应用”用到旧范围
    clearRecolorPreviewLayers();
    clearRecolorOutline();
    updateRecolorUI();
    scheduleRecolorRebuild(0);
  }

  function rebuildRecolorOutline() {
    clearRecolorOutline();
    if (!S.recolor.weights || !S.recolor.showRange || !window.ColorRangeRecolor) return;
    const segs = ColorRangeRecolor.buildSelectionOutline(
      S.recolor.weights, S.W, S.H, { threshold: 64 }
    );
    S.recolorOutline = segs;
    S.recolorOutlineCount = segs ? segs.length / 4 : 0;
  }

  function drawRecolorOutline() {
    if (S.tool !== 'recolor') return;
    const segs = S.recolorOutline;
    if (!segs || !segs.length || !S.recolor.weights || !S.recolor.showRange) return;
    const z = S.zoom;
    const ox = S.panX;
    const oy = S.panY;

    vctx.save();
    vctx.beginPath();
    for (let i = 0; i < segs.length; i += 4) {
      vctx.moveTo(ox + segs[i] * z, oy + segs[i + 1] * z);
      vctx.lineTo(ox + segs[i + 2] * z, oy + segs[i + 3] * z);
    }
    vctx.lineJoin = 'round';
    vctx.lineCap = 'round';
    // 细线框：2px 深色衬底 + 1px 白线，亮部和暗部都能看清
    vctx.lineWidth = 2;
    vctx.strokeStyle = 'rgba(4,8,14,.72)';
    vctx.stroke();
    vctx.lineWidth = 1;
    vctx.strokeStyle = 'rgba(255,255,255,.97)';
    vctx.stroke();
    vctx.restore();
  }

  function renderRecolorPreview() {
    if (!S.img || !S.recolorImage || !S.recolor.weights || !S.recolorPreviewCtx) return;
    if (!window.ColorRangeRecolor) return;

    const out = S.recolorPreviewImage.data;
    out.fill(0);

    if (S.transparent) {
      S.recolor.previewCount = 0;
      S.recolor.previewOn = false;
      S.recolorPreviewCtx.clearRect(0, 0, S.W, S.H);
      setRecolorStatus('请先在「颜色」里选择一个替换颜色', 'warn');
      updateRecolorUI();
      requestRender();
      return;
    }

    S.recolor.previewOn = true;
    const result = ColorRangeRecolor.selectiveColorTransfer(
      S.recolorImage.data, S.W, S.H,
      { weights: S.recolor.weights, count: S.recolor.count },
      S.recolor.target,
      hexToRgb(S.color),
      { out: out, coverage: S.recolor.coverage }
    );
    S.recolor.previewCount = result.count;
    S.recolorPreviewCtx.putImageData(S.recolorPreviewImage, 0, 0);

    if (!result.count) {
      S.recolor.previewOn = false;
      setRecolorStatus('替换颜色与目标颜色相同或过于接近：请在「颜色」里换一个颜色', 'warn');
    } else {
      setRecolorStatus(
        '预览：' + result.count.toLocaleString() + ' px 已换色' +
        (S.recolor.restrict ? '（限当前选区）' : '') +
        ' · 确认后点「应用改色」，不会自动写入'
      );
    }
    updateRecolorUI();
    requestRender();
  }

  function previewRecolor() {
    if (!S.img || S.processing) return;
    if (S.recolor.maskPending) {
      toast('正在重新计算线框，请稍候');
      return;
    }
    if (!S.recolor.weights || !S.recolor.count) {
      toast('请先取色，用线框标记要改的色块');
      return;
    }
    if (S.transparent) {
      toast('请先在「颜色」里选择一个替换颜色');
      return;
    }
    renderRecolorPreview();
  }

  function cancelRecolorPending(silent) {
    clearTimeout(recolorPreviewTimer);
    clearTimeout(recolorRebuildTimer);
    recolorPreviewTimer = 0;
    recolorRebuildTimer = 0;
    S.recolor.weights = null;
    S.recolor.count = 0;
    S.recolor.maskPending = false;
    clearRecolorPreviewLayers();
    clearRecolorOutline();
    if (!silent) setRecolorStatus('已取消本次改色预览与线框');
    updateRecolorUI();
    requestRender();
  }

  function applyRecolor() {
    if (!S.img || S.processing || !S.recolorImage) return;
    if (S.recolor.maskPending) {
      toast('正在重新计算线框，请稍候');
      return;
    }
    if (!S.recolor.weights || !S.recolor.count) {
      toast('请先拾取目标颜色');
      return;
    }
    if (S.transparent) {
      toast('请先在「颜色」里选择一个替换颜色');
      return;
    }
    if (S.renderMode !== '3d') {
      setRenderMode('3d');
      toast('选择性改色使用立体改色模式，以保留原图光影');
    }

    const result = ColorRangeRecolor.selectiveColorTransfer(
      S.recolorImage.data, S.W, S.H,
      { weights: S.recolor.weights, count: S.recolor.count },
      S.recolor.target,
      hexToRgb(S.color),
      { collect: true, coverage: S.recolor.coverage }
    );
    if (!result.count) {
      toast('替换颜色与目标颜色相同，改色没有变化');
      return;
    }

    if (result.bounds) {
      const b = result.bounds;
      S.recolorCtx.putImageData(
        S.recolorImage, 0, 0,
        b.x0, b.y0, b.x1 - b.x0 + 1, b.y1 - b.y0 + 1
      );
    }

    pushHistory({
      type: 'recolor',
      idx: result.idx,
      old: result.old,
      new: result.new
    });
    S.recolor.dirty = true;
    const targetHex = S.recolor.targetHex.toUpperCase();
    clearRecolorPreviewLayers();
    clearRecolorOutline();
    S.recolor.weights = null;
    S.recolor.count = 0;
    S.recolor.mode = 'pick';
    setRecolorStatus(
      '已应用 Selective Color Transfer：' + targetHex + ' → ' +
      S.color.toUpperCase() + '，' + result.count.toLocaleString() + ' px（Ctrl+Z 撤销）',
      'ok'
    );
    updateRecolorUI();
    render();
    rememberColor(S.color);
  }

  function resetRecolor() {
    if (!S.img || S.processing || !S.recolorImage) return;
    cancelRecolorPending(true);

    const cur = S.recolorImage.data;
    const src = S.srcData.data;
    let n = 0;
    for (let p = 0, k = 0; p < cur.length / 4; p++, k += 4) {
      if (cur[k] !== src[k] || cur[k + 1] !== src[k + 1] || cur[k + 2] !== src[k + 2]) n++;
    }
    if (!n) {
      S.recolor.dirty = false;
      updateRecolorUI();
      toast('选择性改色尚未修改画面');
      return;
    }

    const idx = new Uint32Array(n);
    const old = new Uint32Array(n);
    const val = new Uint32Array(n);
    let k = 0;
    for (let p = 0, q = 0; p < cur.length / 4; p++, q += 4) {
      const before = recolorPack(cur[q], cur[q + 1], cur[q + 2]);
      const after = recolorPack(src[q], src[q + 1], src[q + 2]);
      if (before === after) continue;
      idx[k] = p;
      old[k] = before;
      val[k] = after;
      cur[q] = src[q];
      cur[q + 1] = src[q + 1];
      cur[q + 2] = src[q + 2];
      k++;
    }
    S.recolorCtx.putImageData(S.recolorImage, 0, 0);
    pushHistory({ type: 'recolor', idx: idx, old: old, new: val });
    S.recolor.dirty = false;
    setRecolorStatus('已重置选择性改色，可 Ctrl+Z 恢复');
    updateRecolorUI();
    render();
    toast('已重置选择性改色');
  }

  function applyRecolorHistory(e, isUndo) {
    const data = S.recolorImage.data;
    const values = isUndo ? e.old : e.new;
    for (let i = 0; i < e.idx.length; i++) {
      const p = e.idx[i] * 4;
      const c = values[i];
      data[p] = (c >>> 16) & 255;
      data[p + 1] = (c >>> 8) & 255;
      data[p + 2] = c & 255;
    }
    S.recolorCtx.putImageData(S.recolorImage, 0, 0);
    S.recolor.dirty = true;
    cancelRecolorPending(true);
    setRecolorStatus(isUndo ? '已撤销一步选择性改色' : '已重做一步选择性改色');
    updateRecolorUI();
    updateHistoryUI();
    render();
  }

  /* ===================== 历史记录 ===================== */
  function entryBytes(e) {
    if (e.type === 'recolor') {
      return e.idx.byteLength + e.old.byteLength + e.new.byteLength;
    }
    if (e.type === 'colorGroup') {
      let n = 0;
      for (let i = 0; i < e.patches.length; i++) n += e.patches[i].idx.byteLength + e.patches[i].old.byteLength;
      return n;
    }
    if (e.type === 'paint') {
      return e.idx.byteLength + e.oldBase.byteLength + e.oldAlpha.byteLength + e.newBase.byteLength + e.newAlpha.byteLength +
        (e.colorIdx ? e.colorIdx.byteLength + e.colorOld.byteLength : 0);
    }
    if (e.type === 'clearAll') {
      return (e.colorIdx ? e.colorIdx.byteLength + e.colorOld.byteLength : 0) +
        (e.brushIdx ? e.brushIdx.byteLength + e.brushOldBase.byteLength + e.brushOldAlpha.byteLength : 0);
    }
    return (e.idx ? e.idx.byteLength : 0) + (e.old ? e.old.byteLength : 0);
  }

  function pushHistory(entry) {
    S.history.push(entry);
    S.historyBytes += entryBytes(entry);
    S.redo.length = 0;
    while (S.history.length > 60 || (S.historyBytes > 150 * 1024 * 1024 && S.history.length > 1)) {
      const e = S.history.shift();
      S.historyBytes -= entryBytes(e);
    }
    updateHistoryUI();
    markProjectDirty('编辑');
    estimateRuntimeBytes();
  }

  function updateHistoryUI() {
    const busy = S.processing;
    const noImg = !S.img;
    el.railUndo.disabled = busy || noImg || !S.history.length;
    el.railRedo.disabled = busy || noImg || !S.redo.length;
    el.clearBtn.disabled = busy || noImg;
    el.rerunBtn.disabled = busy || noImg;
    el.exportBtn.disabled = busy || noImg;
    updateProjectUI();
    if (el.recolorPickBtn) updateRecolorUI();
  }

  function undo() {
    if (S.processing || S.drag) return;
    if (S.tool === 'pen' && S.pen && S.pen.points.length) {
      S.pen.points.pop();
      S.pen.nearStart = false;
      updatePenBar();
      requestRender();
      return;
    }
    if (!S.history.length) return;
    const e = S.history.pop();
    S.historyBytes -= entryBytes(e);
    S.redo.push(e);
    applyEntry(e, true);
    markProjectDirty('撤销');
    estimateRuntimeBytes();
  }

  function redo() {
    if (S.processing || S.drag || !S.redo.length) return;
    const e = S.redo.pop();
    S.history.push(e);
    S.historyBytes += entryBytes(e);
    applyEntry(e, false);
    markProjectDirty('重做');
    estimateRuntimeBytes();
  }

  function applyEntry(e, isUndo) {
    if (e.type === 'recolor') {
      applyRecolorHistory(e, isUndo);
    } else if (e.type === 'color') {
      if (isUndo) {
        for (let i = 0; i < e.idx.length; i++) S.colors[e.idx[i]] = e.old[i];
      } else {
        for (let i = 0; i < e.idx.length; i++) S.colors[e.idx[i]] = e.value;
      }
      paintFills();
      render();
      updateHistoryUI();
    } else if (e.type === 'colorGroup') {
      for (let p = 0; p < e.patches.length; p++) {
        const patch = e.patches[p];
        if (isUndo) {
          for (let i = 0; i < patch.idx.length; i++) S.colors[patch.idx[i]] = patch.old[i];
        } else {
          for (let i = 0; i < patch.idx.length; i++) S.colors[patch.idx[i]] = patch.value;
        }
      }
      paintFills();
      render();
      updateHistoryUI();
    } else if (e.type === 'paint') {
      const baseArr = isUndo ? e.oldBase : e.newBase;
      const alphaArr = isUndo ? e.oldAlpha : e.newAlpha;
      for (let i = 0; i < e.idx.length; i++) {
        const p = e.idx[i];
        S.brushBase[p] = baseArr[i];
        S.brushAlpha[p] = alphaArr[i];
      }
      if (e.colorIdx && e.colorIdx.length) {
        for (let i = 0; i < e.colorIdx.length; i++) {
          S.colors[e.colorIdx[i]] = isUndo ? e.colorOld[i] : 0;
        }
      }
      rebuildBrushCanvas();
      if (e.colorIdx && e.colorIdx.length) paintFills();
      render();
      updateHistoryUI();
    } else if (e.type === 'clearAll') {
      if (isUndo) {
        if (e.colorIdx) for (let i = 0; i < e.colorIdx.length; i++) S.colors[e.colorIdx[i]] = e.colorOld[i];
        if (e.brushIdx) {
          for (let i = 0; i < e.brushIdx.length; i++) {
            const p = e.brushIdx[i];
            S.brushBase[p] = e.brushOldBase[i];
            S.brushAlpha[p] = e.brushOldAlpha[i];
          }
          rebuildBrushCanvas();
        }
      } else {
        if (e.colorIdx) for (let i = 0; i < e.colorIdx.length; i++) S.colors[e.colorIdx[i]] = 0;
        if (e.brushIdx) {
          for (let i = 0; i < e.brushIdx.length; i++) {
            const p = e.brushIdx[i];
            S.brushBase[p] = 0;
            S.brushAlpha[p] = 0;
          }
          rebuildBrushCanvas();
        }
      }
      paintFills();
      render();
      updateHistoryUI();
    } else if (e.type === 'mask' || e.type === 'pen') {
      for (let i = 0; i < e.idx.length; i++) {
        S.mask[e.idx[i]] = isUndo ? e.old[i] : e.value;
      }
      if (e.type === 'pen') {
        if (isUndo) {
          S.penPaths = S.penPaths.filter(function (p) { return p.id !== e.path.id; });
        } else if (!S.penPaths.some(function (p) { return p.id === e.path.id; })) {
          S.penPaths.push(e.path);
        }
        rebuildPenCanvas();
      }
      updateHistoryUI();
      runPipeline({ detect: false, message: isUndo ? '正在恢复线条…' : '正在重做线条…' });
    }
  }

  function clearColors() {
    if (S.processing || S.drag || !S.img) return;
    let colorCount = 0;
    for (let i = 0; i < S.colors.length; i++) if (S.colors[i] !== 0) colorCount++;
    let brushCount = 0;
    if (S.brushAlpha) for (let i = 0; i < S.brushAlpha.length; i++) if (S.brushAlpha[i] !== 0) brushCount++;
    if (!colorCount && !brushCount) {
      toast('还没有上色');
      return;
    }

    const colorIdx = new Uint32Array(colorCount);
    const colorOld = new Uint32Array(colorCount);
    let k = 0;
    for (let i = 0; i < S.colors.length; i++) {
      if (S.colors[i] !== 0) {
        colorIdx[k] = i;
        colorOld[k] = S.colors[i];
        S.colors[i] = 0;
        k++;
      }
    }

    const brushIdx = new Uint32Array(brushCount);
    const brushOldBase = new Uint32Array(brushCount);
    const brushOldAlpha = new Uint8Array(brushCount);
    k = 0;
    for (let i = 0; i < S.brushAlpha.length; i++) {
      if (S.brushAlpha[i] !== 0) {
        brushIdx[k] = i;
        brushOldBase[k] = S.brushBase[i];
        brushOldAlpha[k] = S.brushAlpha[i];
        S.brushBase[i] = 0;
        S.brushAlpha[i] = 0;
        k++;
      }
    }
    if (brushCount) {
      S.brushImage.data.fill(0);
      S.brushCtx.clearRect(0, 0, S.W, S.H);
    }

    pushHistory({
      type: 'clearAll',
      colorIdx: colorIdx, colorOld: colorOld,
      brushIdx: brushIdx, brushOldBase: brushOldBase, brushOldAlpha: brushOldAlpha
    });
    paintFills();
    render();
    toast('已清空填色和涂色笔；选择性改色请用「重置改色」');
  }

  /* ===================== 笔刷补线 ===================== */
  function dab(x, y, erase) {
    if (!S.mask) return;
    const r = Math.max(1, S.brushSize / 2);
    const x0 = Math.max(0, Math.floor(x - r));
    const x1 = Math.min(S.W - 1, Math.ceil(x + r));
    const y0 = Math.max(0, Math.floor(y - r));
    const y1 = Math.min(S.H - 1, Math.ceil(y + r));
    const val = erase ? 0 : 1;
    const r2 = r * r;
    let changed = false;

    for (let yy = y0; yy <= y1; yy++) {
      const dy = yy - y;
      const row = yy * S.W;
      for (let xx = x0; xx <= x1; xx++) {
        const dx = xx - x;
        if (dx * dx + dy * dy > r2) continue;
        const p = row + xx;
        if (S.mask[p] === val) continue;
        if (S.drag) {
          S.drag.idx.push(p);
          S.drag.old.push(S.mask[p]);
        }
        S.mask[p] = val;
        changed = true;
      }
    }

    if (changed && S.drag) S.drag.changed = true;
    if (changed) S.boundaryCache.clear();

    const lc = S.lineCtx;
    lc.save();
    lc.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
    lc.fillStyle = '#141821';
    lc.beginPath();
    lc.arc(x, y, r, 0, Math.PI * 2);
    lc.fill();
    lc.restore();
  }

  function strokeTo(x, y, erase) {
    if (!S.drag || S.drag.type !== 'stroke') return;
    const last = S.drag.last || { x: x, y: y };
    const dx = x - last.x;
    const dy = y - last.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    const step = Math.max(1, S.brushSize * 0.3);
    const n = Math.max(1, Math.ceil(dist / step));
    for (let i = 1; i <= n; i++) {
      dab(last.x + (dx * i) / n, last.y + (dy * i) / n, erase);
    }
    S.drag.last = { x: x, y: y };
  }

  function endStroke(e) {
    if (!S.drag || S.drag.type !== 'stroke') return;
    const d = S.drag;
    S.drag = null;
    if (e && view.hasPointerCapture && view.hasPointerCapture(e.pointerId)) {
      try { view.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    }
    if (d.changed && d.idx.length) {
      pushHistory({
        type: 'mask',
        idx: Uint32Array.from(d.idx),
        old: Uint8Array.from(d.old),
        value: d.erase ? 0 : 1
      });
      runPipeline({ detect: false, message: '正在重新分割区域…' });
    } else {
      requestRender();
    }
  }

  /* ===================== 涂色笔（自由补色 / 光影微调） ===================== */
  function brushShade(base, p) {
    if (S.renderMode !== '3d' || !S.gray || !Vision.shadeColor) return base >>> 0;
    const id = S.labels ? S.labels[p] : 0;
    const m = (id && S.regionMean ? S.regionMean[id] : 158.1) / 255;
    return Vision.shadeColor(base, S.gray[p] / 255, m, S.shading) >>> 0;
  }

  function renderBrushRect(x0, y0, x1, y1) {
    if (!S.brushImage || !S.brushCtx) return;
    x0 = clamp(x0 | 0, 0, S.W - 1);
    y0 = clamp(y0 | 0, 0, S.H - 1);
    x1 = clamp(x1 | 0, 0, S.W - 1);
    y1 = clamp(y1 | 0, 0, S.H - 1);
    const data = S.brushImage.data;
    const is3d = S.renderMode === '3d' && !!S.grayBlur;
    for (let y = y0; y <= y1; y++) {
      let p = y * S.W + x0;
      let k = p * 4;
      for (let x = x0; x <= x1; x++, p++, k += 4) {
        const a = S.brushAlpha[p];
        if (!a) { data[k + 3] = 0; continue; }
        const c = is3d ? brushShade(S.brushBase[p], p) : S.brushBase[p];
        data[k] = (c >> 16) & 255;
        data[k + 1] = (c >> 8) & 255;
        data[k + 2] = c & 255;
        data[k + 3] = a;
      }
    }
    S.brushCtx.putImageData(S.brushImage, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
  }

  function rebuildBrushCanvas() {
    if (!S.brushImage || !S.W) return;
    renderBrushRect(0, 0, S.W - 1, S.H - 1);
  }

  function refreshFillRect(x0, y0, x1, y1) {
    if (!S.fillImage || !S.fillCtx) return;
    x0 = clamp(x0 | 0, 0, S.W - 1);
    y0 = clamp(y0 | 0, 0, S.H - 1);
    x1 = clamp(x1 | 0, 0, S.W - 1);
    y1 = clamp(y1 | 0, 0, S.H - 1);
    const d = S.fillImage.data;
    for (let y = y0; y <= y1; y++) {
      let p = y * S.W + x0;
      let k = p * 4;
      for (let x = x0; x <= x1; x++, p++, k += 4) {
        if (!S.colors[p]) d[k + 3] = 0;
      }
    }
    S.fillCtx.putImageData(S.fillImage, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
  }

  function paintDab(x, y, erase, pressure, eraseFill) {
    if (!S.brushBase || !S.brushAlpha) return null;
    pressure = clamp(pressure == null ? 1 : pressure, 0.1, 1);
    const r = Math.max(0.85, (S.brushSize / 2) * (0.4 + 0.6 * pressure));
    const x0 = clamp(Math.floor(x - r), 0, S.W - 1);
    const x1 = clamp(Math.ceil(x + r), 0, S.W - 1);
    const y0 = clamp(Math.floor(y - r), 0, S.H - 1);
    const y1 = clamp(Math.ceil(y + r), 0, S.H - 1);
    const base = (hexToRgb(S.color) >>> 0) & 0xffffff;
    const soft = Math.max(0.65, r * (1 - clamp(S.brushHardness, 0, 1)));
    const opacity = clamp(S.brushOpacity, 0.05, 1) * (0.4 + 0.6 * pressure) *
      (erase ? 1 : clamp(S.colorAlpha, 0, 1));
    const d = (S.drag && S.drag.type === 'paint') ? S.drag : null;
    let changed = false;
    let fillChanged = false;

    for (let yy = y0; yy <= y1; yy++) {
      const dy = yy - y;
      const row = yy * S.W;
      for (let xx = x0; xx <= x1; xx++) {
        const dx = xx - x;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist > r) continue;
        let cov = dist <= r - soft ? 1 : (r - dist) / soft;
        if (cov <= 0) continue;
        if (cov > 1) cov = 1;
        cov *= opacity;

        const p = row + xx;
        if (S.focusMode && S.focusRegion && S.labels && S.labels[p] !== S.focusRegion) continue;
        if (S.selMask && !S.selMask[p]) continue;
        if (eraseFill && S.colors[p] !== 0) {
          if (d) {
            let cpos = d.colorMap.get(p);
            if (cpos === undefined) {
              cpos = d.colorIdx.length;
              d.colorMap.set(p, cpos);
              d.colorIdx.push(p);
              d.colorOld.push(S.colors[p]);
            }
          }
          S.colors[p] = 0;
          fillChanged = true;
          changed = true;
        }
        const a0 = S.brushAlpha[p] / 255;
        const b0 = S.brushBase[p];
        let a1, b1;

        if (erase) {
          a1 = a0 * (1 - cov);
          b1 = b0;
        } else {
          a1 = cov + a0 * (1 - cov);
          if (a1 <= 0.0001) {
            a1 = 0;
            b1 = 0;
          } else {
            const w0 = a0 * (1 - cov);
            const w1 = cov;
            const rr = (((base >> 16) & 255) * w1 + ((b0 >> 16) & 255) * w0) / a1;
            const gg = (((base >> 8) & 255) * w1 + ((b0 >> 8) & 255) * w0) / a1;
            const bb = ((base & 255) * w1 + (b0 & 255) * w0) / a1;
            b1 = ((Math.round(rr) << 16) | (Math.round(gg) << 8) | Math.round(bb)) >>> 0;
          }
        }

        const aByte = (a1 * 255 + 0.5) | 0;
        if (aByte === S.brushAlpha[p] && b1 === S.brushBase[p]) continue;

        if (d) {
          let pos = d.map.get(p);
          if (pos === undefined) {
            pos = d.idx.length;
            d.map.set(p, pos);
            d.idx.push(p);
            d.oldBase.push(b0);
            d.oldAlpha.push(S.brushAlpha[p]);
            d.newBase.push(b1);
            d.newAlpha.push(aByte);
          } else {
            d.newBase[pos] = b1;
            d.newAlpha[pos] = aByte;
          }
          d.changed = true;
        }

        S.brushBase[p] = b1;
        S.brushAlpha[p] = aByte;
        changed = true;
      }
    }

    if (fillChanged) refreshFillRect(x0, y0, x1, y1);
    return changed ? { x0: x0, y0: y0, x1: x1, y1: y1 } : null;
  }

  function paintStrokeTo(x, y, erase, pressure, eraseFill) {
    if (!S.drag || S.drag.type !== 'paint') return;
    const last = S.drag.last || { x: x, y: y };
    const dx = x - last.x;
    const dy = y - last.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    const step = Math.max(0.5, Math.min(2, S.brushSize * 0.2));
    const n = Math.max(1, Math.ceil(dist / step));
    let bx0 = S.W, by0 = S.H, bx1 = -1, by1 = -1;
    for (let i = 1; i <= n; i++) {
      const b = paintDab(last.x + (dx * i) / n, last.y + (dy * i) / n, erase, pressure, eraseFill);
      if (b) {
        if (b.x0 < bx0) bx0 = b.x0;
        if (b.y0 < by0) by0 = b.y0;
        if (b.x1 > bx1) bx1 = b.x1;
        if (b.y1 > by1) by1 = b.y1;
      }
    }
    S.drag.last = { x: x, y: y };
    if (bx1 >= bx0) renderBrushRect(bx0, by0, bx1, by1);
  }

  function startPaintStroke(x, y, erase, pressure, eraseFill) {
    S.drag = {
      type: 'paint', erase: erase, eraseFill: !!eraseFill,
      idx: [], oldBase: [], oldAlpha: [], newBase: [], newAlpha: [],
      colorIdx: [], colorOld: [], colorMap: new Map(),
      map: new Map(), last: { x: x, y: y }, changed: false
    };
    S.hoverLabel = 0;
    const b = paintDab(x, y, erase, pressure, eraseFill);
    if (b) renderBrushRect(b.x0, b.y0, b.x1, b.y1);
    requestRender();
  }

  function endPaintStroke(e) {
    if (!S.drag || S.drag.type !== 'paint') return;
    const d = S.drag;
    S.drag = null;
    if (e && view.hasPointerCapture && view.hasPointerCapture(e.pointerId)) {
      try { view.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    }
    if ((d.changed || d.colorIdx.length) && (d.idx.length || d.colorIdx.length)) {
      pushHistory({
        type: 'paint',
        idx: Uint32Array.from(d.idx),
        oldBase: Uint32Array.from(d.oldBase),
        oldAlpha: Uint8Array.from(d.oldAlpha),
        newBase: Uint32Array.from(d.newBase),
        newAlpha: Uint8Array.from(d.newAlpha),
        colorIdx: Uint32Array.from(d.colorIdx),
        colorOld: Uint32Array.from(d.colorOld)
      });
      if (!d.erase) rememberColor(S.color);
      if (d.colorIdx.length) paintFills();
    }
    render();
  }

  /* ===================== 指针交互 ===================== */
  function pointerToImage(e) {
    const r = view.getBoundingClientRect();
    return {
      x: (e.clientX - r.left - S.panX) / S.zoom,
      y: (e.clientY - r.top - S.panY) / S.zoom,
      cx: e.clientX - r.left,
      cy: e.clientY - r.top
    };
  }

  function pointerPressure(e) {
    if (e && e.pointerType === 'pen' && e.pressure > 0) return clamp(e.pressure, 0.1, 1);
    return 1;
  }

  function applyCursor() {
    if (!S.drag && S.recolor.picking) view.style.cursor = 'copy';
    else if (!S.drag && S.tool === 'recolor') view.style.cursor = S.recolor.mode === 'pick' ? 'copy' : 'crosshair';
    else if (!S.drag && S.tool === 'pan') view.style.cursor = 'grab';
    else if (!S.drag && (S.tool === 'brush' || S.tool === 'paintbrush' || S.tool === 'eraser')) view.style.cursor = 'none';
    else if (!S.drag && S.tool === 'picker') view.style.cursor = 'copy';
    else if (!S.drag) view.style.cursor = 'crosshair';
    if (S.spaceDown && !S.drag) view.style.cursor = 'grab';
  }

  function onPointerDown(e) {
    if (!S.img || (!S.labels && !S.processing)) return;
    if (S.drag || e.isPrimary === false || compareActive()) return;
    view.focus({ preventScroll: true });
    const pt = pointerToImage(e);
    const inside = pt.x >= 0 && pt.y >= 0 && pt.x < S.W && pt.y < S.H;
    S.pointer = { x: pt.x, y: pt.y, inside: inside };

    if (S.processing) {
      if (S.tool === 'fill' && inside && !e.altKey && (e.button === 0 || e.button === 2)) {
        S.pendingFill = { x: pt.x, y: pt.y, global: e.shiftKey, erase: e.button === 2 };
      }
      return;
    }

    const panMode = S.spaceDown || S.tool === 'pan' || e.button === 1;
    if (panMode) {
      e.preventDefault();
      S.drag = { type: 'pan', sx: pt.cx, sy: pt.cy, px: S.panX, py: S.panY };
      view.style.cursor = 'grabbing';
      try { view.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      return;
    }
    if (!inside) return;

    if (S.recolor.picking) {
      e.preventDefault();
      if (e.button === 2) {
        stopRecolorPick();
        return;
      }
      if (e.button !== 0) return;
      sampleRecolorAt(pt.x, pt.y);
      return;
    }

    if (S.tool === 'recolor') {
      e.preventDefault();
      if (e.button === 2) {
        setRecolorMode('pick');
        return;
      }
      if (e.button !== 0) return;
      if (S.recolor.mode === 'rect' || S.recolor.mode === 'lasso') {
        if (S.recolor.mode === 'lasso') {
          S.drag = { type: 'selLasso', points: [{ x: pt.x, y: pt.y }], recolorRegion: true };
        } else {
          S.drag = { type: 'selRect', x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y, recolorRegion: true };
        }
        try { view.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        requestRender();
        return;
      }
      sampleRecolorAt(pt.x, pt.y);
      return;
    }

    if (S.tool === 'pen') {
      e.preventDefault();
      if (!S.pen) S.pen = freshPenState();
      if (e.button === 2) {
        commitPen(false);
        return;
      }
      if (e.button !== 0) return;
      if (S.pen.mode === 'rect' || S.pen.mode === 'ellipse') {
        S.drag = {
          type: 'penShape', kind: S.pen.mode,
          x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y
        };
        try { view.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        requestRender();
        return;
      }
      if (S.pen.mode === 'arc') {
        addArcPenPoint(pt.x, pt.y);
        return;
      }
      addNormalPenPoint(pt.x, pt.y);
      return;
    }

    if (S.tool === 'fill') {
      e.preventDefault();
      if (e.altKey) {
        pickColor(pt.x, pt.y);
        return;
      }
      const rid = S.labels[(pt.y | 0) * S.W + (pt.x | 0)];
      if (S.focusMode && e.button === 0) {
        if (!rid) {
          toast('请点击一个区域内部聚焦');
          return;
        }
        if (S.focusRegion !== rid) {
          setFocusRegion(rid);
          toast('已聚焦该区域；再点一次即可填色');
          return;
        }
      }
      flushFillGroup();
      fillAt(pt.x, pt.y, e.shiftKey, e.button === 2, true);
      if (rid && !e.shiftKey) {
        S.drag = { type: 'fill', lastId: rid, erase: e.button === 2 };
        try { view.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      }
    } else if (S.tool === 'select') {
      e.preventDefault();
      if (e.button === 2) {
        clearSelection();
        return;
      }
      if (e.button !== 0) return;
      if (S.selMode === 'lasso') {
        S.drag = { type: 'selLasso', points: [{ x: pt.x, y: pt.y }] };
      } else {
        S.drag = { type: 'selRect', x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y };
      }
      try { view.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      requestRender();
    } else if (S.tool === 'picker') {
      e.preventDefault();
      pickColor(pt.x, pt.y);
    } else if (S.tool === 'brush') {
      e.preventDefault();
      const erase = e.altKey || e.button === 2;
      S.drag = { type: 'stroke', erase: erase, idx: [], old: [], last: { x: pt.x, y: pt.y }, changed: false };
      S.hoverLabel = 0;
      dab(pt.x, pt.y, erase);
      try { view.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      requestRender();
    } else if (S.tool === 'paintbrush') {
      e.preventDefault();
      const erase = e.altKey || e.button === 2 || S.transparent;
      startPaintStroke(pt.x, pt.y, erase, pointerPressure(e), false);
      try { view.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    } else if (S.tool === 'eraser') {
      e.preventDefault();
      startPaintStroke(pt.x, pt.y, true, pointerPressure(e), true);
      try { view.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    }
  }

  function onPointerMove(e) {
    if (!S.img) return;
    const pt = pointerToImage(e);
    const inside = pt.x >= 0 && pt.y >= 0 && pt.x < S.W && pt.y < S.H;
    S.pointer = { x: pt.x, y: pt.y, inside: inside };

    if (S.recolor.picking) {
      if (S.hoverLabel) {
        S.hoverLabel = 0;
        updateRegionStat(0);
      }
      requestRender();
      return;
    }

    if (S.drag && S.drag.type === 'pan') {
      S.panX = S.drag.px + (pt.cx - S.drag.sx);
      S.panY = S.drag.py + (pt.cy - S.drag.sy);
      requestRender();
      return;
    }
    if (S.drag && S.drag.type === 'stroke') {
      if (inside) strokeTo(pt.x, pt.y, S.drag.erase);
      else S.drag.last = null;
      requestRender();
      return;
    }
    if (S.drag && S.drag.type === 'paint') {
      if (inside) paintStrokeTo(pt.x, pt.y, S.drag.erase, pointerPressure(e), S.drag.eraseFill);
      else S.drag.last = null;
      requestRender();
      return;
    }
    if (S.drag && S.drag.type === 'selRect') {
      S.drag.x1 = pt.x;
      S.drag.y1 = pt.y;
      requestRender();
      return;
    }
    if (S.drag && S.drag.type === 'selLasso') {
      const pts = S.drag.points;
      const last = pts[pts.length - 1];
      if (inside && (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 1)) {
        pts.push({ x: pt.x, y: pt.y });
      }
      requestRender();
      return;
    }
    if (S.drag && S.drag.type === 'fill') {
      if (inside && S.labels) {
        const id = S.labels[(pt.y | 0) * S.W + (pt.x | 0)];
        if (S.selMask && !S.selMask[(pt.y | 0) * S.W + (pt.x | 0)]) return;
        if (id && id !== S.drag.lastId) {
          S.drag.lastId = id;
          fillAt(pt.x, pt.y, false, S.drag.erase, true);
        }
      }
      return;
    }
    if (S.drag && S.drag.type === 'penShape') {
      S.drag.x1 = pt.x;
      S.drag.y1 = pt.y;
      S.pen.preview = inside ? { x: pt.x, y: pt.y } : null;
      requestRender();
      return;
    }

    if (S.tool === 'pen') {
      if (S.pen) {
        S.pen.preview = inside ? { x: pt.x, y: pt.y } : null;
        S.pen.nearStart = false;
        if (inside && S.pen.points.length >= 3) {
          const f = S.pen.points[0];
          S.pen.nearStart = Math.hypot((f.x - pt.x) * S.zoom, (f.y - pt.y) * S.zoom) <= PEN_CLOSE_PX;
        }
      }
      requestRender();
      return;
    }

    if (inside && S.tool === 'fill' && S.labels) {
      const id = S.labels[(pt.y | 0) * S.W + (pt.x | 0)];
      if (id !== S.hoverLabel) {
        S.hoverLabel = id;
        updateRegionStat(id);
      }
    } else if (S.hoverLabel) {
      S.hoverLabel = 0;
      updateRegionStat(0);
    }
    requestRender();
  }

  function onPointerUp(e) {
    if (!S.drag) return;
    const d = S.drag;
    if (e && e.type === 'pointerup' && (d.type === 'stroke' || d.type === 'paint')) {
      const pt = pointerToImage(e);
      if (pt.x >= 0 && pt.y >= 0 && pt.x < S.W && pt.y < S.H) {
        if (d.type === 'stroke') strokeTo(pt.x, pt.y, d.erase);
        else paintStrokeTo(pt.x, pt.y, d.erase, pointerPressure(e), d.eraseFill);
      }
    }
    if (d.type === 'pan') {
      S.drag = null;
      applyCursor();
      requestRender();
      return;
    }
    if (d.type === 'stroke') {
      endStroke(e);
      applyCursor();
      return;
    }
    if (d.type === 'paint') {
      endPaintStroke(e);
      applyCursor();
      return;
    }
    if (d.type === 'selRect') {
      S.drag = null;
      const recolorRegion = !!d.recolorRegion;
      if (recolorRegion) S.recolor.restrict = true;
      applyRectSelection(d.x0, d.y0, d.x1, d.y1, recolorRegion);
      if (view.hasPointerCapture && view.hasPointerCapture(e.pointerId)) {
        try { view.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      }
      if (recolorRegion) finishRecolorRegion();
      applyCursor();
      return;
    }
    if (d.type === 'selLasso') {
      S.drag = null;
      const recolorRegion = !!d.recolorRegion;
      if (recolorRegion) S.recolor.restrict = true;
      applyLassoSelection(d.points, recolorRegion);
      if (view.hasPointerCapture && view.hasPointerCapture(e.pointerId)) {
        try { view.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      }
      if (recolorRegion) finishRecolorRegion();
      applyCursor();
      return;
    }
    if (d.type === 'penShape') {
      S.drag = null;
      if (view.hasPointerCapture && view.hasPointerCapture(e.pointerId)) {
        try { view.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      }
      commitShape(d.kind, d.x0, d.y0, d.x1, d.y1);
      applyCursor();
      return;
    }
    if (d.type === 'fill') {
      S.drag = null;
      flushFillGroup();
      if (view.hasPointerCapture && view.hasPointerCapture(e.pointerId)) {
        try { view.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      }
      applyCursor();
      requestRender();
    }
  }

  function endPan(e) {
    if (S.drag && S.drag.type === 'pan') {
      S.drag = null;
      applyCursor();
      requestRender();
    }
  }

  /* ===================== 统计 ===================== */
  function updateStats() {
    if (!S.img) {
      el.statSize.textContent = '未载入图片';
      el.statRegions.textContent = '区域 —';
      el.statZoom.textContent = '—';
      el.zoomLabel.textContent = '—';
      return;
    }
    const scaled = S.W !== S.origW || S.H !== S.origH;
    el.statSize.textContent = S.origW + ' × ' + S.origH + (scaled ? ' → ' + S.W + ' × ' + S.H : '');
    updateRegionStat(S.hoverLabel);
    updateZoomLabel();
  }

  function updateRegionStat(id) {
    if (!S.img) return;
    if (id > 0 && S.starts) {
      const size = S.starts[id] - S.starts[id - 1];
      el.statRegions.textContent = '区域 ' + S.regionCount.toLocaleString() + ' · 当前 ' + size.toLocaleString() + ' px';
    } else {
      el.statRegions.textContent = '区域 ' + S.regionCount.toLocaleString();
    }
  }

  /* ===================== 工具切换 ===================== */
  const TOOL_HINTS = {
    fill: '油漆桶 · 点击区域填色',
    paintbrush: '涂色笔 · 自由补色/微调，Alt/右键擦笔迹',
    eraser: '橡皮擦 · 擦掉填色和涂色笔迹',
    brush: '线条修补 · 涂抹补线，Alt 擦除',
    pen: '画线 · 点击加点，右键/双击完成，点起点闭合',
    select: '选区 · 拖动框选 / 套索，限制填色和涂色笔',
    recolor: '选择性改色 · 点击颜色生成线框，先框区域可只改局部',
    picker: '吸管 · 从画面取色',
    pan: '平移 · 拖动画面'
  };

  function updateBrushBar() {
    const isEraser = S.tool === 'eraser';
    const show = S.tool === 'paintbrush' || isEraser;
    el.brushBar.hidden = !show;
    if (!show) return;
    el.brushBarTitle.textContent = isEraser ? '橡皮擦' : '涂色笔';
    el.brushBarHint.textContent = isEraser ? '左键擦除填色和涂色笔 · 支持压感' : '左键涂 · Alt/右键擦笔迹 · 数位板支持压感';
    el.paintSize.value = S.brushSize;
    el.paintSizeVal.textContent = S.brushSize;
    el.brushOpacity.value = Math.round(S.brushOpacity * 100);
    el.brushOpacityVal.textContent = Math.round(S.brushOpacity * 100);
    el.brushHardness.value = Math.round(S.brushHardness * 100);
    el.brushHardnessVal.textContent = Math.round(S.brushHardness * 100);
    paintRange(el.paintSize);
    paintRange(el.brushOpacity);
    paintRange(el.brushHardness);
  }

  function syncBrushSizeUI() {
    el.brushSize.value = S.brushSize;
    el.brushSizeVal.textContent = S.brushSize;
    paintRange(el.brushSize);
    if (el.paintSize) {
      el.paintSize.value = S.brushSize;
      el.paintSizeVal.textContent = S.brushSize;
      paintRange(el.paintSize);
    }
  }

  function setTool(tool) {
    if (S.recolor.picking) stopRecolorPick(true);
    if (tool === 'pen' && S.tool === 'pen') {
      updatePenBar();
      return;
    }
    if (S.tool === 'pen' && tool !== 'pen' && S.pen && S.pen.points.length) {
      if (S.pen.points.length >= 2) commitPen(false, true);
      else cancelPen(true);
    }
    S.tool = tool;
    if (tool === 'recolor') {
      S.recolor.mode = 'pick';
      S.recolor.picking = false;
    }
    if (tool === 'pen') {
      if (!S.pen) S.pen = freshPenState();
      S.pen.preview = null;
      S.pen.nearStart = false;
    }
    el.tools.forEach(function (b) {
      b.classList.toggle('active', b.dataset.tool === tool);
      b.setAttribute('aria-pressed', String(b.dataset.tool === tool));
    });
    el.badge.textContent = TOOL_HINTS[tool] || '';
    if (tool !== 'fill') {
      S.hoverLabel = 0;
      updateRegionStat(0);
    }
    updatePenBar();
    updateBrushBar();
    updateSelBar();
    updateRecolorBar();
    applyCursor();
    requestRender();
  }

  function adjustBrush(delta) {
    S.brushSize = clamp(S.brushSize + delta, 1, 60);
    syncBrushSizeUI();
    requestRender();
  }

  /* ===================== 画线工具 ===================== */
  function freshPenState() {
    return { points: [], mode: 'curve', autoClose: true, preview: null, nearStart: false };
  }

  function updatePenBar() {
    if (!el.penBar) return;
    const show = !!S.img && S.tool === 'pen';
    el.penBar.hidden = !show;
    if (!show) return;
    if (!S.pen) S.pen = freshPenState();
    const mode = S.pen.mode;
    const geom = mode === 'rect' || mode === 'ellipse' || mode === 'arc';
    el.penModeLine.classList.toggle('active', mode === 'line');
    el.penModeCurve.classList.toggle('active', mode === 'curve');
    el.penGeom.value = geom ? mode : '';
    el.penWidth.value = S.lineWidth;
    el.penWidthVal.textContent = S.lineWidth;
    el.penColor.value = S.penColor;
    el.penAutoClose.checked = S.pen.autoClose !== false;
    el.penAutoClose.disabled = mode === 'rect' || mode === 'ellipse' || mode === 'arc';
    paintRange(el.penWidth);
    if (mode === 'rect' || mode === 'ellipse') {
      el.penClose.disabled = true;
      el.penFinish.disabled = true;
      el.penHint.textContent = '拖动框选 · 松开建立' + (mode === 'rect' ? '矩形' : '椭圆');
    } else if (mode === 'arc') {
      el.penClose.disabled = true;
      el.penFinish.disabled = S.pen.points.length < 2;
      el.penHint.textContent = '点起点 → 终点 → 弧高点（空格可加点）';
    } else {
      el.penClose.disabled = S.pen.points.length < 3;
      el.penFinish.disabled = S.pen.points.length < 2;
      el.penHint.textContent = '点击 / 空格加点 · 右键完成 · 点起点闭合';
    }
  }

  function setPenMode(mode) {
    if (!S.pen) S.pen = freshPenState();
    S.pen.mode = mode;
    S.pen.points.length = 0;
    S.pen.preview = null;
    S.pen.nearStart = false;
    if (S.drag && S.drag.type === 'penShape') S.drag = null;
    updatePenBar();
    render();
  }

  function cancelPen() {
    if (!S.pen) S.pen = freshPenState();
    S.pen.points.length = 0;
    S.pen.preview = null;
    S.pen.nearStart = false;
    updatePenBar();
    requestRender();
  }

  function samplePenPath(points, mode, closed) {
    const n = points.length;
    if (n < 2) return points.slice();
    if (mode !== 'curve' || n < 3) {
      const out = [];
      const segs = closed ? n : n - 1;
      for (let i = 0; i < segs; i++) {
        const a = points[i];
        const b = points[(i + 1) % n];
        const d = Math.hypot(b.x - a.x, b.y - a.y);
        const steps = Math.max(1, Math.ceil(d / 1.2));
        for (let s = 0; s < steps; s++) {
          out.push({ x: a.x + (b.x - a.x) * s / steps, y: a.y + (b.y - a.y) * s / steps });
        }
      }
      out.push(closed ? { x: points[0].x, y: points[0].y } : { x: points[n - 1].x, y: points[n - 1].y });
      return out;
    }
    const out = [];
    const segs = closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const p0 = points[closed ? (i - 1 + n) % n : Math.max(0, i - 1)];
      const p1 = points[i];
      const p2 = points[(i + 1) % n];
      const p3 = points[closed ? (i + 2) % n : Math.min(n - 1, i + 2)];
      const d = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const steps = Math.max(8, Math.min(64, Math.ceil(d / 1.2)));
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        const t2 = t * t;
        const t3 = t2 * t;
        out.push({
          x: 0.5 * (2 * p1.x + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
          y: 0.5 * (2 * p1.y + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3)
        });
      }
    }
    const end = closed ? points[0] : points[n - 1];
    out.push({ x: end.x, y: end.y });
    return out;
  }

  function densifyPath(samples, step) {
    if (!samples || samples.length < 2) return samples || [];
    const out = [{ x: samples[0].x, y: samples[0].y }];
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1], b = samples[i];
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      const n = Math.max(1, Math.ceil(d / step));
      for (let k = 1; k <= n; k++) {
        out.push({ x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n });
      }
    }
    return out;
  }

  function snapPointToMask(p) {    if (!S.mask) return p;
    const rad = Math.max(3, Math.min(10, S.lineWidth));
    const cx = Math.round(p.x);
    const cy = Math.round(p.y);
    let bx = -1, by = -1, best = rad * rad + 0.001;
    const x0 = Math.max(0, cx - rad), x1 = Math.min(S.W - 1, cx + rad);
    const y0 = Math.max(0, cy - rad), y1 = Math.min(S.H - 1, cy + rad);
    for (let y = y0; y <= y1; y++) {
      const row = y * S.W;
      for (let x = x0; x <= x1; x++) {
        if (!S.mask[row + x]) continue;
        const dx = x - p.x, dy = y - p.y;
        const d = dx * dx + dy * dy;
        if (d < best) { best = d; bx = x; by = y; }
      }
    }
    return bx >= 0 ? { x: bx + 0.5, y: by + 0.5 } : p;
  }

  function penMaskRadius(width) {
    return Math.max(0.5, width / 2 - 0.5);
  }

  function stampPenDisc(cx, cy, r, idx, old) {
    // 至少保证采样点本身被写入，1px 细线也不会因亚像素取整而断开
    const ccx = Math.round(cx);
    const ccy = Math.round(cy);
    if (ccx >= 0 && ccx < S.W && ccy >= 0 && ccy < S.H) {
      const cp = ccy * S.W + ccx;
      if (S.mask[cp] !== 1) {
        if (idx) {
          idx.push(cp);
          old.push(S.mask[cp]);
        }
        S.mask[cp] = 1;
      }
    }
    if (r <= 0.5) return;
    const x0 = Math.max(0, Math.floor(cx - r));
    const x1 = Math.min(S.W - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const y1 = Math.min(S.H - 1, Math.ceil(cy + r));
    const r2 = r * r;
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      const row = y * S.W;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        if (dx * dx + dy * dy > r2) continue;
        const p = row + x;
        if (S.mask[p] === 1) continue;
        if (idx) {
          idx.push(p);
          old.push(S.mask[p]);
        }
        S.mask[p] = 1;
      }
    }
  }

  function drawPathOnCtx(ctx, samples, width, closed, color) {
    if (!ctx || !samples || !samples.length) return;
    ctx.save();
    ctx.strokeStyle = normalizeHex(color || '#141821');
    ctx.lineWidth = Math.max(1, width || 1);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (let i = 0; i < samples.length; i++) {
      if (i) ctx.lineTo(samples[i].x, samples[i].y);
      else ctx.moveTo(samples[i].x, samples[i].y);
    }
    if (closed) ctx.closePath();
    ctx.stroke();
    ctx.restore();
  }

  function rebuildPenCanvas() {
    if (!S.penCtx || !S.penCanvas) return;
    S.penCtx.clearRect(0, 0, S.W, S.H);
    for (let i = 0; i < S.penPaths.length; i++) {
      const path = S.penPaths[i];
      drawPathOnCtx(S.penCtx, path.samples, path.width, path.closed, path.color || '#141821');
    }
  }

  function drawStoredPensToLineCtx() {
    if (!S.lineCtx || !S.penPaths.length) return;
    for (let i = 0; i < S.penPaths.length; i++) {
      const path = S.penPaths[i];
      drawPathOnCtx(S.lineCtx, path.samples, path.width, path.closed, path.color || '#141821');
    }
  }

  function drawCommittedPen(samples, closed, color) {
    if (!S.lineCtx) return;
    drawPathOnCtx(S.lineCtx, samples, S.lineWidth, closed, color || S.penColor);
  }

  function sampleArc(p0, pm, p1) {
    const ax = p0.x, ay = p0.y;
    const bx = pm.x, by = pm.y;
    const cx = p1.x, cy = p1.y;
    const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
    if (Math.abs(d) < 1e-6) return [p0, pm, p1];
    const a2 = ax * ax + ay * ay;
    const b2 = bx * bx + by * by;
    const c2 = cx * cx + cy * cy;
    const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
    const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
    const r = Math.hypot(ax - ux, ay - uy);
    if (!isFinite(r) || r < 0.01) return [p0, pm, p1];
    const a0 = Math.atan2(ay - uy, ax - ux);
    const am = Math.atan2(by - uy, bx - ux);
    const a1 = Math.atan2(cy - uy, cx - ux);
    const TAU = Math.PI * 2;
    const norm = function (a) {
      a %= TAU;
      if (a < 0) a += TAU;
      return a;
    };
    const ccw = norm(a1 - a0);
    const midCcw = norm(am - a0);
    const sweep = midCcw <= ccw ? ccw : -(TAU - ccw);
    const seg = Math.max(12, Math.min(220, Math.ceil(Math.abs(sweep) * Math.max(r, 1) / 2)));
    const out = [];
    for (let i = 0; i <= seg; i++) {
      const a = a0 + sweep * i / seg;
      out.push({ x: ux + Math.cos(a) * r, y: uy + Math.sin(a) * r });
    }
    return out;
  }

  function commitSamples(samples, closed, width, color, quiet) {
    if (!S.pen || !samples || samples.length < 2) return;
    const dense = densifyPath(samples, Math.max(0.6, Math.min(1.5, width * 0.4)));
    const idx = [];
    const old = [];
    const r = penMaskRadius(width);
    for (let i = 0; i < dense.length; i++) {
      stampPenDisc(dense[i].x, dense[i].y, r, idx, old);
    }
    if (!idx.length) {
      if (!quiet) toast('这条线已经在原线条上了');
      S.pen.points.length = 0;
      S.pen.preview = null;
      S.pen.nearStart = false;
      updatePenBar();
      render();
      return;
    }
    const path = {
      id: ++S.penId, samples: samples, width: width, closed: closed,
      color: normalizeHex(color || S.penColor)
    };
    S.penPaths.push(path);
    rebuildPenCanvas();
    drawCommittedPen(samples, closed, path.color);
    pushHistory({ type: 'pen', idx: Uint32Array.from(idx), old: Uint8Array.from(old), value: 1, path: path });
    S.pen.points.length = 0;
    S.pen.preview = null;
    S.pen.nearStart = false;
    updatePenBar();
    render();
    runPipeline({ detect: false, message: '正在重新分割区域…' });
  }

  function commitArc(start, mid, end) {
    if (!S.pen) return;
    const samples = sampleArc(start, mid, end);
    if (samples.length < 2) {
      cancelPen();
      return;
    }
    commitSamples(samples, false, S.lineWidth, S.penColor);
  }

  function commitShape(kind, x0, y0, x1, y1) {
    let ax = Math.min(x0, x1), bx = Math.max(x0, x1);
    let ay = Math.min(y0, y1), by = Math.max(y0, y1);
    if (bx - ax < 1.5 || by - ay < 1.5) {
      cancelPen(true);
      return;
    }
    let samples;
    if (kind === 'rect') {
      samples = [
        { x: ax, y: ay }, { x: bx, y: ay },
        { x: bx, y: by }, { x: ax, y: by }
      ];
    } else {
      const cx = (ax + bx) / 2, cy = (ay + by) / 2;
      const rx = (bx - ax) / 2, ry = (by - ay) / 2;
      const seg = Math.max(40, Math.min(260, Math.ceil((rx + ry) * 0.7)));
      samples = [];
      for (let i = 0; i < seg; i++) {
        const a = i / seg * Math.PI * 2;
        samples.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
      }
    }
    commitSamples(samples, true, S.lineWidth, S.penColor);
  }

  function addNormalPenPoint(x, y) {
    if (!S.pen) S.pen = freshPenState();
    const first = S.pen.points[0];
    if (S.pen.points.length >= 3 && first &&
        Math.hypot((first.x - x) * S.zoom, (first.y - y) * S.zoom) <= PEN_CLOSE_PX) {
      commitPen(true);
      return;
    }
    const last = S.pen.points[S.pen.points.length - 1];
    if (last && Math.hypot((last.x - x) * S.zoom, (last.y - y) * S.zoom) < 2.5) return;
    S.pen.points.push({ x: x, y: y });
    S.pen.preview = { x: x, y: y };
    S.pen.nearStart = false;
    updatePenBar();
    requestRender();
  }

  function addArcPenPoint(x, y) {
    if (!S.pen) S.pen = freshPenState();
    if (S.pen.points.length >= 2) {
      commitArc(S.pen.points[0], { x: x, y: y }, S.pen.points[1]);
      return;
    }
    S.pen.points.push({ x: x, y: y });
    S.pen.preview = { x: x, y: y };
    S.pen.nearStart = false;
    updatePenBar();
    requestRender();
  }

  function addPenPointAtPointer() {
    if (!S.img || !S.pen) return;
    if (S.pen.mode === 'rect' || S.pen.mode === 'ellipse') return;
    if (!S.pointer.inside) {
      toast('把鼠标移到画布上，再按空格加点');
      return;
    }
    if (S.pen.mode === 'arc') addArcPenPoint(S.pointer.x, S.pointer.y);
    else addNormalPenPoint(S.pointer.x, S.pointer.y);
  }

  function commitPen(closed, quiet) {
    if (!S.img || !S.pen) return;
    if (S.pen.mode === 'rect' || S.pen.mode === 'ellipse') return;
    if (S.pen.mode === 'arc') {
      if (S.pen.points.length >= 2) {
        const mid = (S.pen.preview && S.pointer.inside) ? S.pen.preview : S.pen.points[1];
        commitArc(S.pen.points[0], mid, S.pen.points[1]);
      } else {
        cancelPen();
      }
      return;
    }
    const pts = [];
    for (let i = 0; i < S.pen.points.length; i++) {
      const p = S.pen.points[i];
      const q = pts[pts.length - 1];
      if (!q || Math.hypot(p.x - q.x, p.y - q.y) * S.zoom >= 2.5) pts.push({ x: p.x, y: p.y });
    }
    if (!closed && pts.length >= 3 && S.pen.autoClose !== false) closed = true;
    if (closed && pts.length >= 3) {
      const a = pts[0], b = pts[pts.length - 1];
      if (Math.hypot(a.x - b.x, a.y - b.y) * S.zoom < 8) pts.pop();
    }
    if (pts.length < 2) {
      cancelPen();
      return;
    }
    if (closed && pts.length < 3) {
      toast('至少 3 个点才能闭合');
      return;
    }
    if (!closed) {
      pts[0] = snapPointToMask(pts[0]);
      pts[pts.length - 1] = snapPointToMask(pts[pts.length - 1]);
    }
    const samples = samplePenPath(pts, S.pen.mode, closed);
    commitSamples(samples, closed, S.lineWidth, S.penColor, quiet);
  }

  function drawPenPreview() {
    if (!S.pen) return;
    if (S.drag && S.drag.type === 'penShape') {
      const d = S.drag;
      const x0 = Math.min(d.x0, d.x1), x1 = Math.max(d.x0, d.x1);
      const y0 = Math.min(d.y0, d.y1), y1 = Math.max(d.y0, d.y1);
      const z = S.zoom, ox = S.panX, oy = S.panY;
      vctx.save();
      vctx.strokeStyle = normalizeHex(S.penColor || '#141821');
      vctx.lineWidth = Math.max(1, S.lineWidth * z);
      vctx.lineCap = 'round';
      vctx.lineJoin = 'round';
      vctx.beginPath();
      if (d.kind === 'ellipse') {
        vctx.ellipse(ox + (x0 + x1) / 2 * z, oy + (y0 + y1) / 2 * z,
          Math.abs(x1 - x0) / 2 * z, Math.abs(y1 - y0) / 2 * z, 0, 0, Math.PI * 2);
      } else {
        vctx.rect(ox + x0 * z, oy + y0 * z, (x1 - x0) * z, (y1 - y0) * z);
      }
      vctx.stroke();
      vctx.restore();
      return;
    }
    const pts = S.pen.points;
    if (!pts.length) return;
    const near = S.pen.nearStart && pts.length >= 3 && S.pen.mode !== 'arc';
    let samples = null;
    if (S.pen.mode === 'arc') {
      if (pts.length >= 2) {
        const mid = (S.pen.preview && S.pointer.inside) ? S.pen.preview : pts[1];
        samples = sampleArc(pts[0], mid, pts[1]);
      }
    } else {
      const list = pts.slice();
      if (!near && S.pen.preview && S.pointer.inside) list.push({ x: S.pen.preview.x, y: S.pen.preview.y });
      if (list.length >= 2) samples = samplePenPath(list, S.pen.mode, near);
    }
    if (samples && samples.length >= 2) {
      const z = S.zoom, ox = S.panX, oy = S.panY;
      const previewColor = normalizeHex(S.penColor || '#141821');
      vctx.save();
      vctx.lineCap = 'round';
      vctx.lineJoin = 'round';
      vctx.beginPath();
      for (let i = 0; i < samples.length; i++) {
        const sx = ox + samples[i].x * z;
        const sy = oy + samples[i].y * z;
        if (i) vctx.lineTo(sx, sy); else vctx.moveTo(sx, sy);
      }
      if (near) vctx.closePath();
      vctx.globalAlpha = 0.22;
      vctx.strokeStyle = previewColor;
      vctx.lineWidth = Math.max(1, S.lineWidth * z);
      vctx.stroke();
      vctx.globalAlpha = 0.95;
      vctx.strokeStyle = previewColor;
      vctx.lineWidth = 1.6;
      vctx.stroke();
      vctx.restore();
    }
    vctx.save();
    for (let i = 0; i < pts.length; i++) {
      const sx = S.panX + pts[i].x * S.zoom;
      const sy = S.panY + pts[i].y * S.zoom;
      vctx.beginPath();
      vctx.arc(sx, sy, i === 0 ? 4 : 3.2, 0, Math.PI * 2);
      vctx.fillStyle = i === 0 ? '#ffd2ae' : '#ff8a3d';
      vctx.fill();
      vctx.lineWidth = 1.4;
      vctx.strokeStyle = '#141820';
      vctx.stroke();
    }
    if (near) {
      const sx = S.panX + pts[0].x * S.zoom;
      const sy = S.panY + pts[0].y * S.zoom;
      vctx.beginPath();
      vctx.arc(sx, sy, 8, 0, Math.PI * 2);
      vctx.strokeStyle = '#ff8a3d';
      vctx.lineWidth = 1.5;
      vctx.stroke();
      vctx.font = '11px "Microsoft YaHei", sans-serif';
      vctx.fillStyle = '#ffb06b';
      vctx.fillText('闭合', sx + 11, sy - 9);
    }
    vctx.restore();
  }

  /* ===================== 填色方式 ===================== */
  function setPresetChips(kind) {
    el.presetLineart.classList.toggle('active', kind === 'lineart');
    el.presetPhoto.classList.toggle('active', kind === 'photo');
  }

  function updateManualUI() {
    el.chkManual.checked = !!S.manualOnly;
    el.autoDetectBody.classList.toggle('is-disabled', !!S.manualOnly);
    el.manualHint.hidden = !S.manualOnly;
    const disableExpand = S.renderMode === '3d' || !!S.manualOnly;
    el.expand.disabled = disableExpand;
    const expandField = el.expand.closest('.field');
    if (expandField) expandField.classList.toggle('is-disabled', disableExpand);
  }

  function updateModeUI() {    const is3d = S.renderMode === '3d';

    el.mode3d.classList.toggle('active', is3d);
    el.modeFlat.classList.toggle('active', !is3d);

    el.shading.disabled = !is3d;
    el.shadingField.classList.toggle('is-disabled', !is3d);
    el.shadingVal.textContent = Math.round(S.shading * 100);

    const disableExpand = is3d || S.manualOnly;
    el.expand.disabled = disableExpand;
    const expandField = el.expand.closest('.field');
    if (expandField) expandField.classList.toggle('is-disabled', disableExpand);

    el.chkGuide.disabled = is3d;
    if (is3d) {
      el.chkGuide.checked = true;
      S.showGuide = true;
    }
    el.guideCheck.classList.toggle('is-disabled', is3d);

    el.chkTransparent.disabled = is3d;
    el.transparentCheck.classList.toggle('is-disabled', is3d);
    if (is3d) {
      el.chkTransparent.checked = false;
      S.transparentExport = false;
    }

    el.linesLabel.textContent = is3d ? '显示识别线' : '提取线条';
    el.chkLines.checked = S.showLines;
    el.modeHint.textContent = is3d
      ? '油漆桶和涂色笔都会按原图明暗自动加深/提亮选中的颜色：深色区更暗、高光更亮；用「光影强度」控制幅度。'
      : '输出干净色块 + 提取线条，适合黑白线稿；白边消除只在平涂模式生效。';

    paintRange(el.shading);
  }

  function setRenderMode(mode) {
    if (mode === S.renderMode) return;
    S.renderMode = mode;
    S.showLines = mode !== '3d';
    S.showGuide = true;
    updateModeUI();
    paintFills();
    rebuildBrushCanvas();
    render();
    toast(mode === '3d'
      ? '立体改色：保留原图光影'
      : (S.recolor.dirty ? '平涂线稿：选择性改色结果不会导出' : '平涂线稿：色块 + 提取线条'));
    markProjectDirty('切换填色方式');
  }

  function applyPreset(kind) {
    S.params = Object.assign({}, kind === 'photo' ? PRESET_3D : PRESET_LINEART);
    S.renderMode = kind === 'photo' ? '3d' : 'flat';
    S.showLines = kind !== 'photo';
    S.showGuide = true;
    S.shading = kind === 'photo' ? 0.78 : 0.75;
    S.protectBg = kind === 'photo';
    setPresetChips(kind);
    syncParamsUI();
    paintFills();
    render();
    runPipeline({
      detect: true,
      message: kind === 'photo' ? '正在识别 3D 图…' : '正在识别线条…'
    });
    markProjectDirty('应用工作流预设');
  }

  /* ===================== 导出 ===================== */
  function exportPNG() {
    if (!S.img || !S.labels) return;
    if (S.processing) {
      toast('正在处理，请稍候再导出');
      return;
    }
    const W = S.W, H = S.H;
    const c = makeCanvas(W, H);
    const g = c.getContext('2d');
    const is3d = S.renderMode === '3d';

    if (is3d) {
      // ColorRangeRecolor 的结果已经写进 recolorCanvas，导出时作为底图
      g.drawImage(S.recolorCanvas || S.guideCanvas, 0, 0);
    } else if (!S.transparentExport) {
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, W, H);
    }

    let fillSource = S.fillCanvas;
    if (S.showRegions) {
      const tmp = makeCanvas(W, H);
      const tctx = tmp.getContext('2d');
      const timg = tctx.createImageData(W, H);
      Vision.paintFills(
        timg, S.labels, S.colors, S.mask, W, H,
        S.manualOnly ? 0 : (is3d ? 1 : S.expand), false, S.regionCount,
        is3d ? { shaded: true, gray: S.gray, regionMean: S.regionMean, strength: S.shading, lightEdge: true } : null
      );
      tctx.putImageData(timg, 0, 0);
      fillSource = tmp;
    }
    g.drawImage(fillSource, 0, 0);
    if (S.brushCanvas) {
      rebuildBrushCanvas();
      g.drawImage(S.brushCanvas, 0, 0);
    }
    if (S.showLines) {
      g.globalAlpha = is3d ? 0.38 : 1;
      g.drawImage(S.lineCanvas, 0, 0);
      g.globalAlpha = 1;
    }
    if (S.penCanvas) g.drawImage(S.penCanvas, 0, 0);

    const base = (S.name || '涂装').replace(/\.[^.]+$/, '').slice(0, 40) || '涂装';
    const filename = base + '-涂装.png';

    if (c.toBlob) {
      c.toBlob(function (blob) {
        if (!blob) {
          toast('导出失败，请重试');
          return;
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
        toast('已导出 ' + filename);
      }, 'image/png');
    } else {
      const a = document.createElement('a');
      a.href = c.toDataURL('image/png');
      a.download = filename;
      a.click();
    }
  }

  /* ===================== 内置示例线稿 ===================== */
  function makeSample() {
    const W = 1000, H = 1120;
    const c = makeCanvas(W, H);
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, W, H);
    g.strokeStyle = '#14161a';
    g.lineWidth = 5;
    g.lineJoin = 'round';
    g.lineCap = 'round';

    const poly = function (pts, fill) {
      g.beginPath();
      pts.forEach(function (p, i) { i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]); });
      g.closePath();
      if (fill) { g.fillStyle = '#ffffff'; g.fill(); }
      g.stroke();
    };
    const line = function (pts, close) {
      g.beginPath();
      pts.forEach(function (p, i) { i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]); });
      if (close) g.closePath();
      g.stroke();
    };
    const circle = function (x, y, r) {
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.stroke();
    };

    // 胸甲
    poly([[348, 700], [652, 700], [676, 1078], [324, 1078]], true);
    line([[410, 722], [500, 852], [590, 722]]);
    line([[500, 852], [500, 1078]]);
    line([[330, 944], [670, 944]]);
    poly([[424, 976], [476, 976], [476, 1040], [424, 1040]], true);
    poly([[524, 976], [576, 976], [576, 1040], [524, 1040]], true);
    line([[438, 990], [438, 1026]]);
    line([[462, 990], [462, 1026]]);
    line([[538, 990], [538, 1026]]);
    line([[562, 990], [562, 1026]]);

    // 肩甲
    poly([[48, 748], [326, 712], [350, 1078], [48, 1078]], true);
    poly([[952, 748], [674, 712], [650, 1078], [952, 1078]], true);
    line([[48, 802], [331, 774]]);
    line([[48, 930], [339, 898]]);
    line([[952, 802], [669, 774]]);
    line([[952, 930], [661, 898]]);
    for (let i = 0; i < 4; i++) {
      const y = 976 + i * 20;
      poly([[110, y], [250, y], [238, y + 12], [98, y + 12]]);
      poly([[890, y], [750, y], [762, y + 12], [902, y + 12]]);
    }

    // 颈部（上端会被头盔遮住）
    poly([[462, 536], [538, 536], [538, 724], [462, 724]], true);
    line([[462, 636], [538, 636]]);
    line([[462, 700], [388, 736]]);
    line([[538, 700], [612, 736]]);

    // 头盔
    g.beginPath();
    g.moveTo(500, 96);
    g.bezierCurveTo(610, 96, 700, 178, 724, 308);
    g.bezierCurveTo(744, 420, 710, 500, 640, 532);
    g.lineTo(360, 532);
    g.bezierCurveTo(290, 500, 256, 420, 276, 308);
    g.bezierCurveTo(300, 178, 390, 96, 500, 96);
    g.closePath();
    g.fillStyle = '#ffffff';
    g.fill();
    g.stroke();

    // 面罩
    poly([[386, 330], [614, 330], [642, 466], [566, 548], [434, 548], [358, 466]], true);
    // 眼部
    poly([[394, 356], [480, 340], [490, 392], [404, 406]], true);
    poly([[606, 356], [520, 340], [510, 392], [596, 406]], true);
    // 额头
    poly([[462, 188], [538, 188], [550, 286], [450, 286]], true);
    line([[500, 188], [500, 286]]);
    // 天线
    poly([[498, 228], [352, 102], [338, 132], [472, 264]], true);
    poly([[502, 228], [648, 102], [662, 132], [528, 264]], true);
    // 口部散热口
    poly([[448, 472], [552, 472], [552, 522], [448, 522]], true);
    for (let x = 470; x <= 530; x += 15) line([[x, 472], [x, 522]]);
    // 脸颊
    poly([[404, 430], [438, 422], [452, 500], [414, 510]], true);
    poly([[596, 430], [562, 422], [548, 500], [586, 510]], true);
    // 耳部
    circle(312, 392, 46);
    circle(312, 392, 22);
    circle(688, 392, 46);
    circle(688, 392, 22);
    line([[298, 332], [318, 452]]);
    line([[702, 332], [682, 452]]);
    // 头顶细节
    line([[420, 150], [420, 190]]);
    line([[580, 150], [580, 190]]);
    // 下巴
    poly([[462, 548], [538, 548], [522, 588], [478, 588]], true);

    return c;
  }

  function loadSample(showToast) {
    S.projectOpenGen++;
    ingest(makeSample(), '高达头部示例');
    if (showToast !== false) toast('示例线稿已载入，直接点区域就能上色');
  }

  /* ===================== 事件绑定 ===================== */
  function bindEvents() {
    el.openBtn.addEventListener('click', function () { el.fileInput.click(); });
    el.emptyOpen.addEventListener('click', function () { el.fileInput.click(); });
    el.fileInput.addEventListener('change', function () {
      const f = el.fileInput.files && el.fileInput.files[0];
      if (f) loadFile(f);
      el.fileInput.value = '';
    });
    el.saveProjectBtn.addEventListener('click', saveProject);
    el.openProjectBtn.addEventListener('click', function () { el.projectInput.click(); });
    el.projectInput.addEventListener('change', function () {
      const f = el.projectInput.files && el.projectInput.files[0];
      if (f) openProjectFile(f);
      el.projectInput.value = '';
    });
    el.restoreProjectBtn.addEventListener('click', restoreAutosaveDraft);
    el.dismissRecoveryBtn.addEventListener('click', hideRecoveryNotice);
    el.sampleBtn.addEventListener('click', loadSample);
    el.emptySample.addEventListener('click', loadSample);
    el.compareBtn.addEventListener('click', function () {
      if (!S.img) return;
      S.compareLocked = !S.compareLocked;
      updateCompareUI();
      render();
    });
    el.exportBtn.addEventListener('click', exportPNG);

    el.zoomIn.addEventListener('click', function () { zoomAt(S.zoom * 1.25, viewW / 2, viewH / 2); });
    el.zoomOut.addEventListener('click', function () { zoomAt(S.zoom / 1.25, viewW / 2, viewH / 2); });
    el.zoomFit.addEventListener('click', function () { S.userZoomed = false; fitView(); });

    el.tools.forEach(function (b) {
      b.addEventListener('click', function () { setTool(b.dataset.tool); });
    });

    el.brushSize.addEventListener('input', function () {
      S.brushSize = +el.brushSize.value;
      syncBrushSizeUI();
      requestRender();
      markProjectDirty('调整笔刷大小');
    });
    el.paintSize.addEventListener('input', function () {
      S.brushSize = +el.paintSize.value;
      syncBrushSizeUI();
      requestRender();
      markProjectDirty('调整笔刷大小');
    });
    el.brushOpacity.addEventListener('input', function () {
      S.brushOpacity = clamp((+el.brushOpacity.value) / 100, 0.05, 1);
      el.brushOpacityVal.textContent = el.brushOpacity.value;
      paintRange(el.brushOpacity);
      requestRender();
      markProjectDirty('调整笔刷浓度');
    });
    el.brushHardness.addEventListener('input', function () {
      S.brushHardness = clamp((+el.brushHardness.value) / 100, 0, 1);
      el.brushHardnessVal.textContent = el.brushHardness.value;
      paintRange(el.brushHardness);
      requestRender();
      markProjectDirty('调整笔刷硬度');
    });

    // 画线
    el.penModeLine.addEventListener('click', function () {
      setPenMode('line');
    });
    el.penModeCurve.addEventListener('click', function () {
      setPenMode('curve');
    });
    el.penGeom.addEventListener('change', function () {
      setPenMode(el.penGeom.value || 'curve');
    });
    el.penWidth.addEventListener('input', function () {
      S.lineWidth = clamp(+el.penWidth.value, 1, 40);
      el.penWidthVal.textContent = S.lineWidth;
      paintRange(el.penWidth);
      requestRender();
      markProjectDirty('调整画线宽度');
    });
    el.penColor.addEventListener('input', function () {
      S.penColor = normalizeHex(el.penColor.value);
      requestRender();
      markProjectDirty('调整画线颜色');
    });
    el.penColor.addEventListener('change', function () {
      S.penColor = normalizeHex(el.penColor.value);
      requestRender();
      markProjectDirty('调整画线颜色');
    });
    el.penAutoClose.addEventListener('change', function () {
      if (!S.pen) S.pen = freshPenState();
      S.pen.autoClose = el.penAutoClose.checked;
      markProjectDirty('调整自动闭合');
    });
    el.selRect.addEventListener('click', function () {
      S.selMode = 'rect';
      updateSelBar();
      requestRender();
      markProjectDirty('调整选区模式');
    });
    el.selLasso.addEventListener('click', function () {
      S.selMode = 'lasso';
      updateSelBar();
      requestRender();
      markProjectDirty('调整选区模式');
    });
    el.selClear.addEventListener('click', function () { clearSelection(); });
    el.penClose.addEventListener('click', function () { commitPen(true); });
    el.penFinish.addEventListener('click', function () { commitPen(false); });
    el.penCancel.addEventListener('click', function () { cancelPen(); });
    view.addEventListener('dblclick', function (e) {
      if (S.tool === 'pen') {
        e.preventDefault();
        if (S.pen && (S.pen.mode === 'rect' || S.pen.mode === 'ellipse' || S.pen.mode === 'arc')) return;
        commitPen(false);
      }
    });

    el.railUndo.addEventListener('click', undo);
    el.railRedo.addEventListener('click', redo);
    el.clearBtn.addEventListener('click', clearColors);
    el.rerunBtn.addEventListener('click', function () {
      runPipeline({ detect: true, message: '正在重新识别线条…' });
    });

    // 颜色
    el.hexInput.addEventListener('change', function () {
      commitHex();
    });
    el.hexInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitHex();
        el.hexInput.blur();
      }
    });
    el.colorInput.addEventListener('input', function () {
      setColor(el.colorInput.value);
    });
    el.colorAlpha.addEventListener('input', function () {
      S.colorAlpha = clamp((+el.colorAlpha.value) / 100, 0, 1);
      updateColorAlphaUI();
      markProjectDirty('调整颜色透明度');
    });
    el.transparentBtn.addEventListener('click', function () {
      if (S.transparent) setColor(S.color);
      else setTransparent();
    });

    // 选择性改色 / Selective Recolor
    el.recolorPickBtn.addEventListener('click', function () {
      if (S.recolor.picking) stopRecolorPick();
      else startRecolorPick();
    });
    el.recolorTolerance.addEventListener('input', function () {
      S.recolor.tolerance = clamp(+el.recolorTolerance.value, 0, 100);
      el.recolorToleranceVal.textContent = S.recolor.tolerance;
      paintRange(el.recolorTolerance);
      if (S.recolor.target != null) {
        // 容差变了：先撤掉旧线框和预览，重新算完再允许应用
        clearRecolorPreviewLayers();
        clearRecolorOutline();
        setRecolorStatus('正在更新颜色范围线框…');
        scheduleRecolorRebuild(130);
      } else {
        updateRecolorUI();
      }
      markProjectDirty('调整颜色容差');
    });
    el.recolorCoverage.addEventListener('input', function () {
      S.recolor.coverage = clamp(+el.recolorCoverage.value, 0, 100);
      el.recolorCoverageVal.textContent = S.recolor.coverage;
      paintRange(el.recolorCoverage);
      if (S.recolor.target != null) {
        clearRecolorPreviewLayers();
        clearRecolorOutline();
        setRecolorStatus('正在更新覆盖范围…');
        scheduleRecolorRebuild(130);
      } else {
        updateRecolorUI();
      }
      markProjectDirty('调整覆盖力度');
    });
    el.chkRecolorRestrict.addEventListener('change', function () {
      S.recolor.restrict = el.chkRecolorRestrict.checked;
      if (S.recolor.target == null) {
        updateRecolorUI();
        return;
      }
      if (S.recolor.restrict && !S.selMask) {
        cancelRecolorPending(true);
        setRecolorStatus('已开启「限定在当前选区」：请拖动框选一个区域', 'warn');
        setRecolorMode('rect');
        toast('请先在画面上拖动框选区域');
        return;
      }
      refreshRecolorSelection();
      toast(S.recolor.restrict ? '颜色范围已限定在当前选区' : '颜色范围已恢复全图');
      markProjectDirty('调整改色范围');
    });
    el.chkRecolorRange.addEventListener('change', function () {
      S.recolor.showRange = el.chkRecolorRange.checked;
      rebuildRecolorOutline();
      requestRender();
      markProjectDirty('调整线框显示');
    });
    el.recolorPreviewBtn.addEventListener('click', previewRecolor);
    el.recolorPreviewBtnBar.addEventListener('click', previewRecolor);
    el.recolorApplyBtn.addEventListener('click', applyRecolor);
    el.recolorApplyBtnBar.addEventListener('click', applyRecolor);
    el.recolorResetBtn.addEventListener('click', resetRecolor);
    el.recolorModePick.addEventListener('click', function () { setRecolorMode('pick'); });
    el.recolorModeRect.addEventListener('click', function () { setRecolorMode('rect'); });
    el.recolorModeLasso.addEventListener('click', function () { setRecolorMode('lasso'); });
    el.recolorRegionClear.addEventListener('click', clearRecolorRegion);

    // 参数
    const rerun = debounce(function () {
      runPipeline({ detect: true, message: '正在更新识别结果…' });
    }, 380);

    function bindParam(input, label, key) {
      input.addEventListener('input', function () {
        S.params[key] = +input.value;
        label.textContent = input.value;
        paintRange(input);
        el.presetLineart.classList.remove('active');
        el.presetPhoto.classList.remove('active');
        rerun();
        markProjectDirty('调整识别参数');
      });
    }
    bindParam(el.sensitivity, el.sensVal, 'sensitivity');
    bindParam(el.thickness, el.thickVal, 'thickness');
    bindParam(el.smooth, el.smoothVal, 'smooth');
    bindParam(el.dark, el.darkVal, 'dark');

    const resegment = debounce(function () {
      runPipeline({ detect: false, message: '正在重新分区…' });
    }, 300);

    el.colorTol.addEventListener('input', function () {
      S.params.colorTol = +el.colorTol.value;
      el.colorTolVal.textContent = el.colorTol.value;
      paintRange(el.colorTol);
      el.presetLineart.classList.remove('active');
      el.presetPhoto.classList.remove('active');
      resegment();
      markProjectDirty('调整颜色容差');
    });

    el.presetLineart.addEventListener('click', function () {
      applyPreset('lineart');
    });
    el.presetPhoto.addEventListener('click', function () {
      applyPreset('photo');
    });

    // 填色方式
    el.mode3d.addEventListener('click', function () { setRenderMode('3d'); });
    el.modeFlat.addEventListener('click', function () { setRenderMode('flat'); });
    el.shading.addEventListener('input', function () {
      S.shading = (+el.shading.value) / 100;
      el.shadingVal.textContent = el.shading.value;
      paintRange(el.shading);
      debouncePaint();
      markProjectDirty('调整光影强度');
    });

    el.chkManual.addEventListener('change', function () {
      S.manualOnly = el.chkManual.checked;
      updateManualUI();
      if (S.manualOnly) setTool('pen');
      runPipeline({
        detect: true,
        message: S.manualOnly ? '正在切换手动分区…' : '正在自动识别线条…'
      });
      markProjectDirty('切换分区方式');
    });

    // 显示
    el.chkGuide.addEventListener('change', function () {
      S.showGuide = el.chkGuide.checked;
      render();
      markProjectDirty('调整底图显示');
    });
    el.chkLines.addEventListener('change', function () {
      S.showLines = el.chkLines.checked;
      render();
      markProjectDirty('调整线条显示');
    });
    el.chkRegions.addEventListener('change', function () {
      S.showRegions = el.chkRegions.checked;
      paintFills();
      render();
      markProjectDirty('调整区域预览');
    });
    el.chkFocus.addEventListener('change', function () {
      S.focusMode = el.chkFocus.checked;
      S.focusRegion = 0;
      if (S.focusMode) {
        setTool('fill');
        toast('点击一个区域聚焦，再点同一区域填色');
      }
      rebuildFocusOverlay();
      render();
      markProjectDirty('调整聚焦区域');
    });
    el.chkProtect.addEventListener('change', function () {
      S.protectBg = el.chkProtect.checked;
      runPipeline({ detect: false, message: S.protectBg ? '正在保护背景…' : '正在恢复背景…' });
      markProjectDirty('调整背景保护');
    });
    el.chkTransparent.addEventListener('change', function () {
      S.transparentExport = el.chkTransparent.checked;
      markProjectDirty('调整透明导出');
    });

    el.expand.addEventListener('input', function () {
      S.expand = +el.expand.value;
      el.expandVal.textContent = S.expand;
      paintRange(el.expand);
      debouncePaint();
      markProjectDirty('调整白边消除');
    });
    const debouncePaint = debounce(function () {
      paintFills();
      rebuildBrushCanvas();
      render();
    }, 90);

    // 画布
    view.addEventListener('pointerdown', onPointerDown);
    view.addEventListener('pointermove', onPointerMove);
    view.addEventListener('pointerup', onPointerUp);
    view.addEventListener('pointercancel', onPointerUp);
    view.addEventListener('lostpointercapture', onPointerUp);
    view.addEventListener('pointerleave', function () {
      if (S.drag) return;
      S.pointer.inside = false;
      if (S.pen) S.pen.preview = null;
      requestRender();
    });
    view.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    view.addEventListener('wheel', function (e) {
      if (!S.img) return;
      e.preventDefault();
      const r = view.getBoundingClientRect();
      const factor = Math.exp(-e.deltaY * 0.0012);
      zoomAt(S.zoom * factor, e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });

    // 拖放
    let dragDepth = 0;
    const hasFiles = function (e) {
      return e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') >= 0;
    };
    window.addEventListener('dragenter', function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth++;
      el.drop.classList.add('show');
    });
    window.addEventListener('dragover', function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', function (e) {
      if (!hasFiles(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) el.drop.classList.remove('show');
    });
    window.addEventListener('drop', function (e) {
      e.preventDefault();
      dragDepth = 0;
      el.drop.classList.remove('show');
      const f = e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) loadFile(f);
    });

    // 粘贴
    window.addEventListener('paste', function (e) {
      const items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        if (items[i].type && items[i].type.indexOf('image') === 0) {
          const f = items[i].getAsFile();
          if (f) {
            e.preventDefault();
            loadFile(f);
            return;
          }
        }
      }
    });

    // 键盘
    window.addEventListener('keydown', function (e) {
      const tag = (e.target && e.target.tagName) || '';
      if ((e.target && e.target.isContentEditable) || tag === 'BUTTON' || tag === 'A' ||
          tag === 'TEXTAREA' || tag === 'SELECT' ||
          tag === 'INPUT') return;

      if (e.code === 'Space') {
        if (S.tool === 'pen' && S.pen && S.img && !S.processing &&
            (S.pen.mode === 'line' || S.pen.mode === 'curve' || S.pen.mode === 'arc') &&
            !compareActive() && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          if (!e.repeat) addPenPointAtPointer();
          return;
        }
        if (!S.spaceDown) {
          S.spaceDown = true;
          applyCursor();
        }
        e.preventDefault();
        return;
      }

      const k = (e.key || '').toLowerCase();
      const mod = e.ctrlKey || e.metaKey;

      if (k === 'tab') {
        if (S.img && e.target === view && !e.shiftKey && !mod && !e.altKey) {
          e.preventDefault();
          S.compareHold = true;
          updateCompareUI();
          render();
        }
        return;
      }

      // 选择性改色：Esc 先退出取色 / 区域模式，再取消线框预览
      if (k === 'escape') {
        if (S.recolor.picking) {
          e.preventDefault();
          stopRecolorPick();
          return;
        }
        if (S.tool === 'recolor' && S.recolor.mode !== 'pick') {
          e.preventDefault();
          setRecolorMode('pick');
          return;
        }
        if (S.recolor.weights) {
          e.preventDefault();
          cancelRecolorPending(false);
          return;
        }
      }

      if (S.tool === 'pen' && S.pen) {
        if (k === 'escape') {
          e.preventDefault();
          cancelPen();
          return;
        }
        if (k === 'enter') {
          e.preventDefault();
          commitPen(false);
          return;
        }
        if ((k === 'backspace' || k === 'delete') && S.pen.points.length) {
          e.preventDefault();
          S.pen.points.pop();
          S.pen.nearStart = false;
          updatePenBar();
          requestRender();
          return;
        }
        if (mod && k === 'z' && !e.shiftKey && S.pen.points.length) {
          e.preventDefault();
          S.pen.points.pop();
          S.pen.nearStart = false;
          updatePenBar();
          requestRender();
          return;
        }
      }

      if (k === 'escape' && (S.selMask || S.selPoints.length)) {
        e.preventDefault();
        clearSelection();
        return;
      }

      if (mod && k === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
        return;
      }
      if (mod && k === 'y') {
        e.preventDefault();
        redo();
        return;
      }
      if (mod && k === 's') {
        e.preventDefault();
        exportPNG();
        return;
      }
      if (mod || e.altKey) return;

      switch (k) {
        case 'b': setTool('fill'); break;
        case 'c': setTool('paintbrush'); break;
        case 'x': setTool('eraser'); break;
        case 's': setTool('select'); break;
        case 'e': setTool('brush'); break;
        case 'p': setTool('pen'); break;
        case 'i': setTool('picker'); break;
        case 'r':
          setRecolorMode('pick');
          break;
        case 'h': setTool('pan'); break;
        case '0': S.userZoomed = false; fitView(); break;
        case '+':
        case '=': zoomAt(S.zoom * 1.2, viewW / 2, viewH / 2); break;
        case '-': zoomAt(S.zoom / 1.2, viewW / 2, viewH / 2); break;
        case '[': adjustBrush(-2); break;
        case ']': adjustBrush(2); break;
        case 'g':
          el.chkGuide.checked = !el.chkGuide.checked;
          el.chkGuide.dispatchEvent(new Event('change'));
          break;
        case 'l':
          el.chkLines.checked = !el.chkLines.checked;
          el.chkLines.dispatchEvent(new Event('change'));
          break;
        default:
          return;
      }
      e.preventDefault();
    });

    window.addEventListener('keyup', function (e) {
      if (e.code === 'Space') {
        S.spaceDown = false;
        applyCursor();
      }
      if (e.key === 'Tab' && S.compareHold) {
        S.compareHold = false;
        updateCompareUI();
        render();
      }
    });

    window.addEventListener('blur', function () {
      S.spaceDown = false;
      if (S.compareHold) {
        S.compareHold = false;
        updateCompareUI();
      }
      if (S.drag) {
        if (S.drag.type === 'stroke') endStroke();
        else if (S.drag.type === 'paint') endPaintStroke();
        else if (S.drag.type === 'selRect' || S.drag.type === 'selLasso') {
          S.drag = null;
          requestRender();
        } else if (S.drag.type === 'penShape') {
          S.drag = null;
          S.pen.preview = null;
          requestRender();
        } else if (S.drag.type === 'fill') {
          S.drag = null;
          flushFillGroup();
        } else {
          S.drag = null;
        }
      }
      applyCursor();
    });

    // 尺寸
    if (window.ResizeObserver) {
      new ResizeObserver(resizeView).observe(el.stage);
    }
    window.addEventListener('resize', resizeView);
  }

  function syncParamsUI() {
    el.sensitivity.value = S.params.sensitivity;
    el.sensVal.textContent = S.params.sensitivity;
    el.thickness.value = S.params.thickness;
    el.thickVal.textContent = S.params.thickness;
    el.smooth.value = S.params.smooth;
    el.smoothVal.textContent = S.params.smooth;
    el.dark.value = S.params.dark;
    el.darkVal.textContent = S.params.dark;
    el.colorTol.value = S.params.colorTol;
    el.colorTolVal.textContent = S.params.colorTol;
    [el.sensitivity, el.thickness, el.smooth, el.dark, el.colorTol].forEach(paintRange);

    el.expand.value = S.expand;
    el.expandVal.textContent = S.expand;
    paintRange(el.expand);

    el.brushSize.value = S.brushSize;
    el.brushSizeVal.textContent = S.brushSize;
    paintRange(el.brushSize);
    updateBrushBar();

    el.shading.value = Math.round(S.shading * 100);
    el.shadingVal.textContent = Math.round(S.shading * 100);
    paintRange(el.shading);

    updateColorAlphaUI();

    el.chkGuide.checked = S.showGuide;
    el.chkLines.checked = S.showLines;
    el.chkRegions.checked = S.showRegions;
    el.chkFocus.checked = S.focusMode;
    el.chkProtect.checked = S.protectBg;
    el.chkTransparent.checked = S.transparentExport;

    updateModeUI();
    updateManualUI();
  }

  /* ===================== 启动 ===================== */
  function init() {
    buildPalette();
    renderRecents();
    setColor(S.color);
    S.pen = freshPenState();
    syncParamsUI();
    updateRecolorUI();
    bindEvents();

    resizeView();
    setTool('fill');
    updateStats();
    updateHistoryUI();
    render();
    checkAutosaveOnStartup();
    window.addEventListener('beforeunload', function () {
      if (!S.img || !S.projectDirty || S.autosaveBusy) return;
      try {
        const project = collectProjectSnapshot();
        const light = {
          format: project.format, version: project.version, savedAt: project.savedAt,
          name: project.name, source: project.source, settings: project.settings,
          layers: {}, selection: {}, penPaths: [], history: []
        };
        localStorage.setItem(PROJECT_AUTOSAVE_LOCAL_KEY, JSON.stringify(light));
      } catch (error) { /* 页面关闭时尽力保存 */ }
    });

    // 方便展示 / 截图：index.html?demo=1 自动载入示例
    try {
      if (new URLSearchParams(location.search).get('demo') === '1') {
        setTimeout(function () { loadSample(false); }, 250);
      }
    } catch (e) { /* ignore */ }
  }

  /* 调试接口（也方便自动化测试） */
  window.__paint = {
    state: S,
    fillAt: function (x, y, global) { fillAt(x, y, !!global, false); },
    pick: pickColor,
    undo: undo,
    redo: redo,
    run: runPipeline,
    exportPNG: exportPNG,
    sample: loadSample,
    setColor: setColor,
    setTool: setTool,
    loadFile: loadFile,
    saveProject: saveProject,
    openProjectFile: openProjectFile,
    collectProjectSnapshot: collectProjectSnapshot,
    readAutosaveDraft: readAutosaveDraft,
    estimateRuntimeBytes: estimateRuntimeBytes,
    estimateHistoryBytes: estimateHistoryBytes,
    canAllocateProjectBytes: canAllocateProjectBytes,
    estimateImageBytes: estimateImageBytes,
    cancelPendingPipeline: cancelPendingPipeline,
    markProjectDirty: markProjectDirty,
    markProjectSaved: markProjectSaved,
    clearAutosave: function () {
      S.autosaveDraft = null;
      try { localStorage.removeItem(PROJECT_AUTOSAVE_LOCAL_KEY); } catch (error) { /* ignore */ }
      if (window.indexedDB) {
        openAutosaveDatabase('readwrite').then(function (ctx) {
          ctx.store.delete(PROJECT_AUTOSAVE_KEY);
          ctx.tx.oncomplete = function () { ctx.db.close(); };
        }).catch(function () { /* ignore */ });
      }
      hideRecoveryNotice();
    },
    selectRect: applyRectSelection,
    recolor: {
      pick: startRecolorPick,
      sample: sampleRecolorAt,
      preview: previewRecolor,
      apply: applyRecolor,
      reset: resetRecolor,
      setMode: setRecolorMode,
      clearRegion: clearRecolorRegion,
      cancel: function () { cancelRecolorPending(false); },
      setTolerance: function (v) {
        S.recolor.tolerance = clamp(+v || 0, 0, 100);
        if (S.recolor.target != null) refreshRecolorSelection();
        else updateRecolorUI();
      },
      setCoverage: function (v) {
        S.recolor.coverage = clamp(+v || 0, 0, 100);
        if (S.recolor.target != null) refreshRecolorSelection();
        else updateRecolorUI();
      },
      setRestrict: function (on) {
        S.recolor.restrict = !!on;
        if (S.recolor.target != null) refreshRecolorSelection();
        else updateRecolorUI();
      },
      state: function () {
        return {
          target: S.recolor.target,
          targetHex: S.recolor.targetHex,
          tolerance: S.recolor.tolerance,
          coverage: S.recolor.coverage,
          restrict: S.recolor.restrict,
          count: S.recolor.count,
          mode: S.recolor.mode,
          maskPending: S.recolor.maskPending,
          previewOn: S.recolor.previewOn,
          previewCount: S.recolor.previewCount,
          outlineSegments: S.recolorOutline ? S.recolorOutline.length / 4 : 0,
          dirty: S.recolor.dirty,
          picking: S.recolor.picking,
          status: S.recolor.status
        };
      }
    },
    recolorPixel: function (x, y) {
      if (!S.recolorImage) return null;
      const k = ((y | 0) * S.W + (x | 0)) * 4;
      const d = S.recolorImage.data;
      return { r: d[k], g: d[k + 1], b: d[k + 2], a: d[k + 3] };
    },
    originalPixel: function (x, y) {
      if (!S.srcData) return null;
      const k = ((y | 0) * S.W + (x | 0)) * 4;
      const d = S.srcData.data;
      return { r: d[k], g: d[k + 1], b: d[k + 2], a: d[k + 3] };
    },
    stats: function () {
      return {
        W: S.W, H: S.H, regions: S.regionCount,
        painted: S.colors ? S.colors.filter(function (c) { return c !== 0; }).length : 0,
        history: S.history.length, redo: S.redo.length,
        processing: S.processing, zoom: S.zoom,
        runtimeBytes: estimateRuntimeBytes(), memoryBudgetBytes: S.memoryBudgetBytes,
        pipelineGen: pipelineGen
      };
    }
  };

  init();
})();
