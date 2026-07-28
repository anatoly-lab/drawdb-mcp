import { useEnums } from "../../hooks";
import { useServerHandler } from "../ws";

/**
 * Server->client handlers for enum commands: addEnum / updateEnum / deleteEnum.
 * PostgreSQL-only entities. Enums use nanoid STRING ids - lookups are
 * `e.id === params.id`, never parseInt.
 */
export default function useEnumHandlers() {
  const { enums, addEnum, updateEnum, deleteEnum } = useEnums();

  useServerHandler("addEnum", (params) => {
    // Two modes, matching the op: `data: null` creates a default enum, a
    // non-null `data` is a MATERIALIZED append of that exact entity. The
    // context's `data` branch takes the undo/redo `{index, enum}` shape, so
    // the append index is supplied here.
    if (params.data != null) {
      return addEnum({ index: enums.length, enum: params.data }, params.addToHistory ?? true);
    }
    return addEnum(null, params.addToHistory ?? true);
  });

  useServerHandler("updateEnum", (params) => {
    // No need to validate - updateEnum uses functional updates so it works
    // even immediately after creation.
    updateEnum(params.id, params.updates);
  });

  useServerHandler("deleteEnum", (params) => {
    const enumToDelete = enums.find((e) => e.id === params.id);
    if (!enumToDelete) {
      throw new Error(`Enum with id "${params.id}" not found`);
    }
    deleteEnum(enumToDelete.id, params.addToHistory ?? true);
  });
}
