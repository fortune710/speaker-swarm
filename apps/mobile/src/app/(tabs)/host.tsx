import * as DocumentPicker from "expo-document-picker";
import { useState } from "react";
import { Platform, Share, Text, View, useWindowDimensions } from "react-native";
import QRCode from "react-native-qrcode-svg";

import { Screen } from "@/components/Screen";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Checkbox } from "@/components/ui";
import { nativeHost } from "../../../modules/swarm-audio";
import { useHostPosition } from "@/host/useHostPosition";
import { useHostState } from "@/host/useHostState";
import { transportSummary } from "@/host/hostSummary";
import { INITIAL_SURROUND, TabletHost } from "@/host/tablet/TabletHost";
import type { SurroundUi } from "@/host/tablet/panels";
import { isTablet } from "@/layout/breakpoints";
import { contentWidth } from "@/layout/chrome";
import { HAS_SIDEBAR } from "@/layout/device";
import { spotifyAvailable, useSpotifyConnection } from "@/nowplaying/spotifyConnect";
import { useRoomContext } from "@/room/RoomProvider";

const PRESETS = [
  { id: "gentle_drift", label: "Gentle drift" },
  { id: "room_orbit", label: "Room orbit" },
  { id: "zone_split", label: "Zone split" },
  { id: "energy_reactive", label: "Energy reactive" },
] as const;

