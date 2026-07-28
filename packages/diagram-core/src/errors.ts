/**
 * Typed error thrown by every `applyOp` / selector failure.
 *
 * The GUI handlers throw plain `Error`s whose MESSAGES are part of the
 * observable behaviour (they surface to MCP tool callers), so the messages
 * are reproduced verbatim here; the `code` is the machine-readable addition.
 */
export type DiagramCoreErrorCode =
  /** Op payload failed zod validation. */
  | "VALIDATION"
  /** Addressed entity does not exist. */
  | "NOT_FOUND"
  /**
   * Well-formed op the domain deliberately refuses — the request is legible
   * and addresses something real, but the operation itself is not offered.
   *
   * CURRENTLY THROWN NOWHERE. It covered `add*` with non-null `data`, which is
   * now a supported materialized append (see ops.ts). Kept for union
   * completeness and because "we understood you and still say no" is a
   * genuinely distinct answer from `VALIDATION` (malformed) and `NOT_FOUND`
   * (missing) that a future op will want. It maps to `BAD_REQUEST` at the ORPC
   * boundary alongside `VALIDATION`.
   */
  | "UNSUPPORTED";

export class DiagramCoreError extends Error {
  readonly code: DiagramCoreErrorCode;
  /** Optional machine-readable context (zod issues, ids, ...). */
  readonly details: unknown;

  constructor(code: DiagramCoreErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "DiagramCoreError";
    this.code = code;
    this.details = details;
    // Keep `instanceof` working when the CJS build is transpiled down.
    Object.setPrototypeOf(this, DiagramCoreError.prototype);
  }
}

export function isDiagramCoreError(error: unknown): error is DiagramCoreError {
  return error instanceof DiagramCoreError;
}
