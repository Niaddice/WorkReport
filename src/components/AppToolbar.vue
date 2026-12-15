<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { getCurrentWindow } from '@tauri-apps/api/window'
import {
  PhCornersIn,
  PhCornersOut,
  PhHouse,
  PhKeyboard,
  PhMagnifyingGlass,
  PhMinus,
  PhMoon,
  PhSun,
  PhX,
} from '@phosphor-icons/vue'

const props = defineProps<{
  page: 'home' | 'settings'
  nativeTitlebar?: boolean
  isMac?: boolean
  isDark?: boolean
  greeting: string
  dateLabel: string
  busy: boolean
  excelBusy: boolean
  settingsSaving: boolean
  settingsReading: boolean
  settingsLeaveBusy: boolean
  databaseBusy: boolean
}>()
const emit = defineEmits<{
  navigate: [page: 'home' | 'settings']
  search: []
  shortcuts: []
  'toggle-theme': []
}>()

const maximized = ref(false)
let unlistenResize: (() => void) | undefined

async function syncMaximizedState() {
  if (!props.nativeTitlebar) return
  try {
    const win = getCurrentWindow() as { isMaximized?: () => Promise<boolean> }
    if (typeof win.isMaximized === 'function') {
      maximized.value = await win.isMaximized()
    }
  } catch {
    /* ignore in mocked/web contexts */
  }
}

onMounted(async () => {
  if (!props.nativeTitlebar) return
  await syncMaximizedState()
  try {
    const win = getCurrentWindow() as { onResized?: (cb: () => void) => Promise<() => void> }
    if (typeof win.onResized === 'function') {
      unlistenResize = await win.onResized(() => {
        void syncMaximizedState()
      })
    }
  } catch {
    /* ignore */
  }
})

onBeforeUnmount(() => {
  unlistenResize?.()
})

async function minimizeWindow() {
  try {
    const win = getCurrentWindow() as { minimize?: () => Promise<void> }
    await win.minimize?.()
  } catch {
    /* ignore */
  }
}

async function toggleMaximizeWindow() {
  try {
    const win = getCurrentWindow() as { toggleMaximize?: () => Promise<void> }
    await win.toggleMaximize?.()
    await syncMaximizedState()
  } catch {
    /* ignore */
  }
}

async function closeWindow() {
  try {
    const win = getCurrentWindow() as { close?: () => Promise<void>; destroy?: () => Promise<void> }
    if (typeof win.close === 'function') await win.close()
    else await win.destroy?.()
  } catch {
    /* ignore */
  }
}

function onToolbarDoubleClick(event: MouseEvent) {
  if (!props.nativeTitlebar) return
  const target = event.target
  if (target instanceof Element && target.closest('button, a, input, select, [role="button"]')) return
  void toggleMaximizeWindow()
}
</script>

<template>
  <header
    class="home-heading app-toolbar"
    :class="{ 'is-native-titlebar': nativeTitlebar, 'is-mac-platform': isMac }"
    :data-tauri-drag-region="nativeTitlebar ? '' : undefined"
    @dblclick="onToolbarDoubleClick"
  >
    <div v-if="nativeTitlebar && isMac" class="window-traffic-lights" role="group" aria-label="窗口控制">
      <button type="button" class="traffic-light is-close" aria-label="关闭窗口" title="关闭窗口" @click="closeWindow">
        <PhX :size="8" weight="bold" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="traffic-light is-minimize"
        aria-label="最小化窗口"
        title="最小化窗口"
        @click="minimizeWindow"
      >
        <PhMinus :size="8" weight="bold" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="traffic-light is-maximize"
        aria-label="最大化窗口"
        :title="maximized ? '还原窗口' : '最大化窗口'"
        @click="toggleMaximizeWindow"
      >
        <PhCornersIn v-if="maximized" :size="8" weight="bold" aria-hidden="true" />
        <PhCornersOut v-else :size="8" weight="bold" aria-hidden="true" />
      </button>
    </div>
    <div class="toolbar-workspace" :data-tauri-drag-region="nativeTitlebar ? '' : undefined">
      <span class="toolbar-app-mark" aria-hidden="true">W</span>
      <span class="titlebar-app-name" :data-tauri-drag-region="nativeTitlebar ? '' : undefined">WorkReport</span>
    </div>
    <h1
      class="home-greeting"
      :data-tauri-drag-region="nativeTitlebar ? '' : undefined"
      :title="`${greeting}，今天是 ${dateLabel}`"
    >
      <span class="greeting-salutation" :data-tauri-drag-region="nativeTitlebar ? '' : undefined">{{ greeting }}</span
      ><span class="greeting-date" :data-tauri-drag-region="nativeTitlebar ? '' : undefined"
        >，今天是 {{ dateLabel }}</span
      >
    </h1>
    <div class="home-heading-actions">
      <Transition name="toolbar-switch" mode="out-in">
        <div :key="page" class="toolbar-action-group">
          <button
            v-if="page === 'home'"
            type="button"
            class="toolbar-search-button"
            aria-label="全局检索"
            :title="`全局全文检索 (${isMac ? '⌘K' : 'Ctrl+K'})`"
            :disabled="busy || excelBusy || settingsSaving || settingsReading || settingsLeaveBusy || databaseBusy"
            @click="emit('search')"
          >
            <PhMagnifyingGlass :size="14" aria-hidden="true" />
            <span>搜索…</span>
            <kbd aria-hidden="true">{{ isMac ? '⌘K' : 'Ctrl+K' }}</kbd>
          </button>
          <button
            v-if="page === 'home'"
            type="button"
            class="toolbar-shortcuts-button"
            aria-label="切换明暗主题"
            :title="isDark ? '切换到 Islands Light 浅色主题' : '切换到 Islands Dark 深色主题'"
            :disabled="busy || excelBusy || settingsSaving || settingsReading || settingsLeaveBusy || databaseBusy"
            @click="emit('toggle-theme')"
          >
            <PhSun v-if="isDark" :size="15" aria-hidden="true" />
            <PhMoon v-else :size="15" aria-hidden="true" />
          </button>
          <button
            v-if="page === 'home'"
            type="button"
            class="toolbar-shortcuts-button"
            aria-label="快捷键速查"
            :title="`快捷键速查 (${isMac ? '⌘/' : 'Ctrl+/'})`"
            :disabled="busy || excelBusy || settingsSaving || settingsReading || settingsLeaveBusy || databaseBusy"
            @click="emit('shortcuts')"
          >
            <PhKeyboard :size="15" aria-hidden="true" />
          </button>
          <button
            v-if="page === 'settings'"
            type="button"
            class="toolbar-icon-button"
            aria-label="返回首页"
            title="返回首页"
            :disabled="busy || excelBusy || settingsSaving || settingsReading || settingsLeaveBusy || databaseBusy"
            @click="emit('navigate', 'home')"
          >
            <PhHouse :size="16" aria-hidden="true" />
          </button>
        </div>
      </Transition>
      <div v-if="nativeTitlebar && !isMac" class="window-controls" role="group" aria-label="窗口控制">
        <button type="button" class="window-control-btn" aria-label="最小化窗口" title="最小化" @click="minimizeWindow">
          <PhMinus :size="13" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="window-control-btn"
          aria-label="最大化窗口"
          :title="maximized ? '还原' : '最大化'"
          @click="toggleMaximizeWindow"
        >
          <PhCornersIn v-if="maximized" :size="13" aria-hidden="true" />
          <PhCornersOut v-else :size="13" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="window-control-btn is-close"
          aria-label="关闭窗口"
          title="关闭"
          @click="closeWindow"
        >
          <PhX :size="13" aria-hidden="true" />
        </button>
      </div>
    </div>
  </header>
