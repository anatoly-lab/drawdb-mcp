import { Toast } from "@douyinfe/semi-ui";
import { useTranslation } from "react-i18next";
import { db } from "../data/db";
import { newDiagramRecord } from "../data/newDiagram";
import { canEdit } from "../sync/editGuard";
import useLoadDiagram from "./useLoadDiagram";

/**
 * CREATE a diagram (blank, or from a template) and open it in this tab.
 *
 * A new diagram is minted in Dexie and then OPENED, rather than handed to a
 * fresh tab as `window.name = "lt <id>"`. A second tab would kick this one off
 * the remote-control socket and then adopt the backend's existing diagram, so
 * "new" showed the old chart in a new window.
 *
 * Going through `useLoadDiagram` is what keeps it a single document swap: that
 * is the one path that ships the swapped-in document to the backend, clears the
 * undo/redo stacks and rewrites `window.name`. The OUTGOING diagram is left in
 * Dexie untouched — autosave has been writing it all along — so it stays
 * reachable from Open, exactly as it does when Open swaps documents.
 *
 * SHARED BY TWO CALLERS, which is why it is a hook and not a function inside
 * `Modal.jsx` (where it started): File > New, and the /templates FORK intent
 * (../components/TemplateIntent.jsx). The second one is the same operation
 * reached from a different route, and a copy of this body would be a second
 * place to forget one of the three `canEdit()` checks below.
 *
 * Template id 0 (the New modal's "Blank" tile) and the unselected -1 both mean
 * blank; `db.templates` ids start at 1.
 *
 * `blankDatabase` only reaches a blank diagram — a template carries its own
 * dialect, which is why the New modal hides the picker while one is selected.
 *
 * `db.diagrams.add` mints a fresh row with the newest `lastModified`, so a fresh
 * tab would boot straight into it (`Workspace.jsx` loads
 * `orderBy("lastModified").last()`) if it were left behind empty. The gate is
 * therefore checked THREE times, and every one of them cleans up after itself:
 *  1. Before `add`, after the `templates.get` await (a read, so nothing to clean
 *     up if it bails here — no row exists yet).
 *  2. After `add` resolves, because that await reopens the same
 *     drop-the-socket-mid-await window the first check just closed. This time
 *     the row DOES exist, so bailing deletes it — purely local IndexedDB
 *     cleanup, not a synced or gated action.
 *  3. Inside `loadDiagram`, after its own Dexie read (see ./useLoadDiagram.js),
 *     for the same reason again. That one is not this function's check, but it is
 *     this function's ROW: a swap that bails leaves the editor on the PREVIOUS
 *     document with the freshly minted row orphaned — and orphaned at the top of
 *     `orderBy("lastModified")`, so the next boot opens the empty thing instead of
 *     the diagram the user was looking at. `loadDiagram` reports it by returning
 *     FALSE, so the same delete as case 2 applies, on the same
 *     purely-local-IndexedDB argument.
 *
 * Deliberately NOT wrapped in `useCallback`, for the same reason as
 * `useLoadDiagram`: no caller puts it in a dependency array, and every value it
 * closes over would have to be listed for the memo to be honest.
 *
 * @param {object} params
 * @param {(id: number) => void} params.setDiagramId Workspace's diagram id state.
 * @param {(title: string) => void} params.setTitle   Workspace's title state.
 * @returns {(templateId: number, blankDatabase: string) => Promise<boolean>} the
 *   create-then-open; resolves TRUE once the new diagram is open, FALSE if it did
 *   not happen — the tab went read-only at any of the three checks, or the swap
 *   itself refused. Every FALSE has already been toasted (by whoever detected it),
 *   and every FALSE leaves no row behind. A failure INSIDE it rejects, and callers
 *   are expected to report that (`oops_smth_went_wrong`).
 *
 *   `Modal.jsx` ignores the boolean — a menu the user is looking at needs no
 *   further reaction — but ../components/TemplateIntent.jsx does not: when a
 *   create it asked for did not happen, it has to put back the database picker
 *   the boot load suppressed on its behalf.
 */
export default function useCreateDiagram({ setDiagramId, setTitle }) {
  const { t } = useTranslation();
  const loadDiagram = useLoadDiagram({ setDiagramId, setTitle });

  return async (templateId, blankDatabase) => {
    const template = templateId > 0 ? await db.templates.get(templateId) : null;
    if (!canEdit()) {
      Toast.error(t("read_only_no_swap"));
      return false;
    }
    const newId = await db.diagrams.add(newDiagramRecord(template, blankDatabase));
    if (!canEdit()) {
      // The row above was just minted by this same function — deleting it is
      // purely local cleanup, not a synced or gated action.
      await db.diagrams.delete(newId);
      Toast.error(t("read_only_no_swap"));
      return false;
    }
    // THE SWAP'S OWN VERDICT IS THIS FUNCTION'S VERDICT. `loadDiagram` re-checks
    // the gate after its own Dexie read and answers FALSE if it bailed there (see
    // ./useLoadDiagram.js, "The return value"), so there is nothing left to
    // assume: a bail means the editor is still on the previous document and the
    // row minted above is an orphan at the top of `orderBy("lastModified")`.
    // Delete it, exactly as the check above does, and report the failure — a
    // /templates intent has to know, or it leaves a first-ever-boot tab with the
    // database picker suppressed and no diagram to show.
    if (await loadDiagram(newId)) return true;
    await db.diagrams.delete(newId);
    return false;
  };
}
