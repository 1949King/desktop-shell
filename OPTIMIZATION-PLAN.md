# 桌面壳优化方案 · v1

> 目标：在**不改变 Windows 原生输入/手势行为**的前提下，把全屏应用中的控制中心与流体云、任意应用上的浮层、跨应用拖拽做出来，并把整体手感拉到接近鸿蒙 PC / 安卓平板电脑模式。
>
> 三条硬约束（任何改动都不能违反）：
> 1. **不吞输入**：Raw Input 只观察、低层钩子只放行；
> 2. **不抢前台**：面板/浮层出现时前台应用不失焦、不暂停、不掉出全屏；
> 3. **不改系统**：不写 Shell 注册表、不注入进程、不做独占全屏覆盖。

---

## 一、病灶：一个窗口干所有事

| 机制 | 位置 | 症状 |
|---|---|---|
| 整窗抬升 | `main.js:2366` `raiseForPanel` | 开云要把整个全屏透明壳抬到应用之上，渲染层一旦状态错，整套桌面浮在游戏上且收不回 |
| 全屏睡眠 | `main.js:755` `updateFullscreenSleep` | 全屏应用一出现整个壳睡眠，连云一起睡 → 全屏时唤不出 |
| 拖出隐藏整壳 | `main.js:4050-4082` `shelf:dragOut` | 拖文件前 `win.hide()`、拖完 `win.show()`，桌面闪一次 |

三者同源：`createWindow`（`main.js:2035`）只有一个全屏窗口，层级只能整体切换。补丁越打越厚，事故越多（见 `debug-fullscreen-cloud-state.md`、`debug-fullscreen-touchpad-swipe.md`）。

---

## 二、目标架构：五层窗口

| 层 | 窗口 | z 序 | 焦点 | 职责 |
|---|---|---|---|---|
| L0 | 壁纸 | 最底 | 无 | 静态/视频壁纸，不跑 UI |
| L1 | 桌面 | 应用之下 | 可激活 | 图标、组件、右键菜单、框选 |
| L2 | Dock | 应用之上 | 可激活 | 常驻、自动隐藏、运行态 |
| L3 | 灵动岛 | 一切之上 | **不激活** | 媒体/通知/任务/暂存架，尺寸=内容 |
| L4 | 面板 | 一切之上 | 可激活 | 抽屉、控制中心、剪贴板、文件面板 |

规则：
- L3 唤出用 `showInactive()` + `focusable:false`，**这是"全屏不失焦"的唯一解**；
- L3 尺寸跟随内容，屏幕其余部分不被覆盖 → 不可能出现"桌面浮上来"；
- 全屏睡眠只作用于 L0/L1，L2/L3 保持响应；
- 各层独立崩溃恢复，一层挂不牵连其他。

---

## 三、分阶段路线

### 进度（第 1–2 轮）

