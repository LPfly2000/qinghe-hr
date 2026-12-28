import { useCallback, useEffect, useRef, useState } from 'react'
import { randomId } from '../identifier.js'
import { safeTurn, contextOf } from './memory.js'
import { nextTopics } from '../../shared/chatTopics.js'

function summary({ id, title, version, count, updatedAt }) {
  return { id, title, version, count, updatedAt }
}

// Store only an account-bound transcript and a small, read-only query. All
// operations against a thread carry its version. An old window cannot replace
// a conversation that another device has edited or deleted.
export function useThreads(api, onMissing) {
  const [items, index] = useState([]),
    [current, select] = useState(null)
  const [warning, warn] = useState(''),
    [conflict, changed] = useState(false),
    [retryable, allowRetry] = useState(false)
  const [temporary, incognito] = useState(false),
    [saving, savingNow] = useState(false)
  const [topics, updateTopics] = useState([])
  const thread = useRef(null),
    context = useRef(null),
    ephemeral = useRef(false),
    retryBody = useRef()
  const sequence = useRef(0),
    savingRef = useRef(false),
    onRemoved = useRef(onMissing),
    mounted = useRef(true)
  onRemoved.current = onMissing
  function useLocal(next, hidden = false) {
    sequence.current++
    thread.current = next?.id ? summary(next) : null
    context.current = next?.context || null
    updateTopics(next?.topics || [])
    ephemeral.current = hidden
    select(thread.current)
    incognito(hidden)
    retryBody.current = null
    changed(false)
    warn('')
    allowRetry(false)
  }
  const list = useCallback(
    async (silent = false) => {
      if (savingRef.current) return
      const req = ++sequence.current
      try {
        const reply = await api('chat/threads')
        if (req !== sequence.current || !mounted.current) return
        index(reply.items)
        const active = thread.current
        if (active && !ephemeral.current) {
          const remote = reply.items.find((x) => x.id === active.id)
          if (!remote) {
            useLocal(null)
            onRemoved.current()
          } else if (remote.version !== active.version && !retryBody.current) changed(true)
        }
        return reply.items
      } catch (e) {
        if (!silent && req === sequence.current && mounted.current) warn(e.message)
      }
    },
    [api],
  )
  useEffect(() => {
    mounted.current = true
    const sync = () => {
      if (!document.hidden && navigator.onLine) void list(true)
    }
    const timer = setInterval(sync, 15000)
    window.addEventListener('focus', sync)
    window.addEventListener('online', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      mounted.current = false
      sequence.current++
      clearInterval(timer)
      window.removeEventListener('focus', sync)
      window.removeEventListener('online', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [list])
  async function read(id) {
    const value = await api('chat/thread?id=' + encodeURIComponent(id))
    if (!mounted.current) return
    index((old) =>
      [summary(value), ...old.filter((x) => x.id !== id)].sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt),
      ),
    )
    useLocal(value)
    return value
  }
  function remember(next) {
    thread.current = summary(next)
    select(thread.current)
    index((old) => [summary(next), ...old.filter((t) => t.id !== next.id)].slice(0, 50))
  }
  async function save(body) {
    if (savingRef.current || !body || !mounted.current) return
    sequence.current++
    savingRef.current = true
    savingNow(true)
    try {
      const result = await api('chat/thread', body)
      if (!mounted.current) return
      retryBody.current = null
      warn('')
      allowRetry(false)
      remember(result)
      if (result.version !== body.version + 1) changed(true)
    } catch (e) {
      if (!mounted.current) return
      if (e.status === 409 || e.status === 404 || e.status === 403) {
        changed(true)
        warn('这条对话已在其他设备变更。当前内容没有覆盖原记录。')
        retryBody.current = null
        allowRetry(false)
      } else if (e.status === 400) {
        warn(e.message)
        retryBody.current = null
        allowRetry(false)
      } else {
        warn('本轮对话暂未同步。已办理的业务不会因为重试保存对话而重复执行。')
        retryBody.current = body
        allowRetry(true)
      }
    } finally {
      savingRef.current = false
      if (mounted.current) savingNow(false)
    }
  }
  async function append(item) {
    context.current = contextOf(item, context.current)
    const next = context.current
    updateTopics((old) => nextTopics(old, next))
    if (ephemeral.current || conflict || retryBody.current) return
    await save({
      action: 'append',
      key: randomId(),
      id: thread.current?.id,
      version: thread.current?.version || 0,
      ...safeTurn(item),
      context: context.current,
    })
  }
  async function forgetContext() {
    if (savingRef.current || retryBody.current || conflict) throw Error('请先同步最新对话。')
    const active = thread.current
    if (active && !ephemeral.current) {
      sequence.current++
      savingRef.current = true
      savingNow(true)
      try {
        const result = await api('chat/thread', { action: 'forget', id: active.id, version: active.version })
        if (!mounted.current) return
        remember(result)
      } catch (error) {
        if ([404, 409].includes(error.status)) changed(true)
        throw error
      } finally {
        savingRef.current = false
        if (mounted.current) savingNow(false)
      }
    }
    context.current = null
    updateTopics([])
  }
  async function manage(action, subject, title) {
    if (savingRef.current) return false
    sequence.current++
    savingRef.current = true
    savingNow(true)
    try {
      const body = { action }
      if (subject) {
        body.id = subject.id
        body.version = subject.version
      }
      if (action === 'rename') body.title = title
      const result = await api('chat/thread', body)
      if (!mounted.current) return
      if (action === 'rename') {
        if (subject.id === thread.current?.id) remember(result)
        else index((old) => [summary(result), ...old.filter((t) => t.id !== subject.id)])
      } else {
        index((old) => (action === 'clear' ? [] : old.filter((t) => t.id !== subject.id)))
        if (action === 'clear' || subject.id === thread.current?.id) useLocal(null)
      }
      return true
    } finally {
      savingRef.current = false
      if (mounted.current) savingNow(false)
    }
  }
  return {
    current,
    items,
    topics,
    temporary,
    warning,
    conflict,
    retryable,
    saving,
    list,
    read,
    append,
    manage,
    forgetContext,
    retry: () => save(retryBody.current),
    reset: (temporary = false) => useLocal(null, temporary),
    forgetWarning: () => warn(''),
    toTemporary: () => useLocal(null, true),
    context,
  }
}
