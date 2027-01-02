import "reflect-metadata";
import { startPlatform } from "@k2b/cloud/start";

const application = await startPlatform({ appId: "previousapp", source: "env", load: () => import("./index") });
export default application.default;
