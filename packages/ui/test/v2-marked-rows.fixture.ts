// Stable, public-data markup for the separator contract and its before/after captures.
const names = ["Inbox", "Drafts", "Project notes", "Reports", "Archive"];
const row = (name: string) =>
  `<div class="k2-row" data-lines="2" tabindex="0"><span class="k2-row-lead"><span class="k2-icon">◇</span></span><span class="k2-row-l1"><span class="k2-row-title">${name}</span></span><span class="k2-row-l2">Shared workspace</span></div>`;
const rows = names.map(row).join("");
const slots = names.map((name, index) => `<div class="k2-virtual-item"${index === 4 ? " data-last" : ""}>${row(name)}</div>`).join("");
const table = (grid = false, virtual = false) =>
  `<div class="k2-table-scroll"${virtual ? " data-virtual" : ""}><table class="k2-table"${grid ? " data-grid" : ""}><thead><tr><th>Name</th><th>Items</th></tr></thead><tbody>${names.map((name, index) => `<tr class="k2-table-row" tabindex="0"${virtual && index === 4 ? " data-last" : ""}><td${grid ? " data-sticky" : ""}>${name}</td><td>${12 + index}</td></tr>`).join("")}</tbody></table></div>`;

export const markedRowsFixture = `
<section data-case="list"><h2>List</h2><div class="k2-list">${rows}</div></section>
<section data-case="nav"><h2>Navigation list</h2><div class="k2-nav-list"><div class="k2-list">${rows}</div></div></section>
<section data-case="virtual"><h2>Virtual list</h2><div class="k2-virtual" data-lines="2">${slots}</div></section>
<section data-case="phone"><h2>Phone table</h2><div class="k2-table-phone"><div class="k2-list">${rows}</div></div></section>
<section data-case="digest"><h2>Activity timeline</h2><div class="k2-digest" data-timeline>${rows.replaceAll("data-lines=", "data-activity data-lines=")}</div></section>
<section data-case="section"><h2>Section end</h2><div class="k2-sec"><div class="k2-list">${rows}</div></div></section>
<section data-case="table"><h2>Table</h2>${table()}</section>
<section data-case="grid"><h2>Grid with sticky columns and header</h2>${table(true)}</section>
<section data-case="virtual-table"><h2>Virtual table</h2>${table(true, true)}</section>`;

export const groupedRowsFixture = `
<section data-group-case="list"><div class="k2-list">${row("Inbox")}${row("Drafts")}<div class="k2-list-group">Other entries</div>${row("Archive")}</div></section>
<section data-group-case="virtual"><div class="k2-virtual" data-lines="2"><div class="k2-virtual-item">${row("Inbox")}</div><div class="k2-virtual-item">${row("Drafts")}</div><div class="k2-virtual-item" data-group><div class="k2-list-group">Other entries</div></div></div></section>
<section data-group-case="table"><div class="k2-table-scroll"><table class="k2-table"><tbody><tr><td>Inbox</td></tr><tr><td>Drafts</td></tr><tr data-group><td>Other entries</td></tr><tr><td>Archive</td></tr></tbody></table></div></section>
<section data-group-case="phone"><div class="k2-table-scroll"></div><div class="k2-table-phone"><div class="k2-list">${row("Inbox")}${row("Drafts")}<div class="k2-bar"><span class="k2-group-row">Other entries</span></div>${row("Archive")}</div></div></section>`;
