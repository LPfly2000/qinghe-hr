import React, { useState, useEffect, useRef } from 'react'
import {allApps} from '../shared/catalog'
import {Guide,ScopePresets} from './Connections'
import { Search,KeyRound, Plus, Copy, Download, RefreshCw } from 'lucide-react'
import { roles, person, addDays } from './shared'
import { WorkspaceTable, Tag } from './Table'
const scopes = {
  'departments:read': '部门',
  'employees:read': '员工基础信息',
  'attributes:read': '明确开放的档案扩展字段',
  'shifts:read': '班次',
  'attendance:read': '考勤记录',
  'requests:read': '申请与审批',
  'reviews:read': '绩效与反馈',
  'apps:read': '应用目录',
  'records:read': '业务应用记录',
  'payroll:read': '工资单',
  'attendanceDetails:read': '考勤分钟明细与导入格式',
  'workflows:read': '审批进度与版本',
  'leaveCalendar:read': '请假日期与排休试算',
  'leaveAccounts:read': '假期额度与假种政策',
  'changes:read': '已授权资源的增量变化',
  'attendance:import': '导入考勤机打卡（预检和写入）',
  'records:create': '新建自建应用记录',
  'requests:write': '发起申请',
  'requests:withdraw': '撤回本人提交的申请',
  'requests:cancelLeave': '销假并恢复原考勤',
  'events:departments': '部门变动',
  'events:employees': '员工档案变动',
  'events:attendance': '排班与考勤变动',
  'events:workflows': '审批流转',
  'events:reviews': '绩效变动',
  'events:training': '学习任务变动',
  'events:payroll': '工资发布、更正与作废',
}
const canSync = [
  'departments:read',
  'employees:read',
  'shifts:read',
  'attendance:read',
  'attendanceDetails:read',
  'requests:read',
  'workflows:read',
  'leaveAccounts:read',
]
function available(k, account, selected) {
  if (
    !account ||
    (['events:payroll', 'payroll:read', 'requests:cancelLeave', 'attendance:import'].includes(k) && account.role !== 'admin')
  )
    return false
  if (k==='records:create') return selected.filter(s=>s!=='records:create').length===2&&selected.includes('apps:read')&&selected.includes('records:read')
  if (selected.includes('records:create')) return ['apps:read','records:read'].includes(k)
  if (['requests:withdraw', 'requests:cancelLeave'].includes(k)) return selected.includes('workflows:read')
  return k !== 'changes:read' || canSync.some((s) => selected.includes(s))
}
export default function Integrations({ data: d, api, notify,initialFilter }) {
  const [owner,clearOwner]=useState(initialFilter?.username||'')
  const [associated,scope]=useState(initialFilter?.appId||'')
  const [keys, setKeys] = useState([]),
    [err, error] = useState(''),
    [mode, setMode] = useState(''),
    [token, show] = useState(''),
    [busy, wait] = useState(false)
  const [form, set] = useState({})
  const [selected,choose]=useState([])
  const [query,search]=useState(''),[filter,narrow]=useState('')
  const limitApps=form.scopes?.some(k=>['apps:read','records:read'].includes(k))
  const dialog = useRef(),running=useRef(false)
  useEffect(()=>{
    if(mode==='new')dialog.current?.querySelector('input')?.focus()
    if(mode==='show')dialog.current?.querySelector('button')?.focus()
  },[mode])
  const [copied, hintCopy] = useState('')
  async function reload() {
    try {
      const { keys } = await api('keys')
      setKeys(keys)
    } catch (ex) {
      notify(ex.message)
    }
  }
  useEffect(() => {
    reload()
  }, [])
  function create() {
    choose([])
    set({ name: '', username: '', expires: addDays(d.today, 30), scopes: [] })
    hintCopy('')
    setMode('new')
    error('')
    dialog.current.showModal()
  }
  function close() {
    if (!busy) {
      show('')
      setMode('')
      dialog.current.close()
    }
  }
  async function save(e) {
    e.preventDefault()
    if(running.current||mode!=='new'||!form.scopes.length||limitApps&&!selected.length)return
    running.current=true
    wait(true)
    error('')
    try {
      const { token } = await api('keys', {...form,...(limitApps?{appIds:selected}:{})})
      show(token)
      setMode('show')
      await reload()
    } catch (ex) {
      error(ex.message)
    } finally {
      running.current=false
      wait(false)
    }
  }
  async function revoke(r) {
    if (!confirm('撤销「' + r.name + '」的密钥？相关调用将立即失效。')) return
    try {
      await api('keys/revoke', { id: r.id })
      notify('已撤销密钥')
      await reload()
    } catch (ex) {
      notify(ex.message)
    }
  }
  async function copy(v) {
    try {
      await navigator.clipboard.writeText(v)
      if (token) hintCopy('已复制')
      else notify('已复制')
    } catch {
      if (token) hintCopy('请手动选中复制')
      else notify('请手动选中复制')
    }
  }
  const url = location.origin + '/api/v1'
  const current = d.accounts.find((a) => a.username === form.username)
  const appMap=new Map(allApps(d).map(a=>[a.id,a.name]))
  const expiring=k=>!k.revoked&&k.expires>=d.today&&k.expires<=addDays(d.today,14)
  const restricted=k=>!k.revoked&&k.expires>=d.today&&(k.disabled||k.rangeBlocked||k.effectiveScopes?.length<k.scopes.length)
  const legacy=k=>!k.revoked&&k.expires>=d.today&&!k.appIds&&k.scopes.some(s=>['records:read','apps:read'].includes(s))
  const visible=keys.filter(k=>{
    if(owner&&k.username!==owner)return false
    if(associated&&!(k.appIds?.includes(associated)||legacy(k)))return false
    if(filter==='soon'&&!expiring(k)||filter==='flag'&&!restricted(k)||filter==='legacy'&&!legacy(k)||filter==='active'&&(k.revoked||k.disabled||k.expires<d.today)||filter==='revoked'&&!k.revoked)return false
    const words=[k.name,k.username,k.prefix,...k.scopes.map(s=>scopes[s]),...(k.appIds||[]).map(x=>appMap.get(x))]
    return words.join(' ').toLowerCase().includes(query.trim().toLowerCase())
  })
  const cols = [
    ['接入应用', 'name'],
    ['密钥前缀', 'prefix'],
    ['绑定账号', 'username',(v,r)=><span>{v}<small style={{display:'block'}}>{r.rangeBlocked?'需重签':roles[r.effectiveRole]}</small></span>],
    ['授权应用',r=>r.appIds?r.appIds.map(id=>appMap.get(id)||'已不可用').join('、'):legacy(r)?'随账号可见范围':'—',v=><span className="logdetail">{v}</span>],
    [
      '权限范围',
      (r) =>
        r.scopes
          .map(
            (s) =>
              (s.startsWith('events:') ? '订阅' : '') +
              scopes[s] +
              (!r.revoked && r.effectiveScopes && !r.effectiveScopes.includes(s) ? '（受限）' : ''),
          )
          .join('、'),
      (v) => <span className="logdetail">{v}</span>,
    ],
    [
      '事件订阅',
      (r) =>
        r.topics?.length
          ? r.topics
              .map(
                (t) =>
                  scopes['events:' + t.resource] +
                  ' · ' +
                  (!t.active
                    ? '需重签'
                    : t.gap
                      ? '断点过期'
                      : t.pending !== null
                        ? '待确认 ' + t.pending
                        : '断点 ' + t.checkpoint),
              )
              .join('、')
          : '—',
      (v) => <span className="logdetail">{v}</span>,
    ],
    ['有效期至', 'expires'],
    ['最近调用', (r) => (r.lastUsed || '—') + (r.channels ? ' · ' + r.channels + ' 个同步通道' : '')],
    [
      '状态',
      (r) =>
        r.revoked
          ? '已撤销'
          : r.expires < d.today
            ? '已过期'
            : r.disabled
              ? '停用'
              : r.effectiveScopes?.length === 0
                ? '权限受限'
                : r.effectiveScopes?.length < r.scopes.length
                  ? '部分受限'
                  : '启用',
      (v) => <Tag>{v}</Tag>,
    ],
  ]
  return (
    <section className="work">
      <div className="workhead">
        <div>
          <h1>开放接口</h1>
          <p>为每个接入应用单独授权，调用范围同时受绑定账号与密钥权限限制</p>
        </div>
        <div className="buttons">
          <button className="act" onClick={reload}>
            <RefreshCw />
            刷新
          </button>
          <button className="act primary" onClick={create} disabled={d.drill} title={d.drill?"恢复演练禁止签发密钥":undefined}>
            <Plus />
            创建密钥
          </button>
        </div>
      </div>
      {d.drill&&<div className="hint fl-alert">此副本用于恢复演练，外部调用和密钥签发已关闭。</div>}
      <div className="paper gateway">
        <KeyRound />
        <div>
          <h2>服务端 API · v1.6</h2>
          <button className="back" onClick={() => copy(url)}>
            {url} <Copy size={14} />
          </button>
          <p>使用 Authorization: Bearer 传入密钥。仅限可信服务端调用，每枚密钥每分钟最多 120 次。</p>
        </div>
        <div className="buttons">
          <a className="act" href="/openapi.json" download>
            <Download />
            OpenAPI
          </a>
          <a className="act" href="/qinghe-sdk.tgz" download>
            <Download />
            JavaScript SDK
          </a>
          <a className="act" href="/qinghe.py" download>
            <Download />
            Python SDK
          </a>
          <a className="act" href="/example.py" download>
            <Download />
            Python 示例
          </a>
          <a className="act" href="/erp.py" download>
            <Download />
            ERP 建单示例
          </a>
          <a className="act" href="/events.py" download>
            <Download />
            事件消费示例
          </a>
          <a className="act" href="/integration-guide.md" download>
            <Download />
            接入指南
          </a>
        </div>
      </div>
      <Guide copy={copy} scopes={scopes} url={location.origin}/>
      {owner&&<div className="int-alert">仅显示绑定账号「{owner}」的密钥 <button className="link" onClick={()=>clearOwner('')}>取消账号筛选</button></div>}
      {associated&&<div className="int-alert">正在核查「{appMap.get(associated)||initialFilter?.appName||'指定应用'}」。下方包含明确授权此应用的密钥，以及可能随账号获得访问权的未限应用密钥。撤销会同时停止该密钥的所有调用。 <button className="link" onClick={()=>scope('')}>取消应用筛选</button></div>}
      {keys.some(legacy)&&<div className="int-alert">尚有 {keys.filter(legacy).length} 枚旧密钥未限定业务应用。请核对用途，按需重新签发并在完成切换后撤销旧密钥。</div>}
      <div className="paper int-keys">
        <div className="tools">
         <label className="query"><Search size={16}/><input type="search" aria-label="查找密钥" placeholder="应用、权限、前缀或账号" value={query} onChange={e=>search(e.target.value)}/></label>
         <select aria-label="密钥状态" value={filter} onChange={e=>narrow(e.target.value)}>
          <option value="">全部密钥</option><option value="active">未到期</option>
          <option value="soon">14 天内到期（{keys.filter(expiring).length}）</option>
          <option value="flag">权限受限（{keys.filter(restricted).length}）</option>
          <option value="legacy">未限定应用（{keys.filter(legacy).length}）</option>
          <option value="revoked">已撤销</option>
         </select>
         <small>匹配 {visible.length} / {keys.length} 枚</small>
        </div>
        <WorkspaceTable
          key={filter+'|'+query} rows={visible}
          cols={cols}
          action={(r) =>
            !r.revoked && (
              <button className="link" onClick={() => revoke(r)}>
                撤销
              </button>
            )
          }
        />
      </div>
      {d.demo && <p className="hint">演示库允许一键登录，仅供本机联调。请勿将演示服务暴露到公共网络。</p>}
      <dialog
        className="editor"
        ref={dialog}
        aria-label="应用密钥"
        onCancel={(e) => {
          e.preventDefault()
          close()
        }}
      >
        <form onSubmit={save}>
          <header>
            <h2>{mode === 'show' ? '密钥已创建' : '创建应用密钥'}</h2>
          </header>
          {mode === 'show' ? (
            <div className="fields">
              <p className="hint wide">
                完整密钥仅显示一次，关闭前请保存到密钥管理工具。遗失后请撤销再重建。
              </p>
              <code className="read wide">{token}</code>
              <button className="act wide" type="button" onClick={() => copy(token)}>
                <Copy />
                {copied || '复制密钥'}
              </button>
            </div>
          ) : (
            mode === 'new' && (
              <div className="fields">
                <label>
                  应用名称
                  <input
                    required
                    maxLength={48}
                    value={form.name}
                    onChange={(e) => set({ ...form, name: e.target.value })}
                  />
                </label>
                <label>
                  有效期至
                  <input
                    required
                    type="date"
                    min={addDays(d.today, 1)}
                    max={addDays(d.today, 365)}
                    value={form.expires}
                    onChange={(e) => set({ ...form, expires: e.target.value })}
                  />
                </label>
                <label className="wide">
                  绑定账号
                  <select
                    required
                    value={form.username}
                    onChange={(e) => {choose([]);set({ ...form, username: e.target.value, scopes: [] })}}
                  >
                    <option value="">选择数据范围</option>
                    {d.accounts
                      .filter((a) => !a.disabled&&person(d,a.employeeId).status!=='离职'&&person(d,a.employeeId).hireDate<=d.today)
                      .map((a) => (
                        <option key={a.username} value={a.username}>
                          {a.username} · {person(d, a.employeeId).name} · {roles[a.role]}
                        </option>
                      ))}
                  </select>
                </label>
                <p className="hint wide">
                  签发角色是权限上限，账号降权实时生效。主管换部门需重签。员工基础信息不含手机号与薪资。发起申请只创建待审批单。
                </p>
                <p className="hint wide">
                  同步需先勾选部门、员工、班次、考勤、申请、审批进度或假期额度。撤回和销假需先勾选审批进度。工资单及销假仅管理员可授权。
                </p>
                <ScopePresets {...{available,form,set,selected,choose}} data={d} account={current}/>
                {form.scopes.includes('attendance:import')&&<p className="hint wide">允许设备按工号补入全公司的上下班记录。请为每台接入网关单独签发密钥。仅支持预检后写入空缺，既有打卡须由人事核实更正。</p>}
                {form.scopes.includes('attributes:read') && (
                  <p className="hint wide">
                    仅返回允许外部读取的档案字段。授权后新增开放字段也会生效，请注意人员范围与字段设置。人事私有字段永不返回。
                  </p>
                )}
                {form.scopes.includes('requests:write') && !form.scopes.includes('leaveCalendar:read') && (
                  <p className="hint wide">
                    若需提交跨排休日期的请假，请加选请假日期与排休试算，核对扣假天数后提交。
                  </p>
                )}
                {form.scopes.includes('leaveAccounts:read') && (
                  <p className="hint wide">
                    {current?.role === 'admin'
                      ? '可读取全公司额度，请确认接入方授权范围。'
                      : '员工和主管仅可读取本人额度。'}{' '}
                    使用额度提交请假还需勾选发起申请。
                  </p>
                )}
                {!form.scopes.includes('records:create')&&<p className="hint wide">要新增自建应用记录，请选「ERP 建单」模板。该密钥只提供应用目录、业务记录和建单三项权限。</p>}
                {Object.entries(scopes).map(([k, v]) => (
                  <React.Fragment key={k}>
                    {k === 'events:departments' && (
                      <div className="wide">
                        <strong>订阅业务事件</strong>
                        <p className="hint">
                          内网应用主动拉取签发后的变更编号、类型、时间与版本。订阅不含明细，调部门或更换角色后需重新签发。保留最长
                          30 天，全库约 10 万条。
                        </p>
                      </div>
                    )}
                    <label className="check">
                      <input
                        type="checkbox"
                        disabled={!available(k, current, form.scopes)}
                        checked={form.scopes.includes(k)}
                        onChange={(e) => {
                          if(k==='records:create')choose([])
                          set({
                            ...form,
                            scopes: e.target.checked
                              ? [...form.scopes, k]
                              : form.scopes
                                  .filter((x) => x !== k)
                                  .filter((x, _, selected) => available(x, current, selected)),
                          })
                        }}
                      />
                      {k.startsWith('events:') ? '订阅' : k.endsWith(':read') ? '读取' : ''}
                      {v}
                    </label>
                  </React.Fragment>
                ))}
              </div>
            )
          )}
          {err && (
            <div className="err" role="alert">
              {err}
            </div>
          )}
          <footer>
            <button className="act" type="button" disabled={busy} onClick={close}>
              {token ? '完成' : '取消'}
            </button>
            {mode === 'new' && (
              <button className="act primary" disabled={!form.scopes.length || busy || limitApps&&!selected.length}>
                生成密钥
              </button>
            )}
          </footer>
        </form>
      </dialog>
    </section>
  )
}
