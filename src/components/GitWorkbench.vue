<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import dayjs from 'dayjs'
import {
  PhArrowClockwise,
  PhArrowDown,
  PhArrowUp,
  PhCaretDown,
  PhChecks,
  PhClockCounterClockwise,
  PhCloudArrowDown,
  PhColumns,
  PhFolder,
  PhGearSix,
  PhGitBranch,
  PhGitDiff,
  PhQuestion,
  PhRows,
  PhWarning,
  PhX,
} from '@phosphor-icons/vue'
import AppSelect from './AppSelect.vue'
import GitDiffContent from './GitDiffContent.vue'
import GitContextMenu from './ContextMenu.vue'
import GitCommitCollection from './GitCommitCollection.vue'
import GitBranchPopover from './GitBranchPopover.vue'
import GitChangesTree from './GitChangesTree.vue'
import GitCommitPanel from './GitCommitPanel.vue'
import GitLogView from './GitLogView.vue'
import GitActionDialog, { type GitActionDialogConfig } from './GitActionDialog.vue'
import { parseGitDiff } from '../lib/gitDiff'
import { gitApi } from '../lib/gitApi'
import { partitionGitChanges, partitionGitStatusResult, type ChangeEntry } from '../lib/gitChangesTree'
import type { ContextMenuItem } from '../lib/contextMenus'
import type { GitRepository } from '../lib/useGit'
import { useGitWorkbench, type GitBranch, type GitHistoryCommit } from '../lib/useGitWorkbench'
import { api } from '../lib/workspace'
import { cloneSelectedCommit, useGitCommitSelection, type SelectedGitCommit } from '../lib/gitCommitSelection'
import { pushMessage, watchToast, type MessageAction } from '../lib/messages'

const props = withDefaults(
  defineProps<{
    repositories: GitRepository[]
    disabled: boolean
    active?: boolean
    aiAvailable?: boolean
    appendDateLabel?: string
    appendReport?: (content: string) => Promise<boolean>
  }>(),
  { active: true, aiAvailable: true },
)
const emit = defineEmits<{ configureRepositories: [] }>()
const repositoryId = ref(props.repositories[0]?.id ?? '')
const selection = useGitCommitSelection(() => ({
  repositories: props.repositories,
}))
const { entries: selectedEntries, repositoryCount: selectedRepositoryCount, error: selectionError } = selection
const collectedEntries = ref<SelectedGitCommit[]>([])
const selectionAnchor = ref('')
const repositoryStates = ref<Record<string, { branch: string; fileCount: number }>>({})
const client = useGitWorkbench(() => ({ repositoryId: repositoryId.value }))
const {
  repository,
  status,
  history,
  diff,
  commitDetail,
  commitFiles,
  recentMessages,
  loading,
  historyLoading,
  diffLoading,
  actionLoading,
  actionProgressLabel,
  generatingCommitMessage,
  error,
} = client

type WorkbenchTab = 'commit' | 'history' | 'collection'
const tab = ref<WorkbenchTab>('history')
const resolvedTabRepo = ref('')

const uncommittedFiles = computed(() => repository.value?.files ?? [])
const changeGroups = computed(() =>
  status.value ? partitionGitStatusResult(status.value) : partitionGitChanges(uncommittedFiles.value),
)
const uncommittedCount = computed(() => uncommittedFiles.value.length)
const stagedCount = computed(() => changeGroups.value.find((g) => g.id === 'staged')?.entries.length ?? 0)
const hasConflicts = computed(() => uncommittedFiles.value.some((f) => f.conflicted))
const hasHeadCommit = computed(() => (history.value ? history.value.commits.length > 0 : true))
const recentMessageList = computed(() => {
  const fromLog = (history.value?.commits ?? []).map((c) => c.message).filter((m) => m.trim())
  return [...new Set([...recentMessages.value, ...fromLog])].slice(0, 10)
})

const tabs = computed(() => {
  const base = [
    { id: 'commit', label: '提交', icon: PhGitDiff, count: uncommittedCount.value } as const,
    { id: 'history', label: '提交历史', icon: PhClockCounterClockwise, count: 0 } as const,
  ]
  if (collectedEntries.value.length) {
    return [
      ...base,
      { id: 'collection', label: '提交信息', icon: PhChecks, count: collectedEntries.value.length } as const,
    ]
  }
  return base
})

const workbenchRoot = ref<HTMLElement>()
const shortPanel = ref(false)
let sizeObserver: ResizeObserver | undefined

const helpOpen = ref(false)
const branchPopoverOpen = ref(false)
const branchTrigger = ref<HTMLButtonElement>()
const logViewRef = ref<InstanceType<typeof GitLogView>>()
const actionDialog = ref<InstanceType<typeof GitActionDialog>>()
const pendingDialogMeta = ref<{
  reference?: string
  startPoint?: string
  paths?: string[]
  patch?: string
}>({})

const activeConflictFlow = ref<'rebase' | 'cherry-pick' | null>(null)
const diffViewMode = ref<'unified' | 'side-by-side'>('unified')

const currentRepository = computed(() => props.repositories.find((repo) => repo.id === repositoryId.value))
const showSelectionBar = computed(() => selectedEntries.value.length > 0)
const query = ref('')
const authorQuery = ref('')
const dateRange = ref('')
const appliedQuery = ref('')
const historyReference = ref('')
const selectedCommit = ref<GitHistoryCommit | null>(null)
const selectedCommitFilePath = ref('')
const selectedChangeKey = ref('')
const commitMessage = ref('')
const amendCommit = ref(false)
const noVerifyCommit = ref(false)
const compactDiff = ref(false)
const commitSplitRoot = ref<HTMLElement>()
const commitCompactBack = ref<HTMLButtonElement>()
const splitRatio = ref(34)
const resizing = ref(false)
let resizePointer: number | null = null
const contextMenu = ref<{ x: number; y: number; anchor: HTMLElement; items: ContextMenuItem[] } | null>(null)
let copyRevision = 0

const lock = computed(() => props.disabled || loading.value)
const repositorySwitchLocked = computed(() => props.disabled)
const currentSelectionCount = computed(
  () => selectedEntries.value.filter((entry) => entry.repository.id === repositoryId.value).length,
)
const visibleSelectedCount = computed(
  () => history.value?.commits.filter((entry) => selection.has(repositoryId.value, entry.hash)).length ?? 0,
)
const allVisibleSelected = computed(
  () => !!history.value?.commits.length && visibleSelectedCount.value === history.value.commits.length,
)
const available = computed(() => !!repositoryId.value && !props.disabled)

const repositoryOptions = computed(() => props.repositories.map((repo) => ({ value: repo.id, label: repo.name })))

const selectedChange = computed<ChangeEntry | null>(() => {
  if (!selectedChangeKey.value) return null
  for (const group of changeGroups.value) {
    const found = group.entries.find((entry) => entry.key === selectedChangeKey.value)
    if (found) return found
  }
  return null
})

const diffHunkMode = computed<'stage' | 'unstage' | null>(() => {
  if (!selectedChange.value) return null
  if (selectedChange.value.section === 'staged') return 'unstage'
  if (selectedChange.value.section === 'unstaged') return 'stage'
  return null
})

const changeSectionLabel = computed(() => {
  const section = selectedChange.value?.section
  if (section === 'staged') return '已暂存'
  if (section === 'unstaged') return '未暂存'
  if (section === 'untracked') return '未跟踪'
  if (section === 'conflicts') return '冲突'
  return ''
})

const parsedDiff = computed(() => parseGitDiff(diff.value?.text ?? ''))

function dateRangeToSince(range: string): string | undefined {
  if (range === 'today') return dayjs().startOf('day').toISOString()
  if (range === '7d') return dayjs().subtract(7, 'day').startOf('day').toISOString()
  if (range === '30d') return dayjs().subtract(30, 'day').startOf('day').toISOString()
  return undefined
}

watch(
  selectedEntries,
  () => {
    collectedEntries.value = []
    if (!selectedEntries.value.length && tab.value === 'collection') {
      tab.value = uncommittedCount.value > 0 ? 'commit' : 'history'
    }
  },
  { flush: 'sync' },
)
watch(repository, (value) => {
  if (value) {
    repositoryStates.value[repositoryId.value] = {
      branch: value.detached ? '分离 HEAD' : value.branch || '尚无提交',
      fileCount: value.files?.length ?? 0,
    }
  }
})
watch(
  selection.configurationKey,
  () => {
    collectedEntries.value = []
    repositoryStates.value = {}
    if (tab.value === 'collection') tab.value = 'history'
  },
  { flush: 'sync' },
)

