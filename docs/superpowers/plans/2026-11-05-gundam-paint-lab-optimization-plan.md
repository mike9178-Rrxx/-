# 涂装工坊整体提升优化实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把当前《涂装工坊 · GUNDAM PAINT LAB》从一次性图片改色工具提升为可恢复、可迭代、可解释的本地模型配色工作台，同时保持线稿平涂、3D 保光影改色和选择性改色的核心算法不被无关功能稀释。

**Architecture:** 保留当前的单页本地浏览器架构。`js/app.js` 继续负责运行时编排和 DOM 绑定，`js/color-range-recolor.js` 与 `js/vision.js` 保持纯算法边界，新增 `js/project-persistence.js` 负责工程序列化，逐步把工作流预设、状态快照和诊断逻辑从大体量 UI 函数中抽出。所有用户数据继续只在本机处理。

**Tech Stack:** 原生 HTML/CSS/JavaScript、Canvas 2D、Web Worker、IndexedDB、Node.js、Playwright、现有 Microsoft Edge 测试通道。不得新增第三方运行依赖。

**Spec:** `docs/superpowers/specs/2026-11-04-project-persistence-design.md`

## Global Constraints

- 保持 `file://` 直接打开、HTTP 静态服务和 Worker 不可用时的同步回退。
- 保持处理长边上限 2000px，并在 UI、工程文件和 README 中明确这是处理分辨率上限。
- 保持纯本地运行，不增加上传、账号、云同步或实时协作。
- 不改变现有取色、选择性改色、亮度保持和 PNG 导出的默认语义。
- 工程恢复失败时不得覆盖当前已经打开的图片和编辑状态。
- 预览不得写入正式图层，只有“应用”才改变可导出结果。
- 任何新增状态都必须能够被重置、撤销或在工程文件中明确记录。
- 中文界面文案要保持“先标记、后预览、再应用”的操作顺序。
- 当前工作区不是 Git 仓库。执行时若需要正式提交历史，应先在工作区建立 Git 仓库或复制到独立 worktree。没有 Git 时使用每个任务前后的文件清单和测试日志作为检查点。
- 测试脚本依赖已安装的 Playwright 和 Edge 通道。若 `require.resolve('playwright')` 失败，先补齐测试运行环境或使用项目约定的 bundled runtime，再判断代码是否回归。不得把缺少测试依赖误判为实现失败。

## Review Focus

- 损坏、过期或篡改的工程文件应被拒绝，并且当前图片像素和状态保持不变。测试归入工程数据层任务。
- 快速连续打开两张图片、调整参数并触发分区时，旧任务结果不得覆盖新图片。测试归入管线与恢复任务。
- `file://`、Worker 不可用、IndexedDB 不可用时，核心编辑和 PNG 导出仍然可用。测试归入兼容性任务。
- 2000px 图片、长历史、多个图层和自动保存不能导致页面无提示地失去响应。测试归入内存预算任务。
- 低饱和白色、高光、同色背景和选区外同色像素要遵守当前选择性改色的限制。测试归入算法诊断任务。

## 文件边界

- `js/project-persistence.js` 只负责工程数据编码、版本校验、规范化和 IndexedDB 适配，不访问 DOM。
- `js/app.js` 负责运行时快照、恢复时序、工作流预设、自动保存调度和界面绑定。不要在本轮重写整个文件。
- `js/color-range-recolor.js` 继续负责颜色范围、线框和颜色迁移。新增诊断函数必须是纯函数，不改变已有结果。
- `js/vision.js` 继续负责灰度、线条、背景和区域分割。诊断可以读取结果，但不要把 UI 状态写入算法模块。
- `index.html` 负责新增工程按钮、工作流入口、状态提示和可访问性属性。
- `css/style.css` 负责按钮、工作流卡片、未保存提示、诊断提示和窄屏布局。
- `tests/regression.cjs` 负责纯算法、序列化、管线竞态和内存预算测试。
- `tests/ui-smoke.cjs` 负责真实浏览器下的工程保存、恢复、工作流切换、预览不落盘和 PNG 导出。
- `README.md` 负责用户工作流、工程文件、自动恢复、兼容性和已知限制说明。

---

### Task 0: 建立基线和验证护栏

**Files:**
- Modify: `docs/superpowers/plans/2026-11-05-gundam-paint-lab-optimization-plan.md` only if task decisions change
- Test: `tests/regression.cjs`
- Test: `tests/ui-smoke.cjs`

