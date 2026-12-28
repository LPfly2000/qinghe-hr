import { now, day, passwordHash } from './db.js'

const departments = [
  ['人事行政部', '许清禾', 10, '人事经理 人事专员 行政专员 招聘专员'],
  ['生产部', '陈远', 52, '生产经理 装配技师 设备技师 生产组长 操作员'],
  ['品质部', '吴晓琴', 18, '品质经理 质量工程师 检验员'],
  ['研发部', '张俊杰', 22, '研发总监 工艺工程师 机械工程师 电气工程师'],
  ['市场部', '刘晨', 16, '市场总监 区域经理 销售顾问 客户经理'],
  ['财务部', '杨卓', 8, '财务经理 会计 出纳'],
]
const shifts = [
  { id: 'day', name: '行政班', start: '09:00', end: '18:00', breakMinutes: 60 },
  { id: 'early', name: '早班', start: '08:00', end: '17:00', breakMinutes: 60 },
  { id: 'night', name: '夜班', start: '20:00', end: '05:00', breakMinutes: 60 },
]
const surnames = '王赵董田张孙李余钱沈周苏黄冯刘卢何杨秦陈许宋谢徐邱朱胡魏彭韩唐高冉杜姚'
const given =
  '子涵 思远 佳怡 一鸣 佳慧 明哲 佳宁 昊然 舒婷 皓 亦凡 晓东 宁 昕瑶 天宇 宇航 晓峰 月 诗涵 铭 雨桐 敏 亮 静 涛'.split(
    ' ',
  )
const format = (t) => String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0')

