/** The line icons of the UI showcase, drawn like the approved mockup: 24 px grid, 1.8 px stroke, round ends. */
const paths = {
  chart: "M3 3v18h18M6 15l4-5 4 3 6-8",
  arrow: "M5 12h14m-6-6 6 6-6 6",
  search: "M20 20l-5-5M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0",
  copy: "M9 8h10a1 1 0 0 1 1 1v11H9zM5 16H4V4h11v1",
  reset: "M4 10a8 8 0 1 1 1 7M4 4v6h6",
  close: "M6 6l12 12M18 6 6 18",
  plus: "M12 5v14M5 12h14",
  check: "m5 12 4 4L19 6",
  expand: "m6 9 6 6 6-6",
  folder: "M3 5h7l2 3h9v12H3Z",
  filter: "M4 6h16m-13 6h10m-7 6h4",
} as const;

export type IconName = keyof typeof paths;

export const Icon = (props: { name: IconName }) => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d={paths[props.name]} />
  </svg>
);