| 项 | 状态 | 落地位置 |
|---|---|---|
| 0.1 面板不抢前台 | ✅ | `raiseForPanel(opts)` 支持 `focus:false`（隐藏态用 `showInactive()`）；`openShellPanel(name, opts)` 透传 |
| 0.2 全屏休眠中手势不丢 | ✅ | `handleGestureEvent` 先发 `shell:sleep false` 唤醒渲染层，再以 `focus:false` 开面板 |
| 0.4 边缘按下门控 | ✅ | `DesktopSvc.cs` 的 `WM_LBUTTONDOWN`：仅"全屏/最大化应用"或"壳自己的桌面"上的边缘按下才记 `_dragZone` |
| 0.3 拖出不隐藏整壳 | ✅ | `shelf:dragOut` 按来源分流：来自岛窗口 → 直接 `startDrag`，**不隐藏任何窗口**（拖拽期间临时 `setFocusable(true)`，松手恢复 `focusable:false` + 置顶）；来自主壳（中转站面板）才沿用临时隐藏整壳 |
| 全面自检工具 | ✅ | `npm run probe`（`--probe` + `tools/probe-body.js`）：一次性核对图标/Dock/组件/四个面板/流体云/命中测试/卡片布局 |
| 安全复位 | ✅ | `Ctrl+Alt+Shift+R` → `safeResetShell()`，复位层级/穿透/面板/休眠，不重启、不动设置 |
| 3.5.1 卡片可发现性 | ✅ | 整卡可拖（6px 阈值，按钮/输入框/标题栏不抢）、双击标题切换停靠/自由、`✥` 常显（opacity .55）、拖动时右栏虚线高亮 |
| 3.5.2 位置质量 | ✅ | 拖动中 8px 网格 + 松手贴屏幕边缘 24px 内吸附；拖回栏内自动归位；三套布局预设（靠右/靠左/自由散落）持久化到 `widgetLayout` |
| 3.5.3 尺寸与内容密度 | ✅ | 卡片 `size: s/m/l`（工具栏 S/M/L 按钮循环，停靠时改内边距与可见行数、自由时改宽度 220/298/380）；新增 **世界时钟**（三城 Intl）与 **中转站**（最近 3 条，点击复制、图片/文件可拖出）卡片；系统卡片补「开机时长」 |
| 3 跨应用拖拽（基础） | ✅ | 岛内拖出不隐藏整壳；截图友好文件名落盘；文本可拖出 `.txt`；中转站文件行可直接拖；UIPI 说明进「关于」 |
| 1a 灵动岛独立窗口 | ✅ | `main.js`：`createIslandWindow/showIsland/hideIsland/resizeIsland`；`focusable:false` + `showInactive()`；`Ctrl+Alt+I` 手动唤出 |
| 1b 云功能完整迁移 | ✅ | 岛窗口改为加载 `index.html?island=1`：`app.js` 新增 `ISLAND_MODE` + `bootIsland()`，**复用同一份云实现**（状态/DOM/样式/媒体/歌词/通知/暂存架/回复）；主壳收到 `shell:cloudExternal` 后隐藏自己的胶囊并停止媒体轮询；所有 `cloud` 手势统一路由到岛 |
| 1c 全屏判定升级 | ✅ | `DesktopSvc.cs` 新增 `state.notification`（`SHQueryUserNotificationState`）+ `tools/notifstate.ps1` 回退；`refreshExclusiveFullscreen()` 识别 `QUNS_RUNNING_D3D_FULL_SCREEN`（=3）后 `islandSuppressed`，独占全屏下任何唤出不显示；全屏切换时岛按策略避让 |
| 1d 显示策略 | ✅ | `islandIntent`（idle / summoned）+ `syncIslandVisibility()`：桌面常驻胶囊；全屏应用时 idle 不常驻；手势唤出 12 秒后交还策略；壳隐藏时岛一起隐藏 |
| 2.5 边缘手势跟手 | ✅ | 助手累积边缘滚轮位移成 progress（500px=1.0，停滚 240ms 结束，≥0.45 提交）→ `gestureProgress` 事件 → `desktopService` → 主进程 → 渲染层；渲染层实时位移面板 + 遮罩跟随，结束清理内联样式；顶边仅全屏应用跟手，底边仅壳桌面/全屏应用跟手 |
| 2.1–2.4 HID 连续流 | ✅ | 按 `LinkCollection` 解出两根手指的 X/Y（`0x30/0x31`），取质心位移累积成 progress；双指抬起即提交/取消；HID 手势期间用 `_hidActiveUntil` 令牌抑制合成滚轮重复累积；HID 描述符不支持多指坐标时自动退回旧的双指滑动阈值逻辑 |
| 2.6 能力探测 | ✅ | `input.caps` 增加 `multi / contacts / axes`（是否同时暴露接触数与 X/Y） |
| 4 性能档 | ✅ | `perfTier` 高/均衡/省电（卡片栏 `+` 菜单切换并持久化）；均衡档在面板开关、云展开期间加 `body.animating` 临时关 `backdrop-filter`；省电档全程关毛玻璃并停装饰动画 |
| 4 Dock 运行态 / 缩略图 | ✅ | `shellctl list` 增加 `exe` 字段；Dock 每 5 秒对齐窗口列表亮运行点（`dock-running`），点击运行中图标切窗口而非重复启动；悬停 260ms 抓缩略图（`desktopCapturer`，按 hwnd 缓存 20s，上限 24 张） |
| 4 主题包 | ✅ | 四套内置主题（深空 / 极简 / 暖砂 / 高对比）＝ CSS 变量 + 关键组件覆盖；卡片栏 `+` 菜单切换并持久化 `theme`；**导出 / 导入主题包 JSON**（配色 + 卡片主题 + 性能档 + 布局 + 外观微调） |
| 4 多屏（部分） | ✅ | 灵动岛跟随「光标所在显示器」唤出，显示器插拔 / 改分辨率后回落主屏并按工作区重排；`app:info` 暴露显示器数量 |
| 4 每屏桌面层 | ✅ | 每块非主屏一个透明桌面窗口（`index.html?display=<id>` → `bootSecondaryDisplay()`：壁纸 + 桌面图标 + 桌面右键菜单）；显示器插拔自动增删窗口 / 改尺寸；`shell.sink` 按窗口逐个沉到应用之下（助手不可用回退 `shellctl.ps1`）；Ctrl+Alt+D 隐藏壳时副屏一起隐藏；兜底回原生桌面时同样隐藏 |
| 4 自定义组件沙箱 | ✅ | `data/widgets/<id>/manifest.json + index.html` → `sandbox="allow-scripts"` 的 iframe 卡片；数据总线 `hello/tick(1s)/stats(5s)`，白名单 action（`openUrl` https / `copy`）；示例组件首次运行自动生成；卡片栏 `+` 支持重新扫描 / 打开组件目录 / 取消隐藏 |
| 优化 · 窗口列表走助手 | ✅ | 助手新增 `windows.list`（EnumWindows，毫秒级）；`listWindows()` 优先管道、PowerShell 回退；Dock 运行态轮询 5s→10s。原路径每轮要启动 PowerShell 并 `Add-Type` 编译（约 500ms CPU/次） |
| 优化 · 帧时间基准 | ✅ | `npm run bench`（`--bench`）：空闲 / 面板展开 / 岛展开三段 rAF 采样，输出 p50 / p95 / max 与显示器 / 视口信息 |
| 优化 · 助手构建加固 | ✅ | `build-helper.ps1` 先编到临时文件；目标 exe 被占用时落成 `DesktopSvc.pending.exe`，壳下次启动由 `desktopService.promotePendingHelper()` 自动换上（不必手动关壳再编译） |

