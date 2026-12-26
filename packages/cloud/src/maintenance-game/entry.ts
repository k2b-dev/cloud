import { startMaintenanceGame } from "./game";
import { GAME_GLOBAL } from "./load-script";

/** What the gateway serves as one minified script (`bun build --minify --format=iife`). */
Reflect.set(window, GAME_GLOBAL, startMaintenanceGame);
