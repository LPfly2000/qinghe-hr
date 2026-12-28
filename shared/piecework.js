import { fen } from './pay.js'

export const pieceUnits = ['件', '套', '箱', '单', '批', '小时']
export const pieceStates = ['待核对', '已退回', '已核对', '已入薪', '已作废', '已结算']
const guard = (ok, message) => {
  if (!ok) throw Object.assign(new Error(message), { status: 400 })
}
export const rateAt = (op, date) => op?.rates.find((r) => r.effective <= date)
export const displayQuantity = (raw, unit) => (unit === '小时' ? raw / 100 : raw)

// Durations use hundredths of an hour. Round half up exactly once per work order.
export function calculatePiece(unit, quantity, rejected, rateCents) {
  guard(pieceUnits.includes(unit), '计价单位不正确')
  guard(Number.isSafeInteger(rateCents) && rateCents > 0 && rateCents <= 100000000, '请核对生效单价')
  const hours = unit === '小时'
  function parse(value, label) {
    guard(typeof value === 'number' || typeof value === 'string', '请填写' + label)
    const text = String(value).trim()
    guard(/^\d{1,7}$/.test(text), label + '须为不超过 100 万的整数')
    const n = Number(text)
    guard(n <= 1000000, label + '不能超过 100 万')
    return n
  }
  const qty = hours ? fen(quantity, '工时') : parse(quantity, '完成数量')
  const bad = parse(rejected ?? 0, '不合格数')
  guard(qty > 0 && (!hours || qty <= 2400), hours ? '工时须大于 0 且不超过 24 小时' : '完成数量必须大于 0')
  guard(!hours || bad === 0, '计时工序不填写不合格数')
  guard(bad <= qty, '不合格数不能超过总完成数量')
  const qualified = qty - bad
  const cents = hours ? Math.floor((qualified * rateCents + 50) / 100) : qualified * rateCents
  guard(Number.isSafeInteger(cents) && cents <= 1e11, '单笔金额超出范围，请核对数量及单价')
  return { quantity: qty, rejected: bad, qualified: displayQuantity(qualified, unit), cents }
}
