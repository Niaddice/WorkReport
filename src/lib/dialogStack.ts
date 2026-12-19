export interface DialogStackEntry {
  id: string
  kind: 'native' | 'layer'
  /** Outer wrapper element (for native: <dialog>; for layer: .settings-dialog-layer / .module-settings-layer). */
  getElement: () => HTMLElement | null | undefined
  /** Panel element whose geometry collapses/shifts (for native: same as <dialog>; for layer: inner <section>). */
  getPanel?: () => HTMLElement | null | undefined
  /** Title displayed on the collapsed vertical rail. */
  getTitle: () => string
  /** Optional close handler triggered when closing this dialog from a collapsed spine or via Esc. */
  requestClose?: () => void
  /** Optional handler when clicking the shared stack backdrop while this dialog is active. */
  onBackdropClick?: () => void
  /** Switch native <dialog> between modal (showModal) and stacked non-modal (show) mode. */
  setStackedMode?: (stacked: boolean) => void
}

type StackSide = 'left' | 'right'

interface ManagedEntry extends DialogStackEntry {
  rail?: HTMLDivElement
  geometryAnimation?: Animation
  railAnimation?: Animation
}

interface RectSnapshot {
  left: number
  top: number
  width: number
  height: number
}

const ACCORDION_DURATION = 400
const ACCORDION_EXPAND_DURATION = 360
const ACCORDION_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'

const entries: ManagedEntry[] = []
const leavingIds = new Set<string>()
let activeId: string | null = null
let backdrop: HTMLDivElement | null = null
let keydownBound = false
let idCounter = 0

export function createDialogStackId(prefix = 'dialog'): string {
  idCounter += 1
  return `${prefix}-${idCounter}`
}

export function resolveDialogTitle(element: HTMLElement | null | undefined, fallback = '弹窗'): string {
  if (!element) return fallback
  const explicit = element.dataset?.dialogTitle?.trim()
  if (explicit) return explicit
  const labelledBy = typeof element.getAttribute === 'function' ? element.getAttribute('aria-labelledby') : null
  if (labelledBy && typeof element.ownerDocument?.getElementById === 'function') {
    const labelEl = element.ownerDocument.getElementById(labelledBy)
    const text = labelEl?.textContent?.trim()
    if (text) return text
  }
  const heading =
    typeof element.querySelector === 'function'
      ? element.querySelector<HTMLElement>('h1, h2, h3, .module-settings-sidebar-title, .settings-dialog-heading h2')
      : null
  const headingText = heading?.textContent?.trim()
  if (headingText) return headingText
  return (typeof element.getAttribute === 'function' ? element.getAttribute('aria-label')?.trim() : '') || fallback
}

function getPanelElement(entry: ManagedEntry): HTMLElement | null {
  return entry.getPanel?.() ?? entry.getElement() ?? null
}

function getActiveIndex(): number {
  if (entries.length === 0) return -1
  if (activeId) {
    const idx = entries.findIndex((item) => item.id === activeId)
    if (idx >= 0) return idx
  }
  return entries.length - 1
}

function getActiveEntry(): ManagedEntry | undefined {
  const index = getActiveIndex()
  return index >= 0 ? entries[index] : undefined
}

