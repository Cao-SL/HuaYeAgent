import { newId, type ModelProvider } from '@huaye/shared';

/** 根据首轮对话生成简短标题；失败时退化为截取用户问题。 */
export async function generateTitle(params: {
  provider: ModelProvider;
  model: string;
  userText: string;
  assistantText?: string;
  signal?: AbortSignal;
}): Promise<string> {
  const fallback = fallbackTitle(params.userText);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20_000);
  params.signal?.addEventListener('abort', () => ctrl.abort(), { once: true });
  let out = '';
  try {
    for await (const ev of params.provider.stream(
      {
        model: params.model,
        system:
          '为下面的对话生成一个简短标题：不超过 16 个汉字或 6 个英文单词，与用户语言一致，不要标点、引号和前缀，只输出标题本身。',
        messages: [
          {
            id: newId('msg'),
            role: 'user',
            createdAt: Date.now(),
            content: [
              {
                type: 'text',
                text: `用户：${params.userText.slice(0, 1500)}\n\n助手：${(params.assistantText ?? '').slice(0, 800)}`,
              },
            ],
          },
        ],
        maxTokens: 60,
      },
      ctrl.signal,
    )) {
      if (ev.type === 'text_delta') out += ev.text;
      if (ev.type === 'error') return fallback;
    }
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
  const cleaned = cleanTitle(out);
  return cleaned || fallback;
}

export function cleanTitle(s: string): string {
  return s
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)[0]
    // 部分模型会把标题写成 Markdown（"## xxx"、"**xxx**"）
    ?.replace(/^[#>*\-\s]+/, '')
    .replace(/[*_`]/g, '')
    .replace(/^(标题|title)\s*[:：]\s*/i, '')
    .replace(/^["'「『《]+|["'」』》。.!！]+$/g, '')
    .slice(0, 40) ?? '';
}

export function fallbackTitle(userText: string): string {
  const t = userText.replace(/\s+/g, ' ').trim();
  if (!t) return '新对话';
  return t.length > 20 ? t.slice(0, 20) + '…' : t;
}
