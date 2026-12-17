import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Text, TextInput, View } from "react-native";

import { Screen } from "@/components/Screen";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui";
import { isValidRoomCode, normalizeRoomCode } from "@swarm/core/protocol";
import { useLanRooms } from "@/lan/useLanRooms";
import { useLocalMode } from "@/lan/useLocalMode";
import { useNearbyRooms } from "@/discovery/useNearbyRooms";
import { parseJoinInput } from "@/lib/joinLink";
import { useRoomContext } from "@/room/RoomProvider";

export default function JoinScreen() {
  const router = useRouter();
  const { state, join, joinLan } = useRoomContext();
  const [localOnly] = useLocalMode();
  const lanRooms = useLanRooms(localOnly);
  const [code, setCode] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const nearby = useNearbyRooms();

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

      {lanRooms.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>On this Wi-Fi</CardTitle>
            <CardDescription>Rooms found on your local network. These work with no internet.</CardDescription>
          </CardHeader>
          <CardContent className="gap-2">
            {lanRooms.map((r) => (
              <Button
                key={`${r.host}:${r.port}`}
                variant="secondary"
                disabled={connecting || joined}
                onPress={() => void joinLan(r)}
                className="self-stretch"
              >
                {r.name ? `${r.name} · ${r.code}` : `Room ${r.code}`}
              </Button>
            ))}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Nearby rooms</CardTitle>
          <CardDescription>
            {nearby.status === "unavailable"
              ? NEARBY_UNAVAILABLE[nearby.reason ?? "unsupported"]
              : nearby.rooms.length === 0
                ? "Looking for rooms hosted close to you…"
                : "Closest first. Tap one to join."}
          </CardDescription>
        </CardHeader>
        {nearby.rooms.length > 0 ? (
          <CardContent className="gap-2">
            {nearby.rooms.map((r) => (
              <Button
                key={r.code}
                variant="secondary"
                disabled={connecting || joined}
                onPress={() => {
                  setCode(r.code);
                  setLocalError(null);
                  const target = parseJoinInput(r.code);
                  if (target) void join(target);
                }}
                className="self-stretch"
              >
                {`Room ${r.code}`}
              </Button>
            ))}
          </CardContent>
        ) : null}
      </Card>
    </Screen>
  );
}

const NEARBY_UNAVAILABLE = {
  "permission-denied": "Bluetooth access is off for Swarm Speaker. Enter the code or scan the QR instead.",
  "bluetooth-off": "Turn Bluetooth on to see nearby rooms, or enter the code or scan the QR.",
  unsupported: "This device can't look for nearby rooms. Enter the code or scan the QR.",
} as const;
