/**
 * Recolo Bilingual i18n Engine (Simplified Chinese & English)
 * Native copy across every screen, shortcut, tooltip, and status.
 */

import { isCloud } from './rpc.js';

export const DICT = {
  // Brand & Navigation
  'app.name': { zh: 'Recolo', en: 'Recolo' },
  'nav.decks': { zh: '卡组', en: 'Decks' },
  'nav.review': { zh: '复习', en: 'Review' },
  'nav.browser': { zh: '浏览', en: 'Browser' },
  'nav.editor': { zh: '制卡', en: 'Editor' },
  'nav.statistics': { zh: '统计', en: 'Statistics' },
  'nav.settings': { zh: '设置', en: 'Settings' },
  'nav.myDecks': { zh: '我的卡组', en: 'My Decks' },
  'nav.allDecks': { zh: '全部卡组', en: 'All Decks' },

  // Topbar & Shell
  'shell.newNote': { zh: '新建卡片', en: 'New Note' },
  'shell.searchTrigger': { zh: '命令与搜索', en: 'Search & commands' },
  'shell.toggleSidebar': { zh: '切换侧边栏', en: 'Toggle sidebar' },
  'shell.toggleInspector': { zh: '切换检查器', en: 'Toggle inspector' },
  'shell.toggleTheme': { zh: '切换明暗主题', en: 'Toggle theme' },
  'shell.switchLang': { zh: '切换语言', en: 'Switch language' },
  'shell.vaultConnected': { zh: '本地核心已连接', en: 'Local core ready' },
  'shell.vaultOffline': { zh: '核心连接中断', en: 'Core disconnected' },
  'shell.coreLatency': { zh: 'Blood 核心耗时 {ms} ms', en: 'Blood core {ms} ms' },
  'shell.dropTitle': { zh: '松开导入 Anki 卡包 (.apkg)', en: 'Drop to import Anki package (.apkg)' },
  'shell.dropSub': { zh: '将通过本地 Blood 核心无损解析并导入', en: 'Imported directly by the local Blood engine' },

  // Decks Home
  'decks.heroReady': { zh: '今天还有 {count} 张卡片待学', en: '{count} cards ready today' },
  'decks.heroDone': { zh: '今日学习目标已完成', en: 'All caught up for today' },
  'decks.heroEmpty': { zh: '开始构建你的知识记忆库', en: 'Start building your memory vault' },
  'decks.resetAt': { zh: '次日刷新 {time}', en: 'Resets {time}' },
  'decks.viewStats': { zh: '查看统计', en: 'View Stats' },
  'decks.startReview': { zh: '开始复习', en: 'Start Review' },
  'decks.studyDeck': { zh: '复习', en: 'Study' },
  'decks.perCell': { zh: '每刻度 {count} 张', en: '{count} cards per tick' },
  'decks.today': { zh: '今天', en: 'Today' },
  'decks.allClear': { zh: '今日已清', en: 'Clear for today' },
  'decks.searchPlaceholder': { zh: '筛选卡组名称或路径…', en: 'Filter decks by name or path…' },
  'decks.deckCount': { zh: '{count} 个卡组', en: '{count} decks' },
  'decks.viewGrid': { zh: '网格', en: 'Grid' },
  'decks.viewList': { zh: '列表', en: 'List' },
  'decks.importApkg': { zh: '导入 .apkg', en: 'Import .apkg' },
  'decks.newDeck': { zh: '新建卡组', en: 'New Deck' },
  'decks.deckName': { zh: '卡组名称', en: 'Deck Name' },
  'decks.deckNamePlaceholder': { zh: '例如：日语词汇 或 数学::线性代数', en: 'e.g. Japanese or Math::Linear Algebra' },
  'decks.parentDeck': { zh: '上级卡组（可选）', en: 'Parent Deck (optional)' },
  'decks.noParent': { zh: '无（顶层卡组）', en: 'None (top-level)' },
  'decks.due': { zh: '待复习', en: 'Due' },
  'decks.new': { zh: '新卡', en: 'New' },
  'decks.done': { zh: '今日已学', en: 'Done' },
  'decks.totalCards': { zh: '{count} 张卡片', en: '{count} cards' },
  'decks.rename': { zh: '重命名', en: 'Rename' },
  'decks.limits': { zh: '每日上限', en: 'Daily Limits' },
  'decks.exportApkg': { zh: '导出 .apkg', en: 'Export .apkg' },
  'decks.deleteDeck': { zh: '删除卡组', en: 'Delete Deck' },
  'decks.confirmDeleteTitle': { zh: '删除卡组「{name}」？', en: 'Delete deck "{name}"?' },
  'decks.confirmDeleteDesc': {
    zh: '将移除该卡组、子卡组及其中的卡片。已移到其他卡组的卡片仍会保留。此操作无法在页面上撤销。',
    en: 'This removes the deck, its subdecks, and their cards. Cards moved elsewhere are kept. You cannot undo this here.',
  },
  'decks.newLimit': { zh: '每日新卡上限', en: 'New cards / day' },
  'decks.reviewLimit': { zh: '每日复习上限', en: 'Reviews / day' },
  'decks.emptyTitle': { zh: '你的学习库还是空的', en: 'Your vault is empty' },
  'decks.emptyDesc': {
    zh: '可以一键载入包含公式、填空、语音与 45 天记录的示例学习库，或导入现有的 Anki (.apkg) 卡包。',
    en: 'Load the showcase vault with math, cloze, audio & 45-day stats, create your first deck, or import an Anki (.apkg) deck.',
  },
  'decks.seedDemo': { zh: '载入示例学习库', en: 'Load Demo Vault' },
  'decks.noMatch': { zh: '没有匹配的卡组', en: 'No matching decks' },

  // Review Studio
  'review.showAnswer': { zh: '显示答案', en: 'Show Answer' },
  'review.hideAnswer': { zh: '收起答案', en: 'Hide Answer' },
  'review.focus': { zh: '专注模式', en: 'Focus' },
  'review.exitFocus': { zh: '退出专注', en: 'Exit Focus' },
  'review.answered': { zh: '已答 {count}', en: '{count} done' },
  'review.remainingDue': { zh: '待复习 {count}', en: '{count} due' },
  'review.remainingNew': { zh: '新卡 {count}', en: '{count} new' },
  'review.edit': { zh: '编辑', en: 'Edit' },
  'review.undo': { zh: '撤销', en: 'Undo' },
  'review.bury': { zh: '搁置', en: 'Bury' },
  'review.suspend': { zh: '暂停', en: 'Suspend' },
  'review.unsuspend': { zh: '恢复', en: 'Unsuspend' },
  'review.replayAudio': { zh: '重播音频', en: 'Replay Audio' },
  'review.typePlaceholder': { zh: '输入你的答案，按 Enter 比对…', en: 'Type your answer, press Enter to compare…' },
  'review.typeSubmit': { zh: '比对答案', en: 'Check' },
  'review.exactMatch': { zh: '完全一致', en: 'Exact match' },
  'review.exactMatchDesc': { zh: '你的回答「{typed}」与参考答案一致', en: 'Your answer "{typed}" matches' },
  'review.mismatch': { zh: '存在差异', en: 'Check diff' },
  'review.mismatchDesc': { zh: '已标出输入与参考答案的差异', en: 'Differences highlighted below' },
  'review.rating.1': { zh: '重来', en: 'Again' },
  'review.rating.2': { zh: '困难', en: 'Hard' },
  'review.rating.3': { zh: '良好', en: 'Good' },
  'review.rating.4': { zh: '简单', en: 'Easy' },
  'review.completeTitle': { zh: '本轮复习已完成', en: 'Session Complete' },
  'review.completeDesc': {
    zh: '太棒了，当前范围内已没有到期卡片。你可以返回卡组切换学习范围，或查看今日统计。',
    en: 'Well done — no due cards remain in this scope. Return to decks, explore statistics, or add new cards.',
  },
  'review.statReviewed': { zh: '本轮已学', en: 'Reviewed' },
  'review.statAccuracy': { zh: '良好及以上', en: 'Good+' },
  'review.statToday': { zh: '今日总计', en: 'Today Total' },
  'review.backToDecks': { zh: '返回卡组', en: 'Return to Decks' },
  'review.createCard': { zh: '新建卡片', en: 'Create Card' },

  // Browser & Inspector
  'browser.searchPlaceholder': { zh: '搜索卡片内容、卡组或标签…', en: 'Search cards, decks, or tags…' },
  'browser.tagPlaceholder': { zh: '按标签筛选…', en: 'Filter by tag…' },
  'browser.state.all': { zh: '全部', en: 'All' },
  'browser.state.due': { zh: '已到期', en: 'Due' },
  'browser.state.new': { zh: '新卡', en: 'New' },
  'browser.state.suspended': { zh: '已暂停', en: 'Suspended' },
  'browser.state.buried': { zh: '已搁置', en: 'Buried' },
  'browser.col.card': { zh: '卡片', en: 'Card' },
  'browser.col.deck': { zh: '卡组', en: 'Deck' },
  'browser.col.state': { zh: '状态', en: 'State' },
  'browser.col.due': { zh: '到期', en: 'Due' },
  'browser.col.tags': { zh: '标签', en: 'Tags' },
  'browser.totalCount': { zh: '共 {count} 张', en: '{count} cards' },
  'browser.selectedCount': { zh: '已选 {count} 张', en: '{count} selected' },
  'browser.bulkAddTag': { zh: '加标签', en: 'Add Tag' },
  'browser.bulkRemoveTag': { zh: '删标签', en: 'Remove Tag' },
  'browser.bulkMove': { zh: '移动卡组', en: 'Move Deck' },
  'browser.bulkSuspend': { zh: '暂停', en: 'Suspend' },
  'browser.bulkUnsuspend': { zh: '恢复', en: 'Unsuspend' },
  'browser.bulkBury': { zh: '搁置', en: 'Bury' },
  'browser.bulkUnbury': { zh: '取消搁置', en: 'Unbury' },
  'browser.bulkDelete': { zh: '删除', en: 'Delete' },
  'browser.prev': { zh: '上一页', en: 'Prev' },
  'browser.next': { zh: '下一页', en: 'Next' },
  'browser.pageRange': { zh: '第 {from}–{to} / {total} 项', en: '{from}–{to} of {total}' },
  'browser.empty': { zh: '没有找到符合条件的卡片', en: 'No cards match your filters' },

  'inspector.title': { zh: '检查器', en: 'Inspector' },
  'inspector.deckSummary': { zh: '卡组概览', en: 'Deck Summary' },
  'inspector.cardDetail': { zh: '卡片详情', en: 'Card Details' },
  'inspector.preview': { zh: '卡片预览', en: 'Card Preview' },
  'inspector.front': { zh: '正面', en: 'Front' },
  'inspector.back': { zh: '背面', en: 'Back' },
  'inspector.metadata': { zh: '调度信息', en: 'Scheduling' },
  'inspector.state': { zh: '状态', en: 'State' },
  'inspector.reps': { zh: '复习次数', en: 'Reviews' },
  'inspector.lapses': { zh: '遗忘次数', en: 'Lapses' },
  'inspector.noteType': { zh: '模板类型', en: 'Note Type' },
  'inspector.history': { zh: '复习历史', en: 'Review History' },
  'inspector.noHistory': { zh: '暂无复习记录', en: 'No reviews yet' },
  'inspector.emptyHint': { zh: '选择一个卡组或卡片以查看详情', en: 'Select a deck or card to inspect' },
  'inspector.dailyProgress': { zh: '今日限额进度', en: 'Daily Quota' },

  // Editor Studio
  'editor.fieldsTab': { zh: '字段内容', en: 'Fields' },
  'editor.templateTab': { zh: '模板与样式', en: 'Templates & CSS' },
  'editor.save': { zh: '保存', en: 'Save' },
  'editor.saving': { zh: '保存中…', en: 'Saving…' },
  'editor.saved': { zh: '已保存笔记', en: 'Note saved' },
  'editor.newNote': { zh: '新笔记', en: 'New Note' },
  'editor.editingNote': { zh: '正在编辑', en: 'Editing' },
  'editor.bold': { zh: '粗体', en: 'Bold' },
  'editor.code': { zh: '代码', en: 'Code' },
  'editor.inlineMath': { zh: '行内公式', en: 'Inline Math' },
  'editor.blockMath': { zh: '块级公式', en: 'Block Math' },
  'editor.addCloze': { zh: '+ 填空', en: '+ Cloze' },
  'editor.tags': { zh: '标签', en: 'Tags' },
  'editor.tagsPlaceholder': { zh: '输入标签后按 Enter 添加…', en: 'Type tag and press Enter…' },
  'editor.livePreview': { zh: '实时预览', en: 'Live Preview' },
  'editor.frontTemplate': { zh: '正面模板 (qfmt)', en: 'Front Template (qfmt)' },
  'editor.backTemplate': { zh: '背面模板 (afmt)', en: 'Back Template (afmt)' },
  'editor.stylingCss': { zh: '卡片样式 (CSS)', en: 'Card Styling (CSS)' },
  'editor.saveTemplate': { zh: '保存模板', en: 'Save Template' },
  'editor.templateSaved': { zh: '模板与样式已更新', en: 'Template & CSS updated' },
  'editor.deleteNote': { zh: '删除笔记', en: 'Delete Note' },
  'editor.unsaved': { zh: '未保存修改', en: 'Unsaved changes' },

  // Statistics Studio
  'stats.tab.overview': { zh: '总览', en: 'Overview' },
  'stats.tab.calendar': { zh: '日历', en: 'Calendar' },
  'stats.tab.performance': { zh: '表现', en: 'Performance' },
  'stats.tab.cards': { zh: '卡片分布', en: 'Cards' },
  'stats.refresh': { zh: '刷新', en: 'Refresh' },
  'stats.streak': { zh: '连续学习 {days} 天', en: '{days}-day streak' },
  'stats.todayReviews': { zh: '今日复习', en: 'Today Reviews' },
  'stats.todayCards': { zh: '今日卡片', en: 'Cards Studied' },
  'stats.todayTime': { zh: '今日用时', en: 'Study Time' },
  'stats.avgPace': { zh: '平均每题', en: 'Avg / Card' },
  'stats.studyTrend': { zh: '学习趋势', en: 'Study Trend' },
  'stats.dueForecast': { zh: '未来到期预测', en: 'Due Forecast' },
  'stats.overdueCount': { zh: '当前逾期 {count} 张', en: '{count} overdue' },
  'stats.tomorrowCount': { zh: '明日到期 {count} 张', en: '{count} tomorrow' },
  'stats.metric.reviews': { zh: '复习数', en: 'Reviews' },
  'stats.metric.time': { zh: '时长', en: 'Time' },
  'stats.metric.new': { zh: '新学', en: 'New' },
  'stats.metric.added': { zh: '新增', en: 'Added' },
  'stats.period.7': { zh: '7天', en: '7d' },
  'stats.period.30': { zh: '30天', en: '30d' },
  'stats.period.90': { zh: '90天', en: '90d' },
  'stats.period.365': { zh: '1年', en: '1y' },
  'stats.period.0': { zh: '全部', en: 'All' },
  'stats.forecast.14': { zh: '14天', en: '14d' },
  'stats.forecast.30': { zh: '30天', en: '30d' },
  'stats.forecast.90': { zh: '90天', en: '90d' },
  'stats.monthlyCalendar': { zh: '月度学习日历', en: 'Monthly Calendar' },
  'stats.todayBtn': { zh: '今天', en: 'Today' },
  'stats.yearHeatmap': { zh: '365 天学习热力图', en: '365-Day Activity Heatmap' },
  'stats.less': { zh: '少', en: 'Less' },
  'stats.more': { zh: '多', en: 'More' },
  'stats.hourlyPerformance': { zh: '分时段复习量与保持率', en: 'Hourly Activity & Retention' },
  'stats.answerButtons': { zh: '评分按钮分布', en: 'Answer Buttons' },
  'stats.cardMaturity': { zh: '卡片成熟度分布', en: 'Card Maturity' },
  'stats.maturity.new': { zh: '新卡', en: 'New' },
  'stats.maturity.learning': { zh: '学习中', en: 'Learning' },
  'stats.maturity.young': { zh: '近期掌握', en: 'Young' },
  'stats.maturity.mature': { zh: '长期熟记', en: 'Mature' },
  'stats.maturity.suspended': { zh: '已暂停', en: 'Suspended' },
  'stats.totalCards': { zh: '总卡片', en: 'Total Cards' },
  'stats.noData': { zh: '暂无统计数据，开始几次复习后这里会逐渐丰富起来', en: 'No data yet — complete a few reviews to see trends' },
  'stats.reviewsCount': { zh: '{count} 次复习', en: '{count} reviews' },

  // Settings Studio
  'settings.appearance': { zh: '外观与语言', en: 'Appearance & Language' },
  'settings.language': { zh: '界面语言', en: 'Display Language' },
  'settings.languageDesc': { zh: '立即切换整个工作区与卡片提示语言', en: 'Switch interface and study chrome language immediately' },
  'settings.theme': { zh: '主题风格', en: 'Theme' },
  'settings.themeDesc': { zh: '浅色适合白天，深色适合夜间', en: 'Light for daytime, dark for night' },
  'settings.themeLight': { zh: '浅色', en: 'Light' },
  'settings.themeDark': { zh: '深色', en: 'Dark' },
  'settings.reducedMotion': { zh: '减少动态效果', en: 'Reduced Motion' },
  'settings.reducedMotionDesc': { zh: '关闭过渡动画与弹性微交互', en: 'Minimize transitions and spring animations' },
  'settings.studyDay': { zh: '学习日与限额', en: 'Study Day & Limits' },
  'settings.rollover': { zh: '次日切换时间', en: 'Day Rollover Hour' },
  'settings.rolloverDesc': { zh: '在此整点之后才将复习计入新的一天（默认凌晨 4:00）', en: 'Hour when the next study day starts (default 4:00 AM)' },
  'settings.followTz': { zh: '跟随系统时区', en: 'Follow System Timezone' },
  'settings.followTzDesc': { zh: '跨时区旅行时自动按当地日期统计连续天数', en: 'Keep streaks aligned with your local timezone' },
  'settings.scheduler': { zh: '记忆调度引擎', en: 'Scheduler Engine' },
  'settings.activeEngine': { zh: '当前引擎', en: 'Active Engine' },
  'settings.engineFsrs': { zh: 'FSRS-7（内置零依赖）', en: 'FSRS-7 (Built-in)' },
  'settings.engineRwkv': { zh: 'Hybrid RWKV（CBLAS 加速）', en: 'Hybrid RWKV (CBLAS)' },
  'settings.uploadGguf': { zh: '导入 RWKV 模型 (.gguf)', en: 'Import RWKV Model (.gguf)' },
  'settings.rebuildRwkv': { zh: '重建 RWKV 记忆状态', en: 'Rebuild RWKV States' },
  'settings.dataTransfer': { zh: '导入、导出与备份', en: 'Import, Export & Backup' },
  'settings.importApkgDesc': { zh: '支持完整模板、媒体文件、音频与复习进度', en: 'Preserves templates, media, audio, and scheduling' },
  'settings.exportApkgDesc': { zh: '将整个库导出为标准 Anki .apkg 文件', en: 'Export your vault as a standard Anki .apkg archive' },
  'settings.backupExport': { zh: '下载完整备份', en: 'Download Full Backup' },
  'settings.backupRestore': { zh: '从备份恢复', en: 'Restore Backup' },

  // Command Palette & Shortcuts
  'palette.placeholder': { zh: '输入命令、切换页面、搜索卡组或任意卡片…', en: 'Type a command, jump to a view, or search any card…' },
  'palette.group.nav': { zh: '导航', en: 'Navigation' },
  'palette.group.actions': { zh: '快捷操作', en: 'Actions' },
  'palette.group.decks': { zh: '卡组', en: 'Decks' },
  'palette.group.cards': { zh: '匹配卡片', en: 'Matching Cards' },
  'palette.empty': { zh: '没有找到匹配的命令、卡组或卡片', en: 'No matching commands, decks, or cards' },
  'palette.select': { zh: '选择', en: 'Select' },
  'palette.run': { zh: '执行', en: 'Run' },
  'palette.close': { zh: '关闭', en: 'Close' },
  'shell.shortcuts': { zh: '键盘快捷键', en: 'Keyboard Shortcuts' },

  // Custom Study
  'decks.customStudy': { zh: '自定义学习', en: 'Custom Study' },
  'custom.title': { zh: '自定义学习与提前复习', en: 'Custom Study & Study Ahead' },
  'custom.mode.ahead': { zh: '提前复习未来到期卡片', en: 'Study ahead upcoming cards' },
  'custom.mode.aheadDesc': { zh: '将未来 N 天内即将到期的复习卡片提前纳入今日队列', en: 'Pull review cards due within the next N days into today’s session' },
  'custom.mode.lapsed': { zh: '强化近期遗忘卡片', en: 'Reinforce recently lapsed cards' },
  'custom.mode.lapsedDesc': { zh: '集中复习近期答错或历史遗忘次数较高的难点卡片', en: 'Focus on cards rated Again recently or with prior lapses' },
  'custom.mode.limits': { zh: '扩充每日学习限额', en: 'Increase daily study limits' },
  'custom.mode.limitsDesc': { zh: '提升当前卡组的新卡与复习每日配额上限', en: 'Boost daily new and review quotas for the selected scope' },
  'custom.start': { zh: '立即开始', en: 'Start Session' },

  // Review & Inspector FSRS Telemetry
  'review.autoAudio': { zh: '自动发音', en: 'Auto Audio' },
  'review.leech': { zh: '顽固卡', en: 'Leech' },
  'inspector.stability': { zh: '记忆稳定性 S', en: 'Stability (S)' },
  'inspector.difficulty': { zh: '记忆难度 D', en: 'Difficulty (D)' },
  'inspector.retrievability': { zh: '当前提取率 R', en: 'Retrievability (R)' },
  'inspector.interval': { zh: '当前间隔', en: 'Interval' },
  'inspector.loadMoreHistory': { zh: '加载更多记录（已显示 {shown} / {total}）', en: 'Load more ({shown} of {total})' },
  'browser.bulkReset': { zh: '重置进度', en: 'Reset' },
  'browser.bulkSetDue': { zh: '设定期限', en: 'Set Due' },
  'browser.state.learning': { zh: '学习中', en: 'Learning' },
  'browser.state.review': { zh: '复习中', en: 'Review' },

  // Editor Power Tools
  'editor.italic': { zh: '斜体', en: 'Italic' },
  'editor.codeBlock': { zh: '代码块', en: 'Code Block' },
  'editor.table': { zh: '表格', en: 'Table' },
  'editor.furigana': { zh: '注音', en: 'Furigana' },
  'editor.sameCloze': { zh: '同号填空', en: 'Same Cloze' },
  'editor.uploadMedia': { zh: '图片/音频', en: 'Media' },
  'editor.recordAudio': { zh: '录音', en: 'Record' },
  'editor.stopRecord': { zh: '停止录音', en: 'Stop' },
  'editor.pinField': { zh: '固定字段（新建下一张时保留内容）', en: 'Pin field (keep content across new notes)' },
  'editor.bothSides': { zh: '双面', en: 'Both' },
  'editor.dupDetected': { zh: '发现 {count} 条正面内容高度相似的已有笔记', en: '{count} existing note(s) match this front prompt' },
  'editor.openExisting': { zh: '查看已有笔记', en: 'Open existing' },

  // Statistics FSRS & True Retention
  'stats.trueRetention': { zh: '真实记忆保持率（True Retention）', en: 'True Retention (First Daily Review)' },
  'stats.fsrsDistributions': { zh: 'FSRS-7 记忆状态分布直方图', en: 'FSRS-7 Memory State Histograms' },
  'stats.hist.intervals': { zh: '复习间隔分布', en: 'Interval Distribution' },
  'stats.hist.stability': { zh: '稳定性 S 分布', en: 'Stability (S) Distribution' },
  'stats.hist.difficulty': { zh: '难度 D 分布', en: 'Difficulty (D) Distribution' },
  'stats.hist.retrievability': { zh: '提取率 R 分布', en: 'Retrievability (R) Distribution' },

  // Settings FSRS Optimizer & Media Check
  'settings.fsrsTuning': { zh: 'FSRS-7 目标保持率与本地参数优化器', en: 'FSRS-7 Retention & On-Device Optimizer' },
  'settings.desiredRetention': { zh: '目标记忆保持率', en: 'Desired Retention' },
  'settings.maxInterval': { zh: '最大复习间隔（天）', en: 'Maximum Interval (days)' },
  'settings.evaluateFsrs': { zh: '评估校准度', en: 'Evaluate Fit' },
  'settings.optimizeFsrs': { zh: '优化并应用权重', en: 'Optimize & Apply' },
  'settings.resetFsrs': { zh: '恢复默认权重', en: 'Reset Weights' },
  'settings.mediaHealth': { zh: '媒体库健康检查', en: 'Vault Media Health' },
  'settings.checkMedia': { zh: '扫描媒体库', en: 'Scan Media' },
  'settings.cleanMedia': { zh: '清理未引用媒体', en: 'Clean Unused' },

  // Common Buttons & Errors
  'common.cancel': { zh: '取消', en: 'Cancel' },
  'common.confirm': { zh: '确认', en: 'Confirm' },
  'common.create': { zh: '创建', en: 'Create' },
  'common.save': { zh: '保存', en: 'Save' },
  'common.delete': { zh: '删除', en: 'Delete' },
  'common.close': { zh: '关闭', en: 'Close' },
  'common.loading': { zh: '加载中…', en: 'Loading…' },
  'common.retry': { zh: '重试', en: 'Retry' },
  'common.errorPrefix': { zh: '操作失败：', en: 'Action failed: ' },
};

