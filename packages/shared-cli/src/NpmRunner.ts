import { execFileSync, execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';

// Windows installer layout, then the POSIX one (nvm, official tarball, Homebrew: <prefix>/bin/node + <prefix>/lib/...). Running npm-cli.js with this
// very node needs no PATH, which a process started outside the login shell (nvm adds its bin dir in the profile only) does not have.
const NPM_CLI_CANDIDATES = [
	join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
	join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
];
const NPM_CLI_JS = NPM_CLI_CANDIDATES.find(p => existsSync(p)) ?? NPM_CLI_CANDIDATES[0];
const USE_NPM_CLI = existsSync(NPM_CLI_JS);

export function execNpm(args: string[], opts: { cwd?: string; timeout?: number } = {}): string {
	const spawnOpts = { encoding: 'utf8' as const, windowsHide: true, ...opts };
	if (USE_NPM_CLI) {
		// violations-suppress: cli/daemon-spawn-no-windows-hide windowsHide:true is set in spawnOpts above
		return execFileSync(process.execPath, [NPM_CLI_JS, ...args], spawnOpts) as string;
	}
	// violations-suppress: cli/daemon-spawn-no-windows-hide windowsHide:true is set in spawnOpts above
	return execSync(['npm', ...args.map(a => JSON.stringify(a))].join(' '), spawnOpts) as string;
}