function toggleCommit(entry: GitHistoryCommit, checked: boolean, event?: Event) {
  if (lock.value) return
  if (!selection.set(repositoryId.value, [entry], checked) && event?.target instanceof HTMLInputElement) {
    event.target.checked = selection.has(repositoryId.value, entry.hash)
  }
  selectionAnchor.value = entry.hash
}
function clickHistory(event: MouseEvent, entry: GitHistoryCommit) {
  if (lock.value) return
  if (event.shiftKey) {
    const commits = history.value?.commits ?? []
    const from = commits.findIndex((commit) => commit.hash === selectionAnchor.value)
    const to = commits.findIndex((commit) => commit.hash === entry.hash)
    selection.set(
      repositoryId.value,
      from >= 0 && to >= 0 ? commits.slice(Math.min(from, to), Math.max(from, to) + 1) : [entry],
      true,
    )
    if (!selectionAnchor.value) selectionAnchor.value = entry.hash
  } else if (event.metaKey || event.ctrlKey) {
    toggleCommit(entry, !selection.has(repositoryId.value, entry.hash))
  } else {
    selectionAnchor.value = entry.hash
    void selectCommit(entry)
  }
}
function collectCommits() {
  if (lock.value || !selectedEntries.value.length) return
  collectedEntries.value = selectedEntries.value.map(cloneSelectedCommit)
  tab.value = 'collection'
}
function toggleVisibleCommits(event: Event) {
  const input = event.target as HTMLInputElement
  if (!selection.set(repositoryId.value, history.value?.commits ?? [], input.checked))
    input.checked = allVisibleSelected.value
}

