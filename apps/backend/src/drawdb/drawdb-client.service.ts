import { Injectable, Logger } from "@nestjs/common";
import { OrpcWsService, SINGLE_AUTHLESS_KEY } from "@orpc-ws/server-nestjs";
import type { InferContractRouterInputs } from "@orpc/contract";
import type { ClientContract } from "@drawdb-mcp/remote-control-contract";

/** The input each server -> client wire command takes, keyed by command name. */
export type PushInputs = InferContractRouterInputs<ClientContract>;
/** A server -> client wire command name. */
export type PushCommand = keyof PushInputs & string;

/**
 * The backend's ONE-WAY mirror of committed state onto the DrawDB GUI.
 *
 * ## What changed in chunk 5, phase 3
 *
 * This used to be the request path: an MCP tool called `addTable(...)`, the GUI
 * did the work, and its answer WAS the tool's answer. It is now a PUSH FACADE.
 * `DiagramStateService` owns the diagram; a tool applies its op there first and
 * only then calls {@link push} so a connected GUI shows the same thing. The
 * push is an echo of a decision already made, never the decision itself.
 *
 * Two consequences, and they are the point of the whole phase:
 *
 *   - **No GUI is not an error.** Every tool works headlessly; a push with
 *     nobody listening is a debug log and a resolved promise.
 *   - **A failed push is not a failed tool.** The state is already committed
 *     and persisted. Rejecting the tool call would tell the caller its write
 *     did not happen, which would be a lie. So failures are logged at `warn`
 *     and swallowed.
 *
 * BE HONEST ABOUT WHAT A FAILED PUSH COSTS: the GUI is not notified and cannot
 * detect it. Nothing on that side knows a message was meant for it, so the tab
 * stays silently one change behind — no toast, no indicator — until something
 * else resyncs it. Two things eventually do: a reconnect re-runs the handshake
 * and adopts, and a LATER local edit that the backend rejects triggers the
 * GUI's repair pull. Neither is prompt, and neither is guaranteed to happen at
 * all in a quiet session. The invariant this design actually buys is narrower
 * than "self-healing": the AUTHORITATIVE state is always right, and the tab
 * converges on it the next time the two of them talk.
 *
 * `sendCommand` is PRIVATE now, and the 22 typed wrappers are gone: their only
 * callers were the tools, which no longer ask the GUI for anything. `push` is
 * the entire surface, and it is typed off the contract so a command name or
 * payload that does not exist on the wire fails to compile.
 */
@Injectable()
export class DrawDBClientService {
  private readonly logger = new Logger(DrawDBClientService.name);
  // 30 seconds. Must stay ABOVE the GUI's server-driven heartbeat interval
  // (~25s, library-managed by @orpc-ws) — otherwise a push could abort a
  // perfectly healthy but momentarily slow link before the next heartbeat
  // would have confirmed it's still alive. The cost of leaving it this high:
  // a half-open socket (a hard network partition, not a clean disconnect)
  // stalls a push for this entire duration before the abort fires. That is
  // pure latency, not a correctness issue — the diagram state was already
  // committed before the push per the class doc above, so nothing is lost by
  // the wait, only reported late.
  private readonly requestTimeout = 30000; // 30 seconds

  constructor(private readonly orpcWs: OrpcWsService) {}

  /**
   * The typed server->client caller for the single authless GUI connection,
   * or undefined when no GUI is connected.
   */
  private getClient() {
    return this.orpcWs.getConnection<ClientContract>(SINGLE_AUTHLESS_KEY)?.client;
  }

  /**
   * Whether a DrawDB GUI is currently connected.
   *
   * KEPT, but demoted: nothing branches on it to decide whether a tool may run
   * (that was the phase-2 guard, and it is exactly what made the server useless
   * without a browser). It is a logging/skip signal for {@link push} and a
   * diagnostic for callers that want to say "and the GUI saw it too".
   */
  isConnected(): boolean {
    return this.getClient() !== undefined;
  }

  /**
   * Mirror one committed change onto the GUI. NEVER THROWS.
   *
   * @param command a `clientContract` procedure name — the wire-command catalog.
   * @param params  the command's input, MATERIALIZED: for the `add*` commands
   *   that means the finished entity (`{ data: finalTable }`), not the
   *   two-phase `data: null` the tools used to send. The backend already minted
   *   the ids and applied the defaults, so one push replaces the old
   *   create-then-update round trip and the GUI ends up with byte-identical
   *   entities instead of its own independently-created ones.
   */
  async push<K extends PushCommand>(command: K, params: PushInputs[K]): Promise<void> {
    // EVERYTHING is inside the try, including the connection lookup: the
    // NEVER-THROWS contract is only as good as its weakest line, and
    // `getConnection` reaching into library state is not something this method
    // should be assuming cannot fail.
    try {
      if (!this.getClient()) {
        this.logger.debug(`No GUI connected; skipping push of ${command}`);
        return;
      }
      await this.sendCommand(command, params);
    } catch (error) {
      // Deliberately not rethrown — see the class doc. The state is committed;
      // this is the GUI failing to keep up, and the GUI has its own recovery.
      this.logger.warn(
        `Push of ${command} to the GUI failed (state is already committed): ${String(error)}`,
      );
    }
  }

  /**
   * Invoke one server->client procedure and wait for it.
   *
   * PRIVATE since phase 3: the only legitimate reason to call the GUI is to
   * mirror a committed change, which is what {@link push} is. A public escape
   * hatch would let a future tool ask the GUI a question again and quietly
   * reintroduce the browser dependency this phase removed.
   */
  private async sendCommand(command: string, params?: unknown): Promise<unknown> {
    const client = this.getClient();
    if (!client) {
      throw new Error(
        "DrawDB client is not connected. Make sure the DrawDB frontend is running with remote control enabled.",
      );
    }

    // The ORPC caller proxy is dynamic at runtime; the typed surface is
    // keyed by contract procedure names. This single cast is the seam that
    // lets the string-based dispatch work.
    const procedures = client as unknown as Record<
      string,
      (input: unknown, options: { signal: AbortSignal }) => Promise<unknown>
    >;

    // Per-call timeout. The abort signal is threaded through ORPC's client
    // link into the peer, which rejects the pending call with the abort
    // reason AND notifies the GUI to abort the in-flight handler.
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`Command ${command} timed out after ${this.requestTimeout}ms`));
    }, this.requestTimeout);

    try {
      this.logger.debug(`Sending command: ${command}`);
      const result = await procedures[command](params, { signal: controller.signal });
      this.logger.debug(`Command ${command} succeeded`);
      return result;
    } finally {
      clearTimeout(timer);
    }
  }
}
