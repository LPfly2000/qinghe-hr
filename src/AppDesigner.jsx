import React,{useState,useRef} from 'react'
import {Copy,Download,History,Settings2,Upload} from 'lucide-react'
import {Modal,RemoteStatus} from './ui'
import {useRemote} from './remote'
import {labelConflict} from '../shared/appLabels'
import {accessLabels} from '../shared/catalog'
import './designer.css'

const types={text:'文本',date:'日期',number:'非负数',money:'金额',count:'正整数',choice:'单选'}
const blank={name:'',title:'事项名称',access:'private',lead:7,detail:'办理说明',stages:'待办理 / 办理中 / 已完成',tip:'',extra:[]}
const templates=[
 ['空白应用',blank],
 ['工装申领',{name:'工装申领',title:'品类',access:'service',lead:3,stages:'待受理 / 制作中 / 已发放',tip:'核对尺寸及件数，发放后请本人确认',extra:[{label:'尺寸',type:'choice',options:'XS / S / M / L / XL / XXL'},{label:'件数',type:'count'},{label:'补充规格',type:'text',required:false}]}],
 ['办公用品领用',{name:'办公用品领用',title:'用品名称',access:'service',lead:2,stages:'待受理 / 备货中 / 已领取',extra:[{label:'申请数量',type:'count'},{label:'单位',type:'choice',options:'个 / 件 / 包 / 盒 / 箱'}]}],
 ['岗位带教',{name:'岗位带教记录',title:'带教项目',access:'team',stages:'待安排 / 进行中 / 已验收',lead:5,extra:[{label:'带教人',type:'text'},{label:'开始日期',type:'date'},{label:'实操次数',type:'count',required:false}]}],
 ['技能津贴',{name:'技能津贴核定',title:'津贴名称',access:'personal',stages:'待核定 / 已核定 / 已归档',lead:5,tip:'发放需另外录入工资项目',extra:[{label:'适用月份',type:'text'},{label:'核定金额',type:'money'}]}],
 ['证件续办',{name:'员工证件续办',title:'证件类型',access:'private',stages:'待核实 / 补充材料 / 办理中 / 已完成',lead:30,tip:'核对有效期并确认续办进度，避免填写完整证件号',extra:[{label:'受理单位',type:'text',required:false},{label:'提交时间',type:'date',required:false}]}],
]
const normalize=x=>({...blank,...x,extra:x.extra.map(e=>({required:true,options:'',...e}))})
function form(def){
 if(!def)return blank
 const {name,title,access,lead,detail,tip,stages,extra,fieldRules}=def
 return normalize({name,title,access,lead:lead??7,detail,tip:tip||'',stages:stages.join(' / '),
   extra:extra.map(([key,label,type])=>{
    const rule=fieldRules?.[key]
    return {label,type:rule?.options?'choice':type,required:rule?.required??true,options:rule?.options?.join(' / ')||''}
   })})
}
function templateFile(values){
 const block={format:'qinghe.app/1',template:values}
 const url=URL.createObjectURL(new Blob([JSON.stringify(block,null,2)],{type:'application/json'}))
 const el=document.createElement('a')
 el.download=(values.name||'自建应用')+'-配置.json';el.href=url;el.click()
 setTimeout(()=>URL.revokeObjectURL(url),4000)
}
function importForm(text){
 const block=JSON.parse(text)
 const t=block?.template
 if(!t||block.format!=='qinghe.app/1'||!Array.isArray(t.extra)||t.extra.length>12||!Object.hasOwn(accessLabels,t.access)||!Number.isInteger(Number(t.lead)))throw Error('模板内容不正确')
 const simple=x=>{if(typeof x!=='string'||x.length>1400)throw Error('字段内容不正确');return x}
 const values=Object.fromEntries(['name','title','stages','detail','tip','access'].map(k=>[k,simple(t[k])]))
 return {...values,lead:Number(t.lead),extra:t.extra.map(x=>{
  if(!x||!Object.hasOwn(types,x.type)||typeof x.required!=='boolean')throw Error('字段类型不正确')
  return {label:simple(x.label),type:simple(x.type),required:x.required,options:simple(x.options||'')}
 })}
}
function VersionPanel({def,copy}){
 const [version,setVersion]=useState('')
 const request=useRemote('designer?'+new URLSearchParams({app:def.id,...(version?{version}:{})}),def.version)
 const data=request.result
 return <details className="wide designer-versions">
 <summary><History size={15}/> 版本记录 · 当前第 {def.version||1} 版</summary>
 <RemoteStatus request={request}>{data&&<>
 <select aria-label="查看配置版本" value={version||String(def.version||1)} onChange={e=>setVersion(e.target.value)}>
  {data.history.map(x=><option key={x.version} value={x.version}>第 {x.version} 版 · {x.action} · {x.actor} · {x.stamp.slice(0,16)}</option>)}
 </select>
 <div className="designer-preview">
 <strong>{data.definition.name} · {accessLabels[data.definition.access]}</strong>
 <p>{data.definition.stages.join(' → ')}</p>
 <p>{data.history.find(x=>x.version===data.definition.version)?.changed.join('、')}</p>
 <p>提前 {data.definition.lead} 天提醒　{data.definition.tip}</p>
 <ul>{form(data.definition).extra.map(x=><li key={x.label}>{x.label}　{types[x.type]}　{x.required?'必填':'选填'}　{x.type==='choice'?x.options:''}</li>)}</ul>
 <div className="buttons">
  <button type="button" className="act" onClick={()=>templateFile(form(data.definition))}><Download/>下载此版模板</button>
  <button type="button" className="act" onClick={()=>copy(form(data.definition))}><Copy/>复制为新应用</button>
 </div>
 </div>
 </>}</RemoteStatus></details>
}

