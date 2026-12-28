// Only used by the HR closing preview. Never emit raw work slips, component
// breakdowns or insurance bases to the manager-facing monthly aggregate.
import {latestNotes} from './payVariance.js'
import {trialChanges} from './payPlans.js'
import {benefitState} from './benefits.js'
import {linkedAmount} from './piecework.js'

export function closingInputs(db,month,from,to,people) {
 const evidence=[]
 const flags={blockers:new Map(),warnings:new Map()}
 const totals={pieceTickets:0,piecePosted:0,pieceCents:0,benefitCount:0,benefitOwn:0,benefitCompany:0}
 function flag(r,description,key,block=false,count=1){
   const bucket=block?flags.blockers:flags.warnings
   bucket.set(key,(bucket.get(key)||0)+count)
   if(!r.flags.includes(description))r.flags.push(description)
 }
 const pieces = db.all(`SELECT x.id,x.employeeId,x.status,x.version,w.total FROM extensions x
  LEFT JOIN piece_work w ON w.id=x.id WHERE x.app='piece' AND x.due>=? AND x.due<? ORDER BY x.id`,from,to)
 evidence.push(pieces.filter(x=>people.has(x.employeeId)))
 for(const x of pieces){
   const r=people.get(x.employeeId)
   if(!r||x.status==='已作废')continue
   const p=r.piece??={tickets:0,open:0,posted:0,cents:0,legacy:0}
   p.tickets++
   totals.pieceTickets++
   if(x.total===null){
     p.legacy++
     if(x.status!=='已结算')flag(r,'旧计件待结算',' 条旧计件台账未注明外部结算，请核实')
   }else if(x.status==='已入薪'){
     p.posted++
     totals.piecePosted++
     totals.pieceCents+=x.total
     p.cents+=x.total
   }else if(x.status==='已退回'){
     flag(r,'报工已退回',' 条报工已退回，锁定后无法修改或重提')
   }else if(x.status==='待核对'){
     p.open++
     flag(r,'报工待核对',' 条报工待核对，请先核对、退回或作废',true)
   }else if(x.status==='已核对'){
     p.open++
     if(x.total>0){
       p.unposted=(p.unposted||0)+x.total
       if(r.paid)flag(r,'已发工资未关联报工',' 条报工未走计件入薪，工资已发布。请逐单核实是否另行支付或需更正，核对说明中写明处理依据')
       else flag(r,'计件未入薪',' 条有金额的报工已核对但未入薪，请先入薪或撤销核对',true)
     }
     else flag(r,'零金额报工',' 条零金额报工未入薪，请核实数量和质检结果')
   }
 }
 const postings=db.all(`SELECT t.id,t.workerId,t.cents,t.slipId,p.status,m.components
   FROM piece_postings t JOIN payroll p ON p.id=t.slipId LEFT JOIN pay_meta m ON m.id=p.id
   WHERE t.month=? ORDER BY t.id`,month)
 for(const x of postings){
   if(!people.has(x.workerId))continue
   const amount=linkedAmount(x.components)
   evidence.push([x.id,x.workerId,x.cents,x.slipId,x.status,amount])
   const r=people.get(x.workerId)
   if(!r)continue
   if(x.cents!==r.piece?.cents)flag(r,'报工与入薪批次不符',' 人的工单与入薪批次合计不一致',true)
   if(x.status==='已作废'||amount!==x.cents)flag(r,'计件与工资有差异',' 人的工资单已作废或计件项目与入薪批次有差异，请核实更正凭据')
 }
 if(db.one('SELECT 1 FROM benefit_bills WHERE month=? UNION ALL SELECT 1 FROM benefit_members WHERE month<=? LIMIT 1',month,month)){
  for(const [id,{row,bill,review,member,rate}] of benefitState(db,month).data){
    if(!member&&!bill)continue
    const r=people.get(id)
    if(!r)continue
    evidence.push([id,member?.id,rate?.id,bill?.id,bill?.version,bill?.status,review?.id,row.comparison?.key,row.stale])
    const current=bill&&bill.status!=='已取消'
    if(!current){
      if(row.eligible&&row.membership==='在保'){
       r.benefit={status:row.status}
       flag(r,'在保无账单',' 名在保人员暂无有效福利账单，请确认是否遗漏')
      }
      continue
    }
    r.benefit={status:row.status,own:bill.own,company:bill.company,check:row.comparison?.review,match:row.comparison?.status}
    totals.benefitCount++
    totals.benefitOwn+=bill.own
    totals.benefitCompany+=bill.company
    if(!row.eligible||row.stale)flag(r,'福利须重算',' 张福利账单与任职、方案或基数不符，请先处理',true)
    else if(row.status==='待公开')flag(r,'福利待公开',' 张福利账单尚未公开，请先公开或取消',true)
    else if(['需复核','待处理'].includes(row.comparison?.review))flag(r,'福利对账待处理',' 张福利对账待处理或需复核',true)
    else if(row.comparison?.review!=='已核实')flag(r,'福利未核对',' 张已公开福利账单未对账，请核实工资扣项')
  }
 }
 for(const [id,entry] of latestNotes(db,month)){
   const row=people.get(id)
   if(!row)continue
   evidence.push([id,entry.id,entry.outcome])
   if(entry.outcome==='待跟进'){
     row.variancePending=true
     flag(row,'工资变动待跟进',' 人的工资变动仍待跟进，请在工资变动核对表处理',true)
   }
 }
 evidence.push(trialChanges(db,month,people))
 const changed=[...people.values()].filter(r=>r.trialChanges)
 if(changed.length)flags.warnings.set(' 人的工资试算依据或项目已变化，请核实差异',changed.length)
 const summaries=items=>[...items.entries()].map(([key,count])=>count+key)
 return {totals,evidence,warnings:summaries(flags.warnings),blockers:summaries(flags.blockers)}
}
