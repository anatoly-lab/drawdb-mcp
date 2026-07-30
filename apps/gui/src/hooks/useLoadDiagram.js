import { Toast } from "@douyinfe/semi-ui";
import { useTranslation } from "react-i18next";
import { State } from "../data/constants";
import { db } from "../data/db";
import { canEdit } from "../sync/editGuard";
import { submitDocument } from "../sync/ops";
import { coerceDatabase } from "../utils/coerceDatabase";
import { resolveEnumsTypes } from "../utils/enumsTypes";
import { warnDroppedRelationships } from "../utils/importWarnings";
import { normalizeDiagramIds } from "../utils/normalizeIds";
import useAreas from "./useAreas";
import useDiagramIds from "./useDiagramIds";
import useDiagram from "./useDiagram";
import useEnums from "./useEnums";
import useNotes from "./useNotes";
import useSaveState from "./useSaveState";
import useTasks from "./useTasks";
import useTransform from "./useTransform";
import useTypes from "./useTypes";
import useUndoRedo from "./useUndoRedo";

/**
 * The USER-INITIATED document swap: point this tab at a different Dexie diagram
 * row. Shared by every header entry point that performs one — File > Open and
 * File > New (both via `Modal.jsx`, New through `createNewDiagram`) and File >
 * Open Recent (`ControlPanel.jsx`).
 *
 * It used to be copy-pasted into those two components, and each of the three
 * fixes the swap has needed so far — the post-await `canEdit()` re-check, the
 * `loadedFromGistId` reset, the enums/types gate — had to be written twice. The
 * next one would have too.
 *
 * NOT the only way a document gets loaded, and not meant to be: `Workspace.jsx`
 * keeps its own loads (newest row, `window.name`, template, shared gist) because
 * their lifecycle differs — they run under `runUnguarded`, ask no `canEdit()`,
 * toast nothing, and never mark the document dirty, since the editor filling its
 * own document is not a user edit. (Their one save-state write is a failed gist
 * load's `State.FAILED_TO_LOAD`, which reports rather than requests.) What the
 * two paths DO share is extracted, and all of it is about not trusting the row:
 * ../utils/enumsTypes.js, ../utils/coerceDatabase.js, ../utils/normalizeIds.js.
 *
 * A hook rather than a plain function because the body is almost entirely context
 * setters plus `t`/`Toast`. The two pieces of per-document identity that are NOT
 * in a context — the diagram id and the title, both `useState` in
 * `Workspace.jsx`, threaded down as props — are passed in.
 *
 * Deliberately NOT wrapped in `useCallback`: no caller puts the returned function
 * in a dependency array, and every setter it closes over would have to be listed
 * for the memo to be honest.
 *
 * A swap is BLOCKED, not guarded, while the tab is read-only — see
 * ../sync/editGuard.js ("Document SWAPS are BLOCKED UPSTREAM"). Callers are
 * expected to refuse before they get here (menu entries carry
 * `disabled: layout.readOnly`, the hotkeys and the modal's OK button check too);
 * the check below is the one that has to happen after Dexie has answered.
 *
 * ## The return value: DID THE DOCUMENT OPEN?
 *
 * `true` only when the swap ran to completion. `false` for every BAIL, and the
 * three of them are not distinguished on purpose — each has already told the user
 * what happened (`didnt_find_diagram` twice, `read_only_no_swap` once), so a
 * caller needs the fact and not the reason. A THROW is a fourth outcome and stays
 * a rejection: it means the swap half-applied, which is not the same news as "it
 * didn't happen".
 *
 * Why a caller wants it: a bail leaves the tab pointed at the PREVIOUS document,
 * fully intact, while the caller has often already committed to the new one —
 * `useCreateDiagram` mints its Dexie row before calling this, and a bailed swap
 * leaves that row orphaned with the editor still showing the old diagram; a
 * /templates intent needs to know whether to report failure. Both used to assume
 * success. Additive, so the two callers that legitimately do not care (the OPEN
 * modal and File > Open Recent, which have nothing to do after either outcome)
 * are unaffected.
 *
 * @param {object} params
 * @param {(id: number) => void} params.setDiagramId Workspace's diagram id state.
 * @param {(title: string) => void} params.setTitle   Workspace's title state.
 * @returns {(id: number) => Promise<boolean>} the swap; resolves `true` once it
 *   has been applied, `false` if it was skipped (read-only) or refused (no such
 *   row) — both already toasted. A failure INSIDE the swap rejects.
 */
