import type { ChartSpec } from '@huaye/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Chart } from './chart';

const base: ChartSpec = { type: 'bar', title: '季度收入', labels: ['一季度', '二季度'], series: [{ name: '国内', values: [10, 20] }, { name: '海外', values: [5, null] }], unit: '万元' };
const render = (spec: Partial<ChartSpec> = {}): string => renderToStaticMarkup(<Chart spec={{ ...base, ...spec }} />);

describe('Chart', () => {
  it('四种图都有可读名称和「数据表」按钮', () => {
    for (const type of ['bar', 'line', 'area', 'pie'] as const) {
      const html = render({ type });
      expect(html).toContain('role="img"');
      expect(html).toMatch(/aria-label="季度收入, (柱状图|折线图|面积图|饼图)，2 个类别/);
      expect(html).toContain('数据表');
      expect(html).not.toMatch(/NaN|Infinity/);
    }
  });

  it('多个系列有图例；只有一个系列时系列名写在坐标轴标题里', () => {
    expect(render()).toContain('<ul');
    const single = render({ series: [base.series[0]!] });
    expect(single).not.toContain('<ul');
    expect(single).toContain('国内（万元）');
  });

  it('饼图的图例带数值和占比，只用第一个系列', () => {
    const html = render({ type: 'pie' });
    expect(html).toContain('10万元');
    expect(html).toContain('66.7%');
    expect(html).not.toContain('海外');
  });

  it('没有数据时说明，不画空坐标轴', () => {
    expect(render({ series: [{ name: 'a', values: [null, null] }] })).toContain('没有数据');
    expect(render({ type: 'pie', series: [{ name: 'a', values: [0, 0] }] })).toContain('没有数据');
    expect(render({ series: [{ name: 'a', values: [0, 0] }] })).not.toContain('没有数据');
  });
});
