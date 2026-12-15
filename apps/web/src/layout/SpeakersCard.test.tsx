import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { PresenceNode } from "@swarm/core";
import { SpeakersCard } from "./SpeakersCard";

const n = (id: string): PresenceNode => ({
  nodeId: id,
  role: "node",
  displayName: id,
  connected: true,
  lastSeenHostMs: 0,
});
const noop = () => undefined;

function render(nodes: PresenceNode[], isHost: boolean) {
  return renderToStaticMarkup(
    <SpeakersCard
      nodes={nodes}
      latencyByNode={{}}
      isHost={isHost}
      onSetRole={noop}
      onSetDevice={noop}
      onNormalize={noop}
      onAdd={noop}
    />,
  );
}

describe("SpeakersCard Match volumes", () => {
  test("the host gets a Match volumes button once there are two speakers", () => {
    expect(render([n("a"), n("b")], true)).toContain("Match volumes");
  });
  test("not shown to non-hosts or with fewer than two speakers", () => {
    expect(render([n("a"), n("b")], false)).not.toContain("Match volumes");
    expect(render([n("a")], true)).not.toContain("Match volumes");
  });
});
