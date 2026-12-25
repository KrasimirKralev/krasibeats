// Argument specs as data: one definition gives runtime checks, TS types and JSON Schema (for MCP).
import { UserError } from '../errors.ts';

interface SpecBase {
  description?: string;
  optional?: boolean;
  /** null is a value of its own here, not "left out". */
  nullable?: boolean;
}
export interface StringSpec extends SpecBase {
  kind: 'string';
  minLength?: number;
  maxLength?: number;
  values?: readonly string[];
}
export interface NumberSpec extends SpecBase {
  kind: 'number';
  min?: number;
  max?: number;
  integer?: boolean;
  values?: readonly number[];
}
export interface BooleanSpec extends SpecBase {
  kind: 'boolean';
}
export interface ArraySpec extends SpecBase {
  kind: 'array';
  items: Spec;
  minItems?: number;
  maxItems?: number;
}
export interface ObjectSpec extends SpecBase {
  kind: 'object';
  props: Record<string, Spec>;
}
export interface AnySpec extends SpecBase {
  kind: 'any';
  jsonSchema?: Record<string, unknown>;
}
export type Spec = StringSpec | NumberSpec | BooleanSpec | ArraySpec | ObjectSpec | AnySpec;

/** Phantom field carrying the TS type a spec validates to. */
interface Typed<T> {
  readonly __out?: T;
}
export type Infer<S> = S extends Typed<infer T> ? T : never;

type Simplify<T> = { [K in keyof T]: T[K] } & {};
type OptKeys<P> = { [K in keyof P]: P[K] extends { optional: true } ? K : never }[keyof P];
type ReqKeys<P> = Exclude<keyof P, OptKeys<P>>;
type ObjOut<P> = Simplify<{ [K in ReqKeys<P>]: Infer<P[K]> } & { [K in OptKeys<P>]?: Infer<P[K]> }>;

type Opts<S> = Omit<S, 'kind'>;

export const str = (opts: Opts<StringSpec> = {}): StringSpec & Typed<string> => ({
  kind: 'string',
  minLength: 1,
  maxLength: 200,
  ...opts,
});

export function oneOf<const V extends readonly string[]>(
  values: V,
  opts: Opts<StringSpec> = {},
): StringSpec & Typed<V[number]> {
  return { kind: 'string', values, ...opts };
}

export const num = (opts: Opts<NumberSpec> = {}): NumberSpec & Typed<number> => ({
  kind: 'number',
  ...opts,
});

export const int = (opts: Opts<NumberSpec> = {}): NumberSpec & Typed<number> => ({
  kind: 'number',
  integer: true,
  ...opts,
});

export const bool = (opts: Opts<BooleanSpec> = {}): BooleanSpec & Typed<boolean> => ({
  kind: 'boolean',
  ...opts,
});

export function arr<I extends Spec>(
  items: I,
  opts: Omit<Opts<ArraySpec>, 'items'> = {},
): ArraySpec & Typed<Infer<I>[]> {
  return { kind: 'array', items, ...opts };
}

export function obj<P extends Record<string, Spec>>(
  props: P,
  opts: Omit<Opts<ObjectSpec>, 'props'> = {},
): ObjectSpec & Typed<ObjOut<P>> {
  return { kind: 'object', props, ...opts };
}

export function any<T = unknown>(opts: Opts<AnySpec> = {}): AnySpec & Typed<T> {
  return { kind: 'any', ...opts };
}

export function opt<S extends Spec>(spec: S): S & { optional: true } {
  return { ...spec, optional: true };
}

