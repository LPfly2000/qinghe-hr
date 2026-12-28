import { day, now } from '../server/db.js'
export function populate(db) {
  const today = now().slice(0, 10),
    first = today.slice(0, 7) + '-01'
  const begin = db.one("SELECT date(?,'-11 months') x", first).x
  const end = db.one("SELECT date(?,'+1 month','-1 day') x", first).x
  const hire = db.one("SELECT date(?,'-36 months') x", first).x
  db.transaction(() => {
    const series = (n) =>
      'WITH RECURSIVE seq(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM seq WHERE i+1<' + n + ') '
    const employees = (n, stmt, ...args) =>
      db.run(series(n) + stmt + ' FROM employees e CROSS JOIN seq', ...args)
    db.run('UPDATE employees SET hireDate=?', hire)
    for (let i = 2; i <= 10; i++) db.put('departments', { id: 'd' + i, name: '部门' + i, head: '主管' + i })
    for (let i = 2; i <= 500; i++) {
      const d = Math.ceil(i / 50)
      const id = 'e' + i,
        role = i === 51 ? 'manager' : 'staff'
      db.put('employees', {
        id,
        code: 'Q' + (1000 + i),
        name: '测试员工' + i,
        department: d === 1 ? '管理部' : '部门' + d,
        position: '设备操作员',
        level: 'P2',
        status: '正式',
        hireDate: hire,
        contractEnd: day(today, 180),
        phone: '',
        salary: 6000,
        shiftId: 'day',
      })
      db.run(
        "INSERT INTO accounts(username,employeeId,role,hash) SELECT ?,?,?,hash FROM accounts WHERE username='admin'",
        i === 51 ? 'manager' : i === 52 ? 'staff' : 'user' + i,
        id,
        role,
      )
    }
    db.run(
      series(366) +
        `INSERT INTO attendance(id,employeeId,date,shiftId,inTime,outTime,status)
 SELECT hex(randomblob(16)),e.id,date(?1,'+'||i||' days'),'day',
 CASE WHEN i%7<5 AND date(?1,'+'||i||' days')<?2 THEN '08:59' ELSE '' END,
 CASE WHEN i%7<5 AND date(?1,'+'||i||' days')<?2 THEN '18:03' ELSE '' END,
 CASE WHEN i%7>=5 THEN '休息' ELSE '' END FROM employees e CROSS JOIN seq WHERE date(?1,'+'||i||' days')<=?3`,
      { '?1': begin, '?2': today, '?3': end },
    )
    employees(
      36,
      `INSERT INTO payroll(id,employeeId,month,base,bonus,deduction,total,status)
 SELECT hex(randomblob(16)),e.id,strftime('%Y-%m',?, '-'||i||' months'),6000,1000,500,6500,'已发布'`,
      first,
    )
    employees(
      36,
      `INSERT INTO reviews(id,employeeId,period,goal,weight,score,feedback,selfScore,selfNote,response,reply)
 SELECT hex(randomblob(16)),e.id,strftime('%Y-%m',?, '-'||(i/3*3)||' months'),'生产任务与质量指标 '||i,CASE WHEN i%3=0 THEN 34 ELSE 33 END,85,'按计划完成大部分订单，需继续跟进客户反馈。',86,'完成交接与检验任务。','已确认',''`,
      first,
    )
    employees(
      18,
      `INSERT INTO requests(id,employeeId,type,startDate,endDate,reason,hours,targetPosition,targetLevel,inTime,outTime,status,comment,createdAt,approver)
 SELECT hex(randomblob(16)),e.id,'加班',date(?1,'-'||(i*60)||' days'),date(?1,'-'||(i*60)||' days'),'生产设备月底盘点与清洁工作',2,'','','','',CASE WHEN i=0 AND e.rowid%20=0 THEN '待审批' ELSE '已通过' END,'',date(?1,'-'||(i*60)||' days')||' 11:12:23',''`,
      { '?1': today },
    )
    employees(
      24,
      `INSERT INTO extensions SELECT hex(randomblob(16)),'learning',e.id,'安全操作与入厂培训',date(?,'-'||(i*40)||' days'),CASE WHEN i=0 THEN '待参加' ELSE '已结业' END,'{"detail":"培训及实操测试","duration":2}',1,?`,
      today,
      now(),
    )
    employees(
      200,
      `INSERT INTO logs SELECT hex(randomblob(16)),e.id,'保存','更新员工业务记录',datetime(?,'-'||(i*5)||' days')`,
      now(),
    )
    db.run(
      series(1000) +
        `INSERT INTO candidates(id,name,phone,position,department,stage,note) SELECT hex(randomblob(16)),'应聘者'||i,'','职员','管理部','初筛','' FROM seq`,
    )
  })
  return { begin, end, today }
}
