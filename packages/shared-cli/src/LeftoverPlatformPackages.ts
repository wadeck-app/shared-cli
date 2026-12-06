import { statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Transitional check, for CLIs that once shipped a per-platform package holding an unsigned Go executable (a company MDM can flag it).
 * An update removes the copy nested in the main package, but a copy installed on its own (a top-level
 * `@wadeck-app/<cli>-<platform>` of an older global install) stays on disk. A CLI's `cli self-check` reports it with the command that
 * removes it; nothing is ever deleted here and it never fails the self-check. Remove it from a CLI once no install older than the
 * launcher removal is expected to exist. Origin: agent-fleet flow-cli (LeftoverPlatformPackages.ts), generalised.
 */
export const DEFAULT_LEFTOVER_PLATFORMS = ['win32-x64', 'darwin-arm64', 'darwin-x64', 'linux-x64'] as const;

export interface LeftoverPlatformPackage {
	/** The package name, e.g. `@wadeck-app/flow-cli-darwin-arm64`. */
	name: string;
	path: string;
}

/** A folder that could not be looked at (permission, I/O): the check cannot say whether the package is there. */
export interface UnreadableLeftoverPath {
	path: string;
	reason: string;
}

export interface LeftoverScan {
	found: LeftoverPlatformPackage[];
	unreadable: UnreadableLeftoverPath[];
}

/** What a path is: there, not there, or unreadable with the reason. Anything but "not there" must never read as "not there". */
export type LeftoverProbe = (path: string) => 'present' | 'absent' | { unreadable: string };

export interface LeftoverScanOptions {
	/** The CLI's package base name, e.g. `flow-cli`: the packages looked for are `<cliName>-<platform>`. */
	cliName: string;
	/** Defaults to {@link DEFAULT_LEFTOVER_PLATFORMS}. */
	platforms?: readonly string[];
	/** Injected by tests. */
	probe?: LeftoverProbe;
}

const probeFileSystem: LeftoverProbe = path => {
	try {
		statSync(path);
		return 'present';
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === 'ENOENT' || code === 'ENOTDIR') return 'absent';
		return { unreadable: error instanceof Error ? error.message : String(error) };
	}
};

/** The `@wadeck-app` scope folder nested inside an installed package: where a copy installed as its dependency sits. */
export function nestedScopeDir(packageDir: string): string {
	return join(packageDir, 'node_modules', '@wadeck-app');
}

/**
 * The old platform packages under each scope folder (a `<node_modules>/@wadeck-app` folder: the one next to the package, and
 * `nestedScopeDir(<package dir>)` for a nested copy), and the paths that could not be read.
 */
export function scanLeftoverPlatformPackages(scopeDirs: string | readonly string[], opts: LeftoverScanOptions): LeftoverScan {
	const probe = opts.probe ?? probeFileSystem;
	const scan: LeftoverScan = { found: [], unreadable: [] };
	for (const scopeDir of typeof scopeDirs === 'string' ? [scopeDirs] : scopeDirs) {
		for (const platform of opts.platforms ?? DEFAULT_LEFTOVER_PLATFORMS) {
			const name = `${opts.cliName}-${platform}`;
			const path = join(scopeDir, name);
			const state = probe(path);
			if (state === 'present') {
				scan.found.push({ name: `@wadeck-app/${name}`, path });
			} else if (state !== 'absent') {
				scan.unreadable.push({ path, reason: state.unreadable });
			}
		}
	}
	return scan;
}

/** One warning per package found, each with the exact command that removes it. */
export function leftoverPlatformPackageWarnings(found: readonly LeftoverPlatformPackage[], cliName: string): string[] {
	return found.map(
		item => `${item.name} is still installed at ${item.path}: it holds the old unsigned ${cliName} executable, which ${cliName} no longer uses and a company MDM can flag. Fix: npm uninstall -g ${item.name}`,
	);
}

/** One line per path the check could not look at, so a leftover is never hidden by a permission problem. */
export function unreadableLeftoverWarnings(unreadable: readonly UnreadableLeftoverPath[]): string[] {
	return unreadable.map(
		item => `could not check ${item.path} for an old platform package (${item.reason}). Fix: make the folder readable, or look for ${item.path} by hand and remove it with npm uninstall -g if it exists`,
	);
}
