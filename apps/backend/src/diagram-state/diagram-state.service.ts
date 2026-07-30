import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import type { OnModuleInit } from "@nestjs/common";
import {
  applyOp,
  createEmptyState,
  deepClone,
  diagramStateSchema,
  DiagramCoreError,
  resolveDeps,
  withTypeDefaults,
} from "@drawdb-mcp/diagram-core";
import type {
  DiagramCoreDeps,
  DiagramCoreDepsInput,
  DiagramState,
  Op,
  OpResult,
} from "@drawdb-mcp/diagram-core";
import { nanoid } from "nanoid";
import type { z } from "zod";

import { DIAGRAM_STATE_STORE } from "./diagram-state.store";
import type { DiagramStateStore } from "./diagram-state.store";

/** An op's result plus the generation its commit produced. */
export interface ApplyOutcome<R> {
  result: R;
  /** The state version AFTER this op committed. */
  generation: number;
}

/**
 * The verdict of {@link DiagramStateService.openSession}.
 *
 * `adopted` — the server had no session and took the caller's state; there is
 * no `state` field because it would be the payload the caller just sent.
 * `pull` — the server already had one, the offer was DISCARDED (nothing
 * written) and `state` is what the caller must adopt instead.
 *
 * The `pull` arm carries the LIVE state by reference, not a clone — same
 * bargain as `getState()`. Over the wire that is invisible (ORPC's output
 * validation rebuilds and serialises the value before it leaves the process),
 * and an in-process caller inherits `getState()`'s must-not-mutate contract.
 */
export type OpenSessionOutcome =
  | { mode: "adopted"; generation: number }
  | { mode: "pull"; generation: number; state: DiagramState };

/**
 * How many zod issues a validation failure's MESSAGE may name.
 *
 * See `validationError` for why an uncapped list is a real problem rather than
 * an untidy one. The full set always survives on the error's `details`.
 */
const MAX_REPORTED_ISSUES = 10;

/**
 * DI token for an optional {@link DiagramCoreDepsInput} override.
 *
 * Nothing provides it in production — the service builds the headless defaults
 * below. It exists so a caller can inject a deterministic
 * `generateId` without reaching into the service's internals.
 */
export const DIAGRAM_CORE_DEPS = "DIAGRAM_CORE_DEPS";

