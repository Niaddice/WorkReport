import {
  PhCalendarDots,
  PhChartLine,
  PhClockCounterClockwise,
  PhFileXls,
  PhGitBranch,
  PhNotePencil,
  PhSparkle,
} from '@phosphor-icons/vue'
import CalendarModule from '../components/modules/CalendarModule.vue'
import EditorModule from '../components/modules/EditorModule.vue'
import EditorModuleSubtitle from '../components/modules/EditorModuleSubtitle.vue'
import ExcelReportDialog from '../components/ExcelReportDialog.vue'
import HistoryModule from '../components/modules/HistoryModule.vue'
import SummaryModule from '../components/modules/SummaryModule.vue'
import OverviewModule from '../components/modules/OverviewModule.vue'
import GitModule from '../components/modules/GitModule.vue'
import CalendarModuleSettings from '../components/moduleSettings/CalendarModuleSettings.vue'
import EditorModuleSettings from '../components/moduleSettings/EditorModuleSettings.vue'
import HistoryModuleSettings from '../components/moduleSettings/HistoryModuleSettings.vue'
import SummaryModuleSettings from '../components/moduleSettings/SummaryModuleSettings.vue'
import ExcelModuleSettings from '../components/moduleSettings/ExcelModuleSettings.vue'
import GitModuleSettings from '../components/moduleSettings/GitModuleSettings.vue'
import { moduleType, type ModuleDefinition, type ModuleId } from './types'

/**
 * 内置模块注册表。新增模块时：
 * 1. 在 types.ts 的 ModuleId 与 MODULE_IDS 中登记 id；
 * 2. 新建独立的模块内容组件（通过 useModuleContext 注入状态）；
 * 3. 在本表追加元数据，即可从右侧功能栏加入模块板、拖放和持久化。
 */
