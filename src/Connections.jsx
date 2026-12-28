import React,{useState} from 'react'
import {Copy,ChevronDown,Check,BookOpen}from'lucide-react'
import {canManage,canSee,allApps}from'../shared/catalog'
import './connections.css'
const guides=[
 {label:'组织同步',access:['departments:read','employees:read','changes:read'],text:'首轮按部门和人员分别全量同步。后续保留每种资源最新游标，按记录编号去重。',js:"for await (const page of client.changePages('employees')) {\n  // 先保存变动，再持久化 page.nextCursor\n}",py:'for page in client.change_pages("employees"):\n    # 先保存变动，再持久化 page["nextCursor"]\n    print(len(page["data"]))'},
 {label:'假期试算',access:['leaveAccounts:read','leaveCalendar:read'],text:'按工号映射取得内部员工 ID。先按个人有效额度和实际排班试算。此模板不能发起申请。',js:"const result = await client.leaveCalendar({\n  employeeId, startDate, endDate, leavePart: 'first'\n})",py:'result = client.leave_calendar(\n    employeeId=employee_id, startDate=start_date,\n    endDate=start_date, leavePart="first"\n)'},
 {label:'指定业务应用',access:['apps:read','records:read'],text:'选择实际需要的应用。资产、合同和费用等仍受绑定账号的身份限制。',js:"const allowed = await client.me()\nconst page = await client.list('records', { app: 'learning' })",py:'allowed = client.me()\npage = client.list("records", app="learning")'},
 {label:'ERP 建单',access:['apps:read','records:read','records:create'],text:'仅授权一个自建应用。核对应用版本和字段映射后，凭固定业务流水号建单。只可新增，状态由青禾设置。重试沿用原始内容和流水号。',js:"const { data: [form] } = await client.list('apps')\n// row 包含已核对的 app、appVersion 和业务字段\nconst { data } = await client.createRecord(row, orderKey)\nconst page = await client.list('records', { recordId: data.id })",py:'form = client.list("apps")["data"][0]\n# row 包含已核对的 app、appVersion 和业务字段\nreceipt = client.create_record(row, order_key)\npage = client.list("records", recordId=receipt["data"]["id"])'},
 {label:'考勤机',access:['attendance:import'],text:'只允许管理员授权。先预检设备的实际打卡记录，存在错误时停止。核对后十分钟内按原序提交，重试时复用相同幂等键。',js:'const review = await client.previewPunches(punches)\n// 核对 review 后，再由业务流程提交\n// await client.submitPunches(punches, review.previewId, key)',py:'review = client.preview_punches(punches)\n# 核对 review 后，再由业务流程提交\n# client.submit_punches(punches, review["previewId"], key)'},
 {label:'事件订阅',access:['events:workflows'],text:'接收签发后可见的审批变更编号。消费端处理完成后再确认回执。读取详细审批进度需另选相应权限。',js:"const page = await client.events('workflows')\n// 成功处理事件后再确认 page.receipt\n// await client.ackEvents('workflows', page.receipt)",py:'page = client.events("workflows")\n# 成功处理事件后再确认 page["receipt"]\n# client.ack_events("workflows", page["receipt"])'}
]
const start={
 js:"import { QingheClient } from '@qinghe/hr-sdk'\nconst client = new QingheClient({\n  baseUrl: process.env.QH_BASE_URL, token: process.env.QH_TOKEN\n})",
 py:'import os\nfrom qinghe import QingheClient\nclient = QingheClient(\n    os.environ["QH_BASE_URL"], os.environ["QH_TOKEN"]\n)'
}
export function Guide({copy,scopes,url}){
 const [which,pick]=useState(0),[lang,select]=useState('js')
 const target=guides[which]
 const snippet=start[lang]+'\n\n'+target[lang]
 return <details className="paper int-guide">
  <summary><BookOpen size={17}/>接入示例与所需权限<ChevronDown size={16}/></summary>
  <div className="int-options" role="group" aria-label="接入场景">
   {guides.map((g,i)=><button key={g.label} type="button" aria-pressed={i===which} onClick={()=>pick(i)}>{g.label}</button>)}
  </div>
  <p>{target.text}</p>
  <ul>{target.access.map(k=><li key={k}>{scopes[k]} <code>{k}</code></li>)}</ul>
  <p>在接入方服务端配置 QH_BASE_URL 为 <code>{url}</code>，QH_TOKEN 由密钥管理工具注入。以下片段使用业务变量，仅供接入方开发参考。</p>
  <div className="int-options" role="group" aria-label="示例语言">
   <button aria-pressed={lang==='js'} onClick={()=>select('js')}>JavaScript</button>
   <button aria-pressed={lang==='py'} onClick={()=>select('py')}>Python</button>
   <button className="int-copy" onClick={()=>copy(snippet)}><Copy size={14}/>复制示例</button>
  </div>
  <pre tabIndex={0}>{snippet}</pre>
 </details>
}
export function ScopePresets({available,account,form,set,selected,choose,data}){
 if(!account)return null
 const limited=form.scopes.some(s=>s==='apps:read'||s==='records:read')
 const writing=form.scopes.includes('records:create')
 const apps=allApps(data).filter(a=>!a.archived&&canSee(a,account.role)&&(!writing||
   (a.id.startsWith('custom-')&&(a.access==='service'||canManage(a,account.role)))))
 const reset=access=>{
   choose([])
   set({...form,scopes:access})
 }
 return <>
  <div className="wide int-templates">
   <strong>按常见用途选择权限</strong>
   <p>选择后会替换当前勾选，仍可逐项调整。</p>
   <div className="int-options">{guides.filter(t=>t.access.every(s=>available(s,account,t.access))).map(t=>
    <button key={t.label} type="button" aria-pressed={form.scopes.length===t.access.length&&t.access.every(x=>form.scopes.includes(x))} onClick={()=>reset(t.access)}>{t.label}</button>)}
    <button type="button" onClick={()=>reset([])}>清除选择</button>
   </div>
  </div>
  {limited&&<section className="wide int-app-selection">
   <strong>{writing?'选择一个可读写的自建应用':'选择可读取的应用'} · 已选 {selected.length} 项</strong>
   {writing&&<p>仅能建单，不能修改、审批或删除。服务类应用的非管理员仅能为自己提交。此密钥也可读取应用内该账号可见的全部记录。</p>}
   <p>目录和记录只返回所选应用。未来新增应用不会自动授权。事件订阅、工资单和假期额度各自独立。</p>
   <div role="group" aria-label="授权的业务应用">
   {apps.map(a=><label key={a.id} className="check"><input type={writing?'radio':'checkbox'} name={writing?'erp-app':undefined} checked={selected.includes(a.id)}
    onChange={e=>choose(writing?[a.id]:e.target.checked?[...selected,a.id]:selected.filter(id=>id!==a.id))}/>{a.name}</label>)}
   </div>
   {writing&&!apps.length&&<p className="int-require">暂无可建单的自建应用，请先发布应用或更换绑定账号。</p>}
   {!!apps.length&&!selected.length&&<p className="int-require">请至少选择一个应用，再生成密钥。</p>}
  </section>}
  <div className="wide int-chosen"><Check size={15}/>已选 {form.scopes.length} 项权限，签发后需换新密钥才能扩大范围。</div>
 </>
}
