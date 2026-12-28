import React,{useState} from 'react'
import {Modal} from './ui'
import {AccountScope,NoAccountPeople,grantConfirmation} from './home/AccountAccess'
import {addDays,titles,roles,summary,money,person} from './shared'
import {allApps, canManage} from '../shared/catalog'
import {ProfileAttributes} from './Attributes'
import {LeaveTrace} from './LeaveGrant'
function defaults(k,d,row,def){
 const me=d.user.employeeId,t=d.today
 const init={
    employees: {
      department: d.departments[0]?.name,
      status: '试用',
      hireDate: t,
      salary: 0,
      shiftId: d.shifts[0]?.id,
    },
    account:{role:'staff'},
    record: { appVersion:def?.version||1,status: def?.stages[0], due: addDays(t, 7), employeeId: ['learning','license'].includes(def?.id)?'':me },
  }
  return { ...init[k], ...row }
}
export default function StandardEditor({data:d,modal,open,close,api,refresh,notify,go}){
  const {key:k,row}=modal,def=allApps(d).find(a=>a.id===row.app)
  const [r,set]=useState(()=>defaults(k,d,row,def)),[err,error]=useState(''),[busy,wait]=useState(false)
  const admin=d.user.role==='admin',me=d.user.employeeId
  const existing=!!row.id||(k==='account'&&!!row.username)
  const ownService=def?.access==='service'&&r.employeeId===me
  const selfRestricted=['learning','license'].includes(def?.id)
  const manage=def && canManage(def,d.user.role)&&!(ownService&&existing)&&!(selfRestricted&&me===row.employeeId&&existing)
  const locked=def?def.archived||(!manage&&existing):existing&&(!admin||k==='account')
  const updates=patch=>{set(s=>({...s,...patch}));error('')}
  const name=def?def.name:titles[k]
  const roleDescription=React.useId()
  const target=k==='account'?person(d,r.employeeId):null
  const managing=k==='account'&&existing&&r.employeeId!==me
  const dirty=managing&&(row.role!==r.role||!!r.password)
  const title=managing?'管理账号':(k==='password'?'':existing?locked?'查看':'编辑':'新增')+name
  async function submit(kind){
    if(busy)return
    let endpoint='save',body={key:k,row:r}
    if(['account','password','record'].includes(k)){endpoint=k;body=r}
    if (k === 'account' && !existing && r.role!=='staff' && !confirm(grantConfirmation(r,target,{create:true}))) return
    if (k === 'account' && existing) {
      if (kind === 'manage') {
        if (!dirty || !confirm(grantConfirmation(r,target,{previous:row.role}))) return
        endpoint = 'manageAccount'
        body = { username: r.username,version:r.version, role: r.role, password: r.password }
      } else {
        if (dirty) return
        const stopNotice = [
          '确认停用账号 ' + r.username + '？',
          [target.name,target.code,target.department,roles[row.role]].filter(Boolean).join(' · '),
          '将退出所有设备，并永久撤销该账号的所有接口密钥。重新启用后需由管理员重新签发。',
          row.role==='admin' ? '此账号签发的待激活邀请也将失效。' : '',
        ].filter(Boolean).join('\n')
        if (!confirm(r.disabled ? grantConfirmation(r,target,{previous:row.role,enable:true}) : stopNotice)) return
        endpoint = 'disable'
        body = { username: r.username,version:r.version, disabled: !r.disabled }
      }
    }
    if (
      k === 'employees' &&
      r.status === '离职' &&
      row.status !== '离职' &&
      !window.confirm('离职会停用账号并移除未来未打卡排班，确认继续？')
    )
      return
    wait(true)
    error('')
    try {
      await api(endpoint, body)
      close()
      try {
        await refresh()
        notify('已保存')
      } catch {
        notify('已提交，数据同步失败，请刷新后核对')
      }
    } catch (ex) {
      error(ex.message)
    } finally {
      wait(false)
    }
  }
  function field(key, label, type = 'text', required = false, opts = {}) {
    const value = r[key] ?? '',
      disabled = opts.disabled ?? locked
    const attrs = {
      value,
      disabled,
      required,
      'aria-describedby':opts.description,
      onChange: (ev) => {
        const v = ev.target.value,
          patch = { [key]: v }
        if(key==='employeeId'&&def?.access==='service'&&v===me){patch.status=def.stages[0];patch.reply=''}
        updates(patch)
      },
    }
    return (
      <label key={key} className={opts.full || type === 'area' ? 'wide' : ''}>
        <span>
          {label}
          {required && !disabled && <em> *</em>}
        </span>
        {Array.isArray(type) ? (
          <select {...attrs}>
            {!type.some((x) => (Array.isArray(x) ? x[0] : x) === value) && <option value="">请选择</option>}
            {type.map((x) => {
              const [id, label] = Array.isArray(x) ? x : [x, x]
              return (
                <option key={id} value={id}>
                  {label}
                </option>
              )
            })}
          </select>
        ) : type === 'area' ? (
          disabled ? (
            <div className="read">{value || '—'}</div>
          ) : (
            <textarea {...attrs} rows="3" maxLength={2000} />
          )
        ) : (
          <input
            {...attrs}
            type={type}
            min={type==='number'?opts.positiveInteger?1:0:undefined}
            step={type==='number'?opts.positiveInteger?'1':'0.01':undefined}
            autoComplete={type === 'password' ? key === 'oldPassword' ? 'current-password' : 'new-password' : 'off'}
            minLength={type==='password'&&k==='account'?8:undefined}
            maxLength={type==='password'&&k==='account'?128:undefined}
            placeholder={opts.hint}
          />
        )}
      </label>
    )
  }
  const f = field,
    departments = d.departments.map((x) => x.name),
    shifts = d.shifts.map((s) => [s.id, s.name + ' · ' + s.start + '–' + s.end])
  const persons = d.employees.filter(x=>x.id===row.employeeId||x.status!=='离职'&&!(selfRestricted&&me===x.id&&!existing)&&(k!=='account'||!d.accounts.some(a=>a.employeeId===x.id)))
  const [lookup, search] = useState('')
  if (k==='account'&&!existing&&!persons.length) {
    return <Modal title={title} close={close} closeLabel="返回账号列表"><NoAccountPeople open={open}/></Modal>
  }
  const employee = (
    <>
      {!existing && persons.length > 15 && (!def || manage) && (
        <input
          className="wide"
          aria-label="按姓名、工号或部门缩小下方选项"
          placeholder="按姓名、工号或部门缩小下方选项"
          value={lookup}
          onChange={(ev) => {
            search(ev.target.value)
            updates({ employeeId: '' })
          }}
        />
      )}
      {f(
        'employeeId',
        '员工',
        persons
          .filter((x) => (x.name + x.code + x.department).toLowerCase().includes(lookup.trim().toLowerCase()))
          .map((x) => [x.id, x.name + ' · ' + x.code + ' · ' + x.department]),
        true,
        { full: true, disabled: existing || (!!def && !manage) },
      )}
    </>
  )
  const info = (msg) => <div className="wide hint">{msg}</div>
  const periodSummary = (id) =>
    [...new Set(d.reviews.filter((x) => x.employeeId === id).map((x) => x.period))]
      .slice(0, 4)
      .map((p) => p + '　' + summary(d, id, p))
      .join(' ｜ ')
  let content
  switch (k) {
    case 'employees':
      content = (
        <>
          {row.candidateId&&info('由录用候选人转入，需保持姓名、部门和岗位一致。建档后将生成 3 项入职任务。')}
          {f('name', '姓名', 'text', true)}
          {f('code', '工号', 'text', true)}
          {f('department', '部门', departments, true)}
          {f('position', '岗位', 'text', true)}
          {f('level', '职级')}
          {f('status', '员工状态', ['正式', '试用', '离职'], true)}
          {f('hireDate', '入职日期', 'date', true)}
          {f('contractEnd', '合同到期日', 'date',false,{disabled:locked||modal.extra.managedContract})}
          {modal.extra.managedContract&&<div className="wide hint">合同到期日由台账维护。<button type="button" className="link" onClick={()=>go('业务应用','contract')}>查看合同台账</button></div>}
          {f('probationEnd','试用到期日','date')}
          {f('supervisorId','直属上级',[['','暂未指定'],...d.employees.filter(x=>x.id!==row.id&&x.status!=='离职'&&(x.hireDate<=d.today||x.hireDate<=r.hireDate||x.id===r.supervisorId)).map(x=>[x.id,x.name+' · '+x.code])])}
          {r.exitDate&&info('离职日期　'+r.exitDate)}
          {f('phone', '手机', 'tel')}
          {f('shiftId', '默认班次', shifts, true)}
          {admin && f('salary', '基本工资（元）', 'number')}
          {admin&&existing&&Number(r.salary)!==Number(row.salary)&&f('salaryReason','调薪说明','text',false,{full:true,hint:'记录本次调整依据，不改变已经生成的工资单'})}
          {r.status==='试用'&&!r.probationEnd&&info('尚未登记试用到期日，系统无法提醒具体转正时间。未核实前可留空。')}
          {admin&&!existing&&!r.candidateId&&<label className="wide check"><input type="checkbox" checked={!!r.onboard} onChange={e=>updates({onboard:e.target.checked})}/>建档时同时发起入职任务清单</label>}
          {existing&&<ProfileHistory {...{d,modal,r,open,admin,go}}/>}
          {existing && (
            <>
              {info('近期考核　' + (periodSummary(r.id) || '暂无记录'))}
              <details className="wide history">
                <summary>申请与异动记录</summary>
                {d.requests
                  .filter((x) => x.employeeId === r.id)
                  .map((x) => (
                    <button type="button" key={x.id} onClick={() => open('requests', x)}>
                      {x.startDate}　{x.type}　{x.status}
                    </button>
                  ))}
                {!d.requests.some((x) => x.employeeId === r.id) && '暂无记录'}
              </details>
              <ProfileAttributes data={d} employeeId={r.id} go={go}/>
            </>
          )}
        </>
      )
      break
    case 'departments':
      content = (
        <>
          {f('name', '部门名称', 'text', true)}
          {f('head', '负责人')}
          {existing &&
            info(
              d.employees
                .filter((x) => x.department === row.name && x.status !== '离职')
                .map((x) => x.name)
                .join('、') || '暂无在职成员',
            )}
        </>
      )
      break
    case 'account':
      content = (
        <>
          {employee}
          {f('username', '登录账号', 'text', true, { hint: '3–32 位英文、数字或 . _ -' })}
          {f('role', '权限角色', Object.entries(roles), true, { disabled: existing && me === r.employeeId,description:roleDescription })}
          <AccountScope id={roleDescription} role={r.role} previous={existing?row.role:null}
            disabled={r.disabled} department={target?.department} own={existing&&me===r.employeeId} dirty={dirty}/>
          {existing &&
            me !== r.employeeId &&
            f('password', '重置密码（留空不变）', 'password', false, {
              disabled: false,
              full: true,
              hint: '至少 8 位',
            })}
          {!existing && f('password', '初始密码', 'password', true, { hint: '至少 8 位', full: true })}
        </>
      )
      break
    case 'password':
      content = (
        <>
          {f('oldPassword', '当前密码', 'password', true, { full: true })}
          {f('password', '新密码', 'password', true, { full: true, hint: '至少 8 位', description:roleDescription })}
          <div id={roleDescription} className="wide hint">
            {admin&&<strong>你签发的所有待激活邀请都将失效，需重新邀请。<br/></strong>}
            修改后当前会话将保留，其他登录会话将退出。已有接口密钥不受此次改密影响。
          </div>
        </>
      )
      break
    case 'record':
      content = (
        <>
          {employee}
          {f('title', def.title, 'text', true, { full: true })}
          {f('due', r.app==='license'?'复审截止日':['contract','leave'].includes(r.app) ? '到期日' : '跟进日期', 'date', true)}
          {f('status', '状态', def.stages, true, { disabled: !manage||ownService })}
          {def.extra.map(([key,label,type])=>{
             const rule=def.fieldRules?.[key]
             const opts=rule?.options
             const input=opts?[['','请选择'],...opts]:['text','date'].includes(type)?type:'number'
             return f(key,label,input,rule?.required??true,{positiveInteger:type==='count'})
          })}
          {f('detail', def.detail, 'area')}
          {def.access === 'service' && (manage&&!ownService || r.reply) && f('reply', '处理回复', 'area')}
          {modal.extra.history?.length>0&&r.app!=='leave'&&<details className="wide history dir-history"><summary>最近办理记录（{modal.extra.history.length} 条）</summary>
           {modal.extra.history.map(h=><article key={h.version}>{h.actor} · {h.createdAt}<p>{h.action}　{h.changed.join('、')}</p></article>)}
          </details>}
          {r.app==='leave'&&<LeaveTrace record={r} extra={modal.extra} open={open}/>}
          {r.app === 'piece' && info('参考金额　' + money(r.units * r.price || 0) + '　·　不自动写入工资单')}
          {r.app === 'contract' && info('此台账保留多份合同，员工主档的到期日需单独维护。')}
        </>
      )
      break
  }
  const btn = (text, kind, primary = true) => (
    <button
      type="button"
      className={'act ' + (primary ? 'primary' : '')}
      disabled={busy||(kind==='toggle'?dirty:!dirty)}
      onClick={() => submit(kind)}
    >
      {text}
    </button>
  )
  const actions=managing?<>{btn(r.disabled?'启用账号':'停用账号','toggle',false)}{btn('保存账号变更','manage')}</>:null
  return <Modal title={title} className={k==='account'?'qh-account-editor':''} close={close} busy={busy} error={err} actions={actions} onSubmit={!locked?()=>submit():undefined}>{content}</Modal>
}

