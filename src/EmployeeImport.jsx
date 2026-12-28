import React, { useState, useEffect, useRef } from 'react'
import { useNativeDialog } from './ui'
import Papa from 'papaparse'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Download,
  FileSpreadsheet,
  Upload,
  X,
  ClipboardCheck,
  RefreshCw,
} from 'lucide-react'
import { download } from './shared'
import './employee-import.css'

const fields = {
  code: [
    '工号',
    '员工编号',
    '员工工号',
    '职工编号',
    '人员编号',
    '职工号',
    '员工号',
    'code',
    'employeeid',
    'employeecode',
    'empno',
    'staffno',
  ],
  name: ['姓名', '员工姓名', '名字', '人员姓名', '职工姓名', 'name', 'employeename'],
  department: [
    '部门',
    '所属部门',
    '部门名称',
    '组织部门',
    '组织名称',
    '部门全称',
    'department',
    'departmentname',
    'dept',
  ],
  position: ['岗位', '职位', '岗位名称', '职务', '职位名称', '职称', 'position', 'job', 'jobtitle'],
  level: ['职级', '岗位级别', '级别', '岗位等级', 'level', 'grade'],
  status: ['状态', '员工状态', '人员状态', '用工状态', '在职状态', 'status'],
  hireDate: [
    '入职日期',
    '入职时间',
    '到岗日期',
    '入司日期',
    '入职日',
    '入厂日期',
    'hiredate',
    'startdate',
    'joindate',
  ],
  contractEnd: [
    '合同到期日',
    '合同到期日期',
    '合同结束日期',
    '劳动合同到期日',
    '合同截止日',
    '合同终止日期',
    'contractend',
    'contractenddate',
  ],
  probationEnd: [
    '试用到期日',
    '试用期结束日期',
    '试用期截止日',
    '试用期到期日',
    '试用结束日期',
    'probationend',
  ],
  shift: ['班次', '班次名称', '默认班次', '考勤班次', '工作班次', 'shift', 'shiftname'],
  supervisorCode: [
    '上级工号',
    '主管工号',
    '直属上级工号',
    '直接上级工号',
    '负责人编号',
    '直属主管工号',
    'managercode',
    'supervisorcode',
  ],
  phone: ['手机', '手机号码', '手机号', '联系电话', '电话', '联系方式', 'mobile', 'phone', 'phonenumber'],
  salary: ['基本工资', '工资基数', '底薪', '基本薪资', '基本工资元', '月基本工资', 'salary', 'basesalary'],
  username: ['登录账号', '登陆账号', '登录名', '用户名', '账号', '帐号', '账户', 'username', 'login'],
}
const editable = ['contractEnd', 'probationEnd', 'phone', 'supervisorCode']
const title = (k) => fields[k][0]
const normalize = (h) =>
  h
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_\-()*＊（）]/g, '')
const privateColumn = (h) =>
  /密码|口令|身份证|银行卡|卡号|社保号|家庭住址|民族|户籍|宗教|病史|password|passwd|idcard|bankcard|secret/i.test(
    normalize(h),
  )
