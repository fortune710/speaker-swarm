import { Screen } from "@/components/Screen";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui";

export default function HostScreen() {
  return (
    <Screen title="Host" subtitle="Start a room and invite nearby devices.">
      <Card>
        <CardHeader>
          <CardTitle>Coming in P3-11</CardTitle>
          <CardDescription>
            Create a room, show the QR/short code, and pick a local audio file as the source.
          </CardDescription>
        </CardHeader>
      </Card>
    </Screen>
  );
}
