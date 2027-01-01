import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Release hygiene that must not regress silently: a stale lockfile breaks
// `npm ci`, a version mismatch ships the wrong version string, and the
// GPL/proprietary conflict must stay documented until the owner decides.
// See docs/RELEASE.md and THIRD_PARTY_NOTICES.md.

const readJson = (path: string) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
const readText = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("package-lock.json root entry matches package.json exactly (npm ci can run)", () => {
  const pkg = readJson("package.json");
  const lock = readJson("package-lock.json");
  assert.deepEqual(lock.packages[""].dependencies, pkg.dependencies);
  assert.deepEqual(lock.packages[""].devDependencies, pkg.devDependencies);
  assert.equal(lock.packages[""].version, pkg.version);
});

test("removed expo-notifications stays out of package.json and the lockfile", () => {
  const pkg = readJson("package.json");
  const lock = readJson("package-lock.json");
  assert.equal(pkg.dependencies["expo-notifications"], undefined);
  assert.equal(lock.packages["node_modules/expo-notifications"], undefined);
  assert.equal(lock.packages["node_modules/expo-application"], undefined);
});

test("app.json, package.json and lockfile versions agree; build numbers are positive integers", () => {
  const pkg = readJson("package.json");
  const app = readJson("app.json").expo;
  assert.equal(app.version, pkg.version);
  assert.match(app.version, /^\d+\.\d+\.\d+$/);
  assert.ok(Number.isInteger(app.android.versionCode) && app.android.versionCode > 0);
  assert.match(app.ios.buildNumber, /^[1-9]\d*$/);
  // Bump versionCode and buildNumber together for every distributed build
  // (docs/RELEASE.md); keeping them equal makes a half-bump fail here.
  assert.equal(app.android.versionCode, Number(app.ios.buildNumber));
});

test("GPL NewPipeExtractor conflict with the proprietary licence stays documented", () => {
  const notices = readText("THIRD_PARTY_NOTICES.md");
  assert.match(notices, /NewPipeExtractor \(GPL-3\.0\)/);
  assert.match(notices, /action required before distribution/i);
  const gradle = readText("modules/newpipe-extractor/android/build.gradle");
  const pinned = /NewPipeExtractor:(v[\d.]+)/.exec(gradle);
  assert.ok(pinned, "NewPipeExtractor version is pinned exactly");
  assert.ok(notices.includes(pinned[1]), "notices record the pinned NewPipeExtractor version");
  assert.match(readText("LICENSE"), /PROPRIETARY/);
});
