import AccountReview from './AccountReview'
import {useViewState} from './PageMemory'
import React,{useState} from 'react'
import {Plus,Upload,Download,Search,ListChecks,ShieldCheck,SlidersHorizontal} from 'lucide-react'
import {Tag,WorkspaceTable,exportRows}from './Table'
import {roles,addDays,shift,person} from './shared'
import ExportDirectory from './ExportDirectory'
import './directory.css'
import {AccessGuide,accessSummary} from './home/AccountAccess'

const active=(e,today)=>e.status!=='离职'&&e.hireDate<=today
const status=(e,today)=>e.hireDate>today&&e.status!=='离职'?'待入职':e.status
const titleFor=(d,id)=>{const p=person(d,id);return p.name?p.name+' · '+p.code:''}
const match=(v,q)=>v.join(' ').toLowerCase().includes(q.trim().toLowerCase())
export default function Directory(props){
 return props.page==='账号管理'?<Accounts {...props}/>:<People {...props}/>
}
function Find({d,q,setQ,dept,department,filter,setFilter,options,children,input}){
 return <div className="tools">
 <label className="query"><Search size={16}/><input ref={input} type="search" value={q} onChange={ev=>setQ(ev.target.value)} placeholder="搜索当前列表" aria-label="搜索当前列表"/></label>
 {d.user.role!=='staff'&&<select aria-label="部门筛选" value={dept} onChange={e=>department(e.target.value)}><option value="">全部部门</option>{d.departments.map(x=><option key={x.id}>{x.name}</option>)}</select>}
 <select aria-label="状态筛选" value={filter} onChange={e=>setFilter(e.target.value)}><option value="">全部状态</option>{options.map(x=><option key={x}>{x}</option>)}</select>
 {children}
 <button className="link" onClick={()=>{setFilter('');department('');setQ('')}}>重置</button>
 </div>
}
function EmptyDirectory({d,q,setQ,dept,department,filter,setFilter,input,open}){
 const filtered=!!(q.trim()||dept||filter)
 const assigned=open&&new Set(d.accounts.map(a=>a.employeeId))
 const missingAccount=open&&!filter&&!d.drill&&d.user.role==='admin'&&d.employees.some(e=>
   active(e,d.today)&&(!dept||dept===e.department)&&match([e.name,e.code,e.department],q)&&!assigned.has(e.id))
 function clear(){
   setQ('');department('');setFilter('')
   input.current?.focus()
 }
 const people=filter==='合同提醒'?'当前范围内没有已到期或 30 天内到期的合同。'
   :filter==='试用提醒'?'当前范围内没有需要核对转正日期的试用员工。'
   :filtered?'没有符合当前条件的员工，请调整筛选。':'当前范围内暂无员工档案。'
 return <div className="qh-empty-directory">
   <p>{open?'没有符合条件的账号。这里只列出已创建的账号，建档后仍需开通登录权限。':people}</p>
   {filtered&&<button type="button" className="link" onClick={clear}>清除筛选</button>}
   {missingAccount&&<button type="button" className="link" onClick={()=>open('invitations',{q:q.trim(),department:dept})}>核对邀请名单</button>}
 </div>
}
function Accounts(props){
 const {data:d,open,notify,initialFilter}=props
 const [review,toggle]=useState(initialFilter?.mode==='权限核对')
 const [exporting,setExporting]=useState(false)
 const [visited,setVisited]=useViewState('inviteShown',false)
 React.useEffect(()=>{
  if(initialFilter?.mode==='邀请员工'&&!d.drill&&!visited&&d.user.role==='admin'){
    setVisited(true)
    open('invitations',{history:initialFilter.history===true})
  }
 },[initialFilter?.mode,initialFilter?.history,d.drill,d.user.role,visited])
 const [q,setQ]=useViewState('q',initialFilter?.q||''),[dept,department]=useViewState('dept',''),[filter,setFilter]=useViewState('filter','')
 const input=React.useRef()
 const search={d,q,setQ,dept,department,filter,setFilter,input}
 const who=r=>person(d,r.employeeId)
 const state=r=>r.disabled?'停用':who(r).hireDate>d.today?'待入职':'启用'
 if(review)return <AccountReview {...props} back={()=>toggle(false)}/>
 const rows=d.accounts.filter(r=>(!dept||dept===who(r).department)&&(!filter||filter===state(r)||filter===roles[r.role])&&match([r.username,roles[r.role],who(r).code,who(r).name,who(r).department],q))
 const columns=[
 ['员工',r=>who(r).name,(name,r)=><button className="person" onClick={()=>open('employees',who(r))}>{name}<small>{who(r).code}</small></button>],
 ['登录名','username'],['部门',r=>who(r).department],['权限',r=>roles[r.role]],['状态',state,v=><Tag>{v}</Tag>],
 ['可见范围',r=>accessSummary(r.role)]]
 async function exportAccounts(){
   setExporting(true)
   try {
    await props.api('exports/accounts',{today:d.today,rows:rows.map(x=>({id:x.employeeId,version:x.version,employeeVersion:who(x).version}))})
    exportRows('账号管理',rows,[['工号',r=>who(r).code],...columns])
    notify('已导出 '+rows.length+' 个账号，请妥善保管')
   }catch(e){notify(e.message)}finally{setExporting(false)}
 }
 return <section className="work"><div className="workhead">
 <div><div className="qh-account-title"><h1>账号管理</h1><AccessGuide/></div><p>建档后需单独开通登录权限。待入职员工从入职当天起可登录。</p></div>
 <div className="buttons"><button className="act" onClick={()=>toggle(true)}><ListChecks/>权限核对</button><button className="act" disabled={!rows.length||exporting} onClick={exportAccounts}><Download/>导出</button>
 {!d.drill&&<button className="act" onClick={()=>open('invitations')}><ShieldCheck/>邀请员工</button>}
 <button className="act primary" onClick={()=>open('account')}><Plus/>新增账号</button></div></div>
 <div className="paper"><Find {...search} options={['启用','停用','待入职',...Object.values(roles)]}/>
 <WorkspaceTable caption="登录账号列表" empty={<EmptyDirectory {...search} open={open}/>} key={JSON.stringify([q,dept,filter])} cols={columns} rows={rows} action={r=><div className="rowActions"><button onClick={()=>open('account',r)}>{r.employeeId===d.user.employeeId?'查看':'管理'}</button></div>}/>
 </div></section>
}
function People({data:d,open,go,notify,initialFilter,api}){
 const [exporting,selectExport]=useState(null)
 const [q,setQ]=useViewState('q',initialFilter?.q||''),[dept,department]=useViewState('dept',initialFilter?.department||''),[filter,setFilter]=useViewState('filter',typeof initialFilter==='string'?initialFilter:initialFilter?.status||'')
 const input=React.useRef()
 const search={d,q,setQ,dept,department,filter,setFilter,input}
 const admin=d.user.role==='admin',staff=d.user.role==='staff'
 const t=d.today,next=addDays(t,30)
 function matches(r,val){
  if(!val)return true
  if(val==='在职员工')return active(r,t)
  if(val==='合同提醒')return active(r,t)&&r.contractEnd&&r.contractEnd<=next
  if(val==='试用提醒')return active(r,t)&&r.status==='试用'&&(!r.probationEnd||r.probationEnd<=next)
  return val===status(r,t)
 }
 const metrics=['在职员工','正式','试用','待入职','离职','合同提醒']
 const rows=d.employees.filter(r=>(!dept||dept===r.department)&&matches(r,filter)&&match([r.code,r.name,r.department,r.phone,r.position,r.level,status(r,t),titleFor(d,r.supervisorId)],q))
 const cols=[
 ['姓名','name',(name,r)=><button className="person" onClick={()=>open('employees',r)}><i>{name.slice(-2)}</i>{name}</button>],
 ['工号','code'],['部门','department'],['岗位','position'],['职级','level'],
 ['状态',r=>status(r,t),v=><Tag>{v}</Tag>],
 ['入职日期','hireDate'],
 ['合同到期日','contractEnd',(v,r)=><span className={matches(r,'合同提醒')?'warn':''}>{v||'—'}</span>],
 ['手机','phone',v=>v||'—']]
 return <section className="work directory"><div className="workhead"><div>
 <h1>员工档案</h1><p>{staff?'查看本人资料与任职记录':'维护人员信息，跟进转正、合同和岗位变化'}</p></div>
 <div className="buttons">
 {admin&&<><button className="act" onClick={()=>open('import',{mode:'check'})}><ListChecks/>档案检查</button><button className="act" onClick={()=>open('import')}><Upload/>导入</button></>}
 <button className="act" disabled={!rows.length} onClick={()=>selectExport(rows)}><Download/>导出</button>
 {admin&&<button className="act primary" onClick={()=>open('employees')}><Plus/>新增员工</button>}
 </div></div>
 {!staff&&<div className="metricrow dir-metrics">{metrics.map(x=><button key={x} className={filter===x?'chosen':''} onClick={()=>setFilter(x===filter?'':x)}>{x}<b>{d.employees.filter(r=>matches(r,x)).length}</b></button>)}</div>}
 <div className="paper">
 <Find {...search} options={[...metrics,'试用提醒']}/>
 <WorkspaceTable caption="员工档案列表" empty={<EmptyDirectory {...search}/>} key={JSON.stringify([q,filter,dept])} rows={rows} cols={cols} action={r=><div className="rowActions">
 <button onClick={()=>open('employees',r)}>{admin?'编辑':'查看'}</button>
 {active(r,t)&&<button onClick={()=>open('requests',{employeeId:r.id})}>申请</button>}
 </div>}/>
 </div>
 {exporting&&<ExportDirectory data={d} api={api} rows={exporting} notify={notify} close={()=>selectExport(null)}/>}
 </section>
}
