import { createSurfaceMotion } from './surfaceMotion'
import {
  animateStackedDialogEnter,
  beginLeavingDialogStackEntry,
  createDialogStackId,
  finishLeavingDialogStackEntry,
  pushDialogStackEntry,
  removeDialogStackEntry,
  resolveDialogTitle,
} from './dialogStack'

function isModalDialog(dialog: HTMLDialogElement): boolean {
  try {
    return typeof dialog.matches === 'function' && dialog.matches(':modal')
  } catch {
    return false
  }
}

/** Keep a native modal in the top layer until its closing animation finishes. */
export function createDialogMotion(getDialog: () => HTMLDialogElement | null | undefined) {
  const surface = createSurfaceMotion()
  const stackId = createDialogStackId('native-dialog')
  let revision = 0
  let closeTimer: ReturnType<typeof setTimeout> | undefined
  let activeDialog: HTMLDialogElement | undefined
  let openedByPointer = false
  let demotedToNonModal = false
  let pendingClose:
    { dialog: HTMLDialogElement; promise: Promise<boolean>; resolve: (closed: boolean) => void } | undefined

  function setStackedMode(stacked: boolean) {
    const dialog = activeDialog ?? getDialog()
    if (!dialog?.open) return
    if (stacked) {
      if (isModalDialog(dialog) && typeof dialog.show === 'function') {
        dialog.close()
        dialog.show()
        demotedToNonModal = true
        if (dialog.dataset) dialog.dataset.dialogStackNonModal = 'true'
      }
    } else if (demotedToNonModal) {
      demotedToNonModal = false
      if (dialog.dataset) delete dialog.dataset.dialogStackNonModal
      if (dialog.isConnected && typeof dialog.showModal === 'function') {
        try {
          dialog.close()
          dialog.showModal()
        } catch {
          if (!dialog.open && typeof dialog.show === 'function') dialog.show()
        }
      }
    }
  }

  function registerInStack(dialog: HTMLDialogElement): boolean {
    return pushDialogStackEntry({
      id: stackId,
      kind: 'native',
      getElement: () => activeDialog ?? getDialog() ?? dialog,
      getTitle: () => resolveDialogTitle(activeDialog ?? getDialog() ?? dialog),
      setStackedMode,
    })
  }

  function cancelPendingClose() {
    revision += 1
    clearTimeout(closeTimer)
    closeTimer = undefined
    pendingClose?.dialog.classList.remove('is-closing')
    pendingClose?.resolve(false)
    pendingClose = undefined
  }

  function open() {
    const reopening = pendingClose !== undefined
    cancelPendingClose()
    const dialog = getDialog()
    if (!dialog) return
    if (activeDialog && activeDialog !== dialog) {
      activeDialog.classList.remove('is-closing')
      if (activeDialog.open) activeDialog.close()
    }
    activeDialog = dialog
    dialog.classList.remove('is-closing')
    const stacked = registerInStack(dialog)
    if (!dialog.open) {
      openedByPointer = surface.isPointerTriggered()
      surface.captureOpening(dialog)
      dialog.classList.remove('has-window-motion')
      if (stacked && typeof dialog.show === 'function') {
        dialog.show()
        demotedToNonModal = true
        if (dialog.dataset) dialog.dataset.dialogStackNonModal = 'true'
      } else {
        demotedToNonModal = false
        if (dialog.dataset) delete dialog.dataset.dialogStackNonModal
        dialog.showModal()
      }
      dialog.focus({ preventScroll: true })
      if (stacked) {
        animateStackedDialogEnter(dialog, () => {})
      } else {
        surface.animate(dialog, true, () => {})
      }
    } else if (reopening) {
      // 快速重新打开时，接续尚未完成的收缩动画。
      surface.animate(dialog, true, () => {})
    }
  }

  function close(): Promise<boolean> {
    const dialog = getDialog()
    if (!dialog?.open) {
      removeDialogStackEntry(stackId)
      demotedToNonModal = false
      return Promise.resolve(true)
    }
    if (pendingClose?.dialog === dialog) return pendingClose.promise
    cancelPendingClose()
    if (activeDialog && activeDialog !== dialog) {
      activeDialog.classList.remove('is-closing')
      if (activeDialog.open) activeDialog.close()
    }
    activeDialog = dialog
    beginLeavingDialogStackEntry(stackId)
    const closingRevision = revision
    let resolveClose!: (closed: boolean) => void
    const completion = new Promise<boolean>((resolve) => {
      resolveClose = resolve
    })
    pendingClose = { dialog, promise: completion, resolve: resolveClose }
    const finish = () => {
      if (revision !== closingRevision) return
      revision += 1
      clearTimeout(closeTimer)
      closeTimer = undefined
      pendingClose = undefined
      dialog.classList.remove('is-closing')
      const blurOnRestore = openedByPointer
      openedByPointer = false
      demotedToNonModal = false
      if (dialog.dataset) delete dialog.dataset.dialogStackNonModal
      if (dialog.open) dialog.close()
      finishLeavingDialogStackEntry(stackId, dialog, dialog)
      if (blurOnRestore) {
        const restored = dialog.ownerDocument.activeElement
        if (
          restored &&
          restored !== dialog.ownerDocument.body &&
          typeof (restored as HTMLElement).blur === 'function' &&
          !restored.matches?.('input, textarea, select, [contenteditable="true"], [contenteditable=""]')
        ) {
          ;(restored as HTMLElement).blur()
        }
      }
      dialog.classList.remove('has-window-motion')
      resolveClose(true)
    }
    dialog.classList.add('is-closing')
    if (surface.animate(dialog, false, finish)) return completion
    if (dialog.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      finish()
      return completion
    }
    const style = dialog.ownerDocument.defaultView?.getComputedStyle(dialog)
    const durations = style?.animationDuration.split(',').map(toMilliseconds) ?? []
    const delays = style?.animationDelay.split(',').map(toMilliseconds) ?? []
    const duration = Math.max(0, ...durations.map((time, index) => time + (delays[index % delays.length] ?? 0)))
    if (!duration) {
      finish()
      return completion
    }
    // The timer also covers a stylesheet change, a cancelled animation, or a
    // backgrounded webview that never delivers an animation completion event.
    closeTimer = setTimeout(finish, duration + 50)
    const animations = dialog.getAnimations?.() ?? []
    if (animations.length) void Promise.allSettled(animations.map((animation) => animation.finished)).then(finish)
    return completion
  }

  function dispose() {
    cancelPendingClose()
    const dialog = activeDialog ?? getDialog()
    dialog?.classList.remove('is-closing')
    dialog?.classList.remove('has-window-motion')
    removeDialogStackEntry(stackId)
    demotedToNonModal = false
    if (dialog?.dataset) delete dialog.dataset.dialogStackNonModal
    if (dialog?.open) dialog.close()
    activeDialog = undefined
    surface.dispose()
  }

  return { open, close, dispose }
}

function toMilliseconds(value: string) {
  const time = Number.parseFloat(value)
  return Number.isFinite(time) ? time * (value.trim().endsWith('ms') ? 1 : 1000) : 0
}
