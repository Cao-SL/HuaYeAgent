/** 界面文案分片（电脑操作）：中文为准，英文必须有相同的 key。由 zh-CN.ts / en-US.ts 合并 */
export const computerZh = {
  'tool.computer_request_access.active': '正在申请查看程序窗口',
  'tool.computer_request_access': '申请查看程序窗口',
  'tool.computer_screenshot.active': '正在看程序窗口',
  'tool.computer_screenshot': '看了程序窗口',
  'computer.noOutput': '还没有结果',
  'computer.shot.alt': 'AI 截到的窗口画面',

  'computer.card.title': '允许 AI 查看这些程序的窗口吗？',
  'computer.card.reason': 'AI 说明的原因',
  'computer.card.apps': '要查看的程序',
  'computer.card.notice': 'AI 只能看到这里勾选的程序的窗口，画面会发给当前使用的模型。只在这个会话里有效，可以在会话详情里撤回。',
  'computer.card.noticeOne': 'AI 只能看到这个程序的窗口，画面会发给当前使用的模型。只在这个会话里有效，可以在会话详情里撤回。',
  'computer.card.allow': '允许',
  'computer.card.deny': '不允许',
  'computer.card.noneChecked': '至少勾选一个程序才能允许',
  'computer.card.failed': '没有提交成功，请再试一次',
  'computer.card.expired': '这个申请已经失效',

  'computer.result.allowed': '已允许查看：{apps}',
  'computer.result.partial': '已允许查看：{apps}；没有允许：{refused}',
  'computer.result.denied': '没有允许查看：{apps}',
  'computer.result.cancelled': '查看程序窗口的申请已取消',

  'computer.grants.title': '电脑操作',
  'computer.grants.note': 'AI 在这个会话里可以查看这些程序的窗口。',
  'computer.grants.revoke': '撤回',
  'computer.grants.revokeName': '撤回对「{name}」的授权',
  'computer.grants.revokeFailed': '没能撤回授权',

  'computer.settings.title': '电脑操作',
  'computer.settings.enabled': '允许 AI 申请查看其他程序的窗口',
  'computer.settings.enabled.desc': '打开后，AI 可以申请查看你指定的程序。只能看，不能点击或输入。',
  'computer.settings.footer': '不管用哪种权限模式，每个程序都要你在对话里点「允许」。授权只在那个会话里有效，可以随时撤回。窗口画面会发给对话所用的模型。',
} as const;

export const computerEn: Record<keyof typeof computerZh, string> = {
  'tool.computer_request_access.active': 'Asking to see app windows',
  'tool.computer_request_access': 'Asked to see app windows',
  'tool.computer_screenshot.active': 'Looking at an app window',
  'tool.computer_screenshot': 'Looked at an app window',
  'computer.noOutput': 'No result yet',
  'computer.shot.alt': 'The window image the AI captured',

  'computer.card.title': 'Let AI see the windows of these apps?',
  'computer.card.reason': 'Reason given by AI',
  'computer.card.apps': 'Apps to view',
  'computer.card.notice': 'AI can only see windows of the apps checked here. What it sees is sent to the current model. This applies to this chat only, and you can revoke it in session details.',
  'computer.card.noticeOne': 'AI can only see this app’s windows. What it sees is sent to the current model. This applies to this chat only, and you can revoke it in session details.',
  'computer.card.allow': 'Allow',
  'computer.card.deny': 'Don’t allow',
  'computer.card.noneChecked': 'Check at least one app to allow access',
  'computer.card.failed': 'Couldn’t submit your choice. Try again.',
  'computer.card.expired': 'This request is no longer active',

  'computer.result.allowed': 'Allowed to view: {apps}',
  'computer.result.partial': 'Allowed to view: {apps}. Not allowed: {refused}',
  'computer.result.denied': 'Not allowed to view: {apps}',
  'computer.result.cancelled': 'Request to see app windows was canceled',

  'computer.grants.title': 'Computer access',
  'computer.grants.note': 'AI can see the windows of these apps in this chat.',
  'computer.grants.revoke': 'Revoke',
  'computer.grants.revokeName': 'Revoke access to “{name}”',
  'computer.grants.revokeFailed': 'Couldn’t revoke access',

  'computer.settings.title': 'Computer access',
  'computer.settings.enabled': 'Let AI ask to see other apps’ windows',
  'computer.settings.enabled.desc': 'When on, AI can ask to see the apps you name. It can look, but can’t click or type.',
  'computer.settings.footer': 'In every permission mode, you have to allow each app in the chat. Access lasts only for that chat, and you can revoke it at any time. What AI sees is sent to the model used in the chat.',
};
