import { useContext } from "react";
import { IdContext } from "../context/IdContext";

/**
 * The open document's IDENTITY bits that are not the diagram row itself:
 * `gistId` (the gist it publishes to), `loadedFromGistId` (the gist it was
 * imported from, via `?shareId=`) and `version` (the historical revision being
 * viewed, if any) — plus their setters.
 *
 * Named for what the context holds rather than after the context itself:
 * `useIds` says nothing, and `useId` is a React hook. The other accessors in
 * this directory are one-liners for the same reason — four call sites were
 * reaching for `useContext(IdContext)` and importing the context object across
 * three directory levels. `../components/Workspace.jsx` still imports the
 * context itself: it PROVIDES the value, which is the one job this hook cannot
 * do.
 */
export default function useDiagramIds() {
  return useContext(IdContext);
}
