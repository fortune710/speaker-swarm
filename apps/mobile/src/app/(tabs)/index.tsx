import { useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Platform, Text, TextInput, View } from "react-native";

import { nativeBleLink } from "../../../modules/swarm-audio";
import { Screen } from "@/components/Screen";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui";
import { isValidRoomCode, normalizeRoomCode } from "@swarm/core/protocol";
import { useLanRooms } from "@/lan/useLanRooms";
import { useLocalMode } from "@/lan/useLocalMode";
import { useNearbyRooms } from "@/discovery/useNearbyRooms";
import { buildNearby, canJoinNearby } from "@/discovery/unified";
import type { NearbyRoom, NearbyTransport } from "@swarm/core/connection";
import { parseJoinInput } from "@/lib/joinLink";
import { useRoomContext } from "@/room/RoomProvider";

/** Bluetooth-mode rooms can be joined only on a build that includes the native Bluetooth link. */
const BLUETOOTH_LINK_AVAILABLE = nativeBleLink !== null;
// Android pins a LAN relay's self-signed certificate; the iOS module cannot yet (it fails closed).
const LAN_PINNING_AVAILABLE = Platform.OS === "android";

export default function JoinScreen() {
  const router = useRouter();
  const { state, join, joinLan, joinBluetooth } = useRoomContext();
  const [localOnly] = useLocalMode();
  const lanRooms = useLanRooms(localOnly);
  const nearby = useNearbyRooms();
  const rooms = useMemo(
    () => buildNearby({ ble: nearby.rooms, lan: lanRooms, nowMs: Date.now(), internet: !localOnly }),
    [nearby.rooms, lanRooms, localOnly],
  );
  const [code, setCode] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  const connecting = state.status === "connecting";
  const joined = state.status === "joined";

  useEffect(() => {
    if (joined) router.navigate("/(tabs)/room");
  }, [joined, router]);

  function onChange(text: string) {
    setLocalError(null);
    setCode(normalizeRoomCode(text).slice(0, 4));
  }

  async function onJoin() {
    // Shared by the button and the keyboard's Go key: never start a second join.
    if (connecting || joined) return;
    const target = parseJoinInput(code);
    if (!target) {
      setLocalError("Enter a valid 4-character room code.");
      return;
    }
    setLocalError(null);
    await join(target);
  }

  async function joinNearby(room: NearbyRoom, route: NearbyTransport | null) {
    if (connecting || joined || route === null) return;
    setLocalError(null);
    if (route === "lan") {
      const lan = lanRooms.find((l) => l.code === room.code);
      if (lan) await joinLan(lan);
      return;
    }
    if (route === "bluetooth") {
      await joinBluetooth(room.code);
      return;
    }
    setCode(room.code);
    const target = parseJoinInput(room.code);
    if (target) await join(target);
  }

  const error = localError ?? (state.status === "error" ? state.error : undefined);

  return (
    <Screen title="Join" subtitle="Enter a room code or scan the host's QR.">
      <Card>
        <CardHeader>
          <CardTitle>Room code</CardTitle>
          <CardDescription>The 4 characters shown on the host's screen.</CardDescription>
        </CardHeader>
        <CardContent className="gap-4">
          <TextInput
            value={code}
            onChangeText={onChange}
            placeholder="ABCD"
            placeholderTextColor="#6a6a6a"
            maxLength={4}
            autoCapitalize="characters"
            autoCorrect={false}
            autoComplete="off"
            returnKeyType="go"
            onSubmitEditing={() => void onJoin()}
            accessibilityLabel="Room code"
            className="rounded-full bg-surface px-4 py-3 text-center text-2xl font-bold tracking-widest text-foreground"
          />
          <Button
            onPress={() => void onJoin()}
            disabled={connecting || joined || (code.length === 4 && !isValidRoomCode(code))}
            className="self-stretch"
          >
            {connecting ? "Joining…" : "Join & Enable Sound"}
          </Button>
          <View className="flex-row items-center gap-3">
            <View className="h-px flex-1 bg-border" />
            <Text className="text-sm text-muted">or</Text>
            <View className="h-px flex-1 bg-border" />
          </View>
          <Button variant="secondary" onPress={() => router.push("/scan")} className="self-stretch">
            Scan QR code
          </Button>
          {error ? <Text className="text-sm text-destructive">{error}</Text> : null}
          {state.notice ? <Text className="text-sm text-muted">{state.notice}</Text> : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Nearby rooms</CardTitle>
          <CardDescription>{nearbyHint(nearby.status, nearby.reason, rooms.length)}</CardDescription>
        </CardHeader>
        {rooms.length > 0 ? (
          <CardContent className="gap-2">
            {rooms.map((r) => {
              const route = canJoinNearby(r, { internet: !localOnly, bluetoothLink: BLUETOOTH_LINK_AVAILABLE, lanPinning: LAN_PINNING_AVAILABLE });
              return (
                <Button
                  key={r.code}
                  variant="secondary"
                  disabled={connecting || joined || route === null}
                  onPress={() => void joinNearby(r, route)}
                  className="self-stretch"
                >
                  {`${r.name ? `${r.name} · ${r.code}` : `Room ${r.code}`}  ${routeBadges(r.transports)}`}
                </Button>
              );
            })}
            {rooms.some((r) => canJoinNearby(r, { internet: !localOnly, bluetoothLink: BLUETOOTH_LINK_AVAILABLE, lanPinning: LAN_PINNING_AVAILABLE }) === null) ? (
              <Text className="text-xs text-muted">Greyed-out rooms need the Bluetooth link, which this build does not include.</Text>
            ) : null}
          </CardContent>
        ) : null}
      </Card>
    </Screen>
  );
}

const NEARBY_UNAVAILABLE = {
  "permission-denied": "Bluetooth access is off for Swarm, so only rooms on your Wi-Fi are listed.",
  "bluetooth-off": "Bluetooth is off, so only rooms on your Wi-Fi are listed.",
  unsupported: "This device can't scan over Bluetooth, so only rooms on your Wi-Fi are listed.",
} as const;

function nearbyHint(status: string, reason: keyof typeof NEARBY_UNAVAILABLE | undefined, count: number): string {
  if (count > 0) return "Closest first. Tap one to join.";
  if (status === "unavailable") return `${NEARBY_UNAVAILABLE[reason ?? "unsupported"]} Or enter the code or scan the QR.`;
  return "Looking for rooms on your Wi-Fi and over Bluetooth…";
}

const BADGE: Record<string, string> = { lan: "Wi-Fi", bluetooth: "Bluetooth", cloud: "Internet" };
function routeBadges(transports: readonly string[]): string {
  return transports.map((t) => `[${BADGE[t] ?? t}]`).join(" ");
}
