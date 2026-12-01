import type { DateContext } from "@k2b/stdlib";
import { text } from "@k2b/stdlib";
import type { PublicShare } from "../contracts";
import { publicMessages } from "./public-messages";

/** A download link of exactly one file, shown as that file with its preview instead of a list. */
export const singleFile = (share: PublicShare) =>
  share.kind === "download" && !share.path && !share.next && share.items.length === 1 && !share.items[0]!.directory
    ? share.items[0]!
    : null;

/**
 * The one quiet line under a share's title, in the visitor's locale and zone (mockup core-besucherseiten-v2, 20 and
 * 21): a single file says its name and size, a list what it holds (when its first page is all of it) and the files'
 * size, an inbox its limits; each then how long the link lasts ("verfügbar bis 14. Dezember 2026, 18:00").
 */
export const publicShareMeta = (share: PublicShare, input: { dateConfig: DateContext }): string => {
  const locale = input.dateConfig.locale ?? "en";
  const timeZone = input.dateConfig.timeZone ?? "UTC";
  const { t } = publicMessages.resolve([locale]);
  const bytes = (value: number) => text.pprintBytes(value, { mode: "si", locale });
  const parts: string[] = [];
  const file = singleFile(share);
  // an inbox's limits are set in MiB, so they read in binary units; the sizes of files in decimal ones, as the mockup
  const limit = (value: number) => text.pprintBytes(value, { locale });
  if (share.kind === "inbox") parts.push(t.perFile({ size: limit(share.maxFileSize) }), t.inTotal({ size: limit(share.maxTotalSize) }));
  else if (file) parts.push(file.name, bytes(file.size));
  else if (!share.next) {
    const folders = share.items.filter((item) => item.directory).length;
    parts.push(t.contents({ folders, files: share.items.length - folders }));
    // the size of what it holds is known only without folders, whose size is their files'
    if (!folders && share.items.length) parts.push(bytes(share.items.reduce((sum, item) => sum + item.size, 0)));
  }
  if (share.expiresAt)
    parts.push(
      t.availableUntil({
        date: [
          new Intl.DateTimeFormat(locale, { timeZone, dateStyle: "long" }).format(new Date(share.expiresAt)),
          new Intl.DateTimeFormat(locale, { timeZone, timeStyle: "short" }).format(new Date(share.expiresAt)),
        ].join(", "),
      }),
    );
  return parts.join(" · ");
};
