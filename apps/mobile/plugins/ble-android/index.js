const { withAndroidManifest } = require("expo/config-plugins");

const { applyBlePermissions } = require("./config");

module.exports = function withBleAndroid(config) {
  return withAndroidManifest(config, (c) => {
    c.modResults = applyBlePermissions(c.modResults);
    return c;
  });
};