/**
 * The backend's authoritative diagram state.
 *
 * Owns one `DiagramState` (`@drawdb-mcp/diagram-core`) and is the ONLY thing
 * allowed to mutate it. Every write goes through `apply()`, which validates
 * the op, reduces it with the core's pure `applyOp`, and persists the result
 * through a {@link DiagramStateStore}.
 *
 * ## Concurrency: one serialised writer
 *
 * MCP tool calls arrive concurrently on the HTTP server and `applyOp` is a
 * read-modify-write over a single field, so unsynchronised callers would
 * interleave and lose writes (`apply(a)` reads state S, `apply(b)` reads the
 * same S, whichever finishes last wins). `enqueue()` therefore chains every
 * write onto a single promise — a mutex — so tasks run strictly one at a time,
 * in the order `apply()` / `replaceState()` were CALLED (the chain is extended
 * synchronously, before any await). This queue is the whole concurrency story
 * of the backend-as-source-of-truth architecture; it is covered by
 * `test/diagram-state/queue.test.ts`.
 *
 * ## Reads bypass the queue — deliberately
 *
 * `getState()` is synchronous and is NOT routed through the queue. That is a
 * decision, not an oversight:
 *
 * - Because writes commit only AFTER persist (below), `apply()` resolves only
 *   once its state is the live one. So a caller that AWAITS its writes before
 *   reading gets read-after-write consistency for free — which is every
 *   caller a request handler can produce.
 * - A read concurrent with an UNAWAITED write has no defined order to respect
 *   in the first place; queueing the read would pick one arbitrary answer
 *   rather than a correct one, at the cost of making every read async.
 * - `getState()` therefore always returns a whole, committed, self-consistent
 *   snapshot — never a half-applied one — because the reducer is immutable
 *   and the field is swapped in one assignment.
 *
 * `get_diagram` / `get_table` / the three exports are exactly that: a plain
 * `getState()` plus a core selector or codec. `getGeneration()` and
 * `hasSessionState()` are sync for the same reasons.
 *
 * ## Generation and session
 *
 * `generation` is a monotonic commit counter, NOT a wall clock or a hash: it
 * starts at 0 and rises by exactly one per COMMITTED write (`apply`,
 * `replaceState`, an ADOPTED `openSession`). A write whose `store.save`
 * rejects commits nothing and therefore does not bump it — the counter counts
 * states that exist, so a client holding generation N can trust that N still
 * describes a state the server actually served.
 *
 * `hasSession` is an EXPLICIT flag, never derived from "is the diagram empty".
 * The two are not the same question: a user can legitimately own an empty
 * diagram, and inferring "no session" from emptiness would let the next
 * `openSession` silently overwrite it. It is true after a restore from the
 * store found a snapshot, and after any committed write.
 *
 * ## Atomicity: commit after persist
 *
 * The in-memory state is assigned only after `store.save()` resolves. A
 * rejected save therefore leaves the service exactly as it was and propagates
 * the error to the caller — no rollback path to get wrong, and state and store
 * can never diverge. The cost is that the queue is held for the duration of
 * the save, which is intentional: the next op must not read a state whose
 * persistence is still in doubt.
 *
 * ## The commit invariant: every committed state parses under the wire schema
 *
 * `validate -> save -> commit` in that order, for EVERY write, in the one
 * private `persistAndCommit()` below. The state a write produces is checked
 * against `diagramStateSchema` — the very schema the remote-control contract
 * uses to serialise `pullDiagram` / the `openDiagram` pull verdict — and a
 * state that fails it is rejected instead of stored.
 *
 * WHY THIS IS NOT PARANOIA: the op vocabulary is not uniformly strict. The
 * `importDiagram` op's payload is deliberately LOOSE
 * (`diagramImportSchema`: seven optional arrays of `z.looseObject({})`), because
 * it has to keep accepting legacy/hand-written diagrams. So a SINGLE import op
 * — from the `import_diagram` MCP tool, or from the GUI's DOC submit — could
 * commit entities the strict entity schemas reject (numeric table ids are the
 * case that actually happened). The state then still SERVES fine, but every
 * read that goes over the socket fails ORPC's OUTPUT validation server-side:
 * `pullDiagram` throws, `openDiagram`'s pull verdict throws, every subsequent
 * `submitOp` is answered with a rejection the GUI repairs by pulling — which
 * throws again. The store is bricked, and no reconnect can recover it; only an
 * MCP import of a valid diagram or a restart can. Validating the RESULT closes
 * that hole for every caller at once, rather than per loose entry point: an op
 * whose payload the domain tolerates but whose result the wire cannot carry is
 * refused at the boundary that owns the state.
 *
 * PLACED BEFORE `store.save()`, so a rejected write leaves state, store,
 * generation and `hasSession` exactly as they were — the same all-or-nothing
 * guarantee a failing save gets, for the same reason.
 *
 * THE PARSE RESULT IS DISCARDED ON PURPOSE. Zod REBUILDS every object its
 * schema describes, so committing `parsed.data` would swap the reducer's own
 * object graph for a structurally-equal copy: the structural sharing between
 * successive states would be lost, and the entity an op RETURNS would no longer
 * be the entity in the committed state (`getState().tables.at(-1) === result`).
 * The parse is a CHECK; the value committed is the reducer's.
 *
 * NOT CHECKED: the snapshot `onModuleInit` restores. Whatever a store holds was
 * validated on the way in (that is what this invariant buys), and failing BOOT
 * over a snapshot written by an older build would be a worse failure than
 * serving it. A persistent store added in v2/v3 may want to revisit that.
 *
 * ## Re-entrancy: do not await a write from inside a write
 *
 * `apply()` / `replaceState()` must never be CALLED-AND-AWAITED from inside a
 * task already running on the queue: the inner call parks behind the outer
 * one's own tail, which cannot advance until the outer task returns —
 * a deadlock. Calling without awaiting (fire-and-forget, e.g. from a store
 * hook) is safe; it simply lands after the current task.
 *
 * ## Who uses this — everybody (chunk 5, phase 3)
 *
 * This is THE diagram. Two writers, one queue:
 *
 * - **MCP tools** (`src/mcp/primitives/essential/tools/`) `apply()` their op
 *   here FIRST and only then push the committed result to a connected GUI
 *   (`DrawDBClientService.push`). A tool therefore works with no browser
 *   attached at all, which is the whole point of the phase.
 * - **The GUI** drives it through the remote-control server router
 *   (`src/remote-control/server-router.ts`): `openSession` on every connect,
 *   `applyWithMeta` for every local edit, `pullDiagram` when it has to repair.
 *
 * `sessionActive` is never cleared, so every reconnect after the first answers
 * `pull` — and the GUI now ADOPTS that state (`apps/gui/src/sync/handshake.js`),
 * which is correct precisely because the tools write here: the state a
 * reconnecting tab is handed is complete, including everything an AI assistant
 * created while no tab was open.
 */
