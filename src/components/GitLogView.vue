<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import dayjs from 'dayjs'
import {
  PhColumns,
  PhCopy,
  PhFile,
  PhGitBranch,
  PhGitCommit,
  PhMagnifyingGlass,
  PhRows,
  PhSidebarSimple,
  PhTag,
  PhUser,
  PhX,
} from '@phosphor-icons/vue'
import AppSelect from './AppSelect.vue'
import GitDiffContent from './GitDiffContent.vue'
import { buildCommitGraph, formatCommitRelativeTime } from '../lib/gitCommitGraph'
import { parseCommitFilesFromDiff, parseCommitRefs } from '../lib/gitChangesTree'
import { parseGitDiff } from '../lib/gitDiff'
import type { GitCommitDetail } from '../lib/gitApi'
import type {
  GitBranch,
  GitCommitFile,
  GitDiffResult,
  GitHistoryCommit,
  GitHistoryResult,
} from '../lib/useGitWorkbench'

const props = defineProps<{
  repositoryId: string
  branches: GitBranch[]
  tags: string[]
  history: GitHistoryResult | null
  historyLoading: boolean
  diff: GitDiffResult | null
  diffLoading: boolean
  commitDetail: GitCommitDetail | null
  commitFiles: GitCommitFile[]
  selectedCommit: GitHistoryCommit | null
  selectedCommitFilePath: string
  query: string
  authorQuery: string
  dateRange: string
  appliedQuery: string
  reference: string
  diffViewMode: 'unified' | 'side-by-side'
  lock: boolean
  selectedCount: number
  visibleSelectedCount: number
  allVisibleSelected: boolean
  hasSelection: (hash: string) => boolean
}>()

const emit = defineEmits<{
  'update:query': [value: string]
  'update:authorQuery': [value: string]
  'update:dateRange': [value: string]
  'update:reference': [value: string]
  'update:diffViewMode': [mode: 'unified' | 'side-by-side']
  search: [more?: boolean]
  resetFilters: []
  toggleAllVisible: [event: Event]
  clearSelection: []
  toggleCommit: [payload: { entry: GitHistoryCommit; checked: boolean; event?: Event }]
  clickCommit: [payload: { event: MouseEvent; entry: GitHistoryCommit }]
  commitMenu: [payload: { event: MouseEvent | KeyboardEvent; entry: GitHistoryCommit }]
  branchMenu: [payload: { event: MouseEvent | KeyboardEvent; branch: GitBranch }]
  selectCommitFile: [path: string]
  selectCommitByHash: [hash: string]
  copyHash: [hash: string]
}>()

const splitRoot = ref<HTMLElement>()
const compactBack = ref<HTMLButtonElement>()
const compactDiff = ref(false)
const showBranchTree = ref(true)
const splitRatio = ref(38)
const resizing = ref(false)
let resizePointer: number | null = null

const localBranches = computed(() => props.branches.filter((b) => !b.remote))
const remoteBranches = computed(() => props.branches.filter((b) => b.remote))

const historyOptions = computed(() => [
  { value: '', label: '当前分支' },
  { value: '__all__', label: '所有分支' },
  ...props.branches.map((branch) => ({ value: branch.name, label: branch.name })),
  ...props.tags.map((tag) => ({ value: tag, label: `Tag: ${tag}` })),
])

const dateOptions = [
  { value: '', label: '全部时间' },
  { value: 'today', label: '今天' },
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
]

const graphRows = computed(() => buildCommitGraph(props.history?.commits ?? []))

const displayedCommitFiles = computed(() => {
  if (props.commitFiles.length) return props.commitFiles
  return parseCommitFilesFromDiff(props.diff?.text ?? '')
})

const parsedDiff = computed(() => parseGitDiff(props.diff?.text ?? ''))

const diffTitle = computed(() =>
  props.selectedCommit
    ? `${props.selectedCommit.hash.slice(0, 8)} · ${props.selectedCommit.message.split('\n')[0]}`
    : '差异预览',
)

const LANE_WIDTH = 14
const ROW_HEIGHT = 44

function laneX(lane: number) {
  return 10 + lane * LANE_WIDTH
}

function laneColorVar(colorIndex: number) {
  const vars = [
    'var(--skin-accent)',
    'var(--skin-success)',
    'var(--skin-warning)',
    'var(--skin-accent-strong)',
    'var(--skin-danger)',
    'var(--skin-text-secondary)',
  ]
  return vars[colorIndex % vars.length]!
}

