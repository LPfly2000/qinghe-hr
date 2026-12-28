// Exercise the actual mobile + workbench interpreter against the scoped API,
// not a collection of stubbed message responses.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
import { routeDialogue } from '../src/dispatch/dialogue.js'
import { contextOf, restoreRead, safeTurn, continuesThread, isSensitive } from '../src/dispatch/memory.js'
import { requestFilters } from '../src/dispatch/requestTools.js'
import { followupDate } from '../shared/dispatchDates.js'
import { randomUUID } from 'node:crypto'

async function scenario(t) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-04T21:00:00+08:00') })
  const f = await fixture(t)
  const { a, s, m } = await f.roles()
  const visit = (api, role) => async (q, previous, chosen) => {
    const entry = await routeDialogue(api, q, previous, chosen, role)
    return { q, ...entry }
  }
  return { ...f, a, s, m, ask: visit(a, 'admin'), mine: visit(s, 'staff'), team: visit(m, 'manager') }
}

test('保持查询范围，理解跨年、星期、近七日、含日期的追问，拒绝模糊或过长的区间', async (t) => {
  const { ask, team } = await scenario(t)
  const start = await ask('请帮我处理本部门的考勤异常')
  assert.equal(start.field, 'date')
  for (const [q, from, to] of [
    ['就昨天的吧', '2027-01-03'],
    ['那前天呢', '2027-01-02'],
    ['上周五', '2027-01-01'],
    ['上星期一', '2026-12-28'],
    ['2026年12月31日', '2026-12-31'],
    ['2027-01', '2027-01-01', '2027-01-04'],
    ['上周', '2026-12-28', '2027-01-03'],
    ['本周', '2027-01-04'],
    ['近七天', '2026-12-29', '2027-01-04'],
    ['过去3天', '2027-01-02', '2027-01-04'],
    ['从2026-12-31到2027-01-04', '2026-12-31', '2027-01-04'],
  ]) {
    const item = await ask(q, start)
    assert.equal(item.mode, 'issues', q + ': ' + item.answer)
    assert.equal(item.query.scope, 'team')
    assert.equal(item.query.startDate, from)
    assert.equal(item.query.endDate, to || from)
  }
  assert.equal((await ask('近63天', start)).field, 'range')
  assert.equal((await ask('昨天和今天谁迟到了')).field, 'range')
  assert.equal((await ask('明天谁缺卡')).field, 'range')
  assert.equal((await ask('2026-02-29', start)).field, 'date')
  assert.equal((await ask('昨天', await ask('明天谁缺卡'))).query.startDate, '2027-01-03')
  const selected = await team('昨天本部门的考勤异常')
  const narrowed = await team('只看工号QH0012', selected)
  assert.equal(narrowed.query.q, 'QH0012')
  const follow = await team('那她上周五呢', narrowed)
  assert.equal(follow.query.startDate, '2027-01-01')
  assert.equal(follow.query.q, 'QH0012')
  assert.equal(follow.query.scope, 'team')
  const prior = await team('上周五缺卡', narrowed)
  assert.equal(prior.query.q, 'QH0012')
  assert.equal(prior.query.flag, '缺卡')
  assert.equal(prior.query.startDate, '2027-01-01')
  assert.equal(followupDate('今天和昨天'), '')
  assert.equal(followupDate('期至今天'), '')
  assert.equal(followupDate('三天前'), '')
})

test('跨会话只恢复核对条件，不能复用旧预览凭证，提到人名只产生本人预览', async (t) => {
  const { a, ask, db, login } = await scenario(t)
  const list = await ask('昨天谁忘记打卡了')
  const only = await ask('只看可提醒的', list)
  assert.ok(only.result.total)
  assert.ok(only.result.items.every((r) => r.canNotify))
  const preview = await ask('提醒林晓雨', only)
  assert.equal(preview.mode, 'preview')
  assert.deepEqual(
    preview.result.items.map((i) => i.code),
    ['QH0012'],
  )
  assert.equal((await ask('确认发送', preview)).mode, 'preview')
  const context = contextOf(preview, null)
  assert.equal(context.tool, 'attendance')
  assert.equal(context.query.handling, 'eligible')
  const body = { action: 'append', key: randomUUID(), version: 0, ...safeTurn(preview), context }
  const saved = await a('chat/thread', body)
  const b = await login()
  const after = await b('chat/thread?id=' + saved.id)
  assert.doesNotMatch(
    JSON.stringify(after),
    /issuedAt|token|noticeBody|inTime|outTime|department|employeeId|attendanceId/,
  )
  const restored = await restoreRead(b, after.context)
  assert.equal(restored.mode, 'issues')
  assert.ok(restored.result.items.some((r) => r.name === '林晓雨'))
  assert.equal((await ask('取消', preview)).mode, 'issues')
  assert.equal((await ask('直接通过', restored)).mode, 'protected')
  assert.equal(db.one('SELECT COUNT(*) n FROM attendance_alerts').n, 0)
  assert.equal(continuesThread('只看缺卡'), true)
  assert.equal(continuesThread('那昨天呢'), true)
  assert.equal(continuesThread('我的申请进度'), false)
})

