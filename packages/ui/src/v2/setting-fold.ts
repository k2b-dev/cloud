import { createContext } from "solid-js";

/** What a `Setting` tells the fold around it, so a folded setting is never wrong or changed in silence. */
export type FoldedSetting = { failed: () => boolean; changed: () => boolean };

/** The folded part of a `SettingsCategory`; each `Setting` in it reports here for as long as it stands. */
export const SettingFold = createContext<(setting: FoldedSetting) => void>();
