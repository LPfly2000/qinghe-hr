import {expect} from '@playwright/test'
import {journey,nav,click,field,modal,screen} from './browser-fixture.mjs'
import {readFileSync} from 'node:fs'
import Papa from 'papaparse'
import assert from 'node:assert/strict'
async function file(p){
 const ready=p.waitForEvent('download')
 await click(modal(p),'导出 CSV')
 const values=readFileSync(await (await ready).path(),'utf8')
 return Papa.parse(values,{header:true}).data
}
await journey('导出字段与隐私',async({view,db})=>{
 const a=await view()
 await nav(a,'员工档案')
 await a.getByPlaceholder('搜索当前列表').fill('QH0012')
 await click(a,'导出')
 await expect(field(a,'基本工资')).not.toBeChecked()
 await expect(field(a,'手机')).not.toBeChecked()
 await screen(a,'花名册导出')
 const base=await file(a)
 assert.ok(base.length===1&&base[0].工号==='QH0012'&&!Object.hasOwn(base[0],'基本工资')&&base[0].班次)
 await click(a,'导出')
 await field(a,'基本工资').check()
 const pay=await file(a)
 assert.equal(+pay[0].基本工资,db.byId('employees','e12').salary)
 const m=await view('部门主管',360)
 await nav(m,'员工档案')
 await click(m,'导出')
 await expect(field(m,'基本工资')).toHaveCount(0)
 await click(modal(m),'精简名单')
 await screen(m,'手机精简名单')
 const records=await file(m)
 assert.ok(records.length>20&&records.every(x=>x.部门==='生产部'&&Object.keys(x).length===4))
})
