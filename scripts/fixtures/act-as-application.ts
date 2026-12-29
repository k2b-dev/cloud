import { bindConnections, connections } from "../../packages/cloud/src/runtime/connections";

/**
 * Lets the process of a test answer as this application. The identity authority of `authorization-preload` runs as Core,
 * and a credential whose scope names one application counts in the process of that application only.
 */
export const actAsApplication = (appId: string): void => bindConnections({ ...connections(), appId });
