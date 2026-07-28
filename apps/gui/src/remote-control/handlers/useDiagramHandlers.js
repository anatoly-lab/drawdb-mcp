import { applyImportDiagram } from "@drawdb-mcp/diagram-core";
import { useAreas, useDiagram, useEnums, useNotes, useTypes } from "../../hooks";
import { coreDeps } from "../../utils/diagramCore";
import { useServerHandler } from "../ws";

/**
 * Server->client handlers for diagram-level commands:
 * setDatabase / getDiagram / importDiagram.
 */
export default function useDiagramHandlers() {
  const diagram = useDiagram();
  const { areas, setAreas } = useAreas();
  const { notes, setNotes } = useNotes();
  const { enums, setEnums } = useEnums();
  const { types, setTypes } = useTypes();

  useServerHandler("setDatabase", (params) => {
    diagram.setDatabase(params.database);
  });

  useServerHandler("getDiagram", () => ({
    database: diagram.database,
    tables: diagram.tables,
    relationships: diagram.relationships,
    areas,
    notes,
    enums,
    types,
  }));

  useServerHandler("importDiagram", (params) => {
    // Clear-vs-merge semantics, the generic-database fallback and the
    // enum/type id back-fill all live in diagram-core. In merge mode the
    // untouched collections come back by reference; skip those setters
    // entirely — an absolute set from the closure would clobber a functional
    // update queued earlier in the same batch.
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
      { type: "importDiagram", diagram: params.diagram, clearCurrent: params.clearCurrent },
      coreDeps,
    );

    if (next.database !== prev.database) diagram.setDatabase(next.database);
    if (next.tables !== prev.tables) diagram.setTables(next.tables);
    if (next.relationships !== prev.relationships) diagram.setRelationships(next.relationships);
    if (next.areas !== prev.areas) setAreas(next.areas);
    if (next.notes !== prev.notes) setNotes(next.notes);
    if (next.enums !== prev.enums) setEnums(next.enums);
    if (next.types !== prev.types) setTypes(next.types);
  });
}
