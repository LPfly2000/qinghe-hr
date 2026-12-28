import {mountMobile} from './mobile.js'
import {mountDispatch} from './dispatch.js'
import {mountConversations,purgeConversations} from './conversations.js'
import {mountLive} from './live.js'
import {mountPairing,siteOrigin} from './pairing.js'
import {pruneIntegrationEvents} from './integrationEvents.js'
import {mountAccountReview} from './accountReview.js'
import {mountAccessAudit,captureAccess} from './accessAudit.js'
import {validateSession,mountSessionPolicy} from './sessionPolicy.js'
import {mountLogin} from './login.js'
import {mountIdentity,expireInvites} from './accessInvites.js'
import {mountPiecework} from './piecework.js'
import {mountBenefits} from './benefits.js'
import {applyPlanning,mountPlanning} from './planning.js'
import {mountAssets} from './assets.js'
import {mountExpenses} from './expenses.js'
import {mountMaterials} from './materials.js'
import {mountSurveys} from './surveys.js'
import {mountPolicies,applyPolicies} from './policies.js'
import {mountLeaveDesk} from './leaveDesk.js'
import {mountPromotions} from './performancePromotion.js'
import {mountWatches} from './watches.js'
import {mountCopilot} from './copilot.js'
import {mountAssistants,purgeAssistantMarks} from './assistants.js'
import {mountAttributes} from './attributes.js'
import {mountExports} from './exports.js'
import {mountLifecycle} from './lifecycle.js'
import {mountContracts,applyContracts} from './contracts.js'
import {mountEmployeeImport} from './employeeImport.js'
import {mountWorkforce} from './workforce.js'
import {mountClosing} from './closing.js'
import {mountOrganization} from './organization.js'
import {mountPayroll} from './payroll.js'
import {mountTalent} from './talent.js'
import {mountEmployeeService} from './employeeService.js'
import {mountLeave} from './leave.js'
import {mountPerformance} from './performance.js'
import {mountWorkspace} from './workspace.js'
import {applyDue,mountFlows} from './flows.js'
import {mountStorage,drillInfo,assertDrillPath} from './storage.js'
import {mountRecruiting,extendRecruiting} from './recruiting.js'
import express from 'express'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { mountExtensions, extendState } from './extensions.js'
import { isEntrypoint } from './entry.js'
import { connect, ensure, now } from './db.js'
import { state, actions } from './service.js'
import {mountAttendance} from './attendance.js'
import { mountIntegrations } from './integrations.js'

const root = resolve(import.meta.dirname, '..')
const ttl = 8 * 3600 * 1000
const digest = (s) => createHash('sha256').update(s).digest('hex')

