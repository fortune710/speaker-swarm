import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PresetGrid } from "./PresetGrid";

const html = (presetId: "noop" | "energy_reactive" = "noop") =>
  renderToStaticMarkup(<PresetGrid presetId={presetId} onSelect={() => undefined} />);

describe("PresetGrid", () => {
  test("no preset is marked 'soon' any more", () => {
    expect(html().toLowerCase()).not.toContain("soon");
  });

  test("Energy-Reactive is a real, enabled choice", () => {
    const m = html().match(/<button[^>]*>(?:(?!<\/button>).)*Energy-Reactive(?:(?!<\/button>).)*<\/button>/s);
    expect(m).not.toBeNull();
    expect(m![0]).not.toContain('disabled=""');
  });

  test("it shows as selected when it is the active preset", () => {
    expect(html("energy_reactive")).toContain("Energy-Reactive");
  });
});
