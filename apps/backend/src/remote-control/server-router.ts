import { implement, ORPCError } from "@orpc/server";
import { serverContract } from "@drawdb-mcp/remote-control-contract";
import { isDiagramCoreError } from "@drawdb-mcp/diagram-core";
import type { Op } from "@drawdb-mcp/diagram-core";

import type { DiagramStateService } from "../diagram-state";

/**
 * The client -> server half of the remote-control protocol: what the GUI calls
 * on the backend (`submitOp`, `openDiagram`, `pullDiagram`).
 *
 * This module is deliberately THIN. Every procedure is one line of ORPC glue
 * around a plain function below, and those plain functions do nothing but call
 * `DiagramStateService` and translate its errors. No state, no queueing, no
 * validation of its own — all three live in the service, which is the single
 * writer and the only thing allowed to answer "what is the diagram now".
 *
 * WHY THE HANDLER BODIES ARE SEPARATE EXPORTED FUNCTIONS: they are the part
 * worth unit-testing (error mapping, which calls queue and which do not), and
 * calling them directly keeps `test/remote-control/server-router.test.ts` free
 * of ORPC's procedure-invocation machinery. The router below is then small
 * enough to read as obviously correct.
 *
 * THE GUI USES ALL THREE: `openDiagram` on every connect, `submitOp` for every
 * local edit, and `pullDiagram` to repair after the backend rejects one of its
 * ops. Since chunk 5 phase 3 the state behind them is the SOURCE OF TRUTH, not
 * a shadow — the MCP tools write it too — so a `pull` verdict is something the
 * client adopts rather than argues with.
 */

const os = implement(serverContract);

/**
 * Translate a domain failure into the ORPC error the GUI will see.
 *
 * Mirrors what the GUI does in the OTHER direction (`apps/gui/src/remote-
 * control/ws.js`): a domain rejection becomes a `BAD_REQUEST` carrying the
 * original message plus the original error as `cause`, because ORPC masks
 * unknown errors as a message-less INTERNAL_SERVER_ERROR and a caller with no
 * message has nothing to act on.
 *
 * `NOT_FOUND` is the one code that earns its own status — "you addressed
 * something that isn't there" is a different fix from "your payload is wrong".
 *
 * ANYTHING ELSE IS RETHROWN UNCHANGED. A store failure or a genuine bug is not
 * the caller's fault and must not be dressed up as a client error; letting it
 * through as an INTERNAL_SERVER_ERROR is the honest answer.
 */
export function toOrpcError(error: unknown): never {
  if (isDiagramCoreError(error)) {
    switch (error.code) {
      case "VALIDATION":
      case "UNSUPPORTED":
        throw new ORPCError("BAD_REQUEST", { message: error.message, cause: error });
      case "NOT_FOUND":
        throw new ORPCError("NOT_FOUND", { message: error.message, cause: error });
    }
  }
  throw error;
}

/**
 * `submitOp`: apply one op and report the generation it committed.
 *
 * The op is validated TWICE — once by the contract's input schema at the wire
 * boundary, once by `parseOp` inside `applyOp`. That is deliberate
 * defence-in-depth, not an oversight: the service is also called directly
 * (tests, and any future in-process caller), so the reducer cannot assume a
 * contract ran first, and the wire schema cannot be dropped without losing the
 * boundary check for everything else. Zod parsing an already-valid op is cheap.
 */
export async function submitOp(
  diagram: DiagramStateService,
  op: Op,
): Promise<{ generation: number }> {
  try {
    const { generation } = await diagram.applyWithMeta(op);
    return { generation };
  } catch (error) {
    toOrpcError(error);
  }
}

/**
 * `openDiagram`: the handshake. The service decides adopt-vs-pull; this just
 * forwards the verdict.
 */
export async function openDiagram(
  diagram: DiagramStateService,
  state: unknown,
): Promise<Awaited<ReturnType<DiagramStateService["openSession"]>>> {
  try {
    return await diagram.openSession(state);
  } catch (error) {
    toOrpcError(error);
  }
}

/**
 * `pullDiagram`: a pure read, so it does NOT go through the writer queue — see
 * the "Reads bypass the queue" section of `DiagramStateService`. Both values
 * are read in one synchronous step, so they always describe the same commit.
 *
 * RETURNS THE LIVE STATE BY REFERENCE, not a clone. Safe over the wire because
 * ORPC's output validation rebuilds the value and then serialises it (see
 * `validateOutput` in @orpc/server) — the GUI never receives an alias. An
 * in-process caller does get the live object, and inherits `getState()`'s
 * must-not-mutate contract; cloning here would tax every pull to defend
 * against a caller that is already breaking a documented rule.
 */
export function pullDiagram(diagram: DiagramStateService): {
  generation: number;
  state: ReturnType<DiagramStateService["getState"]>;
} {
  return { generation: diagram.getGeneration(), state: diagram.getState() };
}

/**
 * Build the router `OrpcWsModule` serves, bound to one `DiagramStateService`.
 *
 * A FACTORY, not a module-level constant, because the service is a DI
 * instance: `AppModule`'s `forRootAsync` factory injects it and calls this.
 */
export function createServerRouter(diagram: DiagramStateService) {
  return {
    submitOp: os.submitOp.handler(({ input }) => submitOp(diagram, input.op)),
    openDiagram: os.openDiagram.handler(({ input }) => openDiagram(diagram, input.state)),
    pullDiagram: os.pullDiagram.handler(() => pullDiagram(diagram)),
  };
}

/** The router's concrete shape — `AppModule` needs it to annotate its factory. */
export type ServerRouter = ReturnType<typeof createServerRouter>;
