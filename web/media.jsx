import { useRef } from 'react'
import { ImagePlus, X } from 'lucide-react'
import { useApp, IconButton } from './ui'

export async function encodePhotoFile(file) {
  if (!file) return ''
  if (file.size > 20000000 || !/^image\/(jpeg|jpg|png|webp|gif|bmp)$/i.test(file.type || ''))
    throw Error('请选择 20 MB 以内的 JPEG、PNG、WebP 或常见图片')
  const img = await createImageBitmap(file)
  try {
    const ratio = Math.min(1, 1280 / Math.max(img.width, img.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(img.width * ratio))
    canvas.height = Math.max(1, Math.round(img.height * ratio))
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const photo = canvas.toDataURL('image/jpeg', 0.84)
    if (photo.length >= 1600000) throw Error('图片过大，请裁剪或缩小后重试')
    return photo
  } finally {
    img.close()
  }
}

export function Photo({ value, onChange, compact = false }) {
  const { toast } = useApp()
  const input = useRef()
  async function choose(e) {
    const file = e.target.files[0]
    e.target.value = ''
    if (!file) return
    try {
      const photo = await encodePhotoFile(file)
      if (photo) onChange(photo)
    } catch (err) {
      toast(err?.message || '图片无法读取')
    }
  }
  if (compact) {
    return (
      <>
        <input hidden ref={input} type="file" accept="image/*" onChange={choose} />
        <IconButton
          label={value ? '更换图片' : '添加图片（也支持粘贴或拖入）'}
          className={value ? 'on' : ''}
          onClick={() => input.current.click()}
        >
          <ImagePlus />
        </IconButton>
      </>
    )
  }
  return (
    <div className="photoPick row">
      <input hidden ref={input} type="file" accept="image/*" onChange={choose} />
      {value ? (
        <div className="photoThumb">
          <img src={value} alt="已选图片" />
          <button type="button" className="photoRemove" aria-label="移除图片" onClick={() => onChange('')}>
            <X size={12} />
          </button>
        </div>
      ) : (
        <button type="button" className="outline" onClick={() => input.current.click()}>
          <ImagePlus />
          添加图片
        </button>
      )}
    </div>
  )
}
