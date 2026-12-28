import {conversationSchema} from './conversations.js'
import {mobileSchema} from './mobile.js'
import {dispatchSchema} from './dispatch.js'
import {assistantSchema} from './assistants.js'
import {accountReviewSchema} from './accountReview.js'
import {attributeRequestSchema} from './attributeRequests.js'
import {attributeSchema} from './attributes.js'
import {workforceSchema} from './workforce.js'
import {designerSchema} from './designer.js'
import {surveySchema} from './surveys.js'
import {policySchema} from './policies.js'
import {appAuditSchema} from './appQuery.js'
import {lifecycleSchema} from './lifecycle.js'
import {contractSchema} from './contracts.js'
import {organizationSchema} from './organization.js'
import {pieceworkSchema} from './piecework.js'
import {enrollmentSchema} from './accessInvites.js'
import {approvalRulesSchema} from './approvalRules.js'
import {leaveDeskSchema} from './leaveDesk.js'
import {promotionSchema} from './performancePromotion.js'
import {varianceSchema} from './payVariance.js'
import {accessAuditSchema} from './accessAudit.js'
import {sessionPolicySchema} from './sessionPolicy.js'
import {qualificationSchema} from './qualification.js'
import {approvalDeskSchema} from './approvalDesk.js'
import {materialSchema} from './materials.js'
import {payPlanSchema} from './payPlans.js'
import {watchSchema} from './watches.js'
import {planningSchema} from './planning.js'
import {timeclockSchema} from './timeclock.js'
import {benefitSchema} from './benefits.js'
import {assetSchema} from './assets.js'
import {expenseSchema} from './expenses.js'
import {payrollImportSchema} from './payrollImport.js'
import {paySchema} from './payroll.js'
import {talentSchema} from './talent.js'
import {employeeServiceSchema} from './employeeService.js'
import {leaveSchema,halfDaySchema} from './leave.js'
import {performanceSchema,performanceCycleSchema} from './performance.js'
// Forward-only, transactional migrations, also used by upgrades from the original release.
// Keep application records intact. Recovery is a separate verified backup, never a down migration.
import {workflowSchema} from './schemaV2.js'
import { ensure, now } from './db.js'

