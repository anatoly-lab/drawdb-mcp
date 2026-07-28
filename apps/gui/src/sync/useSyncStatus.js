import { useSyncExternalStore } from "react";
import { getSyncStatus, subscribeSyncStatus } from "./editGuard";
import { isEditable } from "./syncStatus";

/**
 * The React view of the read-only gate's status (./editGuard.js).
 *
 * `useSyncExternalStore` rather than a context provider because the store must
 * be readable BOTH above and below `<RemoteControl>`: `LayoutContextProvider`
 * (which folds the status into `layout.readOnly`) sits above the whole editor,
 * while `<SyncBridge>` — the thing that writes the status — is mounted deep
 * inside it. A provider would have to be hoisted above the writer, which is
 * exactly the ordering an external store makes irrelevant.
 */
export default function useSyncStatus() {
  return useSyncExternalStore(subscribeSyncStatus, getSyncStatus, getSyncStatus);
}

/**
 * Read-only because of the SYNC STATUS ALONE — `layout.readOnly` minus the
 * version-viewing half it is folded into.
 *
 * For the controls that version viewing legitimately needs: picking another
 * revision, and leaving version view. Those must stay live while viewing a
 * version (where `layout.readOnly` is true by design) and dead while out of
 * sync (where they would start a document swap the gate cannot complete — see
 * ./editGuard.js).
 */
export function useSyncReadOnly() {
  return !isEditable(useSyncStatus());
}
