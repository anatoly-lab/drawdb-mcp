import { useCallback, useEffect, useState, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button, Spin, Steps, Tag, Toast } from "@douyinfe/semi-ui";
import { IconPlus } from "@douyinfe/semi-icons";
import {
  create,
  getCommitsWithFile,
  getVersion,
  patch,
  get,
  VERSION_FILENAME,
} from "../../../api/gists";
import _ from "lodash";
import { DateTime } from "luxon";
import {
  useAreas,
  useDiagram,
  useDiagramIds,
  useEnums,
  useLayout,
  useNotes,
  useTransform,
  useTypes,
} from "../../../hooks";
import { databases } from "../../../data/databases";
import { reIndex } from "../../../data/newDiagram";
import { loadCache, saveCache } from "../../../utils/cache";
import { submitDocument } from "../../../sync/ops";
import { resolveEnumsTypes } from "../../../utils/enumsTypes";
import { warnDroppedRelationships } from "../../../utils/importWarnings";
import { normalizeDiagramIds } from "../../../utils/normalizeIds";
import { useSyncReadOnly } from "../../../sync/useSyncStatus";

const LIMIT = 10;

export default function Versions({ open, title, setTitle }) {
  const { gistId, setGistId, version, setVersion } = useDiagramIds();
  const { areas, setAreas } = useAreas();
  const { setLayout } = useLayout();
  const { database, tables, relationships, setTables, setRelationships } = useDiagram();
  const { notes, setNotes } = useNotes();
  const { types, setTypes } = useTypes();
  const { enums, setEnums } = useEnums();
  const { transform } = useTransform();
  /**
   * `useSyncReadOnly`, NOT `layout.readOnly`: viewing a version SETS
   * `layout.readOnly`, so keying on it would make the revision list
   * un-clickable the moment you opened the first revision.
   *
   * Loading a version is a document swap, and a swap while out of sync is not
   * merely half-applied - `loadVersion` also `submitDocument`s, which would
   * push a historical revision onto the AUTHORITATIVE backend the moment the
   * transport came back. Blocked, not guarded; see ../../../sync/editGuard.js.
   */
  const syncReadOnly = useSyncReadOnly();
  const { t, i18n } = useTranslation();
  const [isLoading, setIsLoading] = useState(false);
  const [versions, setVersions] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [cursor, setCursor] = useState(null);
  const [isRecording, setIsRecording] = useState(false);
  const [loadingVersion, setLoadingVersion] = useState(null);

  // The version cache is a mutable container kept across renders, so it lives
  // in a ref (lazily seeded from localStorage once) rather than a memo: refs
  // are explicitly meant to be mutated in place, memo return values are not.
  const cacheRef = useRef(null);
  if (cacheRef.current === null) {
    cacheRef.current = loadCache();
  }

  const diagramToString = useCallback(() => {
    return JSON.stringify({
      title,
      tables,
      relationships: relationships,
      notes: notes,
      subjectAreas: areas,
      database: database,
      ...(databases[database].hasTypes && { types: types }),
      ...(databases[database].hasEnums && { enums: enums }),
      transform: transform,
    });
  }, [areas, notes, tables, relationships, database, title, enums, types, transform]);

  const currentStep = useMemo(() => {
    if (!version) return 0;
    return versions.findIndex((v) => v.version === version);
  }, [version, versions]);

  const loadVersion = useCallback(
    async (sha) => {
      try {
        setLoadingVersion(sha);
        const version = await getVersion(gistId, sha);
        setVersion(sha);
        setLayout((prev) => ({ ...prev, readOnly: true }));

        if (!version.data.files[VERSION_FILENAME]) {
          return;
        }

        const content = version.data.files[VERSION_FILENAME].content;
        const parsedDiagram = JSON.parse(content);

        // ID NORMALISATION, BACK-FILL MODE — the same rule as every other
        // whole-document load, and this was the last one missing it. A revision is
        // a GIST written by whatever build recorded it, so it can carry the
        // pre-nanoid id model exactly like a legacy Dexie row can; and this path
        // `submitDocument`s, so a numeric id here is one the backend re-mints on
        // commit, leaving the two sides holding different ids for the same tables.
        // The user's next edit is then rejected and the repair pull replaces the
        // revision they just opened. See ../../../utils/normalizeIds.js.
        //
        // BACK-FILL, not re-issue: a revision recorded by a current build already
        // carries the ids this diagram's history is written in, and viewing it is
        // not forking it.
        //
        // NO `coerceDatabase` HERE, unlike the loads in Workspace.jsx: this path
        // deliberately keys off the CURRENT `database` (a revision is a past state
        // of THIS diagram) and never reads the revision's own, so there is no
        // untrusted dialect to coerce.
        const {
          tables: nextTables,
          relationships: nextRelationships,
          droppedRelationships,
        } = normalizeDiagramIds({
          tables: parsedDiagram.tables,
          relationships: parsedDiagram.relationships,
        });
        warnDroppedRelationships(droppedRelationships);
        // AREAS AND NOTES ARE RE-INDEXED for the same "this is an arbitrary blob"
        // reason: a revision is a GIST, and their `id` IS their array index — ids
        // `[0, 2, 5]` are read as three entities at 0..2 whose `id` fields lie, so
        // `deleteArea`/`updateArea` (which do `areas[id]`) address the wrong one.
        // Also covers the `?? []` these two reads were missing. See
        // ../../../data/newDiagram.js.
        const nextAreas = reIndex(parsedDiagram.subjectAreas);
        const nextNotes = reIndex(parsedDiagram.notes);

        setTables(nextTables);
        setRelationships(nextRelationships);
        setAreas(nextAreas);
        setNotes(nextNotes);
        setTitle(parsedDiagram.title);

        // Same rule as every other whole-document load
        // (../../../utils/enumsTypes.js), keyed off the CURRENT `database` as
        // this whole block is — a revision is a past state of THIS diagram, so
        // its dialect is not in question. The empty half matters here too: this
        // path `submitDocument`s, so falling through to the values the tab
        // happens to hold would put entities the revision never had into the
        // diagram of record.
        const { enums: nextEnums, types: nextTypes } = resolveEnumsTypes(database, parsedDiagram);
        setTypes(nextTypes);
        setEnums(nextEnums);

        submitDocument({
          database,
          tables: nextTables,
          relationships: nextRelationships,
          areas: nextAreas,
          notes: nextNotes,
          enums: nextEnums,
          types: nextTypes,
        });
      } catch {
        Toast.error(t("failed_to_load_diagram"));
      } finally {
        setLoadingVersion(null);
      }
    },
    [
      t,
      gistId,
      setTables,
      setRelationships,
      setAreas,
      setVersion,
      setLayout,
      database,
      setNotes,
      setTypes,
      setEnums,
      setTitle,
    ],
  );

  const getRevisions = useCallback(
    async (cursorParam) => {
      if (!gistId) return;

      const cached = cacheRef.current[gistId];
      if (cached && !cursorParam) {
        // Hydrate from the local cache on a resolved-promise callback rather
        // than synchronously: this keeps every state update in a deferred
        // callback (the load-from-source pattern) instead of firing setState
        // straight inside an effect body.
        return Promise.resolve().then(() => {
          setVersions(cached.versions);
          setCursor(cached.cursor);
          setHasMore(cached.hasMore);
          setIsLoading(false);
        });
      }

      // State updates run inside the promise's .then()/.catch() callbacks so
      // they read as deferred external-sync callbacks (no setState fires
      // synchronously in the effect body that calls this).
      return Promise.resolve()
        .then(() => {
          setIsLoading(true);
          return getCommitsWithFile(gistId, VERSION_FILENAME, LIMIT, cursorParam);
        })
        .then((res) => {
          const newVersions = cursorParam ? [...versions, ...res.data] : res.data;

          setVersions(newVersions);
          setHasMore(res.pagination.hasMore);
          setCursor(res.pagination.cursor);

          cacheRef.current[gistId] = {
            versions: newVersions,
            cursor: res.pagination.cursor,
            hasMore: res.pagination.hasMore,
          };
          saveCache(cacheRef.current);
        })
        .catch(() => {
          Toast.error(t("oops_smth_went_wrong"));
        })
        .finally(() => {
          setIsLoading(false);
        });
    },
    [gistId, versions, t, cacheRef],
  );

  const hasDiagramChanged = async () => {
    if (!gistId) return true;

    const previousVersion = await get(gistId);

    if (!previousVersion.data.files[VERSION_FILENAME]) {
      return true;
    }

    const previousDiagram = JSON.parse(previousVersion.data.files[VERSION_FILENAME]?.content);
    const currentDiagram = {
      title,
      tables,
      relationships: relationships,
      notes: notes,
      subjectAreas: areas,
      database: database,
      ...(databases[database].hasTypes && { types: types }),
      ...(databases[database].hasEnums && { enums: enums }),
      transform: transform,
    };

    return !_.isEqual(previousDiagram, currentDiagram);
  };

  const recordVersion = async () => {
    try {
      setIsRecording(true);
      const hasChanges = await hasDiagramChanged();
      if (!hasChanges) {
        Toast.info(t("no_changes_to_record"));
        return;
      }
      if (gistId) {
        await patch(gistId, VERSION_FILENAME, diagramToString());
      } else {
        const id = await create(VERSION_FILENAME, diagramToString());
        setGistId(id);
      }

      delete cacheRef.current[gistId];
      saveCache(cacheRef.current);

      await getRevisions();
    } catch {
      Toast.error(t("failed_to_record_version"));
    } finally {
      setIsRecording(false);
    }
  };

  useEffect(() => {
    if (gistId && open) {
      getRevisions();
    }
  }, [gistId, open, getRevisions]);

  return (
    <div className="mx-5 relative h-full">
      <div className="sticky top-0 z-10 sidesheet-theme pb-2">
        <Button
          block
          icon={isRecording ? <Spin /> : <IconPlus />}
          disabled={isLoading || isRecording}
          onClick={recordVersion}
        >
          {t("record_version")}
        </Button>
      </div>

      {(!gistId || !versions.length) && !isLoading && (
        <div className="my-3">{t("no_saved_versions")}</div>
      )}
      {gistId && (
        <div className="my-3 overflow-y-auto">
          <Steps direction="vertical" type="basic" current={currentStep}>
            {versions.map((r) => (
              <Steps.Step
                key={r.version}
                onClick={syncReadOnly ? undefined : () => loadVersion(r.version)}
                className={syncReadOnly ? "opacity-50 cursor-not-allowed" : "group"}
                title={
                  <div className="flex justify-between items-center w-full">
                    <Tag>{r.version.substring(0, 7)}</Tag>
                    {!syncReadOnly && (
                      <span className="text-xs hidden group-hover:inline-block">
                        {t("click_to_view")}
                      </span>
                    )}
                  </div>
                }
                description={`${t("commited_at")} ${DateTime.fromISO(r.committed_at)
                  .setLocale(i18n.language)
                  .toLocaleString(DateTime.DATETIME_MED)}`}
                icon={
                  r.version === loadingVersion ? (
                    <Spin size="small" />
                  ) : (
                    <i className="text-sm fa-solid fa-asterisk ms-1" />
                  )
                }
              />
            ))}
          </Steps>
        </div>
      )}
      {isLoading && !isRecording && (
        <div className="text-blue-500 text-center my-3">
          <Spin size="middle" />
          <div>{t("loading")}</div>
        </div>
      )}
      {hasMore && !isLoading && (
        <div className="text-center">
          <Button onClick={() => getRevisions(cursor)}>{t("load_more")}</Button>
        </div>
      )}
    </div>
  );
}