@Injectable()
export class DiagramStateService implements OnModuleInit {
  private readonly logger = new Logger(DiagramStateService.name);

  /** The last committed state. Always a value `applyOp`/zod produced. */
  private state: DiagramState = createEmptyState();

  /**
   * Tail of the single-writer queue. Always a promise that RESOLVES (failures
   * are swallowed here and surfaced on the per-task promise instead), so one
   * failed op cannot poison every op behind it.
   */
  private tail: Promise<void> = Promise.resolve();

  /**
   * Commit counter. Bumped INSIDE the queue, immediately after the state is
   * swapped — so it is incremented once per state that actually exists, and a
   * rejected `store.save` leaves it (like the state) untouched.
   */
  private generation = 0;

  /**
   * Whether a session has been established (see the class doc). Set alongside
   * `generation`, plus once on a restore that found a snapshot.
   */
  private sessionActive = false;

  /**
   * Core deps for the headless (server-side) reducer:
   *
   * - `generateId: nanoid` — the same id factory the GUI and the MCP tools use.
   * - `pan` — left at the core's origin default. Pan is a viewport concern the
   *   backend has none of; new entities spawn at (0, 0).
   * - `applyFieldTypeDefaults: withTypeDefaults` — the MCP boundary has ALWAYS
   *   back-filled `size` from the datatype's `defaultSize` (it used to live in
   *   the GUI's remote-control handlers), so the state layer that replaces
   *   that path must too, or MCP-created VARCHARs regress to `size:
   *   undefined`. It stays injected rather than defaulted in core because
   *   GUI-internal mutations must keep their own behaviour.
   */
  private readonly deps: DiagramCoreDeps;

  constructor(
    @Inject(DIAGRAM_STATE_STORE) private readonly store: DiagramStateStore,
    @Optional() @Inject(DIAGRAM_CORE_DEPS) depsOverride?: DiagramCoreDepsInput,
  ) {
    this.deps = resolveDeps({
      generateId: () => nanoid(),
      applyFieldTypeDefaults: withTypeDefaults,
      ...depsOverride,
    });
  }

  /**
   * Restore the persisted snapshot, or start from an empty diagram.
   *
   * What keeps an op from landing before the restore is Nest's LIFECYCLE:
   * `onModuleInit` completes before the HTTP server starts listening, so no
   * request-driven op exists yet. Going through the queue here buys something
   * narrower but still worth having — the restore cannot interleave with a
   * write started by any non-request caller (a future scheduler, a test), and
   * ordering stays defined if one ever does.
   *
   * A rejecting `load()` fails module init (and therefore boot) on purpose:
   * silently serving an empty diagram over a store that is merely unreachable
   * would look like data loss.
   */
  async onModuleInit(): Promise<void> {
    await this.enqueue(async () => {
      const restored = await this.store.load();
      // TODO(persistent-store): a restored snapshot is committed WITHOUT the
      // commit invariant's check (see the class doc). Harmless while the only
      // store is `InMemoryDiagramStateStore` — a fresh process cannot restore
      // anything it did not itself validate — but the moment a real store lands
      // behind the `DIAGRAM_STATE_STORE` seam (`diagram-state.store.ts`: Redis /
      // Postgres in v2/v3) a snapshot written by an OLDER build can be
      // wire-invalid, and serving it puts the process straight back into the
      // unpullable state this invariant exists to prevent. Then:
      // `assertCommittable` it, log LOUDLY on failure, and fall back to
      // `createEmptyState()` with `sessionActive` false — an empty diagram the
      // user can overwrite beats a diagram no client can ever pull.
      this.state = restored ?? createEmptyState();
      // A restored snapshot IS a session: it is somebody's diagram, and the
      // next `openSession` must not be allowed to overwrite it. `generation`
      // deliberately stays 0 — nothing was committed here, this is the state
      // the process starts from.
      this.sessionActive = restored != null;
      this.logger.log(
        restored
          ? `Restored diagram state from store (${restored.tables.length} tables)`
          : "No persisted diagram state; starting from an empty diagram",
      );
    });
  }

