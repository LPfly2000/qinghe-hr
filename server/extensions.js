import {mountDesigner} from './designer.js'
import {recordEvent} from './appQuery.js'
import {legacyBenefit} from './benefits.js'
import {legacyPlan} from './planning.js'
import {legacyAsset} from './assets.js'
import {handleTracked} from './lifecycle.js'
import {legacyPiece} from './piecework.js'
import {legacyExpense} from './expenses.js'
import {legacyContract} from './contracts.js'
import {assertLeaveDeskUpdate} from './leaveDesk.js'
import {grantEvent,validateGrant} from './leave.js'
import {validateLeaveUpdate,notice} from './flows.js'
import { randomUUID } from 'node:crypto'
import { ensure, now, day } from './db.js'
import { catalog, canManage, canSee } from '../shared/catalog.js'
export const customApps = (db) =>
  db
    .all('SELECT * FROM app_definitions ORDER BY rowid DESC')
    .map((x) => ({ ...JSON.parse(x.spec), archived: !!x.archived }))
const definition = (id, custom = []) => catalog.concat(custom).find((x) => x.id === id)
export function appList(db,user){
 return customApps(db).filter(a=>user.role==='admin'||(!a.archived&&canSee(a,user.role)))
}
export function allowedRecords(db,user,defs=appList(db,user),filters={}){
 const apps=catalog.concat(defs).filter(a=>canSee(a,user.role)&&(!a.archived||user.role==='admin'&&!filters.external))
 const visible=apps.map(x=>x.id)
 const actor=apps.filter(a=>canManage(a,user.role)).map(a=>a.id)
 const args=[],conditions=[]
 const add=(sql,...values)=>{conditions.push(sql);args.push(...values)}
 if(user.role==='staff') add('employeeId=?',user.employeeId)
 if(user.role==='manager'){
  add('employeeId IN (SELECT id FROM employees WHERE department=?)',user.department)
  add('(employeeId=? OR app IN (SELECT value FROM json_each(?)))',user.employeeId,JSON.stringify(actor))
 }
 add('app IN (SELECT value FROM json_each(?))',JSON.stringify(visible))
 if(filters.employeeId)add('employeeId=?',filters.employeeId)
 if(filters.app)add('app=?',filters.app)
 if(filters.due)add('due<=?',filters.due)
 if(filters.status)add('status=?',filters.status)
 const where=' WHERE '+conditions.join(' AND ')
 return {where,args}
}
export function decodeRecord(r){
 const {payload,...rest}=r
 return {...JSON.parse(payload),...rest}
}
export function extendState(db,data,filters={}){
 data.customApps=appList(db,data.user)
 const {where,args}=allowedRecords(db,data.user,data.customApps,filters)
 data.records=db.all('SELECT * FROM extensions'+where+' ORDER BY rowid DESC',...args).map(decodeRecord)
 return data
}
function str(s, max, required = false) {
  ensure(typeof s === 'string' && s.length <= max && (!required || s.trim()), '请检查必填内容及字数限制')
  return s.trim()
}
function date(s) {
  ensure(
    typeof s === 'string' &&
      /^20\d\d-\d\d-\d\d$/.test(s) &&
      Number.isFinite(Date.parse(s)) &&
      day(s, 0) === s,
    '请填写有效日期（2000 至 2099 年）',
  )
  return s
}
export function mountExtensions(app, db, auth) {
  db.transaction(() => {
    db.run(
      'CREATE TABLE IF NOT EXISTS app_definitions(id TEXT PRIMARY KEY,spec TEXT NOT NULL,archived INTEGER NOT NULL DEFAULT 0)',
    )
    if (db.one("SELECT name FROM sqlite_master WHERE type='table' AND name='extensions'")) return
    db.run(
      'CREATE TABLE extensions(id TEXT PRIMARY KEY,app TEXT,employeeId TEXT REFERENCES employees(id),title TEXT,due TEXT,status TEXT,payload TEXT,version INTEGER,updated TEXT)',
    )
    if (db.demo) {
      const employeeId = db.one("SELECT employeeId FROM accounts WHERE username='staff'")?.employeeId
      if (employeeId)
        for (const [app, title, delta, extra] of [
          ['learning', '车间安全与防护', 5, { duration: 2 }],
          ['license', '特种作业资格复审', 18, {}],
          ['asset', '笔记本电脑 · IT-012', 30, {}],
          ['request', '开具在职证明', 2, {}],
          ['piece', '外壳装配 · A32', 1, { units: 80, price: 3.2 }],
        ]) {
          db.put('extensions', {
            id: randomUUID(),
            app,
            title,
            employeeId,
            due: day(now().slice(0, 10), delta),
            status: definition(app).stages[0],
            payload: JSON.stringify({ detail: '演示记录', ...extra }),
            version: 1,
            updated: now(),
          })
        }
    }
  })
  db.run('CREATE INDEX IF NOT EXISTS extensions_due ON extensions(due,app)')
  db.run('CREATE INDEX IF NOT EXISTS extensions_app ON extensions(app,employeeId)')
  mountDesigner(app,db,auth,customApps)
  app.post('/api/record', auth, (req, res) => {
    const r = req.body,
      user = req.user,
      def = definition(r?.app, customApps(db))
    ensure(def && !def.archived, '应用不存在或已归档', 404)
    if(def.id==='benefit')return res.json(db.transaction(()=>legacyBenefit(db,user,r)))
    if(def.id==='plan')return res.json(db.transaction(()=>legacyPlan(db,user,r)))
    if(def.id==='asset')return res.json(db.transaction(()=>legacyAsset(db,user,r)))
    if(def.id==='piece')return res.json(db.transaction(()=>legacyPiece(db,user,r)))
    if(def.id==='cost')return res.json(db.transaction(()=>legacyExpense(db,user,r)))
    if(def.id==='contract')return res.json(db.transaction(()=>legacyContract(db,user,r)))
    db.transaction(() => saveGenericRecord(db, user, r, def))
    res.json({ ok: true })
  })
}

