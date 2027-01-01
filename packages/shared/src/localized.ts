import { z } from 'zod';

/**
 * 可本地化的文案引用：包内只产出「key + 参数」，由界面按当前语言渲染。
 *
 * 为什么不直接在包里出英文：packages/* 不能依赖应用的 i18n，而操作摘要 / 权限原因
 * 既要以中文写进审计库、发给模型，又要在界面上跟随语言切换。两份文本由同一个模板生成，
 * 所以中文存档与中文界面永远一致。
 *
 * key 用 string 而不是 ActionTextKey：审计库里可能有更新版本写入的未知 key，读取时要能兜底而不是报错。
 */
export type LocalizedScalar = string | number | LocalizedText;
export type LocalizedParam = LocalizedScalar | ReadonlyArray<LocalizedScalar>;

export interface LocalizedText {
  key: string;
  params?: Readonly<Record<string, LocalizedParam>>;
}

export type LocalizedLanguage = 'zh-CN' | 'en-US';

export const localizedTextSchema: z.ZodType<LocalizedText> = z.lazy(() => {
  const scalar = z.union([z.string(), z.number(), localizedTextSchema]);
  return z.object({
    key: z.string(),
    params: z.record(z.string(), z.union([scalar, z.array(scalar)])).optional(),
  });
});

/**
 * 操作摘要（action.*）与权限判定原因（decision.*）的中文模板。
 * 中文措辞即审计库 / 模型看到的原文，改动会让新旧记录不一致，非必要不要改。
 */
