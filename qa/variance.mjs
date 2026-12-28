import {expect} from '@playwright/test'
import {journey,nav,screen,click,field,modal,button} from './browser-fixture.mjs'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {readFileSync} from 'node:fs'
import Papa from 'papaparse'
const axe=process.argv.includes('--axe')
const pageOf=async(view,role,width)=>{
 const p=await view(role,width)
 if(axe){
   await p.addInitScript({path:process.env.QH_AXE_PATH||resolve('node_modules/axe-core/axe.min.js')})
   await p.reload()
   await p.locator('nav').first().waitFor({state:'attached'})
 }
 return p
}
async function verify(p,name){
 await screen(p,name)
 if(axe){
    const issues=await p.evaluate(async()=>{
      const r=await window.axe.run(document,{runOnly:['wcag2a','wcag2aa','wcag21aa','best-practice']})
      return r.violations.map(v=>[v.id,v.nodes.map(x=>x.target),v.nodes[0].failureSummary])
    })
    assert.deepEqual(issues,[],name+' '+JSON.stringify(issues).slice(0,1700))
 }
}
async function open(p){
 await nav(p,'薪酬管理')
 await click(p,'变动核对')
 await expect(p.locator('.pv-summary')).toBeVisible()
}
const row=p=>p.locator('.pv-page tbody tr').filter({hasText:'QH0012'})
await journey('核对工资变动与手机确认，过期说明重新核对，员工查看个人变化',async({view,today,db,login})=>{
 const month=today.slice(0,7),api=await login()
 const a=await pageOf(view,'管理员',1390)
 await open(a)
 await expect(a.getByLabel('核对月份')).toHaveValue(month)
 await verify(a,'工资变动核对')
 await a.getByLabel('搜索工资变动').fill('QH0012')
 await expect(row(a)).toHaveCount(1)
 await click(row(a),'核对')
 await field(a,'核对说明').fill('请复核本月薪酬明细与出勤')
 await verify(a,'工资变动逐项')
 const {slip}=await api('payroll/item?id=p12d')
 await api.save('payroll',{...slip,bonus:73.61,deduction:10})
 await click(modal(a),'标为待跟进')
 await expect(modal(a)).toContainText('记录已变化')
 await expect(button(modal(a),'确认已核对')).toHaveCount(0)
 await click(modal(a),'读取最新差异')
 await expect(modal(a)).toContainText('73.61')
 await expect(field(a,'核对说明')).toHaveValue('请复核本月薪酬明细与出勤')
 await click(modal(a),'标为待跟进')
 await expect(row(a)).toContainText('待跟进')
 const pending=a.waitForEvent('download')
 await click(a,'导出核对表')
 const download=await pending
 const rows=Papa.parse(readFileSync(await download.path(),'utf8'),{header:true,skipEmptyLines:true}).data
 await download.delete()
 assert.equal(rows.length,1)
 assert.equal(rows[0].进度,'待跟进')
 assert.equal(rows[0].工号,'QH0012')
 assert.equal(Number(rows[0]['实发变化（元）']),Math.round((db.byId('payroll','p12d').total-db.byId('payroll','p12').total)*100)/100)
 await api('payroll/preview',{ids:['p12d']},409)
 const b=await pageOf(view,'管理员',360)
 await open(b)
 await b.locator('.pv-filters').getByRole('button',{name:/待跟进/}).click()
 await expect(row(b)).toHaveCount(1)
 await verify(b,'手机核对队列')
 await click(row(b),'核对')
 await modal(b).getByText(/核对记录 ·/).click()
 await expect(modal(b)).toContainText('请复核本月薪酬明细与出勤')
 await field(b,'核对说明').fill('已核实补贴并联系员工')
 await verify(b,'手机逐项核对')
 await click(modal(b),'确认已核对')
 await expect(modal(b)).toHaveCount(0)
 await expect(row(b)).toHaveCount(0)
 const body={ids:['p12d']}
 const check=await api('payroll/preview',body)
 await api('payroll/publish',{...body,token:check.token,reason:'已核实允许发布'})
 const s=await pageOf(view,'员工',360)
 await nav(s,'薪酬管理')
 await expect(button(s,'变动核对')).toHaveCount(0)
 await click(s.locator('tbody tr').filter({hasText:month}),'查看')
 await modal(s).locator('.pv-own summary').click()
 await expect(modal(s)).toContainText('73.61')
 await expect(modal(s)).not.toContainText('已核实补贴并联系员工')
 await verify(s,'员工本月工资变化')
 await click(modal(s),'确认收悉')
 await expect(modal(s)).toHaveCount(0)
})
