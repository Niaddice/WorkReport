<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { PhArrowUUpLeft, PhArrowUUpRight, PhArrowCounterClockwise, PhCopy, PhPlus } from '@phosphor-icons/vue'
import { isTauri } from '@tauri-apps/api/core'
import ContextMenu from './ContextMenu.vue'
import { registerContextEditor } from '../lib/contextMenus'
import { pushMessage, dismissMessage } from '../lib/messages'
import {
  createPromptStyle,
  builtins,
  loadPromptStyles,
  savePromptStyles,
  type PromptKind,
  type PromptStyle,
} from '../lib/promptStyles'
import { historyShortcut, isMacPlatform, type HistoryAction } from '../lib/shortcuts'
import { api } from '../lib/workspace'

const props = defineProps<{ kind: PromptKind; prompt: string; defaultPrompt?: string; configuring: boolean }>()
const emit = defineEmits<{ 'update:prompt': [value: string]; 'save-error': [failed: boolean] }>()
const name = { polish: '润色', summary: '总结', 'excel-content': '内容', 'excel-fill': '填充' }[props.kind]
const excelContent = props.kind === 'excel-content'
const excelFill = props.kind === 'excel-fill'
const limit = excelContent || excelFill ? 6000 : 2000
const fieldId = excelContent
  ? 'excel-session-content-prompt'
  : excelFill
    ? 'excel-session-prompt'
    : props.kind + '-session-prompt'
const promptLabel = excelContent ? '内容生成提示词' : excelFill ? 'Excel 填充提示词' : name + '提示词'
const placeholder = excelContent
  ? '说明如何整理报告正文，留空使用默认内容规则…'
  : excelFill
    ? '说明如何将确认的正文填入工作表、单元格及设置格式…'
    : '输入提示词，描述希望 AI 采用的表达方式和内容要求…'
const library = reactive(loadPromptStyles(props.kind, props.prompt, props.defaultPrompt ?? props.prompt))
const active = computed(() => library.styles.find((style) => style.id === library.selected))
const original = computed(
  () => builtins[props.kind].find((style) => style.id === library.selected)?.prompt ?? library.defaultPrompt,
)
const field = ref<HTMLTextAreaElement>()
const failed = ref(false)
const hint = computed(() => {
  if (failed.value) return '本机保存失败，请复制提示词后再关闭。'
  if (excelFill && !active.value?.prompt.trim()) return '请选择填充风格或输入提示词，再确认填充 Excel。'
  return '修改自动保存到本机，右键标签可重命名或删除。'
})
const undoShortcut = isMacPlatform() ? '⌘Z' : 'Ctrl+Z'
const redoShortcut = isMacPlatform() ? '⇧⌘Z' : 'Ctrl+Shift+Z / Ctrl+Y'
const editing = ref('')
const draftName = ref('')
const menu = shallowRef<{ style: PromptStyle; target: HTMLElement; portal: HTMLElement; x: number; y: number }>()
const menuItems = [
  { id: 'rename', label: '重命名', run: () => rename(menu.value!.style) },
  { id: 'delete', label: '删除', danger: true, run: () => remove(menu.value!.style) },
]
let deletionNotice: number | undefined

