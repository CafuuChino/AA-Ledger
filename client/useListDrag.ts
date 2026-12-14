import { onBeforeUnmount, ref, shallowRef } from 'vue'

/** Drop zones are direct children of the list, in displayed order. */
export function useListDrag<T extends string | number>(move: (source: T, destination: number) => void) {
  const host = ref<HTMLElement | null>(null)
  const from = shallowRef<T | null>(null), over = ref(-1)
  let listeners: AbortController | undefined
  let scroller: HTMLElement | null = null
  let clientX = 0, clientY = 0, frame = 0

  function stop() {
    listeners?.abort()
    listeners = undefined
    scroller = null
    from.value = null
    over.value = -1
    if (frame) cancelAnimationFrame(frame)
    frame = 0
  }
  function pointAtRow() {
    const row = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>('[data-drop-index]')
    over.value = row && row.parentElement === host.value ? Number(row.dataset.dropIndex) : -1
  }
  function scrollEdge() {
    frame = 0
    if (from.value === null || !host.value) return
    const rect = host.value.getBoundingClientRect()
    if (clientX < rect.left || clientX > rect.right) return
    const bounds = scroller?.getBoundingClientRect()
    const top = Math.max(bounds?.top ?? 0, 0) + 72
    const bottom = Math.min(bounds?.bottom ?? window.innerHeight, window.innerHeight) - 72
    const distance = Math.min(0, clientY - top) + Math.max(0, clientY - bottom)
    if (!distance) return
    const before = scroller?.scrollTop ?? window.scrollY
    const offset = Math.sign(distance) * Math.min(18, Math.ceil(Math.abs(distance) / 4))
    if (scroller) scroller.scrollBy(0, offset)
    else window.scrollBy(0, offset)
    if (before !== (scroller?.scrollTop ?? window.scrollY)) {
      pointAtRow()
      frame = requestAnimationFrame(scrollEdge)
    }
  }
  function begin(event: PointerEvent, source: T) {
    if (listeners || event.button !== 0 || !event.isPrimary) return
    const handle = event.currentTarget as HTMLElement
    const { pointerId, clientX: startX, clientY: startY } = event
    listeners = new AbortController()
    const options = { signal: listeners.signal }
    window.addEventListener('pointermove', e => {
      if (e.pointerId !== pointerId) return
      if (!e.buttons) { stop(); return }
      clientX = e.clientX; clientY = e.clientY
      if (from.value === null) {
        // Preserve clicks on child controls until the pointer actually starts dragging.
        if (Math.abs(clientX - startX) < 5 && Math.abs(clientY - startY) < 5) return
        handle.setPointerCapture(pointerId)
        from.value = source
        for (let parent = host.value?.parentElement; parent; parent = parent.parentElement) {
          if (parent.scrollHeight > parent.clientHeight && /auto|scroll/.test(getComputedStyle(parent).overflowY)) {
            scroller = parent; break
          }
        }
      }
      pointAtRow()
      if (!frame) frame = requestAnimationFrame(scrollEdge)
    }, options)
    window.addEventListener('pointerup', e => {
      if (e.pointerId !== pointerId) return
      if (from.value === null) { stop(); return }
      clientX = e.clientX; clientY = e.clientY
      pointAtRow()
      const destination = over.value
      stop()
      if (destination >= 0) move(source, destination)
    }, options)
    window.addEventListener('pointercancel', e => { if (e.pointerId === pointerId) stop() }, options)
    handle.addEventListener('lostpointercapture', e => { if (e.target === handle && e.pointerId === pointerId) stop() }, options)
    window.addEventListener('keydown', e => { if (e.key === 'Escape') stop() }, options)
    window.addEventListener('blur', stop, options)
  }
  onBeforeUnmount(stop)
  return { host, from, over, begin, stop }
}
