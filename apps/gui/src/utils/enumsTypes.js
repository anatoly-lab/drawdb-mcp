import { ensureEnumIds, ensureTypeIds } from "@drawdb-mcp/diagram-core";
import { databases } from "../data/databases";

/**
 * The enums/types a document ends up with once a target database has had its say.
 *
 * ONE rule, applied everywhere a whole document is loaded, swapped, imported or
 * restored — the editor's own loads in ../components/Workspace.jsx (newest row,
 * `window.name`, template, shared gist), the header's document swap in
 * ../hooks/useLoadDiagram.js, the two overwriting imports in
 * ../components/EditorHeader/Modal/Modal.jsx (file import and SQL import's
 * overwrite branch — its MERGE branch keeps its own fall-through on purpose), and
 * the version restore in ../components/EditorHeader/SideSheet/Versions.jsx:
 *
 *   supported by the target database → the source's, with ids back-filled
 *   not supported                    → EMPTY
 *
 * The empty half is the part that keeps being got wrong. Every one of those call
 * sites used to fall through to the CURRENT context values when the incoming
 * database has no enum/type support, which meant the outgoing document's enums
 * and types survived into the new one — in the React contexts and, worse, in the
 * DOC op submitted to the backend, so the diagram of record (and every MCP read
 * of it) reported entities the loaded document never had.
 *
 * `ensureEnumIds`/`ensureTypeIds` MINT ids for legacy numeric ones, so they must
 * run exactly once per load: the returned arrays are what BOTH the context
 * setters and the DOC op have to use. Calling this twice for one load would hand
 * the backend different ids than the editor is holding. They are nullish-safe, so
 * a source missing the key entirely is just an empty result — no caller needs to
 * pre-check.
 *
 * @param {string} dbType Target database (a `DB` value / `databases` key) — the
 *   INCOMING document's, which on a swap is not yet the one in context.
 * @param {{ enums?: unknown[], types?: unknown[] }} source Document being loaded.
 * @returns {{ enums: object[], types: object[] }}
 */
export function resolveEnumsTypes(dbType, source) {
  return {
    enums: databases[dbType].hasEnums ? ensureEnumIds(source.enums) : [],
    types: databases[dbType].hasTypes ? ensureTypeIds(source.types) : [],
  };
}
