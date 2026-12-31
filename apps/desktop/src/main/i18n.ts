import { localizeAction, type AppSettings, type LocalizedText } from '@huaye/shared';

/**
 * 主进程里少量直接给用户看的文案（macOS 菜单、系统通知、原生对话框、更新状态、发送失败提示）。
 * 渲染进程的词典在 renderer/src/i18n，这里刻意不共用：主进程只需要几十条，
 * 不值得把整份界面词典打进主进程包。给模型看的文字（工具结果、系统提示）不在此列，始终保持中文。
 */
export type MainLanguage = AppSettings['language'];

const zhCN = {
  'menu.about': '关于 HuaYe Agent',
  'menu.settings': '设置…',
  'menu.file': '文件',
  'menu.newChat': '新会话',
  'menu.openFolder': '打开文件夹…',
  'menu.closeSession': '关闭会话',
  'menu.view': '显示',
  'menu.palette': '命令面板',
  'menu.sidebar': '侧栏',
  'menu.panel': '工作区',
  'menu.shortcuts': '快捷键',
  'menu.services': '服务',
  'menu.hide': '隐藏 {name}',
  'menu.hideOthers': '隐藏其他',
  'menu.showAll': '全部显示',
  'menu.quit': '退出 {name}',
  'menu.closeWindow': '关闭窗口',
  'menu.edit': '编辑',
  'menu.undo': '撤销',
  'menu.redo': '重做',
  'menu.cut': '剪切',
  'menu.copy': '拷贝',
  'menu.paste': '粘贴',
  'menu.pasteAndMatchStyle': '粘贴并匹配样式',
  'menu.selectAll': '全选',
  'menu.delete': '删除',
  'menu.substitutions': '替换',
  'menu.showSubstitutions': '显示替换',
  'menu.smartQuotes': '智能引号',
  'menu.smartDashes': '智能破折号',
  'menu.textReplacement': '文本替换',
  'menu.speech': '语音',
  'menu.startSpeaking': '开始朗读',
  'menu.stopSpeaking': '停止朗读',
  'menu.actualSize': '实际大小',
  'menu.zoomIn': '放大',
  'menu.zoomOut': '缩小',
  'menu.toggleFullScreen': '切换全屏',
  'menu.reload': '重新加载',
  'menu.devTools': '开发者工具',
  'menu.window': '窗口',
  'menu.minimize': '最小化',
  'menu.zoom': '缩放',
  'menu.bringAllToFront': '前置全部窗口',
  'menu.help': '帮助',
  'notify.approval': '需要你的批准',
  'notify.question': '有问题需要你回答',
  'notify.done': '任务完成',
  'dialog.chooseProject': '选择项目文件夹',
  'error.conversationMissing': '会话不存在',
  'error.conversationBusy': '当前会话正在运行，请先停止或等待完成',
  'error.emptyMessage': '消息内容为空',
  'error.queueFull': '排队的消息已达上限（{count} 条），请等当前运行处理后再发',
  'error.noModel': '还没有选择模型。请先在设置中添加模型服务，并在输入框下方选择模型。',
  'error.providerMissing': '模型服务不存在，可能已被删除，请重新选择模型',
  'error.providerDisabled': '模型服务「{name}」已停用',
  'error.providerNoKey': '模型服务「{name}」还没有填写 API Key',
  'error.projectMissing': '项目不存在',
  'error.assetMissing': '文件不存在，可能已被删除',
  'error.deckMissing': '演示文稿不存在',
  'error.deckInvalid': '演示文稿数据无效',
  'error.memoryMissing': '这条记忆已经不在了，可能刚被删除',
  'error.memoryFull': '这个范围已经存满 {count} 条记忆，请先删掉一些',
  'update.devBuild': '开发版本不检查更新',
  'update.notDownloaded': '更新尚未下载完成',
  'update.noFeed': '此安装包没有配置更新源',
  'update.network': '无法连接更新服务器，请检查网络后重试',
  'update.notFound': '更新服务器上没有找到版本信息',
  'update.checksum': '更新包校验失败，请稍后重试',
  'update.signature': '更新包签名校验失败',
  'update.unknown': '未知错误',
  'cli.latest.network': '连接不上 npm 仓库，查不到最新版本，请检查网络后重试',
  'cli.latest.timeout': 'npm 仓库没有及时响应，查不到最新版本，请稍后重试',
  'cli.latest.invalid': 'npm 仓库返回的内容里没有版本号，请稍后重试',
  'cli.update.failed': '更新没有成功',
  'cli.update.timeout': '更新超过 {minutes} 分钟没有完成，已停止',
  'cli.update.launch': '无法启动 Claude CLI：{reason}',
  'cli.update.broken': '更新命令已结束，但现在的 Claude CLI 无法使用，请重新安装',
  'error.checkpointMissing': '检查点不存在',
  'subagent.progress': '{description} · 第 {step} 步：{action}',
  'export.user': '🧑 用户',
  'export.assistant': '🤖 助手',
  'mcp.noCommand': '未填写启动命令',
  'mcp.noUrl': '未填写服务地址',
  'terminal.pipeMode': '（简易终端模式：未加载 node-pty，交互式程序不可用）',
  'terminal.noShell': '找不到程序 PowerShell',
  'worktree.branchExists': '分支 {branch} 已经存在',
  'worktree.branchConflict': '已有分支 {branch}，和新分支的名字冲突，请在设置里换一个分支前缀',
  'worktree.createFailed': 'Git 无法创建独立副本：{reason}',
  'worktree.notRepo': '这个文件夹不是 Git 仓库，不能创建独立副本',
  'worktree.noCommits': '这个仓库还没有任何提交，先提交一次再创建独立副本',
  'worktree.badPrefix': '「{prefix}」不能用作分支前缀，请在设置里修改',
  'worktree.notWorktree': '这个文件夹已经不是独立副本',
  'worktree.notOurs': '这个文件夹不是独立副本，不能删除',
  'worktree.dirty': '独立副本里有 {count} 个文件没有提交',
  'worktree.removeFailed': 'Git 无法删除独立副本：{reason}',
  'worktree.detached': '独立副本里有 {count} 个提交不属于任何分支，删除后会找不回来。请先为它们建一个分支',
  'pr.mergeStateUnknown': 'GitHub 还没算出这个 PR 能不能合并，请稍后再试',
  'pr.nothingToWaitFor': '这个 PR 没有任何检查可等，GitHub 会立即合并。请刷新后直接合并',
  'pr.cannotAutoMerge': '现在不能开启自动合并（GitHub 返回的状态：{state}）。请先解决冲突或结束草稿状态',
  'pr.autoFixStopped': '持续修复已关闭',
  'pr.autoFixStoppedBody': 'PR #{number}「{title}」自动修复了 {count} 次，检查仍然失败。请看看原因，需要时再重新打开',
  'launch.newline': '不能包含换行',
  'launch.envName': '变量名只能包含字母、数字和下划线',
  'launch.url': '必须是 http 或 https 网址',
  'launch.duplicateName': '「{name}」重复',
  'launch.nothingToRun': '需要 runtimeExecutable、program 或 url 之一',
} as const;