export const ACTION_TEXT_ZH = {
  'action.read': '读取 {path}',
  'action.write': '写入 {path}',
  'action.edit': '编辑 {path}',
  'action.listDir': '列出 {path}',
  'action.glob': '查找 {pattern}',
  'action.grep': '搜索 /{pattern}/',
  'action.shell': '执行 {command}',
  'action.shellDescribed': '{description}：{command}',
  'action.shellBackground': '在后台执行 {command}',
  'action.shellBackgroundDescribed': '{description}（后台运行）：{command}',
  'action.shellOutput': '查看后台命令 {id} 的输出',
  'action.shellKill': '停止后台命令 {id}',
  'action.shellList': '列出后台命令',
  'action.webFetch': '读取网页 {url}',
  'action.webSearch': '搜索「{query}」',
  'action.generateImage': '生成图片：{prompt}',
  'action.generateVideo': '生成视频：{prompt}',
  'action.deckCreate': '创建演示文稿「{title}」',
  'action.deckUntitled': '未命名',
  'action.deckEdit': '修改幻灯片：{op} 第 {index} 页',
  'action.patchAdd': '新建 {path}',
  'action.patchDelete': '删除 {path}',
  'action.patchMove': '修改并移动 {path} → {to}',
  'action.patchUpdate': '修改 {path}',
  'action.patchMany': '修改 {count} 个文件',
  'action.todo': '更新任务清单（{count} 项）',
  'action.subagent': '子代理：{description}',
  'action.readDocument': '读取文档 {path}',
  'action.writeDocument': '生成文档 {path}',
  'action.orchestrate': '编排：{title}（{count} 个子代理）',
  'action.skill': '加载技能 {skill}',
  'action.toolSearch': '加载工具 {query}',
  'action.mcp': '调用 {server} 的 {tool}',
  'action.mcpArgs': '调用 {server} 的 {tool}：{args}',
  'action.sessionList': '查看会话列表',
  'action.sessionRead': '读取会话「{title}」',
  'action.sessionSend': '给会话「{title}」发消息：{message}',
  'action.sessionRename': '把会话「{title}」重命名为「{to}」',
  'action.sessionArchive': '归档会话「{title}」',
  'action.sessionUnarchive': '取消归档会话「{title}」',
  'action.suggestTask': '建议任务「{title}」',
  'action.askUser': '向用户提问：{question}',
  'action.computerAccess': '申请查看程序：{apps}',
  'action.computerControl': '申请操作程序：{apps}',
  'action.computerClick': '点击程序窗口的 ({x}, {y})',
  'action.computerType': '在程序窗口里输入「{text}」',
  'action.computerKey': '在程序窗口里按 {keys}',
  'action.computerScroll': '滚动程序窗口',
  'action.computerScreenshot': '截取程序窗口：{app}',
  'action.computerScreenshotAny': '截取已授权程序的窗口',
  'action.memorySave': '记住「{title}」',
  'action.memoryDelete': '忘掉「{title}」',
  'action.memoryRead': '读取 {count} 条记忆',
  'action.showChart': '显示图表：{title}',
  'action.showWidget': '显示：{title}',
  'action.markChapter': '标记章节：{title}',
  'action.scheduleWakeup': '安排稍后回来：{reason}',
  'action.stopLoop': '结束循环：{reason}',
  'action.reportReview': '展示代码审查结果（{count} 个问题）',
  'action.browserOpen': '打开网页 {url}',
  'action.browserScreenshot': '网页截图',
  'action.browserReadText': '读取网页文字',
  'action.browserConsole': '读取控制台',
  'action.browserClick': '点击「{target}」',
  'action.browserType': '在 {selector} 填写「{text}」',
  'action.browserTypeSubmit': '在 {selector} 填写「{text}」并提交',
  'action.browserOnHost': '{action}（{host}）',
  'action.devServerConnect': '连接开发服务器 {url}',
  'action.devServerList': '查看开发服务器',
  'action.devServerStop': '停止开发服务器 {name}',
  'action.devServerLogs': '查看 {name} 的日志',

  'decision.listSeparator': '、',
  'decision.mode.plan': '计划模式',
  'decision.mode.ask': '手动模式',
  'decision.mode.auto': '接受编辑模式',
  'decision.mode.full': '跳过权限模式',
  'decision.mode.smart': '自动模式',
  'decision.reviewUnsure': '{mode}：没能判断这个操作是否安全（{detail}），需要你确认',
  'decision.reviewPausedStreak': '{mode}：已经连续拦下 {count} 次，这一轮余下的操作改为由你确认',
  'decision.reviewPausedTotal': '{mode}：这一轮已经拦下 {count} 次，余下的操作改为由你确认',
  'decision.ruleAllow': '命中允许规则 {pattern}',
  'decision.ruleDeny': '命中拒绝规则 {pattern}',
  'decision.readOutsideAsk': '{mode}：读取工作区外的文件需要确认',
  'decision.readAuto': '{mode}：读取文件自动允许',
  'decision.readOpAuto': '{mode}：读取操作自动允许',
  'decision.writeDenied': '{mode}：禁止修改文件',
  'decision.writeAsk': '{mode}：修改文件前需要确认',
  'decision.writeNoProject': '{mode}：未打开项目，修改文件需要确认',
  'decision.writeWorkspaceAuto': '{mode}：工作区内文件修改自动允许',
  'decision.writeOutsideAsk': '{mode}：修改工作区外的文件需要确认',
  'decision.writeAuto': '{mode}：文件修改自动允许',
  'decision.writeUnknownAsk': '{mode}：无法确定写入位置，需要确认',
  'decision.execAuto': '{mode}：命令自动执行',
  'decision.execReadonlyAllowed': '{mode}：只读命令允许执行',
  'decision.execNoProject': '{mode}：未打开项目，执行命令需要确认',
  'decision.execNotReadonlyDenied': '{mode}：禁止执行非只读命令「{command}」',
  'decision.execAsk': '{mode}：执行命令前需要确认',
  'decision.execNotAllowlisted': '{mode}：命令「{command}」不在自动允许清单中，需要确认',
  'decision.execReadonlyAuto': '{mode}：只读命令自动允许',
  'decision.execSafeDevAuto': '{mode}：安全开发命令自动允许',
  'decision.execDenied': '{mode}：禁止执行命令',
  'decision.execOpAsk': '{mode}：执行操作需要确认',
  'decision.execUnsafe': '{mode}：命令{issues}，无法安全判定，需要确认',
  'decision.redirectDynamic': '{mode}：重定向目标无法静态确定，需要确认',
  'decision.redirectTo': '{reason}（重定向到 {target}）',
  'decision.emptySegment': '{mode}：空命令',
  'decision.commandEmpty': '命令为空，无法判定',
  'decision.commandUnparsable': '无法解析命令，需要确认',
  'decision.meta': '元操作无需确认',
  'decision.networkDenied': '{mode}：禁止访问网络',
  'decision.networkAuto': '{mode}：网络访问自动允许',
  'decision.networkAsk': '{mode}：访问网络需要确认',
  'decision.networkHostsAsk': '{mode}：访问网络（{hosts}）需要确认',
  'decision.generateAsk': '{mode}：生成内容需要确认',
  'decision.generateAuto': '{mode}：生成内容自动允许',
  'decision.unsafe.redirectNoTarget': '重定向缺少目标',
  'decision.unsafe.substitutionUnclosed': '命令替换未闭合',
  'decision.unsafe.backtick': '包含反引号命令替换',
  'decision.unsafe.dollarParen': '包含命令替换 $(...)',
  'decision.unsafe.processSubst': '包含进程替换',
  'decision.unsafe.quoteUnclosed': '引号未闭合',
  'decision.unsafe.heredoc': '包含 heredoc',
  'decision.unsafe.nestedTooDeep': '命令嵌套过深',
  'decision.unsafe.nestedShell': '包含嵌套 shell 脚本',
  'decision.blacklist.readSensitive': '安全黑名单：禁止读取{label}（{path}）',
  'decision.blacklist.writeSensitive': '安全黑名单：禁止写入{label}（{path}）',
  'decision.blacklist.systemDir': '安全黑名单：禁止修改系统关键目录（{path}）',
  'decision.blacklist.recursiveDelete': '安全黑名单：禁止递归删除根目录、盘符根或家目录',
  'decision.blacklist.bulkDelete': '安全黑名单：禁止在根目录或家目录批量删除',
  'decision.blacklist.recursivePerm': '安全黑名单：禁止递归修改根目录或家目录的权限',
  'decision.blacklist.disk': '安全黑名单：禁止格式化或直接写入磁盘',
  'decision.blacklist.power': '安全黑名单：禁止关机或重启',
  'decision.blacklist.remoteScriptPipe': '安全黑名单：禁止下载远程脚本后直接执行（curl … | sh）',
  'decision.blacklist.remoteScript': '安全黑名单：禁止下载远程脚本后直接执行',
  'decision.blacklist.accessSensitive': '安全黑名单：禁止访问{label}',
  'decision.blacklist.forkBomb': '安全黑名单：禁止 fork bomb',
  'decision.blacklist.secretsText': '安全黑名单：禁止访问密钥 / 凭据敏感目录',
  'decision.sensitive.ssh': 'SSH 密钥目录',
  'decision.sensitive.aws': 'AWS 凭据目录',
  'decision.sensitive.gpg': 'GPG 密钥目录',
  'decision.sensitive.azure': 'Azure 凭据目录',
  'decision.sensitive.kube': 'Kubernetes 凭据目录',
  'decision.sensitive.docker': 'Docker 凭据',
  'decision.sensitive.gcloud': 'Google Cloud 凭据目录',
  'decision.sensitive.netrc': '.netrc 凭据',
  'decision.sensitive.gitCredentials': 'Git 凭据',
  'decision.sensitive.pgpass': 'PostgreSQL 凭据',
  'decision.sensitive.passwordStore': '密码库',
  'decision.sensitive.keyring': '系统钥匙串',
  'decision.sensitive.browser': '浏览器配置',
  'decision.sensitive.browserCookies': '浏览器 Cookie',
  'decision.sensitive.windowsCredentials': 'Windows 凭据',
  'decision.sensitive.windowsDpapi': 'Windows 数据保护密钥',
  'decision.sensitive.shadow': '系统密码文件',
  'decision.sensitive.sudoers': 'sudo 配置',
  'decision.sensitive.custom': '敏感路径',
} as const;

