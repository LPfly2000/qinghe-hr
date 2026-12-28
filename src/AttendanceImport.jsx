import React, { useState } from 'react'
import Papa from 'papaparse'
import { download } from './shared'
const aliases = {
  code: [
    '工号',
    '员工编号',
    '员工工号',
    '人员编号',
    '考勤号码',
    '职工号',
    'employeeid',
    'code',
    'empno',
    'userid',
    'pin',
  ],
  date: ['归属日期', '归属日', '日期', '考勤日期', '出勤日期', 'date', 'workdate'],
  inTime: ['上班时间', '签到时间', '上班', '签到', '上班打卡时间', 'intime', 'clockin', 'checkin'],
  outTime: ['下班时间', '签退时间', '下班', '签退', '下班打卡时间', 'outtime', 'clockout', 'checkout'],
  shift: ['班次', '班次名称', '工作班次', 'shift'],
  stamp: [
    '打卡时间',
    '考勤时间',
    '记录时间',
    '刷卡时间',
    '签到日期时间',
    '时间戳',
    'timestamp',
    'datetime',
    'checktime',
  ],
  kind: [
    '打卡类型',
    '考勤类型',
    '方向',
    '进出方向',
    '上下班',
    '签到类型',
    '考勤状态',
    'checktype',
    'type',
    'kind',
    'direction',
  ],
}
function normalize(x) {
  return x.toLowerCase().replace(/[\s_-]/g, '')
}
function detect(header) {
  return Object.fromEntries(
    Object.entries(aliases).map(([key, options]) => [
      key,
      header.find((x) => options.includes(normalize(x))) || '',
    ]),
  )
}
export default function AttendanceImport({ Dialog, form, close, data: d, api }) {
  const [file, setFile] = useState(null),
    [mode, setMode] = useState('daily'),
    [mapping, setMapping] = useState({}),
    [preview, setPreview] = useState(null),
    [checking, check] = useState(false)
  const fields =
    mode === 'daily' ? ['code', 'date', 'inTime', 'outTime', 'shift'] : ['code', 'stamp', 'kind']
  const busy = form.busy || checking
  const clear = () => {
    setPreview(null)
    form.setError('')
  }
  const first = d.employees.find((e) => e.status !== '离职')?.code || 'QH0001'
  async function load(blob) {
    clear()
    setFile(null)
    if (!blob) return
    check(true)
    try {
      if (blob.size > 1024 * 1024) throw Error('CSV 超过 1 MB，请按日期拆分')
      const parsed = Papa.parse(await blob.text(), { skipEmptyLines: 'greedy' })
      const [labels, ...rows] = parsed.data
      const header = labels?.map((x) => x.trim())
      if (
        parsed.errors.length ||
        !header?.length ||
        header.length > 80 ||
        header.some((h) => !h || h.length > 100) ||
        new Set(header).size !== header.length ||
        rows.some((r) => r.length !== header.length)
      )
        throw Error('请核对 CSV 表头和列数，列名不可重复或留空')
      if (!rows.length || rows.length > 5000) throw Error('每次支持 1 至 5000 行考勤数据')
      const guessed = detect(header)
      setFile({ header, rows })
      setMapping(guessed)
      setMode(guessed.stamp ? 'events' : 'daily')
    } catch (err) {
      form.setError(err.message)
    } finally {
      check(false)
    }
  }
  async function run() {
    clear()
    const mapped = fields.map((k) => mapping[k]).filter(Boolean)
    if (
      !mapping.code ||
      (mode === 'events' && (!mapping.stamp || !mapping.kind)) ||
      (mode === 'daily' && (!mapping.date || (!mapping.inTime && !mapping.outTime)))
    )
      return form.setError('请映射工号、日期及打卡时间。逐条打卡还需映射打卡类型。')
    if (new Set(mapped).size !== mapped.length) return form.setError('同一列不能重复使用')
    const rows = file.rows.map((r) =>
      Object.fromEntries(
        fields.filter((k) => mapping[k]).map((k) => [k, r[file.header.indexOf(mapping[k])]]),
      ),
    )
    const body = { mode, rows }
    if (new Blob([JSON.stringify(body)]).size > 1900000) return form.setError('导入数据过大，请按日期拆分')
    check(true)
    try {
      const result = await api('attendance/import/preview', body)
      setPreview({ body, ...result })
    } catch (err) {
      form.setError(err.message)
    } finally {
      check(false)
    }
  }
  const submit = () =>
    form.send('attendance/import', { ...preview.body, previewToken: preview.previewToken }, (r) =>
      r.replayed ? '本批已经导入，无需重复处理' : '已导入 ' + r.count + ' 人日考勤',
    )
  const ready = preview?.count > 0 && !preview?.errorCount
  return (
    <Dialog
      {...form}
      busy={busy}
      title="导入考勤机数据"
      close={close}
      submit={submit}
      blocked={!ready}
      action="确认导入"
      extra={
        <button type="button" className="act" disabled={!file || busy} onClick={run}>
          预检文件
        </button>
      }
    >
      <div className="hint wide">
        支持 UTF-8 CSV，每批不超过 1 MB、5000
        行。先核对列名再预检。只补空卡，不覆盖已有打卡，任一行冲突则整批不写入。
      </div>
      <div className="wide at-pickbar">
        <button
          type="button"
          className="link"
          onClick={() =>
            download('按日考勤模板', [
              ['工号', '归属日期', '上班时间', '下班时间', '班次'],
              [first, d.today, '09:00', '18:00', ''],
            ])
          }
        >
          下载按日模板
        </button>
        <button
          type="button"
          className="link"
          onClick={() =>
            download('逐条打卡模板', [
              ['工号', '打卡时间', '打卡类型'],
              [first, d.today + ' 09:00:00', '上班'],
              [first, d.today + ' 18:00:00', '下班'],
            ])
          }
        >
          下载逐条模板
        </button>
      </div>
      <label className="wide">
        选择考勤 CSV
        <input
          type="file"
          aria-label="选择考勤 CSV"
          accept=".csv,text/csv"
          disabled={busy}
          onChange={(e) => load(e.target.files[0])}
        />
      </label>
      {file && (
        <>
          <label className="wide">
            数据布局 · 共 {file.rows.length} 行
            <select
              value={mode}
              aria-label="数据布局"
              disabled={busy}
              onChange={(e) => {
                clear()
                setMode(e.target.value)
              }}
            >
              <option value="daily">按日汇总 · 每人每天一行</option>
              <option value="events">逐条打卡 · 每次打卡一行</option>
            </select>
          </label>
          {fields.map((k) => (
            <label key={k}>
              {aliases[k][0]}
              <select
                value={mapping[k]}
                aria-label={'映射' + aliases[k][0]}
                disabled={busy}
                onChange={(e) => {
                  clear()
                  setMapping({ ...mapping, [k]: e.target.value })
                }}
              >
                <option value="">未映射</option>
                {file.header.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <div className="wide at-sub">
            {mode === 'events'
              ? '打卡时间需含日期和时间，类型可用上班、下班、IN、OUT。按北京时间取整到分钟，夜班凌晨记录按已有排班或默认班次归属。'
              : '日期是班次归属日。上、下班时间至少一列，支持 08:00 或次日 05:00。班次可不填，优先使用排班，其次使用默认班次。已离职员工可以此方式补录任职期内、未锁月的考勤。'}
          </div>
        </>
      )}
      {preview && (
        <div className="wide at-preview" role="status">
          <strong>
            {preview.errorCount
              ? '存在 ' + preview.errorCount + ' 处问题，需修正后重新选择文件'
              : '可写入 ' + preview.count + ' 人日'}
          </strong>
          <p>
            相同记录 {preview.unchanged} 人日 · 文件内重复 {preview.duplicates} 行
          </p>
          {preview.historic>0&&<p className="fl-warn">含离职前补录 {preview.historic} 人日。请逐行核对归属日和班次，确认后会记入历史。</p>}
          {preview.errors.map((e, i) => (
            <p key={i}>
              数据行 {e.line} · {e.message}
            </p>
          ))}
          {preview.errorCount > 50 && <p>仅显示前 50 项错误</p>}
          {preview.samples.length > 0 && (
            <details open={!preview.errorCount}>
              <summary>核对样例（最多 12 项）</summary>
              {preview.samples.map((x) => (
                <p key={x.code + x.date}>
                  {x.date} · {x.code} {x.name}{x.exitDate?'（离职前补录）':''} · {x.shift} · {x.inDay===1?'次日 ':''}{x.inTime || '—'} 至 {x.outDay===1?'次日 ':''}{x.outTime || '—'}
                </p>
              ))}
            </details>
          )}
        </div>
      )}
    </Dialog>
  )
}
