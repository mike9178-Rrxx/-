# 涂装工坊 Windows 内测版

## 安装与第一次换漆

1. 在 Windows 10 或 11（x64）上运行 对应版本的 Windows x64 安装包。安装后通过同一个涂装工坊快捷方式打开编辑器。再次启动会返回已打开的窗口，最小化时会恢复窗口。日常启动直接运行已安装的 `gundam-paint-lab.exe`，无需 Cargo、Rust 或开发命令。这份内测安装包尚未签名，可用随包提供的 SHA-256 校验值核对文件。
2. 点首页的「打开模型照片试色」，挑一张自己的模型照片。用「单块装甲」点肩甲，选择目标漆色，点「预览」，满意后点「应用改色」。要给线稿上色，可从顶栏的「更多工具」选择「线稿配色草案」或「示例线稿」。
3. 在画布下方输入方案名称并保存。换一种颜色、应用后再保存第二套方案。点击两张方案卡可以来回比较。工程中的手绘细节由各方案共享。
4. 点顶栏「保存」，选一个能找回的位置，例如「文档」里的「模型涂装」，将工程命名为 `肩甲配色.gundam-paint.json`。后续普通保存会更新这份文件，需要一份独立副本时选「另存为」。
5. 关掉软件。下次启动点「打开工程」，选择刚才的 JSON 即可继续编辑。点「导出」另存 PNG，用来分享当前已经应用的成图。重新编辑两套方案请保留工程文件。

桌面版与网页版共用编辑器和工程格式，原图、方案与绘画数据随工程保存。处理尺寸沿用网页版的长边 2,000 像素上限。直接用浏览器打开仓库的 `index.html` 仍能使用网页版。

### 离线与恢复

安装版使用系统的 Microsoft Edge WebView2 Evergreen Runtime。安装器采用 **downloadBootstrapper** 策略。电脑已有运行时即可离线安装。缺少运行时时，首次安装需要联网由安装器下载，也可以由团队事先离线安装微软提供的运行时。安装完成后，打开照片、编辑、保存和导出都在本机进行。玩家无需安装 Node.js、Rust 或开发服务器。[Tauri Windows 安装包说明](https://v2.tauri.app/distribute/windows-installer/)

窗口关闭时若有修改，可选择保存、放弃或取消退出。发生意外关闭后，启动时可以恢复上次已写入本机的草稿。需要交给他人或搬到另一台电脑的作品，请显式保存为工程文件。

如果启动时出现「涂装工坊启动恢复」，请先关闭其他正在运行的涂装工坊窗口，再试一次。如果 Windows 持续阻止工作台打开数据目录，可按「确定」，选择本机可写、准备长期保留的文件夹。再次启动会沿用选定的位置。草稿与数据目录关联，切换目录后原目录的草稿仍留在原处。之前显式保存的工程可直接通过「打开工程」继续使用。[微软 WebView2 用户数据目录说明](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/user-data-folder)

## 团队构建

在包含本轮修改的源码根目录运行。构建机需要 64 位 Windows、Node.js 22.12 以上、Rust stable MSVC、Visual Studio 2022 C++ Build Tools（「使用 C++ 的桌面开发」以及 Windows SDK）和 WebView2。首次构建需要联网获取 npm、Cargo 和 NSIS 打包依赖。[Tauri Windows 构建前置条件](https://v2.tauri.app/start/prerequisites/)

```powershell
npx.cmd --yes @tauri-apps/cli@2.12.6 build --ci --bundles nsis -- --locked
```

默认安装包输出到 `src-tauri/target/release/bundle/nsis/`。桌面 CLI 在构建前执行 `node tools/stage-desktop.cjs`，把 HTML、样式、品牌图标、编辑器脚本和两个 Worker 复制到暂存目录。前端由 Tauri 嵌入可执行文件。[Tauri 静态前端接入](https://v2.tauri.app/start/frontend/)

查看桌面开发窗口可运行 `npx.cmd --yes @tauri-apps/cli@2.12.6 dev`。浏览器测试使用仓库已有的 Node 测试脚本与 Playwright / Edge。