export default function HostScreen() {
  const { state, host, nowPlaying, inviteLink, startCalibration, calibration, createRoom, leave } = useRoomContext();
  const { width } = useWindowDimensions();
  const hs = useHostState(host);
  const positionMs = useHostPosition(host, hs.playing);
  const [surround, setSurround] = useState(false);
  const [tabletSurround, setTabletSurround] = useState<SurroundUi>(INITIAL_SURROUND);
  const spotify = useSpotifyConnection();
  const ios = Platform.OS === "ios";
  const session = state.session;
  const hosting = state.status === "joined" && session?.role === "host" && host;

  if (!hosting) {
    return (
      <Screen title="Host" subtitle="Start a room and invite nearby devices.">
        <Card>
          <CardHeader>
            <CardTitle>Start a room</CardTitle>
            <CardDescription>
              {state.status === "connecting"
                ? "Creating your room…"
                : (state.status === "error" ? state.error : "Others join with a QR code or a 4-character code.")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button onPress={() => void createRoom()} disabled={state.status === "connecting" || state.status === "joined"} className="self-stretch">
              Create room
            </Button>
          </CardContent>
        </Card>
      </Screen>
    );
  }

  async function pickFile() {
    const res = await DocumentPicker.getDocumentAsync({ type: "audio/*", copyToCacheDirectory: true });
    const asset = res.canceled ? null : res.assets[0];
    if (asset) await host!.playFile({ uri: asset.uri, name: asset.name, mime: asset.mimeType ?? "audio/mpeg" });
  }

  const nodeCount = state.nodes.length;

  const sourceControls = (
    <>
          <Button onPress={() => void pickFile()} className="self-stretch">
            Play a local file
          </Button>
          {hs.source === "file" ? (
            <Button variant="outline" onPress={hs.playing ? () => host!.pause() : () => host!.resume()} className="self-stretch">
              {hs.playing ? "Pause" : "Resume"}
            </Button>
          ) : null}
          <Button
            variant={hs.live ? "outline" : "secondary"}
            onPress={() => void (hs.live ? host!.stop() : host!.startSystemAudio())}
            className="self-stretch"
          >
            {hs.live ? "Stop sharing phone audio" : "Share phone audio"}
          </Button>
          {hs.live && nativeHost && !nativeHost.nowPlayingAccessGranted() ? (
            <Button variant="outline" onPress={() => nativeHost?.nowPlayingOpenAccessSettings()} className="self-stretch">
              {ios ? "Show what's playing (Apple Music access)" : "Show what's playing (needs Notification Access)"}
            </Button>
          ) : null}
          {hs.live && ios && spotifyAvailable ? (
            <Button variant="outline" onPress={() => void (spotify.connected ? spotify.disconnect() : spotify.connect())} disabled={!spotify.ready} className="self-stretch">
              {spotify.connected ? "Disconnect Spotify" : "Connect Spotify to show its track"}
            </Button>
          ) : null}
          {spotify.error ? <Text className="text-sm text-destructive">{spotify.error}</Text> : null}
          {hs.warning ? <Text className="text-sm text-muted">{hs.warning}</Text> : null}
          {hs.error ? <Text className="text-sm text-destructive">{hs.error}</Text> : null}
    </>
  );

  if (isTablet(HAS_SIDEBAR ? contentWidth(width) : width)) {
    return (
      <TabletHost
        code={session!.code}
        inviteLink={inviteLink}
        nodes={state.nodes}
        selfId={session!.nodeId}
        skewMs={state.playback.skewMs}
        calibration={calibration}
        summary={transportSummary(hs, nowPlaying)}
        live={hs.live}
        delayMs={hs.playoutDelayMs}
        surround={tabletSurround}
        onSurround={(patch) => {
          setTabletSurround((cur) => ({ ...cur, ...patch }));
          host!.setSurround(patch);
        }}
        onCalibrate={startCalibration}
        positionMs={positionMs}
        onPlayPause={() => {
          if (hs.source === "system-audio") void host!.controlOs("playPause");
          else if (hs.playing) host!.pause();
          else host!.resume();
        }}
        onPrev={() => (hs.source === "system-audio" ? void host!.controlOs("previous") : host!.restart())}
        onNext={() => void host!.controlOs("next")}
        onDelay={(d) => host!.setDelay(hs.playoutDelayMs + d)}
        onLeave={leave}
        sources={<View className="gap-2">{sourceControls}</View>}
        nowPlaying={
          nowPlaying ? (
        <Card variant="muted">
          <CardHeader>
            <CardTitle>{nowPlaying.title || "Unknown track"}</CardTitle>
            <CardDescription>
              {[nowPlaying.artist, nowPlaying.album, nowPlaying.sourceApp].filter(Boolean).join(" · ")}
              {nowPlaying.playing ? "" : " · paused"}
            </CardDescription>
          </CardHeader>
          <CardContent className="text-xs text-muted">
            <Text className="text-xs text-muted">Only shown here. It is never sent to the room.</Text>
          </CardContent>
        </Card>
          ) : null
        }
      />
    );
  }

  return (
    <Screen title={`Room ${session!.code}`} subtitle={`${nodeCount} ${nodeCount === 1 ? "speaker" : "speakers"} connected.`}>
      {HAS_SIDEBAR ? null : (
        <Card>
          <CardHeader>
            <CardTitle>Invite</CardTitle>
            <CardDescription>Scan to join, or enter the code {session!.code}.</CardDescription>
          </CardHeader>
          <CardContent className="items-center gap-4">
            {inviteLink ? (
              <View className="rounded-lg bg-white p-3">
                <QRCode value={inviteLink} size={176} />
              </View>
            ) : null}
            <Button
              variant="secondary"
              className="self-stretch"
              disabled={!inviteLink}
              onPress={() => inviteLink && void Share.share({ message: `Join my Swarm room ${session!.code}: ${inviteLink}` })}
            >
              Share invite
            </Button>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Source</CardTitle>
          <CardDescription>
            {hs.source === "system-audio"
              ? "Sharing this phone's audio with the room."
              : hs.source === "file"
                ? `${hs.playing ? "Playing" : "Paused"}: ${hs.fileName ?? "file"}`
                : "Pick what the room should play."}
          </CardDescription>
        </CardHeader>
        <CardContent className="gap-2">
          {sourceControls}
        </CardContent>
      </Card>

      {hs.live ? (
        <Card>
          <CardHeader>
            <CardTitle>Delay</CardTitle>
            <CardDescription>
              {hs.playoutDelayMs} ms. A larger delay is steadier on weak Wi-Fi.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex-row gap-2">
            <Button variant="outline" onPress={() => host!.setDelay(hs.playoutDelayMs - 50)} className="flex-1">
              Less
            </Button>
            <Button variant="outline" onPress={() => host!.setDelay(hs.playoutDelayMs + 50)} className="flex-1">
              More
            </Button>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Surround</CardTitle>
          <CardDescription>Move the sound around the room.</CardDescription>
        </CardHeader>
        <CardContent className="gap-3">
          <Checkbox
            checked={surround}
            onCheckedChange={(on) => {
              setSurround(on);
              host!.setSurround({ enabled: on });
            }}
            label="Dynamic surround"
          />
          {surround
            ? PRESETS.map((p) => (
                <Button key={p.id} variant="outline" onPress={() => host!.setSurround({ enabled: true, presetId: p.id })} className="self-stretch">
                  {p.label}
                </Button>
              ))
            : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Calibrate</CardTitle>
          <CardDescription>Each speaker plays a short chirp so the room can work out where everyone is.</CardDescription>
        </CardHeader>
        <CardContent>
          <Button onPress={startCalibration} disabled={nodeCount === 0} className="self-stretch">
            Calibrate speakers
          </Button>
        </CardContent>
      </Card>

      {nowPlaying ? (
        <Card variant="muted">
          <CardHeader>
            <CardTitle>{nowPlaying.title || "Unknown track"}</CardTitle>
            <CardDescription>
              {[nowPlaying.artist, nowPlaying.album, nowPlaying.sourceApp].filter(Boolean).join(" · ")}
              {nowPlaying.playing ? "" : " · paused"}
            </CardDescription>
          </CardHeader>
          <CardContent className="text-xs text-muted">
            <Text className="text-xs text-muted">Only shown here. It is never sent to the room.</Text>
          </CardContent>
        </Card>
      ) : null}

      <Button variant="outline" onPress={leave} className="self-stretch">
        End room
      </Button>
    </Screen>
  );
}
