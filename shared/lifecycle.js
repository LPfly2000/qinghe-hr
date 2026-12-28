// These are editable starting points for manually launched plans. Dates are relative to the HR event.
export const journeys={
 onboard:{label:'入职任务',anchor:'入职日',start:'待办理',review:'办理中',done:'已完成',tasks:[
  ['入职材料与合同核对','人事核对入职资料、合同签署情况与归档位置。',0,'人事'],
  ['工位、工具与账号交付','按岗位准备工位、系统账号和必要工具，交付后登记领用情况。',0,'部门'],
  ['岗位培训与适应跟进','确认带教人、岗位要求、首周任务与沟通时间。',6,'部门']
 ]},
 trial:{label:'试用期跟踪',anchor:'试用到期日',start:'待面谈',review:'跟进中',done:'已完成',tasks:[
  ['试用期面谈','请员工和带教人一起回顾岗位适应情况、目标与需要的支持。',-14,'部门'],
  ['转正材料核对','核对试用期目标和材料，转正请另行走审批。',-5,'人事']
 ]},
 handover:{label:'离职交接',anchor:'离职日',start:'待交接',review:'验收中',done:'已结清',tasks:[
  ['交接工作与接收人确认','列出未完成事项、后续联系人和资料存放位置，由接收人确认。',-1,'部门'],
  ['归还资产与工器具','对照资产领用台账核对电脑、门禁、工装与工具，台账需另行更新。',0,'人事','asset'],
  ['撤销业务系统权限','青禾账号将在离职生效时停用。请另行办理邮箱、门禁及其它系统的权限回收。',0,'人事'],
  ['核对薪资、合同和离职手续','在各自台账核对最终工资及合同，记录办理结果。不要在任务中填写金额。',1,'人事']
 ]}
}
export const isJourney=key=>typeof key==='string'&&Object.hasOwn(journeys,key)
export const isFinished=row=>row.status===journeys[row.app]?.done||row.status==='已取消'