/**
 * Pick localized inline copy directly without a dictionary key.
 * @param {string} lang
 * @param {string} zh
 * @param {string} en
 * @returns {string}
 */
export function pick(lang, zh, en) {
  return lang === 'en' ? en : zh;
}

/**
 * Translate a dictionary key with `{var}` interpolation.
 * @param {string} lang
 * @param {string} key
 * @param {Record<string, string | number>} [vars]
 * @returns {string}
 */
export function t(lang, key, vars = {}) {
  const entry = (isCloud && CLOUD_LABELS[key]) || DICT[key];
  let out = entry ? (lang === 'en' ? entry.en : entry.zh) : key;
  if (vars && typeof vars === 'object') {
    for (const [k, v] of Object.entries(vars)) {
      out = out.replaceAll(`{${k}}`, String(v ?? ''));
    }
  }
  return out;
}

/**
 * Format hierarchical Anki/Recolo deck paths cleanly (`A::B` -> `A › B`).
 * @param {string} path
 * @returns {string}
 */
export function formatDeckPath(path) {
  if (!path) return '';
  return String(path).replaceAll('::', ' › ');
}

/**
 * Format millisecond duration cleanly in Chinese or English.
 * @param {string} lang
 * @param {number} ms
 * @returns {string}
 */
export function formatDurationMs(lang, ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return pick(lang, '0秒', '0s');
  const secs = n / 1000;
  if (secs < 60) {
    const val = secs < 10 ? Math.round(secs * 10) / 10 : Math.round(secs);
    return pick(lang, `${val}秒`, `${val}s`);
  }
  const totalMins = Math.round(secs / 60);
  if (totalMins < 60) {
    return pick(lang, `${totalMins}分`, `${totalMins}m`);
  }
  const h = Math.floor(totalMins / 60);
  const m = totalMins % 60;
  if (m === 0) return pick(lang, `${h}小时`, `${h}h`);
  return pick(lang, `${h}时${m}分`, `${h}h ${m}m`);
}

