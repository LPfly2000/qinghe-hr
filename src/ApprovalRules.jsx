import React,{useState} from 'react'
import {ArrowUp, ArrowDown, Plus, Trash2, GitBranch, History} from 'lucide-react'
import {useRemote} from './remote'
import {defaultRoutes,routeNames,workTypes} from '../shared/workflow'
import {approvalUnits,ruleText,shadowedBy} from '../shared/approvalRules'
import './approvalRules.css'

export function Conditions({departments,rules=[],update}) {
 const move=(at,to)=>{
  const next=[...rules]
  next.splice(to,0,...next.splice(at,1))
  update({rules:next})
 }
 function patch(index,change) {
   update({rules:rules.map((r,i)=>index===i?{...r,...change}:r)})
 }
 function add(){
  update({rules:[...rules,{type:'请假',departmentId:'',minimum:2,route:'double'}]})
 }
 return <section className="paper conf-panel approval-rules">
   <h2><GitBranch/>条件审批</h2>
   <p>从上往下匹配，第一条符合的规则生效。其余申请沿用上方默认路径。时长按单次申请计算，请假按实际扣减天数。</p>
   {rules.map((r,i)=>{
    const order='条件 '+(i+1)
    const unit=approvalUnits[r.type]
    const upper=shadowedBy(rules,i)
    return <fieldset key={i}>
      <legend>{order}</legend>
      <div className="approval-actions">
        <button type="button" disabled={i===0} className="link" aria-label={order+'上移'} onClick={()=>move(i,i-1)}><ArrowUp size={15}/>上移</button>
        <button type="button" disabled={i===rules.length-1} className="link" aria-label={order+'下移'} onClick={()=>move(i,i+1)}><ArrowDown size={15}/>下移</button>
        <button type="button" className="link" aria-label={order+'删除'} onClick={()=>update({rules:rules.filter((_,pos)=>pos!==i)})}><Trash2 size={15}/>删除</button>
      </div>
      <div className="approval-row">
       <label>事项<select aria-label={order+'事项'} value={r.type} onChange={e=>{
        const type=e.target.value
        patch(i,{type,minimum:type==='请假'?2:type==='加班'?4:0,route:!workTypes.includes(type)&&r.route==='either'?'double':r.route})
       }}>{Object.keys(defaultRoutes).map(k=><option key={k}>{k}</option>)}</select></label>
       <label>适用部门<select aria-label={order+'部门'} value={r.departmentId} onChange={e=>patch(i,{departmentId:e.target.value})}>
        <option value="">全部部门</option>
        {departments.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}
       </select></label>
       {unit&&<label>单次满（{unit}）<input type="number" aria-label={order+'起始时长'} required min={r.departmentId?0:r.type==='请假'?0.5:0.01}
        max={r.type==='请假'?366:24} step={r.type==='请假'?0.5:0.01} value={r.minimum}
        onChange={e=>patch(i,{minimum:e.target.value===''?'':Number(e.target.value)})}/></label>}
       <label className={unit?'':'span'}>走以下路径<select aria-label={order+'路径'} value={r.route} onChange={e=>patch(i,{route:e.target.value})}>
        {Object.entries(routeNames).filter(([key])=>key!=='either'||workTypes.includes(r.type)).map(([key,name])=><option key={key} value={key}>{name}</option>)}
       </select></label>
      </div>
      {upper>=0?<p role="alert">已被条件 {upper+1} 完全覆盖，请将更具体的条件上移。</p>
       :!r.departmentId&&!r.minimum?<p role="alert">请指定部门或时长。全公司通用的审批方式请在上方设置。</p>
       :<p>{ruleText(r,departments.find(x=>x.id===r.departmentId)?.name)}</p>}
    </fieldset>
   })}
   <button className="act" type="button" disabled={rules.length>=24} onClick={add}><Plus/>添加条件</button>
 </section>
}

export function RuleHistory({version,update}) {
 const [show,toggle]=useState(false), [selected,choose]=useState('')
 const data=useRemote(show?'approval/versions':null,version)
 const versions=data.result?.items||[]
 const past=versions.find(x=>String(x.version)===selected)||versions[0]
 function reuse(){
   if(!confirm('用第 '+past.version+' 版替换当前表单中的审批路径和条件？保存后才会生效，其他设置不变。'))return
   update({rules:past.rules,routes:past.routes})
   toggle(false)
 }
 return <div className="approval-history">
   <button type="button" className="link" aria-expanded={show} onClick={()=>toggle(!show)}><History size={14}/>{show?'收起版本':'查看审批配置版本'}</button>
   {show&&<section>
    {data.loading?<p role="status">正在读取…</p>:data.error?<p role="alert">{data.error} <button className="link" type="button" onClick={data.retry}>重试</button></p>:past&&<>
     <label>近 40 个版本<select aria-label="审批配置版本" value={past.version} onChange={e=>choose(e.target.value)}>
      {versions.map(x=><option value={x.version} key={x.version}>第 {x.version} 版 · {x.changedAt}</option>)}
     </select></label>
     <p>操作账号　{past.actor}</p>
     {Object.entries(past.routes).map(([k,v])=><p key={k}>{k}　{routeNames[v]}</p>)}
     {past.rules.map((r,i)=><p key={i}>条件 {i+1}　{ruleText(r,past.labels[r.departmentId])}</p>)}
     {past.version!==version&&<button type="button" className="act" onClick={reuse}>将此版填入表单</button>}
    </>}
   </section>}
 </div>
}
