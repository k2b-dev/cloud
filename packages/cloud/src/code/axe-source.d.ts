/** axe-core's browser build, imported as text so the gate's worker carries it into its own DOM. */
declare module "axe-core/axe.min.js" {
  const source: string;
  export default source;
}
