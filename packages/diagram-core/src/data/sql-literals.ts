// String predicates the SQL/DBML codecs and the datatype `checkDefault`
// validators need to classify a field's `default` value.
//
// MOVED VERBATIM from `apps/gui/src/utils/utils.js` (chunk 3). The GUI file
// keeps the DOM-bound helpers (`dataURItoBlob`, `getCommentHeight`,
// `getTableHeight`, ...) and now re-exports these three from here.

export function strHasQuotes(str: string): boolean {
  if (str.length < 2) return false;

  return (
    (str[0] === str[str.length - 1] && str[0] === "'") ||
    (str[0] === str[str.length - 1] && str[0] === '"') ||
    (str[0] === str[str.length - 1] && str[0] === "`")
  );
}

const keywords = [
  "NULL",
  "TRUE",
  "FALSE",
  "CURRENT_DATE",
  "CURRENT_TIME",
  "CURRENT_TIMESTAMP",
  "LOCALTIME",
  "LOCALTIMESTAMP",
];

// `unknown` (not `string`): the runtime guard exists because callers hand it
// whatever sits in `field.default`, which legacy diagrams may store as a
// number or null.
export function isKeyword(str: unknown): boolean {
  if (typeof str !== "string") return false;

  return keywords.includes(str.toUpperCase());
}

export function isFunction(str: string): boolean {
  return /\w+\([^)]*\)$/.test(str);
}
