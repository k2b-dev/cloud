// The markup of both bars of Cloud 0.102.0 (@k2b/ui 0.83.0), drawn in a browser with the published package, without
// Solid's markers and ids. Both stand in the pane of a workspace, as the package renders them.

const inPane = (bar: string) =>
  `<div class="k2-ws" data-k2-workspace><div class="k2-ws-main" data-k2-column><section class="k2-pane" data-k2-column aria-label="Articles"><div class="k2-scroll"><span class="k2-text">Screws and washers in the south store.</span>${bar}</div></section></div></div>`;

/** An UnsavedBar whose save failed: the count and "not saved" beside a reason that takes three lines on a phone. */
export const unsavedFailed =
  inPane(`<section class="k2-unsaved" data-k2-part="UnsavedBar" aria-label="Unsaved changes" data-failed=""><span class="k2-dot" role="img" data-status="bad" aria-hidden="true"></span>
<span class="k2-unsaved-text"><b>1 change</b><span class="k2-unsaved-more"> not saved</span>
<span class="k2-unsaved-why" role="alert">
<button class="k2-unsaved-reason" data-slot="popover-trigger" aria-haspopup="dialog" aria-expanded="false" data-closed="" type="button">Not saved: The south store has no room left for these screws. Somebody has to clear a shelf first, then try again.</button></span></span>
<button type="button" class="k2-btn" data-k2-part="Button" data-variant="ghost"><span class="k2-btn-label">Discard</span></button>
<button type="button" class="k2-btn" data-k2-part="Button" data-variant="primary"><span class="k2-btn-label">Try again</span></button></section>`);

/** A SelectionBar with three entries chosen and four actions, as its script leaves it once it knows they all fit. */
export const selectionFourActions =
  inPane(`<div class="k2-selbar" data-k2-part="SelectionBar" role="toolbar" aria-label="Selection" data-k2-fitted="" data-on="">
<span class="k2-selbar-count" aria-live="polite">3 selected</span>
<span class="k2-selbar-sep" aria-hidden="true"></span>
<span class="k2-selbar-acts">
<span class="k2-selbar-item">
<button type="button" aria-label="Move" data-k2-tip="Move" class="k2-btn" data-k2-part="Button" data-variant="primary" tabindex="0"><i data-k2-part="Icon" role="img" class="ti ti-folder-symlink k2-icon" data-name="folder-symlink" aria-hidden="true"></i><span class="k2-btn-label">Move</span></button></span>
<span class="k2-selbar-item">
<button type="button" aria-label="Print labels" data-k2-tip="Print labels" class="k2-btn" data-k2-part="Button" data-variant="ghost" tabindex="-1"><i data-k2-part="Icon" role="img" class="ti ti-printer k2-icon" data-name="printer" aria-hidden="true"></i><span class="k2-btn-label">Print labels</span></button></span>
<span class="k2-selbar-item">
<button type="button" aria-label="Export" data-k2-tip="Export" class="k2-btn" data-k2-part="Button" data-variant="ghost" tabindex="-1"><i data-k2-part="Icon" role="img" class="ti ti-download k2-icon" data-name="download" aria-hidden="true"></i><span class="k2-btn-label">Export</span></button></span>
<span class="k2-selbar-item">
<button type="button" aria-label="Change price" data-k2-tip="Change price" class="k2-btn" data-k2-part="Button" data-variant="ghost" tabindex="-1"><i data-k2-part="Icon" role="img" class="ti ti-edit k2-icon" data-name="edit" aria-hidden="true"></i><span class="k2-btn-label">Change price</span></button></span></span>
<span class="k2-selbar-sep" aria-hidden="true"></span>
<span class="k2-selbar-clear">
<button type="button" aria-label="Clear selection" data-k2-tip="Clear selection" class="k2-btn" data-k2-part="Button" data-variant="ghost" tabindex="-1"><i data-k2-part="Icon" role="img" class="ti ti-x k2-icon" data-name="x" aria-hidden="true"></i><span class="k2-btn-label"><span>Clear</span><kbd aria-hidden="true" data-k2-glyph="">Esc</kbd></span></button></span></div>`);
