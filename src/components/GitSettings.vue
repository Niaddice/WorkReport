<script setup lang="ts">
import ModuleSettingsSection from './moduleSettings/ModuleSettingsSection.vue'
import { computed, nextTick, ref } from 'vue'
import { isTauri } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { PhCaretRight, PhFolderOpen, PhGitBranch, PhPlus, PhTrash } from '@phosphor-icons/vue'
import GitInstaller from './GitInstaller.vue'
import { pushMessage, watchToast } from '../lib/messages'
import { cloneGitSettings, validateGitSettings, type GitRepository, type GitSettings } from '../lib/useGit'

const props = defineProps<{ modelValue: GitSettings; busy: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: GitSettings] }>()
const root = ref<HTMLElement>()
const advanced = ref<HTMLDetailsElement>()
const installer = ref<InstanceType<typeof GitInstaller>>()
let invalidRepositoryId = ''
const localError = ref('')
const picking = ref(false)
const installing = ref(false)
const formBusy = computed(() => props.busy || picking.value || installing.value)
watchToast(
  () => localError.value,
  (text) => ({ tone: 'error', text }),
  { immediate: true, dismissOnClear: true },
)

function update(patch: Partial<GitSettings>) {
  localError.value = ''
  emit('update:modelValue', { ...cloneGitSettings(props.modelValue), ...patch })
}
function updateRepository(id: string, patch: Partial<GitRepository>) {
  update({
    repositories: props.modelValue.repositories.map((item) => (item.id === id ? { ...item, ...patch } : { ...item })),
  })
}
async function add() {
  const repositoryId = crypto.randomUUID()
  update({
    repositories: [...props.modelValue.repositories, { id: repositoryId, name: '', path: '', author: '', branch: '' }],
  })
  await nextTick()
  openRepository(repositoryId)?.querySelector<HTMLInputElement>('input')?.focus()
}
function openRepository(repositoryId: string) {
  const panel = [...(root.value?.querySelectorAll<HTMLDetailsElement>('[data-repository-id]') ?? [])].find(
    (item) => item.dataset.repositoryId === repositoryId,
  )
  if (panel) panel.open = true
  return panel
}
function focusInvalid() {
  if (localError.value.startsWith('Git 程序')) {
    if (advanced.value) advanced.value.open = true
    advanced.value?.querySelector<HTMLInputElement>('input')?.focus()
  } else openRepository(invalidRepositoryId)?.querySelector<HTMLInputElement>('input')?.focus()
}
async function choose(id: string) {
  if (formBusy.value) return
  if (!isTauri()) {
    localError.value = '请在桌面应用中选择仓库，或直接填写目录绝对路径。'
    return
  }
  picking.value = true
  localError.value = ''
  try {
    const path = await open({ title: '选择本地 Git 仓库', directory: true, multiple: false })
    if (typeof path !== 'string') return
    const repository = props.modelValue.repositories.find((item) => item.id === id)
    if (repository)
      updateRepository(id, { path, name: repository.name || path.split(/[\\/]/).filter(Boolean).at(-1) || 'Git 仓库' })
  } catch (cause) {
    localError.value = `选择仓库失败：${String(cause)}`
  } finally {
    picking.value = false
  }
}
function validate() {
  localError.value = picking.value ? '请先完成仓库目录选择。' : validateGitSettings(props.modelValue)
  if (localError.value) pushMessage({ tone: 'error', text: localError.value })
  if (localError.value && !picking.value) {
    invalidRepositoryId =
      (
        props.modelValue.repositories.find(
          (repository) =>
            !!validateGitSettings({ executable: 'git', repositories: [repository], includeMerges: false }),
        ) ?? props.modelValue.repositories[0]
      )?.id ?? ''
    focusInvalid()
  }
  return !localError.value
}
defineExpose({ validate, focusInvalid })
</script>