export type ActionTextKey = keyof typeof ACTION_TEXT_ZH;

/** 英文模板；需要单复数的用 `|` 分隔「单数|复数」并传数字 count，规则与界面词典相同 */
export const ACTION_TEXT_EN: { readonly [K in ActionTextKey]: string } = {
  'action.read': 'Read {path}',
  'action.write': 'Write {path}',
  'action.edit': 'Edit {path}',
  'action.listDir': 'List {path}',
  'action.glob': 'Find {pattern}',
  'action.grep': 'Search /{pattern}/',
  'action.shell': 'Run {command}',
  'action.shellDescribed': '{description}: {command}',
  'action.shellBackground': 'Run in the background: {command}',
  'action.shellBackgroundDescribed': '{description} (in the background): {command}',
  'action.shellOutput': 'View output of background command {id}',
  'action.shellKill': 'Stop background command {id}',
  'action.shellList': 'List background commands',
  'action.webFetch': 'Fetch {url}',
  'action.webSearch': 'Search the web for “{query}”',
  'action.generateImage': 'Generate image: {prompt}',
  'action.generateVideo': 'Generate video: {prompt}',
  'action.deckCreate': 'Create presentation “{title}”',
  'action.deckUntitled': 'Untitled',
  'action.deckEdit': 'Edit slides: {op} slide {index}',
  'action.patchAdd': 'Create {path}',
  'action.patchDelete': 'Delete {path}',
  'action.patchMove': 'Modify and move {path} → {to}',
  'action.patchUpdate': 'Modify {path}',
  'action.patchMany': 'Modify {count} file|Modify {count} files',
  'action.todo': 'Update task list ({count} item)|Update task list ({count} items)',
  'action.subagent': 'Subagent: {description}',
  'action.readDocument': 'Read document {path}',
  'action.writeDocument': 'Create document {path}',
  'action.orchestrate': 'Orchestrate: {title} ({count} subagent)|Orchestrate: {title} ({count} subagents)',
  'action.skill': 'Load skill {skill}',
  'action.toolSearch': 'Load tools {query}',
  'action.mcp': 'Call {tool} on {server}',
  'action.mcpArgs': 'Call {tool} on {server}: {args}',
  'action.sessionList': 'List sessions',
  'action.sessionRead': 'Read session “{title}”',
  'action.sessionSend': 'Send a message to session “{title}”: {message}',
  'action.sessionRename': 'Rename session “{title}” to “{to}”',
  'action.sessionArchive': 'Archive session “{title}”',
  'action.sessionUnarchive': 'Unarchive session “{title}”',
  'action.suggestTask': 'Suggest task “{title}”',
  'action.askUser': 'Ask the user: {question}',
  'action.computerAccess': 'Ask to look at: {apps}',
  'action.computerControl': 'Ask to use: {apps}',
  'action.computerClick': 'Click the app window at ({x}, {y})',
  'action.computerType': 'Type “{text}” in the app window',
  'action.computerKey': 'Press {keys} in the app window',
  'action.computerScroll': 'Scroll the app window',
  'action.computerScreenshot': 'Capture a window of {app}',
  'action.computerScreenshotAny': 'Capture a window of an allowed app',
  'action.memorySave': 'Remember “{title}”',
  'action.memoryDelete': 'Forget “{title}”',
  'action.memoryRead': 'Read {count} memory|Read {count} memories',
  'action.showChart': 'Show chart: {title}',
  'action.showWidget': 'Show: {title}',
  'action.markChapter': 'Mark chapter: {title}',
  'action.scheduleWakeup': 'Schedule a check-back: {reason}',
  'action.stopLoop': 'End the loop: {reason}',
  'action.reportReview': 'Show code review results ({count} findings)',
  'action.browserOpen': 'Open {url}',
  'action.browserScreenshot': 'Take a screenshot of the page',
  'action.browserReadText': 'Read the page text',
  'action.browserConsole': 'Read the console',
  'action.browserClick': 'Click “{target}”',
  'action.browserType': 'Enter “{text}” in {selector}',
  'action.browserTypeSubmit': 'Enter “{text}” in {selector} and submit',
  'action.browserOnHost': '{action} ({host})',
  'action.devServerConnect': 'Connect to dev server {url}',
  'action.devServerList': 'List dev servers',
  'action.devServerStop': 'Stop dev server {name}',
  'action.devServerLogs': 'View logs of {name}',

  'decision.listSeparator': ', ',
  'decision.mode.plan': 'Plan mode',
  'decision.mode.ask': 'Manual mode',
  'decision.mode.auto': 'Accept edits mode',
  'decision.mode.full': 'Bypass permissions mode',
  'decision.mode.smart': 'Auto mode',
  'decision.reviewUnsure': '{mode}: couldn’t tell whether this is safe ({detail}), so it needs your confirmation',
  'decision.reviewPausedStreak': '{mode}: {count} actions in a row were blocked, so the rest of this run needs your confirmation',
  'decision.reviewPausedTotal': '{mode}: {count} actions were blocked in this run, so the rest needs your confirmation',
  'decision.ruleAllow': 'Matches allow rule {pattern}',
  'decision.ruleDeny': 'Matches deny rule {pattern}',
  'decision.readOutsideAsk': '{mode}: reading files outside the workspace needs confirmation',
  'decision.readAuto': '{mode}: reading files is allowed automatically',
  'decision.readOpAuto': '{mode}: reads are allowed automatically',
  'decision.writeDenied': '{mode}: modifying files isn’t allowed',
  'decision.writeAsk': '{mode}: modifying files needs confirmation',
  'decision.writeNoProject': '{mode}: no project is open, so modifying files needs confirmation',
  'decision.writeWorkspaceAuto': '{mode}: changes to files in the workspace are allowed automatically',
  'decision.writeOutsideAsk': '{mode}: modifying files outside the workspace needs confirmation',
  'decision.writeAuto': '{mode}: file changes are allowed automatically',
  'decision.writeUnknownAsk': '{mode}: the write location can’t be determined, so confirmation is needed',
  'decision.execAuto': '{mode}: commands run automatically',
  'decision.execReadonlyAllowed': '{mode}: read-only commands are allowed',
  'decision.execNoProject': '{mode}: no project is open, so running commands needs confirmation',
  'decision.execNotReadonlyDenied': '{mode}: commands that aren’t read-only can’t run (“{command}”)',
  'decision.execAsk': '{mode}: running commands needs confirmation',
  'decision.execNotAllowlisted': '{mode}: “{command}” isn’t on the auto-allow list, so it needs confirmation',
  'decision.execReadonlyAuto': '{mode}: read-only commands are allowed automatically',
  'decision.execSafeDevAuto': '{mode}: safe development commands are allowed automatically',
  'decision.execDenied': '{mode}: running commands isn’t allowed',
  'decision.execOpAsk': '{mode}: this operation needs confirmation',
  'decision.execUnsafe': '{mode}: the command {issues}, so it can’t be checked safely and needs confirmation',
  'decision.redirectDynamic': '{mode}: the redirect target can’t be determined, so confirmation is needed',
  'decision.redirectTo': '{reason} (redirects to {target})',
  'decision.emptySegment': '{mode}: empty command',
  'decision.commandEmpty': 'The command is empty and can’t be checked',
  'decision.commandUnparsable': 'The command couldn’t be parsed, so confirmation is needed',
  'decision.meta': 'Internal operations don’t need confirmation',
  'decision.networkDenied': '{mode}: network access isn’t allowed',
  'decision.networkAuto': '{mode}: network access is allowed automatically',
  'decision.networkAsk': '{mode}: network access needs confirmation',
  'decision.networkHostsAsk': '{mode}: network access ({hosts}) needs confirmation',
  'decision.generateAsk': '{mode}: generating content needs confirmation',
  'decision.generateAuto': '{mode}: generating content is allowed automatically',
  'decision.unsafe.redirectNoTarget': 'has a redirect without a target',
  'decision.unsafe.substitutionUnclosed': 'has an unclosed command substitution',
  'decision.unsafe.backtick': 'contains a backtick command substitution',
  'decision.unsafe.dollarParen': 'contains a $(...) command substitution',
  'decision.unsafe.processSubst': 'contains a process substitution',
  'decision.unsafe.quoteUnclosed': 'has an unclosed quote',
  'decision.unsafe.heredoc': 'contains a heredoc',
  'decision.unsafe.nestedTooDeep': 'is nested too deeply',
  'decision.unsafe.nestedShell': 'contains a nested shell script',
  'decision.blacklist.readSensitive': 'Blocked for safety: reading {label} isn’t allowed ({path})',
  'decision.blacklist.writeSensitive': 'Blocked for safety: writing to {label} isn’t allowed ({path})',
  'decision.blacklist.systemDir': 'Blocked for safety: modifying system folders isn’t allowed ({path})',
  'decision.blacklist.recursiveDelete':
    'Blocked for safety: recursively deleting the root, a drive root or the home folder isn’t allowed',
  'decision.blacklist.bulkDelete':
    'Blocked for safety: bulk deleting in the root or home folder isn’t allowed',
  'decision.blacklist.recursivePerm':
    'Blocked for safety: recursively changing permissions on the root or home folder isn’t allowed',
  'decision.blacklist.disk': 'Blocked for safety: formatting or writing directly to disks isn’t allowed',
  'decision.blacklist.power': 'Blocked for safety: shutting down or restarting isn’t allowed',
  'decision.blacklist.remoteScriptPipe':
    'Blocked for safety: running a downloaded script directly isn’t allowed (curl … | sh)',
  'decision.blacklist.remoteScript': 'Blocked for safety: running a downloaded script directly isn’t allowed',
  'decision.blacklist.accessSensitive': 'Blocked for safety: accessing {label} isn’t allowed',
  'decision.blacklist.forkBomb': 'Blocked for safety: fork bombs aren’t allowed',
  'decision.blacklist.secretsText': 'Blocked for safety: accessing key or credential folders isn’t allowed',
  'decision.sensitive.ssh': 'the SSH key folder',
  'decision.sensitive.aws': 'AWS credentials',
  'decision.sensitive.gpg': 'GPG keys',
  'decision.sensitive.azure': 'Azure credentials',
  'decision.sensitive.kube': 'Kubernetes credentials',
  'decision.sensitive.docker': 'Docker credentials',
  'decision.sensitive.gcloud': 'Google Cloud credentials',
  'decision.sensitive.netrc': '.netrc credentials',
  'decision.sensitive.gitCredentials': 'Git credentials',
  'decision.sensitive.pgpass': 'PostgreSQL credentials',
  'decision.sensitive.passwordStore': 'the password store',
  'decision.sensitive.keyring': 'the system keychain',
  'decision.sensitive.browser': 'browser profiles',
  'decision.sensitive.browserCookies': 'browser cookies',
  'decision.sensitive.windowsCredentials': 'Windows credentials',
  'decision.sensitive.windowsDpapi': 'Windows data protection keys',
  'decision.sensitive.shadow': 'the system password file',
  'decision.sensitive.sudoers': 'sudo configuration',
  'decision.sensitive.custom': 'a sensitive path',
};