**Interfaces:**
- Consumes: 当前项目、现有测试脚本和 `tests/recolor-fixture.cjs`
- Produces: 一份可复现的基线测试结果和后续任务必须保持的入口

- [ ] **Step 1: Run the current regression suite**

Run from PowerShell:

```powershell
Set-Location 'D:\11\work\图画'
node -e "try{console.log(require.resolve('playwright'))}catch(e){process.exitCode=1}"
node tests/regression.cjs
```

Expected: 第一条命令输出 Playwright 模块路径，第二条命令的当前回归输出全部为 `PASS`。如果第一条命令失败，先标记测试环境缺失，不把后续新增功能和已有回归问题混在一起。

- [ ] **Step 2: Run the current UI smoke suite**

```powershell
node tests/ui-smoke.cjs
```

Expected: UI smoke 输出 `PASS`，没有 page error。

- [ ] **Step 3: Record the baseline surface**

记录当前 `index.html` 中的按钮 ID、`__paint` 暴露方法、运行时状态字段和两条测试脚本的输出。不要在本任务引入代码重构。

- [ ] **Step 4: Create a non-Git checkpoint**

由于当前目录不是 Git 仓库，保存 `git status` 的失败结果、测试输出和当前文件列表。若执行者决定建立 Git，必须在本任务前完成，不要在后续任务中临时混入仓库初始化。

---

### Task 1: 完成工程文件和自动恢复

**Files:**
- Create: `js/project-persistence.js`
- Modify: `index.html`
- Modify: `css/style.css`
- Modify: `js/app.js`
- Modify: `tests/regression.cjs`
- Modify: `tests/ui-smoke.cjs`
- Modify: `README.md`
- Reference: `docs/superpowers/specs/2026-11-04-project-persistence-design.md`
- Reference: `docs/superpowers/plans/2026-11-04-project-persistence-plan.md`

**Interfaces:**
- `ProjectPersistence.VERSION`
- `ProjectPersistence.encodeBytes(view)` / `ProjectPersistence.decodeBytes(text, Type)`
- `ProjectPersistence.canvasToDataURL(canvas)` / `ProjectPersistence.dataURLToImage(dataURL)`
- `ProjectPersistence.validate(project)`
- `ProjectPersistence.create(snapshot)` / `ProjectPersistence.normalize(project)`
- `collectProjectSnapshot()`
- `restoreProjectSnapshot(project)`
- `markProjectDirty(reason)` / `markProjectSaved()`
- `saveProject()` / `openProjectFile(file)`

- [ ] **Step 1: Write failing data-layer tests**

在 `tests/regression.cjs` 中加入以下测试，先确认模块不存在或行为失败：

- `Uint8Array`、`Uint32Array`、`Int32Array` 编码后再解码，长度和值完全一致。
- 缺少 `format`、缺少 `source`、版本不兼容、非法 base64 和越界尺寸都返回明确错误。
- 空工程和没有历史的合法工程可以规范化。
- Canvas data URL 的尺寸和像素在浏览器侧恢复后可读。

- [ ] **Step 2: Implement the pure data layer**

在 `js/project-persistence.js` 中实现版本化工程对象。顶层字段固定为 `format`、`version`、`savedAt`、`name`、`source`、`settings`、`layers`、`selection`、`penPaths` 和 `history`。所有 TypedArray 通过 base64 保存，不能直接依赖 JSON 的数组展开。

- [ ] **Step 3: Add project controls**

在 `index.html` 增加 `saveProjectBtn`、`openProjectBtn`、隐藏的 `projectInput` 和恢复提示区域。打开工程接受 `.gundam-paint.json` 与 `.json`。按钮在无图片时正确禁用，标题区域用小圆点或等价标识表示未保存修改。

- [ ] **Step 4: Implement atomic restore**

`openProjectFile(file)` 必须先读取和校验文件，再解码 source，并通过现有 `ingest` 和分区管线完成恢复。使用 `S.pendingProjectRestore` 绑定到当前 `pipelineGen`，防止旧分区结果覆盖新工程。恢复前任何校验失败都不得重置当前图片。

- [ ] **Step 5: Restore editable state**

恢复 source、处理尺寸、渲染模式、识别参数、填色层、涂色笔层、画线、选区、选择性改色层和撤销/重做栈。预览 `weights`、线框和临时 preview 必须清空，已应用的改色层必须保留。历史记录遵守当前内存预算，超预算条目丢弃并给出提示。

