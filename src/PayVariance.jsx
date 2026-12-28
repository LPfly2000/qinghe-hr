import React,{useState} from 'react'
import {ArrowLeft,ArrowUpRight,Check,Download,RefreshCw,Search,Lock} from 'lucide-react'
import {useRemote} from './remote'
import {Modal,RemoteStatus} from './ui'
import {WorkspaceTable,exportRows,Tag} from './Table'
import {yuan} from '../shared/pay'
import {Compare,amount,Delta} from './PayComparison'
const apiPath='payroll/variance'
const rate=r=> r.before>0&&r.after!=null?r.delta*100/r.before:null
const percent=r=>rate(r)==null?'—':(r.delta>0?'+':'')+rate(r).toFixed(1)+'%'
const high=(r,t)=>rate(r)!=null&&Math.abs(r.delta)*100>=r.before*t
const adjusted=r=>r.after!=null&&r.before!=null&&r.changedItems>0
const signals=(r,t)=>[...(high(r,t)?['变动达 '+t+'%']:[]),...r.flags].join(' · ')
const number=n=>n==null?'':yuan(n)
function Review({row,month,close,api,open,done}){
 const [reason,note]=useState(''),[saving,wait]=useState(false),[error,fail]=useState(''),[stale,setStale]=useState(false)
 // Bind the open form to the actual person and amounts the reviewer saw.
 // Automatic workspace refreshes must never replace this evidence under a typed note.
 const request=useRemote(apiPath+'?'+new URLSearchParams({month,employeeId:row.id}))
 const data=request.result,r=data?.item
 const changed=r&&r.revision!==row.revision
 const allow=r&&!data.locked&&!stale
 async function record(outcome){
   if(!allow||!reason.trim()||saving)return
   wait(true);fail('')
   try{
    await api(apiPath+'/note',{employeeId:r.id,month,revision:r.revision,outcome,reason})
    done(r.code+' · '+outcome)
   }catch(e){
    if(e.status===409)setStale(true)
    fail(e.message)
   }finally{wait(false)}
 }
 function visit(){
  close()
  open('payroll',r.payId?{id:r.payId}:{employeeId:r.id,month})
 }
 const actions=allow?<><button type="button" className="act" disabled={saving||!reason.trim()} onClick={()=>record('待跟进')}>标为待跟进</button>
  <button type="button" className="act primary" disabled={saving||!reason.trim()||!!r.gap} onClick={()=>record('已核对')}><Check/>确认已核对</button></>:stale?
  <button type="button" className="act" onClick={()=>{setStale(false);fail('');request.retry()}}>读取最新差异</button>:null
 return <Modal title="逐项核对" className="pv-dialog" close={close} busy={saving} error={error} actions={actions}>
 <div className="wide pv-person">
  <RemoteStatus request={request}>{r&&<>
   <h3>{r.name} · {r.code}</h3>
   <p>{r.department}　{r.payStatus}　{r.status}</p>
   {changed&&<p className="close-notes" role="alert">打开后发现记录有更新，以下按最新数据展示，请重新核对。</p>}
   {!!r.flags.length&&<div className="pv-badges">{r.flags.map(x=><span key={x}>{x}</span>)}</div>}
   <Compare value={r} month={month} prior={data.prior}/>
   {(r.payId||r.eligible&&!data.locked)&&<button disabled={saving} type="button" className="link pv-slip" onClick={visit}>{r.payId?'打开工资单':'为此人新增工资单'}<ArrowUpRight size={15}/></button>}
   {data.locked?<p className="close-notes">已锁定。此处只读，历史记录按当时核对的金额保留。</p>:
    <><label className="pv-reason">核对说明<textarea rows={3} placeholder="记录差异原因、依据或需要继续核实的事项" maxLength={300} disabled={saving} value={reason} onChange={e=>note(e.target.value)}/></label>
    <p>说明仅管理员可见。待跟进会阻止该员工的工资首次发布和整月锁定。已发布的单据仍可按更正流程处理。</p></>}
   {r.history.length>0&&<details className="pv-notes"><summary>核对记录 · 最近 {r.history.length} 次</summary>
    {r.history.map((x,i)=><article key={i}><b>{x.outcome}　{x.actor}</b><p>{x.createdAt}　{amount(x.oldFen)} → {amount(x.newFen)}</p><p>{x.reason}</p></article>)}
   </details>}
  </>}</RemoteStatus>
 </div></Modal>
}
const sum=(rows,key)=>rows.reduce((n,r)=>n+(r[key]||0),0)
export default function PayVariance({current,api,open,notify,refresh,back,data:d}){
 const [month,setMonth]=useState(current),[q,search]=useState(''),[group,choose]=useState('全部'),[threshold,setThreshold]=useState(20)
 const [dept,setDept]=useState(''),[order,sort]=useState('priority'),[only,setOnly]=useState('')
 const [focus,select]=useState(null),[busy,wait]=useState(false)
 const request=useRemote(apiPath+'?month='+month,d.revision)
 const data=request.result
 const available=data?.rows||[]
 const units=[...new Set(available.map(x=>x.department))]
 function filter(r){
   return (!dept||r.department===dept)&&(!only||r.payStatus===only)&&[r.code,r.name,r.department,r.status,...r.flags].join(' ').toLowerCase().includes(q.toLowerCase().trim())
 }
 const base=available.filter(filter)
 const predicates={
  '全部':()=>true,
  '待跟进':r=>r.status==='待跟进',
  '需复核':r=>r.status==='需复核',
  '有变动':adjusted,
  '变动较大':r=>high(r,threshold),
  '同额异项':r=>r.sameTotal,
  '本月无单':r=>!r.payId&&r.eligible,
  '首次或上月无单':r=>r.before==null&&r.after!=null,
  '已核对':r=>r.status==='已核对'
 }
 const priority=r=>r.status==='待跟进'?0:r.status==='需复核'?1:r.status==='已核对'?7:high(r,threshold)||r.sameTotal?2:adjusted(r)?3:r.eligible&&!r.payId?4:r.flags.length?5:6
 const rows=base.filter(predicates[group]).sort((a,b)=>order==='code'?a.code.localeCompare(b.code):order==='amount'?Math.abs(b.delta)-Math.abs(a.delta):(priority(a)-priority(b)||Math.abs(b.delta)-Math.abs(a.delta)))
 const before=sum(rows,'before'),after=sum(rows,'after')
 const comparable=rows.filter(r=>r.after!=null&&r.before!=null)
 const comparableDelta=sum(comparable,'delta')
 const cols=[
   ['员工','name',(name,r)=><button className="person" onClick={()=>select(r)}>{name}<small>{r.code}</small></button>],
   ['工资单','payStatus',v=><Tag>{v}</Tag>],
   ['上月已发','before',amount],['本月合计','after',amount],
   ['实发变化','delta',(v,r)=>r.after==null||r.before==null?'—':<div><Delta value={v}/><small className="pv-muted">{percent(r)}</small></div>],
   ['核对提示',r=>signals(r,threshold),v=><span className="pv-flags">{v||'—'}</span>],
   ['进度','status',v=><Tag>{v}</Tag>]
 ]
 function done(text){
   select(null)
   request.retry()
   notify(text)
   refresh().catch(()=>notify('已记录，请刷新核对'))
 }
 async function download(){
   if(!data||busy||!rows.length)return
   wait(true)
   try{
    await api(apiPath+'/export',{month,token:data.token,ids:rows.map(x=>x.id)})
    exportRows(month+'-工资变动核对',rows,[['工号','code'],['姓名','name'],['当前部门','department'],['工资单','payStatus'],
     [data.prior+' 已发布（元）',r=>number(r.before)],[data.month+' 合计（元）',r=>number(r.after)],['实发变化（元）',r=>r.before==null||r.after==null?'':number(r.delta)],['变动率',percent],
     ['核对提示',r=>signals(r,threshold)],['进度','status']])
    notify('已导出 '+rows.length+' 人，请妥善保管工资数据')
   }catch(e){
     notify(e.message)
     if(e.status===409)request.retry()
   }finally{wait(false)}
 }
 return <section className="work pv-page">
 <div className="pv-header"><button className="link" disabled={busy} onClick={back}><ArrowLeft/>薪酬管理</button></div>
 <div className="workhead"><div><h1>工资变动核对</h1><p>以员工档案匹配上月已发布工资与本月有效工资单，包含本月草稿。</p></div>
 <div className="pv-actions"><input type="month" aria-label="核对月份" value={month} disabled={busy} onChange={e=>{
  if(/^20\d\d-\d\d$/.test(e.target.value)){setMonth(e.target.value);setDept('');search('');choose('全部');setOnly('')}
 }}/>
 <button disabled={busy||request.loading} className="act" onClick={request.retry}><RefreshCw/>刷新</button>
 <button disabled={busy||!rows.length} className="act" onClick={download}><Download/>导出核对表</button>
 </div></div>
 <RemoteStatus request={request}>{data&&<>
 {data.locked&&<p className="hint pv-locked"><Lock size={15}/>本月已锁定，核对记录只读。这是截至目前的两期对比，历史快照请在月结管理查看。</p>}
 <div className="paper pv-summary">
 <div><small>本月合计 · {rows.filter(r=>r.after!=null).length} 份</small><b className="pv-summary-main">{amount(after)}</b></div>
 <div><small>上月已发 · {rows.filter(r=>r.before!=null).length} 份</small><b>{amount(before)}</b></div>
 <div><small>两期可比 · {comparable.length} 人</small><b>{comparable.length?<Delta value={comparableDelta}/>:'—'}</b></div>
 <div><small>本月应核未建单</small><b>{rows.filter(r=>r.eligible&&r.after==null).length} 人</b></div>
 </div>
 <article className="paper">
 <div className="tools">
  <label className="query"><Search size={16}/><input type="search" placeholder="姓名、工号或核对提示" aria-label="搜索工资变动" value={q} onChange={e=>search(e.target.value)}/></label>
  <select aria-label="变动部门" value={dept} onChange={e=>setDept(e.target.value)}><option value="">全部部门</option>{units.map(unit=><option key={unit}>{unit}</option>)}</select>
  <select aria-label="工资单状态" value={only} onChange={e=>setOnly(e.target.value)}><option value="">全部工资单</option>{['草稿','已发布','无工资单'].map(s=><option key={s}>{s}</option>)}</select>
  <select aria-label="变动率阈值" value={threshold} onChange={e=>setThreshold(+e.target.value)}>{[5,10,20,30,50,100].map(x=><option value={x} key={x}>变动 ≥ {x}%</option>)}</select>
  <select aria-label="变动排序" value={order} onChange={e=>sort(e.target.value)}><option value="priority">优先跟进</option><option value="amount">差额绝对值从大到小</option><option value="code">员工工号</option></select>
 </div>
 <div className="pv-list-head">
  <div className="pv-filters" role="group" aria-label="变动类型">{Object.entries(predicates).map(([name,test])=><button key={name} aria-pressed={group===name} onClick={()=>choose(name)}>{name}<b>{base.filter(test).length}</b></button>)}</div>
  <p className="pv-muted">合计跟随筛选。仅比较两个月都有工资单的员工，上月实发为零时不算变动率。核对后的金额或人员信息变化会提示复核。</p>
 </div>
 <WorkspaceTable key={[month,threshold,dept,group,q,only,order].join('/')} caption="逐人工资变动" rows={rows} cols={cols} action={r=><button className="link" onClick={()=>select(r)}>{data.locked?'查看':'核对'}</button>}/>
 </article>
 </>}</RemoteStatus>
 {focus&&<Review row={focus} {...{api,open,month,done}} close={()=>select(null)}/>}
 </section>
}
