<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { isTauri } from '@tauri-apps/api/core'
import { PhBroom, PhCloudArrowUp, PhEye, PhEyeSlash, PhWarning } from '@phosphor-icons/vue'
import SettingHint from './SettingHint.vue'
import { createDialogMotion } from '../lib/dialogMotion'
import {
  bytesToHistoryLimitStep,
  cloneDatabaseSettings,
  databaseApi,
  formatHistoryLimitBytes,
  formatStorageBytes,
  historyLimitStepToBytes,
  validateDatabaseSettings,
  validateDropboxPath,
  validateGithubPath,
  validateGithubRepo,
  validateWebdavUrl,
  type CloudBackupProbe,
  type CloudBackupProvider,
  type DatabaseSettings,
  type ICloudStatus,
} from '../lib/database'
import { summaryApi, type SummaryStorageStats } from '../lib/summary'
import { pushMessage } from '../lib/messages'

const props = defineProps<{
  modelValue: DatabaseSettings
  busy: boolean
}>()
const emit = defineEmits<{
  'update:modelValue': [settings: DatabaseSettings]
  restored: []
}>()

const CLOUD_PROVIDER_OPTIONS: { id: CloudBackupProvider; label: string }[] = [
  { id: 'icloud', label: 'iCloud' },
  { id: 'webdav', label: 'WebDAV' },
  { id: 'dropbox', label: 'Dropbox' },
  { id: 'github', label: 'GitHub' },
]

const draft = computed(() => props.modelValue)
const icloudLoading = ref(false)
const icloudStatus = ref<ICloudStatus | null>(null)
const showWebdavPassword = ref(false)
const showDropboxToken = ref(false)
const showGithubToken = ref(false)
const checkingCloud = ref(false)
const syncingAction = ref<'' | 'restore' | 'upload'>('')
const cloudError = ref('')
const syncError = ref('')
const storageStats = ref<SummaryStorageStats | null>(null)
const loadingStats = ref(false)
const cleaningOldest = ref(false)
const pendingProbe = ref<CloudBackupProbe | null>(null)
const pendingCandidate = ref<DatabaseSettings | null>(null)
const syncDialog = ref<HTMLDialogElement>()
const syncMotion = createDialogMotion(() => syncDialog.value)

const formBusy = computed(() => props.busy || checkingCloud.value || syncingAction.value !== '' || cleaningOldest.value)
const historyLimitStep = computed(() => bytesToHistoryLimitStep(draft.value.historyLimitBytes))
const historyLimitLabel = computed(() => formatHistoryLimitBytes(draft.value.historyLimitBytes))
const storageUsagePercent = computed(() => {
  const stats = storageStats.value
  if (!stats || !stats.limitBytes) return 0
  return Math.min(100, Math.round((stats.usedBytes / stats.limitBytes) * 100))
})
let mounted = true
let statsToken = 0

function onHistoryLimitInput(event: Event) {
  const step = Number((event.target as HTMLInputElement).value)
  update({ historyLimitBytes: historyLimitStepToBytes(step) })
}

async function refreshStorageStats() {
  if (!isTauri()) {
    storageStats.value = null
    return
  }
  const token = ++statsToken
  loadingStats.value = true
  try {
    const stats = await summaryApi.storageStats(draft.value.historyLimitBytes)
    if (mounted && token === statsToken && stats) {
      storageStats.value = stats
    }
  } catch {
    if (mounted && token === statsToken) {
      storageStats.value = null
    }
  } finally {
    if (mounted && token === statsToken) loadingStats.value = false
  }
}

async function cleanupOldestSummaries() {
  if (formBusy.value || !isTauri()) return
  cleaningOldest.value = true
  try {
    const res = await summaryApi.cleanupOldest(draft.value.historyLimitBytes)
    if (!mounted) return
    storageStats.value = res.stats
    if (res.deletedCount > 0) {
      pushMessage({
        tone: 'success',
        text: `已清理 ${res.deletedCount} 条最久的历史总结数据，释放 ${formatStorageBytes(res.freedBytes)} 空间。`,
      })
    } else {
      pushMessage({ tone: 'info', text: '暂无可清理的历史总结数据。' })
    }
  } catch (cause) {
    pushMessage({ tone: 'error', text: `清理历史总结失败：${String(cause)}` })
  } finally {
    if (mounted) cleaningOldest.value = false
  }
}