- 源码构建探针结果（全绿）：`apps=195`、桌面图标 `10`、Dock `8`、组件 `4`、大文件夹 `9`、Niagara `195`；四个面板均正常打开（shade 1708×720 / drawer 1708×481 / niagara 400×1028 / clip 420×1028）；`hitDock=true`、`hitBlank=false`；无 renderer 报错。
- 卡片探针结果（全绿）：双击标题 → `widget-free` 出现且位置 1402/76；再双击 → 收回；三套布局切换（靠左 `widgets-left=true`、自由 4 张自由卡、靠右 4 张回栏）；模拟拖动 −620px → 落点 760px（8px 吸附正确，无抓取偏移跳变）。
- 灵动岛探针结果：`visible=true, alwaysOnTop=true, focusable=false, bounds=324×134`；截图 486×201、94% 非透明暗色像素（渲染正常非空白）。
- 云迁移后探针结果（1b）：岛 `531×166`（展开态完整云），`cloudExternal=true`（主壳胶囊已隐藏），主壳 UI 全部正常（195 应用 / 10 图标 / 8 Dock / 4 卡片 / 布局与拖动回归全绿），无 renderer 报错。
- 独占全屏检测（1c）：助手侧 `SHQueryUserNotificationState` 已编译进 `DesktopSvc.exe`；沙箱内无法拉起助手 / `Add-Type` 被拒，故探针 `notif=0`，但单独执行 `tools/notifstate.ps1` 返回 `5`（QUNS_ACCEPTS_NOTIFICATIONS），逻辑正确。
- 岛内拖出（0.3）：`shelf:dragOut` 已按来源分流，探针无回归；真实 OLE 拖拽需要人工验证（无法自动化）。
- 卡片 3.5.3 探针结果：`widgetKinds=10`（新增 world/station）；尺寸档切换后类名 `wg-size-l` / `wg-size-m` 正确；世界时钟渲染出三城时间；中转站卡片可渲染；增删卡片回归正常。
- 手势跟手（2.5）探针结果：progress=0.5 时 `#shade` 内联 `translateY(-51%)`、遮罩跟随、`gesture-tracking` 生效；end 后内联样式清空、类名移除。助手已重新编译（`DesktopSvc.exe` 48640 bytes），但真实滚轮/触控板链路需人工验证。
- 2.5 行为变化（需知悉）：顶边/底边手势从「一次滚动即触发」改为「累积位移、停手后判定」，提交阈值 0.45；桌面态顶边保持旧的一次触发，普通应用里滚到底边不会误开抽屉。
- 阶段 4 探针结果：性能档 `balanced → low → balanced` 切换生效；`body.animating` 加/清正常；Dock 8 项、缩略图 API 存在。`windowsList` 在沙箱里返回 0（PowerShell 被 EPERM），运行点/缩略图需真机验证。
- 多选拖出（3b）探针结果：暂存架 Ctrl+点击后 `cloud.select.size=1`、`selected` 类生效；`clipSelect` 为 Set。`dragmulti.ps1` 依赖 WinForms `DoDragDrop`，沙箱里 `Add-Type` 被拒无法执行，需真机验证。
- 多指 HID（2.1–2.4）状态：助手已编译（`DesktopSvc.exe` 50688 bytes），逻辑分两条路——`_rawMultiCaps=true` 走连续流，否则退回旧阈值逻辑。**沙箱无法运行助手，真机需验证**；若双指手势失效，把 `ObserveRawReport` 首行改成直接调用 `ObserveRawSwipeLegacy` 即可一键回退。
- 主题包 / 多屏探针结果：主题切换 `deep → warm → contrast → deep` 生效；导出快照结构完整（app/version/theme/widgetTheme/perfTier/widgetLayout/uiTune）；岛 `displays=1` 且 `islandDisplay == primaryDisplay`（单屏环境，副屏行为需真机）。
- 自定义组件探针结果：扫描到 1 个示例组件，iframe 渲染并 `load`，`sandbox="allow-scripts"`；文件落在 `data/widgets/example-clock/`（manifest + index.html）。
- 结论：用户报告的"桌面全空、面板点不开"来自**旧构建**（日志 `packaged=true`，安装版 12-02 / `dist/win-unpacked` 12-06 00:27），不是当前源码；必须用 `启动桌面.cmd` 从源码目录启动才含本轮改动。
- 待验证：流体云展开（探针里 `cloudToggleExpand('shelf')` 后尺寸未变，可能是暂存架为空或调用方式不对）。
- 待处理：`run-task.cmd` 仍指向旧路径 `C:\Users\Administrator\Desktop\desktop-shell`。

