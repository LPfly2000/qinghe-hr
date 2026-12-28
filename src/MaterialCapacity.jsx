import React, { useState } from 'react'
import { limits, size } from '../shared/materials'

const KiB = 1024
const withUnit = (n) => size(n).replace(' ', '\u00a0')
const volume = (n, prefix = '') => {
  if (n < KiB) return prefix + n + '\u00a0字节'
  const unit = n < KiB * KiB ? KiB : KiB * KiB
  const display = withUnit(n)
  return (Number.parseFloat(display) * unit === n ? '' : prefix ? '约' : '约 ') + prefix + display
}
const count = (value, max) => /^\d+$/.test(value) && +value > 0 && +value <= max
const shortage = (files, bytes) =>
  [files < 0 && '缺 ' + -files + ' 件', bytes < 0 && volume(-bytes, '缺 ')].filter(Boolean).join('，')

function Estimate({ usage, people, copies, bytes }) {
  const files = people * copies
  const total = files * bytes
  const available = Math.max(0, limits.company - usage.bytes)
  const slots = Math.max(0, limits.files - usage.files)
  const unit = copies * bytes
  const individual = shortage(limits.perPerson - copies, limits.person - unit)
  const enterprise = shortage(slots - files, available - total)
  const overFile = bytes > limits.file
  const maximum =
    overFile || individual ? 0 : Math.min(Math.floor(available / unit), Math.floor(slots / copies))
  const short = maximum < people
  // Round recommendations down so the suggested value also fits after rounding each file up to a byte.
  const maxBytes = Math.min(limits.file, Math.floor(limits.person / copies), Math.floor(available / files))
  const target = Math.floor((maxBytes * 100) / KiB) / 100
  const maxCopies = Math.min(limits.perPerson, Math.floor(slots / people))
  let suggestion = ''
  if (short) {
    if (!slots || !available) suggestion = '企业额度已用尽，请先核对现有用量。分批上传不会增加总额度。'
    else if (!maxCopies || available < people)
      suggestion = '当前余量不足每人一份。请缩小收集范围或先核对可用额度。'
    else if (copies > maxCopies)
      suggestion = '仅按件数计算，本批每人最多 ' + maxCopies + ' 份。请先减少份数，再核对大小。'
    else
      suggestion = target
        ? '如保持人数和份数，建议每份控制在 ' + target + '\u00a0KiB 以内。'
        : '建议减少份数或缩小收集范围，单靠压缩很难满足本批需求。'
  }
  return (
    <div className={'mt-forecast' + (short ? ' mt-short' : '')}>
      <strong>
        {short ? '预计超出 ' + (people - maximum) + ' 人' : '本批预计可收齐'}
        {' · 最多可收 ' + maximum + ' 人'}
      </strong>
      <p>
        企业新增 {files} 件 · {volume(total)}，
        {enterprise || '预计还剩 ' + (slots - files) + ' 件、' + volume(available - total)}
      </p>
      <p>
        每人新增 {copies} 件 · {volume(unit)}，个人上限 {limits.perPerson}&nbsp;件、{withUnit(limits.person)}
        {individual && '，每人' + individual}
        {overFile && '，超过单件上限 ' + volume(bytes - limits.file)}
      </p>
      {suggestion && <p className="mt-advice">{suggestion}</p>}
    </div>
  )
}

export default function MaterialCapacity({ open, usage, employees, today }) {
  const [people, setPeople] = useState(() => {
    const active = employees.filter((e) => e.status !== '离职' && e.hireDate <= today).length
    return String(Math.min(500, active || 1))
  })
  const [copies, setCopies] = useState('1')
  const [average, setAverage] = useState('600')
  const fields = [
    ['预计人数', people, setPeople, count(people, 500) ? '' : '请输入 1 至 500 的整数'],
    [
      '每人份数（含补交）',
      copies,
      setCopies,
      count(copies, limits.files) ? '' : '请输入 1 至 ' + limits.files + ' 的整数',
    ],
    [
      '每份平均大小（KiB）',
      average,
      setAverage,
      /^\d{1,5}(\.\d{1,2})?$/.test(average) && +average > 0 ? '' : '请输入正数，最多五位整数和两位小数',
    ],
  ]
  return (
    <section id="mt-estimate" className="mt-estimate" hidden={!open} aria-label="估算容量">
      <div className="mt-inputs">
        {fields.map(([label, value, update, error], i) => (
          <label key={label}>
            {label}
            <input
              type="text"
              inputMode={i === 2 ? 'decimal' : 'numeric'}
              value={value}
              onChange={(e) => update(e.target.value)}
              aria-label={label}
              aria-invalid={!!error}
              aria-describedby={error ? 'mt-error-' + i : undefined}
            />
            {error && <span id={'mt-error-' + i}>{error}</span>}
          </label>
        ))}
      </div>
      <div role="status" aria-atomic="true">
        {!usage ? (
          <p>请等待企业用量加载完成再估算。</p>
        ) : fields.some((f) => f[3]) ? (
          <p>请核对输入后查看结果。</p>
        ) : (
          <Estimate usage={usage} people={+people} copies={+copies} bytes={Math.ceil(+average * KiB)} />
        )}
      </div>
      <p>
        补交版本另算一份，单件不超过 {withUnit(limits.file)}
        。按全企业余量及每人初始额度估算。个人已用额度未知，实际可收人数可能更少。仅在本机计算，不预留空间。
      </p>
    </section>
  )
}
