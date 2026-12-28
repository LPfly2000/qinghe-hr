import {useViewState} from './PageMemory'
import React,{useState} from 'react'
import {Lock,LockOpen,FileDown,CheckCircle2,AlertCircle,Clock,ChevronRight,Search}from'lucide-react'
import {addDays,money} from './shared'
import {yuan}from'../shared/pay'
import {useRemote} from './remote'
import {RemoteStatus} from './ui'
import {WorkspaceTable,exportRows} from './Table'
import './payroll.css'
const linkedCols=[
 ['报工单数',x=>x.piece?.tickets??''],['计件入薪（元）',x=>x.piece?yuan(x.piece.cents):''],
 ['福利状态',x=>x.benefit?.status||''],['福利个人（元）',x=>x.benefit?.own!=null?yuan(x.benefit.own):''],
 ['福利单位（元）',x=>x.benefit?.company!=null?yuan(x.benefit.company):''],['对账结果',x=>x.benefit?.check||'']]
export default function Closing({data:d,go,open,refresh,api,notify,initialFilter}){
 const [month,setMonth]=useViewState('month',initialFilter?.month||addDays(d.today.slice(0,7)+'-01',-1).slice(0,7))
 const [q,search]=useViewState('query',''),[filter,choose]=useViewState('status',''),[draft,setDraft]=useState(null),[ack,setAck]=useState(false),[err,error]=useState(''),[busy,wait]=useState(false)
 const [compare,select]=useState(''),[exporting,setExport]=useState(false)
 const active=React.useRef(true)
 React.useEffect(()=>{active.current=true;return()=>{active.current=false}},[])
 const request=useRemote('closing?month='+month,d.revision)
 const v=request.result
 // Keep the typed note on a data refresh, but never reuse a lock note as
 // the rationale for reopening or after another lock/open cycle.
 const basis=v&&[v.month,v.version,v.locked].join('/')
 const reason=basis&&draft?.basis===basis?draft.text:''
 function input(text){setDraft(text?{basis,text}:null);error('')}
 const t=v?.totals||{}
 const reviewed=ack===v?.token
 const can=!busy&&v&&(v.locked||!v.blockers.length&&(!v.warnings.length||reviewed))&&!!reason.trim()
 const cols=[
 ['员工','name',(_,r)=><button className="person" onClick={()=>open('employees',r)}>{r.name}<small>{r.code}</small></button>],
 ['归集部门','department'],['工时',x=>(x.minutes/60).toFixed(2)],['已批加班',r=>(r.overtime100/100).toFixed(2)],
 ['请假天数','leave'],['缺卡','missing'],['已发工资',r=>r.paid?yuan(r.netFen):'',v=>v!==''?money(v):'—'],
 ['核对项',r=>r.flags.join(' · ')||'已检查',v=><span className="close-flags">{v}</span>],['部门依据','source']]
 const rows=v?.people.filter(x=>(!filter||filter==='异常'&&x.anomalies||filter==='工资'&&(x.paid&&!x.netFen||x.draft||x.unsettled||x.eligible&&!x.paid)||filter==='报工'&&x.piece||filter==='福利'&&x.benefit||filter==='待办'&&x.pending||filter==='提醒'&&x.flags.length)&&[x.name,x.code,x.department,x.flags.join(' ')].join(' ').toLowerCase().includes(q.trim().toLowerCase()))||[]
 function reset(value){select('');setMonth(value);search('');choose('');setAck(false);input('');error('')}
 async function checkedDownload(mode,title,list,columns,id){
  if(exporting||!list.length)return
  setExport(true)
  try{
   await api('closing/export',{mode,month,token:v.token,id,ids:list.map(r=>r.id)})
   if(!active.current)return
   exportRows(title,list,columns)
   notify('已导出 '+list.length+' 条记录，请妥善保管')
  }catch(e){
   if(active.current){
    notify(e.message)
    if([403,409].includes(e.status)){setAck(false);request.retry();refresh().catch(()=>{})}
   }
  }finally{setExport(false)}
 }
 async function commit(){
  if(!can||!window.confirm(v.locked?'重新开放后可更正工资、考勤、计件或福利，原结算快照将保留。确认继续？':'确认锁定 '+month+' 的工资、考勤、计件和福利？更正需先重新开放。'))return
  wait(true)
  try{
   const out=await api('closing',{month,token:v.token,lock:!v.locked,reason,acknowledge:reviewed})
   reset(month)
   try{await refresh();notify(month+(out.locked?' 已锁定':' 已重新开放'))}catch{notify('已完成，请刷新后核对')}
  }catch(e){error(e.message);if(e.status===409){request.retry();setAck(false)}}finally{wait(false)}
 }
 return <section className="work pay-close"><div className="workhead">
 <div><h1>月结管理</h1><p>核对考勤、计件、福利及工资，锁定后保留本次结算快照</p></div>
 <div className="buttons"><input type="month" aria-label="结算月份" disabled={busy} value={month} onChange={ev=>/^20\d\d-\d\d$/.test(ev.target.value)&&reset(ev.target.value)}/>
 <button className="act" disabled={!rows.length||exporting} onClick={()=>checkedDownload('current',month+'-月结核对单',[...rows],[['工号','code'],...cols,['迟到','late'],['早退','early'],['应到','scheduled'],['到岗','present'],['休息','rest'],['待处理','pending'],['回执','receipt'],...linkedCols])}><FileDown/>导出核对单</button></div>
 </div>
 <RemoteStatus request={request}>{v&&<>
 <div className="paper pay-overview">
 {[['已记录工时',(t.minutes/60).toFixed(2)],['考勤异常人日',t.anomalies],['未结审批',t.pending],['已发布单数',t.paid],['已发布合计',money(yuan(t.netFen))]].map(([k,val])=><div key={k}><small>{k}</small><b>{val}</b></div>)}
 </div>
 {(t.pieceTickets>0||t.benefitCount>0)&&<div className="paper close-links">
 {t.pieceTickets>0&&<button onClick={()=>{search('');choose('报工')}}><b>计件记录 · {t.pieceTickets} 单</b><span>已入薪 {t.piecePosted} 单，合计 {money(yuan(t.pieceCents))}</span><ChevronRight size={16}/></button>}
 {t.benefitCount>0&&<button onClick={()=>{search('');choose('福利')}}><b>社保与福利 · {t.benefitCount} 人</b><span>个人 {money(yuan(t.benefitOwn))}　单位 {money(yuan(t.benefitCompany))}</span><ChevronRight size={16}/></button>}
 </div>}
 <div className="close-grid">
 <article className="paper close-card"><h2>{v.locked?<Lock/>:v.blockers.length?<AlertCircle/>:<CheckCircle2/>}{v.locked?'已锁定 · 结算快照':v.blockers.length?'锁定前需要处理':'可进入月结'}</h2>
 {v.locked?<p>{v.actor} 于 {v.changedAt} 锁定<br/>{v.reason}</p>:v.blockers.map(x=><p key={x} className="fl-warn">{x}</p>)}
 {v.warnings.length>0&&<div className="close-notes"><strong>{v.locked?'锁定时的提醒':'请核实以下项目'}</strong>{v.warnings.map(x=><p key={x}>{x}</p>)}</div>}
 <div className="buttons close-jump">
 <button className="link" onClick={()=>go('考勤管理',{date:month+'-01',mode:'月度汇总'})}>核对考勤<ChevronRight/></button>
 <button className="link" onClick={()=>go('薪酬管理',{range:month})}>核对工资<ChevronRight/></button>
 <button className="link" onClick={()=>go('薪酬管理',{month,range:month,variance:true})}>变动核对<ChevronRight/></button>
 <button className="link" onClick={()=>go('业务应用',{app:'piece',month})}>核对报工<ChevronRight/></button>
 <button className="link" onClick={()=>go('业务应用',{app:'benefit',month})}>核对福利<ChevronRight/></button>
 <button className="link" onClick={()=>go('人力报表',{date:month+'-01'})}>人力报表<ChevronRight/></button>
 </div></article>
 <article className="paper close-card">
 <h2>{v.locked?<LockOpen/>:<Lock/>}{v.locked?'重新开放':'结算确认'}</h2>
 <p>{v.locked?'重新开放后会保留上次结算记录。员工确认和问题反馈一直可用。':'仅可锁定已经结束的月份。锁定后不能修改当月工资、考勤、计件或福利，也不能补交该月假勤。'}</p>
 <label>{v.locked?'开放原因':'核对说明'}<textarea maxLength={500} value={reason} disabled={busy} onChange={e=>input(e.target.value)} rows={2} placeholder={v.locked?'说明需要更正的事项':'例如缺卡已核对，外包人员由其他渠道结算'}/></label>
 {!v.locked&&v.warnings.length>0&&<label className="pay-check"><input type="checkbox" checked={reviewed} onChange={e=>setAck(e.target.checked?v.token:false)}/>已核对所有提醒，确认结算范围</label>}
 {err&&<p role="alert" className="err">{err}</p>}
 <div className="buttons"><button className="act primary" onClick={commit} disabled={!can}>{v.locked?'重新开放':'锁定本月'}</button>
 <button className="act" onClick={()=>{setAck(false);error('');request.retry()}} disabled={busy}>重新检查</button></div>
 </article></div>
 {v.pending.length>0&&<details className="paper close-card"><summary>查看未结申请（{v.pending.length}）</summary>
 {v.pending.map(x=><button className="close-open-request" key={x.id} onClick={()=>open('requests',x)}>{x.code} · {x.name}　{x.type}　{x.start}　{x.state}<ChevronRight/></button>)}
 </details>}
 <div className="paper close-list"><div className="tools">
 <label className="query"><Search size={16}/><input type="search" placeholder="搜索人员、部门或核对项" aria-label="搜索月结记录" value={q} onChange={e=>search(e.target.value)}/></label>
 <select aria-label="核对状态" value={filter} onChange={e=>choose(e.target.value)}><option value="">全部人员</option><option value="提醒">有提醒</option><option value="工资">核对工资</option><option value="异常">异常考勤</option><option value="待办">未结审批</option><option value="报工">有报工</option><option value="福利">核对福利</option></select>
 </div><WorkspaceTable rows={rows} cols={cols} key={month+q+filter} action={r=><div className="rowActions"><button onClick={()=>go('考勤管理',{date:month+'-01',mode:'月度汇总',employeeId:r.id})}>考勤</button>{r.piece&&<button onClick={()=>go('业务应用',{app:'piece',month,employeeId:r.id})}>报工</button>}{r.benefit&&<button onClick={()=>go('业务应用',{app:'benefit',month,employeeId:r.id})}>福利</button>}{r.payId&&<button onClick={()=>open('payroll',{id:r.payId})}>工资</button>}</div>}/>
 </div>
 <article className="paper close-card"><h2><Clock/>结算历史</h2>
 {compare&&<Compare {...{checkedDownload,exporting}} current={v} id={compare} close={()=>select('')} notify={notify}/>}
 {v.history.map((x,i)=><div className="pay-activity" key={i}><b>{x.action}</b>　{x.createdAt} · {x.actor}
 <p>{x.reason}　已发 {x.summary.paid} 份，共 {money(yuan(x.summary.netFen))}</p>
 {x.archiveId&&<button className="link" onClick={()=>select(x.archiveId)}>{compare===x.archiveId?'正在查看':'查看快照'} · 第 {x.version} 次操作</button>}</div>)}
 {!v.history.length&&<p>此月尚未结算</p>}</article>
 </>}</RemoteStatus>
 </section>
}

