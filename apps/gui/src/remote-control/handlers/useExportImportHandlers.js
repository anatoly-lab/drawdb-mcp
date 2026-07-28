import { useAreas, useDiagram, useEnums, useNotes, useTypes } from "../../hooks";
import { applyImportDiagram, exportSQL, fromDBML, toDBML } from "@drawdb-mcp/diagram-core";
// The i18n SINGLETON, not `useTranslation()`: this hook renders nothing, and
// subscribing it to language changes would re-run every handler registration
// for no benefit. Components (ControlPanel, DBMLEditor) use the hook instead.
import i18n from "../../i18n/i18n";
import { coreDeps } from "../../utils/diagramCore";
import { useServerHandler } from "../ws";

/**
 * Server->client handlers for export/import commands:
 * exportSQL / exportDBML / importDBML.
 *
 * The codecs themselves live in @drawdb-mcp/diagram-core (chunk 3); this hook
 * is only the wiring between them and the React contexts.
 *
 * exportSQL requires a concrete database type - the `generic` database
 * returns an empty `sql` string (documented tool behavior, not an error).
 */
export default function useExportImportHandlers() {
  const diagram = useDiagram();
  // `areas`/`notes` are read, not just written: importDBML builds a full
  // `prev` state for `applyImportDiagram`, and on the clear path the op
  // returns FRESH empty arrays — so `next.areas !== prev.areas` is true and
  // `setAreas([])` fires, which is what actually clears the canvas (the old
  // hand-rolled handler called `setAreas([])` literally). On the merge path
  // the op hands the same arrays back by reference and the guard skips the
  // setters. Dropping the subscription would break the clear path.
  const { areas, setAreas } = useAreas();
  const { notes, setNotes } = useNotes();
  const { enums, setEnums } = useEnums();
  const { types, setTypes } = useTypes();

  useServerHandler("exportSQL", () => {
    const currentDiagram = {
      database: diagram.database,
      tables: diagram.tables,
      relationships: diagram.relationships,
      enums,
      types,
    };
    return {
      sql: exportSQL(currentDiagram),
      database: diagram.database,
    };
  });

  useServerHandler("exportDBML", () => {
    const currentDiagram = {
      database: diagram.database,
      tables: diagram.tables,
      relationships: diagram.relationships,
      enums,
      types,
    };
    return {
      // `i18n.t`: the exporter's translated-cardinality fallback used to come
      // from a direct i18n import; it is an injected seam since the codec
      // moved into the framework-free core.
      dbml: toDBML(currentDiagram, { translate: (key) => i18n.t(key) }),
    };
  });

  useServerHandler("importDBML", (params) => {
    try {
      const parsed = fromDBML(params.dbml);

      // The parse result is just an importable diagram, so the store step is
      // literally `importDiagram` — same clear-vs-merge rules, same
      // generic-database fallback, same enum id back-fill. Reusing the core op
      // (exactly as useDiagramHandlers does) instead of a second hand-rolled
      // copy of those rules is behaviour-preserving: DBML carries no database,
      // areas, notes or types, so on the clear path the op writes GENERIC and
      // empty arrays for all of them, and on the merge path it leaves every
      // key the parse did not produce untouched.
      const prev = {
        database: diagram.database,
        tables: diagram.tables,
        relationships: diagram.relationships,
        areas,
        notes,
        enums,
        types,
      };
      const next = applyImportDiagram(
        prev,
        { type: "importDiagram", diagram: parsed, clearCurrent: params.clearCurrent },
        coreDeps,
      );

      // Reference-compare before setting: in merge mode the untouched
      // collections come back by reference, and an absolute set from the
      // closure would clobber a functional update queued earlier in the batch.
      if (next.database !== prev.database) diagram.setDatabase(next.database);
      if (next.tables !== prev.tables) diagram.setTables(next.tables);
      if (next.relationships !== prev.relationships) diagram.setRelationships(next.relationships);
      if (next.areas !== prev.areas) setAreas(next.areas);
      if (next.notes !== prev.notes) setNotes(next.notes);
      if (next.enums !== prev.enums) setEnums(next.enums);
      if (next.types !== prev.types) setTypes(next.types);

      return {
        imported: {
          tableCount: parsed.tables?.length || 0,
          relationshipCount: parsed.relationships?.length || 0,
          enumCount: parsed.enums?.length || 0,
        },
      };
    } catch (error) {
      throw new Error(`DBML import failed: ${error.message}`, {
        cause: error,
      });
    }
  });
}
