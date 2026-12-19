<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { PhCircleNotch, PhCloudArrowDown, PhCloudArrowUp, PhCloudWarning, PhX } from '@phosphor-icons/vue'
import CloseConfirmPopover from './CloseConfirmPopover.vue'
import { createDialogMotion } from '../lib/dialogMotion'
import { computeLineDiff } from '../lib/lineDiff'
import type {
  CloudBackupProvider,
  CloudSyncComparison,
  CloudSyncDiffCategory,
  CloudSyncDiffItem,
  CloudSyncDiffStatus,
} from '../lib/database'

const props = defineProps<{
  visible: boolean
  comparison: CloudSyncComparison | null
  syncingAction: '' | 'restore' | 'upload'
}>()

const emit = defineEmits<{
  close: []
  restore: []
  upload: []
}>()

const dialog = ref<HTMLDialogElement>()
const motion = createDialogMotion(() => dialog.value)
type ConfirmAction = 'restore' | 'upload'
const pendingConfirm = ref<ConfirmAction | null>(null)
const restoreAnchor = ref<HTMLElement>()
const uploadAnchor = ref<HTMLElement>()

type CategoryFilter = 'all' | CloudSyncDiffCategory
const activeCategory = ref<CategoryFilter>('all')
const selectedDiffId = ref('')
const detailView = ref<'diff' | 'split'>('diff')

const busy = computed(() => Boolean(props.syncingAction))

const PROVIDER_LABELS: Record<CloudBackupProvider, string> = {
  icloud: 'iCloud',
  webdav: 'WebDAV',
  dropbox: 'Dropbox',
  github: 'GitHub',
}
const CATEGORY_LABELS: Record<CloudSyncDiffCategory, string> = {
  journal: '日报',
  summary: '总结',
  history: '历史版本',
  settings: '应用设置',
}
const STATUS_LABELS: Record<CloudSyncDiffStatus, string> = {
  localOnly: '仅本地',
  cloudOnly: '仅云端',
  modified: '内容差异',
}

const providerLabel = computed(() => (props.comparison ? PROVIDER_LABELS[props.comparison.provider] : '云端'))

const categoryTabs = computed(() => {
  const diffs = props.comparison?.diffs ?? []
  const counts: Record<CloudSyncDiffCategory, number> = {
    journal: 0,
    summary: 0,
    history: 0,
    settings: 0,
  }
  for (const item of diffs) {
    counts[item.category] += 1
  }
  const tabs: Array<{ id: CategoryFilter; label: string; count: number }> = [
    { id: 'all', label: '全部', count: props.comparison?.diffCount ?? diffs.length },
  ]
  for (const id of ['journal', 'summary', 'history', 'settings'] as const) {
    if (counts[id] > 0) {
      tabs.push({ id, label: CATEGORY_LABELS[id], count: counts[id] })
    }
  }
  return tabs
})

const filteredDiffs = computed<CloudSyncDiffItem[]>(() => {
  const diffs = props.comparison?.diffs ?? []
  if (activeCategory.value === 'all') return diffs
  return diffs.filter((item) => item.category === activeCategory.value)
})

const selectedItem = computed<CloudSyncDiffItem | null>(() => {
  const list = filteredDiffs.value
  if (!list.length) return null
  return list.find((item) => item.id === selectedDiffId.value) ?? list[0] ?? null
})

const lineDiff = computed(() => {
  const item = selectedItem.value
  if (!item || item.status !== 'modified') return null
  return computeLineDiff(item.cloudContent ?? '', item.localContent ?? '')
})

const hasTruncatedList = computed(() =>
  Boolean(props.comparison && props.comparison.diffCount > props.comparison.diffs.length),
)

function formatDateTime(value: number | null | undefined): string {
  if (!value) return '暂无记录'
  return dayjs(value).format('YYYY-MM-DD HH:mm:ss')
}

function statusBadgeLabel(status: CloudSyncDiffStatus): string {
  return STATUS_LABELS[status]
}

function categoryBadgeLabel(category: CloudSyncDiffCategory): string {
  return CATEGORY_LABELS[category]
}

watch(
  () => props.visible,
  (visible) => {
    if (visible) {
      activeCategory.value = 'all'
      selectedDiffId.value = props.comparison?.diffs[0]?.id ?? ''
      detailView.value = 'diff'
      pendingConfirm.value = null
    } else {
      pendingConfirm.value = null
    }
  },
)