export type MainMessageKey = keyof typeof zhCN;

const enUS: { readonly [K in MainMessageKey]: string } = {
  'menu.about': 'About HuaYe Agent',
  'menu.settings': 'Settings…',
  'menu.file': 'File',
  'menu.newChat': 'New Session',
  'menu.openFolder': 'Open Folder…',
  'menu.closeSession': 'Close Session',
  'menu.view': 'View',
  'menu.palette': 'Command Palette',
  'menu.sidebar': 'Sidebar',
  'menu.panel': 'Workspace',
  'menu.shortcuts': 'Keyboard Shortcuts',
  'menu.services': 'Services',
  'menu.hide': 'Hide {name}',
  'menu.hideOthers': 'Hide Others',
  'menu.showAll': 'Show All',
  'menu.quit': 'Quit {name}',
  'menu.closeWindow': 'Close Window',
  'menu.edit': 'Edit',
  'menu.undo': 'Undo',
  'menu.redo': 'Redo',
  'menu.cut': 'Cut',
  'menu.copy': 'Copy',
  'menu.paste': 'Paste',
  'menu.pasteAndMatchStyle': 'Paste and Match Style',
  'menu.selectAll': 'Select All',
  'menu.delete': 'Delete',
  'menu.substitutions': 'Substitutions',
  'menu.showSubstitutions': 'Show Substitutions',
  'menu.smartQuotes': 'Smart Quotes',
  'menu.smartDashes': 'Smart Dashes',
  'menu.textReplacement': 'Text Replacement',
  'menu.speech': 'Speech',
  'menu.startSpeaking': 'Start Speaking',
  'menu.stopSpeaking': 'Stop Speaking',
  'menu.actualSize': 'Actual Size',
  'menu.zoomIn': 'Zoom In',
  'menu.zoomOut': 'Zoom Out',
  'menu.toggleFullScreen': 'Toggle Full Screen',
  'menu.reload': 'Reload',
  'menu.devTools': 'Developer Tools',
  'menu.window': 'Window',
  'menu.minimize': 'Minimize',
  'menu.zoom': 'Zoom',
  'menu.bringAllToFront': 'Bring All to Front',
  'menu.help': 'Help',
  'notify.approval': 'Needs your approval',
  'notify.question': 'Needs your answer',
  'notify.done': 'Task complete',
  'dialog.chooseProject': 'Choose a Project Folder',
  'error.conversationMissing': 'This chat no longer exists',
  'error.conversationBusy': 'This chat is still running — stop it or wait for it to finish',
  'error.emptyMessage': 'The message is empty',
  'error.queueFull': 'Too many queued messages ({count}) — wait for the current run to pick them up',
  'error.noModel':
    'No model selected. Add a model provider in Settings, then pick a model below the composer.',
  'error.providerMissing':
    'The model provider no longer exists — it may have been deleted. Please choose another model',
  'error.providerDisabled': 'The model provider “{name}” is turned off',
  'error.providerNoKey': 'The model provider “{name}” has no API key yet',
  'error.projectMissing': 'The project no longer exists',
  'error.assetMissing': 'The file no longer exists',
  'error.deckMissing': 'The presentation no longer exists',
  'error.deckInvalid': 'The presentation data is invalid',
  'error.memoryMissing': 'This memory no longer exists. It may have just been deleted.',
  'error.memoryFull': 'This scope already has {count} memories. Delete some first.',
  'update.devBuild': 'Development builds don’t check for updates',
  'update.notDownloaded': 'The update hasn’t finished downloading',
  'update.noFeed': 'This build has no update feed configured',
  'update.network': 'Couldn’t reach the update server — check your connection and try again',
  'update.notFound': 'No version information was found on the update server',
  'update.checksum': 'The update failed verification — please try again later',
  'update.signature': 'The update’s signature couldn’t be verified',
  'update.unknown': 'Unknown error',
  'cli.latest.network': 'Couldn’t reach the npm registry to look up the latest version — check your connection and try again',
  'cli.latest.timeout': 'The npm registry took too long to respond — please try again later',
  'cli.latest.invalid': 'The npm registry’s response had no version number — please try again later',
  'cli.update.failed': 'The update didn’t succeed',
  'cli.update.timeout': 'The update didn’t finish within {minutes} minutes and was stopped',
  'cli.update.launch': 'Couldn’t start the Claude CLI: {reason}',
  'cli.update.broken': 'The update command finished, but the Claude CLI no longer works — please reinstall it',
  'error.checkpointMissing': 'This checkpoint no longer exists',
  'subagent.progress': '{description} · step {step}: {action}',
  'export.user': '🧑 User',
  'export.assistant': '🤖 Assistant',
  'mcp.noCommand': 'No launch command entered',
  'mcp.noUrl': 'No server URL entered',
  'terminal.pipeMode': '(Basic terminal mode: node-pty isn’t loaded, so interactive programs won’t work)',
  'terminal.noShell': 'Program not found: PowerShell',
  'worktree.branchExists': 'Branch {branch} already exists',
  'worktree.branchConflict': 'A branch named {branch} already exists and conflicts with the new one. Change the branch prefix in Settings',
  'worktree.createFailed': 'Git could not create the worktree: {reason}',
  'worktree.notRepo': 'This folder is not a Git repository, so it cannot have a worktree',
  'worktree.noCommits': 'This repository has no commits yet. Commit once, then create the worktree',
  'worktree.badPrefix': '“{prefix}” cannot be used as a branch prefix. Change it in Settings',
  'worktree.notWorktree': 'This folder is no longer a worktree',
  'worktree.notOurs': 'This folder is not a worktree and cannot be removed',
  'worktree.dirty': 'The worktree has {count} uncommitted files',
  'worktree.removeFailed': 'Git could not remove the worktree: {reason}',
  'worktree.detached': 'The worktree has {count} commits that are not on any branch and would be lost. Create a branch for them first',
  'pr.mergeStateUnknown': 'GitHub hasn’t worked out whether this pull request can be merged yet — try again shortly',
  'pr.nothingToWaitFor': 'This pull request has no checks to wait for, so GitHub would merge right away. Refresh, then merge directly',
  'pr.cannotAutoMerge': 'Auto-merge can’t be turned on right now (GitHub reports {state}). Resolve conflicts or mark the pull request as ready first',
  'pr.autoFixStopped': 'Keep fixing was turned off',
  'pr.autoFixStoppedBody': 'Checks on PR #{number} “{title}” still fail after {count} automatic fixes. Take a look, then turn it back on if you need it',
  'launch.newline': 'must not contain line breaks',
  'launch.envName': 'variable names can only contain letters, numbers and underscores',
  'launch.url': 'must be an http or https URL',
  'launch.duplicateName': '“{name}” is used more than once',
  'launch.nothingToRun': 'needs one of runtimeExecutable, program or url',
};

