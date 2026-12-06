const acceptedSourceTypes = new Set(['image/jpeg', 'image/png', 'image/webp'])
const MAX_IMAGE_EDGE = 1800
const MAX_DECODED_PIXELS = 50_000_000
const MAX_SOURCE_BYTES = 8 * 1024 * 1024

export function isAcceptedSharedPhotoInput(file: Pick<File, 'type' | 'size'>) {
  return acceptedSourceTypes.has(file.type) && file.size > 0 && file.size <= MAX_SOURCE_BYTES
}

export async function prepareSharedPhotoFile(file: File): Promise<File> {
  if (!isAcceptedSharedPhotoInput(file)) {
    throw new Error('相片僅接受 JPEG、PNG 或 WebP，且原始檔不可超過 8 MiB。')
  }
  if (typeof createImageBitmap !== 'function') throw new Error('此瀏覽器不支援相片安全處理，請改用最新版瀏覽器。')
  const bitmap = await createImageBitmap(file)
  try {
    if (bitmap.width <= 0 || bitmap.height <= 0 || bitmap.width > 12_000 || bitmap.height > 12_000 || bitmap.width * bitmap.height > MAX_DECODED_PIXELS) {
      throw new Error('相片尺寸過大，請選擇較小的圖片。')
    }
    const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d', { alpha: false })
    if (!context) throw new Error('目前無法處理這張相片。')
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const blob = await canvasToWebp(canvas, 0.82)
    if (blob.size > MAX_SOURCE_BYTES) throw new Error('處理後的相片仍超過 8 MiB，請選擇較小的圖片。')
    return new File([blob], `${crypto.randomUUID()}.webp`, { type: 'image/webp', lastModified: Date.now() })
  } finally {
    bitmap.close()
  }
}

function canvasToWebp(canvas: HTMLCanvasElement, quality: number) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob || blob.type !== 'image/webp') {
        reject(new Error('瀏覽器無法轉換 WebP 相片，請使用最新版瀏覽器。'))
        return
      }
      resolve(blob)
    }, 'image/webp', quality)
  })
}