- [ ] **Step 6: Add debounced autosave**

使用 IndexedDB 数据库 `gundam-paint-lab`、对象仓 `drafts`、键 `latest`。编辑后 1200ms 防抖保存，不阻塞画布。IndexedDB 不可用时退回 localStorage 的轻量恢复记录，只保存 source 和必要元数据。自动恢复只在空白启动页提示，不覆盖用户已经打开的新图片。

- [ ] **Step 7: Verify project round-trip**

在 UI smoke 中保存一份包含填色、画线、选择性改色、选区和撤销状态的工程，重新打开后逐项比较像素、尺寸和状态。再导出 PNG，验证关键像素与保存前一致。加入损坏工程测试，确认当前图片不变。

- [ ] **Step 8: Run the task gate**

```powershell
node tests/regression.cjs
node tests/ui-smoke.cjs
```

Expected: Playwright 已可解析时，原有场景和新增工程场景全部通过。手动检查 `file://`、HTTP、Worker 回退和无 IndexedDB 场景。

---

### Task 2: 建立三条清晰的工作流入口

**Files:**
- Modify: `index.html`
- Modify: `css/style.css`
- Modify: `js/app.js`
- Modify: `tests/ui-smoke.cjs`
- Modify: `README.md`

**Interfaces:**
- `S.workflow` with values `lineart`, `render3d`, `recolor`
- `setWorkflow(workflow, options)`
- `applyWorkflowPreset(workflow, options)`
- `updateWorkflowUI()`

- [ ] **Step 1: Write the workflow UI test**

在 UI smoke 中增加以下断言：

- 空白页面能看到三个工作流入口。
- 导入线稿后默认进入 `lineart`，导入彩色图片后默认进入 `render3d`。
- 切换到 `recolor` 只改变工具和提示，不清除当前图层。
- 有未保存修改时切换工作流不会静默重置内容。
- 高级参数折叠后仍可通过键盘和按钮重新打开。

- [ ] **Step 2: Add workflow state and presets**

在 `S` 中加入 `workflow`，用 `setWorkflow` 统一设置 `renderMode`、`manualOnly`、`protectBg`、默认工具和提示文案。保留现有自动判断逻辑作为导入后的初始选择，不改变手动调整参数的能力。

- [ ] **Step 3: Add progressive disclosure**

将当前控件分成基础区和高级区。基础区只显示任务相关的工具、颜色、预览和应用按钮。识别灵敏度、暗线补偿、扩边、覆盖力度等放入高级区。折叠和展开不能改变参数值。

- [ ] **Step 4: Add recovery-friendly switching**

工作流切换前检查 `dirty` 状态。切换只改变预设和 UI，不自动清除已应用图层。需要重新分区时通过现有 `runPipeline` 并递增 `pipelineGen`，让旧任务失效。

- [ ] **Step 5: Verify keyboard and narrow layouts**

为工作流按钮提供可见焦点、`aria-pressed` 和键盘操作。使用 1366×900 与 900×700 视口运行 UI smoke，确认顶部按钮、画布工具条和右侧面板不互相遮挡。

---

### Task 3: 增加可解释的分区和改色诊断

**Files:**
- Modify: `js/color-range-recolor.js`
- Modify: `js/vision.js`
- Modify: `js/app.js`
- Modify: `index.html`
- Modify: `css/style.css`
- Modify: `tests/regression.cjs`
- Modify: `tests/ui-smoke.cjs`

**Interfaces:**
- `ColorRangeRecolor.measureSelection(weights, labels, W, H, options)`
- `Vision.measureSegmentation(labels, mask, W, H, regionCount)`
- `getCurrentDiagnostics()`
- `renderDiagnostics(diagnostics)`

- [ ] **Step 1: Add pure diagnostics tests**

使用合成像素测试以下输入：

- 空颜色范围。
- 颜色范围覆盖两个不相邻区域。
- 颜色范围完全落在当前选区内。
- 颜色范围触碰背景。
- 白色、高光和低饱和目标。
- 极小孤立点和大面积连续区域。

测试只验证诊断结果，不改变已有 `buildColorRangeMask` 和 `selectiveColorTransfer` 的像素结果。

- [ ] **Step 2: Implement diagnostics without changing output**

诊断至少返回 `count`、`bbox`、`componentCount`、`regionIds`、`backgroundOverlap`、`selectionOverlap` 和 `lowSaturationRatio`。诊断函数不能访问 DOM，不能修改传入数组。