watch(
  () => props.comparison,
  (comparison) => {
    if (!comparison) return
    activeCategory.value = 'all'
    selectedDiffId.value = comparison.diffs[0]?.id ?? ''
    detailView.value = 'diff'
  },
)

watch(filteredDiffs, (list) => {
  if (!list.some((item) => item.id === selectedDiffId.value)) {
    selectedDiffId.value = list[0]?.id ?? ''
  }
})

watch(
  [() => props.visible, dialog],
  ([visible]) => {
    if (visible) motion.open()
    else void motion.close()
  },
  { immediate: true, flush: 'post' },
)

function onOutsidePointer(event: PointerEvent) {
  if (!pendingConfirm.value) return
  const target = event.target as Node | null
  if (!target) return
  const activeRoot = pendingConfirm.value === 'restore' ? restoreAnchor.value : uploadAnchor.value
  if (!activeRoot?.contains(target)) pendingConfirm.value = null
}

onMounted(() => document.addEventListener('pointerdown', onOutsidePointer))
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onOutsidePointer)
  motion.dispose()
})

function requestAction(action: ConfirmAction) {
  if (busy.value) return
  if (action === 'restore' && !props.comparison?.hasCloudBackup) return
  pendingConfirm.value = pendingConfirm.value === action ? null : action
}

function cancelActionConfirm() {
  pendingConfirm.value = null
}

function confirmAction(action: ConfirmAction) {
  if (busy.value || pendingConfirm.value !== action) return
  pendingConfirm.value = null
  if (action === 'restore') emit('restore')
  else emit('upload')
}

function closeDialog() {
  if (busy.value) return
  pendingConfirm.value = null
  emit('close')
}

function onDialogCancel() {
  if (pendingConfirm.value) {
    pendingConfirm.value = null
    return
  }
  closeDialog()
}
</script>

