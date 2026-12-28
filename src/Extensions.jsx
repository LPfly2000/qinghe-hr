import {deferred} from './defer'
import {appMatches} from './home/discovery.js'
const LeaveDesk=deferred(()=>import('./LeaveDesk'))
const Benefits=deferred(()=>import('./Benefits'))
const Planning=deferred(()=>import('./Planning'))
const Assets=deferred(()=>import('./Assets'))
const Lifecycle=deferred(()=>import('./Lifecycle'))
import {isJourney} from '../shared/lifecycle'
const Piecework=deferred(()=>import('./Piecework'))
const Expenses=deferred(()=>import('./Expenses'))
const Contracts=deferred(()=>import('./Contracts'))
import {useList} from './remote'
import {ListSearch,ExportList,RemoteStatus} from './ui'
import React, { useState } from 'react'
import {
  ClipboardList,
  BookOpenCheck,
  UsersRound,
  BriefcaseBusiness,
  FileCheck2,
  Layers3,
  ShieldCheck,
  Network,
  MessagesSquare,
  CalendarDays,
  Gift,
  Factory,
  Laptop,
  Headphones,
  ReceiptText,
  HeartHandshake,
  Plus,
  ArrowLeft,
  ArrowUpRight,
  Search,
} from 'lucide-react'
import { catalog, canManage, canSee, allApps, isClosed } from '../shared/catalog'
import { Tag, WorkspaceTable } from './Table'
import { person, money } from './shared'
const icons = [
  Network,
  ClipboardList,
  UsersRound,
  FileCheck2,
  BriefcaseBusiness,
  BookOpenCheck,
  ShieldCheck,
  Layers3,
  MessagesSquare,
  CalendarDays,
  Gift,
  Factory,
  Laptop,
  Headphones,
  ReceiptText,
  HeartHandshake,
]
export default function Extensions(props){
 const {data:d,open,initialFilter}=props
 const [key,choose]=useState(initialFilter?.app||initialFilter||'')
 const [q,find]=useState(''),[group,select]=useState('全部')
 const role=d.user.role
 const list=allApps(d).filter(a=>canSee(a,role))
 const def=list.find(x=>x.id===key)
 const anchor=React.useRef(null)
 const direct=React.useRef(true)
 React.useLayoutEffect(()=>{
  if(key)window.scrollTo(0,0)
  else if(anchor.current){
   const tile=document.querySelector('[data-qh-app="'+CSS.escape(anchor.current.id)+'"]')
   if(anchor.current.scroll==null)tile?.scrollIntoView({block:'center'})
   else window.scrollTo(0,anchor.current.scroll)
   tile?.focus({preventScroll:true})
   anchor.current=null
  }
 },[key])
 const back=()=>{
   if(!anchor.current)anchor.current={id:key}
   direct.current=false
   choose('')
 }
 if(def){
  // A person's filter belongs to this direct entry only. Returning to the catalogue clears it.
  const entry=direct.current?props:{...props,initialFilter:'',filter:''}
  if(isJourney(def.id))return <Lifecycle {...entry} app={def.id} back={back}/>
  if(def.id==='contract')return <Contracts {...entry} back={back}/>
  if(def.id==='cost')return <Expenses {...entry} back={back}/>
  if(def.id==='leave')return <LeaveDesk {...entry} back={back}/>
  if(def.id==='benefit')return <Benefits {...entry} back={back}/>
  if(def.id==='plan')return <Planning {...entry} back={back}/>
  if(def.id==='asset')return <Assets {...entry} back={back}/>
  if(def.id==='piece')return <Piecework {...entry} back={back}/>
  return <Records {...entry} key={key} def={def} back={back} />
 }
 const matches=list.filter(x=>(group==='全部'||group===x.group)&&appMatches(x,q))
 return <section className="work">
  <div className="workhead">
    <div><h1>业务应用</h1><p>{role==='admin'?'按业务分配任务、管理台账或创建自定义表单。':role==='manager'?'跟进本部门的协作任务，办理自己的申请和报工。':'查看个人记录、办理分配给你的任务，或提交申请和报工。'}</p></div>
    <div className="buttons">
     <label className="query"><Search/><input type="search" aria-label="搜索应用" placeholder="搜应用、事项或字段" value={q} onChange={e=>find(e.target.value)}/></label>
     {role==='admin'&&<button className="act primary" onClick={()=>open('designer')}><Plus/>创建应用</button>}
    </div>
  </div>
  <div className="groups" role="group" aria-label="应用类别">{['全部',...new Set(list.map(x=>x.group))].map(name=><button key={name} aria-pressed={name===group} className={'act '+(name===group?'primary':'')} onClick={()=>select(name)}>{name}</button>)}</div>
  <div className="tiles" role="group" aria-label="业务应用">
   {matches.map((a,i)=>{
    const Icon=icons[catalog.findIndex(c=>c.id===a.id)]||Layers3
    const stats=d.appStats?.[a.id]
    const piece=a.id==='piece'&&role!=='admin'
    return <button key={a.id} className="paper tile" data-qh-app={a.id} onClick={()=>{anchor.current={scroll:window.scrollY,id:a.id};choose(a.id)}}>
     <i className={'shade'+i%4}><Icon/></i><ArrowUpRight/>
     <span className="tile-title">{a.name}</span>
     <span className="tile-summary">{a.archived?'已归档 · 只读':piece?(role==='manager'?'项目报工 · 部门复核':'个人报工'):a.group+' · '+(canManage(a,role)?'可管理':a.access==='service'?'可申请':'个人记录')}</span>
     {piece?'本人 ':''}<b>{stats?.count||0}</b> 条记录 {stats?.overdue>0&&!a.archived&&<span className="warn">　{stats.overdue} 条逾期</span>}
    </button>
   })}
  </div>
  {!matches.length&&<div className="paper empty" role="status">未找到应用，试试更短的名称或其他类别。　<button className="link" onClick={()=>{find('');select('全部')}}>清除筛选</button></div>}
 </section>
}
function Records({data:d,def,initialFilter,back,page,open,notify}){
 const role=d.user.role,key=def.id
 const writable=!def.archived && (canManage(def, role) || def.access === 'service')
 const list=useList(d,'apps',{app:key},initialFilter?.app===key?{q:initialFilter.q||'',due:initialFilter.due||'',employeeId:initialFilter.employeeId||''}:{})
 const {params,change,items,pagination}=list
 const cols=[
        ['员工', (r) => person(d, r.employeeId).name],
        ['工号', (r) => person(d, r.employeeId).code],
        [def.title, 'title'],
        [
          '跟进 / 到期日',
          'due',
          (v, r) => <span className={!isClosed(d, r) && v < d.today ? 'warn' : ''}>{v}</span>,
        ],
        ['状态', 'status', (v) => <Tag>{v}</Tag>],
        ...def.extra.map(([k, label]) => [label, k]),
        ...(key==='leave'?[['已用','used'],['待批占用','pending'],['账面可用','available']]:[]),
        ...(key === 'piece' ? [['参考金额', (r) => money(r.price * r.units)]] : []),
        ['详情', 'detail'],
        ...(def.access === 'service' ? [['处理回复', 'reply']] : []),
        ['最后更新', 'updated'],
      ]

 return <section className="work">
  <button className="link back" onClick={back}><ArrowLeft/>{page}</button>
  <div className="workhead">
   <div><h1>{def.name}</h1><p>{def.detail}{def.archived?' · 已归档，仅可查阅':''}</p></div>
   <div className="buttons">
    {role==='admin'&&key.startsWith('custom-')&&<button className="act" onClick={()=>open('designer',{id:key,version:def.version||1,mode:'configure'})}>应用设置</button>}
    {role==='admin'&&key.startsWith('custom-')&&<button className="act" onClick={()=>open('designer',{id:key,version:def.version||1,name:def.name,archived:!def.archived})}>{def.archived?'恢复应用':'归档应用'}</button>}
    <ExportList list={list} cols={cols} name={def.name} notify={notify}/>
    {key==='leave'&&role==='admin'&&<button className="act" onClick={()=>open('leaveGrant')}>批量发放</button>}
    {writable&&<button className="act primary" onClick={()=>open('record',{app:key})}><Plus/>新增记录</button>}
   </div>
  </div>
  <div className="paper">
   <div className="tools">
    <ListSearch list={list} placeholder="搜索记录"/>
    <select value={params.status||''} aria-label="状态" onChange={e=>change({status:e.target.value})}>
     <option value="">全部状态</option>{def.stages.map(x=><option key={x}>{x}</option>)}
    </select>
    <select value={params.due||''} aria-label="跟进期限" onChange={e=>change({due:e.target.value})}>
     <option value="">全部期限</option><option value="逾期">已逾期</option><option value="本周">未来 7 天到期</option>
     <option>未完结</option><option>已完结</option>
    </select>
    {params.employeeId&&<button className="act" onClick={()=>change({employeeId:''})}>仅 {person(d,params.employeeId).name} ×</button>}
    <button className="link" onClick={list.reset}>重置</button>
   </div>
   <RemoteStatus request={list}><WorkspaceTable rows={items} cols={cols} pagination={pagination} caption={def.name+'记录'}
      empty={params.employeeId||params.due||params.status||params.q?<><span>暂无匹配记录。</span> <button className="link" onClick={list.reset}>清除筛选</button></>:<span>暂无匹配记录。{def.archived?'此应用已归档。':writable?'可通过上方的“新增记录”开始办理。':'有与你相关的记录时会显示在这里。'}</span>} action={r=><button className="link" onClick={()=>open('record',r)}>{!def.archived&&canManage(def,role)?'查看与编辑':'查看'}</button>} /></RemoteStatus>
  </div>
 </section>
}
