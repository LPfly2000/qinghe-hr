;(() => {
  const el = (id) => document.getElementById(id)
  const node = (tag, text, klass) => {
    const n = document.createElement(tag)
    if (text) n.textContent = text
    if (klass) n.className = klass
    return n
  }
  const pages = [...document.querySelectorAll('template[data-id]')].map((t) => ({
    ...t.dataset,
    body: t.content,
    text: t.content.textContent.replace(/\s+/g, ' ').toLowerCase(),
  }))
  const href = (id) => '#' + encodeURIComponent(id)
  const search = el('search')
  const nav = el('chapters')
  const current = () => {
    try {
      return pages.find((x) => x.id === decodeURIComponent(location.hash.slice(1))) || pages[0]
    } catch {
      return pages[0]
    }
  }
  function menu(visible) {
    el('menu').setAttribute('aria-expanded', String(visible))
    el('sidebar').classList.toggle('opened', visible)
    if (visible) search.focus()
  }
  function list() {
    const query = search.value.trim().toLowerCase()
    const terms = query.split(/\s+/).filter(Boolean)
    let group = '',
      count = 0
    nav.replaceChildren()
    for (const p of pages) {
      const text = p.group + p.title.toLowerCase() + p.text
      if (!terms.every((w) => text.includes(w))) continue
      if (p.group !== group) {
        nav.append(node('div', (group = p.group), 'section'))
      }
      const a = node('a', p.title)
      a.href = href(p.id)
      if (current() === p) a.setAttribute('aria-current', 'page')
      if (terms.length) {
        const start = p.text.indexOf(terms[0])
        if (start >= 0)
          a.append(
            node('small', (start > 16 ? '…' : '') + p.text.slice(Math.max(0, start - 16), start + 38) + '…'),
          )
      }
      nav.append(a)
      count++
    }
    el('results').textContent = query ? '找到 ' + count + ' 章' : '共 ' + pages.length + ' 章'
    if (!count) nav.append(node('p', '试试“半班假”“申请更正”或“密钥”。'))
  }
  function show() {
    menu(false)
    const item = current(),
      index = pages.indexOf(item),
      article = el('article')
    article.replaceChildren(item.body.cloneNode(true))
    article.querySelectorAll('.wide').forEach((r,i)=>{
      const title=[...r.querySelectorAll('th')].slice(0,2).map(h=>h.textContent).join('、')
      r.setAttribute('aria-label','表格 '+(i+1)+'　'+title+'，可横向滚动')
    })
    document.title = item.title + ' · 青禾人事使用手册'
    el('crumb').textContent = item.group + '　/　' + item.title
    const toc = el('toc')
    toc.replaceChildren()
    for (const heading of article.querySelectorAll('h2')) {
      const b = node('button', heading.textContent)
      b.addEventListener('click', () => {
        heading.scrollIntoView({ block: 'start' })
        heading.tabIndex = -1
        heading.focus({ preventScroll: true })
      })
      toc.append(b)
    }
    for (const [key, i, label] of [
      ['prev', index - 1, '上一篇'],
      ['next', index + 1, '下一篇'],
    ]) {
      const a = el(key)
      a.hidden = !pages[i]
      if (pages[i]) {
        a.textContent = label + '　' + pages[i].title
        a.href = href(pages[i].id)
      }
    }
    if (search.value.trim()) {
      const tokens = search.value.toLowerCase().trim().split(/\s+/)
      const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT)
      const found = []
      let t
      while ((t = walker.nextNode())) {
        const lower = t.textContent.toLowerCase()
        const word = tokens.find((x) => x && lower.includes(x))
        if (!word) continue
        const start = lower.indexOf(word)
        found.push([t, start, word.length])
      }
      for (const [t, i, n] of found) {
        const value = t.textContent
        t.replaceWith(value.slice(0, i), node('mark', value.slice(i, i + n)), value.slice(i + n))
      }
      if (found.length) article.querySelector('mark').scrollIntoView({ block: 'center' })
      else window.scrollTo(0, 0)
    } else window.scrollTo(0, 0)
    list()
    if (!search.value) {
      const active = nav.querySelector('[aria-current]')
      if (active) el('sidebar').scrollTop = Math.max(0, active.offsetTop - 190)
    }
    article.focus({ preventScroll: true })
  }
  el('print').onclick = () => window.print()
  el('menu').onclick = () => menu(!el('sidebar').classList.contains('opened'))
  el('dismiss').onclick = () => el('picture-title').closest('dialog').close()
  document.addEventListener('click', (event) => {
    const a = event.target.closest('a')
    if (!a) return
    if (a.dataset.shot) {
      event.preventDefault()
      el('picture-title').textContent = a.textContent
      el('original').href=a.href
      el('picture').src = a.href
      el('picture').alt = a.textContent + ' · 模拟业务界面'
      el('picture').closest('dialog').showModal()
    } else if (a.getAttribute('href')?.startsWith('#') && a.hash === location.hash) {
      event.preventDefault()
      show()
    }
  })
  search.addEventListener('input', list)
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      nav.querySelector('a')?.click()
    }
  })
  window.addEventListener('keydown', (e) => {
    if (
      e.key === 'Escape' &&
      !document.querySelector('dialog[open]') &&
      el('sidebar').classList.contains('opened')
    ) {
      menu(false)
      el('menu').focus()
    }
  })
  window.addEventListener('hashchange', show)
  show()
})()