function update(value: Partial<DatabaseSettings>) {
  if (formBusy.value) return
  cloudError.value = ''
  emit('update:modelValue', cloneDatabaseSettings({ ...draft.value, ...value }))
}

function providerLabel(provider: CloudBackupProvider): string {
  switch (provider) {
    case 'webdav':
      return 'WebDAV'
    case 'dropbox':
      return 'Dropbox'
    case 'github':
      return 'GitHub 仓库'
    default:
      return 'iCloud Drive'
  }
}

function formatDateTime(ms: number | null): string {
  if (!ms || !Number.isFinite(ms)) return '暂无记录'
  return dayjs(ms).format('YYYY-MM-DD HH:mm:ss')
}

async function refreshIcloudStatus() {
  if (!isTauri()) {
    icloudStatus.value = null
    return
  }
  icloudLoading.value = true
  try {
    const status = await databaseApi.icloudStatus(cloneDatabaseSettings(draft.value))
    if (mounted) {
      icloudStatus.value = status ?? null
    }
  } catch {
    if (mounted) {
      icloudStatus.value = null
    }
  } finally {
    if (mounted) icloudLoading.value = false
  }
}

onMounted(() => {
  void refreshIcloudStatus()
  void refreshStorageStats()
})
watch(
  () => draft.value.historyLimitBytes,
  () => {
    void refreshStorageStats()
  },
)
onBeforeUnmount(() => {
  mounted = false
  syncMotion.dispose()
})

async function runCloudInspection(candidate: DatabaseSettings) {
  if (!isTauri()) {
    cloudError.value = '请在桌面应用中检测与同步云端备份。'
    return
  }
  if (candidate.cloudBackupProvider === 'webdav') {
    const urlError = validateWebdavUrl(candidate.webdavUrl)
    if (urlError) {
      cloudError.value = urlError
      return
    }
  } else if (candidate.cloudBackupProvider === 'dropbox') {
    if (!candidate.dropboxAccessToken.trim()) {
      cloudError.value = '请先填写有效的 Dropbox Access Token。'
      return
    }
    const pathErr = validateDropboxPath(candidate.dropboxPath)
    if (pathErr) {
      cloudError.value = pathErr
      return
    }
  } else if (candidate.cloudBackupProvider === 'github') {
    const repoErr = validateGithubRepo(candidate.githubRepo)
    if (repoErr) {
      cloudError.value = repoErr
      return
    }
    const pathErr = validateGithubPath(candidate.githubPath)
    if (pathErr) {
      cloudError.value = pathErr
      return
    }
  }
  checkingCloud.value = true
  cloudError.value = ''
  try {
    const probe = await databaseApi.inspectCloudBackup(candidate)
    if (!mounted) return
    if (!probe.ready) {
      cloudError.value = probe.reason || `${providerLabel(probe.provider)} 当前不可用。`
      return
    }
    if (probe.hasCloudBackup) {
      pendingProbe.value = probe
      pendingCandidate.value = cloneDatabaseSettings({ ...candidate, cloudBackupEnabled: true })
      syncError.value = ''
      syncMotion.open()
      return
    }
    const uploaded = await databaseApi.backupToCloud(cloneDatabaseSettings({ ...candidate, cloudBackupEnabled: true }))
    if (!mounted) return
    emit('update:modelValue', cloneDatabaseSettings({ ...candidate, cloudBackupEnabled: true }))
    pushMessage({
      tone: 'success',
      text: `${providerLabel(uploaded.provider)} 暂无云端备份，已开启云端备份并自动上传本地数据库。`,
    })
  } catch (cause) {
    if (mounted) {
      cloudError.value = `检测云端备份失败：${String(cause)}`
    }
  } finally {
    if (mounted) checkingCloud.value = false
  }
}

