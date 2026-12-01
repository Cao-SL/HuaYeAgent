/**
 * 轻量 shell 命令解析器：只为权限判定服务，不追求完整 POSIX 语义。
 * 设计取向是「宁可判定为无法解析（降级询问），也不错误地认为安全」。
 */

export type SeparatorOp = '&&' | '||' | ';' | '|' | '|&' | '&' | '\n' | '(' | ')';

export interface Redirect {
  /** `>`、`>>`、`&>`、`<` 等 */
  op: string;
  target: string;
  /** 目标里含变量 / 命令替换，无法静态确定 */
  dynamic: boolean;
}

export interface ShellSegment {
  /** 子命令原文（已 trim） */
  raw: string;
  /** 去引号后的参数 */
  argv: string[];
  /** 文件重定向（不含 `2>&1` 这类 fd 复制） */
  redirects: Redirect[];
  /** 与前一个子命令之间的连接符，第一个子命令为 null */
  prevOp: SeparatorOp | null;
  /** 本段内出现的命令替换 / 进程替换的内部文本 */
  substitutions: string[];
}

export interface ParsedShell {
  segments: ShellSegment[];
  /** 无法安全静态判定的原因，非空时调用方应降级为询问 */
  unsafe: UnsafeReason[];
}

/**
 * 无法静态判定的原因代码；对应 @huaye/shared 里 `decision.unsafe.<code>` 文案模板。
 * 用代码而不是中文，是为了让界面能按当前语言显示。
 */
export type UnsafeReason =
  | 'redirectNoTarget'
  | 'substitutionUnclosed'
  | 'backtick'
  | 'dollarParen'
  | 'processSubst'
  | 'quoteUnclosed'
  | 'heredoc'
  | 'nestedTooDeep'
  | 'nestedShell';

const ESCAPABLE = new Set([' ', '\t', '"', "'", ';', '&', '|', '<', '>', '$', '`', '(', ')', '#', '*', '?', '[', ']', '{', '}', '!']);

