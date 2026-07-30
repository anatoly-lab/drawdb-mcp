import { Page } from "playwright";

const WS_WAIT_TIMEOUT_MS = 30_000;

/**
 * Wait for the ControlPanel's "AI Connected" tag — the GUI's durable signal
 * that the remote-control socket is up.
 *
 * NOTE THERE IS NO `openGui()` HERE ANY MORE. Launching a browser and opening
 * the editor is exactly what a spec must NOT do: a second GUI connection kicks
 * the browser keeper with close code 4005 and every spec after it runs without
 * a GUI. Specs drive the keeper's existing page instead — see ./keeper.ts.
 */
export async function waitForWsConnected(page: Page): Promise<void> {
  try {
    await page
      .getByText("AI Connected", { exact: true })
      .first()
      .waitFor({ state: "visible", timeout: WS_WAIT_TIMEOUT_MS });
  } catch (err) {
    const cause = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Timed out waiting for "AI Connected" indicator. Check that VITE_REMOTE_CONTROL_ENABLED is set in the Docker image build (it is set in the project Dockerfile by default). Underlying error: ${cause}`,
      { cause: err },
    );
  }
}
