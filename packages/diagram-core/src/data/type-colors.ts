// Semantic colour tokens for datatype categories.
//
// THE GUI/DOMAIN SPLIT of `apps/gui/src/data/datatypes.js`: every datatype
// descriptor carries a `color`, and in the GUI that value was a Tailwind
// class (`"text-orange-500"`) imported from `apps/gui/src/data/constants.js`.
// A Tailwind class is a rendering concern the domain must not own, so the
// tokens below carry the CATEGORY and the GUI maps token -> class
// (`typeColorClass` in `apps/gui/src/data/constants.js`, used by
// `EditorCanvas/Table.jsx` — the only two places that ever read `.color`).
//
// The identifier names are unchanged from the GUI so `datatypes.ts` is a
// byte-for-byte move; only the VALUES changed (class -> token).

export const TYPE_COLORS = [
  "string",
  "int",
  "decimal",
  "boolean",
  "binary",
  "enumSet",
  "document",
  "networkId",
  "geometric",
  "vector",
  "other",
  "date",
] as const;

export type TypeColor = (typeof TYPE_COLORS)[number];

export const stringColor: TypeColor = "string";
export const intColor: TypeColor = "int";
export const decimalColor: TypeColor = "decimal";
export const booleanColor: TypeColor = "boolean";
export const binaryColor: TypeColor = "binary";
export const enumSetColor: TypeColor = "enumSet";
export const documentColor: TypeColor = "document";
export const networkIdColor: TypeColor = "networkId";
export const geometricColor: TypeColor = "geometric";
export const vectorColor: TypeColor = "vector";
export const otherColor: TypeColor = "other";
export const dateColor: TypeColor = "date";
