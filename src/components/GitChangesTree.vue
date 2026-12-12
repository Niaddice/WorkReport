<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import {
  PhArrowClockwise,
  PhArrowUUpLeft,
  PhArrowsInSimple,
  PhArrowsOutSimple,
  PhCaretDown,
  PhCaretRight,
  PhFile,
  PhFolder,
  PhListBullets,
  PhMagnifyingGlass,
  PhMinus,
  PhPlus,
  PhTreeStructure,
  PhX,
} from '@phosphor-icons/vue'
import {
  buildChangeTree,
  partitionGitChanges,
  partitionGitStatusResult,
  type ChangeEntry,
  type ChangeGroup,
  type ChangeSectionId,
  type ChangeTreeNode,
} from '../lib/gitChangesTree'
import { fuzzyMatch } from '../lib/gitCommitGraph'
import type { GitStatusResult } from '../lib/gitApi'
import type { GitFileStatus } from '../lib/useGitWorkbench'

const props = defineProps<{
  files: GitFileStatus[]
  status?: GitStatusResult | null
  selectedKey: string
  disabled?: boolean
  loading?: boolean
}>()

const emit = defineEmits<{
  refresh: []
  select: [entry: ChangeEntry]
  stage: [paths: string[]]
  unstage: [paths: string[]]
  discard: [paths: string[]]
  entryMenu: [payload: { event: MouseEvent | KeyboardEvent; entry: ChangeEntry }]
}>()

const groupByDirectory = ref(true)
const collapsedGroups = ref<Record<string, boolean>>({})
const collapsedFolders = ref<Record<string, boolean>>({})
const speedSearchOpen = ref(false)
const speedSearchQuery = ref('')
const speedSearchInput = ref<HTMLInputElement>()

const rawGroups = computed<ChangeGroup[]>(() =>
  props.status ? partitionGitStatusResult(props.status) : partitionGitChanges(props.files),
)

const groups = computed<ChangeGroup[]>(() => {
  const q = speedSearchQuery.value.trim()
  if (!q) return rawGroups.value
  return rawGroups.value
    .map((group) => ({
      ...group,
      entries: group.entries.filter((entry) => fuzzyMatch(entry.path, q)),
    }))
    .filter((group) => group.entries.length > 0 || group.id === 'staged' || group.id === 'unstaged')
})

const totalCount = computed(() => rawGroups.value.reduce((sum, g) => sum + g.entries.length, 0))
const stagedGroup = computed(() => rawGroups.value.find((group) => group.id === 'staged'))
const unstagedPaths = computed(() =>
  rawGroups.value
    .filter((group) => group.id === 'unstaged' || group.id === 'untracked')
    .flatMap((group) => group.entries.map((entry) => entry.path)),
)

const selectedEntry = computed<ChangeEntry | null>(() => {
  if (!props.selectedKey) return null
  for (const g of rawGroups.value) {
    const found = g.entries.find((e) => e.key === props.selectedKey)
    if (found) return found
  }
  return null
})

const canRollbackSelected = computed(() => {
  const entry = selectedEntry.value
  if (!entry || props.disabled) return false
  return !entry.conflicted && entry.section !== 'untracked'
})

interface FlatRow {
  rowKey: string
  kind: 'folder' | 'file'
  depth: number
  name: string
  dir: string
  folderKey?: string
  folderEntries?: ChangeEntry[]
  entry?: ChangeEntry
}

function flattenNodes(nodes: ChangeTreeNode[], depth: number, out: FlatRow[]) {
  for (const node of nodes) {
    if (node.kind === 'folder') {
      out.push({
        rowKey: node.key,
        kind: 'folder',
        depth,
        name: node.name,
        dir: node.path,
        folderKey: node.key,
        folderEntries: node.entries,
      })
      if (!collapsedFolders.value[node.key]) {
        flattenNodes(node.children, depth + 1, out)
      }
    } else {
      out.push({
        rowKey: node.key,
        kind: 'file',
        depth,
        name: node.name,
        dir: node.dir,
        entry: node.entry,
      })
    }
  }
}