- ⚠ 已知副作用：手势唤醒后 `shellSleeping` 被置 false，要等下一次前台变化才会重新休眠；期间动画会继续跑。下一轮补"面板关闭后恢复休眠"。
- 待真机验证：全屏视频中唤出面板是否抢焦点、Esc 是否可用、拖动普通窗口贴边是否还误开面板。

### 阶段 0 · 止血（2–3 天，不改架构）

| # | 改动 | 文件 | 验收 |
|---|---|---|---|
| 0.1 | 所有面板唤出改 `showInactive()`，输入框聚焦时才 `focus()` | `main.js` 面板开关相关 | 打开控制中心时，前台文档光标仍闪、视频不暂停 |
| 0.2 | 手势触发后在 `shellSleeping` 时**不丢弃**，转给壳做"延迟唤出" | `main.js:2618` `handleGestureEvent` | 全屏下双指下滑不静默失败（可先出提示） |
| 0.3 | 拖出从 `win.hide()` 改为 `sinkBelowApps()`（壳沉到应用之下即可，不消失） | `main.js:4050-4082` | 拖文件到微信，桌面全程可见不闪 |
| 0.4 | 边缘门控收紧：除顶边外，其他边缘也要求"全屏应用或壳自身 UI" | `DesktopSvc.cs:1810-1818` | 把窗口标题栏拖到屏幕顶不再误触发 |