const fields={name:'姓名',code:'工号',department:'部门',position:'岗位',level:'职级',status:'状态',hireDate:'入职日期',probationEnd:'试用到期',contractEnd:'合同到期',exitDate:'离职日期',supervisorId:'直属上级',shiftId:'默认班次'}
function changeDetails(d,x){
 const show=(k,id)=>(!id?'未登记':k==='supervisorId'?person(d,id).name||'原上级':k==='shiftId'?d.shifts.find(r=>r.id===id)?.name||'原班次':id)
 if(!x.before)return [x.after.department,x.after.position,x.after.level,x.after.status].filter(Boolean).join(' · ')
 return Object.keys(fields).filter(k=>x.before[k]!==x.after[k]).map(k=>fields[k]+' '+show(k,x.before[k])+' → '+show(k,x.after[k])).join('，')
}
function ProfileHistory({d,modal,r,open,admin,go}){
 const {changes=[],rates=[],tasks}=modal.extra
 const canManage=admin||d.user.role==='manager'
 const self=d.user.employeeId===r.id
 return <>
 {(admin||self)&&<button type="button" className="link" onClick={()=>go('人事材料',{employeeId:r.id})}>查看人事材料</button>}
 <details className="wide history dir-history">
 <summary>协作任务 · 待办 {tasks?.summary.todo||0} 项</summary>
 {tasks?.items.map(x=><button key={x.id} type="button" onClick={()=>open('lifeTask',x)}>{x.due}　{x.title} · {x.status}</button>)}
 {canManage&&!self&&<div className="buttons">
 {r.status!=='离职'&&<button type="button" className="link" onClick={()=>open('lifePlan',{employeeId:r.id,app:'onboard'})}>发起入职清单</button>}
 {r.status==='试用'&&<button type="button" className="link" onClick={()=>open('lifePlan',{employeeId:r.id,app:'trial'})}>试用期跟踪</button>}
 <button type="button" className="link" onClick={()=>open('lifePlan',{employeeId:r.id,app:'handover'})}>建立离职交接</button>
 </div>}
 <button type="button" className="link" onClick={()=>go('业务应用',{app:'onboard',employeeId:r.id})}>查看入职任务</button>
 </details>
 <details className="wide history dir-history"><summary>任职变更（最近 {changes.length} 次）</summary>
 {changes.map(x=><article key={x.id}><b>{x.action}</b>　{x.effectiveDate} · {x.actor}<p>{changeDetails(d,x)}</p>
 {x.requestId&&<button type="button" onClick={()=>open('requests',{id:x.requestId})}>查看关联申请</button>}</article>)}
 {!changes.length&&<p>暂无异动流水，历史导入前的变更未记录。</p>}</details>
 {admin&&<details className="wide history dir-history"><summary>基本工资变更（仅管理员）</summary>
 {!rates.length&&<p>工资标准曾在启用历史记录前登记，后续变更将在此保留。</p>}
 {rates.map((x,i)=><article key={i}><b>{money(x.amount)}</b>　{x.effectiveDate} 起 · {x.actor}<p>{x.reason} · 记录于 {x.createdAt}</p></article>)}
 </details>}
 </>
}
