import { describe, expect, it } from "vitest";
import {
  SYNC_CONNECTING,
  SYNC_DISCONNECTED,
  SYNC_KICKED,
  SYNC_STANDALONE,
  SYNC_SYNCED,
  deriveSyncStatus,
  isEditable,
} from "../src/sync/syncStatus";

const derive = (overrides) =>
  deriveSyncStatus({
    enabled: true,
    connection: "connecting",
    handshakeDone: false,
    everConnected: false,
    ...overrides,
  });

describe("deriveSyncStatus", () => {
  it("is standalone for EVERY connection state when remote control is off", () => {
    for (const connection of ["connecting", "connected", "disconnected", "kicked"]) {
      expect(deriveSyncStatus({ enabled: false, connection, handshakeDone: true })).toBe(
        SYNC_STANDALONE,
      );
      expect(deriveSyncStatus({ enabled: false, connection, handshakeDone: false })).toBe(
        SYNC_STANDALONE,
      );
    }
  });

  it("is connecting while the socket is still opening", () => {
    expect(derive({ connection: "connecting" })).toBe(SYNC_CONNECTING);
  });

  // THE INVARIANT THIS MODULE EXISTS FOR: an open socket is not a synced tab.
  // Between the two, `submitOp` has no transport and the handshake may still
  // replace the whole document, so a local edit made there is lost twice over.
  it("is connecting - NOT synced - while the handshake is still in flight", () => {
    expect(derive({ connection: "connected", handshakeDone: false })).toBe(SYNC_CONNECTING);
  });

  it("is synced once the handshake has completed", () => {
    expect(derive({ connection: "connected", handshakeDone: true })).toBe(SYNC_SYNCED);
  });

  it("is kicked whatever the handshake did - it is terminal", () => {
    expect(derive({ connection: "kicked", handshakeDone: true, everConnected: true })).toBe(
      SYNC_KICKED,
    );
    expect(derive({ connection: "kicked" })).toBe(SYNC_KICKED);
  });

  it("reports a drop as disconnected only once the tab HAS been connected", () => {
    expect(derive({ connection: "disconnected", everConnected: true })).toBe(SYNC_DISCONNECTED);
    // Never connected: still booting, so "reconnecting" would describe a
    // session that never existed.
    expect(derive({ connection: "disconnected", everConnected: false })).toBe(SYNC_CONNECTING);
  });

  it("treats an unknown connection state as connecting (read-only)", () => {
    expect(derive({ connection: "something-new", everConnected: true })).toBe(SYNC_CONNECTING);
  });

  it("forgets the previous handshake across a reconnect", () => {
    // `handshakeDone` is only ever paired with the CURRENT connection: a stale
    // true must not make a disconnected tab editable.
    expect(derive({ connection: "disconnected", handshakeDone: true, everConnected: true })).toBe(
      SYNC_DISCONNECTED,
    );
  });
});

describe("isEditable", () => {
  it("accepts exactly standalone and synced", () => {
    expect(isEditable(SYNC_STANDALONE)).toBe(true);
    expect(isEditable(SYNC_SYNCED)).toBe(true);
    expect(isEditable(SYNC_CONNECTING)).toBe(false);
    expect(isEditable(SYNC_DISCONNECTED)).toBe(false);
    expect(isEditable(SYNC_KICKED)).toBe(false);
  });

  it("refuses a status it does not know", () => {
    expect(isEditable("who-knows")).toBe(false);
    expect(isEditable(undefined)).toBe(false);
  });
});