- [ ] **Step 3: Expose useful feedback**

在选择性改色状态区显示“已标记像素数、涉及区域数、是否碰到背景、是否限定在选区”。对空范围、背景污染和选区外命中使用明确的中文提示。提示不阻塞用户继续调整容差和覆盖力度。

- [ ] **Step 4: Add region repair actions**

增加“排除当前小区域”和“重新取色”两个轻量操作。排除动作只修改当前选择性改色的临时 weights，不改正式图层，应用前仍需要显式预览和应用。

- [ ] **Step 5: Verify result invariants**

继续验证预览不写入 `recolorImage`，应用后保留原图亮度，选区外同色像素不变，重置后逐像素恢复原图。

---

### Task 4: 强化配色方案迭代能力

**Files:**
- Create: `js/palette-variants.js`
- Modify: `js/project-persistence.js`
- Modify: `js/app.js`
- Modify: `index.html`
- Modify: `css/style.css`
- Modify: `tests/regression.cjs`
- Modify: `tests/ui-smoke.cjs`
- Modify: `README.md`

**Interfaces:**
- `PaletteVariants.VERSION`
- `PaletteVariants.create({name, colors, recolorData, settings})`
- `PaletteVariants.validate(variant, W, H)`
- `PaletteVariants.clone(variant)`
- `PaletteVariants.estimateBytes(variant)`
- `PaletteVariants.limit(list, maxBytes)`
- `capturePaletteVariant(name)`
- `applyPaletteVariant(id)`
- `deletePaletteVariant(id)`

- [ ] **Step 1: Define the first version of a variant**

第一版配色方案只保存当前处理分辨率下的正式填色层、已应用的改色层和必要渲染参数，不保存临时 preview、取色 weights 或完整撤销历史。每个方案包含稳定 ID、名称、创建时间、更新时间、尺寸和来源工程 ID。

- [ ] **Step 2: Add byte-budget tests**

测试方案的尺寸校验、重复 ID、空名称、尺寸不匹配和总字节预算。默认最多 8 个方案，单工程方案数据超过 96MB 时拒绝新增并提示用户删除旧方案或保存工程后继续。

- [ ] **Step 3: Add capture and switch UI**

在顶部或右侧增加配色方案列表，支持新建、重命名、切换、删除和当前方案标记。切换方案前先完成当前 pending fill，清除临时选择性改色 preview，再恢复正式图层并重新渲染。

- [ ] **Step 4: Persist variants**

把方案列表纳入工程 JSON 和 IndexedDB 自动恢复。旧版本工程没有 `variants` 字段时规范化为空数组，不得阻止旧工程打开。

- [ ] **Step 5: Verify non-destructive switching**

在 UI smoke 中创建两个明显不同的方案，切换后验证像素、导出 PNG 和撤销边界。切换方案不应把临时 preview 当作正式结果保存。

---

### Task 5: 控制内存、竞态和长任务行为

**Files:**
- Modify: `js/app.js`
- Modify: `js/segment-worker.js`
- Modify: `js/project-persistence.js`
- Modify: `tests/regression.cjs`
- Modify: `tests/ui-smoke.cjs`
- Modify: `README.md`

**Interfaces:**
- `estimateRuntimeBytes()`
- `estimateHistoryBytes(history)`
- `canAllocateProjectBytes(extraBytes)`
- `cancelPendingPipeline(reason)`
- `scheduleAutosave()`

- [ ] **Step 1: Add memory accounting tests**

用 64×64、1000×1000 和接近 2000px 长边的合成数据验证运行时字节估算。测试历史超过预算时只丢弃最旧的历史项，不破坏当前正式图层。

- [ ] **Step 2: Centralize allocations**

在 `app.js` 中集中记录 `srcData`、`colors`、`brushBase`、`brushAlpha`、`recolorImage`、`recolorPreviewImage`、`labels`、`mask` 和历史的估算字节数。不要在每次渲染中创建同尺寸临时数组。

- [ ] **Step 3: Make stale work cancelable**

图片替换、工程恢复和参数重跑都必须递增 `pipelineGen`，终止或忽略旧 Worker 请求。旧请求即使晚到，也不能写入 `S.labels`、`S.colors` 或当前画布。

- [ ] **Step 4: Keep autosave non-blocking**

