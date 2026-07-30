import { Toast } from "@douyinfe/semi-ui";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { db } from "../data/db";
import { useCreateDiagram, useDiagram } from "../hooks";
import { canEdit } from "../sync/editGuard";
import {
  INTENT_DROP_UNSYNCED,
  INTENT_RUN,
  INTENT_WAIT,
  TEMPLATE_INTENT_EDIT,
  clearTemplateIntent,
  initialTemplateIntentState,
  isTerminalIntentAction,
  peekTemplateIntent,
  stepTemplateIntent,
} from "../sync/templateIntent";
import useSyncStatus from "../sync/useSyncStatus";

/**
 * Consumes the /templates "open this template" intent (../sync/templateIntent.js).
 *
 * Renders nothing, and decides nothing: WHEN to act, and how many times, is the
 * pure reducer's job (`stepTemplateIntent`). This component is the adapter that
 * feeds it React's inputs and performs the I/O its verdict asks for.
 *
 * Mounted INSIDE Workspace's `IdContext.Provider`, which is not cosmetic: the
 * fork path swaps the document through `useLoadDiagram`, and that hook resets
 * `gistId`/`loadedFromGistId` through that context. Above the provider it would
 * silently get the context's no-op defaults, and the new diagram would inherit
 * the outgoing one's `loadedFromGistId` — which is how a `?shareId=` link starts
 * resolving to the wrong Dexie row.
 *
 * ## The two paths, and why only one of them is a "create"
 *
 *   - FORK -> `useCreateDiagram`, i.e. EXACTLY what File > New does with a
 *     template selected. That is what re-mints the template's ids
 *     (../data/newDiagram.js) — mandatory, because the six seeded templates
 *     still carry numeric ids and the backend's schemas are `z.string()`.
 *   - EDIT -> the template ROW is what gets edited, so there is no new row and
 *     nothing to re-id. This still rides `window.name = "t <id>"`, because that
 *     is what makes `Workspace.save()` write back to `db.templates` and what
 *     `ControlPanel` reads to show "Templates/…" instead of "Diagrams/…". The
 *     document itself is loaded by Workspace's own `load()` — passed in as
 *     `loadCurrentDocument` — which is the only code that knows how to turn a
 *     template row into the editor's contexts (its field names differ:
 *     `relationships`/`subjectAreas`/`title`) and that submits the resulting
 *     document to the backend so the swap is not lost on the next handshake.
 *
 * Both paths look the row up FIRST. A template deleted between the click and
 * this moment (another tab's Delete — `useLiveQuery` makes that a normal thing
 * to do) must fail loudly: delegating to `useCreateDiagram` with a vanished id
 * would silently create a BLANK diagram, which reads as the app having lost the
 * user's template.
 *
 * ## `canEdit()` AFTER the last await — including the awaits this file does not own
 *
 * The reducer decided the tab was editable, but a socket drop between that
 * verdict and the mutations is exactly the window ../hooks/useLoadDiagram.js
 * documents. The FORK path is covered by the hooks it delegates to
 * (`useCreateDiagram` checks twice, `useLoadDiagram` a third time after its own
 * Dexie read).
 *
 * The EDIT path is not, and cannot be: its last await is `loadCurrentDocument()`,
 * which runs `runUnguarded` and therefore APPLIES the whole swap whatever the
 * gate says. If the socket dropped inside it, the DOC op was dropped with it, so
 * the backend never learned about the template — the next reconnect ADOPTS
 * something else, and autosave would write that adopted document into
 * `db.templates` under this `window.name`, destroying the template the user
 * meant to edit. So the check happens after that await, and the recovery is to
 * make the tab OWN NOTHING: `window.name = ""` plus id 0, which sends the next
 * autosave down `db.diagrams.add()` — a stray new row, and no existing row
 * overwritten.
 *
 * Restoring the PREVIOUS `window.name`/id instead would be worse, not better:
 * the contexts hold the template's content by then, so pointing autosave back at
 * the previous diagram row would overwrite a real diagram with the template. One
 * corruption traded for another.
 *
 * ## Failures are USER-VISIBLE, always
 *
 * The user pressed a button and changed page for this; a template that quietly
 * does not open looks like a broken app. Every outcome speaks: an "opening…"
 * notice once a wait has lasted `ANNOUNCE_AFTER_MS` (never for an open that
 * lands immediately), `read_only_no_swap` when the connection is what stopped
 * the swap from happening, `template_kept_as_copy` when it happened but the row
 * had to be disowned mid-load, `template_open_timed_out` when nothing went wrong
 * but the tab never got ready, `didnt_find_diagram` for a row that is gone,
 * `oops_smth_went_wrong` for anything unexpected.
 *
 * @param onDropped called when the intent ends WITHOUT a document being opened,
 *   so `Workspace` can put back the database picker it suppressed on this
 *   intent's behalf (see its boot load).
 */