function prefersReducedMotion(el: HTMLElement | null | undefined): boolean {
  return Boolean(el?.ownerDocument?.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
}

function measureRect(el: HTMLElement | null | undefined): RectSnapshot | null {
  if (!el || typeof el.getBoundingClientRect !== 'function') return null
  const rect = el.getBoundingClientRect()
  if (![rect.left, rect.top, rect.width, rect.height].every(Number.isFinite) || rect.width <= 0 || rect.height <= 0) {
    return null
  }
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
}

function clearPhaseClasses(panel: HTMLElement | null | undefined) {
  panel?.classList?.remove(
    'is-stack-collapsing',
    'is-stack-collapsing-left',
    'is-stack-collapsing-right',
    'is-stack-expanding',
    'is-stack-expanding-left',
    'is-stack-expanding-right',
  )
}

function cancelEntryAnimations(entry: ManagedEntry) {
  entry.geometryAnimation?.cancel()
  entry.geometryAnimation = undefined
  entry.railAnimation?.cancel()
  entry.railAnimation = undefined
  clearPhaseClasses(getPanelElement(entry))
}

function animatePanelGeometry(
  entry: ManagedEntry,
  panel: HTMLElement,
  fromRect: RectSnapshot,
  toRect: RectSnapshot,
  duration: number,
  phase?: 'collapsing-left' | 'collapsing-right' | 'expanding-left' | 'expanding-right',
) {
  if (prefersReducedMotion(panel) || typeof panel.animate !== 'function') return
  if (
    Math.abs(fromRect.left - toRect.left) < 1 &&
    Math.abs(fromRect.top - toRect.top) < 1 &&
    Math.abs(fromRect.width - toRect.width) < 1 &&
    Math.abs(fromRect.height - toRect.height) < 1
  ) {
    return
  }
  clearPhaseClasses(panel)
  if (phase === 'collapsing-left') {
    panel.classList?.add('is-stack-collapsing', 'is-stack-collapsing-left')
  } else if (phase === 'collapsing-right') {
    panel.classList?.add('is-stack-collapsing', 'is-stack-collapsing-right')
  } else if (phase === 'expanding-left') {
    panel.classList?.add('is-stack-expanding', 'is-stack-expanding-left')
  } else if (phase === 'expanding-right') {
    panel.classList?.add('is-stack-expanding', 'is-stack-expanding-right')
  }
  const animation = panel.animate(
    [
      {
        position: 'fixed',
        left: `${fromRect.left}px`,
        top: `${fromRect.top}px`,
        right: 'auto',
        bottom: 'auto',
        width: `${fromRect.width}px`,
        height: `${fromRect.height}px`,
        minWidth: '0px',
        maxWidth: 'none',
        minHeight: '0px',
        maxHeight: 'none',
        margin: '0px',
      },
      {
        position: 'fixed',
        left: `${toRect.left}px`,
        top: `${toRect.top}px`,
        right: 'auto',
        bottom: 'auto',
        width: `${toRect.width}px`,
        height: `${toRect.height}px`,
        minWidth: '0px',
        maxWidth: 'none',
        minHeight: '0px',
        maxHeight: 'none',
        margin: '0px',
      },
    ],
    { duration, easing: ACCORDION_EASING },
  )
  entry.geometryAnimation = animation
  void animation.finished
    .catch(() => {})
    .finally(() => {
      if (entry.geometryAnimation === animation) {
        entry.geometryAnimation = undefined
        clearPhaseClasses(panel)
      }
    })
}

/** 手风琴新弹窗打开动效：与左侧折叠面板同曲线、同时长，从右至左平滑延展展开。 */
export function animateStackedDialogEnter(panel: HTMLElement | null | undefined, done: () => void): boolean {
  if (!panel || prefersReducedMotion(panel) || typeof panel.animate !== 'function') return false
  const computed = panel.ownerDocument?.defaultView?.getComputedStyle?.(panel)
  const radius = computed?.borderRadius && computed.borderRadius !== '0px' ? computed.borderRadius : '16px'
  const animation = panel.animate(
    [
      {
        offset: 0,
        clipPath: `inset(0px 0px 0px 100% round ${radius})`,
        transform: 'translateX(28px)',
        opacity: 0.12,
      },
      {
        offset: 0.35,
        opacity: 1,
      },
      {
        offset: 1,
        clipPath: `inset(0px 0px 0px 0% round ${radius})`,
        transform: 'translateX(0px)',
        opacity: 1,
      },
    ],
    {
      duration: ACCORDION_DURATION,
      easing: ACCORDION_EASING,
      fill: 'both',
    },
  )
  let finished = false
  const complete = () => {
    if (finished) return
    finished = true
    clearTimeout(timer)
    animation.cancel()
    done()
  }
  const timer = setTimeout(complete, ACCORDION_DURATION + 80)
  void animation.finished.then(complete, complete)
  return true
}

function ensureBackdrop(doc: Document): HTMLDivElement {
  if (backdrop && backdrop.isConnected && backdrop.ownerDocument === doc) {
    return backdrop
  }
  backdrop?.remove()
  const el = doc.createElement('div')
  el.className = 'dialog-stack-backdrop'
  el.setAttribute('aria-hidden', 'true')
  el.addEventListener('click', (event) => {
    if (event.target !== el) return
    getActiveEntry()?.onBackdropClick?.()
  })
  doc.body.appendChild(el)
  backdrop = el
  return el
}

function chevronPathForSide(side: StackSide): string {
  // 左侧收缩条指向右展开（›），右侧收缩条指向左展开（‹）
  return side === 'right' ? 'M10 3.5L5.5 8 10 12.5' : 'M6 3.5L10.5 8 6 12.5'
}

function createCollapsedRail(
  doc: Document,
  title: string,
  side: StackSide,
  onActivate: () => void,
  onClose: () => void,
): HTMLDivElement {
  const rail = doc.createElement('div')
  rail.className = 'dialog-stack-collapsed-rail'
  rail.dataset.side = side

  const trigger = doc.createElement('button')
  trigger.type = 'button'
  trigger.className = 'dialog-stack-collapsed-trigger'
  trigger.setAttribute('aria-label', `展开「${title}」`)
  trigger.title = `点击展开「${title}」`

  const icon = doc.createElement('span')
  icon.className = 'dialog-stack-collapsed-icon'
  icon.setAttribute('aria-hidden', 'true')
  icon.innerHTML = `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${chevronPathForSide(side)}"/></svg>`

  const divider = doc.createElement('span')
  divider.className = 'dialog-stack-collapsed-divider'
  divider.setAttribute('aria-hidden', 'true')

  const label = doc.createElement('span')
  label.className = 'dialog-stack-collapsed-title'
  label.textContent = title

  trigger.append(icon, divider, label)
  trigger.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    onActivate()
  })

  const closeBtn = doc.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'dialog-stack-collapsed-close'
  closeBtn.setAttribute('aria-label', `关闭「${title}」`)
  closeBtn.title = `关闭「${title}」`
  closeBtn.innerHTML =
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>'
  closeBtn.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    onClose()
  })

  rail.append(trigger, closeBtn)
  return rail
}

