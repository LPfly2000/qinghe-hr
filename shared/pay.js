// Amounts are parsed at the boundary and summed in integer fen.
export function fen(value,label='金额'){
 const text=(typeof value==='number'||typeof value==='string')?String(value).trim():''
 if(!/^\d+(\.\d{1,2})?$/.test(text)||text.length>24||Number(text)>1e9)
  throw Object.assign(new Error(label+'须为 0 至 10 亿元的数值，最多两位小数'),{status:400})
 const [whole,part='']=text.split('.')
 return Number(whole)*100+Number(part.padEnd(2,'0'))
}
export const yuan=cents=>Number((cents/100).toFixed(2))
const check=(ok,msg)=>{if(!ok)throw Object.assign(new Error(msg),{status:400})}
export function computePay(row){
 const base=fen(row.base,'基本工资')
 let plus=fen(row.bonus==null||row.bonus===''?0:row.bonus,'增发')
 let minus=fen(row.deduction==null||row.deduction===''?0:row.deduction,'扣减')
 const lines=row.components??[]
 check(Array.isArray(lines)&&lines.length<=40,'每张工资单最多支持 40 个附加项目')
 const names=new Set(['基本工资','其他增发','其他扣减','增发','扣减','合计','实发合计'])
 const components=lines.map(item=>{
   const label=payLabel(item?.label)
   check(label&&label.length<=32&&!/[\x00-\x1f]/.test(label)&&!names.has(label),'请核对工资项目名称，不能重复或留空')
   check(!blocked.has(label)&&!/[\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u.test(label)&&!/^[-=+@]/.test(label),'请核对项目名称，不能使用工资汇总项或不可见字符')
   check(!paySide(label)||item.side===paySide(label),'项目「'+label+'」应为'+(paySide(label)==='minus'?'扣减':'增发')+'，请核对增减方向')
   names.add(label)
   check(['plus','minus'].includes(item.side),'请选择工资项目增减方向')
   const amount=fen(item.amount,label)
   if(item.side==='plus')plus+=amount
   else minus+=amount
   return {label,side:item.side,amount:yuan(amount)}
 })
 check(plus<=1e11&&minus<=1e11,'工资合计超出范围，请核对')
 const total=base+plus-minus
 check(total>=0,'实发金额不可为负')
 check(total<=1e11,'实发合计超出范围，请核对')
 return {base:yuan(base),bonus:yuan(plus),deduction:yuan(minus),total:yuan(total),components}
}
export function editablePay(row,components=[]){
 const other=(side,key)=>yuan(fen(row[key])-components.reduce((total,x)=>x.side===side?total+fen(x.amount):total,0))
 return {...row,components,bonus:other('plus','bonus'),deduction:other('minus','deduction')}
}

// One label has one meaning across manual entry, import and the employee slip.
export const payAdditions=['奖金','补贴','加班费','计件工资','绩效奖励','交通补贴','餐补','补发','提成']
export const payDeductions=['手工扣款','社保个人部分','个人公积金','个人所得税','其他调减']
export const payImportHeaders=['工号','姓名','部门','工资月份','奖金','补贴','加班费','计件工资','手工扣款','社保个人部分','个人公积金','实扣个税']
// Payroll labels are a single vocabulary shared by the editor, CSV importer,
// payroll plans and the historical benefit reconciliation reader.
const payAliases = new Map([
 ['津贴','补贴'], ['个人社保','社保个人部分'], ['实扣社保','社保个人部分'],
 ['个税','个人所得税'], ['实扣个税','个人所得税'], ['实扣公积金','个人公积金'],
 ['公积金个人部分','个人公积金'], ['社保个人扣款','社保个人部分']
])
const directions = new Map([...payAdditions.map(x=>[x,'plus']),...payDeductions.map(x=>[x,'minus'])])
const blocked = new Set(['基本工资','底薪','增发','扣减','其他增发','其他扣减','总计','合计','实发合计','实发','实发工资','应发工资','应发','税前工资','税后工资'])
export function payLabel(value) {
 const raw=typeof value==='string'?value.normalize('NFKC').trim():''
 const key=raw.replace(/[\s\u200b-\u200f\u2060\ufeff]/gu,'')
 return payAliases.get(key) || (directions.has(key)||blocked.has(key) ? key : raw)
}
export const isPaySummary=value=>blocked.has(payLabel(value))
export const paySide=value=>directions.get(payLabel(value))
