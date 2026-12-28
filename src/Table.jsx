import React, { useState, useRef, useLayoutEffect } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { download } from './shared'
export function Tag({ children }) {
  const kind = [
    '已通过',
    '正式',
    '正常',
    '已发布',
    '启用',
    '录用',
    '已评分',
    '已完成',
    '已确认',
    '已结清',
    '已生效',
    '已验收',
  ].includes(children)
    ? 'green'
    : [
          '待审批',
          '迟到',
          '早退',
          '试用',
          '待入职',
          '待重新确认',
          '待确认',
          '待核对',
          '有疑问',
          '面试',
          '待评分',
          '草稿',
          '待生效',
          '主管初审',
          '管理员终审',
        ].includes(children)
      ? 'orange'
      : ['缺卡', '已驳回', '停用', '淘汰', '需复核'].includes(children)
        ? 'red'
        : ['休息', '离职', '待打卡', '已作废', '已撤回', '已撤销'].includes(children)
          ? 'gray'
          : 'blue'
  return <span className={'pill ' + kind}>{children}</span>
}
export function WorkspaceTable({
  rows,
  cols,
  action,
  per = 12,
  pagination,
  caption = '数据明细',
  empty = '暂无匹配记录',
}) {
  const region = useRef(null)
  const [edges, setEdges] = useState(0)
  useLayoutEffect(() => {
    const el = region.current
    function sync() {
      const left = el.scrollLeft > 2
      const right = el.scrollWidth - el.clientWidth - el.scrollLeft > 2
      setEdges((left ? 1 : 0) | (right ? 2 : 0))
    }
    const observer = new ResizeObserver(sync)
    observer.observe(el)
    observer.observe(el.querySelector('table'))
    el.addEventListener('scroll', sync, { passive: true })
    sync()
    return () => {
      observer.disconnect()
      el.removeEventListener('scroll', sync)
    }
  }, [])
  const [local, setLocal] = useState(null)
  // A local table can be narrowed without remounting. Drop a page that belonged to an older filter.
  const setKey = pagination ? '' : JSON.stringify(rows.map((row, i) => row.id ?? row.username ?? i))
  const p = pagination ? pagination.page - 1 : local?.key === setKey ? local.page : 0,
    total = pagination ? pagination.total : rows.length,
    max = Math.max(0, Math.ceil(total / (pagination?.pageSize || per)) - 1),
    cur = Math.min(p, max)
  function setP(page) {
    if (page === cur || page > max || page < 0) return
    if (pagination) {
      pagination.setPage(page + 1)
      return
    }
    setLocal({ page, key: setKey })
    const el = region.current
    el.scrollTop = 0
    if (el.getBoundingClientRect().top < 68) el.scrollIntoView({ block: 'start' })
    el.focus({ preventScroll: true })
  }
  function pan(direction) {
    const el = region.current
    el.scrollBy({ left: direction * el.clientWidth * 0.72 })
  }
  return (
    <>
      <div
        ref={region}
        className="scrolltable qh-row-list"
        role="region"
        tabIndex={rows.length ? 0 : -1}
        aria-label={caption}
        aria-description={edges ? '可使用左右方向键查看更多列' : undefined}
      >
        <table>
          <thead>
            <tr>
              {cols.map(([title]) => (
                <th scope="col" key={title}>
                  {title}
                </th>
              ))}
              {action && <th scope="col">操作</th>}
            </tr>
          </thead>
          <tbody>
            {(pagination ? rows : rows.slice(cur * per, (cur + 1) * per)).map((r, i) => (
              <tr key={r.id || r.username || i}>
                {cols.map(([title, get, render]) => {
                  const v = typeof get === 'function' ? get(r) : r[get]
                  return (
                    <td key={title} data-label={title}>
                      {render ? (
                        render(v, r)
                      ) : (
                        <span className="cell" title={v}>
                          {v ?? '—'}
                        </span>
                      )}
                    </td>
                  )
                })}
                {action && (
                  <td className="cell-actions" data-label="操作">
                    {action(r)}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && (
        <div className="empty" role="status">
          {empty}
        </div>
      )}
      {total > 0 && (
        <div className="pager qh-pager" role="group" aria-label={caption + '分页'}>
          {!!edges && (
            <span className="qh-pan">
              <button
                type="button"
                aria-label="向左查看更多列"
                disabled={!(edges & 1)}
                onClick={() => pan(-1)}
              >
                <ChevronLeft />
              </button>
              查看更多列
              <button
                type="button"
                aria-label="向右查看更多列"
                disabled={!(edges & 2)}
                onClick={() => pan(1)}
              >
                <ChevronRight />
              </button>
            </span>
          )}
          <span>共 {total} 条</span>
          {max > 0 && (
            <>
              <button type="button" aria-label="上一页" disabled={!cur} onClick={() => setP(cur - 1)}>
                <ChevronLeft />
              </button>
              {max >= 3 && max < 100 ? (
                <select
                  aria-label="跳到指定页"
                  value={cur}
                  onChange={(event) => setP(Number(event.target.value))}
                >
                  {Array.from({ length: max + 1 }, (_, i) => (
                    <option key={i} value={i}>
                      {i + 1} / {max + 1}
                    </option>
                  ))}
                </select>
              ) : (
                <span>
                  {cur + 1} / {max + 1}
                </span>
              )}
              <button type="button" aria-label="下一页" disabled={cur === max} onClick={() => setP(cur + 1)}>
                <ChevronRight />
              </button>
            </>
          )}
        </div>
      )}
    </>
  )
}
export function exportRows(name, rows, cols) {
  download(name, [
    cols.map((c) => c[0]),
    ...rows.map((r) => cols.map(([, get]) => (typeof get === 'function' ? get(r) : r[get]))),
  ])
}
