import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs'
import { dirname, join, resolve, relative, basename } from 'node:path'
import { Marked } from 'marked'
import { chapters } from '../shared/handbook.js'
import assert from 'node:assert/strict'

const read = (p) => readFileSync(p, 'utf8')
const escape = (s) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
export function handbook(out) {
  const target = join(out, 'handbook')
  mkdirSync(join(target, 'images'), { recursive: true })
  const names = new Map(chapters.map((c) => [resolve('docs', c[1] + '.md'), c[1]]))
  const screenshots = new Set()
  const pages = chapters.map(([group, id, title]) => {
    const source = resolve('docs', id + '.md')
    const md = new Marked({
      renderer: {
        html({ text }) {
          return escape(text)
        },
        link({ href, tokens }) {
          const label = this.parser.parseInline(tokens)
          const raw = href.replaceAll('&amp;', '&')
          if (/^https?:\/\//i.test(raw))
            return '<a target="_blank" rel="noopener noreferrer" href="' + escape(raw) + '">' + label + '</a>'
          const dest = resolve(dirname(source), decodeURIComponent(raw.split('#')[0]))
          if (names.has(dest))
            return '<a href="#' + encodeURIComponent(names.get(dest)) + '">' + label + '</a>'
          if ([resolve('docs/预览'),resolve('docs/手机预览'),resolve('docs/安卓预览')].includes(dirname(dest)) && dest.endsWith('.png') && existsSync(dest)) {
            screenshots.add(dest)
            return (
              '<a class="shot" href="images/' +
              encodeURIComponent(basename(dest)) +
              '" data-shot="yes">' +
              label +
              '</a>'
            )
          }
          if (dest === resolve('sdk/README.md'))
            return '<a href="../sdk-readme.md" download>' + label + '（下载）</a>'
          if (dest === resolve('docs/openapi.json'))
            return '<a href="../openapi.json" download>' + label + '</a>'
          return '<span title="可在源码包中查看">' + label + '</span>'
        },
        image({ text }) {
          return escape(text)
        },
      },
    })
    let content = read(source)
    if (id === '预览/README') content = content.replace(/## 对照与复核[\s\S]*?(?=## 档案更正)/, '')
    // Only repository-authored material is compiled. No per-company data enters the handbook.
    const html = md
      .parse(content)
      .replace(
        /<table>/g,
        '<div class="wide" tabindex="0" role="region" aria-label="表格，可横向滚动"><table>',
      )
      .replace(/<\/table>/g, '</table></div>')
    assert(!/<script|javascript:|<iframe| onerror=/i.test(html), relative('.', source))
    return (
      '<template data-id="' +
      escape(id) +
      '" data-title="' +
      escape(title) +
      '" data-group="' +
      escape(group) +
      '">' +
      html +
      '</template>'
    )
  })
  for (const f of screenshots) copyFileSync(f, join(target, 'images', basename(f)))
  const doc = read('scripts/handbook/index.html').replace('<!-- PAGES -->', () => pages.join('\n'))
  writeFileSync(join(target, 'index.html'), doc)
  for (const f of ['reader.js', 'reader.css']) copyFileSync('scripts/handbook/' + f, join(target, f))
  console.log('本机手册校验完成 · ' + pages.length + ' 章 · ' + screenshots.size + ' 张模拟业务截图')
}
