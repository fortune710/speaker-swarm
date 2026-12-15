import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from "expo-audio";
import { Camera } from "expo-camera";
import * as Notifications from "expo-notifications";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Linking } from "react-native";

import {
  type PermissionKind,
  type PermissionResponseLike,
  type PermissionState,
  toPermissionState,
} from "./permissionState";

const READERS: Record<PermissionKind, () => Promise<PermissionResponseLike>> = {
  microphone: getRecordingPermissionsAsync,
  camera: () => Camera.getCameraPermissionsAsync(),
  notifications: () => Notifications.getPermissionsAsync(),
};

const REQUESTERS: Record<PermissionKind, () => Promise<PermissionResponseLike>> = {
  microphone: requestRecordingPermissionsAsync,
  camera: () => Camera.requestCameraPermissionsAsync(),
  notifications: () => Notifications.requestPermissionsAsync(),
};

const KINDS: PermissionKind[] = ["microphone", "camera", "notifications"];

export type PermissionStates = Record<PermissionKind, PermissionState>;

/**
 * Live permission states for the three things this app asks for. Re-reads when the
 * app returns to the foreground, so granting in system Settings shows up immediately.
 */
export function usePermissions() {
  const [states, setStates] = useState<PermissionStates>({
    microphone: "undetermined",
    camera: "undetermined",
    notifications: "undetermined",
  });

  // Bumped each time a request settles, so a refresh that began earlier cannot overwrite it.
  const settled = useRef<Record<PermissionKind, number>>({
    microphone: 0,
    camera: 0,
    notifications: 0,
  });

  const refresh = useCallback(async () => {
    const startedAt = { ...settled.current };
    const entries = await Promise.all(
      KINDS.map(async (kind) => {
        try {
          return [kind, toPermissionState(await READERS[kind]())] as const;
        } catch {
          return [kind, "undetermined"] as const;
        }
      }),
    );
    setStates((current) => {
      const next = { ...current };
      for (const [kind, state] of entries) {
        if (settled.current[kind] === startedAt[kind]) next[kind] = state;
      }
      return next;
    });
  }, []);

  useEffect(() => {
    void refresh();
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") void refresh();
    });
    return () => sub.remove();
  }, [refresh]);

  /** Ask for a permission, or send the user to system Settings if it is blocked. */
  const request = useCallback(
    async (kind: PermissionKind) => {
      if (states[kind] === "blocked") {
        await Linking.openSettings();
        return;
      }
      try {
        const next = toPermissionState(await REQUESTERS[kind]());
        settled.current[kind] += 1;
        setStates((s) => ({ ...s, [kind]: next }));
      } catch {
        await refresh();
      }
    },
    [states, refresh],
  );

  return { states, request, refresh };
}
