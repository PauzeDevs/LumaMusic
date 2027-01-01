import assert from "node:assert/strict";
import test from "node:test";
import plugin from "../plugins/withLumaReleaseSigning.js";

const applyReleaseSigning = (plugin as { applyReleaseSigning: (gradle: string) => string }).applyReleaseSigning;

const TEMPLATE = `
android {
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            // Caution! In production, you need to generate your own keystore file.
            signingConfig signingConfigs.debug
            minifyEnabled false
        }
    }
}
`;

test("release signing config is injected and used when credentials exist", () => {
  const out = applyReleaseSigning(TEMPLATE);
  assert.match(out, /LUMA_UPLOAD_STORE_FILE/);
  assert.match(out, /signingConfigs\.release/);
  assert.match(out, /LUMA_ALLOW_DEBUG_SIGNED_TEST_APK/);
  assert.match(out, /GradleException/);
  // Manual test-APK workflow is recognised via the Actions environment so
  // merging this guard does not break it before its workflow file is updated.
  assert.match(out, /GITHUB_EVENT_NAME.*workflow_dispatch/);
  assert.match(out, /GITHUB_WORKFLOW.*Test APK/);
  // Only the release build type is rewired: the debug build type keeps its
  // plain debug signing (it appears first in the generated template), and
  // the ternary is parenthesised as the signingConfig argument.
  assert.match(out, /debug \{\s+signingConfig signingConfigs\.debug\s+\}/);
  assert.match(out, /release \{[^}]*signingConfig \(\(System\.getenv\("LUMA_UPLOAD_STORE_FILE"\)[^}]*\? signingConfigs\.release : signingConfigs\.debug\)/);
});

test("partial signing credentials fail in the guard, naming missing variables only", () => {
  const out = applyReleaseSigning(TEMPLATE);
  for (const name of [
    "LUMA_UPLOAD_STORE_FILE",
    "LUMA_UPLOAD_STORE_PASSWORD",
    "LUMA_UPLOAD_KEY_ALIAS",
    "LUMA_UPLOAD_KEY_PASSWORD",
  ]) {
    assert.ok(out.includes(`"${name}"`), `guard checks ${name}`);
  }
  assert.match(out, /partially configured; missing:/);
  assert.match(out, /missingSigningVars\.join/);
  // The workflow-name fallback must warn so it is not mistaken for the
  // explicit opt-in, and must say how to remove it.
  assert.match(out, /allowed by workflow-name recognition/);
});

test("applying the plugin twice is a no-op", () => {
  const once = applyReleaseSigning(TEMPLATE);
  assert.equal(applyReleaseSigning(once), once);
});

test("unexpected gradle shape fails loudly instead of silently debug-signing", () => {
  assert.throws(() => applyReleaseSigning("android {}"), /signingConfigs/);
});