test('按申请类型或状态筛选，按序号打开原单，普通员工不能加载待审会话', async (t) => {
  const { ask, mine, db } = await scenario(t)
  const before = db.all('SELECT id,status FROM requests')
  const todo = await ask('待我审批的补卡')
  assert.equal(todo.mode, 'list')
  assert.equal(todo.review, true)
  assert.ok(todo.result.total)
  assert.ok(todo.result.items.every((r) => r.type === '补卡'))
  const first = await ask('打开第一笔', todo)
  assert.equal(first.mode, 'launch')
  assert.equal(first.params.id, todo.result.items[0].id)
  const chosen = await ask('只看请假', todo)
  assert.equal(chosen.listQuery.type, '请假')
  assert.ok(chosen.result.items.every((r) => r.type === '请假'))
  assert.equal((await mine('待我审批的请假')).mode, 'protected')
  const my = await mine('我的补卡申请进度')
  assert.equal(my.listQuery.scope, 'mine')
  assert.equal(my.listQuery.type, '补卡')
  const active = await mine('只看待审批的', my)
  assert.equal(active.listQuery.status, '待审批')
  assert.equal(active.listQuery.type, '补卡')
  assert.equal((await mine('查看全部申请', active)).listQuery.status, '')
  assert.equal(requestFilters('我的请假和补卡', undefined), null)
  assert.equal(requestFilters('查一下我的补卡申请进度', undefined)?.scope, 'mine')
  assert.deepEqual(db.all('SELECT id,status FROM requests'), before)
})

test('个人排班追问可再次读取，不保留敏感账号、凭证或补卡草稿', async (t) => {
  const { s, mine } = await scenario(t)
  const schedule = await mine('我明天上什么班')
  const follow = await mine('那昨天呢', schedule)
  assert.match(follow.result.title, /2027-01-03/)
  const repeat = await mine('继续', follow)
  assert.match(repeat.result.title, /2027-01-03/)
  assert.deepEqual(contextOf(repeat, null), contextOf(follow, null))
  const context = contextOf(follow, null)
  assert.match((await restoreRead(s, context)).result.title, /2027-01-03/)
  assert.equal(isSensitive('手机号 139 0000 8888'), true)
  assert.equal(isSensitive('验证码为123456'), true)
  assert.equal(isSensitive('支付单号为131213'), true)
  assert.equal(isSensitive('银行卡 4103 0111 4351 2594'), true)
  assert.equal(isSensitive('2026-12-31 - 2027-01-04'), false)
  assert.equal(isSensitive('2026-12-31 到 2027-01-04'), false)
  assert.equal((await mine('我要申请补卡')).page, 'correction')
  assert.equal((await mine('帮我自动打卡')).mode, 'protected')
})

test('明确选择全部缺卡时不隐式筛为上班卡，非法办理状态不会扩大范围', async (t) => {
  const { ask, a } = await scenario(t)
  const mixed = await ask('昨天谁缺上班卡或缺下班卡')
  assert.equal(mixed.field, 'flag')
  const all = await ask('缺卡', mixed)
  assert.equal(all.query.side, undefined)
  assert.equal(all.query.flag, '缺卡')
  assert.equal((await ask('缺下班卡', mixed)).query.side, 'out')
  await assert.rejects(a('dispatch/query', { question: '昨天考勤异常', handling: false }), /办理状态/)
})

