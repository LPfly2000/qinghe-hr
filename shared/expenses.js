// Values crossing the HTTP boundary use plain decimal yuan strings. Only cents are summed.
export const categories = ['差旅交通', '住宿', '餐饮', '办公用品', '快递物流', '客户招待', '培训', '其他']
export const proofs = ['发票', '车票', '收据', '内部凭证']
export const methods = ['银行转账', '企业钱包', '现金', '其他']
export const statuses = ['待核实', '待支付', '已支付', '已退回', '已撤回']
export const maxTotal = 10000000000
export const maxLines = 30
export function cents(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(String(value).trim())
  if (!match) return null
  const amount = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'))
  return amount > 0 && amount <= maxTotal ? amount : null
}
export const amount = (n) => (Number.isSafeInteger(n) ? (n / 100).toFixed(2) : '')
export const money = (n) =>
  Number.isSafeInteger(n)
    ? '¥' + (n / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : '—'
export function normalizeRef(s) {
  if (typeof s !== 'string' || s.length > 80) return ''
  const formatted = s
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[\s._/-]+/g, '')
  return /^[A-Z0-9\p{Script=Han}]{4,64}$/u.test(formatted) ? formatted : ''
}
