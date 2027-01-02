/** POSIX 单引号转义：单引号里除了单引号自己，什么都不解释 */
export function shellQuote(s: string): string {
  if (s.includes('\0')) throw new Error('参数不能包含 NUL');
  return `'${s.replaceAll("'", "'\\''")}'`;
}

/** 会话协议一行一个请求，参数里不能有换行；\r 也算，免得经过的哪一层把它当成行尾 */
export const LINE_BREAKS = /[\0\r\n]/;

export function quoteLineArg(s: string): string {
  if (LINE_BREAKS.test(s)) throw new Error('会话请求的参数不能包含换行');
  return shellQuote(s);
}