<template>
  <Teleport to="body">
    <dialog
      id="cloud-sync-diff-dialog"
      ref="dialog"
      class="ai-dialog cloud-sync-diff-dialog"
      tabindex="-1"
      aria-labelledby="cloud-sync-diff-title"
      aria-describedby="cloud-sync-diff-description"
      @cancel.prevent="onDialogCancel"
    >
      <template v-if="comparison">
        <header class="ai-dialog-heading">
          <div>
            <PhCloudWarning :size="23" aria-hidden="true" />
            <h2 id="cloud-sync-diff-title">检测到本地与云端版本不一致</h2>
          </div>
          <span class="cloud-diff-count-badge">共 {{ comparison.diffCount }} 处不一致</span>
          <button
            type="button"
            class="toolbar-icon-button"
            data-window-close="default"
            aria-label="关闭云端版本对比"
            :disabled="busy"
            @click="closeDialog"
          >
            <PhX :size="16" aria-hidden="true" />
          </button>
        </header>

        <p id="cloud-sync-diff-description" class="ai-dialog-description">
          <template v-if="comparison.hasCloudBackup">
            已自动比对本地与 {{ providerLabel }} 中的最新备份，共发现
            <strong>{{ comparison.diffCount }}</strong> 处不一致。点击左侧条目可查看具体差异，确认后请选择同步方向。
          </template>
          <template v-else>
            已开启 {{ providerLabel }} 云端备份，但云端暂无备份文件，本地共有
            <strong>{{ comparison.diffCount }}</strong> 处未备份内容。可查看详情后选择本地覆盖云端。
          </template>
        </p>

        <div class="cloud-diff-overview">
          <div class="cloud-diff-version-card">
            <span class="cloud-diff-version-label">本地版本</span>
            <strong class="cloud-diff-version-time">{{ formatDateTime(comparison.localModifiedAt) }}</strong>
            <span class="cloud-diff-version-counts">
              日报 {{ comparison.localCounts.journals }} 篇 · 总结 {{ comparison.localCounts.summaries }} 份 · 历史
              {{ comparison.localCounts.history }} 条
            </span>
          </div>
          <div class="cloud-diff-version-card">
            <span class="cloud-diff-version-label">云端版本（{{ providerLabel }}）</span>
            <strong class="cloud-diff-version-time">
              {{ comparison.hasCloudBackup ? formatDateTime(comparison.cloudModifiedAt) : '云端暂无备份' }}
            </strong>
            <span class="cloud-diff-version-counts">
              <template v-if="comparison.cloudCounts">
                日报 {{ comparison.cloudCounts.journals }} 篇 · 总结 {{ comparison.cloudCounts.summaries }} 份 · 历史
                {{ comparison.cloudCounts.history }} 条
              </template>
              <template v-else>尚未上传备份文件</template>
            </span>
          </div>
        </div>

        <div v-if="categoryTabs.length > 2" class="cloud-diff-filters" role="tablist" aria-label="差异分类筛选">
          <button
            v-for="tab in categoryTabs"
            :key="tab.id"
            type="button"
            role="tab"
            class="cloud-diff-filter-pill"
            :class="{ active: activeCategory === tab.id }"
            :aria-selected="activeCategory === tab.id"
            @click="activeCategory = tab.id"
          >
            {{ tab.label }} <span>{{ tab.count }}</span>
          </button>
        </div>

        <div class="cloud-diff-workbench">
          <aside class="cloud-diff-list" aria-label="不一致项目列表">
            <button
              v-for="item in filteredDiffs"
              :key="item.id"
              type="button"
              class="cloud-diff-item"
              :class="{ 'is-selected': selectedItem?.id === item.id }"
              :data-diff-id="item.id"
              @click="selectedDiffId = item.id"
            >
              <div class="cloud-diff-item-head">
                <span class="cloud-diff-category-tag">{{ categoryBadgeLabel(item.category) }}</span>
                <span class="cloud-diff-status-badge" :class="`is-${item.status}`">
                  {{ statusBadgeLabel(item.status) }}
                </span>
              </div>
              <strong class="cloud-diff-item-title">{{ item.title }}</strong>
              <span class="cloud-diff-item-summary">{{ item.summary }}</span>
            </button>
            <p v-if="hasTruncatedList" class="cloud-diff-truncated-hint">
              共 {{ comparison.diffCount }} 处不一致，列表仅展示前 {{ comparison.diffs.length }} 处。
            </p>
          </aside>

          <section class="cloud-diff-detail" aria-label="不一致详情">
            <template v-if="selectedItem">
              <div class="cloud-diff-detail-head">
                <div class="cloud-diff-detail-title-group">
                  <h3>{{ selectedItem.title }}</h3>
                  <span class="cloud-diff-status-badge" :class="`is-${selectedItem.status}`">
                    {{ statusBadgeLabel(selectedItem.status) }}
                  </span>
                </div>
                <div
                  v-if="selectedItem.status === 'modified'"
                  class="cloud-diff-view-tabs"
                  role="radiogroup"
                  aria-label="差异查看方式"
                >
                  <button
                    type="button"
                    role="radio"
                    :aria-checked="detailView === 'diff'"
                    :class="{ active: detailView === 'diff' }"
                    @click="detailView = 'diff'"
                  >
                    逐行对比
                  </button>
                  <button
                    type="button"
                    role="radio"
                    :aria-checked="detailView === 'split'"
                    :class="{ active: detailView === 'split' }"
                    @click="detailView = 'split'"
                  >
                    本地与云端
                  </button>
                </div>
              </div>

              <div
                v-if="selectedItem.localUpdatedAt || selectedItem.cloudUpdatedAt"
                class="cloud-diff-detail-timestamps"
              >
                <span v-if="selectedItem.localUpdatedAt"
                  >本地更新：{{ formatDateTime(selectedItem.localUpdatedAt) }}</span
                >
                <span v-if="selectedItem.cloudUpdatedAt"
                  >云端更新：{{ formatDateTime(selectedItem.cloudUpdatedAt) }}</span
                >
              </div>

              <div
                v-if="selectedItem.status === 'modified' && detailView === 'diff' && lineDiff"
                class="cloud-diff-lines-pane"
              >
                <div class="cloud-diff-legend">
                  <span class="cloud-diff-legend-remove">− 云端版本</span>
                  <span class="cloud-diff-legend-add">+ 本地版本</span>
                </div>
                <div class="cloud-diff-lines-scroll" tabindex="0">
                  <div
                    v-for="(line, index) in lineDiff.lines"
                    :key="index"
                    class="cloud-diff-line"
                    :class="`diff-${line.kind}`"
                  >
                    <span class="cloud-diff-marker" aria-hidden="true">
                      {{ line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : ' ' }}
                    </span>
                    <span class="cloud-diff-text">{{ line.text || ' ' }}</span>
                  </div>
                </div>
              </div>

              <div v-else class="cloud-diff-split-pane" :class="{ 'is-single': selectedItem.status !== 'modified' }">
                <div v-if="selectedItem.localContent !== null" class="cloud-diff-side-card">
                  <div class="cloud-diff-side-head">本地内容</div>
                  <pre class="cloud-diff-side-body" tabindex="0">{{ selectedItem.localContent || '（空内容）' }}</pre>
                </div>
                <div v-if="selectedItem.cloudContent !== null" class="cloud-diff-side-card">
                  <div class="cloud-diff-side-head">云端内容（{{ providerLabel }}）</div>
                  <pre class="cloud-diff-side-body" tabindex="0">{{ selectedItem.cloudContent || '（空内容）' }}</pre>
                </div>
              </div>
            </template>
          </section>
        </div>

        <footer class="cloud-diff-actions">
          <span class="cloud-diff-footer-hint">覆盖操作需二次确认，执行后不可直接撤销。</span>
          <div class="ai-dialog-confirm-actions">
            <md-text-button
              class="dialog-button dialog-button-secondary cloud-diff-later-button"
              data-window-close
              :disabled="busy"
              @click="closeDialog"
            >
              稍后处理
            </md-text-button>

            <div ref="restoreAnchor" class="summary-close-anchor">
              <md-outlined-button
                class="dialog-button cloud-diff-restore-button"
                :aria-expanded="pendingConfirm === 'restore'"
                aria-haspopup="dialog"
                :disabled="busy || !comparison.hasCloudBackup"
                @click="requestAction('restore')"
              >
                <PhCircleNotch
                  v-if="syncingAction === 'restore'"
                  slot="icon"
                  class="spin"
                  :size="14"
                  aria-hidden="true"
                />
                <PhCloudArrowDown v-else slot="icon" :size="15" aria-hidden="true" />
                {{ syncingAction === 'restore' ? '正在覆盖本地…' : '云端覆盖本地' }}
              </md-outlined-button>
              <CloseConfirmPopover
                :open="pendingConfirm === 'restore'"
                anchor="footer"
                placement="top"
                id-prefix="cloud-sync-restore-confirm"
                title="确认用云端覆盖本地？"
                :description="`将使用 ${providerLabel} 中的云端备份覆盖本地数据库，本地不一致的 ${comparison.diffCount} 处内容将被替换且不可直接撤销。`"
                cancel-label="取消"
                confirm-label="确认覆盖本地"
                :danger="true"
                :disabled="busy"
                @cancel="cancelActionConfirm"
                @confirm="confirmAction('restore')"
              />
            </div>

            <div ref="uploadAnchor" class="summary-close-anchor">
              <md-filled-button
                class="dialog-button dialog-button-primary cloud-diff-upload-button"
                :aria-expanded="pendingConfirm === 'upload'"
                aria-haspopup="dialog"
                :disabled="busy"
                @click="requestAction('upload')"
              >
                <PhCircleNotch
                  v-if="syncingAction === 'upload'"
                  slot="icon"
                  class="spin"
                  :size="14"
                  aria-hidden="true"
                />
                <PhCloudArrowUp v-else slot="icon" :size="15" aria-hidden="true" />
                {{ syncingAction === 'upload' ? '正在覆盖云端…' : '本地覆盖云端' }}
              </md-filled-button>
              <CloseConfirmPopover
                :open="pendingConfirm === 'upload'"
                anchor="footer"
                placement="top"
                id-prefix="cloud-sync-upload-confirm"
                title="确认用本地覆盖云端？"
                :description="`将使用当前本地数据库覆盖 ${providerLabel} 中的云端备份，云端不一致的 ${comparison.diffCount} 处内容将被替换且不可直接撤销。`"
                cancel-label="取消"
                confirm-label="确认覆盖云端"
                :danger="true"
                :disabled="busy"
                @cancel="cancelActionConfirm"
                @confirm="confirmAction('upload')"
              />
            </div>
          </div>
        </footer>
      </template>
    </dialog>
  </Teleport>
</template>
