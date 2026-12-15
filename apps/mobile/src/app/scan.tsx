import { CameraView } from "expo-camera";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "@/components/ui";
import { createScanGate } from "@/lib/scanGate";
import { usePermissions } from "@/permissions/usePermissions";
import { PERMISSION_COPY, permissionActionLabel } from "@/permissions/permissionState";
import { useRoomContext } from "@/room/RoomProvider";

/** Full-screen QR scanner. A valid host QR joins the room immediately. */
export default function ScanScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { join, state } = useRoomContext();
  const { states, request } = usePermissions();
  const gate = useRef(createScanGate()).current;
  const [hint, setHint] = useState<string | null>(null);

  // Ask straight away the first time; the in-app reason is shown while the system prompt is up.
  useEffect(() => {
    if (states.camera === "undetermined") void request("camera");
  }, [states.camera, request]);

  // Joined: close the scanner and show the room.
  useEffect(() => {
    if (state.status === "joined") router.replace("/(tabs)/room");
  }, [state.status, router]);

  // Failed join: let the user scan again.
  useEffect(() => {
    if (state.status === "error") gate.reset();
  }, [state.status, gate]);

  const onScan = ({ data }: { data: string }) => {
    const target = gate.accept(data);
    if (target) {
      setHint(null);
      void join(target);
    } else if (gate.rejected(data)) {
      setHint("That QR code isn't a Swarm Speaker room.");
    }
  };

  const connecting = state.status === "connecting";

  return (
    <View className="flex-1 bg-background">
      {states.camera === "granted" ? (
        <CameraView
          style={{ flex: 1 }}
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
          onBarcodeScanned={connecting ? undefined : onScan}
        />
      ) : (
        <View className="flex-1 items-center justify-center gap-4 px-8">
          <Text className="text-center text-xl font-bold text-foreground">Camera access needed</Text>
          <Text className="text-center text-base text-muted">{PERMISSION_COPY.camera.reason}</Text>
          <Button onPress={() => void request("camera")}>{permissionActionLabel(states.camera)}</Button>
        </View>
      )}

      <View
        pointerEvents="box-none"
        style={{ position: "absolute", left: 0, right: 0, top: insets.top + 12, paddingHorizontal: 20 }}
      >
        <View className="flex-row items-center justify-between">
          <Text className="text-lg font-bold text-foreground">Scan room QR</Text>
          <Button variant="secondary" size="sm" onPress={() => router.back()}>
            Close
          </Button>
        </View>
      </View>

      <View
        pointerEvents="none"
        style={{ position: "absolute", left: 20, right: 20, bottom: insets.bottom + 32, alignItems: "center" }}
      >
        <Text className="rounded-full bg-surface px-4 py-2 text-center text-base text-foreground">
          {connecting
            ? "Joining…"
            : state.status === "error" && state.error
              ? state.error
              : (hint ?? "Point the camera at the host's QR code")}
        </Text>
      </View>
    </View>
  );
}
