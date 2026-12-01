/**
 * JSON Schema → Gemini 函数参数 Schema（OpenAPI 3.0 子集）。
 *
 * Gemini 对 schema 很挑剔：$schema / additionalProperties / $ref / exclusiveMinimum / const / oneOf
 * 等关键字会导致 400，type 数组（联合类型）也不支持。这里用白名单输出，未知关键字一律丢弃，
 * 联合类型降级为单一类型 + nullable 或 anyOf。
 */

type Json = Record<string, unknown>;

const MAX_DEPTH = 12;

const FORMATS: Record<string, readonly string[]> = {
  string: ['enum', 'date-time'],
  number: ['float', 'double'],
  integer: ['int32', 'int64'],
};

const COPY_KEYS = ['description', 'title', 'minimum', 'maximum', 'minItems', 'maxItems', 'minLength', 'maxLength', 'pattern', 'minProperties', 'maxProperties'] as const;

function isObj(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

interface Ctx {
  defs: Json;
  /** 正在展开的 $ref，用于发现递归结构 */
  stack: string[];
}

function resolveRef(ref: string, ctx: Ctx): Json | undefined {
  const m = /^#\/(\$defs|definitions)\/(.+)$/.exec(ref);
  if (!m?.[2]) return undefined;
  const target = ctx.defs[decodeURIComponent(m[2].replace(/~1/g, '/').replace(/~0/g, '~'))];
  return isObj(target) ? target : undefined;
}

function mergeAllOf(node: Json): Json {
  const parts = Array.isArray(node.allOf) ? node.allOf.filter(isObj) : [];
  const merged: Json = { ...node };
  delete merged.allOf;
  const props: Json = isObj(node.properties) ? { ...node.properties } : {};
  const required = new Set<string>(Array.isArray(node.required) ? node.required.filter((r): r is string => typeof r === 'string') : []);
  for (const p of parts) {
    for (const [k, v] of Object.entries(p)) {
      if (k === 'properties' && isObj(v)) Object.assign(props, v);
      else if (k === 'required' && Array.isArray(v)) v.forEach((r) => typeof r === 'string' && required.add(r));
      else if (!(k in merged)) merged[k] = v;
    }
  }
  if (Object.keys(props).length) merged.properties = props;
  if (required.size) merged.required = [...required];
  return merged;
}

function pickPrimaryType(types: string[], node: Json): string | undefined {
  if (types.includes('object') && isObj(node.properties)) return 'object';
  if (types.includes('array') && node.items !== undefined) return 'array';
  return types[0];
}

function cleanNode(input: unknown, ctx: Ctx, depth: number): Json {
  if (!isObj(input) || depth > MAX_DEPTH) return { type: 'string' };
  let node = input;

  if (typeof node.$ref === 'string') {
    const ref = node.$ref;
    const target = resolveRef(ref, ctx);
    if (!target || ctx.stack.includes(ref)) {
      // 递归或无法解析的引用 Gemini 无法表达，降级为 JSON 字符串让模型自行序列化
      return { type: 'string', description: [str(node.description), '（JSON 字符串）'].filter(Boolean).join(' ') };
    }
    const { $ref: _ref, ...siblings } = node;
    ctx.stack.push(ref);
    try {
      return cleanNode({ ...target, ...siblings }, ctx, depth + 1);
    } finally {
      ctx.stack.pop();
    }
  }

  if (Array.isArray(node.allOf)) node = mergeAllOf(node);

  const out: Json = {};
  let nullable = node.nullable === true;

  // anyOf / oneOf：去掉 null 分支；只剩一个就内联，多个保留 anyOf（且不能再同时给 type）
  const union = Array.isArray(node.anyOf) ? node.anyOf : Array.isArray(node.oneOf) ? node.oneOf : undefined;
  if (union) {
    const variants = union.filter(isObj).filter((v) => {
      if (v.type === 'null') {
        nullable = true;
        return false;
      }
      return true;
    });
    const { anyOf: _a, oneOf: _o, ...rest } = node;
    if (variants.length === 1) {
      const inner = cleanNode({ ...variants[0], ...stripUndefined({ description: rest.description }) }, ctx, depth + 1);
      if (nullable) inner.nullable = true;
      return inner;
    }
    if (variants.length > 1) {
      if (str(rest.description)) out.description = rest.description;
      out.anyOf = variants.map((v) => cleanNode(v, ctx, depth + 1));
      if (nullable) out.nullable = true;
      return out;
    }
    node = rest;
  }

  let type: string | undefined;
  if (Array.isArray(node.type)) {
    const types = node.type.filter((t): t is string => typeof t === 'string');
    if (types.includes('null')) nullable = true;
    type = pickPrimaryType(types.filter((t) => t !== 'null'), node);
  } else if (typeof node.type === 'string') {
    type = node.type;
  }
  if (type === 'null') {
    nullable = true;
    type = 'string';
  }

  // const → 单值 enum（Gemini 的 enum 只支持字符串）
  let enumValues: unknown[] | undefined = Array.isArray(node.enum) ? node.enum : node.const !== undefined ? [node.const] : undefined;
  if (enumValues) {
    if (enumValues.includes(null)) {
      nullable = true;
      enumValues = enumValues.filter((v) => v !== null);
    }
    if (enumValues.length && enumValues.every((v) => typeof v === 'string')) {
      out.enum = enumValues;
      type ??= 'string';
    } else if (enumValues.length) {
      // 数字等非字符串枚举无法表达，写进描述里提示模型
      const hint = `可选值：${enumValues.map((v) => JSON.stringify(v)).join(', ')}`;
      out.description = [str(node.description), hint].filter(Boolean).join(' ');
    }
  }

  if (!type) {
    if (isObj(node.properties)) type = 'object';
    else if (node.items !== undefined) type = 'array';
  }
  if (type) out.type = type;

  for (const k of COPY_KEYS) {
    if (node[k] === undefined || out[k] !== undefined) continue;
    out[k] = node[k];
  }

  if (typeof node.format === 'string' && type && FORMATS[type]?.includes(node.format)) out.format = node.format;

  if (type === 'object' && isObj(node.properties)) {
    const props: Json = {};
    for (const [k, v] of Object.entries(node.properties)) props[k] = cleanNode(v, ctx, depth + 1);
    if (Object.keys(props).length) {
      out.properties = props;
      const required = Array.isArray(node.required) ? node.required.filter((r): r is string => typeof r === 'string' && r in props) : [];
      if (required.length) out.required = required;
    }
  }

  if (type === 'array') {
    // 元组形式取第一个；缺 items 时 Gemini 会报 missing field
    const items = Array.isArray(node.items) ? node.items[0] : (node.items ?? node.prefixItems);
    out.items = isObj(items) ? cleanNode(items, ctx, depth + 1) : Array.isArray(items) && isObj(items[0]) ? cleanNode(items[0], ctx, depth + 1) : { type: 'string' };
  }

  if (nullable) out.nullable = true;
  return out;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined;
}

function stripUndefined(o: Json): Json {
  const out: Json = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
  return out;
}

/**
 * 清理工具参数 schema。返回 undefined 表示没有参数——Gemini 拒绝 properties 为空的 OBJECT，
 * 这时应省略 parameters 字段。
 */
export function cleanSchemaForGemini(schema: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!schema) return undefined;
  const defs: Json = { ...(isObj(schema.definitions) ? schema.definitions : {}), ...(isObj(schema.$defs) ? schema.$defs : {}) };
  const cleaned = cleanNode(schema, { defs, stack: [] }, 0);
  if (cleaned.type === 'object' && !isObj(cleaned.properties)) return undefined;
  return cleaned;
}
