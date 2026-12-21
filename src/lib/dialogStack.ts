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
const reveals = new WeakMap<HTMLElement, Animation>()
const leavingEntries = new Map<string, ManagedEntry>()
const leavingTimers = new Map<string, ReturnType<typeof setTimeout>>()
const LEAVING_FALLBACK_TIMEOUT = ACCORDION_EXPAND_DURATION + 320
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

function cancelEntryAnimations(entry: ManagedEntry, keepReveal = false) {
  entry.geometryAnimation?.cancel()
  entry.geometryAnimation = undefined
  entry.railAnimation?.cancel()
  entry.railAnimation = undefined
  const panel = getPanelElement(entry)
  if (panel && !keepReveal) reveals.get(panel)?.cancel()
  clearPhaseClasses(panel)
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

/** 新窗口从右侧展开，关闭时露出正在恢复的相邻窗口。 */
export function animateStackedDialogEnter(panel: HTMLElement | null | undefined, done: () => void): boolean {
  return animateReveal(panel, true, done)
}

export function animateStackedDialogLeave(panel: HTMLElement, done: () => void): boolean {
  if (panel.dataset?.dialogStackState !== 'leaving') return false
  if (!animateReveal(panel, false, done)) done()
  return true
}

function animateReveal(panel: HTMLElement | null | undefined, opening: boolean, done: () => void): boolean {
  if (!panel || prefersReducedMotion(panel) || typeof panel.animate !== 'function' || !measureRect(panel)) return false
  reveals.get(panel)?.cancel()
  const radius = panel.ownerDocument.defaultView?.getComputedStyle(panel).borderRadius || '10px'
  const towardLeft =
    !opening &&
    (panel.dataset.dialogStackSide
      ? panel.dataset.dialogStackSide === 'left'
      : panel.style.getPropertyValue('--dialog-stack-active-index') === '0')
  const inset = towardLeft ? '0 100% 0 0' : '0 0 0 100%'
  const folded = { clipPath: `inset(${inset} round ${radius})`, opacity: 0 }
  const full = { clipPath: `inset(0 0 0 0% round ${radius})`, opacity: 1 }
  const duration = opening ? ACCORDION_DURATION : ACCORDION_EXPAND_DURATION
  const animation = panel.animate(opening ? [folded, { offset: 0.3, opacity: 1 }, full] : [full, folded], {
    duration,
    easing: ACCORDION_EASING,
    fill: 'both',
  })
  reveals.set(panel, animation)
  const complete = () => {
    clearTimeout(timer)
    if (reveals.get(panel) !== animation) return
    reveals.delete(panel)
    animation.cancel()
    done()
  }
  const timer = setTimeout(complete, duration + 80)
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
    if (entries.length === 0) {
      for (const id of [...leavingEntries.keys()]) clearLeavingEntry(id)
      syncStackLayout(false)
      return
    }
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
  removeStackLayout(entry)
}

function removeStackLayout(entry: ManagedEntry) {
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

// 直接请求关闭收缩条，避免当前面板先折叠再展开。关闭被拒绝时布局也保持不变。
export function closeDialogStackEntry(id: string) {
  const entry = entries.find((item) => item.id === id)
  if (entry) requestCloseEntry(entry)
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

function isEntryDetached(entry: ManagedEntry): boolean {
  const el = entry.getElement()
  if (!el) return true
  if ('isConnected' in el && el.isConnected === false) return true
  return false
}

function pruneDisconnectedEntries() {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]
    if (entry && isEntryDetached(entry)) {
      const [removed] = entries.splice(i, 1)
      if (removed) {
        if (activeId === removed.id) activeId = null
        clearElementStackAttrs(removed)
      }
    }
  }
  for (const [id, entry] of [...leavingEntries.entries()]) {
    if (isEntryDetached(entry)) clearLeavingEntry(id)
  }
}

function syncStackLayout(animate = true) {
  pruneDisconnectedEntries()
  const count = entries.length
  const stacked = count > 1
  const keepNonModal = stacked || leavingEntries.size > 0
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
      // 快速关闭旁边的收缩条时，当前窗口的入场动画可以和尺寸调整同时完成。
      cancelEntryAnimations(entry, entry.id === activeId && prevState === 'active')
      snapshots.set(entry.id, { rect, prevState, prevSide })
    }
  }

  // 设置层恢复单窗布局时立即自带遮罩。原生弹窗需要等退出动画结束后
  // 才能重新 showModal，在此之前由共享遮罩持续提供背景模糊；所有弹窗关闭后必须隐藏共享遮罩。
  const needsBackdrop = stacked || (leavingEntries.size > 0 && entries[0]?.kind === 'native')
  if (needsBackdrop && typeof document !== 'undefined') {
    ensureBackdrop(document).classList.add('is-visible')
  }

  for (let index = 0; index < count; index += 1) {
    const entry = entries[index]!
    entry.setStackedMode?.(keepNonModal)

    const outer = entry.getElement()
    const panel = getPanelElement(entry)
    const snapshot = snapshots.get(entry.id)

    if (!stacked) {
      // 退出回调再次同步模态状态时，让已经开始的单窗恢复动画自然结束。
      if (!panel?.dataset?.dialogStackState && !entry.rail) continue
      removeStackLayout(entry)
      if (animate && panel && snapshot?.rect) {
        const nextRect = measureRect(panel)
        if (nextRect) {
          // 已展开的面板只调整位置和尺寸，不重播内容淡入。
          const phase = snapshot.prevSide ? (`expanding-${snapshot.prevSide}` as const) : undefined
          animatePanelGeometry(entry, panel, snapshot.rect, nextRect, ACCORDION_EXPAND_DURATION, phase)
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
          } else if (snapshot.prevState === state) {
            // 关闭一条收缩栏时，其余标题条和当前面板一起移到新位置。
            animatePanelGeometry(entry, panel, snapshot.rect, nextRect, ACCORDION_EXPAND_DURATION)
          } else if (!isCollapsed && snapshot.prevState === 'collapsed') {
            // 点击标题条或关闭相邻弹窗后，平滑展开为当前活动弹窗
            const expandPhase = snapshot.prevSide === 'right' ? 'expanding-right' : 'expanding-left'
            animatePanelGeometry(entry, panel, snapshot.rect, nextRect, ACCORDION_DURATION, expandPhase)
          }
        }
      }
    }
  }

  // 先恢复单窗遮罩，再移除共享遮罩。
  if (!needsBackdrop) backdrop?.classList.remove('is-visible')
  syncKeydownListener()
}