自动保存使用防抖和空闲调度。大工程保存期间显示状态，不阻止用户查看和继续编辑。保存失败要保留 dirty 标记并给出可理解的原因。

- [ ] **Step 5: Stress test**

重复执行“打开图片 → 改色 → 重新打开图片 → 撤销 → 导出”至少 10 次，检查页面错误、旧任务污染和导出结果。用 Worker、同步回退和禁用 IndexedDB 三种环境各跑一次。

---

### Task 6: 可访问性、文案和窄屏体验

**Files:**
- Modify: `index.html`
- Modify: `css/style.css`
- Modify: `js/app.js`
- Modify: `tests/ui-smoke.cjs`
- Modify: `README.md`

**Interfaces:**
- `announceStatus(message, kind)`
- `setBusyState(flag, message)`
- `updateToolAccessibility()`

- [ ] **Step 1: Add UI assertions**

检查按钮名称、`aria-label`、`aria-pressed`、状态区 `role=status`、忙碌状态 `aria-busy`、键盘焦点和 Tab 顺序。预览、应用、重置和保存失败提示必须能被状态区读到。

- [ ] **Step 2: Improve the first-run path**

空白页先说明三种工作流和推荐操作。导入图片后显示“当前图片、当前模式、下一步”。避免同时显示所有高级参数。

- [ ] **Step 3: Add responsive rules**

在窄屏下将右侧设置面板改为可折叠区域，画布保持可缩放和可平移。不得为了适配窄屏而隐藏保存、撤销、预览和应用等核心操作。

- [ ] **Step 4: Verify reduced motion and high contrast**

尊重 `prefers-reduced-motion`，焦点边框不能只依赖颜色，状态提示要同时有文本和颜色变化。

---

### Task 7: 文档、发行检查和最终验收

**Files:**
- Modify: `README.md`
- Modify: `index.html`
- Modify: `tests/regression.cjs`
- Modify: `tests/ui-smoke.cjs`
- Create: `docs/release-checklist.md`

**Interfaces:**
- `docs/release-checklist.md` 是发布前逐项检查清单，不参与运行时。

- [ ] **Step 1: Update README**

补充三条工作流、工程文件格式、自动恢复、当前处理分辨率、浏览器兼容性、Worker 回退、已知限制和故障排查。明确工程文件保存的是当前处理分辨率，不宣称原图级无损编辑。

- [ ] **Step 2: Add release checklist**

清单至少包括：

- `file://` 打开
- HTTP 静态服务
- Worker 可用
- Worker 禁用
- IndexedDB 可用
- IndexedDB 禁用
- PNG 导出
- 工程保存与恢复
- 损坏工程保护当前文档
- 2000px 处理提示
- 键盘导航
- 无 page error

- [ ] **Step 3: Run the full gate**

```powershell
Set-Location 'D:\11\work\图画'
node tests/regression.cjs
node tests/ui-smoke.cjs
```

Expected: 两个脚本全部通过。手动打开 `index.html`，再使用本机静态服务打开一次，分别完成线稿、3D、选择性改色、保存工程、刷新恢复和 PNG 导出。

- [ ] **Step 4: Produce a change summary**

记录新增文件、修改文件、测试命令、已知限制和没有完成的后续项。没有 Git 时保存为 `docs/release-checklist.md` 的执行记录，不声称已经提交或发布。

---

## 推荐执行顺序

1. Task 0 建立基线。
2. Task 1 完成工程保存与恢复。
3. Task 5 处理竞态和内存预算，避免后续功能建立在不稳定的状态管理上。
4. Task 2 调整三条工作流和渐进式界面。
5. Task 3 增加诊断和区域修复。
6. Task 4 加入配色方案。
7. Task 6 和 Task 7 做可访问性、文档和发布验收。

## 暂不纳入本轮

- 云端同步、账号体系和多人协作。
- 完整矢量编辑器、动画时间轴和通用滤镜库。
- 类似 Krita 的插件生态。
- AI 自动生成或局部重绘。
- 超过 2000px 长边的原图级编辑。

这些方向会显著扩大代码和测试范围，暂时不会直接提高模型配色工作流的可靠性。

## 可直接交给编码代理的总指令

