'use strict'

// 壳相对第三方窗口的呈现规则。纯函数，不碰 Electron，便于对一下行为再改主进程。
//
// mode 由门禁叠出来，先匹配先生效：
//   dragout  拖出文件，壳被藏起来。前台监听和「显示桌面」都停。
//   peek     系统显示桌面（Win+D / 三指）。视觉回到完整桌面。
//   panel    抽屉 / 控制中心 / 搜索等抬起。视觉保持进入前那样，穿透关掉。
//   cloud    还有可见应用。只留流体云。
//   desktop  没有可见应用。完整桌面。
//
// above / below 来自助手：壳上面、下面各有几个真实应用窗口。-1 表示还没问到，不能当成有应用。

function countsKnown(above, below) {
  return above >= 0 && below >= 0
}

/** 有可见应用，且不是系统桌面态。未知计数（-1）不算有应用。 */
function cloudOnlyFromCounts(above, below, peek) {
  return !peek && (above > 0 || below > 0)
}

/**
 * 渲染层请求穿透时，主进程是否拒绝。
 * 还没问到助手（-1）时放行，随后用查询结果修正。
 * 已经知道「上面还有应用」或「下面没有应用」时拒绝：穿透会丢掉桌面图标和右键菜单。
 */
function rejectPassThrough(above, below) {
  return countsKnown(above, below) && (above > 0 || below <= 0)
}

/** 查询失败时沿用的视觉：从未成功问过就回到完整桌面，问过就按上次计数。 */
function cloudOnlyFromCache(above, below, peek) {
  if (!countsKnown(above, below)) return false
  return cloudOnlyFromCounts(above, below, peek)
}

function modeName({ dragOut, peek, panel, cloudOnly }) {
  if (dragOut) return 'dragout'
  if (peek) return 'peek'
  if (panel) return 'panel'
  return cloudOnly ? 'cloud' : 'desktop'
}

module.exports = {
  countsKnown,
  cloudOnlyFromCounts,
  cloudOnlyFromCache,
  rejectPassThrough,
  modeName,
}
