import { computeNtp } from "@swarm/core/clock";
import * as Device from "expo-device";
import { Platform, Pressable, Text } from "react-native";

import { useTestTone } from "@/audio/useTestTone";
import { Body, Card, CardTitle, Screen } from "@/components/Screen";

// Smoke test: proves `@swarm/core` resolves under Metro/Hermes in the monorepo.
const ntp = computeNtp({ t0: 0, t1: 10, t2: 12, t3: 4 });

export default function SettingsScreen() {
  const tone = useTestTone();

  return (
    <Screen title="Settings" subtitle="Audio route, permissions and diagnostics.">
      <Card>
        <CardTitle>Background audio spike</CardTitle>
        <Body>
          Start the tone, then lock the screen. It should keep playing for 5+ minutes (P3-01).
        </Body>
        <Pressable
          onPress={tone.toggle}
          accessibilityRole="button"
          className="items-center rounded-full bg-accent px-6 py-3 active:opacity-80"
        >
          <Text className="font-bold text-on-accent">{tone.playing ? "Stop tone" : "Play test tone"}</Text>
        </Pressable>
        <Text className="text-sm text-muted">Position: {tone.currentTime.toFixed(1)} s</Text>
      </Card>

      <Card>
        <CardTitle>Shared core</CardTitle>
        <Body>
          @swarm/core computeNtp → offset {ntp.offsetMs} ms, rtt {ntp.rttMs} ms
        </Body>
      </Card>

      <Card>
        <CardTitle>Device</CardTitle>
        <Body>
          {Platform.OS} {Platform.Version} · {Device.modelName ?? "unknown model"}
        </Body>
      </Card>
    </Screen>
  );
}
