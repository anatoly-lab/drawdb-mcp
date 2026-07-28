import { useTypes } from "../../hooks";
import { useServerHandler } from "../ws";

/**
 * Server->client handlers for custom-type commands:
 * addType / updateType / deleteType. PostgreSQL-only entities. Types use
 * nanoid STRING ids - lookups are `t.id === params.id`, never parseInt.
 */
export default function useTypeHandlers() {
  const { types, addType, updateType, deleteType } = useTypes();

  useServerHandler("addType", (params) => {
    // Two modes, matching the op: `data: null` creates a default type, a
    // non-null `data` is a MATERIALIZED append of that exact entity. The
    // context's `data` branch takes the undo/redo `{index, type}` shape, so
    // the append index is supplied here.
    if (params.data != null) {
      return addType({ index: types.length, type: params.data }, params.addToHistory ?? true);
    }
    return addType(null, params.addToHistory ?? true);
  });

  useServerHandler("updateType", (params) => {
    // No need to validate - updateType uses functional updates so it works
    // even immediately after creation. The nanoid back-fill for incoming type
    // fields now lives in diagram-core's applyUpdateType, which TypesContext
    // delegates to for string ids (i.e. every id the wire can express).
    updateType(params.id, params.updates);
  });

  useServerHandler("deleteType", (params) => {
    const typeToDelete = types.find((t) => t.id === params.id);
    if (!typeToDelete) {
      throw new Error(`Type with id "${params.id}" not found`);
    }
    deleteType(typeToDelete.id, params.addToHistory ?? true);
  });
}
