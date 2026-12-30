import type { ModuleManifest, ModulePermission } from "./moduleManifest";

export type ModuleRuntimeResult =
  | { status: "ready"; appearance: NonNullable<ModuleManifest["appearance"]> }
  | { status: "blocked"; reason: "permissions-not-approved"; missingPermissions: ModulePermission[] }
  | { status: "no-op"; reason: "no-supported-actions" };

/**
 * Executes the currently supported declarative module surface.
 * This deliberately interprets data only: it never loads module code,
 * evaluates expressions, or exposes host objects to an extension.
 *
 * Approvals are enforced: a (legacy) manifest that requested permissions
 * does nothing until every requested permission has been approved.
 * New manifests request no permissions at all (see moduleManifest).
 */
export function resolveModuleRuntime(
  manifest: ModuleManifest,
  approvedPermissions: readonly ModulePermission[]
): ModuleRuntimeResult {
  const approved = new Set(Array.isArray(approvedPermissions) ? approvedPermissions : []);
  const requested = Array.isArray(manifest?.permissions) ? manifest.permissions : [];
  const missingPermissions = requested.filter((permission) => !approved.has(permission));
  if (missingPermissions.length > 0) {
    return { status: "blocked", reason: "permissions-not-approved", missingPermissions };
  }
  if (!manifest.appearance || Object.keys(manifest.appearance).length === 0) {
    return { status: "no-op", reason: "no-supported-actions" };
  }
  return { status: "ready", appearance: manifest.appearance };
}
