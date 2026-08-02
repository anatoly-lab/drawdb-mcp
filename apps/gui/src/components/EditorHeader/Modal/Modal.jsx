import { Image, Input, Modal as SemiUIModal, Spin, Toast } from "@douyinfe/semi-ui";
// Aliased: `saveAs` is the DIAGRAM operation in this file (the prop below), and
// file-saver's `saveAs` is a browser download. Sharing the name meant the prop
// silently shadowed the import at the two export call sites.
import { saveAs as downloadFile } from "file-saver";
import { Parser } from "node-sql-parser";
import { Parser as OracleParser } from "oracle-sql-parser";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { DB, MODAL, STATUS } from "../../../data/constants";
import { databases } from "../../../data/databases";
import {
  useAreas,
  useCreateDiagram,
  useDiagram,
  useEnums,
  useLayout,
  useLoadDiagram,
  useNotes,
  useTransform,
  useTypes,
  useUndoRedo,
} from "../../../hooks";
import { isRtl } from "../../../i18n/utils/rtl";
import { importSQL } from "../../../utils/importSQL";
import { ensureEnumIds, ensureTypeIds } from "@drawdb-mcp/diagram-core";
import { getModalTitle, getModalWidth, getOkText } from "../../../utils/modalData";
import { submitDocument } from "../../../sync/ops";
import { reIndex } from "../../../data/newDiagram";
import { resolveEnumsTypes } from "../../../utils/enumsTypes";
import { warnDroppedEnums, warnDroppedRelationships } from "../../../utils/importWarnings";
import { normalizeDiagramIds } from "../../../utils/normalizeIds";
import CodeEditor from "../../CodeEditor";
import ImportDiagram from "./ImportDiagram";
import ImportSource from "./ImportSource";
import Language from "./Language";
import New from "./New";
import Open from "./Open";
import Rename from "./Rename";
import SetTableWidth from "./SetTableWidth";
import Share from "./Share";

const extensionToLanguage = {
  md: "markdown",
  sql: "sql",
  dbml: "dbml",
  json: "json",
};

/**
 * The modals whose OK button REPLACES the document, its identity, or both. They
 * are the only ones this component gates on `layout.readOnly`; the rest (export,
 * rename, language, table width, share) touch nothing the edit gate cares about.
 * NEW belongs here since `createNewDiagram` stopped being `window.open("/")`
 * and became a swap of THIS tab's document, identical in kind to OPEN.
 * SAVEAS belongs here since it stopped being a rename: it forks the diagram and
 * re-points the tab at the copy, which is the identity half of a swap.
 */
const SWAP_MODALS = new Set([
  MODAL.NEW,
  MODAL.OPEN,
  MODAL.IMPORT,
  MODAL.IMPORT_SRC,
  MODAL.SAVEAS,
]);

