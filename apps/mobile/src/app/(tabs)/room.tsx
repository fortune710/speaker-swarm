import { Body, Screen } from "@/components/Screen";
import { Card, CardTitle } from "@/components/ui";

export default function RoomScreen() {
  return (
    <Screen title="Room" subtitle="Live map of every speaker in the swarm.">
      <Card>
        <CardTitle>Coming soon</CardTitle>
        <Body>The 2D room map, per-node health and calibration status will render here.</Body>
      </Card>
    </Screen>
  );
}
