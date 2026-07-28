// The SERVER contract: procedures the NestJS backend hosts and the GUI calls.
//
// DIRECTION: client -> server — the ordinary ORPC direction, and the mirror
// image of `../index.ts`'s `clientContract` (server -> client). The two
// together are the whole remote-control protocol, and both live in this one
// package so neither side can drift.
//
// FLAT, like the client contract. `@orpc-ws`'s server `router` option takes a
// plain object whose top-level keys are procedure names (the library spreads
// its own `__orpc_ws_lib__` namespace in alongside them), and the backend
// implements this contract with `implement(serverContract)` — one handler per
// key. Nesting buys nothing here and would break the 1:1 key-to-command
// reading the client contract already established, so every command stays at
// the top level.
//
// COMPOSITION mirrors `clientContract` exactly: each feature owns a colocated
// fragment (`./<feature>.contract.ts`) that exports a plain object of `oc`
// procedures, and this root just SPREADS them into one `oc.router`.

import { oc } from "@orpc/contract";

import { opsServerContract } from "./ops.contract.js";
import { sessionServerContract } from "./session.contract.js";

export const serverContract = oc.router({
  ...opsServerContract, // submitOp
  ...sessionServerContract, // openDiagram, pullDiagram
});
export type ServerContract = typeof serverContract;

export { opsServerContract } from "./ops.contract.js";
export { sessionServerContract } from "./session.contract.js";
