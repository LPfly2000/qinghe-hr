import React,{useState} from 'react'
import {UsersRound,AlarmClock,ArrowLeft,ArrowUpRight,BookOpenText,BriefcaseBusiness,CalendarClock,ChartNoAxesCombined,CheckCheck,ClipboardCheck,Clock,ContactRound,Download,FileCheck2,ListChecks,MessagesSquare,Search,ShieldCheck,Sparkles,Wallet} from 'lucide-react'
import {useViewState} from './PageMemory'
import {deferred} from './defer'
const WatchCenter=deferred(()=>import('./WatchCenter'))
import QuestionDesk from './QuestionDesk'
import {Modal,ListSearch,RemoteStatus,ExportList} from './ui'
import {useList} from './remote'
import {WorkspaceTable,Tag} from './Table'
import {addDays} from './shared'
import './assistants.css'

const icons={'审批人核查':UsersRound,'合同管家':FileCheck2,'考勤核查':CalendarClock,'绩效复核':ChartNoAxesCombined,'试用期跟进':Clock,
'事项提醒':ListChecks,'资质复审':ShieldCheck,'审批分拣':ClipboardCheck,'薪酬核对':Wallet,'档案检查':ContactRound,
'招聘跟进':BriefcaseBusiness,'异动复核':CheckCheck,'工资反馈':MessagesSquare}
const progress={'全部':'all','待核实':'pending','暂缓':'deferred','已核实':'checked'}
function Tabs({value,onChange,choices}){
 return <div className="groups">{choices.map(([key,text])=><button className={'act '+(key===value?'primary':'')} aria-pressed={key===value} key={key} onClick={()=>onChange(key)}>{text}</button>)}</div>
}
function ActionForm({item,close,stage,save,today}){
 const [until,setUntil]=useState(item.until>today?item.until:addDays(today,1))
 const [note,setNote]=useState(item.note),[error,fail]=useState(''),[busy,wait]=useState(false)
 const later=stage==='暂缓'
 async function submit(){
   wait(true)
   try{await save(item,stage,note,until);close()}catch(e){fail(e.message)}finally{wait(false)}
 }
 return <Modal title={later?'稍后再提醒':'标为已核实'} {...{close,busy,error}} onSubmit={submit} actions={<button className="act primary" disabled={busy}>{later?'确认暂缓':'确认核实'}</button>}>
  <div className="wide hint"><b>{item.title}　{item.code}</b><p>{item.evidence}</p></div>
  {later&&<label className="wide">再次提醒日期<input type="date" required min={addDays(today,1)} max={addDays(today,90)} value={until} onChange={e=>setUntil(e.target.value)}/></label>}
  <label className="wide">个人备注（选填）<textarea maxLength={300} placeholder="填写下次核实的线索，请勿录入工资、证件等敏感信息" rows={3} value={note} onChange={e=>setNote(e.target.value)}/></label>
  <div className="wide hint">只更新你的核查清单，不会修改原始记录。原始依据变化后会重新提醒。个人备注在此账号可见，最多保留 180 天。</div>
 </Modal>
}
function Evidence({data:d,agent,back,notify,refresh,api,open,go}){
 const list=useList(d,'insights',{agent:agent.name},{status:agent.pending?'待核实':agent.deferred?'暂缓':agent.checked?'已核实':'待核实'})
 const {params,items,pagination,change}=list
 const [dialog,set]=useState(null),[active,select]=useState('')
 async function inspect(r){
   select(r.id)
   try{
    const target=await api('assistants/item?'+new URLSearchParams({agent:agent.name,id:r.id}))
    if(target.key==='attributes')await go('档案字段',target.row)
    else await open(target.key,target.row)
   }catch(e){notify(e.message);if(e.status===409)await refresh().catch(()=>{})}finally{select('')}
 }
 async function save(item,status,note='',until=''){
   await api('assistants/mark',{agent:agent.name,id:item.id,version:item.version,status,note,until})
   try{await refresh();notify(status==='暂缓'?until+' 再提醒':status==='待核实'?'已恢复到核查清单':'个人核查进度已更新')}catch{notify('进度已保存，请刷新清单')}
 }
 function restore(item){
    select(item.id)
    save(item,'待核实').catch(e=>notify(e.message)).finally(()=>select(''))
 }
 const stats=list.summary||agent
 const cols=[
  ['核查对象','title',(v,r)=><span className="ins-title">{v}{r.code&&<small>{r.code}</small>}</span>],
  ['依据与建议','evidence',v=><span className="logdetail">{v}</span>],
  ['个人进度','status',(v,r)=><div className="ins-progress"><Tag>{v}</Tag>{v==='暂缓'&&<small>{r.until} 再提醒</small>}{r.note&&<div className="ins-note">{r.note}</div>}</div>],
 ]
 const exportColumns=[['工号','code'],...cols,['暂缓至','until']]
 return <section className="work ins-work">
   <button className="link back" onClick={back}><ArrowLeft/>智能助手</button>
   <div className="workhead"><div><h1>{agent.name}</h1><p>{agent.description}</p></div>
    <ExportList list={list} cols={exportColumns} notify={notify} name={agent.name+'核查清单'}/>
   </div>
   <Tabs choices={Object.entries(progress).map(([title,key])=>[title,title+' '+stats[key]])} value={params.status||'待核实'} onChange={status=>change({status})}/>
   <div className="paper">
    <div className="tools"><ListSearch list={list} placeholder="搜索对象、工号或依据"/>
     <span className="ins-tip">标记仅对你生效，办结业务请打开原始记录。</span>
    </div>
    <RemoteStatus request={list}>
    <WorkspaceTable rows={items} cols={cols} pagination={pagination} caption={agent.name+'核查清单'} action={r=><div className="rowActions">
       <button disabled={!!active} onClick={()=>inspect(r)}>{active===r.id?'正在打开…':'去核实'}</button>
       {r.status!=='已核实'&&<button onClick={()=>set({item:r,stage:'已核实'})}>标为已核实</button>}
       {r.status==='待核实'?<button onClick={()=>set({item:r,stage:'暂缓'})}>暂缓</button>:<button disabled={!!active} onClick={()=>restore(r)}>恢复提醒</button>}
    </div>}/>
    </RemoteStatus>
   </div>
   {dialog&&<ActionForm {...dialog} close={()=>set(null)} save={save} today={d.today}/>}
 </section>
}
export default function Assistants(props){
 const {data:d,initialFilter,go,open}=props
 const [key,choose]=useViewState('selected',initialFilter||''),[q,find]=useState(''),[type,filter]=useState('全部')
 const list=d.insights||[]
 if(key==='助手规则')return <WatchCenter {...props} back={()=>choose('')} inspect={choose}/>
 const agent=list.find(a=>a.name===key)
 if(agent)return <Evidence {...props} agent={agent} key={key} back={()=>choose('')}/>
 const visible=list.filter(a=>(type==='全部'||type==='待核实'&&a.pending||type==='暂缓'&&a.deferred||type==='规则'&&a.customRule||type==='自建'&&!a.customRule&&!icons[a.name])&&(a.name+a.description).includes(q.trim()))
 const groups=[['全部','全部助手'],['待核实','有待核实'],['暂缓','有暂缓项']]
 if(list.some(a=>a.customRule))groups.push(['规则','自定义规则'])
 if(list.some(a=>!a.customRule&&!icons[a.name]))groups.push(['自建','自建应用'])
 return <section className="work ins-work">
  <div className="workhead">
   <div><h1>智能助手</h1><p>按本地规则核查你能查看的数据。每条提醒都能追溯原始记录，处理结果由你确认。</p></div>
   <div className="buttons">
    <label className="query"><Search/><input type="search" aria-label="搜索助手" placeholder="搜索助手" value={q} onChange={e=>find(e.target.value)}/></label>
    <button className="act" onClick={()=>choose('助手规则')}><ListChecks/>助手规则</button>
    <button className="act" onClick={()=>go('制度中心',{mode:'问答'})}><BookOpenText/>查制度</button>
   </div>
  </div>
  {!q&&type==='全部'&&<QuestionDesk {...props}/>}
  <Tabs choices={groups} value={type} onChange={filter}/>
  {d.quality&&type==='全部'&&!q&&<section className="paper ins-quality" aria-label="档案质量">
   <ContactRound size={23}/><div><strong>档案体检</strong><span>核查 {d.quality.total} 人，{d.quality.errors} 人存在错误，{d.quality.warnings} 人有提示</span></div>
   <div className="ins-labels">{d.quality.groups.filter(x=>x.count).slice(0,3).map(x=><button key={x.key} onClick={()=>open('import',{mode:'check',group:x.key})}>{x.label} {x.count}</button>)}</div>
   <button className="link" onClick={()=>open('import',{mode:'check'})}>查看体检清单 <ArrowUpRight size={14}/></button>
  </section>}
  <div className="tiles" role="group" aria-label="可用助手">
   {visible.map((a,i)=>{
    const Icon=icons[a.name]||Sparkles
    return <button key={a.name} className="paper tile" onClick={()=>choose(a.name)}>
     <i className={'shade'+i%4}><Icon/></i><ArrowUpRight/>
     <span className="tile-title">{a.name}</span><span className="tile-summary">{a.description}</span>
     <span className="ins-count"><span><b>{a.pending}</b> 条待核实</span>{a.deferred>0&&<span><AlarmClock size={14}/>{a.deferred} 暂缓</span>}{a.checked>0&&<span>{a.checked} 已核实</span>}</span>
    </button>
   })}
  </div>
  {!visible.length&&<div className="paper empty">没有匹配的助手　<button className="link" onClick={()=>{filter('全部');find('')}}>查看全部</button></div>}
 </section>
}
