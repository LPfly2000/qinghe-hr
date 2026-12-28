import React,{useEffect,useRef,useState} from 'react'
import {ArrowLeft,Calculator,Plus,Check,CalendarClock,ChevronRight,FileClock,Settings2,Minus,Search,History,CheckCircle2,AlertCircle,ArrowUpRight,ClipboardList,RefreshCcw} from 'lucide-react'
import {useRemote} from './remote'
import {Modal,RemoteStatus} from './ui'
import {WorkspaceTable,Tag} from './Table'
import {money} from './shared'
import {yuan} from '../shared/pay'
import {makeRule,planPresets,paySources,formula} from '../shared/payPlans'
import './payPlans.css'

const url='payroll/plans'
const cash=c=>c==null?'—':money(yuan(c))
const titles=Object.entries(paySources)
const errorText=r=>[...(r.errors||[]),...(r.notes||[])].join('；')
const itemTitle=x=>(paySources[x.source].side?'− ':'+ ')+x.label
function FormulaRow({line,x}){
 const src=paySources[line.source]
 return <div className="pc-rule-view">
  <span><b>{itemTitle(line)}</b><small>{src.title}{x?.minutes!=null?' · '+x.minutes+' 分钟':''}</small></span>
  <span>{formula(line,x?.quantity)}</span>
  {x&&<strong className={x.error?'pc-issue':''}>{x.error||cash(x.cents)}</strong>}
 </div>
}
function EditPlan({initial,api,close,save}){
 const [name,setName]=useState(initial.name||'')
 const [lines,setLines]=useState(initial.lines||[makeRule('days')])
 const [reason,note]=useState(''),[error,fail]=useState(''),[busy,wait]=useState(false)
 const patch=(index,next)=>setLines(lines.map((x,i)=>i===index?next:x))
 const toggle=initial.archived
 async function submit(){
  wait(true)
  try{
   const r=await api(url+'/configure',{id:initial.id,version:initial.version,name,lines,reason,...(toggle!=null?{archived:toggle}:{})})
   save(r)
  }catch(err){fail(err.message)}finally{wait(false)}
 }
 return <Modal className="pc-edit" title={toggle!=null?(toggle?'停用方案':'恢复方案'):initial.id?'调整试算方案':'新建试算方案'} {...{busy,error,close}} onSubmit={submit} actions={<button className="act primary" disabled={busy}>{toggle!=null?'确认操作':'保存方案'}</button>}>
 {toggle!=null?<div className="hint wide">{toggle?'停用后不可继续使用，本月已写入的工资项目和留档会保留。':'恢复后可重新使用。'}<br/>{name} · 第 {initial.version} 版</div>:<>
 <label className="wide">方案名称<input required value={name} maxLength={32} onChange={e=>setName(e.target.value)} placeholder="如 车间出勤补贴"/></label>
 <div className="wide pc-editor">
 {lines.map((line,i)=>{
   const src=paySources[line.source]
   return <fieldset key={i} className="pc-edit-line"><legend>项目 {i+1}</legend>
    <label>计算依据<select value={line.source} onChange={e=>patch(i,makeRule(e.target.value))}>
    {titles.map(([source,choice])=><option key={source} value={source}>{choice.title}</option>)}</select></label>
    <label>工资单项目<input required readOnly={!!src.side} maxLength={32} value={line.label} onChange={e=>patch(i,{...line,label:e.target.value})}/></label>
    {src.side?<span className="pc-minus">扣减 · 账单个人金额</span>:
    <label>单价（{src.unitPrice}）<input type="number" step=".01" min=".01" max="1000000000" required value={line.price} placeholder="填写企业标准" onChange={e=>patch(i,{...line,price:e.target.value})}/></label>}
    <button type="button" className="act" disabled={lines.length===1} aria-label={'移除项目 '+(i+1)} onClick={()=>setLines(lines.filter((_,j)=>j!==i))}><Minus size={15}/></button>
    <p>{src.note}</p>
   </fieldset>
 })}
 <button type="button" className="link" disabled={lines.length>=12} onClick={()=>setLines([...lines,makeRule('fixed')])}><Plus size={16}/>添加项目</button>
 </div>
 <div className="wide hint">同名项目会按试算金额更新。本方案已改名或移除的旧项目将单独列出，经核对确认后才会从草稿移除。其他方案的不同名项目保留。计件请通过「计件记录」入薪。</div>
 </>}
 <label className="wide">配置依据<textarea rows={2} required value={reason} maxLength={200} placeholder="填写制度名称或本次调整原因" onChange={e=>note(e.target.value)}/></label>
 </Modal>
}
function HistoryView({record,close,restore}){
 const data=useRemote(url+'/history?id='+record.id)
 return <Modal title="方案版本" close={close}>
 <div className="wide"><RemoteStatus request={data}>
 {data.result?.items.map(x=><article className="pc-hist" key={x.version}>
 <strong>第 {x.version} 版 · {x.name}{x.archived?' · 已停用':''}</strong>
 <p>{x.actor}　{x.stamp}　{x.reason}</p>
 {x.lines.map(line=><FormulaRow key={line.label} line={line}/>)}
 {!record.archived&&record.version!==x.version&&<button type="button" className="link" onClick={()=>restore({...x,version:record.version,archived:undefined})}>以此版本调整</button>}
 </article>)}</RemoteStatus></div>
 </Modal>
}
function NewChoices({onCreate}){
 return <div className="pc-presets">{planPresets.map(x=><button className="paper" key={x.title} onClick={()=>onCreate({name:x.title,lines:x.items.map(makeRule)})}>
 <span><b>{x.title}</b><ArrowUpRight size={18}/></span><p>{x.items.map(s=>paySources[s].label).join(' · ')}</p></button>)}</div>
}
function Config({items,edit,select,active,history}){
 const selected=items.find(x=>x.id===active)
 return <>
  <div className="pc-section"><strong>从常用组合创建</strong><span>只预填项目名称，金额由企业核定</span></div>
  <NewChoices onCreate={edit}/>
  <article className="paper pc-card">
   <div className="pc-section"><h2>试算方案</h2>
    <button className="act" onClick={()=>edit({})}><Plus/>新建方案</button>
   </div>
   {!items.length?<div className="empty">请新建方案，或从上方选一个常用组合。</div>:<>
    <div className="pc-plans">{items.map(p=><button key={p.id} className={'act '+(p.id===active?'primary':'')} aria-pressed={p.id===active} onClick={()=>select(p.id)}>{p.name}{p.archived?'（停用）':''}</button>)}</div>
    {selected&&<>
     <div className="pc-section"><span>第 {selected.version} 版 · {selected.actor} · {selected.stamp}</span>
      <div className="buttons">
       {!selected.archived&&<button className="link" onClick={()=>edit({...selected,archived:undefined})}><Settings2 size={15}/>调整方案</button>}
       <button className="link" onClick={()=>history(selected)}><History size={15}/>版本记录</button>
       <button className="link" onClick={()=>edit({...selected,archived:!selected.archived})}>{selected.archived?'恢复方案':'停用方案'}</button>
      </div>
     </div>
     {selected.lines.map(line=><FormulaRow key={line.label} line={line}/>)}
    </>}
   </>}
  </article>
 </>
}
function Breakdown({plan,item,close}){
 return <Modal title="逐项计算依据" close={close}>
 <div className="wide pc-detail">
 <strong>{item.name} · {item.code}　{item.department}</strong>
 <p>{plan.name} · 第 {plan.version} 版</p>
 {plan.lines.map((line,i)=><FormulaRow key={line.label} line={line} x={item.outputs[i]}/>)}
 {!!item.removed?.length&&<><h3>本方案移除的原项目</h3>{item.removed.map(x=><p key={x.label}>{x.label}　原金额 {cash(x.amount)}</p>)}</>}
 {!!item.retained?.length&&<><h3>原草稿中保留的项目</h3>{item.retained.map(x=><p key={x.label}>{x.label}　{x.side==='plus'?'+':'−'} {cash(x.amount)}</p>)}</>}
 {item.after&&<><h3>计划写入的草稿</h3><p>基本工资 {cash(item.after.base)}　增发 {cash(item.after.bonus)}　扣减 {cash(item.after.deduction)}　合计 {cash(item.after.total)}</p>
 {item.previous!=null&&<p>上月已发布合计 {cash(item.previous)}</p>}</>}
 {errorText(item)&&<div className="hint pc-issue">{errorText(item)}</div>}
 <p>计时项目使用整月分钟数，显示的小时数已取近似值。核对明细请回到对应模块。</p>
 </div>
 </Modal>
}
function Review({data,back,commit,busy,err,archive=false}){
 const [q,search]=useState(''),[status,filter]=useState(''),[item,detail]=useState(null)
 const [reason,note]=useState(''),[ack,agree]=useState(false),[replace,confirmReplace]=useState(false)
 const t=data.summary
 const counts={error:0,warning:0,replace:0}
 for(const row of data.rows){
  if(row.errors?.length)counts.error++
  if(row.notes?.length)counts.warning++
  if(row.replacing)counts.replace++
 }
 const rows=data.rows.filter(x=>(!status||status==='error'&&x.errors?.length||status==='warning'&&x.notes?.length||status==='replace'&&x.replacing)&&[x.name,x.code,x.department,errorText(x)].join(' ').toLowerCase().includes(q.trim().toLowerCase()))
 const cols=[['员工','name',(_,r)=><button className="person" onClick={()=>detail(r)}>{r.name}<small>{r.code} · {r.department}</small></button>],
   ['方案项目',r=>data.plan.lines.map((l,i)=>l.label+' '+cash(r.outputs[i].cents)).join('、'),v=><span className="pc-cell">{v}</span>],
  ...(!archive?[['原草稿合计',x=>cash(x.before?.total)],['试算合计',x=>cash(x.after?.total)],['状态',x=>x.errors?.length?'需处理':x.status||'未写入',v=><Tag>{v}</Tag>]]:[]),
   ['核对提示',errorText,v=><span className="pc-cell pc-issue">{v||'—'}</span>]]
 return <section className="work pc-page">
  <button className="link back" disabled={busy} onClick={back}><ArrowLeft/>{archive?'试算记录':'返回名单'}</button>
  <div className="workhead"><div><h1>{archive?'试算留档':'核对试算'}</h1><p>{data.month} · {data.plan.name} · 第 {data.plan.version} 版 · {data.rows.length} 人</p></div></div>
  {archive?<p className="hint">仅展示本批实际写入的计算依据。工资单可能已更正，请在薪酬管理核实当前版本。</p>:<>
   {t.errors>0?<div className="paper pc-card pc-issue" role="alert">{t.errors} 人需处理，整个批次均不会写入。请检查名单或补齐来源后再试。</div>:<>
    <div className="paper pay-overview">{[['新增草稿',t.created],['更新草稿',t.updated],['无需变更',t.unchanged],['待核对',counts.warning],['本批写入合计',cash(t.total)]].map(([l,v])=><div key={l}><small>{l}</small><b>{v}</b></div>)}</div>
    {data.rows.some(r=>r.refreshEvidence)&&<p className="hint">其中 {data.rows.filter(r=>r.refreshEvidence).length} 份只更新试算依据，工资金额不变。确认后会保留原记录，并以本次核对结果为准。</p>}
    {!data.token&&<p className="hint">金额与依据均无需变更，无需重复写入。试算不会删除未列出的旧项目。</p>}
   </>}
  </>}
  <article className="paper">
   <div className="tools"><label className="query"><Search/><input type="search" aria-label="搜索试算明细" value={q} onChange={e=>search(e.target.value)} placeholder="姓名、工号、部门或提示"/></label>
    <select aria-label="筛选试算提示" value={status} onChange={e=>filter(e.target.value)}><option value="">全部人员</option><option value="warning">有提示 · {counts.warning}</option>{!archive&&<><option value="error">需处理 · {counts.error}</option><option value="replace">将替换 · {counts.replace}</option></>}</select>
   </div>
   <WorkspaceTable key={status+q} rows={rows} cols={cols} caption="试算明细" action={r=><button className="link" onClick={()=>detail(r)}>查看依据</button>}/>
  </article>
  {data.token&&<article className="paper pc-card">
   <h2>确认写入 {t.count} 份草稿</h2>
   <p>仅本批变更的人员计入合计。筛选只影响查看。10 分钟内有效，提交后仍需另行复核发布。{data.dualPay?'当前已开启双人核薪。':''}</p>
   <label className="pc-form">试算核对说明<textarea rows={2} maxLength={180} value={reason} onChange={e=>note(e.target.value)} placeholder="填写核对范围、异常处理依据和保留项目"/></label>
   <label className="pay-check"><input type="checkbox" checked={ack} onChange={e=>agree(e.target.checked)}/>已核实人员、单价、来源和全部异常提示</label>
   {!!t.replacements&&<label className="pay-check"><input type="checkbox" checked={replace} onChange={e=>confirmReplace(e.target.checked)}/>确认调整 {t.replacements} 人的已有项目{data.rows.some(r=>r.removed?.length)?'，包括移除本方案列出的旧项目':''}</label>}
   {err&&<p role="alert" className="pc-issue">{err}</p>}
   <div className="buttons">
     <button className="act primary" disabled={busy||!ack||!reason.trim()||!!t.replacements&&!replace} onClick={()=>commit({acknowledge:ack,reason,replace})}><Check/>写入工资草稿</button>
     <button className="act" disabled={busy} onClick={back}>重新选择</button>
   </div>
  </article>}
  {item&&<Breakdown item={item} plan={data.plan} close={()=>detail(null)}/>}
 </section>
}
export default function PayPlans({data,api,current,go,notify,refresh,back}){
 const [month,setMonth]=useState(current),[tab,show]=useState('试算')
 const [active,choose]=useState(''),[editing,edit]=useState(null),[history,past]=useState(null)
 const [selected,pick]=useState([]),[dept,unit]=useState(''),[q,search]=useState(''),[mode,setMode]=useState('全部')
 const [review,check]=useState(null),[archive,inspect]=useState(null),[receipt,complete]=useState(null)
 const [err,fail]=useState(''),[busy,wait]=useState(false)
 const plans=useRemote(url,data.revision)
 const roster=useRemote(url+'/roster?month='+month,data.revision)
 const items=plans.result?.items||[],list=roster.result?.items||[]
 const plan=items.find(x=>x.id===active)||(!active&&items[0])
 const enabled=plan&&!plan.archived
 const departments=[...new Set(list.map(x=>x.department))]
 const scope=list.filter(x=>(!dept||x.department===dept)&&[x.name,x.code,x.department].join(' ').toLowerCase().includes(q.trim().toLowerCase())&&(mode==='全部'||mode==='已选'&&selected.includes(x.id)||mode==='可试算'&&!x.blocked||mode==='受保护'&&x.blocked))
 const included=scope.filter(r=>!r.blocked).map(x=>x.id)
 const unavailable=!roster.loading&&selected.some(id=>!list.find(e=>e.id===id&&!e.blocked))
 const every=included.length>0&&included.every(id=>selected.includes(id))
 function select(ids){
   if(ids.length>500){fail('单批最多 500 人，请先筛选再勾选');return}
   fail('')
   pick(ids)
 }
 function reset(){pick([]);search('');unit('');setMode('全部');fail('')}
 const cols=[
  ['选择','id',(id,r)=><input type="checkbox" className="pay-checkbox" aria-label={'选择 '+r.code} disabled={!!r.blocked||busy} checked={selected.includes(id)} onChange={e=>select(e.target.checked?[...selected,id]:selected.filter(x=>x!==id))}/>],
  ['员工','name',(_,r)=><span className="pc-who">{r.name}<small>{r.code}</small></span>],['部门','department'],['可用状态',x=>x.blocked||'可试算',v=>v==='可试算'?<Tag>{v}</Tag>:<span className="pc-cell">{v}</span>]]
 const anchor=useRef()
 function focusSelection(){requestAnimationFrame(()=>anchor.current?.scrollIntoView({behavior:'instant',block:'start'}))}
 async function attempt(fn){
   if(busy)return
   wait(true);fail('')
   try{await fn()}catch(e){fail(e.message)}finally{wait(false)}
 }
 function calculate(){
  const request={month,planId:plan.id,version:plan.version,employeeIds:selected}
  attempt(async()=>{
    const r=await api(url+'/preview',request)
    check({...r,request});window.scrollTo(0,0)
  })
 }
 async function sync(){
  try{await refresh()}catch{notify('已保存，请重新加载核对')}
  plans.retry();roster.retry()
 }
 function save(p){
   choose(p.id);edit(null);fail('');notify('已保存第 '+p.version+' 版')
   sync()
 }
 function write(options){
   attempt(async()=>{
    const result=await api(url+'/commit',{...review.request,...options,token:review.token})
    complete(result);check(null);reset();window.scrollTo(0,0)
    await sync()
   })
 }
 if(review)return <Review data={review} back={()=>{check(null);fail('');focusSelection()}} busy={busy} err={err} commit={write}/>
 if(archive)return <Review archive data={archive} back={()=>inspect(null)}/>
 return <section className="work pc-page">
 <button className="link back" onClick={back}><ArrowLeft/>薪酬管理</button>
 <div className="workhead"><div><h1>薪酬试算</h1><p>按企业标准核算增发与福利扣项。先试算、核对明细，再写入工资草稿。</p></div>
 <div className="buttons">
 <input aria-label="试算月份" type="month" value={month} disabled={busy} onChange={e=>{if(/^20\d\d-\d\d$/.test(e.target.value)){reset();complete(null);setMonth(e.target.value)}}}/>
 <button className="act" onClick={()=>{reset();sync()}} disabled={busy}><RefreshCcw/>刷新</button></div></div>
 {receipt&&<article className="paper pc-card pc-done" role="status"><CheckCircle2/><div><strong>{receipt.replayed?'本批已处理，未重复写入':'已写入 '+receipt.summary.count+' 份工资草稿'}</strong>
  <p>{receipt.month} · 批次号 {receipt.id}</p></div><button className="link" onClick={()=>go('薪酬管理',{range:receipt.month,status:'草稿'})}>查看工资草稿<ChevronRight size={16}/></button>
 </article>}
 <div className="groups">{['试算','试算记录'].map(x=><button className={'act '+(x===tab?'primary':'')} key={x} aria-pressed={x===tab} disabled={busy} onClick={()=>{show(x);fail('')}}>{x}</button>)}</div>
 {tab==='试算'&&<>
 <RemoteStatus request={plans}>{plans.result&&<Config items={items} active={plan?.id} edit={edit} select={v=>{choose(v);fail('')}} history={past}/>}</RemoteStatus>
 <div ref={anchor}/>
 </>}
 <RemoteStatus request={roster}>
 {roster.result&&(tab==='试算记录'?<article className="paper pc-card">
 <h2>本月写入记录</h2><p>按提交时间倒序，展示最近 100 批。记录只保留实际写入的人员。</p>
 {roster.result.runs.map(x=><div className="pc-log" key={x.id}><FileClock/><div><b>{x.reason}</b><p>{x.actor} · {x.createdAt} · {x.count} 人</p></div>
 <button className="link" disabled={busy} onClick={()=>attempt(async()=>{inspect(await api(url+'/run?id='+x.id));window.scrollTo(0,0)})}>查看留档</button></div>)}
 {!roster.result.runs.length&&<div className="empty">该月尚未写入试算结果</div>}</article>:roster.result.locked?<div className="paper pc-card">该月已锁定，仍可查阅历史试算记录。</div>:enabled&&<>
 <article className="paper">
  <div className="pc-section pc-roster"><h2>选择员工</h2><span>受保护的工资单不能由方案覆盖</span></div>
  <div className="tools">
   <label className="query"><Search/><input type="search" aria-label="搜索试算员工" placeholder="姓名、工号、部门" value={q} onChange={e=>search(e.target.value)}/></label>
   <select aria-label="试算部门" value={dept} onChange={e=>unit(e.target.value)}><option value="">全部部门</option>{departments.map(x=><option key={x}>{x}</option>)}</select>
   <select aria-label="名单状态" value={mode} onChange={e=>setMode(e.target.value)}>{['全部','可试算','已选','受保护'].map(k=><option key={k}>{k}</option>)}</select>
  </div>
  <div className="pay-batch">
   <label className="pay-check"><input type="checkbox" disabled={!included.length||busy} checked={every} onChange={e=>select(e.target.checked?[...new Set([...selected,...included])]:selected.filter(x=>!included.includes(x)))}/>全选当前筛选内可试算人员（{included.length}）</label>
   <strong>共选 {selected.length} 人</strong>
   {selected.length>0&&<button className="link" onClick={()=>select([])}>清空选择</button>}
   <button className="act primary" disabled={busy||unavailable||!selected.length} onClick={calculate}><Calculator/>{busy?'正在核对…':'开始试算'}</button>
  </div>
  {unavailable&&<p className="pc-issue pc-roster" role="alert">名单或工资状态已变更，请清空并重选。</p>}
  <WorkspaceTable rows={scope} cols={cols} key={q+dept+mode+month} caption="当月试算名单"/>
 </article></>)}
 </RemoteStatus>
 {err&&<p role="alert" className="err">{err}</p>}
 {editing&&<EditPlan {...{api,save}} initial={editing} close={()=>edit(null)}/>}
 {history&&<HistoryView record={history} close={()=>past(null)} restore={x=>{past(null);edit(x)}}/>}
 </section>
}