// Caller resolves the current definition and owns the surrounding transaction.
export function saveGenericRecord(db, user, r, def) {
  if(r.appVersion!==undefined)ensure((def.version||1)===r.appVersion,'应用配置已变化，请重新打开核对',409)
  const managed=handleTracked(db,user,r)
  if(managed)return
  const old = r.id ? db.byId('extensions', str(r.id, 80, true)) : null
  const manage = canManage(def, user.role)&&!(def.access==='service'&&r.employeeId===user.employeeId)
  ensure(
    manage || (!r.id && def.access === 'service' && r.employeeId === user.employeeId),
    '无权处理',
    403,
  )
  const emp = db.byId('employees', str(r.employeeId, 80, true))
  ensure(emp && (user.role !== 'manager' || emp.department === user.department), '无权选择该员工', 403)
  ensure(!['learning','license'].includes(def.id)||emp.id!==user.employeeId,'本人培训与证照需由其他管理人维护',403)
  if(['onboard','trial','handover'].includes(def.id))ensure(emp.id!==user.employeeId,'本人任务须由其他管理人员处理',403)
  if(def.id==='onboard'&&emp.status==='离职')ensure(old&&r.status==='已取消','离职人员不可新增或重新开启入职任务',409)
  if (r.id) {
    ensure(old && old.app === def.id && old.employeeId === emp.id, '记录不存在或不允许变更归属', 403)
    ensure(old.version === r.version, '记录已更新，请关闭后刷新', 409)
  }
  const payload = { detail: str(r.detail || '', 2000) }
  for (const [key, label, type] of def.extra) {
    const rule=def.fieldRules?.[key]
    const missing=r[key]==null||typeof r[key]==='string'&&!r[key].trim()
    if(missing&&rule?.required===false)continue
    if(missing)ensure(false,'请填写'+label)
    if(rule?.options)ensure(rule.options.includes(r[key]),label+'必须选择有效的选项')
    if(type==='text')payload[key]=str(r[key],240,true)
    else if (type === 'date') payload[key] = date(r[key])
    else {
      const n = Number(r[key])
      ensure(
        ['number', 'string'].includes(typeof r[key]) &&
          String(r[key]).trim() &&
          n >= 0 &&
          n <= 1e8 &&
          (type === 'count' ? Number.isInteger(n) && n > 0 : Math.round(n * 100) / 100 === n),
        '请检查' + label,
      )
      payload[key] = n
    }
  }
  if(def.access==='service'&&user.role==='admin'&&user.employeeId===emp.id)ensure((!r.status||r.status===def.stages[0])&&!r.reply,'本人事项须由其他管理员处理',403)
  const recipients=def.access==='service'&&!old&&user.employeeId===emp.id?db.all(
    "SELECT a.employeeId FROM accounts a JOIN employees e ON a.employeeId=e.id WHERE role='admin' AND disabled=0 AND a.employeeId<>? AND e.status<>'离职' AND e.hireDate<=?",emp.id,now().slice(0,10)):null
  if(recipients)ensure(recipients.length,'需有其他在职管理员受理，请先在账号管理中配置',409)
  if (def.access === 'service') payload.reply = manage ? str(r.reply || '', 2000) : ''
  const status = manage ? r.status : def.stages[0]
  ensure(def.stages.includes(status), '无效状态')
  const row = {
    id: old?.id || randomUUID(),
    app: def.id,
    employeeId: emp.id,
    title: str(r.title, 120, true),
    due: date(r.due),
    status,
    payload: JSON.stringify(payload),
    version: (old?.version || 0) + 1,
    updated: now(),
  }
  if (payload.signed) ensure(payload.signed <= row.due, '起始日晚于到期日')
  validateLeaveUpdate(db,old,row)
  validateGrant(db,old,row)
  if(def.id==='leave')assertLeaveDeskUpdate(db,old,row)
  grantEvent(db,user,old,row)
  db.put('extensions', row)
  recordEvent(db,user,def,row,old)
  if(recipients){
    for(const a of recipients){
      notice(db,a.employeeId,'record',row.id,emp.name+'提交了'+def.name,'请查看并受理')
    }
  }
  if(def.access!=='private'&&user.employeeId!==emp.id)notice(db,emp.id,'record',row.id,def.name+' · '+status,'有一条业务记录更新')
  db.log(user.username, (old ? '更新' : '新增') + def.name, emp.code + ' · ' + status + ' · ' + row.id)
  return row
}
