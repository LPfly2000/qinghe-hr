import React, { useState, useEffect, useRef } from 'react'
import { Plus } from 'lucide-react'
import { Modal, RemoteStatus } from './ui'
import { api } from './client'
import { basis, fields, format, metricLabels, columns, defaultColumns, valueLabel } from './WorkforceChart'

export function Columns({ admin, selected, apply, close }) {
  const [chosen, set] = useState(selected)
  const groups = [
    ['人员', ['head', 'trial', 'new', 'exits', 'promo']],
    [
      '考勤',
      ['rate', 'scheduled', 'present', 'recorded', 'anomalies', 'late', 'early', 'missing', 'leave', 'rest'],
    ],
    ['工时', ['minutes', 'overtime100']],
    ...(admin ? [['薪酬', ['paid', 'netFen']]] : []),
  ]
  return (
    <Modal
      title="选择明细列"
      close={close}
      className="wf-dialog"
      onSubmit={() => chosen.length && apply(chosen)}
      actions={
        <button className="act primary" disabled={!chosen.length}>
          应用 {chosen.length} 列
        </button>
      }
    >
      <div className="wide wf-options">
        <p>按勾选顺序展示和导出。月份、部门范围和来源信息会随报表保留。</p>
        <div className="buttons">
          <button type="button" className="link" onClick={() => set(defaultColumns(admin))}>
            恢复默认
          </button>
          <button type="button" className="link" onClick={() => set(columns(admin))}>
            全选
          </button>
          <button type="button" className="link" onClick={() => set([])}>
            清空
          </button>
        </div>
      </div>
      {groups.map(([label, keys]) => (
        <fieldset key={label} className="wide wf-fields">
          <legend>{label}</legend>
          {keys.map((key) => {
            const pos = chosen.indexOf(key)
            return (
              <label key={key} className="check">
                <input
                  type="checkbox"
                  checked={pos !== -1}
                  onChange={(e) => set(e.target.checked ? [...chosen, key] : chosen.filter((k) => k !== key))}
                />
                {fields[key][0]}
                {pos !== -1 && <small aria-hidden="true">{pos + 1}</small>}
              </label>
            )
          })}
        </fieldset>
      ))}
    </Modal>
  )
}

