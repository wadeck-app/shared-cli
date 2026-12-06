// violations-suppress: ts/no-barrel-index published package API
export { ConfigDir } from './ConfigDir.js';
export { runSelfCheck } from './SelfCheck.js';
export type { SelfCheckResult } from './SelfCheck.js';
export { HookDispatcher } from './HookDispatcher.js';
export type { CliHook, HookConfig, HookEvent, HttpHook } from './HookDispatcher.js';
export { UpdateManager } from './UpdateManager.js';
export type { UpdateState } from './UpdateManager.js';
export { VersionValidation } from './VersionValidation.js';
export { devBuildRefusalMessage, isReleaseVersion } from './ReleaseVersion.js';
export {
	DEFAULT_LEFTOVER_PLATFORMS,
	nestedScopeDir,
	scanLeftoverPlatformPackages,
	leftoverPlatformPackageWarnings,
	unreadableLeftoverWarnings,
} from './LeftoverPlatformPackages.js';
export type { LeftoverPlatformPackage, UnreadableLeftoverPath, LeftoverScan, LeftoverProbe, LeftoverScanOptions } from './LeftoverPlatformPackages.js';
