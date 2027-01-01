import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'

interface Props {
  src: string
  onClose: () => void
}

const MIN_SCALE = 0.4
const MAX_SCALE = 6

function clampScale(value: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value))
}

export default function ImageViewer({ src, onClose }: Props): React.JSX.Element {
  const stageRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(null)
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [rotate, setRotate] = useState(0)
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    const handleKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [onClose])

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const handleWheel = (event: WheelEvent): void => {
      event.preventDefault()
      const delta = event.deltaY < 0 ? 0.15 : -0.15
      setScale((current) => clampScale(current + delta))
    }
    stage.addEventListener('wheel', handleWheel, { passive: false })
    return () => stage.removeEventListener('wheel', handleWheel)
  }, [])

  useEffect(() => {
    if (!dragging) return
    const handleMove = (event: PointerEvent): void => {
      const drag = dragRef.current
      if (!drag) return
      setOffset({
        x: drag.originX + (event.clientX - drag.startX),
        y: drag.originY + (event.clientY - drag.startY)
      })
    }
    const handleUp = (): void => {
      dragRef.current = null
      setDragging(false)
    }
    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleUp)
    return () => {
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleUp)
    }
  }, [dragging])

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: offset.x,
      originY: offset.y
    }
    setDragging(true)
    event.preventDefault()
  }

  const reset = (): void => {
    setScale(1)
    setOffset({ x: 0, y: 0 })
    setRotate(0)
  }

  return (
    <div className="modal-backdrop image-viewer-backdrop" onClick={onClose}>
      <div
        className="image-viewer"
        role="dialog"
        aria-modal="true"
        aria-label="题目图片预览"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="image-viewer-toolbar">
          <span className="image-viewer-title">题目图片</span>
          <div className="image-viewer-actions">
            <button
              type="button"
              className="btn btn-small"
              onClick={() => setScale((current) => clampScale(current - 0.2))}
              title="缩小"
            >
              －
            </button>
            <span className="zoom-label">{Math.round(scale * 100)}%</span>
            <button
              type="button"
              className="btn btn-small"
              onClick={() => setScale((current) => clampScale(current + 0.2))}
              title="放大"
            >
              ＋
            </button>
            <button type="button" className="btn btn-small" onClick={reset} title="恢复默认缩放与角度">
              重置
            </button>
            <button
              type="button"
              className="btn btn-small"
              onClick={() => setRotate((current) => (current + 90) % 360)}
              title="顺时针旋转 90°"
            >
              旋转
            </button>
            <button type="button" className="icon-btn" aria-label="关闭" onClick={onClose}>
              ×
            </button>
          </div>
        </div>
        <div
          ref={stageRef}
          className={`image-viewer-stage ${dragging ? 'dragging' : ''}`}
          onPointerDown={handlePointerDown}
          title="滚轮缩放，按住拖动"
        >
          <img
            src={src}
            alt="题目大图"
            draggable={false}
            style={{
              transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale}) rotate(${rotate}deg)`
            }}
          />
        </div>
      </div>
    </div>
  )
}