  /**
   * The current state.
   *
   * MUST NOT BE MUTATED. The core's reducer is immutable and structurally
   * shares untouched collections, so mutating the returned object corrupts
   * every state that shares them (including snapshots already handed to the
   * store). Treat it as read-only; derive, don't edit.
   */
  getState(): DiagramState {
    return this.state;
  }

  /**
   * The current commit counter. Sync for the same reasons as `getState()`.
   */
  getGeneration(): number {
    return this.generation;
  }

  /**
   * Whether a session has been established. Sync for the same reasons as
   * `getState()`.
   */
  hasSessionState(): boolean {
    return this.sessionActive;
  }

  /**
   * Validate, apply and persist a single op.
   *
   * Rejects with the core's `DiagramCoreError` for a bad payload (`VALIDATION`),
   * a missing entity (`NOT_FOUND`), or a RESULT the wire schema cannot carry
   * (`VALIDATION` again — see the commit invariant in the class doc; the
   * `importDiagram` op is the one that can get there), and with whatever the
   * store threw when persistence fails. In every failing case the state,
   * generation and store are unchanged.
   *
   * Signature UNCHANGED (the op's result, nothing else): most callers only
   * ever want that. Callers that also need the commit's `generation` — the
   * remote-control `submitOp` handler — use {@link applyWithMeta}.
   */
  async apply<O extends Op>(op: O): Promise<OpResult<O["type"]>> {
    const { result } = await this.applyWithMeta(op);
    return result;
  }

  /**
   * `apply()` plus the `generation` the commit produced.
   *
   * The generation is read INSIDE the queued task, right after the state is
   * swapped, so it is this op's own commit number — not whatever the counter
   * has drifted to by the time the caller's `await` resumes.
   */
  async applyWithMeta<O extends Op>(op: O): Promise<ApplyOutcome<OpResult<O["type"]>>> {
    return this.enqueue(async () => {
      const { state: next, result } = applyOp(this.state, op, this.deps);
      await this.persistAndCommit(next);
      this.logger.debug(`Applied op ${op.type} (generation ${this.generation})`);
      return { result, generation: this.generation };
    });
  }

  /**
   * Replace the whole state (chunk 5 uses this for the openDiagram handoff:
   * the GUI's current diagram becomes the backend's).
   *
   * Runs on the same queue as `apply`, so a handoff can never interleave with
   * an in-flight op.
   *
   * `state` is typed `unknown`: this is the untrusted-input boundary (chunk 5
   * feeds it a payload off the wire), and the schema below is what makes it a
   * `DiagramState` — pre-declaring the parameter as one would be a lie the
   * callers would have to cast their way into.
   *
   * VALIDATION STRICTNESS: validation runs EAGERLY, before the task is
   * queued — it touches no state, and a malformed payload should fail fast
   * rather than hold a slot behind a long op. The input is parsed with the core's
   * `diagramStateSchema`, so a state arriving over the wire is normalised the
   * same way an op payload is. The schema is loose (unknown keys survive), so
   * this rejects only genuinely malformed states. Zod issues are re-thrown as
   * a `DiagramCoreError` with code `VALIDATION`, matching how the core's own
   * `parseOp` reports them, so callers have one error type to handle.
   *
   * NO ALIASING: the parsed value is `deepClone`d before it is stored. Zod
   * rebuilds only what the schema DESCRIBES — a loose object's unknown root
   * keys and every `z.unknown()` element (table `indices`) come through as the
   * caller's own objects. Without the clone, a caller that kept a reference
   * and mutated it afterwards would be silently editing committed state (and
   * the snapshot already handed to the store). Cloning once, at the one place
   * caller-owned data enters state, mirrors what `applyImportDiagram` does in
   * the core.
   */
  async replaceState(state: unknown): Promise<void> {
    const validated = this.parseState(state);
    await this.enqueue(async () => {
      await this.persistAndCommit(validated);
      this.logger.log(`Replaced diagram state (${validated.tables.length} tables)`);
    });
  }