export const MODULE_REGISTRY: readonly ModuleDefinition[] = [
  {
    id: 'calendar',
    title: '日历',
    description: '周 / 月 / 年视图、农历与节假日、框选日报。',
    icon: PhCalendarDots,
    component: CalendarModule,
    settings: {
      title: '日历设置',
      description: '同步放假与调休安排，让日历显示最新的节假日信息。',
      component: CalendarModuleSettings,
      savable: false,
    },
    help: [
      '点击任意日期，切换日报编辑区显示的当天内容。',
      '在日期上按下并拖到另一天，可框选一段连续日期，用于批量查看或生成总结。',
      '顶部可切换周 / 月 / 年视图；日期上的圆点表示当天已有日报。',
      '标题栏的齿轮按钮可打开日历设置，手动同步放假与调休信息；同步后立即应用到日历。',
    ],
    defaultEnabled: true,
  },
  {
    id: 'editor',
    title: '编辑',
    description: 'Markdown / 纯文本编辑、预览与历史版本。',
    icon: PhNotePencil,
    component: EditorModule,
    titleExtra: EditorModuleSubtitle,
    settings: {
      title: '编辑设置',
      description: '设置新日报默认格式、日报预设模板与 AI 润色提示词。',
      component: EditorModuleSettings,
    },
    help: [
      '直接在正文区输入内容，停止输入后会自动保存进数据库；底部显示保存状态、字数和导出入口。',
      '右上角「MD / TXT」切换格式；支持复制全文或导出为本地 Markdown / TXT 文件。',
      '点击正文右上角的分栏图标，在当前模块内展开左侧编辑、右侧实时预览；两栏双向同步滚动，再次点击可收起预览。',
      'Markdown 工具栏宽度充足时完整显示，宽度不足时从右侧依次收起到「⋯」中，变宽后自动恢复。',
      '按 ⌘S / Ctrl+S 可立即保存。',
      '标题栏的齿轮按钮可调整新日报默认格式、日报预设模板和 AI 润色提示词。',
    ],
    defaultEnabled: true,
  },
  {
    id: 'overview',
    title: '数据概览',
    description: '日报统计、连续记录天数与每日热力图。',
    icon: PhChartLine,
    component: OverviewModule,
    help: [
      '统计本月、本年、本周的日报数量与连续记录天数；四张指标卡随模块宽高调整大小和排列。',
      '顶部显示今天是否已经写过日报，方便快速确认状态。',
      '每日热力图随模块宽高展示近一年、三个月、一个月或一周的记录，当前日始终保持可见；颜色越深表示日报字数越多，悬停查看日期和字数。',
      '统计数据随日报保存自动更新，无需手动刷新。',
    ],
    defaultEnabled: false,
  },
  {
    id: 'history',
    title: '历史记录',
    description: '查看当前日报的历史版本，并预览任意版本全文。',
    icon: PhClockCounterClockwise,
    component: HistoryModule,
    hidden: true,
    settings: {
      title: '历史记录设置',
      description: '调整历史版本占用的存储上限，并查看快照生成与清理规则。',
      component: HistoryModuleSettings,
    },
    help: [
      '自动保存的历史快照每分钟最多生成一份；手动保存、切换日报或关闭应用时补存最终版本，相同内容与格式不重复记录。',
      '鼠标指向或键盘聚焦某个版本可预览全文，右侧复制图标可复制该版本原文。',
      '右键历史版本可预览、复制内容、查看当日日报或刷新；空白处右键可刷新，也支持 Shift + F10 打开菜单。',
      '标题栏的齿轮按钮可调整历史版本存储上限。',
    ],
    defaultEnabled: false,
  },
  {
    id: 'summary',
    title: '总结',
    description: '整理与生成总结，查看已保存总结，并将所选日报生成为 Excel 报告。',
    icon: PhSparkle,
    component: SummaryModule,
    settings: {
      title: '总结设置',
      description: '管理总结提示词、默认 AI，以及 Excel 报告的模板、提示词、输出目录和文件名。',
      component: SummaryModuleSettings,
    },
    help: [
      '支持直接总结：不调用 AI，自动按已完成、推进中、问题协作与待办计划分类整理所选日报，并合并重复事项。',
      '底部可点击或上滑展开抽屉并与正文分栏展示，查看与当前选择日（或框选日期范围）有交集的已保存总结，点击即可在上方切换查看，也可删除不再需要的总结。',
      '也支持在单日选中时通过标题栏历史按钮查看包含该日期的总结历史，并替换为当前总结。',
      '点「总结」或标题栏功能菜单中的「AI 总结」可打开生成窗口，核对日期、临时修改提示词后生成并自动保存至数据库。',
      '还可以复制结果、导出为本地 Markdown / TXT 文件，或删除不再需要的已保存总结。',
      '功能下拉菜单中的「生成 Excel 报告」先生成报告正文，核对或编辑后再填充模板并确认输出；「打开输出目录」可查看已保存文件。',
      '标题栏齿轮的「总结设置」包含 Excel 输出、模板、两份提示词、输出目录与文件命名规则；下拉菜单的「Excel 设置」可直接定位到 Excel 输出设置。',
      '未配置默认 AI 时，仍可直接合并日报或使用「直接总结」；标题栏齿轮按钮可调整 AI 总结提示词。',
    ],
    defaultEnabled: false,
  },
  {
    id: 'excel',
    title: 'Excel报告',
    description: '把所选日期范围的日报整理进 Excel 模板，预览确认后输出到指定目录。',
    icon: PhFileXls,
    component: ExcelReportDialog,
    hidden: true,
    settings: {
      title: 'Excel 设置',
      description: '配置输出目录、文件命名模板、内容生成与 Excel 填充提示词及默认 AI。',
      component: ExcelModuleSettings,
    },
    help: [
      '使用前需先选定 Excel 报告的输出目录，报告不会写入数据库。',
      '读取当前选中的单日或日历框选范围，支持跨周、跨月和跨年。',
      '从总结模块的功能下拉菜单选择「生成 Excel 报告」打开两步生成窗口：先整理日报正文，检查或编辑内容后，再确认填充 Excel 并预览输出。',
      '内容生成提示词负责整理日报，Excel 填充提示词负责单元格位置和样式；填表只使用你确认后的正文。',
      '从总结模块的功能下拉菜单选择「打开输出目录」查看已导出文件。',
      '首次使用在总结模块功能下拉菜单的「Excel 设置」中选定输出目录、启用输出并配置模板、提示词和默认 AI。',
    ],
    defaultEnabled: false,
  },
  {
    id: 'git',
    title: 'Git',
    description: '多仓库 Git 工作台，管理更改、分支与同步，跨仓库多选提交并获取信息。',
    icon: PhGitBranch,
    component: GitModule,
    settings: {
      title: 'Git 设置',
      description: '管理本地仓库、AI 提交说明提示词、GitHub 授权与本机凭据。',
      component: GitModuleSettings,
    },
    help: [
      '默认打开多仓库 Git 工作台。在仓库列表或窄屏下拉框中切换项目，点击「管理仓库」打开 Git 配置。',
      '点击「提交说明」可收起或展开提交区，较矮面板默认收起。窄面板中选择文件后展开 Diff，点击「返回文件列表」返回，提交草稿会保留。',
      '「提交历史」可勾选多条提交，支持全选当前列表、⌘ / Ctrl 单击切换选择、Shift 单击连续选择；可跨仓库选择，搜索和翻页会保留已选项。',
      '点击「获取提交信息」按仓库分组查看完整哈希、作者、时间、引用、父提交和原始说明；可复制完整信息，或编辑工作记录后追加到日历所选单日的日报。最多同时选择 500 条提交。',
      '「本地更改」查看工作区和暂存区 Diff，暂存或取消暂存文件后填写说明，只提交暂存区内容；切换仓库会保留各仓库的提交说明草稿。',
      '提交说明旁的 AI 图标可根据已暂存更改生成说明，沿用默认 AI；在标题栏的「Git 设置」中自定义提示词，生成后可修改再提交。',
      '工作台支持搜索和分页浏览历史、查看提交 Diff、创建或切换分支、快进合并，以及保存和恢复 Stash。',
      'Fetch 更新远程引用，Pull 仅允许快进，Push 使用当前分支的上游；丢弃修改、删除分支和删除 Stash 需要确认。',
      'Fetch / Pull / Push 遇到 HTTP / HTTPS 认证错误时，在工作台填写用户名和密码或访问令牌后重试。可勾选加密保存到本机，后续优先自动尝试、失效后再提示认证，也可在 Git 设置中清除；不勾选则仅用于本次操作。提交后推送失败会保留本地提交。',
      '右键点击工作台中的文件、提交、分支或 Stash，可打开对应的操作菜单；也可聚焦项目后按 Shift + F10。',
    ],
    defaultEnabled: false,
  },
]

const registry = new Map(MODULE_REGISTRY.map((definition) => [definition.id, definition]))

export function moduleById(id: ModuleId): ModuleDefinition {
  const definition = registry.get(moduleType(id))
  if (!definition) throw new Error(`未知模块：${id}`)
  return definition
}
