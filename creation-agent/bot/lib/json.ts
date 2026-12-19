export type Tree =
  | string
  | number
  | boolean
  | null
  | undefined
  | Tree[]
  | { [key: string]: Tree };

export function toTree(value: unknown): Tree {
  if (value === undefined) return null;
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => toTree(item));
  if (typeof value === "object") {
    const out: { [key: string]: Tree } = {};
    for (const [key, item] of Object.entries(value)) out[key] = toTree(item);
    return out;
  }
  return String(value);
}
