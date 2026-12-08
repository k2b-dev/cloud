import type { CapabilityResourceColor } from "@k2b/cloud/contracts";

/**
 * One record as a tile (slice 8): what the table's "Darstellung › Kacheln" chose, already formatted by the server in
 * the page's language. The tile never formats or computes a value itself.
 */
export type TileRecord = {
  id: string;
  /** The record's page. */
  href: string;
  /** The record's title field, such as "Kette KMC X9". */
  title: string;
  /** The first chosen field, a quiet line under the title; `mono` for codes such as an article number. */
  meta?: { text: string; mono?: boolean };
  /** The two further fields at the foot, start and end, such as "14 Stück" and "32,50 €". */
  foot: readonly [start?: FootValue, end?: FootValue];
  /**
   * The picture field: an image's address, or (until a file is there) the colour and symbol the fixtures stand in
   * for photos with. `null`: the record has no picture, the tile shows the quiet "no picture" sign.
   */
  picture: { src: string; alt: string } | { color: string; icon: string } | null;
  /**
   * The choice field shown on the picture ("Auswahl auf dem Bild"), as a chip in its option's own colour (its palette
   * name, the field's `colors`); a plain option's chip is grey.
   */
  choice?: { label: string; color?: CapabilityResourceColor };
};

export type FootValue = { text: string; tone?: "bad" };