const migrations = [
  [1, '会话边界与常用查询索引', (db, exec) => {
    if (!db.all('PRAGMA table_info(sessions)').some(c=>c.name==='context')) exec('ALTER TABLE sessions ADD COLUMN context TEXT')
    // Old sessions never had a public context identifier. Require one re-login after upgrading.
    exec(`DELETE FROM sessions WHERE context IS NULL;
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
    CREATE INDEX IF NOT EXISTS sessions_account ON sessions(username);
    CREATE INDEX IF NOT EXISTS employee_department ON employees(department, status);
    CREATE INDEX IF NOT EXISTS review_period ON reviews(period,employeeId);
    CREATE INDEX IF NOT EXISTS payroll_month ON payroll(month,status,employeeId);
    CREATE INDEX IF NOT EXISTS request_status ON requests(status,createdAt DESC);
    CREATE INDEX IF NOT EXISTS request_start ON requests(startDate,employeeId);
    CREATE INDEX IF NOT EXISTS request_type_date ON requests(type,employeeId,status,startDate,endDate);
    CREATE INDEX IF NOT EXISTS logs_created ON logs(createdAt DESC);`)
  }],
  [2,'月结保护与审计', (db,exec)=>{
    exec(`CREATE TABLE IF NOT EXISTS month_closures(
       month TEXT PRIMARY KEY, locked INTEGER NOT NULL DEFAULT 1, actor TEXT NOT NULL, changedAt TEXT NOT NULL,
       reason TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, snapshot TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS closure_events(
       id TEXT PRIMARY KEY, month TEXT NOT NULL, action TEXT NOT NULL, actor TEXT NOT NULL, reason TEXT NOT NULL, createdAt TEXT NOT NULL, summary TEXT NOT NULL);`)
    for(const [table,field] of [['attendance','date'],['payroll','month']]){
      for(const op of ['UPDATE','INSERT','DELETE']){
        const refs=op==='UPDATE'?['NEW','OLD']:[op==='INSERT'?'NEW':'OLD']
        const months=refs.map(x=>'substr('+x+'.'+field+',1,7)').join(',')
        exec(`CREATE TRIGGER IF NOT EXISTS ${table}_month_locked_${op} BEFORE ${op} ON ${table}
        WHEN EXISTS(SELECT 1 FROM month_closures WHERE locked=1 AND month IN (${months}))
        BEGIN SELECT RAISE(ABORT,'QH_LOCKED_MONTH'); END;`)
      }
    }
  }],  [3,'审批流、人员异动与通知',workflowSchema],
  [4,'绩效周期和复核历史',performanceSchema],
  [5,'按排班核假与授予历史',leaveSchema],
  [6,'员工自助与资料更正',employeeServiceSchema],
 [7,'工资发布、反馈和更正历史',paySchema],
 [8,'人才培养与资格追踪',talentSchema],
 [9,'组织关系与历史基线',organizationSchema],
 [10,'薪酬复核与更正提案',(db,exec)=>{
   exec("CREATE TABLE IF NOT EXISTS pay_proposals(id TEXT PRIMARY KEY REFERENCES payroll(id),authorId TEXT NOT NULL,author TEXT NOT NULL,baseVersion INTEGER NOT NULL,proposed TEXT NOT NULL,reason TEXT NOT NULL,createdAt TEXT NOT NULL)")
 }],
 [11,'账号变更版本和封账快照',(db,exec)=>{
  if(!db.all('PRAGMA table_info(accounts)').some(row=>row.name==='version'))exec('ALTER TABLE accounts ADD COLUMN version INTEGER NOT NULL DEFAULT 1')
  exec(`CREATE TRIGGER IF NOT EXISTS accounts_version AFTER UPDATE ON accounts
     WHEN NEW.version=OLD.version BEGIN UPDATE accounts SET version=OLD.version+1 WHERE username=NEW.username; END;
   CREATE TABLE IF NOT EXISTS closure_archives (
     id TEXT PRIMARY KEY REFERENCES closure_events(id),month TEXT NOT NULL,version INTEGER NOT NULL,snapshot TEXT NOT NULL,UNIQUE(month,version));
   CREATE TRIGGER IF NOT EXISTS closure_archives_update BEFORE UPDATE ON closure_archives BEGIN SELECT RAISE(ABORT,'结算历史不可更改'); END;
   CREATE TRIGGER IF NOT EXISTS closure_archives_delete BEFORE DELETE ON closure_archives BEGIN SELECT RAISE(ABORT,'结算历史不可更改'); END;
   CREATE TRIGGER IF NOT EXISTS closure_archives_insert BEFORE INSERT ON closure_archives WHEN EXISTS (SELECT 1 FROM closure_archives WHERE id=NEW.id OR (month=NEW.month AND version=NEW.version))
   BEGIN SELECT RAISE(ABORT,'结算历史不可替换'); END;`)
  for(const item of db.all("SELECT month,snapshot,version FROM month_closures WHERE locked=1")){
   const ev=db.one("SELECT id FROM closure_events WHERE month=? AND action='月结锁定' ORDER BY rowid DESC LIMIT 1",item.month)
   if(ev)db.put('closure_archives',{id:ev.id,...item})
  }
 }],
 [12,'合同台账、续签、回执及到期提醒',contractSchema],
 [13,'入职、试用和离职任务分派及验收',lifecycleSchema], 
 [14,'交接任务验收条件',(db,exec)=>{
  if(!db.all('PRAGMA table_info(task_assignments)').some(x=>x.name==='gate'))exec("ALTER TABLE task_assignments ADD COLUMN gate TEXT NOT NULL DEFAULT ''")
 }],
 [15,'业务应用变更轨迹',appAuditSchema],
 [16,'绩效分派、暂存和晋升材料',performanceCycleSchema],
 [17,'制度版本、发布范围和回执',policySchema],
 [18,'个人核查记录与暂缓期限',assistantSchema],
 [19,'档案扩展字段和可见范围',attributeSchema],
 [20,'应用定义历史版本',designerSchema],
 [21,'报表视图偏好',workforceSchema],
 [22,'半班假期与排班分段',halfDaySchema],
 [23,'工资导入校验和批次',payrollImportSchema],
 [24,'报销明细与付款记录',expenseSchema],
 [25,'条件审批路径与配置版本',approvalRulesSchema],
 [26,'员工自助激活与会话管理',enrollmentSchema],
 [27,'项目工序、计件报工与核薪',pieceworkSchema],
 [28,'资产流转和确认记录',assetSchema],
 [29,'社保与福利月度核对',benefitSchema],
 [30,'打卡接口预检与回执',timeclockSchema],
 [31,'编制、用人计划和到岗',planningSchema],
 [32,'自定义助手规则与版本',watchSchema],
 [33,'假期批量发放和结转',leaveDeskSchema],
 [34,'晋升推荐与绩效依据',promotionSchema],
 [35,'薪酬试算方案、历史与关联依据',payPlanSchema],
 [36,'更正提案关联试算依据',(db,exec)=>{
   if(!db.all("PRAGMA table_info(pay_proposals)").some(x=>x.name==='sourceProof'))exec('ALTER TABLE pay_proposals ADD COLUMN sourceProof TEXT')
 }],
 [37,'员工调研、参与凭证与合计',surveySchema],
 [38,'工资变动逐人核对与处理凭证',varianceSchema],
 [39,'人事材料与文件校验',materialSchema],
 [40,'催办和批量审批记录',approvalDeskSchema],
 [41,'班表资格核对与跟进',qualificationSchema],
 [42,'空闲退出与并发设备策略',sessionPolicySchema],
 [43,'资料读取与导出核查',accessAuditSchema],
 [44,'扩展档案本人更正与独立核对',attributeRequestSchema],
 [45,'账号范围清单及授权复核',accountReviewSchema],
 [46,'移动端业务提交回执',mobileSchema],
 [47,'考勤异常核对及提醒回执',dispatchSchema],
 [48,'按发起人查询个人与代办申请',(_db,exec)=>{
   exec('CREATE INDEX IF NOT EXISTS flow_submitter ON request_flow(submitterId,id)')
 }],
 [49,'个人助手会话与重试回执',conversationSchema],
]
export function migrate(db,exec){
  exec(`CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,appliedAt TEXT NOT NULL)`)
  const current=db.one('SELECT COALESCE(MAX(version),0) AS v FROM schema_migrations').v
  ensure(current<=migrations.at(-1)[0],'数据库由更新版本创建，请升级应用')
  for(const [v,label,up] of migrations) {
    if(v<=current)continue
    up(db,exec)
    db.run('INSERT INTO schema_migrations(version,name,appliedAt) VALUES(?,?,?)',v,label,now())
  }
}
export function assertMonthOpen(db,date){
  ensure(!db.one('SELECT 1 FROM month_closures WHERE month=? AND locked=1',date.slice(0,7)),date.slice(0,7)+' 已锁定，请先在月结管理中核对并解锁',409)
}
