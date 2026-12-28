import React,{useState} from 'react'
import {Download} from 'lucide-react'
import {directoryFields,directoryPresets} from '../shared/exportFields'
import {Modal} from './ui'
import {download} from './shared'

export default function ExportDirectory({data:d,rows,api,notify,close}){
 const [fields,choose]=useState(directoryPresets.花名册)
 const [busy,wait]=useState(false),[err,fail]=useState('')
 function toggle(key){choose(fields.includes(key)?fields.filter(x=>x!==key):[...fields,key])}
 async function submit(){
  if(busy||!fields.length)return
  wait(true)
  try{
   const result=await api('exports/directory',{rows:rows.map(({id,version})=>({id,version})),fields:Object.keys(directoryFields).filter(x=>fields.includes(x))})
   download('员工档案-'+d.today,[result.header,...result.items])
   notify('已导出 '+result.items.length+' 人 · '+result.header.length+' 列')
   close()
  }catch(e){fail(e.message)}finally{wait(false)}
 }
 return <Modal title="导出员工档案" {...{close,busy}} error={err} onSubmit={submit} actions={<button className="act primary" disabled={busy||!fields.length}><Download/>{busy?'正在核对…':'导出 CSV'}</button>}>
  <div className="wide hint">当前筛选名单共 {rows.length} 人，已选 {fields.length} 列。导出前将重新检查权限与档案版本。</div>
  <div className="wide directory-presets">{Object.entries(directoryPresets).map(([label,keys])=><button type="button" className="act" key={label} onClick={()=>choose(keys)}>{label}</button>)}</div>
  <fieldset className="wide directory-check">
    <legend>选择导出字段</legend>
    {Object.entries(directoryFields).filter(([k])=>k!=='salary'||d.user.role==='admin').map(([key,name])=>
     <label key={key}><input type="checkbox" checked={fields.includes(key)} onChange={()=>toggle(key)}/>{name}</label>)}
  </fieldset>
  {(fields.includes('salary')||fields.includes('phone'))&&<div className="wide hint fl-alert">包含{[fields.includes('phone')&&'手机号',fields.includes('salary')&&'基本工资'].filter(Boolean).join('和')}，请限制文件访问范围。操作日志会记录导出人、人数与所选字段。</div>}
  <div className="wide hint">以 UTF-8 存储，工号含前导零时，请在表格软件中将该列按文本导入。更新模板可用于批量更正联系方式、上级工号及到期日。</div>
 </Modal>
}