/**
 * Format interval seconds as a compact human-readable label (fallback when core doesn't supply one).
 * @param {string} lang
 * @param {number} secs
 * @returns {string}
 */
export function formatIntervalSecs(lang, secs) {
  const s = Number(secs);
  if (!Number.isFinite(s) || s <= 0) return pick(lang, '<1分', '<1m');
  if (s < 60) return pick(lang, `${Math.max(1, Math.round(s))}秒`, `${Math.max(1, Math.round(s))}s`);
  const mins = s / 60;
  if (mins < 60) return pick(lang, `${Math.round(mins)}分`, `${Math.round(mins)}m`);
  const hrs = mins / 60;
  if (hrs < 24) return pick(lang, `${Math.round(hrs)}时`, `${Math.round(hrs)}h`);
  const days = hrs / 24;
  if (days < 365) {
    const rounded = days < 10 ? Math.round(days * 10) / 10 : Math.round(days);
    return pick(lang, `${rounded}天`, `${rounded}d`);
  }
  const yrs = Math.round((days / 365) * 10) / 10;
  return pick(lang, `${yrs}年`, `${yrs}y`);
}

/**
 * Localize built-in note type display names without altering custom imported names.
 * @param {string} lang
 * @param {string} name
 * @returns {string}
 */
export function localizeNoteType(lang, name) {
  if (lang === 'en' || !name) return name || '';
  switch (name) {
    case 'Basic': return '基础';
    case 'Cloze': return '填空';
    case 'Basic (and reversed card)': return '基础（含反向卡片）';
    case 'Basic (type in the answer)': return '基础（输入答案）';
    default: return name;
  }
}

