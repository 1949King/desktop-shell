// 壳层级呈现规则：纯函数，不启动 Electron
// 用法：node _smoke\shell_mode_test.js
const m = require('../shellMode')

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) pass++
  else fail++
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  <- ' + JSON.stringify(detail)))
}

check('unknown counts are not apps', m.cloudOnlyFromCounts(-1, -1, false) === false)
check('no apps is full desktop', m.cloudOnlyFromCounts(0, 0, false) === false)
check('apps below keep cloud', m.cloudOnlyFromCounts(0, 2, false) === true)
check('apps above keep cloud', m.cloudOnlyFromCounts(1, 0, false) === true)
check('peek forces full desktop even with apps', m.cloudOnlyFromCounts(0, 3, true) === false)

check('unknown counts do not reject passthrough', m.rejectPassThrough(-1, -1) === false)
check('apps below and none above allow passthrough', m.rejectPassThrough(0, 2) === false)
check('app above rejects passthrough', m.rejectPassThrough(1, 2) === true)
check('nothing below rejects passthrough', m.rejectPassThrough(0, 0) === true)
check('partial unknown does not reject', m.rejectPassThrough(-1, 2) === false && m.rejectPassThrough(0, -1) === false)

check('cache miss is full desktop', m.cloudOnlyFromCache(-1, 4, false) === false)
check('cache hit follows counts', m.cloudOnlyFromCache(0, 1, false) === true)
check('cache hit during peek is full desktop', m.cloudOnlyFromCache(0, 1, true) === false)

check('dragout outranks peek and panel', m.modeName({ dragOut: true, peek: true, panel: true, cloudOnly: true }) === 'dragout')
check('peek outranks panel', m.modeName({ dragOut: false, peek: true, panel: true, cloudOnly: true }) === 'peek')
check('panel outranks cloud visual', m.modeName({ dragOut: false, peek: false, panel: true, cloudOnly: true }) === 'panel')
check('cloud when apps and no gate', m.modeName({ dragOut: false, peek: false, panel: false, cloudOnly: true }) === 'cloud')
check('desktop when cloud visual off', m.modeName({ dragOut: false, peek: false, panel: false, cloudOnly: false }) === 'desktop')

console.log((fail ? 'FAIL' : 'OK') + ' ' + pass + '/' + (pass + fail))
process.exit(fail ? 1 : 0)
