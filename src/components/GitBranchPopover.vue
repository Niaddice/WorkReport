<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type CSSProperties } from 'vue'
import {
  PhArchive,
  PhArrowUUpLeft,
  PhArrowsSplit,
  PhCaretDown,
  PhCaretRight,
  PhCheck,
  PhGitBranch,
  PhGitMerge,
  PhMagnifyingGlass,
  PhPencilSimple,
  PhPlus,
  PhTrash,
  PhX,
} from '@phosphor-icons/vue'
import { selectMenuPosition } from '../lib/select'
import { fuzzyMatch } from '../lib/gitCommitGraph'
import type { GitBranch, GitStash } from '../lib/useGitWorkbench'

const props = defineProps<{
  opened: boolean
  anchor: HTMLElement | null | undefined
  currentBranch: string
  detached: boolean
  upstream?: string | null
  branches: GitBranch[]
  stashes: GitStash[]
  hasChanges: boolean
  disabled?: boolean
}>()

const emit = defineEmits<{
  close: []
  createBranch: [startPoint?: string]
  switchBranch: [branchName: string]
  mergeBranch: [branchName: string]
  rebaseBranch: [onto: string]
  renameBranch: [branchName: string]
  deleteBranch: [branchName: string]
  createStash: []
  applyStash: [reference: string]
  popStash: [reference: string]
  dropStash: [reference: string]
  branchContextMenu: [payload: { event: MouseEvent | KeyboardEvent; branch: GitBranch }]
}>()

const popover = ref<HTMLDivElement>()
const searchInput = ref<HTMLInputElement>()
const filter = ref('')
const expandedBranchKey = ref('')
const menuStyle = ref<CSSProperties>({ position: 'fixed', visibility: 'hidden' })

const localBranches = computed(() =>
  props.branches.filter((b) => !b.remote).filter((b) => fuzzyMatch(b.name, filter.value)),
)

const remoteBranches = computed(() =>
  props.branches.filter((b) => b.remote).filter((b) => fuzzyMatch(b.name, filter.value)),
)

const filteredStashes = computed(() =>
  props.stashes.filter((s) => fuzzyMatch(`${s.reference} ${s.message}`, filter.value)),
)

function branchKey(branch: GitBranch) {
  return `${branch.remote ? 'remote' : 'local'}:${branch.name}`
}

function toggleBranchActions(branch: GitBranch) {
  const key = branchKey(branch)
  expandedBranchKey.value = expandedBranchKey.value === key ? '' : key
}

function updatePosition() {
  if (!props.opened || !props.anchor || !popover.value) return
  const rect = props.anchor.getBoundingClientRect()
  const viewport = {
    width: document.documentElement.clientWidth || window.innerWidth,
    height: window.innerHeight,
  }
  const desiredWidth = Math.min(360, Math.max(300, rect.width + 100))
  const pos = selectMenuPosition(
    { top: rect.top, bottom: rect.bottom, left: rect.left, width: desiredWidth },
    viewport,
    popover.value.scrollHeight || 380,
  )
  menuStyle.value = {
    position: 'fixed',
    visibility: 'visible',
    left: `${pos.left}px`,
    top: `${pos.top}px`,
    width: `${pos.width}px`,
    maxHeight: `${Math.min(pos.maxHeight, 460)}px`,
  }
}

watch(
  () => props.opened,
  async (open) => {
    if (!open) {
      filter.value = ''
      expandedBranchKey.value = ''
      return
    }
    menuStyle.value = { position: 'fixed', visibility: 'hidden' }
    await nextTick()
    updatePosition()
    await nextTick()
    searchInput.value?.focus({ preventScroll: true })
  },
)

watch([localBranches, remoteBranches, filteredStashes, expandedBranchKey], () => {
  if (props.opened) void nextTick(updatePosition)
})

function onOutsidePointer(event: PointerEvent) {
  if (!props.opened || !popover.value) return
  const path = event.composedPath()
  if (path.includes(popover.value)) return
  if (props.anchor && path.includes(props.anchor)) return
  // Ignore clicks inside context menu teleported outside
  const target = event.target as HTMLElement | null
  if (target?.closest('.app-context-menu')) return
  emit('close')
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    if (filter.value) {
      filter.value = ''
    } else if (expandedBranchKey.value) {
      expandedBranchKey.value = ''
    } else {
      emit('close')
    }
  }
}

