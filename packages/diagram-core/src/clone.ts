// `structuredClone` is a platform global (Node >= 17, every modern browser).
// It is declared locally so this package needs neither `lib: ["DOM"]` nor
// `@types/node` — both would drag host-specific types into a domain package.
declare const structuredClone: <T>(value: T) => T;

/** Deep copy of a JSON-ish value, used where caller-owned data enters state. */
export function deepClone<T>(value: T): T {
  return structuredClone(value);
}
