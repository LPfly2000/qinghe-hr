import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CornerDownLeft, History, Search, Sparkles, X } from 'lucide-react'
import { discoveryGroups, searchIndex, searchWorkspace } from './discovery'
import './discovery.css'

const scope = {
  admin: '全公司员工',
  manager: '本部门员工',
  staff: '本人资料',
}

function usePopupHeight(box) {
  useLayoutEffect(() => {
    const viewport = window.visualViewport
    const el = box.current
    if (!viewport || !el) return
    // On mobile the software keyboard reduces the visual viewport, even when dvh is unchanged.
    function size() {
      const right = el.parentElement.getBoundingClientRect().right
      const rail = el.closest('.qh-shell')?.querySelector('.qh-side')?.getBoundingClientRect().width || 0
      const fit = window.innerWidth > 730 ? Math.max(278, right - rail - 16) : window.innerWidth - 26
      el.style.setProperty('--qh-fit', Math.floor(fit) + 'px')
      const height = viewport.height + viewport.offsetTop - el.getBoundingClientRect().top - 10
      el.style.setProperty('--qh-available', Math.max(145, Math.floor(height)) + 'px')
      el.classList.toggle('qh-search-short', height < 340)
      el.classList.toggle('qh-search-tiny', height < 245)
    }
    size()
    const observer = new ResizeObserver(size)
    observer.observe(el.closest('.qh-top'))
    viewport.addEventListener('resize', size)
    viewport.addEventListener('scroll', size)
    window.addEventListener('resize', size)
    return () => {
      observer.disconnect()
      viewport.removeEventListener('resize', size)
      viewport.removeEventListener('scroll', size)
      window.removeEventListener('resize', size)
    }
  }, [box])
}