> 0.3 是权宜：壳若沉层失败仍可能接住 drop。阶段 1 的独立岛会彻底替代它。

### 阶段 1 · 岛独立窗口（3–4 天，地基）

**目标**：流体云成为 L3 窗口，全屏下可唤出、不抢焦点、不遮桌面。

- 新建 `createIslandWindow()`：`transparent + frame:false + skipTaskbar + hasShadow:false + alwaysOnTop(true,'screen-saver') + focusable:false`，初始 360×56，随内容 resize；
- 岛内保留现有云 UI：把 `renderer/app.js` 的 `cloud*` 系列（`1940–2700`）抽成 `renderer/island/` 独立入口，主进程通过 IPC 推媒体/通知/任务状态；
- 唤出链路：手势 → `main.js` → `island.showInactive()` → 800ms 后自动收起（悬停暂停）；
- 全屏判定换 `SHQueryUserNotificationState`：`QUNS_RUNNING_D3D_FULL_SCREEN` 时不显示，记待办，退出全屏补显示 1 次；
- 维持置顶：前台变化 / 显示变更时补 `SetWindowPos(HWND_TOPMOST, SWP_NOACTIVATE)`（helper 加 `island.topmost` 动作）。

**验收**
- 无边框全屏 Chrome 视频：双指下滑 → 岛出现，视频继续播、进度不暂停、窗口不失焦；
- 岛出现时屏幕其余区域点击穿透到下方应用；
- 岛崩溃不导致桌面层消失。

### 阶段 1.5 · 中转站（并行线，可独立验收）

**现状**：两套数据、两套 UI —— `clip`（`main.js:2168`，自动剪贴板历史）与 `shelf`（`settings.shelf`，手动暂存架），靠 `clip:toShelf`（`main.js:4056`）桥接。Windows 原生 Win+V 只有 25 条、无文件、不能拖出、不能暂存。

**目标：一个模型，两个视图**

- 统一 `station` item：`{ id, kind: text|image|file|mixed, source: clip|drop|shot|manual, payload, t, pinned }`
- 自动采集：文本 / 图片 / 文件（CF_HDROP）、截图、拖入
- 两个视图：面板（完整列表 + 搜索 + 固定 + 删除）、岛内卡片（最近 N 件，可直接拖出）
- 操作统一：点击=复制、拖=拖出、右键=更多

**要补的三件事**

1. **拖出**：阶段 1 之后走岛，删掉 `win.hide()/show()`
2. **拖入**：面板/岛作为 drop target，从任意应用拖进来
3. **多选批量拖出**：Electron `startDrag` 单文件限制 → helper 实现 `IDataObject` + 多个 `CF_HDROP`；先做"逐件拖"降级

**验收**：资源管理器 Ctrl+C 三个文件 → 面板里看到三条带预览 → 多选拖到微信输入框 → 三条都在。