function updateCollapsedRail(rail: HTMLDivElement, title: string, side: StackSide) {
  rail.dataset.side = side
  const trigger = rail.querySelector<HTMLButtonElement>('.dialog-stack-collapsed-trigger')
  if (trigger) {
    trigger.setAttribute('aria-label', `展开「${title}」`)
    trigger.title = `点击展开「${title}」`
  }
  const path = rail.querySelector<SVGPathElement>('.dialog-stack-collapsed-icon path')
  if (path) {
    path.setAttribute('d', chevronPathForSide(side))
  }
  const titleEl = rail.querySelector<HTMLElement>('.dialog-stack-collapsed-title')
  if (titleEl && titleEl.textContent !== title) {
    titleEl.textContent = title
  }
  const closeBtn = rail.querySelector<HTMLButtonElement>('.dialog-stack-collapsed-close')
  if (closeBtn) {
    closeBtn.setAttribute('aria-label', `关闭「${title}」`)
    closeBtn.title = `关闭「${title}」`
  }
}

function removeRail(entry: ManagedEntry) {
  entry.railAnimation?.cancel()
  entry.railAnimation = undefined
  if (entry.rail) {
    entry.rail.remove()
    entry.rail = undefined
  }
}

function clearElementStackAttrs(entry: ManagedEntry) {
  cancelEntryAnimations(entry)
  removeRail(entry)
  const outer = entry.getElement()
  const panel = getPanelElement(entry)
  for (const el of [outer, panel]) {
    if (!el || !el.dataset || !el.style) continue
    delete el.dataset.dialogStackState
    delete el.dataset.dialogStackSide
    delete el.dataset.dialogStackLayer
    el.style.removeProperty('--dialog-stack-index')
    el.style.removeProperty('--dialog-stack-active-index')
    el.style.removeProperty('--dialog-stack-collapsed-count')
  }
}

function requestCloseEntry(entry: ManagedEntry) {
  if (entry.requestClose) {
    entry.requestClose()
    return
  }
  const outer = entry.getElement()
  if (outer && typeof HTMLDialogElement !== 'undefined' && outer instanceof HTMLDialogElement) {
    const cancelEvent = new Event('cancel', { cancelable: true })
    outer.dispatchEvent(cancelEvent)
    if (!cancelEvent.defaultPrevented) {
      const closeBtn = outer.querySelector<HTMLElement>(
        '[data-window-close="default"], [data-window-close], button[aria-label^="关闭"]',
      )
      if (closeBtn) {
        closeBtn.click()
      }
    }
  }
}