  /**
   * The GUI handshake: offer a diagram, learn who wins.
   *
   * Returns `adopted` when the server had NO session — the offered state
   * becomes the authoritative one (persisted, generation bumped) and the
   * client keeps showing what it already had. Returns `pull` when a session
   * already exists: the offer is DISCARDED — nothing is written, the store is
   * not touched, the generation does not move — and the authoritative state
   * comes back for the client to adopt instead.
   *
   * WHY THE SERVER DECIDES: only it knows whether it is already holding
   * somebody's work. A client-side rule ("push if my diagram is non-empty")
   * would race every other client and lose data the first time two tabs opened
   * together.
   *
   * Validation runs EAGERLY, outside the queue, exactly like `replaceState`
   * (and reuses its parse + deep-clone path): a malformed offer touches no
   * state and must not hold a queue slot behind a long op. The clone matters
   * here too — an adopted candidate is caller-owned data entering state, and
   * without it a client that kept its reference would be editing committed
   * state from outside the queue.
   *
   * THE `hasSession` READ IS INSIDE THE QUEUE, deliberately. Reading it before
   * enqueuing would let two concurrent `openSession` calls both see "no
   * session" and both adopt, with the second silently discarding the first.
   */
  async openSession(candidate: unknown): Promise<OpenSessionOutcome> {
    const validated = this.parseState(candidate);
    return this.enqueue(async () => {
      if (this.sessionActive) {
        this.logger.log(
          `openSession: session already held; client must pull (generation ${this.generation})`,
        );
        return { mode: "pull" as const, generation: this.generation, state: this.state };
      }
      await this.persistAndCommit(validated);
      this.logger.log(`openSession: adopted client diagram (${validated.tables.length} tables)`);
      return { mode: "adopted" as const, generation: this.generation };
    });
  }

  /**
   * THE write path: validate the resulting state, persist it, commit it.
   *
   * Every write funnels through here (`applyWithMeta`, `replaceState`, an
   * adopting `openSession`) so the commit invariant is structural rather than
   * remembered — see "The commit invariant" in the class doc for what is
   * checked, why the result of a loose op needs checking at all, and why the
   * order is validate-then-save-then-commit.
   *
   * Call only from inside a queued task.
   *
   * `replaceState` / `openSession` pay for one redundant parse here: their
   * candidate already went through `parseState` at the (untrusted-input) entry
   * point. That is deliberate — the choke point is worth more than a parse on
   * the two rarest paths, and skipping it conditionally would put the invariant
   * back in the callers' hands.
   */
  private async persistAndCommit(next: DiagramState): Promise<void> {
    this.assertCommittable(next);
    await this.store.save(next);
    this.commit(next);
  }

  /**
   * Refuse a state the remote-control contract could not carry.
   *
   * `diagramStateSchema` IS the contract's `diagramSchema` (diagram-core owns
   * it; `packages/remote-control-contract/src/server/session.contract.ts`
   * re-exports it), so "parses here" and "survives ORPC output validation on
   * the way to the GUI" are the same statement — which is the property that
   * makes the store un-brickable. That identity is pinned by
   * `test/diagram-state/commit-invariant.test.ts`, because nothing else would
   * notice if the two schemas drifted apart.
   *
   * WHY EVERY WRITE AND NOT JUST THE LOOSE ENTRY POINTS. `importDiagram` is the
   * obvious offender, but it is not the only one: every `update*` op's payload
   * is `<entity>Schema.omit({id}).partial()`, and a `.partial()` of a LOOSE
   * object accepts an EXPLICIT `undefined` on a key the entity requires. One
   * `{ updates: { name: undefined } }` therefore spreads a `name: undefined`
   * into a table and produces wire-invalid state from an ordinary,
   * non-import op. Validating only the loose entry points would leave that
   * open; validating the RESULT covers the whole op vocabulary at once,
   * including ops nobody has written yet.
   *
   * The parsed value is intentionally dropped; see the class doc.
   *
   * COST ON THE ADOPT PATH is knowingly parse + clone + parse: `openSession`
   * validates its untrusted candidate eagerly (outside the queue, so a bad
   * offer never holds a slot), deep-clones it to detach the caller's objects,
   * and gets checked once more here. Three passes over a document, once per
   * connect, in exchange for an invariant no write path can bypass.
   */
  private assertCommittable(next: DiagramState): void {
    const parsed = diagramStateSchema.safeParse(next);
    if (!parsed.success) {
      throw this.validationError(
        "Rejected write: the resulting diagram state is invalid",
        parsed.error,
      );
    }
  }