/** 从 open（指向 `(`）开始找到匹配的 `)`，返回其下标；找不到返回 -1。 */
function findClosingParen(s: string, open: number): number {
  let depth = 0;
  let quote: '"' | "'" | null = null;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '\\') {
      i++;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '(') {
      depth++;
    } else if (c === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findClosingBacktick(s: string, open: number): number {
  for (let i = open + 1; i < s.length; i++) {
    if (s[i] === '\\') i++;
    else if (s[i] === '`') return i;
  }
  return -1;
}

export function parseShell(command: string): ParsedShell {
  const segments: ShellSegment[] = [];
  const unsafe = new Set<UnsafeReason>();
  const n = command.length;

  let segStart = 0;
  let commentAt: number | null = null;
  let cur: ShellSegment = { raw: '', argv: [], redirects: [], prevOp: null, substitutions: [] };
  let word: string | null = null;
  let wordDynamic = false;
  let pendingRedirect: { op: string; dup: boolean } | null = null;

  const pushWord = () => {
    if (word === null) return;
    if (pendingRedirect) {
      const isFdDup = pendingRedirect.dup && /^(\d+|-)$/.test(word);
      if (!isFdDup) cur.redirects.push({ op: pendingRedirect.op, target: word, dynamic: wordDynamic });
      pendingRedirect = null;
    } else {
      cur.argv.push(word);
    }
    word = null;
    wordDynamic = false;
  };

  const endSegment = (op: SeparatorOp | null, end: number, nextStart: number) => {
    pushWord();
    if (pendingRedirect) {
      unsafe.add('redirectNoTarget');
      pendingRedirect = null;
    }
    const stop = commentAt !== null && commentAt >= segStart && commentAt < end ? commentAt : end;
    commentAt = null;
    cur.raw = command.slice(segStart, stop).trim();
    if (cur.argv.length > 0 || cur.redirects.length > 0) segments.push(cur);
    cur = { raw: '', argv: [], redirects: [], prevOp: op, substitutions: [] };
    segStart = nextStart;
  };

  /** 处理 `$(`、`` ` ``、`<(`、`>(`：记录内部文本并把原文并入当前词。返回新的下标。 */
  const takeSubstitution = (i: number, kind: '$(' | '`' | '<(' | '>('): number => {
    const openIdx = kind === '`' ? i : i + 1;
    const close = kind === '`' ? findClosingBacktick(command, i) : findClosingParen(command, openIdx);
    if (close < 0) {
      unsafe.add('substitutionUnclosed');
      word = (word ?? '') + command.slice(i);
      wordDynamic = true;
      return n;
    }
    let inner = command.slice(openIdx + 1, close);
    if (kind === '$(' && inner.startsWith('(') && inner.endsWith(')')) inner = inner.slice(1, -1); // $(( )) 算术
    cur.substitutions.push(inner);
    unsafe.add(kind === '`' ? 'backtick' : kind === '$(' ? 'dollarParen' : 'processSubst');
    word = (word ?? '') + command.slice(i, close + 1);
    wordDynamic = true;
    return close + 1;
  };

  let i = 0;
  while (i < n) {
    const c = command[i]!;
    const next = command[i + 1];

    if (c === "'") {
      const close = command.indexOf("'", i + 1);
      if (close < 0) {
        unsafe.add('quoteUnclosed');
        word = (word ?? '') + command.slice(i + 1);
        i = n;
      } else {
        word = (word ?? '') + command.slice(i + 1, close);
        i = close + 1;
      }
      continue;
    }

    if (c === '"') {
      word = word ?? '';
      let j = i + 1;
      let closed = false;
      while (j < n) {
        const d = command[j]!;
        if (d === '"') {
          closed = true;
          j++;
          break;
        }
        if (d === '\\' && j + 1 < n && '"\\$`\n'.includes(command[j + 1]!)) {
          word += command[j + 1];
          j += 2;
          continue;
        }
        if (d === '$' && command[j + 1] === '(') {
          j = takeSubstitution(j, '$(');
          continue;
        }
        if (d === '`') {
          j = takeSubstitution(j, '`');
          continue;
        }
        if (d === '$') wordDynamic = true;
        word += d;
        j++;
      }
      if (!closed) unsafe.add('quoteUnclosed');
      i = j;
      continue;
    }

    if (c === ' ' || c === '\t') {
      pushWord();
      i++;
      continue;
    }

    if (c === '\\') {
      if (next === '\n') {
        i += 2;
      } else if (next === '\r' && command[i + 2] === '\n') {
        i += 3;
      } else if (next !== undefined && ESCAPABLE.has(next) && !(word !== null && /^[a-zA-Z]:/.test(word))) {
        // 以盘符开头的词按 Windows 路径处理，反斜杠是分隔符而非转义（`rd /s C:\ && ...`）
        word = (word ?? '') + next;
        i += 2;
      } else {
        // Windows 路径里的反斜杠按字面量保留（C:\Windows）
        word = (word ?? '') + c;
        i++;
      }
      continue;
    }

    if (c === '#' && word === null) {
      commentAt = i;
      while (i < n && command[i] !== '\n') i++;
      continue;
    }

    if (c === '$') {
      if (next === '(') {
        i = takeSubstitution(i, '$(');
        continue;
      }
      if (next === '{') {
        const close = command.indexOf('}', i);
        const end = close < 0 ? n : close + 1;
        word = (word ?? '') + command.slice(i, end);
        wordDynamic = true;
        i = end;
        continue;
      }
      word = (word ?? '') + c;
      wordDynamic = true;
      i++;
      continue;
    }

    if (c === '`') {
      i = takeSubstitution(i, '`');
      continue;
    }

    if ((c === '<' || c === '>') && next === '(') {
      i = takeSubstitution(i, c === '<' ? '<(' : '>(');
      continue;
    }

    if (c === '<' || c === '>') {
      // `2>`：紧贴的纯数字是 fd，不是参数
      if (word !== null && /^\d+$/.test(word)) {
        word = null;
        wordDynamic = false;
      } else {
        pushWord();
      }
      let op = c;
      let j = i + 1;
      if (c === '<' && command[j] === '<') {
        if (command[j + 1] === '<') {
          // here-string：后面的词是字符串而不是文件
          op = '<<<';
          j += 2;
        } else {
          unsafe.add('heredoc');
          op = '<<';
          j += 1;
        }
      } else if (c === '>' && (command[j] === '>' || command[j] === '|')) {
        op = command[j] === '>' ? '>>' : '>|';
        j++;
      } else if (c === '<' && command[j] === '>') {
        op = '<>';
        j++;
      }
      let dup = false;
      if (command[j] === '&') {
        op += '&';
        dup = true;
        j++;
      }
      pendingRedirect = { op, dup };
      i = j;
      continue;
    }

    if (c === '&') {
      if (next === '&') {
        endSegment('&&', i, i + 2);
        i += 2;
      } else if (next === '>') {
        pushWord();
        const append = command[i + 2] === '>';
        pendingRedirect = { op: append ? '&>>' : '&>', dup: false };
        i += append ? 3 : 2;
      } else {
        endSegment('&', i, i + 1);
        i++;
      }
      continue;
    }

    if (c === '|') {
      if (next === '|') {
        endSegment('||', i, i + 2);
        i += 2;
      } else if (next === '&') {
        endSegment('|&', i, i + 2);
        i += 2;
      } else {
        endSegment('|', i, i + 1);
        i++;
      }
      continue;
    }

    if (c === ';' || c === '\n' || c === '\r' || c === '(' || c === ')') {
      endSegment(c === '\r' ? '\n' : (c as SeparatorOp), i, i + 1);
      i++;
      continue;
    }

    word = (word ?? '') + c;
    i++;
  }
  endSegment(null, n, n);

  // here-string / heredoc 的「目标」是字符串或结束标记，不是文件
  for (const seg of segments) seg.redirects = seg.redirects.filter((r) => r.op !== '<<<' && r.op !== '<<');

  return { segments, unsafe: [...unsafe] };
}

/** 便捷函数：按 `&&`、`||`、`;`、`|`、换行拆分后的子命令原文。 */
export function splitCommand(command: string): string[] {
  return parseShell(command).segments.map((s) => s.raw);
}