/** 切换横向手风琴的当前展开弹窗：点击任意收缩标题条即可展开该弹窗并将原展开弹窗收缩到对应侧边。 */
export function activateDialogStackEntry(id: string): boolean {
  const target = entries.find((item) => item.id === id)
  if (!target) return false
  if (activeId === id && entries.length > 1) return true
  activeId = id
  syncStackLayout(true)
  const panel = getPanelElement(target)
  if (panel && typeof panel.focus === 'function') {
    panel.focus({ preventScroll: true })
  }
  return true
}

/** 关闭指定弹窗（从收缩标题条的关闭按钮触发时，先展开以便展示可能存在的关闭确认提示，再走其正常关闭流程）。 */
export function closeDialogStackEntry(id: string) {
  const entry = entries.find((item) => item.id === id)
  if (!entry) return
  if (activeId !== id && entries.length > 1) {
    activeId = id
    syncStackLayout(true)
  }
  requestCloseEntry(entry)
}

/** 兼容别名：点击收缩条展开目标弹窗。 */
export function restoreDialogStackTo(targetId: string) {
  activateDialogStackEntry(targetId)
}

function onGlobalKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || entries.length <= 1) return
  const active = getActiveEntry()
  if (!active || active.kind !== 'native') return
  const outer = active.getElement()
  if (!outer || typeof HTMLDialogElement === 'undefined' || !(outer instanceof HTMLDialogElement) || !outer.open) return
  // In stacked mode native dialogs use non-modal show(), so dispatch cancel manually on Esc.
  event.preventDefault()
  event.stopPropagation()
  const cancelEvent = new Event('cancel', { cancelable: true })
  outer.dispatchEvent(cancelEvent)
  if (!cancelEvent.defaultPrevented) {
    const closeBtn = outer.querySelector<HTMLElement>(
      '[data-window-close="default"], [data-window-close], button[aria-label^="关闭"]',
    )
    closeBtn?.click()
  }
}

function syncKeydownListener() {
  if (typeof window === 'undefined') return
  if (entries.length > 1 && !keydownBound) {
    window.addEventListener('keydown', onGlobalKeydown)
    keydownBound = true
  } else if (entries.length <= 1 && keydownBound) {
    window.removeEventListener('keydown', onGlobalKeydown)
    keydownBound = false
  }
}

function pruneDisconnectedEntries() {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const el = entries[i]?.getElement()
    if (el && 'isConnected' in el && el.isConnected === false) {
      const [removed] = entries.splice(i, 1)
      if (removed) {
        if (activeId === removed.id) activeId = null
        clearElementStackAttrs(removed)
      }
    }
  }
}

