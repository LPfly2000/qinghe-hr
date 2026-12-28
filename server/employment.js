import {ensure} from './db.js'
import {assertBenefitServiceDates} from './benefits.js'

// An approved departure already governs future work, even before the employee's
// current status changes. A pending review can be cancelled by HR with an audit note.
const scheduled=`FROM requests r JOIN request_flow f ON f.id=r.id
 WHERE r.type='离职' AND r.status='已通过' AND f.effect IN ('待生效','需复核')`
export function scheduledExit(db,id){
 return db.one('SELECT MIN(r.startDate) AS d '+scheduled+' AND r.employeeId=?',id)?.d||''
}
export function plannedExits(db){
 return new Map(db.all('SELECT r.employeeId, MIN(r.startDate) AS d '+scheduled+' GROUP BY r.employeeId').map(x=>[x.employeeId,x.d]))
}
export function checkWithinEmployment(db,id,date,month=false){
 const end=scheduledExit(db,id)
 ensure(!end||date<=(month?end.slice(0,7):end),'已批准 '+end+' 离职，请核实离职计划后再登记后续'+(month?'工资':'事项'),409)
}
export function stopAccess(db,id){
 db.run('DELETE FROM sessions WHERE username IN (SELECT username FROM accounts WHERE employeeId=?)',id)
 db.run('UPDATE accounts SET disabled=1 WHERE employeeId=? AND disabled=0',id)
 db.run('UPDATE integration_keys SET revoked=1 WHERE revoked=0 AND username IN (SELECT username FROM accounts WHERE employeeId=?)',id)
}
// Protect the actual expense/work dates, not payment, submission or review timestamps.
export function checkServiceDates(db,id,date,exit=false){
 assertBenefitServiceDates(db,id,date,exit)
 const op=exit?'>':'<',scope=exit?'晚于离职日期':'早于新的入职日期'
 const asset=db.one(`SELECT substr(a.issuedAt,1,10) AS issued FROM extensions x JOIN asset_assignments a ON a.id=x.id
  WHERE x.app='asset' AND x.employeeId=? AND a.issuedAt IS NOT NULL AND substr(a.issuedAt,1,10)${op}? ORDER BY issued LIMIT 1`,id,date)
 ensure(!asset,'资产发放日期 '+asset?.issued+' '+scope+'，请先核实任职日期和资产领用记录',409)
 const claim=db.one(`SELECT l.spent FROM extensions x JOIN expense_lines l ON l.reportId=x.id
  WHERE x.app='cost' AND x.employeeId=? AND x.status IN ('待核实','待支付','已支付') AND l.spent${op}?
  ORDER BY l.spent LIMIT 1`,id,date)
 ensure(!claim,'报销明细发生日 '+claim?.spent+' '+scope+'，请核实任职日期和费用记录',409)
 const piece=db.one(`SELECT COALESCE(p.day,x.due) AS worked FROM extensions x LEFT JOIN piece_work p ON p.id=x.id
 WHERE x.app='piece' AND x.employeeId=? AND (x.status IN ('已核对','已结算','已入薪') OR x.status='待核对' AND p.id IS NOT NULL)
 AND COALESCE(p.day,x.due)${op}? ORDER BY worked LIMIT 1`,id,date)
 ensure(!piece,'计件报工日期 '+piece?.worked+' '+scope+'，请先核实工单记录',409)
}
export function checkExitRecords(db,id,exitDate){
 checkServiceDates(db,id,exitDate,true)
 const futurePay=db.one("SELECT month,status FROM payroll WHERE employeeId=? AND month>? AND status<>'已作废' ORDER BY month LIMIT 1",id,exitDate.slice(0,7))
 ensure(!futurePay,'离职后 '+futurePay?.month+' 仍有'+futurePay?.status+'工资单，请先在薪酬管理中核实并作废',409)
 const used=db.one("SELECT date FROM attendance WHERE employeeId=? AND date>? AND (status='请假' OR leavePart IS NOT NULL) ORDER BY date LIMIT 1",id,exitDate)
 ensure(!used,'离职后 '+used?.date+' 已批准请假，请先在审批中心销假，跨离职日的假期需按实际日期重提',409)
 const overtime=db.one("SELECT startDate FROM requests WHERE employeeId=? AND startDate>? AND type='加班' AND status='已通过' ORDER BY startDate LIMIT 1",id,exitDate)
 ensure(!overtime,'离职后 '+overtime?.startDate+' 仍有已批加班，请先在审批中心撤销',409)
 ensure(!db.one("SELECT 1 FROM attendance WHERE employeeId=? AND date>? AND (inTime<>'' OR outTime<>'')",id,exitDate),'离职后仍有打卡记录，请核对考勤或更正离职日期',409)
}
