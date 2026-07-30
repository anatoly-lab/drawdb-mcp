// THE COMMIT INVARIANT: no committed state may violate the schema the
// remote-control contract serialises.
//
// WHY THIS FILE EXISTS. The op vocabulary is not uniformly strict: the
// `importDiagram` payload is `diagramImportSchema` — seven optional arrays of
// `z.looseObject({})` — because it must keep accepting legacy and hand-written
// diagrams. So one import op (the `import_diagram` MCP tool, or the GUI's DOC
// submit) used to be able to commit entities the STRICT entity schemas reject.
// The state kept serving in-process, but every read that crosses the socket
// failed ORPC's OUTPUT validation server-side: `pullDiagram` threw,
// `openDiagram`'s pull verdict threw, and the GUI's repair path (pull after a
// rejected op) threw too — a bricked store that no reconnect could recover.
//
// The tests below pin both halves of the fix: hostile/legacy payloads are
// REFUSED with a `VALIDATION` `DiagramCoreError` and change nothing, while every
// legitimate document and every ordinary op still commits — and whatever is
// committed is provably serialisable by the contract (`diagramSchema` below is
// the CONTRACT's copy, imported from the other package on purpose).

import { describe, expect, it } from "vitest";
import {
  createEmptyState,
  DB,
  DiagramCoreError,
  diagramStateSchema,
} from "@drawdb-mcp/diagram-core";
import type { DrawDBTable, Op } from "@drawdb-mcp/diagram-core";
import { diagramSchema } from "@drawdb-mcp/remote-control-contract";

import type { DiagramStateService } from "../../src/diagram-state/diagram-state.service";
import { pullDiagram } from "../../src/remote-control";
import { field, FakeStore, makeService, seqIds, table } from "./helpers";

/**
 * A realistic full document, shaped exactly like the GUI's DOC submit
 * (`apps/gui/src/sync/ops.js` -> `submitDocument`): all seven keys, every
 * collection non-empty, and the extra keys the GUI's contexts carry that the
 * backend never sets (`size`, `unsigned`, `locked`, note `color`/`width`/
 * `height`, table `indices`, a root-level `pan`). The loose entity schemas keep
 * all of them, so a document like this must sail through untouched.
 */
function guiDocument() {
  return {
    database: DB.POSTGRES,
    tables: [
      {
        id: "tbl_users",
        name: "users",
        x: 100,
        y: 120,
        locked: false,
        color: "#175e7a",
        comment: "app users",
        indices: [{ id: "idx_email", name: "users_email_idx", fields: ["email"], unique: true }],
        fields: [
          {
            id: "fld_id",
            name: "id",
            type: "SERIAL",
            primary: true,
            unique: true,
            notNull: true,
            increment: true,
            default: "",
            check: "",
            comment: "",
          },
          {
            id: "fld_email",
            name: "email",
            type: "VARCHAR",
            primary: false,
            unique: true,
            notNull: true,
            increment: false,
            default: "",
            check: "",
            comment: "login",
            size: 255,
            unsigned: false,
          },
          {
            id: "fld_role",
            name: "role",
            type: "user_role",
            primary: false,
            unique: false,
            notNull: true,
            increment: false,
            default: "member",
            check: "",
            comment: "",
          },
        ],
      },
      {
        id: "tbl_posts",
        name: "posts",
        x: 520,
        y: 120,
        color: "#b2f2bb",
        comment: "",
        indices: [],
        fields: [
          {
            id: "fld_post_id",
            name: "id",
            type: "SERIAL",
            primary: true,
            unique: true,
            notNull: true,
            increment: true,
            default: "",
            check: "",
            comment: "",
          },
          {
            id: "fld_post_author",
            name: "author_id",
            type: "INT",
            primary: false,
            unique: false,
            notNull: true,
            increment: false,
            default: "",
            check: "",
            comment: "",
          },
        ],
      },
    ],
    relationships: [
      {
        id: "rel_posts_author",
        name: "fk_posts_author",
        startTableId: "tbl_posts",
        startFieldId: "fld_post_author",
        endTableId: "tbl_users",
        endFieldId: "fld_id",
        cardinality: "many_to_one" as const,
        updateConstraint: "No action" as const,
        deleteConstraint: "Cascade" as const,
      },
    ],
    // Areas and notes keep NUMERIC array-index ids on both sides of the wire.
    areas: [
      {
        id: 0,
        name: "auth",
        x: 60,
        y: 60,
        width: 400,
        height: 320,
        color: "#ffd8a8",
        locked: false,
      },
    ],
    notes: [
      {
        id: 0,
        title: "todo",
        content: "add soft deletes",
        x: 900,
        y: 80,
        color: "#fcf7ac",
        width: 180,
        height: 88,
        locked: false,
      },
    ],
    enums: [{ id: "enm_role", name: "user_role", values: ["admin", "member"] }],
    types: [
      {
        id: "typ_address",
        name: "address",
        fields: [
          { id: "tf_city", name: "city", type: "VARCHAR", size: 120 },
          { id: "tf_zip", name: "zip", type: "VARCHAR" },
        ],
        comment: "postal address",
      },
    ],
    // Unknown ROOT key: the schema is loose, so it survives.
    pan: { x: -40, y: 12 },
  };
}