export function seed(db, demo, initialPassword) {
  const today = now().slice(0, 10),
    period = today.slice(0, 7)
  const account = (u, employeeId, role = u) =>
    db.run(
      'INSERT INTO accounts(username, employeeId, role, hash) VALUES(?,?,?,?)',
      u,
      employeeId,
      role,
      passwordHash(demo ? 'Qinghe2026!' : initialPassword),
    )
  db.put('shifts', shifts[0])
  if (!demo) {
    db.put('departments', { id: 'd1', name: '管理部', head: '管理员' })
    db.put('employees', {
      id: 'e1',
      code: '001',
      name: '管理员',
      department: '管理部',
      position: '管理员',
      level: '',
      status: '正式',
      hireDate: today,
      contractEnd: '',
      phone: '',
      salary: 0,
      shiftId: 'day',
    })
    account('admin', 'e1')
    db.log('系统', '初始化', '创建管理账号')
    return
  }
  shifts.slice(1).forEach((s) => db.put('shifts', s))
  const persons = []
  departments.forEach(([department, head, n, jobs], d) => {
    db.put('departments', { id: 'd' + (d + 1), name: department, head })
    const roles = jobs.split(' ')
    for (let k = 0; k < n; k++) {
      const i = persons.length + 1,
        id = 'e' + i,
        code = 'QH' + String(i).padStart(4, '0')
      const name =
        k === 0 ? head : i === 12 ? '林晓雨' : surnames[i % surnames.length] + given[i % given.length]
      const probation = k > 0 && (i % 9 === 0 || i === 13)
      const tenure = probation
        ? i % 18 === 0
          ? Math.min(Number(today.slice(-2)) - 1, i % 20)
          : 45 + (i % 41)
        : 120 + ((i * 177) % 1800)
      const hireDate = day(today, -tenure)
      const contractEnd = day(today, probation ? 710 : i % 17 === 0 ? (i % 26) + 2 : 45 + ((i * 71) % 965))
      const salary = k ? 5200 + ((i * 37) % 70) * 100 : 16800 + d * 900
      const shiftId = d === 1 ? (k >= 42 ? 'night' : 'early') : 'day'
      const position = k ? roles[1 + ((k - 1) % (roles.length - 1))] : roles[0]
      const person = {
        id,
        code,
        name,
        department,
        position,
        level: k ? 'P' + (2 + (i % 4)) : 'M2',
        status: probation ? '试用' : '正式',
        hireDate,
        contractEnd,
        phone: '',
        salary,
        shiftId,
      }
      persons.push(person)
      db.put('employees', person)
    }
  })
  account('admin', 'e1')
  account('manager', 'e11')
  account('staff', 'e12')
  persons.forEach(({ id: employeeId, salary, hireDate, shiftId, department }, j) => {
    const i = j + 1
    for (let back = 0; back < 31; back++) {
      const date = day(today, -back)
      if (date < hireDate) continue
      const n = (i * 47 + back * 19) % 127
      const start = shiftId === 'early' ? 480 : shiftId === 'night' ? 1200 : 540
      const lateness = n >= 7 && n <= 12 ? 5 + n : -n % 18
      const checkout = n === 15 || n === 16 ? -24 : n % 27
      const status = n < 5 ? '休息' : n < 7 ? '请假' : ''
      const empty =
        status ||
        (back > 0 && n >= 30 && n < 32 + ((back * 5) % 8)) ||
        (!back && (shiftId === 'night' || i <= 2 || [11, 12].includes(i)))
      // Leave yesterday's IN punch missing. An open previous-day OUT punch could
      // legitimately receive a late clock-out after midnight and mask today's shift.
      const inTime = empty || (employeeId==='e12'&&back===1) ? '' : format(start + lateness)
      // Two demo exceptions illustrate the mobile flow: one still needs a
      // reminder and the older one already has a pending correction below.
      const outTime =
        empty || (employeeId==='e12' && back===2) || n === 14 || (!back && n % 5 !== 0) ? '' : format((start + 540 + checkout) % 1440)
      db.put('attendance', { id: 'a' + i + '-' + back, employeeId, date, shiftId, inTime, outTime, status })
    }
    if (i % 4 === 0 || i === 13 || i === 11) {
      const goals =
        department === '生产部'
          ? ['工单按期完成率达到 98%', '一次交检合格率达到 99%']
          : ['重点项目按期交付', '跨部门协作满意度达到 90%']
      goals.forEach((goal, k) => {
        const score = i % 12 === 0 && k === 1 ? null : 76 + ((i * 7 + k * 5) % 24)
        db.put('reviews', {
          id: 'r' + i + '-' + k,
          employeeId,
          period,
          goal,
          weight: k ? 40 : 60,
          score,
          feedback:
            score == null
              ? ''
              : score > 89
                ? '超额完成目标，建议分享经验'
                : '跟进每周进度，提前识别延期风险',
        })
      })
    }
    const month = day(period + '-01', -1).slice(0, 7)
    if (month >= hireDate.slice(0, 7)) {
      const bonus = (i % 8) * 200,
        deduction = 600 + (i % 7) * 100
      db.put('payroll', {
        id: 'p' + i,
        employeeId,
        month,
        base: salary,
        bonus,
        deduction,
        total: salary + bonus - deduction,
        status: '已发布',
      })
    }
    if (i < 20)
      db.put('payroll', {
        id: 'p' + i + 'd',
        employeeId,
        month: period,
        base: salary,
        bonus: 0,
        deduction: 0,
        total: salary,
        status: '草稿',
      })
  })
  ;[
    [16, '加班', '本周交付订单增加，申请延长两小时完成装配。', 2],
    [27, '晋升', '连续两个季度达成目标，已独立承担产线带教工作。'],
    [14, '请假', '家中有事，申请事假一天。', 8],
    [13, '转正', '已完成岗位培训并通过独立操作考核。'],
    [12, '补卡', '下班时考勤机故障，申请补签。'],
    [66, '调岗', '已完成岗位交接和调岗沟通。'],
    [91, '加班', '紧急客户项目联调。', 3],
    [106, '请假', '申请年假两天。', 16],
    [33, '请假', '申请一天年假。', 8],
    [20, '加班', '订单收尾及设备点检。', 2],
    [113, '离职', '因个人发展原因申请离职。'],
    [12, '加班', '设备维护。', 2],
    [15, '加班', '下月样品试制。', 4],
  ].forEach(([i, type, reason, hours = 0], k) => {
    const startDate = day(today, type === '补卡' ? -2 : type === '请假' ? k + 1 : 0)
    const createdAt = day(today, -Math.floor(k / 4)) + ' ' + (13 - (k % 4)) + ':20:00'
    db.put('requests', {
      id: 'q' + k,
      employeeId: 'e' + i,
      type,
      startDate,
      endDate: hours === 16 ? day(startDate, 1) : startDate,
      reason,
      hours,
      targetPosition: type === '晋升' ? '生产组长' : type === '调岗' ? '装配技师' : '',
      targetLevel: type === '晋升' ? 'P6' : '',
      targetDepartment: type === '调岗' ? '生产部' : null,
      inTime: '',
      outTime: type === '补卡' ? '17:10' : '',
      status: k < 11 ? '待审批' : k === 11 ? '已通过' : '已驳回',
      comment: k < 11 ? '' : k === 11 ? '同意' : '请参照最新生产计划调整',
      createdAt,
      approver: k < 11 ? '' : '陈远',
    })
  })
  ;['徐思齐', '蔡明', '赵雨欣', '郑知行', '宋林', '刘涛', '陈悦', '贺子扬'].forEach((name, i) => {
    const [department, , , jobs] = departments[i % 6]
    db.put('candidates', {
      id: 'c' + i,
      name,
      department,
      position: jobs.split(' ')[1],
      phone: '',
      stage: ['初筛', '面试', '录用', '淘汰'][i % 4],
      note: ['简历待评估', '与部门负责人确认复试时间', '等待入职材料', '经验不匹配'][i % 4],
    })
  })
  db.log('系统', '初始化', '载入青禾人事演示数据')
}
