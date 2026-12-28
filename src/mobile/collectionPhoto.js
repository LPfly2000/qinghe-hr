import { fileKind, limits } from '../../shared/materials.js'

// Read the width and height before decoding, including phone images stored in landscape orientation.
function dimensions(view, ext) {
  if (ext === 'png') {
    if (
      view.getUint32(0) !== 0x89504e47 ||
      view.getUint32(4) !== 0x0d0a1a0a ||
      view.getUint32(12) !== 0x49484452
    )
      return
    return [view.getUint32(16), view.getUint32(20)]
  }
  if (view.getUint16(0) !== 0xffd8) return
  for (let i = 2; i + 9 < view.byteLength;) {
    if (view.getUint8(i++) !== 0xff) return
    while (i < view.byteLength && view.getUint8(i) === 0xff) i++
    const marker = view.getUint8(i++),
      length = view.getUint16(i)
    if (length < 2 || marker === 0xda || marker === 0xd9) return
    if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8)
      return [view.getUint16(i + 5), view.getUint16(i + 3)]
    i += length
  }
}

function jpg(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) =>
        b && b.type === 'image/jpeg'
          ? resolve(b)
          : reject(new Error('无法处理照片，请选择较小的 JPG 文件。')),
      'image/jpeg',
      quality,
    )
  })
}
export async function prepareFile(file) {
  const ext = fileKind(file.name, file.type)
  if (!ext || !file.size)
    throw new Error('仅支持非空的 JPG、PNG 或 PDF，文件名只保留一个扩展名。HEIC 请先导出为 JPG。')
  if (ext === 'pdf') {
    if (file.size > limits.file) throw new Error('PDF 不能超过 1 MiB，请先缩小文件。')
    if ((await file.slice(0, 5).text()) !== '%PDF-') throw new Error('无法识别 PDF，请重新导出。')
    return { file }
  }
  if (file.size > 12 * limits.file) throw new Error('原图超过 12 MiB，请先在相册中缩小。')
  const bytes = await file.slice(0, 512 * 1024).arrayBuffer()
  let dims
  try {
    dims = dimensions(new DataView(bytes), ext)
  } catch {
    /* Broken photo header */
  }
  if (!dims?.[0] || !dims[1]) throw new Error('图片格式不正确，请重拍或重新导出。')
  const pixels = dims[0] * dims[1]
  if (pixels > 25_000_000 || Math.max(...dims) > 8192)
    throw new Error('图像尺寸过大，请先缩小到 2500 万像素以内，最长边不超过 8192 像素。')
  const url = URL.createObjectURL(file)
  const img = new Image()
  try {
    img.src = url
    try {
      await img.decode()
    } catch {
      throw new Error('图片无法读取，请重新选择。')
    }
    const w = img.naturalWidth,
      h = img.naturalHeight
    if (!w || !h || w * h > 25_000_000) throw new Error('图片尺寸不符合要求。')
    if (file.size <= limits.file && pixels <= 16_000_000) return { file }
    // Only a downscaled JPEG is sent when a photo is too large. PDFs are never rendered or recompressed.
    const canvas = document.createElement('canvas')
    try {
      for (const [length, quality] of [
        [2048, 0.88],
        [1800, 0.8],
        [1500, 0.76],
        [1280, 0.72],
      ]) {
        const ratio = Math.min(1, length / Math.max(w, h))
        canvas.width = Math.max(1, Math.round(w * ratio))
        canvas.height = Math.max(1, Math.round(h * ratio))
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('此设备无法压缩图片，请选择不超过 1 MiB 的图片。')
        ctx.fillStyle = 'white'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        const output = await jpg(canvas, quality)
        if (output.size <= limits.file) {
          return { file: new File([output], 'photo.jpg', { type: 'image/jpeg' }), original: file.size }
        }
      }
      throw new Error('图片压缩后仍超过 1 MiB，请裁剪后重试。')
    } finally {
      canvas.height = canvas.width = 0
    }
  } finally {
    URL.revokeObjectURL(url)
  }
}
export function readBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result.split(',')[1])
    reader.onabort = reader.onerror = () => reject(new Error('文件读取失败，请重新选择。'))
    reader.readAsDataURL(file)
  })
}