function save() {
  failed.value = !savePromptStyles(props.kind, library)
  emit('save-error', failed.value)
}
function select(style: PromptStyle) {
  library.selected = style.id
  emit('update:prompt', style.prompt)
  save()
}
function rename(style: PromptStyle) {
  editing.value = style.id
  draftName.value = style.label
}
const vEditName = {
  mounted(el: HTMLInputElement) {
    el.focus()
    el.select()
  },
}
function finishName(style: PromptStyle) {
  if (editing.value !== style.id) return
  editing.value = ''
  const label = draftName.value.trim()
  if (!label || label === style.label) return
  if (library.styles.some((item) => item.label === label)) {
    pushMessage({ tone: 'warning', text: '已有同名风格，请使用其他名称。' })
    return
  }
  style.label = label
  save()
}
function nameKey(event: KeyboardEvent, style: PromptStyle) {
  if (event.isComposing || event.keyCode === 229 || !['Enter', 'Escape'].includes(event.key)) return
  event.preventDefault()
  event.stopPropagation()
  if (event.key === 'Enter') finishName(style)
  else editing.value = ''
  void nextTick(() => field.value?.focus())
}
function add() {
  const style = createPromptStyle(library)
  library.styles.push(style)
  select(style)
  rename(style)
}
function remove(style: PromptStyle) {
  const index = library.styles.indexOf(style)
  if (index < 0) return
  const wasSelected = library.selected === style.id
  library.styles.splice(index, 1)
  if (wasSelected) {
    library.selected = (library.styles[index] ?? library.styles[index - 1])?.id ?? ''
    emit('update:prompt', active.value?.prompt ?? '')
  }
  save()
  const fallback = library.selected
  if (deletionNotice) dismissMessage(deletionNotice)
  deletionNotice = pushMessage({
    text: `已删除「${style.label}」`,
    actions: [
      {
        label: '撤销',
        run: () => {
          library.styles.splice(index, 0, style)
          if (wasSelected && library.selected === fallback) select(style)
          else save()
        },
      },
    ],
  })
}
function openMenu(event: MouseEvent | KeyboardEvent, style: PromptStyle) {
  const target = event.currentTarget as HTMLElement
  const rect = target.getBoundingClientRect()
  const mouse = event instanceof MouseEvent && (event.clientX || event.clientY)
  menu.value = {
    style,
    target,
    portal: target.closest('dialog') ?? document.body,
    x: mouse ? event.clientX : rect.left,
    y: mouse ? event.clientY : rect.bottom,
  }
}
function closeMenu(restore: boolean) {
  if (restore) menu.value?.target.focus({ preventScroll: true })
  menu.value = undefined
}
function choose(id: string) {
  menuItems.find((item) => item.id === id)?.run()
  closeMenu(false)
}

