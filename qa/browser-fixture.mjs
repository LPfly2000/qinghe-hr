// Real Chrome and a private in-memory server per run. Does not open the user's browser profile.
import {chromium,expect} from '@playwright/test'
import {fixture} from '../tests/fixture.mjs'
import {mkdirSync} from 'node:fs'
import assert from 'node:assert/strict'
const root='.sandbox/browser'
export const button=(p,name)=>p.getByRole('button',{name,exact:true}).first()
export const click=(p,name)=>button(p,name).click()
export const modal=p=>p.locator('dialog:visible').last()
export const field=(p,label)=>modal(p).getByLabel(label).first()
export async function nav(p,name){
 await p.locator('nav').first().waitFor({state:'attached'})
 if(await button(p,'打开导航').isVisible())await click(p,'打开导航')
 await p.locator('nav').getByText(name,{exact:true}).click()
 if(name!=='工作台')await expect(p.locator('.work h1')).toHaveText(name)
}
export async function visitApp(p,name){
 await nav(p,'业务应用')
 await p.locator('button.tile').filter({has:p.getByText(name,{exact:true})}).first().click()
 await expect(p.locator('.work h1')).toHaveText(name)
}
export async function finish(p,name){
 await click(modal(p),name)
 await expect(modal(p)).toHaveCount(0)
}
export async function screen(p,name){
 const dims=await p.evaluate(()=>{
  const body=document.documentElement,dialog=document.querySelector('dialog[open]'),fields=dialog?.querySelector('.fields')
  return {page:body.scrollWidth-body.clientWidth,dialog:dialog?dialog.scrollWidth-dialog.clientWidth:0,fields:fields?fields.scrollWidth-fields.clientWidth:0}
 })
 if(process.env.QH_SHOTS)await p.screenshot({path:root+'/'+name+'.png'})
 for(const [key,v] of Object.entries(dims))assert.ok(v<=1,name+' '+key+' 水平溢出 '+v+'px')
}
export async function journey(name,fn){
 process.env.QH_STAGE='1'
 const f=await fixture()
 const browser=await chromium.launch({channel:'chrome'})
 const errors=[],pages=[]
 mkdirSync(root,{recursive:true})
 async function view(role='管理员',width=1366){
  const mobile=width<=500
  const p=await browser.newPage({viewport:{width,height:mobile?760:910},hasTouch:mobile,isMobile:mobile})
  p.setDefaultTimeout(5500)
  p.on('dialog',dialog=>dialog.accept())
  p.on('pageerror',e=>errors.push(e.message))
  p.on('console',msg=>{if(msg.type()==='error'&&!msg.text().includes('Failed to load resource'))errors.push(msg.text())})
  p.on('response',r=>{if(r.status()>=500)errors.push(r.status()+' '+r.url())})
  pages.push([role,p])
  await p.goto(f.root)
  await click(p,role)
  await p.locator('nav').waitFor({state:'attached'})
  return p
 }
 try{
  await fn({...f,view})
  assert.deepEqual(errors,[])
  console.log('通过 · '+name)
 }catch(err){
  console.error(errors)
  for(const [role,p] of pages)if(!p.isClosed()){
   console.error(role,(await p.locator('body').innerText()).slice(-400))
   await p.screenshot({path:root+'/检查-'+name+'-'+role+'.png'}).catch(()=>{})
  }
  throw err
 }finally{await browser.close();await f.close()}
}
