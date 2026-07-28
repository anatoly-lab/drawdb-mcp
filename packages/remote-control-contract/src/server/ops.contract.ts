// Feature fragment: OPS (GUI client -> server).
//
// Wire command: submitOp.
//
// The GUI's local edits are expressed as `Op`s from `@drawdb-mcp/diagram-core`
// and submitted here for the backend to validate, apply and persist. The op
// vocabulary is the domain's, not a second wire-only shape — `opSchema` is
// re-exported through `../schemas.js` so both directions of the socket draw
// from the same module (see the header of ../schemas.ts).
//
// OUTPUT IS THE GENERATION, NOT THE STATE. `submitOp` deliberately does not
// echo the new diagram: the submitter already knows what its own op did, and
// shipping a whole diagram per keystroke would dwarf the op itself. The
// monotonically-rising `generation` is the sync token — a client that sees a
// value it did not expect knows it has drifted and can `pullDiagram`.

import { oc } from "@orpc/contract";
import { z } from "zod";

import { opSchema } from "../schemas.js";

export const opsServerContract = {
  submitOp: oc
    .input(
      z.object({
        op: opSchema,
      }),
    )
    .output(
      z.object({
        /** The state version AFTER this op committed. Starts at 0, +1 per commit. */
        generation: z.number().int().nonnegative(),
      }),
    ),
};
