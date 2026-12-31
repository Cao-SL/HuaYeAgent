/** 构造 CLI 事件的小工具，字段形状取自 2.1.358 的实际输出 */
export const wire = {
  start: (id: string, usage: object = { input_tokens: 0, output_tokens: 0 }) => stream({ type: 'message_start', message: { id, usage } }),
  text: (text: string) => stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }),
  think: (thinking: string) => stream({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking } }),
  block: (id: string, ...content: object[]) => ({ type: 'assistant', parent_tool_use_id: null, message: { id, model: 'm', content } }),
  end: (stop_reason: string, usage: object = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3 }) =>
    stream({ type: 'message_delta', delta: { stop_reason }, usage }),
  stop: () => stream({ type: 'message_stop' }),
  use: (id: string, name: string, input: object) => ({ type: 'tool_use', id, name, input }),
  result: (id: string, content: unknown, is_error = false) => ({
    type: 'user',
    parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(is_error ? { is_error } : {}) }] },
  }),
  done: (extra: object = {}) => ({ type: 'result', subtype: 'success', is_error: false, result: 'ok', ...extra }),
};

function stream(event: object) {
  return { type: 'stream_event', parent_tool_use_id: null, event };
}
