import React,{useState}from 'react'
import {Modal} from './ui'
import {CheckCircle2}from 'lucide-react'
export default function LeaveGrant({data:d,close,api,notify,refresh}){
 const [dept,setDept]=useState(''),[q,search]=useState(''),[err,error]=useState(''),[busy,wait]=useState(false),[preview,show]=useState(null)
 const year=d.today.slice(0,4)
 const [form,set]=useState({employeeIds:[],title:year+' 年假',due:year+'-12-31',detail:'',amount:5})
 const update=patch=>{set({...form,...patch});show(null);error('')}
 const ids=new Set(form.employeeIds)
 const active=d.employees.filter(x=>x.status!=='离职'&&(!dept||x.department===dept)&&[x.name,x.code].join(' ').toLowerCase().includes(q.trim().toLowerCase()))
 function select(list,on){
   const chosen=new Set(ids)
   for(const e of list){if(on)chosen.add(e.id);else chosen.delete(e.id)}
   update({employeeIds:[...chosen]})
 }
 async function submit(){
   if(busy)return
   if(preview&&!confirm('确认向 '+preview.eligible.length+' 名员工每人发放 '+form.amount+' 天？'))return
   wait(true)
   try{
     const out=await api(preview?'leave/grant':'leave/preview',{...form,amount:Number(form.amount),token:preview?.token})
     if(!preview){show(out);return}
     close()
     try{await refresh();notify('成功发放 '+out.count+' 人，跳过 '+out.skipped+' 人')}catch{notify('已发放，请刷新后核对')}
   }catch(e){show(null);error(e.message)}finally{wait(false)}
 }
 return <Modal title="批量发放假期额度" onSubmit={submit} error={err} {...{close,busy}} actions={<button className="act primary" disabled={busy||!ids.size||!!preview&&!preview.eligible.length}>{preview?'确认发放':'预览发放名单'}</button>}>
 <div className="wide hint">名称与天数为输入示例，请按企业核定结果填写。若每人天数不同，请使用假期余额中的「按人发放」。</div>
 <label>额度名称<input required value={form.title} maxLength={80} onChange={e=>update({title:e.target.value})}/></label>
 <label>每人授予天数<input type="number" min="0.5" max="366" step="0.5" required value={form.amount} onChange={e=>update({amount:e.target.value})}/></label>
 <label>到期日（含）<input type="date" min={d.today} required value={form.due} onChange={e=>update({due:e.target.value})}/></label>
 <label>发放依据<input placeholder="如年度额度核定" value={form.detail} maxLength={500} required onChange={e=>update({detail:e.target.value})}/></label>
 {!preview?<><label>部门<select value={dept} onChange={e=>setDept(e.target.value)}><option value="">全部部门</option>{d.departments.map(x=><option key={x.id}>{x.name}</option>)}</select></label>
 <label>查找人员<input type="search" placeholder="姓名或工号" value={q} onChange={e=>search(e.target.value)}/></label>
 <div className="buttons wide">
 <button type="button" className="link" onClick={()=>select(active,true)}>选中筛选结果（{active.length}）</button>
 <span>已选 {ids.size} 人</span><button type="button" className="link" onClick={()=>update({employeeIds:[]})}>清空选择</button>
 </div>
 <div className="wide pick">{active.map(x=><label key={x.id} className="check"><input type="checkbox" checked={ids.has(x.id)} onChange={e=>select([x],e.target.checked)}/>{x.name} · {x.code}</label>)}</div>
 <div className="hint wide">只新增额度。相同员工、同名同到期日的有效额度会跳过，不会冲销原有流水。</div></>:<>
  <div className="fl-route wide"><CheckCircle2/>将发放 {preview.eligible.length} 人，合计 {preview.eligible.length*form.amount} 天。跳过 {preview.skipped.length} 人。</div>
  {preview.skipped.length>0&&<details className="wide"><summary>查看跳过原因</summary>{preview.skipped.map(x=><p key={x.id}>{x.code} · {x.name}　{x.reason}</p>)}</details>}
  <details className="wide"><summary>核对发放名单</summary>{preview.eligible.map(x=><p key={x.id}>{x.code} · {x.name}　{x.department}</p>)}</details>
  <button className="link" type="button" onClick={()=>show(null)}>重新选择人员</button>
 </>}
 </Modal>
}
export function LeaveTrace({extra,open,record}){
 const {balance,trace}=extra
 if(!balance)return <div className="hint wide">按整班或半班占用。选择本额度请假时，会先扣除待审批的天数。调整授予天数时请填写依据。</div>
 return <div className="wide">
 <p className="hint">账面剩余 {balance.available} 天{record?.status&&record.status!=='有效'?'（不可申请）':''}　已用 {balance.used} 天　待审批占用 {balance.pending} 天</p>
 {trace?.events?.length>0&&<details className="history"><summary>近期额度变动（{trace.events.length}）</summary>
 {trace.events.map(x=><div key={x.id}>{x.createdAt} · {x.actor} · {x.action} {x.before&&x.before.balance+' → '}{x.after.balance} 天<p>{x.after.detail}</p></div>)}</details>}
 {trace?.requests?.length>0&&<details className="history"><summary>关联请假（{trace.requests.length}）</summary>
 {trace.requests.map(x=><p key={x.id}><button className="link" type="button" onClick={()=>open('requests',x)}>{x.startDate} 至 {x.endDate}　{x.days} 天 {x.leavePart==='first'?'前半班':x.leavePart==='last'?'后半班':''} · {x.status}</button></p>)}</details>}
 </div>
}
