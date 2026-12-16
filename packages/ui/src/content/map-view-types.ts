import type { StyleSpecification } from "maplibre-gl";
import type { JSX } from "solid-js";

export type MapViewPoint = { lat: number; lon: number };
export type MapViewTone = "accent" | "second" | "neutral" | "warning";
export type MapViewMarker = {
  id: string;
  point: MapViewPoint;
  /** A number, a single letter, or "+". Omit for a drop pin. */
  mark?: number | string;
  label: string;
  tone?: MapViewTone;
  selected?: boolean;
};
export type MapViewLineTone = "accent" | "muted" | "preview" | "previous";
export type MapViewLine = { id: string; tone?: MapViewLineTone } & ({ polyline6: string } | { points: MapViewPoint[] });
export type MapViewArea = { id: string; polygon: MapViewPoint[]; tone?: MapViewTone };
export type MapViewOwnLocation = { point: MapViewPoint; accuracyMeters?: number };
export type MapViewStyle = string | StyleSpecification;
export type MapViewStyleSource = MapViewStyle | { light: MapViewStyle; dark: MapViewStyle };
export type MapViewFit = "all" | "markers";
export type MapViewFrameProps = {
  markers?: MapViewMarker[];
  lines?: MapViewLine[];
  areas?: MapViewArea[];
  ownLocation?: MapViewOwnLocation;
  height: number;
  padding?: number;
  fit?: MapViewFit;
  selectedId?: string;
  attribution?: JSX.Element;
  /** A short caption and optional action at the bottom, separate from the provider attribution. */
  footer?: JSX.Element;
  class?: string;
};
export type MapViewSnapshot = { data: Blob; width: number; height: number };
export type MapViewSnapshotOptions = { signal?: AbortSignal; timeoutMs?: number };
export type MapViewHandle = {
  /** Capture the current complete view; never loads, pans, refits, or retries provider resources. */
  snapshot: (options?: MapViewSnapshotOptions) => Promise<MapViewSnapshot>;
};
export type MapViewProps = Omit<MapViewFrameProps, "attribution"> & {
  style: MapViewStyleSource;
  /** Browser-only handle; remains safely callable after disposal (rejects disposed). */
  ref?: (handle: MapViewHandle) => void;
  attribution: JSX.Element;
  /**
   * A calm picture: the map image loads, but there are no controls, gestures, pin selection, or info tile, and pins
   * are labelled images. MapTile uses it; its own button opens the full map.
   */
  still?: boolean;
  onSelect?: (id: string) => void;
  infoTile?: (marker: MapViewMarker) => JSX.Element;
  notice?: JSX.Element;
  empty?: JSX.Element;
  onLocate?: () => void;
  /** Observe rendering and resource failures without receiving provider responses or URLs. */
  onStateChange?: (state: "static" | "loading" | "ready" | "error" | "no-webgl" | "empty") => void;
};