### 阶段 2 · 触控板：从"一次性识别"到"连续事件流"（1 周）

**现状**：`DesktopSvc.cs:1639` 已能从 Raw Input 拿到接触数与 Y，但只判断 `==2` 后一次性触发；`Drain()`（`1735`）吐字符串。

- **2.1 HID 解码补完**：读 `0x30`(X)、`0x42`(Tip)、`0x51`(Contact ID)，按 LinkCollection 分组得到每指坐标；按 LogicalMin/Max 归一化；
- **2.2 事件化**：`begin/move/end` + `n/dx/dy/cx/cy/vx/vy`，频率跟随报告率，不在助手降频；
- **2.3 线程分离**：钩子与 HID 回调只入队，识别放独立线程（低层钩子超时会被系统摘钩）；
- **2.4 所有权令牌**：一次物理手势只允许一个消费者（助手 zone / 岛 / 渲染层），`begin` 时定所有权；
- **2.5 渲染层跟手**：`idle → hot → tracking → commit/cancel`，`progress` 驱动 `translateY`，松手用速度投影判定（commit 阈值 `p>0.5 || v>1.2`），回弹弹簧 220/26；
- **2.6 能力探测**：`input.caps` 增加 `contacts/axes`，能力缺失自动退回 wheel 方案并在设置里说明。

**手势范围（只做系统没有的）**：边缘双指（顶/左/右）、四指捏合、四指横滑。**不碰三指**（系统任务视图/切桌面已占用）。

**验收**
- 跟手误差 < 5%，松手到落定 < 250ms；
- 连续 20 次快速滑动 0 误触发/0 漏触发；
- 记事本里打字 + 双指滚动，字符不丢、滚动不抖；
- 关壳后触控板行为与装机时完全一致（硬指标）。

### 阶段 3 · 跨应用拖拽（3–5 天）

- **3.1 拖出处走岛**：`shelf:dragOut` 按来源分流，来自岛窗口时 `sender.startDrag({file, icon})`，**不隐藏任何窗口** ✅
- **3.2 截图落盘**：剪贴板图片拖出时复制成 `%TEMP%/desktop-shell/drag/截图_YYYYMMDD_HHMMSS.png`（临时目录只留最近 200 个）；中转站文本拖出落成 `.txt`；文件行可直接拖出 ✅
- **3.3 拖入接收**：岛内 `dragover` `preventDefault()`，`drop` 读 `dataTransfer.files`（已在 1b 落地）✅
- **3.4 失效提示**：UIPI 限制写进「关于 → 拖拽说明」；管理员身份运行时的限制也一并说明 ✅
- **3.5 多选批量拖出**：Electron `startDrag` 只支持单文件 → 多选走 `tools/dragmulti.ps1`（Windows PowerShell + WinForms `DoDragDrop` + `DataFormats.FileDrop`，一次拖 N 个真实文件）✅
  - 渲染层：岛内暂存架 / 中转站面板支持 **Ctrl+点击多选**（高亮），拖动任一条 = 整组拖出
  - 主进程：`shelf:dragOut` 接受字符串或数组；≥2 个文件走 `performMultiDrag`，单文件仍走 Electron 原生 `startDrag`
  - 岛内多选不隐藏任何窗口；主壳面板多选沿用"拖拽期间隐藏主壳"，拖完恢复

**验收**
- 从岛拖截图到微信输入框 → 直接成图片；
- 拖文件到 VS Code / 浏览器 → 正常打开；
- 全程桌面不闪、岛不消失。

### 阶段 3.5 · 卡片自由摆放与内容密度（渲染层，不依赖拆层）

**现状**：自由摆放已实现，但入口是隐藏的 —— 只有鼠标悬停卡片时才出现 20×20 的 `✥`（`styles.css:538-539`），`makeWidgetMovable`（`app.js:2744`）只认这个把手；默认所有卡片排在右侧固定栏 `#widgets`（`styles.css:502-509`）；自由态宽度写死 298px（`styles.css:548`）。用户感知为"卡片只能待在最右侧附近"。