/** Also takes null, and hands it over as null. */
export function orNull<S extends Spec>(
  spec: S,
): Omit<S, '__out'> & { nullable: true } & Typed<Infer<S> | null> {
  return { ...spec, nullable: true } as never;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validates `value` against `spec`; throws a UserError naming the bad field. */
export function check<S extends Spec>(spec: S, value: unknown, path = 'args'): Infer<S> {
  return checkAny(spec, value, path) as Infer<S>;
}

function checkAny(spec: Spec, value: unknown, path: string): unknown {
  switch (spec.kind) {
    case 'string': {
      if (typeof value !== 'string') throw new UserError(`${path} must be a string`);
      if (spec.values && !spec.values.includes(value)) {
        throw new UserError(`${path} must be one of ${spec.values.join(', ')}`);
      }
      if (spec.minLength !== undefined && value.length < spec.minLength) {
        throw new UserError(`${path} must not be empty`);
      }
      if (spec.maxLength !== undefined && value.length > spec.maxLength) {
        throw new UserError(`${path} is longer than ${spec.maxLength} characters`);
      }
      return value;
    }
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new UserError(`${path} must be a finite number`);
      }
      if (spec.integer && !Number.isInteger(value)) {
        throw new UserError(`${path} must be a whole number`);
      }
      if (spec.values && !spec.values.includes(value)) {
        throw new UserError(`${path} must be one of ${spec.values.join(', ')}`);
      }
      const low = spec.min ?? -Infinity;
      const high = spec.max ?? Infinity;
      if (value < low || value > high) {
        const range =
          spec.min !== undefined && spec.max !== undefined
            ? `between ${spec.min} and ${spec.max}`
            : spec.min !== undefined
              ? `at least ${spec.min}`
              : `at most ${spec.max}`;
        throw new UserError(`${path} must be ${range}`);
      }
      return value || 0;
    }
    case 'boolean': {
      if (typeof value !== 'boolean') throw new UserError(`${path} must be true or false`);
      return value;
    }
    case 'array': {
      if (!Array.isArray(value)) throw new UserError(`${path} must be a list`);
      if (spec.minItems !== undefined && value.length < spec.minItems) {
        throw new UserError(`${path} needs at least ${spec.minItems} item(s)`);
      }
      if (spec.maxItems !== undefined && value.length > spec.maxItems) {
        throw new UserError(`${path} has more than ${spec.maxItems} items`);
      }
      return value.map((item, i) => checkAny(spec.items, item, `${path}[${i}]`));
    }
    case 'object': {
      if (!isPlainObject(value)) throw new UserError(`${path} must be an object`);
      for (const key of Object.keys(value)) {
        if (!(key in spec.props)) throw new UserError(`Unknown argument '${key}' in ${path}`);
      }
      const out: Record<string, unknown> = {};
      for (const [key, propSpec] of Object.entries(spec.props)) {
        const raw = value[key];
        if (raw === null && propSpec.nullable) {
          out[key] = null;
          continue;
        }
        if (raw === undefined || (raw === null && propSpec.optional)) {
          if (!propSpec.optional) throw new UserError(`${path}.${key} is required`);
          continue;
        }
        out[key] = checkAny(propSpec, raw, `${path}.${key}`);
      }
      return out;
    }
    case 'any':
      return value;
  }
}

/** JSON Schema (draft 2020-12 subset) for MCP tool input schemas. */
export function toJsonSchema(spec: Spec): Record<string, unknown> {
  if (spec.nullable) {
    return { anyOf: [toJsonSchema({ ...spec, nullable: false }), { type: 'null' }] };
  }
  const base: Record<string, unknown> = spec.description ? { description: spec.description } : {};
  switch (spec.kind) {
    case 'string':
      return {
        type: 'string',
        ...(spec.values ? { enum: [...spec.values] } : {}),
        ...(spec.minLength ? { minLength: spec.minLength } : {}),
        ...(spec.maxLength ? { maxLength: spec.maxLength } : {}),
        ...base,
      };
    case 'number':
      return {
        type: spec.integer ? 'integer' : 'number',
        ...(spec.values ? { enum: [...spec.values] } : {}),
        ...(spec.min !== undefined ? { minimum: spec.min } : {}),
        ...(spec.max !== undefined ? { maximum: spec.max } : {}),
        ...base,
      };
    case 'boolean':
      return { type: 'boolean', ...base };
    case 'array':
      return {
        type: 'array',
        items: toJsonSchema(spec.items),
        ...(spec.minItems !== undefined ? { minItems: spec.minItems } : {}),
        ...(spec.maxItems !== undefined ? { maxItems: spec.maxItems } : {}),
        ...base,
      };
    case 'object': {
      const required = Object.entries(spec.props)
        .filter(([, p]) => !p.optional)
        .map(([k]) => k);
      return {
        type: 'object',
        properties: Object.fromEntries(
          Object.entries(spec.props).map(([k, p]) => [k, toJsonSchema(p)]),
        ),
        ...(required.length ? { required } : {}),
        additionalProperties: false,
        ...base,
      };
    }
    case 'any':
      return { ...(spec.jsonSchema ?? {}), ...base };
  }
}
