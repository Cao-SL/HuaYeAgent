import { describe, expect, it } from 'vitest';
import type { CanonicalMessage } from '@huaye/shared';
import { affectsMemory, currentEngine, findMemoryFiles, latestTodos } from './details';

let seq = 0;
const assistant = (content: CanonicalMessage['content'], meta?: CanonicalMessage['meta']): CanonicalMessage => ({
  id: `m${++seq}`,
  role: 'assistant',
  content,
  createdAt: seq,
  meta,
});
const user = (text: string): CanonicalMessage => ({ id: `m${++seq}`, role: 'user', content: [{ type: 'text', text }], createdAt: seq });
const write = (input: unknown): CanonicalMessage['content'][number] => ({ type: 'tool_call', id: `c${++seq}`, name: 'todo_write', input });
const todos = (content: string, status = 'completed') => ({ todos: [{ content, status }] });

describe('latestTodos', () => {
  it('takes the last call, even when finished and from an earlier turn', () => {
    const messages = [assistant([write(todos('a')), write(todos('b'))]), user('next'), assistant([{ type: 'text', text: 'ok' }])];
    expect(latestTodos(messages, []).map((t) => t.content)).toEqual(['b']);
  });

  it('prefers the streaming call and skips incomplete arguments', () => {
    const messages = [assistant([write(todos('old'))])];
    expect(latestTodos(messages, [todos('new', 'pending'), {}])[0]?.content).toBe('new');
    expect(latestTodos(messages, [{}])[0]?.content).toBe('old');
  });

  it('is empty without any list', () => {
    expect(latestTodos([user('hi')], [])).toEqual([]);
  });
});

describe('currentEngine', () => {
  const claude = { protocol: 'anthropic', modelId: 'claude-x', cli: 'ok' } as const;

  it('follows the routing rules', () => {
    expect(currentEngine([], claude)).toEqual({ engine: 'cli' });
    expect(currentEngine([], { ...claude, engine: 'builtin' })).toEqual({ engine: 'builtin' });
    expect(currentEngine([], { ...claude, sandbox: 'docker' })).toEqual({ engine: 'builtin', fallback: 'docker' });
    expect(currentEngine([], { ...claude, remote: true })).toEqual({ engine: 'builtin', fallback: 'remote' });
    expect(currentEngine([], { ...claude, cli: 'not_found' })).toEqual({ engine: 'builtin', fallback: 'cli_missing' });
  });

  it('keeps an attachment fallback seen on the last reply', () => {
    const messages = [assistant([], { engine: 'builtin', engineFallback: 'attachments' })];
    expect(currentEngine(messages, claude)).toEqual({ engine: 'builtin', fallback: 'attachments' });
  });

  it('ignores a fallback that no longer applies', () => {
    const messages = [assistant([], { engine: 'builtin', engineFallback: 'docker' })];
    expect(currentEngine(messages, claude)).toEqual({ engine: 'cli' });
  });
});

describe('memory files', () => {
  it('lists existing files in reading order, ignoring case', () => {
    expect(findMemoryFiles(['src', 'claude.md', 'README.md', '.huaye/instructions.md', 'AGENTS.md'])).toEqual([
      'AGENTS.md',
      'claude.md',
      '.huaye/instructions.md',
    ]);
    expect(findMemoryFiles(['README.md'])).toEqual([]);
  });

  it('only reacts to changes of those files', () => {
    expect(affectsMemory(['src/a.ts', 'CLAUDE.md'])).toBe(true);
    expect(affectsMemory(['.huaye'])).toBe(true);
    expect(affectsMemory(['docs/AGENTS.md'])).toBe(false);
  });

  it('不知道哪些文件变了（空清单）：当作可能变了', () => {
    expect(affectsMemory([])).toBe(true);
  });
});