function description(options, departments) {
  const unit = options.departmentId
    ? departments.find((x) => x.id === options.departmentId)?.name || '部门已变更'
    : '全公司'
  return [unit, options.span + ' 个月', metricLabels[options.metric], options.columns.length + ' 列'].join(
    ' · ',
  )
}
export function Views({ settings, departments, request, apply, saved, close }) {
  const [mode, setMode] = useState('list'),
    [target, setTarget] = useState(),
    [name, setName] = useState('')
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const input = useRef()
  const items = request.result?.items || []
  function edit(next, item) {
    setMode(next)
    setTarget(item)
    setName(item?.name || '')
    setError('')
  }
  useEffect(() => {
    input.current?.focus()
  }, [mode])
  async function submit() {
    setBusy(true)
    setError('')
    try {
      const remove = mode === 'delete'
      const body = target ? { id: target.id, version: target.version } : {}
      if (!remove) Object.assign(body, { name: name.trim(), options: settings })
      const result = await api('workforce/views' + (remove ? '/delete' : ''), body)
      saved(remove ? '已删除视图' : mode === 'update' ? '已按当前设置更新视图' : '已保存视图', result)
    } catch (e) {
      setError(e.message)
      if ([404, 409].includes(e.status)) request.retry()
    } finally {
      setBusy(false)
    }
  }
  const title = { list: '我的报表视图', create: '保存新视图', update: '更新视图', delete: '删除视图' }[mode]
  const operation = { create: '保存', update: '确认更新', delete: '确认删除' }[mode]
  return (
    <Modal
      title={title}
      close={mode === 'list' ? close : () => edit('list')}
      className="wf-dialog"
      busy={busy}
      error={error}
      onSubmit={mode === 'list' ? undefined : submit}
      actions={
        mode === 'list' ? null : (
          <button
            className={'act ' + (mode === 'delete' ? 'wf-danger' : 'primary')}
            disabled={busy || (mode !== 'delete' && !name.trim())}
          >
            {busy ? '正在提交…' : operation}
          </button>
        )
      }
    >
      {mode === 'list' ? (
        <div className="wide wf-view-list">
          <div className="wf-options">
            <p>保存部门、时间跨度、趋势指标和列顺序。每次套用时，沿用页面上的结束月，并重新核验查看权限。</p>
            <div className="wf-current">
              <strong>当前设置</strong>
              <span>{description(settings, departments)}</span>
            </div>
            <button
              className="act primary"
              type="button"
              onClick={() => edit('create')}
              disabled={items.length >= 20}
            >
              <Plus />
              保存为新视图
            </button>
          </div>
          <RemoteStatus request={request}>
            <h3>
              已保存 <small>{items.length} / 20</small>
            </h3>
            {!items.length && <p>暂无个人视图。保存常用的报表设置，下次可直接套用。</p>}
            {items.map((item) => (
              <article key={item.id}>
                <div>
                  <strong>{item.name}</strong>
                  <p>{description(item.options, departments)}</p>
                </div>
                <div className="buttons">
                  <button type="button" className="act" onClick={() => apply(item)}>
                    套用
                  </button>
                  <button type="button" className="link" onClick={() => edit('update', item)}>
                    更新
                  </button>
                  <button type="button" className="link wf-delete" onClick={() => edit('delete', item)}>
                    删除
                  </button>
                </div>
              </article>
            ))}
          </RemoteStatus>
        </div>
      ) : mode === 'delete' ? (
        <p className="wide">确定删除个人视图“{target.name}”吗？报表数据会保留。</p>
      ) : (
        <>
          <label className="wide">
            视图名称
            <input
              ref={input}
              value={name}
              maxLength={48}
              required
              placeholder="例如 生产部月会"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <div className="wide wf-options">
            <p>
              {mode === 'update'
                ? '当前设置将覆盖“' + target.name + '”的配置。'
                : '仅保存配置。结束月和报表数据不会写入视图。'}
            </p>
            <div className="wf-current">
              <strong>范围</strong>
              <span>{description(settings, departments)}</span>
            </div>
            <div className="wf-current">
              <strong>明细</strong>
              <span>{settings.columns.map((k) => fields[k][0]).join('、')}</span>
            </div>
          </div>
        </>
      )}
    </Modal>
  )
}

