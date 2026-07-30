// Shared reporting helpers for the two IMPORT tools (`import_diagram`,
// `import_dbml`). Not a tool: the catalog in this directory is `*.tool.ts`.
//
// ## THE REPORTING RULE both importers follow
//
// `imported` describes the diagram AS IT NOW STANDS — counts read off the
// committed state, never off the payload — and `warnings` explains every place
// that differs from what the caller asked for.
//
// WHY THE PAYLOAD CANNOT BE THE SOURCE OF THOSE NUMBERS: an import legitimately
// changes collections on the way in. It DROPS relationships whose endpoints do
// not resolve (`normalizeIds` in diagram-core), and it RESOLVES enums/types away
// on a dialect that cannot model them (`resolveEnums`/`resolveTypes` — enums are
// PostgreSQL-only in drawdb). So a tool that echoes the payload's counts reports
// three relationships over a diagram holding one, to a caller — usually an AI —
// that has no way to look for itself. Both failures are SILENT otherwise: the
// import succeeded, and an import that quietly lost every foreign key looks
// exactly like one that had none.
//
// WHY STORED COUNTS ARE ALSO RIGHT FOR A MERGE, where "what this call
// contributed" is the tempting alternative: a merge REPLACES each collection the
// payload carries rather than appending to it, so for those keys stored IS the
// contribution; for the keys it omits, stored is the untouched current value,
// which is still a true statement about the diagram. There is no mode in which
// these numbers mislead.
//
// ## Why warn rather than fail
//
// Both losses are the domain's deliberate choice (see `resolveEnums` and
// `normalizeIds` in packages/diagram-core/src/apply/diagram.ts): a whole document
// is arriving, usually from a file the caller does not own, and refusing it over
// a collection the target dialect cannot render — or over one unrepairable edge —
// would throw away the tables too. Resolving keeps the import useful. Saying so
// is what keeps it honest.

/** How many dropped entities a warning names before it starts counting. */
const MAX_NAMED_ENTITIES = 5;

/**
 * Name a relationship the way a human wrote it, not the way the store keys it.
 *
 * Dropped edges are reported AS THEY ARRIVED (`ImportDiagramResult`), so their
 * `id` may still be the payload's numeric one and `name` is whatever the
 * exporting tool put there — both are more use to the caller than a nanoid this
 * import never minted.
 */
function labelRelationship(relationship: Record<string, unknown>): string {
  const name = typeof relationship["name"] === "string" ? relationship["name"].trim() : "";
  if (name) return name;
  const id = relationship["id"];
  return id === undefined || id === null ? "<unnamed>" : `id ${String(id)}`;
}

/**
 * The foreign keys an import could not keep.
 *
 * An endpoint that names no table/field the payload defines cannot be repaired,
 * so the relationship is dropped. In CLEAR mode the payload IS the whole
 * universe, which is why a mixed-quoting document (numeric table `id: 0`, string
 * `startTableId: "0"`) loses the edge instead of committing a dangling one.
 */
export function describeDroppedRelationships(
  dropped: readonly Record<string, unknown>[],
): string[] {
  if (dropped.length === 0) return [];
  const named = dropped.slice(0, MAX_NAMED_ENTITIES).map(labelRelationship);
  const omitted = dropped.length - named.length;
  const list = omitted > 0 ? `${named.join(", ")}, … and ${omitted} more` : named.join(", ");
  return [
    `${dropped.length} relationship(s) were not imported because their endpoints do not resolve to a table and field in the payload: ${list}. Check that every startTableId/startFieldId/endTableId/endFieldId matches an id the same payload defines (ids are matched exactly — "0" is not 0).`,
  ];
}

/**
 * A collection the target dialect cannot model, resolved away by the import.
 *
 * `requested` is the payload's own count (anything that is not an array counts
 * as nothing asked for) and `stored` is what the diagram now holds; the
 * difference is what the dialect refused. `remedy` differs per tool because the
 * fix does: a JSON payload can name its own `database`, a DBML file cannot.
 */
export function describeResolvedAway(
  label: string,
  requested: unknown,
  stored: readonly unknown[],
  database: string,
  remedy: string,
): string[] {
  const asked = Array.isArray(requested) ? requested.length : 0;
  const dropped = asked - stored.length;
  if (dropped <= 0) return [];
  return [
    `${dropped} ${label}(s) were not imported: database "${database}" does not model ${label}s. ${remedy}`,
  ];
}
