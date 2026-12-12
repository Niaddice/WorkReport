<script setup lang="ts">
import { computed, ref } from 'vue'
import dayjs from 'dayjs'
import { useModuleContext } from '../../modules/context'
import { aiProviderReady } from '../../lib/ai'
import { watchToast } from '../../lib/messages'
import GitWorkbench from '../GitWorkbench.vue'

const { git, ai, journal, actions, disabled, rangeDates } = useModuleContext()
const applying = ref(false)
const unavailable = computed(() => disabled.value || git.loading.value || applying.value)
const aiAvailable = computed(() => aiProviderReady(ai.defaultProvider.value))
const selectedDateLabel = computed(() => dayjs(journal.selectedDate.value).format('YYYY年M月D日'))

watchToast(
  () => git.error.value,
  (text) => ({ tone: 'error', text }),
  { immediate: true, dismissOnClear: true },
)

async function appendSelectedReport(content: string): Promise<boolean> {
  if (!journal.ready.value || unavailable.value || rangeDates.value.length || journal.saving.value) return false
  const date = journal.selectedDate.value
  applying.value = true
  try {
    return await actions.appendGitReport(date, content)
  } finally {
    applying.value = false
  }
}
</script>

<template>
  <div class="git-module">
    <GitWorkbench
      :repositories="git.settings.value.repositories"
      :disabled="unavailable"
      :ai-available="aiAvailable"
      :append-date-label="rangeDates.length ? undefined : selectedDateLabel"
      :append-report="appendSelectedReport"
      @configure-repositories="actions.openGitSettings"
    />
  </div>
</template>

<style scoped>
.git-module {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  color: var(--skin-text);
}
</style>
