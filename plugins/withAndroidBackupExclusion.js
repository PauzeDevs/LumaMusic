const { withAndroidManifest, withDangerousMod } = require("@expo/config-plugins");
const fs = require("fs");
const path = require("path");

/**
 * Keep LumaMusic's local data out of Android cloud backup and device transfer.
 *
 * AsyncStorage (library, history, listening stats, preferences, push token),
 * imported audio and playlist covers are personal listening data. Android's
 * default Auto Backup would otherwise copy them to the user's Google Drive /
 * a new device without the app ever saying so.
 *
 * - android:allowBackup="false" (pre-Android-12 behaviour)
 * - android:dataExtractionRules excluding every domain from both cloud
 *   backup and device-to-device transfer (Android 12+)
 * - android:fullBackupContent="false" as a belt-and-braces legacy signal
 */

const DATA_EXTRACTION_RULES = `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
  <cloud-backup>
    <exclude domain="root" path="." />
    <exclude domain="file" path="." />
    <exclude domain="database" path="." />
    <exclude domain="sharedpref" path="." />
    <exclude domain="external" path="." />
  </cloud-backup>
  <device-transfer>
    <exclude domain="root" path="." />
    <exclude domain="file" path="." />
    <exclude domain="database" path="." />
    <exclude domain="sharedpref" path="." />
    <exclude domain="external" path="." />
  </device-transfer>
</data-extraction-rules>
`;

function withBackupManifest(config) {
  return withAndroidManifest(config, (config) => {
    const application = config.modResults.manifest.application?.[0];
    if (!application) throw new Error("LumaMusic backup exclusion: missing <application> in AndroidManifest");
    application.$["android:allowBackup"] = "false";
    // Every provider/artwork/stream URL the app uses is https; pin
    // cleartext off instead of inheriting the generated-manifest default.
    application.$["android:usesCleartextTraffic"] = "false";
    application.$["android:fullBackupContent"] = "false";
    application.$["android:dataExtractionRules"] = "@xml/data_extraction_rules";
    return config;
  });
}

function withBackupRulesFile(config) {
  return withDangerousMod(config, [
    "android",
    async (config) => {
      const xmlDirectory = path.join(
        config.modRequest.platformProjectRoot,
        "app/src/main/res/xml"
      );
      await fs.promises.mkdir(xmlDirectory, { recursive: true });
      await fs.promises.writeFile(
        path.join(xmlDirectory, "data_extraction_rules.xml"),
        DATA_EXTRACTION_RULES
      );
      return config;
    }
  ]);
}

module.exports = function withAndroidBackupExclusion(config) {
  return withBackupRulesFile(withBackupManifest(config));
};
