import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import Papa from 'papaparse'
import {expect} from '@playwright/test'
import {journey,nav,modal,click,field,screen} from './browser-fixture.mjs'
await journey('开通员工账号与设备退出',async({view,db,login,root})=>{
 const a=await view()
 await nav(a,'账号管理')
 await click(a,'邀请员工')
 await field(a,'搜索邀请名单').fill('QH0002')
 const box=modal(a).locator('.enroll-person input')
 await box.check()
 await screen(a,'管理员邀请员工')
 await click(modal(a),'核对名单（1）')
 await click(modal(a),'确认生成')
 await expect(modal(a).locator('.enroll-result')).toHaveCount(1)
 const ready=a.waitForEvent('download')
 await click(modal(a),'下载邀请清单')
 const file=await ready
 const [x]=Papa.parse(readFileSync(await file.path(),'utf8'),{header:true,skipEmptyLines:true}).data
 await file.delete()
 assert.equal(x['工号'],'QH0002')
 await click(modal(a),'我已保存')
 const p=await a.context().browser().newPage({viewport:{width:360,height:760},isMobile:true,hasTouch:true})
 p.setDefaultTimeout(5500)
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 p.on('dialog',d=>d.accept())
 try{
   await p.goto(root)
   await click(p,'激活员工账号')
   await screen(p,'手机账号开通')
   await p.getByLabel('账号',{exact:true}).fill(x['登录账号'])
   await p.getByLabel('一次性激活码').fill(x['一次性激活码'])
   const password='Qinghe-new!2026'
   await p.getByLabel('设置密码',{exact:true}).fill(password)
   await p.getByLabel('确认密码',{exact:true}).fill(password)
   await click(p,'激活账号')
   await expect(p.getByText(/账号已激活/)).toBeVisible()
   await p.getByLabel('密码',{exact:true}).fill(password)
   await click(p,'登录')
   await expect(p.locator('nav')).toBeAttached()
   const second=await login(x['登录账号'],password)
   await click(p,'个人菜单')
   await click(p,'登录设备')
   await expect(modal(p)).toContainText('当前登录')
   await screen(p,'手机设备')
   await click(modal(p),'退出其他设备')
   await expect(modal(p).getByText('退出其他设备')).toHaveCount(0)
   await second.page('工作台',{},401)
   assert.equal(db.one("SELECT COUNT(*) n FROM accounts WHERE employeeId='e2'").n,1)
   assert.deepEqual(errors,[])
 }finally{await p.close()}
})