function edgePath(fromLane: number, toLane: number, y1: number, y2: number) {
  const x1 = laneX(fromLane)
  const x2 = laneX(toLane)
  if (x1 === x2) return `M ${x1} ${y1} L ${x2} ${y2}`
  const midY = (y1 + y2) / 2
  return `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`
}

function commitFileStatusTone(status: string) {
  if (status === 'A') return 'added'
  if (status === 'D') return 'deleted'
  if (status === 'R' || status === 'C') return 'renamed'
  return 'modified'
}

function resizeStart(event: PointerEvent) {
  if (event.button !== 0) return
  resizing.value = true
  resizePointer = event.pointerId
  ;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
  event.preventDefault()
}
function resizeMove(event: PointerEvent) {
  if (!resizing.value || event.pointerId !== resizePointer || !splitRoot.value) return
  const bounds = splitRoot.value.getBoundingClientRect()
  if (bounds.width > 0)
    splitRatio.value = Math.min(60, Math.max(24, ((event.clientX - bounds.left) / bounds.width) * 100))
}
function resizeEnd() {
  resizing.value = false
  resizePointer = null
}
function resizeKey(event: KeyboardEvent) {
  const step = event.shiftKey ? 10 : 2
  if (event.key === 'Home') splitRatio.value = 24
  else if (event.key === 'End') splitRatio.value = 60
  else if (event.key === 'ArrowLeft') splitRatio.value = Math.max(24, splitRatio.value - step)
  else if (event.key === 'ArrowRight') splitRatio.value = Math.min(60, splitRatio.value + step)
  else return
  event.preventDefault()
}

async function openCompactDiff() {
  compactDiff.value = true
  await nextTick()
  if (splitRoot.value && splitRoot.value.clientWidth > 0 && splitRoot.value.clientWidth <= 560) {
    compactBack.value?.focus({ preventScroll: true })
  }
}

async function returnToHistory() {
  compactDiff.value = false
  await nextTick()
  splitRoot.value?.querySelector<HTMLButtonElement>('.history-entry.selected')?.focus({ preventScroll: true })
}

function resetCompact() {
  compactDiff.value = false
}

function handleEscape() {
  if (props.query || props.authorQuery || props.dateRange || props.appliedQuery || props.reference) {
    emit('resetFilters')
  }
}

defineExpose({ openCompactDiff, resetCompact, splitRoot })
</script>