export function Method({
  admin,
  row,
  unitName,
  close,
  openMonth,
  breakdown,
  departments,
  metric,
  selectUnit,
}) {
  const { raw } = row
  const source = basis(row, admin)
  const label = row.name || unitName
  const absent = '该月没有对应范围的记录，明细用“—”标注，不用零补齐。'
  const measures = [
    [
      '期末在职',
      raw ? format(raw, 'head') + ' 人，含试用 ' + format(raw, 'trial') + ' 人' : '—',
      '入职日不晚于人数截止日，离职日须晚于该日。当前月统计到今天。区间卡片取最后一个月的人数。',
    ],
    [
      '入职与离职',
      raw ? '入职 ' + format(raw, 'new') + ' 人，离职 ' + format(raw, 'exits') + ' 人' : '—',
      '按档案登记的入职月、离职月计数。当前月可能含尚未到岗的预登记人员。跨部门调动也会改变部门人数。',
    ],
    [
      '到岗率',
      raw?.scheduled
        ? format(raw, 'present') + ' ÷ ' + format(raw, 'scheduled') + ' × 100% = ' + format(raw, 'rate')
        : '没有应到记录',
      '休息、整班请假及未来日期不计应到。半班请假计 0.5 日假，剩余半班仍算 1 个应到人日。区间按签到总人日除以应到总人日计算。',
    ],
    [
      '考勤异常',
      raw?.recorded
        ? '记录 ' +
          format(raw, 'recorded') +
          ' 人日，异常 ' +
          format(raw, 'anomalies') +
          ' 人日，迟到 ' +
          format(raw, 'late') +
          '、早退 ' +
          format(raw, 'early') +
          '、缺卡 ' +
          format(raw, 'missing')
        : '没有考勤记录',
      '同一天同一员工出现多种异常只算一个异常人日，各类异常可重复。',
    ],
    [
      '工时',
      raw?.recorded
        ? raw.minutes.toLocaleString('zh-CN') + ' 分钟 ÷ 60 = ' + format(raw, 'minutes') + ' 小时'
        : '没有考勤记录',
      '以系统核算的分钟数汇总，扣除班中休息后换算为小时。',
    ],
    [
      '批准加班与晋升',
      raw ? '加班 ' + format(raw, 'overtime100') + ' 小时，晋升 ' + format(raw, 'promo') + ' 次' : '—',
      '按申请开始月归集已通过记录，排除待生效、需复核和已取消的申请。加班时长与考勤工时分开统计。',
    ],
    ...(admin
      ? [
          [
            '已发布工资',
            raw?.paid ? format(raw, 'paid') + ' 张，合计 ' + format(raw, 'netFen') : '没有已发布工资单',
            '按工资单所属月，以分累计已发布金额，包含员工尚未确认的单据。草稿和作废单据不计。金额不表示银行已到账。',
          ],
        ]
      : []),
  ]
  return (
    <Modal
      title={row.month + ' 计算依据'}
      close={close}
      className="wf-dialog"
      actions={
        <button type="button" className="act primary" onClick={openMonth}>
          查看月报
        </button>
      }
    >
      <div className="wide wf-method" tabIndex={0} role="region" aria-label="本月统计口径">
        <div className="wf-options">
          <h3>
            {label} · {source}
          </h3>
          <p>
            人数截至 {row.observedTo || '未记录'}
            {row.lockedAt ? '，锁定于 ' + row.lockedAt : ''}
          </p>
          {row.name && label !== unitName && <p>当前部门名为“{unitName}”，按同一部门编号跟踪历史名称。</p>}
          {admin ? (
            <p>
              已锁月份采用结算快照。未锁的往月优先按月末任职记录归集，历史缺失或月末已离职时参考档案部门。
            </p>
          ) : (
            <p>
              未锁月份按当前部门汇总。已锁月份还要求该人员在历史快照中属于本部门。人员调动会改变可见范围。
            </p>
          )}
          {admin && row.estimated > 0 && (
            <p>有 {row.estimated} 名在职人员缺少月末任职记录，部门和试用状态按归集时档案估算。</p>
          )}
          {row.unknown && <p>部分历史部门编号无法确认，相关记录仅计入全公司汇总。</p>}
          {!raw && <p>{absent}</p>}
        </div>
        {admin && breakdown?.length > 0 && (
          <details className="wf-breakdown">
            <summary>
              按部门核对{metricLabels[metric]}（{breakdown.length} 组）
            </summary>
            {breakdown.map((unit) => {
              const current = departments.find((d) => d.id === unit.departmentId)
              return (
                <div key={unit.departmentId || 'unresolved-' + unit.name}>
                  <div>
                    <strong>{unit.name}</strong>
                    {current && current.name !== unit.name && <small>现名为 {current.name}</small>}
                    {!current && <small>无法匹配当前部门</small>}
                    <p>{valueLabel(unit, metric)}</p>
                  </div>
                  {current && (
                    <button
                      type="button"
                      className="link"
                      aria-label={'查看趋势 · ' + current.name}
                      onClick={() => selectUnit(current.id)}
                    >
                      查看趋势
                    </button>
                  )}
                </div>
              )
            })}
          </details>
        )}
        <dl>
          {measures.map(([title, value, description]) => (
            <div key={title}>
              <dt>
                {title} <strong>{value}</strong>
              </dt>
              <dd>{description}</dd>
            </div>
          ))}
        </dl>
      </div>
    </Modal>
  )
}