export default function useLoadDiagram({ setDiagramId, setTitle }) {
  const { t } = useTranslation();
  const { setGistId, setLoadedFromGistId } = useDiagramIds();
  const { setTables, setRelationships, setDatabase } = useDiagram();
  const { setNotes } = useNotes();
  const { setAreas } = useAreas();
  const { setTypes } = useTypes();
  const { setEnums } = useEnums();
  const { setTasks } = useTasks();
  const { setTransform } = useTransform();
  const { setUndoStack, setRedoStack } = useUndoRedo();
  const { setSaveState } = useSaveState();

  return async (id) => {
    let diagram;
    // Scoped to the READ, and to nothing else. A `.catch` chained after the
    // whole swap (which is how this started life) reports a broken record or a
    // throwing setter as `didnt_find_diagram` — a lie about a row that was found
    // just fine, and a half-applied swap silently swallowed. Failures in the
    // body below belong to the caller: `createNewDiagram` already toasts
    // `oops_smth_went_wrong` for them.
    try {
      diagram = await db.diagrams.get(id);
    } catch (error) {
      console.log(error);
      Toast.error(t("didnt_find_diagram"));
      return false;
    }

    if (!diagram) {
      window.name = "";
      Toast.error(t("didnt_find_diagram"));
      return false;
    }

    // THE GATE IS RE-CHECKED HERE, AFTER THE AWAIT.
    //
    // The entry point already refused to start this swap while the tab is
    // read-only, but Dexie sits between that check and the setters below, and
    // the socket can drop inside that window. A swap that proceeds then
    // HALF-APPLIES: the guarded setters (`setTables` and friends) become silent
    // no-ops while `setDiagramId`, `setTitle`, `setTransform` and `window.name`
    // — plain state no gate touches — still land. The editor ends up holding
    // this diagram's identity with the previous diagram's content, and the next
    // autosave writes that content into this row. See ../sync/editGuard.js
    // ("Document SWAPS are BLOCKED UPSTREAM"): the module-level predicate is
    // what has to be asked, because `layout.readOnly` is React state this
    // closure may be holding a stale copy of.
    if (!canEdit()) {
      Toast.error(t("read_only_no_swap"));
      return false;
    }

    // Both sanitised against the ROW, not against this tab: a row saved by an
    // older build can name a dialect that no longer exists and can carry numeric
    // entity ids, and either one poisons the session the moment the swap's DOC op
    // reaches the backend (an unknown dialect fails its `z.enum`; a numeric id is
    // re-minted there, so the editor and the backend stop agreeing on what the
    // tables are called). See ../utils/coerceDatabase.js and
    // ../utils/normalizeIds.js; Workspace's own loads apply the same two rules.
    const dbType = coerceDatabase(diagram.database);
    const { tables, relationships, droppedRelationships } = normalizeDiagramIds({
      tables: diagram.tables,
      relationships: diagram.references,
    });
    // An unresolvable foreign key is dropped rather than repaired, and that is
    // invisible on the canvas — so it is said out loud. See
    // ../utils/importWarnings.js.
    warnDroppedRelationships(droppedRelationships);
    setDatabase(dbType);
    setDiagramId(diagram.id);
    setTitle(diagram.name);
    setTables(tables);
    setRelationships(relationships);
    setAreas(diagram.areas);
    setNotes(diagram.notes);
    setTasks(diagram.todos ?? []);
    setGistId(diagram.gistId ?? "");
    // Per-document state that autosave writes back on every tick, so it has to
    // be swapped with the document rather than left pointing at the outgoing
    // one — a stale value makes `?shareId=` resolve to the wrong row (see
    // Workspace's `db.diagrams.get({ loadedFromGistId })`).
    setLoadedFromGistId(diagram.loadedFromGistId ?? "");
    setTransform({
      pan: diagram.pan,
      zoom: diagram.zoom,
    });
    setUndoStack([]);
    setRedoStack([]);
    // Resolved ONCE, against the INCOMING database: these arrays feed both the
    // setters and the DOC op, and a target database without enum/type support
    // gets empty ones rather than the outgoing diagram's. See
    // ../utils/enumsTypes.js.
    const { enums: nextEnums, types: nextTypes } = resolveEnumsTypes(dbType, diagram);
    setTypes(nextTypes);
    setEnums(nextEnums);
    submitDocument({
      database: dbType,
      tables,
      relationships,
      areas: diagram.areas,
      notes: diagram.notes,
      enums: nextEnums,
      types: nextTypes,
    });
    window.name = `d ${diagram.id}`;
    // MARK DIRTY, for every caller.
    //
    // The two former copies disagreed here: Modal's ended with this line,
    // ControlPanel's did not and its only caller (File > Open Recent) ran its
    // own `save()` — the same `setSaveState(State.SAVING)` — right after
    // awaiting the swap. So both callers already wanted it; one of them just
    // spelled it outside. Unified here, because it belongs to the swap: the
    // swapped-in document has to reach IndexedDB under the id `window.name` now
    // points at, or the next boot loads the row that was never written. Autosave
    // is not suspended by the sync gate (Workspace's autosave effect keys on
    // `version`, not `layout.readOnly`), so this holds even in the read-only
    // window.
    //
    // On the success path only, unlike Open Recent's trailing `save()`: a swap
    // that bailed (read-only, or no such row) has changed nothing, and marking
    // the UNTOUCHED current document dirty just to have the failed swap write it
    // back was never the intent.
    setSaveState(State.SAVING);
    return true;
  };
}
