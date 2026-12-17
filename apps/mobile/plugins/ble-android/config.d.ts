export interface PermissionEntry {
  $: Record<string, string>;
}
export interface AndroidManifestLike {
  manifest: { "uses-permission": PermissionEntry[] } & Record<string, unknown>;
}
export function applyBlePermissions<T extends AndroidManifestLike>(androidManifest: T): T;
