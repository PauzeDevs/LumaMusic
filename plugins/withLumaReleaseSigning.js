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
 * (never for distribution). The manual "LumaMusic Android Test APK"
 * GitHub Actions workflow is recognised by its Actions environment
 * (workflow_dispatch + workflow name) so it keeps producing test APKs
 * even though the workflow file itself does not set that variable yet;
 * local release builds and any push/tag-triggered CI still fail.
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
  // The generated template also has `signingConfig signingConfigs.debug` in
  // the *debug* build type, which comes first — replacing the first match
  // would rewire debug and leave release debug-signed. Locate the release
  // build type explicitly and rewrite only its signing line. The ternary
  // must be parenthesised as the method argument, otherwise Groovy parses
  // it as a ternary on the signingConfig(...) call itself.
  const buildTypesMatch = /buildTypes\s*\{/.exec(gradle);
  const releaseBuildType = buildTypesMatch
    ? /\brelease\s*\{/.exec(gradle.slice(buildTypesMatch.index))
    : null;
  if (!buildTypesMatch || !releaseBuildType) {
    throw new Error("withLumaReleaseSigning: no release build type in android/app/build.gradle");
  }
  const releaseStart = buildTypesMatch.index + releaseBuildType.index;
  const releaseSigningLine = /signingConfig\s+signingConfigs\.debug/.exec(gradle.slice(releaseStart));
  if (!releaseSigningLine) {
    throw new Error("withLumaReleaseSigning: release build type does not use signingConfigs.debug as expected");
  }
  const lineStart = releaseStart + releaseSigningLine.index;
  gradle = gradle.slice(0, lineStart) +
    `signingConfig ((System.getenv("LUMA_UPLOAD_STORE_FILE") || project.hasProperty("LUMA_UPLOAD_STORE_FILE")) ? signingConfigs.release : signingConfigs.debug)` +
    gradle.slice(lineStart + releaseSigningLine[0].length);

  // Fail release packaging (not debug compiles) when unsigned-by-us.
  gradle += `

${MARKER}: guard
gradle.taskGraph.whenReady { graph ->
    def releaseTasks = graph.allTasks.findAll { task ->
        task.name.toLowerCase().contains("release") &&
            (task.name.startsWith("assemble") || task.name.startsWith("bundle") ||
             task.name.startsWith("package") || task.name.startsWith("install"))
    }
    if (!releaseTasks.isEmpty()) {
        // All four credentials, or none. A partial set (e.g. store file
        // without its passwords) previously passed this guard and then
        // failed deep inside Gradle signing with a cryptic error; fail
        // here instead, naming only the missing variables, never values.
        def lumaSigningVars = ["LUMA_UPLOAD_STORE_FILE", "LUMA_UPLOAD_STORE_PASSWORD",
                               "LUMA_UPLOAD_KEY_ALIAS", "LUMA_UPLOAD_KEY_PASSWORD"]
        def missingSigningVars = lumaSigningVars.findAll { name ->
            !(System.getenv(name) ?: project.findProperty(name))
        }
        def hasReleaseKey = missingSigningVars.isEmpty()
        if (!hasReleaseKey && missingSigningVars.size() < lumaSigningVars.size()) {
            throw new GradleException(
                "LumaMusic release signing is partially configured; missing: " +
                missingSigningVars.join(", ") +
                ". Set all four LUMA_UPLOAD_* variables (see docs/RELEASE.md), " +
                "or unset all of them and set LUMA_ALLOW_DEBUG_SIGNED_TEST_APK=true " +
                "for a debug-signed test APK that must not be distributed."
            )
        }
        // The manual test-APK workflow cannot set LUMA_ALLOW_DEBUG_SIGNED_TEST_APK
        // until its workflow file is updated (see docs/RELEASE.md), so recognise
        // that one workflow by the environment GitHub Actions provides. A
        // push/tag-triggered workflow, or any other workflow name, does not pass.
        def isManualTestApkWorkflow = System.getenv("GITHUB_ACTIONS") == "true" &&
            System.getenv("GITHUB_EVENT_NAME") == "workflow_dispatch" &&
            (System.getenv("GITHUB_WORKFLOW") ?: "").contains("Test APK")
        def allowDebugTestApk = System.getenv("LUMA_ALLOW_DEBUG_SIGNED_TEST_APK") == "true" || isManualTestApkWorkflow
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
            if (isManualTestApkWorkflow && System.getenv("LUMA_ALLOW_DEBUG_SIGNED_TEST_APK") != "true") {
                // Brittle fallback: renaming the workflow breaks test APK
                // builds. Remove this recognition once android-apk.yml sets
                // LUMA_ALLOW_DEBUG_SIGNED_TEST_APK explicitly (docs/RELEASE.md).
                logger.lifecycle("WARNING: debug-signed test APK allowed by workflow-name recognition, not by LUMA_ALLOW_DEBUG_SIGNED_TEST_APK. Set that variable in android-apk.yml and delete the fallback in plugins/withLumaReleaseSigning.js.")
            }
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
