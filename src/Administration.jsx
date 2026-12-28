import React,{useState} from 'react'
import {Bell,CheckCheck,AlertTriangle,Settings2,CheckCircle2,ChevronRight,Clock,Save,Search,UsersRound,SlidersHorizontal} from 'lucide-react'
import {Conditions,RuleHistory} from './ApprovalRules'
import {WorkspaceTable} from './Table'
import {RemoteStatus,ListSearch,ListDates,ExportList} from './ui'
import {useList} from './remote'
import {defaultRoutes,routeNames,kinds,workTypes} from '../shared/workflow'
import SessionPolicy from './SessionPolicy'
import './administration.css'
import AccessReport from './AccessReport' 
export function Logs({data:d,notify,api,initialFilter}){
 const [audit,toggle]=useState(initialFilter?.mode==='访问核查')
 const list=useList(d,'logs')
 if(audit)return <AccessReport {...{d,notify,api}} back={()=>toggle(false)}/>
 const {items,pagination,params,change}=list
 const cols=[['操作时间','createdAt'],['操作人','actor'],['动作','action'],['变更摘要','detail',v=><span className="logdetail">{v}</span>]]
 return <section className="work">
  <div className="workhead"><div><h1>操作日志</h1><p>按时间、操作人和动作追溯历史记录，导出包含所有匹配页</p></div><div className="ar-actions"><button className="act" onClick={()=>toggle(true)}><Search/>访问核查</button><ExportList list={list} cols={cols} name="操作日志" notify={notify}/></div></div>
  <div className="paper">
   <div className="tools">
    <ListSearch list={list}/>
    <select aria-label="操作人" value={params.actor||''} onChange={e=>change({actor:e.target.value})}>
     <option value="">全部操作人</option>{d.logActors.map(x=><option key={x}>{x}</option>)}
    </select>
    <select aria-label="动作" value={params.action||''} onChange={e=>change({action:e.target.value})}>
     <option value="">全部动作</option>{d.actions.map(x=><option key={x}>{x}</option>)}
    </select>
    <ListDates list={list}/><button className="link" onClick={list.reset}>重置</button>
   </div>
   <RemoteStatus request={list}><WorkspaceTable rows={items} cols={cols} pagination={pagination}/></RemoteStatus>
  </div>
 </section>
}
const messageLabels={attendanceAlert:'考勤核对',attributeRequest:'档案字段',attributeReview:'档案字段',material:'人事材料',survey:'员工调研',leaveDesk:'假期余额',promotion:'晋升管理',benefit:'社保与福利',piecework:'计件记录',policy:'制度中心',schedule:'排班管理',swap:'排班管理',lifecycle:'协作任务',requests:'审批',reviews:'绩效',record:'业务应用',payroll:'工资单',payroll_void:'薪酬管理',service:'员工服务',training:'人才发展',documents:'文档'}
export function Messages({data:d,api,open,notify,refresh,go}){
 const list=useList(d,'notices')
 const {params,change,pagination,items}=list
 const [busy,wait]=useState(false)
 async function update(row,view=false){
   wait(true)
   try{
     if(!row?.seenAt)await api('read',row?{id:row.id}:{all:true})
     if(view&&row.kind!=='transferred'){
       if(row.kind==='attendanceAlert'){
         const {item}=await api('dispatch/item?id='+encodeURIComponent(row.target))
         if(item.canApply){await open('requests',{type:'补卡',employeeId:d.user.employeeId,startDate:item.date});await refresh();return}
         else {await go('考勤管理',{date:item.date,employeeId:d.user.employeeId});return}
       }
       if(['attributeRequest','attributeReview'].includes(row.kind)){await go('档案字段',{mode:row.kind==='attributeRequest'?'我的更正':'更正核对',proposalId:row.target});return}
       if(row.kind==='leaveDesk'){await go('业务应用',{app:'leave',accountId:row.target});return}
       if(row.kind==='promotion'){await go('晋升管理',{intentId:row.target});return}
       if(row.kind==='benefit'){await go('业务应用',{app:'benefit',month:row.target});return}
       if(row.kind==='material'){await go('人事材料',{id:row.target});return}
       if(row.kind==='survey'){await go('员工调研',{id:row.target});return}
       if(row.kind==='policy'){await go('制度中心',{id:row.target});return}
       if(row.kind==='schedule'){await go('排班管理',{mode:'周排班',date:row.target});return}
       if(row.kind==='swap'){await go('排班管理',{mode:'调班申请',swapId:row.target});return}
       if(row.kind==='piecework')await open('piecework',{recordId:row.target})
       else if(row.kind==='lifecycle')await open('lifeTask',{id:row.target})
       else if(['requests','record'].includes(row.kind))await open(row.kind,{id:row.target})
       else if(['reviews','payroll'].includes(row.kind)){
         const data=await api('message-item?id='+encodeURIComponent(row.id))
         await open(row.kind,data.item)
       }else{await go(messageLabels[row.kind]||'工作台',row.target);return}
     }
     await refresh()
     if(!row)notify('所有消息已标为已读')
   }catch(e){notify(e.message)}finally{wait(false)}
 }
 const cols=[
   ['消息','title',(v,r)=>r.kind==='transferred'?<span>{v}</span>:<button className={'msg-title'+(r.seenAt?'':' unread')} onClick={()=>update(r,true)}>{v}</button>],
   ['内容','body',v=><span className="msg-body">{v}</span>],
   ['来源',r=>messageLabels[r.kind]||'系统'],
   ['收到时间','createdAt',v=>v?.slice(0,16)]
 ]
 return <section className="work">
 <div className="workhead"><div><h1>消息中心</h1><p>{d.stats.unread?'你有 '+d.stats.unread+' 条未读消息':'消息已读完'} · 仅本人可见</p></div>
 <button className="act" disabled={!d.stats.unread||busy} onClick={()=>update()}><CheckCheck/>全部已读</button></div>
 <div className="paper">
 <div className="tools">
 <ListSearch list={list} placeholder="搜索消息标题或内容"/>
 <select aria-label="阅读状态" value={params.unread||''} onChange={e=>change({unread:e.target.value})}><option value="">全部消息</option><option value="1">未读消息</option></select>
 </div>
 <RemoteStatus request={list}>{items.length?<WorkspaceTable rows={items} cols={cols} pagination={pagination} action={r=><div className="rowActions">
   {!r.seenAt&&<button disabled={busy} onClick={()=>update(r)}>标为已读</button>}
   {r.kind!=='transferred'&&<button disabled={busy} onClick={()=>update(r,true)}>查看</button>}
   </div>}/>:<div className="empty msg-empty"><Bell size={26}/>{params.q?'未找到匹配的消息':params.unread?'没有未读消息':'暂时没有消息，审批进度、工资单和绩效变动会出现在这里'}</div>}
 </RemoteStatus></div>
 </section>
}
export function Settings({data:d,api,go,notify,refresh,initialFilter}){
 const [draft,set]=useState(null),[err,error]=useState(''),[busy,wait]=useState(false)
 const v=draft||d.settings
 const update=patch=>{set({...v,...patch});error('')}
 const activeIds=new Set(d.employees.filter(x=>x.status!=='离职'&&x.hireDate<=d.today).map(x=>x.id))
 const accounts=d.accounts.filter(x=>!x.disabled&&activeIds.has(x.employeeId))
 const hr=accounts.filter(a=>a.role==='admin')
 const managers=new Set(accounts.filter(a=>a.role==='manager').map(x=>x.employeeId))
 const noManager=d.departments.filter(dept=>d.employees.some(e=>e.department===dept.name&&activeIds.has(e.id))&&!d.employees.some(e=>managers.has(e.id)&&e.department===dept.name))
 const double=Object.values(v.routes).includes('double')||v.rules?.some(r=>r.route==='double')
 async function save(ev){
   ev.preventDefault()
   if(busy||!draft)return
   wait(true)
   try{
     await api('settings',v)
     set(null)
     try{await refresh();notify('已保存设置，新申请将使用最新规则')}catch{notify('设置已保存，请刷新核对')}
   }catch(e){error(e.message)}finally{wait(false)}
 }
 return <form className="work" onSubmit={save}>
 <div className="workhead"><div><h1>企业设置</h1><p>维护企业名称、审批路径和假期额度规则</p></div>
 <div className="buttons">
 <SessionPolicy {...{api,notify}} initial={initialFilter?.mode==='登录策略'}/>
 {draft&&<button type="button" className="act" onClick={()=>{set(null);error('')}}>放弃修改</button>}
 <button className="act primary" disabled={busy||!draft}><Save/>{busy?'保存中…':'保存设置'}</button>
 </div></div>
 {err&&<div className="hint fl-alert admin-error" role="alert">{err}</div>}
 <div className="admin-layout">
 <div className="admin-cards">
  <div className="paper conf-panel">
   <h2><Settings2/> 基本信息</h2>
   <label className="admin-field"><span>企业名称</span><input value={v.company} maxLength={50} required onChange={e=>update({company:e.target.value})}/></label>
   <p>工作台和页面标题使用企业名称。业务日期按北京时间（UTC+8）处理。</p>
  </div>
  <div className="paper conf-panel">
   <h2><SlidersHorizontal/> 审批路径</h2>
   <p>仅影响新申请。本人、代发人和已初审的人均不能再次审批同一申请。</p>
   {Object.keys(defaultRoutes).map(k=><label key={k} className="admin-field"><span>{k}</span>
    <select aria-label={k+'审批方式'} value={v.routes[k]} onChange={e=>update({routes:{...v.routes,[k]:e.target.value}})}>
    {Object.entries(routeNames).filter(([id])=>id!=='either'||workTypes.includes(k)).map(([id,name])=><option key={id} value={id}>{name}</option>)}
    </select></label>)}
  </div>
  <Conditions rules={v.rules} departments={d.departments} update={update}/>
  <div className="paper conf-panel">
   <h2><CheckCircle2/> 工资复核</h2>
   <label className="conf-toggle"><input type="checkbox" checked={!!v.dualPay} onChange={e=>update({dualPay:e.target.checked})}/> 启用双人核薪</label>
   <p>开启后，制单人先保存草稿，由其他管理员核对后发布。本人不能核发本人的工资。已发布单据更正也需要另一人批准。</p>
   {!v.dualPay&&<p>当前允许管理员直接发布。若有两名及以上财务或人事负责人，建议启用复核。</p>}
  </div>
  <div className="paper conf-panel">
   <h2><Clock/> 需扣减额度的假种</h2>
   <p>勾选后，必须选择有效额度账户。提交时占用可用天数，驳回、撤回或销假后归还。整班或半班分别计 1 天或 0.5 天。明确排休的日期不扣，没有排班时按员工默认班次计。</p>
   <div className="conf-kinds">{kinds.map(kind=><label key={kind}>
    <input type="checkbox" checked={v.quotaKinds.includes(kind)} onChange={e=>update({quotaKinds:e.target.checked?[...v.quotaKinds,kind]:v.quotaKinds.filter(k=>k!==kind)})}/>{kind}
   </label>)}</div>
   <button type="button" className="link" onClick={()=>go('业务应用','leave')}>管理假期余额 <ChevronRight size={14}/></button>
  </div>
 </div>
 <aside className="admin-cards">
  <div className="paper conf-panel conf-check">
  <h2><UsersRound/> 审批人检查</h2>
  <p>已启用 {hr.length} 名管理员和 {managers.size} 名部门主管。</p>
  {hr.length<2&&<div className="hint fl-alert"><AlertTriangle/>当前仅有一名管理员。该管理员发起或代发需要管理员终审的申请，将没有合格审批人。</div>}
  {double&&noManager.length>0&&<div className="hint fl-alert"><AlertTriangle/>以下部门没有已启用的主管，无法使用两级审批。<br/>{noManager.map(x=>x.name).join('、')}</div>}
  {double&&<p>主管本人申请也需回避。系统会逐单检查初审和终审是否都有可用人员。</p>}
  <button className="link" type="button" onClick={()=>go('账号管理')}>管理账号与角色 <ChevronRight size={14}/></button>
  </div>
  <div className="paper conf-panel conf-check"><h2><CheckCircle2/> 当前版本</h2>
  <p>{d.settings.version?'第 '+d.settings.version+' 版 · '+d.settings.updatedAt:'尚未更改默认配置'}</p>
  <p>已有申请沿用提交时的审批路径。可将旧版配置填入表单，核对后另存为新版本。</p>
  <RuleHistory version={d.settings.version} update={update}/>
  <button className="link" type="button" onClick={()=>go('操作日志')}>查看操作日志 <ChevronRight size={14}/></button></div>
 </aside>
 </div></form>
}
