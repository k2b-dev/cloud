export const GROUPS_PATH = "/admin/groups";
const SEARCH_MAX = 200;

/** The list's one filter in the address: its search, held to the list's bounds. */
export const groupsSearch = (params: URLSearchParams): string => (params.get("q") ?? "").trim().slice(0, SEARCH_MAX);

/** The open group's own state in the address: its members' search, and its details in a narrow record. */
export const recordState = (params: URLSearchParams) => ({
  search: (params.get("member") ?? "").trim().slice(0, SEARCH_MAX),
  details: params.has("details"),
});

/** The address of the list, or of a group with the search it was opened from and its own state. */
export const groupsHref = (search: string, id?: string, record: { member?: string; details?: boolean } = {}): string => {
  const params = new URLSearchParams({
    ...(search ? { q: search } : {}),
    ...(id && record.member ? { member: record.member } : {}),
    ...(id && record.details ? { details: "" } : {}),
  }).toString();
  const path = id ? `${GROUPS_PATH}/${id}` : GROUPS_PATH;
  return params ? `${path}?${params}` : path;
};