export default function AppDesigner({modal,data,api,close,refresh,notify,open,go}){
 const row=modal.row
 const def=data.customApps.find(d=>d.id===row.id)
 const archive=!!row.id&&row.mode!=='configure'
 const [v,change]=useState(()=>row.template||form(def))
 const [err,fail]=useState(''),[busy,wait]=useState(false)
 const file=useRef()
 const title=archive?(row.archived?'归档应用':'恢复应用'):def?'应用设置':'创建应用'
 const disabled=!!def?.archived&&!archive
 const set=p=>{change(x=>({...x,...p}));fail('')}
 const modify=(index,patch)=>set({extra:v.extra.map((x,i)=>i===index?{...x,...patch}:x)})
 async function upload(e){
   const input=e.currentTarget,f=input.files?.[0];input.value=''
   if(!f)return
   try{
    if(f.size>64*1024)throw Error('文件过大')
    const form=importForm(await f.text())
    set(form)
   }catch{fail('不能导入，请选择青禾导出的应用模板 JSON，文件大小不超过 64 KB')}
 }
 async function submit(){
  if(busy||disabled)return
  wait(true)
  try{
    const extra=v.extra.map(x=>({label:x.label,type:x.type,required:x.required,...(x.type==='choice'?{options:x.options.split(/[，,、/]/).map(s=>s.trim())}:{})}))
    const issue=!archive&&labelConflict(v.title,v.detail,extra.map(x=>x.label),def)
    if(issue)throw Error(issue)
    const body=archive?row:{...v,extra,...(def?{id:def.id,mode:'configure',version:row.version}:{} )}
    const result=await api('designer',body)
    close()
    try{await refresh();notify(title+'已保存 · 第 '+result.version+' 版')}catch{notify('配置已保存，请刷新后查看')}
  }catch(error){fail(error.message)}finally{wait(false)}
 }
 function field(key,label,limit,options={}){
  const {wide,required=true,lock=false,placeholder,number}=options
  return <label className={wide?'wide':''} key={key}>
    <span>{label}{required&&!lock&&<em> *</em>}</span>
    <input value={v[key]} type={number?'number':'text'} maxLength={limit} min={number?0:undefined} max={number?365:undefined}
      onChange={e=>set({[key]:e.target.value})} disabled={disabled||lock} required={required} placeholder={placeholder}/>
  </label>
 }
 if(archive)return <Modal title={title} onSubmit={submit} error={err} {...{busy,close}}>
   <div className="wide hint">「{row.name}」{row.archived?'归档后仅管理员可查阅，保留历史记录。':'将对原授权人员重新开放，恢复未办提醒。'}</div>
   <div className="wide hint">归档不会撤销接口密钥。恢复后，仍然有效且有权访问的密钥可再次调用该应用。永久停用前请核对授权范围。
    <button type="button" className="link" disabled={busy} onClick={()=>{close();go('开放接口',{appId:row.id,appName:row.name})}}>检查关联密钥</button>
   </div>
 </Modal>
 if(row.id&&!def)return <Modal title={title} close={close}><div className="hint wide">应用已不可用，请刷新后查看</div></Modal>
 return <Modal className="designer" title={title} onSubmit={disabled?undefined:submit} error={err} {...{close,busy}}
  actions={!disabled&&<button className="act primary" disabled={busy}>{def?'保存新版本':'保存'}</button>}>
  {def?<VersionPanel def={def} copy={template=>open('designer',{template:{...template,name:(template.name.slice(0,20)+'副本')}})}/>:
   <div className="wide designer-start">
    <select aria-label="选择起始模板" value="" onChange={e=>e.target.value!==''&&set(normalize(templates[Number(e.target.value)][1]))}>
     <option value="">使用起始模板</option>
     {templates.map(([label],i)=><option value={i} key={label}>{label}</option>)}
    </select>
    <button type="button" className="act" onClick={()=>file.current.click()}><Upload/>导入模板</button>
    <input hidden ref={file} type="file" aria-label="选择模板文件" accept=".json,application/json" onChange={upload}/>
   </div>}
  {field('name','应用名称',24,{lock:!!def,placeholder:'例如 工装申领'})}
  {field('title','主字段名称',24,{lock:!!def})}
  <label className="wide">数据权限<select disabled={!!def} value={v.access} onChange={e=>set({access:e.target.value})}>
    {Object.entries(accessLabels).map(([val,text])=><option key={val} value={val}>{text}</option>)}
  </select></label>
  {field('stages','状态列表（斜线分开，末项视为完结）',160,{wide:true})}
  {field('detail','说明栏标题',120,{wide:true})}
  {field('lead','提前提醒天数（0–365）',3,{number:true})}
  {field('tip','提醒时的办理建议',160,{required:false,placeholder:'如 核对尺寸后再发放'})}
  <div className="wide designer-head"><strong>补充字段 · {v.extra.length} / 12</strong>
   {!disabled&&<button className="link" type="button" disabled={v.extra.length>=12} onClick={()=>set({extra:[...v.extra,{label:'',required:true,type:'text',options:''}]})}>＋ 添加字段</button>}
  </div>
  {v.extra.map((x,i)=>{
   const fixed=i<(def?.extra.length||0)
   return <div className="wide designer-field" key={i}>
    <input aria-label={'字段名称 '+(i+1)} required maxLength={24} placeholder="字段名称" disabled={fixed||disabled} value={x.label} onChange={e=>modify(i,{label:e.target.value})}/>
    <select aria-label={'字段类型 '+(i+1)} disabled={fixed||disabled} value={x.type} onChange={e=>modify(i,{type:e.target.value})}>
     {Object.entries(types).map(([key,name])=><option key={key} value={key}>{name}</option>)}
    </select>
    <label className="designer-required"><input type="checkbox" disabled={disabled} checked={x.required} onChange={e=>modify(i,{required:e.target.checked})}/>必填</label>
    {!fixed&&<button type="button" className="link" onClick={()=>set({extra:v.extra.filter((_,j)=>i!==j)})}>移除</button>}
    {x.type==='choice'&&<label className="wide">选项（斜线分开）<input required disabled={disabled} maxLength={1300} placeholder="S / M / L" value={x.options} onChange={e=>modify(i,{options:e.target.value})}/></label>}
   </div>
  })}
  <div className="wide hint">{def?'可追加字段、单选项、中间状态，修改必填规则及提醒。旧记录保持原值，再次编辑时需通过新版校验。变更访问范围请复制为新应用。':'发布后生成员工归属、跟进日、状态、说明和专属跟进助手。仅导入字段配置，不含员工数据。'}</div>
 </Modal>
}
