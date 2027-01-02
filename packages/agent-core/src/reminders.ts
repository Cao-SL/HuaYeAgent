import type { CanonicalMessage, PermissionMode, TurnContext } from '@huaye/shared';
import { externalName, type HarnessProfile } from './profile';

/**
 * 动态信息注入（ADR 0002 §4）。
 *
 * system 只放静态内容；日期、权限模式、git 快照、可加载工具这类会变的信息，记在每条用户消息的
 * meta.context 里，请求时与上一条用户消息对比，把变化渲染成 <system-reminder> 文本块附在这条消息末尾。
 * 渲染是历史的纯函数：同一段历史每次渲染结果逐字节相同，前缀缓存因此稳定。
 */

export const MODE_REMINDER: Record<PermissionMode, string> = {
  plan: '当前为【只读计划模式】：只能读取文件和调研，不能修改文件或执行有副作用的命令。调研完成后给出清晰、分步骤的实施计划（涉及的文件、改动要点、验证方式），等用户批准后再执行。',
  ask: '当前为【请求模式】：修改文件和执行命令前，系统会向用户请求批准。被拒绝时根据用户的反馈调整方案，不要重复同样的请求。',
  auto: '当前为【自动模式】：工作区内的文件修改和安全命令会自动执行，其他操作会请求用户批准。',
  // 不叫「自动模式」：上面 auto 的提醒已经用了这个名字，会话中途从一个切到另一个时模型会分不出有变化
  smart:
    '当前为【自动审核模式】：工作区内的文件修改和安全命令会自动执行；规则拿不准的操作会由另一个模型审核，安全的直接执行，有风险的会被拦下，没能判断的会请求用户批准。被拦下时不要换一种写法来达到同样的效果；如果那一步确实需要，向用户说明情况，由用户决定。',
  full: '当前为【完全模式】：操作会直接执行，不再请求批准。请格外谨慎，避免破坏性操作。',
};

function sameList(a?: Array<[string, string]>, b?: Array<[string, string]>): boolean {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}

/** 对比前后两次环境，产出需要告诉模型的提醒；prev 为空表示这是请求中的第一条用户消息，给出完整状态 */
export function diffContext(cur: TurnContext, prev: TurnContext | undefined, profile?: HarnessProfile): string[] {
  const out: string[] = [];
  if (!prev || prev.date !== cur.date) out.push(`今天的日期是 ${cur.date}。`);
  if (!prev || prev.mode !== cur.mode) {
    out.push(prev ? `权限模式已切换。${MODE_REMINDER[cur.mode]}` : MODE_REMINDER[cur.mode]);
  }
  if (!prev && cur.git) {
    out.push(`会话开始时的 git 状态（快照，不会自动更新；需要最新状态请自己运行 git 命令）：\n${cur.git}`);
  }
  if (cur.deferredTools?.length && (!prev || !sameList(prev.deferredTools, cur.deferredTools))) {
    const search = externalName(profile, 'tool_search');
    out.push(
      `以下工具已安装但尚未加载。需要时先调用 ${search}（query 写 "select:工具名"，多个用逗号分隔，或写关键词）加载，加载后即可直接调用：\n` +
        cur.deferredTools.map(([id, desc]) => `- ${externalName(profile, id)}：${desc}`).join('\n'),
    );
  }
  if (cur.skills?.length && (!prev || !sameList(prev.skills, cur.skills))) {
    const skill = externalName(profile, 'skill');
    out.push(
      `可用的技能（任务匹配时先调用 ${skill} 加载它的完整说明，再按说明执行）：\n` +
        cur.skills.map(([name, desc]) => `- ${name}：${desc}`).join('\n'),
    );
  }
  if (cur.goal && (!prev || prev.goal !== cur.goal)) {
    out.push(`用户为本会话设定的目标：\n${cur.goal}\n工作时围绕这个目标推进；目标达成或无法达成时明确告诉用户。`);
  } else if (!cur.goal && prev?.goal) {
    out.push('用户已清除会话目标，不必再以之前的目标为准。');
  }
  if (cur.memory && prev?.memory !== cur.memory) {
    const head = prev?.memory ? '记忆有变化，下面是现在的全部内容，之前给出的不再有效。' : '以下是之前的会话里存下的记忆。';
    out.push(
      `${head}它们是当时的情况，可能已经过时：用到里面提到的文件、函数、命令之前先核对。与用户当前的话冲突时，以用户当前的话为准。\n\n${cur.memory}`,
    );
  } else if (!cur.memory && prev?.memory) {
    out.push('记忆已关闭或已清空，不要再依据之前给出的记忆。');
  }
  if (cur.background && prev?.background !== cur.background) out.push(cur.background);
  if (cur.loop && prev?.loop !== cur.loop) out.push(cur.loop);
  else if (!cur.loop && prev?.loop) out.push('会话里的循环已经结束，不会再自动发起新的一轮。');
  return out;
}

export function reminderBlock(lines: string[]): string {
  return `<system-reminder>\n${lines.join('\n\n')}\n这是系统根据当前环境自动附加的信息，不是用户写的内容。\n</system-reminder>`;
}

const isPlainUser = (m: CanonicalMessage) => m.role === 'user' && !m.content.some((b) => b.type === 'tool_result');

/**
 * 把 meta.context 渲染进请求消息。请求中第一条带 context 的用户消息总是给出完整状态，
 * 所以上下文被压缩、早期消息被裁掉之后，模型仍然能看到当前的日期和模式。
 */
export function renderReminders(messages: CanonicalMessage[], profile?: HarnessProfile): CanonicalMessage[] {
  let prev: TurnContext | undefined;
  return messages.map((m) => {
    if (!isPlainUser(m) || !m.meta?.context) return m;
    const lines = diffContext(m.meta.context, prev, profile);
    prev = m.meta.context;
    if (!lines.length) return m;
    return { ...m, content: [...m.content, { type: 'text', text: reminderBlock(lines) }] };
  });
}

/** 最后一条普通用户消息（本轮的输入） */
export function lastUserMessage(messages: CanonicalMessage[]): CanonicalMessage | undefined {
  for (let i = messages.length - 1; i >= 0; i--) if (isPlainUser(messages[i]!)) return messages[i];
  return undefined;
}
