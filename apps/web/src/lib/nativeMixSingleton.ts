import { getOwnedEndpoints } from "./ownedEndpoints";
import { NativeMixSync } from "./nativeMix";
import { setOutputMix } from "./tauriBridge";

/** The one sync for this window: fed by the room connection, pushes to the desktop output engine. */
export const nativeMix = new NativeMixSync(setOutputMix, getOwnedEndpoints);
