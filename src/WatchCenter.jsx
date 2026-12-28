import React,{useEffect,useRef,useState} from 'react'
import {ArrowLeft,Clock3,Plus,ArrowUpRight,SlidersHorizontal,FileCheck2,CalendarClock,UsersRound,Award} from 'lucide-react'
import {RemoteStatus,Modal} from './ui'
import {useRemote} from './remote'
import {WorkspaceTable,Tag} from './Table'
import {sources,cohorts,presets,audiences,watchName} from '../shared/watches'
import './watches.css'
const path='assistants/rules'
const base={name:'',audience:'mine',source:'contractEnd',mode:'date',status:'',unitId:'',position:'',tip:'',before:30,after:7,appId:'',stage:'',fieldId:''}
const icons=[Clock3,UsersRound,Award,FileCheck2]
const choices=o=>Object.entries(o).map(([value,label])=><option key={value} value={value}>{label}</option>)
const editable=r=>Object.fromEntries(['id','version',...Object.keys(base)].filter(k=>k in r).map(k=>[k,r[k]]))

function RuleEdit({initial,api,admin,options,close,done}){
 const [value,set]=useState(()=>({...base,...editable(initial)}))
 const [error,fail]=useState(''),[busy,wait]=useState(false),[preview,show]=useState(null)
 const target=useRef()
 const r=value
 const app=options.apps.find(x=>x.id===r.appId)
 const shared=r.audience!=='mine'
 const missing=['contractEnd','probationEnd','field'].includes(r.source)
 const methods=r.id?shared?{leaders:audiences.leaders,company:audiences.company}:{mine:audiences.mine}:audiences
 const dates=options.fields.filter(f=>!shared||f.visibility!=='hr')
 const apps=options.apps.filter(a=>!shared||a.access!=='private')
 const stages=app?.stages||[]
 useEffect(()=>{if(preview)target.current?.scrollIntoView({block:'nearest'})},[preview])
 function patch(next){
  show(null);fail('')
  set({...r,...next})
 }
 async function save(){
   if(busy)return
   wait(true)
   try{
    const rule={...r,before:r.before===''?null:Number(r.before),after:r.after===''?null:Number(r.after)}
    if(!preview){
     const result=await api(path+'/preview',{rule})
     show(result);fail('')
    }else{
     const out=await api(path,{rule,preview:preview.preview})
     done(out.name)
    }
   }catch(e){fail(e.message);show(null)}finally{wait(false)}
 }
 return <Modal title={r.id?'调整助手规则':'新建助手规则'} {...{busy,close,error}} className="watch-editor" onSubmit={save}
   actions={<button className="act primary" disabled={busy}>{busy?'核对中…':preview?'启用规则':'预览匹配'}</button>}>
  <label>规则名称<input required maxLength={24} placeholder="例如，劳动合同续签核查" value={r.name} onChange={e=>patch({name:e.target.value})}/></label>
  {admin?<label>使用范围<select value={r.audience} onChange={e=>patch({audience:e.target.value,appId:'',fieldId:'',stage:''})}>{choices(methods)}</select></label>:<p className="hint">仅我使用 · 按当前权限查询</p>}
  {shared&&<p className="wide hint">名称和核查建议对所选账号可见，请勿写入个人信息。每人只看自己有权访问的记录。</p>}
  <label>日期依据<select value={r.source} onChange={e=>patch({source:e.target.value,mode:'date',fieldId:'',appId:'',stage:'',status:e.target.value==='probationEnd'?'试用':''})}>{choices(sources)}</select></label>
  {missing?<label>核查条件<select value={r.mode} onChange={e=>patch({mode:e.target.value})}><option value="date">在日期范围内</option><option value="empty">日期未填写</option></select></label>:<p className="hint">{r.source==='anniversary'?'从首个周年开始。2 月 29 日入职者在平年按 2 月 28 日提醒。':'按北京日期检查，范围包含今天。'}</p>}
  {r.source==='field'&&<><label className="wide">扩展日期字段<select required value={r.fieldId} onChange={e=>patch({fieldId:e.target.value})}>
    <option value="">{dates.length?'请选择字段':'暂无可用的日期字段'}</option>{dates.map(f=><option key={f.id} value={f.id}>{f.section} · {f.label}</option>)}
   </select></label>{!dates.length&&<p className="hint wide">可由管理员在「档案字段」增加日期类型字段。仅人事可见的字段不能设为企业规则。</p>}</>}
  {r.source==='record'&&<>
    <label>业务应用<select required value={r.appId} onChange={e=>patch({appId:e.target.value,stage:''})}>
     <option value="">请选择应用</option>{apps.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
    </select></label>
    <label>办理阶段<select value={r.stage} onChange={e=>patch({stage:e.target.value})}><option value="">全部未完结</option>{stages.map(s=><option key={s}>{s}</option>)}</select></label>
  </>}
  {r.mode==='date'&&<>
   <label>提前提醒天数<input type="number" min={0} max={180} required value={r.before} onChange={e=>patch({before:e.target.value})}/></label>
   <label>过期后保留天数<input type="number" min={0} max={90} required value={r.after} onChange={e=>patch({after:e.target.value})}/></label>
  </>}
  {admin&&<label>部门范围<select value={r.unitId} onChange={e=>patch({unitId:e.target.value})}><option value="">全部可见部门</option>
   {options.units.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>}
  <label>人员状态<select value={r.status} disabled={r.source==='probationEnd'} onChange={e=>patch({status:e.target.value})}>
   {choices(Object.fromEntries(Object.entries(cohorts).filter(([k])=>k!=='待入职'||r.source==='hireDate')))}
  </select></label>
  <label className={admin?'wide':''}>岗位关键词（选填）<input value={r.position} maxLength={40} placeholder="留空时匹配全部岗位" onChange={e=>patch({position:e.target.value})}/></label>
  <label className="wide">核查建议（选填）<input value={r.tip} maxLength={120} placeholder="说明需要确认的材料或下一步操作" onChange={e=>patch({tip:e.target.value})}/></label>
  {preview?<article className="wide watch-preview" ref={target} role="status">
   <strong>当前身份匹配 {preview.count} 条</strong>
   <p>{preview.description} · {audiences[r.audience]}</p>
   {preview.examples.map((x,i)=><section key={i}><b>{x.title} · {x.code}</b><span>{x.evidence}</span></section>)}
   <p>{preview.count>6?'仅展示前 6 条。':''}启用后在智能助手查看，已有个人标记不会套用于新版本。不会更改原始数据或自动发送消息。</p>
  </article>:<p className="hint wide">每次启用或修改都要先预览。离职员工不参与核查，待入职人员仅在入职日检查中可选。</p>}
 </Modal>
}
function History({record,close,edit}){
 const req=useRemote(path+'/history?id='+encodeURIComponent(record.id))
 return <Modal title="规则调整记录" close={close}>
  <div className="wide"><p className="hint">近 40 次操作。使用旧版本时，仍须核对最新数据后重新启用。</p>
  <RemoteStatus request={req}>
   {req.result?.items.map(x=><article className="watch-history" key={x.version}>
    <b>第 {x.version} 版 · {x.action} · {x.rule.name}</b>
    <p>{x.actor} · {x.stamp} · {audiences[x.rule.audience]}</p>
    <p>{sources[x.rule.source]} · {x.rule.mode==='empty'?'未填写':'提前 '+x.rule.before+' 天 · 过期保留 '+x.rule.after+' 天'}</p>
    {x.rule.tip&&<p>{x.rule.tip}</p>}
    <button className="link" type="button" onClick={()=>edit({...x.rule,id:record.id,version:record.version})}>以此版本调整</button>
   </article>)}
  </RemoteStatus></div>
 </Modal>
}
export default function WatchCenter({data,api,notify,refresh,back,inspect}){
 const request=useRemote(path,data.revision)
 const [draft,edit]=useState(null),[history,show]=useState(null),[busy,wait]=useState(false)
 const admin=data.user.role==='admin'
 const options=request.result
 const counts=new Map(data.insights.map(x=>[x.name,x.all]))
 const [frozen,freeze]=useState()
 function start(row){freeze(options);edit(row);show(null)}
 async function update(message){
  edit(null)
  try{await refresh();notify(message)}catch{notify('已保存，请重新加载核对')}
  request.retry()
 }
 async function pause(row){
  if(!confirm('暂停“'+row.name+'”？该规则的核查结果将从适用人员的智能助手中移除。'))return
  wait(true)
  try{await api(path+'/pause',{id:row.id,version:row.version});await update('已暂停规则')}catch(e){notify(e.message);request.retry()}finally{wait(false)}
 }
 const cols=[['规则','name',(v,r)=><div className="watch-name"><strong>{v}</strong><small>第 {r.version} 版 · {audiences[r.audience]}</small></div>],
  ['核查条件','description',v=><span className="logdetail">{v}</span>],
  ['当前匹配',r=>counts.get(watchName(r))??'—'],
  ['状态',r=>!r.enabled?'已暂停':r.blocked?'需复核':'已启用',v=><Tag>{v}</Tag>]]
 return <section className="work watch-rules">
  <button className="link back" onClick={back}><ArrowLeft/>智能助手</button>
  <div className="workhead"><div><h1>助手规则</h1><p>{admin?'创建个人核查或统一发布给企业成员。':'为自己设置提醒。'}查看智能助手时按最新记录检查，操作需由人确认。</p></div>
   <button className="act primary" disabled={!options} onClick={()=>start(base)}><Plus/>新建规则</button>
  </div>
  <RemoteStatus request={request}>
   {options&&<>
    <p className="watch-caption">从常见场景开始</p>
    <div className="watch-templates">
     {presets.map(({title,...preset},i)=>{const Icon=icons[i]||CalendarClock
      return <button key={title} className="paper" onClick={()=>start({...base,...preset,name:title})}><Icon/><b>{title}</b><ArrowUpRight/><span>{preset.tip}</span></button>})}
    </div>
    <div className="paper">
     <div className="tools"><strong>可管理的规则 · {options.rules.length}</strong></div>
     {options.rules.length?<WorkspaceTable rows={options.rules} cols={cols} caption="可管理的助手规则" action={r=>
      <div className="rowActions">
       {r.enabled&&!r.blocked&&<button type="button" onClick={()=>inspect(watchName(r))}>核查</button>}
       <button type="button" onClick={()=>start(r)}>{r.enabled?'调整':'重新启用'}</button>
       <button type="button" onClick={()=>show(r)}>历史</button>
       {r.enabled&&<button type="button" disabled={busy} onClick={()=>pause(r)}>暂停</button>}
      </div>}/>:<div className="empty">尚未创建规则，选择上方场景预览匹配人员。</div>}
    </div>
   </>}
  </RemoteStatus>
  {draft&&<RuleEdit {...{api,admin}} options={frozen} initial={draft} close={()=>edit(null)} done={name=>update(name+' 已启用')}/>}
  {history&&<History record={history} close={()=>show(null)} edit={start}/>}
 </section>
}
