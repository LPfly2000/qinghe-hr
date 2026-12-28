export const sources={
 contractEnd:'合同到期日',probationEnd:'试用期结束日',hireDate:'入职日',anniversary:'入职周年',record:'业务应用跟进日期',field:'扩展档案日期'
}
export const audiences={mine:'仅我使用',leaders:'管理员和主管',company:'全部账号'}
export const cohorts={'':'全部状态','正式':'正式','试用':'试用','待入职':'待入职'}
export const watchName=r=>(r.audience==='mine'?'个人':'企业')+' · '+r.name
export const windowText=r=>r.mode==='empty'?'未填写':(!r.before&&!r.after?'仅当天':
 (r.after?'过去 '+r.after+' 天至':'')+(r.before?'未来 '+r.before+' 天':'今天'))
export const presets=[
 {title:'试用期回访',source:'probationEnd',status:'试用',before:14,after:7,tip:'确认面谈安排和转正申请进度'},
 {title:'到岗准备',source:'hireDate',status:'待入职',before:7,after:0,tip:'核对入职材料与接待人'},
 {title:'入职周年',source:'anniversary',status:'',before:15,after:0,tip:'确认员工是否愿意参与周年活动'},
 {title:'证照复审',source:'record',appId:'license',before:60,after:15,tip:'核实原件与复审安排'}
]
