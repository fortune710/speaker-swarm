import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Text, TextInput, View } from "react-native";

import { Screen } from "@/components/Screen";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui";
import { isValidRoomCode, normalizeRoomCode } from "@swarm/core/protocol";
import { parseJoinInput } from "@/lib/joinLink";
import { useRoomContext } from "@/room/RoomProvider";

export default function JoinScreen() {
  const router = useRouter();
  const { state, join } = useRoomContext();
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
    </Screen>
  );
}
