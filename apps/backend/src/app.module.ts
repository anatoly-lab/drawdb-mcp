import { Module, Logger } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { McpModule, McpTransportType } from "@rekog/mcp-nest";
import { OrpcWsModule, fromNestShape } from "@orpc-ws/server-nestjs";
import type { OrpcWsModuleOptions } from "@orpc-ws/server-nestjs";
import { clientContract } from "@drawdb-mcp/remote-control-contract";
import type { ClientContract } from "@drawdb-mcp/remote-control-contract";
import { McpPrimitivesDrawDBModule } from "./mcp/primitives/essential";
import { DrawDBModule } from "./drawdb";
import { DiagramStateModule, DiagramStateService } from "./diagram-state";
import { createProcedureErrorLogger, createServerRouter } from "./remote-control";
import type { ServerRouter } from "./remote-control";

function getServerName(): string {
  return process.env.MCP_SERVER_NAME || "drawdb-mcp-server";
}

function getServerVersion(): string {
  return process.env.MCP_SERVER_VERSION || "0.1.0";
}

const serverName = getServerName();

const orpcWsLogger = new Logger("OrpcWs");

/**
 * Root module for the HTTP (Streamable HTTP) transport with the ORPC
 * WebSocket remote-control server. HTTP is the only transport — STDIO mode
 * was removed (it never had a WebSocket, so every tool call failed).
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      envFilePath: [".env.local", ".env"],
    }),

    McpModule.forRoot({
      name: serverName,
      version: getServerVersion(),
      transport: McpTransportType.STREAMABLE_HTTP,
      mcpEndpoint: "/",
    }),

    // ORPC WebSocket server for the GUI remote-control connection.
    //
    // - `mode: "authless"`: every upgrade accepted; the single-global-
    //   connection default means a new GUI kicks the previous one
    //   (close code 4005) — the "one GUI at a time" model.
    // - `router`: the client->server half of the protocol (submitOp /
    //   openDiagram / pullDiagram), bound to `DiagramStateService`. It
    //   REPLACES the `{}` placeholder this module carried while the
    //   backend had no state of its own.
    // - `clientContract`: the server->client half — procedures the GUI
    //   hosts and the backend calls through `conn.client` (see
    //   DrawDBClientService). Unchanged.
    // - `path: "/remote-control"`: MUST stay — nginx proxies this path
    //   to the backend in the Docker image.
    //
    // `forRootAsync` (was `forRoot`) because the router now needs a DI
    // instance.
    //
    // WHY THE FACTORY'S RETURN TYPE IS ANNOTATED. Not to preserve
    // `conn.client` typing — that comes from the call-site generic in
    // `DrawDBClientService.getClient()`
    // (`orpcWs.getConnection<ClientContract>(...)`), because `OrpcWsService`
    // is type-erased and carries no memory of what was registered here.
    // What the annotation actually buys:
    //   - `router: ServerRouter` is CHECKED, so a handler that drifts from
    //     `serverContract` fails this file rather than the socket.
    //   - it documents the real hazard: `clientContract` is OPTIONAL on the
    //     options type. Deleting the value below would NOT be a type error,
    //     and the server would silently start without bidi — every
    //     `conn.client` call undefined at runtime while still type-checking
    //     at the (unrelated) call site. The annotation makes the intended
    //     shape explicit at the one place someone would edit.
    // Generic order is `<TUser, TContract, TClientContract>`; authless has
    // no user, hence `unknown` in the first slot.
    //
    // NO DI CYCLE: the factory injects only `DiagramStateService` (from
    // `DiagramStateModule`, which depends on nothing in this app).
    // `DrawDBClientService` — which consumes `OrpcWsService` — is
    // deliberately NOT injected here; doing so would make this module
    // depend on the very module it configures.
    OrpcWsModule.forRootAsync({
      imports: [DiagramStateModule],
      inject: [DiagramStateService],
      useFactory: (
        diagramState: DiagramStateService,
      ): OrpcWsModuleOptions<unknown, ServerRouter, ClientContract> => ({
        mode: "authless",
        router: createServerRouter(diagramState),
        clientContract,
        connection: { path: "/remote-control" },
        logger: fromNestShape(orpcWsLogger),
        // Central error logging for every server-hosted procedure. Without
        // it a store failure is message-less at the GUI (ORPC masks unknown
        // errors) AND absent from the log. See remote-control/error-logging.ts
        // for why it must be `interceptors` and not `rootInterceptors`.
        interceptors: [createProcedureErrorLogger(orpcWsLogger)],
      }),
    }),

    DrawDBModule,

    // Backend-owned diagram state (in-memory store + serialised single-writer
    // service) — the SOURCE OF TRUTH. Kept in the root imports even though the
    // OrpcWs factory above and `McpPrimitivesDrawDBModule` import it too: those
    // imports exist to RESOLVE the injected service, this one is what makes the
    // module part of the app graph (and boot/restore with it). All three
    // resolve to the same singleton — DiagramStateModule is a static module.
    DiagramStateModule,

    McpPrimitivesDrawDBModule.forRoot(serverName),
  ],
})
export class AppModule {}