/**
 * The property the invariant is FOR: whatever is committed can be handed to the
 * GUI. `diagramSchema` is the contract's own schema — the one ORPC runs as
 * OUTPUT validation on `pullDiagram` — so a pass here is a pull that will not
 * throw.
 */
function expectPullable(state: unknown) {
  const parsed = diagramSchema.safeParse(state);
  const detail = parsed.success
    ? ""
    : parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
  expect(detail).toBe("");
}

/** `apply` one op and re-check the invariant, so a failure names the step. */
async function applyPullable(service: DiagramStateService, op: Op): Promise<unknown> {
  const result = await service.apply(op);
  expectPullable(service.getState());
  return result;
}

describe("commit invariant: the schema being enforced", () => {
  it("is the SAME schema object the contract serialises pullDiagram with", () => {
    // The whole invariant rests on this identity. If the two ever became
    // separate-but-similar schemas, the service could keep passing its own
    // check while ORPC's OUTPUT validation rejected the state on the way to the
    // GUI — the bricked store would be back, and every test in this file would
    // still be green, because they would all be asking the wrong schema.
    expect(diagramStateSchema).toBe(diagramSchema);
  });
});

describe("commit invariant: loose importDiagram payloads", () => {
  it("REJECTS an import the reducer cannot repair, changing nothing", async () => {
    // WHAT IS LEFT TO REJECT. Legacy NUMERIC ids used to be the canonical
    // offender here; `applyImportDiagram` now re-mints them (see the next test),
    // so the invariant's remaining job is everything normalisation deliberately
    // does not touch: a table whose `fields` is not an array at all (a `null`
    // the reducer passes through ON PURPOSE, so the failure is reported here
    // instead of as a `TypeError` inside the reducer) and the index-addressed
    // areas/notes, whose ids are never re-minted because they ARE the index.
    const store = new FakeStore();
    const service = await makeService(store, seqIds());
    const created = (await service.apply({ type: "addTable", data: null })) as DrawDBTable;
    const committed = service.getState();

    const failure = await service
      .apply({
        type: "importDiagram",
        diagram: {
          database: DB.POSTGRES,
          tables: [
            {
              id: "tbl",
              name: "legacy",
              x: 0,
              y: 0,
              fields: null,
              comment: "",
              indices: [],
              color: "#fff",
            },
          ],
        },
        clearCurrent: true,
      })
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(DiagramCoreError);
    expect(failure).toMatchObject({ code: "VALIDATION" });
    expect((failure as DiagramCoreError).message).toContain("tables.0.fields");
    // State, store, generation and session are exactly as they were: the
    // validation runs BEFORE `store.save`.
    expect(service.getState()).toBe(committed);
    expect(service.getState().tables.map((t) => t.id)).toEqual([created.id]);
    expect(service.getGeneration()).toBe(1);
    expect(store.entered).toBe(1); // only the addTable save
    expectPullable(service.getState());
  });

  it("NORMALISES a legacy numeric-id import instead of rejecting it", async () => {
    // The bundled fix: the payload that used to brick the store (seeded
    // templates, old IndexedDB rows, any pre-nanoid export) now COMMITS, because
    // the reducer re-mints every non-string id and re-points the relationship
    // endpoints at the new ones. Note the two field ids are BOTH `0` — legacy
    // field ids restart per table, which is why the mapping is keyed on the
    // (table, field) pair.
    const store = new FakeStore();
    const service = await makeService(store, seqIds());

    await service.apply({
      type: "importDiagram",
      diagram: {
        database: DB.POSTGRES,
        tables: [
          {
            id: 0,
            name: "users",
            x: 0,
            y: 0,
            comment: "",
            indices: [],
            color: "#fff",
            fields: [
              {
                id: 0,
                name: "id",
                type: "INT",
                primary: true,
                unique: true,
                notNull: true,
                increment: true,
                default: "",
                check: "",
                comment: "",
              },
            ],
          },
          {
            id: 1,
            name: "posts",
            x: 0,
            y: 0,
            comment: "",
            indices: [],
            color: "#fff",
            fields: [
              {
                id: 0,
                name: "user_id",
                type: "INT",
                primary: false,
                unique: false,
                notNull: true,
                increment: false,
                default: "",
                check: "",
                comment: "",
              },
            ],
          },
        ],
        relationships: [
          {
            id: 0,
            name: "fk_posts_user",
            startTableId: 1,
            startFieldId: 0,
            endTableId: 0,
            endFieldId: 0,
            cardinality: "many_to_one",
            updateConstraint: "No action",
            deleteConstraint: "No action",
          },
        ],
      },
      clearCurrent: true,
    });

    const state = service.getState();
    // Every id is a string now, and the two same-numbered field ids became
    // DIFFERENT nanoids.
    const [users, posts] = state.tables;
    expect(typeof users?.id).toBe("string");
    expect(users?.fields[0]?.id).not.toBe(posts?.fields[0]?.id);
    // The relationship survived, re-pointed at the re-minted ids — the part a
    // flat "stringify every id" fix would have got wrong.
    expect(state.relationships).toHaveLength(1);
    expect(state.relationships[0]).toMatchObject({
      startTableId: posts!.id,
      startFieldId: posts!.fields[0]!.id,
      endTableId: users!.id,
      endFieldId: users!.fields[0]!.id,
    });
    // Committed for real, and serialisable to the GUI.
    expect(service.getGeneration()).toBe(1);
    expect(store.saves).toHaveLength(1);
    expectPullable(state);
  });

  it("names every offending entity, not just the first", async () => {
    const service = await makeService(new FakeStore(), seqIds());

    const failure = (await service
      .apply({
        type: "importDiagram",
        diagram: {
          // Areas/notes are the mirror-image mistake: STRING ids where the
          // entity schemas require the numeric array index.
          areas: [{ id: "0", name: "a", x: 0, y: 0, width: 1, height: 1, color: "#fff" }],
          notes: [{ id: "0", title: "n", content: "", x: 0, y: 0 }],
        },
        clearCurrent: true,
      })
      .catch((e: unknown) => e)) as DiagramCoreError;

    expect(failure.message).toContain("areas.0.id");
    expect(failure.message).toContain("notes.0.id");
    // The zod issues ride along for machine consumers, with their PATHS intact
    // (array indices as numbers, not the dotted string the message renders) —
    // that structure is the part a programmatic consumer can act on.
    const paths = (failure.details as { path: (string | number)[] }[]).map((i) => i.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        ["areas", 0, "id"],
        ["notes", 0, "id"],
      ]),
    );
  });

  it("CAPS the message at 10 issues while keeping every issue in `details`", async () => {
    // A wrong-shaped document is wrong PER ENTITY, so a legacy 200-table import
    // produces thousands of issues. Uncapped, the joined message would be
    // hundreds of KB going over the socket, into the warn log, and into an AI
    // assistant's context. `details` is where the exhaustive list belongs.
    const service = await makeService(new FakeStore(), seqIds());

    const failure = (await service
      .apply({
        type: "importDiagram",
        // 12 tables that are nothing BUT an id: the numeric id itself is
        // normalised away, so each one still contributes an issue per missing
        // required key.
        diagram: { tables: Array.from({ length: 12 }, (_, i) => ({ id: i })) },
        clearCurrent: true,
      })
      .catch((e: unknown) => e)) as DiagramCoreError;

    const issues = failure.details as unknown[];
    expect(issues.length).toBeGreaterThan(10);
    // "<summary>: " prefix, then exactly 10 issues plus the tally.
    const prefix = "Rejected write: the resulting diagram state is invalid: ";
    expect(failure.message.startsWith(prefix)).toBe(true);
    const segments = failure.message.slice(prefix.length).split("; ");
    expect(segments).toHaveLength(11);
    expect(segments.at(-1)).toBe(`… and ${issues.length - 10} more`);
    // Whichever key zod reports first, it is the FIRST table's — the cap keeps
    // the head of the list, not a sample.
    expect(segments[0]).toMatch(/^tables\.0\./);
    // Bounded, whatever the document's size.
    expect(failure.message.length).toBeLessThan(1000);
  });

  it("REJECTS a merge import that would corrupt one collection", async () => {
    // MERGE mode is the GUI's SET(collection) submit. It replaces only the keys
    // present, so the resulting state must still be checked as a WHOLE.
    //
    // NOTES, not enums, because `applyImportDiagram` now RESOLVES enums/types
    // against the dialect: on a `generic` diagram a malformed enum is silently
    // dropped (generic has no enums) and never reaches this check. Notes are
    // neither dialect-gated nor id-normalised, so they are the honest way to ask
    // "is the merged RESULT validated".
    const store = new FakeStore();
    const service = await makeService(store, seqIds());
    await service.apply({ type: "addTable", data: null });
    const committed = service.getState();

    await expect(
      service.apply({
        type: "importDiagram",
        diagram: { notes: [{ id: 0, title: "half a note" }] },
        clearCurrent: false,
      }),
    ).rejects.toMatchObject({ name: "DiagramCoreError", code: "VALIDATION" });

    expect(service.getState()).toBe(committed);
    expect(store.entered).toBe(1);
  });

  it("REJECTS a merge import of a malformed enum on a dialect that HAS enums", async () => {
    // The same question on the other side of the capability gate: with
    // PostgreSQL selected the enum is kept (ids back-filled) rather than
    // stripped, so a missing `values` is the invariant's to catch.
    const store = new FakeStore();
    const service = await makeService(store, seqIds());
    await service.apply({ type: "setDatabase", database: DB.POSTGRES });
    const committed = service.getState();

    await expect(
      service.apply({
        type: "importDiagram",
        diagram: { enums: [{ name: "no_values_key" }] },
        clearCurrent: false,
      }),
    ).rejects.toMatchObject({ name: "DiagramCoreError", code: "VALIDATION" });

    expect(service.getState()).toBe(committed);
    expect(store.entered).toBe(1);
  });

  it("ACCEPTS a realistic full GUI document, extra keys and all", async () => {
    const store = new FakeStore();
    const service = await makeService(store, seqIds());
    const document = guiDocument();

    await service.apply({ type: "importDiagram", diagram: document, clearCurrent: true });

    const state = service.getState();
    expect(state.tables.map((t) => t.id)).toEqual(["tbl_users", "tbl_posts"]);
    expect(state.relationships).toHaveLength(1);
    expect(state.areas[0]?.id).toBe(0);
    expect(state.notes[0]?.title).toBe("todo");
    expect(state.enums.map((e) => e.name)).toEqual(["user_role"]);
    expect(state.types[0]?.fields.map((f) => f.name)).toEqual(["city", "zip"]);
    // Extra keys the GUI carries survive (the entity schemas are loose).
    expect(state.tables[0]?.fields[1]).toMatchObject({ size: 255, unsigned: false });
    expect(state.tables[0]?.indices[0]).toMatchObject({ name: "users_email_idx" });
    expect(state.notes[0]).toMatchObject({ color: "#fcf7ac", width: 180 });
    // The payload's unknown ROOT key is NOT carried: `applyImportDiagram`
    // rebuilds the seven collections onto the CURRENT state. (An adopted
    // `openSession` keeps it — see the last test in this file.)
    expect(state).not.toHaveProperty("pan");
    // And it committed for real.
    expect(service.getGeneration()).toBe(1);
    expect(store.saves).toHaveLength(1);
    expectPullable(state);
  });

  it("ACCEPTS a bare document (missing collections default to empty)", async () => {
    // The looseness the import schema exists for: a legacy record with neither
    // enums nor types nor areas/notes.
    const service = await makeService(new FakeStore(), seqIds());

    await service.apply({
      type: "importDiagram",
      diagram: { database: DB.MYSQL, tables: [table("t1")] },
      clearCurrent: true,
    });

    expect(service.getState()).toMatchObject({ database: DB.MYSQL, notes: [], enums: [] });
    expectPullable(service.getState());
  });

  it("ACCEPTS an import whose enums/types arrive WITHOUT ids (back-filled, then valid)", async () => {
    // `ensureEnumIds` / `ensureTypeIds` mint the missing ids inside the
    // reducer, so validation sees the BACK-FILLED state — the invariant must
    // not fight the normalisation the op is supposed to do.
    //
    // POSTGRES IS LOAD-BEARING: enums/types are now resolved against the target
    // dialect, and the default `generic` has no enums, so on a generic diagram
    // there would be nothing left to have an id.
    const service = await makeService(new FakeStore(), seqIds());

    await service.apply({
      type: "importDiagram",
      diagram: {
        database: DB.POSTGRES,
        enums: [{ name: "status", values: ["on", "off"] }],
        types: [{ name: "point", fields: [{ name: "x", type: "INT" }] }],
      },
      clearCurrent: true,
    });

    // `resolveEnums` runs first (id1), then `resolveTypes` mints the type's own
    // id (id2) before its field's (id3). Nothing else in this payload consumes
    // the generator: there are no tables or relationships to re-id.
    expect(service.getState().enums[0]?.id).toBe("id1");
    expect(service.getState().types[0]?.id).toBe("id2");
    expect(service.getState().types[0]?.fields[0]?.id).toBe("id3");
    expectPullable(service.getState());
  });
});

