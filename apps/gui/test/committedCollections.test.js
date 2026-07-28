import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  deriveCommittedCollection,
  readCommittedCollection,
  resetCommittedCollections,
  syncCommittedCollection,
  syncCommittedDocument,
} from "../src/sync/committedCollections";
import { onError, reset, setTransport, submitOp } from "../src/sync/opQueue";
import { submitDerivedCollection, submitDocument } from "../src/sync/ops";

beforeEach(() => {
  resetCommittedCollections();
  reset();
});

afterEach(() => {
  setTransport(null);
  reset();
  resetCommittedCollections();
});

describe("committedCollections", () => {
  it("starts empty and mirrors whatever a provider commits", () => {
    expect(readCommittedCollection("tables")).toEqual([]);
    syncCommittedCollection("tables", [{ id: "t1" }]);
    expect(readCommittedCollection("tables")).toEqual([{ id: "t1" }]);
  });

  it("treats a nullish commit as empty (legacy Dexie records lack keys)", () => {
    syncCommittedCollection("enums", undefined);
    expect(readCommittedCollection("enums")).toEqual([]);
  });

  it("CHAINS consecutive derivations inside one tick", () => {
    // The whole point: two restores in one React tick must compose, because
    // React state has not moved between them.
    syncCommittedCollection("relationships", [{ id: "r0" }]);
    deriveCommittedCollection("relationships", (prev) => [{ id: "r1" }, ...prev]);
    deriveCommittedCollection("relationships", (prev) => [{ id: "r2" }, ...prev]);
    expect(readCommittedCollection("relationships").map((r) => r.id)).toEqual(["r2", "r1", "r0"]);
  });

  it("re-bases on the next commit, so a divergence cannot persist", () => {
    deriveCommittedCollection("areas", () => [{ id: 0 }, { id: 1 }]);
    syncCommittedCollection("areas", [{ id: 0 }]);
    expect(readCommittedCollection("areas")).toEqual([{ id: 0 }]);
  });

  it("syncCommittedDocument re-bases every collection at once", () => {
    syncCommittedCollection("tables", [{ id: "t1" }]);
    syncCommittedDocument({ tables: [{ id: "t9" }], notes: [{ id: 0 }] });
    expect(readCommittedCollection("tables")).toEqual([{ id: "t9" }]);
    expect(readCommittedCollection("notes")).toEqual([{ id: 0 }]);
    expect(readCommittedCollection("types")).toEqual([]);
  });
});

describe("submitDerivedCollection (the regression this fixes)", () => {
  let sent;
  let unsubscribe;

  beforeEach(() => {
    sent = [];
    setTransport({
      submitOp: ({ op }) => {
        sent.push(op);
        return Promise.resolve({ generation: sent.length });
      },
    });
    unsubscribe = onError(() => {});
  });

  afterEach(() => unsubscribe());

  it("ships each restore built on the previous one, not on the same snapshot", async () => {
    // Undo-of-delete-table: `addRelationship(x, false)` per cascaded
    // relationship, all inside one tick. With a render-snapshot SET the
    // backend saw only the LAST one - and silently, since a stale-but-
    // well-formed SET is accepted and never triggers a repair.
    syncCommittedCollection("relationships", []);
    const restore = (r) => (prev) => {
      const temp = prev.slice();
      temp.splice(0, 0, r);
      return temp;
    };
    submitDerivedCollection("relationships", restore({ id: "r1" }));
    submitDerivedCollection("relationships", restore({ id: "r2" }));

    await new Promise((resolve) => setTimeout(resolve, 250));

    expect(sent).toHaveLength(2);
    expect(sent[1].diagram.relationships.map((r) => r.id)).toEqual(["r2", "r1"]);
    expect(sent[1].clearCurrent).toBe(false);
  });

  it("submitDocument re-bases the chain so later SETs build on the DOC", async () => {
    submitDocument({ database: "postgresql", tables: [{ id: "t1" }] });
    submitDerivedCollection("tables", (prev) => [...prev, { id: "t2" }]);

    await new Promise((resolve) => setTimeout(resolve, 250));

    expect(sent[0].clearCurrent).toBe(true);
    expect(sent[1].diagram.tables.map((t) => t.id)).toEqual(["t1", "t2"]);
  });

  it("leaves a plain submitOp out of the chain (documented limit)", async () => {
    syncCommittedCollection("tables", [{ id: "t1" }]);
    submitOp({ type: "addTable", data: { id: "t2" } });
    // The entity op does NOT advance the mirror; a SET in the same tick still
    // derives from the last COMMITTED value. The commit re-sync repairs it on
    // the next render, and no current flow mixes the two in one tick.
    submitDerivedCollection("tables", (prev) => prev.map((t) => ({ ...t, name: "x" })));

    await new Promise((resolve) => setTimeout(resolve, 250));

    expect(sent[1].diagram.tables.map((t) => t.id)).toEqual(["t1"]);
  });
});
