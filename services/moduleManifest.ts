/**
 * Declarative appearance modules.
 *
 * Honesty note: this build executes no third-party code, so there is no
 * capability a module could exercise with a library/queue/network
 * permission. Those permissions were previously offered in the UI and
 * "granted" while nothing enforced or used them. They are no longer
 * grantable: new manifests must request no permissions. The legacy
 * permission names remain in the type only so previously persisted
 * installs still type-check and can be revoked/removed.
 */
export const MODULE_PERMISSION_IDS = [] as const;
export type ModulePermission = "read_library" | "manage_queue" | "network_access";

export type ModuleManifest = {
  id: string;
  name: string;
  version: string;
  description: string;
  permissions: ModulePermission[];
  kind: "declarative";
  appearance?: { accent?: "red" | "violet" | "blue" | "green" | "amber" | "rose" | "arctic" | "mono"; surface?: "liquid" | "frosted" | "clear" | "matte" };
};

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{2,63}$/;

export function validateModuleManifest(input: unknown): ModuleManifest {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Manifest must be a JSON object.");
  const value = input as Record<string, unknown>;
  const allowedKeys = new Set(["id", "name", "version", "description", "permissions", "kind", "appearance"]);
  const unknownKeys = Object.keys(value).filter((key) => !allowedKeys.has(key));
  if (unknownKeys.length) throw new Error(`Unsupported manifest field: ${unknownKeys[0]}`);
  if (value.kind !== "declarative") throw new Error("Only declarative modules are supported. Executable JavaScript is not allowed.");
  if (typeof value.id !== "string" || !ID_PATTERN.test(value.id)) throw new Error("Module ID must be 3–64 characters and use lowercase letters, numbers, dots, underscores or hyphens.");
  if (typeof value.name !== "string" || !value.name.trim() || value.name.trim().length > 48) throw new Error("Module name is required and must be at most 48 characters.");
  if (typeof value.version !== "string" || !/^\d+\.\d+\.\d+$/.test(value.version)) throw new Error("Version must use semantic versioning, for example 1.0.0.");
  if (typeof value.description !== "string" || value.description.trim().length > 180) throw new Error("Description is required and must be at most 180 characters.");
  if (value.permissions !== undefined) {
    if (!Array.isArray(value.permissions)) throw new Error("Permissions must be an array.");
    if (value.permissions.length > 0) {
      throw new Error(
        "Declarative modules cannot access your library, queue or network in this build, so they cannot request permissions. Remove the permissions field."
      );
    }
  }
  let appearance: ModuleManifest["appearance"];
  if (value.appearance !== undefined) {
    if (!value.appearance || typeof value.appearance !== "object" || Array.isArray(value.appearance)) throw new Error("Appearance must be an object.");
    const raw = value.appearance as Record<string, unknown>;
    const unknownAppearanceKeys = Object.keys(raw).filter((key) => key !== "accent" && key !== "surface");
    if (unknownAppearanceKeys.length) throw new Error(`Unsupported appearance field: ${unknownAppearanceKeys[0]}`);
    const accents = ["red", "violet", "blue", "green", "amber", "rose", "arctic", "mono"];
    const surfaces = ["liquid", "frosted", "clear", "matte"];
    if (raw.accent !== undefined && !accents.includes(String(raw.accent))) throw new Error("Unsupported appearance accent.");
    if (raw.surface !== undefined && !surfaces.includes(String(raw.surface))) throw new Error("Unsupported appearance surface.");
    const parsed: NonNullable<ModuleManifest["appearance"]> = {};
    if (raw.accent !== undefined) parsed.accent = raw.accent as NonNullable<ModuleManifest["appearance"]>["accent"];
    if (raw.surface !== undefined) parsed.surface = raw.surface as NonNullable<ModuleManifest["appearance"]>["surface"];
    if (Object.keys(parsed).length > 0) appearance = parsed;
  }
  return {
    id: value.id,
    name: value.name.trim(),
    version: value.version,
    description: value.description.trim(),
    permissions: [],
    kind: "declarative",
    ...(appearance ? { appearance } : {})
  };
}
