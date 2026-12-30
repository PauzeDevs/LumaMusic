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
        release {
            signingConfig signingConfigs.debug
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
});

test("applying the plugin twice is a no-op", () => {
  const once = applyReleaseSigning(TEMPLATE);
  assert.equal(applyReleaseSigning(once), once);
});

test("unexpected gradle shape fails loudly instead of silently debug-signing", () => {
  assert.throws(() => applyReleaseSigning("android {}"), /signingConfigs/);
});
