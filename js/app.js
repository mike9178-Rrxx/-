/* ============================================================
 * app.js — 涂装工坊 主程序
 * ============================================================ */
(function () {
  'use strict';

  const MAX_DIM = 2000;          // 处理分辨率上限（长边）
  const BARRIER = 0;
  const desktop = window.DesktopFiles;
  let projectSaving = null, webProjectFilename = '';
  let desktopClosing = false;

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
    drawingRange: null, lastDrawingSource: null, drawingRangeVisible: false,
    photoParts: [],
    photoProtections: [],
    detailVisible: true, detailOpacity: 1, pickerSource: 'composite', projectSwatches: [],

    // Selective Recolor / ColorRangeRecolor 图层
    recolorCanvas: null, recolorCtx: null, recolorImage: null,
    recolorPreviewCanvas: null, recolorPreviewCtx: null, recolorPreviewImage: null,
    recolorOutline: null,
    recolorOutlineCount: 0,
    recolorRangeOverlay: null,
    recolor: {
      target: null,           // 取色点颜色 0xRRGGBB；null = 尚未取色
      targetHex: '',
      seeds: [],
      transferMode: 'paint', filterExposure: 0,
      scope: 'local',
      includeBackground: true, showBackground: false, backgroundEdits: [], backgroundMode: '',
      edgeExpand: 2, coreWeights: null,
      materialWeights: null, pendingMaterialWeights: null, materialCount: 0, pendingMaterialCount: 0, materialReferenceY: null, paintReferenceY: null, exclusionMask: null,
      paintCoats: null,       // Last swatch (RGB) and confirmed coverage (high byte) at each painted pixel.
      requestId: 0, imageVersion: 0, backend: '', timings: {
        activeRangeCount: 0, pendingRangeCount: 0, activeWorkingBytes: 0,
        workerImagePosts: 0, workerContextPosts: 0, workerContextBytes: 0
      },
      tolerance: 40,
      thresholds: null,       // In simple mode each channel inherits tolerance.
      preciseSelection: true,
      coverage: 70,           // 明暗选取范围：同色亮部和暗部的纳入程度
      restrict: false,        // Restrict To Region / Localized Color Clusters
      picking: false,
      excluding: false,       // 点击画布中要排除的临时连通块
      mode: 'pick',           // pick | rect | lasso
      weights: null,          // Color Range Selection 结果
      count: 0,
      showRange: true,
      maskPending: false,
      frozen: false, repairing: false, repairErase: false, repairDiameter: 16, snapToEdge: true, editedMask: false,
      limited: false,         // 检测到可能外溢，已收紧范围
      previewOn: false,       // 只有显式预览后才更新改色预览层
      previewCount: 0,
      diagnostics: null,
      debug: null,
      dirty: false,           // recolorCanvas 是否已修改过原图
      status: '尚未拾取颜色',
      statusKind: ''
    },

    renderMode: 'flat',          // flat = 平涂线稿；3d = 保留光影改色
    workflow: 'recolor',         // lineart | render3d | recolor
    variants: [],
    currentVariantId: '',
    variantSwitchGen: 0,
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
    brushOpacity: 1, eraserStrength: 1,
    brushHardness: 0.75,
    brushPreset: 'hard', brushFlow: 1, brushSpacing: 0.16,
    brushPressure: 'off', brushStabilize: 0, brushEraseTarget: 'detail',

    params: { sensitivity: 55, dark: 45, thickness: 1, smooth: 1, colorTol: 30 },

    history: [],
    redo: [],
    historyBytes: 0,

    processing: false,
    pending: null,
    pendingFill: null,
    pendingProjectRestore: null,
    projectName: '',
    projectId: '',
    projectDirty: false,
    projectSavedAt: '',
    autosaveTimer: 0,
    autosaveBusy: false,
    autosaveDraft: null,
    autosaveRevision: 0,
    autosaveSavedRevision: -1,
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
  const vctx = view.getContext('2d', { willReadFrequently: true });
  const pixelGrid = $('#pixelGridOverlay'), pixelCell = $('#pixelCellHighlight');
  const pixelInfo = $('#pixelCellInfo'), pixelGridToggle = $('#pixelGridToggle');
  let pixelGridEnabled = true, pixelGridView = '', pixelCellPosition = null, pixelCellReading = null;
  const cursorLayer = $('#brushCursorLayer');
  const cursorCtx = cursorLayer.getContext('2d', { willReadFrequently: true });
  const strokeSample = $('#brushStrokeSample');
  const strokeSampleCanvas = $('#brushStrokeSampleCanvas');
  const strokeSamplePressure = $('#brushStrokeSamplePressure');
  let lastCursor = null;
  let strokeSampleKey = '', strokeSampleActive = false, strokeSampleDirty = false, strokeSampleTimer = 0;
  let strokeSamplePen = false;
  let viewW = 0, viewH = 0, dpr = 1;
  let renderQueued = false;
  let variantPress = null;
  let activeVariantDetailCanvas = null;
  let variantDetails = new Map(), variantDetailTarget = '';
  let suppressedVariantClick = null;
  let drawingOverlay = null;
  let photoBackgroundCache = null, workerPhotoSourceId = 0;
  let photoOverlay = null;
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
    pickFeedback: $('#recolorPickFeedback'),
    empty: $('#empty'),
    drop: $('#dropOverlay'),
    busy: $('#busy'),
    busyText: $('#busyText'),
    toast: $('#toast'),
    badge: $('#toolBadge'),
    toolTips: $('#toolTips'),
    panelToggle: $('#panelToggle'),
    toolPanel: $('#toolPanel'),

    openBtn: $('#openBtn'),
    sampleBtn: $('#sampleBtn'),
    exportBtn: $('#exportBtn'),
    saveProjectBtn: $('#saveProjectBtn'),
    openProjectBtn: $('#openProjectBtn'),
    emptyOpen: $('#emptyOpen'),
    emptySampleBtn: $('#emptySampleBtn'),
    onboardingGuide: $('#onboardingGuide'),
    onboardingDismiss: $('#onboardingDismiss'),
    fileInput: $('#fileInput'),
    projectInput: $('#projectInput'),
    projectDirtyDot: $('#projectDirtyDot'),
    recoveryNotice: $('#recoveryNotice'),
    recoveryTitle: $('#recoveryTitle'),
    recoveryText: $('#recoveryText'),
    restoreProjectBtn: $('#restoreProjectBtn'),
    dismissRecoveryBtn: $('#dismissRecoveryBtn'),
    workflowCards: $$('[data-workflow]'),
    workflowMore: $('#workflowMore'),
    workflowMoreToggle: $('#workflowMoreToggle'),
    workflowStatus: $('#workflowStatus'),
    workflowHint: $('#workflowHint'),
    variantName: $('#variantName'),
    variantCaptureBtn: $('#variantCaptureBtn'),
    variantList: $('#variantList'),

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
    brushFlow: $('#brushFlow'), brushFlowVal: $('#brushFlowVal'),
    brushSpacing: $('#brushSpacing'), brushSpacingVal: $('#brushSpacingVal'),
    brushStabilize: $('#brushStabilize'), brushStabilizeVal: $('#brushStabilizeVal'),
    brushPressure: $('#brushPressure'), brushEraseTarget: $('#brushEraseTarget'),
    brushEraseTargetLabel: $('#brushEraseTargetLabel'),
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
    recolorScope: $('#recolorScope'),
    recolorScopeHint: $('#recolorScopeHint'),
    recolorRestrictControl: $('#recolorRestrictControl'),
    recolorTolerance: $('#recolorTolerance'),
    recolorToleranceVal: $('#recolorToleranceVal'),
    splitTolerance: $('#recolorSplitTolerance'),
    thresholdFields: $('#recolorThresholdFields'),
    selectedPixels: $('#recolorSelectedPixels'),
    recolorCoverage: $('#recolorCoverage'),
    recolorCoverageVal: $('#recolorCoverageVal'),
    chkRecolorRestrict: $('#chkRecolorRestrict'),
    chkRecolorRange: $('#chkRecolorRange'),
    recolorStatus: $('#recolorStatus'),
    recolorResetBtn: $('#recolorResetBtn'),
    recolorBar: $('#recolorBar'),
    recolorModePick: $('#recolorModePick'),
    recolorAppend: $('#recolorAppendBtn'),
    recolorSubtract: $('#recolorSubtractBtn'),
    correctionGuide: $('#recolorCorrectionGuide'),
    correctionHint: $('#recolorCorrectionHint'),
    subtractConfirm: $('#recolorSubtractConfirm'),
    recolorModeRect: $('#recolorModeRect'),
    recolorModeLasso: $('#recolorModeLasso'),
    recolorRegionClear: $('#recolorRegionClear'),
    recolorRepairBtnBar: $('#recolorRepairBtnBar'),
    recolorAppliedRepair: $('#recolorAppliedRepair'),
    recolorRepairControls: $('#recolorRepairControls'),
    recolorRepairAdd: $('#recolorRepairAdd'),
    recolorRepairErase: $('#recolorRepairErase'),
    recolorRepairDone: $('#recolorRepairDone'),
    recolorWholePart: $('#recolorWholePart'),
    recolorRepairDiameter: $('#recolorRepairDiameter'),
    recolorRepairDiameterVal: $('#recolorRepairDiameterVal'),
    recolorPreviewBtnBar: $('#recolorPreviewBtnBar'),
    recolorApplyBtnBar: $('#recolorApplyBtnBar'),
    recolorBarInfo: $('#recolorBarInfo'),
    recolorPreviewState: $('#recolorPreviewState'),
    recolorSaveScheme: $('#recolorSaveScheme'),
    recolorDiagnostics: $('#recolorDiagnostics'),
    recolorDebugInfo: $('#recolorDebugInfo'),
    recolorAdvanced: $('#recolorAdvanced'),
    recolorPerformance: $('#recolorPerformance'),
    recolorExcludeBtn: $('#recolorExcludeBtn'),
    recolorResampleBtn: $('#recolorResampleBtn'),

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
  const PROJECT_AUTOSAVE_KEY = 'latest';
  const PROJECT_AUTOSAVE_LOCAL_KEY = 'gundam-paint-lab:latest';
  const HISTORY_LIMIT = 150 * 1024 * 1024;

  function estimateHistoryBytes(history, chargedMaterials) {
    if (!Array.isArray(history)) return 0;
    let total = 0;
    for (let i = 0; i < history.length; i++) {
      try {
        const entry = history[i];
        total += entryBytes(entry);
        // Consecutive coats share the same new/previous material array by identity.
        // History limits charge each logical entry. Resident memory owns that array once.
        if (chargedMaterials && entry.type === 'recolor') {
          for (const mask of [entry.materialOld, entry.materialNew]) if (mask) {
            if (chargedMaterials.has(mask)) total -= mask.byteLength;
            else chargedMaterials.add(mask);
          }
        }
      } catch (error) { /* 忽略损坏条目 */ }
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
      ...Object.values(photoBackgroundCache?.map || {}).filter(ArrayBuffer.isView),
      S.fillImage && S.fillImage.data, S.brushImage && S.brushImage.data, S.brushBase, S.brushAlpha,
      S.focusImage && S.focusImage.data, S.recolorImage && S.recolorImage.data,
      S.recolorPreviewImage && S.recolorPreviewImage.data, S.selMask,
      S.drawingRange?.weights, S.lastDrawingSource?.weights, ...Object.values(S.lastDrawingSource?.maps || {}), S.tintAtHistoryStart?.tintBase,
      peekRecolorField(S.recolor, 'weights'), peekRecolorField(S.recolor, 'coreWeights'), S.recolor.materialWeights, S.recolor.paintCoats,
      peekRecolorField(S.recolor, 'pendingMaterialWeights'), S.recolor.exclusionMask, repairExclusions, S.recolorOutline,
      ...Object.values(appliedRepairSession || {}).filter(value => value && typeof value.byteLength === 'number'),
      photoPartDraft?.group?.owners, ...(photoPartDraft?.group?.members || []).flatMap(member =>
        [member.weights.data, member.automatic?.data, member.references?.data || member.references, member.region]),
      ...[recolorPaint, recolorPaint?.automatic].flatMap(paint =>
        ['weights', 'references', 'faceIds', 'edgeSamples'].map(key => peekRecolorField(paint, key)))
    ];
    for (const sample of comparingAdditions) {
      views.push(sample.before, ...['references','faceIds','edgeSamples'].map(key => peekRecolorField(sample.paint, key)));
    }
    const buffers = new Set();
    for (const view of views) if (view && !buffers.has(view.buffer || view)) {
      total += view.byteLength; buffers.add(view.buffer || view);
    }
    const canvases = [S.srcCanvas, S.fillCanvas, S.lineCanvas, S.brushCanvas, S.focusCanvas, S.penCanvas,
      S.recolorCanvas, S.recolorPreviewCanvas, drawingOverlay?.canvas, photoOverlay?.canvas, cursorLayer,
      S.drag?.displayPatch, activeVariantDetailCanvas?.canvas];
    for (const layer of variantDetails.values()) total += layer.storageBytes();
    if (S.drag?.type === 'paint') total += S.drag.scratchBytes + (S.drag.underpaintingBytes || 0);
    if (S.drag?.type === 'appliedRepair') {
      total += S.drag.tiles.size * appliedRepairTileSize ** 2;
      for (const tile of S.drag.tiles.values()) if (tile.patch)
        total += tile.patch.pixels.byteLength + tile.patch.references.byteLength;
    }
    total += repairHistoryBytes + autoCorrectionBytes + (S.drag?.repairPatch?.bytes || 0);
    total += S.photoParts.reduce((sum, part) => sum + photoPartStorage(part), 0) + (photoPartDraft?.region?.byteLength || 0);
    total += S.photoProtections.reduce((sum, part) => sum + part.mask.data.length, 0) + (photoProtectionMask?.byteLength || 0);
    const typedBytes = total;
    for (const tile of additionOverlay.children) total += tile.width * tile.height * 4;
    const rangeOverlay = peekRecolorField(S, 'recolorRangeOverlay');
    if (rangeOverlay?.dense) total += rangeOverlay.byteLength;
    else if (rangeOverlay) canvases.push(rangeOverlay);
    for (let i = 0; i < canvases.length; i++) if (canvases[i]) total += canvases[i].width * canvases[i].height * 4;
    S.recolor.timings.mainTypedBytes = typedBytes;
    S.recolor.timings.mainCanvasBytes = total - typedBytes;
    const chargedMaterials = new Set(views);
    total += estimateHistoryBytes(S.history, chargedMaterials) + estimateHistoryBytes(S.redo, chargedMaterials);
    total += paintAssists.memoryBytes();
    total += (S.recolor.timings.workerContextBytes || 0) + (S.recolor.timings.activeWorkingBytes || 0)
      + (photoBackgroundCache?.workingBytes || 0);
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
    // Material-only history entries legitimately contain zero changed pixels.
    if (text === '') return 0;
    if (typeof text !== 'string' || !text || text.length % 4 !== 0) throw new Error('工程 base64 数据无效');
    if (text.length > Math.ceil(64 * 1024 * 1024 * 4 / 3) + 4) throw new Error('工程数组超过单层内存限制');
    const padding = text.endsWith('==') ? 2 : (text.endsWith('=') ? 1 : 0);
    if (/[^A-Za-z0-9+/=]/.test(text) || text.indexOf('=') !== (padding ? text.length - padding : -1)) {
      throw new Error('工程 base64 数据无效');
    }
    return Math.floor(text.length * 3 / 4) - padding;
  }

  function decodeProjectArray(value, expectedLength) {
    if (!value) return null;
    const types = { Uint8Array, Uint16Array, Uint32Array, Int32Array, Float32Array };
    const Type = types[value.type];
    if (!Type || typeof value.data !== 'string') throw new Error('工程数组类型或数据无效');
    const bytes = encodedByteLength(value.data);
    if (bytes > 64 * 1024 * 1024) throw new Error('工程数组超过单层内存限制');
    if (expectedLength != null && bytes !== expectedLength * Type.BYTES_PER_ELEMENT) throw new Error('工程数组尺寸无效');
    return bytes ? ProjectPersistence.decodeBytes(value.data, Type) : new Type(0);
  }

  function validateProjectArray(value, expectedLength) {
    if (!value) return 0;
    const sizes = { Uint8Array: 1, Uint16Array: 2, Uint32Array: 4, Int32Array: 4, Float32Array: 4 };
    const elementBytes = sizes[value.type];
    if (!elementBytes || typeof value.data !== 'string') throw new Error('工程数组类型或数据无效');
    const bytes = encodedByteLength(value.data);
    if (bytes > 64 * 1024 * 1024 || (expectedLength != null && bytes !== expectedLength * elementBytes)) throw new Error('工程数组尺寸无效');
    return bytes;
  }

  function serializeHistoryEntry(entry, encodeArray = encodeProjectArray) {
    const out = { type: entry.type };
    ['idx', 'old', 'materialOld', 'materialNew', 'coatChanges', 'repairData', 'tintBase', 'value', 'new', 'oldBase', 'oldAlpha', 'newBase', 'newAlpha', 'colorIdx', 'colorOld', 'colorNew', 'brushIdx', 'brushOldBase', 'brushOldAlpha', 'path'].forEach(function (key) {
      if (entry[key] == null) return;
      out[key] = ArrayBuffer.isView(entry[key]) ? encodeArray(entry[key]) : entry[key];
    });
    if (entry.patches) out.patches = entry.patches.map(patch => serializeHistoryEntry(patch, encodeArray));
    if (entry.detailVariantId) out.detailVariantId = entry.detailVariantId;
    return out;
  }

  function deserializeHistoryEntry(entry, materialCache) {
    const out = { type: entry.type };
    ['idx', 'old', 'materialOld', 'materialNew', 'coatChanges', 'repairData', 'tintBase', 'new', 'oldBase', 'oldAlpha', 'newBase', 'newAlpha', 'colorIdx', 'colorOld', 'colorNew', 'brushIdx', 'brushOldBase', 'brushOldAlpha'].forEach(function (key) {
      const saved = entry[key];
      if (saved == null) return;
      if (materialCache && (key === 'materialOld' || key === 'materialNew')) {
        // Portable JSON repeats the previous coat's immutable material mask.
        if (materialCache.saved?.type === saved.type && materialCache.saved?.data === saved.data && materialCache.view) {
          out[key] = materialCache.view;
          return;
        }
        out[key] = decodeProjectArray(saved);
        materialCache.saved = saved;
        materialCache.view = out[key];
      } else out[key] = decodeProjectArray(saved);
    });
    if (entry.value != null) out.value = entry.value;
    if (entry.path) out.path = entry.path;
    if (entry.detailVariantId) out.detailVariantId = entry.detailVariantId;
    if (entry.patches) out.patches = entry.patches.map(patch => deserializeHistoryEntry(patch, materialCache));
    return out;
  }

  function validateTintBase(entry, pixelCount) {
    const basis = entry?.tintBase;
    if (!basis) return;
    if (!(basis instanceof Uint32Array) || basis.length % 2 || basis.length > 2 * pixelCount ||
        typeof entry.value?.tintKey !== 'string') throw new Error('工程色相微调底图无效');
    for (let i = 0; i < basis.length; i += 2) {
      if (basis[i] >= pixelCount || (i > 0 && basis[i] <= basis[i - 2]) || !(basis[i + 1] >>> 24))
        throw new Error('工程色相微调范围无效');
    }
  }

  function retainTintBase(entry) {
    return entry?.tintBase ? { tintBase: entry.tintBase, value: { tintKey: entry.value.tintKey } } : null;
  }

  function encodeTintBase(entry, encodeArray = encodeProjectArray) {
    return { key: entry.value.tintKey, pixels: encodeArray(entry.tintBase) };
  }

  function decodeTintBase(saved, pixelCount) {
    if (!saved) return null;
    if (!saved.pixels) throw new Error('工程色相微调底图缺失');
    const entry = { tintBase: decodeProjectArray(saved.pixels), value: { tintKey: saved.key } };
    validateTintBase(entry, pixelCount);
    return entry;
  }

  function latestTintEntry() {
    return S.history.findLast(item => item.type === 'recolor' && !item.repairData) || S.tintAtHistoryStart;
  }

  function validateCoatSpans(spans, n) {
    if (!(spans instanceof Uint32Array) || spans.length % 3) throw new Error('工程漆色覆盖记录无效');
    let end = 0;
    for (let i = 0; i < spans.length; i += 3) {
      const start = spans[i] >>> 8;
      if (start < end || start >= spans[i + 1] || spans[i + 1] > n) throw new Error('工程漆色覆盖范围无效');
      end = spans[i + 1];
    }
  }

  function decodePaintCoats(saved, n) {
    if (!saved) return null;
    if (saved.pixels?.type === 'Uint32Array') return decodeProjectArray(saved.pixels, n);
    const spans = decodeProjectArray(saved.spans);
    validateCoatSpans(spans, n);
    const coats = new Uint32Array(n);
    for (let i = 0; i < spans.length; i += 3) coats.fill(spans[i + 2], spans[i] >>> 8, spans[i + 1]);
    return coats;
  }

  function validateBackgroundEdits(edits, width, height) {
    if (!Array.isArray(edits) || edits.some(edit => !edit || !['keep', 'protect'].includes(edit.kind) ||
        ![edit.x, edit.y, edit.radius].every(Number.isInteger) || edit.radius < 1 || edit.radius > 64 ||
        edit.x < 0 || edit.x >= width || edit.y < 0 || edit.y >= height))
      throw new Error('工程背景保护修正无效');
  }

  function validateSerializedHistory(list, width, height) {
    const pixelCount = width * height;
    const materialCache = {};
    (list || []).forEach(function (entry) {
      let decoded;
      try { decoded = deserializeHistoryEntry(entry, materialCache); } catch (error) { throw new Error('工程历史记录无效'); }
      const required = function (key) {
        if (!decoded[key] || typeof decoded[key].byteLength !== 'number') throw new Error('工程历史记录无效');
      };
      if (entry.type === 'backgroundEdit') {
        validateBackgroundEdits(decoded.value, width, height);
      } else if (entry.type === 'recolor') {
        required('idx'); required('old'); required('new');
        if (decoded.repairData && (!(decoded.repairData instanceof Uint32Array) || decoded.repairData.length !== decoded.idx.length * 4 ||
            !(decoded.idx instanceof Uint32Array) || decoded.idx.length !== decoded.old.length || decoded.idx.length !== decoded.new.length ||
            decoded.idx.some(p => p >= pixelCount))) throw new Error('工程换漆修正记录无效');
        validateTintBase(decoded, pixelCount);
        if (decoded.coatChanges) {
          validateCoatSpans(decoded.coatChanges, pixelCount);
          const swatch = decoded.value?.coatSwatch;
          if (!Number.isInteger(swatch) || swatch < 0 || swatch > 0xffffff) throw new Error('工程漆色色卡无效');
        }
        ['materialOld','materialNew'].forEach(function (key) {
          if (decoded[key] && (!(decoded[key] instanceof Uint8Array) || decoded[key].length !== pixelCount)) throw new Error('工程材质组历史无效');
        });
      }
      else if (entry.type === 'selection') {
        const states = decoded.value || {};
        [[states.before, decoded.old], [states.after, decoded.new]].forEach(function ([state, mask]) {
          if (!state || typeof state.restrict !== 'boolean' || !['', 'rect', 'lasso'].includes(state.kind) ||
              !Array.isArray(state.points) || state.points.some(function (p) { return !p || !Number.isFinite(p.x) || !Number.isFinite(p.y); }) ||
              (mask && (!(mask instanceof Uint8Array) || mask.length !== pixelCount))) throw new Error('工程选区历史无效');
        });
      }
      else if (entry.type === 'color') { required('idx'); required('old'); if (!Number.isFinite(decoded.value)) throw new Error('工程历史记录无效'); }
      else if (entry.type === 'colorGroup') {
        if (!Array.isArray(decoded.patches)) throw new Error('工程历史记录无效');
        decoded.patches.forEach(function (patch) { if (!patch.idx || !patch.old) throw new Error('工程历史记录无效'); });
      } else if (entry.type === 'paint') {
        ['idx', 'oldBase', 'oldAlpha', 'newBase', 'newAlpha'].forEach(required);
        if (decoded.colorNew && (!(decoded.colorNew instanceof Uint32Array) ||
            decoded.colorNew.length !== decoded.colorIdx?.length || decoded.colorNew.length !== decoded.colorOld?.length)) throw new Error('工程擦除历史无效');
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

  function normalizeRestoredHistory(list, tintAtStart) {
    const history = [];
    const materialCache = {};
    let bytes = 0;
    for (let i = 0; i < list.length; i++) {
      let entry;
      try { entry = deserializeHistoryEntry(list[i], materialCache); }
      catch (error) { continue; }
      const size = entryBytes(entry);
      if (size > HISTORY_LIMIT) continue;
      history.push(entry);
      bytes += size;
      while (history.length > 60 || bytes > HISTORY_LIMIT) {
        const dropped = history.shift();
        bytes -= entryBytes(dropped);
      if (dropped.type === 'recolor' && !dropped.repairData) tintAtStart = retainTintBase(dropped);
      }
    }
    return { history: history, bytes: bytes, tintAtStart };
  }

  // Undo/redo reorders committed pixel arrays. A later stroke replaces these
  // arrays (material masks use copy-on-write), so identity tracks their content.
  const draftHistoryBlobs = new WeakMap();
  function collectProjectSnapshot(encodedCanvases, transfers, pendingHistory, deferredCopies) {
    if (!S.img || !S.srcCanvas || !S.srcData) throw new Error('当前没有可保存的图片');
    const hasRoom = () => {
      const resident = estimateRuntimeBytes();
      return resident + Math.max(8 * 1024 * 1024, Math.ceil(resident * 0.35)) <= S.memoryBudgetBytes;
    };
    if (!hasRoom()) {
      if (!activeRange && !pendingRange && !photoBackgroundCache?.reply) {
        // The idle worker only retains copies of the original and range context.
        // The next pick can upload them again. Never invalidate a visible preview.
        if (recolorWorker) discardRangeWorker();
        if (!hasRoom() && !S.recolor.previewOn && !recolorPreviewTimer && S.recolorPreviewCanvas) releaseRecolorPreview();
      }
      if (!hasRoom()) throw new Error('工程快照所需内存超过当前预算');
    }
    const forWorker = !!transfers;
    const copies = new Map();
    function copyForDraft(view) {
      if (!copies.has(view)) {
        const copy = deferredCopies ? new view.constructor(view.length) : view.slice();
        if (deferredCopies) deferredCopies.push([view, copy]);
        copies.set(view, copy);
        transfers.push(copy.buffer);
      }
      return copies.get(view);
    }
    const pack = forWorker ? view => view && { type: typedArrayTypeName(view), data: copyForDraft(view) } : encodeProjectArray;
    function packHistory(view) {
      if (!pendingHistory || view.byteLength < 16 * 1024) return pack(view);
      const type = typedArrayTypeName(view);
      const cached = draftHistoryBlobs.get(view);
      if (cached) return { type, data: cached };
      if (!pendingHistory.has(view)) {
        pendingHistory.set(view, forWorker ? pendingHistory.size : ProjectPersistence.encodeDraftBlob(view));
      }
      const pending = pendingHistory.get(view);
      return forWorker ? { type, data: copyForDraft(view), draftBlobId: pending } : { type, data: pending };
    }
    const history = entry => serializeHistoryEntry(entry, packHistory);
    const source = {
      dataURL: encodedCanvases?.source || ProjectPersistence.canvasToDataURL(S.srcCanvas),
      width: S.W,
      height: S.H,
      originalWidth: hdOriginal?.width ?? S.origW,
      originalHeight: hdOriginal?.height ?? S.origH,
      name: S.name
    };
    const settings = {
      renderMode: S.renderMode,
      workflow: S.workflow,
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
      ...(S.paintLibraryCode ? { paintLibraryCode: S.paintLibraryCode } : {}),
      colorAlpha: S.colorAlpha,
      transparent: S.transparent,
      brushOpacity: S.brushOpacity, eraserStrength: S.eraserStrength,
      brushHardness: S.brushHardness,
      brushPreset: S.brushPreset, brushFlow: S.brushFlow, brushSpacing: S.brushSpacing,
      brushPressure: S.brushPressure, brushStabilize: S.brushStabilize, brushEraseTarget: S.brushEraseTarget,
      drawingRangeVisible: S.drawingRangeVisible, detailVisible: S.detailVisible, detailOpacity: S.detailOpacity,
      drawingTool: S.tool, pickerSource: S.pickerSource, projectSwatches: S.projectSwatches.map(s => ({ ...s })),
      ...(variantDetailTarget ? { variantDetailTarget } : {}),
      paintAssists: paintAssists.settings(),
      focusMode: S.focusMode,
      focusRegion: S.focusRegion,
      selMode: S.selMode,
      recolor: { tolerance: S.recolor.tolerance, coverage: S.recolor.coverage, restrict: S.recolor.restrict, scope: S.recolor.scope, dirty: S.recolor.dirty, transferMode: S.recolor.transferMode, edgeExpand: S.recolor.edgeExpand, materialReferenceY: S.recolor.materialReferenceY },
      redoHistory: S.redo.map(history)
    };
    Object.assign(settings.recolor, S.recolor.thresholds);
    settings.recolor.filterExposure = S.recolor.filterExposure;
    settings.recolor.snapToEdge = S.recolor.snapToEdge;
    settings.recolor.preciseSelection = S.recolor.preciseSelection;
    settings.recolor.includeBackground = S.recolor.includeBackground;
    if (S.recolor.backgroundEdits.length)
      settings.recolor.backgroundEdits = S.recolor.backgroundEdits.map(edit => ({ ...edit }));
    const layers = {
      colors: pack(S.colors),
      brushBase: pack(S.brushBase),
      brushAlpha: pack(S.brushAlpha),
      mask: pack(S.mask),
      recolorDataURL: encodedCanvases?.recolor || (S.recolorCanvas ? ProjectPersistence.canvasToDataURL(S.recolorCanvas) : ''),
      recolorDirty: !!S.recolor.dirty,
      materialWeights: pack(S.recolor.materialWeights)
    };
    if (S.tintAtHistoryStart) layers.tintAtHistoryStart = encodeTintBase(S.tintAtHistoryStart, pack);
    const privateLayers = Array.from(variantDetails, ([id, layer]) => layer.count ? { id, pixels: pack(layer.toBytes()) } : null).filter(Boolean);
    if (privateLayers.length) layers.variantDetails = privateLayers;
    if (S.recolor.paintCoats) layers.paintCoats = forWorker ? copyForDraft(S.recolor.paintCoats) : ProjectPersistence.encodePaintCoats(S.recolor.paintCoats);
    if (S.recolor.tintGroup) settings.recolor.tintGroup = S.recolor.tintGroup;
    const selection = {
      mask: pack(S.selMask),
      ...(S.photoParts.length ? { parts: S.photoParts.slice() } : {}),
      ...(S.referenceSheets?.length ? { referenceSheets: S.referenceSheets.slice() } : {}),
      ...(S.photoProtections.length ? { protections: S.photoProtections.slice() } : {}),
      armor: S.drawingRange && {
        x0: S.drawingRange.x0, y0: S.drawingRange.y0, x1: S.drawingRange.x1, y1: S.drawingRange.y1,
        weights: pack(S.drawingRange.weights)
      },
      points: Array.isArray(S.selPoints) ? S.selPoints.map(function (point) { return { x: point.x, y: point.y }; }) : [],
      kind: S.selKind,
      mode: S.selMode
    };
    const pendingPhoto = capturePendingPhotoTrial(forWorker ? view => {
      transfers.push(view.buffer);
      return { type: typedArrayTypeName(view), data: view };
    } : encodeProjectArray);
    if (pendingPhoto) selection.pendingPhoto = pendingPhoto;
    const snapshot = {
      id: S.projectId,
      name: S.projectName || S.name || '未命名工程',
      source: source,
      settings: settings,
      layers: layers,
      selection: selection,
      // postMessage snapshots the immutable samples along with the matching history.
      penPaths: forWorker ? S.penPaths : S.penPaths.map(path => JSON.parse(JSON.stringify(path))),
      history: S.history.map(history),
      variants: forWorker ? S.variants : (S.variants || []).map(function (variant) { return PaletteVariants.clone(variant); }),
      currentVariantId: S.currentVariantId || ''
    };
    return forWorker ? snapshot : ProjectPersistence.create(snapshot);
  }

  function updateProjectUI() {
    if (el.saveProjectBtn) el.saveProjectBtn.disabled = !S.img || S.processing || S.restoreInProgress || !!projectSaving;
    $('#saveProjectAsBtn').disabled = el.saveProjectBtn.disabled;
    if (el.projectDirtyDot) el.projectDirtyDot.hidden = !S.projectDirty;
    if (S.projectDirty) document.title = (S.projectName || S.name || '未命名工程') + ' · 未保存 — 涂装工坊';
    else if (S.img) document.title = (S.projectName || S.name || '未命名工程') + ' — 涂装工坊';
  }

  function markProjectDirty(reason) {
    if (!S.img || S.restoreInProgress) return;
    S.projectDirty = true;
    autosaveRetryPending = false;
    S.autosaveRevision++;
    updateProjectUI();
    scheduleAutosave(reason || '编辑');
  }

  function markPhotoTrialChanged() {
    if (recolorWeightKey() && !appliedRepairMode) markProjectDirty('未应用的照片试色');
  }

  function markProjectSaved(savedAt) {
    S.projectDirty = false;
    S.projectSavedAt = savedAt || new Date().toISOString();
    updateProjectUI();
  }

  function readAutosaveDraft() {
    const indexed = ProjectPersistence.openAutosaveDatabase('readonly').then(function (ctx) {
      return new Promise(function (resolve, reject) {
        const request = ctx.store.get(PROJECT_AUTOSAVE_KEY);
        let value = null;
        request.onsuccess = function () { value = request.result || null; };
        request.onerror = function () { reject(request.error || new Error('IndexedDB read failed')); };
        ctx.tx.oncomplete = function () { ctx.db.close(); resolve(value); };
        ctx.tx.onabort = function () { ctx.db.close(); reject(ctx.tx.error || new Error('IndexedDB read transaction aborted')); };
        ctx.tx.onerror = function () { ctx.db.close(); reject(ctx.tx.error || new Error('IndexedDB read transaction failed')); };
      });
    }).then(ProjectPersistence.unpackIndexedDraft).catch(() => null);
    return indexed.then(async draft => {
      try {
        const raw = localStorage.getItem(PROJECT_AUTOSAVE_LOCAL_KEY);
        if (!raw) return draft;
        let local = JSON.parse(raw);
        if (draft && draft.savedAt >= local.savedAt) return draft;
        if (local.gzip) {
          const bytes = ProjectPersistence.decodeBytes(local.gzip, Uint8Array);
          const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
          local = JSON.parse(await new Response(stream).text());
        }
        return local;
      } catch { return draft; }
    });
  }

  function writeAutosaveDraft(project) {
    return ProjectPersistence.writeIndexedDraft(project).catch(async function () {
      // localStorage and portable projects keep ordinary base64 strings.
      await ProjectPersistence.unpackIndexedDraft({ textBlobProject: project });
      const json = JSON.stringify(project);
      if (json.length < 1024 * 1024 || typeof CompressionStream !== 'function') {
        localStorage.setItem(PROJECT_AUTOSAVE_LOCAL_KEY, json);
      } else {
        const stream = new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'));
        const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
        localStorage.setItem(PROJECT_AUTOSAVE_LOCAL_KEY, JSON.stringify({ id: project.id, savedAt: project.savedAt, gzip: ProjectPersistence.encodeBytes(bytes) }));
      }
    });
  }

  // Wait for earlier writes before retiring the recovery copy of a saved/discarded document.
  async function removeDesktopDraft(id, stillCurrent) {
    if (!id) return;
    await S.autosaveWritePromise;
    if (!stillCurrent()) return;
    try {
      const raw = localStorage.getItem(PROJECT_AUTOSAVE_LOCAL_KEY);
      if (raw && JSON.parse(raw).id === id) localStorage.removeItem(PROJECT_AUTOSAVE_LOCAL_KEY);
    } catch { /* Local storage can be unavailable even when IndexedDB works. */ }
    if (S.autosaveDraft?.id === id) S.autosaveDraft = null;
    let ctx;
    try { ctx = await ProjectPersistence.openAutosaveDatabase('readwrite'); }
    catch { return; } // Systems without IndexedDB use the local-storage fallback above.
    await new Promise((resolve, reject) => {
      const request = ctx.store.get(PROJECT_AUTOSAVE_KEY);
      request.onsuccess = () => {
        if (stillCurrent() && request.result?.id === id) ctx.store.delete(PROJECT_AUTOSAVE_KEY);
      };
      ctx.tx.oncomplete = () => { ctx.db.close(); resolve(); };
      ctx.tx.onabort = () => { ctx.db.close(); reject(ctx.tx.error || new Error('无法清理恢复记录')); };
    });
  }

  const draftSources = new WeakMap();
  const draftPaintImages = new WeakMap();
  // Only the committed IDB record owns the encoded palette. The page retains
  // a small key until the list is edited, removed or released with its project.
  const draftPalettes = new WeakMap();
  let autosaveRetryPending = false;
  let draftWorkerDisabled = false;

  function writeDraftInWorker(project, transfers) {
    return new Promise((resolve, reject) => {
      let worker;
      function finish(error, reply) {
        worker?.terminate();
        if (error) reject(error); else resolve(reply);
      }
      function unavailable(error) {
        // Do not rebuild and transfer another Worker snapshot on a file origin
        // that already rejected the Worker. A failed storage write is different.
        if (location.protocol === 'file:') draftWorkerDisabled = true;
        finish(error);
      }
      try { worker = new Worker('js/draft-worker.js'); }
      catch (error) { unavailable(error); return; }
      worker.onerror = event => { event.preventDefault(); unavailable(new Error(event.message || '恢复记录线程未启动')); };
      worker.onmessageerror = () => unavailable(new Error('恢复记录线程消息无效'));
      worker.onmessage = ({data}) => {
        const error = data.ok ? null : new Error(data.error);
        if (error && data.paletteMiss) error.name = 'DraftPaletteMiss';
        finish(error, data);
      };
      try { worker.postMessage(project, transfers); }
      catch (error) { unavailable(error); }
    });
  }

  function projectSnapshotPending() {
    return !!(S.drag || S.processing || S.restoreInProgress || S.recolor.maskPending || recolorRebuildTimer || repairPicks.length);
  }

  async function persistProjectDraft(current) {
    const sourceCanvas = S.srcCanvas, paintCanvas = S.recolorCanvas;
    const ready = () => current() && !projectSnapshotPending();
    if (!sourceCanvas || !ready()) return null;
    let source = draftSources.get(sourceCanvas);
    if (!source) {
      source = await canvasPngURL(sourceCanvas, true);
      draftSources.set(sourceCanvas, source);
    }
    if (!ready()) return null;
    let recolor = paintCanvas && draftPaintImages.get(paintCanvas);
    if (!recolor && paintCanvas) {
      recolor = await canvasPngURL(paintCanvas, true);
      if (!ready()) return null;
      draftPaintImages.set(paintCanvas, recolor);
    }
    if (!ready()) return null;
    const encoded = { source, recolor: recolor || '' }, pendingHistory = new Map();
    const projectId = S.projectId;
    const writeLocally = async () => {
      if (!ready()) return null;
      const [sourceURL, recolorURL] = await Promise.all([source, recolor || ''].map(ProjectPersistence.draftPngURL));
      if (!ready()) return null;
      await writeAutosaveDraft(collectProjectSnapshot({source: sourceURL, recolor: recolorURL}, null, pendingHistory));
      for (const [view, blob] of pendingHistory) draftHistoryBlobs.set(view, blob);
      return { id: projectId };
    };
    if (draftWorkerDisabled) return writeLocally();
    const list = S.variants;
    let palette = draftPalettes.get(list);
    if (!palette || palette.generation !== loadGen || palette.width !== S.W || palette.height !== S.H) {
      palette = { generation: loadGen, width: S.W, height: S.H, key: null };
      draftPalettes.set(list, palette);
    }
    const submit = async () => {
      const transfers = [], deferredCopies = [];
      const snapshot = collectProjectSnapshot(encoded, transfers, pendingHistory, deferredCopies);
      if (palette.key) {
        snapshot.variants = [];
        snapshot.draftPaletteKey = palette.key;
      }
      // Gather large arrays without holding the UI thread for an entire draft.
      // Recheck the document revision and in-progress gestures after every yield.
      let sliceStarted = performance.now();
      for (const [view, copy] of deferredCopies) {
        const step = 1024 * 1024 / view.BYTES_PER_ELEMENT;
        for (let at = 0; at < view.length; at += step) {
          copy.set(view.subarray(at, at + step), at);
          if (performance.now() - sliceStarted >= 4) {
            if (globalThis.scheduler?.yield) await globalThis.scheduler.yield();
            else await new Promise(resolve => setTimeout(resolve, 0));
            if (!ready()) return null;
            sliceStarted = performance.now();
          }
        }
      }
      return writeDraftInWorker(snapshot, transfers);
    };
    try {
      let reply;
      try { reply = await submit(); }
      catch (error) {
        if (error.name !== 'DraftPaletteMiss') throw error;
        palette.key = null;
        if (!ready()) return null;
        pendingHistory.clear();
        reply = await submit();
      }
      if (!reply) return null;
      palette.key = reply.paletteKey;
      for (const [view, id] of pendingHistory) draftHistoryBlobs.set(view, reply.historyBlobs[id]);
    } catch {
      // The Worker can detach its transfers; build a fresh local snapshot.
      palette.key = null;
      pendingHistory.clear();
      return writeLocally();
    }
    return { id: projectId };
  }

  function scheduleAutosave(delay) {
    clearTimeout(S.autosaveTimer);
    if (!S.img || S.restoreInProgress) return;
    S.autosaveTimer = setTimeout(function () {
      const save = function () {
        if (!S.img || !S.projectDirty || desktopClosing) return;
        if (projectSnapshotPending()) { scheduleAutosave(); return; }
        if (S.autosaveBusy) { S.autosaveQueued = true; return; }
        const revision = S.autosaveRevision;
        const generation = loadGen;
        const current = () => generation === loadGen && revision === S.autosaveRevision && !desktopClosing;
        let retryDelay = 0;
        S.autosaveBusy = true;
        const queued = (S.autosaveWritePromise || Promise.resolve()).then(async function () {
          const draft = await persistProjectDraft(current);
          if (!draft) { S.autosaveQueued = true; return; }
          if (generation === loadGen) { S.autosaveDraft = draft; S.autosaveSavedRevision = revision; }
          autosaveRetryPending = false;
        }).then(function () {
          if (S.autosaveRevision !== revision) S.autosaveQueued = true;
        }).catch(function () {
          if (!autosaveRetryPending && current()) {
            autosaveRetryPending = true;
            retryDelay = 3000;
            S.autosaveQueued = true;
          }
          toast('自动恢复保存失败，请手动保存工程');
        }).finally(function () {
          if (S.autosaveWritePromise !== queued) return;
          S.autosaveBusy = false;
          S.autosaveWritePromise = null;
          if (S.autosaveQueued) {
            S.autosaveQueued = false;
            scheduleAutosave(retryDelay || undefined);
          }
        });
        S.autosaveWritePromise = queued;
      };
      if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(save, { timeout: 500 });
      else setTimeout(save, 0);
    }, Number.isFinite(delay) ? delay : 1200);
  }

  function canvasPngURL(canvas, keepBlob) {
    if (!canvas.toBlob) return Promise.resolve(ProjectPersistence.canvasToDataURL(canvas));
    return new Promise((resolve, reject) => canvas.toBlob(blob => {
      if (!blob) { reject(new Error('无法保存工程图层')); return; }
      resolve(keepBlob ? blob : ProjectPersistence.draftPngURL(blob));
    }, 'image/png'));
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
      if (S.img || !project?.source) return;
      try { ProjectPersistence.validate(project); }
      catch (error) { return; }
      showRecoveryNotice(project);
    });
  }

  function applyBrushSettings(settings) {
    if (Number.isFinite(settings.brushSize)) S.brushSize = clamp(Math.round(settings.brushSize), 1, 200);
    for (const [key, min, max] of [['brushOpacity', .01, 1], ['brushHardness', 0, 1], ['brushFlow', .01, 1],
      ['brushSpacing', .02, .5], ['brushStabilize', 0, .85]]) {
      if (Number.isFinite(settings[key])) S[key] = clamp(settings[key], min, max);
    }
    if (['off','diameter','flow'].includes(settings.brushPressure)) S.brushPressure = settings.brushPressure;
  }

  function applyProjectSettings(settings) {
    settings = settings || {};
    if (settings.workflow === 'lineart' || settings.workflow === 'render3d' || settings.workflow === 'recolor') S.workflow = settings.workflow;
    if (settings.renderMode === 'flat' || settings.renderMode === '3d') S.renderMode = settings.renderMode;
    if (Number.isFinite(settings.shading)) S.shading = clamp(settings.shading, 0, 1);
    if (typeof settings.manualOnly === 'boolean') S.manualOnly = settings.manualOnly;
    if (typeof settings.protectBg === 'boolean') S.protectBg = settings.protectBg;
    if (settings.params && typeof settings.params === 'object') S.params = Object.assign({}, S.params, settings.params);
    ['showGuide', 'showLines', 'showRegions', 'transparentExport', 'focusMode'].forEach(function (key) {
      if (typeof settings[key] === 'boolean') S[key] = settings[key];
    });
    ['expand', 'lineWidth'].forEach(function (key) {
      if (Number.isFinite(settings[key])) S[key] = settings[key];
    });
    if (typeof settings.penColor === 'string') S.penColor = normalizeHex(settings.penColor);
    if (typeof settings.color === 'string') S.color = normalizeHex(settings.color);
    S.paintLibraryCode = PaintLibrary.forColor(settings.paintLibraryCode, S.color)?.code || '';
    if (Number.isFinite(settings.colorAlpha)) S.colorAlpha = clamp(settings.colorAlpha, 0, 1);
    if (typeof settings.transparent === 'boolean') S.transparent = settings.transparent;
    applyBrushSettings(settings);
    for (const [key, min, max] of [['eraserStrength', .01, 1], ['detailOpacity', 0, 1]]) {
      if (Number.isFinite(settings[key])) S[key] = clamp(settings[key], min, max);
    }
    for (const [key, values] of Object.entries({
      brushPreset: ['hard','soft','airbrush','liner','dry'],
      brushEraseTarget: ['detail','both'], pickerSource: ['source','composite']
    })) if (values.includes(settings[key])) S[key] = settings[key];
    for (const key of ['detailVisible', 'drawingRangeVisible']) {
      if (typeof settings[key] === 'boolean') S[key] = settings[key];
    }
    if (Array.isArray(settings.projectSwatches)) S.projectSwatches = settings.projectSwatches.map(s => {
      const paint = PaintLibrary.forColor(s.paintCode, s.hex);
      return { name: s.name, hex: s.hex, ...(paint ? { paintCode: paint.code } : {}) };
    });
    if (settings.paintAssists) paintAssists.restore(settings.paintAssists);
    if (typeof settings.focusRegion === 'number') S.focusRegion = settings.focusRegion | 0;
    // Projects saved before precise picking keep their legacy masks.
    S.recolor.preciseSelection = settings.recolor?.preciseSelection === true;
    S.recolor.filterExposure = normalizeFilterExposure(settings.recolor?.filterExposure);
    S.recolor.snapToEdge = settings.recolor?.snapToEdge !== false;
    if (settings.recolor && typeof settings.recolor === 'object') {
      S.recolor.includeBackground = settings.recolor.includeBackground !== false;
      S.recolor.backgroundEdits = (settings.recolor.backgroundEdits || []).map(edit => ({ ...edit }));
      S.recolor.scope = normalizeRecolorScope(settings.recolor.scope);
      // Migrate only the next recolor; the saved image and history are restored verbatim.
      // The retired flat option is paint by default, including old projects with a separate flag.
      const savedMode = settings.recolor.transferMode;
      S.recolor.transferMode = savedMode === 'luminance' ? 'color-filter' : photoTransferMode(savedMode);
      S.recolor.tintGroup = Number.isSafeInteger(settings.recolor.tintGroup) ? settings.recolor.tintGroup : 0;
      S.recolor.edgeExpand = clamp(Math.round(+settings.recolor.edgeExpand || 0), 0, 5);
      S.recolor.materialReferenceY = Number.isFinite(settings.recolor.materialReferenceY) ? settings.recolor.materialReferenceY : null;
      if (Number.isFinite(settings.recolor.tolerance)) S.recolor.tolerance = clamp(settings.recolor.tolerance, 0, RECOLOR_MAX_TOLERANCE);
      S.recolor.thresholds = thresholdControls.some(({ key }) => Number.isFinite(settings.recolor[key]))
        ? readRecolorThresholds(settings.recolor) : null;
      if (Number.isFinite(settings.recolor.coverage)) S.recolor.coverage = clamp(settings.recolor.coverage, 0, 100);
      if (typeof settings.recolor.restrict === 'boolean') S.recolor.restrict = settings.recolor.restrict;
    }
  }

  function restoreProjectSnapshot(project, gen, restoredRecolorImage) {
    ProjectPersistence.validate(project);
    if (!S.img || !S.srcData || !project.source || project.source.width !== S.W || project.source.height !== S.H) {
      throw new Error('工程尺寸与当前处理尺寸不一致');
    }
    const layers = project.layers || {};
    const colors = decodeProjectArray(layers.colors);
    const brushBase = decodeProjectArray(layers.brushBase);
    const brushAlpha = decodeProjectArray(layers.brushAlpha);
    const mask = decodeProjectArray(layers.mask);
    const materialWeights = decodeProjectArray(layers.materialWeights);
    if (materialWeights && (!(materialWeights instanceof Uint8Array) || materialWeights.length !== S.W*S.H)) throw new Error('工程材质组尺寸无效');
    if (colors && colors.length !== S.W * S.H) throw new Error('工程填色层尺寸无效');
    if (brushBase && brushBase.length !== S.W * S.H) throw new Error('工程涂色层尺寸无效');
    if (brushAlpha && brushAlpha.length !== S.W * S.H) throw new Error('工程涂色透明度尺寸无效');
    if (mask && mask.length !== S.W * S.H) throw new Error('工程线条掩膜尺寸无效');
    const selection = project.selection || {};
    const selMask = decodeProjectArray(selection.mask);
    const armor = selection.armor;
    if (selMask && selMask.length !== S.W * S.H) throw new Error('工程选区尺寸无效');
    const restoredHistory = normalizeRestoredHistory(project.history || [],
      decodeTintBase(layers.tintAtHistoryStart, S.W * S.H));
    const redoList = project.settings && Array.isArray(project.settings.redoHistory) ? normalizeRestoredHistory(project.settings.redoHistory) : { history: [], bytes: 0 };
    let totalHistoryBytes = restoredHistory.bytes + redoList.bytes;
    const history = restoredHistory.history.slice();
    const redo = redoList.history.slice();
    while (totalHistoryBytes > HISTORY_LIMIT && redo.length) {
      totalHistoryBytes -= entryBytes(redo.shift());
    }
    while (totalHistoryBytes > HISTORY_LIMIT && history.length > 1) {
      const dropped = history.shift();
      totalHistoryBytes -= entryBytes(dropped);
      if (dropped.type === 'recolor' && !dropped.repairData) restoredHistory.tintAtStart = retainTintBase(dropped);
    }

    if (gen !== pipelineGen) return;
    S.recolor.materialWeights = materialWeights;
    S.recolor.paintCoats = decodePaintCoats(layers.paintCoats, S.W * S.H);
    S.recolor.materialCount = materialWeights ? materialWeights.reduce(function(n,w){return n+(w?1:0);},0) : 0;
    S.recolor.pendingMaterialWeights = null; S.recolor.exclusionMask = null;
    if (colors) S.colors = colors;
    if (brushBase) S.brushBase = brushBase;
    if (brushAlpha) S.brushAlpha = brushAlpha;
    if (mask) S.mask = mask;
    S.penPaths = Array.isArray(project.penPaths) ? project.penPaths.map(function (path) { return JSON.parse(JSON.stringify(path)); }) : [];
    S.penId = S.penPaths.reduce(function (max, path) { return Math.max(max, path.id | 0); }, 0);
    S.selMask = selMask;
    S.drawingRange = armor ? { ...armor, weights: decodeProjectArray(armor.weights) } : null;
    S.photoParts = (selection.parts || []).slice();
    S.referenceSheets = (selection.referenceSheets || []).slice();
    S.photoProtections = (selection.protections || []).slice();
    rebuildPhotoProtection();
    renderPhotoParts();
    S.selPoints = Array.isArray(selection.points) ? selection.points.map(function (point) { return { x: +point.x || 0, y: +point.y || 0 }; }) : [];
    S.selKind = selection.kind || '';
    S.selMode = selection.mode === 'lasso' ? 'lasso' : 'rect';
    S.history = history;
    S.tintAtHistoryStart = restoredHistory.tintAtStart || null;
    S.historyBytes = estimateHistoryBytes(history);
    S.redo = redo;
    S.variants = PaletteVariants.limit(project.variants || []).map(function (variant) { return PaletteVariants.clone(variant); });
    S.currentVariantId = project.currentVariantId || '';
    variantDetails = readVariantDetails(project, true).layers;
    variantDetailTarget = project.settings?.variantDetailTarget || '';

    clearRecolorPreviewLayers();
    clearRecolorOutline();
    if (restoredRecolorImage) {
      S.recolorCtx.clearRect(0, 0, S.W, S.H);
      S.recolorCtx.drawImage(restoredRecolorImage, 0, 0, S.W, S.H);
      S.recolorImage = S.recolorCtx.getImageData(0, 0, S.W, S.H);
      invalidateRecolorWork(true);
    }
    S.recolor.dirty = !!layers.recolorDirty || !!(project.settings && project.settings.recolor && project.settings.recolor.dirty);
    S.recolor.target = null;
    S.recolor.targetHex = '';
    S.recolor.weights = null;
    S.recolor.count = 0;
    S.recolor.diagnostics = null;
    S.recolor.previewOn = false;
    S.recolor.previewCount = 0;
    S.recolor.mode = 'pick';
    S.recolor.maskPending = false;

    applyProjectSettings(project.settings);
    if (['fill','pen','brush','recolor','paintbrush','eraser','picker','pan','select','assist'].includes(project.settings?.drawingTool)) setTool(project.settings.drawingTool);
    else if (S.workflow === 'recolor') setTool('recolor');
    else if (S.workflow === 'render3d') setTool('pen');
    else setTool('fill');
    syncParamsUI();
    updateRecolorUI();
    updatePenBar();
    updateBrushBar();
    updateSelBar();
    updateWorkflowUI();
    updateVariantUI();
    updateProjectPaintControls();
    renderProjectSwatches();
    renderPaintLibraryTarget();
    if (S.mask) {
      S.lineCtx.putImageData(Vision.buildLineImage(S.mask, S.gray, S.W, S.H), 0, 0);
      drawStoredPensToLineCtx();
    }
    // Photo mode can hide extracted lines while the player's saved paths stay visible.
    if (S.penPaths.length) rebuildPenCanvas();
    paintFills();
    rebuildBrushCanvas();
    rebuildFocusOverlay();
    S.projectName = project.name || S.name;
    S.projectId = project.id;
    S.projectSavedAt = project.savedAt || '';
    markProjectSaved(S.projectSavedAt);
    if (selection.pendingPhoto) restorePendingPhotoTrial(selection.pendingPhoto, gen);
    render();
    estimateRuntimeBytes();
    toast('工程已恢复：' + S.projectName);
  }

  async function openProjectFile(file, target = null) {
    if (!file) return;
    const generation = ++S.projectOpenGen;
    let project;
    try {
      const text = await file.text();
      project = ProjectPersistence.normalize(JSON.parse(text));
      if (!project.source) throw new Error('空工程没有可恢复的图片');
      validateProjectLayerPayload(project);
      const { image, recolorImage } = await validateProjectImages(project);
      if (generation !== S.projectOpenGen) return;
      if (ingest(image, project.source.name || project.name || '已打开工程', project, null, { recolorImage, target, filename: file.name })) target = null;
    } catch (error) {
      if (generation === S.projectOpenGen) toast('工程打开失败：' + (error.message || '文件无效'));
    } finally { desktop?.release(target); }
  }

  async function validateProjectImages(project) {
    const width = project.source.width, height = project.source.height;
    const image = await ProjectPersistence.dataURLToImage(project.source.dataURL);
    if (image.naturalWidth !== width || image.naturalHeight !== height) throw new Error('工程图片尺寸不一致');
    let recolorImage = null;
    const urls = [project.layers && project.layers.recolorDataURL].concat(
      (project.variants || []).map(function (variant) { return variant.recolorData; })
    );
    for (const url of urls) {
      if (!url) continue;
      const layer = await ProjectPersistence.dataURLToImage(url);
      if (layer.naturalWidth !== width || layer.naturalHeight !== height) throw new Error('工程改色层或方案尺寸不一致');
      if (url === urls[0]) recolorImage = layer;
    }
    return { image, recolorImage };
  }

  function validateProjectLayerPayload(project) {
    if (!project.source) return;
    const n = project.source.width * project.source.height;
    const layers = project.layers || {};
    let encodedBytes = 0;
    const savedTints = [layers.tintAtHistoryStart, ...(project.variants || []).map(v => v.settings?.tintAtHistoryStart)];
    for (const saved of savedTints) if (saved) {
      encodedBytes += validateProjectArray(saved.pixels);
      decodeTintBase(saved, n);
    }
    const savedCoats = [layers.paintCoats, ...project.variants.map(v => v.settings?.paintCoats)];
    for (const saved of savedCoats) if (saved) {
      encodedBytes += validateProjectArray(saved.spans || saved.pixels);
      decodePaintCoats(saved, n);
    }
    for (const variant of project.variants) if (variant.settings?.coatMaterial) {
      if (variant.settings.coatMaterial.type !== 'Uint8Array') throw new Error('方案材质组类型无效');
      encodedBytes += validateProjectArray(variant.settings.coatMaterial, n);
    }
    const layerTypes = { colors: 'Uint32Array', brushBase: 'Uint32Array', brushAlpha: 'Uint8Array', mask: 'Uint8Array', materialWeights: 'Uint8Array' };
    Object.entries(layerTypes).forEach(function ([key, type]) {
      if (layers[key] == null) return;
      if (layers[key].type !== type) throw new Error('工程图层类型无效：' + key);
      encodedBytes += validateProjectArray(layers[key], n);
    });
    const selection = project.selection || {};
    encodedBytes += validatePhotoParts(selection.parts, project.source.width, project.source.height);
    encodedBytes += validatePhotoProtections(selection.protections, project.source.width, project.source.height);
    encodedBytes += validatePendingPhotoTrial(selection.pendingPhoto, project.source.width, project.source.height, selection.parts || []);
    encodedBytes += readVariantDetails(project, false).bytes;
    if (selection.mask != null) {
      if (selection.mask.type !== 'Uint8Array') throw new Error('工程选区类型无效');
      encodedBytes += validateProjectArray(selection.mask, n);
    }
    const validPoint = p => p && Number.isFinite(p.x) && Number.isFinite(p.y);
    if (selection.points != null && (!Array.isArray(selection.points) || !selection.points.every(validPoint)))
      throw new Error('工程选区坐标无效');
    if (project.penPaths.some(path => !path || !Array.isArray(path.samples) || !path.samples.every(validPoint) ||
        !Number.isFinite(path.width) || path.width <= 0)) throw new Error('工程画线路径无效');
    const armor = selection.armor;
    if (armor != null) {
      const { x0, y0, x1, y1, weights } = armor;
      if (![x0,y0,x1,y1].every(Number.isInteger) || x0 < 0 || y0 < 0 || x0 > x1 || y0 > y1 ||
          x1 >= project.source.width || y1 >= project.source.height || weights?.type !== 'Uint8Array') throw new Error('工程装甲绘画范围无效');
      encodedBytes += validateProjectArray(weights, (x1-x0+1)*(y1-y0+1));
    }
    const swatches = project.settings?.projectSwatches;
    if (project.selection?.referenceSheets) PaintReferenceSheet.validate(project.selection.referenceSheets);
    if (swatches != null && (!Array.isArray(swatches) || swatches.some(s =>
      !s || typeof s.name !== 'string' || !s.name.trim() || s.name.length > 40 || !/^#[0-9a-f]{6}$/i.test(s.hex)))) throw new Error('工程色板无效');
    if (layers.recolorDataURL && typeof layers.recolorDataURL !== 'string') throw new Error('工程改色层无效');
    if (typeof project.source.dataURL === 'string') encodedBytes += Math.floor(project.source.dataURL.length * 3 / 4);
    if (typeof layers.recolorDataURL === 'string') encodedBytes += Math.floor(layers.recolorDataURL.length * 3 / 4);
    const historyBytes = function (entries) {
      let total = 0;
      (entries || []).forEach(function (entry) {
        ['idx', 'old', 'new', 'materialOld', 'materialNew', 'coatChanges', 'repairData', 'tintBase', 'oldBase', 'oldAlpha', 'newBase', 'newAlpha', 'colorIdx', 'colorOld', 'colorNew', 'brushIdx', 'brushOldBase', 'brushOldAlpha'].forEach(function (key) {
          if (entry[key]) total += encodedByteLength(entry[key].data);
        });
        (entry.patches || []).forEach(function (patch) { total += historyBytes([patch]); });
      });
      return total;
    };
    if (project.settings?.recolor?.backgroundEdits != null)
      validateBackgroundEdits(project.settings.recolor.backgroundEdits, project.source.width, project.source.height);
    validateSerializedHistory(project.history, project.source.width, project.source.height);
    validateSerializedHistory(project.settings && project.settings.redoHistory, project.source.width, project.source.height);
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
      const { image, recolorImage } = await validateProjectImages(normalized);
      if (generation !== S.projectOpenGen) return;
      hideRecoveryNotice();
      ingest(image, normalized.source.name || normalized.name || '自动恢复工程', normalized, null, { recolorImage, fromDraft: true });
    } catch (error) {
      if (generation === S.projectOpenGen) {
        hideRecoveryNotice();
        toast('自动恢复失败：' + (error.message || '记录无效'));
      }
    }
  }

  async function saveNativeProject(project, text, filename, saveAs) {
    const source = S.srcCanvas, revision = S.autosaveRevision;
    const sameDocument = () => S.srcCanvas === source && S.projectId === project.id;
    const sameRevision = () => sameDocument() && S.autosaveRevision === revision && !projectSnapshotPending();
    const prior = desktop.projectTarget;
    let target;
    try {
      target = !saveAs && prior ? prior : await desktop.choose('project', filename, saveAs);
      if (!sameDocument()) return false;
      if (!target) { toast(saveAs ? '已取消工程另存为' : '已取消保存工程'); return false; }
      await desktop.write(target, new TextEncoder().encode(text));
      if (!sameDocument()) return false;
      desktop.setProjectTarget(target);
      if (!sameRevision()) {
        toast('工程已保存：' + target.name + '（最新修改仍待保存）');
        return false;
      }
      markProjectSaved(project.savedAt);
      try { await removeDesktopDraft(project.id, () => sameRevision() && !S.projectDirty); }
      catch { toast('工程已保存：' + target.name + '（本机恢复记录未能清理）'); return sameRevision(); }
      if (sameRevision()) toast('工程已保存：' + target.name);
      return sameRevision();
    } finally {
      if (target && target !== prior && target !== desktop.projectTarget) desktop.release(target);
    }
  }

  const projectFileSuffix = '.gundam-paint.json';

  function suggestedProjectFilename(saveAs) {
    const current = desktop?.projectTarget?.name || webProjectFilename;
    const base = (current || S.projectName || S.name || '未命名').replace(/(?:\.gundam-paint)?\.json$/i, '')
      .replace(/[\\/:*?"<>|]+/g, '_');
    return base + (saveAs ? '-副本' : '') + projectFileSuffix;
  }

  async function chooseWebProjectFilename(suggested) {
    const dialog = $('#webSaveAsDialog'), field = $('#webProjectName');
    field.value = suggested.slice(0, -projectFileSuffix.length);
    field.setCustomValidity('');
    dialog.returnValue = 'cancel';
    const closed = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
    dialog.showModal();
    field.select();
    await closed;
    return dialog.returnValue === 'download' ? field.value.trim().replace(/(?:\.gundam-paint)?\.json$/i, '') + projectFileSuffix : null;
  }

  function requestDownload(url, filename) {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    try { link.click(); }
    finally {
      link.remove();
      if (url.startsWith('blob:')) setTimeout(() => URL.revokeObjectURL(url), 4000);
    }
  }

  async function writeProjectFile(saveAs) {
    const generation = loadGen, revision = S.autosaveRevision;
    let write;
    try {
      let filename = suggestedProjectFilename(saveAs);
      if (saveAs && !desktop) {
        filename = await chooseWebProjectFilename(filename);
        if (!filename) { toast('已取消工程另存为'); return false; }
        if (generation !== loadGen) return false;
      }
      const project = collectProjectSnapshot();
      const text = JSON.stringify(project);
      if (desktop) return await saveNativeProject(project, text, filename, saveAs);
      const blob = new Blob([text], { type: 'application/json' });
      requestDownload(URL.createObjectURL(blob), filename);
      webProjectFilename = filename;
      toast('已请求下载工程：' + filename + '，请查看浏览器下载记录');
      S.autosaveBusy = true;
      write = (S.autosaveWritePromise || Promise.resolve()).catch(() => {}).then(function () {
        return writeAutosaveDraft(project);
      });
      S.autosaveWritePromise = write;
      let recovered = true;
      try { await write; } catch { recovered = false; }
      if (generation !== loadGen) return;
      if (recovered) { S.autosaveDraft = project; S.autosaveSavedRevision = revision; }
      if (!recovered) toast('已请求下载工程：' + filename + '（本机恢复记录写入失败，请确认下载）');
      return true;
    } catch (error) {
      toast('工程保存失败：' + (error.message || String(error)));
      return false;
    } finally {
      if (write && S.autosaveWritePromise === write) {
        S.autosaveBusy = false;
        S.autosaveWritePromise = null;
        if (S.autosaveQueued) {
          S.autosaveQueued = false;
          scheduleAutosave();
        }
      }
    }
  }

  async function saveProject(saveAs = false) {
    if (projectSaving) return projectSaving;
    if (!S.img || S.processing || S.restoreInProgress) return false;
    if (projectSnapshotPending()) { toast('请等当前笔触或选区完成后再保存工程'); return false; }
    projectSaving = writeProjectFile(saveAs === true);
    updateProjectUI();
    try { return await projectSaving; }
    finally { projectSaving = null; updateProjectUI(); }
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

  function syncDiameter(slider, number, value) {
    slider.value = value;
    const position = Math.sqrt((value - slider.min) / (slider.max - slider.min));
    slider.parentElement.style.setProperty('--size-position', position);
    number.disabled = slider.disabled;
    if (document.activeElement !== number) number.value = value;
  }

  function bindDiameter(slider, number, onSize) {
    const min = Number(slider.min), max = Number(slider.max);
    slider.addEventListener('input', () => onSize(slider.valueAsNumber));
    function commitNumber() {
      const value = number.valueAsNumber;
      if (/^\d+$/.test(number.value) && Number.isInteger(value) && value >= min && value <= max && value !== slider.valueAsNumber) onSize(value);
      number.value = slider.value;
    }
    number.addEventListener('blur', commitNumber);
    number.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); number.blur(); }
      else if (event.key === 'Escape') { event.stopPropagation(); number.value = slider.value; number.blur(); }
      else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        const base = number.validity.valid && Number.isInteger(number.valueAsNumber) ? number.valueAsNumber : slider.valueAsNumber;
        number.value = clamp(base + (event.key === 'ArrowUp' ? 1 : -1), min, max);
        commitNumber();
      }
    });
    // Keep the native range value in original pixels for the keyboard and accessibility.
    // Only pointer travel is nonlinear, with more room for small diameters.
    function point(event) {
      const rect = slider.getBoundingClientRect();
      const handle = parseFloat(getComputedStyle(slider).getPropertyValue('--handle'));
      const position = clamp((event.clientX - rect.left - handle / 2) / Math.max(1, rect.width - handle), 0, 1);
      const value = Math.round(min + (max - min) * position * position);
      if (value !== slider.valueAsNumber) onSize(value);
    }
    slider.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      slider.focus({preventScroll:true});
      slider.setPointerCapture(event.pointerId);
      point(event);
    });
    slider.addEventListener('pointermove', event => { if (slider.hasPointerCapture(event.pointerId)) point(event); });
    slider.addEventListener('pointerup', event => {
      if (slider.hasPointerCapture(event.pointerId)) { point(event); slider.releasePointerCapture(event.pointerId); }
    });
  }

  let paintFrameOnly = false;
  function requestRender(brushOnly = false) {
    paintFrameOnly = brushOnly === true && (!renderQueued || paintFrameOnly);
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      if (!paintFrameOnly) render();
      else if (S.drag?.type === 'paint') renderBrushMove(S.drag);
      else drawBrushCursor();
    });
  }

  /* ===================== 视图 / 渲染 ===================== */
  let heldOverview = null;

  function coveragePercent(byte) {
    const percent = byte * 100 / 255;
    return (byte > 0 && percent < 1 || byte < 255 && percent > 99 ? percent.toFixed(1) : Math.round(percent)) + '%';
  }

  function updatePixelCell() {
    const pt = S.pointer;
    if (pixelGrid.hidden || !pt.inside || !S.srcData || pt.cx < 0 || pt.cy < 0 || pt.cx >= viewW || pt.cy >= viewH) {
      if (!pixelCell.hidden) pixelCell.hidden = true;
      if (!pixelInfo.hidden) pixelInfo.hidden = true;
      return;
    }
    const x = workPixel(pt.x), y = workPixel(pt.y);
    const left = S.panX + x * S.zoom, top = S.panY + y * S.zoom;
    if (pixelCellPosition?.zoom !== S.zoom) pixelCell.style.width = pixelCell.style.height = S.zoom + 'px';
    if (pixelCellPosition?.left !== left || pixelCellPosition?.top !== top || pixelCellPosition?.zoom !== S.zoom) {
      pixelCell.style.transform = 'translate(' + left + 'px,' + top + 'px)';
      pixelCellPosition = {left, top, zoom:S.zoom};
    }
    if (pixelCell.hidden) pixelCell.hidden = false;
    if (S.tool !== 'recolor' && S.tool !== 'picker') {
      if (!pixelInfo.hidden) pixelInfo.hidden = true;
      return;
    }
    const p = y * S.W + x, k = p * 4, rgb = S.srcData.data;
    let weight, rawWeight, protection;
    if (S.tool === 'recolor') {
      if (appliedRepairMode) {
        weight = appliedRepairSession.weights[p];
        const drag = S.drag;
        if (drag?.type === 'appliedRepair') {
          const size = appliedRepairTileSize, dx = x % size, dy = y % size;
          const tile = drag.tiles.get((y - dy) * S.W + x - dx);
          if (tile?.patch) weight = appliedRepairWeight(weight, tile.strength[dy * size + dx], drag.erase);
        }
      } else {
        const weights = recolorWeightKey();
        if (weights) {
          rawWeight = (weights.get ? weights.get(p) : weights[p]) || 0;
          weight = protectedWeight(p, rawWeight);
        }
      }
      protection = photoProtectionMask?.[p] || 0;
    }
    if (pixelInfo.hidden) pixelInfo.hidden = false;
    const r = rgb[k], g = rgb[k + 1], b = rgb[k + 2], alpha = rgb[k + 3];
    const packed = recolorPack(r, g, b), rgba = packed * 256 + alpha;
    const scaled = !!hdOriginal || S.W !== S.origW || S.H !== S.origH;
    if (pixelCellReading?.x === x && pixelCellReading.y === y && pixelCellReading.rgba === rgba &&
        pixelCellReading.scaled === scaled && pixelCellReading.weight === weight &&
        pixelCellReading.rawWeight === rawWeight && pixelCellReading.protection === protection &&
        pixelCellReading.applied === appliedRepairMode) return;
    pixelCellReading = {x, y, rgba, scaled, weight, rawWeight, protection, applied:appliedRepairMode};
    pixelInfo.dataset.rgb = [r, g, b].join(',');
    const color = alpha ? rgbToHex(packed).toUpperCase() : '透明';
    let text = (scaled ? '工作图 ' : '') + '(' + x + ', ' + y + ') · 原图 ' + color;
    if (alpha && alpha < 255) text += ' · 不透明度 ' + coveragePercent(alpha);
    if (weight !== undefined) {
      text += (appliedRepairMode ? ' · 本次漆覆盖 ' : ' · 选区覆盖 ') + coveragePercent(rawWeight ?? weight);
      if (rawWeight !== undefined && weight !== rawWeight) text += ' · 可上色 ' + coveragePercent(weight);
    }
    if (protection === 255) text += ' · 受保护（可在换漆保护部位关闭）';
    else if (protection) text += ' · 部分保护 ' + coveragePercent(protection);
    const coverageData = String(weight ?? ''), protectData = String(protection ?? '');
    pixelInfo.dataset.rawCoverage = String(rawWeight ?? '');
    if (pixelInfo.dataset.coverage !== coverageData) pixelInfo.dataset.coverage = coverageData;
    if (pixelInfo.dataset.protection !== protectData) pixelInfo.dataset.protection = protectData;
    if (pixelInfo.textContent !== text) pixelInfo.textContent = text;
  }

  function updatePixelGrid() {
    const visible = pixelGridEnabled && !!S.img && S.zoom >= 8 && !heldOverview && !compareActive() && !variantPress?.held;
    if (pixelGrid.hidden === visible) pixelGrid.hidden = !visible;
    if (visible) {
      const key = [S.W, S.H, viewW, viewH, dpr, S.zoom, S.panX, S.panY].join('/');
      if (key !== pixelGridView) {
        pixelGridView = key;
        if (pixelGrid.width !== view.width || pixelGrid.height !== view.height) {
          pixelGrid.width = view.width;
          pixelGrid.height = view.height;
        }
        pixelGrid.style.width = view.style.width;
        pixelGrid.style.height = view.style.height;
        const ctx = pixelGrid.getContext('2d');
        ctx.clearRect(0, 0, pixelGrid.width, pixelGrid.height);
        const step = S.zoom * dpr, left = S.panX * dpr, top = S.panY * dpr;
        const right = Math.min(pixelGrid.width, left + S.W * step);
        const bottom = Math.min(pixelGrid.height, top + S.H * step);
        const x0 = Math.max(0, left), y0 = Math.max(0, top);
        // Draw only visible boundaries, one backing pixel wide. The faint light dashes
        // share the same line so it stays legible on both dark plastic and bright paint.
        const lines = new Path2D();
        for (let i = Math.max(1, Math.ceil(-left / step)); i < S.W && left + i * step < right; i++) {
          const X = Math.floor(left + i * step) + .5;
          lines.moveTo(X, y0); lines.lineTo(X, bottom);
        }
        for (let j = Math.max(1, Math.ceil(-top / step)); j < S.H && top + j * step < bottom; j++) {
          const Y = Math.floor(top + j * step) + .5;
          lines.moveTo(x0, Y); lines.lineTo(right, Y);
        }
        if (right > x0 && bottom > y0) {
          ctx.lineWidth = 1;
          ctx.strokeStyle = 'rgba(10, 18, 25, .34)';
          ctx.setLineDash([]); ctx.stroke(lines);
          ctx.strokeStyle = 'rgba(255, 255, 255, .42)';
          ctx.setLineDash([2, 4]); ctx.stroke(lines);
        }
      }
    }
    updatePixelCell();
  }

  function startOverview(owner) {
    if (heldOverview || !S.img || S.drag || S.processing || variantPress) return false;
    heldOverview = { owner, zoom:S.zoom, panX:S.panX, panY:S.panY, userZoomed:S.userZoomed };
    $('#holdOverview').setAttribute('aria-pressed', 'true');
    fitView();
    return true;
  }

  function endOverview(owner) {
    if (!heldOverview || (owner !== undefined && heldOverview.owner !== owner)) return;
    const { zoom, panX, panY, userZoomed } = heldOverview;
    heldOverview = null;
    $('#holdOverview').setAttribute('aria-pressed', 'false');
    Object.assign(S, { zoom, panX, panY, userZoomed });
    refreshPointerPosition();
    if (S.tool === 'pen') updatePenHover(S.pointer);
    updateZoomLabel();
    render();
  }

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
    lastCursor = null;
    view.style.width = w + 'px';
    view.style.height = h + 'px';
    if (S.img && (heldOverview || !S.userZoomed)) fitView();
    else { refreshPointerPosition(); render(); }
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
    refreshPointerPosition();
    updateZoomLabel();
    render();
  }

  function zoomAt(z, cx, cy) {
    if (!S.img || heldOverview) return;
    const old = S.zoom;
    z = clamp(z, 0.02, 16);
    if (Math.abs(z - old) < 1e-6) return;
    const ix = (cx - S.panX) / old;
    const iy = (cy - S.panY) / old;
    S.zoom = z;
    S.panX = cx - ix * z;
    S.panY = cy - iy * z;
    refreshPointerPosition();
    S.userZoomed = true;
    updateZoomLabel();
    markPhotoTrialChanged();
    requestRender();
  }

  function updateZoomLabel() {
    $('#holdOverview').disabled = !S.img;
    pixelGridToggle.disabled = !S.img;
    const txt = S.img ? Math.round(S.zoom * 100) + '%' : '—';
    el.zoomLabel.textContent = txt;
    if (S.img) el.statZoom.textContent = '缩放 ' + txt;
    else el.statZoom.textContent = '—';
  }

  function compareActive() {
    return S.img && (S.compareLocked || S.compareHold);
  }

  function updateCompareUI() {
    const on = !!compareActive();
    el.compareBtn.classList.toggle('active', on);
    el.compareBtn.setAttribute('aria-pressed', String(on));
    el.compareBtn.disabled = !S.img;
    const peek = !S.compareHold && variantPress?.held && variantPress;
    el.compareBadge.textContent = peek
      ? (peek.frame ? '正在查看方案 · ' : '正在载入方案 · ') + peek.variant.name : '原图';
    el.compareBadge.hidden = !on && !peek;
  }

  function rebuildFocusOverlay() {
    if (!S.focusMode || !S.focusRegion || !S.labels) {
      S.focusCanvas = S.focusCtx = S.focusImage = null;
      return;
    }
    if (!S.focusImage) {
      S.focusCanvas = makeCanvas(S.W, S.H);
      S.focusCtx = S.focusCanvas.getContext('2d', { willReadFrequently: true });
      S.focusImage = S.focusCtx.createImageData(S.W, S.H);
    }
    const d = S.focusImage.data;
    d.fill(0);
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
    updateProjectPaintControls();
    rebuildFocusOverlay();
    render();
  }

  function drawingBounds() {
    return S.drawingRange || { x0: 0, y0: 0, x1: S.W - 1, y1: S.H - 1 };
  }

  const partMapTypes = {
    weights: Uint8Array, automaticWeights: Uint8Array, references: Uint16Array,
    automaticReferences: Uint16Array, faceIds: Uint32Array, edgeSamples: Uint32Array,
    exclusion: Uint8Array, brushExclusion: Uint8Array, region: Uint8Array
  };
  const photoTrialMapTypes = { ...partMapTypes, coreWeights: Uint8Array, pendingMaterial: Uint8Array };
  let recoveredPhotoTrial = false;
  let photoPartDraft = null, selectedPartId = '', renamingPartId = '', listedPhotoParts = null;
  let pendingPartChoice = null;
  const restoredPartReferences = new WeakMap();
  let nextPartHint = null;

  function findAdjacentUnpaintedPart(applied) {
    const box = applied.bounds, W = S.W, H = S.H;
    if (!box) return null;
    const w = applied.weights, weight = w.get ? p => w.get(p) : p => w[p];
    const src = new Uint32Array(S.srcData.data.buffer, S.srcData.data.byteOffset, W * H);
    const paint = new Uint32Array(S.recolorImage.data.buffer, S.recolorImage.data.byteOffset, W * H);
    const detail = variantDetails.get(S.currentVariantId);
    // Inspect only saved, disjoint masks with a shared edge. Never flood into a neighbour.
    let budget = 120000;
    for (const part of S.photoParts) {
      const m = part.maps.weights;
      if (part.id === applied.partId || m.x0 > box.x1 + 1 || m.x1 < box.x0 - 1 ||
          m.y0 > box.y1 + 1 || m.y1 < box.y0 - 1) continue;
      const width = m.x1 - m.x0 + 1, height = m.y1 - m.y0 + 1;
      if (width * height > budget) continue;
      budget -= width * height;
      const mask = decodePartCrop(m, Uint8Array);
      let contacts = 0, clear = true;
      for (let y = m.y0, i = 0; clear && y <= m.y1; y++) {
        for (let x = m.x0, p = y * W + x; x <= m.x1; x++, p++, i++) {
          if (!mask[i]) continue;
          if (weight(p) || S.recolor.paintCoats?.[p] || S.recolor.materialWeights?.[p] ||
              src[p] !== paint[p] || photoProtectionMask?.[p] || S.brushAlpha?.[p] ||
              S.fillImage?.data[p * 4 + 3] || detail?.pixel(p)) { clear = false; break; }
          if (mask[i] >= 128 && (x && weight(p - 1) >= 128 || x + 1 < W && weight(p + 1) >= 128 ||
              y && weight(p - W) >= 128 || y + 1 < H && weight(p + W) >= 128)) contacts++;
        }
      }
      if (!clear || contacts < 3) continue;
      // Pad the crop so the contour also closes along its top and left sides.
      const padded = new Uint8Array((width + 2) * (height + 2));
      for (let row = 0; row < height; row++) padded.set(mask.subarray(row * width, (row + 1) * width), (row + 1) * (width + 2) + 1);
      const segments = ColorRangeRecolor.buildSelectionOutline(padded, width + 2, height + 2, { threshold: 127, maxSegments: 4096 });
      if (!segments || segments.length >= 4096 * 4) continue;
      const path = new Path2D();
      for (let i = 0; i < segments.length; i += 4) {
        path.moveTo(m.x0 - 1 + segments[i], m.y0 - 1 + segments[i + 1]);
        path.lineTo(m.x0 - 1 + segments[i + 2], m.y0 - 1 + segments[i + 3]);
      }
      return { path, part };
    }
    return null;
  }

  function suggestNextPhotoPart() {
    if (!S.photoParts.length || S.recolor.scope !== 'local' || S.tool !== 'recolor') return;
    const id = recolorRequest;
    const inspect = () => {
      if (id !== recolorRequest || S.tool !== 'recolor' || S.drag || !S.lastDrawingSource || recolorWeightKey()) return;
      nextPartHint = findAdjacentUnpaintedPart(S.lastDrawingSource);
      if (nextPartHint) { updateRecolorBar(); requestRender(); }
    };
    if (window.requestIdleCallback) window.requestIdleCallback(inspect);
    else setTimeout(inspect, 80);
  }

  // Keep the same lifetime as the existing last-applied spray range. Encode only
  // when the player asks to remember it, including exclusions outside its bounds.
  function appliedPhotoRange(weights, bounds) {
    const r = S.recolor, automatic = recolorPaint?.automatic || recolorPaint;
    const references = recolorReferences(weights), automaticReferences = peekRecolorField(automatic, 'references');
    return { weights, bounds, partId: photoPartDraft?.id, combinedParts: !!photoPartDraft?.group, target: r.target, referenceY: r.paintReferenceY,
      seeds: r.seeds.map(seed => ({ ...seed })), edited: r.editedMask,
      maps: { weights, automaticWeights: r.editedMask ? peekRecolorField(automatic, 'weights') : null,
        references: references === automaticReferences ? null : references, automaticReferences,
        faceIds: peekRecolorField(automatic, 'faceIds'), edgeSamples: peekRecolorField(automatic, 'edgeSamples'),
        exclusion: r.exclusionMask, brushExclusion: repairExclusions, region: recolorRestricted() ? recolorSearchRegion() : null }
    };
  }

  function cropPartMap(map, Type, knownBounds, availableBytes, encode = encodeProjectArray) {
    if (!map) return null;
    const read = map.get ? p => map.get(p) : p => map[p];
    let bounds = knownBounds;
    if (!bounds) {
      let x0 = S.W, y0 = S.H, x1 = -1, y1 = -1;
      for (let y = 0; y < S.H; y++) {
        const row = y * S.W;
        let left = 0, right = S.W - 1;
        while (left <= right && !read(row + left)) left++;
        if (left > right) continue;
        while (!read(row + right)) right--;
        x0 = Math.min(x0, left); x1 = Math.max(x1, right);
        y0 = Math.min(y0, y); y1 = y;
      }
      if (x1 < x0) return null;
      bounds = { x0, y0, x1, y1 };
    }
    const { x0, y0, x1, y1 } = bounds, width = x1 - x0 + 1;
    const count = width * (y1 - y0 + 1);
    if (3 * count * Type.BYTES_PER_ELEMENT > availableBytes) throw new RangeError('部位范围超过当前内存预算');
    const crop = new Type(count);
    for (let y = y0; y <= y1; y++) {
      const start = y * S.W + x0, offset = (y - y0) * width;
      if (ArrayBuffer.isView(map)) crop.set(map.subarray(start, start + width), offset);
      else for (let x = 0; x < width; x++) crop[offset + x] = read(start + x);
    }
    return { ...bounds, ...encode(crop) };
  }

  function decodePartCrop(map, Type) {
    // Local saves encode these fields themselves and imports validate them on
    // entry. Recalling a part can decode the bounded bytes directly.
    if (!Uint8Array.fromBase64) return ProjectPersistence.decodeBytes(map.data, Type);
    const bytes = Uint8Array.fromBase64(map.data);
    return new Type(bytes.buffer, bytes.byteOffset, bytes.byteLength / Type.BYTES_PER_ELEMENT);
  }

  function expandPartMap(map, Type) {
    if (!map) return null;
    const width = map.x1 - map.x0 + 1, values = decodePartCrop(map, Type);
    if (values.length === S.W * S.H) return values;
    const full = new Type(S.W * S.H);
    for (let y = map.y0, start = 0; y <= map.y1; y++, start += width)
      full.set(values.subarray(start, start + width), y * S.W + map.x0);
    return full;
  }

  // A pending trial is an editable overlay over the committed recolor layer.
  // Keep the actual brush and automatic maps so opening does not select anew.
  function capturePendingPhotoTrial(encode) {
    const r = S.recolor, weights = recolorWeightKey();
    if (!weights || r.target == null) return null;
    const scope = appliedPhotoRange(weights, null);
    const basis = scope.maps;
    basis.coreWeights = peekRecolorField(r, 'coreWeights');
    const material = peekRecolorField(r, 'pendingMaterialWeights');
    if (material !== weights) basis.pendingMaterial = material;
    if (!photoPartDraft?.restored) delete basis.region; // Ordinary restricted selections already own selection.mask.
    const maps = {};
    let room = S.memoryBudgetBytes - estimateRuntimeBytes();
    for (const [key, Type] of Object.entries(photoTrialMapTypes)) {
      const crop = cropPartMap(basis[key], Type, null, room, encode);
      if (!crop) continue;
      maps[key] = crop;
      room -= (crop.x1 - crop.x0 + 1) * (crop.y1 - crop.y0 + 1) * Type.BYTES_PER_ELEMENT;
    }
    const anchor = currentPaintLightAnchor();
    const camera = heldOverview || S;
    const part = photoPartDraft;
    const remembered = part?.group?.members.map(member => member.part) || (part?.part ? [part.part] : []);
    const retainedParts = remembered.filter(item => !S.photoParts.includes(item));
    const id = part?.id && (S.photoParts.some(item => item.id === part.id) || retainedParts.some(item => item.id === part.id)) ? part.id : null;
    return {
      version: 1, maps, seeds: scope.seeds, target: r.target, referenceY: r.paintReferenceY ?? null,
      frozen: !!r.frozen, edited: !!r.editedMask, repairing: !!(paintComparison?.repairing ?? r.repairing),
      erase: !!(paintComparison?.erase ?? r.repairErase), straight: !!straightRepairMode, edge: r.snapToEdge,
      diameter: r.repairDiameter, showRange: !!r.showRange,
      preview: !!(paintComparison?.preview ?? r.previewOn), limited: !!r.limited,
      view: { zoom: camera.zoom, panX: camera.panX, panY: camera.panY, userZoomed: camera.userZoomed, width: viewW, height: viewH },
      anchor: anchor && { x: anchor.x, y: anchor.y, radius: anchor.radius, gray: anchor.gray,
        encoded: anchor.encoded, count: anchor.count, pixels: Array.from(anchor.pixels) },
      part: part && { id, partIds: part.partIds || [], retainedParts,
        restored: !!part.restored, modified: !!part.modified, combined: !!part.group }
    };
  }

  function validatePendingPhotoTrial(trial, W, H, parts) {
    if (trial == null) return 0;
    const invalid = () => { throw new Error('工程未应用试色的数据无效'); };
    const inImage = p => p && Number.isInteger(p.x) && p.x >= 0 && p.x < W && Number.isInteger(p.y) && p.y >= 0 && p.y < H;
    const color = n => Number.isInteger(n) && n >= 0 && n <= 0xffffff;
    const camera = trial.view;
    if (trial.version !== 1 || !trial.maps || typeof trial.maps !== 'object' || !camera ||
        ![camera.zoom, camera.panX, camera.panY, camera.width, camera.height].every(Number.isFinite) ||
        camera.zoom < .02 || camera.zoom > 16 || camera.width < 1 || camera.height < 1 || typeof camera.userZoomed !== 'boolean' ||
        !color(trial.target) || !(trial.referenceY == null || Number.isFinite(trial.referenceY) && trial.referenceY >= 0 && trial.referenceY <= 255) ||
        !Number.isInteger(trial.diameter) || trial.diameter < 1 || trial.diameter > 160 ||
        !['frozen','edited','repairing','erase','straight','edge','showRange','preview','limited'].every(key => typeof trial[key] === 'boolean') ||
        !Array.isArray(trial.seeds) || trial.seeds.some(seed => !inImage(seed) || !color(seed.target) || seed.sampleAnchor && !inImage(seed.sampleAnchor))) invalid();
    const anchor = trial.anchor;
    if (anchor && (!inImage(anchor) || !Number.isInteger(anchor.radius) || anchor.radius < 0 || anchor.radius > 50 ||
        !Number.isFinite(anchor.gray) || anchor.gray < 0 || anchor.gray > 255 ||
        !Number.isInteger(anchor.encoded) || anchor.encoded < 0 || anchor.encoded > 65535 ||
        !Array.isArray(anchor.pixels) || anchor.count !== anchor.pixels.length ||
        anchor.pixels.length > (anchor.radius * 2 + 1) ** 2 ||
        anchor.pixels.some(p => !Number.isInteger(p) || p < 0 || p >= W * H))) invalid();
    const part = trial.part;
    let bytes = 0;
    if (part) {
      bytes += validatePhotoParts(part.retainedParts, W, H);
      const ids = new Set([...parts, ...(part.retainedParts || [])].map(item => item.id));
      if ((part.id != null && !ids.has(part.id)) || !Array.isArray(part.partIds) || part.partIds.some(id => !ids.has(id)) ||
          new Set(part.partIds).size !== part.partIds.length || part.combined && part.partIds.length < 2 ||
          !['restored', 'modified', 'combined'].every(key => typeof part[key] === 'boolean')) invalid();
    }
    for (const [key, map] of Object.entries(trial.maps)) {
      if (!Object.hasOwn(photoTrialMapTypes, key) || map?.type !== photoTrialMapTypes[key].name ||
          !inImage({x: map.x0, y: map.y0}) || !inImage({x: map.x1, y: map.y1}) || map.x1 < map.x0 || map.y1 < map.y0) invalid();
      bytes += validateProjectArray(map, (map.x1 - map.x0 + 1) * (map.y1 - map.y0 + 1));
    }
    return bytes;
  }

  function restorePendingPhotoTrial(trial, gen) {
    const maps = {};
    for (const [key, map] of Object.entries(trial.maps)) maps[key] = expandPartMap(map, photoTrialMapTypes[key]);
    const n = S.W * S.H, r = S.recolor, weights = maps.weights || new Uint8Array(n);
    const countWeights = values => values.reduce((count, weight) => count + Number(!!weight), 0);
    if (trial.part) {
      const saved = trial.part;
      const findPart = id => saved.retainedParts?.find(item => item.id === id) || S.photoParts.find(item => item.id === id);
      const part = findPart(saved.id);
      const members = saved.partIds.map(findPart);
      const group = saved.combined ? combinePhotoParts(members, saved.partIds, false) : null;
      if (saved.combined && !group) throw new Error('恢复组合部位的试色超过当前内存预算');
      if (group) group.modified = saved.modified;
      photoPartDraft = { ...saved, part, group, region: maps.region };
    }
    Object.assign(r, { weights, count: countWeights(weights), coreWeights: maps.coreWeights || null,
      seeds: trial.seeds.map(seed => ({...seed})), target: trial.target, targetHex: rgbToHex(trial.target),
      paintReferenceY: trial.referenceY, exclusionMask: maps.exclusion || null,
      frozen: trial.frozen, editedMask: trial.edited, repairing: trial.repairing, repairErase: trial.erase,
      repairDiameter: trial.diameter, showRange: trial.showRange, limited: trial.limited });
    repairExclusions = maps.brushExclusion || null;
    exclusionRevision++;
    straightRepairMode = trial.repairing && trial.straight;
    if (maps.pendingMaterial) {
      r.pendingMaterialWeights = maps.pendingMaterial;
      r.pendingMaterialCount = countWeights(maps.pendingMaterial);
    } else syncRecolorMaterialMask();
    const automatic = { weights: maps.automaticWeights || weights, references: maps.automaticReferences,
      faceIds: maps.faceIds, edgeSamples: maps.edgeSamples };
    recolorPaint = trial.edited || maps.references ? { weights, references: maps.references, automatic } : automatic;
    if (trial.anchor) {
      const encoded = trial.anchor.encoded;
      paintLightAnchor = { ...trial.anchor, references: { length: n, get: () => encoded } };
    }
    const { zoom, panX, panY, width, height, userZoomed } = trial.view;
    Object.assign(S, { zoom, panX: panX + (viewW - width) / 2, panY: panY + (viewH - height) / 2, userZoomed });
    recoveredPhotoTrial = true;
    updateZoomLabel(); refreshPointerPosition();
    if (r.count) updateRecolorRangeOverlay(trial.maps.weights);
    renderPhotoParts(photoPartDraft?.id ?? '');
    updateRecolorUI(); applyCursor();
    const source = S.srcCanvas;
    requestAnimationFrame(async () => {
      const current = () => gen === pipelineGen && source === S.srcCanvas && weights === recolorWeightKey();
      if (!current()) return;
      if (trial.preview && r.count) await renderRecolorPreview();
      if (current()) toast('已恢复未应用的试色，可继续修正');
    });
  }

  function photoPartStorage(part) {
    return Object.values(part.maps).reduce((sum, map) => sum + map.data.length, 0);
  }

  function validatePhotoParts(parts, width, height) {
    if (parts == null) return 0;
    const invalid = () => { throw new Error('工程部位选区数据无效'); };
    if (!Array.isArray(parts)) invalid();
    const ids = new Set();
    const inImage = p => p && Number.isInteger(p.x) && p.x >= 0 && p.x < width &&
      Number.isInteger(p.y) && p.y >= 0 && p.y < height;
    const validColor = n => Number.isInteger(n) && n >= 0 && n <= 0xffffff;
    let bytes = 0;
    for (const part of parts) {
      if (!part || typeof part.id !== 'string' || !part.id || ids.has(part.id) ||
          typeof part.name !== 'string' || !part.name.trim() || part.name.length > 40 ||
          !validColor(part.target) || !(part.referenceY == null || Number.isFinite(part.referenceY) && part.referenceY >= 0 && part.referenceY <= 255) ||
          typeof part.edited !== 'boolean' || !part.maps?.weights ||
          !Array.isArray(part.seeds) || part.seeds.some(s => !inImage(s) || !validColor(s.target) || s.sampleAnchor && !inImage(s.sampleAnchor))) invalid();
      ids.add(part.id);
      for (const [key, map] of Object.entries(part.maps)) {
        if (!Object.hasOwn(partMapTypes, key) || map?.type !== partMapTypes[key].name ||
            !inImage({ x: map.x0, y: map.y0 }) || !inImage({ x: map.x1, y: map.y1 }) || map.x1 < map.x0 || map.y1 < map.y0) invalid();
        bytes += validateProjectArray(map, (map.x1 - map.x0 + 1) * (map.y1 - map.y0 + 1));
      }
    }
    return bytes;
  }

  let photoProtectionMask = null, photoProtectionBounds = null, photoProtectionRevision = 0;
  let protectionStats = null;
  let inspectedProtection = null, protectionInspectionTimer = 0;

  function validatePhotoProtections(parts, width, height) {
    if (parts == null) return 0;
    const invalid = () => { throw new Error('工程保护部位数据无效'); };
    if (!Array.isArray(parts)) invalid();
    const ids = new Set();
    let bytes = 0;
    for (const part of parts) {
      const m = part?.mask;
      if (!part || typeof part.id !== 'string' || !part.id || ids.has(part.id) ||
          typeof part.name !== 'string' || !part.name.trim() || part.name.length > 40 ||
          typeof part.enabled !== 'boolean' || m?.type !== 'Uint8Array' ||
          ![m.x0, m.x1, m.y0, m.y1].every(Number.isInteger) ||
          m.x0 < 0 || m.x1 < m.x0 || m.x1 >= width || m.y0 < 0 || m.y1 < m.y0 || m.y1 >= height) invalid();
      ids.add(part.id);
      bytes += validateProjectArray(m, (m.x1 - m.x0 + 1) * (m.y1 - m.y0 + 1));
    }
    return bytes;
  }

  function rebuildPhotoProtection() {
    photoProtectionRevision++;
    protectionStats = null;
    clearTimeout(protectionInspectionTimer);
    inspectedProtection = null;
    photoProtectionMask = photoProtectionBounds = null;
    const list = $('#photoProtectionList');
    list.replaceChildren();
    for (const part of S.photoProtections) {
      if (part.enabled) {
        const m = part.mask, values = decodePartCrop(m, Uint8Array);
        photoProtectionMask ||= new Uint8Array(S.W * S.H);
        for (let y = m.y0, i = 0; y <= m.y1; y++)
          for (let p = y * S.W + m.x0; p <= y * S.W + m.x1; p++, i++)
            photoProtectionMask[p] = Math.max(photoProtectionMask[p], values[i]);
        photoProtectionBounds = unionBounds(photoProtectionBounds, m);
      }
      const row = document.createElement('div'), label = document.createElement('label');
      row.className = 'photo-part-actions';
      const toggle = document.createElement('input');
      toggle.type = 'checkbox'; toggle.checked = part.enabled;
      toggle.setAttribute('aria-label', '启用保护：' + part.name);
      toggle.onchange = () => changePhotoProtection(S.photoProtections.map(p =>
        p.id === part.id ? { ...p, enabled: toggle.checked } : p));
      label.append(toggle, document.createTextNode(part.name));
      const locate = document.createElement('button'), remove = document.createElement('button');
      locate.type = remove.type = 'button';
      locate.className = remove.className = 'btn ghost small';
      locate.textContent = '查看位置'; remove.textContent = '移除';
      locate.setAttribute('aria-label', '查看位置：' + part.name);
      remove.setAttribute('aria-label', '移除保护：' + part.name);
      locate.onclick = () => inspectPhotoProtection(part);
      remove.onclick = () => {
        if (window.confirm('移除保护部位「' + part.name + '」？')) changePhotoProtection(S.photoProtections.filter(p => p.id !== part.id));
      };
      row.append(label, locate, remove); list.append(row);
    }
    const n = S.photoProtections.filter(p => p.enabled).length;
    $('#photoProtectionStatus').textContent = n ? n + ' 个保护部位已启用，换漆时保留其当前颜色。'
      : '选好编号或透明件，再记为保护部位。';
  }

  function inspectPhotoProtection(part) {
    const m = part.mask, values = decodePartCrop(m, Uint8Array);
    const canvas = makeCanvas(m.x1 - m.x0 + 1, m.y1 - m.y0 + 1), ctx = canvas.getContext('2d');
    const image = ctx.createImageData(canvas.width, canvas.height);
    for (let i = 0; i < values.length; i++) {
      image.data[4*i] = 250; image.data[4*i+1] = 175; image.data[4*i+2] = 32;
      image.data[4*i+3] = Math.round(values[i] * .7);
    }
    ctx.putImageData(image, 0, 0);
    const left = S.panX + m.x0*S.zoom, top = S.panY + m.y0*S.zoom;
    if (left < 0 || top < 0 || left + canvas.width*S.zoom > viewW || top + canvas.height*S.zoom > viewH) {
      S.panX = viewW/2 - (m.x0 + canvas.width/2)*S.zoom;
      S.panY = viewH/2 - (m.y0 + canvas.height/2)*S.zoom;
      refreshPointerPosition();
    }
    inspectedProtection = { canvas, mask: m };
    clearTimeout(protectionInspectionTimer);
    protectionInspectionTimer = setTimeout(() => { inspectedProtection = null; requestRender(); }, 2200);
    requestRender();
  }

  function changePhotoProtection(parts) {
    nextPartHint = null;
    S.photoProtections = parts;
    const oldBounds = photoProtectionBounds;
    const preview = S.recolor.previewOn || !!recolorPreviewTimer;
    ++recolorPreviewRequest; ++applySequence;
    rebuildPhotoProtection();
    if (recolorWeightKey() && S.recolor.count) {
      updateRecolorRangeOverlay(unionBounds(oldBounds, photoProtectionBounds));
      if (preview) scheduleRecolorPreview(0);
    }
    markProjectDirty('更新换漆保护');
    document.dispatchEvent(new Event('photo-protection-change'));
    updateRecolorUI(); requestRender();
  }

  function protectCurrentPhotoRange() {
    if ($('#protectPhotoRange').disabled) return;
    const input = $('#photoProtectionName'), name = input.value.trim();
    if (!name) { toast('请给保护部位起个名字'); input.focus(); return; }
    if (S.photoProtections.some(p => p.name === name)) { toast('已有同名保护部位'); return; }
    const weights = recolorWeightKey(), live = weights && S.recolor.count;
    const map = live ? weights : S.selMask ? { get: p => S.selMask[p] ? 255 : 0 } : S.lastDrawingSource?.maps.weights;
    const bounds = live ? coverageForPreview(weights).bounds : S.selMask ? null : S.lastDrawingSource?.bounds;
    try {
      const mask = cropPartMap(map, Uint8Array, bounds, S.memoryBudgetBytes - estimateRuntimeBytes() - S.W*S.H);
      if (!mask) { toast('请先选出要保护的范围'); return; }
      changePhotoProtection([...S.photoProtections, { id: 'guard-' + Date.now().toString(36) + '-' + (++partSerial), name, enabled: true, mask }]);
      input.value = '';
      toast('已保护 · ' + name);
    } catch (error) { toast('无法保存保护范围：' + error.message); }
  }

  function protectedWeight(p, weight) {
    return photoProtectionMask ? Math.min(weight, 255 - photoProtectionMask[p]) : weight;
  }

  function photoProtectionStats(weights) {
    const count = S.recolor.count;
    if (protectionStats?.weights === weights && protectionStats.count === count) return protectionStats;
    const read = weights.get ? p => weights.get(p) : p => weights[p];
    const m = photoProtectionBounds, box = coverageForPreview(weights).bounds;
    let blocked = 0, partial = 0;
    if (m && box) {
      for (let y = Math.max(m.y0,box.y0); y <= Math.min(m.y1,box.y1); y++)
        for (let p = y*S.W+Math.max(m.x0,box.x0), end = y*S.W+Math.min(m.x1,box.x1); p<=end; p++) {
          if (!photoProtectionMask[p]) continue;
          const weight = read(p);
          if (!weight) continue;
          const effective = protectedWeight(p, weight);
          if (!effective) blocked++;
          else if (effective < weight) partial++;
        }
    }
    return protectionStats = { weights, count, blocked, partial };
  }

  function protectionPenFeedback(drag, point) {
    if (!drag.protectionHint && photoProtectionMask?.[Math.floor(point.y)*S.W + Math.floor(point.x)] === 255) {
      drag.protectionHint = true;
      toast('这里是已保护的部位，换漆时会保留');
    }
  }

  function updatePhotoPartControls() {
    const busy = !S.img || S.processing || S.restoreInProgress || S.recolor.maskPending || !!S.drag || !!correctionIntent;
    const current = !!(recolorWeightKey() && S.recolor.count);
    $('#protectPhotoRange').disabled = busy || !(current || S.selMask || S.lastDrawingSource?.maps);
    if (photoProtectionMask && !S.drag) {
      const stats = current && photoProtectionStats(recolorWeightKey());
      const text = stats ? '原选 ' + stats.count.toLocaleString() + ' px，扣除保护后 ' +
        (stats.count - stats.blocked).toLocaleString() + ' px 可换漆，其中 ' + stats.partial.toLocaleString() + ' px 限制覆盖。'
        : S.photoProtections.filter(p => p.enabled).length + ' 个保护部位已启用，换漆时保留其当前颜色。';
      const status = $('#photoProtectionStatus');
      if (status.textContent !== text) status.textContent = text;
    }
    const available = current || !!(S.lastDrawingSource?.maps && !S.lastDrawingSource.combinedParts);
    const selected = S.photoParts.some(part => part.id === selectedPartId);
    $('#rememberPhotoPart').disabled = busy || !available || !!renamingPartId || !!photoPartDraft?.group;
    $('#updatePhotoPart').disabled = busy || !available || !selected ||
      selectedPartId !== (current ? photoPartDraft?.id : S.lastDrawingSource?.partId);
    $('#updatePhotoPart').title = photoPartDraft?.group ? '请先点单个部位名，再更新它的范围' : '将当前修正保存到所选部位';
    $('#renamePhotoPart').disabled = $('#deletePhotoPart').disabled = busy || !selected;
    const checked = pendingPartChoice?.ids || photoPartDraft?.partIds;
    for (const row of $('#photoPartList').children) {
      const box = row.firstElementChild;
      box.checked = !!checked?.includes(box.value);
      box.disabled = row.lastElementChild.disabled = busy && !pendingPartChoice;
      const pressed = String(box.value === selectedPartId);
      if (row.lastElementChild.getAttribute('aria-pressed') !== pressed) row.lastElementChild.setAttribute('aria-pressed', pressed);
    }
    const status = $('#photoPartGroupStatus');
    status.hidden = !checked?.length;
    const labelKey = checked && JSON.stringify([!!pendingPartChoice,checked]);
    if (!status.hidden && status.dataset.ids !== labelKey) {
      status.dataset.ids = labelKey;
      status.textContent = (pendingPartChoice ? '正在准备试漆 · ' : '一起试漆 · ') +
        S.photoParts.filter(part => checked.includes(part.id)).map(part => part.name).join('、');
    }
  }

  function renderPhotoParts(id) {
    if (id !== undefined) selectedPartId = id;
    if (!S.photoParts.some(part => part.id === selectedPartId)) selectedPartId = '';
    renamingPartId = '';
    $('#photoPartName').value = '';
    $('#renamePhotoPart').textContent = '改名';
    const list = $('#photoPartList');
    if (id === undefined) $('#photoPartsPanel').open = S.photoParts.length > 0;
    if (listedPhotoParts === S.photoParts) { updatePhotoPartControls(); return; }
    nextPartHint = null;
    listedPhotoParts = S.photoParts;
    delete $('#photoPartGroupStatus').dataset.ids;
    list.replaceChildren();
    for (const part of S.photoParts) {
      const row = document.createElement('span');
      row.className = 'photo-part-choice';
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.value = part.id;
      check.setAttribute('aria-label', '一起试漆：' + part.name);
      check.title = '一起试漆：' + part.name;
      check.addEventListener('change', () => togglePhotoPart(part, check.checked));
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn ghost small photo-part-item';
      button.textContent = part.name;
      button.title = '调出' + part.name + '的选区';
      button.setAttribute('aria-pressed', String(part.id === selectedPartId));
      button.addEventListener('click', () => restorePhotoPart(part));
      row.append(check, button);
      list.append(row);
    }
    updatePhotoPartControls();
  }

  function rememberPhotoPart(update) {
    if ($(update ? '#updatePhotoPart' : '#rememberPhotoPart').disabled) return;
    const existing = update && S.photoParts.find(part => part.id === selectedPartId);
    const input = $('#photoPartName'), name = existing ? existing.name : input.value.trim();
    if (!name) { toast('请给部位起个名字'); input.focus(); return; }
    if (!existing && S.photoParts.some(part => part.name === name)) { toast('已有同名部位，请换个名称'); return; }
    const weights = recolorWeightKey();
    const live = weights && S.recolor.count;
    const source = live ? appliedPhotoRange(weights, coverageForPreview(weights).bounds) : S.lastDrawingSource;
    if (!source?.maps) return;
    const id = existing?.id || ('part-' + Date.now().toString(36) + '-' + (++partSerial));
    const maps = {};
    let available = S.memoryBudgetBytes - estimateRuntimeBytes();
    try {
      for (const [key, Type] of Object.entries(partMapTypes)) {
        const map = cropPartMap(source.maps[key], Type, key === 'weights' ? source.bounds : null, available);
        if (map) { maps[key] = map; available -= map.data.length; }
      }
    } catch (error) {
      toast('无法记住部位：' + error.message); return;
    }
    const part = { id, name, target: source.target, referenceY: source.referenceY, seeds: source.seeds, edited: source.edited, maps };
    S.photoParts = existing ? S.photoParts.map(item => item.id === id ? part : item) : [...S.photoParts, part];
    if (live) photoPartDraft = { ...photoPartDraft, id };
    else S.lastDrawingSource.partId = id;
    renderPhotoParts(id);
    markProjectDirty('保存部位选区');
    toast((existing ? '已更新范围 · ' : '已记住部位 · ') + name);
  }
  let partSerial = 0;

  function restorePhotoPart(part, partIds) {
    cancelPartChoice();
    const panning = partIds && S.drag?.type === 'pan';
    if (!S.img || S.processing || S.restoreInProgress || S.drag && !panning || S.recolor.maskPending) return;
    const sizes = Object.keys(part.maps).reduce((sum, key) => sum + partMapTypes[key].BYTES_PER_ELEMENT, 0);
    if (!canAllocateProjectBytes((sizes + 5) * S.W * S.H)) {
      toast('调出部位所需内存超过当前预算'); updateRecolorUI(); return;
    }
    const maps = {};
    for (const [key, Type] of Object.entries(partMapTypes)) {
      const cached = key === 'references' && restoredPartReferences.get(part)?.deref();
      maps[key] = cached || expandPartMap(part.maps[key], Type);
    }
    activatePhotoParts(part, maps, part.maps.weights, null, partIds);
  }

  // Saved fields are cropped separately; their origins need not coincide.
  function readPartCrop(map, Type) {
    if (!map) return null;
    const data = decodePartCrop(map, Type), stride = map.x1 - map.x0 + 1;
    return { length: S.W * S.H, data, byteLength: data.byteLength, buffer: data.buffer, get(p) {
      const x = p % S.W, y = Math.floor(p / S.W);
      if (x < map.x0 || x > map.x1 || y < map.y0 || y > map.y1) return 0;
      return data[(y - map.y0) * stride + x - map.x0];
    } };
  }

  function cancelPartChoice() {
    if (!pendingPartChoice) return;
    pendingPartChoice = null;
    S.recolor.maskPending = false;
  }

  function togglePhotoPart(changed, checked) {
    const ids = new Set(pendingPartChoice?.ids || photoPartDraft?.partIds);
    if (checked) ids.add(changed.id);
    else ids.delete(changed.id);
    // Iterating in project order also breaks equal-weight ties independently of click order.
    if (!ids.size) {
      cancelPartChoice();
      cancelRecolorPending(true);
      renderPhotoParts('');
      setRecolorStatus('已取消部位试漆');
      return;
    }
    const parts = S.photoParts.filter(part => ids.has(part.id)), partIds = parts.map(part => part.id);
    if (parts.length === 1 && photoPartDraft?.part === parts[0] && !photoPartDraft.modified &&
        !S.recolor.repairing && S.recolor.previewOn && S.recolor.previewCount && !recolorPreviewTimer &&
        previewFrame?.request === recolorPreviewRequest) {
      cancelPartChoice();
      photoPartDraft.partIds = partIds;
      updatePhotoPartControls(); updateRecolorBar();
      return;
    }
    ++applySequence;
    const choice = pendingPartChoice = { ids: partIds, generation: loadGen, request: recolorRequest };
    S.recolor.maskPending = true;
    updatePhotoPartControls(); updateRecolorBar();
    // Let the check, the names and the disabled Apply button paint first.
    // Several rapid clicks can replace this intent before any maps are decoded.
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => {
      if (pendingPartChoice !== choice) return;
      cancelPartChoice();
      if (loadGen !== choice.generation || choice.request !== recolorRequest || S.processing || S.restoreInProgress) {
        updateRecolorUI(); return;
      }
      if (parts.length === 1) {
        if (photoPartDraft?.part === parts[0] && !photoPartDraft.modified && !S.recolor.repairing) {
          photoPartDraft.partIds = partIds;
          updatePhotoPartControls(); updateRecolorBar();
          if (!S.transparent) previewRecolor();
          return;
        }
        return restorePhotoPart(parts[0], partIds);
      }
      combinePhotoParts(parts, partIds);
    }, 0)));
  }

  function combinePhotoParts(parts, partIds, activate = true) {
    const count = S.W * S.H;
    const scoped = parts.filter(part => part.maps.region).length;
    const cropBytes = parts.reduce((sum, part) => sum + photoPartStorage(part), 0);
    if (!canAllocateProjectBytes((16 + scoped) * count + cropBytes)) {
      toast('组合部位所需内存超过当前预算'); updateRecolorUI(); return;
    }
    const previous = photoPartDraft?.group?.members;
    const members = parts.map(part => previous?.find(member => member.part === part) || {
      part, weights: readPartCrop(part.maps.weights, Uint8Array),
      automatic: readPartCrop(part.maps.automaticWeights, Uint8Array),
      references: restoredPartReferences.get(part)?.deref() ||
        readPartCrop(part.maps.references || (!part.edited && part.maps.automaticReferences), Uint16Array),
      region: expandPartMap(part.maps.region, Uint8Array)
    });
    const maps = { weights: new Uint8Array(count), automaticWeights: new Uint8Array(count) };
    const owners = parts.length < 255 ? new Uint8Array(count) : new Uint32Array(count);
    let bounds = null, covered = 0;
    members.forEach(({ part, weights, automatic }, index) => {
      const box = part.maps.weights;
      bounds = unionBounds(bounds, box);
      for (let y = box.y0, i = 0; y <= box.y1; y++) {
        for (let p = y * S.W + box.x0, end = y * S.W + box.x1; p <= end; p++, i++) {
          const w = weights.data[i];
          if (w <= maps.weights[p]) continue;
          if (!maps.weights[p]) covered++;
          maps.weights[p] = w;
          maps.automaticWeights[p] = automatic ? automatic.get(p) : part.edited ? 0 : w;
          owners[p] = index + 1;
        }
      }
      for (const key of ['exclusion', 'brushExclusion']) {
        const field = part.maps[key];
        if (!field) continue;
        maps[key] ||= new Uint8Array(count);
        const values = decodePartCrop(field, Uint8Array);
        for (let y = field.y0, i = 0; y <= field.y1; y++)
          for (let p = y*S.W + field.x0, end = y*S.W + field.x1; p <= end; p++, i++) maps[key][p] |= values[i];
      }
    });
    const group = { members, owners, bounds, covered, scoped, weights: maps.weights };
    if (!activate) return group;
    activatePhotoParts(parts[0], maps, bounds, group, partIds);
  }

  function activatePhotoParts(part, maps, bounds, group, partIds) {
    ++S.variantSwitchGen;
    const keepTemporaryTool = partIds && isTemporaryPhotoTool(S.tool);
    cancelRecolorPending(true);
    if (!keepTemporaryTool) setTool('recolor');
    const r = S.recolor;
    photoPartDraft = { id: group ? null : part.id, part: group ? null : part, restored: true, region: maps.region, group, partIds };
    r.weights = maps.weights;
    r.count = group ? group.covered : r.weights.reduce((n, w) => n + !!w, 0);
    r.target = part.target;
    r.targetHex = rgbToHex(part.target);
    r.seeds = part.seeds.map(seed => ({ ...seed }));
    r.paintReferenceY = part.referenceY;
    r.exclusionMask = maps.exclusion;
    repairExclusions = maps.brushExclusion;
    exclusionRevision++;
    r.frozen = true;
    r.editedMask = !!group || part.edited;
    r.showRange = true;
    r.debug = null;
    const automatic = { weights: maps.automaticWeights || (part.edited ? new Uint8Array(S.W * S.H) : maps.weights),
      references: maps.automaticReferences, edgeSamples: maps.edgeSamples, faceIds: maps.faceIds };
    recolorPaint = r.editedMask || maps.references ? { weights: maps.weights, references: maps.references, automatic } : automatic;
    syncRecolorMaterialMask();
    selectionDiagnosticsInputs = [];
    updateRecolorRangeOverlay(bounds);
    renderPhotoParts(group ? '' : part.id);
    setRecolorStatus(group ? '已组合 ' + partIds.length + ' 个部位，一次应用到全部勾选范围' :
      '已调出' + part.name + '的选区，可以修正、预览或应用');
    markProjectDirty('调出未应用的试色范围');
    updateRecolorUI(); applyCursor(); requestRender();
    previewCorrectedRange();
  }

  function renamePhotoPart() {
    const part = S.photoParts.find(item => item.id === selectedPartId);
    if (!part) return;
    const input = $('#photoPartName');
    if (renamingPartId !== part.id) {
      renamingPartId = part.id; input.value = part.name;
      $('#renamePhotoPart').textContent = '确认改名'; updatePhotoPartControls();
      input.focus(); input.select(); return;
    }
    const name = input.value.trim();
    if (!name || S.photoParts.some(other => other !== part && other.name === name)) {
      toast('请输入未使用的部位名称'); input.focus(); return;
    }
    S.photoParts = S.photoParts.map(item => item === part ? { ...part, name } : item);
    renderPhotoParts(part.id);
    markProjectDirty('部位改名');
  }

  function deletePhotoPart() {
    const part = S.photoParts.find(item => item.id === selectedPartId);
    if (!part) return;
    S.photoParts = S.photoParts.filter(item => item !== part);
    renderPhotoParts('');
    markProjectDirty('删除部位选区');
    toast('已删除部位 · ' + part.name);
  }

  function drawingWeight(p) {
    if (S.selMask && !S.selMask[p] || S.focusMode && S.focusRegion && S.labels?.[p] !== S.focusRegion) return 0;
    const range = S.drawingRange;
    if (!range) return 1;
    const y = Math.floor(p / S.W), x = p - y * S.W;
    if (x < range.x0 || y < range.y0 || x > range.x1 || y > range.y1) return 0;
    return range.weights[(y - range.y0) * (range.x1 - range.x0 + 1) + x - range.x0] / 255;
  }

  function useArmorRange() {
    if (S.processing || S.recolor.maskPending || S.drag) return;
    const current = recolorWeightKey();
    const source = current && S.recolor.count
      ? { weights: current, bounds: coverageForPreview(current).bounds } : S.lastDrawingSource;
    if (!source?.bounds) return;
    const { x0, y0, x1, y1 } = source.bounds, width = x1 - x0 + 1;
    const size = width * (y1 - y0 + 1);
    if (!canAllocateProjectBytes(size)) { toast('绘画范围超过当前内存预算'); return; }
    const weights = new Uint8Array(size);
    for (let y = y0; y <= y1; y++) {
      const start = y * S.W + x0, offset = (y - y0) * width;
      if (ArrayBuffer.isView(source.weights)) weights.set(source.weights.subarray(start, start + width), offset);
      else for (let x = 0; x < width; x++) weights[offset + x] = source.weights.get(start + x);
    }
    S.drawingRange = { x0, y0, x1, y1, weights };
    S.lastDrawingSource = null;
    drawingOverlay = null;
    cancelRecolorPending(true);
    S.drawingRangeVisible = false;
    setTool('paintbrush');
    selectBrushPreset('airbrush');
    markProjectDirty('装甲绘画范围');
    toast('喷笔已限于所选装甲');
  }

  function drawArmorOverlay() {
    const range = S.drawingRange;
    if (!range || !S.drawingRangeVisible || S.tool === 'recolor') return;
    const focus = S.focusMode ? S.focusRegion : 0;
    if (!drawingOverlay || drawingOverlay.range !== range || drawingOverlay.roi !== S.selMask ||
        drawingOverlay.focus !== focus || focus && drawingOverlay.labels !== S.labels) {
      drawingOverlay = null;
      const width = range.x1 - range.x0 + 1, height = range.y1 - range.y0 + 1;
      const rows = Math.min(height, 32);
      if (!canAllocateProjectBytes(4 * width * (height + rows))) {
        S.drawingRangeVisible = false;
        updateProjectPaintControls();
        toast('内存不足以显示覆盖，绘画范围仍然生效');
        return;
      }
      const canvas = makeCanvas(width, height), ctx = canvas.getContext('2d');
      const band = ctx.createImageData(width, rows);
      for (let y = 0; y < height; y += rows) {
        const count = Math.min(rows, height - y);
        for (let j = 0; j < count; j++) for (let x = 0; x < width; x++) {
          const k = (j * width + x) * 4;
          band.data[k] = 45; band.data[k+1] = 171; band.data[k+2] = 255;
          band.data[k+3] = Math.round(84 * drawingWeight((range.y0 + y + j) * S.W + range.x0 + x));
        }
        ctx.putImageData(band, 0, y, 0, 0, width, count);
      }
      drawingOverlay = { canvas, range, roi: S.selMask, focus, labels: focus ? S.labels : null };
    }
    const c = drawingOverlay.canvas;
    vctx.drawImage(c, S.panX + range.x0 * S.zoom, S.panY + range.y0 * S.zoom, c.width * S.zoom, c.height * S.zoom);
  }

  function updateProjectPaintControls() {
    const range = !!S.drawingRange;
    $('#drawingRangeBar').hidden = !S.img || S.tool === 'recolor' || !range && !S.selMask && !(S.focusMode && S.focusRegion);
    const limits = [];
    if (range) limits.push('装甲');
    if (S.selMask) limits.push(S.selKind === 'lasso' ? '套索' : '矩形');
    if (S.focusMode && S.focusRegion) limits.push('专注零件');
    $('#drawingRangeLabel').textContent = '绘画范围 · ' + limits.join(' ∩ ');
    $('#showDrawingRange').parentElement.hidden = !range;
    $('#showDrawingRange').checked = S.drawingRangeVisible;
    $('#releaseDrawingRange').hidden = !range;
    $('#detailControls').hidden = !S.img;
    $('#detailVisible').checked = S.detailVisible;
    $('#detailOpacity').value = Math.round(S.detailOpacity * 100);
    $('#detailOpacityVal').textContent = $('#detailOpacity').value + '%';
    $('#pickerSourceControl').hidden = S.tool !== 'picker';
    $('#pickerSource').value = S.pickerSource;
    $('#addProjectSwatch').disabled = !S.img;
  }

  function detailLayerVisible() {
    return S.detailVisible && S.detailOpacity > 0;
  }

  function setDetailLayer(visible, opacity) {
    if ((!visible || opacity === 0) && S.drag?.type === 'paint') endPaintStroke();
    S.detailVisible = visible;
    S.detailOpacity = opacity;
    updateProjectPaintControls();
    updateBrushBar();
    if (S.tool === 'paintbrush' || S.tool === 'eraser') setBrushFeedback();
    markProjectDirty('手绘细节显示');
    requestRender();
  }

  function drawDetailLayer(ctx, x, y, w, h, preview = false, canvas = S.brushCanvas, local = activeVariantDetailCanvas?.canvas) {
    if (!detailLayerVisible()) return;
    ctx.save();
    ctx.globalAlpha *= S.detailOpacity;
    if (canvas && (!preview || typeof paintAssists === 'undefined' || !paintAssists.drawPreview(ctx, x, y, w, h)))
      ctx.drawImage(canvas, x, y, w, h);
    if (local) ctx.drawImage(local, x, y, w, h);
    ctx.restore();
  }

  function renderBrushMove(stroke) {
    const pad = 4 + 3 * S.zoom;
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const tile of stroke.pendingTiles) {
      left = Math.min(left, S.panX + tile.x0 * S.zoom - pad);
      top = Math.min(top, S.panY + tile.y0 * S.zoom - pad);
      right = Math.max(right, S.panX + (tile.x1 + 1) * S.zoom + pad);
      bottom = Math.max(bottom, S.panY + (tile.y1 + 1) * S.zoom + pad);
    }
    if (right < left) {
      drawBrushCursor();
      stroke.renderedTip = S.pointer;
      return;
    }
    // Snap the clip outwards in backing-store pixels to avoid antialiased seams at fractional DPR.
    const x0 = Math.floor(left * dpr), y0 = Math.floor(top * dpr);
    const x1 = Math.ceil(right * dpr), y1 = Math.ceil(bottom * dpr);
    vctx.save();
    vctx.setTransform(1, 0, 0, 1, 0, 0);
    vctx.beginPath();
    vctx.rect(x0, y0, x1 - x0, y1 - y0);
    vctx.clip();
    const interior = left > S.panX + 2 && top > S.panY + 2 &&
      right < S.panX + S.W * S.zoom - 2 && bottom < S.panY + S.H * S.zoom - 2;
    // The underpainting is already scaled at this DPR. Restore only changed screen pixels.
    const cached = interior && !compareActive() && !variantPress?.frame && stroke.underpainting;
    if (cached) vctx.drawImage(cached, 0, 0);
    render(interior, true, !!cached);
    vctx.restore();
  }

  function render(insideImage = false, partial = false, restored = false, repairBounds = null) {
    drawColorLoupe();
    updatePixelGrid();
    if (additionAnimation) positionAdditionOverlay();
    if (S.drag?.type === 'paint') {
      flushBrushTiles(S.drag);
      S.drag.renderedTip = S.pointer;
    }
    drawBrushCursor();
    if (!viewW || !viewH) return;
    vctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!S.img) { vctx.clearRect(0, 0, viewW, viewH); return; }
    if (!el.pickFeedback.hidden) positionPickFeedback();

    const x = S.panX;
    const y = S.panY;
    const w = S.W * S.zoom;
    const h = S.H * S.zoom;

    if (!restored) {
      // At high zoom the opaque paper covers the entire viewport, including
      // its antialiased border. Its outside shadow cannot contribute a pixel.
      const covered = x < -1 && y < -1 && x + w > viewW + 1 && y + h > viewH + 1;
      if (!covered) vctx.clearRect(0, 0, viewW, viewH);
      vctx.save();
      if (!covered && insideImage !== true) {
        vctx.shadowColor = 'rgba(0,0,0,.6)';
        vctx.shadowBlur = 26;
        vctx.shadowOffsetY = 7;
      }
      vctx.fillStyle = '#ffffff';
      vctx.fillRect(x, y, w, h);
      vctx.restore();
    }

    vctx.save();
    vctx.beginPath();
    vctx.rect(x, y, w, h);
    vctx.clip();
    vctx.imageSmoothingEnabled = S.zoom < 4;
    if (vctx.imageSmoothingQuality) vctx.imageSmoothingQuality = 'high';

    const peek = variantPress?.frame;
    if (S.compareHold || (!peek && S.compareLocked)) {
      if (S.srcCanvas) vctx.drawImage(S.srcCanvas, x, y, w, h);
      vctx.restore();
      return;
    }

    const display = peek || S;
    const is3d = display.renderMode === '3d';
    const base = peek ? peek.base : is3d && S.recolor.previewOn && S.recolor.previewCount
      ? S.recolorPreviewCanvas : S.recolorCanvas || S.guideCanvas;
    if (!restored) {
      if (base && (is3d || display.showGuide)) {
        vctx.globalAlpha = is3d ? 1 : .34;
        if (repairBounds && base === S.recolorCanvas && S.drag?.type === 'appliedRepair') {
          drawAppliedRepairBase(base, repairBounds);
        } else vctx.drawImage(base, x, y, w, h);
        vctx.globalAlpha = 1;
      }
      if (display.fillCanvas && (peek || S.hasFillPixels)) vctx.drawImage(display.fillCanvas, x, y, w, h);
      const stroke = S.drag;
      if (!partial && !peek && stroke?.type === 'paint' && !stroke.eraseFill) {
        const bytes = view.width * view.height * 4;
        stroke.remainingBytes += stroke.underpaintingBytes || 0;
        stroke.underpaintingBytes = 0;
        if (bytes <= stroke.remainingBytes) {
          let cache = stroke.underpainting;
          if (!cache || cache.width !== view.width || cache.height !== view.height) cache = makeCanvas(view.width, view.height);
          const ctx = cache.getContext('2d', { willReadFrequently: true });
          ctx.globalCompositeOperation = 'copy';
          ctx.drawImage(view, 0, 0);
          stroke.underpainting = cache;
          stroke.underpaintingBytes = bytes;
          stroke.remainingBytes -= bytes;
        } else stroke.underpainting = null;
      }
    }
    drawDetailLayer(vctx, x, y, w, h, !peek, display.brushCanvas, peek ? peek.variantBrushCanvas || null : activeVariantDetailCanvas?.canvas);
    if (display.showLines && display.lineCanvas) {
      vctx.globalAlpha = is3d ? .38 : 1;
      vctx.drawImage(display.lineCanvas, x, y, w, h);
      vctx.globalAlpha = 1;
    }
    if (S.penCanvas && S.penPaths.length) vctx.drawImage(S.penCanvas, x, y, w, h);
    if (peek) {
      vctx.restore();
      return;
    }
    drawArmorOverlay();
    drawPhotoBackground();
    drawRecolorRangeOverlay();
    if (nextPartHint && S.tool === 'recolor' && !appliedRepairMode && !S.recolor.maskPending && !recolorWeightKey()) {
      vctx.save();
      vctx.translate(x, y); vctx.scale(S.zoom, S.zoom);
      vctx.strokeStyle = 'rgba(42, 156, 161, .78)';
      vctx.lineWidth = 1.25 / S.zoom;
      vctx.stroke(nextPartHint.path);
      vctx.restore();
    }
    if (inspectedProtection) {
      const { mask, canvas } = inspectedProtection;
      vctx.drawImage(canvas, S.panX + mask.x0*S.zoom, S.panY + mask.y0*S.zoom, canvas.width*S.zoom, canvas.height*S.zoom);
    }
    drawRecolorStartMarker();
    drawPaintLightAnchor();
    if (S.focusMode && S.focusRegion && S.focusCanvas) {
      vctx.drawImage(S.focusCanvas, x, y, w, h);
    }
    vctx.restore();

    drawSelectionOverlay();
    drawStraightRepairPreview();
    if (S.tool === 'fill' && S.hoverLabel && !S.showRegions && S.labels && !S.manualOnly) {
      drawHoverBoundary();
    }
    if (S.tool === 'pen') drawPenPreview();
    if (S.tool === 'assist') paintAssists.drawGuide(vctx);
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

  // Pointer coordinates stay continuous for drawing. A work pixel owns the
  // half-open interval [i, i+1), including at fractional zoom and pan.
  const workPixel = Math.floor;
  function insideWorkImage(x, y) {
    return x >= 0 && x < S.W && y >= 0 && y < S.H;
  }

  const loupe = $('#pixelLoupe');
  const loupeCtx = loupe.getContext('2d');
  let lastLoupe = null;
  function drawColorLoupe() {
    if (S.tool !== 'recolor' || !S.recolor.picking || !S.srcData || !S.pointer.inside ||
        heldOverview || compareActive() || variantPress?.held) {
      loupe.hidden = true;
      lastLoupe = null;
      return;
    }
    const px = workPixel(S.pointer.x), py = workPixel(S.pointer.y);
    const radius = 5, cell = 10, pad = 6, width = (2 * radius + 1) * cell + 2 * pad, height = width + 21;
    const cx = S.panX + S.pointer.x * S.zoom, cy = S.panY + S.pointer.y * S.zoom;
    const left = clamp(cx + width + 30 > viewW ? cx - width - 22 : cx + 22, 0, Math.max(0,viewW-width));
    const top = clamp(cy - height - 22 < 8 ? cy + 22 : cy - height - 22, 0, Math.max(0,viewH-height));
    loupe.style.transform = 'translate(' + left + 'px,' + top + 'px)';
    loupe.hidden = false;
    const data = S.srcData.data;
    if (lastLoupe?.data === data && lastLoupe.x === px && lastLoupe.y === py && lastLoupe.dpr === dpr) return;
    lastLoupe = {data,x:px,y:py,dpr};
    if (loupe.width !== Math.round(width*dpr) || loupe.height !== Math.round(height*dpr)) {
      loupe.width = Math.round(width*dpr);
      loupe.height = Math.round(height*dpr);
      loupe.style.width = width + 'px';
      loupe.style.height = height + 'px';
    }
    const ctx = loupeCtx;
    ctx.setTransform(loupe.width/width,0,0,loupe.height/height,0,0);
    ctx.clearRect(0,0,width,height);
    ctx.fillStyle = '#181d24';
    ctx.beginPath();
    ctx.roundRect(0,0,width,height,6);
    ctx.fill();
    for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
      const x = px+dx, y = py+dy;
      if (!insideWorkImage(x,y)) continue;
      const k = 4*(y*S.W+x), lx = pad+(dx+radius)*cell, ly = pad+(dy+radius)*cell;
      if (data[k+3] < 255) {
        ctx.fillStyle = (x+y)%2 ? '#555a60' : '#383d43';
        ctx.fillRect(lx,ly,cell,cell);
      }
      ctx.fillStyle = 'rgba('+data[k]+','+data[k+1]+','+data[k+2]+','+(data[k+3]/255)+')';
      ctx.fillRect(lx,ly,cell,cell);
    }
    const mid = pad+radius*cell;
    ctx.strokeStyle = '#ff8a3d';
    ctx.lineWidth = 2;
    ctx.strokeRect(mid+1,mid+1,cell-2,cell-2);
    const k = 4*(py*S.W+px);
    const color = rgbToHex(recolorPack(data[k], data[k+1], data[k+2])).toUpperCase();
    const label = '原图单格 ' + (data[k+3] === 0 ? '透明' : color);
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.fillStyle = '#f2f5fa';
    ctx.fillText(label,pad,height-8);
    loupe.setAttribute('aria-label',label);
  }

  function drawBrushCursor() {
    const repair = S.tool === 'recolor' && (S.recolor.repairing || appliedRepairMode);
    const correcting = S.tool === 'recolor' && S.recolor.backgroundMode;
    drawBrushStrokeSample();
    if (heldOverview || !brushCursorTool() || !S.pointer.inside || !S.img || S.recolor.picking || lightAnchorPickWeights || compareActive() || variantPress?.frame) {
      cursorLayer.hidden = true;
      return;
    }
    const diameter = correcting ? 2 * backgroundRadius(correcting) : repair ? S.recolor.repairDiameter : S.brushSize;
    const r = diameter * S.zoom / 2;
    const tip = repair && diameter === 1 ? recolorBrushPoint(S.pointer) : S.pointer;
    const x = S.panX + tip.x * S.zoom, y = S.panY + tip.y * S.zoom;
    const snap = repair && S.drag?.type === 'recolorRepair' ? S.drag.edgeMark : null;
    const reach = snap ? Math.max(r, Math.hypot(snap.x-tip.x, snap.y-tip.y)*S.zoom) : r;
    const pad = Math.ceil((reach + (snap ? 8 : 3)) * dpr), side = 2 * pad + 2;
    // Keep the cursor bitmap bounded by the viewport even at maximum zoom.
    const width = Math.min(view.width, side), height = Math.min(view.height, side);
    const left = side >= view.width ? 0 : Math.floor(x * dpr) - pad;
    const top = side >= view.height ? 0 : Math.floor(y * dpr) - pad;
    const cx = x - left / dpr, cy = y - top / dpr;
    const erase = repair && (S.drag?.type === 'recolorRepair' || S.drag?.type === 'appliedRepair' ? S.drag.erase : S.recolor.repairErase);
    const color = S.tool === 'eraser' || S.transparent ? '#ffffff' : S.color;
    cursorLayer.hidden = false;
    cursorLayer.style.transform = `translate(${left / dpr}px,${top / dpr}px)`;
    if (lastCursor && cursorLayer.width === width && cursorLayer.height === height &&
        lastCursor.r === r && Math.abs(lastCursor.cx - cx) < .00001 && Math.abs(lastCursor.cy - cy) < .00001 &&
        lastCursor.tool === S.tool && lastCursor.color === color && lastCursor.repair === repair && lastCursor.erase === erase && lastCursor.snap === snap) return;
    lastCursor = { cx, cy, r, tool: S.tool, color, repair, erase, snap };
    if (cursorLayer.width !== width || cursorLayer.height !== height) {
      cursorLayer.width = width;
      cursorLayer.height = height;
    }
    cursorLayer.style.width = width / dpr + 'px';
    cursorLayer.style.height = height / dpr + 'px';
    cursorCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cursorCtx.clearRect(0, 0, width / dpr, height / dpr);
    cursorCtx.save();
    if (S.tool === 'eraser') {
      cursorCtx.globalAlpha = 0.28;
      cursorCtx.fillStyle = color;
      cursorCtx.beginPath();
      cursorCtx.arc(cx, cy, r, 0, Math.PI * 2);
      cursorCtx.fill();
      cursorCtx.globalAlpha = 1;
      cursorCtx.beginPath();
      cursorCtx.moveTo(cx - r * 0.55, cy + r * 0.55);
      cursorCtx.lineTo(cx + r * 0.55, cy - r * 0.55);
      cursorCtx.lineWidth = 1.4;
      cursorCtx.strokeStyle = 'rgba(20,24,33,.8)';
      cursorCtx.stroke();
    }
    cursorCtx.beginPath();
    cursorCtx.arc(cx, cy, r, 0, Math.PI * 2);
    cursorCtx.lineWidth = 3;
    cursorCtx.strokeStyle = 'rgba(0,0,0,.55)';
    cursorCtx.stroke();
    cursorCtx.lineWidth = 1;
    cursorCtx.strokeStyle = 'rgba(255,255,255,.95)';
    cursorCtx.stroke();
    if (repair && r >= 5) {
      const half = Math.min(4, r * .45);
      cursorCtx.beginPath();
      cursorCtx.moveTo(cx - half, cy); cursorCtx.lineTo(cx + half, cy);
      if (!erase) { cursorCtx.moveTo(cx, cy - half); cursorCtx.lineTo(cx, cy + half); }
      cursorCtx.strokeStyle = 'rgba(0,0,0,.8)'; cursorCtx.lineWidth = 3; cursorCtx.stroke();
      cursorCtx.strokeStyle = 'white'; cursorCtx.lineWidth = 1; cursorCtx.stroke();
    }
    if (snap) {
      const sx = cx + (snap.x-tip.x)*S.zoom, sy = cy + (snap.y-tip.y)*S.zoom;
      const dx = -snap.ny * 5, dy = snap.nx * 5;
      cursorCtx.beginPath();
      cursorCtx.moveTo(sx-dx, sy-dy); cursorCtx.lineTo(sx+dx, sy+dy);
      cursorCtx.lineCap = 'round';
      cursorCtx.strokeStyle = 'rgba(0,0,0,.7)'; cursorCtx.lineWidth = 4; cursorCtx.stroke();
      cursorCtx.strokeStyle = '#65f5ea'; cursorCtx.lineWidth = 2; cursorCtx.stroke();
    }
    cursorCtx.restore();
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

  function setSelectionState(state, mask) {
    S.selMask = mask;
    S.selPoints = state.points;
    S.selKind = state.kind;
    drawingOverlay = null;
    updateProjectPaintControls();
    S.recolor.restrict = state.restrict;
    updatePhotoPartControls();
  }

  function changeSelection(state, mask) {
    const previousMask = S.selMask;
    const before = { points: S.selPoints, kind: S.selKind, restrict: S.recolor.restrict };
    setSelectionState(state, mask);
    if (S.recolor.scope === 'global') updateRecolorUI();
    else if (mask || S.recolor.scope === 'region') onRecolorRegionChanged();
    else if (before.restrict || S.tool === 'recolor') resetRecolorRegionPreview();
    pushHistory({ type: 'selection', old: previousMask, new: mask, value: { before: before, after: state } });
    requestRender();
  }

  function clearSelection(quiet) {
    const local = S.recolor.scope === 'local';
    if (!S.selMask && !S.selPoints.length && !(local && S.recolor.restrict)) return;
    changeSelection({ points: [], kind: '', restrict: !local && S.recolor.restrict }, null);
    if (!quiet) toast('已清除选区');
  }

  function applyRectSelection(x0, y0, x1, y1, recolorRegion) {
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
    const points = [
      { x: x0, y: y0 }, { x: x1 + 1, y: y0 },
      { x: x1 + 1, y: y1 + 1 }, { x: x0, y: y1 + 1 }
    ];
    changeSelection({ points: points, kind: 'rect', restrict: S.recolor.restrict || (S.recolor.scope === 'local' && !!recolorRegion) }, mask);
    if (!recolorRegion) toast('选区已建立：填色 / 涂色笔只作用在选区内');
  }

  function applyLassoSelection(points, recolorRegion) {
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
    changeSelection({ points: points, kind: 'lasso', restrict: S.recolor.restrict || (S.recolor.scope === 'local' && !!recolorRegion) }, mask);
    if (!recolorRegion) toast('选区已建立：填色 / 涂色笔只作用在选区内');
  }

  function finishRecolorRegion() {
    S.recolor.mode = 'pick';
    if (!S.selMask) {
      if (S.recolor.scope === 'local') S.recolor.restrict = false;
      setRecolorStatus('区域为空：请重新拖动框选', 'warn');
      updateRecolorUI();
      applyCursor();
      return;
    }
    setRecolorStatus(S.recolor.scope === 'global'
      ? '区域已建立，切换到「框内同色」后按此区域选色'
      : S.recolor.target != null
      ? '区域已建立：正在重新计算颜色范围…'
      : '区域已建立：点击画面上的颜色生成选区');
    updateRecolorUI();
    applyCursor();
    toast(S.recolor.scope === 'global'
      ? '区域已建立，切换到「框内同色」后按此区域选色'
      : '区域已建立：颜色范围只在区域内生效');
  }

  function updateSelBar() {
    updateProjectPaintControls();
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
    cancelRecolorPending(true);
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
          const { project, recolorImage, fromDraft } = S.pendingProjectRestore;
          S.pendingProjectRestore = null;
          restoreProjectSnapshot(project, gen, recolorImage);
          S.restoreInProgress = false;
          S.projectDirty = !!(desktop && fromDraft);
          updateProjectUI();
        }
      } catch (ex) {
        console.error(ex);
        err = ex;
        if (S.restoreInProgress) desktop?.setProjectTarget(null);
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

  function applyPenPathsToMask(mask = S.mask) {
    if (!S.penPaths || !S.penPaths.length) return;
    for (let i = 0; i < S.penPaths.length; i++) {
      const path = S.penPaths[i];
      const r = penMaskRadius(path.width);
      const dense = densifyPath(path.samples, Math.max(0.6, Math.min(1.5, path.width * 0.4)));
      for (let k = 0; k < dense.length; k++) {
        stampPenDisc(dense[k].x, dense[k].y, r, null, null, mask);
      }
    }
  }

  function minRegionArea(width, height, mode) {
    return mode === '3d' ? Math.max(10, Math.round(width * height * .000025))
      : Math.max(6, Math.round(width * height * .000008));
  }

  async function doPipeline(opts, gen) {
    const W = S.W, H = S.H;
    const blankPhoto = opts.freshPhoto && S.manualOnly && S.protectBg && !S.mask && !S.penPaths.length;
    if (blankPhoto) {
      S.mask = new Uint8Array(W * H);
    } else if (S.manualOnly) {
      if (opts.detect !== false || !S.rgb) {
        S.rgb = Vision.blurRGB(S.srcData.data, W, H, S.params.smooth);
        S.grayBlur = Vision.luma(S.rgb);
      }
      if (opts.detect !== false || !S.mask) {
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

    const minArea = minRegionArea(W, H, S.renderMode);

    // With no user lines the manual flood (RGB tolerance 999) reaches every
    // pixel. Its label table has only the background and no region indices.
    const result = blankPhoto ? {
      bgMask: new Uint8Array(W * H).fill(1),
      seg: { labels: new Uint32Array(W * H), pixels: new Uint32Array(W * H), starts: Uint32Array.of(0), regionCount: 0 }
    } : await segmentAsync({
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

    if (!blankPhoto) {
      S.lineCtx.putImageData(Vision.buildLineImage(S.mask, S.gray, W, H), 0, 0);
      drawStoredPensToLineCtx();
      paintFills();
      rebuildBrushCanvas();
    }
    updateStats();
    updateRecolorDiagnostics();
    render();
    estimateRuntimeBytes();
  }

  function computeRegionMean({ regionCount, grayBlur: g, labels } = S) {
    const mean = new Float32Array(regionCount + 1);
    if (!regionCount || !g) return mean;
    const sums = new Float64Array(regionCount + 1);
    const counts = new Uint32Array(regionCount + 1);
    for (let p = 0; p < g.length; p++) {
      const id = labels[p];
      if (id) {
        sums[id] += g[p];
        counts[id]++;
      }
    }
    for (let id = 1; id <= regionCount; id++) {
      mean[id] = counts[id] ? sums[id] / counts[id] : 128;
    }
    return mean;
  }

  function paintFills() {
    if (!S.img || !S.labels) return;
    S.hasFillPixels = paintFillSurface(S.fillImage, S.colors, S);
    S.fillCtx.putImageData(S.fillImage, 0, 0);
  }

  function paintFillSurface(image, colors, display) {
    const is3d = display.renderMode === '3d';
    return Vision.paintFills(
      image, display.labels, colors, display.mask,
      S.W, S.H, display.manualOnly ? 0 : (is3d ? 1 : display.expand), display.showRegions, display.regionCount,
      {
        shaded: is3d,
        gray: S.gray,
        regionMean: display.regionMean,
        strength: display.shading,
        lightEdge: is3d,
        previewAlpha: is3d ? 130 : 255
      }
    );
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
  function recommendWorkflow(rgba, gray) {
    if (Vision.colorfulness(rgba) > 6) return 'render3d';
    const midtones = new Uint32Array(6);
    const stride = Math.max(1, Math.floor(gray.length / 24000));
    let opaque = 0, shaded = 0;
    for (let p = 0; p < gray.length; p += stride) {
      if (rgba[p * 4 + 3] < 16) continue;
      opaque++;
      const band = (gray[p] >> 5) - 1;
      if (band >= 0 && band < midtones.length) {
        midtones[band]++;
        shaded++;
      }
    }
    // Gray photos have substantial tones between black ink and a light page.
    return opaque && shaded >= opaque * .35 && midtones.filter(count => count >= opaque * .02).length >= 4
      ? 'render3d' : 'lineart';
  }

  function loadFile(file, workflow) {
    if (!file) return;
    const typeOk = /^image\//.test(file.type || '');
    const extOk = /\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(file.name || '');
    if (!typeOk && !extOk) {
      toast('请选择图片文件');
      return;
    }
    S.projectOpenGen++;
    invalidateRecolorWork(true);
    const generation = ++loadGen;
    const url = URL.createObjectURL(file);
    const im = new Image();
    im.onload = function () {
      URL.revokeObjectURL(url);
      if (generation !== loadGen) return;
      ingest(im, file.name || '图片', null, workflow, { originalFile: file });
    };
    im.onerror = function () {
      URL.revokeObjectURL(url);
      if (generation === loadGen) toast('图片读取失败');
    };
    im.src = url;
  }

  function ingest(source, name, project, workflowOverride, restore = {}) {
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

    paintAssists.reset(project && !project.settings?.paintAssists);
    variantDetails = new Map();
    variantDetailTarget = '';
    activeVariantDetailCanvas = null;
    endOverview();
    documentBrushes = {};
    paintSizeBeforeToolEdit = null;
    loadBrushPreset(project ? project.settings?.brushPreset : S.brushPreset);
    if (['eraser', 'brush'].includes(project?.settings?.drawingTool)) paintSizeBeforeToolEdit = S.brushSize;
    if (project) Object.assign(S, { brushEraseTarget: 'detail', eraserStrength: 1 });
    cancelPendingPipeline('替换图片');
    S.drawingRange = S.lastDrawingSource = drawingOverlay = null;
    S.photoParts = [];
    S.referenceSheets = [];
    S.photoProtections = [];
    rebuildPhotoProtection();
    photoPartDraft = null;
    renderPhotoParts();
    S.drawingRangeVisible = false;
    S.detailVisible = true;
    S.detailOpacity = 1;
    S.projectSwatches = [];
    S.pickerSource = 'composite';
    renderProjectSwatches();
    S.processing = false;
    S.pending = null;
    S.pendingFill = null;
    S.pendingProjectRestore = project ? { project, recolorImage: restore.recolorImage, fromDraft: restore.fromDraft } : null;
    S.restoreInProgress = !!project;
    showBusy(false);
    hideRecoveryNotice();

    S.origW = sw;
    S.origH = sh;
    S.W = W;
    S.H = H;
    S.name = name;
    hdPhotoOperation?.abort();
    const originalWidth = project ? project.source.originalWidth : sw;
    const originalHeight = project ? project.source.originalHeight : sh;
    hdOriginal = Number.isSafeInteger(originalWidth) && Number.isSafeInteger(originalHeight) &&
      originalWidth >= W && originalHeight >= H && (originalWidth > W || originalHeight > H)
      ? { width: originalWidth, height: originalHeight, file: restore.originalFile || null } : null;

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

    // 已选入口优先，工程的保存设置在下方恢复。
    S.workflow = workflowOverride || recommendWorkflow(S.srcData.data, S.gray);
    const photo = S.workflow !== 'lineart';
    S.renderMode = photo ? '3d' : 'flat';
    S.params = Object.assign({}, photo ? PRESET_3D : PRESET_LINEART);
    S.showLines = !photo;
    S.showGuide = true;
    S.shading = 0.75;
    S.protectBg = photo;
    S.manualOnly = photo;
    S.focusMode = false;
    S.focusRegion = 0;
    S.selMask = null;
    S.selPoints = [];
    S.selKind = '';
    if (project) applyProjectSettings(project.settings);
    setPresetChips(S.workflow === 'lineart' ? 'lineart' : 'photo');
    syncParamsUI();

    S.colors = new Uint32Array(W * H);

    S.fillCanvas = makeCanvas(W, H);
    S.hasFillPixels = false;
    S.fillCtx = S.fillCanvas.getContext('2d', { willReadFrequently: true });
    S.fillImage = S.fillCtx.createImageData(W, H);

    S.brushCanvas = makeCanvas(W, H);
    S.brushCtx = S.brushCanvas.getContext('2d', { willReadFrequently: true });
    S.brushImage = S.brushCtx.createImageData(W, H);
    S.brushBase = new Uint32Array(W * H);
    S.brushAlpha = new Uint8Array(W * H);

    S.focusCanvas = S.focusCtx = S.focusImage = null;

    S.lineCanvas = makeCanvas(W, H);
    S.lineCtx = S.lineCanvas.getContext('2d', { willReadFrequently: true });

    S.penCanvas = makeCanvas(W, H);
    rasterizedPenCount = 0;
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
    S.tintAtHistoryStart = null;
    S.recolor.tintGroup = 0;
    S.redo = [];
    S.historyBytes = 0;
    S.variants = [];
    S.currentVariantId = '';
    S.hoverLabel = 0;
    S.boundaryCache.clear();
    S.userZoomed = false;
    S.drag = null;
    S.fillGroup = null;
    S.img = true;
    el.toolPanel.scrollTop = 0;
    S.compareLocked = false;
    S.compareHold = false;
    updateCompareUI();
    updatePenBar();
    updateBrushBar();
    updateSelBar();
    updateRecolorUI();
    setTool(S.workflow === 'recolor' ? 'recolor' : S.manualOnly ? 'pen' : 'fill');
    if (S.tool === 'pen') {
      toast('手动分区：用「画线」围出区域后再填色');
    }

    el.empty.classList.add('hidden');
    el.railBrush.hidden = false;
    el.exportBtn.disabled = false;
    el.clearBtn.disabled = false;
    el.rerunBtn.disabled = false;
    S.projectName = project ? (project.name || name) : name;
    S.projectId = project ? project.id : ProjectPersistence.create({}).id;
    S.projectDirty = !project || !!(desktop && restore.fromDraft);
    desktop?.setProjectTarget(restore.target);
    webProjectFilename = restore.filename || '';
    S.autosaveSavedRevision = -1;
    S.autosaveRevision++;
    document.title = name + ' — 涂装工坊';
    updateHistoryUI();
    updateStats();
    estimateRuntimeBytes();

    fitView();
    runPipeline({ detect: true, freshPhoto: !project && photo, message: '正在识别线条…' });
    if (photo) warmPhotoBackground();
    el.exportBtn.title = '导出 PNG 图片（' + W + ' × ' + H + '）｜可直接查看、分享或用于剪辑';
    if (scale < 1) toast('图片已缩小至 ' + W + ' × ' + H + '，导出使用此尺寸');
    updateProjectUI();
    if (desktop && !project) scheduleAutosave();
    return true;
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

  function pickColor(ix, iy, keepOpacity = false) {
    if (!S.img || !insideWorkImage(ix, iy)) return;
    const x = workPixel(ix), y = workPixel(iy);
    const p = y * S.W + x;
    let rgba;
    if (S.pickerSource === 'source') rgba = S.srcData.data.subarray(p * 4, p * 4 + 4);
    else {
      const ctx = makeCanvas(1, 1).getContext('2d', { willReadFrequently: true });
      ctx.translate(-x, -y);
      drawPaintComposition(ctx, currentSchemeHasPreview() ? S.recolorPreviewCanvas : undefined);
      rgba = ctx.getImageData(0, 0, 1, 1).data;
    }
    if (!rgba[3]) {
      toast('这里是透明像素，已保留当前颜色和不透明度');
      return;
    }
    const hex = rgbToHex((rgba[0] << 16) | (rgba[1] << 8) | rgba[2]);
    if (!keepOpacity) S.colorAlpha = rgba[3] / 255;
    setColor(hex);
    updateColorAlphaUI();
    rememberColor(hex);
    toast('已取色 ' + hex.toUpperCase());
  }

  /* ===================== 颜色 UI ===================== */
  function renderProjectSwatches() {
    const list = $('#projectSwatches');
    list.replaceChildren();
    for (const [i, swatch] of S.projectSwatches.entries()) {
      const row = document.createElement('div');
      row.className = 'project-swatch-row';
      function button(label, title, action) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'mini-btn'; b.title = title;
        b.setAttribute('aria-label', title); b.textContent = label;
        b.addEventListener('click', action); row.appendChild(b);
        return b;
      }
      const sample = button('', '使用 ' + swatch.name + ' ' + swatch.hex, () => setColor(swatch.hex, swatch.paintCode));
      sample.classList.add('swatch-pick');
      const chip = document.createElement('i'), name = document.createElement('span');
      chip.style.backgroundColor = swatch.hex;
      name.textContent = swatch.name; sample.append(chip, name);
      for (const delta of [-1, 1]) {
        const dest = i + delta, up = delta < 0;
        const move = button(up ? '↑' : '↓', (up ? '上移 ' : '下移 ') + swatch.name, () => {
          S.projectSwatches.splice(i, 1);
          S.projectSwatches.splice(dest, 0, swatch);
          renderProjectSwatches(); markProjectDirty('排列工程色板');
          list.children[dest].querySelector('button').focus();
        });
        move.disabled = dest < 0 || dest >= S.projectSwatches.length;
      }
      button('×', '移除 ' + swatch.name, () => {
        S.projectSwatches.splice(i, 1); renderProjectSwatches(); markProjectDirty('移除工程色');
      });
      list.appendChild(row);
    }
  }

  function addProjectSwatch() {
    if (!S.img) return;
    const input = $('#projectSwatchName'), name = input.value.trim();
    if (!name) { input.focus(); toast('请为当前颜色命名'); return; }
    S.projectSwatches.push({ name, hex: S.color, ...(S.paintLibraryCode ? { paintCode: S.paintLibraryCode } : {}) });
    input.value = '';
    renderProjectSwatches(); markProjectDirty('存入工程色');
  }
  function paintChoice(paint, detail) {
    const button = document.createElement('button');
    const chip = document.createElement('span');
    const name = document.createElement('span');
    button.type = 'button';
    button.className = 'paint-library-choice';
    button.dataset.paintCode = paint.code;
    button.title = PaintLibrary.label(paint);
    chip.className = 'paint-library-chip';
    chip.style.backgroundColor = paint.hex;
    name.textContent = detail === undefined ? paint.code : paint.code + ' ' + paint.name;
    button.append(chip, name);
    if (detail === undefined) button.setAttribute('aria-label', button.title);
    else {
      const end = document.createElement('span');
      end.className = 'paint-library-detail';
      end.textContent = detail;
      button.append(end);
    }
    button.addEventListener('click', () => setColor(paint.hex, paint.code));
    return button;
  }

  const recentPaintKey = 'gundam-paint-lab.recent-library-paints';
  let recentPaintCodes = [];
  try {
    const saved = JSON.parse(localStorage.getItem(recentPaintKey));
    if (Array.isArray(saved)) recentPaintCodes = [...new Set(saved.map(code => PaintLibrary.get(code)?.code).filter(Boolean))].slice(0, 5);
  } catch { /* Preferences can be unavailable in local-file mode. */ }

  function renderRecentPaints() {
    const list = $('#paintLibraryRecents');
    if (!recentPaintCodes.length) {
      const empty = document.createElement('span');
      empty.className = 'recents-empty';
      empty.textContent = '从漆库选过的漆会出现在这里';
      list.replaceChildren(empty);
      return;
    }
    const focused = list.contains(document.activeElement) && document.activeElement.dataset.paintCode;
    const buttons = recentPaintCodes.map(code => paintChoice(PaintLibrary.get(code)));
    list.replaceChildren(...buttons);
    if (focused) buttons.find(button => button.dataset.paintCode === focused)?.focus({ preventScroll: true });
  }

  function rememberLibraryPaint(code) {
    if (!code || code === recentPaintCodes[0]) return;
    recentPaintCodes = [code, ...recentPaintCodes.filter(other => other !== code)].slice(0, 5);
    try { localStorage.setItem(recentPaintKey, JSON.stringify(recentPaintCodes)); } catch { /* Keep the session list. */ }
    renderRecentPaints();
  }

  function renderPaintLibrary() {
    const library = PaintLibrary.entries;
    const hits = PaintMatch.search(library, $('#paintLibraryQuery').value,
      $('#paintLibraryLine').value, $('#paintLibraryFinish').value);
    $('#paintLibraryList').replaceChildren(...hits.map(paint => paintChoice(paint,
      paint.gloss ? paint.finish + ' · ' + paint.gloss : paint.finish)));
    $('#paintLibraryStatus').textContent = !library.length ? '暂无已核对的郡士色卡数据。' :
      hits.length ? '找到 ' + hits.length + ' 瓶漆' : '没有符合条件的漆色。';
  }

  function renderPaintLibraryTarget() {
    const selected = $('#paintLibrarySelected');
    const paint = !S.transparent && PaintLibrary.forColor(S.paintLibraryCode, S.color);
    selected.hidden = !paint;
    selected.textContent = paint ? PaintLibrary.label(paint) : '';
    const nearest = $('#paintLibraryNearest');
    nearest.hidden = S.transparent || !PaintLibrary.entries.length;
    if (!nearest.hidden) $('#paintLibraryMatches').replaceChildren(
      ...PaintMatch.nearest(PaintLibrary.entries, S.color)
        .map(({ paint, delta }) => paintChoice(paint, 'ΔE ' + delta.toFixed(1))));
  }

  // Descriptive metadata only: the mask, transferred pixels and undo behavior
  // are independent of the chosen library paint.
  function describePartPaint(color) {
    const partIds = photoPartDraft?.group ? photoPartDraft.partIds : [photoPartDraft?.id].filter(Boolean);
    if (!partIds?.length) return null;
    const paint = !paintComparison && PaintLibrary.forColor(S.paintLibraryCode, color);
    return { partIds: Array.from(partIds), code: paint?.code || '', hex: color };
  }

  function setColor(hex, paintCode = '') {
    if (paintComparison) closePaintComparison(false);
    hex = normalizeHex(hex);
    S.color = hex;
    S.paintLibraryCode = PaintLibrary.forColor(paintCode, hex)?.code || '';
    rememberLibraryPaint(S.paintLibraryCode);
    S.transparent = false;
    paintAssists.useColor(hex);
    el.colorInput.value = hex;
    el.hexInput.value = hex.slice(1).toUpperCase();
    el.hexInput.placeholder = 'RRGGBB';
    el.currentSwatch.classList.remove('transparent');
    el.transparentBtn.classList.remove('active');
    updateColorSwatch();
    markActiveSwatches();
    updateFilterPaintHint();
    if (liveRecolorReady()) scheduleRecolorPreview(16);
    else updateRecolorUI();
    renderPaintLibraryTarget();
    markProjectDirty('选择颜色');
  }

  function setTransparent() {
    if (paintComparison) closePaintComparison(false);
    S.transparent = true;
    S.paintLibraryCode = '';
    paintAssists.useColor(S.color);
    updateColorSwatch();
    el.hexInput.value = '';
    el.hexInput.placeholder = '透明';
    el.transparentBtn.classList.add('active');
    markActiveSwatches();
    if (recolorWeightKey()) {
      clearRecolorPreviewLayers();
      setRecolorStatus('替换色为透明：请选择颜色后再预览或应用', 'warn');
      updateRecolorUI();
      requestRender();
    } else {
      updateRecolorUI();
    }
    renderPaintLibraryTarget();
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
  const RECOLOR_DEFAULT_TOLERANCE = 40, RECOLOR_MAX_TOLERANCE = 500;
  const thresholdControls = [['hueTolerance', 'recolorHue'], ['satTolerance', 'recolorSat'], ['lightTolerance', 'recolorLight']]
    .map(([key, id]) => ({ key, input: document.getElementById(id), output: $('output[for="' + id + '"]') }));

  function readRecolorThresholds(source) {
    return Object.fromEntries(thresholdControls.map(({ key }) =>
      [key, Number.isFinite(source[key]) ? clamp(source[key], 0, RECOLOR_MAX_TOLERANCE) : S.recolor.tolerance]));
  }

  function recolorToleranceKey() {
    const t = S.recolor.thresholds;
    if (!t) return S.recolor.tolerance;
    if (t.hueTolerance === t.satTolerance && t.hueTolerance === t.lightTolerance) return t.hueTolerance;
    return [t.hueTolerance, t.satTolerance, t.lightTolerance].join(',');
  }
  const RECOLOR_SCOPE_LABELS = { local: '单块装甲', region: '框内同色', global: '全图同色' };
  function normalizeRecolorScope(scope) {
    return scope === 'region' || scope === 'global' ? scope : 'local';
  }

  function recolorScopeLabel() {
    if (S.recolor.scope === 'local' && S.recolor.seeds.some(seed => seed.wholePart)) return '整块装甲扩选';
    return RECOLOR_SCOPE_LABELS[normalizeRecolorScope(S.recolor.scope)];
  }

  function recolorRestricted() {
    if (photoPartDraft?.restored) return !!photoPartDraft.region;
    return S.recolor.scope === 'region' || S.recolor.scope === 'local' && S.recolor.restrict;
  }

  function recolorSearchRegion() {
    if (photoPartDraft?.restored) return photoPartDraft.region;
    return S.recolor.scope === 'global' ? null : S.selMask;
  }
  const recolorContextKeys = ['labels', 'backgroundMask', 'regionMask', 'materialWeights', 'exclusionMask'];
  const recolorArrayIds = new WeakMap();
  let recolorArraySerial = 0, exclusionRevision = 0;
  let recolorWorker = null, workerContext = null, workerUnavailable = false;
  let activeRange = null, pendingRange = null;
  let recolorRequest = 0, recolorImageVersion = 0, recolorPreviewRequest = 0;
  let recolorPaint = null;
  let correctionIntent = '', removalProposal = null;
  let lastAddition = null, additionEmpty = false, additionAnimation = null, pendingAutoSelection = null;
  const additionOverlay = $('#recolorAdditionOverlay');
  const retainedSelectionEdges = new WeakMap(), comparingAdditions = new Set();
  const repairUndo = [], repairRedo = [], autoUndo = [], autoRedo = [];
  const repairPicks = [];
  let repairHistoryBytes = 0;
  let repairMaterial = null, repairExclusions = null;
  let autoCorrectionBytes = 0;
  const lazyRecolorFields = new WeakMap();
  const preparedRangeOverlays = new WeakMap();

  function peekRecolorField(target, key) {
    return target ? lazyRecolorFields.get(target)?.[key] || target[key] : null;
  }

  function recolorWeightKey() { return peekRecolorField(S.recolor, 'weights'); }

  function adoptRecolorField(target, key, value) {
    if (!value?.dense) { target[key] = value; return; }
    let fields = lazyRecolorFields.get(target);
    if (!fields) { fields = {}; lazyRecolorFields.set(target, fields); }
    fields[key] = value;
    Object.defineProperty(target, key, {
      enumerable: true, configurable: true,
      get() {
        const dense = value.dense();
        // Public editing/inspection keeps its typed-array API and shares the
        // original tile index when the caller subsequently previews the mask.
        if (key === 'weights' && previewCoverage.has(value)) previewCoverage.set(dense, previewCoverage.get(value));
        return dense;
      },
      set(updated) {
        delete fields[key];
        Object.defineProperty(target, key, { value: updated, configurable: true, writable: true, enumerable: true });
      }
    });
  }

  function recolorArrayId(view) {
    if (!view) return 0;
    if (!recolorArrayIds.has(view)) recolorArrayIds.set(view, ++recolorArraySerial);
    return recolorArrayIds.get(view);
  }

  function discardRangeWorker() {
    if (recolorWorker) recolorWorker.terminate();
    recolorWorker = workerContext = null;
    workerPhotoSourceId = 0;
    photoBackgroundCache?.reply?.reject(new Error('背景分析线程已关闭'));
    S.recolor.timings.workerContextBytes = 0;
  }

  function noteRangeWorkerFailure(error) {
    S.recolor.timings.workerFallbackReason = error.message;
    if (location.protocol !== 'file:' || workerUnavailable) return;
    workerUnavailable = true;
    $('#fileWorkerNotice').hidden = false;
  }

  function rangeWorkerEnabled() {
    if (workerUnavailable) return false;
    if (typeof window.Worker === 'function') return true;
    if (location.protocol === 'file:') noteRangeWorkerFailure(new Error('Worker unavailable'));
    return false;
  }

  function failRangeWorker(worker, error) {
    if (worker !== recolorWorker) return;
    noteRangeWorkerFailure(error);
    discardRangeWorker();
    activeRange?.reply?.reject(error);
  }

  function cancelRangeWorker(job) {
    const worker = recolorWorker;
    if (!job.reply || !worker) return;
    try { worker.postMessage({ type: 'cancel', id: job.id, version: job.version }); }
    catch (error) { failRangeWorker(worker, error); }
  }

  // The original pixels outlive preview, paint, undo and scope changes.
  // Keep one analysis per source. The Worker keeps its copy for subsequent ranges.
  function warmPhotoBackground() {
    const pixels = S.srcData?.data;
    setTimeout(() => {
      if (pixels && S.srcData?.data === pixels) getPhotoBackgroundForView().catch(() => {});
    }, 0);
  }

  function photoBackgroundBytes(map) {
    return Object.values(map || {}).reduce((n, value) => n + (ArrayBuffer.isView(value) ? value.byteLength : 0), 0);
  }

  function getPhotoBackgroundForView() {
    const data = S.srcData?.data;
    if (!data || !ColorRangeRecolor.buildPhotoBackgroundAsync) return Promise.resolve(null);
    if (photoBackgroundCache?.data === data) return photoBackgroundCache.promise;
    const cache = photoBackgroundCache = { data, sourceId: recolorArrayId(data), map: null, workingBytes: 0 };
    cache.promise = analyzePhotoBackground(cache, S.W, S.H).catch(error => {
      if (photoBackgroundCache === cache) photoBackgroundCache = null;
      throw error;
    });
    return cache.promise;
  }

  async function analyzePhotoBackground(cache, W, H) {
    const started = performance.now(), t = S.recolor.timings;
    const stale = () => photoBackgroundCache !== cache || S.srcData?.data !== cache.data;
    let backend = 'chunked', peak = 0;
    const job = { data: cache.data, W, H, options: {} };
    if (rangeWorkerEnabled() && !activeRange?.reply) {
      const context = describeRangeContext(job);
      if (canAllocateProjectBytes(context.updateBytes + W * H * 2)) {
        let timer, worker;
        try {
          worker = openRangeWorker();
          if (worker) {
            sendRangeContext(worker, job, context);
            const reply = await new Promise((resolve, reject) => {
              cache.reply = { resolve, reject };
              timer = setTimeout(() => reject(new Error('背景分析线程超时')), 30000);
              worker.postMessage({ type: 'photo-background', sourceId: cache.sourceId,
                budget: S.memoryBudgetBytes - estimateRuntimeBytes() });
            });
            if (stale()) return null;
            if (reply.error) {
              t.workerFallbackReason = reply.error;
              discardRangeWorker();
            } else {
              cache.map = reply.map;
              peak = reply.peak || 0;
              workerPhotoSourceId = cache.sourceId;
              t.workerContextBytes += photoBackgroundBytes(cache.map);
              backend = 'worker';
            }
          }
        } catch (error) {
          if (stale()) return null;
          if (worker) failRangeWorker(worker, error);
        } finally { clearTimeout(timer); cache.reply = null; cache.workingBytes = 0; }
      }
    }
    if (!cache.map && !stale()) {
      const budget = S.memoryBudgetBytes - estimateRuntimeBytes();
      try {
        cache.map = await ColorRangeRecolor.buildPhotoBackgroundAsync(cache.data, W, H, {
          isCancelled: stale,
          onWorkingMemory(sample) { cache.workingBytes = sample.bytes; peak = Math.max(peak, sample.peakBytes || sample.bytes); },
          onBeforeWorkingAllocation(bytes) { if (bytes > budget) throw new Error('背景分析超过当前内存预算'); }
        });
      } finally { cache.workingBytes = 0; }
    }
    if (stale()) return null;
    t.photoBackgroundMs = performance.now() - started;
    t.photoBackgroundBuilds = (t.photoBackgroundBuilds || 0) + 1;
    t.photoBackgroundBackend = backend;
    t.photoBackgroundPeakBytes = peak;
    t.photoBackgroundMapBytes = photoBackgroundBytes(cache.map);
    return cache.map;
  }

  function invalidateRecolorWork(imageChanged) {
    if (paintComparison) closePaintComparison(false);
    nextPartHint = null;
    cancelPartChoice();
    el.pickFeedback.hidden = true;
    clearRecolorCorrection();
    S.lastDrawingSource = null;
    recolorRequest++;
    recolorPreviewRequest++;
    S.recolor.requestId = recolorRequest;
    if (imageChanged) {
      draftPaintImages.delete(S.recolorCanvas);
      paintLightAnchor = null;
      if (photoBackgroundCache && photoBackgroundCache.data !== S.srcData?.data) {
        photoBackgroundCache.reply?.reject(new Error('原图已更换'));
        photoBackgroundCache = null;
      }
      S.recolor.imageVersion = ++recolorImageVersion;
      S.recolor.coreWeights = null;
      recolorPaint = null;
    }
    if (pendingRange) {
      pendingRange.resolve(null);
      pendingRange = null;
      S.recolor.timings.pendingRangeCount = 0;
    }
    if (activeRange && activeRange.cancelledAt == null) {
      activeRange.cancelledAt = performance.now();
      activeRange.cancelPhase = activeRange.phase;
      cancelRangeWorker(activeRange);
    }
    if (imageChanged && workerContext && workerContext.sourceId !== recolorArrayId(S.srcData?.data)) {
      discardRangeWorker();
      if (activeRange?.reply) activeRange.reply.resolve({ cancelled: true });
    }
  }

  function openRangeWorker() {
    if (recolorWorker) return recolorWorker;
    if (!rangeWorkerEnabled()) return null;
    let worker;
    try { worker = new Worker('js/recolor-worker.js'); }
    catch (error) { noteRangeWorkerFailure(error); return null; }
    recolorWorker = worker;
    worker.onmessage = function (event) {
      const message = event.data;
      if (message.type === 'photo-background' || message.type === 'photo-memory') {
        if (worker === recolorWorker && photoBackgroundCache?.sourceId === message.sourceId) {
          if (message.type === 'photo-memory') photoBackgroundCache.workingBytes = message.bytes;
          else photoBackgroundCache.reply?.resolve(message);
        }
        return;
      }
      if (worker !== recolorWorker || !activeRange || message.id !== activeRange.id || message.version !== activeRange.version) return;
      if (message.type === 'memory') { S.recolor.timings.activeWorkingBytes = message.bytes; return; }
      activeRange.reply?.resolve(message);
    };
    worker.onerror = worker.onmessageerror = function (event) {
      event.preventDefault();
      failRangeWorker(worker, new Error(event.message || 'Worker unavailable'));
    };
    return worker;
  }

  function describeRangeContext(job) {
    const sourceId = recolorArrayId(job.data);
    const previous = workerContext?.sourceId === sourceId ? workerContext : null;
    const changed = [], ids = {};
    let bytes = job.data.byteLength, updateBytes = previous ? 0 : bytes;
    const mapBytes = photoBackgroundCache?.data === job.data ? photoBackgroundBytes(photoBackgroundCache.map) : 0;
    bytes += mapBytes;
    if (workerPhotoSourceId !== sourceId) updateBytes += mapBytes;
    for (const key of recolorContextKeys) {
      const value = job.options[key];
      ids[key] = recolorArrayId(value);
      bytes += value?.byteLength || 0;
      if ((previous?.ids[key] || 0) !== ids[key] ||
          (key === 'exclusionMask' && value && previous?.exclusionRevision !== exclusionRevision)) {
        changed.push(key);
        updateBytes += value?.byteLength || 0;
      }
    }
    return { sourceId, ids, exclusionRevision, changed, bytes, updateBytes, newImage: !previous };
  }

  function budgetRange(job, context) {
    // The flood can reach the whole image. Projection includes three weight
    // maps, face IDs, edge samples, the raster overlay and paint references.
    const pixels = job.W * job.H;
    const resultBytes = pixels * (3 + 4 + 4 + 4 + 2);
    const scratchBytes = pixels * 40 + Math.min(pixels * 16, 80012) * 12;
    const t = S.recolor.timings, resident = estimateRuntimeBytes();
    const historyBytes = estimateHistoryBytes(S.history) + estimateHistoryBytes(S.redo);
    const previewResident = (S.recolorPreviewImage?.data.byteLength || 0) +
      (S.recolorPreviewCanvas ? S.recolorPreviewCanvas.width * S.recolorPreviewCanvas.height * 4 : 0);
    const mainBytes = resident - (t.workerContextBytes || 0) - previewResident - historyBytes;
    const workerBytes = context?.bytes || 0, previewBytes = pixels * 8;
    const uploadPeak = resident + (context?.updateBytes || 0);
    t.requestMemory = { mainBytes, workerBytes, scratchBytes, resultBytes, previewBytes, historyBytes, uploadPeak };
    t.requestEstimatedBytes = Math.max(uploadPeak,
      mainBytes + workerBytes + scratchBytes + resultBytes + previewBytes + historyBytes);
    // Local selection requires its full weight map. Wide selection starts with
    // two uint32 span bounds per scanline, then grows tile storage on demand.
    const minimum = ColorRangeRecolor.packRangeMaps && job.options.scope !== 'local' ? job.H * 8 : pixels;
    t.requestMandatoryBytes = Math.max(uploadPeak, mainBytes + workerBytes + minimum + previewResident + historyBytes);
    job.workBudgetBytes = S.memoryBudgetBytes - (mainBytes + workerBytes + previewResident + historyBytes);
    return t.requestMandatoryBytes <= S.memoryBudgetBytes;
  }

  function sendRangeContext(worker, job, context) {
    const map = photoBackgroundCache?.data === job.data ? photoBackgroundCache.map : null;
    const restoreMap = map && workerPhotoSourceId !== context.sourceId;
    if (!context.newImage && !context.changed.length && !restoreMap) return;
    const options = {}, transfer = [];
    if (restoreMap) options.photoBackground = map;
    for (const key of context.changed) {
      const clone = job.options[key]?.slice() || null;
      options[key] = clone;
      if (clone) transfer.push(clone.buffer);
    }
    const data = context.newImage ? job.data.slice() : null;
    if (data) transfer.push(data.buffer);
    worker.postMessage({ type: 'context', sourceId: context.sourceId, data, W: job.W, H: job.H, options }, transfer);
    workerContext = context;
    if (restoreMap) workerPhotoSourceId = context.sourceId;
    const t = S.recolor.timings;
    t.workerContextBytes = context.bytes;
    t.workerContextPosts = (t.workerContextPosts || 0) + 1;
    if (data) t.workerImagePosts = (t.workerImagePosts || 0) + 1;
  }

  async function runRangeOnWorker(job, context) {
    const worker = openRangeWorker();
    if (!worker) return null;
    let timer;
    try {
      sendRangeContext(worker, job, context);
      const options = Object.assign({}, job.options);
      for (const key of recolorContextKeys) delete options[key];
      return await new Promise(function (resolve, reject) {
        job.reply = { resolve, reject };
        timer = setTimeout(() => reject(new Error('Worker timeout')), 30000);
        worker.postMessage({ type: 'range', id: job.id, version: job.version, sourceId: context.sourceId,
          queuedAt: job.queuedAt, workBudgetBytes: job.workBudgetBytes, options });
      });
    } catch (error) {
      failRangeWorker(worker, error);
      return null;
    } finally {
      clearTimeout(timer);
      job.reply = null;
    }
  }

  async function executeRange(job) {
    const t = S.recolor.timings;
    const cancelled = () => job.cancelledAt != null || job.id !== recolorRequest || job.version !== recolorImageVersion;
    // An inclusive global search also works when analysis exceeds the budget.
    let background;
    try { background = await getPhotoBackgroundForView(); }
    catch (error) { if (!job.options.includeBackground) throw error; }
    if (cancelled()) return null;
    if (rangeWorkerEnabled()) {
      const context = describeRangeContext(job);
      let message;
      if (!budgetRange(job, context)) {
        // Keep the same pixels and generator when cached Worker copies would
        // exceed the configured budget but the main thread can still run.
        discardRangeWorker();
        t.workerFallbackReason = 'Worker 缓存超出预算';
      } else {
        S.recolor.backend = 'worker';
        job.phase = t.activeRangePhase = 'worker';
        message = await runRangeOnWorker(job, context);
      }
      if (message?.code === 'RANGE_MEMORY_BUDGET' && !cancelled()) {
        discardRangeWorker();
        t.workerFallbackReason = message.error;
      } else if (message) {
        if (!cancelled() && message.timings) Object.assign(t, message.timings);
        if (cancelled()) return null;
        if (message.error) throw new Error(message.error);
        return ColorRangeRecolor.hydrateRangeMaps ? ColorRangeRecolor.hydrateRangeMaps(message.result) : message.result;
      }
      t.activeWorkingBytes = 0;
      if (cancelled()) return null;
    }
    S.recolor.backend = 'chunked';
    job.phase = t.activeRangePhase = 'chunked';
    if (!budgetRange(job, null)) {
      throw new Error('选区至少需要 ' + Math.ceil(t.requestMandatoryBytes / 1048576) +
        ' MiB，超过当前内存预算 ' + Math.floor(S.memoryBudgetBytes / 1048576) + ' MiB');
    }
    const timings = { queueMs: Math.max(0, performance.timeOrigin + performance.now() - job.queuedAt),
      workingPhaseBytes: {}, workingPeakBytes: 0 };
    const result = await runRecolorRange(job, { ...job.options, photoBackground: background }, cancelled, timings, job.workBudgetBytes,
      bytes => { t.activeWorkingBytes = bytes; });
    if (cancelled()) return null;
    Object.assign(t, timings);
    return ColorRangeRecolor.hydrateRangeMaps ? ColorRangeRecolor.hydrateRangeMaps(result) : result;
  }

  async function startRange(job) {
    activeRange = job;
    const t = S.recolor.timings;
    t.activeRangeCount = 1;
    try {
      const result = await executeRange(job);
      if (result) {
        t.rangeOverlayPeakBytes = t.rangeOverlayMs = 0;
        t.requestLivePeakBytes = t.workingPeakBytes;
      }
      const weights = result && ColorRangeRecolor.peekRangeMap?.(result, 'weights');
      if (weights?.dense && result.count && job.cancelledAt == null) {
        job.phase = t.activeRangePhase = 'overlay';
        const start = performance.now(), retained = t.resultBytes || 0;
        let available = job.workBudgetBytes;
        const account = bytes => {
          if (retained + bytes > available && workerContext) {
            available += workerContext.bytes;
            discardRangeWorker();
          }
          if (retained + bytes > available) throw new Error('选区显示缓冲区超过当前内存预算');
          t.activeWorkingBytes = retained + bytes;
          t.rangeOverlayPeakBytes = Math.max(t.rangeOverlayPeakBytes, bytes);
          t.requestLivePeakBytes = Math.max(t.requestLivePeakBytes, t.activeWorkingBytes);
        };
        const protection = photoProtectionRevision;
        const overlay = await buildSparseRangeOverlay(weights, result.activeTiles, result.diagnostics.bbox,
          () => job.cancelledAt != null, account);
        if (overlay) preparedRangeOverlays.set(result, { overlay, protection });
        t.rangeOverlayMs = performance.now() - start;
      }
      job.resolve(job.cancelledAt == null ? result : null);
    }
    catch (error) { job.reject(error); }
    finally {
      if (job.cancelledAt != null) {
        t.cancelReleaseMs = performance.now() - job.cancelledAt;
        t.cancelReleasedId = job.id;
        t.cancelReleasePhase = job.cancelPhase;
        if (job.cancelPhase === 'overlay') t.cancelOverlayReleaseMs = t.cancelReleaseMs;
        else t.cancelKernelReleaseMs = t.cancelReleaseMs;
      }
      job.options = job.data = null;
      activeRange = null;
      t.activeWorkingBytes = t.activeRangeCount = 0;
      t.activeRangePhase = null;
      if (pendingRange) {
        const next = pendingRange;
        pendingRange = null;
        t.pendingRangeCount = 0;
        startRange(next);
      }
    }
  }

  function computeRecolorRange(options, id, version) {
    return new Promise(function (resolve, reject) {
      const job = { options, id, version, data: S.srcData.data, W: S.W, H: S.H,
        queuedAt: performance.timeOrigin + performance.now(), resolve, reject };
      if (activeRange) {
        if (pendingRange) pendingRange.resolve(null);
        pendingRange = job;
        S.recolor.timings.pendingRangeCount = 1;
      } else startRange(job);
    });
  }

  function recolorReferences(weights) {
    return peekRecolorField(recolorPaint, 'weights') === weights ? peekRecolorField(recolorPaint, 'references') : null;
  }

  // Per-operation lighting is kept separate from automatic face evidence and
  // the saved part's maps. The constant reader also covers future repair pixels.
  let paintLightAnchor = null;
  function canPickPaintLightAnchor() {
    const r = S.recolor;
    const part = photoPartDraft?.id && S.photoParts.find(candidate=>candidate.id===photoPartDraft.id);
    const single = part ? part.seeds.length === r.seeds.length && part.seeds.every((seed,i)=>
      seed.x === r.seeds[i].x && seed.y === r.seeds[i].y) : r.scope === 'local' && r.seeds.length === 1;
    return !!(S.srcData && recolorWeightKey() && r.count && !r.maskPending && !S.processing &&
      r.transferMode === 'paint' && !photoPartDraft?.group && single &&
      repairPicks.every(pick => pick.expandedSeed));
  }
  function currentPaintLightAnchor() {
    return paintLightAnchor && canPickPaintLightAnchor() ? paintLightAnchor : null;
  }
  function refreshPaintLightAnchor() {
    ++applySequence;
    ++recolorPreviewRequest;
    markPhotoTrialChanged();
    renderRecolorPreview();
    queueCompareCrops();
    requestRender();
  }
  function pickPaintLightAnchor(x,y) {
    if (!canPickPaintLightAnchor()) return { error:'请先选中单块装甲，或点名字调出一个部位。' };
    const weights = recolorWeightKey();
    const result = PhotoPaintLightAnchor.sample(S.srcData.data,S.W,S.H,weights,x,y,photoProtectionMask);
    if (result.anchor) {
      const { encoded } = result.anchor;
      paintLightAnchor = { ...result.anchor, references:{ length:weights.length, get:()=>encoded } };
      refreshPaintLightAnchor();
    }
    return result;
  }
  function restoreAutoPaintLight() {
    if (!paintLightAnchor) return;
    paintLightAnchor = null;
    refreshPaintLightAnchor();
  }

  async function prepareRecolorReferences(weights, cancelled) {
    // The editable draft owns its weights. Keep the original automatic membership and
    // references across edited previews, so erasing never re-anchors a face.
    const automatic = recolorPaint?.automatic || recolorPaint;
    const group = photoPartDraft?.group;
    const references = group && !group.modified ? new Uint16Array(weights.length) :
      await ColorRangeRecolor.buildPaintReferencesAsync(S.srcData.data, S.W, S.H, weights,
      { faceIds: automatic?.faceIds, automatic: automatic, referenceSpace: 'photo',
        regionMask: recolorRestricted() ? recolorSearchRegion() : null, exclusionMask: S.recolor.exclusionMask,
        isCancelled: cancelled });
    if (!references || cancelled()) return null;
    if (group) {
      for (let i = 0; i < group.members.length; i++) {
        const member = group.members[i], box = member.part.maps.weights;
        if (!member.references) {
          // A part may have been remembered immediately after a brush stroke,
          // before a preview computed its corrected references. Rebuild it alone.
          const auto = member.automatic || (member.part.edited ? { get: () => 0 } : member.weights);
          const resolved = await ColorRangeRecolor.buildPaintReferencesAsync(S.srcData.data, S.W, S.H, member.weights,
            { automatic: { weights: auto }, weightsBBox: box, regionMask: member.region,
              referenceSpace: 'photo', isCancelled: cancelled, deferWideMaps: true });
          if (!resolved || cancelled()) return null;
          member.references = resolved;
          if (typeof WeakRef === 'function') restoredPartReferences.set(member.part, new WeakRef(resolved));
        }
        const read = member.references.get ? p => member.references.get(p) : p => member.references[p];
        for (let y = box.y0; y <= box.y1; y++)
          for (let p = y*S.W + box.x0, end = y*S.W + box.x1; p <= end; p++)
            if (group.owners[p] === i + 1 && (!group.modified || weights[p] === member.weights.get(p))) references[p] = read(p);
      }
    }
    if (photoPartDraft?.part && !photoPartDraft.modified && typeof WeakRef === 'function')
      restoredPartReferences.set(photoPartDraft.part, new WeakRef(references));
    recolorPaint = { weights: weights, references: references, automatic: automatic };
    return references;
  }
  let showMaskOverPaint = false;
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
    recolorPreviewRequest++;
    clearTimeout(recolorPreviewTimer);
    recolorPreviewTimer = 0;
    S.recolor.previewCount = 0;
    S.recolor.previewOn = false;
  }

  function releaseRecolorPreview() {
    clearRecolorPreviewLayers();
    previewFrame = null;
    if (S.recolorPreviewCanvas) S.recolorPreviewCanvas.width = 0;
    S.recolorPreviewImage = S.recolorPreviewCtx = S.recolorPreviewCanvas = null;
  }

  function clearRecolorOutline() {
    S.recolorOutline = null;
    S.recolorOutlineCount = 0;
    S.recolorRangeOverlay = null;
  }

  function updateRecolorRangeOverlay(bounds, existingPixels) {
    protectionStats = null;
    const weights = recolorWeightKey();
    if (!weights) { S.recolorRangeOverlay = null; return; }
    if (!S.recolorRangeOverlay) S.recolorRangeOverlay = makeCanvas(S.W, S.H);
    const ctx = S.recolorRangeOverlay.getContext('2d');
    if (existingPixels && !photoProtectionMask) {
      ctx.putImageData(new ImageData(existingPixels, S.W, S.H), 0, 0);
      return;
    }
    const read = weights.get ? p => weights.get(p) : p => weights[p];
    const { x0, y0, x1, y1 } = bounds || { x0: 0, y0: 0, x1: S.W - 1, y1: S.H - 1 };
    const image = ctx.createImageData(x1 - x0 + 1, y1 - y0 + 1);
    for (let y = y0, k = 0; y <= y1; y++) {
      for (let p = y * S.W + x0, end = y * S.W + x1; p <= end; p++, k += 4) {
        const weight = protectedWeight(p, read(p));
        if (!weight) continue;
        image.data[k] = 110;
        image.data[k + 1] = 211;
        image.data[k + 2] = 255;
        image.data[k + 3] = Math.max(1, Math.round(weight * .32));
      }
    }
    ctx.putImageData(image, x0, y0);
  }

  async function buildSparseRangeOverlay(weights, ids, bounds, cancelled, account) {
    const tiles = [], W = S.W, H = S.H;
    let bytes = 0, full = null, sliceStarted = performance.now();
    for (const id of ids) {
      if (cancelled()) return null;
      const { x0, y0, x1, y1 } = tileBounds(id, bounds);
      // Live backing canvases plus this tile's canvas and staging ImageData.
      account(bytes + 2 * (x1 - x0 + 1) * (y1 - y0 + 1) * 4);
      const canvas = makeCanvas(x1 - x0 + 1, y1 - y0 + 1);
      const ctx = canvas.getContext('2d'), image = ctx.createImageData(canvas.width, canvas.height);
      for (let y = y0, k = 0; y <= y1; y++) {
        for (let p = y * W + x0, end = y * W + x1; p <= end; p++, k += 4) {
          const weight = protectedWeight(p, weights.get(p));
          if (!weight) continue;
          image.data[k] = 110; image.data[k + 1] = 211; image.data[k + 2] = 255;
          image.data[k + 3] = Math.max(1, Math.round(weight * .32));
        }
      }
      ctx.putImageData(image, 0, 0);
      tiles.push({ x: x0, y: y0, canvas });
      bytes += image.data.byteLength;
      if (performance.now() - sliceStarted >= 7) {
        await new Promise(resolve => setTimeout(resolve, 0));
        if (cancelled()) return null;
        sliceStarted = performance.now();
      }
    }
    return {
      get byteLength() { return full ? W * H * 4 : bytes; },
      draw(ctx, x, y, zoom) {
        if (full) ctx.drawImage(full, x, y, W * zoom, H * zoom);
        else for (const tile of tiles) ctx.drawImage(tile.canvas, x + tile.x * zoom, y + tile.y * zoom,
          tile.canvas.width * zoom, tile.canvas.height * zoom);
      },
      dense() {
        if (!full) {
          full = makeCanvas(W, H);
          const ctx = full.getContext('2d');
          for (const tile of tiles) ctx.drawImage(tile.canvas, tile.x, tile.y);
          tiles.length = 0;
        }
        return full;
      }
    };
  }

  function recolorOverlayVisible() {
    return (S.tool === 'recolor' || S.tool === 'pan' && S.recolor.frozen) &&
      !!peekRecolorField(S, 'recolorRangeOverlay') && S.recolor.count > 0 &&
      (S.recolor.previewOn ? showMaskOverPaint : S.recolor.showRange || S.recolor.repairing || !!correctionIntent);
  }

  /* 新图载入时重建 ColorRangeRecolor 的工作图层 */
  function resetRecolorRuntime() {
    showMaskOverPaint = false;
    lightAnchorPickWeights = null;
    closeAppliedRepair();
    appliedRepairSession = null;
    cancelBackgroundMode();
    photoOverlay = null;
    Object.assign(S.recolor, { backgroundEdits: [], includeBackground: true, showBackground: false });
    finishRecolorRepair();
    S.recolor.paintCoats = null;
    S.recolor.materialWeights = null; S.recolor.materialCount = 0; S.recolor.pendingMaterialWeights = null;
    S.recolor.pendingMaterialCount = 0;
    S.recolor.materialReferenceY = null; S.recolor.paintReferenceY = null; S.recolor.exclusionMask = null;
    invalidateRecolorWork(true);
    S.recolor.seeds = [];
    clearTimeout(recolorPreviewTimer);
    clearTimeout(recolorRebuildTimer);
    recolorRebuildTimer = 0;
    if (!S.W || !S.H || !S.srcCanvas) return;
    const wasPicking = S.recolor.picking;

    S.recolorCanvas = makeCanvas(S.W, S.H);
    S.recolorCtx = S.recolorCanvas.getContext('2d', { willReadFrequently: true });
    S.recolorCtx.drawImage(S.srcCanvas, 0, 0);
    S.recolorImage = S.recolorCtx.getImageData(0, 0, S.W, S.H);

    releaseRecolorPreview();

    S.recolor.target = null;
    S.recolor.targetHex = '';
    S.recolor.tolerance = RECOLOR_DEFAULT_TOLERANCE;
    S.recolor.thresholds = null;
    S.recolor.preciseSelection = true;
    S.recolor.coverage = 70;
    S.recolor.scope = 'local';
    S.recolor.restrict = false;
    S.recolor.picking = false;
    S.recolor.excluding = false;
    S.recolor.mode = 'pick';
    S.recolor.weights = null;
    S.recolor.count = 0;
    S.recolor.previewCount = 0;
    S.recolor.diagnostics = null;
    S.recolor.debug = null;
    S.recolor.previewOn = false;
    S.recolor.maskPending = false;
    S.recolor.limited = false;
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
    if (!S.recolor.maskPending || S.recolor.previewOn) el.pickFeedback.hidden = true;
    updateHistoryButtons();
    const hasImg = !!S.img;
    const target = S.recolor.target;
    const hasTarget = target != null;
    const hasRange = !!(recolorWeightKey() && S.recolor.count);
    $('#discardRecoveredTrial').hidden = !recoveredPhotoTrial || !recolorWeightKey();
    const frozen = S.recolor.frozen;
    const brushing = S.drag?.type === 'recolorRepair' || S.drag?.type === 'backgroundEdit' || S.drag?.type === 'appliedRepair';
    $('#useArmorRange').disabled = !!(S.processing || S.recolor.maskPending || brushing || (!hasRange && !S.lastDrawingSource));
    updatePhotoPartControls();
    $('#useArmorRange').title = S.recolor.previewOn ? '带着选区切到喷笔；保留预览颜色请先应用改色' : '将当前或刚应用的装甲范围交给喷笔';

    el.recolorPickBtn.disabled = !hasImg || S.processing || brushing;
    el.recolorPickBtn.classList.toggle('active', !!S.recolor.picking);
    el.recolorPickBtn.title = S.recolor.picking ? '点击画面拾取目标颜色（Esc 取消）' : '在画面上拾取目标颜色';

    el.recolorTargetSwatch.classList.toggle('empty', !hasTarget);
    el.recolorTargetSwatch.style.background = hasTarget ? rgbToHex(target) : '';
    el.recolorTargetHex.textContent = hasTarget ? rgbToHex(target).slice(1).toUpperCase() : '—';
    if (el.recolorTargetHint) {
      el.recolorTargetHint.textContent = frozen
        ? (S.recolor.scope === 'local' ? '选区已保留。漏色可点「加到选区」，也可以继续用笔修正。' : '选区已保留。可用修正笔继续调整，点「预览」查看实际漆色。')
        : (hasRange
          ? (S.recolor.scope === 'local' ? '漏选时点「加到选区」，串色时点「从选区减去」。' : '可进入「修正选区」用笔刷调整覆盖范围。')
          : '点击画面上的漆面取色。');
      const sampled = S.recolor.debug;
      if (hasTarget && sampled?.centerHex && sampled.centerHex !== sampled.targetHex) {
        el.recolorTargetHint.textContent += ' 原图单格 ' + sampled.centerHex.toUpperCase() +
          '，本次邻域代表色 ' + sampled.targetHex.toUpperCase() + '。';
      }
    }

    const tol = S.recolor.tolerance;
    el.recolorTolerance.value = tol;
    el.recolorToleranceVal.textContent = tol;
    paintRange(el.recolorTolerance);
    const thresholds = S.recolor.thresholds;
    el.splitTolerance.checked = !!thresholds;
    el.splitTolerance.disabled = frozen;
    el.thresholdFields.hidden = !thresholds;
    el.recolorTolerance.closest('.field').hidden = !!thresholds;
    document.getElementById('recolorAdvancedActive').hidden = !thresholds;
    if (thresholds) {
      for (const { key, input, output } of thresholdControls) {
        input.value = thresholds[key];
        output.value = thresholds[key];
        input.disabled = frozen;
        paintRange(input);
      }
      $('#resetRecolorThresholds').disabled = frozen;
    }
    el.selectedPixels.hidden = !hasTarget;
    el.selectedPixels.textContent = S.recolor.maskPending ? '正在计算选中像素…' : '已选 ' + S.recolor.count.toLocaleString('zh-CN') + ' 像素';

    const cov = S.recolor.coverage;
    el.recolorCoverage.value = cov;
    el.recolorCoverageVal.textContent = cov;
    paintRange(el.recolorCoverage);

    $('#recolorTransferMode').value = S.recolor.transferMode;
    updateFilterPaintHint();
    $('#recolorFilterExposureField').hidden = S.recolor.transferMode !== 'color-filter';
    syncFilterExposure();
    el.recolorScope.value = S.recolor.scope;
    $('#recolorAppendShortcut').hidden = S.recolor.scope !== 'local';
    el.recolorScope.disabled = !hasImg || S.processing || brushing;
    const r = S.recolor;
    const precise = $('#recolorPreciseSelection');
    precise.checked = r.preciseSelection;
    precise.disabled = frozen || S.processing;
    precise.closest('label').hidden = r.scope !== 'local';
    $('#recolorIncludeBackgroundControl').hidden = r.scope !== 'global';
    $('#recolorIncludeBackground').checked = r.includeBackground;
    $('#recolorIncludeBackground').disabled = !hasImg || S.processing || frozen;
    $('#showPhotoBackground').disabled = !hasImg || S.processing;
    $('#showPhotoBackground').checked = r.showBackground;
    $('#backgroundLegend').hidden = !r.showBackground || r.previewOn;
    for (const [id, mode] of [['#protectBackgroundHere', 'protect'], ['#keepPhotoPart','keep']]) {
      $(id).disabled = !hasImg || S.processing || frozen;
      $(id).setAttribute('aria-pressed', String(mode === r.backgroundMode));
    }
    $('#backgroundHint').textContent = r.backgroundMode === 'protect' ? '点击地面以保护附近像素。Esc 取消。'
      : r.backgroundMode === 'keep' ? '沿零件短划以解除局部保护。Esc 取消。'
      : r.showBackground && r.previewOn ? '换漆预览期间暂时隐藏背景标记。'
      : r.showBackground && !photoOverlay ? '正在准备原图的背景标记…'
      : '点击保护误选的地面，或沿误判的零件短划。修正随本图保留。';
    el.recolorRestrictControl.hidden = S.recolor.scope !== 'local';
    el.recolorScopeHint.textContent = S.recolor.scope === 'global'
      ? (r.includeBackground ? '选择整张图片中相近的颜色，包括同色背景。' : '选择整张图片中相近的颜色，跳过确定背景。')
      : S.recolor.scope === 'region'
        ? S.selMask ? '选择矩形或套索范围内的同色像素，可包含分开的零件。' : '请先用矩形区域或套索区域框选，再点击需要换色的漆面。'
        : '从点击处选择局部漆面，Shift＋点击追加其他装甲。';
    $('#recolorEdgeExpand').value = S.recolor.edgeExpand;
    $('#recolorEdgeExpand').disabled = frozen;
    el.recolorTolerance.disabled = frozen;
    el.recolorCoverage.disabled = frozen;
    el.chkRecolorRestrict.disabled = frozen;
    el.chkRecolorRestrict.checked = !!S.recolor.restrict;
    el.chkRecolorRange.disabled = S.recolor.repairing;
    el.chkRecolorRange.checked = S.recolor.previewOn ? showMaskOverPaint : S.recolor.showRange || S.recolor.repairing;

    el.recolorResetBtn.disabled = !hasImg || S.processing || !S.recolor.dirty;
    if (el.recolorSaveScheme) el.recolorSaveScheme.hidden = !S.recolor.dirty;
    if (el.recolorExcludeBtn) {
      el.recolorExcludeBtn.disabled = !hasRange || S.processing || S.recolor.maskPending || frozen;
      el.recolorExcludeBtn.title = r.scope === 'local' ? '点选要持续排除的区域，确认后可继续调容差。' : '点击画布上要排除的小区域';
      const excluding = S.recolor.excluding || correctionIntent === 'exclude';
      el.recolorExcludeBtn.classList.toggle('active', excluding);
      el.recolorExcludeBtn.setAttribute('aria-pressed', String(excluding));
    }
    if (el.recolorResampleBtn) el.recolorResampleBtn.disabled = !hasTarget || S.processing;

    if (el.recolorStatus) {
      el.recolorStatus.textContent = S.recolor.status;
      el.recolorStatus.classList.toggle('warn', S.recolor.statusKind === 'warn');
      el.recolorStatus.classList.toggle('ok', S.recolor.statusKind === 'ok');
    }
    updateRecolorDiagnostics();
    updateRecolorDebug();
    updateRecolorBar();
  }

  let diagnosticsLabels = null;
  let diagnosticsMask = null;
  let segmentationDiagnostics = null;
  let selectionDiagnosticsInputs = [];

  function getCurrentDiagnostics() {
    if (diagnosticsLabels !== S.labels || diagnosticsMask !== S.mask) {
      diagnosticsLabels = S.labels;
      diagnosticsMask = S.mask;
      segmentationDiagnostics = S.labels
        ? Vision.measureSegmentation(S.labels, S.mask, S.W, S.H, S.regionCount)
        : null;
    }
    const inputs = [recolorWeightKey(), S.labels, S.bgMask, recolorSearchRegion()];
    const draft = S.recolor.editedMask && !!inputs[0];
    const brushing = draft && S.drag?.type === 'recolorRepair';
    if (!brushing && inputs.some(function (value, index) { return value !== selectionDiagnosticsInputs[index]; })) {
      selectionDiagnosticsInputs = inputs;
      // Photo mode has no segmentation mask. An all-ones fallback must not be
      // reported as a known background when the selection is being diagnosed.
      const backgroundMask = S.regionCount > 0 ? inputs[2] : null;
      const options = { data: S.srcData?.data, backgroundMask: backgroundMask, selectionMask: inputs[3] };
      S.recolor.diagnostics = null;
      if (draft) {
        const version = recolorImageVersion;
        options.isCancelled = function () {
          return selectionDiagnosticsInputs !== inputs || inputs[0] !== recolorWeightKey() ||
            inputs[1] !== S.labels || inputs[2] !== S.bgMask || inputs[3] !== recolorSearchRegion() || version !== recolorImageVersion;
        };
        ColorRangeRecolor.measureSelectionAsync(S.recolor.weights, inputs[1], S.W, S.H, options).then(function (result) {
          if (!result || options.isCancelled()) return;
          S.recolor.diagnostics = result;
          updateRecolorDiagnostics();
        });
      } else if (inputs[0]) {
        S.recolor.diagnostics = ColorRangeRecolor.measureSelection(S.recolor.weights, inputs[1], S.W, S.H, options);
      }
    }
    return {
      segmentation: segmentationDiagnostics,
      paintAssists: paintAssists.diagnostics(),
      selection: inputs[0] && !brushing ? S.recolor.diagnostics : null,
      pendingRepairCount: draft && (brushing || !S.recolor.diagnostics) ? S.recolor.count : null,
      hasTarget: S.recolor.target != null,
      backgroundKnown: S.regionCount > 0 && !!S.bgMask,
      restricted: recolorRestricted()
    };
  }

  function renderDiagnostics(diagnostics) {
    if (!el.recolorDiagnostics) return;
    const d = diagnostics.selection;
    const prefix = diagnostics.segmentation ? '分区 ' + diagnostics.segmentation.nonEmptyRegions.toLocaleString() + ' 个 · ' : '';
    if (diagnostics.pendingRepairCount != null) {
      el.recolorDiagnostics.textContent = prefix + '已标记 ' + diagnostics.pendingRepairCount.toLocaleString() + ' 像素 · 正在更新诊断…';
      el.recolorDiagnostics.classList.remove('warn', 'ok');
      return;
    }
    if (!d || !d.count) {
      el.recolorDiagnostics.textContent = prefix + (S.recolor.scope === 'region' && !S.selMask
        ? '请先建立矩形或套索范围' : diagnostics.hasTarget
        ? '颜色范围为空：请提高容差或重新取色'
        : '尚未标记颜色范围');
      el.recolorDiagnostics.classList.toggle('warn', diagnostics.hasTarget);
      el.recolorDiagnostics.classList.remove('ok');
      return;
    }
    const warnings = [];
    if (diagnostics.backgroundKnown && d.backgroundOverlap) warnings.push('与填色背景分区重叠 ' + d.backgroundOverlap + ' px');
    if (d.selectionOverlap) warnings.push('选区外命中 ' + d.selectionOverlap + ' px');
    const suffix = warnings.length ? ' · ' + warnings.join(' · ')
      : (diagnostics.backgroundKnown ? ' · 与填色背景分区重叠 0 px' : '');
    el.recolorDiagnostics.textContent = prefix + '已标记 ' + d.count.toLocaleString() + ' 像素 · ' + d.regionIds.length + ' 个区域 · ' +
      d.componentCount + ' 个连通块' + suffix + (diagnostics.restricted ? ' · 已限定选区' : ' · 未限定选区') +
      (d.lowSaturationRatio >= 0.5 ? ' · 白色或低饱和像素 ' + Math.round(d.lowSaturationRatio * 100) + '%' : '');
    el.recolorDiagnostics.classList.toggle('warn', warnings.length > 0);
    el.recolorDiagnostics.classList.toggle('ok', warnings.length === 0);
  }

  function updateRecolorDiagnostics() {
    renderDiagnostics(getCurrentDiagnostics());
    updatePerformanceDiagnostics();
  }

  function updatePerformanceDiagnostics() {
    const panel = el.recolorPerformance;
    if (!panel) return;
    panel.hidden = !S.img;
    if (panel.hidden) return;
    const t = S.recolor.timings;
    const lines = ['原图 ' + S.origW + '×' + S.origH + ' → 处理 ' + S.W + '×' + S.H +
      (S.W !== S.origW || S.H !== S.origH ? '（导入缩放）' : '（原尺寸）')];
    if (S.recolor.backend) lines.push((S.recolor.backend === 'worker' ? 'Worker' : '主线程分块') +
      (S.recolor.scope === 'local' ? ' · 局部候选块 256×256' : ' · 同色扫描以 1024 像素段存储') +
      ' · 预览块 256×256，使用处理尺寸逐像素换漆');
    if (Number.isFinite(t.readyMs)) lines.push('上次选区 ' + Math.round(t.readyMs) + ' ms');
    if (photoBackgroundCache?.map) lines.push('原图背景保护 · ' +
      (t.photoBackgroundBackend === 'worker' ? 'Worker' : '主线程分块') + ' ' +
      Math.round(t.photoBackgroundMs) + ' ms · 缓存 ' + (t.photoBackgroundMapBytes / 1048576).toFixed(1) + ' MiB');
    if (Number.isFinite(t.transferMs)) lines.push('上次预览 ' + Math.round(t.transferMs) + ' ms（' + t.previewTiles + ' 块）');
    const mib = bytes => (bytes / 1048576).toFixed(1) + ' MiB';
    if (t.requestEstimatedBytes) lines.push('请求峰值预算 ' + mib(t.requestEstimatedBytes));
    if (el.recolorAdvanced.open && t.requestMemory) {
      estimateRuntimeBytes();
      lines.push('主线程数组 ' + mib(t.mainTypedBytes) + '、画布 ' + mib(t.mainCanvasBytes) +
        '、Worker 缓存 ' + mib(t.workerContextBytes || 0));
      if (Number.isFinite(t.workingPeakBytes)) lines.push('请求工作集峰值 ' + mib(t.workingPeakBytes));
      if (Number.isFinite(t.cancelReleaseMs)) lines.push('最近取消释放 ' + Math.round(t.cancelReleaseMs) + ' ms');
    }
    panel.textContent = lines.join(' · ');
  }

  function updateRecolorDebug() {
    const info = el.recolorDebugInfo;
    const debug = S.recolor.debug;
    if (!info) return;
    info.hidden = !debug;
    if (!debug) {
      info.textContent = '';
      return;
    }
    const coord = function (point) {
      return point && Number.isFinite(point.x) && Number.isFinite(point.y)
        ? '(' + point.x + ', ' + point.y + ')' : '—';
    };
    const rect = debug.canvasRect;
    const rectText = rect
      ? Math.round(rect.left) + ', ' + Math.round(rect.top) + ' · ' + Math.round(rect.width) + '×' + Math.round(rect.height)
      : '—';
    const rgb = debug.targetRGB ? debug.targetRGB.join(', ') : '—';
    const counts = debug.counts || {};
    const pixel = function (value) {
      return Number.isInteger(value) && S.W ? '(' + (value % S.W) + ', ' + ((value / S.W) | 0) + ')' : '—';
    };
    const firstBoundary = debug.trace?.firstBoundary;
    const firstGap = debug.trace?.firstGap;
    info.textContent = [
      '实际起始像素 ' + coord(debug.seed) + ' · 模式 ' + (debug.scope || 'local') +
        ' · wholePart ' + (debug.wholePart ? 'true' : 'false'),
      '客户端 ' + coord(debug.client) + ' · 画布 ' + rectText +
        ' · zoom ' + (Number(debug.zoom) || 0).toFixed(2) +
        ' · pan (' + (Number(debug.panX) || 0).toFixed(1) + ', ' + (Number(debug.panY) || 0).toFixed(1) + ')',
      '取样参考 ' + rgb + ' ' + (debug.targetHex || '—') +
        ' · 高光参考 ' + coord(debug.anchor),
      '旧 Shift seed ' + (debug.hadShiftSeeds ? '有' : '无') +
        ' · 核心 ' + (counts.core == null ? '—' : counts.core.toLocaleString()) +
        ' · 补洞 ' + (counts.holes == null ? '—' : counts.holes.toLocaleString()) +
        ' · 边缘补选 ' + (counts.edge == null ? '—' : counts.edge.toLocaleString()) +
        ' · 最终 ' + (counts.final == null ? '—' : counts.final.toLocaleString()),
      '首个边界候选 ' + (firstBoundary ? pixel(firstBoundary.from) + ' → ' + pixel(firstBoundary.to) + ' · ' + firstBoundary.kind +
        ' · 路径 ' + (firstBoundary.path ? firstBoundary.path.length : 0) + ' px' : '—') +
        ' · 首个漏选邻接 ' + (firstGap ? pixel(firstGap.from) + ' → ' + pixel(firstGap.to) : '—'),
      '状态 ' + (debug.status || '尚未计算')
    ].join('\n');
  }

  function canExpandRecolorPart() {
    const r = S.recolor;
    const seed = r.seeds.at(-1);
    return S.img && S.tool === 'recolor' && r.scope === 'local' && r.mode === 'pick' &&
      seed && !seed.wholePart && r.count > 0 && !r.maskPending && !r.repairing &&
      !r.picking && !r.excluding && !r.backgroundMode && !S.processing && !S.drag;
  }

  function expandRecolorPart() {
    if (!canExpandRecolorPart()) return;
    const r = S.recolor, seed = r.seeds.at(-1);
    if (r.frozen) {
      repairPicks.push({ seed: { ...seed, wholePart: true }, expandedSeed: seed,
        debug: { ...r.debug, seed: { x: seed.x, y: seed.y }, wholePart: true } });
      return appendToRepairedSelection(r.previewOn);
    }
    seed.wholePart = true;
    return refreshRecolorSelection(null, startAutomaticAddition({ expandedSeed: seed, bytes: 64 }));
  }

  /* 画布上方的选择性改色工具条 */
  function updateRecolorBar() {
    updateVariantSplitEntry();
    if (paintComparison && (S.tool !== 'recolor' || paintComparison.weights !== recolorWeightKey() || S.recolor.maskPending)) closePaintComparison(false);
    updateToolTips();
    if (!el.recolorBar) return;
    const show = !!S.img && S.tool === 'recolor';
    el.recolorBar.hidden = !show;
    if (!show) { $('#recolorAdditionGuide').hidden = true; return; }

    const mode = S.recolor.mode;
    const frozen = S.recolor.frozen;
    const repairing = S.recolor.repairing;
    const brushing = S.drag?.type === 'recolorRepair' || S.drag?.type === 'backgroundEdit' || S.drag?.type === 'appliedRepair';
    const hasRange = !!(recolorWeightKey() && S.recolor.count);
    const canUse = hasRange && !S.recolor.maskPending && !brushing && !S.transparent && !S.processing && !correctionIntent;
    updatePaintLightAnchorControls(hasRange, canUse);
    const showCorrection = S.recolor.scope === 'local' && hasRange && !repairing;
    el.recolorAppend.hidden = el.recolorSubtract.hidden = !showCorrection;
    el.recolorAppend.disabled = el.recolorSubtract.disabled = S.recolor.maskPending || S.processing || brushing;
    el.recolorAppend.setAttribute('aria-pressed', String(correctionIntent === 'append'));
    const clearPoints = $('#recolorClearPoints');
    clearPoints.hidden = !showCorrection || frozen || S.recolor.seeds.length < 2;
    clearPoints.disabled = !canUse;
    const highlight = $('#recolorShowMask');
    highlight.hidden = !hasRange;
    highlight.disabled = S.recolor.maskPending || brushing || S.processing || (repairing && !S.recolor.previewOn);
    highlight.setAttribute('aria-pressed', String(recolorOverlayVisible()));
    const subtracting = correctionIntent === 'subtract' || correctionIntent === 'exclude';
    el.recolorSubtract.setAttribute('aria-pressed', String(subtracting));
    el.correctionGuide.hidden = !correctionIntent;
    updateAdditionControls();
    el.subtractConfirm.hidden = !removalProposal;

    const directBrush = directSelectionTool === 'brush' && !appliedRepairMode;
    const directPick = frozen && !repairing && directSelectionTool === 'pick';
    for (const [id, erase] of [['recolorSelectBrush', false], ['recolorSelectEraser', true]]) {
      const button = $('#' + id);
      const active = directBrush && S.recolor.repairErase === erase;
      button.disabled = !S.img || !S.recolorImage || brushing || S.processing || S.recolor.maskPending || appliedRepairMode;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    el.recolorBar.classList.toggle('direct-selection-tool', directBrush);
    $('#recolorLegacyRepairTools').hidden = directBrush;
    el.recolorModePick.classList.toggle('active', mode === 'pick' && !directBrush && (!frozen || directPick) && !appliedRepairMode && !S.recolor.backgroundMode && !correctionIntent);
    el.recolorModePick.disabled = brushing;
    el.recolorModeRect.classList.toggle('active', mode === 'rect');
    el.recolorModeLasso.classList.toggle('active', mode === 'lasso');
    el.recolorModeRect.disabled = frozen;
    el.recolorModeLasso.disabled = frozen;
    el.recolorRegionClear.disabled = frozen || !S.selMask;
    el.recolorRepairBtnBar.disabled = !recolorWeightKey() || S.processing || repairing || (frozen && S.recolor.maskPending);
    el.recolorRepairBtnBar.hidden = appliedRepairMode;
    if (el.recolorWholePart) {
      el.recolorWholePart.disabled = !canExpandRecolorPart();
      el.recolorWholePart.hidden = S.recolor.scope !== 'local' || !!S.recolor.seeds.at(-1)?.wholePart;
    }
    el.recolorRepairBtnBar.setAttribute('aria-pressed', String(repairing));
    if (subtracting) el.recolorRepairBtnBar.textContent = '用笔擦除选区';
    else if (frozen && !repairing) el.recolorRepairBtnBar.textContent = S.recolor.repairErase ? '继续擦除选区' : '继续修正选区';
    else el.recolorRepairBtnBar.textContent = '修正选区';
    el.recolorAppliedRepair.hidden = !appliedRepairSession?.active;
    el.recolorAppliedRepair.disabled = brushing || S.processing || hasRange || S.recolor.maskPending;
    el.recolorAppliedRepair.setAttribute('aria-pressed', String(appliedRepairMode));
    el.recolorRepairControls.hidden = !repairing && !appliedRepairMode;
    $('#recolorRepairEdgeControl').hidden = !repairing || appliedRepairMode;
    $('#recolorRepairEdge').disabled = brushing || straightRepairMode;
    $('#recolorRepairEdge').checked = S.recolor.snapToEdge;
    const straight = $('#recolorRepairStraight');
    straight.disabled = brushing || S.recolor.maskPending;
    straight.classList.toggle('active', straightRepairMode);
    straight.setAttribute('aria-pressed', String(straightRepairMode));
    el.recolorRepairAdd.textContent = appliedRepairMode ? '补漆' : '画笔补选';
    el.recolorRepairErase.textContent = appliedRepairMode ? '擦除这次漆' : '从选区擦除';
    el.recolorRepairAdd.classList.toggle('active', !S.recolor.repairErase);
    el.recolorRepairErase.classList.toggle('active', S.recolor.repairErase);
    el.recolorRepairAdd.setAttribute('aria-pressed', String(!S.recolor.repairErase));
    el.recolorRepairErase.setAttribute('aria-pressed', String(S.recolor.repairErase));
    el.recolorRepairAdd.disabled = brushing;
    el.recolorRepairErase.disabled = brushing;
    if (el.recolorRepairDone) {
      el.recolorRepairDone.hidden = directBrush;
      el.recolorRepairDone.disabled = brushing;
    }
    el.recolorRepairDiameter.disabled = brushing;
    syncDiameter(el.recolorRepairDiameter, el.recolorRepairDiameterVal, S.recolor.repairDiameter);
    el.recolorPreviewBtnBar.disabled = !canUse || !!lightAnchorPickWeights;
    $('#paintCompareOpen').disabled = !canUse || appliedRepairMode || !!lightAnchorPickWeights;
    const awaitingAutoRange = S.recolor.maskPending && !frozen && S.recolor.seeds.length &&
      !S.transparent && !S.processing && !brushing && !correctionIntent && !pendingPartChoice;
    el.recolorApplyBtnBar.disabled = (!canUse && !awaitingAutoRange) || !!lightAnchorPickWeights;
    if (el.recolorPreviewState) el.recolorPreviewState.hidden = !S.recolor.previewOn;

    let info;
    if (straightRepairMode && !S.recolor.maskPending && (repairing || appliedRepairMode)) {
      info = straightRepairAnchor ? '点击终点 · Esc 取消' : '点击直边起点';
    } else if (appliedRepairMode) {
      info = S.recolor.repairErase ? '沿越界处擦除这次漆' : '沿漏色或发白的漆面补漆';
    } else if (correctionIntent) {
      info = removalProposal ? '核对橙色范围后确认减去' : correctionIntent === 'append' ? '点击漏选的漆面' : '点击要减去的部分';
    } else if (S.recolor.backgroundMode) {
      info = $('#backgroundHint').textContent;
    } else if (frozen && S.recolor.maskPending) {
      info = '正在补选点击的漆面…';
    } else if (directBrush && !hasRange && !repairing) {
      info = S.recolor.repairErase ? '点下一块取色，再擦除选区' : '拖动选取笔标出下一块';
    } else if (directPick) {
      info = '点击重新取色，或继续使用当前选区';
    } else if (repairing) {
      info = '已选 ' + S.recolor.count.toLocaleString() + ' px';
    } else if (frozen) {
      info = '已选 ' + S.recolor.count.toLocaleString() + ' px' +
        (S.recolor.scope === 'local' ? ' · Shift＋点击补选漆面' : ' · 可预览或继续修正');
    } else if (S.recolor.excluding) {
      info = '点击覆盖内要排除的小区域（Esc 取消）';
    } else if (S.recolor.maskPending) {
      info = S.recolor.seeds.at(-1)?.wholePart ? '正在检查相邻装甲面…' : '正在计算颜色范围…';
    } else if (S.recolor.scope === 'region' && !S.selMask) {
      info = '请先拖动矩形或套索区域';
    } else if (S.recolor.target == null) {
      info = mode === 'pick' ? '点击画面取色' : '拖动框选区域';
    } else if (!hasRange && appliedRepairSession?.active) {
      info = '已应用 · 点击下一块装甲取色';
    } else if (!hasRange) {
      info = '点击画面重新取色，或调整容差重新标记';
    } else {
      info = '已标记 ' + S.recolor.count.toLocaleString() + ' px · ' +
        S.recolor.targetHex.toUpperCase() + (recolorRestricted() ? ' · 限选区' : '');
    }
    if (!hasRange && nextPartHint && !appliedRepairMode) info += ' · 可选「' + nextPartHint.part.name + '」';
    el.recolorBarInfo.textContent = recolorScopeLabel() + ' · ' + info;

    if (straightRepairMode && !S.recolor.maskPending && (repairing || appliedRepairMode)) {
      const erase = straightRepairAnchor?.erase ?? S.recolor.repairErase;
      el.badge.textContent = (erase ? '两点擦直边 · ' : '两点补直边 · ') + info;
    } else if (appliedRepairMode) {
      el.badge.textContent = S.recolor.repairErase ? '擦除这次漆 · 拖动恢复下方颜色' : '补漆 · 拖动补色或修正受光';
    } else if (S.recolor.backgroundMode) {
      el.badge.textContent = S.recolor.backgroundMode === 'protect' ? '背景保护 · 点击地面' : '保留零件 · 沿零件短划';
    } else if (repairing) {
      el.badge.textContent = S.recolor.repairErase ? '修正选区 · 拖动擦除覆盖' : '修正选区 · 拖动补选漆面';
    } else if (frozen) {
      el.badge.textContent = '选择性改色 · 继续修正或应用';
    } else if (mode === 'pick') {
      if (S.recolor.excluding) {
        el.badge.textContent = '选择性改色 · 点击要排除的小区域（Esc 取消）';
      } else if (S.recolor.maskPending) {
        el.badge.textContent = '选择性改色 · 正在计算范围…';
      } else if (S.recolor.picking) {
        el.badge.textContent = '选择性改色 · 点击画面拾取目标颜色（Esc 取消）';
      } else if (hasRange) {
        el.badge.textContent = '选择性改色 · 已标记 ' + S.recolor.count.toLocaleString() + ' px，选色后可直接应用';
      } else {
        el.badge.textContent = '选择性改色 · 点击画面取色';
      }
    } else {
      el.badge.textContent = '选择性改色 · 拖动' + (mode === 'rect' ? '矩形' : '套索') + '区域';
    }
  }

  function setRecolorMode(mode) {
    if (!S.img) return;
    lightAnchorPickWeights = null;
    closeAppliedRepair();
    clearRecolorCorrection();
    cancelBackgroundMode();
    if (mode === 'pick' && returnToDirectSelectionPicker()) return;
    if (!S.recolor.frozen) directSelectionTool = null;
    if (S.recolor.frozen) {
      if (mode !== 'pick' || S.drag) return;
      cancelRecolorPending(true);
    }
    if (S.tool !== 'recolor') setTool('recolor');
    S.recolor.mode = mode === 'rect' || mode === 'lasso' ? mode : 'pick';
    S.recolor.picking = false;
    S.recolor.excluding = false;
    S.hoverLabel = 0;
    if (S.recolor.mode === 'pick') {
      setRecolorStatus(recolorWeightKey() && S.recolor.count
        ? '点击画面重新取色，或预览当前范围'
        : '点击画面取色');
    } else {
      setRecolorStatus('拖动' + (S.recolor.mode === 'rect' ? '矩形' : '套索') + '区域' +
        (S.recolor.scope === 'global' ? '，切换到「框内同色」后按此区域选色' : '，颜色范围只在区域内生效'));
    }
    updateRecolorUI();
    applyCursor();
    requestRender();
  }

  function setRecolorScope(scope) {
    if (S.processing || S.drag) return updateRecolorUI();
    scope = normalizeRecolorScope(scope);
    if (scope === S.recolor.scope) return updateRecolorUI();
    closeAppliedRepair();
    cancelBackgroundMode();
    finishRecolorRepair();
    invalidateRecolorWork(false);
    clearTimeout(recolorRebuildTimer);
    recolorRebuildTimer = 0;
    clearRecolorPreviewLayers();
    clearRecolorOutline();
    recolorPaint = null;
    S.recolor.scope = scope;
    for (const seed of S.recolor.seeds) {
      delete seed.wholePart;
      delete seed.sampleAnchor;
      delete seed.detailDirection;
    }
    if (S.recolor.debug) {
      S.recolor.debug.scope = scope;
      S.recolor.debug.anchor = null;
      S.recolor.debug.wholePart = false;
      S.recolor.debug.status = '范围模式已切换，正在重新计算';
    }
    S.recolor.mode = 'pick';
    S.recolor.picking = S.recolor.excluding = false;
    S.recolor.weights = S.recolor.coreWeights = null;
    S.recolor.count = 0;
    S.recolor.diagnostics = null;
    S.recolor.pendingMaterialWeights = null;
    S.recolor.pendingMaterialCount = 0;
    S.recolor.maskPending = false;
    S.recolor.limited = false;
    markProjectDirty('调整选取范围');
    applyCursor();
    if (S.recolor.target != null && S.recolor.seeds.length) return refreshRecolorSelection();
    setRecolorStatus(scope === 'region' && !S.selMask
      ? '请先用矩形区域或套索区域框选，再点击需要换色的漆面'
      : '点击画面上的漆面取色');
    updateRecolorUI(); requestRender();
  }

  function clearRecolorRegion() {
    if (S.img) clearSelection();
  }

  function resetRecolorRegionPreview() {
    S.recolor.mode = 'pick';
    S.recolor.picking = false;
    S.recolor.target = null;
    S.recolor.targetHex = '';
    setRecolorStatus(S.selMask ? '区域已恢复：点击画面上的颜色生成选区' : '区域已清除：点击画面上的颜色生成选区');
    cancelRecolorPending(true);
    applyCursor();
  }

  function startRecolorPick() {
    lightAnchorPickWeights = null;
    closeAppliedRepair();
    if (!S.img || S.processing) return;
    directSelectionTool = null;
    clearRecolorCorrection();
    cancelBackgroundMode();
    if (S.recolor.frozen) cancelRecolorPending(true);
    if (S.renderMode !== '3d') {
      setRenderMode('3d');
      toast('已切换到立体改色：选择性改色需要保留原图光影');
    }
    if (S.tool !== 'recolor') setTool('recolor');
    if (S.pen && S.pen.points.length) cancelPen(true);
    S.recolor.mode = 'pick';
    S.recolor.picking = true;
    S.recolor.excluding = false;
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
    if (recolorWeightKey()) {
      setRecolorStatus('已取消取色；当前选区仍可预览或应用');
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

  function recolorPickAllowed(p, ignoreExclusion = false) {
    if ((recolorRestricted() && !recolorSearchRegion()?.[p]) ||
        (!ignoreExclusion && (repairExclusions || S.recolor.exclusionMask)?.[p])) return false;
    const edits = S.recolor.backgroundEdits;
    const x = p % S.W, y = p / S.W | 0;
    for (let i = edits.length - 1; i >= 0; i--) {
      const mark = edits[i];
      if ((x - mark.x) ** 2 + (y - mark.y) ** 2 <= mark.radius ** 2) return mark.kind === 'keep';
    }
    return true;
  }

  function sampleRecolorReflection(d, W, H, x, y, canUsePixel) {
    // A clipped peak has a continuous way back to matching paint on all sides.
    // A broad white surface or an abrupt color boundary keeps the normal pick.
    const tone = k => .299 * d[k] + .587 * d[k + 1] + .114 * d[k + 2];
    const center = tone((y * W + x) * 4);
    const samples = [];
    const radius = 6;
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      let previous = center;
      let transitions = 0;
      for (let step = 1; step <= radius; step++) {
        const xx = x + dx * step, yy = y + dy * step;
        const p = yy * W + xx, k = p * 4;
        if (xx < 0 || xx >= W || yy < 0 || yy >= H || d[k + 3] < 8 || !canUsePixel(p)) return null;
        const next = tone(k), drop = previous - next;
        if (drop > 32 || drop < -8) return null;
        if (drop >= 5) transitions++;
        if (step === radius) {
          if (transitions < 2 || next > center - 14) return null;
          samples.push({ r: d[k], g: d[k + 1], b: d[k + 2], anchor: { x: xx, y: yy } });
        }
        previous = next;
      }
    }
    let best = null;
    let bestScore = Infinity;
    for (const sample of samples) {
      let score = 0;
      for (const other of samples) {
        const dr = sample.r - other.r, dg = sample.g - other.g, db = sample.b - other.b;
        if (Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db)) > 23) return null;
        score += dr * dr + dg * dg + db * db;
      }
      if (score < bestScore) { best = sample; bestScore = score; }
    }
    return best;
  }

  function recolorMedoid(samples) {
    let best = samples[0], minimum = Infinity;
    for (const sample of samples) {
      let cost = 0;
      for (const other of samples) {
        cost += (sample.r - other.r) ** 2 + (sample.g - other.g) ** 2 + (sample.b - other.b) ** 2;
      }
      if (cost < minimum) { minimum = cost; best = sample; }
    }
    return best;
  }

  // A photographed stroke can end in a mixture of ink and surrounding paint.
  // Estimate its colour only when the inward ray contains a stable narrow
  // stroke, flanked on both sides by the same surface as the end cap.
  function sampleRecolorStrokeTip(d, W, H, x, y, canUsePixel, center, representative) {
    function read(dx, dy) {
      const xx = x + dx, yy = y + dy, p = yy * W + xx, k = 4 * p;
      if (xx < 0 || yy < 0 || xx >= W || yy >= H || d[k + 3] < 8 || !canUsePixel(p)) return null;
      return [d[k], d[k + 1], d[k + 2]];
    }
    const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    let strongest = 0, result = null;
    for (const [dx, dy] of [[0,-1], [0,1], [-1,0], [1,0], [-1,-1], [1,1], [-1,1], [1,-1]]) {
      const cap = read(-dx, -dy), first = read(dx, dy);
      const ink = read(2 * dx, 2 * dy), end = read(3 * dx, 3 * dy);
      if (!cap || !first || !ink || !end) continue;
      const contrast = distance(ink, cap);
      if (contrast < 75 || distance(end, ink) > .24 * contrast || distance(first, ink) > .42 * contrast) continue;
      const sides = [read(-dy, dx), read(dy, -dx)];
      if (sides.some(s => !s || distance(s, cap) > distance(center, cap) - .1 * contrast)) continue;
      const flanks = [read(2 * (dx - dy), 2 * (dy + dx)), read(2 * (dx + dy), 2 * (dy - dx))];
      if (flanks.some(s => !s || distance(s, cap) > .38 * contrast)) continue;
      const axis = ink.map((v, i) => v - cap[i]);
      const fraction = axis.reduce((sum, v, i) => sum + (center[i] - cap[i]) * v, 0) / (contrast * contrast);
      if (fraction < .42 || fraction > .86) continue;
      const mixture = cap.map((v, i) => v + fraction * axis[i]);
      if (distance(center, mixture) > .15 * contrast || distance(representative, ink) < .14 * contrast) continue;
      const support = contrast - distance(end, ink) - distance(first, ink);
      if (support > strongest) {
        strongest = support;
        const far = read(4 * dx, 4 * dy);
        const body = [first, ink, end];
        if (far && distance(far, end) < .24 * contrast) body.push(far);
        const channel = i => body.map(rgb => rgb[i]).sort((a, b) => a - b)[body.length >> 1];
        result = { r: channel(0), g: channel(1), b: channel(2), detailDirection: { x: dx, y: dy } };
      }
    }
    return result;
  }

  // Use the nearest-nine medoid on ordinary surfaces and isolated JPEG noise.
  // At a thin tip, the surrounding paint can win that vote despite a continuous
  // stroke that runs through the click. Only its connected source samples vote.
  function sampleRecolorColor(d, W, H, x, y, canUsePixel) {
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
        if (d[k + 3] < 8 || !canUsePixel(row + xx)) continue;
        const dr = d[k] - cr, dg = d[k + 1] - cg, db = d[k + 2] - cb;
        list.push({ x: xx, y: yy, r: d[k], g: d[k + 1], b: d[k + 2], dist: dr * dr + dg * dg + db * db });
      }
    }
    if (!list.length) return null;
    list.sort(function (a, b) { return a.dist - b.dist; });
    let best = recolorMedoid(list.slice(0, 9));
    if (best.dist > 3 * 12 ** 2) {
      const withinStroke = Math.min(3 * 30 ** 2, best.dist / 4);
      const available = list.filter(s => s.dist <= withinStroke);
      const connected = [available.find(s => s.x === x && s.y === y)];
      for (let at = 0; at < connected.length; at++) {
        const a = connected[at];
        for (const b of available) {
          if (!connected.includes(b) && Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1) connected.push(b);
        }
      }
      // A single pixel or a 2×2 compression fleck has no three-pixel span.
      if (connected.some(a => connected.some(b => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) >= 2))) {
        best = recolorMedoid(connected);
      }
    }
    if (Math.min(cr, cg, cb, best.r, best.g, best.b) >= 248 && canUsePixel(y * W + x)) {
      const reflection = sampleRecolorReflection(d, W, H, x, y, canUsePixel);
      if (reflection) return reflection;
    }
    if (list[list.length - 1].dist > 75 ** 2 && canUsePixel(y * W + x)) {
      const tip = sampleRecolorStrokeTip(d, W, H, x, y, canUsePixel, [cr,cg,cb], [best.r,best.g,best.b]);
      if (tip) return tip;
    }
    return { r: best.r, g: best.g, b: best.b };
  }

  function recolorSelectionSeed(seed) {
    // A reflection reference is only a source-colour hint. The propagation
    // frontier must always start at the pixel the user clicked.
    const { anchor, ...selection } = seed || {};
    return selection;
  }

  function sampleRecolorAt(ix, iy, additive, pointer) {
    if (!insideWorkImage(ix, iy)) return;
    closeAppliedRepair();
    const frozen = S.recolor.frozen;
    // Complete each accepted append before measuring the next click's change. A new
    // ordinary pick replaces the seed array and invalidates any queued additions.
    if (additive && !frozen && S.recolor.maskPending && pendingAutoSelection) {
      const seeds = S.recolor.seeds;
      return pendingAutoSelection.then(result => {
        if (result && seeds === S.recolor.seeds && S.tool === 'recolor') return sampleRecolorAt(ix, iy, true, pointer);
      });
    }
    const resumePreview = additive && S.recolor.scope === 'local' && S.recolor.previewOn;
    if (!S.img || S.processing || !S.recolorImage ||
        (frozen && (!additive || S.recolor.scope !== 'local' || S.drag))) return;
    const x = workPixel(ix), y = workPixel(iy);
    if (recolorRestricted() && !recolorSearchRegion()?.[y * S.W + x]) {
      const hint = S.selMask ? '请点击框选范围内的漆面取色' : '请先用矩形区域或套索区域框选，再点击需要换色的漆面';
      setRecolorStatus(hint, 'warn');
      updateRecolorUI();
      toast(hint);
      return;
    }
    const p = y * S.W + x, k = p * 4;
    const d = S.srcData.data;
    if (!recolorPickAllowed(p, !additive)) {
      setRecolorStatus('这里已受保护，当前选区已保留', 'warn');
      updateRecolorUI();
      return;
    }
    if (d[k + 3] < 8) {
      toast('该位置是透明像素，请换一个位置取色');
      return;
    }

    const sampled = sampleRecolorColor(d, S.W, S.H, x, y, p => recolorPickAllowed(p, !additive));
    if (!sampled) {
      toast('该位置无法取色，请换一个位置');
      return;
    }
    const hadShiftSeeds = !!(additive && S.recolor.seeds.length);
    const rect = view.getBoundingClientRect();
    // Clear the old canvas immediately when it contains a different selection or loupe.
    const repaint = !!(S.recolor.count || S.recolor.previewOn || S.recolor.picking ||
      S.recolor.debug?.seed || S.renderMode !== '3d');
    if (!additive) { S.recolor.exclusionMask = null; photoPartDraft = null; showMaskOverPaint = false; }
    const seed = { x, y, target: recolorPack(sampled.r, sampled.g, sampled.b) };
    if (sampled.anchor) seed.sampleAnchor = sampled.anchor;
    if (sampled.detailDirection) seed.detailDirection = sampled.detailDirection;
    const samePoint = p => p.x === x && p.y === y;
    if (additive && S.recolor.seeds.some(samePoint)) {
      noteEmptyAddition();
      updateRecolorUI();
      return;
    }
    let addition = null;
    if (frozen) {
      if (repairPicks.some(pick => samePoint(pick.seed))) return;
    } else if (!additive || !S.recolor.seeds.length || S.recolor.target == null) {
      clearAutoCorrections();
      S.recolor.seeds = [seed];
      S.recolor.target = seed.target;
    } else {
      addition = startAutomaticAddition({ seed, bytes: 64 });
      S.recolor.seeds.push(seed);
    }
    // Re-picking and appending can change which material this operation denotes.
    paintLightAnchor = null;
    S.recolor.targetHex = rgbToHex(S.recolor.target);
    const debug = {
      client: pointer && Number.isFinite(pointer.clientX) && Number.isFinite(pointer.clientY)
        ? { x: pointer.clientX, y: pointer.clientY } : null,
      canvasRect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      zoom: S.zoom, panX: S.panX, panY: S.panY,
      image: { x: x, y: y },
      seed: { x: x, y: y },
      scope: S.recolor.scope,
      anchor: sampled.anchor ? { x: sampled.anchor.x, y: sampled.anchor.y } : null,
      wholePart: false,
      hadShiftSeeds: hadShiftSeeds,
      targetRGB: [sampled.r, sampled.g, sampled.b],
      centerHex: rgbToHex(recolorPack(d[k],d[k+1],d[k+2])),
      targetHex: rgbToHex(seed.target),
      counts: { core: null, holes: null, edge: null, final: null },
      trace: null,
      status: '等待范围计算'
    };
    if (frozen) {
      repairPicks.push({ seed, debug });
      if (repairPicks.length === 1) return appendToRepairedSelection(resumePreview);
      return;
    }
    S.recolor.debug = debug;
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
    return refreshRecolorSelection({ hex: debug.targetHex, repaint }, addition);
  }

  function positionPickFeedback() {
    const seed = S.recolor.debug?.seed;
    if (!seed) return;
    const x = S.panX + (seed.x + .5) * S.zoom, y = S.panY + (seed.y + .5) * S.zoom;
    const marker = el.pickFeedback;
    marker.style.transform = 'translate(' + x + 'px,' + y + 'px)';
    marker.classList.toggle('flip-x', x > viewW - 145);
    marker.classList.toggle('flip-y', y < 34);
  }

  function recolorRangeOptions(seeds, exclusionMask, target = S.recolor.target) {
    writableRepairMaterials.delete(S.recolor.materialWeights);
    return {
      target, seeds: seeds.map(recolorSelectionSeed),
      includeBackground: S.recolor.scope === 'global' && S.recolor.includeBackground,
      photoBackgroundEdits: S.recolor.backgroundEdits,
      tolerance: S.recolor.tolerance, coverage: S.recolor.coverage,
      ...S.recolor.thresholds,
      edgeExpand: S.recolor.edgeExpand,
      materialWeights: S.recolor.materialWeights,
      materialReferenceY: S.recolor.materialReferenceY, exclusionMask,
      scope: S.recolor.scope, restrict: recolorRestricted(), regionMask: recolorSearchRegion(),
      labels: S.labels, backgroundMask: S.regionCount > 0 ? S.bgMask : null,
      preciseSelection: S.recolor.preciseSelection,
      debugTrace: el.recolorAdvanced.open, autoEdgeBand: true, allowGradualShading: true, localBoundaryModel: true
    };
  }

  function refreshRecolorSelection(pick = null, addition = null) {
    if (addition) comparingAdditions.add(addition);
    const job = rebuildRecolorSelection(pick, addition).finally(() => {
      comparingAdditions.delete(addition);
      if (pendingAutoSelection === job) pendingAutoSelection = null;
    });
    pendingAutoSelection = job;
    return job;
  }

  async function rebuildRecolorSelection(pick, addition) {
    if (S.recolor.frozen) return;
    if (!addition) clearAdditionFeedback();
    // Rebuild from the original seeds so edge repair gets the same rejected
    // boundary information as the core, even when only the edge tier changed.
    S.recolor.coreWeights = null;
    invalidateRecolorWork(false);
    const id = recolorRequest, version = recolorImageVersion, image = S.recolorImage, generation = loadGen;
    const started = performance.now();
    clearTimeout(recolorRebuildTimer);
    recolorRebuildTimer = 0;
    clearRecolorPreviewLayers();
    // Keep committed material/history, release the superseded candidate before budgeting the next one.
    recolorPaint = null;
    S.recolor.pendingMaterialWeights = S.recolor.weights = S.recolor.diagnostics = null;
    S.recolor.pendingMaterialCount = S.recolor.count = 0;
    selectionDiagnosticsInputs = [];
    clearRecolorOutline();
    if (!S.img || S.processing || S.recolor.target == null || !image || !S.recolor.seeds.length) {
      S.recolor.maskPending = false; updateRecolorUI(); return;
    }
    if (recolorRestricted() && !S.selMask) {
      S.recolor.maskPending = false;
      S.recolor.weights = null; S.recolor.count = 0; S.recolor.diagnostics = null;
      clearRecolorOutline();
      setRecolorStatus(S.recolor.scope === 'region'
        ? '请先用矩形区域或套索区域框选，再点击需要换色的漆面'
        : '已开启「限定在当前选区」：请先框选区域', 'warn'); updateRecolorUI(); requestRender(); return;
    }
    S.recolor.maskPending = true;
    if (S.recolor.debug) {
      const seed = S.recolor.seeds.at(-1);
      S.recolor.debug.scope = S.recolor.scope;
      S.recolor.debug.seed = seed ? { x: seed.x, y: seed.y } : null;
      S.recolor.debug.wholePart = !!seed?.wholePart;
      S.recolor.debug.status = '正在计算';
      S.recolor.debug.counts = { core: null, holes: null, edge: null, final: null };
    }
    setRecolorStatus(S.recolor.scope === 'local'
      ? S.recolor.seeds.at(-1).wholePart ? '正在检查同一块装甲的相邻漆面…' : '正在计算当前漆面范围…'
      : '正在计算同色范围…');
    if (pick) {
      const marker = el.pickFeedback;
      marker.firstElementChild.textContent = pick.hex.toUpperCase() + ' · 正在选区';
      marker.style.setProperty('--sample-color', pick.hex);
      positionPickFeedback();
      marker.hidden = false;
    }
    updateRecolorUI();
    if (!pick || pick.repaint) requestRender();
    S.recolor.timings.feedbackMs = performance.now() - started;
    // Let the browser paint the sampled swatch and pending controls before cloning image data.
    await new Promise(function (resolve) { requestAnimationFrame(function () {
      if (id === recolorRequest) S.recolor.timings.feedbackFrameMs = performance.now() - started;
      setTimeout(resolve, 0);
    }); });
    if (id !== recolorRequest || version !== recolorImageVersion || generation !== loadGen) return;
    let result;
    try { result = await computeRecolorRange(recolorRangeOptions(S.recolor.seeds, S.recolor.exclusionMask), id, version); } catch (error) {
      if (id === recolorRequest) { S.recolor.maskPending = false; setRecolorStatus('范围计算失败，请重新取色：' + error.message, 'warn'); updateRecolorUI(); }
      return;
    }
    const stale = () => id !== recolorRequest || version !== recolorImageVersion || generation !== loadGen ||
      image !== S.recolorImage || S.processing || S.recolor.frozen;
    if (stale()) return;
    if (!result) { S.recolor.maskPending = false; updateRecolorUI(); return; }
    let change;
    if (S.recolor.scope === 'local') restoreSelectionEdges(result);
    if (addition) {
      change = await measureAutomaticAddition(addition, result, stale);
      if (!change || stale()) {
        // measureAutomaticAddition returns null when stale() fires inside its
        // tile loop, and stale() can also turn true while measuring. Either
        // way this was the only return after maskPending=true that did not
        // clear it. Only clear when this job is still the current one, so a
        // newer rebuild that superseded us keeps its own pending flag.
        if (id === recolorRequest) { S.recolor.maskPending = false; updateRecolorUI(); }
        return;
      }
    }
    const field = key => ColorRangeRecolor.peekRangeMap ? ColorRangeRecolor.peekRangeMap(result, key) : result[key];
    const weights = field('weights');
    const sparseOverlay = preparedRangeOverlays.get(result);
    preparedRangeOverlays.delete(result);
    adoptRecolorField(S.recolor, 'weights', weights);
    S.recolor.count = result.count;
    if (weights && result.activeTiles) previewCoverage.set(weights, {
      tiles: result.activeTiles, bounds: result.diagnostics.bbox
    });
    adoptRecolorField(S.recolor, 'coreWeights', field('coreWeights'));
    adoptRecolorField(S.recolor, 'pendingMaterialWeights', field('materialWeights'));
    S.recolor.pendingMaterialCount = result.materialCount || 0;
    S.recolor.paintReferenceY = result.paintReferenceY;
    recolorPaint = {};
    adoptRecolorField(recolorPaint, 'weights', weights);
    adoptRecolorField(recolorPaint, 'faceIds', field('faceIds'));
    adoptRecolorField(recolorPaint, 'references', field('paintReferences'));
    adoptRecolorField(recolorPaint, 'edgeSamples', field('edgeSamples'));
    S.recolor.diagnostics = result.diagnostics;
    if (S.recolor.debug) {
      const seed = S.recolor.seeds.at(-1);
      S.recolor.debug.scope = S.recolor.scope;
      S.recolor.debug.seed = seed ? { x: seed.x, y: seed.y } : null;
      S.recolor.debug.wholePart = !!seed?.wholePart;
      S.recolor.debug.counts = {
        core: result.coreCount == null ? null : result.coreCount,
        holes: result.holeCount == null ? null : result.holeCount,
        edge: result.edgeCount == null ? null : result.edgeCount,
        final: result.count == null ? null : result.count
      };
      S.recolor.debug.trace = result.trace || null;
      S.recolor.debug.status = result.reason || (result.count ? '已就绪' : '范围为空');
    }
    selectionDiagnosticsInputs = [weights, S.labels, S.bgMask, recolorSearchRegion()];
    S.recolorOutline = result.outline; S.recolorOutlineCount = result.outline ? result.outline.length / 4 : 0;
    S.recolorRangeOverlay = null;
    if (sparseOverlay?.protection === photoProtectionRevision) adoptRecolorField(S, 'recolorRangeOverlay', sparseOverlay.overlay);
    else if (result.count) updateRecolorRangeOverlay(result.diagnostics?.bbox, result.rangeOverlay);
    S.recolor.maskPending = false;
    S.recolor.limited = !!result.limited;
    S.recolor.timings.readyMs = performance.now() - started;
    const rangeLabel = recolorScopeLabel() + ' · 已标记 ' +
      result.count.toLocaleString() + ' px' + (recolorRestricted() ? '（限当前选区）' : '');
    if (result.reason === 'no-region') setRecolorStatus('请先用矩形区域或套索区域框选，再点击需要换色的漆面', 'warn');
    else if (!result.count) {
      const seed = S.recolor.seeds.at(-1);
      const protectedSeed = seed && photoBackgroundCache?.map?.reliable &&
        !(S.recolor.scope === 'global' && S.recolor.includeBackground) &&
        ColorRangeRecolor.photoBackgroundClass(photoBackgroundCache.map, seed.x, seed.y, S.recolor.backgroundEdits) === 2;
      setRecolorStatus(protectedSeed ? '点击处受到背景保护。若这里是零件，可在高级设置使用「保留零件」。'
        : '未找到匹配颜色，请重新取色或适当调整容差', 'warn');
    }
    else if (S.recolor.limited) setRecolorStatus(rangeLabel + ' · 范围已收紧，可在「修正选区」补选或擦除', 'warn');
    else setRecolorStatus(rangeLabel + (S.recolor.scope === 'local'
      ? ' · 漏选可加到选区，串色可从选区减去'
      : ' · 可进入「修正选区」核对后预览、应用'));
    if (addition) {
      if (change.added || change.stronger || change.slight) {
        recordAutoCorrection(addition.step);
        publishAddition(change, addition.step);
      } else {
        if (addition.step.expandedSeed) delete addition.step.expandedSeed.wholePart;
        else S.recolor.seeds.pop();
        noteEmptyAddition();
      }
    }
    updateRecolorUI(); requestRender();
    markPhotoTrialChanged();
    await previewCorrectedRange();
    return result;
  }

  function liveRecolorReady() {
    const r = S.recolor;
    return usesRecolorDraft() && S.renderMode === '3d' && !S.processing && !S.restoreInProgress &&
      !S.transparent && !appliedRepairMode && !r.backgroundMode && !correctionIntent &&
      !r.maskPending && !!r.count && !!recolorWeightKey();
  }

  function previewCorrectedRange() {
    if (liveRecolorReady()) return renderRecolorPreview();
  }

  function clearRecolorCorrection() {
    correctionIntent = '';
    removalProposal = null;
  }

  function clearRecolorAddedPoints() {
    const r = S.recolor;
    if (r.frozen || r.maskPending || r.seeds.length < 2 || S.processing || S.drag) return;
    const [first, ...removed] = r.seeds;
    const keep = step => !removed.includes(step.seed) && !removed.includes(step.expandedSeed);
    for (const history of [autoUndo, autoRedo]) {
      for (let i = history.length - 1; i >= 0; i--) if (!keep(history[i])) {
        autoCorrectionBytes -= history[i].bytes;
        history.splice(i, 1);
      }
    }
    r.seeds = [first];
    paintLightAnchor = null;
    clearRecolorCorrection();
    return refreshRecolorSelection();
  }

  function setRecolorRepairErase(erase) {
    straightRepairAnchor = null;
    S.recolor.repairErase = erase;
    markPhotoTrialChanged();
    updateRecolorBar(); requestRender();
  }

  function cancelRecolorCorrection() {
    clearRecolorCorrection();
    setRecolorStatus(S.recolor.previewOn ? '已保留当前试色，可继续修正或应用' : '已保留当前选区，可继续修正或预览');
    updateRecolorUI(); applyCursor(); requestRender();
  }

  function startRecolorCorrection(intent) {
    const r = S.recolor;
    if (r.scope !== 'local' || !r.count || S.processing || r.maskPending || S.drag) return;
    if (correctionIntent === intent) return cancelRecolorCorrection();
    clearRecolorCorrection();
    cancelBackgroundMode();
    r.mode = 'pick';
    r.picking = r.excluding = false;
    correctionIntent = intent;
    el.correctionHint.textContent = intent === 'append' ? '点击漏选的漆面，保留已选部分。'
      : '点击误选的零件，先查看准备减去的范围。';
    updateRecolorUI(); applyCursor(); requestRender();
  }

  function inspectRecolorRemoval(point) {
    removalProposal = null;
    const r = S.recolor, weights = r.weights;
    const seed = r.seeds[0];
    // The existing advanced exclusion can intentionally remove the sampled
    // component. Require a click on the original seed itself and confirmation.
    const original = correctionIntent === 'exclude' && seed &&
      Math.floor(point.x) === seed.x && Math.floor(point.y) === seed.y;
    const proposal = original ? RecolorSubtract.componentAt(weights, S.W, S.H, point)
      : RecolorSubtract.propose(weights, S.srcData.data, S.W, S.H, seed, point);
    if (proposal) {
      const { minX, minY, maxX, maxY } = proposal.bbox;
      const canvas = makeCanvas(maxX - minX + 1, maxY - minY + 1);
      const ctx = canvas.getContext('2d');
      const patch = ctx.createImageData(canvas.width, canvas.height);
      const pixels = new Uint32Array(patch.data.buffer);
      const orange = new Uint32Array(Uint8Array.of(248, 110, 34, 190).buffer)[0];
      for (const p of proposal.indices) {
        pixels[(Math.floor(p / S.W) - minY) * canvas.width + p % S.W - minX] = orange;
      }
      ctx.putImageData(patch, 0, 0);
      removalProposal = { indices: proposal.indices, canvas, minX, minY, key: recolorWeightKey() };
      el.correctionHint.textContent = (original ? '橙色包含最初取色点，将排除整个色块' : '橙色部分将从选区减去') +
        '（' + proposal.indices.length.toLocaleString() + ' px）。' +
        (r.previewOn ? '其余部分保留当前试色。' : '蓝色部分保留。');
    } else {
      el.correctionHint.textContent = weights[Math.floor(point.y) * S.W + Math.floor(point.x)]
        ? '无法安全分开，已保留选区。可点别处，或用笔擦除选区。'
        : '这里未被选中。请点有覆盖的误选部位。';
    }
    updateRecolorUI(); requestRender();
  }

  function confirmRecolorRemoval() {
    if (!removalProposal || removalProposal.key !== recolorWeightKey() || S.recolor.maskPending || S.processing) return;
    const indices = removalProposal.indices;
    const exclude = correctionIntent === 'exclude';
    clearRecolorCorrection();
    if (exclude) {
      if (!S.recolor.exclusionMask) S.recolor.exclusionMask = new Uint8Array(S.W * S.H);
      for (const p of indices) S.recolor.exclusionMask[p] = 1;
      exclusionRevision++;
      recordRecolorExclusion(indices);
      return refreshRecolorSelection();
    }
    const removed = applyRecolorRepairRemoval(indices);
    setRecolorStatus('已从选区减去 ' + removed.toLocaleString() + ' px。可预览、继续擦除或撤销本次减选。');
    updateRecolorUI(); applyCursor(); requestRender();
    if (removed) return previewCorrectedRange();
  }

  function excludeCurrentRecolorComponent(x, y) {
    if (S.recolor.scope === 'local') return startRecolorCorrection('exclude');
    if (!recolorWeightKey() || !S.recolor.count || S.processing || S.recolor.maskPending || S.recolor.frozen) return;
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      cancelBackgroundMode();
      if (S.tool !== 'recolor') setTool('recolor');
      S.recolor.excluding = true;
      S.recolor.picking = false;
      setRecolorStatus('点击覆盖内要排除的小区域，Esc 取消');
      updateRecolorUI();
      applyCursor();
      return;
    }
    const p = (y | 0) * S.W + (x | 0);
    if (x < 0 || y < 0 || x >= S.W || y >= S.H || !S.recolor.weights[p]) {
      setRecolorStatus('请点击覆盖内要排除的小区域', 'warn');
      return;
    }
    S.recolor.excluding = false;
    clearRecolorPreviewLayers();
    clearRecolorOutline();
    const previous = S.recolor.weights;
    S.recolor.weights = ColorRangeRecolor.excludeComponent(previous, S.W, S.H, x, y);
    exclusionRevision++;
    if (!S.recolor.exclusionMask) S.recolor.exclusionMask = new Uint8Array(S.W*S.H);
    for(let p=0;p<previous.length;p++) if(previous[p]&&!S.recolor.weights[p]) S.recolor.exclusionMask[p]=1;
    S.recolor.count = getCurrentDiagnostics().selection.count;
    syncRecolorMaterialMask();
    updateRecolorRangeOverlay();
    if (!S.recolor.count) setRecolorStatus('已排除当前区域：颜色范围为空，请重新取色', 'warn');
    else setRecolorStatus('已排除当前区域，可继续调整范围或重新取色');
    updateRecolorUI();
    requestRender();
    return refreshRecolorSelection();
  }

  function resampleRecolorSelection() {
    startRecolorPick();
  }

  function scheduleRecolorPreview(delay) {
    ++recolorPreviewRequest;
    if (recolorPreviewTimer) return;
    recolorPreviewTimer = setTimeout(function () {
      recolorPreviewTimer = 0;
      previewCorrectedRange();
    }, delay ?? 16);
  }

  function scheduleRecolorRebuild(delay) {
    if (S.recolor.frozen) return;
    S.recolor.coreWeights = null;
    invalidateRecolorWork(false);
    S.recolor.maskPending = true;
    updateRecolorUI();
    // Sample the latest controls at a fixed deadline, even if input keeps arriving.
    if (recolorRebuildTimer && delay) return;
    clearTimeout(recolorRebuildTimer);
    recolorRebuildTimer = setTimeout(() => {
      recolorRebuildTimer = 0;
      refreshRecolorSelection();
    }, delay);
  }

  /* 颜色变化 / 选区变化后，局部重新计算 Color Range Selection */
  function onRecolorRegionChanged() {
    if (S.recolor.target == null) return;
    finishRecolorRepair();
    clearRecolorPreviewLayers();
    clearRecolorOutline();
    S.recolor.weights = null; S.recolor.count = 0; S.recolor.diagnostics = null;
    scheduleRecolorRebuild(0);
  }

  function drawRecolorRangeOverlay() {
    if (recolorOverlayVisible()) {
      const overlay = peekRecolorField(S, 'recolorRangeOverlay');
      if (overlay.draw) overlay.draw(vctx, S.panX, S.panY, S.zoom);
      else vctx.drawImage(overlay, S.panX, S.panY, S.W * S.zoom, S.H * S.zoom);
    }
    if (S.tool === 'recolor' && removalProposal) {
      const { canvas, minX, minY } = removalProposal;
      vctx.drawImage(canvas, S.panX + minX * S.zoom, S.panY + minY * S.zoom,
        canvas.width * S.zoom, canvas.height * S.zoom);
    }
  }

  // The inspection tiles live above the view, outside the paint and export canvases.
  // Only tiles containing a visible change get allocated, including on widely separated parts.
  function newSelectionAddition() {
    return { tiles: new Map(), added: 0, stronger: 0, slight: 0 };
  }

  function markSelectionAddition(change, p, before, after) {
    before = protectedWeight(p, before);
    after = protectedWeight(p, after);
    if (after <= before) return;
    if (!before) change.added++;
    else if (after - before >= 32) change.stronger++;
    else { change.slight++; return; }
    const y = Math.floor(p / S.W), x = p - y * S.W, left = x & ~63, top = y & ~63;
    const id = top * S.W + left;
    let tile = change.tiles.get(id);
    if (!tile) {
      tile = { left, top, image: new ImageData(Math.min(64, S.W - left), Math.min(64, S.H - top)) };
      change.tiles.set(id, tile);
    }
    const rgba = tile.image.data, k = ((y - top) * tile.image.width + x - left) * 4;
    rgba[k] = before ? 104 : 255;
    rgba[k + 1] = before ? 240 : 194;
    rgba[k + 2] = before ? 184 : 34;
    rgba[k + 3] = before ? 110 : 56 + Math.round(after * .55);
  }

  function startAutomaticAddition(step) {
    const before = recolorWeightKey();
    return { step, before, coverage: previewCoverage.get(before), paint: recolorPaint };
  }

  function automaticEdgeContext() {
    const r = S.recolor;
    return [recolorToleranceKey(), r.preciseSelection, r.coverage, r.edgeExpand, recolorRestricted(), recolorArrayId(recolorSearchRegion()),
      recolorArrayId(r.backgroundEdits), recolorArrayId(r.materialWeights)].join('/');
  }

  // A wider flood may classify a few existing antialiased edge pixels differently.
  // Keep their original sample and weight with the seed that added the new area.
  // Redo can thus rebuild the same automatic selection without retaining full frames.
  function applyRetainedEdges(result, samples) {
    const r = S.recolor, tiles = new Set(result.activeTiles);
    for (let i = 0; i < samples.length; i += 5) {
      const p = samples[i], weight = samples[i+1];
      if (result.weights[p] >= weight || r.exclusionMask?.[p]) continue;
      if (!result.weights[p]) {
        result.count++; result.diagnostics.count++;
        const x = p % S.W, y = Math.floor(p / S.W);
        result.diagnostics.bbox = unionBounds(result.diagnostics.bbox, {x0:x, y0:y, x1:x, y1:y});
        tiles.add((y >>> 8) * Math.ceil(S.W / previewTileSize) + (x >>> 8));
      }
      if (!result.materialWeights[p]) result.materialCount++;
      result.materialWeights[p] = Math.max(result.materialWeights[p], weight);
      result.weights[p] = weight;
      if (result.paintReferences) result.paintReferences[p] = samples[i+2];
      if (result.faceIds) result.faceIds[p] = samples[i+3];
      if (samples[i+4] && !result.edgeSamples) result.edgeSamples = new Uint32Array(result.weights.length);
      if (result.edgeSamples) result.edgeSamples[p] = samples[i+4];
    }
    result.activeTiles = Array.from(tiles);
    result.rangeOverlay = null; // draw from the corrected weights
    result.outline = null;
  }

  function restoreSelectionEdges(result) {
    const context = automaticEdgeContext();
    for (const seed of S.recolor.seeds) {
      const edges = retainedSelectionEdges.get(seed);
      if (!edges) continue;
      for (const entry of [edges.pick, seed.wholePart && edges.expand])
        if (entry && entry.context === context) applyRetainedEdges(result, entry.samples);
    }
  }

  async function measureAutomaticAddition(addition, result, stale) {
    const change = newSelectionAddition(), retained = [];
    const oldMap = addition.before, newMap = ColorRangeRecolor.peekRangeMap(result, 'weights');
    const before = oldMap?.get ? p => oldMap.get(p) : p => oldMap?.[p] || 0;
    const after = newMap?.get ? p => newMap.get(p) : p => newMap?.[p] || 0;
    const bounds = unionBounds(addition.coverage?.bounds, result.diagnostics?.bbox);
    if (!bounds) return change;
    const tiles = new Set([...(result.activeTiles || []), ...(addition.coverage?.tiles || [])]);
    let slice = performance.now();
    for (const tile of tiles) {
      const box = tileBounds(tile, bounds);
      for (let y = box.y0; y <= box.y1; y++) {
        for (let p = y * S.W + box.x0, end = y * S.W + box.x1; p <= end; p++) {
          const prior = before(p), next = after(p);
          if (prior > next && S.recolor.scope === 'local') {
            const paint = addition.paint;
            retained.push(p, prior, paint?.references?.[p] || 0, paint?.faceIds?.[p] || 0, paint?.edgeSamples?.[p] || 0);
          }
          markSelectionAddition(change, p, prior, next);
        }
        if ((y & 15) === 15 && performance.now() - slice >= 7) {
          await new Promise(resolve => setTimeout(resolve, 0));
          if (stale()) return null;
          slice = performance.now();
        }
      }
    }
    if (retained.length) {
      const {step} = addition, seed = step.expandedSeed || step.seed;
      const edges = retainedSelectionEdges.get(seed) || {};
      const samples = Uint32Array.from(retained);
      edges[step.expandedSeed ? 'expand' : 'pick'] = {context: automaticEdgeContext(), samples};
      retainedSelectionEdges.set(seed, edges);
      step.bytes += samples.byteLength;
      applyRetainedEdges(result, samples);
    }
    return change;
  }

  function hideAdditionOverlay() {
    additionAnimation?.cancel();
    additionAnimation = null;
    additionOverlay.hidden = true;
  }

  function clearAdditionFeedback() {
    hideAdditionOverlay();
    additionOverlay.replaceChildren();
    lastAddition = null;
    additionEmpty = false;
  }

  function noteEmptyAddition() {
    hideAdditionOverlay();
    additionEmpty = true;
    setRecolorStatus('这次没有新增范围，已保留之前的选区。');
  }

  function positionAdditionOverlay() {
    additionOverlay.hidden = !['recolor','pan'].includes(S.tool) || compareActive() || !!variantPress?.frame || S.recolor.previewOn;
    additionOverlay.style.transform = 'translate(' + S.panX + 'px,' + S.panY + 'px) scale(' + S.zoom + ')';
  }

  function flashAddition() {
    hideAdditionOverlay();
    if (!lastAddition || !additionOverlay.childElementCount) return;
    positionAdditionOverlay();
    additionAnimation = additionOverlay.animate([{ opacity: 1 }, { opacity: 1, offset: .85 }, { opacity: 0 }],
      { duration: 3600 });
    additionAnimation.onfinish = hideAdditionOverlay;
  }

  function publishAddition(change, step) {
    clearAdditionFeedback();
    const fragment = document.createDocumentFragment();
    for (const {left, top, image} of change.tiles.values()) {
      const canvas = makeCanvas(image.width, image.height);
      canvas.style.left = left + 'px';
      canvas.style.top = top + 'px';
      canvas.getContext('2d').putImageData(image, 0, 0);
      fragment.append(canvas);
    }
    additionOverlay.append(fragment);
    const summary = ['黄色新增 ' + change.added.toLocaleString() + ' px'];
    if (change.stronger) summary.push('薄荷绿增强 ' + change.stronger.toLocaleString() + ' px');
    if (change.slight) summary.push('轻微增强 ' + change.slight.toLocaleString() + ' px');
    lastAddition = { step, label: summary.join(' · ') };
    flashAddition();
  }

  function updateAdditionControls() {
    const r = S.recolor;
    const current = lastAddition && lastAddition.step === (r.frozen ? repairUndo : autoUndo).at(-1);
    const show = (current || additionEmpty) && r.count && !r.maskPending && !correctionIntent;
    $('#recolorAdditionGuide').hidden = !show;
    if (!show) return;
    $('#recolorAdditionHint').textContent = additionEmpty ? '这次没有新增范围' : lastAddition.label;
    const inspect = $('#recolorShowAddition'), undoAddition = $('#recolorUndoAddition');
    inspect.hidden = !current || !additionOverlay.childElementCount;
    undoAddition.hidden = !current;
    inspect.textContent = additionEmpty ? '查看上次新增' : '查看本次新增';
    undoAddition.textContent = additionEmpty ? '撤回上次加选' : '撤回本次加选';
    inspect.disabled = undoAddition.disabled = !!S.drag || S.processing;
  }

  // The diagnostic colours live on a display-only canvas. On a mark or undo,
  // restore the affected rectangle from the original classes and replay its intersecting marks.
  function paintBackgroundRect(overlay, x0, y0, x1, y1) {
    const width = x1 - x0 + 1, height = y1 - y0 + 1;
    const ctx = overlay.canvas.getContext('2d'), patch = ctx.createImageData(width, height);
    const pixels = new Uint32Array(patch.data.buffer);
    const colours = overlay.colours;
    for (let row = 0; row < height; row++) {
      const offset = (row + y0) * S.W + x0;
      for (let col = 0; col < width; col++)
        pixels[row * width + col] = colours[overlay.map.classes[offset + col]];
    }
    for (const { kind, x, y, radius } of S.recolor.backgroundEdits) {
      if (x + radius < x0 || x - radius > x1 || y + radius < y0 || y - radius > y1) continue;
      const colour = colours[kind === 'keep' ? 0 : 2];
      for (let py = Math.max(y0, y - radius); py <= Math.min(y1, y + radius); py++) {
        const span = Math.floor(Math.sqrt(radius * radius - (py - y) ** 2));
        const start = Math.max(x0, x - span), end = Math.min(x1, x + span);
        if (start <= end) {
          const row = (py - y0) * width - x0;
          pixels.fill(colour, row + start, row + end + 1);
        }
      }
    }
    ctx.putImageData(patch, x0, y0);
  }

  async function loadBackgroundOverlay() {
    const generation = loadGen;
    try {
      const map = await getPhotoBackgroundForView();
      if (generation !== loadGen || !S.recolor.showBackground || photoOverlay) return;
      if (!map) throw new Error('本图的背景标记暂不可用');
      if (!canAllocateProjectBytes(S.W * (S.H + 64) * 4)) throw new Error('显示背景保护需要更多内存');
      // RGBA bytes in native order, including on big-endian clients.
      const colours = new Uint32Array(Uint8Array.of(0,0,0,0, 244,174,56,100, 171,128,237,142).buffer);
      const overlay = photoOverlay = { map, colours, canvas: makeCanvas(S.W, S.H) };
      for (let y = 0; y < S.H; y += 64) {
        if (photoOverlay !== overlay) return;
        paintBackgroundRect(overlay, 0, y, S.W - 1, Math.min(S.H - 1, y + 63));
        if ((y + 64) % 256 === 0) await new Promise(resolve => setTimeout(resolve, 0));
      }
      updateRecolorUI(); requestRender();
    } catch (error) {
      if (generation !== loadGen || !S.recolor.showBackground) return;
      S.recolor.showBackground = false;
      photoOverlay = null;
      updateRecolorUI(); toast(error.message || '无法显示背景保护');
    }
  }

  function drawPhotoBackground() {
    if (S.tool !== 'recolor') return;
    if (S.recolor.showBackground && photoOverlay && !S.recolor.previewOn)
      vctx.drawImage(photoOverlay.canvas, S.panX, S.panY, S.W * S.zoom, S.H * S.zoom);
    if (S.drag?.type !== 'backgroundEdit') return;
    vctx.save();
    vctx.fillStyle = S.recolor.backgroundMode === 'keep' ? 'rgba(72,219,160,.65)' : 'rgba(171,128,237,.75)';
    vctx.beginPath();
    for (const {x, y, radius} of S.drag.marks) {
      const cx = S.panX + (x + .5) * S.zoom, cy = S.panY + (y + .5) * S.zoom;
      vctx.moveTo(cx + radius * S.zoom, cy);
      vctx.arc(cx, cy, radius * S.zoom, 0, 2 * Math.PI);
    }
    vctx.fill(); vctx.restore();
  }

  function cancelBackgroundMode() {
    if (S.drag?.type === 'backgroundEdit') {
      const pointerId = S.drag.pointerId;
      S.drag = null;
      if (view.hasPointerCapture(pointerId)) view.releasePointerCapture(pointerId);
    }
    S.recolor.backgroundMode = '';
  }

  function toggleBackgroundMode(kind) {
    if (!S.img || S.processing || S.recolor.frozen) return;
    const active = S.recolor.backgroundMode === kind;
    setRecolorMode('pick');
    if (!active) S.recolor.backgroundMode = kind;
    updateRecolorUI(); applyCursor(); requestRender();
  }

  function backgroundRadius(kind) {
    return clamp(Math.round(Math.min(S.W, S.H) * (kind === 'protect' ? .016 : .008)), 2, 22);
  }

  function addBackgroundPoint(pt) {
    const drag = S.drag, kind = S.recolor.backgroundMode, radius = backgroundRadius(kind);
    if (pt.x < 0 || pt.x >= S.W || pt.y < 0 || pt.y >= S.H) { drag.last = null; return; }
    const x = Math.floor(pt.x), y = Math.floor(pt.y), last = drag.last;
    if (kind === 'protect' && drag.marks.length) return;
    const distance = last ? Math.hypot(x - last.x, y - last.y) : 0;
    if (last && distance < Math.max(1, radius / 2)) return;
    const steps = Math.max(1, Math.ceil(distance / radius));
    for (let i = 1; i <= steps; i++)
      drag.marks.push({ kind, x: last ? Math.round(last.x + (x - last.x) * i / steps) : x,
        y: last ? Math.round(last.y + (y - last.y) * i / steps) : y, radius });
    drag.last = {x, y};
  }

  function changePhotoBackground(marks, undo) {
    const r = S.recolor;
    r.backgroundEdits = undo ? r.backgroundEdits.slice(0, Math.max(0, r.backgroundEdits.length - marks.length)) :
      r.backgroundEdits.concat(marks);
    if (photoOverlay) {
      const size = 64, cols = Math.ceil(S.W / size), tiles = new Set();
      for (const {x, y, radius} of marks) {
        const left = Math.floor(Math.max(0, x - radius) / size);
        const right = Math.floor(Math.min(S.W - 1, x + radius) / size);
        const top = Math.floor(Math.max(0, y - radius) / size);
        const bottom = Math.floor(Math.min(S.H - 1, y + radius) / size);
        for (let row = top; row <= bottom; row++)
          for (let col = left; col <= right; col++) tiles.add(row * cols + col);
      }
      for (const tile of tiles) {
        const x = tile % cols * size, y = Math.floor(tile / cols) * size;
        paintBackgroundRect(photoOverlay, x, y, Math.min(S.W-1,x+size-1), Math.min(S.H-1,y+size-1));
      }
    }
    if (r.seeds.length && !r.frozen) refreshRecolorSelection();
    else { updateRecolorUI(); requestRender(); }
  }

  function drawRecolorStartMarker() {
    if (S.tool !== 'recolor' || S.recolor.previewOn || !el.pickFeedback.hidden || !S.recolor.debug?.seed) return;
    const point = S.recolor.debug.seed;
    const cx = S.panX + (point.x + .5) * S.zoom;
    const cy = S.panY + (point.y + .5) * S.zoom;
    const radius = 5;
    vctx.save();
    vctx.lineWidth = 1.5;
    vctx.strokeStyle = 'rgba(5, 18, 24, .95)';
    vctx.fillStyle = 'rgba(110, 211, 255, .95)';
    vctx.beginPath();
    vctx.arc(cx, cy, radius, 0, Math.PI * 2);
    vctx.fill();
    vctx.stroke();
    vctx.beginPath();
    vctx.moveTo(cx - radius - 3, cy);
    vctx.lineTo(cx + radius + 3, cy);
    vctx.moveTo(cx, cy - radius - 3);
    vctx.lineTo(cx, cy + radius + 3);
    vctx.stroke();
    vctx.restore();
  }

  let lightAnchorPickWeights = null, lightAnchorPickError = '', lightAnchorMarkerTimer = 0;
  const lightAnchorInstruction = '点这块装甲上一处光照均匀的漆面，避开最亮的反光和最暗的缝。';

  function updatePaintLightAnchorControls(hasRange, canUse) {
    const group = $('#paintLightAnchorTools'), button = $('#paintLightAnchorPick'), hint = $('#paintLightAnchorHint');
    group.hidden = !hasRange || S.recolor.transferMode !== 'paint' || !!appliedRepairMode;
    const available = !group.hidden && canUse && !paintComparison && !S.recolor.backgroundMode && canPickPaintLightAnchor();
    if (!available || lightAnchorPickWeights !== recolorWeightKey()) lightAnchorPickWeights = null;
    const picking = !!lightAnchorPickWeights, anchor = currentPaintLightAnchor();
    button.disabled = !available;
    button.setAttribute('aria-pressed', String(picking));
    button.textContent = picking ? '取消指定' : anchor ? '重新指定' : '指定受光参考';
    $('#paintLightAnchorAuto').hidden = !anchor;
    $('#paintLightAnchorAuto').disabled = !canUse || !!paintComparison;
    const label = picking ? lightAnchorPickError || lightAnchorInstruction
      : group.hidden ? ''
      : anchor ? '原片 (' + anchor.x + ', ' + anchor.y + ') · ' + anchor.count + ' 个采样像素'
      : canUse && !paintComparison && !S.recolor.backgroundMode && !canPickPaintLightAnchor()
        ? '请调出单个已记部位，或用「单块装甲」单击选取。' : '';
    if (hint.textContent !== label) hint.textContent = label;
  }

  function stopPaintLightPicking() {
    lightAnchorPickWeights = null;
    lightAnchorPickError = '';
    updateRecolorBar(); applyCursor(); requestRender();
  }

  function togglePaintLightPicking() {
    if (lightAnchorPickWeights) return stopPaintLightPicking();
    if (!canPickPaintLightAnchor()) return;
    lightAnchorPickError = '';
    lightAnchorPickWeights = recolorWeightKey();
    view.focus({ preventScroll:true });
    updateRecolorBar(); applyCursor(); requestRender();
  }

  function acceptPaintLightPoint(pt) {
    const result = pt.inside ? pickPaintLightAnchor(Math.floor(pt.x), Math.floor(pt.y))
      : {error:'点在照片外。请在已选装甲的均匀漆面上再点一次。'};
    if (result.error) {
      lightAnchorPickError = result.error;
      updateRecolorBar();
      return;
    }
    clearTimeout(lightAnchorMarkerTimer);
    lightAnchorMarkerTimer = setTimeout(() => { lightAnchorMarkerTimer = 0; requestRender(); }, 2200);
    stopPaintLightPicking();
  }

  function drawPaintLightAnchor() {
    if (S.tool !== 'recolor' || (!lightAnchorPickWeights && !lightAnchorMarkerTimer)) return;
    const anchor = currentPaintLightAnchor();
    if (!anchor) return;
    const {zoom, panX, panY, W} = S;
    vctx.save();
    vctx.fillStyle = 'rgba(255, 183, 39, .4)';
    for (const p of anchor.pixels) vctx.fillRect(panX + (p % W) * zoom, panY + Math.floor(p / W) * zoom, zoom, zoom);
    const cx = panX + (anchor.x + .5) * zoom, cy = panY + (anchor.y + .5) * zoom;
    const half = Math.max(7, (anchor.radius + .5) * zoom + 2);
    for (const [color,width] of [['#252018', 3], ['#ffda82', 1.5]]) {
      vctx.strokeStyle = color; vctx.lineWidth = width; vctx.beginPath();
      for (const dx of [-1,1]) for (const dy of [-1,1]) {
        const x = cx + dx * half, y = cy + dy * half;
        vctx.moveTo(x - dx * 4, y); vctx.lineTo(x, y); vctx.lineTo(x, y - dy * 4);
      }
      vctx.stroke();
    }
    vctx.restore();
  }

  let directSelectionTool = null;

  function useDirectSelectionTool(erase) {
    const r = S.recolor;
    if (!S.img || !S.recolorImage || S.processing || r.maskPending || S.drag || (erase && !recolorWeightKey())) return;
    closeAppliedRepair();
    clearRecolorCorrection();
    if (!r.repairing) beginRecolorRepair(!erase);
    if (!r.repairing) return;
    directSelectionTool = 'brush';
    setRecolorRepairErase(erase);
  }

  function returnToDirectSelectionPicker() {
    if (directSelectionTool !== 'brush') return false;
    if (!S.recolor.repairing) { directSelectionTool = null; return false; }
    if (S.drag?.type === 'recolorRepair') endRecolorRepairStroke(null, true);
    if (S.drag) return false;
    directSelectionTool = 'pick';
    completeRecolorRepair();
    return true;
  }

  function beginRecolorRepair(allowBlank = false) {
    lightAnchorPickWeights = null;
    const r = S.recolor;
    if (!S.img || (!recolorWeightKey() && allowBlank !== true) || S.processing || r.repairing || S.drag || (r.frozen && r.maskPending)) return;
    clearAutoCorrections();
    cancelBackgroundMode();
    invalidateRecolorWork(false);
    clearTimeout(recolorRebuildTimer);
    recolorRebuildTimer = 0;
    if (!r.previewCount) clearRecolorPreviewLayers();
    r.maskPending = false;
    r.frozen = r.repairing = true;
    r.picking = r.excluding = false;
    r.mode = 'pick';
    markPhotoTrialChanged();
    setRecolorStatus('拖动补选或擦除，试色随笔迹更新。');
    updateRecolorUI(); applyCursor(); requestRender();
  }

  function finishRecolorRepair() {
    directSelectionTool = null;
    paintLightAnchor = null;
    if (!appliedRepairMode) resetStraightRepair();
    if (S.drag && S.drag.type === 'recolorRepair') endRecolorRepairStroke(null, true);
    repairUndo.length = repairRedo.length = repairPicks.length = 0;
    repairHistoryBytes = 0;
    repairMaterial = repairExclusions = null;
    if (photoPartDraft?.restored) S.recolor.exclusionMask = null;
    photoPartDraft = null;
    clearAutoCorrections();
    S.recolor.frozen = S.recolor.repairing = S.recolor.repairErase = S.recolor.editedMask = false;
  }

  function completeRecolorRepair() {
    if (!S.recolor.repairing || S.drag) return;
    resetStraightRepair();
    S.recolor.repairing = false;
    if (S.recolor.scope !== 'local') S.recolor.repairErase = false;
    markPhotoTrialChanged();
    setRecolorStatus(S.recolor.count ? '选区已保留，可继续试色或应用' : '选区为空，请补选或重新取色');
    updateRecolorUI(); applyCursor(); requestRender();
  }

  function syncRecolorMaterialMask(patch) {
    const r = S.recolor;
    const previous = r.materialWeights;
    if (!previous) {
      r.pendingMaterialWeights = r.weights;
      r.pendingMaterialCount = r.count;
      return;
    }
    if (!patch || !repairMaterial) {
      const combined = new Uint8Array(r.weights.length);
      let count = 0;
      for (let p = 0; p < combined.length; p++) {
        combined[p] = Math.max(previous[p], r.weights[p]);
        if (combined[p]) count++;
      }
      r.pendingMaterialWeights = combined;
      r.pendingMaterialCount = count;
      repairMaterial = patch ? combined : null;
    } else {
      for (const [start, block] of patch.blocks) for (let p = start; p < start + block.length; p++) {
        const weight = Math.max(previous[p], r.weights[p]);
        r.pendingMaterialCount += Number(!!weight) - Number(!!repairMaterial[p]);
        repairMaterial[p] = weight;
      }
    }
  }

  function invalidateRepairCaches() {
    const r = S.recolor;
    if (photoPartDraft) photoPartDraft.modified = true;
    if (photoPartDraft?.group) photoPartDraft.group.modified = true;
    invalidateRecolorWork(false);
    clearRecolorPreviewLayers();
    // Brush edits own their coverage and keep the automatic face samples available.
    if (!r.editedMask) r.weights = r.weights.slice();
    r.editedMask = true;
    r.coreWeights = null;
    if (recolorPaint?.automatic) recolorPaint = recolorPaint.automatic;
    previewFrame = null;
    previewCoverage.delete(r.weights);
    selectionDiagnosticsInputs = [];
  }

  function newRepairPatch() {
    return { blocks: new Map(), fields: new Map(), count: S.recolor.count, bounds: null, bytes: 0 };
  }

  function saveRepairBlock(patch, blocks, values, p) {
    // Save each touched block once. Undo swaps it with the live bytes, so redo
    // needs no second snapshot and repeated hits preserve the original weight.
    const start = p - p % 128;
    if (!blocks.has(start)) {
      const block = values.slice(start, start + 128);
      blocks.set(start, block);
      patch.bytes += block.byteLength + 64;
    }
  }

  function writeRepairField(patch, field, p, value) {
    if (field[p] === value) return;
    if (!patch.fields.has(field)) patch.fields.set(field, new Map());
    saveRepairBlock(patch, patch.fields.get(field), field, p);
    field[p] = value;
  }

  function writeRepairPixel(patch, p, value, excluded) {
    const r = S.recolor, before = r.weights[p];
    const changeExclusion = r.scope === 'local' && excluded != null && !r.exclusionMask?.[p] &&
      !!repairExclusions?.[p] !== excluded;
    if (before === value && !changeExclusion) return false;
    if (!patch.blocks.size) invalidateRepairCaches();
    saveRepairBlock(patch, patch.blocks, r.weights, p);
    if (changeExclusion) {
      // The Worker consumes one effective mask. Keep advanced exclusions independent
      // so the add brush can reverse its own eraser without undoing an excluded component.
      repairExclusions ||= r.exclusionMask?.slice() || new Uint8Array(r.weights.length);
      writeRepairField(patch, repairExclusions, p, Number(excluded));
    }
    r.weights[p] = value;
    r.count += Number(!!value) - Number(!!before);
    return true;
  }

  async function appendToRepairedSelection(resumePreview = false) {
    const { seed, debug, expandedSeed } = repairPicks[0];
    const r = S.recolor, version = recolorImageVersion;
    const exclusions = repairExclusions || r.exclusionMask;
    invalidateRecolorWork(false);
    if (!resumePreview) clearRecolorPreviewLayers();
    const id = recolorRequest;
    r.maskPending = true;
    setRecolorStatus('正在补选点击的漆面…');
    updateRecolorUI(); requestRender();
    let result, failure;
    try {
      result = await computeRecolorRange(recolorRangeOptions([seed], exclusions, seed.target), id, version);
    } catch (error) {
      failure = error;
    }
    if (id !== recolorRequest || version !== recolorImageVersion || !r.frozen) return;
    r.maskPending = false;
    const bounds = result?.diagnostics?.bbox, patch = newRepairPatch(), change = newSelectionAddition();
    const automatic = recolorPaint?.automatic || recolorPaint;
    if (bounds) {
      const weights = result.weights, references = result.paintReferences, edges = result.edgeSamples;
      for (let y = bounds.y0; y <= bounds.y1; y++) {
        for (let p = y * S.W + bounds.x0, end = y * S.W + bounds.x1; p <= end; p++) {
          const prior = r.weights[p], weight = weights[p];
          if (weight <= prior || exclusions?.[p] || (prior && prior !== automatic?.weights[p])) continue;
          writeRepairPixel(patch, p, weight);
          markSelectionAddition(change, p, prior, weight);
          // Carry the new face's automatic light and edge samples into the edited draft.
          // These private selection maps share the weight patch's undo lifetime.
          if (automatic) {
            writeRepairField(patch, automatic.weights, p, weight);
            if (automatic.references && references) writeRepairField(patch, automatic.references, p, references[p]);
            if (edges?.[p] && !automatic.edgeSamples) automatic.edgeSamples = new Uint32Array(weights.length);
            if (automatic.edgeSamples) writeRepairField(patch, automatic.edgeSamples, p, edges?.[p] || 0);
            if (automatic.faceIds) writeRepairField(patch, automatic.faceIds, p, r.seeds.length + 1);
          }
        }
      }
    }
    if (patch.blocks.size) {
      patch.bounds = bounds;
      if (expandedSeed) {
        patch.expandedSeed = expandedSeed;
        expandedSeed.wholePart = true;
      } else {
        patch.seed = seed;
        r.seeds.push(seed);
      }
      patch.debug = r.debug;
      r.debug = debug;
      debug.counts = { core: result.coreCount, holes: result.holeCount, edge: result.edgeCount, final: r.count };
      debug.trace = result.trace || null;
      debug.status = '已补选点击的漆面';
      saveRepairPatch(patch);
      publishAddition(change, patch);
      updateRecolorRangeOverlay(bounds);
      setRecolorStatus('已补选点击的漆面，保留手工修正');
    } else if (failure) setRecolorStatus('补选失败，已保留当前修正：' + failure.message, 'warn');
    else noteEmptyAddition();
    repairPicks.shift();
    updateRecolorUI(); requestRender();
    if (repairPicks.length) return appendToRepairedSelection(resumePreview);
    if (result) return previewCorrectedRange();
  }

  function saveRepairPatch(patch) {
    clearAdditionFeedback();
    if (patch.fields.has(repairExclusions)) exclusionRevision++;
    for (const old of repairRedo) repairHistoryBytes -= old.bytes;
    repairRedo.length = 0;
    repairUndo.push(patch);
    repairHistoryBytes += patch.bytes;
    while (repairUndo.length > 1 && (repairUndo.length > 60 || repairHistoryBytes > 8 * 1024 * 1024)) {
      repairHistoryBytes -= repairUndo.shift().bytes;
    }
    syncRecolorMaterialMask(patch);
    markPhotoTrialChanged();
  }

  function swapRepairPatch(patch) {
    invalidateRepairCaches();
    const r = S.recolor;
    for (const [field, blocks] of [[r.weights, patch.blocks], ...patch.fields]) {
      for (const [start, block] of blocks) for (let i = 0; i < block.length; i++) {
        const current = field[start + i];
        field[start + i] = block[i];
        block[i] = current;
      }
    }
    if (patch.fields.has(repairExclusions)) exclusionRevision++;
    if (patch.seed || patch.expandedSeed) {
      if (patch.expandedSeed) patch.expandedSeed.wholePart = !patch.expandedSeed.wholePart;
      else if (r.seeds.at(-1) === patch.seed) r.seeds.pop(); else r.seeds.push(patch.seed);
      const debug = r.debug;
      r.debug = patch.debug;
      patch.debug = debug;
    }
    const count = r.count;
    r.count = patch.count;
    patch.count = count;
    updateRecolorRangeOverlay(patch.bounds);
    syncRecolorMaterialMask(patch);
  }

  function applyRecolorRepairRemoval(indices) {
    if (!recolorWeightKey() || S.processing || S.drag || S.recolor.maskPending) return 0;
    const r = S.recolor, patch = newRepairPatch();
    let x0 = S.W, y0 = S.H, x1 = -1, y1 = -1;
    for (const p of indices) {
      if (!Number.isInteger(p) || p < 0 || p >= r.weights.length || !r.weights[p]) continue;
      if (!patch.blocks.size && !r.repairing) beginRecolorRepair();
      writeRepairPixel(patch, p, 0, true);
      const x = p % S.W, y = Math.floor(p / S.W);
      x0 = Math.min(x0, x); y0 = Math.min(y0, y);
      x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    if (!patch.blocks.size) return 0;
    patch.bounds = { x0, y0, x1, y1 };
    saveRepairPatch(patch);
    updateRecolorRangeOverlay(patch.bounds);
    r.repairErase = true;
    completeRecolorRepair();
    return patch.count - r.count;
  }

  function visitRecolorBrushSegment(from, to, diameter, hardErase, visit, edge) {
    const radius = diameter / 2;
    const outerRadius = radius + (hardErase ? 0 : .5) + (edge?.expansion || 0);
    const outerSquared = outerRadius * outerRadius;
    const innerSquared = (radius - .5) * (radius - .5);
    const x0 = Math.max(0, Math.floor(Math.min(from.x, to.x) - outerRadius));
    const y0 = Math.max(0, Math.floor(Math.min(from.y, to.y) - outerRadius));
    const x1 = Math.min(S.W - 1, Math.floor(Math.max(from.x, to.x) + outerRadius));
    const y1 = Math.min(S.H - 1, Math.floor(Math.max(from.y, to.y) + outerRadius));
    const dx = to.x - from.x, dy = to.y - from.y;
    const spanSquared = dx * dx + dy * dy;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = x + .5 - from.x, py = y + .5 - from.y;
        const t = spanSquared ? clamp((px * dx + py * dy) / spanSquared, 0, 1) : 0;
        const sx = px - dx * t, sy = py - dy * t;
        const distanceSquared = sx * sx + sy * sy;
        if (distanceSquared > outerSquared) continue;
        let strength;
        if (edge) {
          const margin = edge(t, sx, sy, Math.sqrt(distanceSquared));
          strength = hardErase ? (margin >= 0 ? 255 : 0) : Math.round(255 * clamp(margin + .5, 0, 1));
        } else {
          strength = hardErase || distanceSquared <= innerSquared ? 255 :
            Math.round(255 * clamp(radius + .5 - Math.sqrt(distanceSquared), 0, 1));
        }
        if (strength) visit(x, y, y * S.W + x, strength);
      }
    }
    return { x0, y0, x1, y1 };
  }

  function recolorBrushPoint(pt) {
    return { x: workPixel(pt.x) + .5, y: workPixel(pt.y) + .5 };
  }

  // A free one-pixel pencil joins the hit cells, one cell wide. Wider
  // brushes and edge-guided strokes retain their antialiased footprint.
  function visitPixelStroke(from, to, visit) {
    let x = workPixel(from.x), y = workPixel(from.y);
    const endX = workPixel(to.x), endY = workPixel(to.y);
    const x0 = Math.max(0, Math.min(x,endX)), y0 = Math.max(0, Math.min(y,endY));
    const x1 = Math.min(S.W-1,Math.max(x,endX)), y1 = Math.min(S.H-1,Math.max(y,endY));
    if (x0 > x1 || y0 > y1) return null;
    // Canonical endpoint order gives the same tie-break in both directions.
    let lastX = endX, lastY = endY;
    if (x > endX || (x === endX && y > endY)) {
      lastX = x; lastY = y; x = endX; y = endY;
    }
    const dx = Math.abs(lastX-x), dy = -Math.abs(lastY-y);
    const stepX = x < lastX ? 1 : -1, stepY = y < lastY ? 1 : -1;
    let error = dx+dy;
    for (;;) {
      if (insideWorkImage(x,y)) visit(x,y,y*S.W+x,255);
      if (x === lastX && y === lastY) break;
      const doubled = 2*error;
      if (doubled >= dy) { error += dy; x += stepX; }
      if (doubled <= dx) { error += dx; y += stepY; }
    }
    return {x0,y0,x1,y1};
  }

  let straightRepairMode = false, straightRepairAnchor = null, straightRepairCanvas = null;

  function resetStraightRepair() {
    straightRepairMode = false;
    straightRepairAnchor = null;
  }

  function cancelStraightRepairAnchor() {
    if (!straightRepairAnchor) return false;
    straightRepairAnchor = null;
    updateRecolorBar();
    requestRender();
    return true;
  }

  function visitRecolorBrushPath(from, to, diameter, hardErase, visit) {
    const dx = to.x - from.x, dy = to.y - from.y;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / Math.max(appliedRepairTileSize, diameter)));
    let previous = from, bounds = null;
    for (let i = 1; i <= steps; i++) {
      const next = i === steps ? to : { x: from.x + dx * i / steps, y: from.y + dy * i / steps };
      bounds = unionBounds(bounds, visitRecolorBrushSegment(previous, next, diameter, hardErase, visit));
      previous = next;
    }
    return bounds;
  }

  function removeProtectedBrushStrength(p, strength, erase) {
    const protection = photoProtectionMask?.[p];
    if (!protection) return strength;
    const allowed = 255 - protection;
    return erase ? Math.round(strength * allowed / 255) : Math.min(strength, allowed);
  }

  function drawStraightRepairPreview() {
    const anchor = straightRepairAnchor;
    if (!anchor || heldOverview || S.tool !== 'recolor' || (!appliedRepairMode && !S.recolor.repairing)) return;
    const { point, erase } = anchor, size = appliedRepairTileSize;
    const current = S.pointer.inside ? recolorBrushPoint(S.pointer) : point;
    const image = S.srcData.data, rect = !appliedRepairMode && recolorRestricted();
    const region = rect && recolorSearchRegion(), exclusion = !appliedRepairMode && S.recolor.exclusionMask;
    const weights = appliedRepairMode && appliedRepairSession.weights;
    const tiles = new Map(), color = erase ? [255, 118, 138] : [39, 232, 224];
    visitRecolorBrushPath(point, current, S.recolor.repairDiameter, erase && !appliedRepairMode, (x, y, p, strength) => {
      if (image[p * 4 + 3] < 8 || rect && !region?.[p] || exclusion?.[p] ||
          (erase && weights && !weights[p])) return;
      const alpha = Math.round(removeProtectedBrushStrength(p, strength, erase) * .55);
      if (!alpha) return;
      const tx = x - x % size, ty = y - y % size, key = ty * S.W + tx;
      let tile = tiles.get(key);
      if (!tile) {
        tile = { x: tx, y: ty, frame: new ImageData(size, size) };
        tiles.set(key, tile);
      }
      const k = ((y - ty) * size + x - tx) * 4, pixels = tile.frame.data;
      if (alpha <= pixels[k + 3]) return;
      pixels[k] = color[0]; pixels[k + 1] = color[1]; pixels[k + 2] = color[2]; pixels[k + 3] = alpha;
    });
    straightRepairCanvas ||= makeCanvas(size, size);
    const context = straightRepairCanvas.getContext('2d');
    vctx.save();
    vctx.imageSmoothingEnabled = false;
    for (const tile of tiles.values()) {
      context.putImageData(tile.frame, 0, 0);
      vctx.drawImage(straightRepairCanvas, S.panX + tile.x * S.zoom, S.panY + tile.y * S.zoom,
        size * S.zoom, size * S.zoom);
    }
    const x = S.panX + point.x * S.zoom, y = S.panY + point.y * S.zoom;
    vctx.beginPath();
    vctx.arc(x, y, 3.5, 0, 2 * Math.PI);
    vctx.fillStyle = 'rgba(20,24,33,.85)';
    vctx.fill();
    vctx.lineWidth = 1.5;
    vctx.strokeStyle = '#fff';
    vctx.stroke();
    vctx.restore();
  }

  function selectionBrushEdge(drag, from, to) {
    drag.edgeMark = null;
    if (!drag.alongEdge) return null;
    const dx = to.x - from.x, dy = to.y - from.y, movement = Math.hypot(dx, dy);
    if (movement) {
      const direction = { x: dx / movement, y: dy / movement }, previous = drag.edgeDirection;
      const sameSide = previous && previous.x * direction.x + previous.y * direction.y > .65;
      if (sameSide) {
        const smooth = Math.max(0, .5 - movement / 12);
        direction.x += smooth * previous.x;
        direction.y += smooth * previous.y;
        const length = Math.hypot(direction.x, direction.y);
        direction.x /= length; direction.y /= length;
      }
      drag.edgeDirection = direction;
    }
    const edge = PhotoEdgeBrush.segment({ data: S.srcData.data, width: S.W, height: S.H,
      radius: drag.diameter / 2, erase: drag.erase, selection(p) {
        const start = p - p % 128, saved = drag.repairPatch.blocks.get(start);
        return saved ? saved[p - start] : S.recolor.weights[p];
      } }, from, to, drag.edgeDirection);
    drag.edgeMark = edge?.mark || null;
    return edge;
  }

  // Keep the player-visible composite, including other layers, inside the changed region.
  function drawAppliedRepairBase(base, bounds) {
    // Keep filtering local to the live repair. Until release the provisional paint
    // is on the canvas while the committed ImageData still contains the old pixels.
    const {sx, sy, sw, sh} = bounds;
    let patch = S.drag.displayPatch;
    if (!patch || patch.width < sw || patch.height < sh) {
      if ((sw === base.width && sh === base.height) || !canAllocateProjectBytes(sw * sh * 4)) {
        vctx.drawImage(base, S.panX, S.panY, S.W * S.zoom, S.H * S.zoom);
        return;
      }
      patch = S.drag.displayPatch = makeCanvas(sw, sh);
    }
    const ctx = patch.getContext('2d', {willReadFrequently: true});
    ctx.globalCompositeOperation = 'copy';
    ctx.drawImage(base, sx, sy, sw, sh, 0, 0, sw, sh);
    vctx.drawImage(patch, 0, 0, sw, sh, S.panX + sx * S.zoom, S.panY + sy * S.zoom, sw * S.zoom, sh * S.zoom);
  }

  function renderRepairRegion(bounds) {
    if (!bounds) { drawBrushCursor(); return; }
    const pad = 4 + 3 * S.zoom;
    const left = S.panX + bounds.x0 * S.zoom - pad, top = S.panY + bounds.y0 * S.zoom - pad;
    const right = S.panX + (bounds.x1 + 1) * S.zoom + pad, bottom = S.panY + (bounds.y1 + 1) * S.zoom + pad;
    const x = Math.floor(left * dpr), y = Math.floor(top * dpr);
    vctx.save();
    vctx.setTransform(1, 0, 0, 1, 0, 0);
    vctx.beginPath();
    vctx.rect(x, y, Math.ceil(right * dpr) - x, Math.ceil(bottom * dpr) - y);
    vctx.clip();
    // Include neighboring samples for high-quality resampling. Align the source
    // to the same downsampling grid as the full photograph.
    const margin = Math.ceil((pad + 8) / S.zoom);
    const sx = Math.max(0, Math.floor((bounds.x0 - margin) / 16) * 16);
    const sy = Math.max(0, Math.floor((bounds.y0 - margin) / 16) * 16);
    const sw = Math.min(S.W, Math.ceil((bounds.x1 + 1 + margin) / 16) * 16) - sx;
    const sh = Math.min(S.H, Math.ceil((bounds.y1 + 1 + margin) / 16) * 16) - sy;
    render(left > S.panX + 2 && top > S.panY + 2 &&
      right < S.panX + S.W * S.zoom - 2 && bottom < S.panY + S.H * S.zoom - 2, true, false, {sx, sy, sw, sh});
    vctx.restore();
  }

  function startDrawnRecolorSelection(point) {
    const { recolor: r, W, H } = S;
    const x = workPixel(point.x), y = workPixel(point.y);
    const p = y * W + x, data = S.srcData.data;
    if (!insideWorkImage(x, y) || data[p * 4 + 3] < 8 || !recolorPickAllowed(p)) return false;
    const sampled = sampleRecolorColor(data, W, H, x, y, q => recolorPickAllowed(q));
    if (!sampled || !canAllocateProjectBytes(W * H)) return false;
    // The first brush point supplies the usual photo color reference, but
    // only the stroke contributes pixels. Editable, preview and apply maps
    // then follow the same path as a corrected automatic selection.
    const target = recolorPack(sampled.r, sampled.g, sampled.b);
    r.target = target;
    r.targetHex = rgbToHex(target);
    r.seeds = [{ x, y, target, ...(sampled.anchor ? { sampleAnchor: sampled.anchor } : {}),
      ...(sampled.detailDirection ? { detailDirection: sampled.detailDirection } : {}) }];
    r.paintReferenceY = null;
    r.weights = new Uint8Array(W * H);
    r.count = 0;
    r.editedMask = true;
    r.showRange = true;
    r.debug = r.diagnostics = null;
    return true;
  }

  function drawRecolorRepairStroke(pt, straight = false) {
    const drag = S.drag, r = S.recolor;
    const to = recolorBrushPoint(pt), from = drag.last || to;
    if (!r.weights && (drag.erase || !startDrawnRecolorSelection(from))) return;
    if (!straight && drag.last && from.x === to.x && from.y === to.y) return;
    protectionPenFeedback(drag, to);
    drag.last = to;
    const data = S.srcData.data, restricted = recolorRestricted();
    const restriction = restricted ? recolorSearchRegion() : null;
    const exclusion = r.exclusionMask;
    let changed = false;
    const visit = (x, y, p, strength) => {
      const before = r.weights[p];
      if (data[p * 4 + 3] < 8 || (restricted && !restriction?.[p]) || exclusion?.[p] ||
          (drag.erase ? !before && repairExclusions?.[p] : before === 255)) return;
      if (straight || (drag.diameter === 1 && !drag.alongEdge)) strength = removeProtectedBrushStrength(p, strength, drag.erase);
      if (!strength) return;
      let weight = Math.max(before, strength);
      if (drag.erase) {
        const start = p - p % 128, original = drag.repairPatch.blocks.get(start)?.[p - start] ?? before;
        weight = Math.min(before, Math.round(original * (255 - strength) / 255));
      }
      if (writeRepairPixel(drag.repairPatch, p, weight, drag.erase && !weight)) changed = true;
    };
    let bounds;
    if (straight) bounds = visitRecolorBrushPath(from, to, drag.diameter, drag.erase, visit);
    else if (drag.diameter === 1 && !drag.alongEdge) bounds = visitPixelStroke(from,to,visit);
    else bounds = visitRecolorBrushSegment(from, to, drag.diameter, drag.erase, visit, selectionBrushEdge(drag, from, to));
    if (changed) {
      // A live draft is mutable. Supersede any asynchronous frame before it can publish.
      ++recolorPreviewRequest;
      previewCoverage.delete(r.weights);
      if (recolorPaint?.automatic) recolorPaint = recolorPaint.automatic;
      drag.repairPatch.bounds = unionBounds(drag.repairPatch.bounds, bounds);
      drag.dirtyBounds = unionBounds(drag.dirtyBounds, bounds);
      selectionDiagnosticsInputs = [];
    }
    if (!drag.frame) drag.frame = requestAnimationFrame(() => {
      drag.frame = 0;
      if (S.drag !== drag) return;
      if (drag.dirtyBounds) {
        updateRecolorRangeOverlay(drag.dirtyBounds);
        paintSelectionStroke(drag, drag.dirtyBounds);
        const count = r.count.toLocaleString();
        el.recolorBarInfo.textContent = recolorScopeLabel() + ' · 已选 ' + count + ' px';
        el.recolorDiagnostics.textContent = '已标记 ' + count + ' 像素 · 正在更新诊断…';
      }
      renderRepairRegion(drag.dirtyBounds);
      drag.dirtyBounds = null;
    });
  }

  function paintSelectionStroke(drag, bounds) {
    const r = S.recolor;
    if (!r.count) { clearRecolorPreviewLayers(); requestRender(); return; }
    if (!liveRecolorReady()) return;
    // Use the last complete frame as the backing image. Only the brushed rectangle
    // changes while held. On release the full selection resolves its lighting again.
    const base = drag.liveBase || previewFrame;
    const settings = currentPreviewSettings();
    const width = bounds.x1 - bounds.x0 + 1, height = bounds.y1 - bounds.y0 + 1;
    if (!base || base.version !== recolorImageVersion || !settings.every((v, i) => v === base.settings[i]) ||
        width * height > previewTileSize * previewTileSize) {
      drag.liveBase = previewFrame = null;
      scheduleRecolorPreview(48);
      return;
    }
    drag.liveBase = base;
    previewFrame = null; // A held stroke is ineligible for applying or exporting a cached frame.
    const automatic = recolorPaint?.automatic || recolorPaint;
    const inputs = { weights: recolorWeightKey(), edgeSamples: peekRecolorField(automatic, 'edgeSamples'),
      automaticWeights: peekRecolorField(automatic, 'weights'), references: base.references?.deref() };
    const patch = new ImageData(width, height);
    previewTransfer(inputs, currentPaintColor())({ out: patch.data, patchBounds: bounds });
    S.recolorPreviewCtx.putImageData(patch, bounds.x0, bounds.y0);
    const dest = S.recolorPreviewImage.data, stride = width * 4;
    for (let row = 0; row < height; row++) {
      dest.set(patch.data.subarray(row * stride, (row + 1) * stride), ((row + bounds.y0) * S.W + bounds.x0) * 4);
    }
    const first = !r.previewOn;
    r.previewOn = true;
    r.previewCount = r.count;
    r.timings.previewRequest = recolorPreviewRequest;
    if (first) { updateRecolorBar(); requestRender(); }
  }

  function endRecolorRepairStroke(event, discard) {
    const drag = S.drag;
    if (!drag || drag.type !== 'recolorRepair') return;
    S.drag = null;
    if (drag.frame) cancelAnimationFrame(drag.frame);
    if (!discard && drag.dirtyBounds) updateRecolorRangeOverlay(drag.dirtyBounds);
    const pointerId = event?.pointerId ?? drag.pointerId;
    if (view.hasPointerCapture(pointerId)) view.releasePointerCapture(pointerId);
    if (drag.repairPatch.blocks.size) {
      if (discard) swapRepairPatch(drag.repairPatch);
      else saveRepairPatch(drag.repairPatch);
      previewFrame = null;
      previewCoverage.delete(recolorWeightKey());
      if (recolorPaint?.automatic) recolorPaint = recolorPaint.automatic;
      clearRecolorPreviewLayers();
      previewCorrectedRange();
    }
    updateRecolorUI(); applyCursor(); requestRender();
  }

  const appliedRepairTileSize = 32;
  // A history entry or queued range may retain its input mask. Detach the first time
  // it is edited, then update just the brush pixels until it is shared again.
  const writableRepairMaterials = new WeakSet();
  let appliedRepairSession = null, appliedRepairMode = false;

  function closeAppliedRepair() {
    if (appliedRepairMode) resetStraightRepair();
    appliedRepairMode = false;
    if (S.drag?.type === 'appliedRepair') endAppliedRepairStroke(true);
  }

  function toggleAppliedRepair() {
    if (!appliedRepairSession?.active || S.drag || S.processing || S.recolor.maskPending || recolorWeightKey()) return;
    if (appliedRepairMode) closeAppliedRepair();
    else {
      const range = S.lastDrawingSource;
      cancelRecolorPending(true);
      S.lastDrawingSource = range;
      S.compareLocked = false;
      updateCompareUI();
      setRenderMode('3d');
      appliedRepairMode = true;
      S.recolor.repairErase = false;
    }
    updateRecolorUI(); applyCursor(); requestRender();
  }

  function addAppliedRepairPoint(drag, pt) {
    const to = recolorBrushPoint(pt);
    protectionPenFeedback(drag, to);
    if (drag.last?.x === to.x && drag.last.y === to.y) return;
    drag.points.push(to);
    drag.last = to;
    queueAppliedRepairFrame(drag);
  }

  function queueAppliedRepairFrame(drag) {
    if (drag.frame) return;
    drag.frame = requestAnimationFrame(() => {
      drag.frame = 0;
      if (S.drag !== drag) return;
      const frameStart = performance.now();
      rasterAppliedRepair(drag);
      let bounds = null;
      for (const tile of drag.dirty) {
        const patch = computeAppliedRepairTile(drag, tile);
        presentAppliedRepairTile(drag, tile, patch);
        tile.patch = patch;
        bounds = unionBounds(bounds, tile.bounds);
        drag.dirty.delete(tile);
        if (performance.now() - frameStart >= 8) break;
      }
      renderRepairRegion(bounds);
      drag.longestFrameMs = Math.max(drag.longestFrameMs, performance.now() - frameStart);
      if (drag.dirty.size) queueAppliedRepairFrame(drag);
    });
  }

  function rasterAppliedRepair(drag) {
    const size = appliedRepairTileSize;
    const { original, weights } = drag.session;
    const start = performance.now();
    const stamp = (x, y, p, strength) => {
      if (original[p * 4 + 3] < 8 || (drag.erase && !weights[p])) return;
      if (photoProtectionMask?.[p]) {
        strength = removeProtectedBrushStrength(p, strength, drag.erase);
        if (!strength || !drag.erase && weights[p] >= strength) return;
      }
      const tx = x - x % size, ty = y - y % size, id = ty * S.W + tx;
      let tile = drag.tiles.get(id);
      if (!tile) {
        tile = { x: tx, y: ty, strength: new Uint8Array(size * size), bounds: { x0: x, y0: y, x1: x, y1: y } };
        drag.tiles.set(id, tile);
      }
      const i = (y - ty) * size + x - tx;
      const old = tile.strength[i];
      if (old >= strength) return;
      tile.patch = null;
      tile.strength[i] = strength;
      if (!old) drag.count++;
      const b = tile.bounds;
      b.x0 = Math.min(b.x0, x); b.y0 = Math.min(b.y0, y);
      b.x1 = Math.max(b.x1, x); b.y1 = Math.max(b.y1, y);
      drag.dirty.add(tile);
    };
    for (const to of drag.points) {
      const from = drag.rasterLast || to;
      if (drag.diameter === 1 && !drag.straight) visitPixelStroke(from,to,stamp);
      else visitRecolorBrushPath(from, to, drag.diameter, false, stamp);
      drag.rasterLast = to;
    }
    drag.points.length = 0;
    drag.rasterMs += performance.now() - start;
  }

  function appliedRepairWeight(weight, strength, erase) {
    return erase ? Math.round(weight * (255 - strength) / 255) : Math.max(weight, strength);
  }

  function appliedRepairCoat(session, p, weight) {
    const beneath = session.coatsBefore?.[p] || 0;
    if (!weight) return beneath;
    if (session.mode !== 'paint') return 0;
    const initial = session.appliedWeights[p];
    if (!session.replacePhotoPaint && session.materialBefore?.[p] && (beneath & 0xffffff) === session.replacement) {
      const prior = beneath >>> 24;
      weight = initial > prior && weight < initial ? prior + Math.round((initial - prior) * weight / initial) : Math.max(prior, weight);
    }
    return weight * 0x1000000 + session.replacement;
  }

  function putAppliedRepairBounds(b) {
    S.recolorCtx.putImageData(S.recolorImage, 0, 0, b.x0, b.y0, b.x1 - b.x0 + 1, b.y1 - b.y0 + 1);
  }

  function computeAppliedRepairTile(drag, tile) {
    const { session } = drag, size = appliedRepairTileSize;
    const strengthAt = p => tile.strength[(Math.floor(p / S.W) - tile.y) * size + p % S.W - tile.x];
    const weightAt = p => appliedRepairWeight(session.weights[p], strengthAt(p), drag.erase);
    return PhotoRecolorCorrection.renderPatch(session, tile.bounds, weightAt, strengthAt,
      { precise: true, erase: drag.erase });
  }

  function presentAppliedRepairTile(drag, tile, result, record) {
    const { session } = drag, size = appliedRepairTileSize;
    const { x0, y0, x1, y1 } = tile.bounds, width = x1 - x0 + 1, height = y1 - y0 + 1;
    const data = S.recolorImage.data;
    for (let y = y0, i = 0; y <= y1; y++) {
      for (let x = x0, p = y * S.W + x0; x <= x1; x++, p++, i++) {
        const k = p * 4, out = i * 4;
        const strength = tile.strength[(y - tile.y) * size + x - tile.x];
        if (!strength) {
          result.pixels[out] = data[k]; result.pixels[out + 1] = data[k + 1];
          result.pixels[out + 2] = data[k + 2]; result.pixels[out + 3] = data[k + 3];
          continue;
        }
        if (!record) continue;
        const oldWeight = session.weights[p], weight = appliedRepairWeight(oldWeight, strength, drag.erase);
        const oldRef = session.correctedReferences[p], ref = result.references[i];
        const rgb = recolorPack(result.pixels[out], result.pixels[out + 1], result.pixels[out + 2]);
        const oldRgb = recolorPack(data[k], data[k + 1], data[k + 2]);
        if (oldWeight === weight && oldRef === ref && oldRgb === rgb) continue;
        const oldCoat = S.recolor.paintCoats?.[p] || 0;
        const coat = oldWeight === weight ? oldCoat : appliedRepairCoat(session, p, weight);
        const oldMaterial = record.material?.[p] || 0;
        const material = oldWeight === weight || !record.material ? oldMaterial : Math.max(session.materialBefore?.[p] || 0, weight);
        const j = record.count++;
        record.idx[j] = p;
        record.old[j] = oldRgb;
        record.new[j] = rgb;
        record.repairData[j * 4] = (oldMaterial << 24) | (oldRef << 8) | oldWeight;
        record.repairData[j * 4 + 1] = (material << 24) | (ref << 8) | weight;
        record.repairData[j * 4 + 2] = oldCoat;
        record.repairData[j * 4 + 3] = coat;
        record.materialChanged ||= material !== oldMaterial;
        session.weights[p] = weight;
        session.correctedReferences[p] = ref;
        if (S.recolor.paintCoats) S.recolor.paintCoats[p] = coat;
        data[k] = rgb >>> 16; data[k + 1] = (rgb >>> 8) & 255; data[k + 2] = rgb & 255;
      }
    }
    if (!record || !tile.patch) S.recolorCtx.putImageData(new ImageData(result.pixels, width, height), x0, y0);
    drag.renderedPixels += width * height;
  }

  function endAppliedRepairStroke(discard) {
    const drag = S.drag;
    if (drag?.type !== 'appliedRepair') return;
    const start = performance.now();
    S.drag = null;
    if (drag.frame) cancelAnimationFrame(drag.frame);
    if (view.hasPointerCapture(drag.pointerId)) view.releasePointerCapture(drag.pointerId);
    if (discard) for (const tile of drag.tiles.values()) putAppliedRepairBounds(tile.bounds);
    else {
      rasterAppliedRepair(drag);
      if (drag.count && canAllocateProjectBytes(drag.count * 28 + drag.tiles.size * appliedRepairTileSize ** 2 * 7 +
          (writableRepairMaterials.has(S.recolor.materialWeights) ? 0 : S.recolor.materialWeights?.byteLength || 0))) {
        const session = drag.session;
        const record = { type: 'recolor', idx: new Uint32Array(drag.count), count: 0,
          old: new Uint32Array(drag.count), new: new Uint32Array(drag.count), repairData: new Uint32Array(drag.count * 4),
          material: session.material === S.recolor.materialWeights ? session.material : null };
        const patches = Array.from(drag.tiles.values(), tile => [tile, tile.patch || computeAppliedRepairTile(drag, tile)]);
        for (const [tile, patch] of patches) presentAppliedRepairTile(drag, tile, patch, record);
        if (record.count) {
          if (record.count < drag.count) for (const key of ['idx', 'old', 'new', 'repairData'])
            record[key] = record[key].slice(0, record.count * (key === 'repairData' ? 4 : 1));
          if (record.materialChanged) restoreAppliedRepairMaterial(record, false);
          S.recolor.dirty = true;
          pushHistory({ type: record.type, idx: record.idx, old: record.old, new: record.new, repairData: record.repairData,
            value: { repairId: session.id, repairMaterial: !!record.materialChanged } });
          setRecolorStatus(drag.erase ? '已擦除这次漆，可撤销' : '已修正这笔换漆，可撤销', 'ok');
        }
      } else if (drag.count) {
        for (const tile of drag.tiles.values()) putAppliedRepairBounds(tile.bounds);
        setRecolorStatus('这笔修正超过当前内存预算，请缩短笔迹', 'warn');
      }
      S.recolor.timings.appliedRepair = { pixels: drag.count, renderedPixels: drag.renderedPixels,
        tiles: drag.tiles.size, rasterMs: drag.rasterMs, longestFrameMs: drag.longestFrameMs, settleMs: performance.now() - start };
    }
    updateRecolorUI(); applyCursor(); requestRender();
  }

  function restoreAppliedRepairMaterial(entry, isUndo) {
    const previous = S.recolor.materialWeights;
    if (!previous) return;
    const next = writableRepairMaterials.has(previous) ? previous : previous.slice();
    let count = S.recolor.materialCount;
    for (let i = 0; i < entry.idx.length; i++) {
      const p = entry.idx[i], weight = entry.repairData[i * 4 + Number(!isUndo)] >>> 24;
      count += Number(!!weight) - Number(!!next[p]);
      next[p] = weight;
    }
    if (appliedRepairSession?.material === previous) appliedRepairSession.material = next;
    writableRepairMaterials.add(next);
    recolorArrayIds.delete(next);
    S.recolor.materialWeights = next;
    S.recolor.materialCount = count;
  }

  const previewTileSize = 256, largeLiveFilterMask = 250000;
  const previewCoverage = new WeakMap();
  let previewFrame = null;
  let paintComparison = null;

  function closePaintComparison(restore) {
    const session = paintComparison;
    if (!session) return;
    paintComparison = null;
    cancelAnimationFrame(session.frame);
    $('#paintComparePanel').hidden = true;
    $('#paintCompareCards').replaceChildren();
    $('#paintCompareOpen').setAttribute('aria-expanded', 'false');
    if (!restore) return;
    clearRecolorPreviewLayers();
    S.recolor.repairing = session.repairing;
    S.recolor.repairErase = session.erase;
    setRecolorStatus(session.status, session.kind);
    updateRecolorUI(); applyCursor(); requestRender();
    if (session.preview) renderRecolorPreview();
  }

  function openPaintComparison() {
    if (paintComparison) {
      $('#paintCompareBody').hidden = false;
      updateCompareControls();
      return;
    }
    const weights = recolorWeightKey(), bounds = weights && coverageForPreview(weights).bounds;
    if (!bounds || !S.img || S.recolor.maskPending || S.transparent) return;
    const current = normalizeHex(S.color), options = $('#paintCompareSource');
    options.replaceChildren(new Option('当前试色 ' + current.toUpperCase(), 'current'), new Option('自定义色值', 'custom'));
    for (const [name, entries] of [['工程色板', S.projectSwatches], ['最近使用', S.recents.map(hex => ({ hex }))]]) {
      if (!entries.length) continue;
      const group = document.createElement('optgroup');
      group.label = name;
      for (const swatch of entries) group.append(new Option((swatch.name ? swatch.name + ' ' : '') + swatch.hex.toUpperCase(), normalizeHex(swatch.hex)));
      options.append(group);
    }
    const others = Array.from(options.options).map(option => option.value).filter(v => /^#/.test(v) && v !== current);
    const width = bounds.x1 - bounds.x0 + 1, height = bounds.y1 - bounds.y0 + 1;
    const padding = Math.max(8, Math.round(Math.max(width, height) * .10));
    const session = paintComparison = { weights, colors: [current, ...others.slice(0, 1)], selected: current,
      preview: S.recolor.previewOn, repairing: S.recolor.repairing, erase: S.recolor.repairErase,
      status: S.recolor.status, kind: S.recolor.statusKind, zoom: 1, frame: 0, generation: 0,
      originX: (bounds.x0 + bounds.x1) / 2, originY: (bounds.y0 + bounds.y1) / 2,
      width: Math.min(S.W, width + 2 * padding), height: Math.min(S.H, height + 2 * padding) };
    session.x = session.originX; session.y = session.originY;
    options.value = 'custom';
    $('#paintCompareHex').value = '';
    $('#paintCompareOpen').setAttribute('aria-expanded', 'true');
    $('#paintComparePanel').hidden = $('#paintCompareBody').hidden = false;
    completeRecolorRepair(); hideAdditionOverlay();
    buildCompareCards();
    // A first preview may still be estimating the photo's lighting. The cards reuse it.
    Promise.resolve(renderRecolorPreview()).then(() => { if (paintComparison === session) queueCompareCrops(); });
  }

  function chooseCompareColor(hex) {
    paintComparison.selected = hex;
    updateCompareControls();
    renderRecolorPreview();
  }

  function updateCompareControls() {
    const s = paintComparison;
    if (!s) return;
    const collapsed = $('#paintCompareBody').hidden;
    $('#paintCompareWhole').textContent = collapsed ? '展开比较' : '看整机';
    $('#paintCompareWhole').setAttribute('aria-expanded', String(!collapsed));
    $('#paintCompareLabel').textContent = (s.colors.length < 2 && !collapsed ? '再加入一种漆色' : '整机试色 ' + s.selected.toUpperCase());
    $('#paintCompareHex').hidden = $('#paintCompareSource').value !== 'custom';
    $('#paintCompareAdd').disabled = s.colors.length === 3;
    $('#paintCompareZoomIn').disabled = s.zoom >= 8;
    $('#paintCompareZoomOut').disabled = s.zoom <= 1;
    for (const button of $('#paintCompareCards').querySelectorAll('[data-paint-hex]'))
      button.setAttribute('aria-pressed', String(button.dataset.paintHex === s.selected));
  }

  function buildCompareCards() {
    const s = paintComparison, list = $('#paintCompareCards');
    list.replaceChildren();
    for (const hex of s.colors) {
      const card = document.createElement('div'), button = document.createElement('button'), label = document.createElement('span');
      const canvas = document.createElement('canvas'), swatch = document.createElement('i'), remove = document.createElement('button');
      card.className = 'compare-card'; button.type = remove.type = 'button'; button.dataset.paintHex = hex;
      swatch.style.backgroundColor = hex;
      const name = S.projectSwatches.find(entry => normalizeHex(entry.hex) === hex)?.name;
      label.append(swatch, (name ? name + ' ' : '') + hex.toUpperCase());
      button.title = '点击在整机预览，拖动图片同步查看局部'; button.append(canvas, label);
      remove.textContent = '×'; remove.className = 'compare-remove'; remove.disabled = s.colors.length === 1;
      remove.setAttribute('aria-label', '移除 ' + hex.toUpperCase());
      remove.onclick = () => {
        s.colors.splice(s.colors.indexOf(hex), 1);
        if (s.selected === hex) chooseCompareColor(s.colors[0]);
        buildCompareCards(); queueCompareCrops();
      };
      let drag = null, moved = false;
      canvas.onpointerdown = e => {
        if (e.button !== 0) return;
        moved = false; drag = { id: e.pointerId, x: e.clientX, y: e.clientY, cx: s.x, cy: s.y };
        canvas.setPointerCapture(e.pointerId);
      };
      canvas.onpointermove = e => {
        if (!drag || drag.id !== e.pointerId) return;
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (!moved && Math.hypot(dx, dy) < 3) return;
        moved = true;
        const crop = comparisonCrop(s), rect = canvas.getBoundingClientRect();
        const scale = Math.min(rect.width / crop.w, rect.height / crop.h);
        s.x = clamp(drag.cx - dx / scale, (crop.w - 1) / 2, S.W - (crop.w + 1) / 2);
        s.y = clamp(drag.cy - dy / scale, (crop.h - 1) / 2, S.H - (crop.h + 1) / 2);
        queueCompareCrops();
      };
      canvas.onpointerup = canvas.onpointercancel = () => { drag = null; };
      button.onclick = e => { if (!moved || e.detail === 0) chooseCompareColor(hex); moved = false; };
      card.append(button, remove); list.append(card);
    }
    updateCompareControls();
  }

  function comparisonCrop(s) {
    const w = Math.max(1, Math.round(s.width / s.zoom)), h = Math.max(1, Math.round(s.height / s.zoom));
    return { x: clamp(Math.round(s.x - (w - 1) / 2), 0, S.W - w),
      y: clamp(Math.round(s.y - (h - 1) / 2), 0, S.H - h), w, h };
  }

  function queueCompareCrops() {
    const s = paintComparison;
    if (!s) return;
    s.generation++;
    cancelAnimationFrame(s.frame);
    if ($('#paintCompareBody').hidden) return;
    const generation = s.generation;
    $('#paintCompareCards').setAttribute('aria-busy', 'true');
    s.frame = requestAnimationFrame(() => renderCompareCrops(s, generation));
  }

  async function renderCompareCrops(s, generation) {
    const stale = () => paintComparison !== s || s.generation !== generation || s.weights !== recolorWeightKey();
    const inputs = await preparePreviewInputs(s.weights, stale);
    if (!inputs || stale()) return;
    const crop = comparisonCrop(s), { x, y, w, h } = crop;
    // Only one native crop is staged. Retained cards are bounded and never own a full photo buffer.
    const scratch = makeCanvas(w, h), ctx = scratch.getContext('2d', { willReadFrequently: true });
    const scale = Math.min(1, 540 / w, 380 / h);
    const width = Math.max(1, Math.round(w * scale)), height = Math.max(1, Math.round(h * scale));
    const list = $('#paintCompareCards');
    let slice = performance.now();
    try {
      for (const button of list.querySelectorAll('[data-paint-hex]')) {
        const transfer = previewTransfer(inputs, button.dataset.paintHex);
        for (let row = 0; row < h; row += 16) {
          const rows = Math.min(16, h - row);
          const strip = new ImageData(w, rows);
          transfer({ patchBounds: { x0: x, x1: x + w - 1, y0: y + row, y1: y + row + rows - 1 }, out: strip.data });
          ctx.putImageData(strip, 0, row);
          if (performance.now() - slice >= 8) {
            if (window.scheduler?.yield) await window.scheduler.yield();
            else await new Promise(resolve => setTimeout(resolve, 0));
            if (stale()) return;
            slice = performance.now();
          }
        }
        ctx.save(); ctx.translate(-x, -y); drawPaintComposition(ctx, null); ctx.restore();
        const canvas = button.querySelector('canvas');
        canvas.width = width; canvas.height = height;
        canvas.getContext('2d', { willReadFrequently: true }).drawImage(scratch, 0, 0, width, height);
        canvas.dataset.crop = [x, y, w, h].join(',');
      }
      list.setAttribute('aria-busy', 'false');
    } finally { scratch.width = 0; }
  }

  function bindPaintComparison() {
    $('#paintCompareOpen').onclick = openPaintComparison;
    $('#paintCompareCancel').onclick = () => closePaintComparison(true);
    $('#paintCompareWhole').onclick = () => {
      const body = $('#paintCompareBody'); body.hidden = !body.hidden; updateCompareControls(); queueCompareCrops();
    };
    $('#paintCompareSource').onchange = updateCompareControls;
    $('#paintCompareAdd').onclick = () => {
      const s = paintComparison, source = $('#paintCompareSource').value;
      const value = source === 'current' ? S.color : source === 'custom' ? $('#paintCompareHex').value.trim() : source;
      if (!/^#?(?:[a-f\d]{3}|[a-f\d]{6})$/i.test(value)) { toast('请输入 3 位或 6 位十六进制色值'); $('#paintCompareHex').focus(); return; }
      const hex = normalizeHex(value);
      if (s.colors.includes(hex)) { chooseCompareColor(hex); return; }
      if (s.colors.length >= 3) return;
      s.colors.push(hex); buildCompareCards(); queueCompareCrops();
    };
    for (const [id, factor] of [['#paintCompareZoomOut', .5], ['#paintCompareZoomIn', 2], ['#paintCompareFit', 0]]) {
      $(id).onclick = () => {
        const s = paintComparison; s.zoom = factor ? clamp(s.zoom * factor, 1, 8) : 1;
        if (!factor) { s.x = s.originX; s.y = s.originY; }
        updateCompareControls(); queueCompareCrops();
      };
    }
    document.addEventListener('photo-protection-change', queueCompareCrops);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && paintComparison && !document.querySelector('dialog[open]')) {
        e.preventDefault(); e.stopImmediatePropagation(); closePaintComparison(true);
      }
    }, true);
  }

  function paintWriteWeights(weights, swatch, changes, appliedWeights) {
    const { paintCoats, materialWeights } = S.recolor;
    if (!changes && !photoProtectionMask && (!materialWeights || !paintCoats)) return weights;
    const read = weights.get ? p => weights.get(p) : p => weights[p];
    const source = S.srcData.data;
    const previous = appliedWeights && S.recolorImage.data;
    const calibrated = !!currentPaintLightAnchor();
    const recoat = new Set();
    if (materialWeights && paintCoats && ColorRangeRecolor.matchesOpaquePaint && !calibrated && !photoPartDraft?.restored) {
      const opaque = 255 * 0x1000000 + swatch;
      for (const {x, y} of S.recolor.seeds) {
        if (x <= 0 || y <= 0 || x >= S.W - 1 || y >= S.H - 1) continue;
        const p = y * S.W + x;
        // An explicit click can correct an old, inconsistent full coat on a
        // continuous painted face. Optical edges and unclicked highlights keep
        // the ordinary same-swatch limit.
        if (paintCoats[p] === opaque && paintCoats[p-1] === opaque && paintCoats[p+1] === opaque &&
            paintCoats[p-S.W] === opaque && paintCoats[p+S.W] === opaque &&
            !ColorRangeRecolor.matchesOpaquePaint(S.recolorImage.data, p*4, swatch)) recoat.add(p);
      }
    }
    return { length: weights.length, get(p) {
      const raw = read(p), weight = protectedWeight(p, raw);
      if (!weight) return 0;
      const old = paintCoats?.[p] || 0;
      // Only the active material can retain coverage. Starting a new material,
      // tinting the pixel or using a different swatch permits a fresh application.
      if (!calibrated && !photoPartDraft?.restored && materialWeights?.[p] && (old & 0xffffff) === swatch &&
          (old >>> 24) >= weight &&
          !(weight === 255 && (recoat.has(p) ||
            ColorRangeRecolor.unpaintedPhotoHighlight(source, S.recolorImage.data, p * 4, swatch)))) return 0;
      if (changes && source[p * 4 + 3] >= 8 && old !== (weight * 0x1000000 + swatch))
        changes.add(p, weight, old);
      if (previous && previous[p * 4 + 3] >= 8) appliedWeights[p] = weight;
      return raw;
    } };
  }

  function restorePaintChanges(spans, swatch, undo) {
    if (!spans) return;
    const coats = S.recolor.paintCoats ||= new Uint32Array(S.W * S.H);
    for (let i = 0; i < spans.length; i += 3) {
      const weight = spans[i] & 255;
      const value = undo ? spans[i + 2] : weight ? weight * 0x1000000 + swatch : 0;
      coats.fill(value, spans[i] >>> 8, spans[i + 1]);
    }
  }

  function coverageForPreview(weights) {
    let entry = previewCoverage.get(weights) || previewCoverage.get(recolorWeightKey());
    if (entry) { previewCoverage.set(weights, entry); return entry; }
    // A hand-corrected mask has no selection-job index. Index it once,
    // including brush strokes outside the original bounding box.
    const tiles = new Set(), columns = Math.ceil(S.W / previewTileSize);
    let x0 = S.W, y0 = S.H, x1 = -1, y1 = -1;
    for (let p = 0; p < weights.length; p++) if (weights[p]) {
      const x = p % S.W, y = Math.floor(p / S.W);
      tiles.add(Math.floor(y / previewTileSize) * columns + Math.floor(x / previewTileSize));
      x0 = Math.min(x0, x); y0 = Math.min(y0, y);
      x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    entry = { tiles: Array.from(tiles), bounds: x1 < 0 ? null : { x0, y0, x1, y1 } };
    previewCoverage.set(weights, entry);
    return entry;
  }

  function tileBounds(tile, bounds) {
    const columns = Math.ceil(S.W / previewTileSize);
    const x = (tile % columns) * previewTileSize, y = Math.floor(tile / columns) * previewTileSize;
    return { x0: Math.max(x, bounds.x0), y0: Math.max(y, bounds.y0),
      x1: Math.min(x + previewTileSize - 1, bounds.x1), y1: Math.min(y + previewTileSize - 1, bounds.y1) };
  }

  // Preserve absolute scanline order for packed tint pairs, coat spans and undo.
  // Empty tile bands and gaps between distant selected tiles can be skipped.
  function sparseCommitBands(index) {
    const box = index.bounds;
    if (!box || !index.tiles?.length) return null;
    const area = (box.x1 - box.x0 + 1) * (box.y1 - box.y0 + 1);
    // Small bounds already fit one direct kernel call. Splitting a short,
    // wide strip into hundreds of single-row calls costs more than its gaps.
    if (area <= 262144) return null;
    const bands = [];
    let visited = 0;
    for (const id of Array.from(index.tiles).sort((a, b) => a - b)) {
      const rect = tileBounds(id, box);
      visited += (rect.x1 - rect.x0 + 1) * (rect.y1 - rect.y0 + 1);
      if (!bands.length || bands.at(-1)[0].y0 !== rect.y0) bands.push([]);
      const band = bands.at(-1), previous = band.at(-1);
      if (previous && previous.x1 + 1 === rect.x0) previous.x1 = rect.x1;
      else band.push(rect);
    }
    return visited * 2 < area ? bands : null;
  }

  function* commitStrips(box, bands) {
    for (const band of bands || [[box]]) {
      const step = band.length === 1 ? 8 : 1;
      for (let y = band[0].y0; y <= band[0].y1; y += step) {
        for (const rect of band) yield { ...rect, y0: y, y1: Math.min(y + step - 1, rect.y1) };
      }
    }
  }

  function unionBounds(a, b) {
    if (!a || !b) return a || b;
    return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0),
      x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
  }

  function sameTileInputs(bounds, current, prior, paint) {
    if (!prior.weights || !!prior.references !== !!current.references || !!prior.edges !== !!current.edges ||
        prior.automaticWeights !== current.automaticWeights) return false;
    if (prior.weights === current.weights && prior.references === current.references && prior.edges === current.edges) return true;
    const read = (map, p) => map?.get ? map.get(p) : map?.[p];
    if (paint && prior.weights !== current.weights) {
      // The finish filter reads the original surface outside this tile.
      const halo = ColorRangeRecolor.paintToneHalo;
      const left = Math.max(0, bounds.x0 - halo), right = Math.min(S.W - 1, bounds.x1 + halo);
      const top = Math.max(0, bounds.y0 - halo), bottom = Math.min(S.H - 1, bounds.y1 + halo);
      for (let y = top; y <= bottom; y++) for (let p = y * S.W + left, end = y * S.W + right; p <= end; p++)
        if (read(prior.weights, p) !== read(current.weights, p)) return false;
    }
    for (let y = bounds.y0; y <= bounds.y1; y++) {
      for (let p = y * S.W + bounds.x0, end = y * S.W + bounds.x1; p <= end; p++) {
        const weight = read(current.weights, p);
        if (weight !== read(prior.weights, p)) return false;
        if (weight && (read(prior.references, p) !== read(current.references, p) ||
            read(prior.edges, p) !== read(current.edges, p))) return false;
      }
    }
    return true;
  }

  // Keep the original sampling boundary for a photo edge and the original
  // source swatch for hue adjustments when replaying different saved parts.
  function transferPhotoRange(source, W, H, selection, target, replacement, options) {
    if (options.mode === 'color-filter') {
      // Resolve permission as selection coverage before the linear-light
      // filter. Mixing RGB afterward would no longer conserve luminance.
      if (photoProtectionBounds) {
        const weights = selection.weights;
        const read = weights.get ? p => weights.get(p) : p => weights[p];
        selection = { ...selection, weights: { length: weights.length, get: p => protectedWeight(p, read(p)) } };
      }
      return transferPartRange(source, W, H, selection, target, replacement, options);
    }
    const result = transferPartRange(source, W, H, selection, target, replacement, options);
    if (!photoProtectionBounds || options.rendered || !result.bounds) return result;
    // The photo kernel has already resolved foreground/background mixing. Apply the
    // remaining permission against the visible undercoat, without treating a
    // sticker mask as new evidence for material, exposure or foreground sampling.
    const raw = recolorWeightKey(), read = raw.get ? p => raw.get(p) : p => raw[p];
    const draft = options.historyDraft;
    if (draft) {
      let used = 0;
      for (let i = draft.count, end = i + result.count; i < end; i++) {
        const p = draft.idx[i], old = draft.old[i];
        let rgb = draft.new[i];
        if (photoProtectionMask[p]) {
          const weight = read(p), alpha = weight ? protectedWeight(p, weight)/weight : 0;
          rgb = recolorPack(Math.round((old >>> 16) + ((rgb >>> 16) - (old >>> 16))*alpha),
            Math.round((old >>> 8 & 255) + ((rgb >>> 8 & 255) - (old >>> 8 & 255))*alpha),
            Math.round((old & 255) + ((rgb & 255) - (old & 255))*alpha));
          if (rgb === old) continue;
        }
        const j = draft.count + used++;
        draft.idx[j] = p; draft.old[j] = old; draft.new[j] = rgb;
      }
      result.count = used;
    } else if (options.out) {
      const box = options.patchBounds, dest = options.out, m = photoProtectionBounds, b = result.bounds;
      for (let y = Math.max(b.y0,m.y0); y <= Math.min(b.y1,m.y1); y++)
        for (let x = Math.max(b.x0,m.x0); x <= Math.min(b.x1,m.x1); x++) {
          const p = y*W + x;
          if (!photoProtectionMask[p]) continue;
          const weight = read(p), effective = protectedWeight(p, weight);
          if (weight === effective) continue;
          const k = p*4, d = box ? ((y-box.y0)*(box.x1-box.x0+1) + x-box.x0)*4 : k;
          if (dest[d] === source[k] && dest[d+1] === source[k+1] && dest[d+2] === source[k+2]) continue;
          const alpha = effective/weight;
          for (let c = 0; c < 3; c++) dest[d+c] = Math.round(source[k+c] + (dest[d+c]-source[k+c])*alpha);
          if (dest[d] === source[k] && dest[d+1] === source[k+1] && dest[d+2] === source[k+2]) result.count--;
        }
    }
    return result;
  }

  function transferPartRange(source, W, H, selection, target, replacement, options) {
    const group = photoPartDraft?.group;
    const transfer = opts => ColorRangeRecolor.selectiveColorTransfer(source, W, H, selection, target, replacement, opts);
    if (!group || !group.scoped || options.rendered) return transfer(options);
    const patch = options.patchBounds, box = patch || options.bounds;
    const sources = [target, ...group.members.map(member => member.part.target)];
    const regions = [null, ...group.members.map(member => member.region)];
    let count = 0, bounds = null;
    for (let y = box.y0; y <= box.y1; y++) {
      for (let x = box.x0; x <= box.x1;) {
        const start = x, owner = group.owners[y * W + x++];
        while (x <= box.x1 && regions[group.owners[y * W + x]] === regions[owner]) x++;
        const span = { x0: start, x1: x - 1, y0: y, y1: y };
        const opts = { ...options, regionMask: regions[owner] };
        if (patch) {
          opts.patchBounds = span;
          opts.out = options.out.subarray(4 * ((y - box.y0) * (box.x1 - box.x0 + 1) + start - box.x0));
        } else opts.bounds = span;
        if (options.historyDraft) opts.historyDraft = { ...options.historyDraft, count: options.historyDraft.count + count };
        // A filter operation uses one exposure curve, including partial
        // rerenders and later brush fixes. Per-part lighting is only for paint.
        const sample = options.mode === 'color-filter' ? target : sources[owner];
        const result = ColorRangeRecolor.selectiveColorTransfer(source, W, H, selection, sample, replacement, opts);
        count += result.count;
        bounds = unionBounds(bounds, result.bounds);
      }
    }
    return { count, bounds };
  }

  async function preparePreviewInputs(weights, cancelled) {
    const mode = S.recolor.transferMode;
    if (cancelled()) return;
    let references = mode === 'paint' ? (currentPaintLightAnchor()?.references || recolorReferences(weights)) : null;
    if (mode === 'paint' && !references && ColorRangeRecolor.buildPaintReferencesAsync) {
      references = await prepareRecolorReferences(weights, cancelled);
      if (!references || cancelled()) return;
    }
    const automatic = recolorPaint?.automatic || recolorPaint;
    const edgeSamples = peekRecolorField(automatic, 'edgeSamples');
    const automaticWeights = mode === 'paint' && S.recolor.editedMask ? peekRecolorField(automatic, 'weights') : undefined;
    return { weights, automatic, references, edgeSamples, automaticWeights };
  }

  // Both the main preview and comparison crops address the original photo coordinates.
  function previewTransfer(inputs, color) {
    const { weights, references, edgeSamples, automaticWeights } = inputs;
    const mode = S.recolor.transferMode, replacement = hexToRgb(color);
    const selection = { weights: mode === 'paint' ? paintWriteWeights(weights, replacement) : weights,
      surfaceWeights: weights, edgeSamples, automaticWeights };
    const options = { coverage: S.recolor.coverage, mode, paintFinish: true, paintShape: true,
      filterExposure: activeFilterExposure(), fixedPaintLight: !!currentPaintLightAnchor(),
      originalData: S.srcData.data, paintReferenceY: S.recolor.paintReferenceY,
      paintReferences: references, referenceSpace: 'photo', regionMask: recolorRestricted() ? recolorSearchRegion() : null,
      replacePhotoPaint: !!photoPartDraft?.restored, paintCoats: S.recolor.paintCoats, materialWeights: S.recolor.materialWeights };
    return output => transferPhotoRange(S.recolorImage.data, S.W, S.H, selection, S.recolor.target, replacement, { ...options, ...output });
  }

  function normalizeFilterExposure(value) {
    return Number.isFinite(value) ? Math.max(-60, Math.min(60, Math.round(value))) : 0;
  }

  function activeFilterExposure() {
    return S.recolor.transferMode === 'color-filter' ? S.recolor.filterExposure : 0;
  }

  function syncFilterExposure() {
    const value = S.recolor.filterExposure, slider = $('#recolorFilterExposure');
    const offset = 50 + value * 50/60;
    slider.value = value;
    slider.style.setProperty('--exposure-start', Math.min(50, offset) + '%');
    slider.style.setProperty('--exposure-end', Math.max(50, offset) + '%');
    const label = (value > 0 ? '+' : value < 0 ? '−' : '') + Math.abs(value) + '%';
    $('#recolorFilterExposureValue').value = label;
    slider.setAttribute('aria-valuetext', label);
  }

  function photoTransferMode(style) {
    return style === 'color-filter' ? style : 'paint';
  }

  function setPhotoTransferStyle(style) {
    S.recolor.transferMode = photoTransferMode(style);
  }

  function currentPaintColor() { return paintComparison?.selected || S.color; }

  function updateFilterPaintHint() {
    const hint = $('#recolorFilterHint');
    if (S.recolor.transferMode !== 'color-filter' || S.transparent) { hint.hidden = true; return; }
    const { r, g, b } = ColorRangeRecolor.toRgb(currentPaintColor());
    hint.hidden = .2126*r + .7152*g + .0722*b >= 115;
  }

  function currentPreviewSettings() {
    const r = S.recolor;
    return [r.target, currentPaintColor(), r.transferMode, r.coverage, r.paintReferenceY, photoProtectionRevision,
      currentPaintLightAnchor()?.encoded, activeFilterExposure()];
  }

  async function renderRecolorPreview() {
    clearTimeout(recolorPreviewTimer);
    recolorPreviewTimer = 0;
    if (!S.img || !S.recolorImage || !recolorWeightKey() || S.recolor.maskPending) return;
    if (S.transparent) { clearRecolorPreviewLayers(); updateRecolorUI(); return; }
    const request = ++recolorPreviewRequest, version = recolorImageVersion, protection = photoProtectionRevision;
    const source = S.recolorImage.data, weights = recolorWeightKey();
    const color = currentPaintColor(), mode = S.recolor.transferMode;
    const filterExposure = activeFilterExposure(), started = performance.now();
    const cancelled = () => request !== recolorPreviewRequest || version !== recolorImageVersion || weights !== recolorWeightKey() ||
      currentPaintColor() !== color || S.recolor.transferMode !== mode || activeFilterExposure() !== filterExposure || S.transparent || protection !== photoProtectionRevision;
    S.recolor.previewOn = true;
    updateRecolorBar();
    const inputs = await preparePreviewInputs(weights, cancelled);
    if (!inputs || cancelled()) return;
    const { automatic, references, edgeSamples, automaticWeights } = inputs;
    const transfer = previewTransfer(inputs, color);
    // Large filter trials use shorter strips and give the event loop a paint/input turn.
    const largeFilter = mode === 'color-filter' && S.recolor.count > largeLiveFilterMask;
    const stripRows = largeFilter ? 16 : 32;
    const prior = previewFrame?.version === version ? previewFrame : null;
    const settings = currentPreviewSettings();
    const sameSettings = prior && settings.every((value, i) => value === prior.settings[i]);
    const current = { weights, references, edges: edgeSamples || null, automaticWeights };
    const oldInputs = prior && { weights: prior.weights?.deref(), references: prior.references?.deref(),
      edges: prior.edges?.deref(), automaticWeights: prior.automaticWeights?.deref() };
    const index = coverageForPreview(weights);
    const tiles = new Map(Array.from(index.tiles, id => [id, { bounds: tileBounds(id, index.bounds), count: 0, faces: new Set() }]));
    const dirty = new Set([...(prior?.tiles.keys() || []), ...tiles.keys()]);
    const patches = [];
    const dirtyTileIds = [], affectedFaces = new Set();
    const faces = automatic && peekRecolorField(automatic, 'faceIds');
    // On the first frame the final ImageData itself can serve as private staging.
    // Later frames stage only changed rectangles until the entire request succeeds.
    const availableBytes = S.memoryBudgetBytes - estimateRuntimeBytes();
    let stagedBytes = prior ? 0 : source.byteLength * (S.recolorPreviewCanvas ? 1 : 2);
    const withinBudget = () => {
      if (stagedBytes <= availableBytes) return true;
      clearRecolorPreviewLayers();
      setRecolorStatus('预览缓冲区超过当前内存预算，可先应用或取消当前范围', 'warn');
      updateRecolorUI(); requestRender();
      return false;
    };
    if (!withinBudget()) return;
    const firstImage = prior ? null : new ImageData(source.slice(), S.W, S.H);
    let dirtyBounds = null;
    let count = 0, transferCpuMs = 0, sliceStarted = performance.now(), pixels = 0, tileCount = 0;
    for (const id of dirty) {
      const last = prior?.tiles.get(id), next = tiles.get(id);
      const rect = unionBounds(last?.bounds, next?.bounds);
      if (next && last && sameSettings && prior.hasEdges === !!edgeSamples && sameTileInputs(rect, current, oldInputs, mode === 'paint')) {
        next.count = last.count;
        next.faces = last.faces;
      } else {
        tileCount++;
        dirtyTileIds.push(id);
        if (last) for (const face of last.faces) affectedFaces.add(face);
        if (next && !faces) next.faces.add(1);
        dirtyBounds = unionBounds(dirtyBounds, rect);
        const width = rect.x1 - rect.x0 + 1;
        if (prior) {
          stagedBytes += width * (rect.y1 - rect.y0 + 1) * 4;
          if (!withinBudget()) return;
        }
        const patch = prior ? new ImageData(width, rect.y1 - rect.y0 + 1) : null;
        if (patch) patches.push({ bounds: rect, patch });
        for (let y = rect.y0; y <= rect.y1; y += stripRows) {
          const bounds = { ...rect, y0: y, y1: Math.min(y + stripRows - 1, rect.y1) };
          const cpuStart = performance.now();
          const output = patch
            ? { out: patch.data.subarray((y - rect.y0) * width * 4), patchBounds: bounds }
            : { out: firstImage.data, bounds };
          const transferred = transfer({ ...output, faceIds: faces, affectedFaces: next?.faces });
          transferCpuMs += performance.now() - cpuStart;
          if (next) next.count += transferred.count;
          pixels += width * (bounds.y1 - y + 1);
          if (performance.now() - sliceStarted >= 7) {
            if (!largeFilter && window.scheduler?.yield) await window.scheduler.yield();
            else await new Promise(resolve => setTimeout(resolve, 0));
            if (cancelled()) return;
            sliceStarted = performance.now();
          }
        }
        if (next) for (const face of next.faces) affectedFaces.add(face);
      }
      if (next) count += next.count;
    }
    if (cancelled()) return;
    if (!S.recolorPreviewCtx) {
      S.recolorPreviewCanvas = makeCanvas(S.W, S.H);
      S.recolorPreviewCtx = S.recolorPreviewCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (firstImage) S.recolorPreviewImage = firstImage;
    const dest = S.recolorPreviewImage.data;
    for (const { bounds, patch } of patches) {
      const stride = patch.width * 4;
      for (let row = 0; row < patch.height; row++) {
        dest.set(patch.data.subarray(row * stride, (row + 1) * stride), ((bounds.y0 + row) * S.W + bounds.x0) * 4);
      }
    }
    if (!prior || pixels >= weights.length / 2) S.recolorPreviewCtx.putImageData(S.recolorPreviewImage, 0, 0);
    else for (const { bounds, patch } of patches) S.recolorPreviewCtx.putImageData(patch, bounds.x0, bounds.y0);
    const weak = value => value && typeof WeakRef === 'function' ? new WeakRef(value) : null;
    previewFrame = { request, version, tiles, settings, weights: weak(weights), references: weak(references),
      edges: weak(edgeSamples), hasEdges: !!edgeSamples, automaticWeights: weak(automaticWeights) };
    S.recolor.timings.previewTiles = tileCount;
    S.recolor.timings.previewRequest = request;
    S.recolor.timings.previewDirtyTiles = dirtyTileIds;
    S.recolor.timings.previewAffectedFaces = Array.from(affectedFaces);
    S.recolor.timings.previewColorChanged = !prior || prior.settings[1] !== color;
    S.recolor.timings.previewModeChanged = !prior || prior.settings[2] !== mode;
    S.recolor.timings.previewDirtyBounds = dirtyBounds;
    S.recolor.timings.previewPixels = pixels;
    S.recolor.timings.previewScratchBytes = firstImage ? 0 : pixels * 4;
    S.recolor.previewCount = count;
    S.recolor.timings.transferMs = performance.now() - started;
    S.recolor.timings.transferCpuMs = transferCpuMs;
    setRecolorStatus('正在预览 · 尚未应用 · ' + count.toLocaleString() + ' px · ' +
      (S.recolor.limited ? '范围已收紧，可返回修正选区核对' : '确认后点「应用改色」'), S.recolor.limited ? 'warn' : '');
    updateRecolorUI(); requestRender();
    return count;
  }

  function previewRecolor() {
    if (correctionIntent || appliedRepairMode) return;
    if (!S.img || S.processing || S.drag?.type === 'recolorRepair' || S.drag?.type === 'backgroundEdit') return;
    cancelBackgroundMode();
    if (S.recolor.maskPending) {
      toast('正在计算颜色范围，请稍候');
      return;
    }
    if (!recolorWeightKey() || !S.recolor.count) {
      toast('请先标记需要换漆的区域');
      return;
    }
    if (S.transparent) {
      toast('请先在「颜色」里选择一个替换颜色');
      return;
    }
    if (directSelectionTool !== 'brush') completeRecolorRepair();
    showMaskOverPaint = false;
    hideAdditionOverlay();
    markPhotoTrialChanged();
    return renderRecolorPreview();
  }

  function cancelRecolorPending(silent) {
    const hadTrial = !!recolorWeightKey();
    recoveredPhotoTrial = false;
    showMaskOverPaint = false;
    lightAnchorPickWeights = null;
    cancelBackgroundMode();
    finishRecolorRepair();
    recolorPaint = null;
    S.recolor.pendingMaterialWeights = null;
    S.recolor.pendingMaterialCount = 0;
    S.recolor.coreWeights = null;
    invalidateRecolorWork(false);
    S.recolor.seeds = [];
    clearTimeout(recolorPreviewTimer);
    clearTimeout(recolorRebuildTimer);
    recolorPreviewTimer = 0;
    recolorRebuildTimer = 0;
    S.recolor.weights = null;
    S.recolor.count = 0;
    S.recolor.diagnostics = null;
    S.recolor.debug = null;
    S.recolor.excluding = false;
    S.recolor.maskPending = false;
    S.recolor.limited = false;
    releaseRecolorPreview();
    clearRecolorOutline();
    if (hadTrial && !silent) markProjectDirty('取消未应用的试色');
    if (!silent) setRecolorStatus('已取消本次换漆范围和预览');
    updateRecolorUI();
    requestRender();
  }

  let applySequence = 0;
  let pendingRecolorApplication = null;
  async function applyRecolor(options) {
    const job = commitRecolor(options);
    pendingRecolorApplication = job;
    try { return await job; }
    finally { if (pendingRecolorApplication === job) pendingRecolorApplication = null; }
  }

  async function commitRecolor({ frame, writePreview } = {}) {
    // The export choice explicitly confirms the visible paint, without confirming an orange removal proposal.
    if (appliedRepairMode || (correctionIntent && !writePreview)) return;
    const applyStarted = performance.now();
    if (!S.img || S.processing || !S.recolorImage) return;
    if (S.drag?.type === 'recolorRepair' || S.drag?.type === 'backgroundEdit') return;
    if (!writePreview) cancelBackgroundMode();
    if (S.recolor.maskPending) {
      if (writePreview || S.recolor.frozen || pendingPartChoice || !S.recolor.seeds.length) return;
      // Clicking Apply also ends a slider's sampling window. Wait for this exact range.
      const job = recolorRebuildTimer ? refreshRecolorSelection() : pendingAutoSelection;
      const id = recolorRequest, chosen = currentPaintColor(), mode = S.recolor.transferMode;
      const exposure = activeFilterExposure(), tool = S.tool;
      if (!job || !(await job) || id !== recolorRequest || chosen !== currentPaintColor() ||
          mode !== S.recolor.transferMode || exposure !== activeFilterExposure() || tool !== S.tool ||
          S.drag || S.processing || correctionIntent || appliedRepairMode) return;
    }
    if (!recolorWeightKey() || !S.recolor.count) {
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

    const applyId = ++applySequence;
    const color = currentPaintColor(), protection = photoProtectionRevision;
    const paintMode = S.recolor.transferMode === 'paint', filterExposure = activeFilterExposure();
    const weights = recolorWeightKey();
    if (photoProtectionMask && photoProtectionStats(weights).blocked === S.recolor.count) {
      toast('当前范围全部受保护，已保留原先的画面');
      return;
    }
    const anchor = currentPaintLightAnchor();
    let references = paintMode ? (anchor?.references || recolorReferences(weights)) : null;
    if (paintMode && !references && ColorRangeRecolor.buildPaintReferencesAsync) {
      const request = recolorRequest, version = recolorImageVersion;
      const cancelled = function () {
        return applyId !== applySequence || request !== recolorRequest || version !== recolorImageVersion || weights !== recolorWeightKey() ||
          S.recolor.transferMode !== 'paint' || currentPaintColor() !== color || protection !== photoProtectionRevision || S.transparent || S.processing ||
          (S.drag && S.drag.type === 'recolorRepair');
      };
      references = await prepareRecolorReferences(weights, cancelled);
      if (!references || cancelled()) return;
    }
    const materialBefore = S.recolor.materialWeights;
    const referenceBefore = S.recolor.materialReferenceY;
    let nextMaterial = paintMode ? S.recolor.pendingMaterialWeights : materialBefore;
    let nextMaterialCount = S.recolor.pendingMaterialCount;
    if (paintMode && nextMaterial && photoProtectionBounds) {
      nextMaterial = nextMaterial.slice();
      const m = photoProtectionBounds;
      for (let y = m.y0; y <= m.y1; y++) for (let p = y*S.W+m.x0; p <= y*S.W+m.x1; p++) {
        if (!photoProtectionMask[p]) continue;
        const pending = nextMaterial[p];
        const retained = Math.max(materialBefore?.[p] || 0, protectedWeight(p, pending));
        nextMaterialCount += Number(!!retained) - Number(!!pending);
        nextMaterial[p] = retained;
      }
    }
    const automatic = recolorPaint?.automatic || recolorPaint;
    const edgeSamples = peekRecolorField(automatic, 'edgeSamples');
    const automaticWeights = paintMode && S.recolor.editedMask ? peekRecolorField(automatic, 'weights') : undefined;
    const settings = [S.recolor.target, color, S.recolor.transferMode, S.recolor.coverage, S.recolor.paintReferenceY];
    const source = S.recolorImage.data, selection = { weights, surfaceWeights: weights, count: S.recolor.count, edgeSamples, automaticWeights };
    const requestId = recolorRequest, imageVersion = recolorImageVersion;
    const cancelled = () => applyId !== applySequence || requestId !== recolorRequest || imageVersion !== recolorImageVersion ||
      weights !== recolorWeightKey() || color !== currentPaintColor() || protection !== photoProtectionRevision || settings[2] !== S.recolor.transferMode || activeFilterExposure() !== filterExposure || S.transparent || S.processing;
    if (cancelled()) return;
    settings.push(protection, anchor?.encoded, filterExposure);
    const confirmedPreview = !!writePreview && frame === previewFrame && frame?.request === recolorPreviewRequest &&
      !recolorPreviewTimer && settings.every((value, i) => value === frame.settings[i]);
    if (writePreview && !confirmedPreview) {
      toast('试色已经更新，请确认画面后重新导出');
      return;
    }
    const usePreview = confirmedPreview || (previewFrame?.request === recolorPreviewRequest && previewFrame.version === recolorImageVersion && previewFrame.weights?.deref() === weights &&
      previewFrame.hasEdges === !!edgeSamples && previewFrame.edges?.deref() === (edgeSamples || undefined) &&
      (!paintMode || (previewFrame.references?.deref() === (references || undefined) &&
        previewFrame.automaticWeights?.deref() === automaticWeights)) &&
      settings.every((value, i) => value === previewFrame.settings[i]));
    const trackCoats = paintMode || !!S.recolor.paintCoats;
    S.recolor.timings.historyReservationBytes = selection.count * (12 + (trackCoats ? 12 : 0)) +
      (paintMode && !S.recolor.paintCoats ? weights.length * 4 : 0);
    if (!canAllocateProjectBytes(S.recolor.timings.historyReservationBytes)) {
      setRecolorStatus('本次改色需要的撤销记录超过当前内存预算', 'warn');
      updateRecolorUI();
      return;
    }
    const coverageIndex = coverageForPreview(weights), rect = coverageIndex.bounds;
    const bands = sparseCommitBands(coverageIndex);
    const replacement = hexToRgb(color);
    const priorCoats = S.recolor.paintCoats;
    const repairBytes = weights.length * (8 + (priorCoats ? 4 : 0));
    const captureRepair = rect && canAllocateProjectBytes(S.recolor.timings.historyReservationBytes + repairBytes);
    let correction = null;
    if (captureRepair) {
      const initial = new Uint8Array(S.W * S.H);
      correction = { id: applyId, W: S.W, H: S.H, original: S.srcData.data, before: source.slice(),
        appliedWeights: initial, correctedReferences: new Uint16Array(initial.length),
        mode: settings[2], paintFinish: true, paintShape: true, filterExposure, target: settings[0], replacement, coverage: settings[3], paintReferenceY: settings[4],
        paintReferences: references, fixedLightReference: !!anchor, edgeSamples, automaticWeights, materialBefore,
        coatsBefore: priorCoats?.slice(), regionMask: recolorRestricted() ? recolorSearchRegion() : null,
        replacePhotoPaint: !!photoPartDraft?.restored, material: nextMaterial, active: true };
    }
    const changes = trackCoats ? ProjectPersistence.coatChangeList() : null;
    if (paintMode) selection.weights = paintWriteWeights(weights, replacement, changes, correction?.appliedWeights);
    else if (correction) {
      const read = weights.get ? p => weights.get(p) : p => weights[p];
      selection.weights = { length: weights.length, get(p) {
        const weight = read(p);
        if (weight && source[p * 4 + 3] >= 8) correction.appliedWeights[p] = protectedWeight(p, weight);
        return weight;
      } };
    }
    const options = { collect: true, bounds: rect, rendered: usePreview ? S.recolorPreviewImage.data : null,
      coverage: S.recolor.coverage, mode: S.recolor.transferMode, paintFinish: true, paintShape: true,
      filterExposure, fixedPaintLight: !!anchor, originalData: S.srcData.data,
      paintReferenceY: S.recolor.paintReferenceY, paintReferences: references,
      referenceSpace: 'photo', regionMask: recolorRestricted() ? recolorSearchRegion() : null, replacePhotoPaint: !!photoPartDraft?.restored,
      paintCoats: S.recolor.paintCoats, materialWeights: S.recolor.materialWeights };
    const transfer = opts => transferPhotoRange(source, S.W, S.H, selection,
      settings[0], replacement, opts);
    let result;
    const grouped = photoPartDraft?.group;
    const staged = rect && (bands || photoProtectionMask || confirmedPreview || grouped && (grouped.scoped || !paintMode) ||
      (rect.x1 - rect.x0 + 1) * (rect.y1 - rect.y0 + 1) > 262144);
    if (staged) {
      const draft = { count: 0, bounds: null, idx: new Uint32Array(selection.count),
        old: new Uint32Array(selection.count), new: new Uint32Array(selection.count) };
      let sliceStart = performance.now();
      for (const bounds of commitStrips(rect, bands)) {
        const strip = transfer({ ...options, historyDraft: draft, bounds });
        draft.count += strip.count;
        draft.bounds = unionBounds(draft.bounds, strip.bounds);
        if (performance.now() - sliceStart >= 7) {
          if (window.scheduler?.yield) await window.scheduler.yield();
          else await new Promise(resolve => setTimeout(resolve, 0));
          if (cancelled()) return;
          sliceStart = performance.now();
        }
      }
      if (draft.count < selection.count) for (const key of ['idx','old','new']) draft[key] = draft[key].slice(0, draft.count);
      result = draft;
    } else result = transfer(options);
    const materialChanged = paintMode && nextMaterial && nextMaterialCount > 0 &&
      (!materialBefore || referenceBefore !== S.recolor.paintReferenceY ||
       S.recolor.materialCount !== nextMaterialCount ||
       (!result.count && nextMaterial.some(function (weight, p) { return weight !== materialBefore[p]; })));
    if (!paintMode && changes) for (const p of result.idx) {
      const old = S.recolor.paintCoats[p];
      if (old) changes.add(p, 0, old);
    }
    const coatChanges = changes?.finish();
    if (!result.count && !materialChanged && !coatChanges) {
      if (photoPartDraft?.restored) {
        const applied = appliedPhotoRange(weights, rect);
        cancelRecolorPending(true);
        S.lastDrawingSource = applied;
        updateRecolorUI();
      }
      toast('替换颜色与目标颜色相同，改色没有变化');
      return;
    }

    // Native cancel, write failure and an exhausted history budget all leave the draft editable.
    let outputWaitMs = 0;
    if (writePreview) {
      const outputStart = performance.now();
      const filename = await writePreview();
      if (!filename) return;
      outputWaitMs = performance.now() - outputStart;
      if (cancelled()) {
        toast((desktop ? '图片已导出：' : '已请求下载图片：') + filename + '（当前编辑内容已经变化）');
        return;
      }
      cancelBackgroundMode();
    }
    if (staged) {
      for (let i = 0; i < result.count; i++) {
        const k = result.idx[i] * 4, rgb = result.new[i];
        source[k] = rgb >>> 16; source[k + 1] = (rgb >>> 8) & 255; source[k + 2] = rgb & 255;
      }
    }
    if (result.bounds && bands) {
      for (const band of bands) for (const b of band) putAppliedRepairBounds(b);
    } else if (result.bounds) putAppliedRepairBounds(result.bounds);

    const applied = appliedPhotoRange(weights, rect);
    const libraryPartPaint = describePartPaint(color);
    const keepBrush = !writePreview && S.tool === 'recolor' && (S.recolor.repairing || directSelectionTool === 'brush');
    const keepErase = S.recolor.repairErase;
    recoveredPhotoTrial = false;
    showMaskOverPaint = false;
    finishRecolorRepair();
    // Keep only the tool armed. An empty frozen draft would intercept Undo of this application.
    if (keepBrush) {
      directSelectionTool = 'brush';
      S.recolor.repairErase = keepErase;
    }
    invalidateRecolorWork(true);
    if (S.color !== color) setColor(color);
    S.lastDrawingSource = applied;
    S.recolor.seeds = [];
    restorePaintChanges(coatChanges, replacement, false);
    const entry = {
      type: 'recolor',
      materialOld: materialBefore, materialNew: nextMaterial,
      ...(coatChanges ? { coatChanges } : {}),
      value: { ...(coatChanges ? { coatSwatch: replacement } : {}), materialBeforeY: referenceBefore, materialAfterY: paintMode ? S.recolor.paintReferenceY : referenceBefore, materialBeforeCount: S.recolor.materialCount, materialAfterCount: paintMode ? nextMaterialCount : S.recolor.materialCount, ...(libraryPartPaint ? { libraryPartPaint } : {}) },
      idx: result.idx,
      old: result.old,
      new: result.new
    };
    if (correction) {
      correction.weights = correction.appliedWeights.slice();
      correction.entry = entry;
    }
    appliedRepairSession = correction;
    pushHistory(entry);
    if (paintMode) { S.recolor.materialWeights = nextMaterial; S.recolor.materialReferenceY = S.recolor.paintReferenceY; S.recolor.materialCount = nextMaterialCount; }
    S.recolor.pendingMaterialWeights = null;
    S.recolor.dirty = true;
    const targetHex = S.recolor.targetHex.toUpperCase();
    releaseRecolorPreview();
    clearRecolorOutline();
    S.recolor.weights = null;
    S.recolor.count = 0;
    S.recolor.diagnostics = null;
    S.recolor.debug = null;
    S.recolor.excluding = false;
    S.recolor.limited = false;
    S.recolor.mode = 'pick';
    setRecolorStatus(
      '已应用 ' + targetHex + ' → ' + S.color.toUpperCase() + '，' +
      result.count.toLocaleString() + ' px。' + (keepBrush && !keepErase ? '用选取笔标出下一块。' : '可直接点击下一块装甲。') + (correction ? '也可修正这次换漆。' : '内存不足，无法保留这次换漆的修正数据。'),
      correction ? 'ok' : 'warn'
    );
    updateRecolorUI();
    render();
    rememberColor(S.color);
    suggestNextPhotoPart();
    S.recolor.timings.applyMs = performance.now() - applyStarted - outputWaitMs;
    return true;
  }

  function newMaterialGroup() {
    closeAppliedRepair();
    cancelRecolorPending(true);
    const hadMaterial = !!S.recolor.materialWeights;
    const hadTint = !!latestTintEntry()?.tintBase;
    if (hadTint) S.recolor.tintGroup = (S.recolor.tintGroup || 0) + 1;
    S.recolor.materialWeights = null; S.recolor.materialReferenceY = null; S.recolor.materialCount = 0; S.recolor.paintReferenceY = null;
    S.recolor.exclusionMask = null; S.recolor.target = null; S.recolor.targetHex = '';
    setRecolorStatus('已开始新材质组；同组零件可分次取色应用，Shift＋点击可一起补选');
    if (hadMaterial || hadTint) markProjectDirty('新建材质组');
    updateRecolorUI(); requestRender();
  }

  function resetRecolor() {
    closeAppliedRepair();
    invalidateRecolorWork(true);
    if (!S.img || S.processing || !S.recolorImage) return;
    cancelRecolorPending(true);

    const cur = S.recolorImage.data;
    const src = S.srcData.data;
    let n = 0;
    for (let p = 0, k = 0; p < cur.length / 4; p++, k += 4) {
      if (cur[k] !== src[k] || cur[k + 1] !== src[k + 1] || cur[k + 2] !== src[k + 2]) n++;
    }
    if (!n && !S.recolor.materialWeights) {
      S.recolor.materialWeights = null; S.recolor.materialReferenceY = null;
      S.recolor.materialCount = 0; S.recolor.paintReferenceY = null;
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
    const coatChanges = S.recolor.paintCoats && ProjectPersistence.coatChangeList();
    if (coatChanges) for (let p = 0; p < S.recolor.paintCoats.length; p++) {
      if (S.recolor.paintCoats[p]) coatChanges.add(p, 0, S.recolor.paintCoats[p]);
    }
    const reset = { type: 'recolor', idx: idx, old: old, new: val, materialOld: S.recolor.materialWeights,
      coatChanges: coatChanges?.finish(), value: { coatSwatch: 0, materialBeforeY: S.recolor.materialReferenceY,
        materialAfterY: null, materialBeforeCount: S.recolor.materialCount, materialAfterCount: 0 } };
    restorePaintChanges(reset.coatChanges, 0, false);
    if (appliedRepairSession?.active) {
      appliedRepairSession.active = false;
      appliedRepairSession.reset = reset;
    }
    pushHistory(reset);
    S.recolor.materialWeights = null; S.recolor.materialReferenceY = null;
    S.recolor.materialCount = 0; S.recolor.paintReferenceY = null;
    S.recolor.dirty = false;
    setRecolorStatus('已重置选择性改色，可 Ctrl+Z 恢复');
    updateRecolorUI();
    render();
    toast('已重置选择性改色');
  }

  function applyRecolorHistory(e, isUndo) {
    if (e.repairData) {
      applyAppliedRepairHistory(e, isUndo);
      return;
    }
    closeAppliedRepair();
    restorePaintChanges(e.coatChanges, e.value?.coatSwatch, isUndo);
    S.recolor.materialWeights = (isUndo ? e.materialOld : e.materialNew) || null;
    S.recolor.materialCount = e.value ? (isUndo ? e.value.materialBeforeCount : e.value.materialAfterCount) || 0 : 0;
    S.recolor.materialReferenceY = e.value ? (isUndo ? e.value.materialBeforeY : e.value.materialAfterY) : null;
    S.recolor.paintReferenceY = S.recolor.materialReferenceY;
    if (appliedRepairSession?.entry === e || appliedRepairSession?.reset === e) {
      appliedRepairSession.active = appliedRepairSession.entry === e ? !isUndo : isUndo;
      if (appliedRepairSession.active) appliedRepairSession.material = S.recolor.materialWeights;
    }
    invalidateRecolorWork(true);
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

  function applyAppliedRepairHistory(entry, isUndo) {
    const direction = Number(!isUndo), values = isUndo ? entry.old : entry.new;
    const data = S.recolorImage.data;
    let bounds = null;
    for (let i = 0; i < entry.idx.length; i++) {
      const p = entry.idx[i], k = p * 4, rgb = values[i];
      const state = entry.repairData[i * 4 + direction];
      const coat = entry.repairData[i * 4 + 2 + direction];
      if (S.recolor.paintCoats || coat) (S.recolor.paintCoats ||= new Uint32Array(S.W * S.H))[p] = coat;
      if (appliedRepairSession?.active && appliedRepairSession.id === entry.value?.repairId) {
        appliedRepairSession.weights[p] = state & 255;
        appliedRepairSession.correctedReferences[p] = (state >>> 8) & 65535;
      }
      data[k] = rgb >>> 16; data[k + 1] = (rgb >>> 8) & 255; data[k + 2] = rgb & 255;
      const x = p % S.W, y = Math.floor(p / S.W);
      if (!bounds) bounds = { x0: x, y0: y, x1: x, y1: y };
      else {
        bounds.x0 = Math.min(bounds.x0, x); bounds.x1 = Math.max(bounds.x1, x);
        bounds.y0 = Math.min(bounds.y0, y); bounds.y1 = Math.max(bounds.y1, y);
      }
    }
    if (bounds) putAppliedRepairBounds(bounds);
    if (entry.value?.repairMaterial) restoreAppliedRepairMaterial(entry, isUndo);
    S.recolor.dirty = true;
    setRecolorStatus(isUndo ? '已撤销一笔换漆修正' : '已重做一笔换漆修正');
    updateHistoryUI();
    render();
  }

  /* ===================== 历史记录 ===================== */
  function entryBytes(e) {
    if (e.type === 'backgroundEdit') return e.value.length * 48;
    if (e.type === 'selection') {
      return (e.old ? e.old.byteLength : 0) + (e.new ? e.new.byteLength : 0) +
        (e.value.before.points.length + e.value.after.points.length) * 16;
    }
    if (e.type === 'recolor') {
      return e.idx.byteLength + e.old.byteLength + e.new.byteLength +
        (e.materialOld ? e.materialOld.byteLength : 0) + (e.materialNew ? e.materialNew.byteLength : 0) +
        (e.tintBase?.byteLength || 0) + (e.coatChanges?.byteLength || 0) + (e.repairData?.byteLength || 0);
    }
    if (e.type === 'colorGroup') {
      let n = 0;
      for (let i = 0; i < e.patches.length; i++) n += e.patches[i].idx.byteLength + e.patches[i].old.byteLength;
      return n;
    }
    if (e.type === 'paint') {
      return e.idx.byteLength + e.oldBase.byteLength + e.oldAlpha.byteLength + e.newBase.byteLength + e.newAlpha.byteLength +
        (e.colorIdx ? e.colorIdx.byteLength + e.colorOld.byteLength + (e.colorNew?.byteLength || 0) : 0);
    }
    if (e.type === 'clearAll') {
      return (e.colorIdx ? e.colorIdx.byteLength + e.colorOld.byteLength : 0) +
        (e.brushIdx ? e.brushIdx.byteLength + e.brushOldBase.byteLength + e.brushOldAlpha.byteLength : 0);
    }
    return (e.idx ? e.idx.byteLength : 0) + (e.old ? e.old.byteLength : 0);
  }

  function pushHistory(entry) {
    writableRepairMaterials.delete(entry.materialOld);
    writableRepairMaterials.delete(entry.materialNew);
    clearAutoCorrections();
    S.history.push(entry);
    S.historyBytes += entryBytes(entry);
    S.redo = S.redo.filter(item => item.detailVariantId && item.detailVariantId !== S.currentVariantId);
    while (S.history.length > 60 || (S.historyBytes > 150 * 1024 * 1024 && S.history.length > 1)) {
      const e = S.history.shift();
      S.historyBytes -= entryBytes(e);
      if (e.type === 'recolor' && !e.repairData) S.tintAtHistoryStart = retainTintBase(e);
    }
    if (entry.type === 'paint' && (S.tool === 'paintbrush' || S.tool === 'eraser') && !recolorWeightKey())
      updateHistoryButtons();
    else updateHistoryUI();
    markProjectDirty('编辑');
    estimateRuntimeBytes();
  }

  function updateHistoryUI() {
    const busy = S.processing;
    const noImg = !S.img;
    updateHistoryButtons();
    el.clearBtn.disabled = busy || noImg;
    el.rerunBtn.disabled = busy || noImg;
    el.exportBtn.disabled = busy || noImg;
    $('#hdPhotoExport').hidden = noImg || S.workflow !== 'recolor';
    $('#hdPhotoExport').disabled = busy;
    updateProjectUI();
    updateVariantUI();
    if (el.recolorPickBtn) updateRecolorUI();
  }

  function clearAutoCorrections() {
    clearAdditionFeedback();
    autoUndo.length = autoRedo.length = 0;
    autoCorrectionBytes = 0;
  }

  function recordAutoCorrection(step) {
    for (const old of autoRedo) autoCorrectionBytes -= old.bytes;
    autoRedo.length = 0;
    autoUndo.push(step);
    autoCorrectionBytes += step.bytes;
    while (autoUndo.length > 1 && (autoUndo.length > 60 || autoCorrectionBytes > 16 * 1024 * 1024)) {
      autoCorrectionBytes -= autoUndo.shift().bytes;
    }
  }

  function recordRecolorExclusion(indices) {
    const changed = Uint32Array.from(indices);
    if (changed.length) recordAutoCorrection({ indices: changed, bytes: changed.byteLength });
  }

  function editingAutoCorrections() {
    const r = S.recolor;
    return usesRecolorDraft() && r.mode === 'pick' && !r.frozen && !r.backgroundMode &&
      (autoUndo.length > 0 || autoRedo.length > 0);
  }

  function applicableHistoryIndex(entries) {
    return entries.findLastIndex(entry => !entry.detailVariantId || entry.detailVariantId === S.currentVariantId);
  }

  function updateHistoryButtons() {
    const busy = S.processing || !S.img || S.drag?.type === 'recolorRepair' || S.drag?.type === 'appliedRepair';
    const frozen = usesRecolorDraft() && S.recolor.frozen;
    const auto = editingAutoCorrections();
    const appending = frozen && S.recolor.maskPending;
    const repairHistory = frozen && (!photoPartDraft?.restored || repairUndo.length || repairRedo.length);
    el.railUndo.disabled = busy || !(appending || correctionIntent ||
      (repairHistory ? repairUndo.length : auto ? autoUndo.length : applicableHistoryIndex(S.history) >= 0));
    el.railRedo.disabled = busy || appending || !!correctionIntent ||
      !(repairHistory ? repairRedo.length : auto ? autoRedo.length : applicableHistoryIndex(S.redo) >= 0);
  }

  function stepRecolorDraft(back) {
    if (!usesRecolorDraft()) return false;
    if (correctionIntent) {
      cancelRecolorCorrection();
      return true;
    }
    const r = S.recolor;
    if (r.frozen) {
      if (photoPartDraft?.restored && !r.maskPending && !repairUndo.length && !repairRedo.length) return false;
      if (r.maskPending) {
        if (back) {
          repairPicks.length = 0;
          invalidateRecolorWork(false);
          r.maskPending = false;
          setRecolorStatus('已取消补选，保留当前修正');
          updateRecolorUI(); requestRender();
        }
        return true;
      }
      const from = back ? repairUndo : repairRedo, to = back ? repairRedo : repairUndo;
      const patch = from.pop();
      if (patch) {
        clearAdditionFeedback();
        swapRepairPatch(patch);
        to.push(patch);
        markPhotoTrialChanged();
        setRecolorStatus(back ? '已撤销上一步选区修正' : '已重做一步选区修正');
        previewCorrectedRange();
      }
      updateRecolorUI(); applyCursor(); requestRender();
      return true;
    }
    if (!editingAutoCorrections()) return false;
    const from = back ? autoUndo : autoRedo, to = back ? autoRedo : autoUndo;
    const step = from.pop();
    if (step) {
      if (step.expandedSeed) {
        step.expandedSeed.wholePart = !back;
      } else if (step.seed) {
        if (back) r.seeds.pop(); else r.seeds.push(step.seed);
      } else {
        for (const p of step.indices) r.exclusionMask[p] = back ? 0 : 1;
        exclusionRevision++;
      }
      to.push(step);
      refreshRecolorSelection();
    }
    return true;
  }

  function undo() {
    if (S.processing || S.drag) return;
    if (cancelStraightRepairAnchor()) return;
    if (stepRecolorDraft(true)) return;
    if (paintAssists.pending()) { paintAssists.cancel(); return; }
    if (S.tool === 'pen' && S.pen && S.pen.points.length) {
      S.pen.points.pop();
      S.pen.nearStart = false;
      updatePenBar();
      requestRender();
      return;
    }
    const index = applicableHistoryIndex(S.history);
    if (index < 0) return;
    const type = S.history[index].type;
    if (type === 'backgroundEdit' ? S.recolor.frozen : type !== 'selection' || S.recolor.scope === 'local') cancelRecolorPending(true);
    const [e] = S.history.splice(index, 1);
    S.historyBytes -= entryBytes(e);
    S.redo.push(e);
    applyEntry(e, true);
    markProjectDirty('撤销');
    estimateRuntimeBytes();
  }

  function redo() {
    if (S.processing || S.drag || cancelStraightRepairAnchor() || stepRecolorDraft(false) || !S.redo.length) return;
    if (paintAssists.pending()) paintAssists.cancel();
    const index = applicableHistoryIndex(S.redo);
    if (index < 0) return;
    const type = S.redo[index].type;
    if (type === 'backgroundEdit' ? S.recolor.frozen : type !== 'selection' || S.recolor.scope === 'local') cancelRecolorPending(true);
    const [e] = S.redo.splice(index, 1);
    S.history.push(e);
    S.historyBytes += entryBytes(e);
    applyEntry(e, false);
    markProjectDirty('重做');
    estimateRuntimeBytes();
  }

  function applyEntry(e, isUndo) {
    if (e.type === 'backgroundEdit') {
      cancelBackgroundMode();
      changePhotoBackground(e.value, isUndo);
      updateHistoryUI();
    } else if (e.type === 'selection') {
      setSelectionState(isUndo ? e.value.before : e.value.after, (isUndo ? e.old : e.new) || null);
      if (S.recolor.scope === 'region') onRecolorRegionChanged();
      else if (S.recolor.scope === 'local') resetRecolorRegionPreview();
      updateRecolorUI();
      updateHistoryUI();
    } else if (e.type === 'recolor') {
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
      const detail = e.detailVariantId ? writableVariantDetail(e.detailVariantId) : null;
      const dirty = { tiles: [], pendingTiles: [], detail, detailVariantId: e.detailVariantId };
      const columns = Math.ceil(S.W / BRUSH_TILE);
      for (let i = 0; i < e.idx.length; i++) {
        const p = e.idx[i];
        writeBrushPixel(dirty, p, baseArr[i], alphaArr[i]);
        const y = Math.floor(p / S.W), x = p - y * S.W, key = (y >> 5) * columns + (x >> 5);
        markBrushTile(dirty, dirty.tiles[key] || (dirty.tiles[key] = { dirty: 0, x: x - x % BRUSH_TILE, y: y - y % BRUSH_TILE }), x, y, 1);
      }
      flushBrushTiles(dirty);
      if (e.colorIdx && e.colorIdx.length) {
        for (let i = 0; i < e.colorIdx.length; i++) {
          S.colors[e.colorIdx[i]] = isUndo ? e.colorOld[i] : (e.colorNew?.[i] || 0);
        }
      }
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
    const r = S.brushSize / 2;
    if (S.brushSize === 1) { x = Math.floor(x) + .5; y = Math.floor(y) + .5; }
    const x0 = Math.max(0, Math.floor(x - r));
    const x1 = Math.min(S.W - 1, Math.ceil(x + r));
    const y0 = Math.max(0, Math.floor(y - r));
    const y1 = Math.min(S.H - 1, Math.ceil(y + r));
    const val = erase ? 0 : 1;
    const r2 = r * r;
    let changed = false;

    for (let yy = y0; yy <= y1; yy++) {
      const dy = yy + .5 - y;
      const row = yy * S.W;
      for (let xx = x0; xx <= x1; xx++) {
        const dx = xx + .5 - x;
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
    if (S.brushSize === 1) lc.fillRect(Math.floor(x), Math.floor(y), 1, 1);
    else { lc.beginPath(); lc.arc(x, y, r, 0, Math.PI * 2); lc.fill(); }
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
  function currentDetailPaintTarget() {
    const active = S.variants.find(item => item.id === S.currentVariantId);
    const variantId = active && active.id === variantDetailTarget ? active.id : null;
    return { variantId, label: variantId ? '仅方案「' + active.name + '」' : '所有方案共享' };
  }

  function writableVariantDetail(id) {
    if (!variantDetails.has(id)) variantDetails.set(id, new VariantDetail.Layer(S.W, S.H));
    return variantDetails.get(id);
  }

  function readVariantDetails(project, restore) {
    const layers = new Map(), ids = new Set((project.variants || []).map(item => item.id));
    const dimensions = project.source, entries = project.layers?.variantDetails ?? [];
    const target = project.settings?.variantDetailTarget;
    if (!Array.isArray(entries) || entries.length > ids.size || target != null && !ids.has(target))
      throw new Error('工程方案专属细节归属无效');
    const seen = new Set();
    let bytes = 0;
    for (const entry of entries) {
      if (!entry || !ids.has(entry.id) || seen.has(entry.id) || entry.pixels?.type !== 'Uint8Array')
        throw new Error('工程方案专属细节归属无效');
      seen.add(entry.id);
      bytes += validateProjectArray(entry.pixels);
      const pixels = decodeProjectArray(entry.pixels);
      if (restore) layers.set(entry.id, VariantDetail.Layer.fromBytes(dimensions.width, dimensions.height, pixels));
      else VariantDetail.Layer.visitBytes(dimensions.width, dimensions.height, pixels);
    }
    for (const entry of [...(project.history || []), ...(project.settings?.redoHistory || [])]) {
      if (entry.detailVariantId != null && (!ids.has(entry.detailVariantId) || entry.type !== 'paint' || entry.colorIdx))
        throw new Error('工程方案专属细节历史无效');
    }
    return { layers, bytes };
  }

  function renderVariantDetailTile(canvas, x, y, tile, display) {
    const ctx = canvas.getContext('2d');
    const size = VariantDetail.size;
    if (!tile) { ctx.clearRect(x, y, size, size); return; }
    const frame = ctx.createImageData(size, size);
    for (let i = 0; i < tile.alpha.length; i++) {
      if (!tile.alpha[i]) continue;
      const p = (y + (i >> 5)) * S.W + x + (i & 31), c = brushShade(tile.base[i], p, display), k = i * 4;
      frame.data[k] = (c >>> 16) & 255;
      frame.data[k + 1] = (c >>> 8) & 255;
      frame.data[k + 2] = c & 255;
      frame.data[k + 3] = tile.alpha[i];
    }
    ctx.putImageData(frame, x, y);
  }

  function makeVariantDetailCanvas(id, display = S) {
    const layer = variantDetails.get(id);
    if (!layer?.count) return null;
    const canvas = makeCanvas(S.W, S.H);
    for (const tile of layer.tiles.values()) renderVariantDetailTile(canvas, tile.x, tile.y, tile, display);
    return canvas;
  }

  function rebuildVariantDetailCanvas() {
    const canvas = makeVariantDetailCanvas(S.currentVariantId);
    activeVariantDetailCanvas = canvas ? { id: S.currentVariantId, canvas } : null;
  }

  function updateVariantDetailTile(id, layer, x, y) {
    if (id !== S.currentVariantId) return;
    if (!layer.count) { activeVariantDetailCanvas = null; return; }
    if (activeVariantDetailCanvas?.id !== id) { rebuildVariantDetailCanvas(); return; }
    const tile = layer.tiles.get((y >> 5) * layer.columns + (x >> 5));
    renderVariantDetailTile(activeVariantDetailCanvas.canvas, x, y, tile, S);
  }

  function brushShade(base, p, display = S) {
    if (base & 0x01000000) return base & 0xffffff;
    if (display.renderMode !== '3d' || !S.gray || !Vision.shadeColor) return base >>> 0;
    const id = display.labels ? display.labels[p] : 0;
    const m = (id && id < (display.regionMean?.length || 0) ? display.regionMean[id] : 158.1) / 255;
    return Vision.shadeColor(base, S.gray[p] / 255, m, display.shading) >>> 0;
  }

  function renderBrushRect(x0, y0, x1, y1, display = S) {
    if (!display.brushImage || !display.brushCtx) return;
    x0 = clamp(x0 | 0, 0, S.W - 1);
    y0 = clamp(y0 | 0, 0, S.H - 1);
    x1 = clamp(x1 | 0, 0, S.W - 1);
    y1 = clamp(y1 | 0, 0, S.H - 1);
    const data = display.brushImage.data;
    const is3d = display.renderMode === '3d' && !!S.gray;
    for (let y = y0; y <= y1; y++) {
      let p = y * S.W + x0;
      let k = p * 4;
      for (let x = x0; x <= x1; x++, p++, k += 4) {
        const a = S.brushAlpha[p];
        if (!a) { data[k + 3] = 0; continue; }
        const c = is3d ? brushShade(S.brushBase[p], p, display) : S.brushBase[p];
        data[k] = (c >> 16) & 255;
        data[k + 1] = (c >> 8) & 255;
        data[k + 2] = c & 255;
        data[k + 3] = a;
      }
    }
    display.brushCtx.putImageData(display.brushImage, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
  }

  function rebuildBrushCanvas() {
    if (!S.brushImage || !S.W) return;
    renderBrushRect(0, 0, S.W - 1, S.H - 1);
    rebuildVariantDetailCanvas();
  }

  const BRUSH_PRESETS = {
    hard: { name: '硬圆笔', purpose: '补色块与锐利边缘', size: 10, opacity: 1, hardness: 0.75, flow: 1, spacing: 0.16, pressure: 'off', stabilize: 0 },
    soft: { name: '软圆笔', purpose: '柔化补色过渡', size: 26, opacity: 0.8, hardness: 0.2, flow: 0.48, spacing: 0.12, pressure: 'diameter', stabilize: 0 },
    airbrush: { name: '喷笔', purpose: '多笔叠加柔和阴影', size: 60, opacity: 0.45, hardness: 0, flow: 0.09, spacing: 0.1, pressure: 'flow', stabilize: 0 },
    liner: { name: '勾线笔', purpose: '沿刻线添加细节', size: 3, opacity: 0.95, hardness: 0.96, flow: 1, spacing: 0.12, pressure: 'diameter', stabilize: 0.55 },
    dry: { name: '干扫笔', purpose: '轻扫棱边，画出磨损颗粒', size: 18, opacity: 0.78, hardness: 0.4, flow: 0.6, spacing: 0.22, pressure: 'flow', stabilize: 0 }
  };

  const brushPreferenceKey = 'gundamPaintLab.brushPresets.v1';
  const brushFields = { brushSize:'size', brushOpacity:'opacity', brushHardness:'hardness', brushFlow:'flow',
    brushSpacing:'spacing', brushStabilize:'stabilize', brushPressure:'pressure' };
  let personalBrushes = {};
  try {
    const stored = JSON.parse(localStorage.getItem(brushPreferenceKey));
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) personalBrushes = stored;
  } catch { /* A restricted profile can still keep settings for this session. */ }
  let documentBrushes = {};
  // The eraser and line-edit brush inherit the current diameter. Their temporary
  // size changes must not replace the active paint preset in the local profile.
  let paintSizeBeforeToolEdit = null;

  function brushSettings() {
    return Object.fromEntries(Object.keys(brushFields).map(key => [key, S[key]]));
  }

  function loadBrushPreset(id) {
    S.brushPreset = Object.hasOwn(BRUSH_PRESETS, id) ? id : 'hard';
    const preset = BRUSH_PRESETS[S.brushPreset];
    const saved = documentBrushes[S.brushPreset] || personalBrushes[S.brushPreset];
    const settings = {};
    for (const [key, field] of Object.entries(brushFields)) {
      S[key] = preset[field];
      if (saved && Object.hasOwn(saved, key)) settings[key] = saved[key];
    }
    // Share the project's numeric bounds and supported pressure modes.
    applyBrushSettings(settings);
  }

  function saveBrushPreferences(reset = false) {
    const id = S.brushPreset;
    delete documentBrushes[id];
    if (reset) delete personalBrushes[id];
    else personalBrushes[id] = brushSettings();
    try { localStorage.setItem(brushPreferenceKey, JSON.stringify(personalBrushes)); } catch { /* Session only. */ }
  }

  function selectBrushPreset(id, reset = false) {
    if (!Object.hasOwn(BRUSH_PRESETS, id) || S.drag?.type === 'paint' || (id === S.brushPreset && !reset)) return;
    if (reset) saveBrushPreferences(true);
    else documentBrushes[S.brushPreset] = brushSettings();
    loadBrushPreset(id);
    syncBrushSizeUI();
    updateBrushBar();
    showBrushStrokeSample();
    markProjectDirty(reset ? '恢复此笔默认' : '选择笔刷');
    requestCursorRender();
  }

  // Anchoring the grain in image coordinates keeps the dry brush porous as dabs overlap.
  function dryBrushGrain(x, y) {
    let hash = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca77);
    hash = Math.imul(hash ^ (hash >>> 16), 0x27d4eb2d);
    const n = ((hash ^ (hash >>> 15)) >>> 0) / 4294967296;
    return n < 0.48 ? 0 : (n - 0.48) / 0.52;
  }

  function brushFalloff(distance, radius, hardness) {
    const edge = radius + 0.4;
    const core = Math.max(0, radius * hardness - 0.4);
    const t = Math.min(1, Math.max(0, (edge - distance) / (edge - core)));
    return t * t * (3 - 2 * t);
  }

  function drawBrushPreviews() {
    for (const button of el.brushBar.querySelectorAll('[data-brush-preset]')) {
      const id = button.dataset.brushPreset, preset = BRUSH_PRESETS[id];
      const canvas = button.querySelector('canvas'), ctx = canvas.getContext('2d');
      const w = canvas.width, h = canvas.height, image = ctx.createImageData(w, h);
      const radius = id === 'liner' ? 1.35 : id === 'airbrush' ? 7.5 : 5.2;
      for (let x = 0; x < w; x++) {
        const t = clamp((x - 9) / (w - 19), 0, 1);
        const cx = 9 + t * (w - 19), cy = h / 2 + 2 * Math.sin(t * 2 * Math.PI);
        for (let y = 0; y < h; y++) {
          let coverage = brushFalloff(Math.hypot(x - cx, y - cy), radius * (0.65 + 0.35 * t), preset.hardness);
          if (id === 'dry') coverage *= dryBrushGrain(x, y);
          const k = 4 * (y * w + x);
          image.data[k] = 198; image.data[k + 1] = 220; image.data[k + 2] = 241;
          image.data[k + 3] = 255 * coverage * (id === 'airbrush' ? 0.66 : 1);
        }
      }
      ctx.putImageData(image, 0, 0);
    }
  }

  // Keep the source samples and accumulated coverage only in touched 32×32 tiles.
  // A 2000² stroke needs at most ~35 MiB of scratch for a detail-only stroke.
  const BRUSH_TILE = 32;
  function paintTile(d, x, y) {
    const tx = x >> 5, ty = y >> 5, key = ty * d.columns + tx;
    let tile = d.tiles[key];
    if (!tile) {
      const n = BRUSH_TILE * BRUSH_TILE;
      const scratch = n * (d.eraseFill ? 13 : 9);
      const reserve = scratch + n * (d.eraseFill ? 26 : 14) + (d.detail && !d.detail.tiles.has(key) ? n * 5 : 0);
      if (reserve > d.remainingBytes && d.underpainting) {
        d.remainingBytes += d.underpaintingBytes;
        d.underpaintingBytes = 0;
        d.underpainting = null;
      }
      if (reserve > d.remainingBytes) {
        discardLargeStroke(d);
        return null;
      }
      d.remainingBytes -= reserve;
      d.scratchBytes += scratch;
      tile = { x: tx * BRUSH_TILE, y: ty * BRUSH_TILE, coverage: new Float32Array(n),
        base: new Uint32Array(n), alpha: new Uint8Array(n), fill: d.eraseFill ? new Uint32Array(n) : null,
        dirty: 0 };
      d.tiles[key] = tile;
    }
    return tile;
  }

  function refreshFillRect(x0, y0, x1, y1) {
    if (!S.fillImage || S.showRegions) return;
    const data = S.fillImage.data;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0, p = y * S.W + x; x <= x1; x++, p++) {
        if (S.labels[p]) {
          data[p * 4 + 3] = S.colors[p] ? (S.colors[p] >>> 24) || 255 : 0;
          if (data[p * 4 + 3]) S.hasFillPixels = true;
        }
      }
    }
    S.fillCtx.putImageData(S.fillImage, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
  }

  function markBrushTile(d, tile, x, y, flags) {
    if (!tile.dirty) {
      d.pendingTiles.push(tile);
      tile.x0 = tile.x1 = x; tile.y0 = tile.y1 = y;
    } else {
      if (x < tile.x0) tile.x0 = x;
      if (y < tile.y0) tile.y0 = y;
      if (x > tile.x1) tile.x1 = x;
      if (y > tile.y1) tile.y1 = y;
    }
    tile.dirty |= flags;
  }

  function flushBrushTiles(d) {
    for (const tile of d.pendingTiles) {
      if (tile.dirty & 1) {
        if (d.detail) updateVariantDetailTile(d.detailVariantId, d.detail, tile.x, tile.y);
        else renderBrushRect(tile.x0, tile.y0, tile.x1, tile.y1);
      }
      if (tile.dirty & 2) refreshFillRect(tile.x0, tile.y0, tile.x1, tile.y1);
      tile.dirty = 0;
    }
    d.pendingTiles.length = 0;
  }

  function brushPixel(d, p) {
    return d.detail ? d.detail.pixel(p) : S.brushBase[p] + S.brushAlpha[p] * 0x100000000;
  }

  function writeBrushPixel(d, p, base, alpha) {
    if (d.detail) d.detail.write(p, base, alpha);
    else { S.brushBase[p] = base; S.brushAlpha[p] = alpha; }
  }

  function discardLargeStroke(d) {
    for (const tile of d.tiles) {
      if (!tile) continue;
      for (let i = 0; i < tile.coverage.length; i++) {
        if (!tile.coverage[i]) continue;
        const x = tile.x + (i & 31), y = tile.y + (i >> 5), p = y * S.W + x;
        writeBrushPixel(d, p, tile.base[i], tile.alpha[i]);
        if (tile.fill) S.colors[p] = tile.fill[i];
        markBrushTile(d, tile, x, y, tile.fill ? 3 : 1);
      }
    }
    flushBrushTiles(d);
    d.tiles.length = d.scratchBytes = d.paintCount = d.fillCount = 0;
    d.discarded = true;
    toast('笔迹超出内存预算，已还原本笔；请分段绘制');
  }

  function blendBrushBase(source, original, contribution, p) {
    if (contribution >= 1) return source;
    const tag = original & 0x01000000;
    if (tag) source = brushShade(source, p);
    const mix = (a, b) => Math.round(a + (b - a) * contribution);
    return tag | (mix((original >> 16) & 255, (source >> 16) & 255) << 16) |
      (mix((original >> 8) & 255, (source >> 8) & 255) << 8) | mix(original & 255, source & 255);
  }

  function brushDiameter(d, pressure) {
    return Math.max(1, d.size * (d.pressureMode === 'diameter' ? 0.18 + 0.82 * pressure : 1));
  }

  function brushStep(d, pressure) {
    return Math.max(0.5, brushDiameter(d, pressure) * d.spacing);
  }

  function detailBrushTip(erase) {
    return { size: S.brushSize, hardness: S.brushHardness, flow: S.brushFlow,
      spacing: S.brushSpacing, stabilize: S.brushStabilize, pressureMode: S.brushPressure,
      dry: S.brushPreset === 'dry', opacity: S.brushOpacity * (erase ? 1 : S.colorAlpha) };
  }

  function brushFlowAt(d, pressure) {
    return d.flow * (d.pressureMode === 'flow' ? pressure : 1);
  }

  function brushInkUnits(diameter, travel) {
    return travel / Math.max(0.5, diameter * 0.16);
  }

  function accumulateBrushCoverage(previous, deposit, units) {
    return 1 - (1 - previous) * (units === 1 ? 1 - deposit : Math.pow(1 - deposit, units));
  }

  function showBrushStrokeSample() {
    if (S.tool !== 'paintbrush' || !S.img || S.drag || S.transparent || heldOverview) return;
    strokeSampleDirty = strokeSampleActive = true;
    clearTimeout(strokeSampleTimer);
    strokeSampleTimer = setTimeout(function () {
      strokeSampleActive = false;
      strokeSample.classList.remove('visible');
      strokeSampleTimer = setTimeout(() => { strokeSample.hidden = true; }, 220);
    }, 900);
    requestCursorRender();
  }

  function hideBrushStrokeSample() {
    clearTimeout(strokeSampleTimer);
    strokeSampleActive = false;
    strokeSample.classList.remove('visible');
    strokeSample.hidden = true;
  }

  function trackBrushSampleDevice(event) {
    if (!event.pointerType || event.isPrimary === false) return;
    const pen = event.pointerType === 'pen';
    if (strokeSamplePen === pen) return;
    strokeSamplePen = pen;
    if (S.brushPressure !== 'off') strokeSampleDirty = true;
  }

  function drawBrushStrokeSample() {
    if (strokeSample.hidden && !strokeSampleActive) return;
    if (S.tool !== 'paintbrush' || !S.img || S.drag || S.transparent || heldOverview || compareActive() || variantPress?.frame) {
      hideBrushStrokeSample();
      return;
    }
    if (!strokeSampleActive) return;
    if (strokeSampleDirty) {
      const tip = detailBrushTip(false);
      const pressure = strokeSamplePen && tip.pressureMode !== 'off' ? .5 : 1;
      const key = [S.color, tip.size, tip.hardness, tip.flow, tip.spacing, tip.pressureMode, tip.dry, tip.opacity, pressure].join('/');
      if (key !== strokeSampleKey) {
        rasterBrushStrokeSample(tip, hexToRgb(S.color), pressure);
        strokeSampleKey = key;
      }
      strokeSamplePressure.hidden = pressure === 1;
      strokeSampleDirty = false;
    }
    const { width, height } = strokeSampleCanvas;
    const scale = Math.min(2, Math.max(.55, S.zoom), 142 / width, 72 / height);
    const sampleW = width * scale, sampleH = height * scale;
    const panelW = Math.max(sampleW, strokeSamplePressure.hidden ? 0 : 66) + 10;
    const panelH = sampleH + (strokeSamplePressure.hidden ? 10 : 25);
    strokeSampleCanvas.style.width = sampleW + 'px';
    strokeSampleCanvas.style.height = sampleH + 'px';
    let x = S.panX + S.pointer.x * S.zoom, y = S.panY + S.pointer.y * S.zoom;
    if (x < 0 || y < 0 || x > viewW || y > viewH || (!S.pointer.inside && !S.pointer.x && !S.pointer.y)) {
      x = viewW / 2; y = viewH / 2;
    }
    const gap = Math.min(36, S.brushSize * S.zoom / 2) + 10;
    const left = x + gap + panelW + 6 <= viewW ? x + gap : x - gap - panelW;
    const top = y + 16 + panelH + 6 <= viewH ? y + 16 : y - 16 - panelH;
    strokeSample.style.transform = `translate(${Math.round(clamp(left, 6, Math.max(6, viewW - panelW - 6)))}px,${Math.round(clamp(top, 6, Math.max(6, viewH - panelH - 6)))}px)`;
    if (!strokeSample.classList.contains('visible')) {
      strokeSample.hidden = false;
      strokeSample.classList.add('visible');
    }
  }

  function rasterBrushStrokeSample(tip, color, pressure) {
    // A released straight pass at fixed pressure, sampled on a small off-photo
    // raster. Large tips sample a sparser grid without changing brush units.
    const diameter = brushDiameter(tip, pressure), radius = diameter / 2;
    const extent = radius + .4, extent2 = extent * extent, travel = Math.max(18, Math.round(diameter * 1.35));
    const stride = Math.max(1, Math.ceil((2 * extent + travel) / 196));
    const margin = Math.ceil(extent / stride) + 1;
    const width = 1 + 2 * margin + Math.ceil(travel / stride), height = 1 + 2 * margin;
    const cx = margin * stride + .5, cy = cx;
    const alpha = new Float32Array(width * height);
    const flow = brushFlowAt(tip, pressure);
    const dab = (_stroke, x, y, _pressure, length) => {
      const units = brushInkUnits(diameter, length);
      const first = Math.max(0, Math.floor((x - extent) / stride));
      const last = Math.min(width - 1, Math.ceil((x + extent) / stride));
      for (let row = 0; row < height; row++) {
        const py = row * stride, dy = py + .5 - y;
        if (dy * dy >= extent2) continue;
        for (let col = first; col <= last; col++) {
          const px = col * stride, dx = px + .5 - x;
          const distance2 = dx * dx + dy * dy;
          if (distance2 >= extent2) continue;
          let shape = brushFalloff(Math.sqrt(distance2), radius, tip.hardness);
          if (tip.dry) shape *= dryBrushGrain(px, py);
          const p = row * width + col;
          alpha[p] = accumulateBrushCoverage(alpha[p], shape * flow, units);
        }
      }
    };
    advanceBrushStroke(tip, cx, cy, pressure, false, dab);
    advanceBrushStroke(tip, cx + travel, cy, pressure, true, dab);
    strokeSampleCanvas.width = width;
    strokeSampleCanvas.height = height;
    const ctx = strokeSampleCanvas.getContext('2d');
    const image = ctx.createImageData(width, height);
    for (let i = 0; i < alpha.length; i++) {
      const k = i * 4;
      image.data[k] = color >>> 16;
      image.data[k + 1] = color >>> 8 & 255;
      image.data[k + 2] = color & 255;
      image.data[k + 3] = Math.round(alpha[i] * tip.opacity * 255);
    }
    ctx.putImageData(image, 0, 0);
  }

  function paintDab(d, x, y, pressure, travel) {
    const diameter = brushDiameter(d, pressure), radius = diameter / 2, extent = radius + 0.4;
    const x0 = Math.max(0, Math.floor(x - extent)), x1 = Math.min(S.W - 1, Math.ceil(x + extent));
    const y0 = Math.max(0, Math.floor(y - extent)), y1 = Math.min(S.H - 1, Math.ceil(y + extent));
    const flow = brushFlowAt(d, pressure);
    const units = brushInkUnits(diameter, travel);
    if (d.discarded || flow <= 0 || d.opacity <= 0) return;
    for (let yy = y0; yy <= y1; yy++) {
      const dy = yy + 0.5 - y;
      let tile = null;
      for (let xx = x0, p = yy * S.W + xx; xx <= x1; xx++, p++) {
        const dx = xx + 0.5 - x, distance2 = dx * dx + dy * dy;
        if (distance2 >= extent * extent) continue;
        const weight = drawingWeight(p);
        if (weight <= 0) continue;
        d.reachedRange = true;
        const current = brushPixel(d, p), currentAlpha = VariantDetail.alphaOf(current);
        const currentBase = VariantDetail.baseOf(current);
        if (d.erase && !currentAlpha && (!d.eraseFill || !S.colors[p])) continue;
        let shape = brushFalloff(Math.sqrt(distance2), radius, d.hardness);
        if (d.dry) shape *= dryBrushGrain(xx, yy);
        if (shape <= 0) continue;
        if (!tile || xx >= tile.x + BRUSH_TILE) tile = paintTile(d, xx, yy);
        if (!tile) return;
        const i = (yy - tile.y) * BRUSH_TILE + xx - tile.x;
        const previous = tile.coverage[i];
        if (previous >= 1) continue;
        if (!previous) {
          tile.base[i] = currentBase; tile.alpha[i] = currentAlpha;
          if (tile.fill) tile.fill[i] = S.colors[p];
        }
        const deposit = shape * flow;
        const coverage = accumulateBrushCoverage(previous, deposit, units);
        tile.coverage[i] = coverage;
        // Overlaps build unmasked flow. The mask and opacity cap the complete stroke once.
        const amount = coverage * d.opacity * weight;
        const originalAlpha = tile.alpha[i] / 255;
        const newAlpha = originalAlpha * (1 - amount) + (d.erase ? 0 : amount);
        const alpha = Math.round(255 * newAlpha);
        const base = !alpha ? 0 : d.erase ? tile.base[i] :
          blendBrushBase(d.color, tile.base[i], amount / newAlpha, p);
        let dirty = 0;
        if (alpha !== currentAlpha || base !== currentBase) {
          const wasOriginal = currentAlpha === tile.alpha[i] && currentBase === tile.base[i];
          const isOriginal = alpha === tile.alpha[i] && base === tile.base[i];
          d.paintCount += Number(wasOriginal) - Number(isOriginal);
          writeBrushPixel(d, p, base, alpha);
          dirty = 1;
        }
        if (tile.fill && tile.fill[i]) {
          const old = tile.fill[i];
          const a = Math.round(((old >>> 24) || 255) * (1 - amount));
          const fill = a ? (a === ((old >>> 24) || 255) ? old : packColor(old, a)) : 0;
          if (S.colors[p] !== fill) {
            if (S.colors[p] === old) d.fillCount++;
            S.colors[p] = fill; dirty |= 2;
          }
        }
        if (dirty) markBrushTile(d, tile, xx, yy, dirty);
      }
    }
  }

  function paintStrokeTo(x, y, pressure, finish = false) {
    const d = S.drag;
    if (!d || d.type !== 'paint') return;
    advanceBrushStroke(d, x, y, pressure, finish, paintDab);
  }

  function advanceBrushStroke(d, x, y, pressure, finish, dab) {
    const last = d.last;
    if (!last) {
      d.travel = 0;
      d.untilDab = brushStep(d, pressure);
      dab(d, x, y, pressure, d.untilDab);
      d.last = { x, y, pressure };
      return;
    }
    const dx = x - last.x, dy = y - last.y, length = Math.hypot(dx, dy);
    const lag = finish ? 0 : Math.min(9, 1.5 + d.size * 0.18) * d.stabilize;
    const distance = Math.max(0, length - lag);
    if (distance > 0.0001) {
      let at = d.untilDab;
      while (at <= distance + 0.00001) {
        const t = Math.min(1, at / length);
        const samplePressure = last.pressure + (pressure - last.pressure) * t;
        const step = brushStep(d, samplePressure);
        dab(d, last.x + dx * t, last.y + dy * t, samplePressure, d.travel + at);
        d.travel = -at;
        at += step;
      }
      d.travel += distance;
      d.untilDab = at - distance;
      const t = distance / length;
      d.last = { x: last.x + dx * t, y: last.y + dy * t, pressure: last.pressure + (pressure - last.pressure) * t };
    }
    if (finish && d.travel > 0.0001) {
      dab(d, x, y, pressure, d.travel);
      d.travel = 0;
    }
  }

  function startPaintStroke(x, y, erase, pressure, eraseFill, pointerId) {
    hideBrushStrokeSample();
    const detailVariantId = currentDetailPaintTarget().variantId;
    const detail = detailVariantId ? writableVariantDetail(detailVariantId) : null;
    eraseFill = eraseFill && !detail;
    const tip = S.tool === 'eraser'
      ? { hardness: 1, flow: 1, spacing: .12, stabilize: 0, pressureMode: 'off', dry: false, opacity: S.eraserStrength }
      : detailBrushTip(erase);
    const d = S.drag = {
      type: 'paint', pointerId, erase, eraseFill, detail, detailVariantId, size: S.brushSize, ...tip, reachedRange: false,
      color: hexToRgb(S.color), columns: Math.ceil(S.W / BRUSH_TILE), tiles: [], pendingTiles: [],
      paintCount: 0, fillCount: 0, last: null, travel: 0, scratchBytes: 0,
      remainingBytes: S.memoryBudgetBytes - estimateRuntimeBytes() - (detail && !activeVariantDetailCanvas ? S.W * S.H * 4 : 0), discarded: false
    };
    S.hoverLabel = 0;
    paintStrokeTo(x, y, pressure);
    d.rangeWarning = !d.reachedRange && !!(S.drawingRange || S.selMask || S.focusMode && S.focusRegion);
    if (d.rangeWarning) setBrushFeedback(S.drawingRange
      ? '笔触在绘画范围外，可在上方显示或解除装甲范围' : '笔触在绘画范围外，请在选定区域内落笔');
    else setBrushFeedback();
    d.rawPressure = pressure;
    requestRender(true);
  }

  function endPaintStroke() {
    const d = S.drag;
    if (!d || d.type !== 'paint') return;
    // Present the release sample before its stroke-local backdrop is released.
    if (d.pendingTiles.length && !d.fillCount && !d.discarded && !(renderQueued && !paintFrameOnly))
      renderBrushMove(d);
    else flushBrushTiles(d);
    S.drag = null;
    if (view.hasPointerCapture?.(d.pointerId)) {
      try { view.releasePointerCapture(d.pointerId); } catch (err) { /* pointer already released */ }
    }
    if (d.paintCount || d.fillCount) {
      const entry = { type: 'paint', idx: new Uint32Array(d.paintCount),
        oldBase: new Uint32Array(d.paintCount), newBase: new Uint32Array(d.paintCount),
        oldAlpha: new Uint8Array(d.paintCount), newAlpha: new Uint8Array(d.paintCount) };
      if (d.detailVariantId) entry.detailVariantId = d.detailVariantId;
      if (d.fillCount) {
        entry.colorIdx = new Uint32Array(d.fillCount);
        entry.colorOld = new Uint32Array(d.fillCount);
        entry.colorNew = new Uint32Array(d.fillCount);
      }
      let b = 0, f = 0;
      for (const tile of d.tiles) {
        if (!tile) continue;
        for (let i = 0; i < tile.coverage.length; i++) {
          if (!tile.coverage[i]) continue;
          const p = (tile.y + (i >> 5)) * S.W + tile.x + (i & 31);
          const pixel = brushPixel(d, p), base = VariantDetail.baseOf(pixel), alpha = VariantDetail.alphaOf(pixel);
          if (base !== tile.base[i] || alpha !== tile.alpha[i]) {
            entry.idx[b] = p; entry.oldBase[b] = tile.base[i]; entry.oldAlpha[b] = tile.alpha[i];
            entry.newBase[b] = base; entry.newAlpha[b++] = alpha;
          }
          if (tile.fill && tile.fill[i] !== S.colors[p]) {
            entry.colorIdx[f] = p; entry.colorOld[f] = tile.fill[i]; entry.colorNew[f++] = S.colors[p];
          }
        }
      }
      d.tiles.length = 0;
      pushHistory(entry);
      if (!d.erase) rememberColor(rgbToHex(d.color));
      if (d.fillCount) paintFills();
      setBrushFeedback();
    } else if (!d.discarded && (!d.rangeWarning || d.reachedRange)) {
      setBrushFeedback(d.erase
        ? (d.eraseFill ? '这里没有可擦除的手绘笔迹或底层填色' : '这里没有可擦除的手绘笔迹')
        : '这一笔没有改变像素颜色');
    }
    if (d.fillCount || d.discarded) requestRender();
    else requestCursorRender();
  }

  /* ===================== 指针交互 ===================== */
  function pointerToImage(e, r = view.getBoundingClientRect()) {
    return {
      x: (e.clientX - r.left - S.panX) / S.zoom,
      y: (e.clientY - r.top - S.panY) / S.zoom,
      cx: e.clientX - r.left,
      cy: e.clientY - r.top
    };
  }

  function trackPointer(e, rect) {
    const pt = pointerToImage(e, rect);
    pt.clientX = e.clientX;
    pt.clientY = e.clientY;
    pt.inside = insideWorkImage(pt.x, pt.y);
    S.pointer = pt;
    return pt;
  }

  function refreshPointerPosition() {
    if (S.pointer.clientX != null) trackPointer(S.pointer);
  }

  function pointerPressure(e) {
    if (e?.pointerType === 'pen') return clamp(e.pressure, 0.01, 1);
    return 1;
  }

  function applyCursor() {
    if (!S.drag && !S.spaceDown && S.tool === 'recolor' && lightAnchorPickWeights) view.style.cursor = 'crosshair';
    else if (!S.drag && S.tool === 'recolor' && S.recolor.backgroundMode) view.style.cursor = 'none';
    else if (!S.drag && S.tool === 'recolor' && correctionIntent) view.style.cursor = 'crosshair';
    else if (!S.drag && S.tool === 'recolor' && S.recolor.picking) view.style.cursor = 'copy';
    else if (!S.drag && S.tool === 'recolor') {
      view.style.cursor = S.recolor.repairing || appliedRepairMode ? 'none' : S.recolor.frozen && directSelectionTool !== 'pick' ? 'default' :
        (S.recolor.mode === 'pick' ? 'copy' : 'crosshair');
    }
    else if (!S.drag && S.tool === 'pan') view.style.cursor = 'grab';
    else if (!S.drag && (S.tool === 'brush' || S.tool === 'paintbrush' || S.tool === 'eraser')) view.style.cursor = 'none';
    else if (!S.drag && S.tool === 'picker') view.style.cursor = 'copy';
    else if (!S.drag) view.style.cursor = 'crosshair';
    if (S.spaceDown && !S.drag) view.style.cursor = 'grab';
  }

  function appliedRepairDrag(pointerId, erase) {
    draftPaintImages.delete(S.recolorCanvas);
    return { type: 'appliedRepair', session: appliedRepairSession, pointerId,
      diameter: S.recolor.repairDiameter, erase,
      tiles: new Map(), dirty: new Set(), points: [], frame: 0, count: 0, rasterMs: 0, renderedPixels: 0, longestFrameMs: 0 };
  }

  function selectionRepairDrag(pointerId, erase, alongEdge) {
    const base = previewFrame?.weights?.deref() === recolorWeightKey() ? previewFrame : null;
    return { type: 'recolorRepair', pointerId, last: null, repairPatch: newRepairPatch(), liveBase: base,
      diameter: S.recolor.repairDiameter, erase, alongEdge };
  }

  function clickStraightRepair(event, pt) {
    const point = recolorBrushPoint(pt), anchor = straightRepairAnchor;
    if (!anchor) {
      straightRepairAnchor = { point, erase: brushWriteAction(event).erase };
      updateRecolorBar();
      requestRender();
      return;
    }
    straightRepairAnchor = null;
    if (appliedRepairMode) {
      const drag = S.drag = appliedRepairDrag(event.pointerId, anchor.erase);
      drag.straight = true;
      drag.rasterLast = anchor.point;
      addAppliedRepairPoint(drag, point);
      endAppliedRepairStroke(false);
    } else {
      const drag = S.drag = selectionRepairDrag(event.pointerId, anchor.erase, false);
      drag.last = anchor.point;
      drawRecolorRepairStroke(point, true);
      endRecolorRepairStroke(event, false);
    }
  }

  function onPointerDown(e) {
    if (!S.img || (!S.labels && !S.processing)) return;
    if (heldOverview || S.drag || e.isPrimary === false || compareActive() || variantPress?.held) return;
    trackBrushSampleDevice(e);
    S.variantSwitchGen++;
    view.focus({ preventScroll: true });
    const pt = trackPointer(e);
    const inside = pt.inside;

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
    if (S.tool === 'recolor' && lightAnchorPickWeights) {
      e.preventDefault();
      if (e.button === 0) acceptPaintLightPoint(pt);
      else if (e.button === 2) stopPaintLightPicking();
      return;
    }
    if (!inside) return;

    if (S.tool === 'recolor' && appliedRepairMode) {
      if (e.button !== 0 && e.button !== 2) return;
      e.preventDefault();
      if (straightRepairMode) { clickStraightRepair(e, pt); return; }
      const drag = S.drag = appliedRepairDrag(e.pointerId, brushWriteAction(e).erase);
      view.setPointerCapture(e.pointerId);
      updateRecolorUI();
      addAppliedRepairPoint(drag, pt);
      return;
    }

    if (S.tool === 'recolor' && S.recolor.backgroundMode) {
      e.preventDefault();
      if (e.button === 2) { setRecolorMode('pick'); return; }
      if (e.button !== 0) return;
      S.drag = { type: 'backgroundEdit', pointerId: e.pointerId, marks: [], last: null };
      addBackgroundPoint(pt);
      view.setPointerCapture(e.pointerId);
      updateRecolorUI(); requestRender();
      return;
    }

    if (S.tool === 'recolor' && correctionIntent) {
      e.preventDefault();
      if (e.button === 2) cancelRecolorCorrection();
      else if (e.button === 0) {
        if (correctionIntent !== 'append') inspectRecolorRemoval(pt);
        else {
          cancelRecolorCorrection();
          sampleRecolorAt(pt.x, pt.y, true, e);
        }
      }
      return;
    }
    if (S.tool === 'recolor' && directSelectionTool === 'brush' && !S.recolor.frozen && !S.recolor.maskPending &&
        !e.shiftKey && (e.button === 0 || e.button === 2)) {
      if (!recolorWeightKey() && S.recolor.repairErase) {
        if (e.button === 0) sampleRecolorAt(pt.x, pt.y, false, e);
        e.preventDefault();
        return;
      }
      beginRecolorRepair(true);
    }
    if (S.tool === 'recolor' && S.recolor.frozen) {
      if (directSelectionTool === 'pick' && e.button === 0 && !e.shiftKey && !S.recolor.maskPending) {
        e.preventDefault();
        cancelRecolorPending(true);
        sampleRecolorAt(pt.x, pt.y, false, e);
        return;
      }
      if (e.button === 0 && e.shiftKey && S.recolor.scope === 'local') {
        e.preventDefault();
        cancelStraightRepairAnchor();
        sampleRecolorAt(pt.x, pt.y, true, e);
        return;
      }
      if (S.recolor.maskPending) return;
      if (!S.recolor.repairing || (e.button !== 0 && e.button !== 2)) return;
      e.preventDefault();
      if (straightRepairMode) { clickStraightRepair(e, pt); return; }
      S.drag = selectionRepairDrag(e.pointerId, brushWriteAction(e).erase, S.recolor.snapToEdge);
      updateRecolorUI();
      drawRecolorRepairStroke(pt);
      try { view.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      return;
    }

    if (S.tool === 'recolor' && S.recolor.excluding) {
      e.preventDefault();
      if (e.button === 2) setRecolorMode('pick');
      else if (e.button === 0) excludeCurrentRecolorComponent(pt.x, pt.y);
      return;
    }

    if (S.tool === 'recolor' && S.recolor.picking) {
      e.preventDefault();
      if (e.button === 2) {
        stopRecolorPick();
        return;
      }
      if (e.button !== 0) return;
      sampleRecolorAt(pt.x, pt.y, e.shiftKey, { clientX: e.clientX, clientY: e.clientY });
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
      sampleRecolorAt(pt.x, pt.y, e.shiftKey, { clientX: e.clientX, clientY: e.clientY });
      return;
    }

    if (S.tool === 'assist') {
      e.preventDefault();
      paintAssists.start(e, pt);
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
          type: 'penShape', kind: S.pen.mode, pointerId: e.pointerId,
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
    } else if (S.tool === 'paintbrush' || S.tool === 'eraser') {
      e.preventDefault();
      if (S.tool === 'paintbrush' && e.button === 0 && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        pickColor(pt.x, pt.y, true);
        return;
      }
      if (!detailLayerVisible()) {
        setBrushFeedback('手绘细节当前不可见，请在工具栏点“显示手绘细节”');
        return;
      }
      const action = brushWriteAction(e);
      startPaintStroke(pt.x, pt.y, action.erase, pointerPressure(e), action.eraseFill, e.pointerId);
      try { view.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    }
  }

  function updatePenHover(pt) {
    if (!S.pen) return;
    S.pen.preview = pt.inside ? { x: pt.x, y: pt.y } : null;
    const first = S.pen.points[0];
    S.pen.nearStart = pt.inside && S.pen.points.length >= 3 &&
      Math.hypot((first.x - pt.x) * S.zoom, (first.y - pt.y) * S.zoom) <= PEN_CLOSE_PX;
  }

  function onPointerMove(e) {
    if (!S.img) return;
    if (!S.drag) trackBrushSampleDevice(e);
    const rect = view.getBoundingClientRect();
    const pt = trackPointer(e, rect);
    const inside = pt.inside;

    if (heldOverview) return;
    if (S.drag?.type === 'backgroundEdit') {
      if (e.pointerId !== S.drag.pointerId) return;
      addBackgroundPoint(pt); requestRender();
      return;
    }

    if (S.tool === 'recolor' && S.recolor.picking && S.drag?.type !== 'pan') {
      if (S.hoverLabel) {
        S.hoverLabel = 0;
        updateRegionStat(0);
      }
      drawColorLoupe();
      return;
    }

    if (S.drag && S.drag.type === 'pan') {
      const dx = pt.cx - S.drag.sx, dy = pt.cy - S.drag.sy;
      if (dx || dy) S.userZoomed = true;
      S.panX = S.drag.px + dx;
      S.panY = S.drag.py + dy;
      refreshPointerPosition();
      requestRender();
      return;
    }
    if (S.drag?.type === 'recolorRepair' || S.drag?.type === 'appliedRepair') {
      const drag = S.drag;
      if (e.pointerId !== drag.pointerId) return;
      const samples = e.getCoalescedEvents?.() || [];
      for (const sample of samples.length ? samples : [e]) {
        const point = sample === e ? pt : pointerToImage(sample, rect);
        if (drag.type === 'appliedRepair') addAppliedRepairPoint(drag, point);
        else drawRecolorRepairStroke(point);
      }
      return;
    }
    if (S.drag?.type === 'assist') {
      paintAssists.move(e, pt);
      return;
    }
    if (S.drag && S.drag.type === 'stroke') {
      if (inside) strokeTo(pt.x, pt.y, S.drag.erase);
      else S.drag.last = null;
      requestRender();
      return;
    }
    if (S.drag && S.drag.type === 'paint') {
      const d = S.drag;
      if (e.pointerId !== d.pointerId) return;
      const samples = e.getCoalescedEvents?.() || [];
      for (const sample of samples.length ? samples : [e]) {
        const point = sample === e ? pt : pointerToImage(sample, rect);
        d.rawPressure = pointerPressure(sample);
        if (point.x >= 0 && point.y >= 0 && point.x < S.W && point.y < S.H)
          paintStrokeTo(point.x, point.y, d.rawPressure);
        else d.last = null;
      }
      if (d.rangeWarning && d.reachedRange) {
        d.rangeWarning = false;
        setBrushFeedback();
      }
      requestRender(true);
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
      if (S.drag.pointerId !== e.pointerId) return;
      S.drag.x1 = pt.x;
      S.drag.y1 = pt.y;
      S.pen.preview = inside ? { x: pt.x, y: pt.y } : null;
      requestRender();
      return;
    }

    if (S.tool === 'pen') {
      updatePenHover(pt);
      requestRender();
      return;
    }

    const hadHover = !!S.hoverLabel;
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
    if (straightRepairAnchor && S.tool === 'recolor') requestRender();
    else if (brushCursorTool()) requestCursorRender();
    else if (hadHover || correctionIntent || !['recolor','picker','pan'].includes(S.tool)) requestRender();
  }

  function brushCursorTool() {
    return S.tool === 'brush' || S.tool === 'paintbrush' || S.tool === 'eraser' ||
      S.tool === 'recolor' && (S.recolor.repairing || appliedRepairMode || S.recolor.backgroundMode);
  }

  let cursorQueued = false;
  function requestCursorRender() {
    if (cursorQueued || renderQueued) return;
    cursorQueued = true;
    requestAnimationFrame(() => { cursorQueued = false; drawBrushCursor(); });
  }

  function onPointerUp(e) {
    if (!S.drag) return;
    const d = S.drag;
    if (d.type === 'backgroundEdit') {
      if (e?.pointerId !== d.pointerId) return;
      const commit = e.type === 'pointerup';
      if (commit) addBackgroundPoint(pointerToImage(e));
      cancelBackgroundMode();
      if (commit && d.marks.length) {
        changePhotoBackground(d.marks, false);
        pushHistory({ type: 'backgroundEdit', value: d.marks });
        toast(d.marks[0].kind === 'keep' ? '已在这段零件上解除背景保护，可撤销' : '已保护这处背景，可撤销');
      }
      updateRecolorUI(); applyCursor(); requestRender();
      return;
    }
    if (d.type === 'paint' && e && e.pointerId !== d.pointerId) return;
    if (d.type === 'recolorRepair') {
      if (e && e.pointerId !== d.pointerId) return;
      if (e && e.type === 'pointerup') drawRecolorRepairStroke(pointerToImage(e));
      endRecolorRepairStroke(e, e?.type !== 'pointerup');
      return;
    }
    if (d.type === 'appliedRepair') {
      if (e && e.pointerId !== d.pointerId) return;
      if (e?.type === 'pointerup') addAppliedRepairPoint(d, pointerToImage(e));
      endAppliedRepairStroke(e?.type !== 'pointerup');
      return;
    }
    if (d.type === 'assist') {
      paintAssists.end(e, pointerToImage(e));
      return;
    }
    if (e && e.type === 'pointerup' && (d.type === 'stroke' || d.type === 'paint')) {
      const pt = pointerToImage(e);
      if (pt.x >= 0 && pt.y >= 0 && pt.x < S.W && pt.y < S.H) {
        if (d.type === 'stroke') strokeTo(pt.x, pt.y, d.erase);
        else paintStrokeTo(pt.x, pt.y, d.rawPressure, true);
      }
    }
    if (d.type === 'pan') {
      S.drag = null;
      if (photoPartDraft?.partIds) updatePhotoPartControls();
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
      endPaintStroke();
      applyCursor();
      return;
    }
    if (d.type === 'selRect') {
      S.drag = null;
      const recolorRegion = !!d.recolorRegion;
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
      applyLassoSelection(d.points, recolorRegion);
      if (view.hasPointerCapture && view.hasPointerCapture(e.pointerId)) {
        try { view.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      }
      if (recolorRegion) finishRecolorRegion();
      applyCursor();
      return;
    }
    if (d.type === 'penShape') {
      if (e.pointerId !== d.pointerId) return;
      S.drag = null;
      if (view.hasPointerCapture && view.hasPointerCapture(e.pointerId)) {
        try { view.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      }
      if (e.type === 'pointerup') {
        const point = pointerToImage(e);
        commitShape(d.kind, d.x0, d.y0, point.x, point.y);
      } else cancelPen();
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
      const moved = S.drag.px !== S.panX || S.drag.py !== S.panY;
      S.drag = null;
      if (moved) markPhotoTrialChanged();
      applyCursor();
      requestRender();
    }
  }

  /* ===================== 统计 ===================== */
  function updateStats() {
    $('#exportReferenceBtn').disabled = !S.img;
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
    assist: '分色与贴花 · 拖动预览，确认后写入手绘细节层',
    fill: '油漆桶 · 点击区域填色',
    paintbrush: '涂色笔 · Ctrl＋左键吸色 · Alt/右键擦笔迹',
    eraser: '橡皮擦 · 选择要擦除的绘制内容',
    brush: '线条修补 · 涂抹补线，Alt 擦除',
    pen: '画线 · 点击加点，右键/双击完成，点起点闭合',
    select: '选区 · 拖动框选 / 套索，限制填色和涂色笔',
    recolor: '选择性改色 · 取色与补选 · 修正选区 · 预览 · 应用',
    picker: '吸管 · 从画面取色',
    pan: '平移 · 拖动画面'
  };

  function updateToolTips() {
    if (!el.toolTips) return;
    let tip = TOOL_HINTS[S.tool] || '';
    if (isTemporaryPhotoTool(S.tool) && usesRecolorDraft()) tip += ' · R 返回当前换漆选区';
    if (S.tool === 'fill') tip = 'Shift＋点击同色填充 · Alt＋点击取色 · 右键擦除填色';
    if (S.tool === 'recolor') {
      const r = S.recolor;
      if (correctionIntent) tip = 'Esc 取消本次操作，保留选区';
      else if (r.backgroundMode) tip = r.backgroundMode === 'protect' ? '点击要保护的地面 · Esc 取消' : '沿零件短划 · Esc 取消';
      else if (r.repairing) tip = r.repairErase ? '拖动擦除选区 · 完成修正后试色' : '拖动补选漆面 · 完成修正后试色';
      else if (r.mode !== 'pick') tip = '拖动圈定范围 · Esc 清除选区';
      else if (r.frozen) tip = '预览换漆效果 · 可继续修正选区';
      else tip = '点击装甲取色 · Shift＋点击追加选区';
    }
    tip = refreshBrushWriteHint() || tip;
    if (el.toolTips.textContent !== tip) el.toolTips.textContent = tip;
  }

  let brushAlt = false, brushShift = false, lastHint = '', hintTimer = 0;

  function brushWriteAction(event) {
    const right = event?.button === 2, alt = event?.altKey ?? brushAlt;
    if (S.tool === 'recolor' && (appliedRepairMode || S.recolor.repairing)) {
      return { target:appliedRepairMode ? 'coat' : 'selection', erase:straightRepairAnchor?.erase ?? (S.recolor.repairErase || right) };
    }
    if (S.tool !== 'paintbrush' && S.tool !== 'eraser') return null;
    const target = currentDetailPaintTarget();
    return { target:'detail', scope:target, erase:S.tool === 'eraser' || alt || right || S.transparent,
      eraseFill:S.tool === 'eraser' && S.brushEraseTarget === 'both' && !target.variantId };
  }

  function brushActionText(action) {
    if (action.target === 'selection') {
      if (brushShift && S.recolor.scope === 'local') return '点击追加装甲选区，已喷的颜色保留';
      return action.erase ? '从选区减去，已喷的颜色保留' : '把这里加入选区，应用后才会喷漆';
    }
    if (action.target === 'coat') {
      const hex = rgbToHex(appliedRepairSession.replacement).toUpperCase();
      const name = S.projectSwatches.find(s => s.hex.toUpperCase() === hex)?.name || hex;
      return action.erase ? '擦掉这次漆（' + name + '），露出下层，手绘保留' : '补上这次漆（' + name + '），并校正受光';
    }
    if (!detailLayerVisible()) return '手绘层已隐藏，显示后可落笔';
    if (action.scope.variantId) return (action.erase ? '擦除' : '画在') + action.scope.label.replace(/^仅/, '') + '的手绘，共享细节保留';
    if (action.eraseFill) return '擦除共享手绘和填色，照片换漆保留';
    return action.erase ? '只擦共享手绘，下方的漆色保留' : '笔迹画在共享手绘层，所有方案都能看到';
  }

  function brushPointHint(action, pt) {
    const p = Math.floor(pt.y) * S.W + Math.floor(pt.x);
    if (action.target === 'detail') return !drawingWeight(p) ? '笔尖在绘画范围外，这一点不会改变' : '';
    if (S.srcData.data[p * 4 + 3] < 8) return '笔尖是透明区域，这一点不会换漆';
    if (action.target === 'selection' && (recolorRestricted() && !recolorSearchRegion()?.[p] || S.recolor.exclusionMask?.[p])) return '笔尖在限定范围外或已被排除，这一点不会改变';
    if (photoProtectionMask?.[p] === 255) return '笔尖在保护区内，这一点保留原有漆色';
    if (action.target === 'coat' && action.erase && !appliedRepairSession.weights[p]) return '这里没有这次的漆，下层会保留';
    return '';
  }

  function refreshBrushWriteHint() {
    const bubble = $('#brushWriteHint');
    const action = S.img && brushWriteAction();
    const text = action ? brushActionText(action) : '';
    if (action && action.target !== 'detail') {
      const controls = $('#recolorRepairControls');
      if (controls.title !== text) controls.title = text;
    }
    if (action?.target === 'detail') {
      if (el.brushBarHint.hidden) el.brushBarHint.hidden = false;
      if (el.brushBarHint.textContent !== text) el.brushBarHint.textContent = text;
    }
    if (!action || S.drag || heldOverview || compareActive() || !S.pointer.inside) {
      bubble.classList.remove('visible');
      if (!action || !S.pointer.inside) lastHint = '';
      return text;
    }
    const message = brushPointHint(action, S.pointer) || text;
    if (lastHint !== message) {
      lastHint = message;
      bubble.textContent = message;
      const x = S.panX + S.pointer.x * S.zoom, y = S.panY + S.pointer.y * S.zoom;
      bubble.style.left = clamp(x + 18,6,Math.max(6,viewW - bubble.offsetWidth - 6)) + 'px';
      bubble.style.top = clamp(y + 22 + bubble.offsetHeight > viewH ? y - bubble.offsetHeight - 15 : y + 22,6,viewH - bubble.offsetHeight) + 'px';
      bubble.classList.add('visible');
      clearTimeout(hintTimer);
      hintTimer = setTimeout(() => bubble.classList.remove('visible'),1700);
    }
    return text;
  }

  function setBrushFeedback(message) {
    const badge = el.badge;
    badge.textContent = message || TOOL_HINTS[S.tool];
    badge.classList.toggle('at-brush', !!message);
    if (!message) return;
    const x = S.panX + S.pointer.x * S.zoom;
    const y = S.panY + S.pointer.y * S.zoom;
    badge.style.setProperty('--tip-x', clamp(x + 14, 6, Math.max(6, viewW - badge.offsetWidth - 6)) + 'px');
    badge.style.setProperty('--tip-y', clamp(y + 18, 6, Math.max(6, viewH - badge.offsetHeight - 6)) + 'px');
  }

  function updateBrushBar() {
    const isEraser = S.tool === 'eraser';
    const show = S.tool === 'paintbrush' || isEraser;
    el.brushBar.hidden = !show;
    if (!show) return;
    el.brushBarTitle.textContent = isEraser ? '橡皮擦' : '涂色笔';
    const preset = BRUSH_PRESETS[S.brushPreset] || BRUSH_PRESETS.hard;
    const visible = detailLayerVisible();
    $('#showBrushDetail').hidden = visible;
    el.brushBarHint.hidden = isEraser && visible;
    el.brushBarHint.textContent = visible ? preset.purpose + ' · Alt 或右键擦笔迹' :
      (S.detailVisible ? '手绘细节不透明度为零' : '手绘细节已隐藏');
    el.brushBar.querySelector('.brush-presets').hidden = isEraser;
    $('#brushAdvanced').hidden = isEraser;
    $('#brushOpacityName').textContent = isEraser ? '擦除力度' : '不透明度';
    for (const button of el.brushBar.querySelectorAll('[data-brush-preset]'))
      button.setAttribute('aria-pressed', String(button.dataset.brushPreset === S.brushPreset));
    el.brushEraseTargetLabel.hidden = !isEraser;
    const target = currentDetailPaintTarget(), scheme = S.variants.find(item => item.id === S.currentVariantId);
    const picker = $('#brushDetailTarget');
    picker.options[1].textContent = scheme ? '仅方案「' + scheme.name + '」' : '仅当前方案';
    picker.disabled = !scheme || S.drag?.type === 'paint';
    picker.value = target.variantId ? 'variant' : 'shared';
    $('#brushDetailTargetHint').hidden = !!scheme;
    el.brushEraseTarget.disabled = !!target.variantId;
    el.brushEraseTarget.value = target.variantId ? 'detail' : S.brushEraseTarget;
    el.brushPressure.value = S.brushPressure;
    syncBrushSizeUI();
    for (const key of ['brushOpacity', 'brushHardness', 'brushFlow', 'brushSpacing', 'brushStabilize']) {
      const percent = Math.round(S[key === 'brushOpacity' && isEraser ? 'eraserStrength' : key] * 100);
      el[key].value = percent;
      el[key + 'Val'].textContent = percent + '%';
      paintRange(el[key]);
    }
    updateToolTips();
  }

  function syncBrushSizeUI() {
    syncDiameter(el.brushSize, el.brushSizeVal, S.brushSize);
    syncDiameter(el.paintSize, el.paintSizeVal, S.brushSize);
  }

  function isTemporaryPhotoTool(tool) {
    return tool === 'pan' || tool === 'picker';
  }

  function usesRecolorDraft() {
    return S.tool === 'recolor' || isTemporaryPhotoTool(S.tool) &&
      (S.recolor.frozen || S.recolor.maskPending || !!recolorWeightKey());
  }

  function setTool(tool) {
    if (tool !== 'recolor' && tool !== 'pan') lightAnchorPickWeights = null;
    if (paintComparison && tool !== S.tool) closePaintComparison(true);
    if (pendingPartChoice && tool !== 'recolor' && !isTemporaryPhotoTool(tool)) {
      cancelPartChoice(); updatePhotoPartControls();
    }
    const enteringRecolor = tool === 'recolor' && S.tool !== 'recolor';
    const keepDraft = usesRecolorDraft() && (tool === 'recolor' || isTemporaryPhotoTool(tool)) &&
      (S.recolor.frozen || S.recolor.maskPending || !!recolorWeightKey());
    const correcting = S.recolor.backgroundMode;
    if (keepDraft && S.drag && tool !== S.tool) return;
    if (tool !== S.tool) { resetStraightRepair(); nextPartHint = null; }
    closeAppliedRepair();
    if (!keepDraft) {
      clearRecolorCorrection();
      cancelBackgroundMode();
      if (S.recolor.frozen && usesRecolorDraft() && tool !== 'recolor') cancelRecolorPending(true);
      if (tool !== 'recolor' && !isTemporaryPhotoTool(tool)) directSelectionTool = null;
      S.recolor.excluding = false;
      if (S.recolor.picking) stopRecolorPick(true);
    }
    if (S.tool === 'assist' && tool !== 'assist') paintAssists.cancel();
    if (tool !== 'pen' && S.drag?.type === 'penShape') cancelPen();
    if (tool === 'pen' && S.tool === 'pen') {
      updatePenBar();
      return;
    }
    if (S.tool === 'pen' && tool !== 'pen' && S.pen && S.pen.points.length) {
      if (S.pen.points.length >= 2 && $('#penPurpose').value !== 'detail') commitPen(false, true);
      else cancelPen(true);
    }
    if (tool === 'paintbrush' && paintSizeBeforeToolEdit !== null) {
      S.brushSize = paintSizeBeforeToolEdit;
      paintSizeBeforeToolEdit = null;
    }
    S.tool = tool;
    paintAssists.update();
    document.body.dataset.activeTool = tool;
    if (enteringRecolor) el.toolPanel.scrollTop = 0;
    if (tool === 'recolor' && !keepDraft) {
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
    el.badge.classList.remove('at-brush');
    el.badge.textContent = TOOL_HINTS[tool] || '';
    if (tool !== 'fill') {
      S.hoverLabel = 0;
      updateRegionStat(0);
    }
    updatePenBar();
    updateBrushBar();
    updateSelBar();
    if (correcting) updateRecolorUI();
    else {
      updateRecolorBar();
      updateHistoryButtons();
    }
    applyCursor();
    requestRender();
  }

  function changeBrushSize(value) {
    if (S.brushSize === value) return;
    const editingAnotherTip = S.tool === 'eraser' || S.tool === 'brush';
    if (editingAnotherTip) paintSizeBeforeToolEdit ??= S.brushSize;
    else paintSizeBeforeToolEdit = null;
    S.brushSize = value;
    if (!editingAnotherTip) saveBrushPreferences();
    syncBrushSizeUI();
    showBrushStrokeSample();
    markProjectDirty('调整笔刷大小');
    requestCursorRender();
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
    syncDiameter(el.penWidth, el.penWidthVal, S.lineWidth);
    el.penColor.value = S.penColor;
    el.penAutoClose.checked = S.pen.autoClose !== false;
    el.penAutoClose.disabled = mode === 'rect' || mode === 'ellipse' || mode === 'arc';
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
    if (S.drag?.type === 'penShape') {
      const id = S.drag.pointerId;
      S.drag = null;
      if (view.hasPointerCapture(id)) view.releasePointerCapture(id);
    }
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

  function stampPenDisc(cx, cy, r, idx, old, mask = S.mask) {
    // 至少保证采样点本身被写入，1px 细线也不会因亚像素取整而断开
    const ccx = Math.round(cx);
    const ccy = Math.round(cy);
    if (ccx >= 0 && ccx < S.W && ccy >= 0 && ccy < S.H) {
      const cp = ccy * S.W + ccx;
      if (mask[cp] !== 1) {
        if (idx) {
          idx.push(cp);
          old.push(mask[cp]);
        }
        mask[cp] = 1;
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
        if (mask[p] === 1) continue;
        if (idx) {
          idx.push(p);
          old.push(mask[p]);
        }
        mask[p] = 1;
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

  let rasterizedPenCount = 0;
  function rebuildPenCanvas() {
    if (!S.penCtx || !S.penCanvas) return;
    S.penCtx.clearRect(0, 0, S.W, S.H);
    for (let i = 0; i < S.penPaths.length; i++) {
      const path = S.penPaths[i];
      drawPathOnCtx(S.penCtx, path.samples, path.width, path.closed, path.color || '#141821');
    }
    rasterizedPenCount = S.penPaths.length;
  }

  function drawStoredPensToLineCtx(ctx = S.lineCtx) {
    if (!ctx || !S.penPaths.length) return;
    for (let i = 0; i < S.penPaths.length; i++) {
      const path = S.penPaths[i];
      drawPathOnCtx(ctx, path.samples, path.width, path.closed, path.color || '#141821');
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
    if ($('#penPurpose').value === 'detail') {
      paintAssists.decoration(samples, closed, width, color);
      cancelPen();
      return;
    }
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
    if (rasterizedPenCount === S.penPaths.length - 1) {
      drawPathOnCtx(S.penCtx, samples, width, closed, path.color);
      rasterizedPenCount++;
    } else rebuildPenCanvas();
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

  function penShapeSamples(kind, x0, y0, x1, y1) {
    let ax = Math.min(x0, x1), bx = Math.max(x0, x1);
    let ay = Math.min(y0, y1), by = Math.max(y0, y1);
    if (bx - ax < 1.5 || by - ay < 1.5) return [];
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
    return samples;
  }

  function commitShape(kind, x0, y0, x1, y1) {
    const samples = penShapeSamples(kind, x0, y0, x1, y1);
    if (samples.length) commitSamples(samples, true, S.lineWidth, S.penColor);
    else cancelPen();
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
    if (!closed && $('#penPurpose').value !== 'detail') {
      pts[0] = snapPointToMask(pts[0]);
      pts[pts.length - 1] = snapPointToMask(pts[pts.length - 1]);
    }
    const samples = samplePenPath(pts, S.pen.mode, closed);
    commitSamples(samples, closed, S.lineWidth, S.penColor, quiet);
  }

  function drawPenPreview() {
    if (!S.pen) return;
    if (S.drag && S.drag.type === 'penShape') {
      if ($('#penPurpose').value === 'detail') return;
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
    const samples = $('#penPurpose').value === 'detail' ? null : penDraftPath()?.samples;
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

  function penDraftPath() {
    if (S.tool !== 'pen' || !S.pen) return null;
    const d = S.drag;
    if (d?.type === 'penShape') return { samples: penShapeSamples(d.kind, d.x0, d.y0, d.x1, d.y1), closed: true };
    const points = S.pen.points;
    if (!points.length) return null;
    const mouse = S.pointer.inside ? S.pen.preview : null;
    if (S.pen.mode === 'arc') return points.length < 2 ? null : {
      samples: sampleArc(points[0], mouse || points[1], points[1]), closed: false };
    const closed = S.pen.nearStart && points.length >= 3;
    const list = !closed && mouse ? points.concat(mouse) : points;
    return list.length < 2 ? null : { samples: samplePenPath(list, S.pen.mode, closed), closed };
  }

  /* ===================== 填色方式 ===================== */
  function setPresetChips(kind) {
    el.presetLineart.classList.toggle('active', kind === 'lineart');
    el.presetPhoto.classList.toggle('active', kind === 'photo');
  }

  const WORKFLOW_META = {
    lineart: { label: '线稿配色草案', hint: '在干净的模型线稿上点击填色，比较整机配色。' },
    render3d: { label: '照片手动涂装', hint: '导入实拍或渲染图，用涂色笔上色，也可画线围住区域再填色。' },
    recolor: { label: '照片换漆', hint: '点选装甲，预览新的漆色。' }
  };

  function updateWorkflowUI() {
    const meta = WORKFLOW_META[S.workflow] || WORKFLOW_META.lineart;
    const changed = document.body.dataset.activeWorkflow !== S.workflow;
    document.body.dataset.activeWorkflow = S.workflow;
    if (changed && S.variants.length) updateVariantUI();
    el.workflowCards.forEach(function (card) {
      const active = card.dataset.workflow === S.workflow;
      card.classList.toggle('active', active);
      card.setAttribute('aria-pressed', String(active));
    });
    el.workflowStatus.textContent = meta.label;
    el.workflowHint.textContent = meta.hint;
  }

  function applyWorkflowPreset(workflow, options) {
    options = options || {};
    if (workflow !== 'lineart' && workflow !== 'render3d') return;
    const is3d = workflow === 'render3d';
    S.workflow = workflow;
    S.params = Object.assign({}, is3d ? PRESET_3D : PRESET_LINEART);
    S.renderMode = is3d ? '3d' : 'flat';
    S.showLines = !is3d;
    S.showGuide = true;
    S.shading = is3d ? 0.78 : 0.75;
    S.protectBg = is3d;
    S.manualOnly = is3d;
    setPresetChips(is3d ? 'photo' : 'lineart');
    if (S.img) setTool(is3d ? 'pen' : 'fill');
    syncParamsUI();
    updateModeUI();
    updateManualUI();
    updateWorkflowUI();
    if (S.img) {
      paintFills();
      render();
      if (!options.initial && options.rerun !== false) {
        runPipeline({ detect: true, message: '正在切换到' + WORKFLOW_META[workflow].label + '…' });
      }
    }
    if (!options.silent) markProjectDirty('切换工作流');
  }

  function setWorkflow(workflow, options) {
    options = options || {};
    if (workflow === 'recolor') {
      S.workflow = 'recolor';
      if (S.img) {
        setRenderMode('3d');
        setTool('recolor');
      }
      updateWorkflowUI();
      if (!options.silent) markProjectDirty('切换工作流');
      return;
    }
    applyWorkflowPreset(workflow, options);
  }

  function variantChangesRegions(settings) {
    return ['manualOnly', 'protectBg', 'renderMode'].some(key =>
      settings[key] != null && settings[key] !== S[key]) ||
      Object.keys(settings.params || {}).some(key => settings.params[key] !== S.params[key]);
  }

  function variantColors(variant) {
    const colors = variant.colors;
    if (colors instanceof Uint32Array) return colors.slice();
    return decodeProjectArray(typeof colors === 'string' ? { type: 'Uint32Array', data: colors } : colors, S.W * S.H);
  }

  async function prepareSavedScheme(variant, current, formal = false) {
      const width = S.W, height = S.H, pipeline = pipelineGen;
      const base = variant.recolorData ? await ProjectPersistence.dataURLToImage(variant.recolorData) : S.srcCanvas;
      if (!current()) return null;
      if ((base.naturalWidth || base.width) !== width || (base.naturalHeight || base.height) !== height)
        throw new Error('方案改色层尺寸不一致');
      const settings = variant.settings || {};
      const display = {};
      for (const key of ['renderMode', 'shading', 'showGuide', 'showLines', 'showRegions', 'manualOnly', 'protectBg', 'expand', 'transparentExport'])
        display[key] = settings[key] ?? S[key];
      if (formal) display.showRegions = false;
      Object.assign(display, { labels: S.labels, mask: S.mask, regionMean: S.regionMean, regionCount: S.regionCount });
      let lineCanvas = S.lineCanvas, brushCanvas = S.brushCanvas, fillCanvas = null;
      const rebuild = variantChangesRegions(settings);
      if (rebuild) {
        const params = { ...S.params, ...settings.params };
        const rgb = Vision.blurRGB(S.srcData.data, width, height, params.smooth);
        const grayBlur = Vision.luma(rgb);
        display.mask = display.manualOnly ? new Uint8Array(width * height) : Vision.buildMask(grayBlur, width, height, params);
        applyPenPathsToMask(display.mask);
        const result = await segmentAsync({ mask: display.mask, rgb, W: width, H: height,
          minArea: minRegionArea(width, height, display.renderMode), protectBg: display.protectBg,
          manualOnly: display.manualOnly, colorTol: display.manualOnly ? 0 : params.colorTol }, pipeline);
        if (!current() || result.cancelled) return null;
        display.labels = result.seg.labels;
        display.regionCount = result.seg.regionCount;
        display.regionMean = computeRegionMean({ ...display, grayBlur });
        if (display.showLines) {
          lineCanvas = makeCanvas(width, height);
          const ctx = lineCanvas.getContext('2d');
          ctx.putImageData(Vision.buildLineImage(display.mask, S.gray, width, height), 0, 0);
          drawStoredPensToLineCtx(ctx);
        }
      }
      if (display.regionCount) {
        fillCanvas = makeCanvas(width, height);
        const ctx = fillCanvas.getContext('2d'), image = ctx.createImageData(width, height);
        paintFillSurface(image, variantColors(variant), display);
        ctx.putImageData(image, 0, 0);
      }
      if (detailLayerVisible() && (rebuild || display.shading !== S.shading)) {
        brushCanvas = makeCanvas(width, height);
        const brushCtx = brushCanvas.getContext('2d');
        renderBrushRect(0, 0, width - 1, height - 1, {
          ...display, brushCtx, brushImage: brushCtx.createImageData(width, height)
        });
      }
      const variantBrushCanvas = detailLayerVisible() ? makeVariantDetailCanvas(variant.id, display) : null;
      return { ...display, base, fillCanvas, brushCanvas, variantBrushCanvas, lineCanvas };
  }

  async function showHeldVariant(press) {
    if (press !== variantPress) return;
    press.held = true;
    S.variantSwitchGen++;
    try { press.button.setPointerCapture(press.pointerId); } catch { /* Window also tracks release. */ }
    updateCompareUI();
    const generation = loadGen, pipeline = pipelineGen;
    const current = () => press === variantPress && generation === loadGen && pipeline === pipelineGen;
    try {
      const display = await prepareSavedScheme(press.variant, current);
      if (!display || !current()) return;
      press.frame = display;
      updateCompareUI();
      render();
    } catch (error) {
      if (current()) {
        finishVariantPress(true);
        toast('无法暂看方案：' + (error.message || '数据无效'));
      }
    }
  }

  function finishVariantPress(cancel = false) {
    const press = variantPress;
    if (!press) return;
    variantPress = null;
    clearTimeout(press.timer);
    if (cancel || press.held) suppressedVariantClick = press.button;
    if (press.button.hasPointerCapture(press.pointerId)) press.button.releasePointerCapture(press.pointerId);
    if (press.held || cancel) {
      if (document.hasFocus() && document.activeElement === press.button && press.previousFocus?.isConnected)
        press.previousFocus.focus({ preventScroll: true });
      updateCompareUI();
      render();
    }
  }

  function beginVariantPress(event, button, variant) {
    if (event.button !== 0 || event.isPrimary === false) return;
    finishVariantPress(true);
    suppressedVariantClick = null;
    if (S.workflow !== 'recolor' || S.processing || S.restoreInProgress || S.drag) return;
    // A pending hex edit commits on blur. Move focus only for a confirmed short click.
    event.preventDefault();
    const press = { button, variant, pointerId: event.pointerId, previousFocus: document.activeElement };
    variantPress = press;
    press.timer = setTimeout(() => showHeldVariant(press), 350);
  }

  function updateVariantUI() {
    if (!el.variantList) return;
    finishVariantPress(true);
    updateVariantSplitEntry();
    $('#variantHoldHint').hidden = !S.variants.length || S.workflow !== 'recolor';
    el.variantCaptureBtn.disabled = !S.img || S.processing || S.restoreInProgress;
    el.variantList.innerHTML = '';
    if (!S.variants.length) {
      const empty = document.createElement('span');
      empty.className = 'variants-empty';
      empty.textContent = '还没有保存的配色方案';
      el.variantList.appendChild(empty);
      return;
    }
    S.variants.forEach(function (variant) {
      const row = document.createElement('div');
      row.className = 'variant-item' + (variant.id === S.currentVariantId ? ' active' : '');
      const select = document.createElement('button');
      select.className = 'variant-select';
      select.textContent = variant.name;
      select.title = S.workflow === 'recolor' ? '单击切换，按住暂看 ' + variant.name : '切换到 ' + variant.name;
      select.disabled = S.processing || S.restoreInProgress;
      select.addEventListener('pointerdown', event => beginVariantPress(event, select, variant));
      select.addEventListener('contextmenu', event => { if (variantPress?.button === select) event.preventDefault(); });
      select.addEventListener('click', function (event) {
        if (event.detail && suppressedVariantClick === select) {
          suppressedVariantClick = null;
          event.preventDefault();
          return;
        }
        if (variant.id !== S.currentVariantId &&
            !window.confirm('切换配色方案前请注意：手绘细节由同一工程的所有配色方案共享，切换方案会清空撤销与重做历史。确定要切换到「' + variant.name + '」吗？')) return;
        select.focus({ preventScroll: true });
        applyPaletteVariant(variant.id);
      });
      const size = document.createElement('small');
      size.textContent = variant.width + '×' + variant.height;
      const rename = document.createElement('button');
      rename.className = 'variant-action';
      rename.textContent = '改名';
      rename.addEventListener('click', function () {
        const name = window.prompt('新的方案名称', variant.name);
        if (name) renamePaletteVariant(variant.id, name);
      });
      const remove = document.createElement('button');
      remove.className = 'variant-action';
      remove.textContent = '删';
      remove.addEventListener('click', function () { deletePaletteVariant(variant.id); });
      row.appendChild(select); row.appendChild(size); row.appendChild(rename); row.appendChild(remove);
      el.variantList.appendChild(row);
    });
  }

  let paletteCaptureRequest = 0;
  async function capturePaletteVariant(name) {
    const request = ++paletteCaptureRequest;
    if (pendingRecolorApplication) {
      const generation = loadGen, project = S.projectOpenGen, scheme = S.currentVariantId;
      let applied;
      try { applied = await pendingRecolorApplication; }
      catch { applied = false; }
      if (request !== paletteCaptureRequest || generation !== loadGen || project !== S.projectOpenGen || scheme !== S.currentVariantId) return;
      if (!applied) { toast('换漆未完成，方案尚未保存'); return; }
    }
    if (S.drag?.type === 'appliedRepair' || S.drag?.type === 'paint') { toast('请先完成当前笔触再保存方案'); return; }
    if (!S.img || S.processing || S.restoreInProgress || !window.PaletteVariants) return;
    S.variantSwitchGen++;
    flushFillGroup();
    const appliedRange = S.lastDrawingSource;
    cancelRecolorPending(true);
    if (appliedRange) { S.lastDrawingSource = appliedRange; updateRecolorUI(); }
    name = String(name || '').trim() || ('方案 ' + (S.variants.length + 1));
    if (S.variants.length >= PaletteVariants.MAX_VARIANTS) { toast('方案已达到 8 个上限，请先删除旧方案'); return; }
    const tint = retainTintBase(latestTintEntry());
    const coatMaterial = S.recolor.paintCoats && S.recolor.materialWeights;
    const variant = PaletteVariants.create({
      name: name,
      width: S.W,
      height: S.H,
      colors: S.colors,
      recolorData: S.recolorCanvas ? ProjectPersistence.canvasToDataURL(S.recolorCanvas) : '',
      sourceProjectId: S.projectId,
      settings: {
        ...(tint ? { tintAtHistoryStart: encodeTintBase(tint), tintGroup: S.recolor.tintGroup || 0 } : {}),
        ...(coatMaterial ? { paintCoats: ProjectPersistence.encodePaintCoats(S.recolor.paintCoats),
          coatMaterial: encodeProjectArray(coatMaterial), materialReferenceY: S.recolor.materialReferenceY } : {}),
        workflow: S.workflow, renderMode: S.renderMode, shading: S.shading,
        manualOnly: S.manualOnly, protectBg: S.protectBg, params: Object.assign({}, S.params),
        showGuide: S.showGuide, showLines: S.showLines, showRegions: S.showRegions,
        transparentExport: S.transparentExport, expand: S.expand, recolorDirty: !!S.recolor.dirty
      }
    });
    const next = S.variants.concat([variant]);
    try { PaletteVariants.limit(next, 96 * 1024 * 1024); }
    catch (error) { toast('方案数据超过 96MB 预算或存在重复方案，请删除旧方案'); return; }
    S.variants = next;
    S.currentVariantId = variant.id;
    el.variantName.value = '';
    rebuildVariantDetailCanvas();
    updateVariantUI(); updateBrushBar(); requestRender();
    markProjectDirty('保存配色方案');
    toast('已保存配色方案：' + variant.name);
  }

  async function applyPaletteVariant(id) {
    const variant = S.variants.find(function (item) { return item.id === id; });
    if (!variant || !S.img || S.processing || S.restoreInProgress || S.drag) return;
    const request = ++S.variantSwitchGen;
    const generation = pipelineGen;
    const imageGeneration = loadGen;
    const projectGeneration = S.projectOpenGen;
    try {
      flushFillGroup();
      cancelRecolorPending(true);
      const revision = S.autosaveRevision;
      PaletteVariants.validate(variant, S.W, S.H);
      const colors = variantColors(variant);
      const width = S.W, height = S.H;
      const tint = decodeTintBase(variant.settings?.tintAtHistoryStart, width * height);
      const coats = decodePaintCoats(variant.settings?.paintCoats, width * height);
      const material = decodeProjectArray(variant.settings?.coatMaterial, width * height);
      if (material && !(material instanceof Uint8Array)) throw new Error('方案材质组类型无效');
      let recolorImage = S.srcData;
      if (variant.recolorData) {
        const image = await ProjectPersistence.dataURLToImage(variant.recolorData);
        if (image.naturalWidth !== width || image.naturalHeight !== height) throw new Error('方案改色层尺寸不一致');
        const canvas = makeCanvas(width, height);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(image, 0, 0);
        recolorImage = ctx.getImageData(0, 0, width, height);
      }
      if (request !== S.variantSwitchGen || generation !== pipelineGen || imageGeneration !== loadGen ||
          projectGeneration !== S.projectOpenGen || revision !== S.autosaveRevision ||
          S.drag || S.fillGroup || !S.variants.includes(variant)) return;
      closeAppliedRepair();
      appliedRepairSession = null;
      S.colors = colors;
      S.recolorCtx.putImageData(recolorImage, 0, 0);
      S.recolorImage = S.recolorCtx.getImageData(0, 0, width, height);
      S.recolor.paintCoats = coats;
      S.recolor.materialWeights = material;
      S.recolor.materialReferenceY = material ? variant.settings.materialReferenceY : null;
      S.recolor.materialCount = material ? material.reduce((count, weight) => count + !!weight, 0) : 0;
      S.recolor.paintReferenceY = S.recolor.materialReferenceY;
      invalidateRecolorWork(true);
      S.recolor.dirty = !!(variant.settings && variant.settings.recolorDirty);
      const settings = variant.settings || {};
      const rebuildSegmentation = variantChangesRegions(settings);
      applyProjectSettings(settings);
      S.currentVariantId = variant.id;
      S.history = S.history.filter(entry => entry.detailVariantId);
      S.redo = S.redo.filter(entry => entry.detailVariantId);
      S.historyBytes = estimateHistoryBytes(S.history);
      S.tintAtHistoryStart = tint;
      S.recolor.tintGroup = Number.isSafeInteger(settings.tintGroup) ? settings.tintGroup : 0;
      clearRecolorPreviewLayers(); clearRecolorOutline();
      if (S.workflow === 'recolor') setTool('recolor');
      else if (S.workflow === 'render3d') setTool('pen');
      else setTool('fill');
      syncParamsUI(); updateModeUI(); updateManualUI(); updateWorkflowUI();
      updateRecolorUI(); updateHistoryUI();
      paintFills(); rebuildBrushCanvas(); render(); updateVariantUI();
      markProjectDirty('切换配色方案');
      if (rebuildSegmentation) runPipeline({ detect: true, message: '正在恢复方案分区…' });
    } catch (error) {
      if (request === S.variantSwitchGen && generation === pipelineGen) toast('方案切换失败：' + (error.message || '数据无效'));
    }
  }

  function renamePaletteVariant(id, name) {
    const variant = S.variants.find(function (item) { return item.id === id; });
    if (!variant) return;
    name = String(name || '').trim();
    if (!name) { toast('方案名称不能为空'); return; }
    draftPalettes.delete(S.variants);
    variant.name = name.slice(0, 32);
    variant.updatedAt = new Date().toISOString();
    updateVariantUI(); updateBrushBar(); markProjectDirty('重命名配色方案');
  }

  function deletePaletteVariant(id) {
    if (S.drag) return;
    const index = S.variants.findIndex(function (item) { return item.id === id; });
    if (index < 0) return;
    draftPalettes.delete(S.variants);
    S.variants.splice(index, 1);
    if (S.currentVariantId === id) S.currentVariantId = '';
    if (variantDetailTarget === id) variantDetailTarget = '';
    variantDetails.delete(id);
    S.history = S.history.filter(entry => entry.detailVariantId !== id);
    S.redo = S.redo.filter(entry => entry.detailVariantId !== id);
    S.historyBytes = estimateHistoryBytes(S.history);
    rebuildVariantDetailCanvas();
    updateVariantUI(); updateBrushBar(); updateHistoryButtons(); requestRender();
    markProjectDirty('删除配色方案');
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
    updateWorkflowUI();
  }

  function setRenderMode(mode) {
    if (mode === S.renderMode) return;
    if (mode !== '3d') closeAppliedRepair();
    S.renderMode = mode;
    if (S.workflow !== 'recolor') S.workflow = mode === '3d' ? 'render3d' : 'lineart';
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
    applyWorkflowPreset(kind === 'photo' ? 'render3d' : 'lineart');
  }

  /* ===================== 导出 ===================== */
  let hdOriginal = null, hdPhotoOperation = null;
  const hdPhotoDialog = $('#hdPhotoDialog'), hdPhotoStatus = $('#hdPhotoStatus');
  const hdPhotoProgress = $('#hdPhotoProgress'), hdPhotoAttach = $('#hdPhotoAttach'), hdPhotoWrite = $('#hdPhotoWrite');
  const hdPhotoCancel = $('#hdPhotoCancel'), hdPhotoFile = $('#hdPhotoFile');

  function hdPhotoCoat() {
    if (!hdOriginal || S.workflow !== 'recolor' || S.renderMode !== '3d') throw new Error('请打开超过工作图尺寸的照片换漆工程');
    if (S.processing || S.restoreInProgress || S.drag || S.recolor.maskPending) throw new Error('请等当前编辑完成后再导出');
    if (S.recolor.previewOn || paintAssists.pending()) throw new Error('请先完成或关闭当前预览');
    if (variantDetails.get(S.currentVariantId)?.count)
      throw new Error('原图尺寸导出暂不能重建当前方案的专属细节，请使用常规导出保留这些编辑');
    if (S.showLines || S.showRegions || S.penPaths.length || S.colors.some(Boolean) || S.brushAlpha.some(Boolean))
      throw new Error('原图尺寸导出暂不能重建手绘、透明贴花、分色细节、线条或填色，请使用常规导出保留这些编辑');
    const layers = S.history.filter(item => item.type === 'recolor' && !item.repairData);
    const entry = layers[0];
    if (layers.length !== 1 || !entry.coatChanges || !S.recolor.paintCoats || entry.tintBase || entry.patches)
      throw new Error('原图尺寸导出仅支持一次独立照片喷漆及其修正，请使用常规导出保留其他编辑');
    const raw = S.srcData.data, painted = S.recolorImage.data, coats = S.recolor.paintCoats;
    const swatch = entry.value?.coatSwatch;
    if (!Number.isInteger(swatch)) throw new Error('工程缺少喷漆色卡');
    let touched = 0;
    for (let p = 0; p < coats.length; p++) {
      const coat = coats[p], k = p * 4;
      if (coat >>> 24) {
        if ((coat & 0xffffff) !== swatch) throw new Error('原图尺寸导出暂不能重建多种漆色层');
        touched++;
      } else if (raw[k] !== painted[k] || raw[k + 1] !== painted[k + 1] || raw[k + 2] !== painted[k + 2])
        throw new Error('工程含有无法识别成单部位喷漆的改色');
    }
    for (let i = 0; i < entry.idx.length; i++) {
      const k = 4 * entry.idx[i];
      if ((entry.old[i] & 0xffffff) !== recolorPack(raw[k], raw[k + 1], raw[k + 2]))
        throw new Error('第一次可见的喷漆下方已有其他改色，请使用常规导出');
    }
    if (!touched) throw new Error('请先应用一处照片喷漆');
    return { entry, raw, coats, swatch };
  }

  async function prepareHdPhotoWork(input, signal) {
    const { entry, raw, coats, swatch } = input;
    const coverage = Uint8Array.from(coats, (coat, p) => protectedWeight(p, coat >>> 24));
    const live = appliedRepairSession?.entry === entry && appliedRepairSession.active ? appliedRepairSession : null;
    const regionMask = live?.regionMask || null;
    const referenceY = live?.paintReferenceY ?? entry.value?.materialAfterY ?? S.recolor.materialReferenceY;
    const map = live?.paintReferences || await ColorRangeRecolor.buildPaintReferencesAsync(raw, S.W, S.H, coverage,
      { referenceSpace: 'photo', regionMask, isCancelled: () => signal.aborted });
    signal.throwIfAborted();
    const readRef = map?.get ? p => map.get(p) : p => map?.[p] || 0;
    const reference = Uint16Array.from(coverage, (weight, p) => weight ? readRef(p) : 0);
    if (live?.correctedReferences) {
      for (let p = 0; p < reference.length; p++) {
        if (live.correctedReferences[p]) reference[p] = live.correctedReferences[p] - 1;
      }
    } else {
      for (const edit of S.history) if (edit.repairData) {
        for (let i = 0; i < edit.idx.length; i++) {
          const fixed = edit.repairData[i * 4 + 1] >>> 8 & 65535;
          if (fixed) reference[edit.idx[i]] = fixed - 1;
        }
      }
    }
    return { W: S.W, H: S.H, coverage, reference, referenceY, swatch, target: live?.target, original: raw,
      referenceSource: live ? 'live' : 'reconstructed' };
  }

  /* 原片校验失败时用人话说明，并允许重新选择原片；不要直接抛出技术错误或生成错误的 PNG。 */
  const HD_PHOTO_MISMATCH_MESSAGE = '这张原片和工程里的不是同一张（尺寸或内容对不上），请重新选当时导入的那张照片';
  function hdPhotoFriendlyMessage(message) {
    const text = String(message || '');
    if (text.includes('不是同一张') || text.includes('源像素内容不一致') ||
        text.includes('尺寸或方向') || text.includes('尺寸或内容对不上')) return HD_PHOTO_MISMATCH_MESSAGE;
    return text;
  }
  function updateHdPhotoDialog(message) {
    const busy = !!hdPhotoOperation;
    let disabled = busy || !hdOriginal?.file;
    if (!busy && !message) {
      if (!hdOriginal) {
        message = '这张图没有更大的原片（原图尺寸与工作图一致），请用常规导出 PNG。';
        disabled = true;
      } else try {
        PhotoHDExport.assertDimensions(hdOriginal?.width, hdOriginal?.height);
        hdPhotoCoat();
        message = hdOriginal.file ? '原片已关联，将重建已应用的单部位喷漆。' : '请选择工程最初使用的原片。';
      } catch (error) { message = hdPhotoFriendlyMessage(error.message); disabled = true; }
    }
    hdPhotoStatus.textContent = message || '';
    hdPhotoAttach.disabled = busy || !hdOriginal;
    hdPhotoWrite.disabled = disabled;
    hdPhotoCancel.textContent = busy ? '取消' : '关闭';
    hdPhotoProgress.hidden = !busy;
  }

  async function attachHdPhoto(file) {
    if (!file || !hdOriginal || hdPhotoOperation) return;
    const documentSource = hdOriginal;
    const controller = hdPhotoOperation = new AbortController();
    updateHdPhotoDialog('核对原片尺寸、方向与内容…');
    let message;
    try {
      await PhotoHDExport.attach(file, documentSource, { W: S.W, H: S.H, original: S.srcData.data }, controller.signal);
      if (hdOriginal !== documentSource) return;
      documentSource.file = file;
    } catch (error) {
      message = controller.signal.aborted ? '已取消关联。' : hdPhotoFriendlyMessage(error.message);
    } finally {
      hdPhotoOperation = null;
      updateHdPhotoDialog(message);
    }
  }

  async function exportHdPhoto() {
    if (hdPhotoOperation || !hdOriginal?.file) return;
    const documentSource = hdOriginal;
    const controller = hdPhotoOperation = new AbortController(), signal = controller.signal;
    hdPhotoProgress.value = 0;
    updateHdPhotoDialog('核对原片并准备受光参考…');
    let output, message;
    try {
      const input = hdPhotoCoat();
      if (!canAllocateProjectBytes(PhotoHDExport.extraBytes(documentSource.width, documentSource.height, S.W, S.H)))
        throw new Error('原图导出预计超过当前内存预算，请用常规导出');
      const image = await PhotoHDExport.attach(documentSource.file, documentSource, { W: S.W, H: S.H, original: input.raw }, signal);
      const work = await prepareHdPhotoWork(input, signal);
      const originalName = (S.name || '涂装').replace(/\.[^.]+$/, '').slice(0, 40) || '涂装';
      hdPhotoStatus.textContent = work.referenceSource === 'live' ? '正在分块重建原图尺寸 PNG…'
        : '正在根据工程重算受光，对照常规导出核对旧工程的成色…';
      output = await PhotoHDExport.render(image, work, { signal, onProgress: (done, all) => { hdPhotoProgress.value = done / all; } });
      const filename = originalName + '-原图尺寸.png';
      signal.throwIfAborted();
      const file = await savePaintCanvas(output, filename, signal);
      message = file ? '已导出 ' + file : '已取消保存。';
    } catch (error) { message = signal.aborted ? '已取消原图导出。' : '原图导出失败：' + hdPhotoFriendlyMessage(error.message || String(error)); }
    finally {
      if (output) output.width = output.height = 1;
      hdPhotoOperation = null;
      updateHdPhotoDialog(message);
    }
  }

  $('#hdPhotoExport').addEventListener('click', () => {
    updateHdPhotoDialog();
    hdPhotoDialog.showModal();
  });
  hdPhotoAttach.addEventListener('click', async () => {
    if (!desktop) { hdPhotoFile.click(); return; }
    let picked;
    try {
      picked = await desktop.pick('image');
      if (picked) await attachHdPhoto(picked.file);
    } catch (error) { updateHdPhotoDialog(error.message || String(error)); }
    finally { desktop.release(picked?.target); }
  });
  hdPhotoFile.addEventListener('change', () => {
    const file = hdPhotoFile.files[0];
    hdPhotoFile.value = '';
    attachHdPhoto(file);
  });
  hdPhotoWrite.addEventListener('click', exportHdPhoto);
  function closeHdPhotoDialog() {
    if (hdPhotoOperation) hdPhotoOperation.abort();
    else hdPhotoDialog.close();
  }
  hdPhotoCancel.addEventListener('click', closeHdPhotoDialog);
  hdPhotoDialog.addEventListener('cancel', event => { event.preventDefault(); closeHdPhotoDialog(); });

  function drawPaintComposition(g, base = S.recolorCanvas || S.guideCanvas, display = S) {
    const W = S.W, H = S.H;
    const is3d = display.renderMode === '3d';

    if (is3d) {
      if (base) g.drawImage(base, 0, 0);
    } else if (!display.transparentExport) {
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, W, H);
    }

    let fillSource = display.fillCanvas;
    if (display === S && S.showRegions) {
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
    if (fillSource) g.drawImage(fillSource, 0, 0);
    drawDetailLayer(g, 0, 0, W, H, false, display.brushCanvas,
      display === S ? activeVariantDetailCanvas?.canvas : display.variantBrushCanvas || null);
    if (display.showLines && display.lineCanvas) {
      g.globalAlpha = is3d ? 0.38 : 1;
      g.drawImage(display.lineCanvas, 0, 0);
      g.globalAlpha = 1;
    }
    if (S.penCanvas) g.drawImage(S.penCanvas, 0, 0);
  }

  function currentSchemeHasPreview() {
    return S.renderMode === '3d' && S.recolor.previewOn && !!S.recolor.previewCount && !!S.recolorPreviewCanvas;
  }

  const variantSplitDialog = $('#variantSplitDialog'), variantSplitCanvas = $('#variantSplitCanvas');
  let variantSplit = null;
  let splitDrawFrame = 0;

  function queueVariantSplitDraw() {
    if (!splitDrawFrame) splitDrawFrame = requestAnimationFrame(drawVariantSplit);
  }

  function updateVariantSplitEntry() {
    const total = S.variants.length + Number(currentSchemeHasPreview());
    $('#variantSplitOpen').disabled = !S.img || S.processing || S.restoreInProgress || total < 2;
  }

  function drawVariantSplit() {
    if (splitDrawFrame) cancelAnimationFrame(splitDrawFrame);
    splitDrawFrame = 0;
    const split = variantSplit;
    if (!split || !variantSplitDialog.open) return;
    const rect = variantSplitCanvas.getBoundingClientRect();
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(rect.width * ratio)), h = Math.max(1, Math.round(rect.height * ratio));
    if (variantSplitCanvas.width !== w || variantSplitCanvas.height !== h) {
      variantSplitCanvas.width = w;
      variantSplitCanvas.height = h;
    }
    const ctx = variantSplitCanvas.getContext('2d');
    const edge = rect.width * split.divider;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    ctx.imageSmoothingEnabled = split.zoom < 4;
    const draw = canvas => ctx.drawImage(canvas, split.x, split.y, S.W * split.zoom, S.H * split.zoom);
    if (split.original) draw(S.srcCanvas);
    else for (let i = 0; i < split.frames.length; i++) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(i ? edge : 0, 0, i ? rect.width - edge : edge, rect.height);
      ctx.clip();
      draw(split.frames[i].canvas);
      ctx.restore();
    }
    const divider = $('#variantSplitDivider');
    divider.style.left = split.divider * 100 + '%';
    divider.setAttribute('aria-valuenow', String(Math.round(split.divider * 100)));
    divider.hidden = split.original || split.frames.length < 2;
    const zoom = $('#variantSplitZoomLabel'), percent = Math.round(split.zoom * 100) + '%';
    if (zoom.textContent !== percent) zoom.textContent = percent;
    for (const [index, id] of ['#variantSplitLeft', '#variantSplitRight'].entries()) {
      const name = $(id), frame = split.frames[index];
      name.hidden = split.original || !frame;
      const label = frame?.label || '';
      if (name.textContent !== label) { name.textContent = label; name.title = label; }
    }
  }

  function fitVariantSplit() {
    const split = variantSplit, rect = variantSplitCanvas.getBoundingClientRect();
    split.zoom = clamp(Math.min((rect.width - 32) / S.W, (rect.height - 32) / S.H), .02, 8);
    split.x = (rect.width - S.W * split.zoom) / 2;
    split.y = (rect.height - S.H * split.zoom) / 2;
    drawVariantSplit();
  }

  function zoomVariantSplit(zoom, cx, cy) {
    const split = variantSplit;
    if (!split) return;
    const rect = variantSplitCanvas.getBoundingClientRect();
    cx ??= rect.width / 2; cy ??= rect.height / 2;
    zoom = clamp(zoom, .02, 16);
    split.x = cx - (cx - split.x) * zoom / split.zoom;
    split.y = cy - (cy - split.y) * zoom / split.zoom;
    split.zoom = zoom;
    drawVariantSplit();
  }

  async function refreshVariantSplit() {
    const split = variantSplit, request = ++split.request;
    split.abort?.abort();
    const signal = (split.abort = new AbortController()).signal;
    const selections = [$('#variantSplitA').value, $('#variantSplitB').value].map(key => split.options.get(key));
    $('#variantSplitStatus').textContent = '正在准备两侧画面…';
    try {
      const frames = await Promise.all(selections.map(async source => {
        const existing = split.frames.find(frame => frame.key === source.key);
        return existing || { ...source, canvas: await renderPaintSchemeCanvas({ ...source.options, signal }) };
      }));
      if (variantSplit !== split || split.request !== request || !variantSplitDialog.open) return;
      split.frames = frames;
      $('#variantSplitStatus').textContent = '拖动分隔线比较 · 滚轮缩放 · 拖动画面平移 · 按住 Tab 看原图';
      drawVariantSplit();
    } catch (error) {
      if (variantSplit === split && split.request === request)
        $('#variantSplitStatus').textContent = error.message || '无法读取配色方案';
    }
  }

  function openVariantSplit() {
    if (!S.img || S.processing || S.restoreInProgress || S.drag || variantSplit) return;
    const sources = S.variants.map(variant => ({ key: 'scheme:' + variant.id, label: variant.name, options: { variantId: variant.id } }));
    if (currentSchemeHasPreview()) sources.push({ key: 'preview', label: '当前试色', options: { includePreview: true } });
    if (sources.length < 2) return;
    const first = sources.find(source => source.key === 'scheme:' + S.currentVariantId) || sources[0];
    const second = sources.find(source => source !== first);
    variantSplit = { zoom: 1, x: 0, y: 0, divider: .5, request: 0, frames: [], original: false,
      options: new Map(sources.map(source => [source.key, source])) };
    for (const [selector, initial] of [['#variantSplitA', first], ['#variantSplitB', second]]) {
      const select = $(selector);
      select.replaceChildren(...sources.map(source => new Option(source.label, source.key)));
      select.value = initial.key;
    }
    variantSplitDialog.showModal();
    variantSplitCanvas.focus({ preventScroll: true });
    fitVariantSplit();
    refreshVariantSplit();
  }

  function bindVariantSplit() {
    const divider = $('#variantSplitDivider'), canvas = variantSplitCanvas;
    $('#variantSplitOpen').addEventListener('click', openVariantSplit);
    $('#variantSplitClose').addEventListener('click', () => variantSplitDialog.close());
    variantSplitDialog.addEventListener('close', () => { variantSplit?.abort?.abort(); variantSplit = null; });
    for (const selector of ['#variantSplitA', '#variantSplitB'])
      $(selector).addEventListener('change', refreshVariantSplit);
    $('#variantSplitFit').addEventListener('click', fitVariantSplit);
    $('#variantSplitActualSize').addEventListener('click', () => zoomVariantSplit(1));
    $('#variantSplitZoomOut').addEventListener('click', () => zoomVariantSplit(variantSplit.zoom / 1.25));
    $('#variantSplitZoomIn').addEventListener('click', () => zoomVariantSplit(variantSplit.zoom * 1.25));
    $('#variantSplitView').addEventListener('wheel', event => {
      event.preventDefault();
      if (!variantSplit) return;
      const bounds = canvas.getBoundingClientRect();
      zoomVariantSplit(variantSplit.zoom * Math.exp(-event.deltaY * .0012), event.clientX - bounds.left, event.clientY - bounds.top);
    }, { passive: false });
    canvas.addEventListener('pointerdown', event => {
      if (event.button !== 0 && event.button !== 1) return;
      event.preventDefault();
      canvas.focus({ preventScroll: true });
      variantSplit.pan = { sx: event.clientX, sy: event.clientY, x: variantSplit.x, y: variantSplit.y };
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', event => {
      const pan = variantSplit?.pan;
      if (!pan || !canvas.hasPointerCapture(event.pointerId)) return;
      variantSplit.x = pan.x + event.clientX - pan.sx;
      variantSplit.y = pan.y + event.clientY - pan.sy;
      queueVariantSplitDraw();
    });
    canvas.addEventListener('lostpointercapture', () => { if (variantSplit) variantSplit.pan = null; });
    function changeDivider(value) {
      if (!variantSplit) return;
      variantSplit.divider = clamp(value, .02, .98);
      drawVariantSplit();
    }
    divider.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      divider.focus({ preventScroll: true });
      divider.setPointerCapture(event.pointerId);
    });
    divider.addEventListener('pointermove', event => {
      if (!divider.hasPointerCapture(event.pointerId)) return;
      const bounds = canvas.getBoundingClientRect();
      changeDivider((event.clientX - bounds.left) / bounds.width);
    });
    for (const target of [canvas, divider]) target.addEventListener('lostpointercapture', () => {
      if (splitDrawFrame) drawVariantSplit();
    });
    divider.addEventListener('keydown', event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      changeDivider(variantSplit.divider + (event.key === 'ArrowLeft' ? -.02 : .02));
    });
    canvas.addEventListener('keydown', event => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (event.key === 'Tab') {
        event.preventDefault();
        variantSplit.original = true;
        drawVariantSplit();
      } else if (event.key === '0') {
        event.preventDefault();
        fitVariantSplit();
      } else if (event.key === '=' || event.key === '+' || event.key === '-') {
        event.preventDefault();
        zoomVariantSplit(variantSplit.zoom * (event.key === '-' ? .8 : 1.25));
      }
    });
    const restoreSplit = () => {
      if (!variantSplit?.original) return;
      variantSplit.original = false;
      drawVariantSplit();
    };
    canvas.addEventListener('keyup', event => { if (event.key === 'Tab') restoreSplit(); });
    canvas.addEventListener('blur', restoreSplit);
    window.addEventListener('blur', restoreSplit);
    new ResizeObserver(drawVariantSplit).observe($('#variantSplitView'));
  }

  async function waitForSchemePreview(current, signal) {
    const deadline = performance.now() + 30000, color = currentPaintColor();
    while (current() && color === currentPaintColor()) {
      signal?.throwIfAborted();
      if (!S.recolor.previewOn) throw new Error('当前没有可用的未应用试色');
      if (!S.recolor.maskPending && !recolorPreviewTimer && previewFrame?.request === recolorPreviewRequest &&
          previewFrame.settings[1] === color) {
        if (currentSchemeHasPreview()) return S.recolorPreviewCanvas;
        throw new Error('这次试色没有可导出的变化');
      }
      if (performance.now() >= deadline) throw new Error('当前试色仍在计算，请稍后重试');
      await new Promise(resolve => setTimeout(resolve, 32));
    }
    throw new Error('编辑画面已更新，请重试');
  }

  async function renderPaintSchemeCanvas({ variantId, includePreview = false, signal } = {}) {
    if (!S.img || S.processing || S.restoreInProgress || S.drag) throw new Error('请先完成当前编辑再生成配色图');
    if (variantId != null && includePreview) throw new Error('试色只适用于当前编辑画面');
    signal?.throwIfAborted();
    const revision = S.autosaveRevision, generation = loadGen, pipeline = pipelineGen, project = S.projectOpenGen;
    const scheme = S.currentVariantId;
    const current = () => !signal?.aborted && generation === loadGen && pipeline === pipelineGen &&
      project === S.projectOpenGen && scheme === S.currentVariantId && revision === S.autosaveRevision;
    let display = S, base = S.recolorCanvas || S.guideCanvas;
    if (variantId != null) {
      const variant = S.variants.find(item => item.id === variantId);
      if (!variant) throw new Error('配色方案已不存在');
      display = await prepareSavedScheme(variant, current, true);
      if (!display || !current()) throw new Error('编辑画面已更新，请重试');
      base = display.base;
    } else if (includePreview) {
      base = await waitForSchemePreview(current, signal);
    }
    signal?.throwIfAborted();
    if (!current()) throw new Error('编辑画面已更新，请重试');
    if (!canAllocateProjectBytes(S.W * S.H * 4)) throw new Error('配色图超过当前内存预算');
    const canvas = makeCanvas(S.W, S.H);
    drawPaintComposition(canvas.getContext('2d', { willReadFrequently: true }), base, display);
    return canvas;
  }

  async function writePaintPNG(baseLayer) {
    const c = makeCanvas(S.W, S.H);
    drawPaintComposition(c.getContext('2d', { willReadFrequently: true }), baseLayer);
    const base = (S.name || S.projectName || '涂装').replace(/(?:\.gundam-paint)?\.json$/i, '')
      .replace(/\.(?:jpe?g|jfif|png|gif|webp|avif|bmp|svg|ico|tiff?)$/i, '').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 100) || '涂装';
    const filename = base + '-涂装.png';
    const result = await savePaintCanvas(c, filename);
    if (!result) toast('已取消图片导出');
    return result;
  }

  async function savePaintCanvas(c, filename, signal) {
    signal?.throwIfAborted();
    if (desktop) return desktop.exportPng(c, filename, signal);
    let url;
    if (c.toBlob) {
      const blob = await new Promise(resolve => c.toBlob(resolve, 'image/png'));
      signal?.throwIfAborted();
      if (!blob) throw new Error('无法生成 PNG');
      url = URL.createObjectURL(blob);
    } else url = c.toDataURL('image/png');
    requestDownload(url, filename);
    return filename;
  }

  const exportDialog = $('#exportPreviewDialog');
  const exportChoices = $('#exportPreviewChoices');
  let exporting = false, resolveExportChoice = null;

  async function exportPNG() {
    if (pendingPartChoice) { toast('正在准备所选部位，请稍候再导出'); return; }
    if (exporting || !S.img || !S.labels) return;
    if (S.drag?.type === 'appliedRepair' || S.drag?.type === 'recolorRepair') { toast('请先完成当前笔触再导出'); return; }
    if (S.processing) { toast('正在处理，请稍候再导出'); return; }
    if (usesRecolorDraft() && S.recolor.maskPending) { toast('正在更新试色范围，请稍候再导出'); return; }
    exporting = true;
    try {
      let action = 'committed', frame;
      const r = S.recolor;
      if (S.renderMode === '3d' && r.previewOn && !compareActive() && !variantPress?.frame) {
        if (r.maskPending) { toast('正在更新试色范围，请稍候再导出'); return; }
        // A colour change may have scheduled the next frame just before the click.
        if (recolorPreviewTimer || previewFrame?.request !== recolorPreviewRequest) {
          clearTimeout(recolorPreviewTimer);
          recolorPreviewTimer = 0;
          if (await renderRecolorPreview() === undefined) return;
        }
        if (r.previewCount && S.recolorPreviewCanvas) {
          frame = previewFrame;
          $('#exportPreviewMessage').textContent = removalProposal
            ? '橙色标记的减选尚未确认。导出将沿用当前试色范围。'
            : '当前试色尚未应用。应用后可以撤销。';
          action = await new Promise(resolve => {
            resolveExportChoice = resolve;
            exportDialog.showModal();
          });
          resolveExportChoice = null;
          exportChoices.disabled = true;
        }
      }
      if (action === 'cancel') { toast('已取消图片导出'); return; }
      let file;
      if (action === 'apply') {
        const applied = await applyRecolor({ frame, writePreview: async () => {
          file = await writePaintPNG(S.recolorPreviewCanvas);
          return file;
        } });
        if (!applied) return;
      } else file = await writePaintPNG();
      if (file) toast(desktop ? '图片已导出：' + file : '已请求下载图片：' + file + '，请查看浏览器下载记录');
    } catch (error) {
      toast('PNG 导出失败：' + (error.message || String(error)));
    } finally {
      resolveExportChoice = null;
      if (exportDialog.open) exportDialog.close();
      exportChoices.disabled = false;
      exporting = false;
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
    ingest(makeSample(), '高达头部示例', null, 'lineart');
    if (showToast !== false) toast('示例线稿已载入，直接点区域就能上色');
  }

  /* 第一次打开的三步引导：只在空白启动页显示一次，点“知道了”后不再显示。 */
  const ONBOARDING_SEEN_KEY = 'gundam-paint-lab.onboarding-seen';
  function dismissOnboarding() {
    try { localStorage.setItem(ONBOARDING_SEEN_KEY, '1'); } catch (error) { /* 本次会话内不再显示 */ }
    if (el.onboardingGuide) el.onboardingGuide.hidden = true;
  }
  function maybeShowOnboarding() {
    if (!el.onboardingGuide) return;
    try {
      if (new URLSearchParams(location.search).get('demo') === '1') return;
      if (localStorage.getItem(ONBOARDING_SEEN_KEY)) return;
    } catch (error) { /* 读不到本地存储时仍显示一次 */ }
    el.onboardingGuide.hidden = false;
  }

  /* ===================== 事件绑定 ===================== */
  function setPanelCollapsed(collapsed) {
    document.body.classList.toggle('panel-collapsed', collapsed);
    const label = collapsed ? '展开工具面板' : '收起工具面板';
    el.panelToggle.setAttribute('aria-expanded', String(!collapsed));
    el.panelToggle.setAttribute('aria-label', label);
    el.panelToggle.title = label;
    requestAnimationFrame(resizeView);
  }

  function closeWorkflowMenu(restoreFocus) {
    if (!el.workflowMore.open) return;
    el.workflowMore.open = false;
    if (restoreFocus) el.workflowMoreToggle.focus();
  }

  function chooseImportWorkflow(workflow) {
    if (S.img) setWorkflow(workflow);
    else chooseInput('image', workflow);
  }

  // A browser file input returns its selection later through change or cancel.
  // Drop, paste and project recovery never use this picker's intent.
  let browserPickerWorkflow = null;

  async function chooseInput(kind, workflow = null) {
    if (!desktop) {
      browserPickerWorkflow = workflow;
      (kind === 'project' ? el.projectInput : el.fileInput).click();
      return;
    }
    const generation = ++S.projectOpenGen;
    try {
      const picked = await desktop.pick(kind);
      if (!picked) return;
      if (generation !== S.projectOpenGen || desktopClosing) { desktop.release(picked.target); return; }
      if (kind === 'project') await openProjectFile(picked.file, picked.target);
      else {
        desktop.release(picked.target);
        loadFile(picked.file, workflow);
      }
    } catch (error) { toast('打开失败：' + (error.message || String(error))); }
  }

  function bindDesktopClose() {
    const dialog = $('#desktopCloseDialog');
    const cancel = $('#desktopCloseCancel'), discard = $('#desktopCloseDiscard'), save = $('#desktopCloseSave');
    const keepTrial = $('#desktopCloseKeepTrial');
    const message = $('#desktopCloseMessage');
    let handling = false;
    function controls(busy) {
      cancel.disabled = discard.disabled = save.disabled = keepTrial.disabled = busy;
    }
    function cancelClose() {
      if (!handling) dialog.close();
    }
    async function finish(action) {
      if (handling) return;
      handling = true;
      controls(true);
      const source = S.srcCanvas, revision = S.autosaveRevision;
      const stillCurrent = () => S.srcCanvas === source && S.autosaveRevision === revision;
      try {
        if (action === 'save' && !(await saveProject())) {
          message.textContent = '工程仍然打开，可重新保存或取消关闭。';
          return;
        }
        if (!stillCurrent()) return;
        desktopClosing = true;
        clearTimeout(S.autosaveTimer);
        if (action === 'keep-trial') {
          await S.autosaveWritePromise;
          const draft = await persistProjectDraft(stillCurrent);
          if (!draft) throw new Error('请先完成当前笔触或选区，再保留草稿');
        } else await removeDesktopDraft(S.projectId, stillCurrent);
        if (!stillCurrent()) { desktopClosing = false; return; }
        await desktop.finishClose();
      } catch (error) {
        desktopClosing = false;
        const reason = error.message || String(error);
        if (dialog.open) message.textContent = '关闭未完成：' + reason;
        else toast('关闭未完成：' + reason);
      } finally {
        handling = false;
        controls(false);
        if (!desktopClosing && S.projectDirty) scheduleAutosave();
      }
    }
    cancel.addEventListener('click', cancelClose);
    dialog.addEventListener('cancel', e => { if (handling) e.preventDefault(); });
    save.addEventListener('click', () => finish('save'));
    discard.addEventListener('click', () => finish('discard'));
    keepTrial.addEventListener('click', () => finish('keep-trial'));
    desktop.watchClose(async () => {
      if (exporting) { resolveExportChoice?.('cancel'); return; }
      if (dialog.open || handling || desktopClosing) return;
      if (projectSaving) await projectSaving.catch(() => {});
      if (dialog.open || handling || desktopClosing) return;
      if (!S.projectDirty && !projectSnapshotPending()) { await finish('clean'); return; }
      keepTrial.hidden = !recolorWeightKey();
      message.textContent = '“' + (S.projectName || S.name) + '”有未保存的修改。';
      dialog.showModal();
    }).catch(error => toast('关闭确认未就绪：' + (error.message || String(error))));
  }

  function bindEvents() {
    bindVariantSplit();
    window.addEventListener('pointerup', event => {
      if (event.pointerId !== variantPress?.pointerId) return;
      const outside = !variantPress.button.contains(document.elementFromPoint(event.clientX, event.clientY));
      finishVariantPress(outside);
    }, true);
    window.addEventListener('pointercancel', event => {
      if (event.pointerId === variantPress?.pointerId) finishVariantPress(true);
    }, true);
    window.addEventListener('lostpointercapture', event => {
      if (event.target === variantPress?.button && event.pointerId === variantPress.pointerId) finishVariantPress(true);
    }, true);
    $('#useArmorRange').addEventListener('click', useArmorRange);
    $('#rememberPhotoPart').addEventListener('click', () => rememberPhotoPart(false));
    $('#protectPhotoRange').addEventListener('click', protectCurrentPhotoRange);
    $('#photoProtectionName').addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); protectCurrentPhotoRange(); }
    });
    $('#updatePhotoPart').addEventListener('click', () => rememberPhotoPart(true));
    $('#renamePhotoPart').addEventListener('click', renamePhotoPart);
    $('#deletePhotoPart').addEventListener('click', deletePhotoPart);
    $('#photoPartName').addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        if (renamingPartId) renamePhotoPart(); else rememberPhotoPart(false);
      } else if (event.key === 'Escape' && renamingPartId) {
        event.preventDefault(); event.stopPropagation(); renderPhotoParts(selectedPartId);
      }
    });
    $('#showDrawingRange').addEventListener('change', function () {
      S.drawingRangeVisible = this.checked;
      if (!this.checked) drawingOverlay = null;
      setBrushFeedback();
      markProjectDirty('绘画范围覆盖'); requestRender();
    });
    $('#releaseDrawingRange').addEventListener('click', function () {
      S.drawingRange = drawingOverlay = null;
      S.drawingRangeVisible = false;
      setBrushFeedback();
      updateProjectPaintControls(); markProjectDirty('解除绘画范围'); requestRender();
    });
    $('#detailVisible').addEventListener('change', function () {
      setDetailLayer(this.checked, S.detailOpacity);
    });
    $('#detailOpacity').addEventListener('input', function () {
      setDetailLayer(S.detailVisible, this.valueAsNumber / 100);
    });
    $('#showBrushDetail').addEventListener('click', () => setDetailLayer(true, S.detailOpacity || 1));
    $('#pickerSource').addEventListener('change', function () {
      S.pickerSource = this.value; markProjectDirty('吸管取色来源');
    });
    $('#addProjectSwatch').addEventListener('click', addProjectSwatch);
    $('#projectSwatchName').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addProjectSwatch(); }
    });
    el.openBtn.addEventListener('click', () => chooseInput('image'));
    el.emptyOpen.addEventListener('click', () => chooseInput('image', el.emptyOpen.dataset.startWorkflow));
    if (el.emptySampleBtn) el.emptySampleBtn.addEventListener('click', function () { loadSample(); });
    if (el.onboardingDismiss) el.onboardingDismiss.addEventListener('click', dismissOnboarding);
    if (el.panelToggle) el.panelToggle.addEventListener('click', function () {
      setPanelCollapsed(!document.body.classList.contains('panel-collapsed'));
    });
    el.fileInput.addEventListener('change', function () {
      const f = el.fileInput.files && el.fileInput.files[0];
      const workflow = browserPickerWorkflow;
      browserPickerWorkflow = null;
      el.fileInput.value = '';
      if (f) loadFile(f, workflow);
    });
    el.fileInput.addEventListener('cancel', () => { browserPickerWorkflow = null; });
    el.saveProjectBtn.addEventListener('click', () => saveProject());
    el.openProjectBtn.addEventListener('click', () => chooseInput('project'));
    $('#saveProjectAsBtn').addEventListener('click', () => saveProject(true));
    $('#webProjectName').addEventListener('input', function () {
      const base = this.value.trim().replace(/(?:\.gundam-paint)?\.json$/i, '');
      this.setCustomValidity(!base || /[\\/:*?"<>|]/.test(base) ? '请输入有效的工程文件名' : '');
    });
    if (desktop) bindDesktopClose();
    el.projectInput.addEventListener('change', function () {
      const f = el.projectInput.files && el.projectInput.files[0];
      if (f) openProjectFile(f);
      el.projectInput.value = '';
    });
    el.restoreProjectBtn.addEventListener('click', restoreAutosaveDraft);
    el.dismissRecoveryBtn.addEventListener('click', hideRecoveryNotice);
    el.sampleBtn.addEventListener('click', function () {
      closeWorkflowMenu(true);
      loadSample();
    });
    el.compareBtn.addEventListener('click', function () {
      if (!S.img) return;
      S.compareLocked = !S.compareLocked;
      updateCompareUI();
      render();
    });
    el.exportBtn.addEventListener('click', exportPNG);
    exportChoices.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (button) resolveExportChoice?.(button.value);
    });
    exportDialog.addEventListener('cancel', event => {
      event.preventDefault();
      resolveExportChoice?.('cancel');
    });

    el.zoomIn.addEventListener('click', function () { zoomAt(S.zoom * 1.25, viewW / 2, viewH / 2); });
    el.zoomOut.addEventListener('click', function () { zoomAt(S.zoom / 1.25, viewW / 2, viewH / 2); });
    el.zoomFit.addEventListener('click', function () { if (!heldOverview) { S.userZoomed = false; fitView(); markPhotoTrialChanged(); } });
    pixelGridToggle.addEventListener('click', () => {
      pixelGridEnabled = !pixelGridEnabled;
      pixelGridToggle.setAttribute('aria-pressed', String(pixelGridEnabled));
      updatePixelGrid();
    });
    const overviewButton = $('#holdOverview');
    overviewButton.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !startOverview(event.pointerId)) return;
      event.preventDefault();
      overviewButton.setPointerCapture(event.pointerId);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      overviewButton.addEventListener(type, event => endOverview(event.pointerId));
    }
    overviewButton.addEventListener('keydown', event => {
      if (![' ', 'Enter'].includes(event.key)) return;
      event.preventDefault();
      if (!event.repeat) startOverview(event.key);
    });
    document.addEventListener('visibilitychange', () => { if (document.hidden) endOverview(); });

    el.tools.forEach(function (b) {
      b.addEventListener('click', function () { setTool(b.dataset.tool); });
    });
    el.workflowCards.forEach(function (b) {
      b.addEventListener('click', function () {
        closeWorkflowMenu(el.workflowMore.contains(b));
        chooseImportWorkflow(b.dataset.workflow);
      });
    });
    document.addEventListener('pointerdown', function (event) {
      if (!el.workflowMore.contains(event.target)) closeWorkflowMenu(false);
    });
    el.workflowMore.addEventListener('focusout', function (event) {
      if (event.relatedTarget && !el.workflowMore.contains(event.relatedTarget)) closeWorkflowMenu(false);
    });
    if (el.recolorSaveScheme) el.recolorSaveScheme.addEventListener('click', function () {
      if (el.panelToggle) setPanelCollapsed(false);
      el.variantName.focus();
    });
    el.variantCaptureBtn.addEventListener('click', function () { capturePaletteVariant(el.variantName.value); });
    el.variantName.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') { event.preventDefault(); capturePaletteVariant(el.variantName.value); }
    });

    bindDiameter(el.brushSize, el.brushSizeVal, changeBrushSize);
    bindDiameter(el.paintSize, el.paintSizeVal, changeBrushSize);
    $('#resetBrushPreset').addEventListener('click', () => selectBrushPreset(S.brushPreset, true));
    $('#brushDetailTarget').addEventListener('change', event => {
      if (S.drag || !S.variants.some(item => item.id === S.currentVariantId)) { updateBrushBar(); return; }
      variantDetailTarget = event.target.value === 'variant' ? S.currentVariantId : '';
      updateBrushBar();
      markProjectDirty('调整手绘细节归属');
    });
    for (const button of el.brushBar.querySelectorAll('[data-brush-preset]'))
      button.addEventListener('click', () => selectBrushPreset(button.dataset.brushPreset));
    for (const key of ['brushOpacity', 'brushHardness', 'brushFlow', 'brushSpacing', 'brushStabilize']) {
      el[key].addEventListener('input', function () {
        const field = key === 'brushOpacity' && S.tool === 'eraser' ? 'eraserStrength' : key;
        S[field] = el[key].valueAsNumber / 100;
        if (field !== 'eraserStrength') { saveBrushPreferences(); showBrushStrokeSample(); }
        el[key + 'Val'].textContent = el[key].value + '%';
        paintRange(el[key]);
        markProjectDirty('调整笔刷参数');
      });
    }
    for (const key of ['brushPressure', 'brushEraseTarget']) {
      el[key].addEventListener('change', function () {
        S[key] = el[key].value;
        if (key === 'brushPressure') { saveBrushPreferences(); showBrushStrokeSample(); }
        updateBrushBar();
        markProjectDirty('调整笔刷参数');
      });
    }

    // 画线
    $('#penPurpose').addEventListener('change', () => { cancelPen(); markProjectDirty('调整画线用途'); });
    el.penModeLine.addEventListener('click', function () {
      setPenMode('line');
    });
    el.penModeCurve.addEventListener('click', function () {
      setPenMode('curve');
    });
    el.penGeom.addEventListener('change', function () {
      setPenMode(el.penGeom.value || 'curve');
    });
    bindDiameter(el.penWidth, el.penWidthVal, function (value) {
      S.lineWidth = value;
      syncDiameter(el.penWidth, el.penWidthVal, value);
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
    $('#paintLibraryQuery').addEventListener('input', renderPaintLibrary);
    $('#paintLibraryLine').addEventListener('change', renderPaintLibrary);
    $('#paintLibraryFinish').addEventListener('change', renderPaintLibrary);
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
      if (S.tool === 'assist' || S.tool === 'pen') requestRender();
    });
    el.transparentBtn.addEventListener('click', function () {
      if (S.transparent) setColor(S.color);
      else setTransparent();
    });

    // 选择性改色 / Selective Recolor
    $('#recolorIncludeBackground').addEventListener('change', function () {
      if (S.recolor.scope !== 'global' || S.recolor.frozen) return updateRecolorUI();
      S.recolor.includeBackground = this.checked;
      if (S.recolor.seeds.length) refreshRecolorSelection();
      else updateRecolorUI();
      markProjectDirty('调整全图背景范围');
    });
    $('#showPhotoBackground').addEventListener('change', function () {
      S.recolor.showBackground = this.checked;
      if (this.checked) loadBackgroundOverlay();
      else photoOverlay = null;
      updateRecolorUI(); requestRender();
    });
    $('#protectBackgroundHere').addEventListener('click', () => toggleBackgroundMode('protect'));
    $('#keepPhotoPart').addEventListener('click', () => toggleBackgroundMode('keep'));
    el.recolorScope.addEventListener('change', function (event) { setRecolorScope(event.target.value); });
    $('#recolorNewMaterial').addEventListener('click', newMaterialGroup);
    $('#recolorEdgeExpand').addEventListener('change', function (event) {
      if (S.recolor.frozen) return updateRecolorUI();
      S.recolor.edgeExpand = clamp(+event.target.value || 0, 0, 5);
      if (S.recolor.target != null) refreshRecolorSelection();
      markProjectDirty('调整边缘补选');
    });
    $('#recolorTransferMode').addEventListener('change', function (event) {
      setPhotoTransferStyle(event.target.value);
      lightAnchorPickWeights = null;
      updateRecolorUI();
      queueCompareCrops();
      if (liveRecolorReady()) scheduleRecolorPreview(0);
      markProjectDirty('调整改色方式');
    });
    $('#recolorFilterExposure').addEventListener('input', function (event) {
      if (S.recolor.transferMode !== 'color-filter') return;
      S.recolor.filterExposure = normalizeFilterExposure(event.target.valueAsNumber);
      syncFilterExposure();
      queueCompareCrops();
      // Start periodically even during a continuous drag, and use the
      // usual tile budget and stale-frame checks for the expensive work.
      if (liveRecolorReady()) scheduleRecolorPreview(S.recolor.count > largeLiveFilterMask ? 112 : 32);
    });
    $('#recolorFilterExposure').addEventListener('change', () => {
      if (S.recolor.transferMode !== 'color-filter') return;
      markProjectDirty('调整滤镜明暗');
      if (liveRecolorReady() && recolorPreviewTimer) renderRecolorPreview();
    });
    el.recolorPickBtn.addEventListener('click', function () {
      if (S.recolor.picking) stopRecolorPick();
      else startRecolorPick();
    });
    function changeThresholds(update) {
      const r = S.recolor;
      if (r.frozen) return updateRecolorUI();
      const before = recolorToleranceKey();
      update(r);
      if (r.seeds.length && before !== recolorToleranceKey()) {
        clearRecolorPreviewLayers();
        setRecolorStatus('正在计算颜色范围…');
        scheduleRecolorRebuild(60);
      } else updateRecolorUI();
      markProjectDirty('调整颜色容差');
    }
    el.recolorTolerance.addEventListener('input', () => changeThresholds(r => { r.tolerance = +el.recolorTolerance.value; }));
    el.splitTolerance.addEventListener('change', () => changeThresholds(r => {
      r.thresholds = el.splitTolerance.checked ? readRecolorThresholds(r) : null;
    }));
    for (const { key, input } of thresholdControls) {
      input.addEventListener('input', () => changeThresholds(r => { if (r.thresholds) r.thresholds[key] = +input.value; }));
    }
    $('#resetRecolorThresholds').addEventListener('click', () => {
      changeThresholds(r => { r.tolerance = RECOLOR_DEFAULT_TOLERANCE; r.thresholds = null; });
      el.splitTolerance.focus();
    });
    el.recolorCoverage.addEventListener('input', function () {
      if (S.recolor.frozen) return updateRecolorUI();
      S.recolor.coverage = clamp(+el.recolorCoverage.value, 0, 100);
      el.recolorCoverageVal.textContent = S.recolor.coverage;
      paintRange(el.recolorCoverage);
      if (S.recolor.target != null) {
        clearRecolorPreviewLayers();
        setRecolorStatus('正在更新覆盖范围…');
        scheduleRecolorRebuild(60);
      } else {
        updateRecolorUI();
      }
      markProjectDirty('调整覆盖力度');
    });
    el.chkRecolorRestrict.addEventListener('change', function () {
      if (S.recolor.frozen) return updateRecolorUI();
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
      // A mask from another spatial limit is not available for repair.
      S.recolor.weights = null; S.recolor.count = 0; S.recolor.diagnostics = null;
      clearRecolorOutline();
      refreshRecolorSelection();
      toast(S.recolor.restrict ? '颜色范围已限定在当前选区' : '已取消选区限制，仍从点击点扩选');
      markProjectDirty('调整改色范围');
    });
    el.chkRecolorRange.addEventListener('change', function () {
      S.recolor.showRange = el.chkRecolorRange.checked;
      showMaskOverPaint = S.recolor.showRange;
      markPhotoTrialChanged();
      updateRecolorBar(); requestRender();
    });
    $('#recolorPreciseSelection').addEventListener('change', function () {
      if (S.recolor.frozen) return updateRecolorUI();
      S.recolor.preciseSelection = this.checked;
      if (S.recolor.target != null && S.recolor.seeds.length) {
        clearRecolorCorrection();
        refreshRecolorSelection();
      } else updateRecolorUI();
      markProjectDirty('调整点选方式');
    });
    $('#recolorShowMask').addEventListener('click', () => {
      S.recolor.showRange = !recolorOverlayVisible();
      showMaskOverPaint = S.recolor.showRange;
      el.chkRecolorRange.checked = S.recolor.showRange;
      markPhotoTrialChanged();
      updateRecolorUI(); requestRender();
    });
    $('#recolorClearPoints').addEventListener('click', clearRecolorAddedPoints);
    el.recolorAppend.addEventListener('click', () => startRecolorCorrection('append'));
    el.recolorSubtract.addEventListener('click', () => startRecolorCorrection('subtract'));
    el.subtractConfirm.addEventListener('click', confirmRecolorRemoval);
    $('#recolorCorrectionCancel').addEventListener('click', cancelRecolorCorrection);
    $('#discardRecoveredTrial').addEventListener('click', () => { if (!S.drag) cancelRecolorPending(false); });
    $('#recolorSelectBrush').addEventListener('click', () => useDirectSelectionTool(false));
    $('#recolorSelectEraser').addEventListener('click', () => useDirectSelectionTool(true));
    el.recolorRepairBtnBar.addEventListener('click', function () {
      directSelectionTool = null;
      closeAppliedRepair();
      if (correctionIntent === 'subtract' || correctionIntent === 'exclude') S.recolor.repairErase = true;
      clearRecolorCorrection();
      beginRecolorRepair();
    });
    el.recolorAppliedRepair.addEventListener('click', toggleAppliedRepair);
    el.recolorWholePart.addEventListener('click', expandRecolorPart);
    $('#recolorShowAddition').addEventListener('click', () => {
      if (S.recolor.previewOn) clearRecolorPreviewLayers();
      additionEmpty = false;
      flashAddition(); updateRecolorUI(); requestRender();
    });
    $('#recolorUndoAddition').addEventListener('click', () => {
      if (!S.drag && !S.recolor.maskPending && lastAddition?.step === (S.recolor.frozen ? repairUndo : autoUndo).at(-1)) undo();
    });
    el.recolorRepairAdd.addEventListener('click', () => setRecolorRepairErase(false));
    el.recolorRepairErase.addEventListener('click', () => setRecolorRepairErase(true));
    if (el.recolorRepairDone) el.recolorRepairDone.addEventListener('click', () => {
      if (appliedRepairMode) toggleAppliedRepair(); else completeRecolorRepair();
    });
    $('#recolorRepairStraight').addEventListener('click', () => {
      if (S.drag || (!S.recolor.repairing && !appliedRepairMode)) return;
      straightRepairMode = !straightRepairMode;
      straightRepairAnchor = null;
      markPhotoTrialChanged();
      updateRecolorBar(); requestRender();
    });
    $('#recolorRepairEdge').addEventListener('change', event => {
      S.recolor.snapToEdge = event.target.checked;
      markProjectDirty('调整沿边吸附');
    });
    function changeRecolorRepairDiameter(value) {
      S.recolor.repairDiameter = value;
      markPhotoTrialChanged();
      el.recolorRepairDiameterVal.value = value;
      updateRecolorBar(); requestRender();
    }
    bindDiameter(el.recolorRepairDiameter, el.recolorRepairDiameterVal, changeRecolorRepairDiameter);
    el.recolorPreviewBtnBar.addEventListener('click', previewRecolor);
    $('#paintLightAnchorPick').addEventListener('click', togglePaintLightPicking);
    $('#paintLightAnchorAuto').addEventListener('click', () => {
      stopPaintLightPicking(); restoreAutoPaintLight(); updateRecolorBar();
    });
    bindPaintComparison();
    el.recolorApplyBtnBar.addEventListener('click', () => applyRecolor());
    el.recolorResetBtn.addEventListener('click', resetRecolor);
    el.recolorExcludeBtn.addEventListener('click', excludeCurrentRecolorComponent);
    el.recolorResampleBtn.addEventListener('click', resampleRecolorSelection);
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
    view.addEventListener('pointerdown', () => $('#brushWriteHint').classList.remove('visible'));
    view.addEventListener('pointermove', onPointerMove);
    view.addEventListener('pointermove', event => {
      brushAlt = event.altKey; brushShift = event.shiftKey;
      updatePixelCell();
      if (!S.drag) refreshBrushWriteHint();
    });
    for (const type of ['keydown','keyup']) window.addEventListener(type, event => {
      if (event.key !== 'Alt' && event.key !== 'Shift') return;
      brushAlt = event.altKey; brushShift = event.shiftKey; updateToolTips();
    });
    window.addEventListener('blur', () => { brushAlt = brushShift = false; updateToolTips(); });
    view.addEventListener('pointerup', onPointerUp);
    view.addEventListener('pointercancel', onPointerUp);
    view.addEventListener('lostpointercapture', onPointerUp);
    view.addEventListener('pointerleave', function () {
      if (S.drag) return;
      S.pointer = { x: S.pointer.x, y: S.pointer.y, inside: false };
      updatePixelCell();
      refreshBrushWriteHint();
      if (S.pen) S.pen.preview = null;
      if (straightRepairAnchor) requestRender();
      else if (brushCursorTool() && !S.recolor.picking) requestCursorRender();
      else requestRender();
    });
    view.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    view.addEventListener('wheel', function (e) {
      if (!S.img) return;
      e.preventDefault();
      if (variantPress?.held || heldOverview) return;
      if (e.altKey && S.tool === 'recolor' && (appliedRepairMode || S.recolor.repairing)) {
        if (!S.drag && !S.processing && e.deltaY) {
          const { min, max } = el.recolorRepairDiameter;
          const step = e.deltaY < 0 ? 4 : -4;
          changeRecolorRepairDiameter(clamp(S.recolor.repairDiameter + step, Number(min), Number(max)));
        }
        return;
      }
      if (e.altKey && (S.tool === 'paintbrush' || S.tool === 'eraser' || S.tool === 'brush')) {
        if (!S.drag && e.deltaY) changeBrushSize(clamp(S.brushSize + (e.deltaY < 0 ? 4 : -4), 1, 200));
        return;
      }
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
      if (exportDialog.open || $('#webSaveAsDialog').open) return;
      const f = e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) loadFile(f);
    });

    // 粘贴
    window.addEventListener('paste', function (e) {
      if (exportDialog.open) return;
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
      if (variantSplitDialog.open) return;
      const tag = (e.target && e.target.tagName) || '';
      const k = (e.key || '').toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      const saveShortcut = mod && !e.altKey && k === 's';
      if (saveShortcut) e.preventDefault();
      if (exportDialog.open || $('#webSaveAsDialog').open || $('#referenceSheetDialog').open || (desktop && $('#desktopCloseDialog').open)) return;
      if (heldOverview) {
        e.preventDefault();
        if (k === 'escape') endOverview();
        return;
      }
      if (k === 'q' && !mod && !e.altKey && !e.shiftKey && !e.isComposing &&
          !e.target.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), dialog[open]')) {
        if (!e.repeat && startOverview('q')) e.preventDefault();
        return;
      }
      if (saveShortcut) {
        if (!e.repeat && !e.isComposing) saveProject(e.shiftKey);
        return;
      }
      if (variantPress && (k === 'escape' || variantPress.held)) {
        e.preventDefault();
        if (k === 'escape') finishVariantPress(true);
        else if (k === 'tab' && !mod && !e.altKey && !e.shiftKey && variantPress.previousFocus === view) {
          S.compareHold = true;
          updateCompareUI();
          render();
        }
        return;
      }
      if (el.workflowMore.open && k === 'escape') {
        e.preventDefault();
        closeWorkflowMenu(true);
        return;
      }
      if (el.workflowMore.contains(e.target)) return;
      if (!e.isComposing && S.tool === 'assist' && paintAssists.pending() && k === 'escape') {
        e.preventDefault();
        paintAssists.cancel();
        return;
      }
      if (S.tool === 'assist' && e.target === view && k === 'enter' && !mod) {
        e.preventDefault();
        paintAssists.confirm();
        return;
      }
      const returningToRecolor = isTemporaryPhotoTool(S.tool) && usesRecolorDraft() && !mod && !e.altKey &&
        (k === 'escape' || k === 'r');
      const recolorShortcut = usesRecolorDraft() && (k === 'escape' || (mod && (k === 'z' || k === 'y')));
      if ((e.target && e.target.isContentEditable) || (tag === 'BUTTON' && !recolorShortcut && !returningToRecolor) || tag === 'A' ||
          tag === 'TEXTAREA' || tag === 'SELECT' ||
          (tag === 'INPUT' && !(recolorShortcut && e.target.type === 'range'))) return;

      if (returningToRecolor) {
        e.preventDefault();
        setTool('recolor');
        return;
      }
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

      if (k === 'tab') {
        if (S.img && e.target === view && !e.shiftKey && !mod && !e.altKey) {
          e.preventDefault();
          S.compareHold = true;
          updateCompareUI();
          render();
        }
        return;
      }

      // 选择性改色：Esc 先退出进行中的操作，再清除已完成的区域。
      if (k === 'escape') {
        if (cancelStraightRepairAnchor()) { e.preventDefault(); return; }
        if (lightAnchorPickWeights) {
          e.preventDefault(); stopPaintLightPicking(); return;
        }
        if (appliedRepairMode) {
          e.preventDefault();
          if (S.drag?.type === 'appliedRepair') endAppliedRepairStroke(true);
          else toggleAppliedRepair();
          return;
        }
        if (correctionIntent) {
          e.preventDefault();
          cancelRecolorCorrection();
          return;
        }
        if (S.recolor.backgroundMode) {
          e.preventDefault();
          cancelBackgroundMode(); updateRecolorUI(); applyCursor(); requestRender();
          return;
        }
        if (S.tool === 'recolor' && returnToDirectSelectionPicker()) {
          e.preventDefault(); return;
        }
        if (S.tool === 'recolor' && S.recolor.frozen) {
          e.preventDefault();
          cancelRecolorPending(false);
          applyCursor();
          return;
        }
        if (S.recolor.excluding) {
          e.preventDefault();
          setRecolorMode('pick');
          return;
        }
        if (S.recolor.picking) {
          e.preventDefault();
          stopRecolorPick();
          return;
        }
        if (S.tool === 'recolor' && S.recolor.mode !== 'pick') {
          e.preventDefault();
          if (S.drag && S.drag.recolorRegion) S.drag = null;
          setRecolorMode('pick');
          return;
        }
        if (S.tool === 'recolor' && S.selMask) {
          e.preventDefault();
          clearRecolorRegion();
          return;
        }
        if (recolorWeightKey() || S.recolor.maskPending) {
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
      if (mod || e.altKey) return;

      switch (k) {
        case 'b': setTool('fill'); break;
        case 'c': setTool('paintbrush'); break;
        case 'x': setTool('eraser'); break;
        case 's': setTool('select'); break;
        case 'e':
          if (S.tool === 'recolor' && (S.recolor.repairing || appliedRepairMode)) {
            if (!S.drag && !e.repeat) setRecolorRepairErase(!S.recolor.repairErase);
          } else setTool('brush');
          break;
        case 'p': setTool('pen'); break;
        case 'i': setTool('picker'); break;
        case 'r':
          setRecolorMode('pick');
          break;
        case 'h': setTool('pan'); break;
        case '0': S.userZoomed = false; fitView(); markPhotoTrialChanged(); break;
        case '+':
        case '=': zoomAt(S.zoom * 1.2, viewW / 2, viewH / 2); break;
        case '-': zoomAt(S.zoom / 1.2, viewW / 2, viewH / 2); break;
        case '[':
        case ']': {
          const step = k === '[' ? -2 : 2;
          if (S.tool === 'recolor' && (appliedRepairMode || S.recolor.repairing)) {
            changeRecolorRepairDiameter(clamp(S.recolor.repairDiameter + step, +el.recolorRepairDiameter.min, +el.recolorRepairDiameter.max));
          } else changeBrushSize(clamp(S.brushSize + step, 1, 200));
          break;
        }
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
      if (heldOverview && typeof heldOverview.owner === 'string') endOverview(e.key.toLowerCase() === 'q' ? 'q' : e.key);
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
      endOverview();
      S.spaceDown = false;
      finishVariantPress(true);
      if (S.compareHold) {
        S.compareHold = false;
        updateCompareUI();
        render();
      }
      if (S.drag) {
        if (S.drag.type === 'assist') paintAssists.cancel();
        else if (S.drag.type === 'stroke') endStroke();
        else if (S.drag.type === 'paint') endPaintStroke();
        else if (S.drag.type === 'recolorRepair') endRecolorRepairStroke(null, true);
        else if (S.drag.type === 'appliedRepair') endAppliedRepairStroke(true);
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

    syncBrushSizeUI();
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
    PaintReferenceSheet.bind({
      state: S, render: options => renderPaintSchemeCanvas(options), write: savePaintCanvas,
      trialPaint: () => describePartPaint(currentPaintColor()),
      changed: () => markProjectDirty('保存部位配色清单'), toast
    });
    loadBrushPreset('hard');
    drawBrushPreviews();
    buildPalette();
    renderRecents();
    renderPaintLibrary();
    renderRecentPaints();
    setColor(S.color);
    S.pen = freshPenState();
    syncParamsUI();
    updateRecolorUI();
    bindEvents();

    resizeView();
    setTool('recolor');
    updateStats();
    updateHistoryUI();
    render();
    checkAutosaveOnStartup();
    maybeShowOnboarding();
    window.addEventListener('beforeunload', function () {
      if (desktopClosing || !S.img || !S.projectDirty || S.autosaveBusy ||
          S.drag?.type === 'paint' || S.drag?.type === 'appliedRepair' || S.autosaveRevision === S.autosaveSavedRevision) return;
      try {
        const project = collectProjectSnapshot();
        localStorage.setItem(PROJECT_AUTOSAVE_LOCAL_KEY, JSON.stringify(project));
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
    showOnboarding: maybeShowOnboarding,
    dismissOnboarding: dismissOnboarding,
    setColor: setColor,
    setTool: setTool,
    selectBrushPreset: selectBrushPreset,
    setWorkflow: setWorkflow,
    getCurrentDiagnostics: getCurrentDiagnostics,
    applyWorkflowPreset: applyWorkflowPreset,
    capturePaletteVariant: capturePaletteVariant,
    applyPaletteVariant: applyPaletteVariant,
    currentDetailPaintTarget,
    renderPaintSchemeCanvas,
    renamePaletteVariant: renamePaletteVariant,
    deletePaletteVariant: deletePaletteVariant,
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
        ProjectPersistence.openAutosaveDatabase('readwrite').then(function (ctx) {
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
      newMaterialGroup: newMaterialGroup,
      setMode: setRecolorMode,
      setScope: setRecolorScope,
      setTransferMode: function (mode) { setPhotoTransferStyle(mode); updateRecolorUI(); if (S.recolor.previewOn) return renderRecolorPreview(); },
      clearRegion: clearRecolorRegion,
      cancel: function () { cancelRecolorPending(false); },
      appliedRepair: function () { return appliedRepairSession?.active ? appliedRepairSession : null; },
      setTolerance: function (v) {
        if (S.recolor.frozen) return;
        S.recolor.tolerance = clamp(+v || 0, 0, RECOLOR_MAX_TOLERANCE);
        if (S.recolor.target != null) return refreshRecolorSelection();
        else updateRecolorUI();
      },
      setEdgeExpand: function (v) {
        if (S.recolor.frozen) return;
        S.recolor.edgeExpand = clamp(Math.round(+v || 0), 0, 5);
        if (S.recolor.target != null) return refreshRecolorSelection();
        updateRecolorUI();
      },
      setCoverage: function (v) {
        if (S.recolor.frozen) return;
        S.recolor.coverage = clamp(+v || 0, 0, 100);
        if (S.recolor.target != null) return refreshRecolorSelection();
        else updateRecolorUI();
      },
      setRestrict: function (on) {
        if (S.recolor.frozen) return;
        if (!!on !== S.recolor.restrict) {
          S.recolor.weights = null; S.recolor.count = 0; S.recolor.diagnostics = null;
          clearRecolorOutline();
        }
        S.recolor.restrict = !!on;
        if (S.recolor.target != null) return refreshRecolorSelection();
        else updateRecolorUI();
      },
      state: function () {
        return {
          seeds: S.recolor.seeds, requestId: recolorRequest, imageVersion: recolorImageVersion, backend: S.recolor.backend, timings: S.recolor.timings,
          transferMode: S.recolor.transferMode, edgeExpand: S.recolor.edgeExpand, scope: S.recolor.scope,
          paintReferenceY: S.recolor.paintReferenceY, materialReferenceY: S.recolor.materialReferenceY,
          materialCount: S.recolor.materialCount || 0,
          target: S.recolor.target,
          targetHex: S.recolor.targetHex,
          tolerance: S.recolor.tolerance,
          coverage: S.recolor.coverage,
          restrict: S.recolor.restrict,
          count: S.recolor.count,
          mode: S.recolor.mode,
          maskPending: S.recolor.maskPending,
          limited: !!S.recolor.limited,
          previewOn: S.recolor.previewOn,
          previewCount: S.recolor.previewCount,
          frozen: S.recolor.frozen, repairing: S.recolor.repairing,
          appliedRepairing: appliedRepairMode,
          repairErase: S.recolor.repairErase, repairDiameter: S.recolor.repairDiameter,
          overlayVisible: recolorOverlayVisible(),
          debug: S.recolor.debug,
          outlineSegments: S.recolorOutline ? S.recolorOutline.length / 4 : 0,
          dirty: S.recolor.dirty,
          picking: S.recolor.picking,
          excluding: S.recolor.excluding,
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

  const paintAssists = PaintAssists.create({ state: S, view, drawingWeight, drawingBounds, brushShade,
    renderBrushRect, drawPathOnCtx, penDraftPath, canAllocateProjectBytes, makeCanvas, pushHistory, setColor, markProjectDirty, requestRender, toast });
  init();
})();
