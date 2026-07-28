import { Banner } from "@douyinfe/semi-ui";
import { useTranslation } from "react-i18next";
import { SYNC_CONNECTING, SYNC_DISCONNECTED, SYNC_KICKED } from "../sync/syncStatus";
import useSyncStatus from "../sync/useSyncStatus";

/**
 * Why the editor is read-only right now, for the three states in which it is.
 *
 * The gate itself is silent by design (../sync/editGuard.js): a blocked edit
 * does nothing rather than throwing or toasting, so this banner is the ONLY
 * thing telling the user their clicks are being ignored on purpose. It is a
 * persistent bar rather than a toast for exactly that reason — the condition
 * lasts as long as the disconnection does, and a toast that has faded leaves
 * an editor that looks broken.
 *
 * `standalone` and `synced` render nothing at all, which is what keeps the
 * public standalone build byte-for-byte unchanged in behaviour.
 */
const BANNERS = {
  // Boot, including the window between "socket open" and "handshake done".
  // Neutral: nothing has gone wrong, the tab is simply not ready to edit yet.
  [SYNC_CONNECTING]: { type: "info", key: "sync_connecting" },
  // The library retries forever with backoff, so this resolves itself.
  [SYNC_DISCONNECTED]: { type: "warning", key: "sync_disconnected" },
  // Close code 4005. TERMINAL - no retry - so the copy has to tell the user
  // what to do, matching the toast that fires at the same moment.
  [SYNC_KICKED]: { type: "danger", key: "sync_kicked" },
};

export default function SyncBanner() {
  const status = useSyncStatus();
  const { t } = useTranslation();

  const banner = BANNERS[status];
  if (!banner) return null;

  return (
    <Banner
      type={banner.type}
      closeIcon={null}
      fullMode={false}
      bordered
      description={t(banner.key)}
    />
  );
}
