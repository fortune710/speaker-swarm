import { Screen } from "@/components/Screen";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui";

export default function RoomScreen() {
  return (
    <Screen title="Room" subtitle="Live map of every speaker in the swarm.">
      <Card>
        <CardHeader>
          <CardTitle>Coming soon</CardTitle>
          <CardDescription>
            The 2D room map, per-node health and calibration status will render here.
          </CardDescription>
        </CardHeader>
      </Card>
    </Screen>
  );
}
