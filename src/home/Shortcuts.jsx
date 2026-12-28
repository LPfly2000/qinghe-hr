import React, { useState, useRef } from 'react'
import {
  Pin,
  PinOff,
  SlidersHorizontal,
  ArrowUp,
  ArrowDown,
  Minus,
  RotateCcw,
  Plus,
  Check,
} from 'lucide-react'
import { createPortal } from 'react-dom'
import { Modal } from '../ui'
import { catalogMatches, shortcutKeys } from './discovery.js'

function ShortcutEditor({ list, selected, defaults, onSave, close }) {
  const [keys, change] = useState(selected)
  const [source, setSource] = useState(selected)
  const [replace, exchange] = useState(null)
  const swap = useRef()
  const index = new Map(list.map((item) => [item.key, item]))
  const conflict = source.join('\n') !== selected.join('\n') || keys.some((k) => !index.has(k))
  const pending = replace && keys.length === 8 && index.get(replace)
  function reconcile(load) {
    const valid = keys.filter((key) => index.has(key))
    change(load || !valid.length ? selected : valid)
    setSource(selected)
    exchange(null)
    say(load ? '已加载最新入口' : '保留本页选择，保存后将替换其他页面的修改')
  }
  function swapKey(key) {
    if (!key || !pending || conflict) return
    change(keys.map((item) => (item === key ? pending.key : item)))
    say('已将' + index.get(key).name + '替换为' + pending.name)
    exchange(null)
    requestAnimationFrame(() => wrap.current?.querySelector('input')?.focus({ preventScroll: true }))
  }
  const [group, setGroup] = useState('操作')
  const [message, say] = useState('')
  const [mode, setMode] = useState('sort')
  const chosenList = useRef(null)
  const wrap = useRef(null)
  const addTab = useRef(null)
  const [q, setQuery] = useState('')
  const search = q.trim().toLowerCase()
  const groups = [...new Set(list.map((v) => v.group))]
  const candidates = search ? catalogMatches(list, search) : list.filter((v) => v.group === group)
  function remove(key) {
    exchange(null)
    const label = list.find((item) => item.key === key)?.name
    const index = keys.indexOf(key)
    if (chosenList.current?.contains(document.activeElement)) {
      requestAnimationFrame(() => {
        const rows = chosenList.current?.querySelectorAll('li')
        if (!rows) return
        const row = rows[Math.min(rows.length - 1, index)]
        const fallback = addTab.current?.getClientRects().length
          ? addTab.current
          : wrap.current?.querySelector('input')
        const target = row?.querySelector('button:last-child') || fallback
        target?.focus()
      })
    }
    change(keys.filter((x) => x !== key))
    say('已移除' + label)
  }
  function handle(item) {
    if (keys.includes(item.key)) {
      remove(item.key)
      return
    }
    if (keys.length >= 8) {
      exchange(item.key)
      say('最多选择 8 项，可直接替换一个入口')
      requestAnimationFrame(() => swap.current?.focus())
      return
    }
    change([...keys, item.key])
    say('已添加' + item.name)
  }
  function move(key, offset) {
    const pos = keys.indexOf(key)
    const next = [...keys]
    next.splice(pos, 1)
    next.splice(pos + offset, 0, key)
    change(next)
    requestAnimationFrame(() => {
      const row = chosenList.current?.children[pos + offset]
      const btn = row?.querySelector(offset > 0 ? 'button:nth-of-type(2)' : 'button')
      const target = btn?.disabled ? row.querySelector('button:enabled') : btn
      target?.focus()
    })
    say(list.find((v) => v.key === key).name + '已移至第 ' + (pos + offset + 1) + ' 项')
  }
  function save() {
    if (keys.length && !conflict && !pending) onSave(keys)
  }
  return createPortal(
    <Modal
      title="自定义快捷入口"
      className="qh-picker"
      close={close}
      onSubmit={save}
      actions={
        <>
          <button
            type="button"
            className="act qh-restore"
            onClick={() => {
              exchange(null)
              setSource(selected)
              change(defaults)
              say('已恢复默认顺序，保存后生效')
            }}
          >
            <RotateCcw />
            恢复默认
          </button>
          <button className="act primary" disabled={!keys.length || conflict || !!pending}>
            保存
          </button>
        </>
      }
    >
      <div className="wide qh-picker-intro">
        <div className="qh-picker-tip">
          <span>
            已选 <b>{keys.length} / 8</b>　仅保存在此浏览器
          </span>
          <span role="status">
            {keys.length
              ? message || (keys.length === 8 ? '已满，点选新入口可替换现有项' : '')
              : '请至少选择一项'}
          </span>
        </div>
        {conflict ? (
          <div className="qh-picker-conflict" role="alert">
            <p>其他页面已修改入口，或可用范围已变化。</p>
            <button type="button" onClick={() => reconcile(true)}>
              加载最新
            </button>
            <button type="button" onClick={() => reconcile(false)}>
              保留本页选择
            </button>
          </div>
        ) : (
          pending && (
            <div className="qh-picker-replace">
              <span>
                添加<b>{pending.name}</b>
              </span>
              <select
                ref={swap}
                aria-label="选择要替换的入口"
                value=""
                onChange={(e) => swapKey(e.target.value)}
              >
                <option value="">选择要替换的入口</option>
                {keys.map((key, i) => (
                  <option key={key} value={key}>
                    {i + 1} · {index.get(key)?.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => {
                  exchange(null)
                  say('已取消替换')
                }}
              >
                取消替换
              </button>
            </div>
          )
        )}
        <div className="qh-picker-mode">
          <button type="button" aria-pressed={mode === 'sort'} onClick={() => setMode('sort')}>
            调整顺序
          </button>
          <button type="button" aria-pressed={mode === 'add'} ref={addTab} onClick={() => setMode('add')}>
            添加入口
          </button>
        </div>
      </div>
      <div className="wide qh-pick-wrap" ref={wrap} data-mode={mode}>
        <section>
          <h3>调整顺序</h3>
          <ol className="qh-chosen" ref={chosenList}>
            {keys.map((key, i) => {
              const item = list.find((v) => v.key === key)
              if (!item) return null
              const { name } = item
              return (
                <li key={key}>
                  <small>{i + 1}</small>
                  <span title={name}>{name}</span>
                  <button
                    type="button"
                    aria-label={'上移' + name}
                    title="上移"
                    disabled={i === 0}
                    onClick={() => move(key, -1)}
                  >
                    <ArrowUp size={16} />
                  </button>
                  <button
                    type="button"
                    aria-label={'下移' + name}
                    title="下移"
                    disabled={i === keys.length - 1}
                    onClick={() => move(key, 1)}
                  >
                    <ArrowDown size={16} />
                  </button>
                  <button type="button" aria-label={'移除' + name} title="移除" onClick={() => remove(key)}>
                    <Minus size={16} />
                  </button>
                </li>
              )
            })}
          </ol>
          {!keys.length && <div className="qh-choose-none">还没有选择入口</div>}
        </section>
        <section>
          <h3>添加入口</h3>
          <label>
            <input
              type="search"
              placeholder="搜索事项或名称，如换班"
              aria-label="查找可用入口"
              value={q}
              maxLength={60}
              onChange={(e) => {
                setQuery(e.target.value)
                exchange(null)
                say('')
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.preventDefault()
              }}
            />
          </label>
          <div className="qh-pick-tabs">
            {groups.map((g) => (
              <button
                type="button"
                key={g}
                aria-pressed={!search && group === g}
                onClick={() => {
                  exchange(null)
                  say('')
                  setGroup(g)
                  setQuery('')
                }}
              >
                {g}
              </button>
            ))}
          </div>
          <div className="qh-options" key={group + search}>
            {candidates.map((v) => {
              const chosen = keys.includes(v.key),
                Icon = chosen ? Check : Plus
              return (
                <button
                  type="button"
                  aria-pressed={chosen}
                  key={v.key}
                  title={[v.name, v.hint || v.group].join(' · ')}
                  onClick={() => handle(v)}
                >
                  <span>{v.name}</span>
                  <Icon size={16} />
                </button>
              )
            })}
            {!candidates.length && (
              <div className="qh-choose-none">没有符合条件的入口，试试“调班”或“查制度”。</div>
            )}
          </div>
        </section>
      </div>
    </Modal>,
    document.body,
  )
}

export default function Shortcuts({ catalog, prefs }) {
  const [modal, show] = useState(false)
  const panel = useRef()
  const { saved, local, commit, pinned, pin } = prefs
  const { list, defaults } = catalog
  const PinIcon = pinned ? PinOff : Pin
  function movePanel() {
    pin(!pinned)
    requestAnimationFrame(() => {
      const node = panel.current
      if (!node) return
      if (!pinned) window.scrollTo(0, 0)
      const rect = node.getBoundingClientRect()
      if (rect.top < 80 || rect.bottom > window.innerHeight) node.scrollIntoView({ block: 'nearest' })
      node.querySelector('.qh-pin')?.focus({ preventScroll: true })
    })
  }
  const byKey = new Map(list.map((v) => [v.key, v]))
  const selected = shortcutKeys(catalog, saved)
  function apply(keys) {
    commit(keys)
    show(false)
  }
  return (
    <section className="qh-panel qh-quick-panel" ref={panel}>
      <div className="qh-heading">
        <h2>快捷入口</h2>
        <div className="qh-quick-controls">
          <button
            className="qh-link qh-pin"
            onClick={movePanel}
            aria-label={pinned ? '取消置顶快捷入口' : '置顶快捷入口'}
            title={pinned ? '恢复默认位置' : '移到指标卡下方'}
          >
            <PinIcon size={15} />
            {pinned ? '取消置顶' : '置顶'}
          </button>
          <button className="qh-link qh-configure" onClick={() => show(true)} aria-label="自定义快捷入口">
            <SlidersHorizontal size={15} />
            自定义
          </button>
        </div>
      </div>
      <div className="qh-shortcuts" style={{ '--qh-count': Math.max(4, selected.length) }}>
        {selected.map((item, i) => {
          const { name, Icon, action } = byKey.get(item)
          return (
            <button key={item} title={name} onClick={action}>
              <span className={'qh-avatar qh-color-' + (i % 5)}>
                <Icon size={19} />
              </span>
              <span>{name}</span>
            </button>
          )
        })}
      </div>
      {local && (
        <p className="qh-device-note" role="status">
          浏览器未允许保存偏好，刷新前仍可使用。
        </p>
      )}
      {modal && <ShortcutEditor {...{ list, selected, defaults }} close={() => show(false)} onSave={apply} />}
    </section>
  )
}