// 每个标签独立记录编辑，切换风格不会把其他标签的内容撤销到当前提示词。
type Snapshot = { text: string; start: number; end: number }
const histories = reactive(new Map<string, { undo: Snapshot[]; redo: Snapshot[] }>())
const history = computed(() => histories.get(library.selected))
let before: Snapshot | undefined
let lastTyping = 0
watch(
  () => library.selected,
  () => {
    before = undefined
    lastTyping = 0
  },
  { flush: 'sync' },
)
function snapshot(): Snapshot {
  const text = active.value?.prompt ?? ''
  return { text, start: field.value?.selectionStart ?? text.length, end: field.value?.selectionEnd ?? text.length }
}
function apply(value: Snapshot) {
  if (!active.value) return
  active.value.prompt = value.text
  emit('update:prompt', value.text)
  save()
  void nextTick(() => field.value?.setSelectionRange(value.start, value.end))
}
function edit(text: string, caret: number, typing = false) {
  if (!active.value || text === active.value.prompt) return
  const id = library.selected
  if (!histories.has(id)) histories.set(id, { undo: [], redo: [] })
  const stacks = histories.get(id)!
  const now = Date.now()
  if (!typing || !lastTyping || now - lastTyping > 650 || !stacks.undo.length) stacks.undo.push(before ?? snapshot())
  if (stacks.undo.length > 100) stacks.undo.shift()
  stacks.redo.length = 0
  before = undefined
  lastTyping = typing ? now : 0
  apply({ text, start: caret, end: caret })
}
function applyHistory(action: HistoryAction) {
  const stacks = history.value
  const previous = stacks?.[action].pop()
  if (!previous || !stacks) return
  stacks[action === 'undo' ? 'redo' : 'undo'].push(snapshot())
  lastTyping = 0
  before = undefined
  apply(previous)
  field.value?.focus({ preventScroll: true })
}
function onKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || event.target instanceof HTMLInputElement) return
  // 编辑区同时接收 Command 和 Ctrl，兼容外接键盘。
  const action = historyShortcut(event, event.metaKey)
  if (!action) return
  event.preventDefault()
  event.stopPropagation()
  applyHistory(action)
}
function beforeInput(event: InputEvent) {
  if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
    event.preventDefault()
    applyHistory(event.inputType === 'historyUndo' ? 'undo' : 'redo')
  } else if (!event.isComposing) before = snapshot()
}
function onInput(event: Event) {
  const input = event as InputEvent
  if (input.isComposing) return
  const el = event.target as HTMLTextAreaElement
  edit(
    el.value,
    el.selectionStart,
    ['insertText', 'deleteContentBackward', 'deleteContentForward'].includes(input.inputType),
  )
}
async function copy() {
  if (!active.value) return
  try {
    if (isTauri()) await api.copy(active.value.prompt)
    else await navigator.clipboard.writeText(active.value.prompt)
    pushMessage({ tone: 'success', text: '已复制提示词' })
  } catch {
    pushMessage({ tone: 'error', text: '无法复制提示词，请选中文本后手动复制。' })
  }
}
onMounted(() => {
  const text = active.value?.prompt ?? ''
  if (text !== props.prompt) emit('update:prompt', text)
})
watch(field, (element, _previous, cleanup) => {
  if (!element) return
  cleanup(
    registerContextEditor(element, {
      scope: () => library.selected,
      canUndo: () => !!history.value?.undo.length,
      canRedo: () => !!history.value?.redo.length,
      undo: () => applyHistory('undo'),
      redo: () => applyHistory('redo'),
      replace: (text, start, end) => {
        const current = active.value?.prompt ?? ''
        const insertion = text.slice(0, Math.max(0, limit - current.length + end - start))
        edit(current.slice(0, start) + insertion + current.slice(end), start + insertion.length)
      },
    }),
  )
})
function dismissActions() {
  closeMenu(false)
  if (deletionNotice) dismissMessage(deletionNotice)
}
watch(
  () => props.configuring,
  (configuring) => {
    if (!configuring) dismissActions()
  },
)
onBeforeUnmount(dismissActions)
</script>