function Compare({current,id,close,checkedDownload,exporting}){
 const archive=useRemote('closing/archive?'+new URLSearchParams({month:current.month,id}))
 const prev=archive.result
 if(!prev)return <RemoteStatus request={archive}/>
 const people=new Map(prev.people.map(e=>[e.id,e]))
 const now=new Map(current.people.map(e=>[e.id,e]))
 const metrics=[['工时','minutes',v=>(v/60).toFixed(2)],['工资','netFen',v=>money(yuan(v))],['请假','leave',v=>v+' 天'],['异常','anomalies',v=>v+' 人日'],['加班','overtime100',v=>(v/100).toFixed(2)]]
 const diff=[]
 for(const id of new Set([...people.keys(),...now.keys()])){
  const a=people.get(id),b=now.get(id)
  const e=a||b
  const changes=[]
  if(!a||!b)changes.push(!a?'新纳入':'不再纳入')
  if(a&&b)for(const [label,key]of [['姓名','name'],['工号','code'],['部门','department'],['工资单','paid'],['出勤','present'],['待办','pending']]){
    if(a[key]!==b[key])changes.push(label+' '+a[key]+' → '+b[key])
  }
  for(const [label,key,format]of metrics){
   if((a?.[key]||0)!==(b?.[key]||0))changes.push(label+' '+format(a?.[key]||0)+' → '+format(b?.[key]||0))
  }
  for(const [label,key,field,format]of [
   ['报工','piece','tickets',n=>n+' 单'],['计件入薪','piece','cents',n=>money(yuan(n))],
   ['福利状态','benefit','status',n=>n],['个人承担','benefit','own',n=>money(yuan(n))],
   ['单位承担','benefit','company',n=>money(yuan(n))],['对账','benefit','check',n=>n]
  ]){
    const x=a?.[key]?.[field],y=b?.[key]?.[field]
    if(x!==y)changes.push(label+' '+(x==null?'无':format(x))+' → '+(y==null?'无':format(y)))
  }
  if(changes.length)diff.push({id,name:e.name,code:e.code,changes:changes.join('，')})
 }
 const full=[['工号','code'],['姓名','name'],['部门','department'],['记录数','recorded'],['出勤','present'],['工时（分钟）','minutes'],['已批加班（小时）',x=>(x.overtime100/100).toFixed(2)],['请假天数','leave'],['异常人日','anomalies'],['已发工资',x=>x.paid?yuan(x.netFen):''],['回执','receipt'],...linkedCols,['核对项',x=>x.flags.join('、')]]
 const columns=[['工号','code'],['员工','name'],['快照 → 当前','changes',v=><span className="close-flags">{v}</span>]]
 return <section className="close-compare">
 <div className="buttons"><strong>{prev.month} · 第 {prev.version} 次操作留档</strong><button className="link" onClick={close}>收起</button></div>
 <p>以下比较留档和当前月结页数据。重新开放后可见新数据，锁定时按锁定快照核对。</p>
 <div className="close-diff">{metrics.map(([label,k,f])=><div key={k}><small>{label}</small><b>{f(prev.totals[k])}</b><span>当前 {f(current.totals[k])}</span></div>)}</div>
 <p>{diff.length?'有 '+diff.length+' 人的数据发生变化。':'已核对的人员统计与本页一致。'}此处只比较人员统计，工资项目和确认记录请在工资单内查看。</p>
 <div className="buttons"><button className="act" disabled={exporting} onClick={()=>checkedDownload('archive',prev.month+'-结算快照-'+prev.version,prev.people,full,id)}>导出历史快照</button>
 {!!diff.length&&<button className="act" disabled={exporting} onClick={()=>checkedDownload('diff',prev.month+'-快照差异-'+prev.version,diff,columns,id)}>导出差异</button>}</div>
 {!!diff.length&&<WorkspaceTable rows={diff} cols={columns}/>}
 </section>
}
