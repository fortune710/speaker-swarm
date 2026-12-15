import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { PresenceNode } from "@swarm/core";
import { SpeakerRow } from "./SpeakerRow";

const node = (over: Partial<PresenceNode> = {}): PresenceNode => ({
  nodeId: "n1",
  role: "node",
  displayName: "Kitchen",
  connected: true,
  lastSeenHostMs: 0,
  ...over,
});

const noop = () => undefined;

function render(n: PresenceNode, isHost: boolean, onCalibrate?: () => void) {
  return renderToStaticMarkup(
    <ul>
      <SpeakerRow node={n} isBt={false} isHost={isHost} onSetRole={noop} onSetDevice={noop} onCalibrate={onCalibrate} />
    </ul>,
  );
}

function button(html: string, label: string): string {
  const m = html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`));
  if (!m) throw new Error(`no "${label}" button in: ${html}`);
  return m[0];
}

describe("SpeakerRow device controls", () => {
  test("the host's Mute and Solo buttons are live (not the old 'coming soon' stubs)", () => {
    const html = render(node(), true);
    const mute = button(html, "Mute");
    const solo = button(html, "Solo");
    expect(mute).not.toContain("disabled");
    expect(solo).not.toContain("disabled");
    expect(html).not.toContain("coming soon");
  });

  test("buttons show pressed state from presence", () => {
    const html = render(node({ muted: true, solo: true }), true);
    expect(button(html, "Mute")).toContain('aria-pressed="true"');
    expect(button(html, "Solo")).toContain('aria-pressed="true"');
    const off = render(node(), true);
    expect(button(off, "Mute")).toContain('aria-pressed="false"');
  });

  test("non-hosts see the state but cannot change it", () => {
    const html = render(node({ muted: true }), false);
    expect(button(html, "Mute")).toContain("disabled");
    expect(button(html, "Mute")).toContain('aria-pressed="true"');
    expect(html).not.toContain('aria-label="Rename speaker"');
    expect(html).not.toContain('aria-label="Speaker type"');
  });

  test("the host can rename and retype a speaker", () => {
    const html = render(node({ speakerType: "tablet" }), true);
    expect(html).toContain('aria-label="Rename speaker"');
    expect(html).toMatch(/<select[^>]*aria-label="Speaker type"/);
    expect(html).toContain('<option value="tablet" selected');
    for (const t of ["phone", "tablet", "laptop", "bluetooth_speaker"]) {
      expect(html).toContain(`value="${t}"`);
    }
  });

  test("a muted speaker reads as muted in its sub-label", () => {
    expect(render(node({ muted: true }), true)).toContain("Muted");
  });
});

describe("SpeakerRow quick re-calibration", () => {
  test("the host gets a Re-calibrate button when it is available", () => {
    const html = render(node(), true, noop);
    expect(html).toMatch(/<button[^>]*aria-label="Re-calibrate this device"/);
  });

  test("it is hidden for guests and when the room cannot calibrate one device yet", () => {
    expect(render(node(), false, noop)).not.toContain("Re-calibrate this device");
    expect(render(node(), true)).not.toContain("Re-calibrate this device");
  });
});
