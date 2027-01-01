import { useEffect, useMemo, useRef, type PointerEvent } from "react"

type Point = { x: number; y: number }

/** Lets the user move a window about inside its parent. It has the focus at first, and it never ends up outside, also when one of them changes its size. */
export function useFloatingWindow() {
  const frame = useRef<HTMLDivElement>(null)
  /** Where the user put it, counted from its first place. */
  const wanted = useRef<Point>({ x: 0, y: 0 })
  /** Where it is, which is as close to that as there is room. */
  const shown = useRef<Point>({ x: 0, y: 0 })
  const grip = useRef<(Point & { pointer: number }) | null>(null)

  const { place, handle } = useMemo(() => {
    const place = () => {
      const box = frame.current
      const space = box?.parentElement?.getBoundingClientRect()
      if (!box || !space) return
      const now = box.getBoundingClientRect()
      const left = now.left - shown.current.x
      const top = now.top - shown.current.y
      shown.current = {
        x: Math.max(space.left - left, Math.min(space.right - now.width - left, wanted.current.x)),
        y: Math.max(space.top - top, Math.min(space.bottom - now.height - top, wanted.current.y)),
      }
      box.style.translate = `${shown.current.x}px ${shown.current.y}px`
    }
    const release = () => {
      if (grip.current) wanted.current = shown.current
      grip.current = null
    }
    return { place, handle: {
      onPointerDown(event: PointerEvent<HTMLElement>) {
        if (event.button !== 0 || (event.target as Element).closest("button")) return
        event.currentTarget.setPointerCapture(event.pointerId)
        grip.current = { pointer: event.pointerId, x: event.clientX - shown.current.x, y: event.clientY - shown.current.y }
      },
      onPointerMove(event: PointerEvent<HTMLElement>) {
        if (grip.current?.pointer !== event.pointerId) return
        wanted.current = { x: event.clientX - grip.current.x, y: event.clientY - grip.current.y }
        place()
      },
      onPointerUp: release,
      onPointerCancel: release,
    } }
  }, [])

  useEffect(() => {
    const box = frame.current
    if (!box) return
    box.focus({ preventScroll: true })
    const observer = new ResizeObserver(place)
    observer.observe(box)
    if (box.parentElement) observer.observe(box.parentElement)
    return () => { observer.disconnect() }
  }, [place])

  return { frame, handle }
}
