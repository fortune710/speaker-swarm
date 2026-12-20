import { computeNtp } from "@swarm/core/clock";
import * as Device from "expo-device";
import { Platform, Text, View } from "react-native";

import { useLocalMode } from "@/lan/useLocalMode";
import { useTestTone } from "@/audio/useTestTone";
import { Screen } from "@/components/Screen";
import { PERMISSION_COPY, type PermissionKind, permissionActionLabel } from "@/permissions/permissionState";
import { usePermissions } from "@/permissions/usePermissions";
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
  const permissions = usePermissions();
  const [localOnly, setLocalOnly] = useLocalMode();

  return (
    <Screen title="Settings" subtitle="Audio route, permissions and diagnostics.">
      <Card>
        <CardHeader>
          <CardTitle>Nearby only</CardTitle>
          <CardDescription>
            Only join rooms close to you (your Wi-Fi or Bluetooth). Swarm will refuse any connection to
            the internet, so a room works with no data at all.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Checkbox
            checked={localOnly}
            onCheckedChange={setLocalOnly}
            label="Only nearby rooms, no internet"
            description="Takes effect the next time you join or host."
          />
        </CardContent>
      </Card>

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

      <Card>
        <CardHeader>
          <CardTitle>Permissions</CardTitle>
          <CardDescription>What Swarm can use, and why.</CardDescription>
        </CardHeader>
        <CardContent className="gap-5">
          {(["microphone", "camera", "notifications"] as PermissionKind[]).map((kind) => (
            <View key={kind} className="gap-2">
              <Text className="text-base font-semibold text-foreground">{PERMISSION_COPY[kind].title}</Text>
              <Text className="text-sm text-muted">{PERMISSION_COPY[kind].reason}</Text>
              <Button
                size="sm"
                variant={permissions.states[kind] === "granted" ? "outline" : "secondary"}
                disabled={permissions.states[kind] === "granted"}
                onPress={() => void permissions.request(kind)}
              >
                {permissionActionLabel(permissions.states[kind])}
              </Button>
            </View>
          ))}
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