</template>

<style scoped>
.window-traffic-lights {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  min-width: 60px;
  padding-right: 4px;
}

.traffic-light {
  width: 12px;
  height: 12px;
  padding: 0;
  border: 1px solid rgba(0, 0, 0, 0.14);
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: rgba(0, 0, 0, 0.65);
  cursor: pointer;
}

.traffic-light > svg {
  opacity: 0;
  transition: opacity var(--motion-instant) ease;
}

.window-traffic-lights:hover .traffic-light > svg,
.traffic-light:focus-visible > svg {
  opacity: 1;
}

.traffic-light.is-close {
  background: #ff5f57;
}

.traffic-light.is-minimize {
  background: #febc2e;
}

.traffic-light.is-maximize {
  background: #28c840;
}

.window-controls {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: 6px;
  padding-left: 6px;
  border-left: 1px solid var(--border-subtle);
}

.window-control-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--density-icon-btn-size);
  height: var(--density-icon-btn-size);
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--skin-text-muted);
  cursor: pointer;
}

.window-control-btn:hover {
  background: var(--desktop-hover);
  color: var(--skin-text);
}

.window-control-btn.is-close:hover {
  background: var(--skin-danger);
  color: #ffffff;
}

.toolbar-search-button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: var(--density-control-height);
  padding: 0 9px;
  border: 1px solid var(--border-subtle);
  border-radius: 6px;
  background: var(--bg-island);
  color: var(--skin-text-secondary);
  font: inherit;
  font-size: var(--text-small);
  cursor: pointer;
  transition:
    border-color var(--motion-fast) ease,
    background-color var(--motion-fast) ease,
    color var(--motion-fast) ease,
    transform var(--motion-fast) var(--motion-ease-spring);
}

.toolbar-search-button:hover:not(:disabled) {
  border-color: var(--accent-primary);
  background: var(--bg-selection-active);
  color: var(--skin-text);
}

.toolbar-search-button:disabled {
  opacity: 0.45;
  cursor: default;
}

.toolbar-shortcuts-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--density-icon-btn-size);
  height: var(--density-icon-btn-size);
  padding: 0;
  border: 1px solid var(--border-subtle);
  border-radius: 6px;
  background: var(--bg-island);
  color: var(--skin-text-muted);
  cursor: pointer;
  transition:
    border-color var(--motion-fast) ease,
    background-color var(--motion-fast) ease,
    color var(--motion-fast) ease,
    transform var(--motion-fast) var(--motion-ease-spring);
}

.toolbar-shortcuts-button:hover:not(:disabled),
.toolbar-shortcuts-button.is-active {
  border-color: var(--accent-primary);
  background: var(--bg-selection-active);
  color: var(--accent-primary);
}

.toolbar-shortcuts-button:disabled {
  opacity: 0.45;
  cursor: default;
}

.toolbar-search-button kbd {
  padding: 1px 5px;
  border: 1px solid var(--border-subtle);
  border-radius: 4px;
  background: var(--bg-frame);
  color: var(--skin-text-muted);
  font-family: inherit;
  font-size: var(--text-micro);
  line-height: 1.25;
}
</style>
