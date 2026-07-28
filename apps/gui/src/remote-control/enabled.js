/**
 * Is remote control turned on for this build?
 *
 * Its own module — with no `@orpc-ws/*` import — on purpose: the read-only
 * gate (../sync/editGuard.js) needs the answer at MODULE LOAD, before any
 * React tree exists, and must stay importable from a plain node unit test.
 * `ws.js` cannot serve that role; it pulls in the client library.
 *
 * Docker builds set `VITE_REMOTE_CONTROL_ENABLED=true`; the public standalone
 * build leaves it unset, which is the branch that must change nothing.
 */
export function isRemoteControlEnabled() {
  return import.meta.env.VITE_REMOTE_CONTROL_ENABLED === "true";
}
