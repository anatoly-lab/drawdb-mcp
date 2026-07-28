import { useMemo, useState } from "react";
import { isEditable } from "../sync/syncStatus";
import useSyncStatus from "../sync/useSyncStatus";
import { LayoutContext } from "./LayoutContext";

export default function LayoutContextProvider({ children }) {
  const [layout, setLayout] = useState({
    header: true,
    sidebar: true,
    issues: true,
    toolbar: true,
    dbmlEditor: false,
    readOnly: false,
  });

  /**
   * `layout.readOnly` is the app's OWN read-only concept - it already switches
   * the whole editor into look-but-don't-touch mode for version viewing, and
   * ~100 call sites disable a button, freeze an input or drop a drag handler
   * on it. Chunk 6's A-strict mode wants exactly that UI for a different
   * reason, so the sync status is FOLDED IN here rather than re-checked in
   * every one of those components.
   *
   * The fold is one-way on purpose: the raw flag stays the only thing
   * `setLayout` writes, so version viewing can still turn its own read-only
   * off (`returnToCurrentDiagram`) without being able to turn the sync gate
   * off with it.
   *
   * This is the AFFORDANCE layer. The load-bearing one is the guard on the
   * entity contexts (../sync/editGuard.js) - a component that forgets to read
   * this flag still cannot mutate the document.
   */
  const editable = isEditable(useSyncStatus());
  const value = useMemo(
    () => ({
      layout: editable ? layout : { ...layout, readOnly: true },
      setLayout,
    }),
    [layout, editable],
  );

  return <LayoutContext.Provider value={value}>{children}</LayoutContext.Provider>;
}
