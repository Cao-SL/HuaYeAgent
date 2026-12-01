import { describe, expect, it } from 'vitest';
import { cleanSchemaForGemini } from './gemini-schema';

describe('cleanSchemaForGemini', () => {
  it('去掉不支持的关键字，保留白名单', () => {
    expect(
      cleanSchemaForGemini({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        additionalProperties: false,
        properties: {
          n: { type: 'number', exclusiveMinimum: 0, minimum: 1, maximum: 9, multipleOf: 2, default: 3 },
          s: { type: 'string', format: 'uri', minLength: 1, examples: ['x'] },
          d: { type: 'string', format: 'date-time' },
        },
        required: ['n', 'missing'],
      }),
    ).toEqual({
      type: 'object',
      properties: {
        n: { type: 'number', minimum: 1, maximum: 9 },
        s: { type: 'string', minLength: 1 },
        d: { type: 'string', format: 'date-time' },
      },
      required: ['n'],
    });
  });

  it('展开 $ref / $defs，递归引用降级为字符串', () => {
    const out = cleanSchemaForGemini({
      type: 'object',
      $defs: {
        Point: { type: 'object', properties: { x: { type: 'number' } } },
        Node: { type: 'object', properties: { child: { $ref: '#/$defs/Node' }, name: { type: 'string' } } },
      },
      properties: { p: { $ref: '#/$defs/Point', description: '坐标' }, tree: { $ref: '#/$defs/Node' } },
    });
    expect(out).toEqual({
      type: 'object',
      properties: {
        p: { type: 'object', description: '坐标', properties: { x: { type: 'number' } } },
        tree: { type: 'object', properties: { child: { type: 'string', description: '（JSON 字符串）' }, name: { type: 'string' } } },
      },
    });
  });

  it('联合类型降级：type 数组 / anyOf+null → nullable；多分支 anyOf 不带 type；oneOf → anyOf', () => {
    expect(
      cleanSchemaForGemini({
        type: 'object',
        properties: {
          a: { type: ['string', 'null'] },
          b: { anyOf: [{ type: 'integer' }, { type: 'null' }], description: 'b' },
          c: { oneOf: [{ type: 'string' }, { type: 'number' }] },
          d: { type: ['string', 'number'] },
        },
      }),
    ).toEqual({
      type: 'object',
      properties: {
        a: { type: 'string', nullable: true },
        b: { type: 'integer', description: 'b', nullable: true },
        c: { anyOf: [{ type: 'string' }, { type: 'number' }] },
        d: { type: 'string' },
      },
    });
  });

  it('const / 非字符串 enum / allOf / 缺 items 的数组', () => {
    expect(
      cleanSchemaForGemini({
        type: 'object',
        properties: {
          kind: { const: 'fixed' },
          level: { type: 'integer', enum: [1, 2, 3] },
          tags: { type: 'array' },
          tuple: { type: 'array', items: [{ type: 'number' }, { type: 'number' }] },
          merged: { allOf: [{ type: 'object', properties: { a: { type: 'string' } }, required: ['a'] }, { properties: { b: { type: 'boolean' } } }] },
        },
      }),
    ).toEqual({
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['fixed'] },
        level: { type: 'integer', description: '可选值：1, 2, 3' },
        tags: { type: 'array', items: { type: 'string' } },
        tuple: { type: 'array', items: { type: 'number' } },
        merged: { type: 'object', properties: { a: { type: 'string' }, b: { type: 'boolean' } }, required: ['a'] },
      },
    });
  });

  it('无参数对象返回 undefined（Gemini 拒绝空 properties）', () => {
    expect(cleanSchemaForGemini({ type: 'object', properties: {} })).toBeUndefined();
    expect(cleanSchemaForGemini({ type: 'object' })).toBeUndefined();
    expect(cleanSchemaForGemini(undefined)).toBeUndefined();
  });
});
