import { Image, Input, Modal as SemiUIModal, Spin, Toast } from "@douyinfe/semi-ui";
import { saveAs } from "file-saver";
import { Parser } from "node-sql-parser";
import { Parser as OracleParser } from "oracle-sql-parser";
import { useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import { DB, MODAL, STATUS, State } from "../../../data/constants";
import { databases } from "../../../data/databases";
import { db } from "../../../data/db";
import { newDiagramRecord } from "../../../data/newDiagram";
import {
  useAreas,
  useDiagram,
  useEnums,
  useLayout,
  useNotes,
  useSaveState,
  useTasks,
  useTransform,
  useTypes,
  useUndoRedo,
} from "../../../hooks";
import { isRtl } from "../../../i18n/utils/rtl";
import { importSQL } from "../../../utils/importSQL";
import { ensureEnumIds, ensureTypeIds } from "@drawdb-mcp/diagram-core";
import { getModalTitle, getModalWidth, getOkText } from "../../../utils/modalData";
import { submitDocument } from "../../../sync/ops";
import { canEdit } from "../../../sync/editGuard";
import CodeEditor from "../../CodeEditor";
import ImportDiagram from "./ImportDiagram";
import ImportSource from "./ImportSource";
import Language from "./Language";
import New from "./New";
import Open from "./Open";
import Rename from "./Rename";
import SetTableWidth from "./SetTableWidth";
import Share from "./Share";
import { IdContext } from "../../../context/IdContext";

const extensionToLanguage = {
  md: "markdown",
  sql: "sql",
  dbml: "dbml",
  json: "json",
};

/**
 * The modals whose OK button REPLACES the whole document. They are the only
 * ones this component gates on `layout.readOnly`; the rest (export, rename,
 * language, table width, share) touch nothing the edit gate cares about.
 * NEW belongs here since `createNewDiagram` stopped being `window.open("/")`
 * and became a swap of THIS tab's document, identical in kind to OPEN.
 */
const SWAP_MODALS = new Set([MODAL.NEW, MODAL.OPEN, MODAL.IMPORT, MODAL.IMPORT_SRC]);

export default function Modal({
  modal,
  setModal,
  title,
  setTitle,
  setDiagramId,
  exportData,
  setExportData,
  importDb,
  importFrom,
}) {
  const { t, i18n } = useTranslation();
  const { setGistId, setLoadedFromGistId } = useContext(IdContext);
  // The collection VALUES are read as well as written: the DOC ops below ship
  // all seven keys, including the ones a given import path does not touch.
  const { tables, relationships, setTables, setRelationships, database, setDatabase } =
    useDiagram();
  const { notes, setNotes } = useNotes();
  const { areas, setAreas } = useAreas();
  const { types, setTypes } = useTypes();
  const { enums, setEnums } = useEnums();
  const { setTasks } = useTasks();
  const { setTransform } = useTransform();
  const { setUndoStack, setRedoStack } = useUndoRedo();
  const { setSaveState } = useSaveState();
  const { layout } = useLayout();
  const [uncontrolledTitle, setUncontrolledTitle] = useState(title);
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
  const [saveAsTitle, setSaveAsTitle] = useState(title);

  const overwriteDiagram = () => {
    setTables(importData.tables);
    setRelationships(importData.relationships);
    setAreas(importData.subjectAreas ?? []);
    setNotes(importData.notes ?? []);
    if (importData.title) {
      setTitle(importData.title);
    }
    // `ensureEnumIds`/`ensureTypeIds` MINT ids, so they run once and the same
    // arrays feed both the setter and the DOC op below.
    let nextEnums = enums;
    let nextTypes = types;
    if (databases[database].hasEnums && importData.enums) {
      nextEnums = ensureEnumIds(importData.enums);
      setEnums(nextEnums);
    }
    if (databases[database].hasTypes && importData.types) {
      nextTypes = ensureTypeIds(importData.types);
      setTypes(nextTypes);
    }
    submitDocument({
      database,
      tables: importData.tables,
      relationships: importData.relationships,
      areas: importData.subjectAreas ?? [],
      notes: importData.notes ?? [],
      enums: nextEnums,
      types: nextTypes,
    });
  };

  const loadDiagram = async (id) => {
    await db.diagrams
      .get(id)
      .then((diagram) => {
        if (diagram) {
          // THE GATE IS RE-CHECKED HERE, AFTER THE AWAIT.
          //
          // The entry point already refused to start this swap while the tab
          // is read-only, but Dexie sits between that check and the setters
          // below, and the socket can drop inside that window. A swap that
          // proceeds then HALF-APPLIES: the guarded setters (`setTables` and
          // friends) become silent no-ops while `setDiagramId`, `setTitle`,
          // `setTransform` and `window.name` — plain state no gate touches —
          // still land. The editor ends up holding this diagram's identity
          // with the previous diagram's content, and the next autosave writes
          // that content into this row. See ../../../sync/editGuard.js
          // ("Document SWAPS are BLOCKED UPSTREAM"): the module-level
          // predicate is what has to be asked, because `layout.readOnly` is
          // React state this closure may be holding a stale copy of.
          if (!canEdit()) {
            Toast.error(t("read_only_no_swap"));
            return;
          }
          const dbType = diagram.database || DB.GENERIC;
          setDatabase(dbType);
          setDiagramId(diagram.id);
          setTitle(diagram.name);
          setTables(diagram.tables);
          setRelationships(diagram.references);
          setAreas(diagram.areas);
          setNotes(diagram.notes);
          setTasks(diagram.todos ?? []);
          setGistId(diagram.gistId ?? "");
          // Per-document state that autosave writes back on every tick, so it
          // has to be swapped with the document rather than left pointing at
          // the outgoing one — a stale value makes `?shareId=` resolve to the
          // wrong row (see Workspace's `db.diagrams.get({ loadedFromGistId })`).
          setLoadedFromGistId(diagram.loadedFromGistId ?? "");
          setTransform({
            pan: diagram.pan,
            zoom: diagram.zoom,
          });
          setUndoStack([]);
          setRedoStack([]);
          // `ensureTypeIds`/`ensureEnumIds` MINT ids, so they run once and the
          // same arrays feed both the setter and the DOC op below. A target
          // database WITHOUT enum/type support gets empty arrays rather than
          // the outgoing diagram's: falling through to the context values used
          // to ship the previous diagram's enums in the DOC op, so the backend
          // - and every MCP read of it - kept reporting entities the
          // swapped-in diagram never had.
          const nextTypes = databases[dbType].hasTypes ? ensureTypeIds(diagram.types) : [];
          const nextEnums = databases[dbType].hasEnums ? ensureEnumIds(diagram.enums) : [];
          setTypes(nextTypes);
          setEnums(nextEnums);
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
          setSaveState(State.SAVING);
        } else {
          window.name = "";
          Toast.error(t("didnt_find_diagram"));
        }
      })
      .catch((error) => {
        console.log(error);
        Toast.error(t("didnt_find_diagram"));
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
      const diagramData = importSQL(ast, database === DB.GENERIC ? importDb : database, database);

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
        if (databases[database].hasTypes) {
          nextTypes = ensureTypeIds(diagramData.types);
          setTypes(nextTypes);
        }
        if (databases[database].hasEnums) {
          nextEnums = ensureEnumIds(diagramData.enums);
          setEnums(nextEnums);
        }
        setTransform((prev) => ({ ...prev, pan: { x: 0, y: 0 } }));
        nextNotes = [];
        nextAreas = [];
        setNotes(nextNotes);
        setAreas(nextAreas);
      } else {
        nextTables = [...tables, ...diagramData.tables];
        nextRelationships = [...relationships, ...diagramData.relationships].map((r, i) => ({
          ...r,
          id: i,
        }));
        setTables((prev) => [...prev, ...diagramData.tables]);
        setRelationships((prev) =>
          [...prev, ...diagramData.relationships].map((r, i) => ({
            ...r,
            id: i,
          })),
        );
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

  /**
   * A new diagram is minted in Dexie and then OPENED, rather than handed to a
   * fresh tab as `window.name = "lt <id>"`. A second tab would kick this one
   * off the remote-control socket and then adopt the backend's existing
   * diagram, so "new" showed the old chart in a new window.
   *
   * Going through `loadDiagram` is what keeps it a single document swap: it is
   * the one path that ships the swapped-in document to the backend, clears the
   * undo/redo stacks and rewrites `window.name`. The OUTGOING diagram is left
   * in Dexie untouched — autosave has been writing it all along — so it stays
   * reachable from Open, exactly as it does when Open swaps documents.
   *
   * Template id 0 (the modal's "Blank" tile) and the unselected -1 both mean
   * blank; `db.templates` ids start at 1.
   *
   * `blankDatabase` only reaches a blank diagram — a template carries its own
   * dialect, which is why the modal hides the picker while one is selected.
   *
   * `db.diagrams.add` below mints a fresh row with the newest `lastModified`,
   * so a fresh tab would boot straight into it (`Workspace.jsx` loads
   * `orderBy("lastModified").last()`) if it were left behind empty. The gate
   * is therefore checked TWICE before `loadDiagram` ever runs:
   *  1. Before `add`, after the `templates.get` await (a read, so nothing to
   *     clean up if it bails here — no row exists yet).
   *  2. After `add` resolves, because that await reopens the same
   *     drop-the-socket-mid-await window the first check just closed. This
   *     time the row DOES exist, so bailing deletes it — purely local
   *     IndexedDB cleanup, not a synced or gated action.
   * `loadDiagram` re-checks a third time after its own Dexie await (~line
   * 152), for the same reason — see the comment there. That check is not
   * covered by the cleanup above (it fires after this function has already
   * handed off), so it stays the cheap, already-accepted half of the trade:
   * an orphan row, visible from Open, empty, harmless.
   */
  const createNewDiagram = async (templateId, blankDatabase) => {
    const template = templateId > 0 ? await db.templates.get(templateId) : null;
    if (!canEdit()) {
      Toast.error(t("read_only_no_swap"));
      return;
    }
    const newId = await db.diagrams.add(newDiagramRecord(template, blankDatabase));
    if (!canEdit()) {
      // The row above was just minted by this same function — deleting it
      // is purely local cleanup, not a synced or gated action.
      await db.diagrams.delete(newId);
      Toast.error(t("read_only_no_swap"));
      return;
    }
    await loadDiagram(newId);
  };

  const getModalOnOk = async () => {
    switch (modal) {
      case MODAL.IMG:
        saveAs(exportData.data, `${exportData.filename}.${exportData.extension}`);
        return;
      case MODAL.CODE: {
        const blob = new Blob([exportData.data], {
          type: "application/json",
        });
        saveAs(blob, `${exportData.filename}.${exportData.extension}`);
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
        loadDiagram(selectedDiagramId);
        setModal(MODAL.NONE);
        return;
      case MODAL.RENAME:
        setTitle(uncontrolledTitle);
        setModal(MODAL.NONE);
        return;
      case MODAL.SAVEAS:
        setTitle(saveAsTitle);
        setModal(MODAL.NONE);
        return;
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
          <Input placeholder={t("name")} value={saveAsTitle} onChange={(v) => setSaveAsTitle(v)} />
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
      }}
      onCancel={() => {
        if (modal === MODAL.RENAME) setUncontrolledTitle(title);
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
          (modal === MODAL.RENAME && title === "") ||
          ((modal === MODAL.IMG || modal === MODAL.CODE) && !exportData.data) ||
          (modal === MODAL.SAVEAS && saveAsTitle === "") ||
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
