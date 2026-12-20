import { Platform } from "react-native";

import { usesSidebar } from "./chrome";

/** Fixed for the life of the app (device, not window width), so rotating never remounts the navigator. */
export const HAS_SIDEBAR = usesSidebar(Platform.OS, Platform.OS === "ios" && Platform.isPad);
