import { computeNtp } from "@swarm/core/clock";
import * as Device from "expo-device";
import { Platform, Text } from "react-native";

import { useTestTone } from "@/audio/useTestTone";
import { Screen } from "@/components/Screen";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Checkbox,
} from "@/components/ui";

// Smoke test: proves `@swarm/core` resolves under Metro/Hermes in the monorepo.
const ntp = computeNtp({ t0: 0, t1: 10, t2: 12, t3: 4 });

export default function SettingsScreen() {
  const tone = useTestTone();

  return (
    <Screen title="Settings" subtitle="Audio route, permissions and diagnostics.">
      <Card>
        <CardHeader>
          <CardTitle>Background audio spike</CardTitle>
          <CardDescription>
            Start the tone, then lock the screen. It should keep playing for 5+ minutes (P3-01).
          </CardDescription>
        </CardHeader>
        <CardContent className="gap-4">
          <Checkbox
            checked={tone.loop}
            onCheckedChange={tone.setLoop}
            label="Loop tone"
            description="Repeat until stopped, so you can test with the screen locked."
          />
          <Button onPress={tone.toggle} className="self-stretch">
            {tone.playing ? "Stop tone" : "Play test tone"}
          </Button>
          <Text className="text-sm text-muted">Position: {tone.currentTime.toFixed(1)} s</Text>
        </CardContent>
      </Card>

      <Card variant="muted">
        <CardHeader>
          <CardTitle>Shared core</CardTitle>
          <CardDescription>
            @swarm/core computeNtp → offset {ntp.offsetMs} ms, rtt {ntp.rttMs} ms
          </CardDescription>
        </CardHeader>
      </Card>

      <Card variant="muted">
        <CardHeader>
          <CardTitle>Device</CardTitle>
          <CardDescription>
            {Platform.OS} {Platform.Version} · {Device.modelName ?? "unknown model"}
          </CardDescription>
        </CardHeader>
      </Card>
    </Screen>
  );
}
