/** 生成全局唯一 ID（Node 与浏览器均可用）。 */
export function newId(prefix?: string): string {
  const id = globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  return prefix ? `${prefix}_${id}` : id;
}
