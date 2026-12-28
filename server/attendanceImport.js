import {splitShift} from '../shared/halfDay.js'
import {fitsPreviousShift} from './clockWindow.js'
import { createHash, randomUUID } from 'node:crypto'
import { ensure, day, now, minutes } from './db.js'

const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const pad = (n) => String(n).padStart(2, '0')
function dateValue(value) {
  const m = /^(19\d\d|20\d\d|21\d\d)[-/年.](\d{1,2})[-/月.](\d{1,2})日?$/.exec(value)
  ensure(m, '日期格式错误，请使用 YYYY-MM-DD')
  const date = m[1] + '-' + pad(m[2]) + '-' + pad(m[3])
  ensure(Number.isFinite(Date.parse(date)) && day(date, 0) === date, '日期无效')
  return date
}
function timeValue(value) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(value)
  ensure(m, '打卡时间无效，请使用 HH:mm 或 HH:mm:ss')
  return pad(m[1]) + ':' + m[2]
}
function splitTimestamp(value) {
  const [date, time, ...extra] = value.trim().split(/[T\s]+/)
  ensure(date && time && !extra.length, '打卡时间须包含日期及时间')
  return [dateValue(date), timeValue(time)]
}
function field(value) {
  if (value === undefined || value === null) return ''
  ensure(typeof value === 'string' && value.length <= 120 && !value.includes('\0'), '字段格式无效或超长')
  return value.trim()
}
const isOff = (r) => ['请假', '休息'].includes(r?.status)
const identity = (id, date) => id + '@' + date
const directions = new Map([
  ['上班', 'in'],
  ['上班打卡', 'in'],
  ['签到', 'in'],
  ['in', 'in'],
  ['checkin', 'in'],
  ['下班', 'out'],
  ['下班打卡', 'out'],
  ['签退', 'out'],
  ['out', 'out'],
  ['checkout', 'out'],
])
export function capture(db, user, { mode, rows, previewToken }, commit, saveEntry, validateNeighbors) {
  ensure(user.role === 'admin', '仅管理员可导入考勤', 403)
  ensure(['daily', 'events'].includes(mode), '请选择按日数据或逐条打卡')
  ensure(Array.isArray(rows) && rows.length && rows.length <= 5000, '每批支持 1 至 5000 条记录')
  const fingerprint = hash([mode, rows, user.username])
  if (commit) {
    ensure(typeof previewToken === 'string' && /^[a-f0-9]{64}$/.test(previewToken), '请先预检文件')
    const prior = db.one('SELECT * FROM attendance_imports WHERE token=?', previewToken)
    if (prior) {
      ensure(fingerprint === prior.fingerprint, '导入内容已变化，请重新预检', 409)
      return { ok: true, count: 0, replayed: true }
    }
  }
  const shifts = db.all('SELECT * FROM shifts')
  const shiftMap = new Map(shifts.map((s) => [s.id, s]))
  const byName = new Map(shifts.map((s) => [s.name, s]))
  const locked = new Set(db.all('SELECT month FROM month_closures WHERE locked=1').map((x) => x.month))
  const existing = (id, date) => db.one('SELECT * FROM attendance WHERE employeeId=? AND date=?', id, date)
  const groups = new Map(),
    errors = [],
    seen = new Set(),
    snapshot = [],
    samples = []
  let duplicates = 0,
    unchanged = 0,
    historic = 0,
    count = 0
  const report = (index, err) => {
    if (!err.status) throw err
    errors.push({ line: index + 2, message: err.message })
  }
  // Build check-ins first even for a reverse chronological file. Keep original
  // file line numbers in errors, previews and history.
  const entries = [...rows.entries()]
  if(mode==='events'){
    const out = x => typeof x?.kind==='string' && directions.get(x.kind.trim().toLowerCase().replace(/[\s_-]/g,''))==='out'
    entries.sort((a,b)=>Number(out(a[1]))-Number(out(b[1])))
  }
  for (const [index, input] of entries) {
    try {
      ensure(input && typeof input === 'object' && !Array.isArray(input), '无效的数据行')
      const code = field(input.code)
      ensure(code, '工号为空')
      const e = db.one(
        'SELECT id,code,name,status,hireDate,exitDate,shiftId,version FROM employees WHERE code=?',
        code,
      )
      ensure(e, '未找到工号 ' + code)
      ensure(e.status !== '离职'||mode==='daily'&&e.exitDate,'已离职人员的历史考勤仅允许管理员按日汇总导入，并需核实离职日期')
      let date, shiftId
      const events = []
      if (mode === 'daily') {
        date = dateValue(field(input.date))
        const shiftName = field(input.shift)
        if (shiftName) {
          ensure(byName.has(shiftName), '未找到班次 ' + shiftName)
          shiftId = byName.get(shiftName).id
        }
        for (const side of ['in', 'out']) {
          const text = field(input[side + 'Time'])
          if (!text) continue
          const next = text.startsWith('次日')
          const time = timeValue(text.replace(/^次日\s*/, ''))
          events.push({ side, time, offset: next ? 1 : null })
        }
        ensure(events.length, '至少填写一个打卡时间')
      } else {
        const [actual, time] = splitTimestamp(field(input.stamp))
        const direction = field(input.kind)
          .toLowerCase()
          .replace(/[\s_-]/g, '')
        const side = directions.get(direction)
        ensure(side, '请标明打卡类型为上班、下班、IN 或 OUT')
        const prev = day(actual, -1),
          yesterday = existing(e.id, prev),
          today = existing(e.id, actual)
        const shift = shiftMap.get(yesterday?.shiftId || e.shiftId)
        const clock=minutes(time)
        const {end}=splitShift(shift,yesterday?.leavePart)
        const {start:startToday}=splitShift(shiftMap.get(today?.shiftId||e.shiftId),today?.leavePart)
        const canUsePrevious=!isOff(yesterday)&&prev>=e.hireDate
        const overnight=end>=1440
        let prior=canUsePrevious&&overnight&&clock+1440<=end+(side==='out'?120:0)&&clock<minutes(shift.start)
        if(side==='in'&&prior&&today&&!isOff(today)&&clock>=startToday)prior=false
        if(side==='out'&&canUsePrevious){
          const previousIn=groups.get(identity(e.id,prev))?.fields.in
          const currentIn=groups.get(identity(e.id,actual))?.fields.in
          const actualIn=currentIn?.time||today?.inTime
          const currentStarted=!!actualIn&&minutes(actualIn)+1440*(currentIn?.offset??today?.inDay??0)<=clock
          const entered=previousIn?.time||yesterday?.inTime
          const inAt=entered?minutes(entered)+1440*(previousIn?.offset??yesterday?.inDay??0):null
          const recorded=yesterday?.outDay===1&&yesterday.outTime===time
          const lateWindow=fitsPreviousShift(clock,startToday,end,inAt??minutes(shift.start))
          if(recorded)prior=true
          else if(!overnight&&lateWindow&&!yesterday?.outTime&&!currentStarted){
             ensure(entered,'凌晨签退可能属于前一日，请补充上班卡或按日汇总并注明次日')
             prior=true
          }else if(!currentStarted&&!yesterday?.outTime&&entered&&clock<startToday&&clock+1440>end){
             ensure(lateWindow,'签退超出前班自动识别范围，请按日汇总核实归属')
          }
          if(prior&&currentStarted&&!recorded){
             ensure(yesterday?.outTime&&yesterday.outTime!==time,'签退可能对应两个班次，请按日汇总核对归属')
             prior=false
          }
        }
        date=prior?prev:actual
        events.push({ side, time, offset: date === actual ? 0 : 1 })
      }
      ensure(date >= e.hireDate, '日期早于员工入职日')
      ensure(e.status!=='离职'||date<=e.exitDate,'不可导入离职日期之后的班次')
      ensure(!locked.has(date.slice(0, 7)), date.slice(0, 7) + ' 已月结')
      const key = identity(e.id, date)
      if (!groups.has(key)) {
        const old = existing(e.id, date)
        ensure(!isOff(old), '休息或请假日不可导入')
        groups.set(key, { index, e, date, old, shiftId: old?.shiftId, fields: {} })
      }
      const group = groups.get(key)
      if (shiftId) {
        ensure(!group.shiftId || group.shiftId === shiftId, '班次与同日记录不一致')
        group.shiftId = shiftId
      }
      const signature = JSON.stringify([key, shiftId, events])
      if (seen.has(signature)) {
        duplicates++
        continue
      }
      seen.add(signature)
      for (const { side, time, offset } of events) {
        const saved = group.fields[side]
        ensure(
          !saved || (saved.time === time && saved.offset === offset),
          '同一天有不同的' + (side === 'in' ? '上班' : '下班') + '时间，请先核对',
        )
        group.fields[side] = { time, offset }
      }
    } catch (err) {
      report(index, err)
    }
  }
  // Dry-run in the same transaction using the production write path. Roll back
  // the preview, including its tentative history and any database-trigger effects.
  if (!commit) db.run('SAVEPOINT attendance_file_preview')
  try {
    for (const group of groups.values()) {
      const { index, e, date, old, fields } = group
      try {
        const shiftId = group.shiftId || e.shiftId
        const shift = shiftMap.get(shiftId)
        const row = old
          ? { ...old }
          : { id: randomUUID(), employeeId: e.id, date, shiftId, status: '', inTime: '', outTime: '' }
        snapshot.push([e.id, e.version, shiftId, shift.version, date, old?.id, old?.version])
        let changed = false
        for (const [side, { time, offset }] of Object.entries(fields)) {
          const key = side + 'Time',
            which = side + 'Day'
          if (row[key]) {
            ensure(
              row[key] === time && (offset === null || row[which] === null || row[which] === offset),
              '与现有打卡冲突，请通过人工更正核对',
            )
          } else {
            row[key] = time
            row[which] = offset
            changed = true
          }
        }
        if (!changed) {
          unchanged++
          continue
        }
        if (!old) validateNeighbors(db, row)
        const savedRow = saveEntry(
          db,
          user,
          old,
          row,
          e.status==='离职'?'离职前考勤补录':'考勤机导入',
          '批次 ' + fingerprint.slice(0, 12) + ' · 数据行 ' + (index + 2),
        )
        count++
        if(e.status==='离职')historic++
        if (samples.length < 12)
          samples.push({
            code: e.code,
            name: e.name,
            ...(e.status==='离职'?{exitDate:e.exitDate}:{}),
            date,
            shift: shift.name,
            inTime: row.inTime,
            outTime: row.outTime,
            inDay: savedRow?.inDay ?? row.inDay ?? 0,
            outDay: savedRow?.outDay ?? row.outDay ?? 0,
          })
      } catch (err) {
        report(index, err)
      }
    }
  } finally {
    if (!commit) {
      db.run('ROLLBACK TO attendance_file_preview')
      db.run('RELEASE attendance_file_preview')
    }
  }
  const token = hash([fingerprint, snapshot])
  if (commit) {
    if (errors.length)
      ensure(false, '数据行 ' + errors[0].line + ' · ' + errors[0].message + '，请重新预检', 409)
    ensure(token === previewToken, '导入内容或考勤已变化，请重新预检', 409)
    ensure(count > 0, '没有需要写入的考勤')
    db.run(
      'INSERT INTO attendance_imports(token,fingerprint,actor,createdAt,count) VALUES(?,?,?,?,?)',
      token,
      fingerprint,
      user.username,
      now(),
      count,
    )
    db.log(user.username, '考勤机导入', '批次 ' + fingerprint.slice(0, 12) + ' · 更新 ' + count + ' 人日'+(historic?' · 含离职前补录 '+historic+' 人日':''))
  }
  return {
    ok: true,
    count,
    unchanged,
    ...(historic?{historic}:{}),
    duplicates,
    errors: errors.sort((a,b)=>a.line-b.line).slice(0, 50),
    errorCount: errors.length,
    samples,
    previewToken: errors.length ? null : token,
  }
}
export function mountImport(app, db, auth, saveEntry, validateNeighbors) {
  db.run(
    'CREATE TABLE IF NOT EXISTS attendance_imports(token TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,actor TEXT NOT NULL,createdAt TEXT NOT NULL,count INTEGER NOT NULL)',
  )
  for (const commit of [false, true]) {
    const path = '/api/attendance/import' + (commit ? '' : '/preview')
    app.post(path, auth, (req, res) =>
      res.json(db.transaction(() => capture(db, req.user, req.body, commit, saveEntry, validateNeighbors))),
    )
  }
}