  /**
   * Swap in a state that the store has ALREADY accepted, and record the commit.
   *
   * The three assignments belong together and must never drift apart: a state
   * that is live but uncounted would let a client miss an update forever.
   * Reached only through `persistAndCommit`, which is what guarantees "only
   * from inside a queued task, only after `store.save` resolved".
   *
   * ONE DELIBERATE EXCEPTION: `onModuleInit` does not go through here. A
   * restore sets `state` and `sessionActive` but leaves `generation` at 0,
   * because nothing was committed — that is the state the process STARTS from,
   * not a new version of it. Bumping there would hand the first client a
   * generation it could never have missed an update before.
   */
  private commit(next: DiagramState): void {
    this.state = next;
    this.generation += 1;
    this.sessionActive = true;
  }

  /** Validate an untrusted state and detach it from the caller's objects. */
  private parseState(state: unknown): DiagramState {
    const parsed = diagramStateSchema.safeParse(state);
    if (!parsed.success) {
      throw this.validationError("Invalid diagram state", parsed.error);
    }
    return deepClone(parsed.data);
  }

  /**
   * One `DiagramCoreError` shape for both state checks.
   *
   * Code `VALIDATION` is what makes a rejection legible to callers: the
   * remote-control router maps it to `BAD_REQUEST` (`toOrpcError`), so a GUI
   * `submitOp` gets a client error it repairs by pulling, and an MCP tool
   * surfaces the message. Every zod issue rides along as `details`, matching how
   * the core's own `parseOp` reports them.
   *
   * THE MESSAGE IS CAPPED at {@link MAX_REPORTED_ISSUES} issues, and that cap is
   * not cosmetic. A wrong-shaped state is wrong PER ENTITY: a legacy 200-table
   * document with numeric ids yields thousands of issues, and the joined string
   * would be hundreds of kilobytes that (a) travel over the socket as an ORPC
   * error message, (b) get warn-logged in full by the remote-control `onError`
   * interceptor, and (c) land verbatim in an AI assistant's context when an MCP
   * tool rethrows. The first few issues already say what is wrong; the count
   * says how big the problem is; `details` keeps everything for machine
   * consumers, which is where an exhaustive list actually belongs.
   */
  private validationError(summary: string, error: z.ZodError): DiagramCoreError {
    const reported = error.issues
      .slice(0, MAX_REPORTED_ISSUES)
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`);
    const omitted = error.issues.length - reported.length;
    const detail =
      omitted > 0 ? `${reported.join("; ")}; … and ${omitted} more` : reported.join("; ");
    return new DiagramCoreError("VALIDATION", `${summary}: ${detail}`, error.issues);
  }

  /**
   * Append `task` to the single-writer queue and return its result.
   *
   * The two assignments below both happen SYNCHRONOUSLY inside this call,
   * which is what makes arrival order the execution order: by the time a
   * second caller reaches `this.tail`, the first has already installed itself.
   * `tail` is deliberately detached from the task's failure so a rejected op
   * does not cascade into the ops queued behind it.
   *
   * NOT RE-ENTRANT: awaiting `apply()`/`replaceState()` from inside a task
   * that is already running on this queue deadlocks — the inner call chains
   * onto a tail the outer task is itself blocking. Fire-and-forget is safe.
   */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}