function syncStackLayout(animate = true) {
  pruneDisconnectedEntries()
  const count = entries.length
  const stacked = count > 1
  const keepNonModal = stacked || leavingIds.size > 0
  const collapsedCount = Math.max(0, count - 1)
  const activeIndex = getActiveIndex()
  if (activeIndex >= 0) {
    activeId = entries[activeIndex]!.id
  } else {
    activeId = null
  }

  // First: capture current visual geometry, state & side of every tracked panel before mutating layout.
  const snapshots = new Map<string, { rect: RectSnapshot | null; prevState: string; prevSide: StackSide | null }>()
  if (animate) {
    for (const entry of entries) {
      const panel = getPanelElement(entry)
      const prevState = panel?.dataset?.dialogStackState ?? 'single'
      const prevSide = (panel?.dataset?.dialogStackSide as StackSide | undefined) ?? null
      const rect = measureRect(panel)
      cancelEntryAnimations(entry)
      snapshots.set(entry.id, { rect, prevState, prevSide })
    }
  }

  if (typeof document !== 'undefined') {
    if (stacked) {
      const bg = ensureBackdrop(document)
      bg.classList.add('is-visible')
    } else if (backdrop) {
      backdrop.classList.remove('is-visible')
    }
  }

  for (let index = 0; index < count; index += 1) {
    const entry = entries[index]!
    entry.setStackedMode?.(keepNonModal)

    const outer = entry.getElement()
    const panel = getPanelElement(entry)
    const snapshot = snapshots.get(entry.id)

    if (!stacked) {
      clearElementStackAttrs(entry)
      if (animate && panel && snapshot?.rect && snapshot.prevState === 'collapsed') {
        const nextRect = measureRect(panel)
        if (nextRect) {
          const expandPhase = snapshot.prevSide === 'right' ? 'expanding-right' : 'expanding-left'
          animatePanelGeometry(entry, panel, snapshot.rect, nextRect, ACCORDION_EXPAND_DURATION, expandPhase)
        }
      }
      continue
    }

    const isActive = index === activeIndex
    const isCollapsed = !isActive
    const state = isCollapsed ? 'collapsed' : 'active'
    const side: StackSide | null = isCollapsed ? (index < activeIndex ? 'left' : 'right') : null

    if (outer && outer !== panel && outer.dataset && outer.style) {
      outer.dataset.dialogStackLayer = state
      outer.style.setProperty('--dialog-stack-index', String(index))
      outer.style.setProperty('--dialog-stack-active-index', String(activeIndex))
      outer.style.setProperty('--dialog-stack-collapsed-count', String(collapsedCount))
    }

    if (panel && panel.dataset && panel.style) {
      panel.dataset.dialogStackState = state
      if (side) panel.dataset.dialogStackSide = side
      else delete panel.dataset.dialogStackSide
      panel.style.setProperty('--dialog-stack-index', String(index))
      panel.style.setProperty('--dialog-stack-active-index', String(activeIndex))
      panel.style.setProperty('--dialog-stack-collapsed-count', String(collapsedCount))

      if (
        isCollapsed &&
        side &&
        typeof panel.ownerDocument?.createElement === 'function' &&
        typeof panel.appendChild === 'function'
      ) {
        const title = entry.getTitle() || resolveDialogTitle(panel)
        if (!entry.rail || !panel.contains(entry.rail)) {
          removeRail(entry)
          entry.rail = createCollapsedRail(
            panel.ownerDocument,
            title,
            side,
            () => activateDialogStackEntry(entry.id),
            () => closeDialogStackEntry(entry.id),
          )
          panel.appendChild(entry.rail)
        } else {
          updateCollapsedRail(entry.rail, title, side)
        }
      } else {
        removeRail(entry)
      }

      if (animate && snapshot?.rect) {
        const nextRect = measureRect(panel)
        if (nextRect) {
          if (isCollapsed && side && snapshot.prevState !== 'collapsed') {
            // 原展开弹窗向左侧或右侧折叠为竖排标题条
            const collapsePhase = side === 'right' ? 'collapsing-right' : 'collapsing-left'
            animatePanelGeometry(entry, panel, snapshot.rect, nextRect, ACCORDION_DURATION, collapsePhase)
            if (entry.rail && !prefersReducedMotion(panel) && typeof entry.rail.animate === 'function') {
              const fromX = side === 'right' ? '-10px' : '10px'
              const railAnim = entry.rail.animate(
                [
                  { opacity: 0, transform: `translateX(${fromX})` },
                  { opacity: 1, transform: 'translateX(0px)' },
                ],
                { duration: 240, delay: 140, easing: ACCORDION_EASING, fill: 'backwards' },
              )
              entry.railAnimation = railAnim
              void railAnim.finished
                .catch(() => {})
                .finally(() => {
                  if (entry.railAnimation === railAnim) entry.railAnimation = undefined
                })
            }
          } else if (isCollapsed && snapshot.prevState === 'collapsed') {
            // 已有标题条在手风琴展开/切换时同步平滑滑动到新位置
            animatePanelGeometry(entry, panel, snapshot.rect, nextRect, ACCORDION_DURATION)
          } else if (!isCollapsed && snapshot.prevState === 'collapsed') {
            // 点击标题条或关闭相邻弹窗后，平滑展开为当前活动弹窗
            const expandPhase = snapshot.prevSide === 'right' ? 'expanding-right' : 'expanding-left'
            animatePanelGeometry(entry, panel, snapshot.rect, nextRect, ACCORDION_DURATION, expandPhase)
          }
        }
      }
    }
  }

  syncKeydownListener()
}