async function onToggleCloudBackup() {
  if (formBusy.value) return
  if (draft.value.cloudBackupEnabled) {
    update({ cloudBackupEnabled: false })
    return
  }
  const candidate = cloneDatabaseSettings({ ...draft.value, cloudBackupEnabled: true })
  await runCloudInspection(candidate)
}

async function selectProvider(provider: CloudBackupProvider) {
  if (formBusy.value || provider === draft.value.cloudBackupProvider) return
  const next = cloneDatabaseSettings({ ...draft.value, cloudBackupProvider: provider })
  cloudError.value = ''
  emit('update:modelValue', next)
  const canInspect =
    provider === 'icloud' ||
    (provider === 'webdav' && Boolean(next.webdavUrl.trim())) ||
    (provider === 'dropbox' && Boolean(next.dropboxAccessToken.trim())) ||
    (provider === 'github' && Boolean(next.githubRepo.trim()))
  if (next.cloudBackupEnabled && canInspect) {
    await runCloudInspection(next)
  }
}

async function checkCloudBackup() {
  if (formBusy.value) return
  const candidate = cloneDatabaseSettings({ ...draft.value, cloudBackupEnabled: true })
  await runCloudInspection(candidate)
}

async function cancelSyncDialog() {
  if (syncingAction.value) return
  pendingProbe.value = null
  pendingCandidate.value = null
  syncError.value = ''
  await syncMotion.close()
}

async function confirmUseCloudOverwriteLocal() {
  const candidate = pendingCandidate.value
  if (!candidate || syncingAction.value) return
  syncingAction.value = 'restore'
  syncError.value = ''
  try {
    const result = await databaseApi.restoreFromCloud(candidate)
    await syncMotion.close()
    pendingProbe.value = null
    pendingCandidate.value = null
    emit('update:modelValue', cloneDatabaseSettings({ ...candidate, cloudBackupEnabled: true }))
    emit('restored')
    void refreshStorageStats()
    pushMessage({
      tone: 'success',
      text: `已从 ${providerLabel(result.provider)} 恢复备份覆盖本地（日报 ${result.counts.journals} 篇 · 总结 ${result.counts.summaries} 份 · 历史 ${result.counts.history} 条）。`,
    })
  } catch (cause) {
    syncError.value = `从云端覆盖本地失败：${String(cause)}`
  } finally {
    syncingAction.value = ''
  }
}

async function confirmUseLocalOverwriteCloud() {
  const candidate = pendingCandidate.value
  if (!candidate || syncingAction.value) return
  syncingAction.value = 'upload'
  syncError.value = ''
  try {
    const result = await databaseApi.backupToCloud(candidate)
    await syncMotion.close()
    pendingProbe.value = null
    pendingCandidate.value = null
    emit('update:modelValue', cloneDatabaseSettings({ ...candidate, cloudBackupEnabled: true }))
    pushMessage({
      tone: 'success',
      text: `已将本地数据库备份覆盖到 ${providerLabel(result.provider)}（日报 ${result.counts.journals} 篇 · 总结 ${result.counts.summaries} 份 · 历史 ${result.counts.history} 条）。`,
    })
  } catch (cause) {
    syncError.value = `本地覆盖云端失败：${String(cause)}`
  } finally {
    syncingAction.value = ''
  }
}

function validate(): boolean {
  const err = validateDatabaseSettings(draft.value)
  cloudError.value = err
  return !err
}

defineExpose({ validate, refreshStorageStats })
</script>

