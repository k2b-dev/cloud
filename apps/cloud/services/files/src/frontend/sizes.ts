import { formatBytes } from "@k2b/cloud/shared";

/** The size of a file as people say it: "312 KB". */
export const fileSize = (bytes: number, locale: string): string => formatBytes(bytes, { locale, mode: "si" });
