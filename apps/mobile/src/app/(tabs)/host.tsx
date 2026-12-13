import { Body, Screen } from "@/components/Screen";
import { Card, CardTitle } from "@/components/ui";

export default function HostScreen() {
  return (
    <Screen title="Host" subtitle="Start a room and invite nearby devices.">
      <Card>
        <CardTitle>Coming in P3-11</CardTitle>
        <Body>Create a room, show the QR/short code, and pick a local audio file as the source.</Body>
      </Card>
    </Screen>
  );
}
