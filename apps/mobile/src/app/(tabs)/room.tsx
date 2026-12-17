import { Text, View } from "react-native";

import { useAudioRoute } from "@/audio/useAudioRoute";
import { useBatteryPrompt } from "@/android/useBatteryPrompt";
import { Screen } from "@/components/Screen";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui";
import { describePlayback } from "@/room/playbackLabel";
import { useRoomContext } from "@/room/RoomProvider";

export default function RoomScreen() {
  const { state, calibration, leave, resumePlayback } = useRoomContext();
  const { session } = state;
  const battery = useBatteryPrompt();
  const route = useAudioRoute();

  if (state.status !== "joined" || !session) {
    return (
      <Screen title="Room" subtitle="Live map of every speaker in the swarm.">
        <Card>
          <CardHeader>
            <CardTitle>Not in a room</CardTitle>
            <CardDescription>
              {state.status === "connecting"
                ? "Joining…"
                : (state.notice ?? "Join a room from the Join tab to see its speakers here.")}
            </CardDescription>
          </CardHeader>
        </Card>
      </Screen>
    );
  }

  const { clock } = state;
  return (
    <Screen title={`Room ${session.code}`} subtitle={`You're a ${session.role === "node" ? "speaker node" : session.role}.`}>
      <Card>
        <CardHeader>
          <CardTitle>Connection</CardTitle>
          <CardDescription>
            {state.serverReachable ? "Connected" : "Reconnecting…"}
            {clock.samples > 0
              ? ` · clock offset ${clock.offsetMs.toFixed(1)} ms · round trip ${clock.medianRttMs.toFixed(0)} ms`
              : " · syncing clock…"}
          </CardDescription>
        </CardHeader>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Audio</CardTitle>
          <CardDescription>{describePlayback(state.playback)}</CardDescription>
        </CardHeader>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Output</CardTitle>
          <CardDescription>
            {route.route.name}
            {route.route.kind === "bluetooth" && route.reportedLatencyMs !== null
              ? ` · Bluetooth, about ${Math.round(route.reportedLatencyMs)} ms delay (estimate until you calibrate)`
              : ""}
          </CardDescription>
        </CardHeader>
      </Card>

      {route.lostBluetooth ? (
        <Card variant="muted">
          <CardHeader>
            <CardTitle>{route.lostBluetooth} disconnected</CardTitle>
            <CardDescription>Audio stopped following this speaker. Reconnect it, or resume on the phone.</CardDescription>
          </CardHeader>
          <CardContent className="gap-2">
            <Button variant="outline" onPress={route.dismissLost}>
              Dismiss
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {route.needsRecalibration ? (
        <Card variant="muted">
          <CardHeader>
            <CardTitle>Output changed</CardTitle>
            <CardDescription>
              Bluetooth speakers add their own delay. Ask the host to recalibrate so this speaker stays in sync.
            </CardDescription>
          </CardHeader>
          <CardContent className="gap-2">
            <Button onPress={() => route.acceptRecalibration()}>Got it</Button>
            <Button variant="outline" onPress={route.dismissRecalibration}>
              Not now
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {calibration.micOn ? (
        <Card variant="muted">
          <CardHeader>
            <CardTitle className="text-primary">Microphone on</CardTitle>
            <CardDescription>
              Listening for calibration chirps only. Nothing is recorded or sent; the mic turns off when
              calibration ends.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : null}

      {state.playback.status === "interrupted" ? (
        <Button onPress={resumePlayback} className="self-stretch">
          Resume audio
        </Button>
      ) : null}

      {battery.visible ? (
        <Card>
          <CardHeader>
            <CardTitle>Keep audio playing with the screen off</CardTitle>
            <CardDescription>
              {`${battery.hint.vendor} phones can stop apps in the background. ${battery.hint.steps.join(" ")}`}
            </CardDescription>
          </CardHeader>
          <CardContent className="gap-2">
            <Button onPress={battery.openSettings}>Open battery settings</Button>
            <Button variant="outline" onPress={battery.notNow}>
              Not now
            </Button>
            <Button variant="outline" onPress={battery.dontAskAgain}>
              Don't ask again
            </Button>
          </CardContent>
        </Card>
      ) : null}

      <Card variant="muted">
        <CardHeader>
          <CardTitle>{`Devices (${state.nodes.length})`}</CardTitle>
        </CardHeader>
        <CardContent className="gap-3">
          {state.nodes.map((n) => (
            <View key={n.nodeId} className="flex-row items-center justify-between">
              <Text className="flex-1 text-base text-foreground" numberOfLines={1}>
                {n.displayName ?? n.nodeId.slice(0, 8)}
                {n.nodeId === session.nodeId ? " (you)" : ""}
              </Text>
              <Text className="text-sm text-muted">
                {n.role}
                {n.connected ? "" : " · offline"}
              </Text>
            </View>
          ))}
        </CardContent>
      </Card>

      <Button variant="outline" onPress={leave} className="self-stretch">
        Leave room
      </Button>
    </Screen>
  );
}
