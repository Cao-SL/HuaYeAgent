import { describe, expect, it } from 'vitest';
import { ARMED_MS, MIN_GAP_MS, deleteStep, type ArmedDelete } from './confirm-delete';

const armed: ArmedDelete = { path: 'src/a.ts', via: 'menu', at: 1000 };

describe('deleteStep', () => {
  it('第一次只进入等待确认，第二次才删', () => {
    expect(deleteStep(null, 'src/a.ts', 'menu', 1000)).toBe('arm');
    expect(deleteStep(armed, 'src/a.ts', 'menu', 1000 + MIN_GAP_MS)).toBe('delete');
    expect(deleteStep(armed, 'src/a.ts', 'menu', 1000 + ARMED_MS)).toBe('delete');
  });

  it('双击不算确认', () => {
    expect(deleteStep(armed, 'src/a.ts', 'menu', 1000 + MIN_GAP_MS - 1)).toBe('ignore');
  });

  it('换了文件、换了入口、等太久：重新来过', () => {
    expect(deleteStep(armed, 'src/b.ts', 'menu', 2000)).toBe('arm');
    expect(deleteStep(armed, 'src/a.ts', 'key', 2000)).toBe('arm');
    expect(deleteStep(armed, 'src/a.ts', 'menu', 1001 + ARMED_MS)).toBe('arm');
  });
});
