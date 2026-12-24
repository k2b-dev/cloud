export const PRESENTATION_MODES = ["book", "write", "readonly"] as const;

export type PresentationMode = (typeof PRESENTATION_MODES)[number];

export const isPresentationMode = (value: unknown): value is PresentationMode =>
  value === "book" || value === "write" || value === "readonly";

/** Presentation never grants access; callers must authorize the notebook first. */
export const resolvePresentationMode = (params: {
  permission: string;
  defaultPresentationMode: PresentationMode;
  requestedMode?: unknown;
  locked?: boolean;
}): PresentationMode => {
  // Readers open Book unless they ask for the read-only editor, where comments show (Read).
  if (params.permission !== "write" && params.permission !== "admin")
    return params.permission === "read" && params.requestedMode === "readonly" ? "readonly" : "book";
  // Old comment links can still request the protected editor. A saved reading preference now opens Book.
  const mode = isPresentationMode(params.requestedMode) ? params.requestedMode : defaultView(params.defaultPresentationMode);
  return mode === "write" && params.locked ? "readonly" : mode;
};

export const defaultView = (mode: PresentationMode): "write" | "book" => (mode === "write" ? "write" : "book");
