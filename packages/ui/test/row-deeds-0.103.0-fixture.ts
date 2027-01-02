// A table with a "…" in each row as `Table` of Cloud 0.103.0 draws it, whose "…" is a `k2-btn`. An application that still
// uses that release keeps this markup while its stylesheet comes from the newer Core.

const row = (name: string) =>
  `<tr><td><span class="k2-cell-line">${name}</span></td><td data-row-menu=""><button type="button" class="k2-btn" data-k2-part="Button" data-variant="ghost" data-icon-only="" data-row-deeds="" data-k2-tip="More actions" tabindex="-1" aria-hidden="true"><i class="k2-icon ti ti-dots" aria-hidden="true"></i></button></td></tr>`;

export const tableWithDeeds = `<div class="k2-table-scroll"><table class="k2-table"><colgroup><col><col data-row-menu=""></colgroup><thead><tr><th>Name</th><td data-row-menu=""></td></tr></thead><tbody>${["Offer", "Drawing", "Invoice"].map(row).join("")}</tbody></table></div>`;
