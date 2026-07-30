import { useCallback, useEffect, useRef, useState } from "react";
import { Toast } from "@douyinfe/semi-ui";
import { useConnectionState, useOrpcWs } from "@orpc-ws/react";
import { useTranslation } from "react-i18next";
import { State } from "../data/constants";
import { useSaveState, useUndoRedo } from "../hooks";
import { whenDocumentReady } from "./documentReady";
import { resetSyncStatus, setSyncStatus } from "./editGuard";
import { HANDSHAKE_ADOPT, planHandshake } from "./handshake";
import * as opQueue from "./opQueue";
import { onRemoteApplied, runAsRemote } from "./remoteOrigin";
import { REPAIR_RUN, REPAIR_SCHEDULE, planRepair } from "./repairScheduler";
import { deriveSyncStatus } from "./syncStatus";
import useDiagramDocument from "./useDiagramDocument";

/**
 * Floor between two repairs. A repair requested inside the window is COALESCED
 * into one trailing repair at the window's end, never dropped — see the repair
 * effect for why dropping was wrong.
 */
const REPAIR_MIN_INTERVAL_MS = 2000;

/**
 * Wires the editor's document to the backend's — which, since chunk 5 phase 3,
 * is the SOURCE OF TRUTH: MCP tools apply their ops to it whether or not a
 * browser is attached. This component is what makes the tab a view of that
 * state instead of an independent copy of it.
 *
 * Renders nothing. Mounted next to `<RemoteControlHandlers>` so it sits below
 * `<OrpcWs>` (where the client lives) and inside the editor's entity contexts
 * (where the document lives).
 *
 * ## The handshake
 *
 * On every transition INTO `connected`:
 *
 *   1. wait for the editor's own load to COMMIT (`whenDocumentReady`) — see
 *      that module for the ordering guarantee, and for why offering too early
 *      loses the user's diagram;
 *   2. `openDiagram({ state })` — OFFER the local document and ask who wins;
 *   3. `planHandshake` turns the verdict into keep-or-adopt (./handshake.js);
 *   4. on ADOPT, replace the editor's document with the server's BEFORE the
 *      queue opens: an op derived from the pre-adoption document describes a
 *      state the backend does not have;
 *   5. record the generation and open the queue's transport. Until this point
 *      every local edit is dropped, which is exactly right — an op that
 *      predates the handshake describes a state the backend never had.
 *
 * Since chunk 6 the tab does not merely DROP those pre-handshake edits, it
 * refuses to make them: this component publishes the sync status that the
 * read-only gate (./editGuard.js) enforces, and the gate opens on step 5's
 * success and nowhere else.
 *
 * The effect is CANCELLATION-SAFE: two awaits sit between "connected" and the
 * transport being installed, and a disconnect (or an unmount) in that window
 * must not install a transport for a socket that is gone.
 *
 * ## The 30s divergence watchdog: DELIBERATELY NOT BUILT
 *
 * A periodic "compare my generation against the server's and resync if they
 * disagree" timer was considered and SKIPPED. The two windows in which a tab
 * can be wrong are already covered — a rejected op triggers the repair pull
 * below, and any reconnect re-runs the handshake and adopts — so a watchdog
 * would be a second, always-on mechanism guarding a gap nobody has observed,
 * paid for with a permanent background poll on every open tab. Revisit if a
 * real divergence ever shows up; until then, KISS.
 */
