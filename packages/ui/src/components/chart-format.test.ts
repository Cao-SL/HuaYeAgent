import { describe, expect, it } from 'vitest';
import { axisCaption, formatShare, formatValue, isTightUnit, parseCompactUnits, textWidth, tickFormatter, truncateText, withUnit } from './chart-format';

const ZH = parseCompactUnits('1e4:万,1e8:亿,1e12:万亿');
const EN = parseCompactUnits('1e3:K,1e6:M,1e9:B,1e12:T');
const texts = (ticks: number[], unit?: string, units = ZH): string[] => ticks.map(tickFormatter(ticks, unit, units));

describe('刻度文字', () => {
  it('中文按万、亿缩写，英文按 K、M；同一根轴写法一致', () => {
    expect(texts([0, 5000, 10000, 15000])).toEqual(['0', '0.5万', '1.0万', '1.5万']);
    expect(texts([0, 20000, 40000], undefined, EN)).toEqual(['0', '20K', '40K']);
    expect(texts([0, 1e8, 2e8])).toEqual(['0', '1亿', '2亿']);
    expect(texts([0, 5e6, 1e7], undefined, EN)).toEqual(['0', '5M', '10M']);
  });

  it('不到一万的写全', () => {
    expect(texts([0, 1000, 2000], undefined, EN)).toEqual(['0', '1,000', '2,000']);
  });

  it('小数位数由间隔决定', () => {
    expect(texts([0, 0.05, 0.1])).toEqual(['0', '0.05', '0.10']);
    expect(texts([-0.5, 0, 0.5])).toEqual(['-0.5', '0', '0.5']);
  });

  it('百分号和货币跟在刻度上，其他单位不跟', () => {
    expect(texts([0, 50], '%')).toEqual(['0%', '50%']);
    expect(texts([-50, 0], '¥')).toEqual(['-¥50', '¥0']);
    expect(texts([0, 50], 'ms')).toEqual(['0', '50']);
  });

  it('单位自己带「万」时不再缩写', () => {
    expect(texts([0, 20000], '万元')).toEqual(['0', '20,000']);
  });

  it('极大、极小、相差极小的刻度都互不相同', () => {
    for (const ticks of [[0, 1e20, 2e20], [0, 1e-9, 2e-9], [1e20, 1e20 + 1e14, 1e20 + 2e14], [0, 5e289]]) {
      expect(new Set(texts(ticks)).size, String(ticks)).toBe(ticks.length);
    }
  });
});

describe('数值', () => {
  it('如实显示，只去掉浮点尾巴', () => {
    expect(formatValue(1234567.89)).toBe('1,234,567.89');
    expect(formatValue(0.1 + 0.2)).toBe('0.3');
    expect(formatValue(0)).toBe('0');
    expect(formatValue(-0)).toBe('0');
    expect(formatValue(1.5e20)).toBe('1.5e20');
    expect(formatValue(2e-9)).toBe('2e-9');
  });

  it('单位的位置和空格', () => {
    expect(withUnit('12', 'ms')).toBe('12 ms');
    expect(withUnit('12', '%')).toBe('12%');
    expect(withUnit('12', '万元')).toBe('12万元');
    expect(withUnit('-12', '$')).toBe('-$12');
    expect(withUnit('12', undefined)).toBe('12');
    expect(isTightUnit('°C')).toBe(true);
  });

  it('占比不会把很小的一块写成 0%，也不会把不到全部写成 100%', () => {
    expect(formatShare(0)).toBe('0%');
    expect(formatShare(0.0001)).toBe('<0.1%');
    expect(formatShare(0.3333)).toBe('33.3%');
    expect(formatShare(0.99999)).toBe('>99.9%');
    expect(formatShare(1)).toBe('100%');
  });
});

it('坐标轴标题不重复写单位', () => {
  const join = (n: string, u: string): string => `${n}（${u}）`;
  expect(axisCaption('收入', '万元', join)).toBe('收入（万元）');
  expect(axisCaption('收入（万元）', '万元', join)).toBe('收入（万元）');
  expect(axisCaption('占比', '%', join)).toBe('占比');
  expect(axisCaption(undefined, 'ms', join)).toBe('ms');
  expect(axisCaption(undefined, undefined, join)).toBe('');
});

it('写坏的缩写配置被忽略', () => {
  expect(parseCompactUnits('abc,1e4:,0:x,1e8:亿')).toEqual([{ from: 1e8, suffix: '亿' }]);
  expect(parseCompactUnits('')).toEqual([]);
});

it('截断后的文字不超过给定宽度', () => {
  expect(truncateText('短', 100)).toBe('短');
  const cut = truncateText('一个非常非常长的类别名称', 60);
  expect(cut.endsWith('…')).toBe(true);
  expect(textWidth(cut)).toBeLessThanOrEqual(60);
});
