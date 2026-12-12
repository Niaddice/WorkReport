<script setup lang="ts">
import { computed } from 'vue'
import { buildSideBySideRows, type GitDiffLine } from '../lib/gitDiff'
import type { FileDiffPayload } from '../lib/gitApi'

const props = withDefaults(
  defineProps<{
    lines: GitDiffLine[]
    rawText?: string
    payload?: FileDiffPayload | null
    viewMode?: 'unified' | 'side-by-side'
    mode?: 'stage' | 'unstage' | null
    disabled?: boolean
  }>(),
  {
    rawText: '',
    payload: null,
    viewMode: 'unified',
    mode: null,
    disabled: false,
  },
)

const emit = defineEmits<{
  (e: 'stage-hunk', patch: string): void
  (e: 'unstage-hunk', patch: string): void
  (e: 'discard-hunk', patch: string): void
}>()

const sideBySideRows = computed(() => {
  if (props.viewMode !== 'side-by-side') return []
  return buildSideBySideRows(
    props.payload ?? {
      hunks: [],
      rawDiff: props.rawText,
      originalContent: '',
      modifiedContent: '',
    },
  )
})

function onHunkAction(patch: string) {
  if (props.mode === 'stage') {
    emit('stage-hunk', patch)
  } else if (props.mode === 'unstage') {
    emit('unstage-hunk', patch)
  }
}
</script>

<template>
  <div v-if="viewMode === 'side-by-side' && sideBySideRows.length" class="diff-side-by-side">
    <template v-for="(row, idx) in sideBySideRows" :key="idx">
      <div v-if="row.kind === 'hunk'" class="sbs-hunk-row">
        <span class="sbs-hunk-header">{{ row.header }}</span>
        <span v-if="mode && row.patch" class="hunk-actions">
          <button
            type="button"
            class="hunk-action-btn"
            :disabled="disabled"
            :title="mode === 'stage' ? '暂存此代码块到暂存区' : '将此代码块从暂存区撤出'"
            :aria-label="mode === 'stage' ? '暂存此代码块' : '取消暂存此代码块'"
            @click.stop="onHunkAction(row.patch!)"
          >
            {{ mode === 'stage' ? 'Stage Hunk' : 'Unstage Hunk' }}
          </button>
          <button
            v-if="mode === 'stage'"
            type="button"
            class="hunk-action-btn danger"
            :disabled="disabled"
            title="从工作区还原此代码块（无法撤销）"
            aria-label="丢弃此代码块"
            @click.stop="emit('discard-hunk', row.patch!)"
          >
            Revert Hunk
          </button>
        </span>
      </div>
      <div v-else class="sbs-pair-row">
        <div class="sbs-cell" :class="`sbs-${row.leftKind}`">
          <span class="sbs-line-num" aria-hidden="true">{{ row.leftLine ?? '' }}</span>
          <code class="sbs-code">{{ row.leftText || ' ' }}</code>
        </div>
        <div class="sbs-cell sbs-right" :class="`sbs-${row.rightKind}`">
          <span class="sbs-line-num" aria-hidden="true">{{ row.rightLine ?? '' }}</span>
          <code class="sbs-code">{{ row.rightText || ' ' }}</code>
        </div>
      </div>
    </template>
  </div>

  <pre
    v-else
    class="diff-content"
  ><code v-for="(line, index) in lines" :key="index" :class="`diff-${line.kind}`"><span class="diff-line-number" aria-hidden="true">{{ line.oldLine ?? '' }}</span><span class="diff-line-number" aria-hidden="true">{{ line.newLine ?? '' }}</span><span class="diff-line-text"><span>{{ line.text || ' ' }}</span><span
    v-if="mode && line.kind === 'hunk' && line.patch"
    class="hunk-actions"
  ><button
    type="button"
    class="hunk-action-btn"
    :disabled="disabled"
    :title="mode === 'stage' ? '暂存此代码块到暂存区' : '将此代码块从暂存区撤出'"
    :aria-label="mode === 'stage' ? '暂存此代码块' : '取消暂存此代码块'"
    @click.stop="onHunkAction(line.patch)"
  >{{ mode === 'stage' ? 'Stage Hunk' : 'Unstage Hunk' }}</button><button
    v-if="mode === 'stage'"
    type="button"
    class="hunk-action-btn danger"
    :disabled="disabled"
    title="从工作区还原此代码块（无法撤销）"
    aria-label="丢弃此代码块"
    @click.stop="emit('discard-hunk', line.patch)"
  >Revert Hunk</button></span></span></code></pre>