describe("commit invariant: ordinary ops are unaffected", () => {
  it("runs a full add/update/delete sequence, pullable after EVERY step", async () => {
    // `applyPullable` re-checks the invariant after each op, so a regression
    // points at the op that broke it instead of at the end of the sequence.
    const store = new FakeStore();
    const service = await makeService(store, seqIds());

    await applyPullable(service, { type: "setDatabase", database: DB.POSTGRES });
    const users = (await applyPullable(service, { type: "addTable", data: null })) as DrawDBTable;
    const posts = (await applyPullable(service, { type: "addTable", data: null })) as DrawDBTable;
    await applyPullable(service, {
      type: "updateTable",
      id: users.id,
      updates: { name: "users" },
    });
    await applyPullable(service, {
      type: "addField",
      tableId: users.id,
      field: field("f_email", { name: "email", type: "VARCHAR" }),
    });
    await applyPullable(service, { type: "addArea", data: null });
    await applyPullable(service, { type: "addNote", data: null });
    await applyPullable(service, { type: "addEnum", data: null });
    await applyPullable(service, { type: "addType", data: null });
    await applyPullable(service, {
      type: "addRelationship",
      data: {
        id: "rel1",
        name: "fk",
        startTableId: posts.id,
        startFieldId: posts.fields[0]!.id,
        endTableId: users.id,
        endFieldId: users.fields[0]!.id,
        cardinality: "many_to_one",
        updateConstraint: "No action",
        deleteConstraint: "No action",
      },
    });

    expect(service.getGeneration()).toBe(10);
    expect(store.saves).toHaveLength(10);

    await applyPullable(service, { type: "deleteTable", id: posts.id });
    await applyPullable(service, { type: "deleteArea", id: "0" });
    await applyPullable(service, { type: "deleteNote", id: "0" });

    expect(service.getState()).toMatchObject({ areas: [], notes: [], relationships: [] });
    expect(service.getState().tables.map((t) => t.name)).toEqual(["users"]);
    expect(service.getGeneration()).toBe(13);
  });

  it("commits the REDUCER's object, not zod's rebuild of it", async () => {
    // The validation parse is a CHECK. Committing `parsed.data` instead would
    // hand back a structurally-equal COPY: the op's result would no longer be
    // the entity in the state, and successive states would stop sharing their
    // untouched collections.
    const store = new FakeStore();
    const service = await makeService(store, seqIds());

    const created = (await service.apply({ type: "addTable", data: null })) as DrawDBTable;
    const afterFirst = service.getState();
    await service.apply({ type: "addArea", data: null });

    expect(service.getState().tables.at(-1)).toBe(created);
    expect(service.getState().tables).toBe(afterFirst.tables); // untouched collection, shared
    expect(store.snapshot).toBe(service.getState());
  });

  it("keeps a rejected import from poisoning the ops queued behind it", async () => {
    // ID GAPS ARE EXPECTED HERE, AND IN ANY TEST THAT ASSERTS `seqIds` VALUES
    // AFTER A REJECTION. A refused write still RAN: the reducer minted whatever
    // ids its op needed before the state was checked, and those ids are burnt —
    // nothing rolls the generator back. So assert on the SHAPE of the surviving
    // state (as below) rather than on "the second table must be id2", or the
    // test breaks the day an op mints one more id than it does today.
    const store = new FakeStore();
    const service = await makeService(store, seqIds());

    const results = await Promise.allSettled([
      service.apply({ type: "addTable", data: null }),
      service.apply({
        type: "importDiagram",
        diagram: { tables: [{ id: 7 }] },
        clearCurrent: true,
      }),
      service.apply({ type: "addTable", data: null }),
    ]);

    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
    expect(service.getState().tables).toHaveLength(2);
    expect(service.getGeneration()).toBe(2);
    expectPullable(service.getState());
  });
});

