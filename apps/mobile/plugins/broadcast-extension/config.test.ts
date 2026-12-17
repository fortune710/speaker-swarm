/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  APP_GROUP,
  EXTENSION_BUNDLE_ID,
  EXTENSION_TARGET,
  applyBroadcastConfig,
  extensionEntitlements,
  extensionInfoPlist,
  extensionVersions,
  sampleHandlerSource,
} from "./config";

const app = JSON.parse(readFileSync(join(import.meta.dir, "../../app.json"), "utf8")).expo;

describe("broadcast extension config", () => {
  test("ids derive from the app's bundle id", () => {
    expect(EXTENSION_BUNDLE_ID).toBe(`${app.ios.bundleIdentifier}.broadcast`);
    expect(APP_GROUP).toBe(`group.${app.ios.bundleIdentifier}`);
  });

  test("the App Group is on the app and on the extension", () => {
    const out = applyBroadcastConfig(structuredClone(app));
    expect(out.ios.entitlements["com.apple.security.application-groups"]).toEqual([APP_GROUP]);
    expect(extensionEntitlements()["com.apple.security.application-groups"]).toEqual([APP_GROUP]);
  });

  test("an existing group is kept and not duplicated, however often it runs", () => {
    const a = structuredClone(app);
    a.ios.entitlements = { "com.apple.security.application-groups": ["group.other"] };
    const once = applyBroadcastConfig(a);
    const twice = applyBroadcastConfig(once);
    expect(twice.ios.entitlements["com.apple.security.application-groups"]).toEqual(["group.other", APP_GROUP]);
  });

  test("EAS is told about the extension so it makes a second provisioning profile", () => {
    const out = applyBroadcastConfig(structuredClone(app));
    const ext = out.extra.eas.build.experimental.ios.appExtensions;
    expect(ext).toHaveLength(1);
    expect(ext[0]).toMatchObject({
      targetName: EXTENSION_TARGET,
      bundleIdentifier: EXTENSION_BUNDLE_ID,
      entitlements: { "com.apple.security.application-groups": [APP_GROUP] },
    });
    const again = applyBroadcastConfig(out).extra.eas.build.experimental.ios.appExtensions;
    expect(again).toHaveLength(1);
  });

  test("other config is left alone", () => {
    const out = applyBroadcastConfig(structuredClone(app));
    expect(out.ios.bundleIdentifier).toBe(app.ios.bundleIdentifier);
    expect(out.ios.infoPlist).toEqual(app.ios.infoPlist);
  });

  test("Info.plist declares a broadcast upload extension on the app's deployment target", () => {
    const p = extensionInfoPlist();
    expect(p.NSExtension.NSExtensionPointIdentifier).toBe("com.apple.broadcast-services-upload");
    expect(p.NSExtension.NSExtensionPrincipalClass).toBe("$(PRODUCT_MODULE_NAME).SampleHandler");
    expect(p.NSExtension.RPBroadcastProcessMode).toBe("RPBroadcastProcessModeSampleBuffer");
  });

  test("the sample handler only forwards app audio and writes to the App Group", () => {
    const src = sampleHandlerSource();
    expect(src).toContain(APP_GROUP);
    expect(src).toContain("case .audioApp");
    expect(src).not.toContain("case .video");
    expect(src).not.toContain("case .audioMic");
  });
});

describe("app.json", () => {
  test("declares the plugin, the App Group and the EAS extension statically", () => {
    expect(app.plugins).toContain("./plugins/broadcast-extension");
    // EAS reads these before any plugin runs, so they must be in the file itself.
    expect(app.ios.entitlements["com.apple.security.application-groups"]).toContain(APP_GROUP);
    expect(app.extra.eas.build.experimental.ios.appExtensions[0].bundleIdentifier).toBe(EXTENSION_BUNDLE_ID);
  });
  test("the extension's version and build number follow the app's", () => {
    expect(extensionVersions({ version: "2.3.4", ios: { buildNumber: "57" } })).toEqual({ marketing: "2.3.4", build: "57" });
    // EAS remote versioning writes ios.buildNumber into the config before prebuild; with none set, fall back.
    expect(extensionVersions({ version: "0.1.0" })).toEqual({ marketing: "0.1.0", build: "1" });
    expect(extensionVersions({})).toEqual({ marketing: "1.0.0", build: "1" });
  });

  test("the handler advances the ring only by the bytes pwrite committed", () => {
    const src = sampleHandlerSource();
    expect(src).toMatch(/let n = pwrite\(fd, p \+ written, chunk/);
    expect(src).toContain("total += UInt64(n)");
    expect(src).not.toContain("total += UInt64(chunk)");
    expect(src).toContain("EINTR");
  });

  test("the handler publishes a header as soon as the broadcast starts, so the app can confirm it", () => {
    const src = sampleHandlerSource();
    const started = src.slice(src.indexOf("broadcastStarted"), src.indexOf("broadcastFinished"));
    expect(started).toContain("publishHeader()");
  });
});
