import { describe, expect, it } from "vitest";
import { reIndex } from "../src/data/newDiagram";

/**
 * `reIndex` stopped being a private helper of `newDiagramRecord` (the template
 * fork) and became the shared rule for areas/notes arriving from ANY untrusted
 * document — the JSON/DDB/DBML file import and the shared-gist load now call it
 * too. The invariant it restores is the one the whole app assumes about those two
 * collections: `id` IS the array index, so a document whose ids disagree makes
 * `areas[id]` address the wrong entity.
 */
describe("reIndex", () => {
  it("renumbers ids to the array position", () => {
    expect(reIndex([{ id: 0 }, { id: 2 }, { id: 5 }])).toEqual([{ id: 0 }, { id: 1 }, { id: 2 }]);
  });

  it("keeps everything but the id", () => {
    expect(reIndex([{ id: 9, name: "area", x: 1, y: 2 }])).toEqual([
      { id: 0, name: "area", x: 1, y: 2 },
    ]);
  });

  it("stamps an id onto entities that have none", () => {
    expect(reIndex([{ name: "a" }, { name: "b" }])).toEqual([
      { name: "a", id: 0 },
      { name: "b", id: 1 },
    ]);
  });

  it("is nullish-safe, so a document missing the key needs no pre-check", () => {
    expect(reIndex(undefined)).toEqual([]);
    expect(reIndex(null)).toEqual([]);
    expect(reIndex([])).toEqual([]);
  });

  it("does not mutate the input", () => {
    const areas = [{ id: 7, name: "a" }];
    reIndex(areas);
    expect(areas).toEqual([{ id: 7, name: "a" }]);
  });
});
