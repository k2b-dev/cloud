// A table with two actions in words, a symbol and a "…" in each row as `Table` drew it before #7612: its "…" is a `k2-btn`,
// and its actions stand in a box (`k2-acts`). An application on an older release than Core keeps this markup while its
// stylesheet comes from the newer Core.

const icon = (name: string) => `<i class="ti ti-${name} k2-icon" aria-hidden="true"></i>`;
const action = (name: string, words: string, place: number, more = "") =>
  `<button type="button" class="k2-act" data-live="" ${more} aria-label="${words}: Offer" data-k2-slot="act-${place}">${icon(name)}`;
const words = `<span class="k2-acts" data-form="words" data-pair="">${action("check", "Approve", 0)}<span class="k2-act-word">Approve</span></button>${action("x", "Reject", 1, 'data-danger=""')}<span class="k2-act-word">Reject</span></button></span>`;
const symbol = `<span class="k2-acts" data-form="symbols">${action("bookmark", "Keep", 0)}</button></span>`;
const more = `<button type="button" class="k2-btn" data-k2-part="Button" data-variant="ghost" data-icon-only="" data-row-deeds="" data-k2-tip="More actions" tabindex="-1" aria-hidden="true">${icon("dots")}</button>`;

const row = (name: string) =>
  `<tr><td><span class="k2-cell-line">${name}</span></td><td data-actions="">${words}</td><td data-actions="">${symbol}</td><td data-row-menu="">${more}</td></tr>`;

export const tableWithDeeds = `<div class="k2-table-scroll"><table class="k2-table"><colgroup><col><col style="width: 240px"><col style="width: 45px"><col data-row-menu=""></colgroup><thead><tr><th>Name</th><th>Decision</th><th>Keep</th><td data-row-menu=""></td></tr></thead><tbody>${["Offer", "Drawing", "Invoice"].map(row).join("")}</tbody></table></div>`;
