import type { ArtifactIdentity } from "./identity";
export type CodeToolContext = ArtifactIdentity & {
  locale: string;
  timeZone: string;
  theme?: "light" | "dark";
  signal: AbortSignal;
  review?: boolean;
  capabilityToken?: string;
};
