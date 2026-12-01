import type { AppSettings } from '@huaye/shared';
import type { zhCN } from './zh-CN';

export type Language = AppSettings['language'];
export type MessageKey = keyof typeof zhCN;
/** 每种语言都必须提供与 zh-CN 完全相同的 key 集合 */
export type Messages = { readonly [K in MessageKey]: string };
export type MessageParams = Readonly<Record<string, string | number>>;
