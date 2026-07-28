import { ORPCError } from "@orpc/server";
import { onError } from "@orpc/server";
import type { OrpcWsInterceptors } from "@orpc-ws/server-nestjs";

/**
 * The slice of Nest's `Logger` this module needs. Structural on purpose: it
 * keeps the interceptor unit-testable with a two-line fake instead of a real
 * Nest logger (and makes the dependency honest — two levels, nothing else).
 */
export interface ProcedureErrorLogger {
  warn(message: string): void;
  error(message: string): void;
}

/**
 * Client errors — the ones `toOrpcError` produces from a `DiagramCoreError`.
 *
 * These get `warn`: the protocol is WORKING. The caller asked for something
 * invalid or absent and was told so precisely; the GUI turns that into a
 * resync. An operator paging on them would be paging on user typos.
 */
const CLIENT_ERROR_CODES = new Set(["BAD_REQUEST", "NOT_FOUND"]);

/**
 * A central `onError` interceptor for every server-hosted procedure.
 *
 * WHY THIS EXISTS: ORPC masks an unknown error as a message-less
 * `INTERNAL_SERVER_ERROR` on the wire. Without this interceptor a store
 * failure would therefore reach the GUI with no message AND leave nothing in
 * the server log — the single failure mode where nobody has a thread to pull.
 * Here the stack is captured server-side even though the wire stays opaque.
 *
 * COVERAGE: one interceptor covers every procedure at once, including
 * sub-routers spread in later and the library's own heartbeat — that is the
 * point of putting it on the handler rather than on each procedure.
 *
 * IT MUST GO ON `interceptors`, NOT `rootInterceptors`. Root interceptors wrap
 * ORPC's error->response mapping, so by the time they run a procedure throw
 * has already been encoded into a response and `onError` never fires (see
 * `OrpcWsServerOptions.rootInterceptors` in @orpc-ws/server).
 *
 * KNOWN GAP, per the library's own doc: it sees unary failures and
 * AsyncIterable SETUP failures, but not errors thrown mid-stream from an
 * AsyncIterable. Nothing here streams today.
 *
 * The error is RETHROWN unchanged (`onError` semantics) — this observes, it
 * does not handle.
 */
export function createProcedureErrorLogger(
  logger: ProcedureErrorLogger,
): OrpcWsInterceptors[number] {
  return onError((error: unknown) => {
    if (error instanceof ORPCError && CLIENT_ERROR_CODES.has(error.code)) {
      logger.warn(`remote-control procedure rejected: ${error.code} — ${error.message}`);
      return;
    }
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
    logger.error(`remote-control procedure failed: ${detail}`);
  });
}