const rowsByGroup = computed(() => {
  const map: Record<ChangeSectionId, FlatRow[]> = {
    conflicts: [],
    staged: [],
    unstaged: [],
    untracked: [],
  }
  for (const group of groups.value) {
    if (groupByDirectory.value) {
      const tree = buildChangeTree(group.entries, group.id)
      flattenNodes(tree, 0, map[group.id])
    } else {
      map[group.id] = group.entries.map((entry) => {
        const index = entry.path.lastIndexOf('/')
        return {
          rowKey: entry.key,
          kind: 'file',
          depth: 0,
          name: index < 0 ? entry.path : entry.path.slice(index + 1),
          dir: index < 0 ? '' : entry.path.slice(0, index),
          entry,
        }
      })
    }
  }
  return map
})

const allFolderKeys = computed(() => {
  const keys: string[] = []
  const visit = (nodes: ChangeTreeNode[]) => {
    for (const node of nodes) {
      if (node.kind === 'folder') {
        keys.push(node.key)
        visit(node.children)
      }
    }
  }
  for (const g of groups.value) {
    visit(buildChangeTree(g.entries, g.id))
  }
  return keys
})

function expandAll() {
  collapsedGroups.value = {}
  collapsedFolders.value = {}
}

function collapseAll() {
  const nextFolders: Record<string, boolean> = {}
  for (const k of allFolderKeys.value) nextFolders[k] = true
  collapsedFolders.value = nextFolders
}

function toggleGroup(id: ChangeSectionId) {
  collapsedGroups.value = {
    ...collapsedGroups.value,
    [id]: !collapsedGroups.value[id],
  }
}

function toggleFolder(key: string) {
  collapsedFolders.value = {
    ...collapsedFolders.value,
    [key]: !collapsedFolders.value[key],
  }
}

function toggleGroupCheckbox(group: ChangeGroup) {
  if (props.disabled || !group.entries.length) return
  const paths = group.entries.map((entry) => entry.path)
  if (group.id === 'staged') emit('unstage', paths)
  else if (group.id === 'unstaged' || group.id === 'untracked') emit('stage', paths)
}

function toggleEntryCheckbox(entry: ChangeEntry, event: Event) {
  if (props.disabled) {
    if (event.target instanceof HTMLInputElement) event.target.checked = entry.staged
    return
  }
  if (entry.conflicted) {
    emit('stage', [entry.path])
    return
  }
  if (entry.staged) emit('unstage', [entry.path])
  else emit('stage', [entry.path])
}

function toggleFolderCheckbox(groupId: ChangeSectionId, entries: ChangeEntry[]) {
  if (props.disabled || !entries.length) return
  const paths = entries.map((entry) => entry.path)
  if (groupId === 'staged') emit('unstage', paths)
  else if (groupId === 'unstaged' || groupId === 'untracked') emit('stage', paths)
}

async function openSpeedSearch(initialChar = '') {
  speedSearchOpen.value = true
  if (initialChar) {
    speedSearchQuery.value = `${speedSearchQuery.value}${initialChar}`
  }
  await nextTick()
  speedSearchInput.value?.focus({ preventScroll: true })
}

function closeSpeedSearch() {
  speedSearchQuery.value = ''
  speedSearchOpen.value = false
}

function onTreeKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
    event.preventDefault()
    void openSpeedSearch()
    return
  }
  if (event.key === 'Escape' && speedSearchOpen.value) {
    event.preventDefault()
    closeSpeedSearch()
    return
  }
  const target = event.target as HTMLElement | null
  if (target?.tagName === 'INPUT') return
  if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key.length === 1 && /\S/.test(event.key)) {
    event.preventDefault()
    void openSpeedSearch(event.key)
  }
}
</script>

