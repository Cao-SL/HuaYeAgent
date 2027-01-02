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

/**
 * 补全插件命令。名字是「<插件>:<命令>」：用户多半只记得命令本身，所以从冒号后面开始写也能匹配到。
 */
export function matchPluginCommands<T extends { name: string }>(list: readonly T[], input: SlashInput): T[] {
  if (input.spaced) return [];
  return list.filter((c) => {
    const name = c.name.toLowerCase();
    return name.startsWith(input.name) || name.slice(name.indexOf(':') + 1).startsWith(input.name);
  });
}

/** 输入的是不是一条现有的插件命令。返回列表里的原名（命令名分大小写，输入时不分）和参数 */
export function pluginCommandCall(text: string, list: readonly { name: string }[]): { name: string; args: string } | null {
  const typed = parseSlash(text.trim());
  const hit = typed && list.find((c) => c.name.toLowerCase() === typed.name);
  return hit ? { name: hit.name, args: typed.arg } : null;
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