/**
 * Localize built-in field names for Chinese display.
 * @param {string} lang
 * @param {string} name
 * @returns {string}
 */
export function localizeFieldName(lang, name) {
  if (lang === 'en' || !name) return name || '';
  switch (name) {
    case 'Front': return '正面';
    case 'Back': return '背面';
    case 'Extra': return '补充';
    case 'Text': return '填空正文';
    case 'Back Extra': return '背面补充';
    default: return name;
  }
}

/**
 * Localize scheduler card states cleanly.
 * @param {string} lang
 * @param {string} state
 * @returns {string}
 */
export function localizeCardState(lang, state) {
  const norm = String(state || '').toLowerCase();
  if (lang === 'en') {
    switch (norm) {
      case 'new': return 'New';
      case 'learning': return 'Learning';
      case 'review': return 'Review';
      case 'relearning': return 'Relearning';
      case 'suspended': return 'Suspended';
      case 'buried': return 'Buried';
      case 'due': return 'Due';
      default: return state || '';
    }
  }
  switch (norm) {
    case 'new': return '新卡';
    case 'learning': return '学习中';
    case 'review': return '复习';
    case 'relearning': return '重学';
    case 'suspended': return '已暂停';
    case 'buried': return '已搁置';
    case 'due': return '已到期';
    default: return state || '';
  }
}