const controls = ['code', 'name', 'username']
function decode(bytes, encoding) {
  if (
    (bytes[0] === 80 && bytes[1] === 75 && bytes[2] === 3) ||
    (bytes[0] === 208 && bytes[1] === 207) ||
    bytes.includes(0)
  )
    throw Error('请先将工作簿另存为 UTF-8 或 GB18030 编码的 CSV 文件')
  for (const charset of encoding ? [encoding] : ['utf-8', 'gb18030']) {
    try {
      return {
        charset,
        text: new TextDecoder(charset, { fatal: true })
          .decode(bytes)
          .replace(/^\uFEFF/, '')
          .replace(/\r\n?/g, '\n'),
      }
    } catch {
      /* Retry only when automatic detection is selected. */
    }
  }
  throw Error('无法按所选编码读取，请切换编码或另存为 UTF-8 CSV')
}
function parse(bytes, encoding, separator) {
  const { charset, text } = decode(bytes, encoding)
  if (!text.trim()) throw Error('文件为空，请填写员工数据')
  const parsed = Papa.parse(text, {
    delimiter: separator,
    delimitersToGuess: [',', ';', '\t'],
    skipEmptyLines: false,
  })
  const error = parsed.errors.find((x) => x.code !== 'UndetectableDelimiter')
  if (error) throw Error('CSV 引号或分隔符错误，请检查第 ' + ((error.row ?? 0) + 1) + ' 条记录')
  let line = 1,
    header = null
  const records = []
  for (const cells of parsed.data) {
    const start = line
    line += 1 + cells.reduce((n, s) => n + s.split('\n').length - 1, 0)
    if (cells.every((x) => !x.trim())) continue
    if (!header) header = cells.map((c) => c.trim())
    else records.push({ line: start, cells })
  }
  if (!header || header.length < 2 || header.length > 100 || header.some((c) => c.length > 100))
    throw Error('表头须有 2 至 100 列，每个列名最多 100 字。请检查文件编码或分隔符。')
  if (records.length < 1 || records.length > 500)
    throw Error('每次请导入 1 至 500 行员工数据，不含表头和空行')
  const options = header.map((h, i) => ({ i: String(i), name: h || '无标题', blocked: privateColumn(h) }))
  const mapping = {},
    ambiguous = []
  for (const [k, aliases] of Object.entries(fields)) {
    const matches = options.filter((c) => !c.blocked && aliases.includes(normalize(c.name)))
    if (matches.length === 1) mapping[k] = matches[0].i
    if (matches.length > 1) ambiguous.push(k)
  }
  return { header, records, charset, options, mapping, ambiguous, delimiter: parsed.meta.delimiter }
}
function issueFile(data) {
  const rows = data.rows.filter((r) => r.errors.length || r.warnings.length)
  download('员工导入问题清单', [
    ['源文件行号', '工号', '错误', '需核对'],
    ...rows.map((r) => [r.line, r.code, r.errors.join('；'), r.warnings.join('；')]),
  ])
}
function Preview({ data, body, edit }) {
  const [filter, show] = useState(data.invalid ? '错误' : '全部')
  const [offset, page] = useState(0),
    [query, Q] = useState('')
  const records = data.rows.filter(
    (r) =>
      (filter === '全部' ||
        (filter === '错误' && r.errors.length) ||
        (filter === '提醒' && r.warnings.length) ||
        (filter === '待写入' && r.write && !r.errors.length)) &&
      [r.code, r.name, String(r.line)].some((v) => v.toLowerCase().includes(query.trim().toLowerCase())),
  )
  const pages = Math.max(1, Math.ceil(records.length / 15))
  const inputs = new Map(body.rows.map((r) => [r.line, r]))
  return (
    <>
      <div className="ei-stats">
        {Object.entries({
          全部: data.rows.length,
          错误: data.invalid,
          提醒: data.warning,
          待写入: data.count,
        }).map(([name, count]) => (
          <button
            type="button"
            key={name}
            aria-pressed={filter === name}
            onClick={() => {
              show(name)
              page(0)
            }}
          >
            {name}
            <strong>{count}</strong>
          </button>
        ))}
      </div>
      {data.departments.length > 0 && (
        <p className="ei-info">
          将新建 {data.departments.length} 个部门 · {data.departments.join('、')}
        </p>
      )}
      <div className="ei-actions">
        <input
          type="search"
          aria-label="筛选预检结果"
          placeholder="行号、姓名或工号"
          value={query}
          onChange={(e) => {
            Q(e.target.value)
            page(0)
          }}
        />
        <button
          type="button"
          className="act"
          disabled={!data.invalid && !data.warning}
          onClick={() => issueFile(data)}
        >
          <Download />
          下载问题清单
        </button>
      </div>
      <p className="ei-muted">
        {data.invalid
          ? '有错误的批次不能写入。可逐行修正后重检，列数不符需修改源文件。'
          : '请核对变更与提醒。空值不会清除旧档案，未变化的员工将跳过。'}{' '}
        清单只包含行号、工号与问题描述。
      </p>
      <div className="ei-results">
        {records.slice(offset * 15, offset * 15 + 15).map((r) => {
          const entry = inputs.get(r.line)
          const blocked = entry.width !== entry.expected
          return (
            <article key={r.line} className={r.errors.length ? 'ei-invalid' : ''}>
              <div>
                <strong>
                  第 {r.line} 行 · {r.code || '无工号'} · {r.name || '无姓名'}
                </strong>
                <span>
                  {r.errors.length
                    ? '需修正'
                    : !r.write
                      ? '无变化'
                      : body.mode === 'create'
                        ? '待新增'
                        : '待更新'}
                </span>
                <button
                  type="button"
                  className="link"
                  disabled={blocked}
                  aria-label={'修正第 ' + r.line + ' 行'}
                  onClick={() => edit(entry)}
                >
                  修正
                </button>
              </div>
              {body.mode === 'create' && (
                <p>
                  {[
                    r.department,
                    entry.position,
                    entry.level,
                    r.status,
                    r.hireDate,
                    r.shift,
                    r.supervisorCode && '上级 ' + r.supervisorCode,
                    entry.contractEnd && '合同至 ' + entry.contractEnd,
                    entry.probationEnd && '试用至 ' + entry.probationEnd,
                    entry.phone && '手机尾号 ' + entry.phone.slice(-4),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              )}
              {r.changes.map((c) => (
                <p key={c.key}>
                  {c.label}　{c.before} → {c.after}
                </p>
              ))}
              {r.errors.length > 0 && <p className="ei-danger">{r.errors.join('；')}</p>}
              {r.warnings.length > 0 && <p className="ei-warn">{r.warnings.join('；')}</p>}
            </article>
          )
        })}
      </div>
      {!records.length && <p className="empty">未找到匹配的行</p>}
      <div className="ei-actions">
        <span>
          共 {records.length} 行 · 第 {offset + 1} / {pages} 页
        </span>
        <button type="button" className="link" disabled={!offset} onClick={() => page(offset - 1)}>
          上一页
        </button>
        <button
          type="button"
          className="link"
          disabled={offset >= pages - 1}
          onClick={() => page(offset + 1)}
        >
          下一页
        </button>
      </div>
    </>
  )
}
export default function EmployeeImport(props) {
  const [check, select] = useState(props.modal?.row?.mode === 'check')
  return check ? (
    <QualityDialog {...props} back={() => select(false)} />
  ) : (
    <ImportDialog {...props} inspect={() => select(true)} />
  )
}
function ImportDialog({ data: d, api, refresh, notify, close, inspect }) {
  const dialog = useRef(),
    scroll = useRef(),
    control = useRef(),
    request = useRef(0)
  const [mode, choose] = useState('create'),
    [file, store] = useState(null),
    [data, setData] = useState(null),
    [encoding, encode] = useState(''),
    [separator, split] = useState('')
  const [mapping, map] = useState({}),
    [columns, setColumns] = useState([]),
    [createDepartments, create] = useState(false),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  const [defaults, setDefaults] = useState({
    status: '正式',
    hireDate: d.today,
    department: d.departments.length === 1 ? d.departments[0].name : '',
    shift: d.shifts[0]?.name || '',
  })
  const [body, save] = useState(null),
    [preview, show] = useState(null),
    [edit, revise] = useState(null),
    [confirmed, confirm] = useState(false)
  const adding = mode === 'create'
  const keys = adding ? Object.keys(fields) : [...controls, ...columns]
  const required = adding
    ? ['code', 'name', 'position', ...(defaults.department ? [] : ['department'])]
    : ['code', 'name', ...columns]
  const step = edit ? 4 : preview ? 3 : data ? 2 : 1
  useNativeDialog(dialog)
  useEffect(() => () => { request.current++ }, [])
  useEffect(() => {
    scroll.current?.scrollTo(0, 0)
  }, [step, preview])
  const clear = () => {
    show(null)
    revise(null)
    fail('')
    confirm(false)
  }
  function reset() {
    clear()
    save(null)
    setData(null)
    store(null)
    create(false)
    setColumns([])
    map({})
    if (control.current) control.current.value = ''
  }
  function template() {
    const cols = adding ? Object.keys(fields) : ['code', 'name', ...editable, 'username']
    download(adding ? '员工导入模板' : '员工更新模板', [cols.map(title)])
  }
  function read(buffer, charset = encoding, delimiter = separator) {
    clear()
    setData(null)
    save(null)
    setColumns([])
    create(false)
    try {
      const result = parse(buffer, charset, delimiter)
      map(result.mapping)
      setData(result)
    } catch (e) {
      fail(e.message)
    }
  }
  async function load(blob) {
    reset()
    if (!blob) return
    if (!/\.(csv|txt|tsv)$/i.test(blob.name) || blob.size > 1024 * 1024) {
      fail('请选择不超过 1 MB 的 CSV、TSV 或分隔文本')
      return
    }
    const current = ++request.current
    wait(true)
    try {
      const bytes = new Uint8Array(await blob.arrayBuffer())
      if (request.current !== current) return
      store({ name: blob.name, bytes })
      read(bytes)
    } catch {
      fail('读取文件失败，请重新选择本地文件')
    } finally {
      wait(false)
    }
  }
  async function check(payload) {
    wait(true)
    fail('')
    confirm(false)
    try {
      if (new Blob([JSON.stringify(payload)]).size > 1950000)
        throw Error('映射后的数据过大，请拆分文件或减少列数')
      const result = await api('employee-import/preview', payload)
      save(payload)
      show(result)
      revise(null)
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  function previewRows() {
    if (!adding && !columns.length) {
      fail('请明确勾选需要更新的列')
      return
    }
    const missing = required.filter((k) => !mapping[k])
    if (missing.length) {
      fail('请映射以下字段：' + missing.map(title).join('、'))
      return
    }
    const indices = keys.map((k) => mapping[k]).filter(Boolean)
    if (new Set(indices).size !== indices.length) {
      fail('同一来源列只能映射一次')
      return
    }
    const rows = data.records.map(({ line, cells }) => ({
      line,
      width: cells.length,
      expected: data.header.length,
      ...Object.fromEntries(keys.map((k) => [k, mapping[k] ? cells[Number(mapping[k])] || '' : ''])),
    }))
    check({ mode, rows, ...(adding ? { defaults, createDepartments } : { columns }) })
  }
  async function submit() {
    if (!preview.token || !confirmed) return
    wait(true)
    fail('')
    try {
      const result = await api('employee-import/commit', { ...body, token: preview.token })
      close()
      notify(
        (adding ? '已新增 ' : '已更新 ') +
          result.count +
          ' 名员工' +
          (result.departments ? '，新建 ' + result.departments + ' 个部门' : '') +
          (result.skipped ? '，跳过 ' + result.skipped + ' 名无变化员工' : ''),
      )
      try {
        await refresh()
      } catch {
        notify('写入成功，请刷新页面核对最新数据')
      }
    } catch (e) {
      fail(e.message)
      confirm(false)
      show({ ...preview, token: null })
    } finally {
      wait(false)
    }
  }
  function next(e) {
    e.preventDefault()
    if (busy) return
    if (edit) {
      check({ ...body, rows: body.rows.map((r) => (r.line === edit.line ? edit : r)) })
      return
    }
    if (preview) {
      if (preview.token) submit()
      else check(body)
      return
    }
    if (data) previewRows()
  }
  const countMapped = keys.filter((k) => mapping[k]).length
  const select = (k, v) => {
    map({ ...mapping, [k]: v })
    fail('')
  }
  const back = () => {
    if (edit) {
      revise(null)
      fail('')
      return
    }
    if (preview) {
      clear()
      return
    }
    reset()
  }
  const issue = preview?.invalid > 0
  const titleText = adding ? '批量导入员工' : '批量更新员工'
  return (
    <dialog
      className="editor ei-dialog"
      aria-label={titleText}
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <form onSubmit={next}>
        <header>
          <h2>{titleText}</h2>
          <button type="button" aria-label="关闭" disabled={busy} onClick={close}>
            <X size={18} />
          </button>
        </header>
        <div className="ei-steps">
          {['选择文件', '字段映射', '预检与确认'].map((name, i) => (
            <div key={name} aria-current={Math.min(step, 3) === i + 1 ? 'step' : undefined}>
              <span>{step > i + 1 && i < 2 ? <Check size={14} /> : i + 1}</span>
              {name}
            </div>
          ))}
        </div>
        <div ref={scroll} className="ei-scroll">
          <fieldset disabled={busy}>
            {!preview && (
              <>
                {!data && (
                  <>
                    <div className="ei-mode">
                      <button
                        type="button"
                        aria-pressed={adding}
                        onClick={() => {
                          choose('create')
                          reset()
                        }}
                      >
                        仅新增员工
                      </button>
                      <button
                        type="button"
                        aria-pressed={!adding}
                        onClick={() => {
                          choose('update')
                          reset()
                        }}
                      >
                        按列更新在职员工
                      </button>
                    </div>
                    <p className="ei-info">
                      {adding
                        ? '按工号新增，已有档案不会被覆盖。工号与姓名、岗位必填，部门可选择默认值。'
                        : '工号和姓名须与已有在职员工一致。只更新明确勾选的非空列，不会新建员工。'}{' '}
                      登录账号仅检查归属，不会开通账号或更改密码。
                    </p>
                    <div className="ei-file">
                      <FileSpreadsheet size={35} />
                      <strong>选择本地 CSV 或 TSV 文件</strong>
                      <small>首行为表头，最多 500 行、1 MB。工号列请设为文本，保留前导零。</small>
                      <div className="ei-actions">
                        <button type="button" className="act" onClick={template}>
                          <Download />
                          下载模板
                        </button>
                        <button
                          type="button"
                          className="act primary"
                          onClick={() => control.current?.click()}
                        >
                          <Upload />
                          选择文件
                        </button>
                      </div>
                    </div>
                  </>
                )}
                <input
                  ref={control}
                  type="file"
                  hidden
                  aria-label="员工 CSV 文件"
                  accept=".csv,.txt,.tsv"
                  onChange={(e) => load(e.target.files[0])}
                />
                <div className="ei-read">
                  {file && (
                    <div>
                      <strong>{file.name}</strong>
                      {data && (
                        <small>
                          {data.records.length} 行 · {data.header.length} 列 · {data.charset.toUpperCase()}
                        </small>
                      )}
                    </div>
                  )}
                  <label>
                    文件编码
                    <select
                      value={encoding}
                      onChange={(e) => {
                        encode(e.target.value)
                        if (file) read(file.bytes, e.target.value)
                      }}
                    >
                      <option value="">自动识别</option>
                      <option value="utf-8">UTF-8</option>
                      <option value="gb18030">GB18030 / GBK</option>
                    </select>
                  </label>
                  <label>
                    分隔符
                    <select
                      value={separator}
                      onChange={(e) => {
                        split(e.target.value)
                        if (file) read(file.bytes, encoding, e.target.value)
                      }}
                    >
                      <option value="">自动识别</option>
                      <option value=",">逗号</option>
                      <option value={'\t'}>制表符</option>
                      <option value=";">分号</option>
                    </select>
                  </label>
                </div>
                {!data && (
                  <div className="ei-quality-link">
                    <ClipboardCheck size={20} />
                    <span>无需上传文件，可直接检查系统中已有的员工档案。</span>
                    <button type="button" className="link" onClick={inspect}>
                      检查现有档案
                    </button>
                  </div>
                )}
                {!data && (
                  <p className="ei-muted">
                    Excel 工作簿请先另存为
                    CSV。模板仅含表头。只会提交映射过的列，请勿上传密码、身份证件或银行卡信息。
                  </p>
                )}
                {data && (
                  <>
                    {adding ? (
                      <section className="ei-defaults">
                        <strong>空白字段的默认值</strong>
                        <div className="ei-columns">
                          {Object.entries({
                            department: d.departments.map((x) => x.name),
                            shift: d.shifts.map((x) => x.name),
                            status: ['正式', '试用'],
                          }).map(([k, values]) => (
                            <label key={k}>
                              默认{title(k)}
                              <select
                                value={defaults[k]}
                                onChange={(e) => setDefaults({ ...defaults, [k]: e.target.value })}
                              >
                                {k === 'department' && <option value="">必须填写部门</option>}
                                {values.map((x) => (
                                  <option key={x}>{x}</option>
                                ))}
                              </select>
                            </label>
                          ))}
                          <label>
                            默认入职日期
                            <input
                              type="date"
                              required
                              value={defaults.hireDate}
                              onChange={(e) => setDefaults({ ...defaults, hireDate: e.target.value })}
                            />
                          </label>
                        </div>
                        <label className="ei-check">
                          <input
                            type="checkbox"
                            checked={createDepartments}
                            onChange={(e) => create(e.target.checked)}
                          />
                          允许按文件中的名称新建缺失部门
                        </label>
                      </section>
                    ) : (
                      <section className="ei-defaults">
                        <strong>选择要更新的列</strong>
                        <div className="ei-actions">
                          {editable.map((k) => (
                            <label className="ei-check" key={k}>
                              <input
                                type="checkbox"
                                checked={columns.includes(k)}
                                onChange={(e) => {
                                  setColumns(
                                    e.target.checked ? [...columns, k] : columns.filter((x) => x !== k),
                                  )
                                  fail('')
                                }}
                              />
                              {title(k)}
                            </label>
                          ))}
                        </div>
                      </section>
                    )}
                    <div className="ei-heading">
                      <strong>来源列与员工档案</strong>
                      <small>
                        已映射 {countMapped} / {keys.length} 项
                      </small>
                    </div>
                    {data.ambiguous.some((k) => keys.includes(k)) && (
                      <p className="ei-warn">
                        有多个相似列，请按列号核对{' '}
                        {data.ambiguous
                          .filter((k) => keys.includes(k))
                          .map(title)
                          .join('、')}
                        。未选择的列不会导入。
                      </p>
                    )}
                    <div className="ei-map">
                      {keys.map((k) => {
                        const sample = data.records[0].cells[Number(mapping[k])] || ''
                        return (
                          <div key={k}>
                            <label>
                              {title(k)}
                              {required.includes(k) && <em> *</em>}
                              <select
                                aria-label={'映射' + title(k)}
                                value={mapping[k] || ''}
                                onChange={(e) => select(k, e.target.value)}
                              >
                                <option value="">{adding && defaults[k] ? '使用默认值' : '不导入'}</option>
                                {data.options.map((c) => (
                                  <option key={c.i} disabled={c.blocked} value={c.i}>
                                    {Number(c.i) + 1} · {c.name}
                                    {c.blocked ? '（已屏蔽）' : ''}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <small>
                              {mapping[k]
                                ? sample
                                  ? ['salary', 'phone', 'username'].includes(k)
                                    ? '样例已隐藏'
                                    : '首行 · ' + sample
                                  : '首行为空'
                                : adding && defaults[k]
                                  ? '默认 · ' + defaults[k]
                                  : '未选择'}
                            </small>
                          </div>
                        )
                      })}
                    </div>
                    <p className="ei-muted">
                      日期支持 YYYY-MM-DD、YYYY/M/D 或中文年月日。上级按工号关联，可位于同一文件的后续行。
                      {adding ? '基本工资为空时按 0 建档。' : '姓名仅用于核验。'} 账号仅校验，不会自动开户。
                    </p>
                  </>
                )}
              </>
            )}
            {preview && !edit && (
              <>
                <Preview
                  key={preview.token || preview.invalid}
                  data={preview}
                  body={body}
                  edit={(entry) => {
                    revise(entry)
                    fail('')
                    confirm(false)
                  }}
                />
                {preview.token && (
                  <label className="ei-check ei-ack">
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(e) => confirm(e.target.checked)}
                    />
                    已核对 {preview.count} 名员工
                    {preview.departments.length ? '及 ' + preview.departments.length + ' 个新增部门' : ''}
                    ，确认整批写入
                  </label>
                )}
              </>
            )}
            {edit && (
              <>
                <h3>修正第 {edit.line} 行</h3>
                <p className="ei-info">
                  只调整本次导入的数据，原文件保持不变。返回字段映射重新生成时会丢弃本次行修正。
                </p>
                <div className="ei-edit">
                  {keys.map((k) => (
                    <label key={k}>
                      {title(k)}
                      <input
                        autoComplete="off"
                        value={edit[k] || ''}
                        onChange={(e) => revise({ ...edit, [k]: e.target.value })}
                      />
                    </label>
                  ))}
                </div>
              </>
            )}
          </fieldset>
        </div>
        {error && (
          <div role="alert" className="err">
            {error}
          </div>
        )}
        <footer>
          <button type="button" className="act" disabled={busy} onClick={close}>
            取消
          </button>
          {data && (
            <button type="button" className="act" disabled={busy} onClick={back}>
              <ArrowLeft />
              {edit ? '放弃修正' : preview ? '返回映射' : '更换文件'}
            </button>
          )}
          {data && (
            <button
              type="submit"
              className="act primary"
              disabled={busy || (!edit && preview?.token && !confirmed)}
            >
              {busy
                ? '处理中…'
                : edit
                  ? '保存并重检'
                  : !preview
                    ? '开始预检'
                    : issue || !preview.token
                      ? '重新预检'
                      : adding
                        ? '确认导入'
                        : '确认更新'}
              <ArrowRight />
            </button>
          )}
        </footer>
      </form>
    </dialog>
  )
}
function QualityDialog({ modal, api, open, go, close, back }) {
  const ref = useRef(),
    scroll = useRef()
  const [data, show] = useState(null),
    [error, fail] = useState(''),
    [revision, reload] = useState(0)
  const [query, search] = useState(''),
    [group, selectGroup] = useState(modal?.row?.group || ''),
    [severity, selectSeverity] = useState(''),
    [index, page] = useState(0)
  useNativeDialog(ref)
  useEffect(() => {
    let active = true
    show(null)
    fail('')
    page(0)
    api('employee-import/quality').then(
      (result) => {
        if (active) show(result)
      },
      (e) => {
        if (active) fail(e.message)
      },
    )
    return () => {
      active = false
    }
  }, [revision])
  const summary = data?.summary
  const groups = summary?.groups || []
  const byKey = new Map(groups.map((g) => [g.key, g]))
  const filtered =
    data?.rows.filter(
      (row) =>
        (!severity || row.issues.some((k) => byKey.get(k)?.severity === severity)) &&
        (!group || row.issues.includes(group)) &&
        [row.name, row.code, row.department].some((x) =>
          x?.toLowerCase().includes(query.toLowerCase().trim()),
        ),
    ) || []
  const pages = Math.max(1, Math.ceil(filtered.length / 12))
  function exportList() {
    download('员工档案体检问题清单', [
      ['工号', '需修正', '请核对'],
      ...filtered.map((row) => [
        row.code,
        ...['error', 'warning'].map((type) =>
          row.issues
            .filter((k) => byKey.get(k)?.severity === type)
            .map((k) => byKey.get(k)?.label)
            .join('；'),
        ),
      ]),
    ])
  }
  return (
    <dialog
      className="editor ei-dialog ei-quality"
      ref={ref}
      aria-label="员工档案体检"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <form onSubmit={(e) => e.preventDefault()}>
        <header>
          <h2>员工档案体检</h2>
          <button type="button" aria-label="关闭" onClick={close}>
            <X size={18} />
          </button>
        </header>
        <div className="ei-scroll" ref={scroll}>
          {error ? (
            <p className="err" role="alert">
              {error}
            </p>
          ) : !summary ? (
            <p role="status">正在检查现有员工档案…</p>
          ) : (
            <fieldset>
              <p className="ei-muted">
                {data.today} · 本次检查 {summary.total} 份档案，在职 {summary.active}{' '}
                人。仅查看，不自动修改数据。
              </p>
              <div className="ei-stats">
                {[
                  [null, '未发现问题', summary.total - summary.affected],
                  ['error', '需修正', summary.errors],
                  ['warning', '请核对', summary.warnings],
                  ['', '全部有提示', summary.affected],
                ].map(([value, name, count]) =>
                  value === null ? (
                    <div key={name}>
                      {name}
                      <strong>{count}</strong>
                    </div>
                  ) : (
                    <button
                      type="button"
                      key={name}
                      aria-pressed={severity === value && !group}
                      onClick={() => {
                        selectSeverity(value)
                        selectGroup('')
                        page(0)
                      }}
                    >
                      {name}
                      <strong>{count}</strong>
                    </button>
                  ),
                )}
              </div>
              <p className="ei-info">
                “需修正”和“请核对”按人数统计，同一人可能同时出现。未开通账号或未填上级仅供核对，可按企业实际安排保留。
              </p>
              <div className="ei-actions">
                <input
                  type="search"
                  placeholder="姓名、工号、部门"
                  aria-label="搜索档案体检结果"
                  value={query}
                  onChange={(e) => {
                    search(e.target.value)
                    page(0)
                  }}
                />
                <select
                  value={group}
                  aria-label="体检项目"
                  onChange={(e) => {
                    selectGroup(e.target.value)
                    selectSeverity('')
                    page(0)
                  }}
                >
                  <option value="">全部检查项目</option>
                  {groups.map((g) => (
                    <option key={g.key} value={g.key}>
                      {g.label}（{g.count}）
                    </option>
                  ))}
                </select>
                <button type="button" className="act" disabled={!filtered.length} onClick={exportList}>
                  <Download />
                  导出问题清单
                </button>
              </div>
              <p className="ei-muted">
                共 {filtered.length} 份匹配档案。导出仅含工号和问题分类，不含姓名、联系方式或薪资。
              </p>
              <div className="ei-results">
                {filtered.slice(index * 12, index * 12 + 12).map((r) => {
                  const errors = r.issues.filter((k) => byKey.get(k)?.severity === 'error')
                  const warnings = r.issues.filter((k) => byKey.get(k)?.severity === 'warning')
                  return (
                    <article className={errors.length ? 'ei-invalid' : ''} key={r.id}>
                      <div>
                        <strong>
                          {r.code} · {r.name}
                        </strong>
                        <span>
                          {r.department} · {r.status}
                        </span>
                        <button
                          className="link"
                          type="button"
                          onClick={() => open('employees', { id: r.id })}
                        >
                          打开档案
                        </button>
                      </div>
                      {!!errors.length && (
                        <p className="ei-danger">{errors.map((k) => byKey.get(k).label).join(' · ')}</p>
                      )}
                      {!!warnings.length && (
                        <p className="ei-warn">{warnings.map((k) => byKey.get(k).label).join(' · ')}</p>
                      )}
                    </article>
                  )
                })}
                {!filtered.length && (
                  <p className="empty">{summary.affected ? '未找到匹配档案' : '当前检查项目未发现异常'}</p>
                )}
              </div>
              <div className="ei-actions">
                <span>
                  第 {index + 1} / {pages} 页
                </span>
                <button
                  className="link"
                  type="button"
                  disabled={!index}
                  onClick={() => {
                    page(index - 1)
                    scroll.current.scrollTop = 0
                  }}
                >
                  上一页
                </button>
                <button
                  className="link"
                  type="button"
                  disabled={index >= pages - 1}
                  onClick={() => {
                    page(index + 1)
                    scroll.current.scrollTop = 0
                  }}
                >
                  下一页
                </button>
              </div>
            </fieldset>
          )}
        </div>
        <footer>
          <button type="button" className="act" onClick={() => reload(revision + 1)}>
            <RefreshCw />
            重新检查
          </button>
          <button type="button" className="act" onClick={() => go('账号管理')}>
            账号管理
          </button>
          <button type="button" className="act primary" onClick={back}>
            导入与更新
          </button>
        </footer>
      </form>
    </dialog>
  )
}