function resizeStart(event: PointerEvent) {
  if (event.button !== 0) return
  resizing.value = true
  resizePointer = event.pointerId
  ;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
  event.preventDefault()
}
function resizeMove(event: PointerEvent) {
  if (!resizing.value || event.pointerId !== resizePointer || !commitSplitRoot.value) return
  const bounds = commitSplitRoot.value.getBoundingClientRect()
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

watch(
  () => [props.repositories, repositoryId.value, tab.value, props.active, lock.value],
  () => {
    contextMenu.value = null
  },
  { flush: 'sync', deep: true },
)
watch(
  () => `${JSON.stringify(props.repositories)}\0${repositoryId.value}`,
  () => {
    if (!props.repositories.some((repo) => repo.id === repositoryId.value)) {
      repositoryId.value = props.repositories[0]?.id ?? ''
    }
    client.clear()
    copyRevision++
    resolvedTabRepo.value = ''
    branchPopoverOpen.value = false
    activeConflictFlow.value = null
    query.value = ''
    authorQuery.value = ''
    dateRange.value = ''
    appliedQuery.value = ''
    historyReference.value = ''
    compactDiff.value = false
    selectedCommit.value = null
    selectedCommitFilePath.value = ''
    selectedChangeKey.value = ''
    commitMessage.value = ''
    amendCommit.value = false
    noVerifyCommit.value = false
    selectionAnchor.value = ''
    if (available.value && props.active) void refresh()
  },
  { immediate: true, flush: 'sync' },
)
watch(
  () => props.disabled,
  (value) => {
    if (!value && props.active && available.value && !repository.value && !loading.value) void refresh()
  },
)
watch(
  () => props.active,
  (active) => {
    if (!active) branchPopoverOpen.value = false
    if (active && available.value && !lock.value) void refresh()
  },
)
watch(tab, () => {
  compactDiff.value = false
  logViewRef.value?.resetCompact()
  selectedCommit.value = null
  selectedCommitFilePath.value = ''
  client.clearDiff()
  if (tab.value === 'history' && !history.value && available.value) {
    void searchHistory()
  } else if (tab.value === 'commit' && available.value) {
    void syncChangeSelectionAndDiff()
  }
})
watch([historyReference, dateRange], () => {
  if (tab.value === 'history' && available.value && !lock.value) void searchHistory()
})

function onFocus() {
  if (props.active && available.value && !lock.value) void refresh()
}
onMounted(() => {
  window.addEventListener('focus', onFocus)
  if (typeof ResizeObserver === 'undefined' || !workbenchRoot.value) return
  sizeObserver = new ResizeObserver((entries) => {
    const height = entries[0]?.contentRect.height
    if (!height) return
    shortPanel.value = height < 480
  })
  sizeObserver.observe(workbenchRoot.value)
})
onBeforeUnmount(() => {
  sizeObserver?.disconnect()
  copyRevision++
  window.removeEventListener('focus', onFocus)
  client.clear()
})

function firstChangeEntry(): ChangeEntry | null {
  for (const id of ['conflicts', 'unstaged', 'staged', 'untracked'] as const) {
    const group = changeGroups.value.find((g) => g.id === id)
    if (group?.entries.length) return group.entries[0]!
  }
  return null
}

async function selectChangeEntry(entry: ChangeEntry, revealCompact = true) {
  selectedChangeKey.value = entry.key
  if (revealCompact) compactDiff.value = true
  const pending = client.showDiff({ path: entry.path, staged: entry.staged })
  if (revealCompact) {
    await nextTick()
    const root = commitSplitRoot.value
    if (root && root.clientWidth > 0 && root.clientWidth <= 560) {
      commitCompactBack.value?.focus({ preventScroll: true })
    }
  }
  await pending
}

async function syncChangeSelectionAndDiff(preferredPath?: string, preferredStaged?: boolean) {
  if (tab.value !== 'commit') return
  const existing = selectedChange.value
  if (existing) {
    await client.showDiff({ path: existing.path, staged: existing.staged })
    return
  }
  if (preferredPath) {
    const sameGroupMatch = changeGroups.value
      .flatMap((g) => g.entries)
      .find((entry) => entry.path === preferredPath && entry.staged === !!preferredStaged)
    const anyMatch =
      sameGroupMatch ?? changeGroups.value.flatMap((g) => g.entries).find((entry) => entry.path === preferredPath)
    if (anyMatch) {
      await selectChangeEntry(anyMatch, false)
      return
    }
  }
  const fallback = firstChangeEntry()
  if (fallback) {
    await selectChangeEntry(fallback, false)
  } else {
    selectedChangeKey.value = ''
    compactDiff.value = false
    client.clearDiff()
  }
}

async function refresh() {
  if (!available.value) return
  const prevPath = selectedChange.value?.path
  const prevStaged = selectedChange.value?.staged
  if (tab.value === 'history') {
    selectedCommit.value = null
    selectedCommitFilePath.value = ''
    client.clearDiff()
  }
  if (await client.refresh()) {
    if (!hasConflicts.value) {
      activeConflictFlow.value = null
    }
    const isInitialForRepo = resolvedTabRepo.value !== repositoryId.value
    if (isInitialForRepo) {
      resolvedTabRepo.value = repositoryId.value
      const hasFiles = (repository.value?.files?.length ?? 0) > 0
      const nextTab: WorkbenchTab = hasFiles ? 'commit' : 'history'
      if (tab.value !== nextTab) {
        tab.value = nextTab
        return
      }
    }
    if (tab.value === 'history') {
      await searchHistory()
    } else if (tab.value === 'commit') {
      await syncChangeSelectionAndDiff(prevPath, prevStaged)
    }
  }
}

async function searchHistory(more = false) {
  if (lock.value || !available.value || historyLoading.value) return
  if (!more) {
    selectionAnchor.value = ''
    appliedQuery.value = query.value.trim()
    selectedCommit.value = null
    selectedCommitFilePath.value = ''
    logViewRef.value?.resetCompact()
    client.clearDiff()
  }
  await client.loadHistory({
    query: appliedQuery.value,
    author: authorQuery.value.trim() || undefined,
    since: dateRangeToSince(dateRange.value),
    reference: historyReference.value,
    skip: more ? (history.value?.commits.length ?? 0) : 0,
  })
}

async function selectCommit(commit: GitHistoryCommit) {
  if (lock.value) return
  selectedCommit.value = commit
  selectedCommitFilePath.value = ''
  const diffPending = client.showDiff({ commit: commit.hash })
  const filesPending = client.loadCommitDetail(commit.hash)
  await logViewRef.value?.openCompactDiff()
  await Promise.all([diffPending, filesPending])
}

function selectCommitByHash(hash: string) {
  const match = history.value?.commits.find((c) => c.hash.startsWith(hash))
  if (match) void selectCommit(match)
}

async function selectCommitFile(path: string) {
  if (!selectedCommit.value || lock.value) return
  selectedCommitFilePath.value = path
  await client.showDiff({ commit: selectedCommit.value.hash, path })
}

async function returnToChanges() {
  compactDiff.value = false
  await nextTick()
  commitSplitRoot.value
    ?.querySelector<HTMLButtonElement>('.change-row.selected .row-select-btn')
    ?.focus({ preventScroll: true })
}

function resetHistoryFilters() {
  query.value = ''
  authorQuery.value = ''
  if (dateRange.value || historyReference.value) {
    dateRange.value = ''
    historyReference.value = ''
  } else {
    void searchHistory()
  }
}

async function runWorkflowOp<T>(
  progressLabel: string,
  fn: (repoId: string) => Promise<T>,
  options: { successMessage?: string; refreshHistory?: boolean; conflictFlow?: 'rebase' | 'cherry-pick' } = {},
): Promise<T | null> {
  if (!available.value || actionLoading.value) return null
  const prevPath = selectedChange.value?.path
  const prevStaged = selectedChange.value?.staged
  const result = await client.executeOp(progressLabel, fn)
  if (result === null) {
    // Check whether operation left conflict state so we guide user to Commit view
    await client.refresh()
    if (hasConflicts.value && options.conflictFlow) {
      activeConflictFlow.value = options.conflictFlow
      tab.value = 'commit'
      pushMessage({
        tone: 'warning',
        text: `操作遇到冲突，请在「提交」视图中解决冲突文件后点击继续或中止。`,
      })
    }
    return null
  }
  if (options.successMessage) {
    pushMessage({ tone: 'success', text: options.successMessage })
  }
  await client.refresh()
  if (options.refreshHistory || tab.value === 'history') {
    await client.loadHistory({
      query: appliedQuery.value,
      author: authorQuery.value.trim() || undefined,
      since: dateRangeToSince(dateRange.value),
      reference: historyReference.value,
      skip: 0,
    })
  }
  if (tab.value === 'commit') {
    await syncChangeSelectionAndDiff(prevPath, prevStaged)
  }
  return result
}

async function stagePaths(paths: string[]) {
  if (!paths.length) return
  await runWorkflowOp('正在暂存文件…', (id) => gitApi.stageFiles(id, paths))
}

async function unstagePaths(paths: string[]) {
  if (!paths.length) return
  await runWorkflowOp('正在取消暂存…', (id) => gitApi.unstageFiles(id, paths))
}

async function handleHunkAction(operation: 'stageHunk' | 'unstageHunk', patch: string) {
  await runWorkflowOp(operation === 'stageHunk' ? '正在暂存代码块…' : '正在撤出代码块…', (id) =>
    operation === 'stageHunk' ? gitApi.stageHunk(id, patch) : gitApi.unstageHunk(id, patch),
  )
}

function requestDiscardHunk(patch: string) {
  pendingDialogMeta.value = { patch }
  void actionDialog.value?.open({
    kind: 'confirm',
    action: 'discardHunk',
    title: '还原此代码块？',
    description: '将从工作区永久还原这段代码改动，此操作无法撤销。',
    confirmLabel: '还原代码块',
    danger: true,
  })
}

function requestDiscardPaths(paths: string[]) {
  if (!paths.length) return
  pendingDialogMeta.value = { paths }
  void actionDialog.value?.open({
    kind: 'confirm',
    action: 'discardFile',
    title: paths.length === 1 ? '回滚文件更改？' : `回滚 ${paths.length} 个文件？`,
    description:
      paths.length === 1
        ? `将回滚 ${paths[0]} 的未提交更改，此操作无法撤销。`
        : `将回滚所选 ${paths.length} 个文件的未提交更改，此操作无法撤销。`,
    confirmLabel: '回滚更改',
    danger: true,
  })
}

async function toggleAmend(checked: boolean) {
  amendCommit.value = checked
  if (checked && !commitMessage.value.trim()) {
    if (!history.value && available.value) {
      await client.loadHistory({ query: '', reference: '', skip: 0 })
    }
    const latest = history.value?.commits[0]
    if (latest) {
      commitMessage.value = latest.message
    }
  }
}

async function handleGenerateCommitMessage() {
  const generated = await client.generateCommitMessage((partial) => {
    commitMessage.value = partial
  })
  if (generated !== null) {
    commitMessage.value = generated
  }
}

async function handleCommit({ push, forceWithLease }: { push: boolean; forceWithLease?: boolean }) {
  const message = commitMessage.value.trim()
  if (!message || !available.value || actionLoading.value) return
  const result = await client.commitWithOptions({
    message,
    amend: amendCommit.value,
    noVerify: noVerifyCommit.value,
    push,
    forceWithLease,
  })
  if (!result) return
  commitMessage.value = ''
  amendCommit.value = false
  noVerifyCommit.value = false
  if (result.pushError) {
    pushMessage({ tone: 'warning', text: `提交已创建，但推送失败：${result.pushError}` })
  } else {
    pushMessage({
      tone: 'success',
      text: result.pushed ? '已提交并推送到远端上游分支' : '提交成功',
    })
  }
  await client.refresh()
  if (tab.value === 'history') {
    await searchHistory()
  } else if (tab.value === 'commit') {
    await syncChangeSelectionAndDiff()
  }
}

function requestUndoCommit() {
  pendingDialogMeta.value = {}
  void actionDialog.value?.open({
    kind: 'confirm',
    action: 'undoCommit',
    title: '撤回上一次提交？',
    description: '将执行软重置 (reset --soft HEAD~1)，保留所有已提交更改在暂存区中。',
    confirmLabel: '撤回提交',
    danger: false,
  })
}

function openCreateBranchDialog(startPoint?: string) {
  branchPopoverOpen.value = false
  pendingDialogMeta.value = { startPoint }
  void actionDialog.value?.open({
    kind: 'input',
    action: 'createBranch',
    title: startPoint ? `基于 ${startPoint} 新建分支` : '新建分支',
    description: `将基于 ${startPoint || repository.value?.branch || 'HEAD'} 创建并切换到新分支。`,
    placeholder: '例如 feat/git-workflow',
    confirmLabel: '创建并切换',
  })
}

function openRenameBranchDialog(branchName: string) {
  branchPopoverOpen.value = false
  pendingDialogMeta.value = { reference: branchName }
  void actionDialog.value?.open({
    kind: 'input',
    action: 'renameBranch',
    title: `重命名分支 ${branchName}`,
    description: '输入新的本地分支名称。',
    placeholder: '新的分支名',
    initialValue: branchName,
    confirmLabel: '重命名',
  })
}

function openStashDialog() {
  branchPopoverOpen.value = false
  pendingDialogMeta.value = {}
  void actionDialog.value?.open({
    kind: 'input',
    action: 'stash',
    title: '储藏工作区修改 (Stash)',
    description: '将当前已暂存、未暂存和未跟踪的修改保存至 Stash 栈并清理工作区。',
    placeholder: '可选：输入储藏备注说明',
    confirmLabel: '储藏修改',
  })
}

function requestDeleteBranch(branchName: string) {
  branchPopoverOpen.value = false
  pendingDialogMeta.value = { reference: branchName }
  void actionDialog.value?.open({
    kind: 'confirm',
    action: 'deleteBranch',
    title: `删除分支 ${branchName}？`,
    description: '仅允许安全删除已合并的本地分支（git branch -d）。',
    confirmLabel: '删除分支',
    danger: true,
  })
}

function requestDropStash(reference: string) {
  branchPopoverOpen.value = false
  pendingDialogMeta.value = { reference }
  void actionDialog.value?.open({
    kind: 'confirm',
    action: 'dropStash',
    title: `丢弃 ${reference}？`,
    description: '将永久删除该 Stash 记录，无法恢复。',
    confirmLabel: '丢弃 Stash',
    danger: true,
  })
}

async function handleActionDialogConfirm({
  config,
  inputValue,
}: {
  config: GitActionDialogConfig
  inputValue: string
}) {
  const meta = pendingDialogMeta.value
  if (config.kind === 'input') {
    if (config.action === 'createBranch') {
      await runWorkflowOp(
        '正在创建分支…',
        (id) => gitApi.createBranch(id, { name: inputValue, startPoint: meta.startPoint, checkout: true }),
        { successMessage: `已创建并切换到分支 ${inputValue}`, refreshHistory: true },
      )
    } else if (config.action === 'renameBranch' && meta.reference) {
      await runWorkflowOp('正在重命名分支…', (id) => gitApi.renameBranch(id, meta.reference!, inputValue), {
        successMessage: `已重命名分支为 ${inputValue}`,
        refreshHistory: true,
      })
    } else if (config.action === 'stash') {
      await runWorkflowOp(
        '正在储藏修改…',
        (id) => gitApi.stashSave(id, { message: inputValue || undefined, includeUntracked: true }),
        { successMessage: '已储藏当前工作区修改' },
      )
    }
  } else if (config.action === 'discardFile' && meta.paths?.length) {
    await runWorkflowOp('正在回滚文件…', (id) => gitApi.rollbackFiles(id, meta.paths!), {
      successMessage: '已回滚文件更改',
    })
  } else if (config.action === 'discardHunk' && meta.patch) {
    await runWorkflowOp('正在还原代码块…', (id) => gitApi.rollbackHunk(id, meta.patch!), {
      successMessage: '已还原代码块',
    })
  } else if (config.action === 'deleteBranch' && meta.reference) {
    await runWorkflowOp('正在删除分支…', (id) => gitApi.deleteBranch(id, meta.reference!, false), {
      successMessage: `已删除分支 ${meta.reference}`,
      refreshHistory: true,
    })
  } else if (config.action === 'dropStash' && meta.reference) {
    await runWorkflowOp('正在丢弃 Stash…', (id) => gitApi.stashDrop(id, meta.reference!), {
      successMessage: `已丢弃 ${meta.reference}`,
    })
  } else if (config.action === 'undoCommit') {
    await runWorkflowOp(
      '正在撤回提交…',
      (id) =>
        import('@tauri-apps/api/core').then(({ invoke }) =>
          invoke<string>('git_repository_action', { repositoryId: id, request: { operation: 'undoCommit' } }),
        ),
      { successMessage: '已撤回上一次提交，修改已保留在暂存区', refreshHistory: true },
    )
  }
  await actionDialog.value?.close()
}

async function handleSwitchBranch(branchName: string) {
  branchPopoverOpen.value = false
  await runWorkflowOp(`正在切换到 ${branchName}…`, (id) => gitApi.checkoutBranch(id, branchName), {
    successMessage: `已切换到分支 ${branchName}`,
    refreshHistory: true,
  })
}

async function handleMergeBranch(branchName: string) {
  branchPopoverOpen.value = false
  await runWorkflowOp(`正在合并 ${branchName}…`, (id) => gitApi.mergeBranch(id, branchName, 'default'), {
    successMessage: `已合并 ${branchName} 到当前分支`,
    refreshHistory: true,
  })
}

async function handleRebaseBranch(onto: string) {
  branchPopoverOpen.value = false
  await runWorkflowOp(`正在变基到 ${onto}…`, (id) => gitApi.rebaseBranch(id, { onto, actionMode: 'start' }), {
    successMessage: `已将当前分支变基到 ${onto}`,
    refreshHistory: true,
    conflictFlow: 'rebase',
  })
}

async function handleConflictAction(mode: 'continue' | 'skip' | 'abort') {
  const flow = activeConflictFlow.value ?? 'rebase'
  if (flow === 'cherry-pick') {
    await runWorkflowOp(
      mode === 'abort' ? '正在中止 Cherry-pick…' : '正在继续 Cherry-pick…',
      (id) => gitApi.cherryPick(id, { actionMode: mode }),
      {
        successMessage: mode === 'abort' ? '已中止 Cherry-pick' : 'Cherry-pick 完成',
        refreshHistory: true,
        conflictFlow: 'cherry-pick',
      },
    )
  } else {
    await runWorkflowOp(
      mode === 'abort' ? '正在中止 Rebase…' : '正在继续 Rebase…',
      (id) => gitApi.rebaseBranch(id, { actionMode: mode }),
      {
        successMessage: mode === 'abort' ? '已中止 Rebase' : 'Rebase 完成',
        refreshHistory: true,
        conflictFlow: 'rebase',
      },
    )
  }
}

async function handleCherryPickCommit(hash: string) {
  await runWorkflowOp(
    `正在 Cherry-pick ${hash.slice(0, 8)}…`,
    (id) => gitApi.cherryPick(id, { commit: hash, actionMode: 'pick' }),
    {
      successMessage: `已应用提交 ${hash.slice(0, 8)}`,
      refreshHistory: true,
      conflictFlow: 'cherry-pick',
    },
  )
}

async function handleApplyStash(reference: string) {
  branchPopoverOpen.value = false
  await runWorkflowOp('正在应用 Stash…', (id) => gitApi.stashApply(id, reference), {
    successMessage: `已应用 ${reference}`,
  })
}

async function handlePopStash(reference: string) {
  branchPopoverOpen.value = false
  await runWorkflowOp('正在弹出 Stash…', (id) => gitApi.stashPop(id, reference), {
    successMessage: `已弹出 ${reference}`,
  })
}

async function handleFetch() {
  await runWorkflowOp('正在 Fetch 远端更新…', (id) => gitApi.fetch(id, { prune: true }), {
    successMessage: '已获取远端更新',
    refreshHistory: true,
  })
}

async function handlePull() {
  await runWorkflowOp('正在拉取远端更新…', (id) => gitApi.pull(id, false), {
    successMessage: '拉取完成',
    refreshHistory: true,
  })
}

async function handlePush() {
  await runWorkflowOp('正在推送提交…', (id) => gitApi.push(id, { forceWithLease: false }), {
    successMessage: '推送成功',
    refreshHistory: true,
  })
}

watchToast(
  () => error.value,
  (text) => {
    const actions: MessageAction[] = []
    if (!lock.value && available.value) actions.push({ label: '重试刷新', run: () => void refresh() })
    if (!repositorySwitchLocked.value) actions.push({ label: '仓库配置', run: () => emit('configureRepositories') })
    return { tone: 'error', text, actions: actions.length ? actions : undefined }
  },
  { immediate: true, dismissOnClear: true },
)

watchToast(
  () => selectionError.value,
  (text) => ({ tone: 'error', text }),
  { immediate: true, dismissOnClear: true },
)

async function copyValue(value: string, label: string) {
  const revision = ++copyRevision
  const scope = repositoryId.value
  const current = () => revision === copyRevision && scope === repositoryId.value
  try {
    await api.copy(value)
    if (current()) pushMessage({ tone: 'success', text: `${label}已复制。` })
  } catch (cause) {
    if (current()) error.value = `复制失败：${String(cause)}`
  }
}

function copyHash(hash: string) {
  return copyValue(hash, '提交哈希')
}

function showMenu(event: MouseEvent | KeyboardEvent, items: ContextMenuItem[]) {
  if (event instanceof KeyboardEvent && event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
  if (lock.value || !available.value || !props.active) return
  event.preventDefault()
  event.stopPropagation()
  const row = event.currentTarget as HTMLElement
  const anchor =
    (event.target as Element).closest<HTMLElement>('button:not(:disabled)') ??
    row.querySelector<HTMLElement>('button:not(:disabled)') ??
    row
  if (anchor === row && row.tagName !== 'BUTTON' && !row.hasAttribute('tabindex')) row.tabIndex = -1
  const bounds = anchor.getBoundingClientRect()
  const mouse = event instanceof MouseEvent && (event.clientX !== 0 || event.clientY !== 0)
  contextMenu.value = {
    x: mouse ? event.clientX : bounds.left,
    y: mouse ? event.clientY : bounds.bottom,
    anchor,
    items,
  }
}
function closeMenu(restoreFocus = false) {
  const anchor = contextMenu.value?.anchor
  contextMenu.value = null
  if (restoreFocus && anchor?.isConnected) anchor.focus({ preventScroll: true })
}
async function chooseMenu(itemId: string) {
  const item = contextMenu.value?.items.find((entry) => entry.id === itemId)
  if (!item || item.disabled || lock.value || !props.active) return
  closeMenu(true)
  try {
    await item.run()
  } catch (cause) {
    error.value = `Git 操作失败：${String(cause)}`
  }
}

function commitMenu(payload: { event: MouseEvent | KeyboardEvent; entry: GitHistoryCommit }) {
  const { event, entry } = payload
  showMenu(event, [
    { id: 'diff', label: '查看提交差异', run: () => selectCommit(entry) },
    {
      id: 'select',
      label: selection.has(repositoryId.value, entry.hash) ? '取消选择此提交' : '选择此提交',
      run: () => toggleCommit(entry, !selection.has(repositoryId.value, entry.hash)),
    },
    { id: 'collect', label: '获取选中提交信息', disabled: !selectedEntries.value.length, run: collectCommits },
    { id: 'cherryPick', label: 'Cherry-pick 到当前分支', run: () => handleCherryPickCommit(entry.hash) },
    { id: 'newBranch', label: '基于此提交新建分支…', run: () => openCreateBranchDialog(entry.hash) },
    { id: 'hash', label: '复制提交哈希', run: () => copyHash(entry.hash) },
    { id: 'message', label: '复制提交说明', run: () => copyValue(entry.message, '提交说明') },
  ])
}

function branchContextMenu(payload: { event: MouseEvent | KeyboardEvent; branch: GitBranch }) {
  const { event, branch } = payload
  const detached = !!repository.value?.detached
  const items: ContextMenuItem[] = []
  if (!branch.current) {
    items.push({ id: 'checkout', label: `Checkout '${branch.name}'`, run: () => handleSwitchBranch(branch.name) })
  }
  items.push({
    id: 'newBranch',
    label: `New Branch from '${branch.name}'…`,
    run: () => openCreateBranchDialog(branch.name),
  })
  if (!branch.current) {
    items.push(
      {
        id: 'merge',
        label: `Merge '${branch.name}' into Current`,
        disabled: detached,
        run: () => handleMergeBranch(branch.name),
      },
      {
        id: 'rebase',
        label: `Rebase Current onto '${branch.name}'`,
        disabled: detached,
        run: () => handleRebaseBranch(branch.name),
      },
    )
  }
  if (!branch.remote) {
    items.push({ id: 'rename', label: 'Rename…', run: () => openRenameBranchDialog(branch.name) })
    if (!branch.current) {
      items.push({
        id: 'delete',
        label: 'Delete…',
        danger: true,
        run: () => requestDeleteBranch(branch.name),
      })
    }
  }
  items.push({ id: 'copyName', label: '复制分支名称', run: () => copyValue(branch.name, '分支名称') })
  showMenu(event, items)
}

function changeEntryMenu({ event, entry }: { event: MouseEvent | KeyboardEvent; entry: ChangeEntry }) {
  const items: ContextMenuItem[] = [{ id: 'diff', label: '查看文件差异', run: () => selectChangeEntry(entry) }]
  if (entry.staged) {
    items.push({ id: 'unstage', label: '取消暂存', run: () => unstagePaths([entry.path]) })
  } else {
    items.push({ id: 'stage', label: '暂存文件', run: () => stagePaths([entry.path]) })
  }
  if (entry.section !== 'untracked' && !entry.conflicted) {
    items.push({
      id: 'discard',
      label: '回滚修改 (Rollback)…',
      danger: true,
      run: () => requestDiscardPaths([entry.path]),
    })
  }
  items.push({ id: 'copyPath', label: '复制文件路径', run: () => copyValue(entry.path, '文件路径') })
  showMenu(event, items)
}
</script>

<template>
  <div ref="workbenchRoot" class="git-workbench" :class="{ 'is-short': shortPanel }" :aria-busy="loading">
    <GitContextMenu
      v-if="contextMenu"
      kind="git"
      :x="contextMenu.x"
      :y="contextMenu.y"
      :items="contextMenu.items"
      @close="closeMenu"
      @choose="chooseMenu"
    />
    <Teleport to="body">
      <GitActionDialog ref="actionDialog" :busy="actionLoading" @confirm="handleActionDialogConfirm" />
    </Teleport>
    <aside class="repository-sidebar" aria-label="Git 仓库列表">
      <div class="repository-sidebar-heading">
        <div class="repository-sidebar-title">
          <strong>仓库</strong><span>{{ repositories.length }}</span>
        </div>
        <div class="repository-sidebar-actions">
          <button
            type="button"
            aria-label="管理 Git 仓库"
            title="添加或管理 Git 仓库"
            :disabled="repositorySwitchLocked"
            @click="emit('configureRepositories')"
          >
            <PhGearSix :size="16" />
          </button>
        </div>
      </div>
      <div class="repository-list">
        <button
          v-for="repo in repositories"
          :key="repo.id"
          type="button"
          class="repository-item"
          :class="{ active: repositoryId === repo.id }"
          :aria-label="`切换到仓库 ${repo.name}`"
          :aria-pressed="repositoryId === repo.id"
          :title="repo.path"
          :disabled="repositorySwitchLocked"
          @click="repositoryId = repo.id"
        >
          <PhFolder :size="15" aria-hidden="true" />
          <span class="repository-item-copy"
            ><strong>{{ repo.name }}</strong
            ><small>{{
              loading && repositoryId === repo.id
                ? '正在读取…'
                : (repositoryStates[repo.id]?.branch ?? repo.path.split(/[\\/]/).filter(Boolean).at(-1))
            }}</small></span
          >
          <span
            v-if="repositoryStates[repo.id]?.fileCount"
            class="repository-change-badge"
            :title="`${repositoryStates[repo.id]?.fileCount} 个未提交变更`"
            >{{ repositoryStates[repo.id]?.fileCount }}</span
          >
          <span
            v-if="selectedEntries.some((entry) => entry.repository.id === repo.id)"
            class="repository-selected-count"
            :aria-label="`已选 ${selectedEntries.filter((entry) => entry.repository.id === repo.id).length} 条提交`"
            >{{ selectedEntries.filter((entry) => entry.repository.id === repo.id).length }}</span
          >
        </button>
        <p v-if="!repositories.length" class="repository-empty">尚未添加仓库</p>
      </div>
      <button
        type="button"
        class="manage-repositories"
        :disabled="repositorySwitchLocked"
        @click="emit('configureRepositories')"
      >
        <PhGearSix :size="14" aria-hidden="true" />管理仓库…
      </button>
    </aside>

    <div class="workbench-main">
      <div class="workbench-toolbar">
        <div class="repository-picker" :title="currentRepository?.path">
          <AppSelect
            v-model="repositoryId"
            :options="repositoryOptions"
            :disabled="repositorySwitchLocked || !repositories.length"
            aria-label="Git 仓库"
          />
        </div>
        <div class="repository-identity">
          <PhFolder :size="18" aria-hidden="true" />
          <strong :title="currentRepository?.name">{{ currentRepository?.name ?? 'Git 工作台' }}</strong>
        </div>

        <button
          v-if="repository"
          ref="branchTrigger"
          type="button"
          class="toolbar-branch toolbar-branch-btn"
          :class="{ detached: repository.detached, open: branchPopoverOpen }"
          :aria-expanded="branchPopoverOpen"
          aria-label="分支与 Stash 管理"
          :title="
            repository.detached
              ? '当前处于分离 HEAD 状态（点击管理分支与 Stash）'
              : `当前分支：${repository.branch || '尚无提交'}（点击管理分支与 Stash）`
          "
          :disabled="lock"
          @click="branchPopoverOpen = !branchPopoverOpen"
        >
          <PhGitBranch :size="13" aria-hidden="true" />
          <span>{{ repository.detached ? '分离 HEAD' : repository.branch || '尚无提交' }}</span>
          <span v-if="repository.ahead || repository.behind" class="branch-sync-counts">
            <em v-if="repository.ahead">↑{{ repository.ahead }}</em>
            <em v-if="repository.behind">↓{{ repository.behind }}</em>
          </span>
          <PhCaretDown :size="11" class="branch-caret" aria-hidden="true" />
        </button>

        <GitBranchPopover
          v-if="repository"
          :opened="branchPopoverOpen"
          :anchor="branchTrigger"
          :current-branch="repository.branch"
          :detached="repository.detached"
          :upstream="repository.upstream"
          :branches="repository.branches"
          :stashes="repository.stashes ?? []"
          :has-changes="uncommittedCount > 0"
          :disabled="lock || actionLoading"
          @close="branchPopoverOpen = false"
          @create-branch="openCreateBranchDialog($event)"
          @switch-branch="handleSwitchBranch"
          @merge-branch="handleMergeBranch"
          @rebase-branch="handleRebaseBranch"
          @rename-branch="openRenameBranchDialog"
          @delete-branch="requestDeleteBranch"
          @create-stash="openStashDialog"
          @apply-stash="handleApplyStash"
          @pop-stash="handlePopStash"
          @drop-stash="requestDropStash"
          @branch-context-menu="branchContextMenu"
        />

        <span v-if="actionProgressLabel" class="toolbar-progress-label" role="status">
          {{ actionProgressLabel }}
        </span>

        <div class="workbench-sync" role="group" aria-label="仓库操作">
          <template v-if="repository">
            <button
              type="button"
              class="sync-action-btn"
              :disabled="lock || actionLoading || !available || !repository.remotes?.length"
              aria-label="获取远端更新 (Fetch)"
              title="Fetch 全部远端分支"
              @click="handleFetch"
            >
              <PhCloudArrowDown :size="15" aria-hidden="true" />
            </button>
            <button
              type="button"
              class="sync-action-btn"
              :disabled="lock || actionLoading || !available || !repository.upstream"
              aria-label="拉取更新 (Pull)"
              :title="repository.upstream ? `从 ${repository.upstream} 拉取 (ff-only)` : '当前分支未关联上游分支'"
              @click="handlePull"
            >
              <PhArrowDown :size="14" aria-hidden="true" />
              <span v-if="repository.behind" class="sync-badge">{{ repository.behind }}</span>
            </button>
            <button
              type="button"
              class="sync-action-btn"
              :disabled="lock || actionLoading || !available || !repository.upstream"
              aria-label="推送提交 (Push)"
              :title="repository.upstream ? `推送到 ${repository.upstream}` : '当前分支未关联上游分支'"
              @click="handlePush"
            >
              <PhArrowUp :size="14" aria-hidden="true" />
              <span v-if="repository.ahead" class="sync-badge is-ahead">{{ repository.ahead }}</span>
            </button>
          </template>
          <button
            type="button"
            class="refresh-button"
            :class="{ active: helpOpen }"
            aria-label="工作台使用说明"
            :aria-expanded="helpOpen"
            title="查看工作台使用说明与快捷操作"
            @click="helpOpen = !helpOpen"
          >
            <PhQuestion :size="16" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="refresh-button"
            :disabled="lock || !available"
            aria-label="刷新 Git 仓库"
            title="刷新仓库与提交历史"
            @click="refresh"
          >
            <PhArrowClockwise :size="16" :class="{ spin: loading || actionLoading }" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div v-if="actionLoading" class="workbench-progress-bar" aria-hidden="true">
        <div class="workbench-progress-indeterminate" />
      </div>

      <div v-if="hasConflicts" class="conflict-banner" role="alert">
        <PhWarning :size="15" aria-hidden="true" />
        <span>检测到合并/变基冲突，请在下方「合并冲突」列表中解决冲突并暂存，然后继续或中止。</span>
        <div v-if="activeConflictFlow" class="conflict-actions">
          <button type="button" :disabled="actionLoading" @click="handleConflictAction('continue')">继续</button>
          <button type="button" :disabled="actionLoading" @click="handleConflictAction('skip')">跳过</button>
          <button type="button" class="danger" :disabled="actionLoading" @click="handleConflictAction('abort')">
            中止
          </button>
        </div>
      </div>

      <section
        v-if="helpOpen"
        class="workbench-help-panel"
        aria-label="Git 工作台快捷指引"
        @keydown.esc="helpOpen = false"
      >
        <div class="workbench-help-header">
          <strong>工作台操作指引</strong>
          <button type="button" class="message-action-btn" aria-label="关闭使用说明" @click="helpOpen = false">
            <PhX :size="13" aria-hidden="true" />
          </button>
        </div>
        <ul>
          <li>
            <strong>提交 (Commit)</strong>：支持目录树/平铺切换、Speed Search 快捷键搜索、文件夹级勾选暂存、并排/统一
            Diff 及代码块级 Stage / Revert。
          </li>
          <li>
            <strong>分支弹窗与变基</strong>：点击顶部分支胶囊可模糊搜索分支、展开二级菜单执行 Checkout / New Branch /
            Merge / Rebase / Rename / Delete 与 Stash 管理。
          </li>
          <li>
            <strong>Git Log 三栏 &amp; 日报</strong>：左栏按分支/Tag 过滤，中栏展示 SVG 提交拓扑图与多维筛选，右栏查看
            Commit 详情及变更文件；多选提交可一键追加到工作日报。
          </li>
        </ul>
      </section>

      <nav class="workbench-tabs island-tabs" aria-label="Git 工作台视图">
        <button
          v-for="item in tabs"
          :key="item.id"
          type="button"
          :class="{ active: tab === item.id }"
          :aria-pressed="tab === item.id"
          @click="tab = item.id"
        >
          <component :is="item.icon" :size="15" aria-hidden="true" />{{ item.label
          }}<span v-if="item.count > 0">{{ item.count }}</span>
        </button>
      </nav>

      <GitCommitCollection
        v-if="tab === 'collection' && collectedEntries.length"
        :entries="collectedEntries"
        :disabled="lock"
        :append-date-label="appendDateLabel"
        :append-report="appendReport"
        @back-to-history="tab = 'history'"
      />
      <p v-else-if="loading && !repository" class="workbench-empty" role="status">正在读取仓库…</p>
      <div v-else-if="!repositories.length" class="workbench-empty">
        <span>添加本地仓库后即可使用提交工作流、分支管理并获取提交日报。</span
        ><button type="button" :disabled="repositorySwitchLocked" @click="emit('configureRepositories')">
          添加 Git 仓库
        </button>
      </div>
      <div v-else-if="repository && tab === 'commit'" class="commit-view">
        <div
          ref="commitSplitRoot"
          class="workbench-split commit-split"
          :class="{ 'show-diff': compactDiff, resizing }"
          :style="{ '--git-sidebar-width': `${splitRatio}%` }"
        >
          <div class="commit-sidebar">
            <GitChangesTree
              :files="uncommittedFiles"
              :status="status"
              :selected-key="selectedChange?.key ?? ''"
              :disabled="lock || actionLoading"
              :loading="loading"
              @refresh="refresh"
              @select="selectChangeEntry($event)"
              @stage="stagePaths"
              @unstage="unstagePaths"
              @discard="requestDiscardPaths"
              @entry-menu="changeEntryMenu"
            />
            <GitCommitPanel
              v-model:message="commitMessage"
              v-model:no-verify="noVerifyCommit"
              :amend="amendCommit"
              :staged-count="stagedCount"
              :has-conflicts="hasConflicts"
              :detached="repository.detached"
              :has-upstream="!!repository.upstream"
              :has-head-commit="hasHeadCommit"
              :recent-messages="recentMessageList"
              :generating-message="generatingCommitMessage"
              :ai-available="aiAvailable"
              :disabled="lock || actionLoading"
              @update:amend="toggleAmend"
              @generate-message="handleGenerateCommitMessage"
              @cancel-generate-message="client.cancelCommitMessage()"
              @commit="handleCommit"
              @undo-commit="requestUndoCommit"
            />
          </div>
          <div
            class="git-splitter"
            role="separator"
            aria-label="调整变更列表与差异宽度"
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
          <section class="diff-pane" aria-label="文件差异预览">
            <template v-if="selectedChange">
              <div class="diff-heading">
                <button
                  ref="commitCompactBack"
                  type="button"
                  class="compact-back"
                  aria-label="返回变更列表"
                  @click="returnToChanges"
                >
                  ← 变更
                </button>
                <span class="diff-section-pill" :class="`is-${selectedChange.section}`">{{ changeSectionLabel }}</span>
                <h4 :title="selectedChange.path">{{ selectedChange.path }}</h4>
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
                    @click="diffViewMode = 'unified'"
                  >
                    <PhRows :size="13" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    class="mode-btn"
                    :class="{ active: diffViewMode === 'side-by-side' }"
                    title="并排对比视图 (Side-by-Side)"
                    aria-label="并排对比视图"
                    @click="diffViewMode = 'side-by-side'"
                  >
                    <PhColumns :size="13" aria-hidden="true" />
                  </button>
                </div>
                <div class="diff-file-actions">
                  <button
                    v-if="selectedChange.staged"
                    type="button"
                    class="diff-header-btn"
                    :disabled="lock || actionLoading"
                    @click="unstagePaths([selectedChange.path])"
                  >
                    取消暂存
                  </button>
                  <button
                    v-else
                    type="button"
                    class="diff-header-btn"
                    :disabled="lock || actionLoading"
                    @click="stagePaths([selectedChange.path])"
                  >
                    暂存
                  </button>
                  <button
                    v-if="selectedChange.section !== 'untracked' && !selectedChange.conflicted"
                    type="button"
                    class="diff-header-btn danger"
                    :disabled="lock || actionLoading"
                    @click="requestDiscardPaths([selectedChange.path])"
                  >
                    回滚…
                  </button>
                </div>
              </div>
              <p v-if="diffLoading" class="workbench-empty" role="status">正在读取文件差异…</p>
              <template v-else-if="diff">
                <p v-if="diff.truncated" class="workbench-hint">差异过大，仅显示部分内容。</p>
                <GitDiffContent
                  v-if="diff.text || diff.payload"
                  :lines="parsedDiff.lines"
                  :raw-text="diff.text"
                  :payload="diff.payload"
                  :view-mode="diffViewMode"
                  :mode="diffHunkMode"
                  :disabled="lock || actionLoading"
                  @stage-hunk="handleHunkAction('stageHunk', $event)"
                  @unstage-hunk="handleHunkAction('unstageHunk', $event)"
                  @discard-hunk="requestDiscardHunk($event)"
                />
                <p v-else class="workbench-empty">此文件当前没有可显示的文本差异。</p>
              </template>
            </template>
            <div v-else class="workbench-empty diff-placeholder">
              <PhGitDiff :size="34" weight="light" aria-hidden="true" />
              <strong>{{ uncommittedCount ? '选择变更文件查看差异' : '当前工作区无未提交更改' }}</strong>
              <span>{{
                uncommittedCount
                  ? '支持按文件或代码块暂存、撤出和回滚，切换并排/统一 Diff，并使用 AI 生成提交说明。'
                  : '可切换至「提交历史」浏览分支拓扑、历史提交或生成工作日报。'
              }}</span>
            </div>
          </section>
        </div>
      </div>

      <GitLogView
        v-else-if="repository && tab === 'history'"
        ref="logViewRef"
        v-model:query="query"
        v-model:author-query="authorQuery"
        v-model:date-range="dateRange"
        v-model:reference="historyReference"
        v-model:diff-view-mode="diffViewMode"
        :repository-id="repositoryId"
        :branches="repository.branches"
        :tags="repository.tags ?? []"
        :history="history"
        :history-loading="historyLoading"
        :diff="diff"
        :diff-loading="diffLoading"
        :commit-detail="commitDetail"
        :commit-files="commitFiles"
        :selected-commit="selectedCommit"
        :selected-commit-file-path="selectedCommitFilePath"
        :applied-query="appliedQuery"
        :lock="lock"
        :selected-count="currentSelectionCount"
        :visible-selected-count="visibleSelectedCount"
        :all-visible-selected="allVisibleSelected"
        :has-selection="(hash) => selection.has(repositoryId, hash)"
        @search="searchHistory($event)"
        @reset-filters="resetHistoryFilters"
        @toggle-all-visible="toggleVisibleCommits"
        @clear-selection="selection.clear(repositoryId)"
        @toggle-commit="toggleCommit($event.entry, $event.checked, $event.event)"
        @click-commit="clickHistory($event.event, $event.entry)"
        @commit-menu="commitMenu"
        @branch-menu="branchContextMenu"
        @select-commit-file="selectCommitFile"
        @select-commit-by-hash="selectCommitByHash"
        @copy-hash="copyHash"
      />

      <div v-if="repository" class="repository-caption" role="group" aria-label="当前仓库状态">
        <code :title="repository.root">{{ repository.root }}</code>
        <div
          class="repository-branch"
          :class="{ detached: repository.detached }"
          :title="repository.detached ? '当前处于分离 HEAD 状态' : repository.branch"
        >
          <PhGitBranch :size="14" aria-hidden="true" /><span>{{
            repository.detached ? '分离 HEAD' : repository.branch || '尚无提交'
          }}</span>
        </div>
      </div>
      <footer v-if="showSelectionBar" class="commit-selection-bar" aria-label="跨仓库提交选择">
        <span
          ><PhChecks :size="17" aria-hidden="true" />已选 {{ selectedEntries.length }} 条<span
            v-if="selectedEntries.length"
          >
            · {{ selectedRepositoryCount }} 个仓库</span
          ></span
        >
        <button type="button" :disabled="lock || !selectedEntries.length" @click="selection.clear()">清空选择</button>
        <button
          type="button"
          class="primary-button"
          :disabled="lock || !selectedEntries.length"
          @click="collectCommits"
        >
          获取提交信息
        </button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.git-workbench {
  --git-control-height: 26px;
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: row;
  overflow: hidden;
  color: var(--skin-text);
  font-size: var(--text-small);
  min-width: 0;
  container: git-workbench / inline-size;
}
.workbench-main {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  container: git-main / inline-size;
}
.repository-sidebar {
  display: flex;
  flex-direction: column;
  flex: 0 0 174px;
  min-height: 0;
  min-width: 0;
  background: var(--bg-toolwindow);
  border-right: 1px solid var(--border-subtle);
}
.repository-sidebar-heading {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 36px;
  padding: 4px 8px;
  color: var(--skin-text-muted);
  font-size: var(--text-small);
}
.repository-sidebar-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.repository-sidebar-heading strong {
  font-weight: 500;
}
.repository-sidebar-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 4px;
}
.repository-sidebar-actions button {
  padding: 4px;
  border: 0;
  background: transparent;
  display: inline-flex;
  align-items: center;
  justify-content: center;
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
.repository-list {
  flex: 1;
  overflow: auto;
  min-height: 0;
  padding: 2px 0;
}
.repository-item {
  display: flex;
  width: 100%;
  justify-content: flex-start;
  gap: 8px;
  min-height: 40px;
  padding: 5px 10px;
  border: 0;
  background: transparent;
  border-radius: 0;
  text-align: left;
  margin: 0;
}
.repository-item > svg {
  flex-shrink: 0;
  color: var(--skin-text-muted);
}
.repository-item.active {
  background: var(--bg-selection-active);
  color: var(--skin-accent-strong);
  box-shadow: inset 2px 0 var(--skin-accent);
}
.repository-item-copy {
  display: grid;
  gap: 1px;
  flex: 1;
  min-width: 0;
}
.repository-item-copy strong,
.repository-item-copy small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.repository-item-copy strong {
  font-weight: 500;
}
.repository-item-copy small,
.repository-empty {
  color: var(--skin-text-muted);
  font-size: var(--text-caption);
}
.repository-change-badge {
  padding: 1px 5px;
  border-radius: 4px;
  font-size: var(--text-micro);
  color: var(--skin-text-secondary);
  background: var(--skin-subtle-strong);
}
.repository-selected-count {
  padding: 1px 5px;
  border-radius: 4px;
  font-size: var(--text-caption);
  color: var(--skin-accent);
  background: var(--skin-accent-container);
}
.manage-repositories {
  justify-content: flex-start;
  margin: 0;
  min-height: 30px;
  padding: 5px 10px;
  border: 0;
  border-top: 1px solid var(--border-subtle);
  border-radius: 0;
  background: transparent;
  color: var(--skin-text-muted);
  font-size: var(--text-small);
}
.repository-empty {
  padding: 0 8px;
}
.repository-picker {
  display: none;
  align-items: center;
  min-width: 0;
  gap: 6px;
}
.repository-picker > .app-select {
  flex: 1;
  min-width: 0;
}
.git-workbench :deep(.app-select-trigger) {
  height: var(--git-control-height);
  min-height: var(--git-control-height);
  padding: 3px 7px;
  border-radius: var(--desktop-control-radius);
  box-shadow: none;
  font-size: inherit;
}
.commit-selection-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  flex-shrink: 0;
  padding: 5px 10px;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-toolwindow);
  font-size: var(--text-small);
}
.commit-selection-bar > span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 1;
  flex-wrap: wrap;
  color: var(--skin-text-muted);
}
.commit-selection-bar button {
  padding: 3px 8px;
}
.workbench-toolbar,
.repository-caption,
.workbench-tabs {
  flex-shrink: 0;
}
button,
input {
  font: inherit;
}
button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: var(--git-control-height);
  padding: 3px 8px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--desktop-control-radius);
  background: var(--bg-island);
  color: var(--skin-text-body);
  cursor: pointer;
  transition:
    background-color var(--motion-fast),
    border-color var(--motion-fast),
    color var(--motion-fast);
  white-space: nowrap;
}
button:hover:not(:disabled) {
  border-color: var(--skin-accent-border);
  background: var(--desktop-hover);
  color: var(--skin-accent);
}
button:disabled {
  opacity: 0.45;
  cursor: default;
}
button:focus-visible,
input:focus-visible {
  outline: 2px solid var(--skin-accent);
  outline-offset: 2px;
}
input {
  min-width: 0;
  border: 1px solid var(--border-subtle);
  border-radius: var(--desktop-control-radius);
  padding: 5px 7px;
  background: var(--bg-island);
  color: inherit;
  width: 100%;
  box-sizing: border-box;
}
.workbench-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 4px 10px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-toolwindow);
}
.repository-identity {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.repository-identity > svg {
  flex-shrink: 0;
  color: var(--skin-accent);
}
.repository-identity strong {
  font-size: inherit;
  font-weight: 600;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.toolbar-progress-label {
  font-size: var(--text-caption);
  color: var(--skin-accent);
}
.workbench-progress-bar {
  height: 2px;
  width: 100%;
  background: var(--skin-subtle);
  overflow: hidden;
  flex-shrink: 0;
}
.workbench-progress-indeterminate {
  height: 100%;
  width: 35%;
  background: var(--skin-accent-fill);
  animation: progressSlide 1.1s ease-in-out infinite;
}
@keyframes progressSlide {
  0% {
    transform: translateX(-100%);
  }
  100% {
    transform: translateX(320%);
  }
}
.conflict-banner {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--skin-danger-border);
  background: var(--skin-danger-soft);
  color: var(--skin-danger);
  font-size: var(--text-caption);
}
.conflict-actions {
  display: inline-flex;
  gap: 6px;
  margin-left: auto;
}
.conflict-actions button {
  min-height: 22px;
  padding: 2px 8px;
  font-size: var(--text-caption);
}
.conflict-actions button.danger {
  color: var(--skin-danger);
  border-color: var(--skin-danger-border);
}
.repository-branch {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  max-width: min(220px, 35%);
  padding: 0;
  color: var(--skin-text-body);
  font-size: inherit;
}
.repository-branch > svg {
  flex-shrink: 0;
}
.repository-branch > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.repository-branch.detached {
  color: var(--skin-warning);
  background: var(--skin-warning-soft);
}
.workbench-sync {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-wrap: nowrap;
  margin-left: auto;
  padding: 0;
}
.workbench-sync button {
  padding: 3px 6px;
  border: 0;
  background: transparent;
  font-size: inherit;
}
.workbench-sync button.active {
  color: var(--skin-accent);
  background: var(--skin-accent-soft);
}
.sync-action-btn {
  min-width: var(--git-control-height);
  height: var(--git-control-height);
  gap: 3px;
}
.sync-badge {
  padding: 0 4px;
  border-radius: 999px;
  font-size: var(--text-micro);
  line-height: 1.4;
  background: var(--skin-subtle-strong);
  color: var(--skin-text);
}
.sync-badge.is-ahead {
  background: var(--skin-accent-soft);
  color: var(--skin-accent);
}
.toolbar-branch {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  max-width: 240px;
  padding: 2px 8px;
  border-radius: var(--desktop-control-radius);
  background: var(--bg-island);
  border: 1px solid var(--border-subtle);
  color: var(--skin-text-body);
  font-size: var(--text-caption);
}
.toolbar-branch-btn.open {
  border-color: var(--skin-accent-border);
  background: var(--bg-selection-active);
  color: var(--skin-accent-strong);
}
.toolbar-branch > svg {
  flex-shrink: 0;
  color: var(--skin-accent);
}
.toolbar-branch > span:first-of-type {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.branch-sync-counts {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}
.branch-sync-counts em {
  font-style: normal;
  font-size: var(--text-micro);
  color: var(--skin-accent);
}
.branch-caret {
  flex-shrink: 0;
  color: var(--skin-text-muted);
}
.toolbar-branch.detached {
  color: var(--skin-warning);
  background: var(--skin-warning-soft);
  border-color: var(--skin-warning-border);
}
.workbench-help-panel {
  padding: 8px 12px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-island);
  font-size: var(--text-small);
  line-height: 1.6;
}
.workbench-help-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 4px;
}
.workbench-help-panel ul {
  margin: 0;
  padding-left: 18px;
  color: var(--skin-text-muted);
}
.workbench-help-panel strong {
  color: var(--skin-text);
  font-weight: 500;
}
.refresh-button {
  width: var(--git-control-height);
  height: var(--git-control-height);
  padding: 0;
}
.repository-caption {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 6px 12px;
  min-width: 0;
  min-height: 24px;
  padding: 2px 10px;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-toolwindow);
  color: var(--skin-text-muted);
  font-size: var(--text-caption);
  line-height: 1.4;
}
.repository-caption code {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font: inherit;
}
.workbench-tabs {
  display: flex;
  gap: 0;
  border-bottom: 1px solid var(--border-subtle);
  padding: 0;
  background: var(--bg-toolwindow);
  overflow-x: auto;
  scrollbar-width: none;
  min-height: 32px;
}
.workbench-tabs button {
  border: 0;
  border-radius: 0;
  border-right: 1px solid var(--border-subtle);
  box-shadow: inset 0 -2px transparent;
  padding: 5px 12px;
  background: transparent;
  gap: 6px;
}
.workbench-tabs button.active {
  color: var(--skin-accent);
  box-shadow: inset 0 -2px var(--skin-accent);
  background: var(--bg-island);
}
.workbench-tabs button span {
  border-radius: 3px;
  background: var(--skin-subtle);
  padding: 0 4px;
  font-size: var(--text-small);
  color: var(--skin-text-muted);
}
.message-action-btn {
  border: 0;
  background: transparent;
  min-height: 22px;
  padding: 2px 4px;
}
.primary-button {
  background: var(--skin-accent-fill);
  border-color: transparent;
  color: var(--skin-on-accent);
}
.primary-button:hover:not(:disabled) {
  background: var(--skin-accent-fill-hover);
  border-color: transparent;
  color: var(--skin-on-accent);
}
.workbench-split {
  display: grid;
  grid-template-columns: minmax(210px, 38%) minmax(0, 1fr);
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.commit-view {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.commit-split {
  grid-template-columns: minmax(250px, var(--git-sidebar-width, 34%)) 6px minmax(0, 1fr);
  grid-template-areas: 'changes gutter diff';
}
.commit-sidebar {
  grid-area: changes;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.commit-split > .diff-pane {
  grid-area: diff;
  min-height: 0;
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
.diff-heading {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  min-height: 32px;
  padding: 4px 10px;
  position: sticky;
  top: 0;
  left: 0;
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
  overflow-wrap: anywhere;
}
.diff-section-pill {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: var(--text-micro);
  font-weight: 500;
  background: var(--skin-subtle-strong);
  color: var(--skin-text-secondary);
}
.diff-section-pill.is-staged {
  background: var(--skin-success-soft);
  color: var(--skin-success);
}
.diff-section-pill.is-unstaged {
  background: var(--skin-accent-soft);
  color: var(--skin-accent);
}
.diff-section-pill.is-untracked {
  background: var(--skin-warning-soft);
  color: var(--skin-warning);
}
.diff-section-pill.is-conflicts {
  background: var(--skin-danger-soft);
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
.diff-file-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.diff-header-btn {
  min-height: 22px;
  height: 22px;
  padding: 0 8px;
  font-size: var(--text-caption);
  border-radius: 4px;
}
.diff-header-btn.danger {
  color: var(--skin-danger);
}
.diff-header-btn.danger:hover:not(:disabled) {
  background: var(--skin-danger-soft);
  border-color: var(--skin-danger-border);
  color: var(--skin-danger);
}
.diff-stats {
  display: flex;
  gap: 9px;
  font-family: 'SFMono-Regular', Consolas, monospace;
  font-size: var(--text-small);
  white-space: nowrap;
}
.diff-stats > span:first-child {
  color: var(--skin-success);
}
.diff-stats > span:last-child {
  color: var(--skin-danger);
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
.workbench-main > .workbench-empty {
  flex: 1;
}
.workbench-hint {
  font-size: var(--text-small);
  color: var(--skin-text-muted);
  line-height: 1.7;
  margin: 0;
  overflow-wrap: anywhere;
}
.diff-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: auto;
  scrollbar-gutter: stable;
  background: var(--bg-island);
}
.diff-pane :deep(.diff-content),
.diff-pane :deep(.diff-side-by-side) {
  flex-shrink: 0;
}
.diff-placeholder {
  flex: 1;
  min-height: 160px;
  flex-direction: column;
  gap: 5px;
}
.diff-placeholder > svg {
  color: var(--skin-text-faint);
  margin-bottom: 4px;
}
.diff-placeholder strong {
  color: var(--skin-text-body);
  font-weight: 500;
  font-size: inherit;
}
.diff-placeholder > span {
  font-size: var(--text-small);
  max-width: 300px;
}
.diff-pane > .workbench-hint {
  padding: 10px 14px;
  background: var(--skin-warning-soft);
  color: var(--skin-warning);
}
.clear-search {
  flex-shrink: 0;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
}
@container git-workbench (max-width: 960px) {
  .repository-sidebar,
  .repository-identity {
    display: none;
  }
  .repository-picker {
    display: flex;
    flex: 1 1 180px;
    max-width: 300px;
  }
}
@container git-main (max-width: 640px) {
  .commit-split {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas: 'changes';
    overflow: hidden;
  }
  .commit-split > .diff-pane {
    display: none;
    grid-area: changes;
    min-height: 0;
    border-top: 1px solid var(--border-subtle);
  }
  .commit-split.show-diff > .commit-sidebar {
    display: none;
  }
  .commit-split.show-diff > .diff-pane {
    display: flex;
  }
  .git-splitter {
    display: none;
  }
  .compact-back {
    display: inline-flex;
    flex-shrink: 0;
    padding: 4px 6px;
  }
  .repository-caption code {
    display: none;
  }
  .repository-caption {
    flex-wrap: nowrap;
    gap: 5px 10px;
    padding-inline: 12px;
  }
  .workbench-toolbar {
    gap: 6px 8px;
    padding-inline: 8px;
  }
}
@container git-main (max-width: 560px) {
  .repository-picker {
    flex-basis: 120px;
  }
}
@container git-main (max-width: 460px) {
  .workbench-toolbar {
    gap: 6px;
  }
  .repository-branch {
    max-width: 35%;
  }
  .workbench-tabs {
    min-height: 32px;
  }
  .workbench-tabs button {
    padding-inline: 9px;
  }
  .workbench-tabs button > svg {
    display: none;
  }
}
</style>
