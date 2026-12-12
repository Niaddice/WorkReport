<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  PhArrowUUpLeft,
  PhCaretDown,
  PhCircleNotch,
  PhClock,
  PhPaperPlaneTilt,
  PhSparkle,
  PhStop,
} from '@phosphor-icons/vue'

const props = defineProps<{
  message: string
  amend: boolean
  noVerify?: boolean
  stagedCount: number
  hasConflicts: boolean
  detached: boolean
  hasUpstream: boolean
  hasHeadCommit: boolean
  recentMessages?: string[]
  generatingMessage?: boolean
  aiAvailable?: boolean
  disabled?: boolean
}>()

const emit = defineEmits<{
  'update:message': [value: string]
  'update:amend': [value: boolean]
  'update:noVerify': [value: boolean]
  generateMessage: []
  cancelGenerateMessage: []
  commit: [options: { push: boolean; forceWithLease?: boolean }]
  undoCommit: []
}>()

const historyMenuOpen = ref(false)
const pushMenuOpen = ref(false)
const historyMenuRoot = ref<HTMLDivElement>()
const pushMenuRoot = ref<HTMLDivElement>()

const canCommit = computed(() => {
  if (props.disabled || props.generatingMessage || props.detached || props.hasConflicts) return false
  if (!props.message.trim()) return false
  return props.amend ? props.hasHeadCommit : props.stagedCount > 0
})

const canGenerateAi = computed(() => {
  if (props.disabled || props.hasConflicts || props.stagedCount === 0) return false
  return props.aiAvailable !== false
})

const firstLineLength = computed(() => (props.message.split('\n')[0] ?? '').length)
const totalLength = computed(() => props.message.length)

const statusHint = computed(() => {
  if (props.detached) return '当前处于分离 HEAD，请先切换或创建分支'
  if (props.hasConflicts) return '请先解决冲突并暂存文件'
  if (props.amend) return '将修改并入上一次提交'
  if (props.stagedCount > 0) return `已暂存 ${props.stagedCount} 个文件`
  return '请先勾选暂存要提交的更改'
})

function onToggleAmend(event: Event) {
  emit('update:amend', (event.target as HTMLInputElement).checked)
}

function onToggleNoVerify(event: Event) {
  emit('update:noVerify', (event.target as HTMLInputElement).checked)
}

function pickHistoryMessage(text: string) {
  emit('update:message', text)
  historyMenuOpen.value = false
}

function selectPushOption(forceWithLease: boolean) {
  pushMenuOpen.value = false
  emit('commit', { push: true, forceWithLease })
}

function onKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && canCommit.value) {
    event.preventDefault()
    emit('commit', { push: false })
  }
}

function onOutsidePointer(event: PointerEvent) {
  const path = event.composedPath()
  if (historyMenuOpen.value && historyMenuRoot.value && !path.includes(historyMenuRoot.value)) {
    historyMenuOpen.value = false
  }
  if (pushMenuOpen.value && pushMenuRoot.value && !path.includes(pushMenuRoot.value)) {
    pushMenuOpen.value = false
  }
}

onMounted(() => document.addEventListener('pointerdown', onOutsidePointer, true))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onOutsidePointer, true))
</script>

