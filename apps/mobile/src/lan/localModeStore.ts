import AsyncStorage from "@react-native-async-storage/async-storage";

import { createLocalMode } from "./localMode";

/** The app-wide local-only setting, backed by AsyncStorage. */
export const localMode = createLocalMode({
  get: (k) => AsyncStorage.getItem(k),
  set: (k, v) => AsyncStorage.setItem(k, v),
});
