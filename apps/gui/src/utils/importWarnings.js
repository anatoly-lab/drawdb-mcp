import { Toast } from "@douyinfe/semi-ui";
import i18n from "../i18n/i18n";

/**
 * The two SILENT LOSSES a whole-document load can inflict, said out loud.
 *
 * Both are deliberate domain behaviour — see ./normalizeIds.js ("Unresolvable
 * endpoints are DROPPED") and ./enumsTypes.js (an unsupported dialect gets EMPTY
 * enums/types) — and both are invisible from the canvas: an import that quietly
 * lost every foreign key looks exactly like one that had none. `normalizeDiagramIds`
 * built the `droppedRelationships` channel precisely so a caller could warn, and
 * until now no caller did.
 *
 * WHY THE i18n SINGLETON RATHER THAN A `t` ARGUMENT. Most call sites live inside
 * `useCallback`s whose dependency list is load-bearing — `Workspace.load` is the
 * worst case: `t`'s identity changes with the UI language, and putting it in
 * those deps would RELOAD THE DOCUMENT (and re-submit its DOC op) every time the
 * user switches language. The singleton is the same escape hatch ./issues.js
 * takes, for the same reason.
 *
 * ONE TOAST PER LOAD, never one per entity: a legacy document can drop a dozen
 * edges at once, and a dozen toasts is a wall of text nobody reads. The count is
 * in the message instead.
 *
 * Both keys are ENGLISH-ONLY, like the other sync/diagnostic strings added by
 * this fork (see `template_kept_as_copy` in ../i18n/locales/en.js) — i18next
 * falls back to `en` for the 40+ locales that do not carry them.
 */

/**
 * Relationships whose endpoints did not resolve, so they were not loaded.
 *
 * @param {readonly unknown[] | undefined} dropped `droppedRelationships` as
 *   returned by `normalizeDiagramIds`. Empty/missing is silence.
 */
export function warnDroppedRelationships(dropped) {
  if (!dropped?.length) return;
  Toast.warning(i18n.t("relationships_dropped_on_load", { count: dropped.length }));
}

/**
 * Enums the target dialect cannot model, resolved away by an import.
 *
 * Deliberately shaped like the backend's `describeResolvedAway`
 * (apps/backend/src/mcp/primitives/essential/tools/import-warnings.ts): the
 * REQUESTED count comes from the payload and the KEPT one from what the document
 * now holds, because that difference is the only honest measure of what the
 * dialect refused. `import_dbml` over MCP has always reported this; the GUI's own
 * DBML import was the one place it happened silently.
 *
 * @param {unknown} requested The payload's `enums` (anything that is not an array
 *   counts as nothing asked for).
 * @param {readonly unknown[]} stored What `resolveEnumsTypes` kept.
 * @param {string} database The dialect that did the refusing.
 */
export function warnDroppedEnums(requested, stored, database) {
  const asked = Array.isArray(requested) ? requested.length : 0;
  const dropped = asked - stored.length;
  if (dropped <= 0) return;
  Toast.warning(i18n.t("enums_dropped_on_import", { count: dropped, database }));
}
