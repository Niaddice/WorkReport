<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import { PhGitBranch, PhWarning } from '@phosphor-icons/vue'
import { createDialogMotion } from '../lib/dialogMotion'

export type GitActionDialogConfig =
  | {
      kind: 'input'
      action: 'createBranch' | 'renameBranch' | 'stash'
      title: string
      description: string
      placeholder: string
      initialValue?: string
      confirmLabel: string
    }
  | {
      kind: 'confirm'
      action: 'discardFile' | 'discardHunk' | 'deleteBranch' | 'dropStash' | 'undoCommit'
      title: string
      description: string
      confirmLabel: string
      danger?: boolean
    }

const props = defineProps<{
  busy?: boolean
}>()

const emit = defineEmits<{
  confirm: [payload: { config: GitActionDialogConfig; inputValue: string }]
  cancel: []
}>()

const dialog = ref<HTMLDialogElement>()
const inputEl = ref<HTMLInputElement>()
const motion = createDialogMotion(() => dialog.value)
const config = ref<GitActionDialogConfig | null>(null)
const inputValue = ref('')
const validationError = ref('')

const isDanger = computed(() => config.value?.kind === 'confirm' && config.value.danger !== false)

async function open(nextConfig: GitActionDialogConfig) {
  config.value = nextConfig
  inputValue.value = nextConfig.kind === 'input' ? (nextConfig.initialValue ?? '') : ''
  validationError.value = ''
  motion.open()
  if (nextConfig.kind === 'input') {
    await nextTick()
    inputEl.value?.focus()
    inputEl.value?.select()
  }
}

function close() {
  return motion.close()
}

function submit() {
  if (!config.value || props.busy) return
  if (
    config.value.kind === 'input' &&
    (config.value.action === 'createBranch' || config.value.action === 'renameBranch')
  ) {
    const trimmed = inputValue.value.trim()
    if (!trimmed) {
      validationError.value = '请输入分支名称'
      return
    }
    if (trimmed.startsWith('-')) {
      validationError.value = '分支名称不能以 - 开头'
      return
    }
  }
  emit('confirm', { config: config.value, inputValue: inputValue.value.trim() })
}

function cancel() {
  if (props.busy) return
  emit('cancel')
  void close()
}

defineExpose({ open, close })
onBeforeUnmount(() => motion.dispose())
</script>

<template>
  <dialog
    ref="dialog"
    tabindex="-1"
    role="dialog"
    aria-modal="true"
    class="confirmation-dialog git-action-dialog"
    aria-labelledby="git-action-dialog-title"
    aria-describedby="git-action-dialog-desc"
    @cancel.prevent="cancel"
  >
    <template v-if="config">
      <div class="dialog-icon" :class="{ 'is-danger': isDanger }">
        <PhWarning v-if="isDanger" :size="24" weight="light" aria-hidden="true" />
        <PhGitBranch v-else :size="24" weight="light" aria-hidden="true" />
      </div>
      <h2 id="git-action-dialog-title">{{ config.title }}</h2>
      <p id="git-action-dialog-desc">{{ config.description }}</p>

      <form v-if="config.kind === 'input'" class="git-dialog-form" @submit.prevent="submit">
        <input
          ref="inputEl"
          v-model="inputValue"
          type="text"
          class="git-dialog-input"
          :placeholder="config.placeholder"
          :disabled="busy"
          :aria-label="config.title"
          @input="validationError = ''"
        />
        <p v-if="validationError" class="git-dialog-error" role="alert">{{ validationError }}</p>
        <div class="dialog-actions">
          <md-text-button
            type="button"
            class="dialog-button dialog-button-secondary"
            data-window-close="default"
            :disabled="busy"
            @click="cancel"
          >
            取消
          </md-text-button>
          <md-filled-button
            type="submit"
            class="dialog-button dialog-button-primary"
            data-window-close
            :disabled="busy"
          >
            {{ busy ? '处理中…' : config.confirmLabel }}
          </md-filled-button>
        </div>
      </form>

      <div v-else class="dialog-actions">
        <md-text-button
          type="button"
          class="dialog-button dialog-button-secondary"
          data-window-close="default"
          :disabled="busy"
          @click="cancel"
        >
          取消
        </md-text-button>
        <md-filled-button
          type="button"
          class="dialog-button"
          :class="isDanger ? 'dialog-button-danger' : 'dialog-button-primary'"
          data-window-close
          :disabled="busy"
          @click="submit"
        >
          {{ busy ? '处理中…' : config.confirmLabel }}
        </md-filled-button>
      </div>
    </template>
  </dialog>
</template>

<style scoped>
.git-action-dialog {
  width: var(--dialog-standard-width);
  max-width: none;
  height: var(--dialog-standard-height);
  padding: 24px 26px 22px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--desktop-radius);
  background: var(--bg-island);
  color: var(--skin-text);
  box-shadow: none;
}
.dialog-icon {
  display: inline-grid;
  place-items: center;
  width: 38px;
  height: 38px;
  margin-bottom: 12px;
  border-radius: var(--desktop-radius);
  background: var(--skin-accent-soft);
  border: 1px solid var(--skin-accent-border);
  color: var(--skin-accent);
}
.dialog-icon.is-danger {
  background: var(--skin-danger-soft);
  border-color: var(--skin-danger-border);
  color: var(--skin-danger);
}
h2 {
  margin: 0 0 6px;
  font-size: var(--text-title);
  font-weight: 600;
  color: var(--skin-text);
}
p {
  margin: 0;
  font-size: var(--text-body);
  line-height: 1.5;
  color: var(--skin-text-secondary);
  overflow-wrap: anywhere;
}
.git-dialog-form {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  margin-top: 14px;
}
.git-dialog-input {
  width: 100%;
  min-height: var(--density-control-height);
  padding: 5px 9px;
  border: 1px solid var(--skin-border);
  border-radius: var(--desktop-control-radius);
  background: var(--skin-surface);
  color: var(--skin-text);
  font-size: var(--text-body);
  box-sizing: border-box;
}
.git-dialog-input:focus-visible {
  outline: 2px solid var(--skin-accent);
  outline-offset: 0;
}
.git-dialog-error {
  margin-top: 6px;
  color: var(--skin-danger);
  font-size: var(--text-small);
}
.dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: auto;
  padding-top: 18px;
}
.dialog-button-danger {
  --md-filled-button-container-color: var(--skin-danger);
  --md-filled-button-label-text-color: var(--skin-on-solid);
}
</style>
