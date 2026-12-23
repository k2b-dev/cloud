// The static SVG paths are shared with the standalone Balance Flow renderer, which has no Solid runtime, and with the
// parts that draw one motif only (`Failed`, the empty detail of a `Workspace`), so they do not load the whole set.
// Joined without a break: whitespace between the shapes would be part of the text of the state around them.
export const filterDrawing = [
  '<rect class="k2-ill-back" x="34" y="16" width="80" height="77" rx="8" />',
  '<rect class="k2-ill-paper" x="46" y="27" width="80" height="77" rx="8" />',
  '<path class="k2-ill-text" d="M58 45h56M58 66h56M58 87h56" />',
  '<rect class="k2-ill-front" x="66" y="39" width="12" height="12" rx="4" />',
  '<rect class="k2-ill-front" x="79" y="81" width="12" height="12" rx="4" />',
  '<rect class="k2-ill-spark" x="91" y="59" width="14" height="14" rx="5" />',
].join("");
export const errorDrawing = [
  '<rect class="k2-ill-tint" x="35" y="16" width="90" height="88" rx="8" />',
  '<path class="k2-ill-back" d="M35 24a8 8 0 0 1 8-8h74a8 8 0 0 1 8 8v10H35Z" />',
  '<circle class="k2-ill-dot" cx="45" cy="25" r="2" />',
  '<circle class="k2-ill-dot" cx="53" cy="25" r="2" />',
  '<circle class="k2-ill-dot" cx="61" cy="25" r="2" />',
  '<path class="k2-ill-edge" d="M35 34h90" />',
  '<rect class="k2-ill-edge" x="35" y="16" width="90" height="88" rx="8" />',
  '<path class="k2-ill-accent" d="M97 70a17 17 0 1 1-7-13.75M81 58l10-1-2-10" />',
].join("");
export const previewDrawing = [
  '<rect class="k2-ill-paper" x="33" y="17" width="94" height="86" rx="8" />',
  '<path class="k2-ill-edge" d="M74 17v86" />',
  '<rect class="k2-ill-tint" x="39" y="48" width="29" height="20" rx="4" />',
  '<path class="k2-ill-text" d="M45 37h16M45 80h16M45 58h12" />',
  '<rect class="k2-ill-front" x="85" y="40" width="31" height="40" rx="5" stroke-dasharray="3 5" />',
  '<path class="k2-ill-spark" d="M55 59q-1-3 2-2l22 10q3 1 0 3l-9 2-3 9q-1 3-3 0Z" />',
].join("");
