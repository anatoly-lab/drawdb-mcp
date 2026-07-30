import { useState, useEffect, useCallback, useRef } from "react";
import ControlPanel from "./EditorHeader/ControlPanel";
import Canvas from "./EditorCanvas/Canvas";
import { CanvasContextProvider } from "../context/CanvasContextProvider";
import { IdContext } from "../context/IdContext";
import SidePanel from "./EditorSidePanel/SidePanel";
import { DB, State } from "../data/constants";
import { db } from "../data/db";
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
import { SYNC_SYNCED, isEditable } from "../sync/syncStatus";
import useSyncStatus from "../sync/useSyncStatus";
import FloatingControls from "./FloatingControls";
import SyncBanner from "./SyncBanner";
import { Button, Modal, Tag } from "@douyinfe/semi-ui";
import { IconAlertTriangle } from "@douyinfe/semi-icons";
import { useTranslation } from "react-i18next";
import { databases } from "../data/databases";
import { isRtl } from "../i18n/utils/rtl";
import { ensureEnumIds, ensureTypeIds } from "@drawdb-mcp/diagram-core";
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
  const [title, setTitle] = useState("Untitled Diagram");
  const [resize, setResize] = useState(false);
  const [width, setWidth] = useState(SIDEPANEL_MIN_WIDTH);
  const [lastSaved, setLastSaved] = useState("");
  const [showSelectDbModal, setShowSelectDbModal] = useState(false);
  const [showRestoreModal, setShowRestoreModal] = useState(false);
  const [selectedDb, setSelectedDb] = useState("");
  // Set once the initial `load()` has settled; see the effect that consumes it.
  const [documentLoaded, setDocumentLoaded] = useState(false);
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

  // Mirror of the two collections `load` does NOT always write: a diagram
  // whose database has no enums/types leaves those slices untouched, and the
  // DOC ops below have to report the RESULTING document, all seven keys. A ref
  // rather than a dependency because `load` is the identity behind the mount
  // effect - adding `enums`/`types` to its deps would re-run the load on every
  // enum edit.
  const untouchedRef = useRef({ enums, types });
  useEffect(() => {
    untouchedRef.current = { enums, types };
  });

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
        await db.diagrams
          .add({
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
          })
          .then((id) => {
            setId(id);
            window.name = `d ${id}`;
            setSaveState(State.SAVED);
            setLastSaved(new Date().toLocaleString());
          });
      } else {
        await db.diagrams
          .update(id, {
            database: database,
            name: title,
            lastModified: new Date(),
            tables: tables,
            references: relationships,
            notes: notes,
            areas: areas,
            todos: tasks,
            gistId: gistId ?? "",
            pan: transform.pan,
            zoom: transform.zoom,
            loadedFromGistId: loadedFromGistId,
            ...(databases[database].hasEnums && { enums: enums }),
            ...(databases[database].hasTypes && { types: types }),
          })
          .then(() => {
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
    gistId,
    loadedFromGistId,
  ]);

  const load = useCallback(async () => {
    const loadLatestDiagram = async () => {
      await db.diagrams
        .orderBy("lastModified")
        .last()
        .then(
          applyLoaded((d) => {
            if (d) {
              const dbType = d.database || DB.GENERIC;
              setDatabase(dbType);
              setId(d.id);
              setGistId(d.gistId);
              setLoadedFromGistId(d.loadedFromGistId);
              setTitle(d.name);
              setTables(d.tables);
              setRelationships(d.references);
              setNotes(d.notes);
              setAreas(d.areas);
              setTasks(d.todos ?? []);
              setTransform({ pan: d.pan, zoom: d.zoom });
              // `ensureTypeIds`/`ensureEnumIds` MINT ids, so they run once and
              // the same arrays feed both the setter and the DOC op - calling
              // them twice would hand the backend different ids.
              let nextTypes = untouchedRef.current.types;
              let nextEnums = untouchedRef.current.enums;
              if (databases[dbType].hasTypes) {
                nextTypes = ensureTypeIds(d.types);
                setTypes(nextTypes);
              }
              if (databases[dbType].hasEnums) {
                nextEnums = ensureEnumIds(d.enums);
                setEnums(nextEnums);
              }
              submitDocument({
                database: dbType,
                tables: d.tables,
                relationships: d.references,
                areas: d.areas,
                notes: d.notes,
                enums: nextEnums,
                types: nextTypes,
              });
              window.name = `d ${d.id}`;
            } else {
              window.name = "";
              if (selectedDb === "") setShowSelectDbModal(true);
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
              const dbType = diagram.database || DB.GENERIC;
              setDatabase(dbType);
              setId(diagram.id);
              setGistId(diagram.gistId);
              setLoadedFromGistId(diagram.loadedFromGistId);
              setTitle(diagram.name);
              setTables(diagram.tables);
              setRelationships(diagram.references);
              setAreas(diagram.areas);
              setNotes(diagram.notes);
              setTasks(diagram.todos ?? []);
              setTransform({
                pan: diagram.pan,
                zoom: diagram.zoom,
              });
              setUndoStack([]);
              setRedoStack([]);
              let nextTypes = untouchedRef.current.types;
              let nextEnums = untouchedRef.current.enums;
              if (databases[dbType].hasTypes) {
                nextTypes = ensureTypeIds(diagram.types);
                setTypes(nextTypes);
              }
              if (databases[dbType].hasEnums) {
                nextEnums = ensureEnumIds(diagram.enums);
                setEnums(nextEnums);
              }
              submitDocument({
                database: dbType,
                tables: diagram.tables,
                relationships: diagram.references,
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
              const dbType = diagram.database || DB.GENERIC;
              setDatabase(dbType);
              setId(diagram.id);
              setTitle(diagram.title);
              setTables(diagram.tables);
              setRelationships(diagram.relationships);
              setAreas(diagram.subjectAreas);
              setTasks(diagram.todos ?? []);
              setNotes(diagram.notes);
              setTransform({
                zoom: 1,
                pan: { x: 0, y: 0 },
              });
              setUndoStack([]);
              setRedoStack([]);
              let nextTypes = untouchedRef.current.types;
              let nextEnums = untouchedRef.current.enums;
              if (databases[dbType].hasTypes) {
                nextTypes = ensureTypeIds(diagram.types);
                setTypes(nextTypes);
              }
              if (databases[dbType].hasEnums) {
                nextEnums = ensureEnumIds(diagram.enums);
                setEnums(nextEnums);
              }
              submitDocument({
                database: dbType,
                tables: diagram.tables,
                relationships: diagram.relationships,
                areas: diagram.subjectAreas,
                notes: diagram.notes,
                enums: nextEnums,
                types: nextTypes,
              });
            } else {
              if (selectedDb === "") setShowSelectDbModal(true);
            }
          }),
        )
        .catch((error) => {
          console.log(error);
          if (selectedDb === "") setShowSelectDbModal(true);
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
            setUndoStack([]);
            setRedoStack([]);
            setGistId(shareId);
            setLoadedFromGistId(shareId);
            setDatabase(parsedDiagram.database);
            setTitle(parsedDiagram.title);
            setTables(parsedDiagram.tables);
            setRelationships(parsedDiagram.relationships);
            setNotes(parsedDiagram.notes);
            setAreas(parsedDiagram.subjectAreas);
            setTransform(parsedDiagram.transform);
            let nextTypes = untouchedRef.current.types;
            let nextEnums = untouchedRef.current.enums;
            if (databases[parsedDiagram.database].hasTypes) {
              nextTypes = ensureTypeIds(parsedDiagram.types);
              setTypes(nextTypes);
            }
            if (databases[parsedDiagram.database].hasEnums) {
              nextEnums = ensureEnumIds(parsedDiagram.enums);
              setEnums(nextEnums);
            }
            submitDocument({
              database: parsedDiagram.database,
              tables: parsedDiagram.tables,
              relationships: parsedDiagram.relationships,
              areas: parsedDiagram.subjectAreas,
              notes: parsedDiagram.notes,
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
   */
  useEffect(() => {
    if (version) return;

    if (saveState !== State.SAVING) return;

    save();
  }, [saveState, version, save]);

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
        <ControlPanel
          diagramId={id}
          setDiagramId={setId}
          title={title}
          setTitle={setTitle}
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
