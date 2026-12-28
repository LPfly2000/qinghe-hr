const key = text => (text||'').normalize('NFKC').replace(/[\s\u200b-\u200d\ufeff]/gu,'').toLowerCase()
const fixed = new Set(['员工','工号','跟进/到期日','跟进日期','状态','处理回复','最后更新','操作'])
// Preserve the original fields of legacy forms without permitting a new ambiguity.
export function labelConflict(title,detail,extra,legacy){
 const labels=[title,detail||'办理说明',...extra]
 const old=legacy?[legacy.title,legacy.detail,...legacy.extra.map(x=>x[1])]:[]
 const seen=new Map()
 for(const [index,text] of labels.entries()){
   const id=key(text)
   if(!id)return '请填写有效的字段标题'
   const unchanged=old[index]===text
   if((fixed.has(id)||id==='详情'&&index!==1)&&!unchanged)return '“'+text+'”是固定栏目名称，请更换字段标题'
   const earlier=seen.get(id)
   if(earlier!==undefined&&(!unchanged||old[earlier]!==labels[earlier]))return '“'+text+'”与其他字段重名，请核对主字段、说明栏和附加字段'
   seen.set(id,index)
 }
 return ''
}