export default function Discovery({ data, pages, catalog, prefs, route, edit, previous, remember, trigger }) {
  const [query, write] = useState('')
  const [group, choose] = useState('全部')
  const [at, move] = useState(0)
  const field = useRef(),
    panel = useRef(),
    listbox = useRef()
  const resultsId = useId()
  const index = useMemo(
    () => searchIndex(data, pages, catalog, route, edit),
    [data, pages, catalog, route, edit],
  )
  const { results, totalPeople, person, personActions, isDefault } = useMemo(
    () => searchWorkspace(index, catalog, { query, group, saved: prefs.saved }),
    [index, catalog, query, group, prefs.saved],
  )
  const cursor = Math.max(0, Math.min(at, results.length - 1))
  const key = query.trim()
  const hasPrevious = previous && Date.now() - previous.time < 10 * 60 * 1000
  const named = index.people.some((p) => p.name && key.includes(p.name))
  const canAsk = key.length > 1 && group === '全部' && !named && !/[a-zA-ZＡ-Ｚａ-ｚ][\d０-９]/.test(key)
  usePopupHeight(panel)
  useLayoutEffect(() => {
    field.current?.focus({ preventScroll: true })
  }, [])
  useLayoutEffect(() => {
    const list = listbox.current
    const item = list?.children[cursor]
    if (!item) return
    if (cursor === 0) {
      list.scrollTop = 0
      return
    }
    const outer = list.getBoundingClientRect(),
      inner = item.getBoundingClientRect()
    if (inner.top < outer.top) list.scrollTop += inner.top - outer.top
    else if (inner.bottom > outer.bottom) list.scrollTop += inner.bottom - outer.bottom
  }, [cursor, query, group])
  function reset(value = '', bucket = group) {
    write(value)
    choose(bucket)
    move(0)
    field.current?.focus({ preventScroll: true })
  }
  function open(action) {
    if (!action) return
    if (key) remember({ query, group, time: Date.now() })
    // Native dialogs restore focus to the opener. Results unmount on activation.
    trigger.current?.focus({ preventScroll: true })
    action()
  }
  function press(e) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter') {
      e.preventDefault()
      open(results[cursor]?.action)
    } else if (['ArrowUp', 'ArrowDown'].includes(e.key) && results.length) {
      e.preventDefault()
      move((cursor + (e.key === 'ArrowUp' ? -1 : 1) + results.length) % results.length)
    }
  }
  const limit = totalPeople > 20
  const description = limit
    ? '匹配到 ' + totalPeople + ' 位员工，仅列出前 20 位。可输入工号缩小范围。'
    : isDefault
      ? '快捷入口'
      : group === '人员' && !key
        ? scope[data.user.role]
        : results.length
          ? results.length + ' 个结果'
          : '没有找到匹配的员工或功能'
  return (
    <section ref={panel} className="qh-pop qh-results" aria-label="查找员工和工作入口">
      <div className="qh-query-field">
        <label>
          <Search size={17} />
          <input
            ref={field}
            value={query}
            placeholder="姓名、工号或事项，支持组合查找"
            aria-label="搜索内容"
            maxLength={100}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            role="combobox"
            aria-expanded={!!results.length}
            aria-autocomplete="list"
            aria-controls={results.length ? resultsId : undefined}
            aria-activedescendant={results.length ? resultsId + '-' + cursor : undefined}
            aria-describedby={resultsId + '-keys'}
            onChange={(e) => reset(e.target.value)}
            onKeyDown={press}
          />
        </label>
        {query && (
          <button className="qh-clear-query" aria-label="清空搜索" onClick={() => reset()}>
            <X size={16} />
          </button>
        )}
      </div>
      <div role="group" aria-label="查找范围" className="qh-query-tabs">
        {discoveryGroups.map((name) => (
          <button key={name} aria-pressed={name === group} onClick={() => reset(query, name)}>
            {name}
          </button>
        ))}
      </div>
      <div className="qh-query-status">
        <p role="status" aria-live="polite">
          {description}
        </p>
        {isDefault && hasPrevious && (
          <button onClick={() => reset(previous.query, previous.group)}>
            <History size={14} />
            上次查找
          </button>
        )}
      </div>
      {results.length ? (
        <div id={resultsId} ref={listbox} role="listbox" aria-label="搜索结果">
          {results.map(({ name, Icon, action, hint, key }, i) => (
            <button
              key={key}
              role="option"
              id={resultsId + '-' + i}
              tabIndex={-1}
              aria-selected={i === cursor}
              className={i === cursor ? 'qh-picked' : ''}
              onClick={() => open(action)}
            >
              <Icon size={16} aria-hidden="true" />
              <span>{name}</span>
              <small>{hint}</small>
            </button>
          ))}
        </div>
      ) : (
        <div className="qh-query-empty">
          <p>当前可查{scope[data.user.role]}及有权限的功能。试试工号、部门或更短的事项名称。</p>
          {group !== '全部' ? (
            <button onClick={() => reset(query, '全部')}>在全部范围查找</button>
          ) : canAsk ? (
            <button onClick={() => open(() => route('智能助手', { ask: key }))}>
              <Sparkles size={16} />
              带到问青禾，确认后查询
            </button>
          ) : (
            <button onClick={() => reset()}>重新查找</button>
          )}
        </div>
      )}
      {person && personActions.length > 0 && (
        <div className="qh-query-person" role="group" aria-label="按此员工查找">
          {personActions.map(({ name, label, action }) => (
            <button
              key={name}
              onClick={() => open(action)}
              aria-describedby={resultsId + '-0'}
              title={person.name + ' · ' + label}
            >
              {name}
            </button>
          ))}
        </div>
      )}
      <div className={'qh-query-foot' + (isDefault ? '' : ' qh-query-narrow')} id={resultsId + '-keys'}>
        <span>
          {isDefault ? '试试“姓名 考勤”或“换班”' : results.length ? '↑ ↓ 选择' : '可修改关键词或切换范围'}
        </span>
        <span className="qh-query-keys">
          {results.length > 0 && (
            <span>
              <CornerDownLeft size={13} />
              打开
            </span>
          )}
          <span>Esc 关闭</span>
        </span>
      </div>
    </section>
  )
}
