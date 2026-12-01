import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

export const TaskManifestSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'id 只能是小写字母、数字和连字符'),
    title: z.string().min(1),
    prompt: z.string().min(1),
    timeoutSec: z.number().int().min(10).max(3600),
    maxSteps: z.number().int().min(1).max(200),
    /** 任务类别，便于按类型看成功率 */
    tags: z.array(z.string()).default([]),
  })
  .strict();

export type TaskManifest = z.infer<typeof TaskManifestSchema>;

export interface EvalTask extends TaskManifest {
  dir: string;
  fixtureDir: string;
  judgePath: string;
}

/** 读取并校验 tasks/ 下的全部任务；任何一个不合法都直接报错，避免跑了一半才发现。 */
export function loadTasks(tasksRoot: string): EvalTask[] {
  const tasks: EvalTask[] = [];
  for (const name of readdirSync(tasksRoot).sort()) {
    const dir = path.join(tasksRoot, name);
    const manifestPath = path.join(dir, 'task.json');
    if (!existsSync(manifestPath)) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch (e) {
      throw new Error(`${manifestPath} 不是合法 JSON：${e instanceof Error ? e.message : String(e)}`);
    }
    const parsed = TaskManifestSchema.safeParse(raw);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
      throw new Error(`${manifestPath} 校验失败：${issues}`);
    }
    if (parsed.data.id !== name) throw new Error(`${manifestPath} 的 id（${parsed.data.id}）必须与目录名（${name}）一致`);
    const fixtureDir = path.join(dir, 'fixture');
    const judgePath = path.join(dir, 'judge.mjs');
    if (!existsSync(fixtureDir)) throw new Error(`任务 ${name} 缺少 fixture/ 目录`);
    if (!existsSync(judgePath)) throw new Error(`任务 ${name} 缺少 judge.mjs`);
    tasks.push({ ...parsed.data, dir, fixtureDir, judgePath });
  }
  return tasks;
}