export const MAIN_DICTIONARIES: Record<MainLanguage, { readonly [K in MainMessageKey]: string }> = {
  'zh-CN': zhCN,
  'en-US': enUS,
};

// 默认中文：单元测试和设置尚未读出前的早期报错都按中文，与渲染进程的默认值一致
let currentLanguage: () => MainLanguage = () => 'zh-CN';

/** 启动时接上设置存储；之后每次取文案都读最新设置，切换语言无需重启 */
export function initMainI18n(getLanguage: () => MainLanguage): void {
  currentLanguage = getLanguage;
}

function language(): MainLanguage {
  try {
    return currentLanguage();
  } catch {
    // 数据库已关闭（退出过程中）时仍要能给出文案
    return 'zh-CN';
  }
}

/**
 * 渲染包内产出的结构化文案（操作摘要、权限原因），模板在 @huaye/shared。
 * ref 缺失或含未知 key 时退回中文原文，与渲染进程的兜底一致。
 */
export function mtText(ref: LocalizedText | undefined, fallback: string): string {
  return ref ? (localizeAction(ref, language()) ?? fallback) : fallback;
}

export function mt(key: MainMessageKey, params?: Readonly<Record<string, string | number>>): string {
  const lang = language();
  const text = MAIN_DICTIONARIES[lang]?.[key] ?? zhCN[key];
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (m, name: string) => (name in params ? String(params[name]) : m));
}