export function pushDialogStackEntry(entry: DialogStackEntry): boolean {
  clearLeavingEntry(entry.id)
  const existingIndex = entries.findIndex((item) => item.id === entry.id)
  if (existingIndex >= 0) {
    // Vue 的 enter 和 visible watcher 可能重复注册，保留正在运行的动画句柄。
    Object.assign(entries[existingIndex]!, entry)
    if (activeId === entry.id) {
      return entries.length > 1
    }
    activeId = entry.id
    syncStackLayout(true)
    return entries.length > 1
  }
  const panel = entry.getPanel?.() ?? entry.getElement()
  if (panel) reveals.get(panel)?.cancel()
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
  if (wasStacked && removed) {
    leavingEntries.set(id, removed)
    const prevTimer = leavingTimers.get(id)
    if (prevTimer !== undefined) clearTimeout(prevTimer)
    // 后台切出或过渡被取消时可能漏掉 afterLeave，保底超时清理避免遮罩滞留。
    leavingTimers.set(
      id,
      setTimeout(() => {
        finishLeavingDialogStackEntry(id)
      }, LEAVING_FALLBACK_TIMEOUT),
    )
    // 保留收缩条和原来的侧边定位，退出动画结束后再一起清理。
    cancelEntryAnimations(removed)
    const outer = removed.getElement()
    const panel = getPanelElement(removed)
    if (outer && outer !== panel && outer.dataset) outer.dataset.dialogStackLayer = 'leaving'
    if (panel && panel.dataset) panel.dataset.dialogStackState = 'leaving'
  } else if (removed) {
    clearElementStackAttrs(removed)
  }
  syncStackLayout(true)
  const active = getActiveEntry()
  if (wasActive && active) getPanelElement(active)?.focus?.({ preventScroll: true })
}

function clearLeavingEntry(id: string) {
  const timer = leavingTimers.get(id)
  if (timer !== undefined) {
    clearTimeout(timer)
    leavingTimers.delete(id)
  }
  const entry = leavingEntries.get(id)
  if (!entry) return false
  leavingEntries.delete(id)
  clearElementStackAttrs(entry)
  return true
}

export function finishLeavingDialogStackEntry(id: string) {
  if (clearLeavingEntry(id)) syncStackLayout(false)
}

export function removeDialogStackEntry(id: string) {
  clearLeavingEntry(id)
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
  for (const id of leavingEntries.keys()) clearLeavingEntry(id)
  activeId = null
  while (entries.length > 0) {
    const removed = entries.pop()
    if (removed) clearElementStackAttrs(removed)
  }
  backdrop?.remove()
  backdrop = null
  syncKeydownListener()
}
