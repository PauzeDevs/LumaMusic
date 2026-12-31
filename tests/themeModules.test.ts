import assert from "node:assert/strict";
import test from "node:test";
import { THEME_MODULES, resolveThemeModule } from "../theme/themeModules";
import { darkColors, lightColors } from "../theme/colors";
import { sanitizePreferences } from "../store/validation";

test("default module is the current Apple look and keeps user surface choice", () => {
  const fallback = resolveThemeModule("default");
  assert.equal(fallback.dark, darkColors);
  assert.equal(fallback.light, lightColors);
  assert.equal(fallback.surfaceStyle, null);
  assert.equal(fallback.homeLayout, "shelves");
  assert.equal(fallback.lyricPreview, false);
});

test("unknown or corrupt persisted module ids fall back to default", () => {
  for (const bad of [undefined, null, 42, "vitro", ""]) {
    assert.equal(resolveThemeModule(bad).id, "default");
  }
  assert.equal(sanitizePreferences({ themeModule: "hacked" }).themeModule, "default");
  assert.equal(sanitizePreferences(null).themeModule, "default");
  assert.equal(sanitizePreferences({ themeModule: "kanso" }).themeModule, "kanso");
});

test("the three credited modules each visibly differ from default and each other", () => {
  const byId = Object.fromEntries(THEME_MODULES.map((module) => [module.id, module]));
  assert.equal(byId.vitroglass.author, "alec");
  assert.equal(byId.kanso.author, "SaikoKurami");
  assert.equal(byId.bitglass.author, "cannavis");

  const backgrounds = new Set(THEME_MODULES.map((module) => module.dark.background));
  const accents = new Set(THEME_MODULES.map((module) => module.dark.accent));
  const cardRadii = new Set(THEME_MODULES.map((module) => module.radius.card));
  assert.equal(backgrounds.size, THEME_MODULES.length);
  assert.equal(accents.size, THEME_MODULES.length);
  assert.equal(cardRadii.size, THEME_MODULES.length);

  // Signature behaviours from the previews.
  assert.equal(byId.vitroglass.surfaceStyle, "liquid");
  assert.equal(byId.vitroglass.glass.liquid, true);
  assert.equal(byId.kanso.surfaceStyle, "matte");
  assert.equal(byId.kanso.homeLayout, "hopIn");
  assert.equal(byId.bitglass.surfaceStyle, "frosted");
  assert.equal(byId.bitglass.lyricPreview, true);
});

test("every module defines a complete palette for both modes", () => {
  const keys = Object.keys(darkColors).sort();
  for (const module of THEME_MODULES) {
    assert.deepEqual(Object.keys(module.dark).sort(), keys, module.id);
    assert.deepEqual(Object.keys(module.light).sort(), keys, module.id);
    assert.equal(module.preview.length, 3, module.id);
  }
});
