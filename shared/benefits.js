import { fen, yuan } from './pay.js'
export const benefitKinds = ['社保', '公积金', '其他福利']
export const memberActions = ['增员', '调整', '停保']
export const billActions = ['登记', '重算', '公开', '更正', '取消草稿', '对账', '撤销公开']
export const billing = ['登记', '重算', '更正']
export const normalize = (s) => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase()
export const centsText = (n) => (n == null ? '' : yuan(n).toFixed(2))
export const rateFor = (plan, month) => plan?.rates.find((x) => x.effective <= month)
const validate = (v, m) => {
  if (!v) throw Object.assign(new Error(m), { status: 400 })
}
const parse = (v, label) => (v === '' || v == null ? 0 : fen(v, label))
const cap = 100000000000
export function normalizeRates(items) {
  validate(Array.isArray(items) && items.length && items.length <= 20, '方案包含 1 至 20 个不同项目')
  const seen = new Set()
  return items.map((row, i) => {
    const label = typeof row?.label === 'string' ? row.label.trim() : ''
    validate(
      label && label.length <= 32 && !/^[=@+\-]|[\x00-\x1f\u200b-\u200f\ufeff]/u.test(label),
      '第 ' + (i + 1) + ' 个项目名称无效',
    )
    const key = normalize(label)
    validate(!seen.has(key), '项目名称重复，不能重复计入')
    seen.add(key)
    const { kind } = row
    validate(benefitKinds.includes(kind), '请选择项目类别')
    const ownRate = parse(row.ownRate, '个人比例'),
      companyRate = parse(row.companyRate, '单位比例')
    validate(ownRate <= 10000 && companyRate <= 10000, '比例须在 0% 至 100% 之间')
    validate(kind !== '其他福利' || (!ownRate && !companyRate), '其他福利仅支持固定金额')
    return {
      label,
      kind,
      ownRate,
      companyRate,
      ownFixed: parse(row.ownFixed, '个人固定金额'),
      companyFixed: parse(row.companyFixed, '单位固定金额'),
    }
  })
}
// Explicit employer reference parameters only. One basis point is 0.01%.
// Each line is rounded to cents independently. A raw input can override either amount.
export function calculateBenefit(rules, socialBase, fundBase, actual = []) {
  validate(Array.isArray(actual) && actual.length <= rules.length, '核定金额明细不正确')
  for (const base of [socialBase, fundBase])
    validate(Number.isSafeInteger(base) && base >= 0 && base <= cap, '请检查缴费基数')
  const changes = new Map()
  for (const item of actual) {
    validate(
      typeof item?.label === 'string' &&
        rules.some((x) => x.label === item.label) &&
        !changes.has(item.label),
      '核定项目重复或不属于当前方案',
    )
    changes.set(item.label, item)
  }
  const actualAmount = (v, expected, label) => (v === undefined || v === '' ? expected : fen(v, label))
  const items = rules.map((rule) => {
    const { kind, label } = rule
    const base = kind === '社保' ? socialBase : kind === '公积金' ? fundBase : 0
    const amount = (rate, fixed) => Math.floor((rate * base + 5000) / 10000) + fixed
    const expectedOwn = amount(rule.ownRate, rule.ownFixed),
      expectedCompany = amount(rule.companyRate, rule.companyFixed)
    validate(expectedOwn <= cap && expectedCompany <= cap, '参考金额超出范围，请核实方案')
    const input = changes.get(label)
    const own = actualAmount(input?.own, expectedOwn, label + '个人金额')
    const company = actualAmount(input?.company, expectedCompany, label + '单位金额')
    return {
      ...rule,
      base,
      expectedOwn,
      expectedCompany,
      own,
      company,
      adjusted: expectedOwn !== own || expectedCompany !== company,
    }
  })
  const own = items.reduce((n, x) => n + x.own, 0),
    company = items.reduce((n, x) => n + x.company, 0)
  validate(own + company <= cap, '每人每月合计不得超过 10 亿元')
  return { items, own, company, adjusted: items.some((x) => x.adjusted) }
}