describe("commit invariant: the other write paths", () => {
  it("still refuses a malformed replaceState / openSession candidate at the entry point", async () => {
    // Eager validation there is unchanged (it must not hold a queue slot); this
    // just pins that the two checks agree on the same schema.
    const store = new FakeStore();
    const service = await makeService(store, seqIds());

    await expect(
      service.replaceState({ ...createEmptyState(), notes: [{ id: "0" }] }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(
      service.openSession({ ...createEmptyState(), areas: [{ id: "0" }] }),
    ).rejects.toMatchObject({ code: "VALIDATION" });

    expect(store.entered).toBe(0);
    expect(service.hasSessionState()).toBe(false);
  });

  it("adopts a legitimate GUI document through openSession and can pull it back", async () => {
    const service = await makeService(new FakeStore(), seqIds());

    const outcome = await service.openSession(guiDocument());

    expect(outcome).toEqual({ mode: "adopted", generation: 1 });
    // The round trip the bricked store could not do.
    const pulled = pullDiagram(service);
    expect(pulled.generation).toBe(1);
    expectPullable(pulled.state);
    expect(diagramSchema.parse(pulled.state)).toMatchObject({ database: DB.POSTGRES });
    // Unlike the import op, an adopted candidate keeps its unknown root keys.
    expect(pulled.state).toMatchObject({ pan: { x: -40, y: 12 } });
  });
});
