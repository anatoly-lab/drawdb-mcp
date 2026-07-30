import { createContext } from "react";

export const IdContext = createContext({
  gistId: "",
  setGistId: () => {},
  // The gist a diagram was IMPORTED FROM (`?shareId=`), as opposed to the gist
  // it publishes to. It rides along here because it is per-DOCUMENT state that
  // autosave writes on every tick, so a document swap has to reset it — and
  // the swap paths live in Modal/ControlPanel, not in Workspace where it is
  // held. Without the setter a new diagram inherits the OUTGOING one's value
  // and `db.diagrams.get({ loadedFromGistId })` then resolves that share link
  // to the wrong row.
  loadedFromGistId: "",
  setLoadedFromGistId: () => {},
  version: "",
  setVersion: () => {},
});
