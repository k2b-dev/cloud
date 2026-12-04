/**
 * Where the file a record's file field names downloads from, and where a tile shows it as a picture: always through
 * its record and field, never by the file's hash, so only someone who may read the record's base reads its file
 * (`GET /api/grids/v2/bases/:id/tables/:table/files/:record/:field`, `api/v2-files.ts`).
 */
export const fileHref = (base: string, file: { table: string; record: string | number; field: string }) =>
  ["/api/grids/v2/bases", base, "tables", file.table, "files", String(file.record), file.field]
    .map((part, index) => (index === 0 ? part : encodeURIComponent(part)))
    .join("/");
