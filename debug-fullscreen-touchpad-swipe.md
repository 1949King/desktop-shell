# Debug Session: fullscreen-touchpad-swipe

- **Status**: [OPEN]
- **progress_status**: collecting
- **Issue**: 第三方应用全屏时，触控板双指从顶边下滑未触发流体云或控制中心。
- **Evidence Source**: 现有本地结构化日志
- **Evidence Directory**: C:\Users\Administrator\AppData\Local\Temp\desktop-shell-debug\fullscreen-touchpad-swipe
- **Log File**: C:\Users\Administrator\AppData\Local\DesktopShell\data\helper.log；C:\Users\Administrator\AppData\Local\Temp\deskshell-boot.log

## Reproduction Steps

1. 启动桌面壳正式安装实例。
2. 将第三方应用全屏或最大化。
3. 鼠标停在屏幕顶边，双指在触控板上向下滑。
4. 预期顶部中间打开流体云，顶部两侧打开控制中心；实际未触发。

## Hypotheses & Verification

| ID | Hypothesis | Likelihood | Effort | Evidence |
|----|------------|------------|--------|----------|
| A | 正式助手没有收到触控板 Raw Input | High | Low | Pending |
| B | HID 接触数或双指 Y 坐标解析不符合触发条件 | High | Low | Pending |
| C | 光标顶边或第三方全屏资格判断失败 | Medium | Low | Pending |
| D | 助手已产生手势，但主进程没有收到 | Medium | Low | Pending |
| E | 主进程已收到手势，但面板没有打开或渲染失败 | Medium | Low | Pending |

## Log Evidence

### 正式助手输入链

- `helper.log:29460`：`gesture: touchpad hid ready values=17`，正式助手已收到并解析触控板 HID。
- `helper.log:29746`：`gesture: shade`。
- `helper.log:29786`：`gesture: cloud`。
- `deskshell-boot.log:4316-4319`：主进程收到 `gesture: shade`，随后渲染层回报 `panel open: shade`。
- `deskshell-boot.log:4320-4321`：主进程收到 `gesture: cloud` 并抬壳。

### 渲染层异常

- `deskshell-boot.log:4345-4348`：`renderer error: shellAbove is not defined`，定位到安装目录 `renderer/app.js @5006`。
- 源码 `renderer/app.js:5006` 使用 `shellAbove`；真实状态变量在 `renderer/app.js:5203` 命名为 `shellAboveApps`。
- 仓库与安装目录 `renderer/app.js` SHA-256 相同，排除了“改了源码但没同步安装”的差异。

### 截图与图标缓存

- 用户截图显示桌面壳已弹出「界面遇到一个问题，可以恢复」，详情为 `data:image/png;base64,AAAA...`。
- `data:image/png;base64,AAAA...` 是全零字节的 Base64 形态，不是有效 PNG。
- 实际扫描用户数据目录 `icon-cache`：共 296 个 PNG，其中 182 个文件 `NonZero=0` 且魔数为 `00-00-00-00-00-00-00-00`；仅 114 个具有合法 PNG 魔数 `89-50-4E-47-0D-0A-1A-0A`。
- `main.js:1665-1672` 的 `readIconCache` 只检查文件存在，不校验 PNG 签名，直接把损坏文件转成 dataURL。
- `renderer/index.html:380-388` 的启动期错误边界把任何图片资源加载失败都调用 `fatal()`，因此一个损坏图标即可弹出恢复窗口并遮住面板/流体云。
- 该截图证明资源错误不是独立噪声，而是当前可见阻断之一。

### 独立噪声

- 启动时大量 `renderer fatal: 资源 data:image/png;base64,...` 已确认来自上述损坏图标缓存；不是手势 IPC 本身失败。

## Post-Fix Evidence

### 已应用修复

