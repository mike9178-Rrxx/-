# 工程保存与自动恢复实施计划

## 文件边界

- 新建 `js/project-persistence.js`：纯数据层，负责 base64、TypedArray、Canvas data URL、版本校验和工程对象打包/解包，不访问 DOM。
- 修改 `index.html`：顶部加入保存/打开工程入口及隐藏的工程文件输入；增加恢复提示区域所需的最小节点。
- 修改 `css/style.css`：工程按钮、未保存指示和恢复提示样式。
- 修改 `js/app.js`：收集/应用运行时状态、异步导入恢复、自动保存调度、按钮绑定、未保存状态、启动恢复提示。
- 修改 `tests/regression.cjs`：加入数据层序列化和损坏数据测试。
- 修改 `tests/ui-smoke.cjs`：加入工程保存、打开、刷新自动恢复和 PNG 一致性验证。
- 修改 `README.md`：加入工程文件和自动恢复使用说明。

### Task 1: 工程数据层

**接口：**

- `ProjectPersistence.VERSION`
- `ProjectPersistence.encodeBytes(view)` / `decodeBytes(text, Type)`
- `ProjectPersistence.canvasToDataURL(canvas)` / `dataURLToImage(dataURL)`
- `ProjectPersistence.validate(project)`
- `ProjectPersistence.create(snapshot)` / `ProjectPersistence.normalize(project)`

**验证：**

- 写测试证明 Uint8Array、Uint32Array、Int32Array 往返后长度和值一致。
- 写测试证明版本不匹配、缺少 source、非法 base64 会拒绝。
- 运行回归测试，先看到新测试因模块不存在而失败，再实现最小数据层直到通过。

### Task 2: UI 入口

**修改：**

- 顶部加入 `saveProjectBtn`、`openProjectBtn` 和隐藏 `projectInput`。
- 保存按钮显示当前工程是否有未保存修改；打开按钮接受 `.gundam-paint.json` 和 `.json`。
- 在状态栏/提示区域显示保存成功、恢复成功和解析失败信息。

**验证：**

- UI 测试检查按钮可见、无图片时禁用保存、打开按钮可触发文件输入。

### Task 3: 运行时快照和恢复

**接口：**

- `collectProjectSnapshot()`：收集 source、settings、layers、selection、penPaths、history。
- `restoreProjectSnapshot(project)`：只在新图片分区完成后应用图层和交互状态。
- `markProjectDirty(reason)` / `markProjectSaved()`。

**规则：**

- 图层 TypedArray 使用数据层编码；Canvas 使用 PNG data URL。
- 恢复前校验尺寸和数组长度；不一致时只拒绝工程，不改当前图片。
- 恢复后的预览 weights 清空，已应用 recolor 层保留。
- 历史记录按当前 150MB 预算恢复，过大的条目丢弃并提示。

**验证：**

- 通过 `__paint` 保存示例中的填色、画线、选择性改色、选区和参数，恢复后逐项比较状态和像素。
- 恢复后导出 PNG，与保存前关键像素和尺寸一致。

### Task 4: 文件保存/打开

**规则：**

- `saveProject()` 生成带工程名和时间戳的 JSON 下载文件。
- `openProjectFile(file)` 先读取并校验，解码 source 后走现有 ingest；不直接覆盖当前文档。
- 通过 `S.pendingProjectRestore` 在 pipeline 完成后原子恢复。

**验证：**

- Playwright 等待下载，重新打开工程文件，验证图片尺寸、颜色图层、改色层和撤销状态。
- 损坏工程弹出错误且当前图片像素不变。

### Task 5: 自动恢复

**规则：**

- 使用 IndexedDB 数据库 `gundam-paint-lab`、对象仓 `drafts`、键 `latest`。
- 编辑后 1200ms 防抖保存，保存中不阻塞画布。
- IndexedDB 不可用时只保存轻量元数据和 source，不保存大型历史；启动时提示可恢复内容。
- 成功保存工程文件后同步更新自动恢复快照。
- 用户明确打开新图片后不自动覆盖当前文档；只在空白启动页检测并提示恢复。

**验证：**

- UI 测试用 `page.reload()` 验证恢复；禁用 IndexedDB 验证页面仍能打开和编辑。

### Task 6: 文档与全量验证

- 更新 README 的工程保存、恢复、格式和分辨率说明。
- 运行 `node tests/regression.cjs` 和 `node tests/ui-smoke.cjs`。
- 检查 `file://`、HTTP、Worker 回退和无 IndexedDB 环境。
- 最后复读设计文档逐项确认目标、非目标和验证结果。
