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
  'menu.view': '显示',
  'menu.palette': '命令面板',
  'menu.sidebar': '侧栏',
  'menu.panel': '工作区',
  'menu.shortcuts': '快捷键',
  'notify.approval': '需要你的批准',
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
  'error.deckMissing': '演示文稿不存在',
  'error.deckInvalid': '演示文稿数据无效',
  'update.devBuild': '开发版本不检查更新',
  'update.notDownloaded': '更新尚未下载完成',
  'update.noFeed': '此安装包没有配置更新源',
  'update.network': '无法连接更新服务器，请检查网络后重试',
  'update.notFound': '更新服务器上没有找到版本信息',
  'update.checksum': '更新包校验失败，请稍后重试',
  'update.signature': '更新包签名校验失败',
  'update.unknown': '未知错误',
  'error.checkpointMissing': '检查点不存在',
  'subagent.progress': '{description} · 第 {step} 步：{action}',
  'export.user': '🧑 用户',
  'export.assistant': '🤖 助手',
  'mcp.noCommand': '未填写启动命令',
  'mcp.noUrl': '未填写服务地址',
  'terminal.pipeMode': '（简易终端模式：未加载 node-pty，交互式程序不可用）',
} as const;

export type MainMessageKey = keyof typeof zhCN;

const enUS: { readonly [K in MainMessageKey]: string } = {
  'menu.about': 'About HuaYe Agent',
  'menu.settings': 'Settings…',
  'menu.file': 'File',
  'menu.newChat': 'New Session',
  'menu.openFolder': 'Open Folder…',
  'menu.view': 'View',
  'menu.palette': 'Command Palette',
  'menu.sidebar': 'Sidebar',
  'menu.panel': 'Workspace',
  'menu.shortcuts': 'Keyboard Shortcuts',
  'notify.approval': 'Needs your approval',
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
  'error.deckMissing': 'The presentation no longer exists',
  'error.deckInvalid': 'The presentation data is invalid',
  'update.devBuild': 'Development builds don’t check for updates',
  'update.notDownloaded': 'The update hasn’t finished downloading',
  'update.noFeed': 'This build has no update feed configured',
  'update.network': 'Couldn’t reach the update server — check your connection and try again',
  'update.notFound': 'No version information was found on the update server',
  'update.checksum': 'The update failed verification — please try again later',
  'update.signature': 'The update’s signature couldn’t be verified',
  'update.unknown': 'Unknown error',
  'error.checkpointMissing': 'This checkpoint no longer exists',
  'subagent.progress': '{description} · step {step}: {action}',
  'export.user': '🧑 User',
  'export.assistant': '🤖 Assistant',
  'mcp.noCommand': 'No launch command entered',
  'mcp.noUrl': 'No server URL entered',
  'terminal.pipeMode': '(Basic terminal mode: node-pty isn’t loaded, so interactive programs won’t work)',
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
