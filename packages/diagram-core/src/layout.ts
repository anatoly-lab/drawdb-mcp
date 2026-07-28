// MOVED VERBATIM from `apps/gui/src/utils/arrangeTables.js` (chunk 3): the
// DBML importer calls it on every parse, so it had to follow that codec into
// the core. The GUI's SQL importer (`src/utils/importSQL/index.js`) is the
// other caller and now imports it from here.

import { tableColorStripHeight, tableFieldHeight, tableHeaderHeight } from "./constants.js";

/** The only two things the layout pass writes, plus what it measures. */
export interface LayoutTable {
  x?: number;
  y?: number;
  fields: readonly unknown[];
}

/**
 * Lay parsed tables out in two rows, IN PLACE.
 *
 * `tableWidth` is a local 200 here — deliberately NOT the GUI's `tableWidth`
 * (220), which is why that constant stayed behind.
 */
export function arrangeTables(diagram: { tables: LayoutTable[] }): void {
  let maxHeight = -1;
  const tableWidth = 200;
  const gapX = 54;
  const gapY = 40;
  diagram.tables.forEach((table, i) => {
    if (i < diagram.tables.length / 2) {
      table.x = i * tableWidth + (i + 1) * gapX;
      table.y = gapY;
      const height =
        table.fields.length * tableFieldHeight + tableHeaderHeight + tableColorStripHeight;
      maxHeight = Math.max(height, maxHeight);
    } else {
      const index = diagram.tables.length - i - 1;
      table.x = index * tableWidth + (index + 1) * gapX;
      table.y = maxHeight + 2 * gapY;
    }
  });
}
