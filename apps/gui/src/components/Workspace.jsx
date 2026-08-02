import { useState, useEffect, useCallback } from "react";
import ControlPanel from "./EditorHeader/ControlPanel";
import Canvas from "./EditorCanvas/Canvas";
import { CanvasContextProvider } from "../context/CanvasContextProvider";
import { IdContext } from "../context/IdContext";
import SidePanel from "./EditorSidePanel/SidePanel";
import { DEFAULT_DIAGRAM_NAME, State } from "../data/constants";
import { db } from "../data/db";
import { reIndex } from "../data/newDiagram";
import {
  useLayout,
  useSettings,
  useTransform,
  useDiagram,
  useUndoRedo,
  useAreas,
  useNotes,
  useTypes,
  useTasks,
  useSaveState,
  useEnums,
} from "../hooks";
import RemoteControl from "../remote-control/RemoteControl";
import { isRemoteControlEnabled } from "../remote-control/enabled";
import { markDocumentReady } from "../sync/documentReady";
import { runUnguarded } from "../sync/editGuard";
import { submitDocument } from "../sync/ops";
import { submitOp } from "../sync/opQueue";
import { onRemoteApplied } from "../sync/remoteOrigin";
import { SYNC_SYNCED, isEditable } from "../sync/syncStatus";
import { hasPendingTemplateIntent } from "../sync/templateIntent";
import useSyncStatus from "../sync/useSyncStatus";
import { coerceDatabase } from "../utils/coerceDatabase";
import { resolveEnumsTypes } from "../utils/enumsTypes";
import { warnDroppedRelationships } from "../utils/importWarnings";
import { normalizeDiagramIds } from "../utils/normalizeIds";
import FloatingControls from "./FloatingControls";
import SyncBanner from "./SyncBanner";
import TemplateIntent from "./TemplateIntent";
import { Button, Modal, Tag, Toast } from "@douyinfe/semi-ui";
import { IconAlertTriangle } from "@douyinfe/semi-icons";
import { useTranslation } from "react-i18next";
import { databases } from "../data/databases";
import { isRtl } from "../i18n/utils/rtl";
import { useSearchParams } from "react-router-dom";
import { get, SHARE_FILENAME } from "../api/gists";

const SIDEPANEL_MIN_WIDTH = 384;

/**
 * Wrap a `load()` promise callback so the setters inside it bypass the
 * read-only gate (../sync/editGuard.js).
 *
 * The editor's own document load is not a user edit — it is what FILLS the
 * document the handshake then offers — and at boot it necessarily runs in the
 * pre-handshake window, which is exactly when the gate is shut. Blocking it
 * would leave the contexts empty and hand the backend an empty diagram to
 * adopt.
 *
 * Deliberately NOT `runAsRemote`, which would additionally suppress the
 * `submitDocument` op. At boot that makes no difference (no transport is
 * installed yet, so the op is dropped either way and the offer is the
 * handshake's own `readDocument()`); it matters for a load that runs AFTER the
 * handshake — `returnToCurrentDiagram` — where the DOC op is the only thing
 * that tells the backend the document was replaced.
 *
 * Scoped to the callback bodies (all synchronous) rather than to `load()` as a
 * whole, so the bypass window is those bodies and not the awaits around them.
 */
const applyLoaded = (fn) => (value) => runUnguarded(() => fn(value));

