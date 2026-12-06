# Debug Session: fullscreen-cloud-state
- **Status**: [OPEN]
- **progress_status**: collecting
- **Issue**: 全屏/最大化第三方应用顶边悬停后双指不触发；缩为小窗后点击流体云导致整套桌面浮在应用上且无法关闭。
- **Evidence Source**: 现有本地日志 `%LOCALAPPDATA%\DesktopShell\data\helper.log` 与 `%TEMP%\deskshell-boot.log`
- **Evidence Directory**: `C:\Users\Administrator\AppData\Local\Temp\desktop-shell-debug\fullscreen-cloud-state`（本地日志回退，不启动 Debug Server）

## Reproduction Steps
1. 第三方应用全屏/最大化，顶边停留 1 秒后双指下滑。
2. 双击标题栏使应用缩为小窗，点击流体云并尝试收起。

## Hypotheses & Verification
| ID | Hypothesis | Likelihood | Effort | Evidence |
|----|------------|------------|--------|----------|
| A | 顶边根窗口/全屏资格判定未通过 | High | Low | Pending |
| B | 双指滚轮方向、悬停计时或冷却分支拦截 | High | Low | Pending |
| C | 助手已发事件，主进程/渲染层未打开目标面板 | Medium | Low | Pending |
| D | 小窗切换后 Peek/层级缓存状态错误 | High | Low | Pending |
| E | 流体云面板状态未闭合，后续沉层被跳过 | Medium | Medium | Pending |

## Log Evidence
已插入仅诊断日志：C# 顶边滚轮入口（A/B）、主进程原生命令入口（C）、点击/层级刷新（D/E）、面板关闭（E）。待采集。

## Verification Conclusion
待采集修复前后对照。

## Final Evidence Gate
- **Evidence Sources**: 上述两个现有日志。
- **progress_status**: collecting
- **Hypothesis Conclusions**: A/B/C/D/E 均待验证。