onMounted(() => {
  document.addEventListener('pointerdown', onOutsidePointer, true)
  window.addEventListener('resize', updatePosition, { passive: true })
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onOutsidePointer, true)
  window.removeEventListener('resize', updatePosition)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="opened"
      ref="popover"
      class="git-branch-popover"
      role="dialog"
      aria-label="Git 分支与 Stash 管理"
      :style="menuStyle"
      @keydown="onKeydown"
    >
      <div class="popover-search">
        <PhMagnifyingGlass :size="14" aria-hidden="true" />
        <input
          ref="searchInput"
          v-model="filter"
          type="text"
          placeholder="模糊搜索分支或 Stash…"
          aria-label="搜索分支或 Stash"
        />
        <button v-if="filter" type="button" class="popover-icon-btn" aria-label="清除搜索" @click="filter = ''">
          <PhX :size="13" aria-hidden="true" />
        </button>
      </div>

      <div class="popover-quick-actions">
        <button type="button" class="popover-action-row" :disabled="disabled" @click="emit('createBranch')">
          <PhPlus :size="14" aria-hidden="true" />
          <span>新建分支…</span>
        </button>
        <button
          type="button"
          class="popover-action-row"
          :disabled="disabled || !hasChanges"
          @click="emit('createStash')"
        >
          <PhArchive :size="14" aria-hidden="true" />
          <span>储藏当前修改 (Stash)…</span>
        </button>
      </div>

      <div class="popover-scroll">
        <section class="popover-section">
          <div class="popover-section-title">
            <span>Local Branches</span>
            <span>{{ localBranches.length }}</span>
          </div>
          <div v-if="!localBranches.length" class="popover-empty">无匹配的本地分支</div>
          <div v-for="branch in localBranches" :key="branchKey(branch)" class="branch-group-item">
            <div
              class="branch-row"
              :class="{ 'is-current': branch.current, 'is-expanded': expandedBranchKey === branchKey(branch) }"
            >
              <button
                type="button"
                class="branch-main-btn"
                :disabled="disabled"
                :title="branch.current ? `当前分支 ${branch.name}（点击展开操作）` : `点击展开 ${branch.name} 操作`"
                @click="toggleBranchActions(branch)"
                @contextmenu="emit('branchContextMenu', { event: $event, branch })"
                @keydown="emit('branchContextMenu', { event: $event, branch })"
              >
                <PhCheck v-if="branch.current" :size="13" class="branch-check" aria-hidden="true" />
                <PhGitBranch v-else :size="13" class="branch-icon" aria-hidden="true" />
                <span class="branch-name">{{ branch.name }}</span>
                <span v-if="branch.ahead || branch.behind" class="branch-track">
                  <em v-if="branch.ahead">↑{{ branch.ahead }}</em>
                  <em v-if="branch.behind">↓{{ branch.behind }}</em>
                </span>
                <span v-if="branch.upstream" class="branch-upstream">{{ branch.upstream }}</span>
                <PhCaretDown
                  v-if="expandedBranchKey === branchKey(branch)"
                  :size="11"
                  class="branch-chevron"
                  aria-hidden="true"
                />
                <PhCaretRight v-else :size="11" class="branch-chevron" aria-hidden="true" />
              </button>
            </div>
            <div v-if="expandedBranchKey === branchKey(branch)" class="branch-submenu" role="menu">
              <button
                v-if="!branch.current"
                type="button"
                class="submenu-item"
                role="menuitem"
                :disabled="disabled"
                @click="emit('switchBranch', branch.name)"
              >
                <PhCheck :size="13" aria-hidden="true" />
                <span>Checkout</span>
              </button>
              <button
                type="button"
                class="submenu-item"
                role="menuitem"
                :disabled="disabled"
                @click="emit('createBranch', branch.name)"
              >
                <PhPlus :size="13" aria-hidden="true" />
                <span>New Branch from '{{ branch.name }}'…</span>
              </button>
              <button
                v-if="!branch.current"
                type="button"
                class="submenu-item"
                role="menuitem"
                :disabled="disabled || detached"
                @click="emit('mergeBranch', branch.name)"
              >
                <PhGitMerge :size="13" aria-hidden="true" />
                <span>Merge '{{ branch.name }}' into Current</span>
              </button>
              <button
                v-if="!branch.current"
                type="button"
                class="submenu-item"
                role="menuitem"
                :disabled="disabled || detached"
                @click="emit('rebaseBranch', branch.name)"
              >
                <PhArrowsSplit :size="13" aria-hidden="true" />
                <span>Rebase Current onto '{{ branch.name }}'</span>
              </button>
              <button
                type="button"
                class="submenu-item"
                role="menuitem"
                :disabled="disabled"
                @click="emit('renameBranch', branch.name)"
              >
                <PhPencilSimple :size="13" aria-hidden="true" />
                <span>Rename…</span>
              </button>
              <button
                v-if="!branch.current"
                type="button"
                class="submenu-item danger"
                role="menuitem"
                :disabled="disabled"
                @click="emit('deleteBranch', branch.name)"
              >
                <PhTrash :size="13" aria-hidden="true" />
                <span>Delete…</span>
              </button>
            </div>
          </div>
        </section>

        <section v-if="remoteBranches.length" class="popover-section">
          <div class="popover-section-title">
            <span>Remote Branches</span>
            <span>{{ remoteBranches.length }}</span>
          </div>
          <div v-for="branch in remoteBranches" :key="branchKey(branch)" class="branch-group-item">
            <div class="branch-row" :class="{ 'is-expanded': expandedBranchKey === branchKey(branch) }">
              <button
                type="button"
                class="branch-main-btn"
                :disabled="disabled"
                :title="`点击展开远端分支 ${branch.name} 操作`"
                @click="toggleBranchActions(branch)"
                @contextmenu="emit('branchContextMenu', { event: $event, branch })"
                @keydown="emit('branchContextMenu', { event: $event, branch })"
              >
                <PhGitBranch :size="13" class="branch-icon" aria-hidden="true" />
                <span class="branch-name">{{ branch.name }}</span>
                <PhCaretDown
                  v-if="expandedBranchKey === branchKey(branch)"
                  :size="11"
                  class="branch-chevron"
                  aria-hidden="true"
                />
                <PhCaretRight v-else :size="11" class="branch-chevron" aria-hidden="true" />
              </button>
            </div>
            <div v-if="expandedBranchKey === branchKey(branch)" class="branch-submenu" role="menu">
              <button
                type="button"
                class="submenu-item"
                role="menuitem"
                :disabled="disabled"
                @click="emit('switchBranch', branch.name)"
              >
                <PhCheck :size="13" aria-hidden="true" />
                <span>Checkout</span>
              </button>
              <button
                type="button"
                class="submenu-item"
                role="menuitem"
                :disabled="disabled"
                @click="emit('createBranch', branch.name)"
              >
                <PhPlus :size="13" aria-hidden="true" />
                <span>New Branch from '{{ branch.name }}'…</span>
              </button>
              <button
                type="button"
                class="submenu-item"
                role="menuitem"
                :disabled="disabled || detached"
                @click="emit('mergeBranch', branch.name)"
              >
                <PhGitMerge :size="13" aria-hidden="true" />
                <span>Merge into Current</span>
              </button>
              <button
                type="button"
                class="submenu-item"
                role="menuitem"
                :disabled="disabled || detached"
                @click="emit('rebaseBranch', branch.name)"
              >
                <PhArrowsSplit :size="13" aria-hidden="true" />
                <span>Rebase Current onto '{{ branch.name }}'</span>
              </button>
            </div>
          </div>
        </section>

        <section v-if="filteredStashes.length || stashes.length" class="popover-section">
          <div class="popover-section-title">
            <span>Stash</span>
            <span>{{ filteredStashes.length }}</span>
          </div>
          <div v-if="!filteredStashes.length" class="popover-empty">无匹配的 Stash 记录</div>
          <div v-for="stash in filteredStashes" :key="stash.reference" class="branch-row stash-row">
            <div class="stash-info" :title="`${stash.reference}: ${stash.message}`">
              <PhArchive :size="13" class="branch-icon" aria-hidden="true" />
              <span class="stash-msg">{{ stash.message || stash.reference }}</span>
            </div>
            <div class="branch-row-actions stash-actions">
              <button
                type="button"
                class="stash-mini-btn"
                title="应用此 Stash（保留记录）"
                :disabled="disabled"
                @click="emit('applyStash', stash.reference)"
              >
                应用
              </button>
              <button
                type="button"
                class="stash-mini-btn"
                title="弹出此 Stash（应用并删除）"
                :disabled="disabled"
                @click="emit('popStash', stash.reference)"
              >
                <PhArrowUUpLeft :size="12" aria-hidden="true" />弹出
              </button>
              <button
                type="button"
                class="popover-icon-btn danger"
                title="丢弃此 Stash"
                aria-label="丢弃 Stash"
                :disabled="disabled"
                @click="emit('dropStash', stash.reference)"
              >
                <PhTrash :size="12" aria-hidden="true" />
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.git-branch-popover {
  z-index: 120;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  border-radius: var(--desktop-radius);
  background: var(--bg-island);
  color: var(--skin-text);
  box-shadow: 0 8px 24px color-mix(in srgb, var(--skin-text) 16%, transparent);
  font-size: var(--text-small);
}
.popover-search {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-toolwindow);
  color: var(--skin-text-muted);
}
.popover-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--skin-text);
  font: inherit;
  outline: none;
}
.popover-quick-actions {
  display: flex;
  flex-direction: column;
  padding: 4px;
  border-bottom: 1px solid var(--border-subtle);
}
.popover-action-row {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-height: var(--density-row-height);
  padding: 4px 8px;
  border: 0;
  border-radius: var(--desktop-control-radius);
  background: transparent;
  color: var(--skin-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.popover-action-row:hover:not(:disabled) {
  background: var(--desktop-hover);
  color: var(--skin-accent);
}
.popover-action-row:disabled {
  opacity: 0.45;
  cursor: default;
}
.popover-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 4px;
}
.popover-section + .popover-section {
  margin-top: 4px;
  padding-top: 4px;
  border-top: 1px solid var(--border-subtle);
}
.popover-section-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 3px 8px;
  font-size: var(--text-caption);
  font-weight: 500;
  color: var(--skin-text-muted);
}
.popover-empty {
  padding: 6px 8px;
  font-size: var(--text-caption);
  color: var(--skin-text-faint);
}
.branch-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: var(--density-row-height);
  border-radius: var(--desktop-control-radius);
}
.branch-row:hover,
.branch-row.is-expanded {
  background: var(--desktop-hover);
}
.branch-row.is-current {
  background: var(--bg-selection-active);
}
.branch-main-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  min-height: var(--density-row-height);
  padding: 3px 8px;
  border: 0;
  border-radius: var(--desktop-control-radius);
  background: transparent;
  color: var(--skin-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.branch-row.is-current .branch-main-btn {
  color: var(--skin-accent-strong);
  font-weight: 500;
}
.branch-check {
  flex-shrink: 0;
  color: var(--skin-accent);
}
.branch-icon,
.branch-chevron {
  flex-shrink: 0;
  color: var(--skin-text-muted);
}
.branch-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.branch-track {
  display: inline-flex;
  gap: 3px;
  flex-shrink: 0;
}
.branch-track em {
  font-style: normal;
  font-size: var(--text-micro);
  color: var(--skin-accent);
}
.branch-upstream {
  flex-shrink: 0;
  max-width: 96px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-micro);
  color: var(--skin-text-faint);
}
.branch-submenu {
  display: flex;
  flex-direction: column;
  margin: 2px 6px 4px 20px;
  padding: 3px;
  border-left: 1px solid var(--border-subtle);
  background: var(--bg-toolwindow);
  border-radius: var(--desktop-control-radius);
}
.submenu-item {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: var(--density-row-height);
  padding: 3px 8px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--skin-text-body);
  font: inherit;
  font-size: var(--text-caption);
  text-align: left;
  cursor: pointer;
}
.submenu-item:hover:not(:disabled) {
  background: var(--bg-selection-active);
  color: var(--skin-accent-strong);
}
.submenu-item.danger:hover:not(:disabled) {
  background: var(--skin-danger-soft);
  color: var(--skin-danger);
}
.submenu-item:disabled {
  opacity: 0.45;
  cursor: default;
}
.popover-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--skin-text-muted);
  cursor: pointer;
}
.popover-icon-btn:hover:not(:disabled) {
  background: var(--skin-subtle-strong);
  color: var(--skin-accent);
}
.popover-icon-btn.danger:hover:not(:disabled) {
  background: var(--skin-danger-soft);
  color: var(--skin-danger);
}
.stash-row {
  padding-right: 4px;
}
.stash-info {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  padding: 3px 8px;
}
.stash-msg {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--skin-text-body);
}
.stash-actions {
  display: flex;
  align-items: center;
  gap: 3px;
}
.stash-mini-btn {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 20px;
  padding: 0 5px;
  border: 1px solid var(--border-subtle);
  border-radius: 4px;
  background: var(--bg-toolwindow);
  color: var(--skin-text-body);
  font-size: var(--text-micro);
  cursor: pointer;
}
.stash-mini-btn:hover:not(:disabled) {
  border-color: var(--skin-accent-border);
  color: var(--skin-accent);
}
</style>
