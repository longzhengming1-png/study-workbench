import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { errorMessage } from '../lib/utils'

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

interface Props {
  dataUrl: string
  onCancel: () => void
  onConfirm: (croppedDataUrl: string) => Promise<void>
}

export default function CropDialog({ dataUrl, onCancel, onConfirm }: Props): React.JSX.Element {
  const stageRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const dragStartRef = useRef<{ x: number; y: number } | null>(null)
  const [selection, setSelection] = useState<Rect | null>(null)
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const pointFromEvent = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const stage = stageRef.current
    if (!stage) return null
    const rect = stage.getBoundingClientRect()
    return {
      x: Math.min(Math.max(clientX - rect.left, 0), rect.width),
      y: Math.min(Math.max(clientY - rect.top, 0), rect.height)
    }
  }

  useEffect(() => {
    if (!dragging) return
    const handleMove = (event: PointerEvent): void => {
      const start = dragStartRef.current
      const point = pointFromEvent(event.clientX, event.clientY)
      if (!start || !point) return
      setSelection({
        x: Math.min(start.x, point.x),
        y: Math.min(start.y, point.y),
        w: Math.abs(point.x - start.x),
        h: Math.abs(point.y - start.y)
      })
    }
    const handleUp = (): void => {
      dragStartRef.current = null
      setDragging(false)
    }
    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleUp)
    return () => {
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleUp)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragging])

  useEffect(() => {
    const handleKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) onCancel()
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [busy, onCancel])

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (busy) return
    const point = pointFromEvent(event.clientX, event.clientY)
    if (!point) return
    dragStartRef.current = point
    setSelection({ x: point.x, y: point.y, w: 0, h: 0 })
    setDragging(true)
    setError('')
    event.preventDefault()
  }

  const canConfirm = Boolean(selection && selection.w >= 6 && selection.h >= 6)

  const handleConfirm = async (): Promise<void> => {
    const img = imgRef.current
    if (!img || !selection || !canConfirm) return
    if (!img.complete || img.naturalWidth === 0) {
      setError('图片尚未加载完成，请稍候')
      return
    }
    const bounds = img.getBoundingClientRect()
    if (bounds.width === 0 || bounds.height === 0) return
    const scaleX = img.naturalWidth / bounds.width
    const scaleY = img.naturalHeight / bounds.height

    const sx = Math.max(0, Math.round(selection.x * scaleX))
    const sy = Math.max(0, Math.round(selection.y * scaleY))
    const sw = Math.min(img.naturalWidth - sx, Math.max(1, Math.round(selection.w * scaleX)))
    const sh = Math.min(img.naturalHeight - sy, Math.max(1, Math.round(selection.h * scaleY)))

    const canvas = document.createElement('canvas')
    canvas.width = sw
    canvas.height = sh
    const context = canvas.getContext('2d')
    if (!context) {
      setError('无法处理图片')
      return
    }
    context.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh)
    const cropped = canvas.toDataURL('image/png')

    setBusy(true)
    setError('')
    try {
      await onConfirm(cropped)
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop">
      <div className="modal crop-modal" role="dialog" aria-modal="true" aria-label="框选题目">
        <div className="modal-header">
          <div>
            <h2>框选题目</h2>
            <p className="modal-hint">在图片上按住鼠标拖拽，框出完整的一道题。</p>
          </div>
          <button type="button" className="icon-btn" aria-label="关闭" onClick={onCancel} disabled={busy}>
            ×
          </button>
        </div>

        <div className="crop-body">
          <div
            ref={stageRef}
            className="crop-stage"
            onPointerDown={handlePointerDown}
            role="presentation"
          >
            <img ref={imgRef} src={dataUrl} alt="待裁剪的题目原图" draggable={false} />
            {selection && selection.w > 0 && selection.h > 0 ? (
              <div
                className="crop-selection"
                style={{
                  left: selection.x,
                  top: selection.y,
                  width: selection.w,
                  height: selection.h
                }}
              />
            ) : null}
          </div>
        </div>

        <div className="modal-footer">
          {error ? <span className="inline-error">{error}</span> : <span className="footer-tip">框选完成后点击「确认裁剪」</span>}
          <div className="spacer" />
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>
            取消
          </button>
          <button type="button" className="btn btn-primary" onClick={handleConfirm} disabled={!canConfirm || busy}>
            {busy ? '处理中…' : '确认裁剪'}
          </button>
        </div>
      </div>
    </div>
  )
}