<template>
  <div class="history-view">
    <form class="history-filters" @submit.prevent="emit('search', false)">
      <button
        type="button"
        class="branch-tree-toggle"
        :class="{ active: showBranchTree }"
        :aria-pressed="showBranchTree"
        title="切换左侧分支过滤树"
        aria-label="切换分支过滤树"
        @click="showBranchTree = !showBranchTree"
      >
        <PhSidebarSimple :size="15" aria-hidden="true" />
      </button>
      <div class="search-input">
        <PhMagnifyingGlass :size="15" aria-hidden="true" />
        <input
          :value="query"
          aria-label="搜索提交说明"
          placeholder="搜索提交说明"
          :disabled="lock"
          @input="emit('update:query', ($event.target as HTMLInputElement).value)"
          @keydown.esc.stop="handleEscape"
        />
        <button
          v-if="query || authorQuery || dateRange || reference"
          type="button"
          class="clear-search"
          aria-label="清除提交筛选"
          title="清除提交筛选"
          :disabled="lock || historyLoading"
          @click="emit('resetFilters')"
        >
          <PhX :size="14" aria-hidden="true" />
        </button>
      </div>
      <div class="author-input">
        <PhUser :size="14" aria-hidden="true" />
        <input
          :value="authorQuery"
          aria-label="按作者筛选"
          placeholder="作者"
          :disabled="lock"
          @input="emit('update:authorQuery', ($event.target as HTMLInputElement).value)"
          @keydown.esc.stop="handleEscape"
        />
      </div>
      <AppSelect
        :model-value="dateRange"
        class="date-select"
        :options="dateOptions"
        :disabled="lock || historyLoading"
        aria-label="提交日期筛选"
        @update:model-value="emit('update:dateRange', $event)"
      />
      <AppSelect
        :model-value="reference"
        class="branch-select"
        :options="historyOptions"
        :disabled="lock || historyLoading"
        aria-label="历史分支"
        @update:model-value="emit('update:reference', $event)"
      />
      <button type="submit" :disabled="lock || historyLoading">搜索</button>
    </form>

    <div class="history-selection-tools">
      <label
        ><input
          type="checkbox"
          :checked="allVisibleSelected"
          :indeterminate.prop="visibleSelectedCount > 0 && !allVisibleSelected"
          :disabled="lock || historyLoading || !history?.commits.length"
          aria-label="全选当前列表提交"
          @change="emit('toggleAllVisible', $event)"
        />全选当前列表</label
      >
      <span>本仓库已选 {{ selectedCount }} 条</span>
      <button type="button" :disabled="lock || !selectedCount" @click="emit('clearSelection')">清除本仓库选择</button>
      <small>勾选多条 · ⌘ / Ctrl 单击切换 · Shift 单击连选</small>
    </div>

    <div class="log-three-pane" :class="{ 'no-branches': !showBranchTree }">
      <aside v-if="showBranchTree" class="log-branches-pane" aria-label="分支与标签过滤">
        <div class="branch-tree-scroll">
          <div class="tree-group-title">引用范围</div>
          <button
            type="button"
            class="branch-filter-item"
            :class="{ active: reference === '' }"
            @click="emit('update:reference', '')"
          >
            <PhGitBranch :size="13" aria-hidden="true" />
            <span>HEAD（当前分支）</span>
          </button>
          <button
            type="button"
            class="branch-filter-item"
            :class="{ active: reference === '__all__' }"
            @click="emit('update:reference', '__all__')"
          >
            <PhGitBranch :size="13" aria-hidden="true" />
            <span>All（所有分支）</span>
          </button>

          <div v-if="localBranches.length" class="tree-group-title">Local</div>
          <button
            v-for="b in localBranches"
            :key="`log-local:${b.name}`"
            type="button"
            class="branch-filter-item"
            :class="{ active: reference === b.name }"
            :title="b.name"
            @click="emit('update:reference', b.name)"
            @contextmenu="emit('branchMenu', { event: $event, branch: b })"
            @keydown="emit('branchMenu', { event: $event, branch: b })"
          >
            <PhGitBranch :size="13" aria-hidden="true" />
            <span>{{ b.name }}</span>
            <em v-if="b.current" class="current-dot" title="当前分支" />
          </button>

          <div v-if="remoteBranches.length" class="tree-group-title">Remote</div>
          <button
            v-for="b in remoteBranches"
            :key="`log-remote:${b.name}`"
            type="button"
            class="branch-filter-item"
            :class="{ active: reference === b.name }"
            :title="b.name"
            @click="emit('update:reference', b.name)"
            @contextmenu="emit('branchMenu', { event: $event, branch: b })"
            @keydown="emit('branchMenu', { event: $event, branch: b })"
          >
            <PhGitBranch :size="13" aria-hidden="true" />
            <span>{{ b.name }}</span>
          </button>

          <div v-if="tags.length" class="tree-group-title">Tags</div>
          <button
            v-for="tag in tags"
            :key="`log-tag:${tag}`"
            type="button"
            class="branch-filter-item"
            :class="{ active: reference === tag }"
            :title="tag"
            @click="emit('update:reference', tag)"
          >
            <PhTag :size="13" aria-hidden="true" />
            <span>{{ tag }}</span>
          </button>
        </div>
      </aside>

      <div
        ref="splitRoot"
        class="workbench-split history-split"
        :class="{ 'show-diff': compactDiff, resizing }"
        :style="{ '--git-sidebar-width': `${splitRatio}%` }"
      >
        <div class="history-list">
          <p v-if="historyLoading && !history" class="workbench-empty" role="status">正在读取提交历史…</p>
          <div v-else-if="!history?.commits.length" class="workbench-empty history-empty">
            <PhGitCommit :size="28" aria-hidden="true" /><strong>{{
              appliedQuery || authorQuery || dateRange || reference ? '未找到相关提交' : '暂无提交记录'
            }}</strong>
            <p>
              {{
                appliedQuery || authorQuery || dateRange || reference
                  ? '可调整搜索说明、作者、日期或分支范围后重试。'
                  : '当前分支暂无提交记录。'
              }}
            </p>
            <button
              v-if="appliedQuery || authorQuery || dateRange || reference"
              type="button"
              :disabled="lock || historyLoading"
              @click="emit('resetFilters')"
            >
              清除筛选
            </button>
          </div>
          <div
            v-for="(entry, rowIdx) in history?.commits"
            :key="entry.hash"
            class="history-row"
            :class="{ checked: hasSelection(entry.hash) }"
          >
            <input
              type="checkbox"
              :checked="hasSelection(entry.hash)"
              :disabled="lock"
              :aria-label="`选择提交 ${entry.hash.slice(0, 8)}`"
              @change="
                emit('toggleCommit', { entry, checked: ($event.target as HTMLInputElement).checked, event: $event })
              "
            />
            <button
              type="button"
              class="history-entry"
              :class="{ selected: selectedCommit?.hash === entry.hash }"
              :disabled="lock"
              :aria-pressed="selectedCommit?.hash === entry.hash"
              @click="emit('clickCommit', { event: $event, entry })"
              @contextmenu="emit('commitMenu', { event: $event, entry })"
              @keydown="emit('commitMenu', { event: $event, entry })"
            >
              <svg
                v-if="graphRows[rowIdx]"
                class="commit-graph-svg"
                :width="Math.max(20, graphRows[rowIdx]!.laneCount * LANE_WIDTH + 6)"
                :height="ROW_HEIGHT"
                :viewBox="`0 0 ${Math.max(20, graphRows[rowIdx]!.laneCount * LANE_WIDTH + 6)} ${ROW_HEIGHT}`"
                aria-hidden="true"
              >
                <path
                  v-for="(edge, eIdx) in graphRows[rowIdx]!.incomingEdges"
                  :key="`in-${eIdx}`"
                  :d="edgePath(edge.fromLane, edge.toLane, 0, ROW_HEIGHT / 2)"
                  fill="none"
                  :stroke="laneColorVar(edge.colorIndex)"
                  stroke-width="1.6"
                />
                <path
                  v-for="(edge, eIdx) in graphRows[rowIdx]!.outgoingEdges"
                  :key="`out-${eIdx}`"
                  :d="edgePath(edge.fromLane, edge.toLane, ROW_HEIGHT / 2, ROW_HEIGHT)"
                  fill="none"
                  :stroke="laneColorVar(edge.colorIndex)"
                  stroke-width="1.6"
                />
                <circle
                  :cx="laneX(graphRows[rowIdx]!.lane)"
                  :cy="ROW_HEIGHT / 2"
                  :r="graphRows[rowIdx]!.isMerge ? 4 : 3.5"
                  :fill="graphRows[rowIdx]!.isMerge ? 'var(--bg-island)' : laneColorVar(graphRows[rowIdx]!.colorIndex)"
                  :stroke="laneColorVar(graphRows[rowIdx]!.colorIndex)"
                  stroke-width="1.8"
                />
              </svg>

              <div class="history-entry-body">
                <div class="history-top-line">
                  <span v-if="entry.refs" class="history-refs">
                    <span
                      v-for="(refItem, idx) in parseCommitRefs(entry.refs, branches)"
                      :key="`${refItem.kind}:${refItem.label}:${idx}`"
                      class="ref-pill"
                      :class="`ref-${refItem.kind}`"
                      >{{ refItem.label }}</span
                    >
                  </span>
                  <span class="history-subject">{{ entry.message.split('\n')[0] || '未填写提交说明' }}</span>
                </div>
                <div class="history-meta">
                  <code>{{ entry.hash.slice(0, 8) }}</code>
                  <span class="meta-author">{{ entry.author }}</span>
                  <span class="meta-time" :title="dayjs(entry.committedAt).format('YYYY-MM-DD HH:mm:ss')">{{
                    formatCommitRelativeTime(entry.timestamp ?? entry.committedAt)
                  }}</span>
                </div>
              </div>
            </button>
          </div>
          <button
            v-if="history?.hasMore"
            type="button"
            class="load-more"
            :disabled="lock || historyLoading"
            @click="emit('search', true)"
          >
            {{ historyLoading ? '正在加载…' : '加载更多提交' }}
          </button>
        </div>

        <div
          class="git-splitter"
          role="separator"
          aria-label="调整提交列表与差异宽度"
          aria-orientation="vertical"
          tabindex="0"
          :aria-valuenow="Math.round(splitRatio)"
          :aria-valuemin="24"
          :aria-valuemax="60"
          @pointerdown="resizeStart"
          @pointermove="resizeMove"
          @pointerup="resizeEnd"
          @pointercancel="resizeEnd"
          @lostpointercapture="resizeEnd"
          @keydown="resizeKey"
        />

        <section class="diff-pane" aria-label="提交差异">
          <template v-if="selectedCommit">
            <div class="diff-heading">
              <button
                ref="compactBack"
                type="button"
                class="compact-back"
                aria-label="返回提交列表"
                @click="returnToHistory"
              >
                ← 历史
              </button>
              <h4 :title="diffTitle">{{ diffTitle }}</h4>
              <span
                v-if="diff && !diffLoading"
                class="diff-stats"
                :aria-label="`新增 ${parsedDiff.additions} 行，删除 ${parsedDiff.deletions} 行`"
                ><span>+{{ parsedDiff.additions }}</span
                ><span>−{{ parsedDiff.deletions }}</span></span
              >
              <div class="diff-mode-toggle" role="group" aria-label="差异对比模式">
                <button
                  type="button"
                  class="mode-btn"
                  :class="{ active: diffViewMode === 'unified' }"
                  title="统一对比视图 (Unified)"
                  aria-label="统一对比视图"
                  @click="emit('update:diffViewMode', 'unified')"
                >
                  <PhRows :size="13" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  class="mode-btn"
                  :class="{ active: diffViewMode === 'side-by-side' }"
                  title="并排对比视图 (Side-by-Side)"
                  aria-label="并排对比视图"
                  @click="emit('update:diffViewMode', 'side-by-side')"
                >
                  <PhColumns :size="13" aria-hidden="true" />
                </button>
              </div>
            </div>

            <div class="commit-details">
              <div class="commit-meta-row">
                <span class="commit-author">{{ selectedCommit.author }} &lt;{{ selectedCommit.email }}&gt;</span>
                <span class="commit-date">{{ dayjs(selectedCommit.committedAt).format('YYYY-MM-DD HH:mm:ss') }}</span>
                <button type="button" class="copy-hash-btn" @click="emit('copyHash', selectedCommit.hash)">
                  <PhCopy :size="12" aria-hidden="true" />
                  <span>复制哈希 {{ selectedCommit.hash.slice(0, 8) }}</span>
                </button>
              </div>
              <div class="commit-full-hash">
                <span>Commit:</span>
                <code>{{ selectedCommit.hash }}</code>
                <template v-if="selectedCommit.parents.length">
                  <span class="parents-label">Parents:</span>
                  <button
                    v-for="parentHash in selectedCommit.parents"
                    :key="parentHash"
                    type="button"
                    class="parent-link-btn"
                    @click="emit('selectCommitByHash', parentHash)"
                  >
                    {{ parentHash.slice(0, 8) }}
                  </button>
                </template>
              </div>
              <details class="commit-full-message" open>
                <summary>完整提交说明</summary>
                <pre>{{ selectedCommit.message }}</pre>
              </details>
            </div>

            <div v-if="displayedCommitFiles.length" class="commit-changed-tree" aria-label="本次提交变更文件">
              <div class="commit-files-header">
                <span>变更文件 ({{ displayedCommitFiles.length }})</span>
                <button
                  type="button"
                  class="commit-file-chip"
                  :class="{ active: selectedCommitFilePath === '' }"
                  :disabled="diffLoading"
                  @click="emit('selectCommitFile', '')"
                >
                  全部文件
                </button>
              </div>
              <div class="commit-files-list">
                <button
                  v-for="file in displayedCommitFiles"
                  :key="file.path"
                  type="button"
                  class="commit-file-row commit-file-chip"
                  :class="{ active: selectedCommitFilePath === file.path }"
                  :title="file.originalPath ? `${file.originalPath} → ${file.path}` : file.path"
                  :disabled="diffLoading"
                  @click="emit('selectCommitFile', file.path)"
                >
                  <PhFile :size="13" class="file-row-icon" aria-hidden="true" />
                  <span class="file-row-name" :class="`status-${commitFileStatusTone(file.status)}`">{{
                    file.path.split('/').at(-1)
                  }}</span>
                  <span v-if="file.path.includes('/')" class="file-row-dir">{{
                    file.path.slice(0, file.path.lastIndexOf('/'))
                  }}</span>
                  <span v-if="file.additions || file.deletions" class="file-row-stats">
                    <em v-if="file.additions" class="stat-add">+{{ file.additions }}</em>
                    <em v-if="file.deletions" class="stat-del">-{{ file.deletions }}</em>
                  </span>
                  <span class="chip-status" :class="`status-${commitFileStatusTone(file.status)}`">{{
                    file.status
                  }}</span>
                </button>
              </div>
            </div>
          </template>

          <p v-if="diffLoading" class="workbench-empty" role="status">正在读取提交差异…</p>
          <template v-else-if="diff">
            <p v-if="diff.truncated" class="workbench-hint">差异过大，仅显示部分内容。</p>
            <GitDiffContent
              v-if="diff.text || diff.payload"
              :lines="parsedDiff.lines"
              :raw-text="diff.text"
              :payload="diff.payload"
              :view-mode="diffViewMode"
            />
            <p v-else class="workbench-empty">此提交没有可显示的文本差异。</p>
          </template>
          <div v-else-if="!selectedCommit" class="workbench-empty diff-placeholder">
            <PhGitCommit :size="34" weight="light" aria-hidden="true" /><strong>浏览每一次更改</strong
            ><span>选择提交查看完整说明、分支拓扑和文件差异。</span>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.history-view {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.history-filters {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 5px 8px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-toolwindow);
}
.branch-tree-toggle {
  width: var(--density-icon-btn-size);
  height: var(--density-icon-btn-size);
  min-height: var(--density-icon-btn-size);
  padding: 0;
  border: 1px solid var(--border-subtle);
  border-radius: var(--desktop-control-radius);
  background: var(--bg-island);
  color: var(--skin-text-secondary);
}
.branch-tree-toggle.active {
  background: var(--bg-selection-active);
  border-color: var(--skin-accent-border);
  color: var(--skin-accent-strong);
}
.search-input,
.author-input {
  display: flex;
  align-items: center;
  border: 1px solid var(--border-subtle);
  border-radius: var(--desktop-control-radius);
  padding-left: 8px;
  background: var(--bg-island);
  color: var(--skin-text-muted);
  height: var(--density-control-height);
}
.search-input {
  flex: 1.4;
  min-width: 140px;
}
.author-input {
  flex: 0.7;
  min-width: 90px;
  max-width: 150px;
}
.search-input input,
.author-input input {
  flex: 1;
  min-width: 0;
  border: 0;
  padding: 2px 6px;
  background: transparent;
  color: var(--skin-text);
  font: inherit;
  outline: none;
}
.clear-search {
  flex-shrink: 0;
  width: 24px;
  height: 24px;
  min-height: 24px;
  padding: 0;
  border: 0;
  background: transparent;
}
.date-select {
  width: 112px;
}
.branch-select {
  width: 148px;
}
.history-selection-tools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 4px 10px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-toolwindow);
  font-size: var(--text-small);
  color: var(--skin-text-muted);
}
.history-selection-tools label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.history-selection-tools input {
  width: 14px;
  height: 14px;
  accent-color: var(--skin-accent);
  cursor: pointer;
}
.history-selection-tools button {
  margin-left: auto;
  padding: 2px 6px;
  border: 0;
  background: transparent;
  font-size: var(--text-small);
  color: var(--skin-text-secondary);
}
.history-selection-tools small {
  margin-left: auto;
  font-size: var(--text-caption);
}
.log-three-pane {
  display: grid;
  grid-template-columns: 184px minmax(0, 1fr);
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.log-three-pane.no-branches {
  grid-template-columns: minmax(0, 1fr);
}
.log-branches-pane {
  min-width: 0;
  min-height: 0;
  border-right: 1px solid var(--border-subtle);
  background: var(--bg-toolwindow);
  overflow-y: auto;
}
.branch-tree-scroll {
  padding: 4px;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.tree-group-title {
  padding: 6px 8px 2px;
  font-size: var(--text-micro);
  font-weight: 600;
  color: var(--skin-text-faint);
  text-transform: uppercase;
  letter-spacing: 0.03em;
}
.branch-filter-item {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: var(--density-row-height);
  padding: 2px 8px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--skin-text-body);
  font: inherit;
  font-size: var(--text-small);
  text-align: left;
  cursor: pointer;
}
.branch-filter-item:hover {
  background: var(--desktop-hover);
}
.branch-filter-item.active {
  background: var(--bg-selection-active);
  color: var(--skin-accent-strong);
  font-weight: 500;
}
.branch-filter-item > svg {
  flex-shrink: 0;
  color: var(--skin-text-muted);
}
.branch-filter-item > span {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.current-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--skin-success);
  flex-shrink: 0;
}
.history-split {
  display: grid;
  grid-template-columns: minmax(250px, var(--git-sidebar-width, 38%)) 6px minmax(0, 1fr);
  grid-template-areas: 'history gutter diff';
  min-height: 0;
  overflow: hidden;
}
.history-list {
  grid-area: history;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  background: var(--bg-island);
}
.git-splitter {
  grid-area: gutter;
  cursor: col-resize;
  touch-action: none;
  background: var(--bg-toolwindow);
  border-inline: 1px solid var(--border-subtle);
  position: relative;
}
.git-splitter::after {
  content: '';
  position: absolute;
  width: 2px;
  height: 28px;
  top: calc(50% - 14px);
  left: 1px;
  background: var(--skin-outline);
  border-radius: 2px;
}
.git-splitter:hover,
.git-splitter:focus-visible,
.resizing > .git-splitter {
  background: var(--skin-accent-border);
  outline: 0;
}
.resizing {
  user-select: none;
  cursor: col-resize;
}
.history-row {
  display: flex;
  align-items: center;
  border-bottom: 1px solid color-mix(in srgb, var(--border-subtle) 55%, transparent);
}
.history-row.checked {
  background: var(--skin-accent-soft);
}
.history-row > input {
  margin: 0 2px 0 8px;
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  accent-color: var(--skin-accent);
  cursor: pointer;
}
.history-entry {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  gap: 6px;
  min-height: 44px;
  padding: 0 10px 0 4px;
  text-align: left;
  border: 0;
  border-radius: 0;
  background: transparent;
  white-space: normal;
  cursor: pointer;
}
.history-entry:hover:not(:disabled) {
  background: var(--desktop-hover);
}
.history-entry.selected {
  background: var(--bg-selection-active);
}
.commit-graph-svg {
  flex-shrink: 0;
  display: block;
}
.history-entry-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 5px 0;
}
.history-top-line {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.history-subject {
  font-weight: 500;
  color: var(--skin-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.history-refs {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}
.ref-pill {
  display: inline-flex;
  align-items: center;
  padding: 0 5px;
  border-radius: 4px;
  font-size: var(--text-micro);
  line-height: 1.45;
  border: 1px solid var(--border-subtle);
  background: var(--skin-subtle);
  color: var(--skin-text-body);
}
.ref-pill.ref-head {
  background: var(--skin-accent-soft);
  border-color: var(--skin-accent-border);
  color: var(--skin-accent-strong);
  font-weight: 600;
}
.ref-pill.ref-local {
  background: var(--skin-success-soft);
  color: var(--skin-success);
}
.ref-pill.ref-remote {
  background: var(--skin-subtle);
  color: var(--skin-text-secondary);
}
.ref-pill.ref-tag {
  background: var(--skin-warning-soft);
  border-color: var(--skin-warning-border);
  color: var(--skin-warning);
}
.history-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--skin-text-muted);
  font-size: var(--text-caption);
}
.history-meta code {
  font-family: 'SFMono-Regular', Consolas, monospace;
}
.meta-author {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.meta-time {
  margin-left: auto;
  flex-shrink: 0;
  color: var(--skin-text-faint);
}
.load-more {
  display: flex;
  margin: 10px auto;
}
.diff-pane {
  grid-area: diff;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
  background: var(--bg-island);
}
.diff-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  padding: 4px 10px;
  position: sticky;
  top: 0;
  z-index: 3;
  flex-shrink: 0;
  background: var(--bg-toolwindow);
  border-bottom: 1px solid var(--border-subtle);
}
.diff-heading h4 {
  font-size: var(--text-small);
  font-weight: 500;
  margin: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
  min-width: 0;
}
.diff-stats {
  display: flex;
  gap: 8px;
  font-family: 'SFMono-Regular', Consolas, monospace;
  font-size: var(--text-small);
}
.diff-stats > span:first-child {
  color: var(--skin-success);
}
.diff-stats > span:last-child {
  color: var(--skin-danger);
}
.diff-mode-toggle {
  display: inline-flex;
  border: 1px solid var(--border-subtle);
  border-radius: 4px;
  overflow: hidden;
  background: var(--bg-island);
}
.mode-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 22px;
  min-height: 22px;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--skin-text-muted);
}
.mode-btn.active {
  background: var(--bg-selection-active);
  color: var(--skin-accent-strong);
}
.commit-details {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border-subtle);
  color: var(--skin-text-muted);
  font-size: var(--text-small);
  background: var(--bg-toolwindow);
}
.commit-meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}
.copy-hash-btn {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 22px;
  padding: 2px 7px;
  border: 1px solid var(--border-subtle);
  border-radius: 4px;
  background: var(--bg-island);
  font-size: var(--text-caption);
}
.commit-full-hash {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: var(--text-caption);
}
.commit-full-hash code {
  font-family: 'SFMono-Regular', Consolas, monospace;
  color: var(--skin-text-body);
}
.parents-label {
  margin-left: 6px;
}
.parent-link-btn {
  min-height: 18px;
  padding: 0 5px;
  border: 1px solid var(--border-subtle);
  border-radius: 4px;
  background: var(--bg-island);
  font-family: 'SFMono-Regular', Consolas, monospace;
  font-size: var(--text-micro);
  color: var(--skin-accent);
}
.commit-full-message summary {
  cursor: pointer;
  color: var(--skin-text-body);
  font-size: var(--text-caption);
}
.commit-details pre {
  margin: 4px 0 0;
  font: inherit;
  color: var(--skin-text);
  white-space: pre-wrap;
}
.commit-changed-tree {
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-toolwindow);
  max-height: 168px;
  display: flex;
  flex-direction: column;
}
.commit-files-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 10px;
  font-size: var(--text-caption);
  color: var(--skin-text-muted);
  border-bottom: 1px solid var(--border-subtle);
}
.commit-files-list {
  overflow-y: auto;
  padding: 3px 6px;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.commit-file-row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: var(--density-row-height);
  padding: 2px 6px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  font: inherit;
  font-size: var(--text-small);
  text-align: left;
}
.commit-file-row:hover:not(:disabled) {
  background: var(--desktop-hover);
}
.commit-file-row.active,
.commit-file-chip.active {
  background: var(--bg-selection-active);
  color: var(--skin-accent-strong);
  font-weight: 500;
}
.file-row-icon {
  flex-shrink: 0;
  color: var(--skin-text-muted);
}
.file-row-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.file-row-dir {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-caption);
  color: var(--skin-text-faint);
}
.file-row-stats {
  margin-left: auto;
  display: inline-flex;
  gap: 4px;
  font-family: 'SFMono-Regular', Consolas, monospace;
  font-size: var(--text-micro);
}
.file-row-stats em {
  font-style: normal;
}
.stat-add {
  color: var(--skin-success);
}
.stat-del {
  color: var(--skin-danger);
}
.chip-status {
  flex-shrink: 0;
  width: 14px;
  text-align: center;
  font-family: 'SFMono-Regular', Consolas, monospace;
  font-size: var(--text-caption);
  font-weight: 600;
}
.file-row-name + .chip-status,
.file-row-dir + .chip-status {
  margin-left: auto;
}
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
.compact-back {
  display: none;
}
.workbench-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 9px;
  min-height: 85px;
  margin: 0;
  padding: 20px;
  color: var(--skin-text-muted);
  line-height: 1.8;
  text-align: center;
}
.history-empty {
  flex-direction: column;
}
.diff-placeholder {
  flex: 1;
  min-height: 160px;
  flex-direction: column;
  gap: 5px;
}
@container git-main (max-width: 780px) {
  .log-three-pane {
    grid-template-columns: minmax(0, 1fr);
  }
  .log-branches-pane {
    display: none;
  }
}
@container git-main (max-width: 640px) {
  .history-selection-tools small {
    display: none;
  }
  .history-split {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas: 'history';
  }
  .history-split > .diff-pane {
    display: none;
    grid-area: history;
  }
  .history-split.show-diff > .history-list {
    display: none;
  }
  .history-split.show-diff > .diff-pane {
    display: flex;
  }
  .git-splitter {
    display: none;
  }
  .compact-back {
    display: inline-flex;
    flex-shrink: 0;
    padding: 3px 6px;
  }
}
</style>
