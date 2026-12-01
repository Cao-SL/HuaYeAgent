import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSkillFile, type SkillInfo, type SkillSource } from '@huaye/agent-core';

export interface SkillEntry extends SkillInfo {
  scope: 'user' | 'project';
}

/**
 * 技能目录：用户级 <dataDir>/skills，项目级 <project>/.huaye/skills；
 * 同时兼容 .claude/skills，方便直接复用已有的技能文件夹。项目级同名技能覆盖用户级。
 */
export class SkillsService {
  constructor(private readonly dataDir: string) {}

  userDir(): string {
    return join(this.dataDir, 'skills');
  }

  list(projectRoot: string | null): SkillEntry[] {
    const byName = new Map<string, SkillEntry>();
    const scan = (root: string, scope: SkillEntry['scope']) => {
      if (!existsSync(root)) return;
      let names: string[];
      try {
        names = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
      } catch {
        return;
      }
      for (const dirName of names.sort()) {
        const file = join(root, dirName, 'SKILL.md');
        if (!existsSync(file)) continue;
        try {
          const meta = parseSkillFile(readFileSync(file, 'utf8'), dirName);
          byName.set(meta.name, { name: meta.name, description: meta.description, dir: join(root, dirName), scope });
        } catch {
          // 单个技能损坏不影响其他技能
        }
      }
    };
    scan(this.userDir(), 'user');
    if (projectRoot) {
      scan(join(projectRoot, '.claude', 'skills'), 'project');
      scan(join(projectRoot, '.huaye', 'skills'), 'project');
    }
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  source(projectRoot: string | null): SkillSource {
    return {
      list: () => this.list(projectRoot),
      load: async (name) => {
        const s = this.list(projectRoot).find((x) => x.name === name);
        if (!s) return null;
        try {
          return parseSkillFile(readFileSync(join(s.dir, 'SKILL.md'), 'utf8'), name).body;
        } catch {
          return null;
        }
      },
    };
  }
}
