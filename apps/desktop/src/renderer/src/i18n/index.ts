import { useMemo, type ReactNode } from 'react';
import type { LocalizedText } from '@huaye/shared';
import { useApp } from '../stores/app';
import { translate, translateRich, translateText, type Language, type MessageKey, type MessageParams } from './core';

export * from './core';

export interface Translator {
  (key: MessageKey, params?: MessageParams): string;
  /** 参数含 React 节点时使用 */
  rich(key: MessageKey, params: Readonly<Record<string, ReactNode>>): ReactNode;
  /** 渲染包内产出的结构化文案；没有 ref 或无法识别时显示 fallback */
  text(ref: LocalizedText | undefined, fallback: string): string;
  readonly lang: Language;
}

/**
 * 组件内取翻译函数。订阅 settings.language，切换语言时所有用到它的组件立即重渲染，无需重启。
 */
export function useT(): Translator {
  const lang = useApp((s) => s.settings.language);
  return useMemo(() => {
    const fn = (key: MessageKey, params?: MessageParams) => translate(lang, key, params);
    return Object.assign(fn, {
      rich: (key: MessageKey, params: Readonly<Record<string, ReactNode>>) =>
        translateRich(lang, key, params),
      text: (ref: LocalizedText | undefined, fallback: string) => translateText(lang, ref, fallback),
      lang,
    });
  }, [lang]);
}
