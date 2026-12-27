import { loadGameScript } from "./load-script";
import { offerMaintenanceGame } from "./offer";

/** What the gateway's page carries itself: enough to offer the game and to load it, see its `maintenance-page.ts`. */
Reflect.set(window, "__k2bOffer", { offer: offerMaintenanceGame, load: loadGameScript });
