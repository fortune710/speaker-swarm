export const GROUP_KEY: string;
export const EXTENSION_TARGET: string;
export const EXTENSION_BUNDLE_ID: string;
export const APP_GROUP: string;
export const DEPLOYMENT_TARGET: string;
export const RING_FILE: string;
export function extensionEntitlements(): Record<string, string[]>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function extensionInfoPlist(): any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function applyBroadcastConfig(config: any): any;
export function sampleHandlerSource(): string;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function extensionVersions(config: any): { marketing: string; build: string };