<template>
  <div ref="root" class="git-settings">
    <ModuleSettingsSection
      title="本地仓库"
      heading-id="git-repositories-heading"
      description="添加项目仓库，在工作台查看提交历史并提取生成日报。"
    >
      <div class="git-repositories-heading">
        <span
          class="git-hint"
          title="保存时会检查仓库实际目录和远程地址，相同仓库只能添加一次。支持识别同一远程仓库常见的 SSH / HTTPS 地址写法。"
        >
          已添加 {{ modelValue.repositories.length }} / 20
        </span>
        <button
          class="text-action"
          type="button"
          :disabled="formBusy || modelValue.repositories.length >= 20"
          @click="add"
        >
          <PhPlus :size="16" />添加仓库
        </button>
      </div>
      <div v-if="!modelValue.repositories.length" class="settings-empty-card">
        <div class="settings-empty-icon">
          <PhGitBranch :size="24" aria-hidden="true" />
        </div>
        <p class="settings-empty-title">暂未添加本地仓库</p>
        <p class="settings-empty-desc">添加项目仓库后，即可在 Git 工作台中查看提交历史并获取生成日报。</p>
      </div>
      <details
        v-for="(repository, index) in modelValue.repositories"
        :key="repository.id"
        class="git-repository-form"
        :data-repository-id="repository.id"
        :open="modelValue.repositories.length === 1"
      >
        <summary>
          <PhCaretRight :size="16" aria-hidden="true" /><span
            ><strong>{{ repository.name || `仓库 ${index + 1}` }}</strong
            ><small :title="repository.path">{{ repository.path || '尚未选择仓库目录' }}</small></span
          >
        </summary>
        <div class="git-repository-body settings-form-grid">
          <label class="settings-form-item git-field"
            ><span class="settings-form-label">项目名称</span>
            <div class="settings-form-control">
              <input
                :value="repository.name"
                :disabled="formBusy"
                maxlength="100"
                placeholder="例如：客户管理平台"
                @input="updateRepository(repository.id, { name: ($event.target as HTMLInputElement).value })"
              />
            </div>
          </label>
          <div class="settings-form-item">
            <div class="settings-form-label">
              <span>仓库操作</span>
            </div>
            <div class="settings-form-control-inline">
              <button
                class="text-action"
                type="button"
                :aria-label="`删除仓库 ${index + 1}`"
                :disabled="formBusy"
                @click="update({ repositories: modelValue.repositories.filter((item) => item.id !== repository.id) })"
              >
                <PhTrash :size="16" />删除
              </button>
            </div>
          </div>
          <label class="settings-form-item is-full git-field"
            ><span class="settings-form-label">仓库目录</span>
            <div class="settings-form-control">
              <span class="git-path-input"
                ><input
                  :value="repository.path"
                  :disabled="formBusy"
                  placeholder="本地仓库的绝对路径"
                  @input="
                    updateRepository(repository.id, { path: ($event.target as HTMLInputElement).value })
                  " /><button
                  type="button"
                  class="text-action"
                  :disabled="formBusy"
                  :aria-label="`选择仓库 ${index + 1} 的目录`"
                  @click="choose(repository.id)"
                >
                  <PhFolderOpen :size="18" /></button
              ></span>
            </div>
          </label>
        </div>
      </details>
    </ModuleSettingsSection>
    <ModuleSettingsSection
      title="高级设置"
      heading-id="git-advanced-heading"
      description="本机没有 Git 时可一键安装，也可指定程序的安装路径。"
    >
      <details ref="advanced" class="git-advanced" @toggle="advanced?.open && void installer?.detect()">
        <summary>高级设置<span>一键安装 Git · Git 程序路径</span></summary>
        <div class="git-advanced-body settings-form-grid">
          <GitInstaller
            ref="installer"
            class="settings-form-span-full"
            :executable="modelValue.executable"
            :disabled="props.busy || picking"
            @busy="installing = $event"
            @installed="update({ executable: $event })"
          />
          <label class="settings-form-item is-full is-top git-field">
            <span class="settings-form-label">Git 程序</span>
            <div class="settings-form-control">
              <input
                :value="modelValue.executable"
                :disabled="formBusy"
                placeholder="git 或可执行文件绝对路径"
                @input="update({ executable: ($event.target as HTMLInputElement).value })"
              />
              <small>默认使用本机 Git；找不到程序时可填写安装路径。</small>
            </div>
          </label>
        </div>
      </details>
    </ModuleSettingsSection>
  </div>
</template>

<style scoped>
.git-advanced {
  border-top: 1px solid var(--skin-border);
  padding-top: 16px;
}
.git-advanced summary {
  cursor: pointer;
  font-size: var(--text-body);
  padding: 4px 0 12px;
}
.git-advanced summary span {
  margin-left: 10px;
  color: var(--skin-text-muted);
  font-size: var(--text-small);
}
.git-settings {
  display: grid;
  gap: 20px;
}
.git-field {
  min-width: 0;
  color: var(--skin-text);
  font-size: var(--text-body);
}
.git-field:not(.settings-form-item) {
  display: grid;
  gap: 8px;
}
.git-field input:not([type='checkbox']) {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding: 10px 12px;
  border: 1px solid var(--skin-border);
  border-radius: 10px;
  background: var(--skin-surface);
  color: inherit;
  font: inherit;
}
.git-field input:focus-visible {
  outline: 2px solid var(--skin-accent);
  outline-offset: 2px;
}
.git-field small,
.git-hint {
  margin: 0;
  color: var(--skin-text-muted);
  font-size: var(--text-small);
  line-height: 1.7;
}
.git-repositories-heading,
.git-path-input,
.text-action {
  display: flex;
  align-items: center;
  gap: 8px;
}
.git-repositories-heading {
  justify-content: space-between;
}
.git-repositories-heading h4 {
  margin: 0;
  font-size: var(--text-body);
  font-weight: 500;
}
.git-repositories-heading h4 span {
  margin-left: 8px;
  color: var(--skin-text-muted);
  font-size: var(--text-small);
}
.git-repository-form {
  min-width: 0;
  border: 1px solid var(--skin-border);
  border-radius: 14px;
  background: var(--skin-canvas);
}
.git-repository-form > summary {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 16px;
  cursor: pointer;
  list-style: none;
}
.git-repository-form > summary::-webkit-details-marker {
  display: none;
}
.git-repository-form > summary > svg {
  flex-shrink: 0;
  transition: transform var(--motion-fast);
}
.git-repository-form[open] > summary > svg {
  transform: rotate(90deg);
}
.git-repository-form > summary > span {
  display: grid;
  gap: 5px;
  min-width: 0;
}
.git-repository-form summary strong {
  font-size: var(--text-body);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.git-repository-form summary small {
  font-size: var(--text-small);
  color: var(--skin-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.git-repository-form > summary:focus-visible {
  outline: 2px solid var(--skin-accent);
  outline-offset: 2px;
  border-radius: 12px;
}
.git-repository-body {
  display: grid;
  gap: 16px;
  padding: 0 16px 16px;
}
.git-repository-form:not([open]) > .git-repository-body {
  display: none;
}
.git-repository-body > .git-repositories-heading {
  justify-content: space-between;
}
@media (prefers-reduced-motion: reduce) {
  .git-repository-form > summary > svg {
    transition: none;
  }
}
.git-path-input input {
  flex: 1;
}
</style>
