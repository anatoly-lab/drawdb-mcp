import { Logger } from "@nestjs/common";

// The services under test log through Nest's Logger. Without this every run
// buries the reporter under a few hundred lines of boot/debug noise.
// `overrideLogger(false)` disables the global logger process-wide, which is
// exactly the scope of a vitest worker.
Logger.overrideLogger(false);