export default function Modal({
  modal,
  setModal,
  title,
  setTitle,
  saveAs,
  setDiagramId,
  exportData,
  setExportData,
  importDb,
  importFrom,
}) {
  const { t, i18n } = useTranslation();
  // The collection VALUES are read as well as written: the DOC ops below ship
  // all seven keys, including the ones a given import path does not touch.
  const { tables, relationships, setTables, setRelationships, database } = useDiagram();
  const { notes, setNotes } = useNotes();
  const { areas, setAreas } = useAreas();
  const { types, setTypes } = useTypes();
  const { enums, setEnums } = useEnums();
  const { setTransform } = useTransform();
  const { setUndoStack, setRedoStack } = useUndoRedo();
  const { layout } = useLayout();
  // The document swap, shared with ControlPanel's File > Open Recent. See
  // ../../../hooks/useLoadDiagram.js.
  const loadDiagram = useLoadDiagram({ setDiagramId, setTitle });
  // File > New's create-then-open, shared with the /templates FORK intent. See
  // ../../../hooks/useCreateDiagram.js.
  const createNewDiagram = useCreateDiagram({ setDiagramId, setTitle });
  // null = "untouched", same sentinel as `selectedDb` / `saveAsTitle` below and
  // for the same reason: this component mounts before the editor's load() has
  // resolved, so a seed freezes the DEFAULT name. The Rename INPUT never showed
  // it (it is uncontrolled and remounted by `key={title}`), which is what hid
  // this — but an OK pressed without typing committed the stale value, renaming
  // the diagram to "Untitled diagram". Untouched now means a no-op rename.
  const [uncontrolledTitle, setUncontrolledTitle] = useState(null);
  const [uncontrolledLanguage, setUncontrolledLanguage] = useState(i18n.language);
  const [importSource, setImportSource] = useState({
    src: "",
    overwrite: false,
  });
  const [importData, setImportData] = useState(null);
  const [error, setError] = useState({
    type: STATUS.NONE,
    message: "",
  });
  const [selectedTemplateId, setSelectedTemplateId] = useState(-1);
  // null = "untouched", i.e. inherit whatever the CURRENT diagram uses. Kept as
  // a sentinel rather than seeded with `database` so the fallback is read live:
  // the reset below runs after a swap has already changed `database`, and a
  // seeded value would be one diagram behind from then on.
  const [selectedDb, setSelectedDb] = useState(null);
  const [selectedDiagramId, setSelectedDiagramId] = useState(0);
  // null = "untouched", read live off `title`, for the same reason as
  // `selectedDb` above: this component mounts before the editor's own load()
  // has resolved, so a seed would freeze the DEFAULT diagram name and nothing
  // resyncs it. Under fork semantics that stale value is not a wrong rename any
  // more — it mints a row under the wrong name and hands the tab over to it.
  const [saveAsTitle, setSaveAsTitle] = useState(null);
  // Save-as FORKS, so the untouched default must not be the bare title — that
  // would put two identically named rows in the Open list. Interpolated through
  // i18n because where the suffix goes is language-dependent.
  const defaultSaveAsTitle = t("copy_of_diagram", { title });

  const overwriteDiagram = () => {
    // ID NORMALISATION FIRST, before anything reaches a context or the wire.
    // A JSON/DDB file can carry the pre-nanoid id model (numbers on tables,
    // fields and relationships) and nothing upstream has rejected it: the
    // validation in ./ImportDiagram.jsx only checks that endpoints resolve
    // WITHIN the file, which numeric ids do perfectly well. Left alone, the
    // backend's own `importDiagram` normalisation mints strings for them and the
    // two sides end up holding different ids for the same tables — so the user's
    // next edit is rejected and the repair pull replaces their document. See
    // ../../../utils/normalizeIds.js.
    //
    // BACK-FILL: a file exported by a current build already carries nanoids and
    // must keep them, so only the illegal ids change.
    const {
      tables: nextTables,
      relationships: nextRelationships,
      droppedRelationships,
    } = normalizeDiagramIds(importData);
    // ./ImportDiagram.jsx's own validation rejects a JSON/DDB file whose endpoints
    // do not resolve, so on that path this is belt-and-braces. The DBML path has
    // no such check, and neither has anything to say about a MIXED-quoting file
    // (numeric table `id: 0`, string `startTableId: "0"`) which that validator
    // passes and this normalisation drops. See ../../../utils/importWarnings.js.
    warnDroppedRelationships(droppedRelationships);
    // AREAS AND NOTES ARE RE-INDEXED, because their `id` IS their array index and
    // an imported file is under no obligation to agree: ids `[0, 2, 5]` are taken
    // as three entities at 0..2 whose `id` fields lie, and `deleteArea`/
    // `updateArea` index straight into the array (`areas[id]`) — so the user
    // deletes the wrong area, or nothing. Nothing upstream checks this: the
    // validation in ./ImportDiagram.jsx only looks at relationship endpoints. See
    // ../../../data/newDiagram.js, which does the same for a forked template.
    const nextAreas = reIndex(importData.subjectAreas);
    const nextNotes = reIndex(importData.notes);
    setTables(nextTables);
    setRelationships(nextRelationships);
    setAreas(nextAreas);
    setNotes(nextNotes);
    if (importData.title) {
      setTitle(importData.title);
    }
    // Anything the imported file does not carry becomes EMPTY, never the outgoing
    // diagram's — see ../../../utils/enumsTypes.js. This is an overwrite (the
    // modal's own banner warns as much) and the collections above already
    // replace-or-empty the same way.
    //
    // Keyed off the CURRENT `database`, which is the only dialect this path can
    // target: `ImportDiagram.jsx` refuses a JSON/DDB file whose database does not
    // match the open diagram's.
    const { enums: nextEnums, types: nextTypes } = resolveEnumsTypes(database, importData);
    // AND THE DBML ASYMMETRY IS CLOSED. A DBML file names no dialect, so it lands
    // under the OPEN diagram's — and a dialect without enum support drops the
    // file's `enum` blocks on the way in. The MCP tool doing the same import
    // (`import_dbml`) has always reported that as a warning; this path was the one
    // place it happened in silence. One toast per import, never one per enum.
    warnDroppedEnums(importData.enums, nextEnums, databases[database].name);
    setEnums(nextEnums);
    setTypes(nextTypes);
    submitDocument({
      database,
      tables: nextTables,
      relationships: nextRelationships,
      areas: nextAreas,
      notes: nextNotes,
      enums: nextEnums,
      types: nextTypes,
    });
  };

  const parseSQLAndLoadDiagram = () => {
    const targetDatabase = database === DB.GENERIC ? importDb : database;

    let ast;
    try {
      if (targetDatabase === DB.ORACLESQL) {
        const oracleParser = new OracleParser();

        ast = oracleParser.parse(importSource.src);
      } else {
        const parser = new Parser();

        ast = parser.astify(importSource.src, {
          database: targetDatabase,
        });
      }
    } catch (error) {
      const message = error.location
        ? `${error.name} [Ln ${error.location.start.line}, Col ${error.location.start.column}]: ${error.message}`
        : error.message;

      setError({ type: STATUS.ERROR, message });
      return;
    }

    try {
      const parsed = importSQL(ast, database === DB.GENERIC ? importDb : database, database);
      // ID NORMALISATION ONCE, HERE, BEFORE EITHER BRANCH — and before anything
      // reaches a context or `submitDocument`. See
      // ../../../utils/normalizeIds.js for why an id that stays non-string costs
      // the user their document.
      //
      // The importers mostly mint nanoids already, but "mostly" is not an
      // invariant anyone can rely on: they are six hand-written AST walkers, one
      // per dialect, and each computes relationship endpoints from a different
      // corner of a different parser's output. Normalising the parse result
      // wholesale means this path cannot be broken by a single importer getting
      // an endpoint wrong, and it costs one pass over the tables.
      //
      // SELF-CONTAINED, which is what makes strict (drop-on-miss) endpoint
      // resolution correct even for the MERGE branch below: every importer
      // resolves its references against the tables IT parsed
      // (`tables.find(t => t.name === ...)` over its own array), so no imported
      // relationship can legitimately point at a table the open diagram holds.
      // An endpoint that misses the maps refers to nothing that will exist —
      // exactly the reading the backend takes for the resulting `clearCurrent`
      // DOC op — so dropping it keeps the two sides identical.
      const {
        tables: importedTables,
        relationships: importedRelationships,
        droppedRelationships,
      } = normalizeDiagramIds(parsed);
      // An importer that computed an endpoint wrong loses that foreign key, and
      // the canvas cannot show what is not there. Said out loud, for both branches
      // — see ../../../utils/importWarnings.js.
      warnDroppedRelationships(droppedRelationships);
      const diagramData = {
        ...parsed,
        tables: importedTables,
        relationships: importedRelationships,
      };

      // Both branches feed one DOC op. `ensureTypeIds`/`ensureEnumIds` MINT
      // ids, so each runs once and its result is reused by the setter and the
      // op - and the merge branch is computed from the render snapshots, never
      // from inside the functional updaters.
      let nextTypes = types;
      let nextEnums = enums;
      let nextTables;
      let nextRelationships;
      let nextNotes = notes;
      let nextAreas = areas;
      if (importSource.overwrite) {
        nextTables = diagramData.tables;
        nextRelationships = diagramData.relationships;
        setTables(nextTables);
        setRelationships(nextRelationships);
        // OVERWRITE: same rule as every other whole-document load, so an
        // unsupported dialect ends up with nothing rather than with the
        // outgoing diagram's enums/types (../../../utils/enumsTypes.js).
        // The MERGE branch below deliberately keeps its fall-through — there
        // the existing entities are the ones being merged INTO.
        ({ enums: nextEnums, types: nextTypes } = resolveEnumsTypes(database, diagramData));
        // ...and the same silent enum loss as the file import, reachable here too:
        // a GENERIC open diagram parses the source as `importDb`, so a PostgreSQL
        // script's `CREATE TYPE ... AS ENUM` is parsed into `enums` and then
        // emptied, because `generic` does not model them. Only the OVERWRITE branch
        // needs it — the merge branch below never resolves, it appends under a
        // `hasEnums` check. See ../../../utils/importWarnings.js.
        warnDroppedEnums(diagramData.enums, nextEnums, databases[database].name);
        setTypes(nextTypes);
        setEnums(nextEnums);
        setTransform((prev) => ({ ...prev, pan: { x: 0, y: 0 } }));
        nextNotes = [];
        nextAreas = [];
        setNotes(nextNotes);
        setAreas(nextAreas);
      } else {
        // PLAIN CONCATENATION, no renumbering. This used to end with
        // `.map((r, i) => ({ ...r, id: i }))`, which was two bugs in one line:
        // it stamped NUMERIC ids onto the imported relationships, and it
        // REWROTE the ids of the relationships the open diagram already had —
        // the ones the backend is tracking. Every one of those became an entity
        // the backend has never heard of, so the next time the user touched a
        // pre-existing relationship the op was rejected and the repair pull threw
        // the merge away.
        //
        // Nothing needs renumbering now: `normalizeDiagramIds` above gave the
        // imported half fresh nanoids with its endpoints re-pointed, and nanoids
        // do not collide with the existing half's.
        nextTables = [...tables, ...diagramData.tables];
        nextRelationships = [...relationships, ...diagramData.relationships];
        setTables((prev) => [...prev, ...diagramData.tables]);
        setRelationships((prev) => [...prev, ...diagramData.relationships]);
        if (databases[database].hasTypes && diagramData.types.length) {
          const importedTypes = ensureTypeIds(diagramData.types);
          nextTypes = [...types, ...importedTypes];
          setTypes((prev) => [...prev, ...importedTypes]);
        }
        if (databases[database].hasEnums && diagramData.enums.length) {
          const importedEnums = ensureEnumIds(diagramData.enums);
          nextEnums = [...enums, ...importedEnums];
          setEnums((prev) => [...prev, ...importedEnums]);
        }
      }
      submitDocument({
        database,
        tables: nextTables,
        relationships: nextRelationships,
        areas: nextAreas,
        notes: nextNotes,
        enums: nextEnums,
        types: nextTypes,
      });

      setUndoStack([]);
      setRedoStack([]);

      setModal(MODAL.NONE);
    } catch {
      setError({
        type: STATUS.ERROR,
        message: `Please check for syntax errors or let us know about the error.`,
      });
    }
  };

  const getModalOnOk = async () => {
    switch (modal) {
      case MODAL.IMG:
        downloadFile(exportData.data, `${exportData.filename}.${exportData.extension}`);
        return;
      case MODAL.CODE: {
        const blob = new Blob([exportData.data], {
          type: "application/json",
        });
        downloadFile(blob, `${exportData.filename}.${exportData.extension}`);
        return;
      }
      case MODAL.IMPORT:
        if (error.type !== STATUS.ERROR) {
          setTransform((prev) => ({ ...prev, pan: { x: 0, y: 0 } }));
          overwriteDiagram();
          setImportData(null);
          setModal(MODAL.NONE);
          setUndoStack([]);
          setRedoStack([]);
        }
        return;
      case MODAL.IMPORT_SRC:
        parseSQLAndLoadDiagram();
        return;
      case MODAL.OPEN:
        if (selectedDiagramId === 0) return;
        // NOT awaited — `setModal` has to close this dialog in the same tick, as
        // it always has. But the swap's own failures are handled: since the
        // `didnt_find_diagram` catch was narrowed to the Dexie READ, a throw from
        // the swap body rejects, and without this it would die as an unhandled
        // rejection with the modal cheerfully closed. Same shape as MODAL.NEW's
        // handler below.
        loadDiagram(selectedDiagramId).catch((error) => {
          console.log(error);
          Toast.error(t("oops_smth_went_wrong"));
        });
        setModal(MODAL.NONE);
        return;
      case MODAL.RENAME:
        setTitle(uncontrolledTitle ?? title);
        setModal(MODAL.NONE);
        return;
      case MODAL.SAVEAS: {
        // A COPY, not a rename. This used to be `setTitle(saveAsTitle)` and
        // nothing else, which left autosave to either rename the current row or
        // (on an empty canvas, where its effect bails early) write nothing at
        // all. `saveAs` mints the new row and hands this tab over to it; see
        // ../../Workspace.jsx.
        //
        // CLOSED BEFORE THE AWAIT, like MODAL.NEW below and for the same reason:
        // Semi neither disables nor awaits `onOk`, so a modal still up across the
        // Dexie round trip takes a second click and forks the diagram twice. The
        // title is read into a local first, and `modal` is MODAL.NONE by the time
        // that second click dispatches, so it falls through to `default`.
        //
        // `saveAs` reports its own failure (it is the one that knows the handoff
        // did not happen) and never rejects, so there is nothing to catch here.
        const newTitle = saveAsTitle ?? defaultSaveAsTitle;
        setModal(MODAL.NONE);
        await saveAs(newTitle);
        return;
      }
      case MODAL.NEW: {
        // CLOSED BEFORE THE AWAIT, like MODAL.OPEN above. Semi neither disables
        // nor awaits `onOk`, so a modal still up across `createNewDiagram`'s
        // Dexie round trips takes a second click — two rows minted and two
        // document swaps racing each other. Closing first is what makes the
        // second click harmless: `modal` is MODAL.NONE by the time it is
        // dispatched (React flushes discrete events synchronously), so it falls
        // through to `default` and does nothing.
        //
        // The template id and the picked database are therefore READ INTO
        // LOCALS first, and the error path is a toast rather than this modal's
        // own `error` banner — by then there is no modal left to show a banner
        // in.
        const templateId = selectedTemplateId;
        const blankDatabase = selectedDb ?? database;
        setModal(MODAL.NONE);
        setSelectedTemplateId(-1);
        setSelectedDb(null);
        await createNewDiagram(templateId, blankDatabase).catch((error) => {
          console.log(error);
          Toast.error(t("oops_smth_went_wrong"));
        });
        return;
      }
      case MODAL.LANGUAGE:
        i18n.changeLanguage(uncontrolledLanguage);
        setModal(MODAL.NONE);
        return;
      default:
        setModal(MODAL.NONE);
        return;
    }
  };

  const getModalBody = () => {
    switch (modal) {
      case MODAL.IMPORT:
        return (
          <ImportDiagram
            setImportData={setImportData}
            error={error}
            setError={setError}
            importFrom={importFrom}
          />
        );
      case MODAL.IMPORT_SRC:
        return (
          <ImportSource
            importData={importSource}
            setImportData={setImportSource}
            error={error}
            setError={setError}
          />
        );
      case MODAL.NEW:
        return (
          <New
            selectedTemplateId={selectedTemplateId}
            setSelectedTemplateId={setSelectedTemplateId}
            database={selectedDb ?? database}
            setDatabase={setSelectedDb}
          />
        );
      case MODAL.RENAME:
        return <Rename key={title} title={title} setTitle={setUncontrolledTitle} />;
      case MODAL.OPEN:
        return (
          <Open selectedDiagramId={selectedDiagramId} setSelectedDiagramId={setSelectedDiagramId} />
        );
      case MODAL.SAVEAS:
        return (
          <Input
            placeholder={t("name")}
            value={saveAsTitle ?? defaultSaveAsTitle}
            onChange={(v) => setSaveAsTitle(v)}
          />
        );
      case MODAL.CODE:
      case MODAL.IMG:
        if (exportData.data !== "" || exportData.data) {
          return (
            <>
              {modal === MODAL.IMG ? (
                <Image src={exportData.data} alt="Diagram" height={280} />
              ) : (
                <CodeEditor
                  height={360}
                  value={exportData.data}
                  language={extensionToLanguage[exportData.extension]}
                  options={{ readOnly: true }}
                  showCopyButton={true}
                />
              )}
              <div className="text-sm font-semibold mt-2">{t("filename")}:</div>
              <Input
                value={exportData.filename}
                placeholder={t("filename")}
                suffix={<div className="p-2">{`.${exportData.extension}`}</div>}
                onChange={(value) => setExportData((prev) => ({ ...prev, filename: value }))}
                field="filename"
              />
            </>
          );
        } else {
          return (
            <div className="text-center my-3 text-sky-600">
              <Spin tip={t("loading")} size="large" />
            </div>
          );
        }
      case MODAL.TABLE_WIDTH:
        return <SetTableWidth />;
      case MODAL.LANGUAGE:
        return <Language language={uncontrolledLanguage} setLanguage={setUncontrolledLanguage} />;
      case MODAL.SHARE:
        return <Share title={title} setModal={setModal} />;
      default:
        return <></>;
    }
  };

  return (
    <SemiUIModal
      style={isRtl(i18n.language) ? { direction: "rtl" } : {}}
      title={getModalTitle(modal)}
      visible={modal !== MODAL.NONE}
      onOk={getModalOnOk}
      afterClose={() => {
        setExportData(() => ({
          data: "",
          extension: "",
          filename: `${title}_${new Date().toISOString()}`,
        }));
        setError({
          type: STATUS.NONE,
          message: "",
        });
        setImportData(null);
        setImportSource({
          src: "",
          overwrite: false,
        });
        // Back to "nothing picked". Without it the NEW modal reopens with the
        // last template still highlighted, and an OK pressed out of habit forks
        // that template again instead of creating the blank diagram the reopened
        // modal appears to be offering. -1 and 0 both mean blank; -1 is the
        // "untouched" one, so it is the one restored here. Same for the
        // database pick, whose "untouched" value is null (inherit).
        setSelectedTemplateId(-1);
        setSelectedDb(null);
        // Back to "untouched" so the next open reads the CURRENT title — which
        // Save-as itself has just changed. Order-independent with that change,
        // unlike resetting to `title` would be: this runs after the close
        // transition, racing `saveAs`'s Dexie round trip.
        setSaveAsTitle(null);
        // Same, and here rather than in `onCancel` so the OK path resets too:
        // otherwise a rename to X leaves X committed in the sentinel, and the
        // next open of ANY renaming modal would re-commit it.
        setUncontrolledTitle(null);
      }}
      onCancel={() => {
        // Belt and braces with the `afterClose` reset above, which is skipped
        // entirely if the modal re-opens inside Semi's 90ms leave animation
        // (`visible` flips back before `displayNone` does, so no close event).
        // Without this a cancel-then-immediately-reopen would keep the
        // abandoned value and commit it on an OK pressed without typing.
        if (modal === MODAL.RENAME) setUncontrolledTitle(null);
        if (modal === MODAL.LANGUAGE) setUncontrolledLanguage(i18n.language);
        setModal(MODAL.NONE);
      }}
      centered
      closeOnEsc={true}
      okText={getOkText(modal)}
      okButtonProps={{
        disabled:
          // Confirming any of these REPLACES the document plus the diagram's
          // identity (id, title, transform, window.name). Under a shut edit
          // gate only the collections half is swallowed, so the tab ends up
          // holding one diagram's identity with another's content and autosave
          // writes the wrong tables into the wrong Dexie row. Blocked here as
          // well as at every menu entry, because this button is reachable from
          // a modal that was already open when the gate shut. See
          // ../../../sync/editGuard.js.
          (SWAP_MODALS.has(modal) && layout.readOnly) ||
          (error && error?.type === STATUS.ERROR) ||
          (modal === MODAL.IMPORT && (error.type === STATUS.ERROR || !importData)) ||
          // The TYPED value, not the current one: this used to read `title`, so
          // clearing the input left OK live and committed an empty name.
          (modal === MODAL.RENAME && (uncontrolledTitle ?? title) === "") ||
          ((modal === MODAL.IMG || modal === MODAL.CODE) && !exportData.data) ||
          // `??`, not `||`: an emptied field is "" and must still disable OK.
          (modal === MODAL.SAVEAS && (saveAsTitle ?? defaultSaveAsTitle) === "") ||
          (modal === MODAL.IMPORT_SRC && importSource.src === ""),
        hidden: modal === MODAL.SHARE,
        // Semi hard-codes aria-label="confirm" on the OK button; override it so
        // the accessible name matches the visible label (WCAG 2.5.3).
        "aria-label": getOkText(modal),
      }}
      hasCancel={modal !== MODAL.SHARE}
      cancelText={t("cancel")}
      width={getModalWidth(modal)}
      bodyStyle={{
        maxHeight: window.innerHeight - 280,
        overflow: modal === MODAL.CODE || modal === MODAL.IMG ? "hidden" : "auto",
        direction: "ltr",
      }}
    >
      {getModalBody()}
    </SemiUIModal>
  );
}
