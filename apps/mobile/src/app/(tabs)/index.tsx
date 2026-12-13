import { Screen } from "@/components/Screen";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui";

export default function JoinScreen() {
  return (
    <Screen title="Join" subtitle="Enter a room code or scan the host's QR.">
      <Card>
        <CardHeader>
          <CardTitle>Coming in P3-02</CardTitle>
          <CardDescription>
            4-character room code entry and QR scanning will live here, using the same join protocol as the web app.
          </CardDescription>
        </CardHeader>
      </Card>
    </Screen>
  );
}
