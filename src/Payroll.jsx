import {deferred} from './defer'
import {StatementDelta} from './PayComparison'
const PayVariance=deferred(()=>import('./PayVariance'))
const PayPlans=deferred(()=>import('./PayPlans'))
import PayrollImport from './PayrollImport'
import React,{useState} from 'react'
import {Plus,Eye,EyeOff,Download,Search,Send,Wallet,Lock,MessageCircle,FileCheck,ChevronRight,FileSpreadsheet,ArrowRight,Upload,Calculator} from 'lucide-react'
import {useRemote} from './remote'
import {Modal,RemoteStatus} from './ui'
import {download,money,person} from './shared'
import {fen,yuan,computePay,editablePay,payAdditions,payDeductions,paySide,payLabel}from'../shared/pay'
import {Tag,WorkspaceTable,exportRows}from'./Table'
import './payroll.css'

const sum=(rows,get)=>money(yuan(rows.reduce((n,x)=>n+fen(get(x)),0)))
const cash=v=>money(v)
const visibility='qh.hidePayroll'
function currentMask(){
 try{return sessionStorage.getItem(visibility)==='1'}catch{return false}
}
export default function Payroll({data:d,initialFilter,open,selectRange,go,notify,api,refresh}){
 const admin=d.user.role==='admin',me=d.user.employeeId
 const [q,search]=useState(initialFilter?.q||''),[filter,setFilter]=useState(initialFilter?.status||''),[dept,setDept]=useState(''),[masked,mask]=useState(currentMask)
 function toggleMask(){
  mask(!masked)
  check([])
  try{sessionStorage.setItem(visibility,masked?'0':'1')}catch{/* retain only in component state */}
 }
 const [selected,check]=useState([]),[exporting,setExport]=useState(false)
 const [importing,setImport]=useState(!!initialFilter?.importing)
 const [planning,setPlanning]=useState(!!initialFilter?.planning)
 const [variance,setVariance]=useState(!!initialFilter?.variance)
 const current=d.range||d.today.slice(0,7)
 if(admin&&variance&&!masked)return <PayVariance data={d} {...{api,open,notify,refresh}} current={initialFilter?.month||current} back={()=>setVariance(false)}/>
 if(admin&&planning&&!masked)return <PayPlans data={d} {...{api,go,notify,current,refresh}} back={()=>setPlanning(false)}/>
 if(admin&&importing&&!masked)return <PayrollImport data={d} {...{api,go,notify,current,refresh,open}} back={()=>setImport(false)}/>
 const people=new Map(d.employees.map(x=>[x.id,x]))
 const employee=x=>people.get(x.employeeId)||{}
 const display=(v)=>masked?'••••••':cash(v)
 const rows=d.payroll.filter(x=>{
   if(x.status==='已作废'&&filter!=='已作废')return false
   const e=employee(x)
   if(initialFilter?.employeeId&&q===initialFilter.q&&x.employeeId!==initialFilter.employeeId)return false
   return (!dept||dept===e.department)&&(!filter||filter===x.status||filter===x.receipt||filter==='待更正'&&x.pendingCorrection||filter==='我的'&&x.employeeId===me)&&[e.code,e.name,e.department,x.issueCode,x.issueName,x.month,x.status,x.receipt].join(' ').toLowerCase().includes(q.trim().toLowerCase())
 })
 const drafts=rows.filter(x=>x.status==='草稿'),published=rows.filter(x=>x.status==='已发布'),unanswered=published.filter(x=>x.receipt==='有疑问')
 const ids=drafts.filter(x=>selected.includes(x.id)).map(x=>x.id)
 const all=drafts.length&&ids.length===drafts.length
 const cols=[
 ...(admin?[['选择',r=>r.id,(_,r)=>r.status==='草稿'?<input disabled={masked} className="pay-checkbox" aria-label={'选择 '+employee(r).code+' '+r.month} type="checkbox" checked={ids.includes(r.id)} onChange={e=>check(e.target.checked?[...ids,r.id]:ids.filter(x=>x!==r.id))}/>:<Lock size={14} color="#8790aa" aria-label="已发布"/>]]:[]),
 ['工资月份','month',v=><span className="pay-month">{v}{d.lockedMonths.includes(v)&&<Lock size={13} aria-label="已锁定"/>}</span>],
 ['员工',r=>employee(r).name,(v,r)=><button className="person" disabled={masked} onClick={()=>open('employees',employee(r))}>{v}<small>{employee(r).code}</small></button>],
 ['基本工资','base',display],['增发','bonus',display],['扣减','deduction',display],
 ['合计','total',v=><strong className="pay-net">{display(v)}</strong>],
 ['状态','status',(v,r)=><span className="pay-state"><Tag>{v}</Tag><small>{r.pendingCorrection?'更正待复核':r.issue>1?'第 '+r.issue+' 版':''}</small></span>],
 ['员工回执','receipt',v=>v?<Tag>{v}</Tag>:'—']]
 const exportCols=[['工号',r=>employee(r).code],['部门',r=>employee(r).department],...cols.filter(c=>c[0]!=='选择'),['发布版本','issue'],['发布时间','issuedAt'],['发布时姓名','issueName'],['发布时工号','issueCode'],['发布时部门','issueDepartment']]
 async function exportSlips(){
  if(masked||exporting)return
  setExport(true)
  try{
   await api('exports/payroll',{rows:rows.map(({id,employeeId,version,issue,receipt})=>({id,version,issue,receipt,employeeVersion:people.get(employeeId)?.version}))})
   exportRows('工资单-'+(d.range||'近期'),rows,exportCols)
   notify('已导出 '+rows.length+' 份工资记录，请妥善保管')
  }catch(e){notify(e.message)}finally{setExport(false)}
 }
 const metrics=[['当前筛选',rows.length+' 份'],[admin?'工资草稿':'待确认',admin?drafts.length:rows.filter(x=>x.receipt?.includes('确认')&&x.receipt!=='已确认').length],['有疑问',unanswered.length],['已发布',published.length+' 份'],['已发布合计',masked?'••••••':sum(published,r=>r.total)]]
 function reset(set){return event=>{set(event.target.value);check([])}}
 return <section className="work pay-page">
 <div className="workhead">
 <div><h1>薪酬管理</h1><p>{admin?'核对工资、发布工资单和跟进疑问。发布后仅本人及管理员可查看。':'仅显示本人已发布的工资单，可确认收悉或提交疑问。'}</p></div>
 <div className="buttons">
  <button className="act" aria-label={masked?'显示金额':'隐藏金额'} title={masked?'显示金额':'隐藏金额'} onClick={toggleMask}>{masked?<Eye/>:<EyeOff/>}</button>
  <button className="act" disabled={!rows.length||masked||exporting} title={masked?'请先显示金额再导出':'导出当前筛选结果'} onClick={exportSlips}><Download/>导出</button>
  {admin&&<>
   <button className="act" disabled={masked} onClick={()=>{check([]);setPlanning(true)}}><Calculator/>薪酬试算</button>
   <button className="act" disabled={masked} title={masked?'请先显示金额':'导入本月增发与扣减金额'} onClick={()=>{check([]);setImport(true)}}><Upload/>导入变量</button>
   <button disabled={masked} className="act" onClick={()=>open('drafts',{month:current})}><FileSpreadsheet/>批量生成</button>
   <button disabled={masked} className="act primary" onClick={()=>open('payroll',{month:current})}><Plus/>新增工资单</button>
  </>}
 </div></div>
 {masked&&<p className="hint" role="status">本页金额已隐藏。查看明细、编辑和导出前请先显示金额。其他页面仍按各自权限显示。</p>}
 <div className="paper pay-overview">{metrics.map(([k,v])=><div key={k}><small>{k}</small><b>{v}</b></div>)}</div>
 <div className="paper">
 <div className="tools">
 <label className="query"><Search size={15}/><input type="search" value={q} onChange={reset(search)} placeholder="搜索当前列表" aria-label="搜索当前列表"/></label>
 <select aria-label="分类筛选" value={d.range||''} onChange={reset(selectRange)}>
 <option value="">最近 3 个工资月</option>{d.periods.map(x=><option key={x} value={x}>{x}{d.lockedMonths.includes(x)?' · 已锁定':''}</option>)}
 </select>
 {admin&&<select aria-label="部门筛选" value={dept} onChange={reset(setDept)}><option value="">全部部门</option>{d.departments.map(x=><option key={x.id}>{x.name}</option>)}</select>}
 <select aria-label="状态筛选" value={filter} onChange={reset(setFilter)}><option value="">全部状态</option>
 {[...(admin?['草稿','已发布','待更正','已作废','我的']:[]),'待确认','有疑问','待重新确认','已确认'].map(k=><option key={k} value={k}>{k==='我的'?'仅看本人':k}</option>)}</select>
 {admin&&<button disabled={masked} className="link" onClick={()=>{check([]);setVariance(true)}}>变动核对 <ChevronRight size={14}/></button>}
 {admin&&<button disabled={masked} className="link" onClick={()=>go('月结管理',d.range?{month:d.range}:{})}>月结管理 <ChevronRight size={14}/></button>}
 </div>
 {admin&&drafts.length>0&&<div className="pay-batch">
  <label className="pay-check"><input type="checkbox" disabled={masked} checked={!!all} onChange={e=>check(e.target.checked?drafts.map(x=>x.id):[])}/>全选筛选内草稿（{drafts.length}）</label>
  <span>{d.settings.dualPay?'已开启双人核薪':'发布前请核对人员和薪资项目'}</span>
  <button className="act" disabled={!ids.length||masked} onClick={()=>open('payBatch',{ids})}><Send/>批量发布{ids.length?'（'+ids.length+'）':''}</button>
 </div>}
 <WorkspaceTable key={[d.range,q,filter,dept].join('|')} {...{rows,cols}} action={r=><div className="rowActions"><button disabled={masked} onClick={()=>open('payroll',r)}>
 {admin&&r.status==='草稿'?'编辑':'查看'}</button>
 {r.receipt==='有疑问'&&admin&&r.employeeId!==me&&<button disabled={masked} onClick={()=>open('payroll',r)}>回复</button>}
 </div>}/>
 </div>
 {admin&&<p className="pay-explain">合计为基本工资加增发、减扣减。本系统不会自动代缴税费、办理社保或向银行转账。</p>}
 </section>
}
function DraftBatch({data:d,modal,close,api,refresh,notify}){
 const [month,setMonth]=useState(modal.row.month||d.today.slice(0,7)),[department,choose]=useState(''),[busy,wait]=useState(false),[err,error]=useState('')
 const preview=useRemote(month?'payroll/drafts?'+new URLSearchParams({month,department}):null,d.revision)
 const rows=preview.result?.list
 async function submit(){
  if(!rows?.length||busy)return
  wait(true)
  try{
   const out=await api('drafts',{month,department,token:preview.result.token})
   close()
   try{await refresh();notify('已生成 '+out.count+' 份草稿，未对员工发布')}catch{notify('已生成，请刷新核对')}
  }catch(e){error(e.message);if(e.status===409)preview.retry()}finally{wait(false)}
 }
 return <Modal title="批量生成工资草稿" onSubmit={submit} error={err} {...{close,busy}} actions={<button className="act primary" disabled={busy||!rows?.length}>生成草稿</button>}>
 <label>工资月份<input type="month" required value={month} onChange={e=>{setMonth(e.target.value);error('')}}/></label>
 <label>部门<select value={department} onChange={e=>{choose(e.target.value);error('')}}><option value="">全部部门</option>{d.departments.map(x=><option key={x.id}>{x.name}</option>)}</select></label>
 <div className="wide"><RemoteStatus request={preview}>
 {rows&&<>
 <p className="hint">本次新增 {rows.length} 份，基本工资合计 {sum(rows,x=>x.base)}。已跳过已有工资单（含作废）、未入职及该月前已离职员工。作废后如需重建，请单独新增工资单。</p>
 <div className="pay-review-table">{rows.map(r=><div key={r.id}><span>{r.code} · {r.name}</span><b>{money(r.base)}</b><small>{r.warning}</small></div>)}</div>
 </>}
 </RemoteStatus></div>
 <p className="wide pay-explain">优先使用当月末最后登记的基本工资，缺失时参考当前档案。请另行核对入离职折算、绩效、缺勤、税费与社保。</p>
 </Modal>
}
function Publish({modal,api,notify,refresh,close}){
 const {ids,importId}=modal.row
 const [busy,wait]=useState(false),[preview,set]=useState(null),[reason,note]=useState(''),[err,error]=useState('')
 async function prepare(){
   wait(true);error('')
   try{set(await api('payroll/preview',{ids,importId}))}catch(e){error(e.message)}finally{wait(false)}
 }
 React.useEffect(()=>{prepare()},[])
 async function commit(){
   if(!preview||busy||!confirm('确认发布 '+preview.summary.count+' 份工资单？员工将可查看，后续变更需要更正重发。'))return
   wait(true)
   try{
     const out=await api('payroll/publish',{ids,importId,token:preview.token,reason})
     close()
     try{await refresh();notify(out.month+' 已发布 '+out.count+' 份工资单')}catch{notify('已发布，请刷新列表核对')}
   }catch(e){error(e.message);set(null)}finally{wait(false)}
 }
 const s=preview?.summary
 return <Modal title="批量发布核对" {...{busy,close,error:err}} onSubmit={commit}
 actions={preview?<button className="act primary" disabled={busy||!reason.trim()}>确认发布</button>:<button className="act" type="button" disabled={busy} onClick={prepare}>重新预览</button>}>
 {preview?<><div className="wide hint">{importId&&<>导入批次 {importId}<br/></>}{s.month} · 共 {s.count} 份 · 合计 {money(yuan(s.total))}<br/>基本工资 {money(yuan(s.base))}　增发 {money(yuan(s.bonus))}　扣减 {money(yuan(s.deduction))}</div>
 {preview.selected.some(x=>x.warning)&&<div className="wide fl-alert hint">有 {preview.selected.filter(x=>x.warning).length} 份工资单需重点核对，已排在前面。请核实计件、福利等差异并填写处理依据。</div>}
 <div className="wide pay-review-table">{[...preview.selected].sort((a,b)=>Number(!!b.warning)-Number(!!a.warning)).map(x=><div key={x.id}><span>{x.code} · {x.name} · {x.department}</span><b>{money(x.total)}</b>{x.warning&&<small>{x.warning}</small>}</div>)}</div>
 <label className="wide">核对说明<textarea required rows={2} maxLength={1000} placeholder="仅管理员可见，请说明本批核对结果，不填写他人隐私" value={reason} onChange={e=>note(e.target.value)}/></label></>:<p className="wide">{busy?'核对选中的草稿…':'未发布任何一份工资单。请重新预览并核实变更。'}</p>}
 </Modal>
}
const options=[...payAdditions,...payDeductions]
function Lines({r,set,locked}){
 const rows=r.components||[]
 const [direction,explainDirection]=useState('')
 function patch(i,item){set({components:rows.map((x,j)=>i===j?{...x,...item}:x)})}
 function nameLine(i,label){
   const side=paySide(label)
   explainDirection(side&&side!==rows[i].side?'已将第 '+(i+1)+' 项“'+label.trim()+'”切换为'+(side==='minus'?'扣减':'增发')+'。请核对重算后的合计。':'')
   patch(i,side?{label,side}:{label})
 }
 function normalize(i){
   const line=rows[i],standard=payLabel(line.label)
   if(standard&&standard!==line.label){
     patch(i,{label:standard})
     explainDirection('第 '+(i+1)+' 项将使用标准名称“'+standard+'”。请核实方向和金额。')
   }
 }
 function add(){set({components:[...rows,{label:'',side:'plus',amount:''}]})}
 return <section className="wide pay-lines">
 <div><strong>工资明细</strong>{!locked&&<button type="button" className="link" disabled={rows.length>=40} onClick={add}>＋ 添加项目</button>}</div>
 <datalist id="pay-fields">{options.map(label=><option key={label}>{label}</option>)}</datalist>
 {rows.map((v,i)=>locked?<dl key={i} className="pay-line-read"><dt>{v.label}</dt><dd>{v.side==='plus'?'+':'−'} {money(v.amount)}</dd></dl>:<div className="pay-line" key={i}>
 <input list="pay-fields" value={v.label} placeholder="如加班费" aria-label={'项目名称 '+(i+1)} required maxLength={32} onChange={e=>nameLine(i,e.target.value)} onBlur={()=>normalize(i)}/>
 <select aria-label={'增减方向 '+(i+1)} value={v.side} onChange={e=>{explainDirection('已手动调整第 '+(i+1)+' 项增减方向，请核对重算后的合计。');patch(i,{side:e.target.value})}}><option value="plus">增发</option><option value="minus">扣减</option></select>
 <input aria-label={'项目金额 '+(i+1)} placeholder="金额" type="number" required min="0" max="1000000000" step=".01" value={v.amount} onChange={e=>patch(i,{amount:e.target.value})}/>
 <button type="button" className="link" onClick={()=>{explainDirection('');set({components:rows.filter((_,j)=>j!==i)})}}>移除</button>
 </div>)}
 {!locked&&direction&&<div className="close-notes" role="status">{direction}</div>}
 {!rows.length&&<p>{locked?'没有附加明细':'新增项目将计入合计，请勿重复登记在增发或扣减中。'}</p>}
 </section>
}
function Archive({history}){
 if(!history?.length)return null
 return <details className="wide pay-activity"><summary>发布与反馈记录（{history.length}）</summary>
 {history.map((x,i)=><article className="pay-activity" key={i}><b>{x.action}</b>　{x.actor} · {x.createdAt}
 {x.reason&&<p>{x.reason}</p>}
 {x.after?.total!=null&&<details><summary>{x.before?.total!=null&&x.before.total!==x.after.total?money(x.before.total)+' → ':''}{money(x.after.total)} · 查看明细</summary>
 <p>基本工资 {money(x.after.base)}　增发 {money(x.after.bonus)}　扣减 {money(x.after.deduction)}</p>
 {x.after.components?.map(c=><p key={c.label}>{c.label} {c.side==='plus'?'+':'−'}{money(c.amount)}</p>)}
 {x.before?.total!=null&&<p>变更前　基本工资 {money(x.before.base)}　增发 {money(x.before.bonus)}　扣减 {money(x.before.deduction)}</p>}
 </details>}</article>)}</details>
}
function Reference({refData}){
 if(refData.error)return <div className="wide fl-alert hint">{refData.error}</div>
 const x=refData.result
 if(!x)return null
 return <div className="wide hint">
 <strong>核对参考</strong>　考勤 {(x.workedMinutes/60).toFixed(2)} 小时 · 请假 {x.leave} 天 · 已批加班 {x.ot} 小时
 <p>异常 {x.abnormal} 人日 · 待审批 {x.pending} 条 · 本月核对报工及旧账 {x.pieces} 笔 {money(x.pieceValue)}</p>
 {x.benefit?.own!=null&&<p>社保与福利 · 个人 {money(yuan(x.benefit.own))}　单位 {money(yuan(x.benefit.company))} · {x.benefit.status} · 按当前保存的工资单对账</p>}
 {x.flags?.length>0&&<p className="fl-warn">{x.flags.join(' · ')}</p>}
 {x.pieceDetail?.posting&&<div className="pw-pay-ref">
 已导入计件工资 {money(yuan(x.pieceDetail.posting.cents))} · 批次 {x.pieceDetail.posting.batchId}
 {(x.pieceDetail.posting.slipStatus==='已作废'||x.pieceDetail.posting.componentCents!==x.pieceDetail.posting.cents)&&<b>原单已作废或项目已变动，请核实。勿重复计入。</b>}
 </div>}
 {x.pieces>0&&x.pieceDetail&&<details><summary>查看计价依据（含旧台账 {x.pieceDetail.legacy} 笔）</summary>
 {x.pieceDetail.lines.map((r,i)=><p key={i}>{r.due} · {r.reference||'旧台账'} · {r.title}<br/>{r.units} {r.unit} × {money(r.price)} = {money(yuan(r.cents))} · {r.status}</p>)}
 {x.pieces>100&&<p>仅列前 100 单，全部请在计件记录核对。</p>}</details>}
 {(x.joined||x.left)&&<p className="fl-warn">月内{x.joined?'入职':''}{x.left?'离职':''}，请核实折算。</p>}
 <p>仅作参考，未自动增减金额。</p>
 </div>
}
export function PayrollEditor(props){
 const k=props.modal.key
 if(k==='drafts')return <DraftBatch {...props}/>
 if(k==='payBatch')return <Publish {...props}/>
 return <Slip {...props}/>
}
function Slip({data:d,modal,notify,refresh,api,close}){
 const detail=modal.extra||{}
 const [rules]=useState(()=>({dual:detail.dualPay??d.settings.dualPay,version:detail.slip?.settingsVersion??d.settings.version}))
 const [voiding,showVoid]=useState(false)
 const dualPay=rules.dual
 const [r,set]=useState(()=>({month:d.today.slice(0,7),status:'草稿',bonus:0,deduction:0,components:[],...(!modal.row.id&&modal.row.employeeId?{base:person(d,modal.row.employeeId).salary??'',employeeVersion:person(d,modal.row.employeeId).version}:{}),...modal.row,settingsVersion:rules.version}))
 const [q,search]=useState(''),[err,error]=useState(''),[reason,note]=useState(''),[busy,wait]=useState(false),[fix,edit]=useState(false)
 const existing=!!r.id,admin=d.user.role==='admin',issued=modal.row.status==='已发布'
 const voided=modal.row.status==='已作废'
 const locked=voided||voiding||!admin||issued&&!fix,monthClosed=d.lockedMonths.includes(r.month)
 const own=r.employeeId===d.user.employeeId
 const e=person(d,r.employeeId)
 const proposal=detail.proposal
 const [verified,ackSource]=useState('')
 const refData=useRemote(admin&&(!locked||!!proposal)&&e.id&&r.month?'payroll/reference?'+new URLSearchParams({month:r.month,employeeId:e.id}):null,d.revision)
 const needSourceAck=!!(issued&&refData.result&&(proposal?.sourceChanged||detail.token?.split('.')[1]!==refData.result.sourceToken))
 const persons=d.employees.filter(x=>x.id===r.employeeId||((x.status!=='离职'||x.exitDate)&&[x.code,x.name,x.department].join(' ').toLowerCase().includes(q.trim().toLowerCase())))
 function patch(item){set({...r,...item});error('')}
 function changePerson(employeeId){
   const target=person(d,employeeId)
   note('')
   patch({employeeId,employeeVersion:target?.version,base:target?.salary??'',bonus:0,deduction:0,components:[],status:'草稿'})
 }
 let computed,calculationError
 try{computed=computePay(r)}catch(e){calculationError=e.message}
 function amount(key,label,required=false){
  if(locked)return <label className="pay-read-amount"><span>{label}</span>
    <span className="pay-read-number"><span aria-hidden="true">{key==='deduction'?'− ':key==='bonus'?'+ ':''}¥</span>
    <input readOnly aria-label={label} value={r[key]??''} size={Math.min(16,Math.max(2,String(r[key]??'').length))}/></span></label>
  return <label>{label}<input type="number" min="0" step=".01" disabled={locked} required={required} value={r[key]??''} onChange={ev=>patch({[key]:ev.target.value})}/></label>
 }
 async function send(mode){
   if(busy)return
   if(mode==='void'){
     if(!reason.trim()){error('请填写作废原因');return}
     if(!window.confirm('确认作废 '+e.code+' · '+e.name+' '+r.month+' 的工资单？原始数据和原因将留档。'+(issued?'系统会通知本人，作废操作不涉及资金退回。':'')))return
     wait(true)
     try{
       await api('payroll/void',{id:r.id,token:detail.token,reason})
       close()
       try{await refresh();notify('工资单已作废，可通过状态筛选查阅')}catch{notify('已作废，请刷新核对')}
     }catch(e){error(e.message)}finally{wait(false)}
     return
   }
   const isSave=mode==='save'||mode==='correct'
   if(isSave&&calculationError){error(calculationError);return}
   if(mode==='correct'&&!reason.trim()){error('请填写更正原因');return}
   if(['有疑问','回复','通过','驳回','撤回'].includes(mode)&&!reason.trim()){error('请填写处理说明');return}
   if(isSave&&r.status==='已发布'&&!refData.result){error(refData.error||'正在读取关联数据，请稍后核对');refData.retry();return}
   if(isSave&&r.status==='已发布'&&!window.confirm((refData.result?.flags?.length?refData.result.flags.join(' · ')+'。请核实后再发布。\n':'')+(fix?(dualPay?'确认提交更正并等待另一名管理员复核？':'确认以新版本重新发布并通知员工？历史版本会保留。'):'确认向 '+e.name+'（'+e.code+'）发布 '+r.month+' 的工资单，合计 '+money(computed.total)+'？')))return
   if(mode==='通过'&&!refData.result){error('请先读取最新核对参考');refData.retry();return}
   if((mode==='通过'||mode==='correct')&&needSourceAck&&verified!==refData.result.sourceToken){error('请先核实工资与最新核对参考');return}
   if(mode==='通过'&&!confirm('确认通过更正并将新金额发布给员工？'))return
   wait(true)
   const proposalAction=['通过','驳回','撤回'].includes(mode)
   const endpoint=mode==='save'?'save':mode==='correct'?'payroll/correct':proposalAction?'payroll/reviewCorrection':'payroll/respond'
   const body=mode==='save'?{key:'payroll',row:{...r,sourceToken:refData.result?.sourceToken}}:{id:r.id,token:detail.token,...(fix?{row:{...r,sourceToken:refData.result?.sourceToken},reason,checkedSource:!!verified&&verified===refData.result?.sourceToken}:proposalAction?{action:mode,reason,sourceToken:refData.result?.sourceToken,checkedSource:!!verified&&verified===refData.result?.sourceToken}:{action:mode,note:reason})}
   try{
     const result=await api(endpoint,body)
     close()
     try{await refresh();notify(isSave?result.pending?'已提交更正，等待另一名管理员复核':r.status==='已发布'?'工资单已发布':'工资草稿已保存':mode==='有疑问'?'已反馈，请等待管理员回复':mode==='已确认'?'已确认收悉':mode==='回复'?'已答复员工':'已'+mode+'更正提案')}
     catch{notify('已处理，请刷新核对最新状态')}
   }catch(e){error(e.message);if(e.status===409)refData.retry()}finally{wait(false)}
 }
 const canRespond=issued&&own&&detail.receipt!=='有疑问'
 const canWithdraw=issued&&own&&detail.receipt==='有疑问'
 const canVoid=admin&&existing&&!monthClosed&&!proposal&&!voided&&(!issued||!own&&detail.receipt!=='有疑问'&&(!dualPay||!detail.ownEntry))
 const canReply=admin&&!own&&issued&&detail.receipt==='有疑问'
 const canCorrect=issued&&admin&&!monthClosed&&!proposal&&(!own||dualPay)
 const proposalOwner=proposal?.authorId===d.user.employeeId
 const proposeResponse=!!proposal&&(proposalOwner||!own)
 const showNote=voiding||fix||canRespond||canReply||proposeResponse
 const action=(method,label,style='')=><button type="button" className={'act '+style} disabled={busy} onClick={()=>send(method)}>{label}</button>
 const title=voiding?'作废工资单':voided?'已作废 · '+r.month:fix?'工资更正':issued?'工资单 · '+r.month:existing?'编辑工资草稿':'新增工资单'
 const actions=voiding?<><button className="act" type="button" onClick={()=>{showVoid(false);error('');note('')}} disabled={busy}>返回核对</button>{action('void','确认作废','pay-void')}</>:locked?canRespond||canWithdraw||canReply||canCorrect||proposeResponse?<>
 {canWithdraw&&action('已确认','撤回疑问并确认收悉')}
 {canCorrect&&<button className="act" type="button" disabled={busy} onClick={()=>{edit(true);note('');error('')}}>更正重发</button>}
 {canRespond&&<>{action('有疑问','反馈疑问')}{detail.receipt!=='已确认'&&action('已确认','确认收悉','primary')}</>}
 {canReply&&action('回复','回复员工','primary')}
 {proposeResponse&&(proposalOwner?action('撤回','撤回提案'):<>{action('驳回','驳回更正')}{action('通过','复核重发','primary')}</>)}
 </>:null:<button disabled={busy||monthClosed} className="act primary">{fix?dualPay?'提交更正':'确认重发':'保存'}</button>
 return <Modal title={title} error={err} {...{busy,close,actions}} onSubmit={locked?undefined:()=>send(fix?'correct':'save')} className="pay-editor">
 {!existing&&<label className="wide">查找人员<input type="search" value={q} placeholder="按姓名、工号或部门缩小下方选项" onChange={ev=>{search(ev.target.value);changePerson('')}}/></label>}
 {(issued||voided||voiding)?<div className="wide fl-owner pay-slip-owner"><div><strong>{detail.issueName||e.name} <small>{detail.issueCode||e.code}</small></strong><span>{detail.issueDepartment||e.department} · 第 {detail.issue} 版<time>{detail.issuedAt?.slice(0,16)||'历史工资单'}</time></span></div><Tag>{detail.receipt}</Tag></div>:
 <label className="wide">员工<select required disabled={existing} value={r.employeeId||''} onChange={ev=>changePerson(ev.target.value)}>
 <option value="">请选择员工</option>{persons.map(x=><option key={x.id} value={x.id}>{x.name} · {x.code} · {x.department}{x.status==='离职'?'（已离职）':''}</option>)}
 </select></label>}
 {!issued&&!voiding&&!voided&&<label>工资月份<input type="month" value={r.month} disabled={!!detail.monthBinding} required onChange={ev=>patch({month:ev.target.value})}/></label>}
 {!issued&&!voiding&&!voided&&<label>状态<select value={r.status} disabled={locked} onChange={ev=>patch({status:ev.target.value})}><option>草稿</option><option>已发布</option></select></label>}
 {!issued&&!voiding&&!voided&&detail.monthBinding&&<p className="wide hint">{detail.monthBinding}。</p>}
 {monthClosed&&<p className="wide hint">该月已锁定。金额变更需管理员先在月结管理中重新开放。</p>}
 {!locked&&dualPay&&<p className="wide hint">已开启双人核薪。更改金额后请保存草稿，由另一位管理员核对并发布。已发布单据的更正也需复核。</p>}
 {locked?<div className="wide pay-read-lines">
 {amount('base','基本工资')}{amount('bonus','增发（其他）')}{amount('deduction','扣减（其他）')}
 </div>:<>{amount('base','基本工资',true)}
 {amount('bonus','增发（其他）')}{amount('deduction','扣减（其他）')}</>}
 {(!locked||r.components?.length>0)&&<Lines r={r} set={patch} locked={locked}/>}
 <section className="wide pay-total">
 <div><span>合计</span><b>{computed?money(computed.total):locked&&detail.published?money(detail.published.total):'—'}</b></div>
 {computed&&<span>增发共 {money(computed.bonus)}　扣减共 {money(computed.deduction)}</span>}
 {fix&&computed&&<p>原合计 {money(detail.published.total)}　差额 {money(yuan(fen(computed.total)-fen(detail.published.total)))}</p>}
 </section>
 {calculationError&&(locked||r.components?.every(x=>x.label&&x.amount!==''))&&<p className="wide fl-warn" role="status">{locked?'原始记录需核实 · ':''}{calculationError}</p>}
 {issued&&!voiding&&!fix&&<StatementDelta value={detail.comparison} month={r.month}/>}
 {(!locked||proposal)&&<Reference refData={refData}/>}
 {needSourceAck&&<div className="wide hint fl-warn"><p>关联依据有变化，或原提案没有留存参考。请重新核对工资与最新数据，必要时调整或退回更正。</p>
 {(fix||!proposalOwner&&!own)&&<label className="pay-check"><input type="checkbox" disabled={!refData.result} checked={!!verified&&verified===refData.result?.sourceToken} onChange={e=>ackSource(e.target.checked?refData.result.sourceToken:'')}/>已核实最新依据与更正明细</label>}</div>}
 {!locked&&<p className="wide pay-explain">税费与社保请使用企业核定金额，系统只汇总已录项目。发布工资单不会触发银行付款。</p>}
 {issued&&<div className="wide pay-explain">{detail.issuer&&<p>发布人　{detail.issuer}</p>}{detail.question&&<p>员工疑问　{detail.question}</p>}{detail.answer&&<p>处理意见　{detail.answer}</p>}{own&&<p>“确认收悉”仅记录已核对本版工资单。有疑问时仍可反馈。</p>}</div>}
 {proposal&&<section className="wide hint"><strong>{proposal.author} 的更正提案</strong><p>{proposal.reason}</p>
 <p>基本工资 {money(proposal.proposed.base)}　增发 {money(proposal.proposed.bonus)}　扣减 {money(proposal.proposed.deduction)}</p>
 {proposal.proposed.components.map(x=><p key={x.label}>{x.label}　{x.side==='minus'?'−':'+'}{money(x.amount)}</p>)}
 <strong>更正后 {money(proposal.proposed.total)}</strong></section>}
 <Archive history={detail.history}/>
 {canVoid&&!fix&&!voiding&&<details className="wide pay-activity"><summary>作废单据</summary><p>作废后不再计入工资和月结，保留原始记录。{issued?'员工会收到作废通知。':'原草稿未向员工发布。'}</p><button className="act pay-void" type="button" disabled={busy} onClick={()=>{showVoid(true);note('');error('')}}>作废这张工资单</button></details>}
 {voided&&<p className="wide hint">已作废，不计入月结。需要重新制单时请在列表选择新增工资单，历史仍会保留。</p>}
 {voiding&&<p className="wide hint">请核对员工、月份和金额。系统不会执行资金退回。作废后需重新制单。</p>}
 {showNote&&<label className="wide">{voiding?'作废原因':fix?'更正原因':proposeResponse?'复核或撤回说明':canReply?'处理意见':'反馈说明'}
 <textarea rows={2} maxLength={1000} value={reason} onChange={ev=>{note(ev.target.value);error('')}} placeholder={!voiding&&canRespond?'反馈疑问时请填写，确认收悉可留空':'请说明依据，结果将留档'}/></label>}
 </Modal>
}