test('本人考勤按开班日与完整上周核对，跨年、切换话题与重新登录后可重查', async (t) => {
  const { mine, s, m, login } = await scenario(t)
  const one = await mine('我昨天的考勤怎么样')
  assert.equal(one.result.tool, 'attendance')
  assert.equal(one.result.title, '2027-01-03 · 我的考勤')
  assert.match(one.answer, /上班卡暂无记录，下班卡17:21/)
  const week = await mine('那上周呢', one)
  assert.equal(week.result.title, '2026-12-28 至 2027-01-03 · 我的考勤')
  const monthly = await Promise.all(['2026-12', '2027-01'].map((m) => s('mobile/attendance?month=' + m)))
  const days = monthly.flatMap((x) => x.items).filter((r) => r.date >= '2026-12-28' && r.date <= '2027-01-03')
  const minutes = days.reduce((n, r) => n + r.workMinutes, 0)
  assert.equal(days.length, 7)
  assert.equal(week.result.rows[0].value, Math.floor(minutes / 60) + ' 小时 ' + (minutes % 60) + ' 分钟')
  assert.ok(week.answer.includes('异常 ' + days.filter((r) => r.flags.length).length + ' 天'))
  for (const q of ['查我昨天的考勤', '昨天的打卡记录', '我昨天的打卡时间', '我昨天打卡了吗'])
    assert.equal((await mine(q)).answer, one.answer)
  for (const q of ['上周考勤情况', '我上周的出勤怎么样', '上周考勤如何？'])
    assert.equal((await mine(q)).answer, week.answer)
  assert.deepEqual(contextOf(week), { tool: 'read', question: '2026-12-28至2027-01-03我的考勤' })
  const balance = await mine('我的假期还剩几天', week)
  assert.equal(balance.result.tool, 'leave')
  let saved = { version: 0 }
  for (const turn of [one, week, balance]) {
    saved = await s('chat/thread', {
      action: 'append',
      id: saved.id,
      version: saved.version,
      key: randomUUID(),
      ...safeTurn(turn),
      context: contextOf(turn),
    })
  }
  const again = await login('staff')
  const history = await again('chat/thread?id=' + saved.id)
  const ctx = history.topics.find((x) => x.topic === 'attendance').context
  assert.deepEqual(ctx, contextOf(week))
  const restored = await restoreRead(again, ctx)
  assert.equal(restored.answer, week.answer)
  assert.equal((await mine('那昨天呢', restored)).answer, one.answer)
  const manager = await restoreRead(m, ctx)
  assert.equal(manager.result.actions[0].filter.employeeId, (await m('mobile/home')).profile.id)
})

test('只有日期时先确认主题，隔天打开班次和考勤历史仍核对原日期', async (t) => {
  const { mine, s, login } = await scenario(t)
  const askDate = await mine('那上周呢')
  assert.equal(askDate.mode, 'text')
  assert.match(askDate.answer, /哪项业务/)
  assert.deepEqual(askDate.suggestions, ['上周我的考勤', '上周我缺卡了吗'])
  assert.equal((await mine(askDate.suggestions[0], askDate)).result.tool, 'attendance')
  assert.equal((await mine(askDate.suggestions[1], askDate)).query.scope, 'mine')
  assert.deepEqual((await mine('那明天呢')).suggestions, ['明天我上什么班'])
  const punch = await mine('我昨天的考勤怎么样')
  const roster = await mine('我明天上什么班')
  const week = await mine('那上周呢', punch)
  assert.equal(contextOf(punch).question, '2027-01-03我的考勤')
  assert.equal(contextOf(roster).question, '2027-01-05我上什么班')
  let saved = { version: 0 }
  for (const turn of [punch, week, roster]) {
    saved = await s('chat/thread', {
      action: 'append',
      id: saved.id,
      version: saved.version,
      key: randomUUID(),
      ...safeTurn(turn),
      context: contextOf(turn),
    })
  }
  t.mock.timers.tick(8 * 86400000)
  const again = await login('staff')
  const history = await again('chat/thread?id=' + saved.id)
  const restored = await restoreRead(again, history.context)
  assert.equal(restored.result.title, roster.result.title)
  const oldWeek = history.topics.find((topic) => topic.topic === 'attendance')
  assert.equal((await restoreRead(again, oldWeek.context)).result.title, week.result.title)
  const next = await routeDialogue(again, '那昨天呢', restored, [], 'staff')
  assert.equal(next.result.period.startDate, '2027-01-11')
})

