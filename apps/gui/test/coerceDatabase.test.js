import { DATABASE_IDS } from "@drawdb-mcp/diagram-core";
import { describe, expect, it } from "vitest";
import { DB } from "../src/data/constants";
import { coerceDatabase } from "../src/utils/coerceDatabase";

describe("coerceDatabase", () => {
  it("keeps every legal database id verbatim", () => {
    for (const id of DATABASE_IDS) {
      expect(coerceDatabase(id)).toBe(id);
    }
  });

  it("coerces a legacy id that is no longer one of the seven", () => {
    // "mssql" was the id before it became "transactsql"; a Dexie row or a shared
    // gist written back then still says so.
    expect(coerceDatabase("mssql")).toBe(DB.GENERIC);
    expect(coerceDatabase("postgres")).toBe(DB.GENERIC);
  });

  it("coerces a missing value, which is what the old `|| DB.GENERIC` covered", () => {
    expect(coerceDatabase(undefined)).toBe(DB.GENERIC);
    expect(coerceDatabase(null)).toBe(DB.GENERIC);
    expect(coerceDatabase("")).toBe(DB.GENERIC);
  });

  it("coerces a value that is not even a string", () => {
    expect(coerceDatabase(0)).toBe(DB.GENERIC);
    expect(coerceDatabase({})).toBe(DB.GENERIC);
  });
});