<template>
  <div v-show="configuring" class="summary-generation-editor prompt-style-editor" @keydown="onKeydown">
    <div class="summary-presets-bar" role="group" :aria-label="name + '风格快选'">
      <span class="summary-presets-label">{{ name }}风格</span>
      <div class="summary-presets-list">
        <template v-for="style in library.styles" :key="style.id">
          <input
            v-if="editing === style.id"
            v-model="draftName"
            v-edit-name
            class="prompt-style-name"
            aria-label="风格名称"
            maxlength="32"
            :style="{ width: Math.max(7, Math.min(20, draftName.length + 2)) + 'em' }"
            @blur="finishName(style)"
            @keydown="nameKey($event, style)"
          />
          <button
            v-else
            type="button"
            class="summary-preset-pill"
            :class="{ active: style.id === library.selected, 'custom-pill': style.label === '自定义' }"
            :aria-pressed="style.id === library.selected"
            aria-haspopup="menu"
            :title="style.label + ' · 右键重命名或删除'"
            @click="select(style)"
            @contextmenu.prevent.stop="openMenu($event, style)"
            @keydown.shift.f10.prevent.stop="openMenu($event, style)"
            @keydown.context-menu.prevent.stop="openMenu($event, style)"
          >
            {{ style.label }}
          </button>
        </template>
        <button
          type="button"
          class="prompt-style-add"
          :aria-label="'添加' + name + '风格'"
          title="添加风格"
          @click="add"
        >
          <PhPlus :size="15" weight="bold" />
        </button>
      </div>
    </div>
    <div class="summary-generation-editor-heading">
      <label :for="fieldId">{{ promptLabel }}</label>
      <div class="prompt-edit-tools" role="group" aria-label="提示词编辑操作">
        <button
          type="button"
          aria-label="撤销"
          :title="'撤销 (' + undoShortcut + ')'"
          :disabled="!history?.undo.length"
          @mousedown.prevent
          @click="applyHistory('undo')"
        >
          <PhArrowUUpLeft :size="16" />
        </button>
        <button
          type="button"
          aria-label="重做"
          :title="'重做 (' + redoShortcut + ')'"
          :disabled="!history?.redo.length"
          @mousedown.prevent
          @click="applyHistory('redo')"
        >
          <PhArrowUUpRight :size="16" />
        </button>
        <button
          type="button"
          aria-label="复制提示词"
          title="复制提示词"
          :disabled="!active?.prompt"
          @mousedown.prevent
          @click="copy"
        >
          <PhCopy :size="16" />
        </button>
        <button
          type="button"
          :class="kind + '-prompt-reset'"
          aria-label="重置提示词"
          title="恢复原始提示词"
          :disabled="!active || active.prompt === original"
          @mousedown.prevent
          @click="edit(original, original.length)"
        >
          <PhArrowCounterClockwise :size="16" />
        </button>
      </div>
    </div>
    <textarea
      :id="fieldId"
      ref="field"
      :key="library.selected"
      :value="active?.prompt ?? ''"
      :maxlength="limit"
      spellcheck="false"
      :disabled="!active"
      :placeholder="active ? placeholder : '点击 + 添加风格'"
      :aria-describedby="fieldId + '-hint'"
      :aria-invalid="(!excelContent && !active?.prompt.trim()) || (active?.prompt.length ?? 0) > limit || undefined"
      @blur="lastTyping = 0"
      @pointerdown="lastTyping = 0"
      @beforeinput="beforeInput"
      @input="onInput"
      @compositionend="onInput"
    />
    <div class="summary-generation-editor-hint">
      <p :id="fieldId + '-hint'" :class="{ 'is-error': failed }" role="status">
        {{ hint }}
      </p>
      <span>{{ active?.prompt.length ?? 0 }} / {{ limit }}</span>
    </div>
    <ContextMenu
      v-if="menu"
      kind="prompt"
      :teleport-to="menu.portal"
      :x="menu.x"
      :y="menu.y"
      :items="menuItems"
      @choose="choose"
      @close="closeMenu"
    />
  </div>
</template>

<style scoped>
.prompt-style-editor {
  gap: 8px;
}
.summary-presets-bar {
  flex-wrap: nowrap;
  align-items: flex-start;
}
.summary-presets-label {
  line-height: 26px;
  margin-right: 2px;
}
.summary-presets-list {
  flex: 1;
  min-width: 0;
  max-height: 94px;
  overflow-y: auto;
  padding: 2px;
}
.summary-preset-pill {
  max-width: 18em;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  cursor: pointer;
}
.prompt-style-name {
  max-width: 100%;
  padding: 3px 9px;
  border: 1px solid var(--skin-accent);
  background: var(--skin-accent-soft);
  color: var(--skin-text);
  font: inherit;
  font-size: var(--text-small);
  line-height: 1.4;
  border-radius: 999px;
  outline: none;
}
.prompt-edit-tools {
  display: inline-flex;
  gap: 2px;
}
.prompt-style-add,
.prompt-edit-tools button {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  color: var(--skin-text-muted);
  background: transparent;
  cursor: pointer;
}
.prompt-style-add {
  width: 24px;
  height: 24px;
  border: 1px dashed var(--skin-outline);
  border-radius: 50%;
}
.prompt-style-add:hover,
.prompt-edit-tools button:enabled:hover {
  color: var(--skin-accent);
  border-color: var(--skin-accent);
  background: var(--skin-accent-soft);
}
.prompt-edit-tools button:disabled {
  opacity: 0.4;
  cursor: default;
}
.is-error {
  color: var(--skin-danger);
}
</style>