export function createApp(db, options={}) {
  db.drill=drillInfo(db)
  const site=siteOrigin(process.env.QH_SITE_ORIGIN,db.demo||!!db.drill,process.env.QH_SECURE_COOKIE==='1')
  const linked = db.demo && !db.drill && process.env.QH_LINKED_DEMO === '1'
  const cookieName = db.drill?'qh_drill_'+db.drill.id:linked?'qh_linked_demo_session':db.demo?'qh_demo_session':'qh_company_session'
  const tokenPattern = new RegExp('(?:^|;\\s*)' + cookieName + '=([0-9a-f]{64})(?:;|$)')
  const app = express()
  let lastDay=''
  function ensureCurrentDay(){
    const date=now().slice(0,10)
    if(date===lastDay)return
    applyDue(db)
    applyPlanning(db)
    applyContracts(db)
    applyPolicies(db)
    purgeAssistantMarks(db)
    purgeConversations(db)
    expireInvites(db)
    db.transaction(()=>pruneIntegrationEvents(db))
    lastDay=date
  }
  app.disable('x-powered-by')
  app.use((req, res, next) => {
    if (site) {
      ensure('https://'+req.get('host')===site && req.get('x-forwarded-proto')==='https','请通过配置的 HTTPS 企业入口访问',403)
      if (req.get('origin')&&req.method==='POST') ensure(req.get('origin')===site,'不允许跨站提交',403)
    }
    res.set('X-Content-Type-Options', 'nosniff')
    res.set('X-Frame-Options', 'DENY')
    res.set('Referrer-Policy', 'same-origin')
    res.set(
      'Content-Security-Policy',
      "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'",
    )
    next()
  })
  app.use(
    '/api',
    (req, res, next) => {
      res.set('Cache-Control', 'no-store')
      ensureCurrentDay()
      if (req.method === 'POST') {
        const origin = req.get('origin')
        ensure(
          !origin || origin === 'http://' + req.get('host') || origin === 'https://' + req.get('host'),
          '不允许跨站提交',
          403,
        )
        ensure(req.is('application/json'), '请提交 JSON 格式数据', 415)
      }
      next()
    },
    express.json({ limit: '2mb' }),
    (req, res, next) => {
      if (req.method === 'POST')
        ensure(req.body && typeof req.body === 'object' && !Array.isArray(req.body), '请求内容无效')
      req.token = digest((req.trial?.prefix||'')+(req.headers.cookie?.match(tokenPattern)?.[1] || ''))
      next()
    },
  )
  function auth(req, res, next) {
    checkSession(req, res, req.get('x-qh-context'))
    next()
  }
  // The native file endpoint supplies the context of its previously authenticated
  // ticket, never a replacement identity or a context field from the request body.
  function checkSession(req, res, identity) {
    req.user = db.one(
      `SELECT a.username,a.role,a.employeeId,e.name,e.department,s.context,s.expires,s.lastActivity,p.idleMinutes FROM sessions s JOIN session_policy p ON p.id=1
      JOIN accounts a ON s.username=a.username JOIN employees e ON a.employeeId=e.id
      WHERE s.token=? AND s.expires>? AND a.disabled=0 AND e.status<>'离职' AND e.hireDate<=?`,
      req.token,
      Date.now(),now().slice(0,10),
    )
    ensure(req.user, '登录已过期，请重新登录', 401)
    if(req.trial)ensure(req.trial.sessions.has(req.token)&&['manager','staff'].includes(req.user.role)&&req.user.username===req.user.role,'请在手机端重新登录演示账号',401)
    // Authenticate the cookie as usual, then ensure the current window still belongs to the same login.
    // Login contexts never grant access independently of their session cookies.
    if(identity || (req.method==='POST' && (req.get('origin')||req.get('Sec-Fetch-Site')))){
      ensure(identity===req.user.context,'当前浏览器已切换账号，原窗口已锁定，请重新登录',401)
    }
    validateSession(db,req,res)
    res.set('X-QH-Context',req.user.context)
    res.set('X-QH-TTL',String(Math.max(1,Math.ceil((req.user.expires-Date.now())/1000))))
    delete req.user.context
    delete req.user.expires
  }
  const cookie = {
    sameSite: 'strict',
    httpOnly: true,
    secure: process.env.QH_SECURE_COOKIE === '1',
    path: '/',
  }
  mountPairing(app,db,auth,{...options.pairing,site})
  mountLogin(app,db,{digest,ttl,cookieName,cookie})
  app.get('/api/info', (req, res) => {
    // Native preflight supplies the origin it intends to use when collecting a
    // document. Never infer the enterprise origin from Host or echo it here.
    const androidReady = site && !req.trial && req.get('origin') === site
    res.vary('Origin').json({
      demo: db.demo,
      ...(androidReady ? { androidReady: true } : {}),
      ...(linked && !req.trial ? { linked: true } : {}),
      ...(db.drill ? { drill: true } : {}),
      ...(req.trial ? { trial: true, remainingMs: Math.max(0, req.trial.expiresAt - Date.now()) } : {}),
    })
  })
  app.post('/api/logout',auth, (req, res) => {
    db.run('DELETE FROM sessions WHERE token=?', req.token)
    res.clearCookie(cookieName, cookie).json({ ok: true })
  })
  app.get('/api/check',auth,(req,res)=>res.json({revision:db.pageRevision(req.query.page,req.user.employeeId),date:now().slice(0,10),identity:req.user}))
  app.get('/api/state', auth, (req, res) => {
    const data = state(db, req.user, req.query.month)
    extendState(db, data)
    extendRecruiting(db,data)
    if(db.drill)data.drill=true
    if(req.method!=='HEAD')captureAccess(db,req.user,'旧版综合数据',data.employees.map(x=>x.id))
    data.revision=db.revision()
    res.json(data)
  })
  for (const [route, action] of Object.entries(actions)) {
    app.post('/api/' + route, auth, (req, res) => {
      const result = db.transaction(() => action(db, req.user, req.body, req.token))
      res.json({ ok: true, ...result })
    })
  }
  mountSessionPolicy(app,db,auth)
  mountAccessAudit(app,db,auth)
  mountAccountReview(app,db,auth)
  mountIdentity(app,db,auth)
  mountExtensions(app, db, auth)
  mountExpenses(app,db,auth)
  mountPiecework(app,db,auth)
  mountAssets(app,db,auth)
  mountBenefits(app,db,auth)
  mountAttendance(app, db, auth)
  mountRecruiting(app,db,auth)
  mountPlanning(app,db,auth)
  mountStorage(app,db,auth)
  mountFlows(app,db,auth)
  mountLeave(app,db,auth)
  mountPayroll(app,db,auth)
  mountEmployeeImport(app,db,auth)
  mountClosing(app,db,auth)
  mountWorkforce(app,db,auth)
  mountContracts(app,db,auth)
  mountTalent(app,db,auth)
  mountOrganization(app,db,auth)
  mountEmployeeService(app,db,auth)
  mountPerformance(app,db,auth)
  mountLifecycle(app,db,auth)
  mountExports(app,db,auth)
  mountAttributes(app,db,auth)
  mountAssistants(app,db,auth)
  mountCopilot(app,db,auth)
  mountWatches(app,db,auth)
  mountPromotions(app,db,auth)
  mountLeaveDesk(app,db,auth)
  mountPolicies(app,db,auth)
  mountSurveys(app,db,auth)
  mountMaterials(app, db, auth, { site, checkSession })
  mountIntegrations(app, db, auth)
  mountMobile(app,db,auth)
  mountDispatch(app,db,auth)
  mountLive(app,db,auth)
  mountConversations(app,db,auth)
  mountWorkspace(app,db,auth)
  ensureCurrentDay()
  app.locals.ensureCurrentDay=ensureCurrentDay
  app.use('/api', (_req, res) => res.status(404).json({ error: '接口不存在' }))
  const dist = resolve(root, process.env.QH_STAGE==='1'?'.sandbox/stage':'dist')
  app.use('/assets',express.static(resolve(dist,'assets'),{immutable:true,maxAge:'1y',index:false}))
  app.use('/assets',(_req,res)=>res.sendStatus(404))
  app.use(express.static(dist,{setHeaders(res,path){if(path.endsWith('index.html'))res.set('Cache-Control','no-cache')}}))
  app.get('/{*path}', (_req, res) => res.sendFile(resolve(dist, 'index.html')))
  app.use((err, _req, res, _next) => {
    if(err.message==='QH_CONTRACT_MANAGED')return res.status(409).json({error:'该员工合同由合同台账维护，请到台账更正日期'})
    if(err.message==='QH_LOCKED_MONTH')return res.status(409).json({error:'该月份已锁定，考勤和薪酬变更已取消。请联系管理员核对月结。'})
    if(err.code==='ERR_SQLITE_ERROR' && err.errcode===5)return res.status(503).json({error:'数据库繁忙，未保存，请稍后重试'})
    const status = err.status || 500
    if (status >= 500) console.error(err)
    const error =
      status === 413
        ? '请求过大'
        : err.type === 'entity.parse.failed'
          ? 'JSON 格式错误'
          : status >= 500
            ? '服务暂时不可用'
            : err.message
    res.status(status).json({ error })
  })
  return app
}