test('公司、团队和本人范围互不沿用，旧会话重读时仍按当前身份鉴权', async (t) => {
  const { ask, team, s } = await scenario(t)
  const company = await ask('上周全公司考勤情况')
  assert.equal(company.query.scope, 'company')
  assert.equal((await ask('那昨天呢', company)).query.scope, 'company')
  const personal = await ask('我昨天的考勤怎么样', company)
  assert.equal(personal.result.tool, 'attendance')
  const week = await ask('那上周呢', personal)
  const enlarged = await ask('那全公司呢', week)
  assert.equal(enlarged.query.scope, 'company')
  assert.equal(enlarged.query.startDate, '2026-12-28')
  assert.equal((await ask('那我的呢', enlarged)).query.scope, 'mine')
  const issues = await ask('只看缺卡', week)
  assert.equal(issues.query.scope, 'mine')
  assert.equal(issues.query.startDate, '2026-12-28')
  assert.equal(issues.query.endDate, '2027-01-03')
  const group = await team('上周本部门考勤情况')
  assert.equal((await team('那昨天呢', group)).query.scope, 'team')
  await assert.rejects(restoreRead(s, contextOf(company)), /403/)
  await s('dispatch/query', { question: '昨天全公司考勤怎么样' }, 403)
})

test('忘打卡能区分上班与下班，制度问法不代为发起申请，补卡仍需填写并确认', async (t) => {
  const { mine, db, ask } = await scenario(t)
  const before = db.all('SELECT id,status FROM requests')
  const out = await mine('帮我看看昨天下班忘打卡了')
  assert.equal(out.query.side, 'out')
  assert.equal(out.result.total, 0)
  const missing = await mine('帮我看看昨天上班忘打卡了')
  assert.equal(missing.query.side, 'in')
  assert.equal(missing.result.total, 1)
  assert.equal((await ask('帮我看看昨天下班忘打卡了')).query.scope, 'mine')
  for (const q of [
    '我昨天的考勤怎么计算',
    '考勤如何计算',
    '怎么样申请考勤补卡',
    '昨天忘打卡怎么办',
    '上周的考勤制度怎么样',
  ]) {
    assert.equal((await mine(q, missing)).result.tool, 'policy')
  }
  const correction = await mine('帮我补卡', missing)
  assert.equal(correction.page, 'correction')
  assert.deepEqual(correction.params, { startDate: '2027-01-03' })
  assert.deepEqual(db.all('SELECT id,status FROM requests'), before)
})

test('历史排班支持明天、后天、大后天和下周的追问，实际考勤与补签不预报未来', async (t) => {
  const { mine, s, login } = await scenario(t)
  const first = await mine('我明天上什么班')
  assert.match(first.result.title, /2027-01-05/)
  const next = await mine('那今天呢', first)
  assert.match(next.result.title, /2027-01-04/)
  let saved = { version: 0 }
  for (const turn of [first, next]) {
    saved = await s('chat/thread', {
      action: 'append',
      id: saved.id,
      version: saved.version,
      key: randomUUID(),
      ...safeTurn(turn),
      context: contextOf(turn),
    })
  }
  const again = await login('staff')
  const history = await again('chat/thread?id=' + saved.id)
  let last = await restoreRead(again, history.context)
  for (const [q, date] of [
    ['那后天呢', '2027-01-06'],
    ['大后天呢', '2027-01-07'],
    ['那下周三呢', '2027-01-13'],
    ['下星期天呢', '2027-01-17'],
    ['那明天呢', '2027-01-05'],
  ]) {
    last = await routeDialogue(again, q, last, [], 'staff')
    assert.equal(last.result.tool, 'schedule')
    assert.ok(last.result.title.startsWith(date), q)
    assert.equal((await restoreRead(again, contextOf(last))).result.title, last.result.title)
  }
  const actual = await mine('我昨天的考勤怎么样')
  await assert.rejects(mine('那后天呢', actual), /实际考勤只能查到今天/)
  for (const question of ['明天的考勤怎么样', '下月考勤', '后天申请补卡', '大后天申请补签']) {
    await s('assistants/ask', { question }, 400)
  }
  const missed = await mine('昨天谁缺卡')
  assert.equal((await mine('那大后天呢', missed)).field, 'range')
})
