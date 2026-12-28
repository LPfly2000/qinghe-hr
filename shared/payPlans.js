// Fixed inputs, never source text or arbitrary formulas. Quantities consist of
// clock minutes, half-days, or hundredths of an approved hour.
export const paySources={
 days:{title:'实际出勤天数',label:'餐补',unit:'天',unitPrice:'元／天',note:'上下班卡齐全且有效工时大于零，半班假计 0.5 天。'},
 nights:{title:'跨夜班出勤',label:'夜班津贴',unit:'天',unitPrice:'元／天',note:'按开班日统计有有效工时的跨夜班，半班假计 0.5 天。'},
 hours:{title:'实际工时',label:'工时津贴',unit:'小时',unitPrice:'元／小时',note:'打卡时长减实际或计划休息，以整月分钟数计算，最后四舍五入至分。'},
 overtime:{title:'已批加班',label:'加班费',unit:'小时',unitPrice:'元／小时',note:'只用本月已通过且未撤销的时数。单价由企业核定，未区分加班类型。'},
 fixed:{title:'每人固定金额',label:'交通补贴',unit:'份',unitPrice:'元／人',note:'每个选中员工发放一份，不自动按入离职日期折算。'},
 social:{title:'社保个人部分',label:'社保个人部分',side:'minus',unit:'份',note:'取已公开账单中的社保个人金额，缺少对应项目必须先核实。'},
 fund:{title:'个人公积金',label:'个人公积金',side:'minus',unit:'份',note:'取已公开账单中的公积金个人金额，缺少对应项目必须先核实。'}
}
export function formula(line,quantity) {
 const src=paySources[line.source]
 return src.side==='minus'?'按已公开账单':(quantity!=null?quantity+' '+src.unit+' × ':'')+(Number(line.price).toFixed(2)+' '+src.unitPrice)
}
export const planPresets=[
 {title:'考勤补贴',items:['days','nights','overtime']},
 {title:'固定与出勤补贴',items:['fixed','days']},
 {title:'社保与公积金',items:['social','fund']}
]
export const makeRule=source=>({source,label:paySources[source].label,...(paySources[source].side?{}:{price:''})})