<template>
  <section class="git-commit-panel" aria-label="提交更改">
    <div class="commit-panel-toolbar">
      <div class="commit-toggles">
        <label class="commit-check-toggle" :class="{ disabled: disabled || !hasHeadCommit }">
          <input type="checkbox" :checked="amend" :disabled="disabled || !hasHeadCommit" @change="onToggleAmend" />
          <span>Amend</span>
        </label>
        <label class="commit-check-toggle" :class="{ disabled }" title="提交时跳过 Git Hooks (--no-verify)">
          <input type="checkbox" :checked="!!noVerify" :disabled="disabled" @change="onToggleNoVerify" />
          <span>跳过钩子</span>
        </label>
      </div>

      <div class="commit-toolbar-right">
        <div ref="historyMenuRoot" class="commit-dropdown-wrap">
          <button
            type="button"
            class="commit-tool-btn"
            title="从历史提交说明中填充"
            aria-label="历史提交说明"
            :aria-expanded="historyMenuOpen"
            :disabled="disabled || !recentMessages?.length"
            @click="historyMenuOpen = !historyMenuOpen"
          >
            <PhClock :size="13" aria-hidden="true" />
          </button>
          <div v-if="historyMenuOpen && recentMessages?.length" class="commit-float-menu" role="menu">
            <div class="float-menu-header">最近提交说明</div>
            <button
              v-for="(item, index) in recentMessages"
              :key="index"
              type="button"
              class="float-menu-item"
              role="menuitem"
              :title="item"
              @click="pickHistoryMessage(item)"
            >
              {{ item.split('\n')[0] }}
            </button>
          </div>
        </div>

        <button
          type="button"
          class="commit-tool-btn"
          title="撤回上一次提交（保留更改到暂存区）"
          aria-label="撤回上次提交"
          :disabled="disabled || !hasHeadCommit || detached || hasConflicts"
          @click="emit('undoCommit')"
        >
          <PhArrowUUpLeft :size="13" aria-hidden="true" />
          <span>撤回</span>
        </button>

        <button
          v-if="generatingMessage"
          type="button"
          class="commit-tool-btn is-generating"
          title="停止生成提交说明"
          aria-label="停止生成提交说明"
          @click="emit('cancelGenerateMessage')"
        >
          <PhCircleNotch :size="13" class="spin" aria-hidden="true" />
          <PhStop :size="12" aria-hidden="true" />
          <span>停止</span>
        </button>
        <button
          v-else
          type="button"
          class="commit-tool-btn is-ai"
          :title="
            aiAvailable === false
              ? '请先在 AI 设置中配置可用模型'
              : stagedCount === 0
                ? '请先暂存修改后生成提交说明'
                : '根据暂存区差异生成提交说明'
          "
          aria-label="AI 生成提交说明"
          :disabled="!canGenerateAi"
          @click="emit('generateMessage')"
        >
          <PhSparkle :size="13" aria-hidden="true" />
          <span>AI 生成</span>
        </button>
      </div>
    </div>

    <div class="commit-editor-wrap">
      <textarea
        class="commit-message-input"
        :value="message"
        :disabled="disabled"
        rows="4"
        aria-label="Git 提交说明"
        placeholder="输入提交说明（⌘ / Ctrl + Enter 提交）…"
        @input="emit('update:message', ($event.target as HTMLTextAreaElement).value)"
        @keydown="onKeydown"
      />
      <div class="commit-char-counter" :class="{ warn: firstLineLength > 72 }">
        <span>首行 {{ firstLineLength }} / 共 {{ totalLength }} 字符</span>
      </div>
    </div>

    <div class="commit-panel-footer">
      <span class="commit-status-hint" :class="{ warn: detached || hasConflicts }">{{ statusHint }}</span>
      <div class="commit-actions">
        <button
          type="button"
          class="commit-primary-btn"
          :disabled="!canCommit"
          @click="emit('commit', { push: false })"
        >
          {{ amend ? '修改提交' : '提交' }}
        </button>
        <div v-if="hasUpstream" ref="pushMenuRoot" class="commit-split-button">
          <button
            type="button"
            class="commit-secondary-btn split-main"
            :disabled="!canCommit"
            title="提交并推送到远端上游分支"
            @click="emit('commit', { push: true })"
          >
            <PhPaperPlaneTilt :size="13" aria-hidden="true" />
            <span>提交并推送</span>
          </button>
          <button
            type="button"
            class="commit-secondary-btn split-arrow"
            aria-label="更多提交并推送选项"
            :aria-expanded="pushMenuOpen"
            :disabled="!canCommit"
            @click="pushMenuOpen = !pushMenuOpen"
          >
            <PhCaretDown :size="11" aria-hidden="true" />
          </button>
          <div v-if="pushMenuOpen" class="commit-float-menu align-right" role="menu">
            <button type="button" class="float-menu-item" role="menuitem" @click="selectPushOption(false)">
              Commit and Push
            </button>
            <button type="button" class="float-menu-item" role="menuitem" @click="selectPushOption(true)">
              Commit &amp; Force Push (--force-with-lease)
            </button>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.git-commit-panel {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-toolwindow);
}
.commit-panel-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 5px 8px;
  border-bottom: 1px solid var(--border-subtle);
}
.commit-toggles {
  display: flex;
  align-items: center;
  gap: 8px;
}
.commit-check-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--text-small);
  color: var(--skin-text-body);
  cursor: pointer;
  user-select: none;
}
.commit-check-toggle.disabled {
  opacity: 0.45;
  cursor: default;
}
.commit-check-toggle input {
  width: 14px;
  height: 14px;
  margin: 0;
  accent-color: var(--skin-accent);
  cursor: pointer;
}
.commit-toolbar-right {
  display: flex;
  align-items: center;
  gap: 3px;
}
.commit-dropdown-wrap,
.commit-split-button {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.commit-tool-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  min-height: 22px;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--skin-text-secondary);
  font: inherit;
  font-size: var(--text-caption);
  cursor: pointer;
}
.commit-tool-btn:hover:not(:disabled) {
  background: var(--desktop-hover);
  color: var(--skin-accent);
}
.commit-tool-btn.is-ai:not(:disabled) {
  color: var(--skin-accent);
}
.commit-tool-btn.is-generating {
  background: var(--skin-accent-soft);
  color: var(--skin-accent);
}
.commit-tool-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.commit-editor-wrap {
  position: relative;
  background: var(--bg-island);
}
.commit-message-input {
  width: 100%;
  min-height: 76px;
  max-height: 180px;
  resize: vertical;
  border: 0;
  padding: 8px 10px 22px;
  background: transparent;
  color: var(--skin-text);
  font: inherit;
  font-size: var(--text-body);
  line-height: 1.5;
  outline: none;
  box-sizing: border-box;
  display: block;
}
.commit-message-input:focus {
  box-shadow: inset 2px 0 0 var(--skin-accent);
}
.commit-message-input::placeholder {
  color: var(--skin-text-faint);
}
.commit-char-counter {
  position: absolute;
  right: 8px;
  bottom: 4px;
  pointer-events: none;
  font-size: var(--text-micro);
  color: var(--skin-text-faint);
}
.commit-char-counter.warn {
  color: var(--skin-warning);
}
.commit-panel-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 8px;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-toolwindow);
}
.commit-status-hint {
  font-size: var(--text-caption);
  color: var(--skin-text-muted);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.commit-status-hint.warn {
  color: var(--skin-warning);
}
.commit-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
.commit-secondary-btn,
.commit-primary-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: var(--density-control-height);
  min-height: var(--density-control-height);
  padding: 0 11px;
  border-radius: var(--desktop-control-radius);
  font: inherit;
  font-size: var(--text-small);
  font-weight: 500;
  cursor: pointer;
}
.commit-secondary-btn {
  border: 1px solid var(--border-subtle);
  background: var(--bg-island);
  color: var(--skin-text-body);
}
.commit-secondary-btn.split-main {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
  padding-right: 8px;
}
.commit-secondary-btn.split-arrow {
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
  border-left: 0;
  padding: 0 5px;
}
.commit-secondary-btn:hover:not(:disabled) {
  border-color: var(--skin-accent-border);
  color: var(--skin-accent);
}
.commit-primary-btn {
  border: 1px solid var(--skin-accent-fill);
  background: var(--skin-accent-fill);
  color: var(--skin-on-accent);
}
.commit-primary-btn:hover:not(:disabled) {
  border-color: var(--skin-accent-fill-hover);
  background: var(--skin-accent-fill-hover);
}
.commit-secondary-btn:disabled,
.commit-primary-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.commit-float-menu {
  position: absolute;
  bottom: calc(100% + 4px);
  left: 0;
  z-index: 60;
  min-width: 220px;
  max-width: 280px;
  max-height: 220px;
  overflow-y: auto;
  padding: 4px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--desktop-control-radius);
  background: var(--bg-island);
  box-shadow: 0 6px 18px color-mix(in srgb, var(--skin-text) 16%, transparent);
}
.commit-float-menu.align-right {
  left: auto;
  right: 0;
}
.float-menu-header {
  padding: 3px 8px;
  font-size: var(--text-micro);
  color: var(--skin-text-muted);
}
.float-menu-item {
  display: block;
  width: 100%;
  padding: 5px 8px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--skin-text-body);
  font: inherit;
  font-size: var(--text-caption);
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.float-menu-item:hover {
  background: var(--bg-selection-active);
  color: var(--skin-accent-strong);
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
