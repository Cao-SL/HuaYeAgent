import type { ChartSpec } from '@huaye/shared';
import { describe, expect, it } from 'vitest';
import { parseCompactUnits, textWidth } from './chart-format';
import { categoryAt, extremes, layoutAxisChart, niceTicks, pieSlices, sliceAt, slicePath, stackRanges, valueDomain, type AxisLayout } from './chart-layout';

const OPTIONS = { units: parseCompactUnits('1e4:万,1e8:亿'), valueCaption: '数值', categoryCaption: '' };
const chart = (values: Array<Array<number | null>>, extra: Partial<ChartSpec> = {}): ChartSpec => ({
  type: 'bar',
  labels: values[0]!.map((_, i) => `类别${i + 1}`),
  series: values.map((v, i) => ({ name: `系列${i + 1}`, values: v })),
  ...extra,
});
const layout = (spec: ChartSpec, width = 640): AxisLayout => layoutAxisChart(spec, width, OPTIONS);

describe('niceTicks', () => {
  it('间隔是 1/2/5 的倍数，并包住数据', () => {
    expect(niceTicks(0, 97, 5)).toEqual([0, 20, 40, 60, 80, 100]);
    expect(niceTicks(-30, 70, 5)).toEqual([-40, -20, 0, 20, 40, 60, 80]);
    expect(niceTicks(0, 0.3, 5)).toEqual([0, 0.1, 0.2, 0.3]);
  });

  it('极端范围也只给出有限的几个刻度', () => {
    for (const [a, b] of [[0, 1e290], [0, 1e-290], [-1e290, 1e290], [1e20, 1e20 + 1e12], [0, 0], [5, 5], [NaN, 1], [0, Infinity]] as const) {
      const ticks = niceTicks(a, b, 5);
      expect(ticks.length).toBeGreaterThanOrEqual(2);
      expect(ticks.length).toBeLessThanOrEqual(8);
      expect(ticks.every(Number.isFinite), `${a}..${b}`).toBe(true);
      expect(new Set(ticks).size).toBe(ticks.length);
    }
  });
});

it('数值轴范围：柱和面积从 0 起，折线离 0 很远时不硬拉到 0', () => {
  expect(valueDomain([90, 100], true)).toEqual([0, 100]);
  expect(valueDomain([90, 100], false)).toEqual([90, 100]);
  expect(valueDomain([10, 100], false)).toEqual([0, 100]);
  expect(valueDomain([-100, -90], true)).toEqual([-100, 0]);
  expect(valueDomain([7, 7], false)).toEqual([0, 7]);
  expect(valueDomain([-7, -7], false)).toEqual([-7, 0]);
  expect(valueDomain([0, 0], true)).toEqual([0, 1]);
  expect(valueDomain(null, true)).toEqual([0, 1]);
});

it('堆叠时正负分开叠，null 不占位置', () => {
  expect(stackRanges([{ values: [1, -1, null] }, { values: [2, 3, 4] }, { values: [-5, -2, 1] }], true)).toEqual([
    [[0, 1], [0, -1], null],
    [[1, 3], [0, 3], [0, 4]],
    [[0, -5], [-1, -3], [4, 5]],
  ]);
});

