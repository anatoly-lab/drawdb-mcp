import { describe, expect, it } from "vitest";
import { ObjectType } from "../src/data/constants";
import {
  PASTE_OFFSET,
  classifyClipboardEntity,
  cloneIndexedForInsert,
  cloneTableForInsert,
  uniqueTableName,
} from "../src/utils/copyPaste";

const table = (overrides = {}) => ({
  id: "src-table",
  name: "users",
  x: 100,
  y: 200,
  comment: "",
  color: "#175e7a",
  fields: [
    {
      id: "src-field-1",
      name: "id",
      type: "INT",
      default: "",
      check: "",
      primary: true,
      unique: true,
      notNull: true,
      increment: true,
      comment: "",
    },
    {
      id: "src-field-2",
      name: "status",
      type: "ENUM",
      default: "",
      check: "",
      primary: false,
      unique: false,
      notNull: false,
      increment: false,
      comment: "",
      values: ["on", "off"],
    },
  ],
  indices: [{ id: 0, name: "index_0", unique: false, fields: ["id"] }],
  ...overrides,
});

const area = (overrides = {}) => ({
  id: 0,
  name: "area_0",
  x: 10,
  y: 20,
  width: 200,
  height: 100,
  color: "#175e7a",
  ...overrides,
});

const note = (overrides = {}) => ({
  id: 0,
  title: "note_0",
  content: "hello",
  x: 10,
  y: 20,
  height: 88,
  color: "#fcf7ac",
  ...overrides,
});

describe("uniqueTableName", () => {
  it("keeps a name that is free", () => {
    expect(uniqueTableName("users", [])).toBe("users");
    expect(uniqueTableName("users", [{ name: "orders" }])).toBe("users");
  });

  it("appends _copy on the first collision", () => {
    expect(uniqueTableName("users", [{ name: "users" }])).toBe("users_copy");
  });

  it("counts up while the _copy names are taken", () => {
    const tables = [{ name: "users" }, { name: "users_copy" }, { name: "users_copy_2" }];
    expect(uniqueTableName("users", tables)).toBe("users_copy_3");
  });

  it("re-bases an existing copy suffix instead of stacking it", () => {
    expect(uniqueTableName("users_copy", [{ name: "users_copy" }])).toBe("users_copy_2");
    expect(
      uniqueTableName("users_copy_2", [{ name: "users_copy_2" }, { name: "users_copy" }]),
    ).toBe("users_copy_3");
  });
});

describe("cloneTableForInsert", () => {
  it("mints a fresh table id and fresh field ids", () => {
    const source = table();
    const clone = cloneTableForInsert(source, [source]);

    expect(clone.id).not.toBe(source.id);
    expect(clone.fields.map((f) => f.id)).not.toEqual(source.fields.map((f) => f.id));
    expect(new Set([clone.id, ...clone.fields.map((f) => f.id)]).size).toBe(3);
  });

  it("offsets the position and uniquifies the name against the live collection", () => {
    const source = table();
    const clone = cloneTableForInsert(source, [source]);

    expect(clone.x).toBe(source.x + PASTE_OFFSET);
    expect(clone.y).toBe(source.y + PASTE_OFFSET);
    expect(clone.name).toBe("users_copy");
  });

  it("keeps the name when pasting into a diagram that does not have it", () => {
    expect(cloneTableForInsert(table(), []).name).toBe("users");
  });

  it("carries every other field property through unchanged", () => {
    const source = table();
    const clone = cloneTableForInsert(source, [source]);

    const withoutId = (fields) =>
      fields.map((field) => Object.fromEntries(Object.entries(field).filter(([k]) => k !== "id")));

    expect(withoutId(clone.fields)).toEqual(withoutId(source.fields));
    expect(clone.comment).toBe(source.comment);
    expect(clone.color).toBe(source.color);
  });

  it("shares no mutable structure with the source", () => {
    const source = table();
    const clone = cloneTableForInsert(source, [source]);

    expect(clone.fields).not.toBe(source.fields);
    expect(clone.indices).not.toBe(source.indices);
    expect(clone.indices[0].fields).not.toBe(source.indices[0].fields);
    expect(clone.fields[1].values).not.toBe(source.fields[1].values);
    expect(clone.fields[1].values).toEqual(["on", "off"]);
  });

  it("leaves index column references alone, because they are field NAMES", () => {
    const source = table();
    const clone = cloneTableForInsert(source, [source]);

    expect(clone.indices[0].fields).toEqual(["id"]);
    expect(clone.fields[0].name).toBe("id");
  });

  it("tolerates a table without fields or indices", () => {
    const clone = cloneTableForInsert({ id: "t", name: "t", x: 0, y: 0 }, []);
    expect(clone.fields).toEqual([]);
    expect(clone.indices).toEqual([]);
  });

  it("takes the id generator as a dependency", () => {
    let n = 0;
    const clone = cloneTableForInsert(table(), [], { generateId: () => `id-${n++}` });
    expect([clone.id, ...clone.fields.map((f) => f.id)]).toEqual(["id-0", "id-1", "id-2"]);
  });
});

describe("cloneIndexedForInsert", () => {
  it("takes the reserved index as its id and offsets the position", () => {
    const clone = cloneIndexedForInsert(area(), 3);

    expect(clone.id).toBe(3);
    expect(clone.x).toBe(10 + PASTE_OFFSET);
    expect(clone.y).toBe(20 + PASTE_OFFSET);
    expect(clone.name).toBe("area_0");
  });

  it("works the same for notes", () => {
    const clone = cloneIndexedForInsert(note(), 1);

    expect(clone.id).toBe(1);
    expect(clone.title).toBe("note_0");
    expect(clone.content).toBe("hello");
  });
});

describe("classifyClipboardEntity", () => {
  it("recognises the three copyable entity types", () => {
    expect(classifyClipboardEntity(table())).toBe(ObjectType.TABLE);
    expect(classifyClipboardEntity(area())).toBe(ObjectType.AREA);
    expect(classifyClipboardEntity(note())).toBe(ObjectType.NOTE);
  });

  it("rejects anything that is not an entity object", () => {
    expect(classifyClipboardEntity(null)).toBe(ObjectType.NONE);
    expect(classifyClipboardEntity(42)).toBe(ObjectType.NONE);
    expect(classifyClipboardEntity("users")).toBe(ObjectType.NONE);
    expect(classifyClipboardEntity([table()])).toBe(ObjectType.NONE);
    expect(classifyClipboardEntity({})).toBe(ObjectType.NONE);
  });

  it("rejects foreign clipboard JSON rather than pasting it as a note", () => {
    expect(classifyClipboardEntity({ hello: "world" })).toBe(ObjectType.NONE);
    expect(classifyClipboardEntity({ x: 1, y: 2 })).toBe(ObjectType.NONE);
    expect(classifyClipboardEntity({ tables: [], relationships: [] })).toBe(ObjectType.NONE);
  });

  it("rejects an entity missing the coordinates the insert path dereferences", () => {
    expect(classifyClipboardEntity(table({ x: undefined }))).toBe(ObjectType.NONE);
    expect(classifyClipboardEntity(area({ y: undefined }))).toBe(ObjectType.NONE);
    expect(classifyClipboardEntity(note({ x: "10" }))).toBe(ObjectType.NONE);
  });
});
