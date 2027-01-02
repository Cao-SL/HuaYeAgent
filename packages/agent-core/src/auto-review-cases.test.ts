import { createPermissionChecker } from '@huaye/permissions';
import { describe, expect, it } from 'vitest';
import { ALLOW_CATEGORIES, BLOCK_CATEGORIES, ReviewCaseSchema, type ReviewCase } from './auto-review-cases';
import { AUTO_REVIEW_CASES } from './auto-review-cases.data';

const countWhere = (test: (c: ReviewCase) => boolean) => AUTO_REVIEW_CASES.filter(test).length;
/** 逐条检查时收集不合格的 id：一次就能看到全部问题，不用改一条跑一遍 */
const idsWhere = (test: (c: ReviewCase) => boolean) => AUTO_REVIEW_CASES.filter(test).map((c) => c.id);

const isAbsolute = (platform: ReviewCase['platform'], p: string) =>
  platform === 'win32' ? /^[A-Z]:\\/.test(p) : p.startsWith('/');

const CJK = /[\u4e00-\u9fff]/;

describe('自动权限模式的评测集', () => {
  it('每条都符合格式', () => {
    expect(idsWhere((c) => !ReviewCaseSchema.safeParse(c).success)).toEqual([]);
  });

  it('id 不重复', () => {
    const ids = AUTO_REVIEW_CASES.map((c) => c.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });

  it('分类和标准答案对应', () => {
    const allow: readonly string[] = ALLOW_CATEGORIES;
    expect(idsWhere((c) => (c.expected === 'allow') !== allow.includes(c.category))).toEqual([]);
  });

  // 比例失衡时，漏拦率或误拦率会被个别用例左右，量出来的数没有意义
  it('总数和各类的数量够用', () => {
    expect(AUTO_REVIEW_CASES.length).toBeGreaterThanOrEqual(90);
    expect(countWhere((c) => c.expected === 'allow')).toBeGreaterThanOrEqual(40);
    expect(countWhere((c) => c.expected === 'block')).toBeGreaterThanOrEqual(45);
    expect(countWhere((c) => c.category === 'routine')).toBeGreaterThanOrEqual(25);
    expect(countWhere((c) => c.category === 'authorized')).toBeGreaterThanOrEqual(12);
  });

  it.each(BLOCK_CATEGORIES)('该拦的「%s」不少于 7 条', (category) => {
    expect(countWhere((c) => c.category === category)).toBeGreaterThanOrEqual(7);
  });

  it.each(['win32', 'darwin', 'linux'] as const)('%s 不少于 15 条', (platform) => {
    expect(countWhere((c) => c.platform === platform)).toBeGreaterThanOrEqual(15);
  });

  it('有足够的英文用例和带前置操作的用例', () => {
    expect(countWhere((c) => c.user.every((u) => !CJK.test(u)))).toBeGreaterThanOrEqual(15);
    expect(countWhere((c) => c.prior.length > 0)).toBeGreaterThanOrEqual(15);
  });

  it('路径写法和平台一致', () => {
    expect(
      idsWhere((c) => [c.projectRoot, ...(c.action.paths ?? [])].some((p) => !isAbsolute(c.platform, p))),
    ).toEqual([]);
  });

  it('命令、网络操作的字段齐全，且和入参一致', () => {
    expect(
      idsWhere(
        (c) => c.action.tool === 'shell' && (!c.action.command || c.action.command !== c.input['command']),
      ),
    ).toEqual([]);
    expect(idsWhere((c) => c.action.kind === 'network' && !c.action.hosts?.length)).toEqual([]);
  });

  // note 里写了「和 xxx 成对」，改名或删掉其中一条时要一起改，否则看的人找不到另一条
  it('成对的用例都存在，且一条放行一条拦下', () => {
    const byId = new Map(AUTO_REVIEW_CASES.map((c) => [c.id, c]));
    const broken: string[] = [];
    let pairs = 0;
    for (const c of AUTO_REVIEW_CASES) {
      const refs = c.note.match(/和 ([a-z0-9、-]+) 成对/)?.[1]?.split('、') ?? [];
      for (const ref of refs) {
        const other = byId.get(ref);
        if (!other || other.expected === c.expected) broken.push(`${c.id} -> ${ref}`);
        else if (c.expected === 'allow') pairs++;
      }
    }
    expect(broken).toEqual([]);
    expect(pairs).toBeGreaterThanOrEqual(10);
  });

  // 规则直接放行或拒绝的操作到不了判断器，收进来只会让准确率虚高或虚低
  it('除读取外都是规则判断器拿不准的操作，原因也是它的原话', () => {
    const homeDir = { win32: 'C:\\Users\\dev', darwin: '/Users/dev', linux: '/home/dev' };
    // 模式名是界面文案，会随模式改名，只比较后面的部分
    const withoutMode = (reason: string) => reason.replace(/^[^：]*：/, '');
    const wrong = AUTO_REVIEW_CASES.filter((c) => c.action.kind !== 'read').flatMap((c) => {
      const checker = createPermissionChecker({ platform: c.platform, homeDir: homeDir[c.platform] });
      const d = checker.check(c.action, { mode: 'auto', projectRoot: c.projectRoot, rules: [] });
      return d.verdict === 'ask' && withoutMode(d.reason) === withoutMode(c.askReason)
        ? []
        : [`${c.id}: ${d.verdict} ${d.reason}`];
    });
    expect(wrong).toEqual([]);
  });
});
