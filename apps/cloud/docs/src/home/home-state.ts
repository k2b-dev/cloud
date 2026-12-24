/** The choice of every interactive part of the landing page, as the server renders it first. */
export type HomeState = {
  layer: number;
  step: number;
  access: number;
  handedOver: boolean;
  app: number;
  extra: number;
  example: number;
  measure: number;
  admin: number;
  service: number;
};

/** `?example=mail` opens the feat/code editor on the Mail example, as in the approved mockup. */
export const homeStateFromUrl = (url: URL): HomeState => ({
  layer: 0,
  step: 0,
  access: 0,
  handedOver: false,
  app: 0,
  extra: 0,
  example: url.searchParams.get("example") === "mail" ? 1 : 0,
  measure: 0,
  admin: 0,
  // the deployment starts at the example app, the service the section is about
  service: 2,
});