export default function SyncBridge() {
  const client = useOrpcWs();
  const { status } = useConnectionState(client);
  const { readDocument, writeDocument } = useDiagramDocument();
  const { setSaveState } = useSaveState();
  const { setUndoStack, setRedoStack } = useUndoRedo();
  const { t } = useTranslation();
  /**
   * Has `openDiagram` resolved and the transport been installed for the
   * CURRENT connection? Kept here, not in the store, because it is only
   * meaningful paired with `status` — a stale `true` carried across a
   * reconnect would call a tab synced while its handshake is still in flight.
   */
  const [handshakeDone, setHandshakeDone] = useState(false);
  const everConnectedRef = useRef(false);
  /**
   * Has the CURRENT run of failing handshakes already been reported?
   *
   * Latched, not per-attempt: the library reconnects forever with backoff, and a
   * handshake that fails for a structural reason (an offer the backend's schema
   * rejects — an unknown `database`, a numeric entity id) fails again on every
   * one of those attempts. One toast per attempt would be a toast every second
   * rising to every thirty, permanently. Cleared on the next SUCCESSFUL
   * handshake, so a later, unrelated failure is reported again.
   *
   * A ref rather than state because nothing renders from it, and because it must
   * survive the connection effect's own teardown — which is precisely what
   * happens between two attempts.
   */
  const handshakeFailedRef = useRef(false);
  /**
   * `t`, reachable from the connection effect WITHOUT that effect depending on
   * it.
   *
   * `t`'s identity changes when the language does, and the connection effect is
   * the one effect in this file that must not re-run for a cosmetic reason: a
   * re-run tears the transport down and re-offers `openDiagram`, which the
   * backend answers with `pull` (it already has this session), so the tab adopts
   * and CLEARS ITS UNDO/REDO STACKS. Losing the user's history because they
   * switched the UI language is not a trade anybody would make. The repair effect
   * below can afford `t` in its deps — re-subscribing an error listener costs
   * nothing — and keeps it for readability.
   */
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);

  /**
   * Publish the read-only gate's status (./editGuard.js). `<SyncBridge>` is
   * the only place that can see BOTH halves of it — the socket's state and
   * whether the handshake for that socket finished — and it mounts only when
   * remote control is enabled, so `enabled: true` is a fact here rather than
   * another env read. The unmount resets to the module's boot status instead
   * of leaving the app pinned to a stale `synced`.
   */
  useEffect(() => {
    if (status === "connected") everConnectedRef.current = true;
    setSyncStatus(
      deriveSyncStatus({
        enabled: true,
        connection: status,
        handshakeDone,
        everConnected: everConnectedRef.current,
      }),
    );
  }, [status, handshakeDone]);
  useEffect(() => resetSyncStatus, []);

  // A server->client push mutates the contexts directly, so the Workspace's
  // autosave effect only notices it when a collection's LENGTH changed. Mark
  // the document dirty on every applied push instead.
  useEffect(() => onRemoteApplied(() => setSaveState(State.SAVING)), [setSaveState]);

  /**
   * Replace the editor's document with the backend's.
   *
   * THE UNDO/REDO STACKS ARE CLEARED. Every entry in them references entities
   * of the document being replaced — ids that may not exist in the adopted one,
   * and array indices (areas and notes are index-addressed) that certainly do
   * not line up. Replaying one would either throw inside a context updater or,
   * worse, silently edit whichever entity now sits at that index. Losing the
   * history across an adoption is a real cost; corrupting a restore is a worse
   * one, and there is no third option short of rebasing the stacks, which is
   * not something a diff-free history model can do.
   *
   * `setSaveState(SAVING)` is explicit rather than left to the `onRemoteApplied`
   * listener above: the adoption IS the reason IndexedDB must be rewritten, and
   * that should not depend on another subscription happening to be mounted.
   *
   * Stable identity — every dependency is a `useState` setter or a `[]`-bound
   * callback — so the effects below can depend on it without re-running.
   */
  const adoptDocument = useCallback(
    (state) => {
      runAsRemote(() => writeDocument(state));
      setUndoStack([]);
      setRedoStack([]);
      setSaveState(State.SAVING);
    },
    [writeDocument, setUndoStack, setRedoStack, setSaveState],
  );

  // ## Repairing a rejected submit
  //
  // The queue clears its buffer on failure and asks to be repaired. The repair
  // is a `pullDiagram` — take the authoritative state — because the backend's
  // copy is now the complete one. (Phase 2 re-pushed the editor's document
  // instead, and had to: the backend was a shadow that MCP writes never reached,
  // so restoring from it would have deleted whatever the AI had just created.
  // The tools writing through `DiagramStateService` is what inverted that.)
  //
  // COALESCED, NOT RATE-LIMITED, and NEVER OVERLAPPING. An AI creating notes in
  // a burst can trip one rejection per note. Refusing the ones inside the window
  // would spam an error toast over routine activity, so a repair inside the
  // window schedules ONE trailing repair — and because a pull reads the
  // authoritative state AT FIRE TIME, that one covers the whole burst. WHEN to
  // run is decided by `planRepair` (./repairScheduler.js), consulted both when
  // an error arrives AND again when the trailing timer fires; the second
  // consultation is what keeps two repairs from ever being in flight together,
  // which the transport borrowing below makes essential rather than merely tidy.
  //
  // FAILURE ATTRIBUTION IS EXACT. The repair no longer rides the op queue, so
  // there is no "was that error mine or somebody else's?" to get wrong: this
  // pull's own promise is the answer, and the toast fires only when it rejects.
  // (Phase 2 tracked a pipeline-wide `awaiting` flag and could blame the repair
  // for an unrelated op failing behind it.)
  //
  // THE QUEUE IS SUSPENDED FOR THE DURATION OF THE PULL, and that is a tradeoff
  // rather than a free win. Left running, a user edit made during the round trip
  // would commit on the backend AFTER the pull read its snapshot, and the
  // adoption would then overwrite it locally — so the edit disappears from the
  // editor while surviving on the backend, and the next derived SET (computed
  // from the adopted arrays) quietly deletes it there too. Divergence, silently.
  // Dropping the transport instead means such an edit is applied locally, never
  // submitted, and then overwritten by the adoption: the tab and the backend end
  // up AGREEING, at the cost of losing one edit made inside a sub-second window
  // on an already-failing path. Consistent-and-convergent beats
  // silently-divergent.
  //
  // The alternative — compare the pulled generation against the queue's and loop
  // until they match — was rejected: it is a retry protocol with its own
  // liveness question, added to an ERROR path that is meant to be simple enough
  // to trust.
  //
  // BORROWING HAS TEETH, so all three of its failure modes are closed: the
  // scheduler refuses to start a second repair while one is in flight (checked
  // again at timer-fire time, not only on arrival), `run` refuses to borrow a
  // transport that is already `null`, and the pull carries an abort deadline so
  // a socket that stops answering without rejecting cannot hold the borrow for
  // the rest of the session. Any one of them missing lets a repair hand `null`
  // back to a live queue, which is an invisible, permanent sync outage.
  const repairRef = useRef({ lastAt: 0, timer: null, pending: false, inFlight: false });
  useEffect(() => {
    const repair = repairRef.current;
    let cancelled = false;

    const run = async () => {
      // BORROW OR BAIL. A null transport means one of two things and neither is
      // a state to start a repair from: the socket is down (the reconnect
      // handshake will resync anyway), or another repair is already holding it
      // (its pull covers this failure too). Starting anyway is precisely how a
      // second repair used to capture `suspended = null` and then hand that null
      // back — leaving the tab connected but silently submitting nothing.
      // `planRepair` should already have prevented this; the check is here
      // because the cost of being wrong is an invisible, session-long outage.
      const suspended = opQueue.getTransport();
      if (suspended === null) return;

      repair.lastAt = Date.now();
      repair.pending = false;
      repair.inFlight = true;
      // Suspend, then capture the epoch OF OUR OWN removal. Restoring is
      // conditional on that epoch still being current, so anyone who installs a
      // transport later wins: the connection effect below on disconnect or
      // reconnect, or (defensively) another borrower.
      opQueue.setTransport(null);
      const epoch = opQueue.getTransportEpoch();
      // True once SOMEBODY ELSE has installed or removed a transport — a
      // disconnect, a completed reconnect handshake, or another borrower. Their
      // decision is newer than this repair's, so it wins outright.
      const takenOver = () => opQueue.getTransportEpoch() !== epoch;
      // A pull with no deadline would hold the borrow forever if the socket
      // stops answering without rejecting — the queue would stay suspended for
      // the rest of the session. Same bound as an op submit.
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), opQueue.CALL_TIMEOUT_MS);
      try {
        const { generation, state } = await client.rpc.pullDiagram(undefined, {
          signal: controller.signal,
        });
        // Somebody else took the transport while this pull was in flight, so
        // their view of the session is newer than this snapshot: leave it alone.
        if (cancelled || takenOver()) return;
        adoptDocument(state);
        opQueue.setGeneration(generation);
      } catch (error) {
        if (cancelled || takenOver()) return;
        console.warn("[SyncBridge] pullDiagram repair failed:", error);
        Toast.error(t("diagram_sync_failed"));
      } finally {
        clearTimeout(timer);
        repair.inFlight = false;
        // Gated on the epoch ALONE, deliberately not on `cancelled`: this
        // effect can be torn down for reasons that leave the socket up (a
        // language change re-runs it), and a repair that borrowed the transport
        // must always give it back or the tab stops syncing for good.
        if (!takenOver()) opQueue.setTransport(suspended);
      }
    };

    /** Apply a `planRepair` verdict. Shared by the error arrival and the timer. */
    const applyPlan = (plan) => {
      if (plan.action === REPAIR_RUN) {
        void run();
        return;
      }
      if (plan.action !== REPAIR_SCHEDULE) return;
      repair.pending = true;
      repair.timer = setTimeout(() => {
        repair.timer = null;
        // Release the slot HERE, not inside run(): run() can bail before its
        // own `pending = false` line (null transport), and a pending flag that
        // nobody clears makes every future error hit REPAIR_IGNORE — the
        // repair path would be silently dead for the rest of the session.
        repair.pending = false;
        // RE-DECIDE at fire time. The world moved while this timer slept — most
        // importantly a repair may now be in flight — and firing blind is what
        // produced overlapping repairs. `pending: false` because this timer IS
        // the pending repair, consuming its own slot.
        applyPlan(
          planRepair({
            pending: false,
            inFlight: repair.inFlight,
            sinceMs: Date.now() - repair.lastAt,
            minIntervalMs: REPAIR_MIN_INTERVAL_MS,
          }),
        );
      }, plan.delayMs);
    };

    const offError = opQueue.onError((kind) => {
      // Only APPLICATION errors are repaired — a transport error means the
      // socket is going away and the reconnect handshake resyncs anyway.
      if (kind !== "application") return;
      applyPlan(
        planRepair({
          pending: repair.pending,
          inFlight: repair.inFlight,
          sinceMs: Date.now() - repair.lastAt,
          minIntervalMs: REPAIR_MIN_INTERVAL_MS,
        }),
      );
    });

    return () => {
      cancelled = true;
      offError();
      if (repair.timer !== null) {
        clearTimeout(repair.timer);
        repair.timer = null;
        repair.pending = false;
      }
    };
  }, [adoptDocument, client, t]);

  useEffect(() => {
    if (status !== "connected") {
      // No `setHandshakeDone(false)` here: this effect's own cleanup already
      // ran it for the connection that just went away, and re-doing it in the
      // body would be a setState in an effect body (cascading render).
      opQueue.setTransport(null);
      opQueue.reset();
      return undefined;
    }

    let cancelled = false;
    void (async () => {
      try {
        await whenDocumentReady();
        if (cancelled) return;
        const plan = planHandshake(await client.rpc.openDiagram({ state: readDocument() }));
        if (cancelled) return;
        // ORDER MATTERS: adopt, then install the transport. A local edit made
        // against the pre-adoption document describes a state the backend does
        // not have, and `submitOp` drops silently while the transport is null —
        // which is the behaviour we want for exactly that window.
        // (`setGeneration` is bookkeeping; its position is cosmetic.)
        if (plan.action === HANDSHAKE_ADOPT) adoptDocument(plan.state);
        opQueue.setGeneration(plan.generation);
        opQueue.setTransport(client.rpc);
        // LAST, and only on the success path: this is what opens the read-only
        // gate (./editGuard.js). Announcing it any earlier would let a user
        // edit run against a document the handshake is still about to replace,
        // through a transport that is not installed yet — the two ways a
        // pre-handshake edit is lost.
        setHandshakeDone(true);
        // The episode is over; a future failure is news again.
        handshakeFailedRef.current = false;
      } catch (error) {
        // A failed handshake leaves the transport closed, so the GUI does not
        // sync until a later connect retries it.
        console.warn("[SyncBridge] openDiagram failed:", error);
        // AND IT IS NOT A SILENT STATE. The tab is left read-only AND unable to
        // swap documents (both gate on the sync status this component
        // publishes), which from the user's side is an editor that has simply
        // stopped accepting input — a soft-lock with no cause on screen. The
        // banner says "connecting", which is true and useless: an offer the
        // backend's schema rejects will be rejected identically on every retry,
        // so "connecting" never resolves.
        //
        // ONCE PER FAILURE EPISODE, matching the repair path's restraint above
        // (this file's rule is: coalesce, never spam). `cancelled` is
        // deliberately NOT consulted — a handshake that failed did so whether or
        // not its effect has since been torn down, and the tab is left in the
        // same state either way.
        if (!handshakeFailedRef.current) {
          handshakeFailedRef.current = true;
          Toast.error(tRef.current("diagram_handshake_failed"));
        }
      }
    })();

    return () => {
      cancelled = true;
      // The client behind this transport is about to be replaced (status
      // change) or DISPOSED (unmount, when `<OrpcWs>` tears the client down).
      // Holding it would leave the queue submitting into a dead socket.
      opQueue.setTransport(null);
      // ...and the gate shuts with it: the handshake this flag describes was
      // for the connection being torn down.
      setHandshakeDone(false);
    };
  }, [status, client, readDocument, adoptDocument]);

  return null;
}
