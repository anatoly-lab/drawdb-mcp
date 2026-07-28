import { nanoid } from "nanoid";

/**
 * Everything the pure core needs from the outside world. All of it is
 * injectable so tests (and a future op replay) can be fully deterministic.
 */
export interface DiagramCoreDeps {
  /**
   * Id factory for nanoid-keyed entities (tables, fields, relationships,
   * enums, types). Defaults to `nanoid`.
   */
  generateId: () => string;

  /**
   * Canvas pan offset used as the spawn point of newly created tables, areas
   * and notes.
   *
   * The GUI contexts read `transform.pan` (a VIEWPORT concern the domain
   * cannot know), e.g. `x: transform.pan.x` for tables/notes and
   * `x: transform.pan.x - width / 2` for areas. The same arithmetic is
   * applied here, so passing the live pan reproduces the GUI exactly; the
   * headless default is the origin.
   * (apps/gui/src/context/DiagramContextProvider.jsx, AreasContextProvider.jsx,
   * NotesContextProvider.jsx)
   */
  pan: { x: number; y: number };

  /**
   * Hook for the GUI's type-driven field defaults.
   *
   * `apps/gui/src/remote-control/handlers/useFieldHandlers.js` back-fills a
   * field's `size` from `dbToTypes[database][type].defaultSize` on
   * addField/updateField. Since chunk 3 the canonical implementation lives
   * right here — `withTypeDefaults` in ./data/field-defaults.ts — but it is
   * still INJECTED rather than defaulted: only the remote-control path has
   * ever run it, and the GUI's own mutations must keep their behaviour.
   *
   * GENERIC because the GUI's `withTypeDefaults` is called with BOTH a
   * complete field (addField) and a partial `updates` object (updateField),
   * and returns the same shape it was handed.
   */
  applyFieldTypeDefaults: <T extends { type?: string }>(field: T, database: string) => T;
}

export type DiagramCoreDepsInput = Partial<DiagramCoreDeps>;

// Frozen (object and pan both): this singleton is shared by every applyOp
// call that does not inject deps, and nothing may mutate it.
const defaultDeps: DiagramCoreDeps = Object.freeze<DiagramCoreDeps>({
  generateId: () => nanoid(),
  pan: Object.freeze({ x: 0, y: 0 }),
  applyFieldTypeDefaults: (field) => field,
});

export function resolveDeps(deps?: DiagramCoreDepsInput): DiagramCoreDeps {
  if (!deps) return defaultDeps;
  return {
    generateId: deps.generateId ?? defaultDeps.generateId,
    pan: deps.pan ?? defaultDeps.pan,
    applyFieldTypeDefaults: deps.applyFieldTypeDefaults ?? defaultDeps.applyFieldTypeDefaults,
  };
}