**3.5.1 可发现性**

- 整张卡片可拖：标题栏 `pointerdown` + 6px/300ms 阈值，与 HTML5 `draggable` 排序（`app.js:2830`）区分开
- 拖动期间视觉反馈：右栏高亮"松开归位"、自由区虚化
- 双击标题 = 停靠 ↔ 自由 切换；右键菜单提供同样两项
- `✥` 保留为显式入口（常显或 hover 显）

**3.5.2 位置质量**

- 吸附：8px 网格 + 屏幕边缘 + 卡片间；目前拖到哪算哪（`app.js:2767-2772`）
- 位置记忆沿用 `pos.fx/fy` 比例（`placeFreeWidget`），补每屏独立与 DPI 变更重夹（`clampFreeWidgets` 已有兜底）
- 首次启动给三套预设布局：右栏 / 左栏 / 自由散落

**3.5.3 尺寸与内容密度**

- 新增 `size: s | m | l`（1×1 / 2×1 / 2×2），替代写死的 298px
- 现有卡片补密度：
  - 系统状态 → + 磁盘、网速、温度、Top3 进程
  - 媒体 → + 进度、歌词、封面
  - 天气 → + 未来 3 天、湿度、风力、日出日落
  - 日历 → + 日程、倒数日
- 新增卡片：中转站（最近 3 件，可拖出）、待办/倒数日、网速仪表、世界时钟、每日一句/RSS、快捷命令（自定义脚本）

**3.5.4 性能**

- 自由卡片默认 solid 主题（少用 `backdrop-filter`）
- 数量上限（建议 12）+ 不可见时暂停更新

**验收**

- 新用户不看文档，30 秒内能把一张卡片拖到桌面任意位置并拖回
- s/m/l 三档切换后布局不塌、字号不溢出
- 自由卡片 8 张时拖动仍保持 60fps

> 真正的"贴在桌面上、被应用盖住"语义要等 L1 拆层后才成立——现在自由卡片会被"抬壳"一起带上去。

### 阶段 4 · 组件生态与打磨（按需）

- 组件 manifest + iframe 沙箱 + 统一数据总线（替代 13 个 setInterval，`renderer/app.js`）；UX 与卡片形态先行见阶段 3.5；
- 动画期间关 `backdrop-filter`（`styles.css` 21 处），动画只碰 transform/opacity；
- 多显示器：每层 per-display 实例；
- Dock 运行态（`listWindows` 事件化）、DWM 缩略图；
- 性能档位（高/中/低）与主题包。

---

## 四、明确不做

| 不做 | 原因 |
|---|---|
| 接管滚动/惯性 | 必和 Windows 触控板设置（方向/灵敏度/加速）冲突；原生负责引擎 |
| 三指手势 | 系统已占用，会双触发 |
| 独占全屏覆盖 | 物理不可行（除非注入） |
| 修改 Shell 注册表 | 风险远大于收益，保持叠加式 |
| `SetCursorPos` / `SendInput` 伪造输入 | 违反"不吞输入"约束 |

---

## 五、性能预算

| 指标 | 目标 |
|---|---|
| 空闲 CPU | < 2% |
| 面板/岛唤出首帧 | < 100ms |
| 手势跟手 | 60fps，无 > 50ms 长任务 |
| 输入到视觉 | < 50ms |
| 内存 | 各层合计 < 400MB |

---

## 六、回归清单（每次动手势都跑）

1. 关壳：触控板滚动/手势/加速与装机一致；
2. 开壳 + 记事本：边打字边滚动，字符不丢；
3. 无边框全屏视频：唤出岛不暂停、不失焦；
4. 独占全屏游戏：不弹窗、不抢焦点、Alt+Tab 不闪；
5. 崩溃注入：任一层崩溃，其余层 1 帧内恢复正确 z 序。
