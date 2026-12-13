import { Body, Card, CardTitle, Screen } from "@/components/Screen";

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
