// Short-lived validator. No user-controlled paths, URLs, output, or shell commands.
import { crc32, inflateSync } from 'node:zlib'
import { limits } from '../shared/materials.js'
function check(v) {
  if (!v) throw Error('unsupported')
}
function png(data) {
  check(data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
  let at = 8,
    header = false,
    pixels = false
  while (at < data.length) {
    const length = data.readUInt32BE(at),
      end = at + 8 + length
    const tag = data.toString('latin1', at + 4, at + 8)
    check(end + 4 <= data.length && data.readUInt32BE(end) === crc32(data.subarray(at + 4, end)))
    check(/^[A-Za-z]{4}$/.test(tag) && !['acTL', 'fcTL', 'fdAT', 'zTXt', 'iTXt'].includes(tag))
    check(header || tag === 'IHDR')
    if (tag === 'IHDR') {
      check(!header && length === 13)
      header = true
    }
    if (tag === 'IDAT') pixels = true
    if (tag === 'IEND') {
      check(end + 4 === data.length && pixels && length === 0)
      return
    }
    at = end + 4
  }
  check(false)
}
function jpeg(data) {
  check(data.readUInt16BE() === 0xffd8)
  let at = 2,
    scan = false
  while (at < data.length) {
    check(data[at] === 255)
    while (data[at] === 255) at++
    const marker = data[at++]
    if (marker === 217) {
      check(scan && at === data.length)
      return
    }
    check(marker && marker !== 216)
    const length = data.readUInt16BE(at)
    check(length >= 2)
    at += length
    if (marker === 218) {
      scan = true
      while (at < data.length) {
        if (data[at] !== 255) {
          at++
          continue
        }
        if (data[at + 1] === 0 || (data[at + 1] >= 208 && data[at + 1] <= 215)) at += 2
        else break
      }
    }
  }
  check(false)
}
async function image(data, ext) {
  if (ext === 'png') png(data)
  else jpeg(data)
  const { default: sharp } = await import('sharp')
  sharp.concurrency(1)
  sharp.cache(false)
  const img = sharp(data, { limitInputPixels: 16000000, failOn: 'warning' })
  const info = await img.metadata()
  check(
    info.format === (ext === 'png' ? 'png' : 'jpeg') &&
      info.width <= 8192 &&
      info.height <= 8192 &&
      (info.pages || 1) === 1,
  )
  // Force a full decode, without rewriting or returning any pixels.
  await img.raw().toBuffer()
}
const forbidden = new Set(
  'a aa action openaction additionalactions js javascript launch richmedia embeddedfile embeddedfiles ef af filespec filespecification uri formdata goto gotor gotoe submitform importdata resetform hide named setocgstate sound movie rendition screen 3d xfa acroform widget link encrypt crypt prev xrefstm newwindow attachment fileattachment richmediaexecute thread transition trans media clip renditions fx f ffilter fdecodeparms pressteps collection perms sig authEvent needappearances webcapture spiderinfo'
    .toLowerCase()
    .split(' '),
)
function safeName(n) {
  const name = n.replace(/#([0-9a-f]{2})/gi, (_, v) => String.fromCharCode(parseInt(v, 16))).toLowerCase()
  check(!forbidden.has(name) && !name.includes('\0'))
}
function scan(text) {
  for (const m of text.matchAll(/\/([^\s()[\]<>%/{}]+)/g)) safeName(m[1])
}
async function pdf(data) {
  const raw = data.toString('latin1')
  check(/^%PDF-1\.[3-7][\r\n]/.test(raw))
  const end = /startxref\s+(\d+)\s+%%EOF[\r\n\t ]*$/.exec(raw)
  check(end && raw.indexOf('%%EOF') === raw.lastIndexOf('%%EOF'))
  const offset = Number(end[1])
  check(offset >= 9 && offset < end.index)
  const xref = raw.slice(offset, end.index)
  check(/^xref\s/.test(xref) || (/^\d+\s+\d+\s+obj\b/.test(xref) && /\/Type\s*\/XRef\b/.test(xref)))
  // Scan plain dictionaries and bounded Flate streams (including object streams).
  // External files, unsupported filters, incremental revisions and forms are out of scope.
  let cursor = 0,
    budget = 32 * 1024 * 1024
  const marker = /\bstream[ \t]*\r?\n/g
  for (let m; (m = marker.exec(raw));) {
    const before = raw.slice(cursor, m.index)
    scan(before)
    const dict = before.slice(before.lastIndexOf(' obj') + 1)
    const start = marker.lastIndex,
      stop = raw.indexOf('endstream', start)
    check(stop >= start)
    if (/\/FlateDecode\b/.test(dict)) {
      const bytes = inflateSync(data.subarray(start, stop), {
        maxOutputLength: Math.min(budget, 16 * 1024 * 1024),
      })
      budget -= bytes.length
      check(budget > 0)
      if (/\/ObjStm\b/.test(dict)) scan(bytes.toString('latin1'))
    } else if (/\/ObjStm\b/.test(dict)) scan(raw.slice(start, stop))
    cursor = stop + 9
    marker.lastIndex = cursor
  }
  scan(raw.slice(cursor))
  const { PDFDocument, PDFDict, PDFArray, PDFName, PDFRawStream } = await import('pdf-lib')
  const doc = await PDFDocument.load(data, { throwOnInvalidObject: true, updateMetadata: false })
  check(!doc.isEncrypted && doc.getPageCount() >= 1 && doc.getPageCount() <= 20)
  const all = doc.context.enumerateIndirectObjects()
  check(all.length < 5000)
  function inspect(value, depth = 0) {
    check(depth < 50)
    if (value instanceof PDFName) safeName(value.decodeText())
    if (value instanceof PDFRawStream) {
      const filter = value.dict.lookup(PDFName.of('Filter'))
      if (filter)
        check(filter instanceof PDFName && ['FlateDecode', 'DCTDecode'].includes(filter.decodeText()))
      inspect(value.dict, depth + 1)
    }
    if (value instanceof PDFDict)
      for (const [key, field] of value.entries()) {
        safeName(key.decodeText())
        if (key.decodeText() === 'Annots') {
          const annotations = doc.context.lookup(field)
          check(annotations instanceof PDFArray && annotations.size() === 0)
        }
        inspect(field, depth + 1)
      }
    if (value instanceof PDFArray) for (const child of value.asArray()) inspect(child, depth + 1)
  }
  for (const [, value] of all) inspect(value)
  for (const page of doc.getPages()) {
    const { width, height } = page.getSize()
    check(width > 0 && height > 0 && width <= 14400 && height <= 14400)
  }
}
try {
  const ext = process.argv[2],
    chunks = []
  let size = 0
  for await (const chunk of process.stdin) {
    size += chunk.length
    check(size <= limits.file)
    chunks.push(chunk)
  }
  const data = Buffer.concat(chunks)
  check(size > 0 && ['pdf', 'jpg', 'png'].includes(ext))
  check(!/<\s*(?:!doctype\s+html|html\b|script\b|svg\b)|<\?php\b/i.test(data.toString('latin1')))
  if (ext === 'pdf') await pdf(data)
  else await image(data, ext)
  process.exitCode = 0
} catch {
  process.exitCode = 1
}
