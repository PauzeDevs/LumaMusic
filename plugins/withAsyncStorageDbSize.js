const { withGradleProperties } = require("@expo/config-plugins");

/**
 * Raise Android AsyncStorage's total database ceiling.
 *
 * The default is 6 MB for the whole app. The library alone is budgeted
 * at 12 MB (sharded into 512 KB entries, since a single entry cannot be
 * read back much past ~2 MB), plus listening stats, customization and
 * the translation/import caches. Without this, writes past 6 MB fail
 * inside SQLite even though every per-store budget says they fit.
 *
 * AsyncStorage reads `AsyncStorage_db_size_in_MB` from
 * android/gradle.properties at build time.
 */
const DB_SIZE_MB = "32";

module.exports = function withAsyncStorageDbSize(config) {
  return withGradleProperties(config, (config) => {
    const existing = config.modResults.find(
      (item) => item.type === "property" && item.key === "AsyncStorage_db_size_in_MB"
    );
    if (existing) {
      existing.value = DB_SIZE_MB;
    } else {
      config.modResults.push({
        type: "property",
        key: "AsyncStorage_db_size_in_MB",
        value: DB_SIZE_MB
      });
    }
    return config;
  });
};
