import { Body, Screen } from "@/components/Screen";
import { Card, CardTitle } from "@/components/ui";

export default function JoinScreen() {
  return (
    <Screen title="Join" subtitle="Enter a room code or scan the host's QR.">
      <Card>
        <CardTitle>Coming in P3-02</CardTitle>
        <Body>4-character room code entry and QR scanning will live here, using the same join protocol as the web app.</Body>
      </Card>
    </Screen>
  );
}
