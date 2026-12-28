import React,{useState} from 'react'
import {ArrowLeft,CalendarDays,ListChecks,Plus,Settings2,UserRoundCheck,Trash2} from 'lucide-react'
import {Modal,RemoteStatus,ListSearch,ExportList} from './ui'
import {Tag,WorkspaceTable} from './Table'
import {addDays,person} from './shared'
import {useList,useRemote} from './remote'
import {journeys,isFinished} from '../shared/lifecycle'
import './lifecycle.css'
const subject=(r)=>r.name+' · '+r.code
const assignee=r=>r.owner?r.owner+' · '+r.ownerCode:'待分派'
const step=r=>isFinished(r)?r.status:r.submittedBy?'待验收':r.status

export default function Lifecycle({data:d,open,notify,back,app,initialFilter}){
 const def=journeys[app]
 const staff=d.user.role==='staff'
 const [all,setAll]=useState(!app)
 const grouping=all?'':app
 const list=useList(d,'lifecycle',{app:grouping},typeof initialFilter==='object'?{q:initialFilter.q,filter:initialFilter.filter,employeeId:initialFilter.employeeId}:undefined)
 const {change,items,pagination,summary,params}=list
 const cols=[
 ['任务','title',(title,r)=><button className="person" onClick={()=>open('lifeTask',r)}>{title}</button>],
 ['员工',subject],['所属部门','department'],
 ['截止日期','due',(v,r)=><span className={!isFinished(r)&&v<d.today?'warn':''}>{v}{!isFinished(r)&&v<d.today?' · 逾期':''}</span>],
 ['负责人',assignee],['进度',step,v=><Tag>{v}</Tag>],['来源',r=>r.origin||'单项登记']]
 if(all)cols.splice(1,0,['业务',r=>journeys[r.app].label])
 const metrics=[['全部','total'],['待办','todo'],['我负责','assigned'],['待验收','review'],['逾期','overdue'],['待分派','unassigned']]
 return <section className="work life">
 <div className="workhead">
 <div><button className="link life-back" onClick={back}><ArrowLeft size={14}/> 业务应用</button><h1>{all?'协作任务':def.label}</h1>
 <p>{all?'合并查看入职、试用和离职清单':'员工可以提交进度，接收和验收会保留办理记录。'}</p></div>
 <div className="buttons">
 {!all&&d.user.role==='admin'&&<button className="act" onClick={()=>open('lifePlan',{app,template:true})}><Settings2/>编辑模板</button>}
 <ExportList list={list} name={all?'协作任务':def.label} cols={cols} notify={notify}/>
 {!all&&!staff&&<button className="act primary" onClick={()=>open('lifePlan',{app})}><Plus/>发起清单</button>}
 </div>
 </div>
 <div className="paper life-overview">{metrics.map(([label,k])=><button key={k} aria-pressed={(params.filter||'全部')===label} onClick={()=>change({filter:label==='全部'||label===params.filter?'':label})}><span>{label}</span><b>{summary?.[k]??'—'}</b></button>)}</div>
 <div className="paper"><div className="tools">
 {params.employeeId&&<button className="act" onClick={()=>change({employeeId:''})}>仅 {person(d,params.employeeId).name} ×</button>}
 <ListSearch list={list} placeholder="搜索员工、任务或负责人"/>
 <select value={params.filter||''} aria-label="任务状态" onChange={e=>change({filter:e.target.value})}>
 <option value="">全部进度</option>{[...metrics.slice(1).map(m=>m[0]),'与我有关','已完成','已取消'].map(v=><option key={v}>{v}</option>)}
 </select>
 {app&&<button className="link" onClick={()=>{setAll(!all);change({app:all?app:'',filter:'',q:''})}}>{all?'仅看'+def.label:'全部协作任务'}</button>}
 <button className="link" onClick={()=>change({app:grouping,q:'',filter:'',employeeId:''})}>重置</button></div>
 <RemoteStatus request={list}>
 <WorkspaceTable rows={items} cols={cols} pagination={pagination} caption="协作任务明细" action={r=><div className="rowActions"><button onClick={()=>open('lifeTask',r)}>{isFinished(r)?'记录':'查看办理'}</button></div>}/>
 </RemoteStatus></div>
 <p className="life-note">{grouping==='trial'?'试用期清单只跟踪面谈和材料，员工转正另走人事审批。':grouping==='handover'?'离职申请通过后自动建立交接任务。交接办理不改变账号到期日，其他系统权限请在原系统核实。':'清单中的内容对本人、负责人及管理人员可见，请勿录入证件号码、工资或密码。'}</p>
 </section>
}

