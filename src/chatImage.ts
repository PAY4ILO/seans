import { IMAGE_LIMIT } from '../shared/protocol'

export const imageTypes = 'image/jpeg,image/png,image/webp,image/gif'
const dataUrl = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(String(reader.result))
  reader.onerror = () => reject(Error('Не удалось прочитать файл.'))
  reader.readAsDataURL(file)
})

export async function chatImage(file: File) {
  if (!file.size || !imageTypes.split(',').includes(file.type)) throw Error('Выберите JPG, PNG, WebP или GIF.')
  if (file.type === 'image/gif' && file.size > IMAGE_LIMIT) throw Error('Для анимации выберите GIF до 512 КБ.')
  if (file.size > 15 * 1024 * 1024) throw Error('Выберите изображение до 15 МБ.')
  const url = URL.createObjectURL(file)
  const img = new Image()
  try {
    img.src = url
    await img.decode().catch(() => { throw Error('Не удалось открыть изображение.') })
    if (file.size <= IMAGE_LIMIT) return await dataUrl(file)
    // Keep animated GIFs intact. Downsample larger stills before sending.
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) throw Error('Устройство не поддерживает сжатие фотографий.')
    for (const edge of [1440, 1024, 720]) {
      const scale = Math.min(1, edge / Math.max(img.naturalWidth, img.naturalHeight))
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      const result = canvas.toDataURL('image/jpeg', .82)
      if (result.length <= Math.floor(IMAGE_LIMIT / 3) * 4) return result
    }
    throw Error('Не удалось уменьшить фото. Выберите файл до 512 КБ.')
  } finally { URL.revokeObjectURL(url) }
}
