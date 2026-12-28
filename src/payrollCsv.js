import Papa from 'papaparse'

export async function readPayrollSheet(file, encoding = 'utf-8') {
  if (!file || !/\.(csv|tsv|txt)$/iu.test(file.name))
    throw Error('请选择 CSV 或制表符分隔的文本文件，工作簿请先另存为 CSV')
  if (!file.size || file.size > 1024 * 1024) throw Error('文件不能为空，大小不超过 1 MB')
  const bytes = await file.arrayBuffer()
  let text
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes)
  } catch {
    throw Error('文件编码不符，请切换编码或另存为 UTF-8 CSV')
  }
  if (text.includes('\0')) throw Error('文件包含二进制内容，请另存为 UTF-8 CSV')
  const first = text.split(/[\r\n]/, 1)[0]
  const { data, errors, meta } = Papa.parse(text, {
    delimiter: first.includes('\t') ? '\t' : ',',
    preview: 503,
  })
  if (errors.length) throw Error('CSV 引号不配对，请检查文件内容')
  if (meta.truncated || data.length > 502) throw Error('一次最多预检 500 人，请移除空白行或拆分文件')
  while (data.length && data.at(-1).length === 1 && data.at(-1)[0] === '') data.pop()
  if (data.length > 501) throw Error('一次最多预检 500 人，请按部门拆分文件')
  if (data.length < 2) throw Error('请提供表头与至少一行工资变量')
  if (new Blob([JSON.stringify(data)]).size > 1900000) throw Error('内容过长，请减少行数后重试')
  return data
}
