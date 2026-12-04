/**
 * 输入框 `/` 命令的解析。只认「整段输入以 / 开头」的情况：句中的斜杠、`/usr/bin` 这类路径都按普通文本处理。
 */
export interface SlashInput {
  /** 命令名（小写，不含 /） */
  name: string;
  /** 命令名之后的参数（去掉首尾空白） */
  arg: string;
  /** 命令名后已经敲了空格：进入参数输入，不再补全命令名 */
  spaced: boolean;
}

export function parseSlash(text: string): SlashInput | null {
  const m = /^\/([^\s/]*)(\s+([\s\S]*))?$/.exec(text);
  if (!m) return null;
  return { name: m[1]!.toLowerCase(), arg: (m[3] ?? '').trim(), spaced: m[2] !== undefined };
}

/** 未敲空格时按前缀补全命令名 */
export function matchCommands<T extends { cmd: string }>(list: readonly T[], input: SlashInput): T[] {
  if (input.spaced) return [];
  return list.filter((c) => c.cmd.startsWith(`/${input.name}`));
}

/** 参数列表（模型、技能）的过滤：空格分开的每个词都要出现，不分大小写 */
export function filterByQuery<T>(items: readonly T[], query: string, text: (item: T) => string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...items];
  return items.filter((it) => {
    const hay = text(it).toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** `/goal clear`（或 /goal 清除）表示清除目标，而不是把 "clear" 设为目标 */
export function isGoalClear(arg: string): boolean {
  return ['clear', 'none', '清除', '清空'].includes(arg.toLowerCase());
}