<template>
  <div class="database-settings">
    <div class="database-settings-fields settings-form-grid">
      <div class="settings-form-item is-top">
        <div class="settings-form-label">
          <span id="database-cloud-label">云端备份</span>
          <SettingHint
            text="开启后将在检测云端备份状态并确认同步方向后，在数据写入时自动备份本地 SQLite 数据库至所选云端。"
          />
        </div>
        <div class="settings-form-control">
          <div class="settings-form-control-inline">
            <button
              id="database-cloud-toggle"
              type="button"
              role="switch"
              class="excel-enable-switch"
              :aria-checked="draft.cloudBackupEnabled"
              aria-labelledby="database-cloud-label"
              :disabled="formBusy"
              @click="onToggleCloudBackup"
            >
              <span></span>
            </button>
            <span class="field-hint">{{
              checkingCloud ? '正在检测云端备份…' : draft.cloudBackupEnabled ? '已开启' : '已关闭'
            }}</span>
          </div>
          <p
            v-if="draft.cloudBackupProvider === 'icloud' && icloudStatus && !icloudStatus.ready && icloudStatus.reason"
            class="field-hint"
          >
            {{ icloudStatus.reason }}
          </p>
          <p v-else-if="draft.cloudBackupProvider === 'icloud' && !icloudLoading" class="field-hint">
            {{
              draft.cloudBackupEnabled
                ? '数据写入时自动备份 SQLite 数据库至 iCloud Drive'
                : '开启后自动检测 iCloud Drive 备份状态并同步'
            }}
          </p>
          <p v-else-if="draft.cloudBackupProvider === 'webdav'" class="field-hint">
            {{
              draft.cloudBackupEnabled
                ? '数据写入时自动上传 SQLite 快照至 WebDAV 服务器'
                : '请配置下方 WebDAV 地址与账号信息后开启云端备份'
            }}
          </p>
          <p v-else-if="draft.cloudBackupProvider === 'dropbox'" class="field-hint">
            {{
              draft.cloudBackupEnabled
                ? '数据写入时自动上传 SQLite 快照至 Dropbox'
                : '请配置下方 Dropbox Access Token 后开启云端备份'
            }}
          </p>
          <p v-else-if="draft.cloudBackupProvider === 'github'" class="field-hint">
            {{
              draft.cloudBackupEnabled
                ? '数据写入时自动提交 SQLite 快照至指定 GitHub 仓库'
                : '请配置下方 GitHub 仓库后开启云端备份'
            }}
          </p>
        </div>
      </div>

      <div class="settings-form-item">
        <div class="settings-form-label">
          <span id="database-cloud-provider-label">备份方式</span>
          <SettingHint
            text="支持使用 macOS iCloud Drive、WebDAV 服务器、Dropbox 或 GitHub 仓库保存 SQLite 数据库备份。"
          />
        </div>
        <div class="settings-form-control">
          <div
            class="appearance-rail-actions cloud-provider-actions"
            role="group"
            aria-labelledby="database-cloud-provider-label"
          >
            <button
              v-for="option in CLOUD_PROVIDER_OPTIONS"
              :key="option.id"
              type="button"
              class="appearance-rail-option"
              :class="{ 'is-active': draft.cloudBackupProvider === option.id }"
              :aria-pressed="draft.cloudBackupProvider === option.id"
              :disabled="formBusy"
              @click="selectProvider(option.id)"
            >
              {{ option.label }}
            </button>
          </div>
        </div>
      </div>

      <template v-if="draft.cloudBackupProvider === 'webdav'">
        <div class="settings-form-item is-full">
          <div class="settings-form-label">
            <label for="database-webdav-url">WebDAV 地址</label>
            <SettingHint text="填写用于存放备份文件的 WebDAV 目录 URL，例如 https://dav.example.com/dav/WorkReport。" />
          </div>
          <div class="settings-form-control">
            <input
              id="database-webdav-url"
              :value="draft.webdavUrl"
              :disabled="formBusy"
              type="url"
              placeholder="https://dav.example.com/dav/WorkReport"
              spellcheck="false"
              autocomplete="off"
              @input="update({ webdavUrl: ($event.target as HTMLInputElement).value })"
            />
          </div>
        </div>

        <div class="settings-form-item">
          <div class="settings-form-label">
            <label for="database-webdav-username">用户名</label>
          </div>
          <div class="settings-form-control">
            <input
              id="database-webdav-username"
              :value="draft.webdavUsername"
              :disabled="formBusy"
              type="text"
              placeholder="WebDAV 账号（可选）"
              spellcheck="false"
              autocomplete="off"
              @input="update({ webdavUsername: ($event.target as HTMLInputElement).value })"
            />
          </div>
        </div>

        <div class="settings-form-item">
          <div class="settings-form-label">
            <label for="database-webdav-password">密码</label>
          </div>
          <div class="settings-form-control">
            <div class="setting-secret-input-wrap">
              <input
                id="database-webdav-password"
                :value="draft.webdavPassword"
                :disabled="formBusy"
                :type="showWebdavPassword ? 'text' : 'password'"
                placeholder="WebDAV 密码 / 应用专用密码"
                spellcheck="false"
                autocomplete="new-password"
                @input="update({ webdavPassword: ($event.target as HTMLInputElement).value })"
              />
              <div class="setting-secret-actions">
                <button
                  type="button"
                  class="secret-action-btn"
                  :title="showWebdavPassword ? '隐藏密码' : '显示密码'"
                  :aria-label="showWebdavPassword ? '隐藏密码' : '显示密码'"
                  :disabled="formBusy"
                  @click="showWebdavPassword = !showWebdavPassword"
                >
                  <PhEyeSlash v-if="showWebdavPassword" :size="14" aria-hidden="true" />
                  <PhEye v-else :size="14" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>

        <div class="settings-form-item">
          <div class="settings-form-label">
            <span>云端状态检测</span>
          </div>
          <div class="settings-form-control-inline">
            <button
              type="button"
              class="settings-action-button"
              :disabled="formBusy || !draft.webdavUrl.trim()"
              @click="checkCloudBackup"
            >
              <PhCloudArrowUp :size="15" aria-hidden="true" />
              <span>{{ checkingCloud ? '检测中…' : '检测云端备份' }}</span>
            </button>
          </div>
        </div>
      </template>

      <template v-else-if="draft.cloudBackupProvider === 'dropbox'">
        <div class="settings-form-item is-full">
          <div class="settings-form-label">
            <label for="database-dropbox-token">Access Token</label>
            <SettingHint
              text="填写在 Dropbox App Console 生成的 Access Token（需勾选 files.metadata.read、files.content.read 与 files.content.write 权限）。"
            />
          </div>
          <div class="settings-form-control">
            <div class="setting-secret-input-wrap">
              <input
                id="database-dropbox-token"
                :value="draft.dropboxAccessToken"
                :disabled="formBusy"
                :type="showDropboxToken ? 'text' : 'password'"
                placeholder="Dropbox OAuth Access Token"
                spellcheck="false"
                autocomplete="new-password"
                @input="update({ dropboxAccessToken: ($event.target as HTMLInputElement).value })"
              />
              <div class="setting-secret-actions">
                <button
                  type="button"
                  class="secret-action-btn"
                  :title="showDropboxToken ? '隐藏令牌' : '显示令牌'"
                  :aria-label="showDropboxToken ? '隐藏令牌' : '显示令牌'"
                  :disabled="formBusy"
                  @click="showDropboxToken = !showDropboxToken"
                >
                  <PhEyeSlash v-if="showDropboxToken" :size="14" aria-hidden="true" />
                  <PhEye v-else :size="14" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>

        <div class="settings-form-item">
          <div class="settings-form-label">
            <label for="database-dropbox-path">备份目录</label>
            <SettingHint
              text="Dropbox 中的目标文件夹路径，默认 /WorkReport；应用会在该目录下保存 workreport-backup.sqlite。"
            />
          </div>
          <div class="settings-form-control">
            <input
              id="database-dropbox-path"
              :value="draft.dropboxPath"
              :disabled="formBusy"
              type="text"
              placeholder="/WorkReport"
              spellcheck="false"
              autocomplete="off"
              @input="update({ dropboxPath: ($event.target as HTMLInputElement).value })"
            />
          </div>
        </div>

        <div class="settings-form-item">
          <div class="settings-form-label">
            <span>云端状态检测</span>
          </div>
          <div class="settings-form-control-inline">
            <button
              type="button"
              class="settings-action-button"
              :disabled="formBusy || !draft.dropboxAccessToken.trim()"
              @click="checkCloudBackup"
            >
              <PhCloudArrowUp :size="15" aria-hidden="true" />
              <span>{{ checkingCloud ? '检测中…' : '检测云端备份' }}</span>
            </button>
          </div>
        </div>
      </template>

      <template v-else-if="draft.cloudBackupProvider === 'github'">
        <div class="settings-form-item">
          <div class="settings-form-label">
            <label for="database-github-repo">备份仓库</label>
            <SettingHint text="建议使用私有仓库，填写 owner/repo 或完整 GitHub 仓库地址。" />
          </div>
          <div class="settings-form-control">
            <input
              id="database-github-repo"
              :value="draft.githubRepo"
              :disabled="formBusy"
              type="text"
              placeholder="owner/repo"
              spellcheck="false"
              autocomplete="off"
              @input="update({ githubRepo: ($event.target as HTMLInputElement).value })"
            />
          </div>
        </div>

        <div class="settings-form-item">
          <div class="settings-form-label">
            <label for="database-github-branch">仓库分支</label>
            <SettingHint text="目标分支名称，默认 main；留空将使用仓库默认分支。" />
          </div>
          <div class="settings-form-control">
            <input
              id="database-github-branch"
              :value="draft.githubBranch"
              :disabled="formBusy"
              type="text"
              placeholder="main"
              spellcheck="false"
              autocomplete="off"
              @input="update({ githubBranch: ($event.target as HTMLInputElement).value })"
            />
          </div>
        </div>

        <div class="settings-form-item">
          <div class="settings-form-label">
            <label for="database-github-path">文件路径</label>
            <SettingHint text="仓库内保存的 SQLite 文件路径，默认 workreport-backup.sqlite。" />
          </div>
          <div class="settings-form-control">
            <input
              id="database-github-path"
              :value="draft.githubPath"
              :disabled="formBusy"
              type="text"
              placeholder="workreport-backup.sqlite"
              spellcheck="false"
              autocomplete="off"
              @input="update({ githubPath: ($event.target as HTMLInputElement).value })"
            />
          </div>
        </div>

        <div class="settings-form-item">
          <div class="settings-form-label">
            <span>云端状态检测</span>
          </div>
          <div class="settings-form-control-inline">
            <button
              type="button"
              class="settings-action-button"
              :disabled="formBusy || !draft.githubRepo.trim()"
              @click="checkCloudBackup"
            >
              <PhCloudArrowUp :size="15" aria-hidden="true" />
              <span>{{ checkingCloud ? '检测中…' : '检测云端备份' }}</span>
            </button>
          </div>
        </div>

        <div class="settings-form-item is-full">
          <div class="settings-form-label">
            <label for="database-github-token">GitHub Token</label>
            <SettingHint
              text="需要具备目标仓库 Contents 读写权限的 Personal Access Token；留空时将自动使用已在 Git 设置中登录的 GitHub 账号凭据。"
            />
          </div>
          <div class="settings-form-control">
            <div class="setting-secret-input-wrap">
              <input
                id="database-github-token"
                :value="draft.githubToken"
                :disabled="formBusy"
                :type="showGithubToken ? 'text' : 'password'"
                placeholder="ghp_...（留空则读取 Git 设置中已登录的 GitHub 凭据）"
                spellcheck="false"
                autocomplete="new-password"
                @input="update({ githubToken: ($event.target as HTMLInputElement).value })"
              />
              <div class="setting-secret-actions">
                <button
                  type="button"
                  class="secret-action-btn"
                  :title="showGithubToken ? '隐藏令牌' : '显示令牌'"
                  :aria-label="showGithubToken ? '隐藏令牌' : '显示令牌'"
                  :disabled="formBusy"
                  @click="showGithubToken = !showGithubToken"
                >
                  <PhEyeSlash v-if="showGithubToken" :size="14" aria-hidden="true" />
                  <PhEye v-else :size="14" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </template>

      <div class="settings-form-item">
        <div class="settings-form-label">
          <label for="history-limit">历史存储上限</label>
          <SettingHint
            text="默认 100 MB，范围 100 MB – 1 GB，滑块每次步进 100 MB。当历史总结数据达到上限 80% 时，将提示清理最久的历史总结或调高上限。"
          />
        </div>
        <div class="settings-form-control">
          <div class="history-limit">
            <input
              id="history-limit"
              type="range"
              min="1"
              max="10"
              step="1"
              :value="historyLimitStep"
              :disabled="formBusy"
              :aria-valuetext="historyLimitLabel"
              @input="onHistoryLimitInput"
            /><output for="history-limit">{{ historyLimitLabel }}</output>
          </div>
          <p v-if="storageStats" class="field-hint">
            当前总结历史已用 {{ formatStorageBytes(storageStats.usedBytes) }} / {{ historyLimitLabel }}（{{
              storageStats.count
            }}
            条）
          </p>
          <div v-if="storageStats?.nearLimit" class="history-limit-warning" role="alert">
            <div class="history-limit-warning-copy">
              <PhWarning :size="15" aria-hidden="true" />
              <span>
                历史总结已达上限的 {{ storageUsagePercent }}%（≥ 80%），建议清理最久的历史总结或调高存储上限。
              </span>
            </div>
            <button
              id="cleanup-oldest-summaries"
              type="button"
              class="settings-action-button"
              :disabled="formBusy"
              @click="cleanupOldestSummaries"
            >
              <PhBroom :size="14" aria-hidden="true" />
              <span>{{ cleaningOldest ? '清理中…' : '清理最久历史' }}</span>
            </button>
          </div>
        </div>
      </div>

      <p v-if="cloudError" class="settings-error settings-form-span-full" role="alert">{{ cloudError }}</p>
    </div>

    <dialog
      ref="syncDialog"
      tabindex="-1"
      role="alertdialog"
      aria-modal="true"
      class="confirmation-dialog cloud-sync-dialog"
      aria-labelledby="cloud-sync-title"
      aria-describedby="cloud-sync-description"
      @cancel.prevent="!syncingAction && cancelSyncDialog()"
    >
      <div class="dialog-icon"><PhCloudArrowUp :size="26" weight="light" /></div>
      <h2 id="cloud-sync-title">检测到云端已有备份</h2>
      <p id="cloud-sync-description">
        {{ pendingProbe ? providerLabel(pendingProbe.provider) : '云端' }} 中已存在数据库备份文件，请选择同步方式：
      </p>
      <div v-if="pendingProbe" class="cloud-sync-meta">
        <div class="cloud-sync-meta-row">
          <span>本地备份日期</span>
          <strong>
            {{ formatDateTime(pendingProbe.localModifiedAt) }}（日报 {{ pendingProbe.localCounts.journals }} 篇 · 总结
            {{ pendingProbe.localCounts.summaries }} 份 · 历史 {{ pendingProbe.localCounts.history }} 条）
          </strong>
        </div>
        <div class="cloud-sync-meta-row">
          <span>云端备份日期</span>
          <strong>
            {{ formatDateTime(pendingProbe.cloudModifiedAt) }}
            <template v-if="pendingProbe.cloudFilename">（{{ pendingProbe.cloudFilename }}）</template>
          </strong>
        </div>
      </div>
      <p v-if="syncError" class="error-text dialog-error" role="alert">{{ syncError }}</p>
      <div class="dialog-actions">
        <md-text-button
          class="dialog-button dialog-button-secondary"
          data-window-close="default"
          :disabled="!!syncingAction"
          @click="cancelSyncDialog"
          >取消</md-text-button
        >
        <md-text-button
          class="dialog-button dialog-button-secondary"
          :disabled="!!syncingAction"
          @click="confirmUseCloudOverwriteLocal"
          >{{ syncingAction === 'restore' ? '正在覆盖本地…' : '从云端覆盖本地' }}</md-text-button
        >
        <md-filled-button
          class="dialog-button dialog-button-primary"
          :disabled="!!syncingAction"
          @click="confirmUseLocalOverwriteCloud"
          >{{ syncingAction === 'upload' ? '正在覆盖云端…' : '本地覆盖云端' }}</md-filled-button
        >
      </div>
    </dialog>
  </div>
</template>