export default function WorkSpace() {
  const [id, setId] = useState(0);
  const [gistId, setGistId] = useState("");
  const [version, setVersion] = useState("");
  const [loadedFromGistId, setLoadedFromGistId] = useState("");
  const [title, setTitle] = useState(DEFAULT_DIAGRAM_NAME);
  const [resize, setResize] = useState(false);
  const [width, setWidth] = useState(SIDEPANEL_MIN_WIDTH);
  const [lastSaved, setLastSaved] = useState("");
  const [showSelectDbModal, setShowSelectDbModal] = useState(false);
  const [showRestoreModal, setShowRestoreModal] = useState(false);
  const [selectedDb, setSelectedDb] = useState("");
  // Set once the initial `load()` has settled; see the effect that consumes it.
  const [documentLoaded, setDocumentLoaded] = useState(false);
  /**
   * The boot load found no document AND suppressed the database picker because a
   * /templates intent was pending (see `load`). If that intent then fails, the
   * picker has to come back — otherwise a first-ever-boot tab is left with no
   * diagram, no template and no way to pick a dialect.
   *
   * Cleared, like `showSelectDbModal` itself, the moment the backend answers the
   * dialect question instead (the `onRemoteApplied` listener below): a re-ask over
   * an adopted document is the same bug as leaving the modal up over one.
   */
  const [pickerDeferred, setPickerDeferred] = useState(false);
  const { layout, setLayout } = useLayout();
  const { settings } = useSettings();
  const { types, setTypes } = useTypes();
  const { areas, setAreas } = useAreas();
  const { tasks, setTasks } = useTasks();
  const { notes, setNotes } = useNotes();
  const { saveState, setSaveState } = useSaveState();
  const { transform, setTransform } = useTransform();
  const { enums, setEnums } = useEnums();
  const { tables, relationships, setTables, setRelationships, database, setDatabase } =
    useDiagram();
  const { undoStack, redoStack, setUndoStack, setRedoStack } = useUndoRedo();
  const { t, i18n } = useTranslation();
  let [searchParams, setSearchParams] = useSearchParams();

  // Enable remote control if VITE_REMOTE_CONTROL_ENABLED is set
  const remoteControlEnabled = isRemoteControlEnabled();
  /**
   * The ControlPanel indicator now tracks SYNCED, not merely "socket open".
   *
   * Those differ for the length of the `openDiagram` handshake, and during it
   * the editor is read-only — an indicator that said "AI Connected" there
   * would be advertising an editable tab that is not one. It also makes the
   * e2e suite's existing wait (`getByText("AI Connected")`) a wait for a tab
   * that can actually take edits, which is what those specs assume.
   */
  const syncStatus = useSyncStatus();
  const aiAssistantConnected = syncStatus === SYNC_SYNCED;
  const syncReadOnly = !isEditable(syncStatus);
  const handleResize = (e) => {
    if (!resize) return;
    const w = isRtl(i18n.language) ? window.innerWidth - e.clientX : e.clientX;
    if (w > SIDEPANEL_MIN_WIDTH) setWidth(w);
  };

  /**
   * THE `db.diagrams` ROW THIS TAB'S DOCUMENT IS — one shape, three writers.
   *
   * It used to be written out twice inside `save` (once for `add`, once for
   * `update`) with nothing keeping the two in step; `saveAs` below would have
   * made three. A field added to one copy and forgotten in the other is a field
   * that survives a fresh save and vanishes on the next one, which is exactly
   * the class of bug this removes.
   *
   * `lastModified` is stamped HERE, on purpose: every write moves the row to the
   * top of `orderBy("lastModified")`, and that ordering is what a fresh boot
   * opens (`loadLatestDiagram`).
   *
   * `name`/`gistId`/`loadedFromGistId` are the row's IDENTITY rather than its
   * content, so `saveAs` overrides all three — see the note there.
   */
  const buildDiagramRecord = useCallback(
    () => ({
      database: database,
      name: title,
      gistId: gistId ?? "",
      lastModified: new Date(),
      tables: tables,
      references: relationships,
      notes: notes,
      areas: areas,
      todos: tasks,
      pan: transform.pan,
      zoom: transform.zoom,
      loadedFromGistId: loadedFromGistId,
      ...(databases[database].hasEnums && { enums: enums }),
      ...(databases[database].hasTypes && { types: types }),
    }),
    [
      database,
      title,
      gistId,
      tables,
      relationships,
      notes,
      areas,
      tasks,
      transform,
      loadedFromGistId,
      enums,
      types,
    ],
  );

  const save = useCallback(async () => {
    const name = window.name.split(" ");
    const op = name[0];
    const saveAsDiagram = window.name === "" || op === "d" || op === "lt";

    if (saveAsDiagram) {
      if (searchParams.has("shareId")) {
        searchParams.delete("shareId");
        setSearchParams(searchParams, { replace: true });
      }
      if ((id === 0 && window.name === "") || op === "lt") {
        await db.diagrams.add(buildDiagramRecord()).then((id) => {
          setId(id);
          window.name = `d ${id}`;
          setSaveState(State.SAVED);
          setLastSaved(new Date().toLocaleString());
        });
      } else {
        await db.diagrams.update(id, buildDiagramRecord()).then(() => {
          setSaveState(State.SAVED);
          setLastSaved(new Date().toLocaleString());
        });
      }
    } else {
      await db.templates
        .update(id, {
          database: database,
          title: title,
          tables: tables,
          relationships: relationships,
          notes: notes,
          subjectAreas: areas,
          todos: tasks,
          pan: transform.pan,
          zoom: transform.zoom,
          ...(databases[database].hasEnums && { enums: enums }),
          ...(databases[database].hasTypes && { types: types }),
        })
        .then(() => {
          setSaveState(State.SAVED);
          setLastSaved(new Date().toLocaleString());
        })
        .catch(() => {
          setSaveState(State.ERROR);
        });
    }
  }, [
    buildDiagramRecord,
    searchParams,
    setSearchParams,
    tables,
    relationships,
    notes,
    areas,
    types,
    title,
    id,
    tasks,
    transform,
    setSaveState,
    database,
    enums,
  ]);

  /**
   * SAVE AS: fork the open diagram into a NEW `db.diagrams` row under
   * `newTitle`, and hand this tab over to it.
   *
   * It used to be `setTitle(saveAsTitle)` and nothing else, which is a RENAME
   * with extra steps: autosave then either took the `update` branch and renamed
   * the row the user was trying to copy FROM, or (on an empty canvas, where the
   * autosave effect bails early) wrote nothing at all.
   *
   * The ownership handoff is the standard Save-as semantics and it is the same
   * one `save`'s `add` branch performs: from here on this tab edits the COPY, so
   * every subsequent autosave lands on the new row and the original is left
   * exactly as it was, under its original name.
   *
   * ## The copy inherits NO GIST IDENTITY
   *
   * `gistId` is the gist this diagram PUBLISHES to — `Share.jsx` PATCHes it in
   * place every time the share dialog opens — so a copy that inherited it would
   * silently overwrite the original's published gist with the copy's contents.
   * `loadedFromGistId` is worse than useless duplicated: it is a Dexie INDEX and
   * `?shareId=` resolution reads it with `db.diagrams.get({ loadedFromGistId })`,
   * a single-row lookup, so two rows carrying the same value make that boot pick
   * one of them arbitrarily.
   *
   * Both are therefore blanked, which is precisely what `newDiagramRecord`
   * (../data/newDiagram.js) does for the other way of minting a local row. The
   * in-memory `gistId`/`loadedFromGistId` are reset with them — leaving them set
   * would have the very next autosave write the original's gist identity back
   * into the copy's row through `buildDiagramRecord`.
   *
   * `?shareId=` is dropped from the URL for the same reason and at the same
   * moment `save` drops it: the tab is no longer showing the shared document but
   * a local fork of it, and a reload with the param still there would resolve it
   * back to the ORIGINAL row.
   *
   * PURELY LOCAL. No op is submitted and no context is touched: the backend holds
   * one authoritative diagram with no notion of which Dexie row is open, so
   * forking a row is invisible to it — as it is to the GUI's own document, which
   * does not change at all.
   *
   * ON FAILURE NOTHING IS HANDED OVER. The tab stays attached to the original
   * row, and the failure is reported the way this file already reports a failed
   * Dexie write (`State.ERROR` → "failed to save" in the header) PLUS the toast
   * its sibling document-identity actions use (MODAL.NEW / MODAL.OPEN in
   * ./EditorHeader/Modal/Modal.jsx). The header tag alone is not enough: the
   * modal has already closed and the very next edit clobbers the tag by going
   * SAVING → SAVED. Toasted here rather than there because `saveAs` never
   * rejects — see the note at its call site.
   */
  const saveAs = useCallback(
    async (newTitle) => {
      let newId;
      try {
        newId = await db.diagrams.add({
          ...buildDiagramRecord(),
          name: newTitle,
          gistId: "",
          loadedFromGistId: "",
        });
      } catch (error) {
        console.log(error);
        Toast.error(t("oops_smth_went_wrong"));
        setSaveState(State.ERROR);
        return;
      }

      if (searchParams.has("shareId")) {
        searchParams.delete("shareId");
        setSearchParams(searchParams, { replace: true });
      }
      setId(newId);
      window.name = `d ${newId}`;
      setTitle(newTitle);
      setGistId("");
      setLoadedFromGistId("");
      setSaveState(State.SAVED);
      setLastSaved(new Date().toLocaleString());
    },
    [buildDiagramRecord, searchParams, setSearchParams, setSaveState, t],
  );

  /**
   * The editor's OWN document loads: newest row, a row by `window.name`, a
   * template, or a shared gist. Distinct from the header's document SWAP
   * (../hooks/useLoadDiagram.js): these run under `runUnguarded` (see
   * `applyLoaded`), ask no `canEdit()`, toast nothing, and never mark the
   * document DIRTY — nothing here requests a save, because the editor filling
   * its own document is not a user edit. (`loadFromGist`'s catch does write the
   * save state, `State.FAILED_TO_LOAD`, but that REPORTS a load which did not
   * happen; it asks for no write.)
   *
   * NOT boot-only, despite the name of the effect that first calls this. `load`
   * re-runs whenever its identity changes — `searchParams` (autosave strips
   * `?shareId=`), `selectedDb` (the database picker) — and
   * `returnToCurrentDiagram` calls it directly, long after the handshake. So all
   * four copies can submit a DOC op over a LIVE transport, which is why every
   * one of them resolves enums/types through the shared rule in
   * ../utils/enumsTypes.js rather than falling through to the values this tab
   * happens to be holding.
   *
   * THREE THINGS ARE SANITISED IN ALL FOUR, and every one of them is a property
   * of the SOURCE rather than of the path, which is why none of them can be
   * skipped for "the trustworthy one" (there isn't one — a Dexie row can be as
   * old as a gist can be arbitrary):
   *
   *   - enums/types, against the target dialect (../utils/enumsTypes.js);
   *   - `database`, coerced to one of the seven ids (../utils/coerceDatabase.js) —
   *     an unknown value fails the handshake offer's `z.enum` and throws on the
   *     `databases[...]` lookups;
   *   - TABLE/FIELD/RELATIONSHIP IDS, back-filled to strings with the endpoints
   *     re-pointed (../utils/normalizeIds.js) — a numeric id is one the backend
   *     re-mints on commit, which silently desynchronises the two sides.
   */
  const load = useCallback(async () => {
    /**
     * "This load found nothing to show; ask the user which database to start
     * with" — the inescapable picker (`closable={false}`, no cancel).
     *
     * SUPPRESSED WHILE A /templates INTENT IS PENDING, which is not a nicety.
     * On a fresh browser (`db.diagrams` empty) the fork/edit intent and this
     * modal race: the picker comes up over the template the intent is about to
     * swap in, cannot be dismissed, and confirming it runs `setDatabase` plus a
     * `setDatabase` op — silently overwriting the dialect the template brought
     * with it, with no way back. The incoming template supplies the database, so
     * the question is not ours to ask; `hasPendingTemplateIntent` is a
     * NON-CONSUMING peek precisely so asking it here cannot disturb the
     * consumer (../sync/templateIntent.js).
     *
     * If that intent later fails, `pickerDeferred` is what puts the question
     * back — see `<TemplateIntent onDropped>` below. Without it, a first-ever
     * boot whose template never arrives has no diagram, no template and no way
     * to choose a dialect.
     *
     * SUPPRESSION IS ONE OF THREE WAYS THIS QUESTION RESOLVES; the other two are
     * the user confirming it and the backend answering it for them. All three are
     * documented together on the `onRemoteApplied` listener below.
     */
    const askForDatabase = () => {
      if (selectedDb !== "") return;
      if (hasPendingTemplateIntent()) {
        setPickerDeferred(true);
        return;
      }
      setShowSelectDbModal(true);
    };

    const loadLatestDiagram = async () => {
      await db.diagrams
        .orderBy("lastModified")
        .last()
        .then(
          applyLoaded((d) => {
            if (d) {
              const dbType = coerceDatabase(d.database);
              // A row written by a pre-nanoid build carries numeric entity ids,
              // and this is the path that opens it on plain boot. Back-filled for
              // the same reason `loadTemplate` below does it — see the long note
              // there.
              const {
                tables: nextTables,
                relationships: nextRelationships,
                droppedRelationships,
              } = normalizeDiagramIds({
                tables: d.tables,
                relationships: d.references,
              });
              // A row whose foreign keys no longer resolve loses them, silently
              // otherwise — see ../utils/importWarnings.js.
              warnDroppedRelationships(droppedRelationships);
              setDatabase(dbType);
              setId(d.id);
              setGistId(d.gistId);
              setLoadedFromGistId(d.loadedFromGistId);
              setTitle(d.name);
              setTables(nextTables);
              setRelationships(nextRelationships);
              setNotes(d.notes);
              setAreas(d.areas);
              setTasks(d.todos ?? []);
              setTransform({ pan: d.pan, zoom: d.zoom });
              const { enums: nextEnums, types: nextTypes } = resolveEnumsTypes(dbType, d);
              setTypes(nextTypes);
              setEnums(nextEnums);
              submitDocument({
                database: dbType,
                tables: nextTables,
                relationships: nextRelationships,
                areas: d.areas,
                notes: d.notes,
                enums: nextEnums,
                types: nextTypes,
              });
              window.name = `d ${d.id}`;
            } else {
              window.name = "";
              askForDatabase();
            }
          }),
        )
        .catch((error) => {
          console.log(error);
        });
    };

    const loadDiagram = async (id) => {
      await db.diagrams
        .get(id)
        .then(
          applyLoaded((diagram) => {
            if (diagram) {
              const dbType = coerceDatabase(diagram.database);
              // Legacy numeric ids, same as the newest-row path above.
              const {
                tables: nextTables,
                relationships: nextRelationships,
                droppedRelationships,
              } = normalizeDiagramIds({
                tables: diagram.tables,
                relationships: diagram.references,
              });
              warnDroppedRelationships(droppedRelationships);
              setDatabase(dbType);
              setId(diagram.id);
              setGistId(diagram.gistId);
              setLoadedFromGistId(diagram.loadedFromGistId);
              setTitle(diagram.name);
              setTables(nextTables);
              setRelationships(nextRelationships);
              setAreas(diagram.areas);
              setNotes(diagram.notes);
              setTasks(diagram.todos ?? []);
              setTransform({
                pan: diagram.pan,
                zoom: diagram.zoom,
              });
              setUndoStack([]);
              setRedoStack([]);
              const { enums: nextEnums, types: nextTypes } = resolveEnumsTypes(dbType, diagram);
              setTypes(nextTypes);
              setEnums(nextEnums);
              submitDocument({
                database: dbType,
                tables: nextTables,
                relationships: nextRelationships,
                areas: diagram.areas,
                notes: diagram.notes,
                enums: nextEnums,
                types: nextTypes,
              });
              window.name = `d ${diagram.id}`;
            } else {
              window.name = "";
            }
          }),
        )
        .catch((error) => {
          console.log(error);
        });
    };

    const loadTemplate = async (id) => {
      await db.templates
        .get(id)
        .then(
          applyLoaded((diagram) => {
            if (diagram) {
              const dbType = coerceDatabase(diagram.database);
              // ID NORMALISATION, BACK-FILL MODE. This is the ONE load path that
              // opens a `db.templates` row as the document, and the seeded
              // templates still carry the pre-nanoid id model (numbers on
              // tables, on fields RESTARTING AT 0 PER TABLE, and on
              // relationships). Submitted raw, those numbers poison the session:
              // the backend mints strings for them on commit, so every id the
              // editor is holding is one the backend does not have, and the
              // user's first edit is rejected into a repair pull that discards
              // the template.
              //
              // BACK-FILL, not re-issue — the mode matters here more than
              // anywhere else. `window.name = "t <id>"` means this row is being
              // EDITED IN PLACE, and a template saved by this fork already
              // carries nanoids that autosave will write straight back to it.
              // Re-issuing would rewrite the ids of a perfectly good template on
              // every open. Only the legacy numbers change. (The FORK path is the
              // opposite case and takes the opposite mode; see
              // ../data/newDiagram.js.)
              const {
                tables: nextTables,
                relationships: nextRelationships,
                droppedRelationships,
              } = normalizeDiagramIds(diagram);
              warnDroppedRelationships(droppedRelationships);
              // AREAS AND NOTES ARE RE-INDEXED, for the same reason the ids above
              // are back-filled: their `id` IS their array index, and a
              // `db.templates` row can be USER-SAVED (custom templates carry
              // whatever the session that saved them held). Ids `[0, 2, 5]` are read
              // as three entities at 0..2 whose `id` fields lie, so
              // `deleteArea`/`updateArea` — which do `areas[id]` — address the wrong
              // one. The FORK path already does this (../data/newDiagram.js); this
              // is the same row opened for EDITING.
              const nextAreas = reIndex(diagram.subjectAreas);
              const nextNotes = reIndex(diagram.notes);
              setDatabase(dbType);
              setId(diagram.id);
              setTitle(diagram.title);
              setTables(nextTables);
              setRelationships(nextRelationships);
              setAreas(nextAreas);
              setTasks(diagram.todos ?? []);
              setNotes(nextNotes);
              setTransform({
                zoom: 1,
                pan: { x: 0, y: 0 },
              });
              setUndoStack([]);
              setRedoStack([]);
              const { enums: nextEnums, types: nextTypes } = resolveEnumsTypes(dbType, diagram);
              setTypes(nextTypes);
              setEnums(nextEnums);
              submitDocument({
                database: dbType,
                tables: nextTables,
                relationships: nextRelationships,
                areas: nextAreas,
                notes: nextNotes,
                enums: nextEnums,
                types: nextTypes,
              });
            } else {
              askForDatabase();
            }
          }),
        )
        .catch((error) => {
          console.log(error);
          askForDatabase();
        });
    };

    const loadFromGist = async (shareId) => {
      // State updates live inside the promise's .then() callback (rather than
      // after a bare `await`) so they read as deferred external-sync callbacks:
      // this is the load-from-async-source pattern effects are meant for.
      await get(shareId)
        .then(
          applyLoaded(({ data }) => {
            const parsedDiagram = JSON.parse(data.files[SHARE_FILENAME].content);
            // The LEAST trustworthy `database` in the app: a gist is a JSON blob
            // from an arbitrary account, written by whatever drawdb build shared
            // it, and this was the only load path that passed it straight through
            // — `databases[database]` lookups in `resolveEnumsTypes` and autosave
            // would throw on an unknown key, and the handshake offer would fail
            // the backend's `z.enum` outright. See ../utils/coerceDatabase.js.
            const dbType = coerceDatabase(parsedDiagram.database);
            // ...and the least trustworthy ids, for the same reason. Nothing
            // validates a gist's contents at all (unlike the file import, which
            // at least checks that endpoints resolve), so it is back-filled like
            // every other stored document.
            const {
              tables: nextTables,
              relationships: nextRelationships,
              droppedRelationships,
            } = normalizeDiagramIds(parsedDiagram);
            warnDroppedRelationships(droppedRelationships);
            // AREAS AND NOTES ARE RE-INDEXED for the same "nothing validates a
            // gist" reason, and they need it MORE than the tables do: their `id`
            // IS their array index, so a blob carrying ids `[0, 2, 5]` makes
            // `deleteArea`/`updateArea` (which do `areas[id]`) address the wrong
            // entity — or nothing at all. See ../data/newDiagram.js.
            const nextAreas = reIndex(parsedDiagram.subjectAreas);
            const nextNotes = reIndex(parsedDiagram.notes);
            setUndoStack([]);
            setRedoStack([]);
            setGistId(shareId);
            setLoadedFromGistId(shareId);
            setDatabase(dbType);
            setTitle(parsedDiagram.title);
            setTables(nextTables);
            setRelationships(nextRelationships);
            setNotes(nextNotes);
            setAreas(nextAreas);
            setTransform(parsedDiagram.transform);
            const { enums: nextEnums, types: nextTypes } = resolveEnumsTypes(dbType, parsedDiagram);
            setTypes(nextTypes);
            setEnums(nextEnums);
            submitDocument({
              database: dbType,
              tables: nextTables,
              relationships: nextRelationships,
              areas: nextAreas,
              notes: nextNotes,
              enums: nextEnums,
              types: nextTypes,
            });
          }),
        )
        .catch((e) => {
          console.log(e);
          setSaveState(State.FAILED_TO_LOAD);
        });
    };

    const shareId = searchParams.get("shareId");
    if (shareId) {
      await db.diagrams.get({ loadedFromGistId: shareId }).then((existingDiagram) => {
        if (existingDiagram) {
          window.name = "d " + existingDiagram.id;
          setId(existingDiagram.id);
        } else {
          window.name = "";
          setId(0);
        }
      });
      await loadFromGist(shareId);
      return;
    }

    if (window.name === "") {
      await loadLatestDiagram();
    } else {
      const name = window.name.split(" ");
      const op = name[0];
      const id = parseInt(name[1]);
      switch (op) {
        case "d": {
          await loadDiagram(id);
          break;
        }
        case "t":
        case "lt": {
          await loadTemplate(id);
          break;
        }
        default:
          break;
      }
    }
  }, [
    setTransform,
    setRedoStack,
    setUndoStack,
    setRelationships,
    setTables,
    setAreas,
    setNotes,
    setTypes,
    setTasks,
    setDatabase,
    setEnums,
    selectedDb,
    setSaveState,
    searchParams,
  ]);

  const returnToCurrentDiagram = async () => {
    await load();
    setLayout((prev) => ({ ...prev, readOnly: false }));
    setVersion(null);
  };

  useEffect(() => {
    if (
      tables?.length === 0 &&
      areas?.length === 0 &&
      notes?.length === 0 &&
      types?.length === 0 &&
      tasks?.length === 0
    )
      return;

    if (settings.autosave) {
      setSaveState(State.SAVING);
    }
  }, [
    undoStack,
    redoStack,
    settings.autosave,
    tables?.length,
    areas?.length,
    notes?.length,
    types?.length,
    relationships?.length,
    tasks?.length,
    transform.zoom,
    title,
    gistId,
    setSaveState,
  ]);

  /**
   * WITHDRAW THE DATABASE QUESTION AS SOON AS THE AUTHORITATIVE STATE ANSWERS IT.
   *
   * The picker is inescapable by construction (`closable={false}`,
   * `hasCancel={false}`) and it means exactly one thing: THIS BOOT FOUND NOTHING
   * TO SHOW, so which dialect should the empty diagram start in? A remote apply —
   * an ADOPTION, or an MCP push — makes that question obsolete, because the
   * document (dialect included: `writeDocument` sets `database` from the adopted
   * state) is now the backend's rather than a local default awaiting a choice.
   *
   * LEAVING IT UP IS A DATA-INTEGRITY BUG, not a cosmetic one, and the reachable
   * case is a FIRST-EVER BOOT against a backend that already holds a diagram: the
   * picker does not block the remote-control handshake, so `openDiagram` answers
   * `pull` and `adoptDocument` (../sync/SyncBridge.jsx) replaces the editor's
   * document underneath the modal. Confirming it then runs `setDatabase` plus a
   * `setDatabase` OP against the ADOPTED diagram, and both outcomes are bad:
   *
   *   - the adopted diagram has no enums/types → the op is accepted, and the AI's
   *     diagram has been silently re-dialected by a dialog that was asking about a
   *     different (empty) document;
   *   - it has them → the backend refuses with UNSUPPORTED, the queue reports an
   *     application error, and the repair pull adopts again — a flicker with no
   *     explanation on screen.
   *
   * `pickerDeferred` IS CLEARED TOO, which is the same bug through the other door:
   * a suppressed question that a failing /templates intent later re-asks
   * (`onDropped` below) would put the modal up over the adopted document, where
   * confirming it does exactly the damage above.
   *
   * ## The picker therefore has THREE exits, and only three
   *
   *   1. USER CONFIRM — the intended one. The modal's `onOk` sets the dialect,
   *      submits the op and closes;
   *   2. HERE — the authoritative state arrived, so the question is moot and its
   *      own answer would now be destructive. Both the open question and the
   *      deferred one are dropped;
   *   3. NEVER ASKED AT ALL — `askForDatabase` suppressed it because a /templates
   *      intent was pending (`hasPendingTemplateIntent`), the template being the
   *      thing that supplies the dialect. If that intent fails, `onDropped` re-asks
   *      through `pickerDeferred`, which lands back at exit 1 or 2.
   *
   * COMPOSES WITH THE DEFERRED SAVE below, which is what makes this safe rather
   * than merely tidy: that effect skips while the picker is up, and an adoption has
   * already set `saveState` to SAVING. This listener runs INSIDE the adoption's own
   * batch (`onRemoteApplied` fires synchronously as `runAsRemote` unwinds), so the
   * commit that carries the adopted document also carries `showSelectDbModal:
   * false` — the save effect sees SAVING with no picker and writes the row. The
   * deferral is RELEASED, not lost.
   *
   * A SUBSCRIPTION rather than a "did the collections become non-empty?" effect,
   * because `react-hooks/set-state-in-effect` (correctly) refuses a setState in an
   * effect body — and because the honest trigger is "the backend spoke", not "the
   * arrays grew". It also cannot bounce: nothing here can make the picker reopen,
   * so emptying the document by hand later does not resurrect a stale question.
   *
   * The one loose edge: `onRemoteApplied` deliberately does not distinguish reads
   * from writes (see ../sync/remoteOrigin.js), so a pure-read push would withdraw
   * the question too. Those five commands are no longer sent by anything (see
   * CLAUDE.md), and the cost if one ever is again is that the tab keeps
   * `DiagramContext`'s default dialect — the same outcome as answering "Generic",
   * and still changeable through File > New.
   */
  useEffect(
    () =>
      onRemoteApplied(() => {
        setShowSelectDbModal(false);
        setPickerDeferred(false);
      }),
    [],
  );

  /**
   * Autosave. Suspended while VIEWING A HISTORICAL VERSION, and only then.
   *
   * Keyed on `version` rather than on `layout.readOnly`, which since chunk 6
   * also folds in the sync gate (../context/LayoutContextProvider.jsx). The
   * two conditions want opposite things:
   *
   *   - version viewing must NOT save: the editor is showing a past revision's
   *     content under the current diagram's id, so a write would overwrite the
   *     real diagram with an old one. That is the reason this gate exists.
   *   - sync read-only must STILL save. Nothing unsafe can reach the document
   *     while the gate is shut: user edits are blocked outright, the only
   *     other writers are `runUnguarded` (the document load, which sets
   *     SAVING deliberately because Dexie is exactly where it wants to land)
   *     and remote pushes, which cannot arrive at all while the socket is
   *     down and are the authoritative state when it is up. Suspending here
   *     instead left the header stuck on "Saving…" for the whole
   *     disconnection - a lie, and one that hides a real save failure.
   *
   * `version` is the honest spelling of the condition: `Versions.jsx` sets it
   * together with the raw `layout.readOnly`, and both exits clear it.
   *
   * ALSO SUSPENDED WHILE THE DATABASE PICKER IS UP. That modal means this boot
   * found no document and does not yet know which dialect to use, so anything
   * saved before it is answered is a row the user never created — named
   * `DEFAULT_DIAGRAM_NAME`, carrying whatever `database` the contexts defaulted
   * to. It was reachable: the picker does not block the remote-control handshake,
   * and an ADOPTION marks the document dirty on purpose (`adoptDocument` in
   * ../sync/SyncBridge.jsx), which was enough to mint the junk row while the
   * question was still on screen.
   *
   * THAT PARTICULAR CASE IS NOW CLOSED AT THE SOURCE — the listener above
   * withdraws the question in the adoption's own commit, so "picker up AND dirty
   * from a remote apply" no longer renders. This gate stays anyway: it is one
   * condition, it is the honest statement of the invariant ("don't persist a
   * document whose dialect nobody has chosen"), and it does not depend on which
   * writer got there first.
   *
   * DEFERRAL, NOT CANCELLATION — the same shape as the `version` gate above.
   * `saveState` stays SAVING, so the first pass after the modal closes writes the
   * row with the answer in it. That holds for BOTH ways it closes: on a confirm
   * this effect re-runs because `save`'s identity changes with the picked
   * `database`, and on a withdrawal because `showSelectDbModal` is in this effect's
   * own deps. The picker's own confirm flow never depended on a save happening
   * while it was open.
   */
  useEffect(() => {
    if (version) return;
    if (showSelectDbModal) return;

    if (saveState !== State.SAVING) return;

    save();
  }, [saveState, version, showSelectDbModal, save]);

  useEffect(() => {
    document.title = "Editor | drawDB";

    // `.finally` (not `.then`) so a load that fails still unblocks the
    // handshake rather than wedging it forever. The flag is a STATE update on
    // purpose: it is enqueued after every setter `load()` just queued, so the
    // commit that carries it also carries the loaded document.
    load().finally(() => setDocumentLoaded(true));
  }, [load]);

  // Release the remote-control handshake — but only once the loaded document
  // has COMMITTED, which is what running in an effect (rather than in the
  // promise callback above) buys. Offering too early would hand the backend an
  // empty document to adopt; the exact ordering guarantee is documented in
  // sync/documentReady.js.
  useEffect(() => {
    if (documentLoaded) markDocumentReady();
  }, [documentLoaded]);

  return (
    <div className="h-full flex flex-col overflow-hidden theme">
      {/* Mounted inside the editor's context providers (Editor.jsx wraps
          WorkSpace) so the remote-control handler hooks can read the entity
          contexts. Renders no UI. */}
      {remoteControlEnabled && <RemoteControl />}
      <IdContext.Provider
        value={{
          gistId,
          setGistId,
          loadedFromGistId,
          setLoadedFromGistId,
          version,
          setVersion,
        }}
      >
        {/* Renders nothing. Consumes the /templates "open this template"
            intent, and must sit INSIDE this provider — its fork path swaps the
            document through `useLoadDiagram`, which resets `loadedFromGistId`
            through IdContext. See ./TemplateIntent.jsx. */}
        <TemplateIntent
          documentLoaded={documentLoaded}
          setDiagramId={setId}
          setTitle={setTitle}
          loadCurrentDocument={load}
          /* The intent ended with nothing opened, so the question the boot load
             swallowed on its behalf becomes ours to ask again. Only when this
             boot actually had nothing to show: an intent that fails while a real
             diagram is open must not throw an undismissable modal over it — and
             `pickerDeferred` is false both when a document loaded and when the
             backend has since supplied one (see the `onRemoteApplied` listener). */
          onDropped={() => {
            if (pickerDeferred) {
              setPickerDeferred(false);
              setShowSelectDbModal(true);
            }
          }}
        />
        <ControlPanel
          diagramId={id}
          setDiagramId={setId}
          title={title}
          setTitle={setTitle}
          saveAs={saveAs}
          lastSaved={lastSaved}
          setLastSaved={setLastSaved}
          aiAssistantConnected={remoteControlEnabled ? aiAssistantConnected : null}
        />
      </IdContext.Provider>
      {/* Renders nothing unless the tab is remote-controlled AND out of sync,
          so the standalone build never sees it. */}
      <SyncBanner />
      <div
        className="flex h-full overflow-y-auto"
        onPointerUp={(e) => e.isPrimary && setResize(false)}
        onPointerLeave={(e) => e.isPrimary && setResize(false)}
        onPointerMove={(e) => e.isPrimary && handleResize(e)}
        onPointerDown={(e) => {
          // Required for onPointerLeave to trigger when a touch pointer leaves
          // https://stackoverflow.com/a/70976017/1137077
          e.target.releasePointerCapture(e.pointerId);
        }}
        style={isRtl(i18n.language) ? { direction: "rtl" } : {}}
      >
        {layout.sidebar && <SidePanel resize={resize} setResize={setResize} width={width} />}
        <div className="relative w-full h-full overflow-hidden">
          <CanvasContextProvider className="h-full w-full">
            <Canvas saveState={saveState} setSaveState={setSaveState} />
          </CanvasContextProvider>
          {version && (
            /* Both buttons END version viewing, and both are document swaps:
               "return to current" reloads the real diagram (the one
               `runUnguarded` path a user can reach), "restore" keeps the
               historical content and lets autosave commit it over the current
               row. `syncReadOnly`, not `layout.readOnly`, because viewing a
               version sets the latter - see ../sync/useSyncStatus.js.

               RESIDUAL, deliberately accepted: this is only reachable if the
               socket drops WHILE a version is being viewed, and it strands the
               tab in version view until the connection returns. That is the
               safe end of the trade - and on reconnect the handshake adopts
               the backend's document anyway, which supersedes whatever the
               reload would have produced. */
            <div className="absolute right-8 top-2 space-x-2">
              <Button
                icon={<i className="fa-solid fa-rotate-right mt-0.5"></i>}
                disabled={syncReadOnly}
                onClick={() => setShowRestoreModal(true)}
              >
                {t("restore_version")}
              </Button>
              <Button
                type="tertiary"
                disabled={syncReadOnly}
                onClick={returnToCurrentDiagram}
                icon={<i className="bi bi-arrow-return-right mt-1"></i>}
              >
                {t("return_to_current")}
              </Button>
            </div>
          )}
          {!(layout.sidebar || layout.toolbar || layout.header) && (
            <div className="fixed right-5 bottom-4">
              <FloatingControls />
            </div>
          )}
        </div>
      </div>
      <Modal
        centered
        size="medium"
        closable={false}
        hasCancel={false}
        title={t("pick_db")}
        okText={t("confirm")}
        visible={showSelectDbModal}
        /* EXIT 1 of the three (see the `onRemoteApplied` listener above): the user
           answers the question. Exits 2 and 3 withdraw/suppress it without ever
           reaching here, which is the point — by then answering it would write a
           dialect over a document that arrived with its own. */
        onOk={() => {
          if (selectedDb === "") return;
          setDatabase(selectedDb);
          submitOp({ type: "setDatabase", database: selectedDb });
          setShowSelectDbModal(false);
        }}
        /* `setDatabase` is gated by the read-only gate, so confirming while the
           tab is out of sync would close the modal without picking anything. */
        okButtonProps={{ disabled: selectedDb === "" || layout.readOnly }}
      >
        <div className="grid grid-cols-3 gap-4 place-content-center">
          {Object.values(databases).map((x) => (
            <div
              key={x.name}
              onClick={() => setSelectedDb(x.label)}
              className={`space-y-3 p-3 rounded-md border-2 select-none ${
                settings.mode === "dark"
                  ? "bg-zinc-700 hover:bg-zinc-600"
                  : "bg-zinc-100 hover:bg-zinc-200"
              } ${selectedDb === x.label ? "border-zinc-400" : "border-transparent"}`}
            >
              <div className="flex items-center justify-between">
                <div className="font-semibold">{x.name}</div>
                {x.beta && (
                  <Tag size="small" color="light-blue">
                    Beta
                  </Tag>
                )}
              </div>
              {x.image && (
                <img
                  src={x.image}
                  className="h-8"
                  style={{
                    filter: "opacity(0.4) drop-shadow(0 0 0 white) drop-shadow(0 0 0 white)",
                  }}
                />
              )}
              <div className="text-xs">{x.description}</div>
            </div>
          ))}
        </div>
      </Modal>
      <Modal
        visible={showRestoreModal}
        centered
        closable
        onCancel={() => setShowRestoreModal(false)}
        title={
          <span className="flex items-center gap-2">
            <IconAlertTriangle className="text-amber-400" size="extra-large" />{" "}
            {t("restore_version")}
          </span>
        }
        okText={t("continue")}
        cancelText={t("cancel")}
        onOk={() => {
          setLayout((prev) => ({ ...prev, readOnly: false }));
          setShowRestoreModal(false);
          setVersion(null);
        }}
      >
        {t("restore_warning")}
      </Modal>
    </div>
  );
}