export function pushDialogStackEntry(entry: DialogStackEntry): boolean {
  leavingIds.delete(entry.id)
  const existingIndex = entries.findIndex((item) => item.id === entry.id)
  if (existingIndex >= 0) {
    entries[existingIndex] = { ...entry, rail: entries[existingIndex]?.rail }
    if (activeId === entry.id) {
      return entries.length > 1
    }
    activeId = entry.id
    syncStackLayout(true)
    return entries.length > 1
  }
  entries.push({ ...entry })
  activeId = entry.id
  syncStackLayout(true)
  return entries.length > 1
}

export function beginLeavingDialogStackEntry(id: string) {
  const index = entries.findIndex((item) => item.id === id)
  if (index < 0) return
  const wasStacked = entries.length > 1
  const wasActive = activeId === id
  const [removed] = entries.splice(index, 1)
  if (wasActive) {
    // 优先展开紧邻左侧的弹窗；若关闭的是最左侧弹窗，则展开紧邻右侧的弹窗。
    const nextActive = entries[Math.max(0, index - 1)] ?? entries[0]
    activeId = nextActive?.id ?? null
  }
  if (wasStacked) {
    leavingIds.add(id)
    if (removed) {
      cancelEntryAnimations(removed)
      removeRail(removed)
      const outer = removed.getElement()
      const panel = getPanelElement(removed)
      if (outer && outer !== panel && outer.dataset) outer.dataset.dialogStackLayer = 'leaving'
      if (panel && panel.dataset) panel.dataset.dialogStackState = 'leaving'
    }
  } else if (removed) {
    clearElementStackAttrs(removed)
  }
  syncStackLayout(true)
}

export function finishLeavingDialogStackEntry(id: string, outer?: HTMLElement | null, panel?: HTMLElement | null) {
  leavingIds.delete(id)
  for (const el of [outer, panel]) {
    if (!el || !el.dataset || !el.style) continue
    if (el.dataset.dialogStackState === 'leaving') delete el.dataset.dialogStackState
    if (el.dataset.dialogStackSide) delete el.dataset.dialogStackSide
    if (el.dataset.dialogStackLayer === 'leaving') delete el.dataset.dialogStackLayer
    if (!el.dataset.dialogStackState && !el.dataset.dialogStackLayer) {
      el.style.removeProperty('--dialog-stack-index')
      el.style.removeProperty('--dialog-stack-active-index')
      el.style.removeProperty('--dialog-stack-collapsed-count')
    }
  }
  syncStackLayout(false)
}

export function removeDialogStackEntry(id: string) {
  leavingIds.delete(id)
  const index = entries.findIndex((item) => item.id === id)
  if (index < 0) {
    syncStackLayout(false)
    return
  }
  const wasActive = activeId === id
  const [removed] = entries.splice(index, 1)
  if (wasActive) {
    const nextActive = entries[Math.max(0, index - 1)] ?? entries[0]
    activeId = nextActive?.id ?? null
  }
  if (removed) {
    clearElementStackAttrs(removed)
  }
  syncStackLayout(true)
}

export function refreshDialogStackTitles() {
  if (entries.length <= 1) return
  syncStackLayout(false)
}

export function getDialogStackCount(): number {
  return entries.length
}

export function getActiveDialogStackId(): string | null {
  return getActiveEntry()?.id ?? null
}

export function isDialogStackActive(): boolean {
  return entries.length > 1
}

export function isTopDialog(id: string): boolean {
  return entries.length === 0 || getActiveEntry()?.id === id
}

export function isBlockedByOtherDialog(id: string): boolean {
  if (!isTopDialog(id)) return true
  if (typeof document === 'undefined') return false
  const tracked = new Set(entries.map((item) => item.getElement()).filter(Boolean))
  for (const dialog of document.querySelectorAll('dialog[open]:not(.is-inline)')) {
    if (!tracked.has(dialog as HTMLElement)) return true
  }
  return false
}

export function hasNativeDialogAbove(id: string): boolean {
  const active = getActiveEntry()
  if (!active || active.id === id) return false
  return active.kind === 'native'
}

export function resetDialogStackForTests() {
  leavingIds.clear()
  activeId = null
  while (entries.length > 0) {
    const removed = entries.pop()
    if (removed) clearElementStackAttrs(removed)
  }
  backdrop?.remove()
  backdrop = null
  syncKeydownListener()
}
