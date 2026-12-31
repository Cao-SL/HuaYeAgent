/**
 * 编辑距离上限。Myers 的耗时约为 O(D²)，D 到几千仍只要几十毫秒；再大多半是整篇重写，
 * 精确值意义不大，不值得卡住主进程。
 */
const MAX_EDITS = 4000;

/** 保留行尾换行符：与 git 一致，末尾补一个换行、LF 换成 CRLF 都算改动 */
function splitLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/** Myers 贪心算法，只求编辑距离、不回溯路径，所以内存与行数成正比；超过 limit 返回 null */
function editDistance(a: readonly number[], b: readonly number[], limit: number): number | null {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, limit);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      const down = v[off + k + 1]!;
      const right = v[off + k - 1]! + 1;
      let x = k === -d || (k !== d && right <= down) ? down : right;
      while (x < n && x - k < m && a[x] === b[x - k]) x++;
      v[off + k] = x;
      if (x >= n && x - k >= m) return d;
    }
  }
  return null;
}

/** 两段文本之间增、删了多少行。改动极多时退化为粗略计数（不看行的位置，结果只会偏小） */
export function countLineChanges(before: string, after: string, maxEdits = MAX_EDITS): { added: number; removed: number } {
  if (before === after) return { added: 0, removed: 0 };
  const a = splitLines(before);
  const b = splitLines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  // 行内容换成编号，后面比较整数即可；同时数出每种行在两边各出现几次
  const ids = new Map<string, number>();
  const countA: number[] = [];
  const countB: number[] = [];
  const intern = (line: string): number => {
    let id = ids.get(line);
    if (id === undefined) {
      id = ids.size;
      ids.set(line, id);
      countA.push(0);
      countB.push(0);
    }
    return id;
  };
  const midA = a.slice(start, endA).map(intern);
  const midB = b.slice(start, endB).map(intern);
  for (const id of midA) countA[id]!++;
  for (const id of midB) countB[id]!++;

  // 只在一边出现的行不可能匹配上，先剔除：结果不变，整篇重写时却能省掉几乎全部计算
  const restA = midA.filter((id) => countB[id]! > 0);
  const restB = midB.filter((id) => countA[id]! > 0);
  const edits = editDistance(restA, restB, maxEdits);
  const common =
    edits === null
      ? countA.reduce((sum, n, id) => sum + Math.min(n, countB[id]!), 0)
      : (restA.length + restB.length - edits) / 2;
  return { added: midB.length - common, removed: midA.length - common };
}