describe('坐标布局', () => {
  const cases: Array<[string, Array<Array<number | null>>]> = [
    ['普通', [[1, 2, 3], [3, 2, 1]]],
    ['全是 0', [[0, 0, 0]]],
    ['全是 null', [[null, null]]],
    ['单个类别', [[42]]],
    ['数值全相等', [[5, 5, 5]]],
    ['负数', [[-3, 4, -5], [1, -2, 3]]],
    ['带 null', [[1, null, 3, null, null, 6]]],
    ['非常大', [[1.7e308, 1.7e308], [1.7e308, -1.7e308]]],
    ['非常小', [[5e-324, 1e-300], [2e-9, 1e-9]]],
    ['大小悬殊', [[1e-9, 1e18]]],
    ['大数上的小差别', [[1e15, 1e15 + 1, 1e15 + 2]]],
    ['60 个类别 6 个系列', Array.from({ length: 6 }, (_, s) => Array.from({ length: 60 }, (_, i) => Math.sin(i + s) * 100))],
  ];
  const shapes: Array<Partial<ChartSpec>> = [{ type: 'bar' }, { type: 'bar', stacked: true }, { type: 'bar', horizontal: true }, { type: 'bar', horizontal: true, stacked: true }, { type: 'line' }, { type: 'area' }, { type: 'area', stacked: true }];

  it.each(cases)('%s：没有 NaN，图形不超出绘图区', (_, values) => {
    for (const shape of shapes) {
      for (const width of [320, 720]) {
        const l = layout(chart(values, shape), width);
        const text = JSON.stringify(l);
        // JSON 把 NaN 和 Infinity 写成 null；只有 zero 和两个标题允许是 null
        expect(text.replace(/"(zero|valueCaption|categoryCaption)":null/g, ''), JSON.stringify(shape)).not.toMatch(/null|NaN|Infinity/);
        for (const p of l.lines.flatMap((line) => line.segments.flat())) {
          expect(p.y).toBeGreaterThanOrEqual(l.plot.y - 0.01);
          expect(p.y).toBeLessThanOrEqual(l.plot.y + l.plot.height + 0.01);
        }
        expect(l.height).toBeLessThanOrEqual(640);
      }
    }
  });

  it('null 的柱子不画，折线断成几段，孤立的点画出点形', () => {
    const values = [[1, null, 3, null, 5, 6]];
    expect(layout(chart(values)).bars.map((b) => b.index)).toEqual([0, 2, 4, 5]);
    const [line] = layout(chart(values, { type: 'line' })).lines;
    expect(line!.segments.map((s) => s.map((p) => p.index))).toEqual([[0], [2], [4, 5]]);
    expect(line!.markers.map((p) => p.index)).toEqual(expect.arrayContaining([0, 2]));
  });

  it('标签很多或很长时也互不重叠，也不超出图', () => {
    for (const make of [(i: number) => `2026-01-${i + 1}`, (i: number) => `第 ${i + 1} 个名字特别特别长的类别`, (i: number) => String(i)]) {
      for (const n of [1, 2, 5, 12, 30, 60]) {
        for (const type of ['bar', 'line'] as const) {
          for (const width of [320, 720]) {
            const l = layout(chart([Array.from({ length: n }, (_, i) => i)], { type, labels: Array.from({ length: n }, (_, i) => make(i)) }), width);
            expect(l.labels.length).toBeGreaterThan(0);
            l.labels.forEach((label, i) => {
              const next = l.labels[i + 1];
              if (l.tilted) {
                // 斜着平行排列：垂直于文字方向的间隔要大于一行字的高度
                if (next) expect((next.x - label.x) * Math.sin((40 * Math.PI) / 180)).toBeGreaterThanOrEqual(12);
                return;
              }
              const half = textWidth(label.text) / 2;
              expect(label.x - half).toBeGreaterThanOrEqual(-0.01);
              expect(label.x + half).toBeLessThanOrEqual(width + 0.01);
              if (next) expect(label.x + half).toBeLessThan(next.x - textWidth(next.text) / 2);
            });
          }
        }
      }
    }
  });

  it('横向图数值轴的刻度文字不重叠', () => {
    const l = layout(chart([[123_456_789, 98_765]], { horizontal: true, labels: ['一个相当长的类别名称占去不少位置', '乙'] }), 320);
    l.ticks.slice(1).forEach((t, i) => expect(t.pos - l.ticks[i]!.pos).toBeGreaterThan((textWidth(t.text) + textWidth(l.ticks[i]!.text)) / 2));
  });

  it('堆叠柱：正数从零线往上，负数往下', () => {
    const l = layout(chart([[10], [-10]], { stacked: true }));
    const top = (path: string): number => Number(/^M[\d.]+ ([\d.]+)/.exec(path)![1]);
    expect(top(l.bars[0]!.path)).toBeLessThan(l.zero!);
    expect(top(l.bars[1]!.path)).toBeCloseTo(l.zero!, 1);
  });

  it('指针位置对应最近的类别，超出边界时取头尾', () => {
    const l = layout(chart([[1, 2, 3]]));
    expect(l.centers.map((x) => categoryAt(l, x + 3, 0))).toEqual([0, 1, 2]);
    expect(categoryAt(l, -100, 0)).toBe(0);
    expect(categoryAt(l, 9999, 0)).toBe(2);
    const single = layout(chart([[1]], { type: 'line' }));
    expect(categoryAt(single, 5, 5)).toBe(0);
    const h = layout(chart([[1, 2, 3]], { horizontal: true }));
    expect(categoryAt(h, 0, h.centers[2]!)).toBe(2);
  });
});

describe('饼图', () => {
  it('六块以内各占一块，角度首尾相接', () => {
    const s = pieSlices(['a', 'b', 'c'], [1, 2, 1]);
    expect(s.map((x) => x.share)).toEqual([0.25, 0.5, 0.25]);
    expect(s.map((x) => x.color)).toEqual([0, 1, 2]);
    expect(s.at(-1)!.end).toBeCloseTo(Math.PI * 2);
  });

  it('超过六块时留最大的五块，保持原来的顺序，其余合成「其他」', () => {
    const s = pieSlices(['a', 'b', 'c', 'd', 'e', 'f', 'g'], [1, 50, 2, 40, 30, 20, 10]);
    expect(s.map((x) => x.label)).toEqual(['b', 'd', 'e', 'f', 'g', null]);
    expect(s.at(-1)).toMatchObject({ value: 3, items: 2, color: null });
  });

  it('全是 0 或 null 时没有 NaN；只有一块时画整圆', () => {
    for (const values of [[0, 0], [null, null]]) expect(pieSlices(['a', 'b'], values).every((s) => s.share === 0 && Number.isFinite(s.end))).toBe(true);
    const [only] = pieSlices(['a', 'b'], [5, 0]);
    expect(only!.share).toBe(1);
    expect(slicePath(only!, 100, 100, 90)).not.toMatch(/NaN|L/);
    expect(pieSlices(['a', 'b'], [1.7e308, 1.7e308]).map((s) => s.share)).toEqual([0.5, 0.5]);
  });

  it('按角度找到所在的块，圆外没有', () => {
    const s = pieSlices(['a', 'b'], [1, 1]);
    expect(sliceAt(s, 10, 0, 90)).toBe(0);
    expect(sliceAt(s, -10, 0, 90)).toBe(1);
    expect(sliceAt(s, 100, 0, 90)).toBeNull();
  });
});

it('最高最低：没有数据或全相等时不说', () => {
  expect(extremes(chart([[1, null, 9], [3, -2, 4]]))).toEqual([{ series: 0, index: 2, value: 9 }, { series: 1, index: 1, value: -2 }]);
  expect(extremes(chart([[2, 2]]))).toBeNull();
  expect(extremes(chart([[null]]))).toBeNull();
});