</template>

<style scoped>
.diff-content {
  font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', monospace;
  font-size: var(--mono-font-size);
  line-height: 1.6;
  margin: 0;
  padding: 4px 0;
  tab-size: 4;
}
.diff-content code {
  display: grid;
  grid-template-columns: 4ch 4ch auto;
  width: max-content;
  min-width: 100%;
  padding-right: 14px;
  font: inherit;
}
.diff-line-number {
  position: sticky;
  left: 0;
  z-index: 1;
  background: var(--bg-toolwindow);
  color: var(--skin-text-muted);
  user-select: none;
  text-align: right;
  padding-right: 1ch;
  border-right: 1px solid var(--border-subtle);
}
.diff-line-number + .diff-line-number {
  left: 4ch;
}
.diff-add .diff-line-number {
  background: var(--skin-success-soft);
}
.diff-remove .diff-line-number {
  background: var(--skin-danger-soft);
}
.diff-hunk .diff-line-number {
  background: var(--skin-accent-soft);
}
.diff-line-text {
  padding-left: 12px;
}
.diff-hunk .diff-line-text {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-right: 8px;
}
.hunk-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  position: sticky;
  right: 8px;
  z-index: 2;
}
.hunk-action-btn {
  font-family: inherit;
  font-size: var(--text-micro);
  line-height: 1.2;
  padding: 2px 8px;
  border-radius: 4px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-island);
  color: var(--skin-text);
  cursor: pointer;
  white-space: nowrap;
  user-select: none;
  transition:
    background var(--motion-fast),
    border-color var(--motion-fast),
    color var(--motion-fast);
}
.hunk-action-btn:hover:not(:disabled) {
  background: var(--skin-accent-soft);
  border-color: var(--skin-accent-border);
  color: var(--skin-accent);
}
.hunk-action-btn.danger {
  color: var(--skin-danger);
}
.hunk-action-btn.danger:hover:not(:disabled) {
  background: var(--skin-danger-soft);
  border-color: var(--skin-danger-border);
  color: var(--skin-danger);
}
.hunk-action-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.diff-add {
  color: var(--skin-success);
  background: var(--skin-success-soft);
}
.diff-remove {
  color: var(--skin-danger);
  background: var(--skin-danger-soft);
}
.diff-hunk {
  color: var(--skin-accent);
  background: var(--skin-accent-soft);
}
.diff-meta {
  color: var(--skin-text-muted);
}

/* Side-by-Side Diff Viewer */
.diff-side-by-side {
  display: flex;
  flex-direction: column;
  min-width: 100%;
  width: max-content;
  font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', monospace;
  font-size: var(--mono-font-size);
  line-height: 1.6;
  tab-size: 4;
}
.sbs-hunk-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 2px 10px;
  background: var(--skin-accent-soft);
  color: var(--skin-accent);
  border-block: 1px solid var(--border-subtle);
}
.sbs-hunk-header {
  white-space: nowrap;
}
.sbs-pair-row {
  display: grid;
  grid-template-columns: minmax(320px, 1fr) minmax(320px, 1fr);
}
.sbs-cell {
  display: grid;
  grid-template-columns: 4.5ch minmax(0, 1fr);
  min-width: 0;
  border-bottom: 1px solid color-mix(in srgb, var(--border-subtle) 45%, transparent);
}
.sbs-cell.sbs-right {
  border-left: 1px solid var(--border-subtle);
}
.sbs-line-num {
  padding-right: 0.8ch;
  text-align: right;
  user-select: none;
  color: var(--skin-text-muted);
  background: var(--bg-toolwindow);
  border-right: 1px solid var(--border-subtle);
}
.sbs-code {
  padding: 0 10px;
  white-space: pre;
  font: inherit;
  min-width: 0;
}
.sbs-add {
  background: var(--skin-success-soft);
  color: var(--skin-success);
}
.sbs-add .sbs-line-num {
  background: var(--skin-success-soft);
}
.sbs-remove {
  background: var(--skin-danger-soft);
  color: var(--skin-danger);
}
.sbs-remove .sbs-line-num {
  background: var(--skin-danger-soft);
}
.sbs-empty {
  background: var(--bg-toolwindow);
  opacity: 0.65;
}
</style>
