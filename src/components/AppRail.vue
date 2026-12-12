<script setup lang="ts">
import { ref } from 'vue'
import {
  PhCalendarDots,
  PhChartLine,
  PhGearSix,
  PhGitBranch,
  PhNotePencil,
  PhPalette,
  PhSparkle,
} from '@phosphor-icons/vue'
import { moduleType, type ModuleId, type ModuleType } from '../modules/types'

const props = defineProps<{
  disabled: boolean
  active: ModuleId[]
  settingsActive?: boolean
  settingsBusy?: boolean
}>()
const emit = defineEmits<{
  module: [id: ModuleId]
  remove: [id: ModuleId]
  settings: []
  skin: []
}>()
const settingsButton = ref<HTMLButtonElement>()
function getSettingsRect(): DOMRect | null {
  const rect = settingsButton.value?.getBoundingClientRect()
  return rect && rect.width > 0 && rect.height > 0 ? rect : null
}
defineExpose({ getSettingsRect })

type RailModule = ModuleType
function activeModuleId(type: RailModule): ModuleId | undefined {
  return props.active.filter((id) => moduleType(id) === type).at(-1)
}
function clickModule(id: RailModule) {
  const activeId = activeModuleId(id)
  if (activeId) emit('remove', activeId)
  else emit('module', id)
}

const moduleButtons = [
  { id: 'calendar', label: '日历', icon: PhCalendarDots },
  { id: 'editor', label: '编辑', icon: PhNotePencil },
  { id: 'overview', label: '数据概览', icon: PhChartLine },
  { id: 'summary', label: '总结', icon: PhSparkle },
  { id: 'git', label: 'Git', icon: PhGitBranch },
] as const
</script>

<template>
  <aside class="app-rail" aria-label="功能与模块">
    <template v-for="item in moduleButtons" :key="item.id">
      <button
        type="button"
        class="rail-button"
        :class="{ 'is-active': !!activeModuleId(item.id) }"
        :aria-label="item.label"
        :aria-pressed="!!activeModuleId(item.id)"
        :title="activeModuleId(item.id) ? `关闭${item.label}模块` : `打开${item.label}模块`"
        :disabled="disabled"
        @click="clickModule(item.id)"
      >
        <component :is="item.icon" :size="18" aria-hidden="true" />
      </button>
    </template>
    <span class="rail-divider" aria-hidden="true"></span>
    <button
      type="button"
      class="rail-button"
      aria-label="切换皮肤"
      title="切换皮肤"
      :disabled="disabled"
      @click="emit('skin')"
    >
      <PhPalette :size="18" aria-hidden="true" />
    </button>
    <div class="rail-bottom">
      <span class="rail-divider" aria-hidden="true"></span>
      <button
        ref="settingsButton"
        type="button"
        class="rail-button"
        :class="{ 'is-active': settingsActive }"
        aria-label="设置"
        :title="settingsActive ? '保存设置并返回首页' : '设置'"
        :aria-description="settingsActive ? '保存当前设置并返回首页' : '打开设置'"
        :aria-pressed="!!settingsActive"
        :disabled="disabled || settingsBusy"
        @click="emit('settings')"
      >
        <PhGearSix :size="18" aria-hidden="true" />
      </button>
    </div>
  </aside>
</template>
