<script setup lang="ts">
import ModuleSettingsSection from './moduleSettings/ModuleSettingsSection.vue'
import { computed, nextTick, ref, useId } from 'vue'
import { isTauri } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { PhCaretRight, PhFolderOpen, PhGitBranch, PhPlus, PhTrash } from '@phosphor-icons/vue'
import SavedGitCredentials from './SavedGitCredentials.vue'
import GithubAuthentication from './GithubAuthentication.vue'
import GitInstaller from './GitInstaller.vue'
import {
  cloneGitSettings,
  COMMIT_PROMPT_PRESETS,
  DEFAULT_GIT_COMMIT_PROMPT,
  validateGitSettings,
  type GitRepository,
  type GitSettings,
} from '../lib/useGit'

const props = defineProps<{ modelValue: GitSettings; busy: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: GitSettings] }>()
const id = useId()
const root = ref<HTMLElement>()
const advanced = ref<HTMLDetailsElement>()
const installer = ref<InstanceType<typeof GitInstaller>>()
let invalidRepositoryId = ''
const localError = ref('')
const picking = ref(false)
const installing = ref(false)
const customPrompt = ref(false)
// Last hand-written prompt, restored when switching back to "自定义". Empty when none was configured.
let savedCustom = ''
const promptValue = computed(() => props.modelValue.commitPrompt ?? DEFAULT_GIT_COMMIT_PROMPT)
const isPreset = (value: string) => COMMIT_PROMPT_PRESETS.some((preset) => preset.prompt === value)
const customActive = computed(() => customPrompt.value || !promptValue.value.trim() || !isPreset(promptValue.value))
function rememberCustom() {
  if (customActive.value) savedCustom = promptValue.value
}
function choosePreset(prompt: string) {
  rememberCustom()
  customPrompt.value = false
  update({ commitPrompt: prompt })
}
async function chooseCustom() {
  if (!customActive.value) update({ commitPrompt: savedCustom })
  customPrompt.value = true
  await nextTick()
  root.value?.querySelector<HTMLTextAreaElement>('textarea')?.focus()
}
function editPrompt(value: string) {
  update({ commitPrompt: value })
  if (customPrompt.value || !value.trim() || !isPreset(value)) savedCustom = value
}
const formBusy = computed(() => props.busy || picking.value || installing.value)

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
  } else if (localError.value.includes('提交说明提示词')) {
    root.value?.querySelector<HTMLTextAreaElement>('textarea')?.focus()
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
      description="添加项目仓库，在工作台切换项目、管理更改与分支。"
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
        <p class="settings-empty-desc">
          添加项目仓库后，即可在 Git 工作台中切换项目、管理更改与分支，并多选提交获取信息或整理工作记录。
        </p>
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
      title="AI 提交说明"
      :heading-id="`${id}-prompt-title`"
      description="使用默认 AI，根据已暂存的更改生成提交说明。"
    >
      <div class="settings-form-grid">
        <div class="settings-form-item is-full is-top git-field git-commit-prompt">
          <div class="settings-form-label">
            <label
              :for="`${id}-commit-prompt`"
              title="使用默认 AI，根据已暂存的更改生成提交说明。最多 2000 字，留空使用默认提示词。"
            >
              提交说明
            </label>
          </div>
          <div class="settings-form-control">
            <div class="git-prompt-heading">
              <div class="git-prompt-presets" role="group" aria-label="提交说明风格预设">
                <button
                  v-for="preset in COMMIT_PROMPT_PRESETS"
                  :key="preset.id"
                  type="button"
                  class="prompt-preset-pill"
                  :class="{ 'is-active': !customActive && promptValue === preset.prompt }"
                  :disabled="formBusy"
                  @click.prevent="choosePreset(preset.prompt)"
                >
                  {{ preset.label }}
                </button>
                <button
                  type="button"
                  class="prompt-preset-pill prompt-custom-pill"
                  :class="{ 'is-active': customActive }"
                  :disabled="formBusy"
                  title="在下方文本框中编写自己的提示词"
                  @click.prevent="chooseCustom"
                >
                  自定义
                </button>
              </div>
              <button
                type="button"
                class="text-action"
                :disabled="formBusy || modelValue.commitPrompt === DEFAULT_GIT_COMMIT_PROMPT"
                @click.prevent="choosePreset(DEFAULT_GIT_COMMIT_PROMPT)"
              >
                恢复默认
              </button>
            </div>
            <textarea
              :id="`${id}-commit-prompt`"
              :value="modelValue.commitPrompt ?? DEFAULT_GIT_COMMIT_PROMPT"
              :disabled="formBusy"
              maxlength="2000"
              rows="5"
              aria-label="Git 提交说明提示词"
              placeholder="留空使用默认提示词"
              @input="editPrompt(($event.target as HTMLTextAreaElement).value)"
            />
            <div class="module-settings-field-footer">
              <small>最多 2000 字，留空使用默认提示词。</small
              ><span class="preference-count"
                >{{ (modelValue.commitPrompt ?? DEFAULT_GIT_COMMIT_PROMPT).length }} / 2000</span
              >
            </div>
          </div>
        </div>
      </div>
    </ModuleSettingsSection>
    <ModuleSettingsSection
      title="认证与凭据"
      heading-id="git-auth-heading"
      description="管理 GitHub 登录和本机保存的 Git 凭据。"
    >
      <GithubAuthentication :disabled="formBusy" />
      <SavedGitCredentials :disabled="formBusy" />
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
    <p v-if="localError" role="alert" class="field-error">{{ localError }}</p>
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
.git-field input:not([type='checkbox']),
.git-field textarea {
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
.git-field textarea {
  resize: vertical;
  line-height: 1.7;
}
.git-field textarea:focus-visible {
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
.git-prompt-heading,
.git-repositories-heading,
.git-path-input,
.text-action {
  display: flex;
  align-items: center;
  gap: 8px;
}
.git-repositories-heading,
.git-prompt-heading {
  justify-content: space-between;
}
.git-prompt-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 4px;
  margin-bottom: 4px;
}
.prompt-preset-pill {
  padding: 3px 9px;
  font-size: var(--text-small);
  border: 1px solid var(--skin-border);
  border-radius: 999px;
  background: var(--skin-canvas);
  color: var(--skin-text-secondary);
  cursor: pointer;
  transition: all var(--motion-fast);
}
.prompt-preset-pill:hover:not(:disabled) {
  border-color: var(--skin-accent);
  color: var(--skin-accent);
}
.prompt-preset-pill.is-active {
  background: var(--skin-accent-soft);
  border-color: var(--skin-accent);
  color: var(--skin-accent);
  font-weight: 500;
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
