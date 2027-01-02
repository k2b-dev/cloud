import type { DateContext } from "@k2b/stdlib";
import type { AccessEntry, SpaceDetail, SpaceWormhole } from "@/contracts";
import type { SpaceUserSettings } from "../settings/SpaceSettingsStore";

export type SpaceEditPanelProps = {
  space: SpaceDetail;
  baseUrl: string;
  /** The person's date settings; template proposals in settings use the zone the new item dialog uses. */
  dateConfig?: DateContext;
  initialSettings: SpaceUserSettings;
  onClose?: () => void;
  onWorkspaceChange?: () => void;
  onSettingsChange?: () => Promise<void>;
  accessEntries?: AccessEntry[];
  wormholes?: SpaceWormhole[];
  /** Admin-only: whether a GitHub token for link previews is stored. */
  githubTokenConfigured?: boolean;
  isAdmin?: boolean;
  canWrite?: boolean;
};
