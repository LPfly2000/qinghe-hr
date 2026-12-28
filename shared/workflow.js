import {leaveParts} from './halfDay.js'
// Public rules are also used for the explanatory UI. Permissions are always checked again on the server.
export const workTypes=['请假','补卡','加班']
export const personnelTypes=['转正','调岗','晋升','离职']
export const defaultRoutes = Object.fromEntries([...workTypes,...personnelTypes].map(type=>[type,workTypes.includes(type)?'either':'hr']))
export const routeNames={either:'同部门主管或管理员',hr:'管理员终审',double:'部门主管初审 → 管理员终审'}
export const stageNames={either:'主管或管理员',manager:'主管初审',hr:'管理员终审',done:'已结束'}
export const kinds=['事假','病假','年假','调休','婚假','产假','陪产假','其他']
export function canReview(user,r){
 if(r.status!=='待审批'||r.employeeId===user.employeeId||r.submitterId===user.employeeId||r.firstReviewerId===user.employeeId)return false
 const stage=r.stage||(workTypes.includes(r.type)?'either':'hr')
 // Rows passed to this helper must already be scoped to the department.
 return user.role==='admin'?(stage==='hr'||stage==='either'):user.role==='manager'&&(stage==='manager'||stage==='either')
}
export function canWithdraw(user,r){
 return r.status==='待审批'&&(r.submitterId?r.submitterId===user.employeeId:r.employeeId===user.employeeId)
}
export function displayRequestStatus(r){
 if(r.status==='待审批'&&r.route==='double')return stageNames[r.stage]||r.status
 return ['待生效','需复核'].includes(r.effect)?r.effect:r.status
}
export function flowLabel(r){
 if (r.type==='请假')return [r.leaveKind||'请假',leaveParts[r.leavePart],r.startDate===r.endDate?r.startDate:r.startDate+' 至 '+r.endDate,r.days&&r.days+' 天'].filter(Boolean).join(' · ')
 if (r.type==='加班')return r.startDate+' · '+r.hours+' 小时'
 if (r.type==='补卡')return r.startDate+' · '+[r.inTime&&'上班 '+r.inTime,r.outTime&&'下班 '+r.outTime].filter(Boolean).join('、')
 return [r.startDate,r.targetDepartment,r.targetPosition,r.targetLevel].filter(Boolean).join(' · ')
}
