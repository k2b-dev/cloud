### A layer with a phone boundary of its own laid out half a phone

- **What happened:** On an iPad upright (768 to 1023 px) the Cloud shell drew a tablet layout of its own: a 60 px rail
  in a colored capsule, a 20 px card and a panel drawer. `@k2b/ui` v1 and v2, the shell and the apps switched to the
  phone at 768 px or 48rem, while the card and the panel column began at 1024 px, so this range mixed rules of both
  sides. Spaces' month grid lay under a detail drawer there (#1026).
- **Root cause:** Every layer wrote its own viewport query for "phone": `768px`, `767px`, `767.98px`, `48rem`,
  `47.999rem` and `47.99rem` in CSS, `matchMedia` strings and template rules. Nothing tied them to the shell's
  1024 px step, and the tablet range grew special rules to bridge the gap.
- **Error class:** Two layers with their own phone boundary. A responsive switch that several layers share is written
  as a literal in each of them, so the layers drift apart and the range between them needs special cases.
- **Guard:** The phone is every window below 64rem (1024 px), in every layer. `scripts/checks/phone-boundary.ts`
  rejects a viewport condition at the old boundary in any CSS `@media` rule and any string of `packages/*/src`;
  container queries stay free. Its first run found a split rule in `packages/ui/src/v2/layout.tsx` that the move had
  missed. `packages/cloud/src/styles/shell-modes.test.ts` pins the shell's queries to the one boundary.