export default function TemplateIntent({
  documentLoaded,
  setDiagramId,
  setTitle,
  loadCurrentDocument,
  onDropped,
}) {
  const { t } = useTranslation();
  const { database } = useDiagram();
  const createDiagram = useCreateDiagram({ setDiagramId, setTitle });
  const status = useSyncStatus();

  /** The reducer's state. A ref: this is sequencing, not rendered data. */
  const stateRef = useRef(initialTemplateIntentState());
  /** Bumped by the grace timer to force one last reducer step. */
  const [deadlineTick, setDeadlineTick] = useState(0);

  /**
   * The effectful half, behind a ref so the decision effect below does not
   * re-run (and re-arm its timer) once per render. Refreshed in its own effect,
   * DECLARED FIRST so it has already run by the time that effect reads it.
   */
  const handlersRef = useRef(null);
  useEffect(() => {
    /**
     * @returns whether the editor ended up holding a document. False means
     *   nothing was opened, and the caller restores the database picker.
     */
    const run = async ({ kind, templateId }) => {
      const template = await db.templates.get(templateId);
      if (!template) {
        Toast.error(t("didnt_find_diagram"));
        return false;
      }
      if (kind !== TEMPLATE_INTENT_EDIT) {
        // `useCreateDiagram` reads the row again — it is the code that turns it
        // into a diagram record. Two reads of one IndexedDB row is a fair price
        // for not duplicating File > New's create logic here.
        //
        // Blank never reaches this path (`templateId > 0` is validated on read),
        // so `database` is passed only to keep the signature honest.
        return await createDiagram(templateId, database);
      }
      if (!canEdit()) {
        Toast.error(t("read_only_no_swap"));
        return false;
      }
      // Set BEFORE the load: `load()` dispatches on `window.name`, and `save()`
      // reads it to decide `db.templates` versus `db.diagrams`.
      window.name = `t ${templateId}`;
      await loadCurrentDocument();
      if (!canEdit()) {
        // The gate shut INSIDE the load, which applied anyway (`runUnguarded`).
        // Disown the template row so autosave cannot write a post-reconnect
        // document into it — see the docblock above.
        window.name = "";
        setDiagramId(0);
        // NOT `read_only_no_swap`, which is the message for a swap that did not
        // happen. This one DID: the template's content is on screen and editable
        // again as soon as the connection returns — it simply no longer belongs to
        // the template row. Telling the user "cannot switch diagrams" here would
        // describe the opposite of what they are looking at, and hide the part
        // they need to know (their edits are going somewhere else now).
        Toast.warning(t("template_kept_as_copy"));
      }
      // True either way: the contexts hold the template's content, so there is
      // nothing for the database picker to ask about.
      return true;
    };

    handlersRef.current = { run, notifyDropped: onDropped };
  });

  useEffect(() => {
    // NON-DESTRUCTIVE read, every pass. The note is removed only when a terminal
    // verdict is acted on below, so a reload during the wait REPLAYS the intent
    // instead of silently losing it.
    const intent = peekTemplateIntent();
    const now = Date.now();
    const { action, announce, wakeAt, state } = stepTemplateIntent(stateRef.current, {
      intent,
      status,
      documentLoaded,
      now,
    });
    stateRef.current = state;

    if (announce) Toast.info(t("opening_template"));

    if (action === INTENT_WAIT) {
      // One timer, for the reducer's own CLOCK deadlines — the announcement
      // threshold and then the grace deadline; every other input to it already
      // re-runs this effect. Which of the two is next is the reducer's call
      // (`wakeAt`). `+1` so the pass it triggers sees the deadline as reached
      // rather than as one millisecond short.
      const timer = setTimeout(() => setDeadlineTick((n) => n + 1), Math.max(wakeAt - now, 0) + 1);
      return () => clearTimeout(timer);
    }

    if (!isTerminalIntentAction(action)) return undefined;

    // Consume the note as the terminal action is taken, and not before.
    clearTemplateIntent();
    const { run, notifyDropped } = handlersRef.current;

    if (action === INTENT_RUN) {
      run(intent)
        .catch((error) => {
          console.log(error);
          Toast.error(t("oops_smth_went_wrong"));
          return false;
        })
        .then((opened) => {
          // Already off the effect's own stack — a promise callback — so the
          // parent `setState` inside `onDropped` is not a set-state-in-effect.
          if (!opened) notifyDropped?.();
        });
      return undefined;
    }

    console.warn(
      `[TemplateIntent] dropping ${intent.kind} of template ${intent.templateId} (${action}): ` +
        `sync status "${status}", document ${documentLoaded ? "loaded" : "still loading"}`,
    );
    Toast.error(
      action === INTENT_DROP_UNSYNCED ? t("read_only_no_swap") : t("template_open_timed_out"),
    );
    // DEFERRED, unlike the RUN path above, which gets its deferral for free from
    // the promise. `onDropped` reaches a `setState` in `Workspace` (it reopens
    // the database picker), and calling it straight from this effect body is a
    // parent-state update during the child's effect — the pattern this codebase
    // pins as an error. A microtask is the smallest thing that gets it out of the
    // effect while still landing before paint.
    queueMicrotask(() => notifyDropped?.());
    return undefined;
  }, [status, documentLoaded, deadlineTick, t]);

  return null;
}