export function startServer() {
  process.umask(0o077)
  const demo = process.env.QH_DEMO !== '0'
  siteOrigin(process.env.QH_SITE_ORIGIN,demo||process.env.QH_DRILL==='1',process.env.QH_SECURE_COOKIE==='1')
  const path = process.env.QH_DB || resolve(root, 'data', demo ? 'demo.sqlite' : 'company.sqlite')
  if(process.env.QH_DRILL==='1')assertDrillPath(path)
  const db = connect(path, demo, process.env.QH_ADMIN_PASSWORD)
  delete process.env.QH_ADMIN_PASSWORD
  const app=createApp(db)
  const port = db.drill ? 0 : Number(process.env.PORT || 4173)
  const daily=setInterval(()=>{try{app.locals.ensureCurrentDay()}catch(err){console.error('到期事项待重试',err.message)}},30000)
  daily.unref()
  const server = app.listen(port, '127.0.0.1', () => {
    const url=process.env.QH_SITE_ORIGIN || 'http://127.0.0.1:'+server.address().port
    console.log('青禾人事 · ' + (db.drill?'恢复演练':demo?'演示':'企业') + ' · '+url)
    if(!db.drill)console.log('问青禾 · '+url+'/#chat\n手机入口 · '+url+'/mobile/')
  })
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    clearInterval(daily)
    app.locals.stopPairing?.()
    app.locals.endLive()
    server.close(() => db.close())
  })
  return server
}
if (isEntrypoint(import.meta))startServer()
