import assert from 'node:assert/strict'
import {expect} from '@playwright/test'
import {button,click,nav,screen,journey} from './browser-fixture.mjs'
import {day} from '../server/db.js'

async function ready(p,n){
 await nav(p,'月结管理')
 await expect(p.locator('.close-grid')).toContainText('可进入月结')
 await p.getByLabel('核对说明').fill('两位经办分别核对 '+n)
 const ack=p.getByLabel('已核对所有提醒')
 if(await ack.count())await ack.check()
 await expect(button(p,'锁定本月')).toBeEnabled()
}
async function submit(p,name){
 const reply=p.waitForResponse(r=>r.url().endsWith('/api/closing')&&r.request().method()==='POST')
 await click(p,name)
 return (await reply).status()
}
await journey('两个管理员同时锁月与重新开放，各产生一条操作且不挪用说明',async({view,db,today,login})=>{
 const a=await login()
 await a('manageAccount',{username:'manager',role:'admin'})
 const month=day(today.slice(0,7)+'-01',-1).slice(0,7)
 const sessions=[await view(),await view('部门主管',360)]
 await Promise.all(sessions.map(ready))
 const results=await Promise.all(sessions.map(p=>submit(p,'锁定本月')))
 assert.deepEqual(results.slice().sort(),[200,409])
 for(const [i,p]of sessions.entries()){
  await expect(p.locator('.close-grid')).toContainText('已锁定 · 结算快照')
  await expect(p.getByLabel('开放原因')).toHaveValue('')
  await expect(button(p,'重新开放')).toBeDisabled()
  if(results[i]===409)await expect(p.locator('.close-grid [role="alert"]')).toContainText('已变化')
  await screen(p,'并发锁月'+i)
  await p.getByLabel('开放原因').fill('补充核对报工 '+i)
 }
 assert.equal(db.one('SELECT COUNT(*) n FROM closure_events WHERE month=?',month).n,1)
 assert.equal(db.one('SELECT COUNT(*) n FROM closure_archives WHERE month=?',month).n,1)
 assert.equal(db.one('SELECT reason FROM month_closures WHERE month=?',month).reason,'两位经办分别核对 '+results.indexOf(200))
 const second=await Promise.all(sessions.map(p=>submit(p,'重新开放')))
 assert.deepEqual(second.slice().sort(),[200,409])
 for(const [i,p]of sessions.entries()){
  await expect(p.locator('.close-grid')).toContainText('可进入月结')
  await expect(p.getByLabel('核对说明')).toHaveValue('')
  await expect(button(p,'锁定本月')).toBeDisabled()
  await screen(p,'并发开放'+i)
 }
 assert.equal(db.one('SELECT COUNT(*) n FROM closure_events WHERE month=?',month).n,2)
 assert.equal(db.one('SELECT COUNT(*) n FROM closure_archives WHERE month=?',month).n,1)
 assert.equal(db.one('SELECT reason FROM month_closures WHERE month=?',month).reason,'补充核对报工 '+second.indexOf(200))
})

await journey('核对后新到一笔上月报工，旧检查被拦截、保留同一操作的说明并要求再次核对',async({view,today,roles,db})=>{
 const {a,s}=await roles(),month=day(today.slice(0,7)+'-01',-1).slice(0,7),date=month+'-15'
 const p=await view('管理员',360)
 await ready(p,1)
 const operation=await a('piecework/operation',{action:'create',project:'总装',process:'复测',unit:'件',price:'3.25',effective:date,reason:'返工登记'})
 await s('piecework/submit',{employeeId:'e12',operationId:operation.id,rateId:operation.rateId,quantity:8,rejected:0,due:date,reference:'SIMULTANEOUS-01',detail:'上月补登记'})
 assert.equal(await submit(p,'锁定本月'),409)
 await expect(p.locator('.close-grid')).toContainText('锁定前需要处理')
 await expect(p.locator('.close-grid')).toContainText('报工')
 await expect(p.getByLabel('核对说明')).toHaveValue('两位经办分别核对 1')
 const ack=p.getByLabel('已核对所有提醒')
 if(await ack.count()) await expect(ack).not.toBeChecked()
 await expect(button(p,'锁定本月')).toBeDisabled()
 assert.equal(db.one('SELECT COUNT(*) n FROM closure_archives WHERE month=?',month).n,0)
 await click(p,'核对报工')
 await expect(p.locator('.work h1')).toHaveText('计件记录')
 await screen(p,'月结核对报工')
})
