import { startMaintenanceGame } from "./game";
import { GAME_GLOBAL } from "./load-script";

/** What the gateway serves as one minified script, see its `maintenance-scripts.ts`. */
Reflect.set(window, GAME_GLOBAL, startMaintenanceGame);
