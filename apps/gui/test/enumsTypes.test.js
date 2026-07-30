import { describe, expect, it } from "vitest";
import { DB } from "@drawdb-mcp/diagram-core";
import { resolveEnumsTypes } from "../src/utils/enumsTypes";

// One rule, six load paths (three in Workspace's own loads, the header's
// document swap, the two overwriting imports, and the version restore). What
// each of them needs pinned is the pair of decisions this function makes:
// does the TARGET database support the collection, and — if it does — are the
// ids stable enough to address over MCP.
//
// The empty half is the regression that keeps coming back: every call site used
// to fall through to the values the tab was already holding, which shipped the
// OUTGOING document's enums/types in the DOC op.
describe("resolveEnumsTypes", () => {
  const enums = [{ name: "status", values: ["a", "b"], id: "e1" }];
  const types = [{ name: "address", fields: [{ name: "city", type: "TEXT", id: "f1" }], id: "t1" }];

  describe("a database that SUPPORTS enums and types (postgresql)", () => {
    it("keeps both when the source carries them", () => {
      expect(resolveEnumsTypes(DB.POSTGRES, { enums, types })).toEqual({ enums, types });
    });

    it("still resolves to empty when the source carries neither", () => {
      // Legacy Dexie rows and hand-written JSON imports simply lack the keys.
      // `ensure*Ids` are nullish-safe, which is why no call site pre-checks.
      expect(resolveEnumsTypes(DB.POSTGRES, {})).toEqual({ enums: [], types: [] });
      expect(resolveEnumsTypes(DB.POSTGRES, { enums: null, types: undefined })).toEqual({
        enums: [],
        types: [],
      });
    });
  });

  describe("a database that does NOT support them (mysql)", () => {
    it("DROPS what the source carries", () => {
      expect(resolveEnumsTypes(DB.MYSQL, { enums, types })).toEqual({ enums: [], types: [] });
    });

    it("resolves to empty when the source carries nothing either", () => {
      expect(resolveEnumsTypes(DB.MYSQL, {})).toEqual({ enums: [], types: [] });
    });
  });

  it("decides the two INDEPENDENTLY (generic: types yes, enums no)", () => {
    expect(resolveEnumsTypes(DB.GENERIC, { enums, types })).toEqual({ enums: [], types });
  });

  it("treats an unknown database as supporting neither", () => {
    // `databases` is a Proxy answering `{}` for anything it does not know, so an
    // unrecognised dialect degrades to empty instead of throwing mid-swap.
    expect(resolveEnumsTypes("no-such-db", { enums, types })).toEqual({ enums: [], types: [] });
  });

  describe("id back-fill (whatever ensure*Ids guarantee)", () => {
    it("MINTS a string id for legacy numeric ones", () => {
      const resolved = resolveEnumsTypes(DB.POSTGRES, {
        enums: [{ name: "status", values: ["a"], id: 0 }],
        types: [{ name: "address", fields: [{ name: "city", type: "TEXT", id: 0 }], id: 1 }],
      });

      expect(typeof resolved.enums[0].id).toBe("string");
      expect(resolved.enums[0].id).not.toBe(0);
      expect(typeof resolved.types[0].id).toBe("string");
      // Type FIELDS are addressed over MCP too, so they get the same treatment.
      expect(typeof resolved.types[0].fields[0].id).toBe("string");
      // Only the ids change; nothing else about the entity is rewritten.
      expect(resolved.enums[0].name).toBe("status");
      expect(resolved.enums[0].values).toEqual(["a"]);
      expect(resolved.types[0].fields[0].name).toBe("city");
    });

    it("PRESERVES ids that are already strings", () => {
      const resolved = resolveEnumsTypes(DB.POSTGRES, { enums, types });

      expect(resolved.enums[0].id).toBe("e1");
      expect(resolved.types[0].id).toBe("t1");
      expect(resolved.types[0].fields[0].id).toBe("f1");
    });

    it("mints ids ONCE per call, so two calls disagree", () => {
      // Why every call site destructures a single call and feeds BOTH the
      // context setters and the DOC op from it: resolving twice would leave the
      // editor and the backend holding different ids for the same enum.
      const source = { enums: [{ name: "status", values: ["a"], id: 0 }] };

      expect(resolveEnumsTypes(DB.POSTGRES, source).enums[0].id).not.toBe(
        resolveEnumsTypes(DB.POSTGRES, source).enums[0].id,
      );
    });
  });
});
