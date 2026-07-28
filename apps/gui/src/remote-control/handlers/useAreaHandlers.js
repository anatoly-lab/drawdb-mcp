import { useAreas } from "../../hooks";
import { useServerHandler } from "../ws";

/**
 * Server->client handlers for area commands: addArea / updateArea / deleteArea.
 *
 * Areas use numeric array-index ids on the GUI side but string ids on the
 * wire, hence the `parseInt(params.id, 10)` lookups.
 */
export default function useAreaHandlers() {
  const { areas, addArea, updateArea, deleteArea } = useAreas();

  useServerHandler("addArea", (params) =>
    // Two modes, matching the op: `data: null` creates a default area, a
    // non-null `data` is a MATERIALIZED APPEND of that exact entity (what the
    // backend's add_area tool pushes once it has committed the area).
    //
    // `requireAppendIndex` is what makes the wire's contract enforceable: area
    // ids ARE the array index, so an id that is not the next one would silently
    // shift every area after it. The check itself lives in the provider,
    // deliberately — only the provider holds `nextIdRef`, the counter the ids
    // are minted from, and that counter is the one oracle that stays correct
    // when two pushes land in the same React batch. (Validating against the
    // rendered `areas` here would false-reject the second of the two.)
    //
    // A rejection throws out of this handler, so the backend's push is rejected:
    // logged there as a warning, non-fatal, and the GUI left untouched and
    // silent about it until the next reconnect adopts the authoritative state.
    addArea(params.data ?? null, params.addToHistory ?? true, { requireAppendIndex: true }),
  );

  useServerHandler("updateArea", (params) => {
    const areaToUpdate = areas.find((a) => a.id === parseInt(params.id, 10));
    if (!areaToUpdate) {
      throw new Error(`Area with id "${params.id}" not found`);
    }
    updateArea(areaToUpdate.id, params.updates);
  });

  useServerHandler("deleteArea", (params) => {
    const areaToDelete = areas.find((a) => a.id === parseInt(params.id, 10));
    if (!areaToDelete) {
      throw new Error(`Area with id "${params.id}" not found`);
    }
    deleteArea(areaToDelete.id, params.addToHistory ?? true);
  });
}
