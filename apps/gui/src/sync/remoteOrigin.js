/**
 * Echo suppression for server->client pushes.
 *
 * THE PROBLEM. Every mutating command the backend pushes to the GUI lands in
 * the SAME context functions a user edit does (`DiagramContext.addTable`,
 * `AreasContext.updateArea`, ...) — that is the whole point of the handler
 * design. But those context functions are also where the GUI now SUBMITS its
 * edits back to the backend (see ./opQueue.js). Without a marker the GUI would
 * bounce every push straight back: the backend applies its own op twice, the
 * duplicate-id guards fire, and the client is told to resync over nothing.
 *
 * THE MARKER is a depth counter rather than a boolean because handler
 * composition nests: an `importDBML` handler runs `applyImportDiagram` and
 * touches five contexts, and a future handler may call another. A boolean
 * would be cleared by the inner scope while the outer one is still running.
 *
 * SYNCHRONOUS BY DESIGN. All nine handler hooks register SYNCHRONOUS handlers
 * (verified: table/field/relationship/area/note/enum/type/diagram/export-import
 * all apply their state changes before returning), so the counter's window is
 * exactly the handler body. `runAsRemote` still handles a thenable return —
 * if a handler ever becomes async the guard extends to its settlement instead
 * of collapsing early. The failure mode of that extension is OVER-suppression
 * (a concurrent local edit is dropped from the shadow), never the dangerous
 * under-suppression (a push echoed back as a fresh op).
 */

let depth = 0;
const appliedListeners = new Set();

function isThenable(value) {
  return value != null && typeof value.then === "function";
}

function exit() {
  depth -= 1;
  if (depth !== 0) return;
  // Fires once per OUTERMOST remote command. Deliberately not filtered by
  // "did anything change": the pure-read commands (getDiagram, getTable,
  // exportSQL, exportDBML) notify too, which at worst costs one redundant
  // autosave per read. Telling reads from writes here would mean threading
  // that knowledge through the single `useServerHandler` choke point, and the
  // gap this closes — MCP mutations that change no collection LENGTH, so the
  // Workspace's autosave effect never sees them — is worth the redundancy.
  for (const listener of appliedListeners) {
    listener();
  }
}

/**
 * Run `fn` marked as remote-originated. Returns whatever `fn` returns; if that
 * is a promise the mark is held until it settles.
 */
export function runAsRemote(fn) {
  depth += 1;
  let result;
  try {
    result = fn();
  } catch (error) {
    exit();
    throw error;
  }
  if (isThenable(result)) {
    return result.then(
      (value) => {
        exit();
        return value;
      },
      (error) => {
        exit();
        throw error;
      },
    );
  }
  exit();
  return result;
}

/** True while a server->client push is being applied. */
export function isRemoteOrigin() {
  return depth > 0;
}

/**
 * Subscribe to "a server->client push finished applying". Returns an
 * unsubscribe function, so callers can register it straight from a React
 * effect's cleanup.
 */
export function onRemoteApplied(listener) {
  appliedListeners.add(listener);
  return () => {
    appliedListeners.delete(listener);
  };
}