- `main.js`：图标缓存读取/写入增加 PNG 签名校验；损坏缓存读取时删除，缓存采用临时文件 + 改名写入；ICO 与 `getFileIcon` 两条提取路径都拒绝无效 PNG。
- `renderer/index.html`：启动阶段单个 `IMG` 加载失败只记录并移除破图，不再调用 `fatal()`。
- `renderer/app.js`：`shellAbove` 改为已定义的 `shellAboveApps`；主进程 `panel:open` 到达后 700ms 内忽略同一次物理手势剩余 wheel 事件。
- `DesktopSvc.cs`：Raw Input 触发后增加双指接触锁存，`Contact Count < 2` 才解锁。

### 缓存修复前后

- 修复前：296 个 PNG，182 个全零/非法签名。
- 精确清理后：114 个合法 PNG。
- 桌面壳重新启动后：缓存自动增长到 226 个，非法文件为 0，证明新提取结果全部通过校验并正常落盘。

### 启动与回归

- 修复后启动日志仅有 `=== boot ===` 与 `selfcheck ... notes=0`，未再出现 `renderer fatal: 资源 data:image`、`renderer resource` 或 `shellAbove is not defined`。
- 仓库与安装目录的 `main.js`、`renderer/app.js`、`renderer/index.html`、`DesktopSvc.exe` SHA-256 全部一致。
- 错误边界：23/23；显示布局：28/28；助手冒烟：8/8；助手沉层：12/12；控制中心：14/14。
- 正式助手日志确认 `touchpad raw input installed`；真实双指手势需用户物理操作后验证。

## Verification Conclusion

修复前，原生触控板识别、顶边/全屏判断、主进程事件和面板打开 IPC 已有成功证据；剩余确定缺陷是渲染层未定义变量，以及 182 个全零图标缓存被启动期错误边界升级为整页恢复浮层。两项均已修复并通过启动日志、缓存扫描和自动回归验证。真实触控板手势的最终视觉结果仍需用户物理操作确认。

## Applied Minimal Fix

1. `renderer/app.js:5006`：`shellAbove` 改为已定义的 `shellAboveApps`。
2. `main.js` 图标缓存读写增加 PNG 签名校验：读取到非 PNG 时删除该缓存并返回空；写入前校验，临时文件写完后原子改名，避免半写/全零文件继续被信任。
3. `renderer/index.html` 启动期错误边界对单个 `IMG` 加载失败只记录并移除破图，不再调用 `fatal()` 弹出整页恢复窗口；脚本、样式等关键资源失败仍保留致命恢复。
4. 渲染层收到主进程 `panel:open` 时，将当前触控板累积状态标记为已处理，忽略同一次物理手势剩余的 wheel 事件，避免原生助手与渲染层重复触发。
5. 助手 Raw Input 增加“本次双指接触锁存”：触发后保持到 `Contact Count < 2` 才允许下一次，避免一次长下滑按 800ms 冷却重复发送。
6. 一次性清理现有 182 个已确认损坏的图标缓存；它们是可再生成的缓存，不触碰用户文件、设置或剪贴板数据。
7. 修复后验证：真实全屏第三方应用顶部中间/两侧双指下滑、无第三方应用原生滚动回归、助手冒烟与沉层回归、启动日志不再出现 `renderer fatal: 资源 data:image`。

## Final Evidence Gate

- **Evidence Sources**: helper.log、deskshell-boot.log、图标缓存签名扫描、修复文件哈希、自动回归
- **progress_status**: post_fix_waiting_physical_gesture
- **Hypothesis Conclusions**:
  - A：REJECTED，正式助手已收到 Raw Input。
  - B：REJECTED，HID 解析已产生 cloud / shade 手势。
  - C：REJECTED，手势成功产生说明顶边与全屏资格已通过。
  - D：REJECTED，主进程已收到并处理手势。
  - E：CONFIRMED_AND_FIXED，未定义变量与损坏图标缓存均已修复；真实触控板视觉结果待物理操作确认。
