/** "Clear the search" leaves the page together with its place, so the search field takes the focus and typing goes on. */
export const focusSearch = (within: ParentNode | undefined) => within?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
