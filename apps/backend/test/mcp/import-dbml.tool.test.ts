// `import_dbml`: the one MCP tool whose payload cannot state a dialect.
//
// WHY THIS FILE IS THE FIRST TOOL TEST. Every other write tool hands the state
// layer an op whose payload the caller wrote, so the interesting behaviour lives
// in the reducer (covered in diagram-core) or in the commit invariant (covered
// in ../diagram-state/). This one has a decision of its own: `fromDBML` returns
// `{ tables, enums, relationships }` and NO `database` key
// (`ParsedDbmlDiagram`), while a clear-mode `importDiagram` with no `database`
// falls back to `DB.GENERIC` — so left alone, importing DBML would silently
// re-dialect the diagram, and (since the import now resolves enums/types
// against the target dialect) drop every `enum` block the file declared.
//
// The tool is constructed by hand with a fake client and a stub MCP context —
// the same "no Nest container" trade the rest of the suite makes (see
// vitest.config.ts).

import { beforeEach, describe, expect, it } from "vitest";
import { DB } from "@drawdb-mcp/diagram-core";
import type { Context } from "@rekog/mcp-nest";

import type { DiagramStateService } from "../../src/diagram-state/diagram-state.service";
import type { DrawDBClientService } from "../../src/drawdb";
import { ImportDBMLTool } from "../../src/mcp/primitives/essential/tools/import-dbml.tool";
import { FakeStore, makeService, seqIds } from "../diagram-state/helpers";

/** Records pushes; never fails, exactly like the real service's contract. */
class FakeClient {
  readonly pushes: { command: string; params: unknown }[] = [];
  isConnected(): boolean {
    return false;
  }
  async push(command: string, params: unknown): Promise<void> {
    this.pushes.push({ command, params });
  }
}

/** The MCP `Context` the tool touches: progress reporting and nothing else. */
const context = {
  reportProgress: async () => undefined,
} as unknown as Context;

const DBML_WITH_ENUM = `
enum user_role {
  admin
  member
}

Table users {
  id integer [pk]
  role user_role
}

Table posts {
  id integer [pk]
  author_id integer
}

Ref: posts.author_id > users.id
`;

interface Harness {
  service: DiagramStateService;
  client: FakeClient;
  tool: ImportDBMLTool;
  store: FakeStore;
}

async function harness(): Promise<Harness> {
  const store = new FakeStore();
  const service = await makeService(store, seqIds());
  const client = new FakeClient();
  const tool = new ImportDBMLTool(service, client as unknown as DrawDBClientService);
  return { service, client, tool, store };
}

/** The tool's own return shape, as far as these tests care. */
interface ImportResult {
  success: boolean;
  imported: { tableCount: number; relationshipCount: number; enumCount: number };
  warnings?: string[];
}

let h: Harness;
beforeEach(async () => {
  h = await harness();
});

describe("import_dbml: dialect preservation", () => {
  it("KEEPS the diagram's dialect instead of falling back to generic", async () => {
    await h.service.apply({ type: "setDatabase", database: DB.POSTGRES });

    await h.tool.importDBML({ dbml: DBML_WITH_ENUM, clearCurrent: true }, context);

    // The whole point: a clear-mode import used to leave this `generic`.
    expect(h.service.getState().database).toBe(DB.POSTGRES);
  });

  it("keeps the DBML's enums on a dialect that models them", async () => {
    await h.service.apply({ type: "setDatabase", database: DB.POSTGRES });

    const result = (await h.tool.importDBML(
      { dbml: DBML_WITH_ENUM, clearCurrent: true },
      context,
    )) as ImportResult;

    expect(h.service.getState().enums.map((e) => e.name)).toEqual(["user_role"]);
    // Ids were minted for them (DBML enums arrive without any).
    expect(h.service.getState().enums[0]?.id).toEqual(expect.any(String));
    expect(result.imported).toMatchObject({ tableCount: 2, relationshipCount: 1, enumCount: 1 });
    expect(result.warnings).toBeUndefined();
  });

  it("preserves a dialect that does NOT model enums, and says what it dropped", async () => {
    // KNOWN, DELIBERATE RESIDUAL BEHAVIOUR. drawdb models enums as first-class
    // PostgreSQL objects, so a MySQL (or the default `generic`) diagram cannot
    // hold them and the import resolves them away. The tool does not
    // second-guess that by switching dialects behind the caller's back — it
    // reports the drop, with the fix, in `warnings`.
    await h.service.apply({ type: "setDatabase", database: DB.MYSQL });

    const result = (await h.tool.importDBML(
      { dbml: DBML_WITH_ENUM, clearCurrent: true },
      context,
    )) as ImportResult;

    expect(h.service.getState().database).toBe(DB.MYSQL);
    expect(h.service.getState().enums).toEqual([]);
    // The count reports what the diagram HOLDS, not what the file said.
    expect(result.imported.enumCount).toBe(0);
    expect(result.imported.tableCount).toBe(2);
    expect(result.warnings?.[0]).toMatch(/1 enum\(s\) were not imported/);
    expect(result.warnings?.[0]).toMatch(/does not model enums/);
    expect(result.warnings?.[0]).toMatch(/postgresql/);
  });

  it("still commits tables and relationships when the enums are dropped", async () => {
    await h.service.apply({ type: "setDatabase", database: DB.MYSQL });

    await h.tool.importDBML({ dbml: DBML_WITH_ENUM, clearCurrent: true }, context);

    const state = h.service.getState();
    expect(state.tables.map((t) => t.name)).toEqual(["users", "posts"]);
    expect(state.relationships).toHaveLength(1);
  });
});

describe("import_dbml: the push", () => {
  it("pushes the RESULTING state as a full replacement", async () => {
    await h.service.apply({ type: "setDatabase", database: DB.POSTGRES });

    await h.tool.importDBML({ dbml: DBML_WITH_ENUM, clearCurrent: true }, context);

    expect(h.client.pushes).toHaveLength(1);
    const [push] = h.client.pushes;
    expect(push?.command).toBe("importDiagram");
    // The state the backend committed, not the caller's payload: the import
    // minted the enum ids the two sides have to share.
    expect(push?.params).toEqual({
      diagram: h.service.getState(),
      clearCurrent: true,
    });
  });

  it("succeeds with no GUI attached (the push is not a dependency)", async () => {
    const result = (await h.tool.importDBML(
      { dbml: "Table t { id integer [pk] }" },
      context,
    )) as ImportResult;

    expect(result.success).toBe(true);
    expect(h.client.isConnected()).toBe(false);
    expect(h.service.getState().tables).toHaveLength(1);
  });
});

describe("import_dbml: failures", () => {
  it("rejects empty DBML before touching the state", async () => {
    await expect(h.tool.importDBML({ dbml: "   " }, context)).rejects.toThrow(
      /DBML content is required/,
    );
    expect(h.store.entered).toBe(0);
    expect(h.service.getGeneration()).toBe(0);
  });

  it("wraps a parser error in the GUI's message shape", async () => {
    await expect(h.tool.importDBML({ dbml: "Table {{{" }, context)).rejects.toThrow(
      /^DBML import failed: /,
    );
    expect(h.service.getGeneration()).toBe(0);
  });
});