export const ACTION_TEXT: Readonly<Record<LocalizedLanguage, { readonly [K in ActionTextKey]: string }>> = {
  'zh-CN': ACTION_TEXT_ZH,
  'en-US': ACTION_TEXT_EN,
};

/** 构造引用；key 受类型约束，防止产出模板里不存在的 key */
export function lt(key: ActionTextKey, params?: Readonly<Record<string, LocalizedParam>>): LocalizedText {
  return params ? { key, params } : { key };
}

const PLACEHOLDER = /\{(\w+)\}/g;

/**
 * 按给定词典渲染引用，嵌套引用与列表参数递归渲染。
 * 任一层 key 在词典里查不到时返回 null，交给调用方退回存档文本——宁可显示旧中文也不显示半截译文。
 */
export function formatLocalized(
  ref: LocalizedText,
  lookup: (key: string) => string | undefined,
  lang: LocalizedLanguage,
): string | null {
  const raw = lookup(ref.key);
  if (raw === undefined) return null;
  const resolved: Record<string, string> = {};
  const one = (v: LocalizedScalar): string | null =>
    typeof v === 'object' ? formatLocalized(v, lookup, lang) : String(v);
  for (const [name, value] of Object.entries(ref.params ?? {})) {
    if (Array.isArray(value)) {
      const parts = (value as ReadonlyArray<LocalizedScalar>).map(one);
      if (parts.some((p) => p === null)) return null;
      resolved[name] = parts.join(lookup('decision.listSeparator') ?? '、');
    } else {
      const s = one(value as LocalizedScalar);
      if (s === null) return null;
      resolved[name] = s;
    }
  }
  let text = raw;
  const count = ref.params?.count;
  if (typeof count === 'number' && raw.includes('|')) {
    const forms = raw.split('|');
    const singular = new Intl.PluralRules(lang).select(count) === 'one';
    text = (singular ? forms[0] : forms[forms.length - 1]) ?? raw;
  }
  return text.replace(PLACEHOLDER, (m, name: string) => resolved[name] ?? m);
}

/** 用内置模板渲染；含未知 key 时返回 null，调用方退回存档文本 */
export function localizeAction(ref: LocalizedText, lang: LocalizedLanguage): string | null {
  const dict: Readonly<Record<string, string>> = ACTION_TEXT[lang] ?? ACTION_TEXT_ZH;
  // hasOwn：key 可能来自数据库，不能让 'constructor' 之类命中原型链
  return formatLocalized(ref, (k) => (Object.hasOwn(dict, k) ? dict[k] : undefined), lang);
}

/** 生成存档 / 模型用的中文文本；未知 key 只会在模板被删除后出现，此时退回 key 本身 */
export function actionText(ref: LocalizedText, lang: LocalizedLanguage = 'zh-CN'): string {
  return localizeAction(ref, lang) ?? ref.key;
}

/** 工具 describe() 用：同时给出中文摘要（存档 / 模型）与结构化引用（界面） */
export function summaryOf(
  key: ActionTextKey,
  params?: Readonly<Record<string, LocalizedParam>>,
): { summary: string; summaryRef: LocalizedText } {
  const summaryRef = lt(key, params);
  return { summary: actionText(summaryRef), summaryRef };
}
