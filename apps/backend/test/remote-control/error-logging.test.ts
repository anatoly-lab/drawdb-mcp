// The central procedure-error logger.
//
// The property that matters: a NON-client failure (store outage, bug) must
// leave a full record in the log, because ORPC masks it as a message-less
// INTERNAL_SERVER_ERROR on the wire and the log is the only surviving detail.
// The level split exists so that user-caused rejections don't drown it.

import { describe, expect, it, vi } from "vitest";
import { ORPCError } from "@orpc/server";
import { DiagramCoreError } from "@drawdb-mcp/diagram-core";

import { createProcedureErrorLogger, toOrpcError } from "../../src/remote-control";

function fakeLogger() {
  return { warn: vi.fn(), error: vi.fn() };
}

/** Drive the interceptor the way the ORPC handler does. */
function intercept(logger: ReturnType<typeof fakeLogger>, error: unknown) {
  return createProcedureErrorLogger(logger)({
    next: () => Promise.reject(error),
  } as never);
}

describe("createProcedureErrorLogger", () => {
  it("stays silent when the procedure succeeds", async () => {
    const logger = fakeLogger();
    const result = await createProcedureErrorLogger(logger)({
      next: () => Promise.resolve("ok"),
    } as never);

    expect(result).toBe("ok");
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it.each(["BAD_REQUEST", "NOT_FOUND"] as const)(
    "logs a %s client error at WARN, not ERROR",
    async (code) => {
      const logger = fakeLogger();
      await expect(intercept(logger, new ORPCError(code, { message: "bad id" }))).rejects.toThrow();

      expect(logger.error).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn.mock.calls[0]?.[0]).toContain(code);
      expect(logger.warn.mock.calls[0]?.[0]).toContain("bad id");
    },
  );

  it("logs a plain Error at ERROR, with its stack", async () => {
    // The store-failure case. The GUI will see nothing useful; the log must.
    const logger = fakeLogger();
    const failure = new Error("disk full");

    await expect(intercept(logger, failure)).rejects.toThrow("disk full");

    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error.mock.calls[0]?.[0]).toContain("disk full");
    expect(logger.error.mock.calls[0]?.[0]).toContain("error-logging.test");
  });

  it("logs an unexpected ORPC code at ERROR", async () => {
    const logger = fakeLogger();
    await expect(
      intercept(logger, new ORPCError("INTERNAL_SERVER_ERROR", { message: "boom" })),
    ).rejects.toThrow();

    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it("handles a non-Error throw without crashing the logger", async () => {
    const logger = fakeLogger();
    await expect(intercept(logger, "just a string")).rejects.toBe("just a string");
    expect(logger.error.mock.calls[0]?.[0]).toContain("just a string");
  });

  it("RETHROWS unchanged — it observes, it does not handle", async () => {
    const logger = fakeLogger();
    const failure = new Error("disk full");
    await expect(intercept(logger, failure)).rejects.toBe(failure);
  });

  it("routes what toOrpcError actually produces to WARN", async () => {
    // Ties the two halves together: the router's mapping and this logger's
    // level split must agree on what counts as a client error.
    const logger = fakeLogger();
    let mapped: unknown;
    try {
      toOrpcError(new DiagramCoreError("NOT_FOUND", 'Table with id "ghost" not found'));
    } catch (e) {
      mapped = e;
    }

    await expect(intercept(logger, mapped)).rejects.toThrow();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
  });
});
