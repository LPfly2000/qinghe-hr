import React, { useState, useEffect, useRef } from 'react'
import {
  Database,
  HardDrive,
  ShieldCheck,
  RefreshCw,
  Archive,
  CheckCircle2,
  AlertTriangle,
  Clock3,
  Copy,
  Download,
} from 'lucide-react'
import './storage.css'

const bytes = (n) => {
  if (n == null) return '—'
  let i = 0
  while (n >= 1024 && i < 4) {
    n /= 1024
    i++
  }
  return n.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][i]
}
const actions = { manifest: '导出清单', check: '检查主库', snapshot: '创建备份', verify: '校验备份' }
function Status({ state }) {
  const Icon = state === null ? Clock3 : state ? CheckCircle2 : AlertTriangle
  return (
    <span className={'ds-tag ' + (state === null ? '' : state ? 'ds-good' : 'ds-bad')}>
      <Icon size={14} />
      {state === null ? '尚未检查' : state ? '检查通过' : '需复核'}
    </span>
  )
}
export default function Storage({ data, api, notify }) {
  const [info, set] = useState(null),
    [error, fail] = useState(''),
    [pending, wait] = useState(''),
    [copied, mark] = useState('')
  const active = useRef(false)
  const admin = data.user.role === 'admin'
  async function load(kind = 'reload', name) {
    if (!admin || active.current) return
    active.current = true
    fail('')
    wait(kind)
    try {
      if (kind !== 'reload') {
        await api('storage/' + kind, name ? { name } : {})
        notify(actions[kind] + '完成')
      }
    } catch (e) {
      fail(e.message)
    }
    try {
      set(await api('storage'))
    } catch (e) {
      fail(e.message)
    } finally {
      wait('')
      active.current = false
    }
  }
  useEffect(() => {
    if (admin) load()
  }, [admin])
  if (!admin) return null
  const locked = !!pending || !info?.storage || info.busy
  async function manifest() {
    if (active.current) return
    active.current = true
    wait('manifest')
    fail('')
    try {
      const list = await api('storage/manifest', {})
      const url = URL.createObjectURL(new Blob([JSON.stringify(list, null, 2)], { type: 'application/json' }))
      const a = document.createElement('a')
      a.href = url
      a.download = 'qinghe-verify-' + list.generatedAt.slice(0, 10) + '.json'
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
      notify('已生成 ' + list.copies.length + ' 份副本的核验清单，请独立保管')
    } catch (e) {
      fail(e.message)
    } finally {
      active.current = false
      wait('')
    }
  }
  const health = info?.health,
    cap = health?.capacity
  const max = info ? Math.max(...info.rows.map((x) => x.count), 1) : 1
  async function copy(item) {
    try {
      await navigator.clipboard.writeText(item.checksum)
      mark(item.name)
    } catch {
      notify('请展开校验值，手动复制')
    }
  }
  return (
    <section className="work ds">
      <div className="workhead">
        <div>
          <h1>数据管理</h1>
          <p>查看本地数据库容量、检查完整性并管理备份</p>
        </div>
        <div className="buttons">
          <button className="act" disabled={!!pending} onClick={() => load()}>
            <RefreshCw />
            刷新
          </button>
          <button className="act" disabled={locked} onClick={() => load('check')}>
            <ShieldCheck />
            检查主库
          </button>
          <button className="act primary" disabled={locked || !!info?.drill} onClick={() => load('snapshot')}>
            <Archive />
            创建备份
          </button>
        </div>
      </div>
      {error && (
        <p className="ds-alert" role="alert">
          {error}
        </p>
      )}
      {(pending || info?.busy) && (
        <p className="ds-notice" role="status">
          {pending === 'reload'
            ? '正在刷新存储信息…'
            : pending
              ? '正在' + actions[pending] + '…'
              : '有维护任务正在执行，请稍后刷新。'}
        </p>
      )}
      {info && (
        <>
          {!info.storage && <p className="ds-notice">当前为内存模式，无法创建磁盘备份。</p>}
          {info.drill ? (
            <p className="ds-notice">
              隔离演练库 · {info.drill.createdAt}{' '}
              建立。仅检查此副本，禁止在线备份和访问正式备份目录。请核对人员、考勤与月结结果。
            </p>
          ) : (
            info.storage &&
            health && (
              <article className="paper ds-health">
                <div className="ds-line">
                  <h2>
                    <ShieldCheck />
                    备份状态
                  </h2>
                  <button className="act" disabled={locked || !health.lastTrusted} onClick={manifest}>
                    <Download />
                    导出核验清单
                  </button>
                </div>
                <div className="ds-facts">
                  <div>
                    最近可信在线备份<b>{health.lastTrusted || '尚无可信副本'}</b>
                  </div>
                  <div>
                    建议下次检查<b>{health.nextReview || '现在检查'}</b>
                  </div>
                  <div>
                    目录可用空间<b>{bytes(cap.free)}</b>
                  </div>
                  <div>
                    目录副本 · 已占用
                    <b>
                      {cap.count ?? '—'} / {cap.limit} 份 · {bytes(cap.used)}
                    </b>
                  </div>
                </div>
                {health.alerts.length > 0 && (
                  <div className="ds-alert" role="status">
                    {health.alerts.map((x) => (
                      <div key={x}>{x}</div>
                    ))}
                  </div>
                )}
                <p>
                  仅按最近 30
                  条记录的校验结果和文件属性判断。清单只含备份核验信息，请独立保管。校验通过仍需在隔离实例演练恢复，不代表已验证异地可用。
                </p>
              </article>
            )
          )}
          <div className="ds-grid">
            <article className="paper ds-cap">
              <h2>
                <HardDrive />
                存储概览
              </h2>
              <div className="ds-metrics">
                {[
                  ['数据库逻辑大小', info.logical],
                  ['日志文件 WAL', info.storage?.wal],
                  ['可复用空间', info.reusable],
                  ['主库磁盘可用', info.storage?.free],
                ].map(([label, value]) => (
                  <div key={label}>
                    <span>{label}</span>
                    <b>{bytes(value)}</b>
                  </div>
                ))}
              </div>
              <p>可复用空间已包含在逻辑大小内。WAL 记录近期写入，系统会自动管理。</p>
              <dl>
                {[
                  ['数据库引擎', 'SQLite ' + info.sqlite],
                  ['结构版本', 'v' + info.schema],
                  ['日志模式', info.journal.toUpperCase()],
                  ['主文件大小', bytes(info.storage?.physical)],
                  ['数据页', info.pages.toLocaleString() + ' × ' + bytes(info.pageSize)],
                ].map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
              <div className="ds-check">
                <div>
                  <h3>主库完整性</h3>
                  <p>{info.lastCheck?.createdAt || '建议备份前检查数据库结构和外键关联'}</p>
                </div>
                <Status state={info.lastCheck?.success ?? null} />
              </div>
            </article>
            <article className="paper">
              <h2>
                <Database />
                业务数据分布
              </h2>
              <p>按记录条数统计，条形长度以记录最多的表为基准。</p>
              <ul>
                {[...info.rows]
                  .sort((a, b) => b.count - a.count)
                  .map((row) => (
                    <li key={row.key}>
                      <span>{row.label}</span>
                      <i aria-hidden="true">
                        <i style={{ width: (row.count / max) * 100 + '%' }} />
                      </i>
                      <b>{row.count.toLocaleString('zh-CN')}</b>
                    </li>
                  ))}
              </ul>
            </article>
          </div>
          {!info.drill && (
            <article className="paper ds-archives">
              <h2>
                <Archive />
                本机备份 <small>最近 30 条</small>
              </h2>
              <p>
                副本包含企业数据，已清除登录会话并撤销副本接口密钥。请将校验值另存，定期轮换到受保护的外部磁盘。仅可在服务器本机演练恢复。
              </p>
              {info.backups.length === 0 ? (
                <div className="ds-zero">
                  暂无备份记录{info.storage ? '，点击「创建备份」保存第一个副本。' : '。'}
                </div>
              ) : (
                info.backups.map((item) => (
                  <div className="ds-row" key={item.name}>
                    <div className="ds-file">
                      <b>
                        {item.createdAt} · {bytes(item.size)}
                      </b>
                      <p>{item.actor} 创建</p>
                      <details>
                        <summary>文件名与 SHA-256 校验值</summary>
                        <code>{item.name}</code>
                        <code>{item.checksum}</code>
                        <button className="back" onClick={() => copy(item)}>
                          <Copy />
                          {copied === item.name ? '已复制' : '复制校验值'}
                        </button>
                      </details>
                    </div>
                    <div>
                      <Status state={item.trusted ? 1 : 0} />
                      <p>
                        {!item.available
                          ? '副本不在原位或文件异常'
                          : !item.trusted
                            ? '请重新校验后使用'
                            : item.last
                              ? '复核于 ' + item.last.createdAt
                              : '创建时已检查'}
                      </p>
                    </div>
                    <button
                      className="act"
                      disabled={locked || !item.available}
                      onClick={() => load('verify', item.name)}
                    >
                      <ShieldCheck />
                      校验备份
                    </button>
                  </div>
                ))
              )}
            </article>
          )}
          <p className="ds-foot">数据更新于 {info.checkedAt} · 北京时间</p>
        </>
      )}
    </section>
  )
}