<template>
  <div class="git-changes-tree" aria-label="本地工作区变更" tabindex="-1" @keydown="onTreeKeydown">
    <div class="changes-header">
      <span class="changes-title"
        >变更 <em>{{ totalCount }}</em></span
      >
      <div class="changes-actions">
        <button
          type="button"
          class="changes-icon-btn"
          title="刷新状态"
          aria-label="刷新变更列表"
          :disabled="disabled || loading"
          @click="emit('refresh')"
        >
          <PhArrowClockwise :size="14" :class="{ spin: loading }" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="changes-icon-btn"
          :class="{ active: speedSearchOpen }"
          title="快捷键搜索文件 (⌘/Ctrl + F)"
          aria-label="搜索变更文件"
          @click="speedSearchOpen ? closeSpeedSearch() : openSpeedSearch()"
        >
          <PhMagnifyingGlass :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="changes-icon-btn"
          title="全部展开"
          aria-label="展开所有目录"
          :disabled="!groupByDirectory || !allFolderKeys.length"
          @click="expandAll"
        >
          <PhArrowsOutSimple :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="changes-icon-btn"
          title="全部折叠"
          aria-label="折叠所有目录"
          :disabled="!groupByDirectory || !allFolderKeys.length"
          @click="collapseAll"
        >
          <PhArrowsInSimple :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="changes-icon-btn"
          :class="{ active: groupByDirectory }"
          :title="groupByDirectory ? '切换为平铺列表' : '切换为目录树视图'"
          :aria-label="groupByDirectory ? '切换为平铺列表' : '切换为目录树视图'"
          :aria-pressed="groupByDirectory"
          @click="groupByDirectory = !groupByDirectory"
        >
          <PhTreeStructure v-if="groupByDirectory" :size="14" aria-hidden="true" />
          <PhListBullets v-else :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="changes-icon-btn"
          title="回滚选中文件 (Rollback)"
          aria-label="回滚选中文件"
          :disabled="!canRollbackSelected"
          @click="selectedEntry && emit('discard', [selectedEntry.path])"
        >
          <PhArrowUUpLeft :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="changes-icon-btn"
          title="暂存全部未暂存更改"
          aria-label="暂存全部更改"
          :disabled="disabled || !unstagedPaths.length"
          @click="emit('stage', unstagedPaths)"
        >
          <PhPlus :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="changes-icon-btn"
          title="取消暂存全部更改"
          aria-label="取消暂存全部更改"
          :disabled="disabled || !stagedGroup?.entries.length"
          @click="emit('unstage', stagedGroup?.entries.map((entry) => entry.path) ?? [])"
        >
          <PhMinus :size="14" aria-hidden="true" />
        </button>
      </div>
    </div>

    <div v-if="speedSearchOpen" class="speed-search-bar">
      <PhMagnifyingGlass :size="13" aria-hidden="true" />
      <input
        ref="speedSearchInput"
        v-model="speedSearchQuery"
        type="text"
        placeholder="Speed Search（按路径模糊过滤）…"
        aria-label="Speed Search 过滤变更文件"
        @keydown.esc.stop="closeSpeedSearch"
      />
      <button type="button" class="changes-icon-btn" aria-label="关闭搜索" @click="closeSpeedSearch">
        <PhX :size="12" aria-hidden="true" />
      </button>
    </div>

    <div v-if="!totalCount" class="changes-empty">
      <span>工作区干净，没有未提交修改。</span>
    </div>

    <div v-else class="changes-scroll">
      <section v-for="group in groups" :key="group.id" class="change-group">
        <div class="change-group-header">
          <button
            type="button"
            class="group-toggle-btn"
            :aria-expanded="!collapsedGroups[group.id]"
            @click="toggleGroup(group.id)"
          >
            <PhCaretRight v-if="collapsedGroups[group.id]" :size="12" aria-hidden="true" />
            <PhCaretDown v-else :size="12" aria-hidden="true" />
            <span class="group-label" :class="`is-${group.id}`">{{ group.label }}</span>
            <span class="group-count">{{ group.entries.length }}</span>
          </button>
          <button
            v-if="group.id === 'staged' && group.entries.length"
            type="button"
            class="group-quick-btn"
            title="全部取消暂存"
            aria-label="全部取消暂存"
            :disabled="disabled"
            @click.stop="toggleGroupCheckbox(group)"
          >
            <PhMinus :size="13" aria-hidden="true" />
          </button>
          <button
            v-else-if="(group.id === 'unstaged' || group.id === 'untracked') && group.entries.length"
            type="button"
            class="group-quick-btn"
            title="`全部暂存${group.label}`"
            :aria-label="`全部暂存${group.label}`"
            :disabled="disabled"
            @click.stop="toggleGroupCheckbox(group)"
          >
            <PhPlus :size="13" aria-hidden="true" />
          </button>
        </div>

        <div v-if="!collapsedGroups[group.id]" class="change-group-rows" role="tree">
          <p v-if="!group.entries.length" class="group-empty-hint">
            {{
              speedSearchQuery
                ? '没有匹配的文件'
                : group.id === 'staged'
                  ? '暂无已暂存文件，勾选下方文件即可暂存'
                  : '暂无文件'
            }}
          </p>
          <template v-for="row in rowsByGroup[group.id]" :key="row.rowKey">
            <div
              v-if="row.kind === 'folder'"
              class="change-row folder-row"
              :style="{ paddingLeft: `${8 + row.depth * 14}px` }"
              role="treeitem"
              :aria-expanded="!collapsedFolders[row.folderKey!]"
              @click="toggleFolder(row.folderKey!)"
            >
              <input
                v-if="group.id !== 'conflicts'"
                type="checkbox"
                class="row-checkbox"
                :checked="group.id === 'staged'"
                :disabled="disabled"
                :aria-label="group.id === 'staged' ? `取消暂存目录 ${row.dir}` : `暂存目录 ${row.dir}`"
                @change="toggleFolderCheckbox(group.id, row.folderEntries ?? [])"
                @click.stop
              />
              <PhCaretRight v-if="collapsedFolders[row.folderKey!]" :size="11" class="row-caret" aria-hidden="true" />
              <PhCaretDown v-else :size="11" class="row-caret" aria-hidden="true" />
              <PhFolder :size="14" class="row-folder-icon" aria-hidden="true" />
              <span class="row-name" :title="row.dir">{{ row.name }}</span>
              <span class="row-folder-count">{{ row.folderEntries?.length ?? 0 }}</span>
            </div>

            <div
              v-else-if="row.entry"
              class="change-row file-row"
              :class="{ selected: selectedKey === row.entry.key }"
              :style="{ paddingLeft: `${8 + row.depth * 14}px` }"
              role="treeitem"
              :aria-selected="selectedKey === row.entry.key"
            >
              <input
                type="checkbox"
                class="row-checkbox"
                :checked="row.entry.staged"
                :disabled="disabled"
                :aria-label="row.entry.staged ? `取消暂存 ${row.entry.path}` : `暂存 ${row.entry.path}`"
                @change="toggleEntryCheckbox(row.entry, $event)"
                @click.stop
              />
              <button
                type="button"
                class="row-select-btn"
                :title="row.entry.originalPath ? `${row.entry.originalPath} → ${row.entry.path}` : row.entry.path"
                @click="emit('select', row.entry)"
                @dblclick="emit('select', row.entry)"
                @contextmenu="emit('entryMenu', { event: $event, entry: row.entry })"
                @keydown="emit('entryMenu', { event: $event, entry: row.entry })"
              >
                <PhFile :size="14" class="row-file-icon" aria-hidden="true" />
                <span class="row-name" :class="`status-${row.entry.statusTone}`">{{ row.name }}</span>
                <span v-if="!groupByDirectory && row.dir" class="row-dir">{{ row.dir }}</span>
                <span v-if="row.entry.additions || row.entry.deletions" class="row-diff-mini">
                  <em v-if="row.entry.additions" class="mini-add">+{{ row.entry.additions }}</em>
                  <em v-if="row.entry.deletions" class="mini-del">-{{ row.entry.deletions }}</em>
                </span>
                <span class="row-status" :class="`status-${row.entry.statusTone}`">{{ row.entry.statusCode }}</span>
              </button>
            </div>
          </template>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.git-changes-tree {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background: var(--bg-toolwindow);
  outline: none;
}
.changes-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  min-height: 30px;
  padding: 2px 6px 2px 8px;
  border-bottom: 1px solid var(--border-subtle);
  flex-shrink: 0;
}
.changes-title {
  font-size: var(--text-small);
  font-weight: 500;
  color: var(--skin-text);
  white-space: nowrap;
}
.changes-title em {
  font-style: normal;
  margin-left: 3px;
  color: var(--skin-text-muted);
  font-weight: 400;
}
.changes-actions {
  display: flex;
  align-items: center;
  gap: 1px;
  flex-wrap: wrap;
}
.changes-icon-btn,
.group-quick-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  min-height: 22px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--skin-text-muted);
  cursor: pointer;
}
.changes-icon-btn:hover:not(:disabled),
.group-quick-btn:hover:not(:disabled) {
  background: var(--desktop-hover);
  color: var(--skin-accent);
}
.changes-icon-btn.active {
  background: var(--skin-accent-soft);
  color: var(--skin-accent);
}
.changes-icon-btn:disabled,
.group-quick-btn:disabled {
  opacity: 0.4;
  cursor: default;
}
.speed-search-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-island);
  color: var(--skin-text-muted);
  flex-shrink: 0;
}
.speed-search-bar input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--skin-text);
  font: inherit;
  font-size: var(--text-small);
  outline: none;
}
.changes-empty {
  flex: 1;
  display: grid;
  place-items: center;
  padding: 16px;
  text-align: center;
  color: var(--skin-text-muted);
  font-size: var(--text-small);
}
.changes-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 4px 0;
}
.change-group + .change-group {
  margin-top: 4px;
}
.change-group-header {
  display: flex;
  align-items: center;
  padding: 0 6px 0 4px;
  min-height: var(--density-row-height);
}
.group-toggle-btn {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: 1;
  min-width: 0;
  min-height: var(--density-row-height);
  padding: 2px 4px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--skin-text-body);
  font: inherit;
  font-size: var(--text-small);
  font-weight: 500;
  text-align: left;
  cursor: pointer;
}
.group-toggle-btn:hover {
  background: var(--desktop-hover);
}
.group-label.is-conflicts {
  color: var(--skin-danger);
}
.group-label.is-staged {
  color: var(--skin-success);
}
.group-count {
  font-size: var(--text-caption);
  font-weight: 400;
  color: var(--skin-text-muted);
}
.group-empty-hint {
  margin: 2px 10px 6px 24px;
  font-size: var(--text-caption);
  color: var(--skin-text-faint);
}
.change-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-height: var(--density-row-height);
  padding-right: 8px;
  border-radius: 4px;
  margin: 0 4px;
}
.change-row:hover {
  background: var(--desktop-hover);
}
.change-row.selected {
  background: var(--bg-selection-active);
}
.folder-row {
  cursor: pointer;
  color: var(--skin-text-body);
  font-size: var(--text-small);
}
.row-caret {
  flex-shrink: 0;
  color: var(--skin-text-muted);
}
.row-folder-icon {
  flex-shrink: 0;
  color: var(--skin-text-secondary);
}
.row-folder-count {
  font-size: var(--text-micro);
  color: var(--skin-text-faint);
  margin-left: auto;
}
.row-checkbox {
  width: 14px;
  height: 14px;
  min-height: 0;
  margin: 0;
  padding: 0;
  flex-shrink: 0;
  accent-color: var(--skin-accent);
  cursor: pointer;
}
.row-select-btn {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: 1;
  min-width: 0;
  min-height: var(--density-row-height);
  padding: 0 2px;
  border: 0;
  background: transparent;
  color: var(--skin-text);
  font: inherit;
  font-size: var(--text-small);
  text-align: left;
  cursor: pointer;
}
.row-file-icon {
  flex-shrink: 0;
  color: var(--skin-text-muted);
}
.row-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.row-dir {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-caption);
  color: var(--skin-text-faint);
}
.row-diff-mini {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  font-family: 'SFMono-Regular', Consolas, monospace;
  font-size: var(--text-micro);
}
.row-diff-mini em {
  font-style: normal;
}
.mini-add {
  color: var(--skin-success);
}
.mini-del {
  color: var(--skin-danger);
}
.row-status {
  flex-shrink: 0;
  width: 14px;
  text-align: center;
  font-family: 'SFMono-Regular', Consolas, monospace;
  font-size: var(--text-caption);
  font-weight: 600;
}
.row-diff-mini + .row-status {
  margin-left: 2px;
}
.row-name + .row-status,
.row-dir + .row-status {
  margin-left: auto;
}
/* VCS 语义状态色：修改=蓝、新增=绿、删除=灰/删除线、未跟踪=棕红、冲突=高亮红 */
.status-modified,
.status-renamed {
  color: var(--skin-accent);
}
.status-added {
  color: var(--skin-success);
}
.status-deleted {
  color: var(--skin-text-muted);
  text-decoration: line-through;
}
.status-untracked {
  color: color-mix(in srgb, var(--skin-danger) 55%, var(--skin-warning));
}
.status-conflict {
  color: var(--skin-danger);
  font-weight: 600;
}
.spin {
  animation: spin 1s linear infinite;
}
@keyframes spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
</style>