```text
你是“涂装工坊 · GUNDAM PAINT LAB”的主开发代理。

目标：在保持现有线稿平涂、3D 保光影改色、选择性改色和 PNG 导出行为的前提下，把项目提升为可保存、可恢复、可迭代的本地模型配色工作台。

工作目录：D:\11\work\图画
先阅读：
- README.md
- docs/superpowers/specs/2026-11-04-project-persistence-design.md
- docs/superpowers/plans/2026-11-04-project-persistence-plan.md
- js/app.js
- js/color-range-recolor.js
- js/vision.js
- tests/regression.cjs
- tests/ui-smoke.cjs

执行顺序：
1. 先运行 node tests/regression.cjs 和 node tests/ui-smoke.cjs，记录基线。
2. 按 docs/superpowers/plans/2026-11-05-gundam-paint-lab-optimization-plan.md 的 Task 1 到 Task 7 顺序执行。
3. 一次只完成一个 Task。每个 Task 先补测试，再实现，再运行该 Task 的测试，最后运行两条全量测试。
4. 不要在没有测试的情况下重写 app.js，不要为了重构而重构。

硬约束：
- 不新增第三方运行依赖。
- 不上传图片，不增加账号、云同步或实时协作。
- 保持 file://、HTTP、Worker 回退和无 IndexedDB 环境可用。
- 处理长边上限保持 2000px，并明确提示处理分辨率。
- 预览不能写入正式图层，只有应用按钮才提交结果。
- 工程恢复失败时不能覆盖当前图片。
- 旧工程缺少新增字段时必须向后兼容。
- 旧的选择性改色算法和亮度保持约束必须继续通过现有回归测试。

每个 Task 的完成标准：
- 代码和测试都在指定文件边界内。
- 不改变无关功能的默认行为。
- node tests/regression.cjs 通过。
- node tests/ui-smoke.cjs 通过。
- 手动检查 file:// 和 HTTP 至少各一次。
- 最后输出改动文件、测试结果、已知限制和下一 Task。

如果发现当前代码与计划中的接口不一致，先采用现有状态字段和函数命名，记录差异，再做最小兼容适配。不要擅自引入框架或把项目改造成通用图像编辑器。
```

## 分阶段执行指令

### 工程持久化指令

```text
只执行整体计划的 Task 1。
先为 ProjectPersistence、损坏工程保护、工程往返和自动恢复补失败测试，再实现最小数据层和运行时接入。
必须支持 file://、HTTP、Worker 回退和 IndexedDB 不可用。
工程恢复必须经过现有 ingest 和分区管线，使用 pipelineGen 防止旧任务覆盖新工程。
完成后运行 node tests/regression.cjs 和 node tests/ui-smoke.cjs，并报告保存前后关键像素、尺寸、画线、选区、改色层和撤销状态的验证结果。
不要执行 Task 2 及以后内容。
```

### 工作流和界面指令

```text
只执行整体计划的 Task 2 和 Task 6。
先保留现有功能，再增加 lineart、render3d、recolor 三个工作流入口和渐进式高级设置。
切换工作流不能静默清除图层，所有核心按钮必须支持键盘和状态播报。
在 1366×900 和 900×700 下验证布局，保持中文操作顺序“标记 → 预览 → 应用”。
不要修改颜色迁移算法，不要加入新的第三方 UI 框架。
```

### 算法诊断指令

```text
只执行整体计划的 Task 3。
给颜色范围和分区结果增加纯函数诊断，不改变已有像素算法输出。
覆盖空范围、低饱和白色、高光、背景污染、跨区域命中、选区限制和孤立点。
UI 只展示可解释的像素数、区域数、背景重叠和选区状态，并保留显式预览与应用。
先补 Node 回归测试，再补浏览器测试。
```

### 配色方案指令

```text
只执行整体计划的 Task 4。
第一版方案只保存当前处理分辨率的正式填色层、已应用改色层和必要渲染参数，不保存临时 preview 和完整历史。
最多 8 个方案，总方案数据默认不超过 96MB。旧工程没有 variants 时按空数组打开。
验证新建、重命名、切换、删除、工程保存、刷新恢复和 PNG 导出。
如果方案切换需要重新分区，必须等待当前 pipeline 完成并防止旧结果写回。
```

### 性能和验收指令

```text
只执行整体计划的 Task 5 和 Task 7。
集中估算 Canvas、TypedArray、标签、掩膜和历史记录的内存，不在每次 render 中创建同尺寸临时数组。
验证连续换图、Worker 回退、无 IndexedDB、2000px 图片、长历史和导出。
最后更新 README 和 docs/release-checklist.md，运行两条全量测试，并列出任何未解决限制。
```