export function TaskEditor(props){
 const record=useRemote('lifecycle/item?id='+encodeURIComponent(props.modal.row.id))
 if(!record.result)return <Modal title="任务详情" close={props.close}><div className="wide"><RemoteStatus request={record}/></div></Modal>
 return <Task {...props} r={record.result}/>
}
function Task({r,data:d,notify,api,close,refresh,go}){
 const [mode,select]=useState(''),[note,setNote]=useState(''),[ownerId,assign]=useState(''),[due,date]=useState(r.due)
 const [busy,wait]=useState(false),[err,error]=useState('')
 const choices=r.actions
 const label=journeys[r.app].label
 function reset(value){select(value);setNote('');error('');assign('');date(r.due)}
 async function submit(){
  if(busy||!mode)return
  if(!['催办'].includes(mode)&&!note.trim()){error('请填写办理说明');return}
  if(['取消任务','线下核验','验收通过'].includes(mode)&&!confirm('确认'+mode+'？将记录办理人和说明，此任务将结束。'))return
  wait(true)
  try{
   await api('lifecycle/act',{id:r.id,version:r.version,action:mode,note,ownerId,due})
   close()
   try{await refresh();notify(mode==='催办'?'已给负责人发送站内提醒':'已记录「'+mode+'」')}catch{notify('已处理，请刷新核对')}
  }catch(e){error(e.message)}finally{wait(false)}
 }
 const actions=mode?<><button type="button" className="act" onClick={()=>reset('')} disabled={busy}>返回任务</button>
 <button key={'submit'+mode} className="act primary" disabled={busy}>{mode==='催办'?'发送催办':'确认'+mode}</button></>:null
 return <Modal close={close} title={label+' · '+step(r)} error={err} busy={busy} onSubmit={mode?submit:undefined} actions={actions}>
 <div className="life-task wide"><b>{r.title}</b><p>{r.detail||'未填写任务说明'}</p>
 <span><UserRoundCheck size={15}/>{subject(r)} · {r.department}{r.employment==='离职'?' · 已离职':''}</span>
 <span><CalendarDays size={15}/>{r.due} 截止 · {assignee(r)}</span>
 {r.anchor&&<small>{r.origin} · {journeys[r.app].anchor} {r.anchor}</small>}</div>
 {r.gate==='asset'&&<div className="wide hint">资产台账有 {r.assetCount} 项仍在领用，归还或核实报损后方可验收。
 {d.user.role==='admin'&&<button className="link" type="button" onClick={()=>go('业务应用',{app:'asset',employeeId:r.employeeId})}>核对领用台账</button>}</div>}
 {r.events.slice(0,1).map(ev=><div className="wide life-recent" key={ev.createdAt}><b>最近进度 · {ev.action}</b><p>{ev.note}</p><small>{ev.actor} · {ev.createdAt}</small></div>)}
 {mode?<div className="wide life-attempt">
 <h3>{mode}</h3>
 {mode==='转派'&&<label>接手人<select required value={ownerId} onChange={e=>assign(e.target.value)}><option value="">请选择接手人</option>{r.owners.filter(x=>x.id!==r.ownerId).map(x=><option key={x.id} value={x.id}>{x.name} · {x.code} · {x.department}</option>)}</select></label>}
 {mode==='调整期限'&&<label>新截止日期<input required type="date" value={due} onChange={e=>date(e.target.value)}/></label>}
 {mode==='催办'?<p>给 {assignee(r)} 发送站内提醒，同一项每天最多一次。</p>:<label>办理说明<textarea required rows={3} maxLength={800} placeholder={mode==='线下核验'?'说明线下接收人、核对依据和结果':'请写明处理进度、接收意见或原因'} value={note} onChange={e=>setNote(e.target.value)}/></label>}
 <p>本人、任务负责人及管理人员可以查阅办理说明。请勿填入敏感信息。</p>
 </div>:!!choices.length&&<div className="buttons wide life-actions">{choices.map((op,i)=><button type="button" className={'act '+(i===0?'primary':'')} onClick={()=>reset(op)} key={op}>{op}</button>)}</div>}
 {!!r.events.length&&<details className="wide life-history"><summary>办理记录（最近 {r.events.length} 条）</summary>{r.events.map((ev,i)=><div key={i}><small>{ev.createdAt}</small> <b>{ev.action}</b> · {ev.actor}<p>{ev.note}</p></div>)}</details>}
 </Modal>
}
export function PlanEditor(props){
 const tpl=useRemote('lifecycle/template?app='+props.modal.row.app)
 if(!tpl.result)return <Modal close={props.close} title="办理清单"><div className="wide"><RemoteStatus request={tpl}/></div></Modal>
 return <Plan {...props} config={tpl.result}/>
}
function Plan({modal,config,data:d,api,refresh,notify,close}){
 const {app,employeeId='',template=false}=modal.row,rule=journeys[app]
 const [tasks,setTasks]=useState(config.tasks),[id,choose]=useState(employeeId)
 const [q,setQ]=useState(''),[busy,wait]=useState(false),[err,error]=useState('')
 const options=d.employees.filter(x=>x.id!==d.user.employeeId&&(app==='handover'||x.status!=='离职')&&(app!=='trial'||x.status==='试用')&&[x.name,x.department,x.code].join(' ').toLowerCase().includes(q.trim().toLowerCase()))
 const dayFor=x=>app==='onboard'?x.hireDate||d.today:app==='trial'?x.probationEnd||'':x.exitDate||''
 const [anchor,when]=useState(dayFor(person(d,id)))
 const dueDate=offset=>!template&&anchor&&/^[-]?\d{1,3}$/.test(String(offset))?addDays(anchor,Number(offset)):''
 function patch(index,key,v){
  setTasks(arr=>arr.map((t,n)=>{
   if(n!==index)return t
   const updated=[...t];updated[key]=v;return updated
  }))
 }
 async function submit(){
  if(busy||!tasks.length)return
  const subject=person(d,id)
  if(!window.confirm(template?'确认保存新模板？仅影响之后发起的清单。':'确认为 '+subject.name+'（'+subject.code+'）建立 '+tasks.length+' 项任务？'))return
  wait(true)
  try{
   const body={app,tasks:tasks.map(item=>item.map((v,i)=>i===2?Number(v):v)),version:config.version}
   if(!template)Object.assign(body,{employeeId:id,employeeVersion:subject.version,anchor})
   const result=await api('lifecycle/'+(template?'template':'launch'),body)
   close()
   try{await refresh();notify(template?'已保存模板':'已生成 '+result.count+' 项任务')}catch{notify('已提交，请刷新核对')}
  }catch(e){error(e.message)}finally{wait(false)}
 }
 const actions=<button className="act primary" disabled={busy||!tasks.length}>{template?'保存模板':'创建 '+tasks.length+' 项任务'}</button>
 return <Modal title={rule.label+(template?' · 企业模板':' · 发起清单')} close={close} busy={busy} error={err} onSubmit={submit} actions={actions} className="life-plan">
 {!template&&<>
 <label className="wide">查找员工<input placeholder="按姓名、工号或部门缩小下方选项" value={q} type="search" onChange={e=>{setQ(e.target.value);choose('');when('')}}/></label>
 <label>员工<select value={id} onChange={e=>{choose(e.target.value);when(dayFor(person(d,e.target.value)))}} required>
 <option value="">请选择员工</option>{options.map(p=><option key={p.id} value={p.id}>{subject(p)}</option>)}
 </select></label>
 <label>{rule.anchor}<input type="date" required min={person(d,id).hireDate} value={anchor} onChange={e=>when(e.target.value)}/></label>
 {app==='trial'&&id&&!person(d,id).probationEnd&&<p className="wide hint">档案未登记试用到期日，请先核实后填写。这里只用于安排清单。</p>}
 </>}
 <div className="wide hint">{template?'模板会影响以后发起的清单，已生成的任务保持原样。'+(app==='onboard'?'招聘录用时另有固定三项清单。':''):'可为本次清单修改或增删任务。'} 以{rule.anchor}为基准，负数提前，正数顺延。部门任务优先指定在岗的本部门主管，无人时分给管理员。找不到合适负责人时会进入待分派。</div>
 {tasks.map(([name,detail,days,role,gate],i)=><div key={i} className="wide life-template">
 <div><strong>任务 {i+1}</strong><span>{dueDate(days)}</span><button aria-label={'移除任务 '+(i+1)} type="button" className="link" disabled={tasks.length<=1} onClick={()=>setTasks(tasks.filter((_,n)=>n!==i))}><Trash2 size={15}/> 移除</button></div>
 <label className="wide">任务名称<input value={name} required maxLength={80} onChange={e=>patch(i,0,e.target.value)}/></label>
 <label>负责人<select value={role} onChange={e=>patch(i,3,e.target.value)}><option>人事</option><option>部门</option></select></label>
 <label>相对天数<input value={days} type="number" min="-365" max="365" step="1" required onChange={e=>patch(i,2,e.target.value)}/></label>
 <label className="wide">办理要求<textarea rows={2} value={detail} maxLength={500} required onChange={e=>patch(i,1,e.target.value)}/></label>
 {app==='handover'&&<label className="wide check"><input type="checkbox" checked={gate==='asset'} onChange={e=>patch(i,4,e.target.checked?'asset':'')}/>验收时核对未归还资产</label>}
 </div>)}
 <div className="wide buttons"><button type="button" className="act" disabled={tasks.length>=15} onClick={()=>setTasks([...tasks,['','',0,'部门']])}><Plus/> 添加任务</button>
 <button type="button" className="link" onClick={()=>setTasks(template?rule.tasks:config.tasks)}>恢复{template?'系统默认':'模板'}内容</button></div>
 </Modal>
}
