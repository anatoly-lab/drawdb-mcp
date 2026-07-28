// Feature fragment: SESSION (GUI client -> server).
//
// Wire commands: openDiagram / pullDiagram.
//
// THE HANDOFF PROBLEM. The backend is the source of truth, but the GUI owns a
// diagram too (IndexedDB, restored on load) and may connect long after the
// backend booted. Exactly one of the two has to win, and which one is not a
// client decision — only the server knows whether it already holds a session.
//
// `openDiagram` is therefore a single round trip that both OFFERS the client's
// diagram and ASKS what to do, and the server answers with a discriminated
// verdict:
//   - `adopted` — the server had no session; the offered state became the
//     authoritative one. The client keeps what it is showing.
//   - `pull`    — the server already has a session; the offer was DISCARDED
//     (nothing was written) and the authoritative state comes back with the
//     verdict, so the client can replace its own in the same round trip.
//
// `pullDiagram` is the standalone re-sync for everything after the handshake:
// a client that notices a `generation` gap (or just reconnected) fetches the
// authoritative state without offering anything.

import { oc } from "@orpc/contract";
import { z } from "zod";

import { diagramSchema } from "../schemas.js";

const generation = z.number().int().nonnegative();

export const sessionServerContract = {
  openDiagram: oc
    .input(
      z.object({
        /** The client's current diagram, offered as the session's starting point. */
        state: diagramSchema,
      }),
    )
    .output(
      z.discriminatedUnion("mode", [
        // The offer became the authoritative state. No `state` field: it would
        // be the payload the caller just sent.
        z.object({
          mode: z.literal("adopted"),
          generation,
        }),
        // The offer was discarded. `state` is what the client must adopt.
        z.object({
          mode: z.literal("pull"),
          generation,
          state: diagramSchema,
        }),
      ]),
    ),

  pullDiagram: oc.input(z.void()).output(
    z.object({
      generation,
      state: diagramSchema,
    }),
  ),
};
