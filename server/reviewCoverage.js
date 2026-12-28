import {canReview,stageNames,workTypes} from '../shared/workflow.js'
import {ensure,now} from './db.js'

// Evaluate both stages of a two-step request, including a not-yet-reached
// final stage. Deliberately use the stored route, never today's policy.
export function reviewGaps(db,move=null){
 const users=db.all(`SELECT a.employeeId,a.role,e.department FROM accounts a JOIN employees e ON e.id=a.employeeId
  WHERE a.disabled=0 AND e.status<>'离职' AND e.hireDate<=? AND a.role IN ('admin','manager')`,now().slice(0,10))
 const after=move?users.map(u=>u.employeeId===move.id?{...u,role:move.role||u.role,department:move.department||u.department}:u):users
 const pending=db.all(`SELECT r.id,r.type,r.status,r.employeeId,r.startDate,f.submitterId,f.firstReviewerId,
    f.stage,f.route,f.version,e.department,e.code,e.name
  FROM requests r JOIN employees e ON e.id=r.employeeId LEFT JOIN request_flow f ON f.id=r.id
  WHERE r.status='待审批' ORDER BY r.createdAt,r.rowid`)
 const gaps=[]
 for(const r of pending){
   const current=r.stage||(workTypes.includes(r.type)?'either':'hr')
   const stages=r.route==='double'&&current==='manager'?['manager','hr']:[current]
   const newUnit=r.employeeId===move?.id&&move.department||r.department
   const lost=stages.filter(stage=>{
     const available=(list,dept)=>list.some(u=>(u.role==='admin'||u.department===dept)&&canReview(u,{...r,stage}))
     return !available(after,newUnit)&&(!move||available(users,r.department))
   })
   if(lost.length)gaps.push({...r,missing:lost.map(stage=>stageNames[stage]).join('、')})
 }
 return gaps
}
export function protectRoutes(db,change){
 const gaps=reviewGaps(db,change)
 if(!gaps.length)return
 const r=gaps[0]
 ensure(false,'这次调整会使 '+gaps.length+' 项申请无人审批。'+r.code+' 的'+r.type+'缺少'+r.missing+'，请先补充审批人或办结申请。紧急情况下可停用账号。',409)
}
