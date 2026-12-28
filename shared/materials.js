export const kinds = [
  '入职材料',
  '在职证明',
  '合同扫描件',
  '资质证书',
  '培训凭证',
  '离职证明',
  '其他人事材料',
]
export const statuses = ['待核对', '已退回', '已撤回', '已归档', '已作废', '已清理']
export const limits = {
  file: 1048576,
  person: 12 * 1048576,
  company: 256 * 1048576,
  perPerson: 200,
  files: 5000,
}
export const extensions = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' }
export const warning =
  '试点仅用虚构样件，请勿上传真实证件、签名、合同或其他敏感资料。格式检查不证明文件安全、内容真实或已签署。'
export function fileKind(name, mime) {
  if (
    typeof name !== 'string' ||
    name.length > 128 ||
    !name.trim() ||
    /[\x00-\x1f\x7f\\/<>:"|?*\u202a-\u202e\u2066-\u2069]/u.test(name)
  )
    return null
  const pair = /^([^.]+)\.(pdf|png|jpe?g)$/i.exec(name)
  if (!pair || !pair[1].trim()) return null
  const ext = pair[2].toLowerCase()
  return extensions[ext] === mime ? (ext === 'jpeg' ? 'jpg' : ext) : null
}
export const size = (n) =>
  n >= 1048576 ? +(n / 1048576).toFixed(2) + ' MiB' : n >= 1024 ? +(n / 1024).toFixed(1) + ' KiB' : n + ' B'
export const filename = (x) => 'qh-' + x.id + '-v' + x.rev + '.' + x.ext
