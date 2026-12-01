import { clsx, type ClassValue } from 'clsx';

/** 合并 className；后传入的类追加在后面，调用方可用更具体的类覆盖默认样式。 */
export function cn(...inputs: ClassValue[]): string {
  return clsx(inputs);
}

export type { ClassValue };
