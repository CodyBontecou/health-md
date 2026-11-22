import type { JsonEntry, JsonValue } from "../../encoding/types.js";
import { sharedSetupProjection } from "../../generated/shared-setup-projection.js";
import { sharedSetupField as field } from "./shared-setup-envelope-json.js";

type Primitive = string | number | boolean;
type Container = readonly ["array" | "record" | "nullable", Shape] | readonly ["enum", readonly Primitive[]];
interface ObjectShape { readonly [name: string]: Shape }
type Shape = "string" | "boolean" | "integer" | Container | ObjectShape;

type Projected<S> = S extends "string" ? string
  : S extends "boolean" ? boolean
  : S extends "integer" ? number
  : S extends readonly ["enum", readonly (infer V)[]] ? V
  : S extends readonly ["array", infer Item] ? readonly Projected<Item>[]
  : S extends readonly ["record", infer Item] ? Readonly<Record<string, Projected<Item>>>
  : S extends readonly ["nullable", infer Item] ? Projected<Item> | null
  : S extends ObjectShape ? { readonly [Key in keyof S]: Projected<S[Key]> }
  : never;

type Data = Primitive | null | readonly Data[] | { readonly [name: string]: Data };
export type SharedSetupDocument = Projected<typeof sharedSetupProjection>;
export type SharedSetupProfile = SharedSetupDocument["profiles"][number];

function scalar(node: JsonValue | undefined): Primitive | undefined {
  if (node?.kind === "string" || node?.kind === "boolean") return node.value;
  if (node?.kind !== "number" || !/^(0|[1-9][0-9]*)$/.test(node.lexeme)) return undefined;
  const number = Number(node.lexeme);
  return Number.isSafeInteger(number) ? number : undefined;
}

function isContainer(shape: Shape): shape is Container {
  return Array.isArray(shape);
}

function project<S extends Shape>(shape: S, node: JsonValue | undefined): Projected<S> | undefined;
function project(shape: Shape, node: JsonValue | undefined): Data | undefined {
  if (typeof shape === "string") {
    const value = scalar(node);
    return typeof value === (shape === "integer" ? "number" : shape) ? value : undefined;
  }
  if (isContainer(shape)) {
    switch (shape[0]) {
      case "nullable":
        return node?.kind === "null" ? null : project(shape[1], node);
      case "enum": {
        const value = scalar(node);
        return value !== undefined && shape[1].includes(value) ? value : undefined;
      }
      case "array": {
        if (node?.kind !== "array") return undefined;
        const values: Data[] = [];
        for (const item of node.items) {
          const value = project(shape[1], item);
          if (value === undefined) return undefined;
          values.push(value);
        }
        return Object.freeze(values);
      }
      case "record": {
        if (node?.kind !== "object") return undefined;
        const values = new Map<string, Data>();
        for (const { key, value: member } of node.entries) {
          const value = project(shape[1], member);
          if (value === undefined || values.has(key)) return undefined;
          values.set(key, value);
        }
        return Object.freeze(Object.fromEntries(values));
      }
    }
  }
  if (node?.kind !== "object") return undefined;
  const values: [string, Data][] = [];
  for (const [key, member] of Object.entries(shape)) {
    const value = project(member, field(node.entries, key));
    if (value === undefined) return undefined;
    values.push([key, value]);
  }
  return Object.freeze(Object.fromEntries(values));
}

/** Uses the validated source tree and copies only fields declared by the wire contract. */
export function projectSharedSetup(entries: readonly JsonEntry[]): SharedSetupDocument | undefined {
  return project(sharedSetupProjection, { kind: "object", entries });
}
