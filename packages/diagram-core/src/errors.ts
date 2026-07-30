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
   * THE DIALECT CAPABILITY GATE is what throws it, in three places, all of them
   * the same rule read from two directions (`dbCapabilities` in ./constants.ts):
   *   - `addEnum`  — the diagram's `database` has no first-class enums
   *     (./apply/enums.ts);
   *   - `addType`  — likewise for composite/custom types (./apply/types.ts);
   *   - `setDatabase` — the TARGET dialect cannot hold enums/types the diagram
   *     already has (./apply/diagram.ts).
   * It stays distinct from `VALIDATION` (the payload is malformed) and
   * `NOT_FOUND` (you addressed something that is not there) because "we
   * understood you, everything you named exists, and the answer is still no" is
   * a third thing. At the ORPC boundary it maps to `BAD_REQUEST` alongside
   * `VALIDATION`, so the GUI's op queue classifies it as an application error
   * and repairs by pulling.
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
