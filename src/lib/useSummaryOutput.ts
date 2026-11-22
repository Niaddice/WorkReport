import { invoke, isTauri } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'
import { ref } from 'vue'
import { summaryExportContent } from './summary'

export interface SummaryExportResult {
  filename: string
  path: string
}
export type SummaryExportFormat = 'md' | 'txt'

export function useSummaryOutput() {
  const loading = ref(false)
  const error = ref('')
  const exporting = ref(false)
  const result = ref<SummaryExportResult | null>(null)
  const exportError = ref('')
  let presentationRevision = 0
  let operationId = 0
  let activeExport: number | undefined

  function clearExport() {
    presentationRevision++
    result.value = null
    exportError.value = ''
  }

  async function exportSummary(
    dates: string[],
    content: string,
    format: SummaryExportFormat,
    mode: 'ai' | 'direct' | '' = 'ai',
  ): Promise<boolean> {
    if (activeExport !== undefined) return false
    result.value = null
    exportError.value = ''
    if (!isTauri()) {
      exportError.value = '请在桌面应用中导出总结。'
      return false
    }
    if (!content.trim()) {
      exportError.value = '总结内容为空，无法导出。'
      return false
    }
    const sorted = [...new Set(dates)].sort()
    const start = sorted[0] ?? 'summary'
    const end = sorted[sorted.length - 1] ?? start
    const defaultName = start === end ? `总结_${start}.${format}` : `总结_${start}-${end}.${format}`

    const currentPresentation = presentationRevision
    const id = ++operationId
    activeExport = id
    exporting.value = true
    const current = () => presentationRevision === currentPresentation
    try {
      const targetPath = await save({
        title: format === 'md' ? '导出总结为 Markdown' : '导出总结为纯文本',
        defaultPath: defaultName,
        filters: [
          {
            name: format === 'md' ? 'Markdown 文件' : '纯文本文件',
            extensions: [format],
          },
        ],
      })
      if (!targetPath || !current()) return false
      const payload = summaryExportContent(content, format, mode)
      await invoke<void>('export_text_file', { path: targetPath, content: payload })
      if (!current()) return false
      const filename = targetPath.split(/[\\/]/).pop() || defaultName
      result.value = { filename, path: targetPath }
      return true
    } catch (cause) {
      if (current()) exportError.value = `导出总结失败：${String(cause)}`
      return false
    } finally {
      if (activeExport === id) {
        activeExport = undefined
        exporting.value = false
      }
    }
  }

  return {
    loading,
    error,
    exportSummary,
    exporting,
    result,
    exportError,
    clearExport,
  }
}
