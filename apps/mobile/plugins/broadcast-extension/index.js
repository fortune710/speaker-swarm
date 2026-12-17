// Expo config plugin: adds the ReplayKit Broadcast Upload Extension to the generated iOS project
// (Continuous Native Generation: nothing under ios/ is hand-edited), plus the App Group on both
// targets and the `appExtensions` entry EAS needs to sign it with its own provisioning profile.
const fs = require("node:fs");
const path = require("node:path");
const { withDangerousMod, withXcodeProject } = require("@expo/config-plugins");

const {
  EXTENSION_TARGET,
  EXTENSION_BUNDLE_ID,
  DEPLOYMENT_TARGET,
  applyBroadcastConfig,
  extensionVersions,
  extensionEntitlements,
  extensionInfoPlist,
  sampleHandlerSource,
} = require("./config");

function plist(obj, indent = "") {
  if (Array.isArray(obj)) return `${indent}<array>\n${obj.map((v) => plist(v, indent + "  ")).join("")}${indent}</array>\n`;
  if (obj && typeof obj === "object") {
    const rows = Object.entries(obj)
      .map(([k, v]) => `${indent}  <key>${k}</key>\n${plist(v, indent + "  ").replace(/^\s+/, indent + "  ")}`)
      .join("");
    return `${indent}<dict>\n${rows}${indent}</dict>\n`;
  }
  return `${indent}<string>${String(obj)}</string>\n`;
}

const doc = (obj) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n${plist(obj)}</plist>\n`;

function withExtensionFiles(config) {
  return withDangerousMod(config, [
    "ios",
    (c) => {
      const dir = path.join(c.modRequest.platformProjectRoot, EXTENSION_TARGET);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "SampleHandler.swift"), sampleHandlerSource());
      fs.writeFileSync(path.join(dir, "Info.plist"), doc(extensionInfoPlist()));
      fs.writeFileSync(path.join(dir, `${EXTENSION_TARGET}.entitlements`), doc(extensionEntitlements()));
      return c;
    },
  ]);
}

function withExtensionTarget(config) {
  return withXcodeProject(config, (c) => {
    const proj = c.modResults;
    const versions = extensionVersions(c);
    if (proj.pbxTargetByName(EXTENSION_TARGET)) return c; // already added (prebuild without --clean)

    // The entitlements file is referenced by build setting only; listing it would add it to Resources.
    const files = ["SampleHandler.swift", "Info.plist"];
    const group = proj.addPbxGroup(files, EXTENSION_TARGET, EXTENSION_TARGET);
    const mainGroupId = proj.getFirstProject().firstProject.mainGroup;
    proj.addToPbxGroup(group.uuid, mainGroupId);

    const target = proj.addTarget(EXTENSION_TARGET, "app_extension", EXTENSION_TARGET, EXTENSION_BUNDLE_ID);
    // Build the extension before the app embeds it. The xcode library skips this silently when the
    // project has no dependency sections yet, so create them first.
    const objects = proj.hash.project.objects;
    objects.PBXTargetDependency = objects.PBXTargetDependency || {};
    objects.PBXContainerItemProxy = objects.PBXContainerItemProxy || {};
    proj.addTargetDependency(proj.getFirstTarget().uuid, [target.uuid]);
    proj.addBuildPhase(["SampleHandler.swift"], "PBXSourcesBuildPhase", "Sources", target.uuid);
    proj.addBuildPhase([], "PBXResourcesBuildPhase", "Resources", target.uuid);
    proj.addBuildPhase(["ReplayKit.framework", "AVFoundation.framework"], "PBXFrameworksBuildPhase", "Frameworks", target.uuid);

    const configs = proj.pbxXCBuildConfigurationSection();
    const list = proj.pbxXCConfigurationList()[target.pbxNativeTarget.buildConfigurationList];
    for (const ref of list.buildConfigurations) {
      const s = configs[ref.value].buildSettings;
      Object.assign(s, {
        PRODUCT_BUNDLE_IDENTIFIER: EXTENSION_BUNDLE_ID,
        PRODUCT_NAME: '"$(TARGET_NAME)"',
        INFOPLIST_FILE: `${EXTENSION_TARGET}/Info.plist`,
        CODE_SIGN_ENTITLEMENTS: `${EXTENSION_TARGET}/${EXTENSION_TARGET}.entitlements`,
        SWIFT_VERSION: "5.0",
        IPHONEOS_DEPLOYMENT_TARGET: DEPLOYMENT_TARGET,
        TARGETED_DEVICE_FAMILY: '"1"',
        MARKETING_VERSION: versions.marketing,
        CURRENT_PROJECT_VERSION: versions.build,
        SKIP_INSTALL: "YES",
        LD_RUNPATH_SEARCH_PATHS: '"$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks"',
        CLANG_ENABLE_MODULES: "YES",
      });
    }
    return c;
  });
}

module.exports = function withBroadcastExtension(config) {
  const withIds = applyBroadcastConfig(config);
  return withExtensionTarget(withExtensionFiles(withIds));
};
