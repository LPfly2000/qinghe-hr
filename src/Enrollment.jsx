import React,{useEffect,useState,useRef} from 'react'
import {ArrowLeft, Copy, CheckCircle2, Download, LogOut, MonitorSmartphone, Send, ShieldCheck} from 'lucide-react'
import {Modal} from './ui'
import {NoAccountPeople} from './home/AccountAccess'
import {person,download} from './shared'
import {useRemote} from './remote'
import './enrollment.css'

const path='accounts/invitations'
const dateTime=timestamp=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).format(timestamp)
function includes(q,...fields){return fields.join(' ').toLowerCase().includes(q.trim().toLowerCase())}
function employee(x){return <span><b>{x.name}</b><small>{x.code} · {x.department}</small></span>}

export function Invitations({data:d,api,close,notify,refresh,modal,open}) {
 const [mode,show]=useState(modal?.row?.history===true?'history':'select')
 const [busy,wait]=useState(false), [error,fail]=useState('')
 const [search,find]=useState(modal?.row?.q||''),[dept,department]=useState(modal?.row?.department||''),[selected,choose]=useState([])
 const [pendingOnly,pending]=useState(true)
 const [validHours,hours]=useState(72)
 const [preview,check]=useState(null),[issued,store]=useState(null),[copied,mark]=useState([]),[downloaded,saved]=useState(false)
 const [position,move]=useState(0), span=25
 const live=useRemote(path,d.revision)
 const content=useRef()
 const invited=live.result?.rows||[]
 const taken=new Set([...d.accounts.map(x=>x.employeeId),...invited.filter(x=>x.result==='待激活').map(x=>x.employeeId)])
 const eligible=d.employees.filter(e=>!taken.has(e.id)&&e.status!=='离职'&&e.hireDate<=d.today)
 const filtered=eligible.filter(e=>(!dept||e.department===dept)&&includes(search,e.name,e.department,e.code))
 const selection=new Set(selected),all=!!filtered.length&&filtered.every(e=>selection.has(e.id))
 const active=invited.filter(r=>r.result==='待激活')
 const management=invited.filter(x=>!pendingOnly||x.result==='待激活').filter(x=>{
   const e=person(d,x.employeeId)
   return includes(search,e.name,e.code,x.username,x.batch,e.department)
 })
 const issuedMode=mode==='issued'
 const rows=mode==='select'?filtered:mode==='history'?management:issuedMode?issued?.invitations||[]:preview?.selected||[]
 const total=Math.ceil(rows.length/span)
 const page=Math.max(0,Math.min(position,total-1))
 function emptyInvitations(){
   const select=mode==='select'
   const filtered=!!search.trim()||select&&!!dept
   if(select&&!filtered&&!active.length)return <NoAccountPeople open={open} invitation/>
   const message=filtered?'没有符合当前筛选条件的记录。':select?'没有可邀请的员工。已发出的邀请可在“管理邀请”中核对。':pendingOnly?'当前没有待激活的邀请。':'暂时没有邀请记录。'
   function reset(history=false,onlyPending=true){
     department('')
     pending(onlyPending)
     pickMode(history?'history':mode)
     content.current?.querySelector('.enroll-filters input')?.focus()
   }
   return <div className="qh-account-empty">
     <p role="status">{message}</p>
     <div className="buttons">
       {filtered&&<button type="button" className="link" onClick={()=>reset(false,pendingOnly)}>清除邀请筛选</button>}
       {select&&active.length>0&&<button type="button" className="link" onClick={()=>reset(true)}>查看全部待激活（{active.length}）</button>}
       {!select&&pendingOnly&&invited.length>0&&<button type="button" className="link" onClick={()=>reset(true,false)}>查看近期记录</button>}
     </div>
   </div>
 }
 function pickMode(next){
   show(next);find('');move(0);fail('')
 }
 useEffect(()=>{ if(content.current)content.current.scrollTop=0 },[mode,page])
 useEffect(()=>{
   if(!issued)return
   const timer=setTimeout(()=>{
     store(null);mark([]);pickMode('history')
     notify('激活码已从页面清除。未分发的邀请可撤回后重新生成')
   },15*60000)
   return ()=>clearTimeout(timer)
 },[issued])
 function exit(){
   if(issuedMode&&!downloaded&&copied.length<issued.invitations.length&&!confirm('还有未复制的激活码。关闭后无法再次查看，需要撤回重发。确认关闭？'))return
   store(null);close()
   refresh().catch(()=>notify('请刷新账号管理核对邀请状态'))
 }
 function select(ids,on){
   const next=new Set(selected)
   for(const id of ids)on?next.add(id):next.delete(id)
   if(next.size>500){fail('一次最多邀请 500 名员工，请缩小范围');return}
   choose(Array.from(next));fail('')
 }
 async function run(fn) {
   if(busy)return
   wait(true);fail('')
   try{await fn()}catch(e){fail(e.message);live.retry()}finally{wait(false)}
 }
 async function prepare(){
  await run(async()=>{
    check(await api(path+'/preview',{employeeIds:selected,validHours}))
    pickMode('preview')
  })
 }
 async function issue(){
   if(!confirm('向 '+preview.selected.length+' 人生成有效期为 '+validHours/24+' 天的员工激活码？系统不会自动发送，请逐人安全交付。'))return
   await run(async()=>{
     const result=await api(path+'/issue',{employeeIds:selected,validHours,token:preview.token})
     store(result);mark([]);saved(false);check(null);choose([]);pickMode('issued')
     live.retry()
   })
 }
 async function revoke(r,many){
   const n=many?active.filter(x=>x.batch===r.batch).length:1
   if(!confirm('确认撤回'+(many?'此批次全部 '+n+' 条待激活邀请':' '+r.username+' 的邀请')+'？已激活账号不受影响。'))return
   await run(async()=>{
     const {count}=await api(path+'/revoke',many?{batch:r.batch}:{id:r.id})
     live.retry()
     notify('已撤回 '+count+' 条邀请')
   })
 }
 function exportCodes(){
   if(!confirm('CSV 含可开通员工账号的有效激活码。仅保存在受控位置，逐人分发后清除文件。继续下载？'))return
   download('账号邀请-'+issued.batch.slice(0,8),[
     ['批次','工号','员工','部门','登录账号','一次性激活码','有效至（北京时间）'],
     ...issued.invitations.map(x=>[issued.batch,x.code,x.name,x.department,x.username,x.activationCode,dateTime(issued.expires)])
   ])
   saved(true)
 }
 async function copy(x){
   try{
    await navigator.clipboard.writeText('请在青禾人事登录页选择「激活员工账号」。\n登录账号 '+x.username+'\n一次性激活码 '+x.activationCode+'\n有效至 '+dateTime(issued.expires)+'（北京时间）。请勿转发。')
    fail('')
    mark(old=>Array.from(new Set([...old,x.id])))
    notify('已复制 '+x.name+' 的激活信息，请单独交付本人')
   }catch{fail('无法写入剪贴板，请手动选择并复制账号与激活码')}
 }
 const choosing=mode==='select'&&(eligible.length>0||selected.length>0)
 const actions=mode==='preview'?<>
    <button type="button" disabled={busy} className="act" onClick={()=>pickMode('select')}><ArrowLeft/>返回选择</button>
    <button type="button" disabled={busy||!rows.length} className="act primary" onClick={issue}><Send/>确认生成</button>
   </>:issuedMode?<button type="button" className="act primary" onClick={exportCodes}><Download/>下载邀请清单</button>
    :choosing?<button type="button" disabled={busy||!selected.length} className="act primary" onClick={prepare}>核对名单（{selected.length}）</button>:null
 return <Modal title={issuedMode?'请立即分发激活码':'员工账号邀请'} {...{actions,busy,error}} close={exit} closeLabel={issuedMode?(downloaded||copied.length===issued.invitations.length?'我已保存':'结束分发'):undefined} className="enroll-dialog">
  <div ref={content} className="wide enroll-body">
   {['history','select'].includes(mode)&&<>
    <div className="enroll-nav" role="group" aria-label="账号开通">
     <button type="button" aria-pressed={mode==='select'} onClick={()=>pickMode('select')}>新建邀请</button>
     <button type="button" aria-pressed={mode==='history'} onClick={()=>pickMode('history')}>管理邀请（{active.length}）</button>
    </div>
    <div className="enroll-filters">
      <input type="search" aria-label="搜索邀请名单" placeholder={mode==='select'?'搜索姓名、工号':'姓名、工号、账号或批次'} value={search} onChange={e=>{find(e.target.value);move(0)}}/>
      {mode==='select'?<select aria-label="邀请部门" value={dept} onChange={e=>{department(e.target.value);move(0)}}>
        <option value="">全部部门</option>{d.departments.map(x=><option key={x.id}>{x.name}</option>)}
       </select>:<select aria-label="邀请状态" value={pendingOnly?'pending':'all'} onChange={e=>{pending(e.target.value==='pending');move(0)}}>
        <option value="pending">待激活</option><option value="all">全部待激活及最近 100 条</option>
       </select>}
    </div>
   </>}
   {choosing&&<>
    <p className="hint">仅列出已入职、无账号且没有有效邀请的员工。激活后默认为员工，角色变更由管理员另行办理。</p>
    <div className="enroll-tools">
     <label><input type="checkbox" checked={all} disabled={!rows.length} onChange={e=>select(rows.map(x=>x.id),e.target.checked)}/>全选匹配的 {filtered.length} 人</label>
     <button type="button" className="link" disabled={!selected.length} onClick={()=>choose([])}>清空</button>
     <label>有效期<select value={validHours} onChange={e=>hours(Number(e.target.value))}>{[24,72,168].map(h=><option key={h} value={h}>{h/24} 天</option>)}</select></label>
    </div>
   </>}
   {mode==='preview'&&<>
    <p className="hint">将为 {rows.length} 人生成有效期 {validHours/24} 天的激活码，需由管理员单独交给本人。请核对登录名。</p>
    {!!preview.skipped.length&&<details><summary>已跳过 {preview.skipped.length} 人</summary>{preview.skipped.map(e=><p key={e.employeeId}>{e.code} · {e.name}　{e.reason}</p>)}</details>}
   </>}
   {issuedMode&&<div className="hint">
    <strong>仅在此页面显示，15 分钟后清除。</strong>
    <p>已生成 {rows.length} 条，有效至 {dateTime(issued.expires)}。请逐人交付，切勿群发。有效期内可在「管理邀请」撤回。</p>
    <p role="status">{downloaded?'已请求下载，请检查文件是否保存。':'已复制 '+copied.length+' / '+rows.length+' 条。'}关闭后无法再次查看激活码。</p>
   </div>}
   {mode==='history'&&<p className="hint">已使用、过期和已撤回的激活码无法再次使用。撤回批次只影响该批次仍有效的邀请。未显示的历史记录请查操作日志。</p>}
   {live.error&&!issuedMode?<p role="alert">{live.error}<button className="link" type="button" onClick={live.retry}>重试</button></p>
    :live.loading&&['select','history'].includes(mode)?<p role="status">正在核对邀请状态…</p>
    :!rows.length&&['select','history'].includes(mode)?emptyInvitations()
    :<div className="enroll-rows">
     {rows.slice(page*span,(page+1)*span).map(r=>
       mode==='select'?<label key={r.id} className="enroll-person"><input type="checkbox" checked={selection.has(r.id)} onChange={e=>select([r.id],e.target.checked)}/>{employee(r)}</label>
       :mode==='preview'?<div key={r.employeeId}>{employee(r)}<code>{r.username}</code></div>
       :issuedMode?<div key={r.id} className="enroll-result">{employee(r)}
         <span>登录账号　<code>{r.username}</code><small>激活码</small><code>{r.activationCode}</code></span>
         <button type="button" className="link" onClick={()=>copy(r)}>{copied.includes(r.id)?<><CheckCircle2/>已复制</>:<><Copy/>复制</>}</button></div>
       :<div key={r.id}>{employee(person(d,r.employeeId))}
        <span>{r.username} · {r.result}<small>有效至 {dateTime(r.expires)}</small><small>批次 {r.batch.slice(0,8)} · {r.actor}</small></span>
        {r.result==='待激活'&&<span><button type="button" className="link" disabled={busy} onClick={()=>revoke(r,false)}>撤回</button>
         {active.some(x=>x.id!==r.id&&x.batch===r.batch)&&<button type="button" className="link" disabled={busy} onClick={()=>revoke(r,true)}>撤回批次</button>}</span>}
       </div>
     )}
    </div>}
    {total>1&&<div className="enroll-tools">
     <button type="button" className="act" disabled={!page} onClick={()=>move(page-1)}>上一页</button>
     <span>第 {page+1} / {total} 页</span>
     <button type="button" className="act" disabled={page>=total-1} onClick={()=>move(page+1)}>下一页</button>
    </div>}
  </div>
 </Modal>
}
export function Sessions({api,close,notify}){
 const [busy,wait]=useState(false),[error,fail]=useState('')
 const list=useRemote('sessions')
 const rows=list.result?.rows||[]
 async function remove(row) {
   if(!confirm('确认退出'+(row?row.device||'这个会话':'其他所有登录设备')+'？当前会话会保留。'))return
   wait(true);fail('')
   try {
    const {count}=await api('sessions/close',row?{sid:row.sid}:{others:true})
    notify('已退出 '+count+' 个会话')
   }catch(e){fail(e.message)}finally{wait(false);list.retry()}
 }
 return <Modal title="登录设备" {...{busy,close,error}} actions={rows.length>1?<button className="act" type="button" disabled={busy} onClick={()=>remove()}><LogOut/>退出其他设备</button>:null}>
  <div className="wide enroll-body">
   <p className="hint"><ShieldCheck size={15}/> 只显示当前账号仍有效的浏览器会话。名称来自浏览器自报，仅供辨认。退出后服务器会拒绝该会话的后续访问。</p>
   {list.result&&<p className="hint">空闲 {list.result.idleMinutes} 分钟退出，登录最长 8 小时。{list.result.maxDevices?'同一账号最多 '+list.result.maxDevices+' 个会话。':'当前不限制会话数。'}</p>}
   {list.loading?<p role="status">正在读取…</p>:list.error?<p role="alert">{list.error} <button type="button" className="link" onClick={list.retry}>重试</button></p>
    :<div className="enroll-rows">
     {rows.map(r=><div key={r.sid}><MonitorSmartphone/>
       <span>{r.device||'历史登录'}<small>{r.issued||'时间未知'} 登录</small><small>如无操作，{dateTime(r.idleAt||r.expires)} 到期</small></span>
       {r.current?<b>当前登录</b>:<button className="link" type="button" disabled={busy} onClick={()=>remove(r)}>退出此设备</button>}</div>)}
    </div>}
  </div>
 </Modal>
}
