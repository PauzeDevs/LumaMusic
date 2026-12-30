const { withAppBuildGradle } = require("@expo/config-plugins");

const MARKER = "// LumaMusic release signing (withLumaReleaseSigning)";

/**
 * Release builds must not silently ship with Expo's generated debug key.
 *
 * Signing credentials are read at build time from environment variables
 * (preferred in CI) or Gradle properties:
 *   LUMA_UPLOAD_STORE_FILE, LUMA_UPLOAD_STORE_PASSWORD,
 *   LUMA_UPLOAD_KEY_ALIAS, LUMA_UPLOAD_KEY_PASSWORD
 * No keystore is committed to the repository. A release task without
 * credentials fails with instructions, unless the caller explicitly opts
 * into a debug-signed *test* APK with LUMA_ALLOW_DEBUG_SIGNED_TEST_APK=true
 * (used by the manual test-APK workflow; never for distribution).
 */
function applyReleaseSigning(gradle) {
  if (gradle.includes(MARKER)) return gradle;

  const signingConfig = `
        ${MARKER}
        release {
            def lumaStoreFile = System.getenv("LUMA_UPLOAD_STORE_FILE") ?: (project.hasProperty("LUMA_UPLOAD_STORE_FILE") ? project.property("LUMA_UPLOAD_STORE_FILE") : null)
            if (lumaStoreFile) {
                storeFile file(lumaStoreFile)
                storePassword System.getenv("LUMA_UPLOAD_STORE_PASSWORD") ?: project.findProperty("LUMA_UPLOAD_STORE_PASSWORD")
                keyAlias System.getenv("LUMA_UPLOAD_KEY_ALIAS") ?: project.findProperty("LUMA_UPLOAD_KEY_ALIAS")
                keyPassword System.getenv("LUMA_UPLOAD_KEY_PASSWORD") ?: project.findProperty("LUMA_UPLOAD_KEY_PASSWORD")
            }
        }
`;

  // Insert the release signing config next to the generated debug config.
  const signingConfigsMatch = /signingConfigs\s*\{/.exec(gradle);
  if (!signingConfigsMatch) {
    throw new Error("withLumaReleaseSigning: no signingConfigs block in android/app/build.gradle");
  }
  const openBrace = gradle.indexOf("{", signingConfigsMatch.index);
  gradle = gradle.slice(0, openBrace + 1) + signingConfig + gradle.slice(openBrace + 1);

  // Point the release build type at the release config when credentials are
  // present, at debug only for explicit test APKs, and fail otherwise.
  const releaseSigningLine = /signingConfig\s+signingConfigs\.debug/;
  if (!releaseSigningLine.test(gradle)) {
    throw new Error("withLumaReleaseSigning: release build type does not use signingConfigs.debug as expected");
  }
  gradle = gradle.replace(
    releaseSigningLine,
    `signingConfig (System.getenv("LUMA_UPLOAD_STORE_FILE") || project.hasProperty("LUMA_UPLOAD_STORE_FILE"))
                ? signingConfigs.release
                : signingConfigs.debug`
  );

  // Fail release packaging (not debug compiles) when unsigned-by-us.
  gradle += `

${MARKER}: guard
gradle.taskGraph.whenReady { graph ->
    def releaseTasks = graph.allTasks.findAll { task ->
        task.name.toLowerCase().contains("release") &&
            (task.name.startsWith("assemble") || task.name.startsWith("bundle") || task.name.startsWith("package"))
    }
    if (!releaseTasks.isEmpty()) {
        def hasReleaseKey = System.getenv("LUMA_UPLOAD_STORE_FILE") || project.hasProperty("LUMA_UPLOAD_STORE_FILE")
        def allowDebugTestApk = System.getenv("LUMA_ALLOW_DEBUG_SIGNED_TEST_APK") == "true"
        if (!hasReleaseKey && !allowDebugTestApk) {
            throw new GradleException(
                "LumaMusic release build has no signing key. Set LUMA_UPLOAD_STORE_FILE, " +
                "LUMA_UPLOAD_STORE_PASSWORD, LUMA_UPLOAD_KEY_ALIAS and LUMA_UPLOAD_KEY_PASSWORD " +
                "(see docs/RELEASE.md), or set LUMA_ALLOW_DEBUG_SIGNED_TEST_APK=true for a " +
                "debug-signed test APK that must not be distributed."
            )
        }
        if (!hasReleaseKey && allowDebugTestApk) {
            logger.lifecycle("WARNING: building a DEBUG-SIGNED test APK. Do not distribute it as a release.")
        }
    }
}
`;
  return gradle;
}

module.exports = function withLumaReleaseSigning(config) {
  return withAppBuildGradle(config, (config) => {
    config.modResults.contents = applyReleaseSigning(config.modResults.contents);
    return config;
  });
};
module.exports.applyReleaseSigning = applyReleaseSigning;
