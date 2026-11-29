/**
 * What the address of a template's tab names: the search, the month (or, from an old link, the year) the documents
 * were issued in, and the open document. The year and month folders of before named the period as `path=2026/11`;
 * the same parameter is the issued filter now, so their links open the same documents as a list.
 */
export type TemplateDocumentsState = { q: string; path: string[]; document: string | null };

const PERIOD = /^(\d{4})(?:\/(0[1-9]|1[0-2]))?$/;

export const parseTemplateDocumentsState = (params: URLSearchParams): TemplateDocumentsState => {
  const match = PERIOD.exec(params.get("path") ?? "");
  return {
    q: (params.get("q") ?? "").trim(),
    path: match ? [match[1]!, ...(match[2] ? [match[2]] : [])] : [],
    document: params.get("document") || null,
  };
};

export const templateDocumentsHref = (pathname: string, state: TemplateDocumentsState): string => {
  const params = new URLSearchParams();
  if (state.q) params.set("q", state.q);
  if (state.path.length) params.set("path", state.path.join("/"));
  if (state.document) params.set("document", state.document);
  const text = params.toString();
  return text ? `${pathname}?${text}` : pathname;
};