const CLOUD_LABELS = {
  'shell.vaultConnected': { zh: '私人云端学习库', en: 'Private cloud vault' },
  'shell.vaultOffline': { zh: '云端连接中断', en: 'Cloud disconnected' },
  'shell.coreLatency': { zh: '云端处理耗时 {ms} ms', en: 'Cloud processing {ms} ms' },
  'shell.dropSub': { zh: '卡包会保存到你的私人云端学习库', en: 'Your package will be saved to your private cloud vault' },
  'decks.emptyTitle': { zh: '开始你的第一次学习', en: 'Start your first study session' },
  'decks.emptyDesc': {
    zh: '卡片与复习记录保存在你的私人云端学习库。新建卡组、导入 Anki 卡包，或在设置中恢复 Recolo 备份。',
    en: 'Cards and reviews stay in your private cloud vault. Create a deck, import an Anki package, or restore a Recolo backup in Settings.',
  },
  'settings.fsrsTuning': { zh: 'FSRS-7 目标保持率与参数优化', en: 'FSRS-7 retention and optimization' },
  'settings.importApkgDesc': { zh: '导入 Anki 卡片、模板与媒体，按作答历史重算间隔', en: 'Import cards, templates and media. Recalculate intervals from review history.' },
  'settings.exportApkgDesc': { zh: '导出 Anki 兼容卡包。保留完整调度状态请选择下载完整备份。', en: 'Export a compatible Anki package. Use a full backup to preserve exact scheduling.' },
};
