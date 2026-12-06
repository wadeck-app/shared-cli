import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import {
	DEFAULT_LEFTOVER_PLATFORMS,
	leftoverPlatformPackageWarnings,
	nestedScopeDir,
	scanLeftoverPlatformPackages,
	unreadableLeftoverWarnings,
	type LeftoverProbe,
} from './LeftoverPlatformPackages.js';

const SCOPE = join('/n', 'node_modules', '@wadeck-app');

describe('scanLeftoverPlatformPackages', () => {
	it('reports each platform package that is present, named after the CLI', () => {
		const probe: LeftoverProbe = p => (p.endsWith('flow-cli-darwin-arm64') ? 'present' : 'absent');
		const scan = scanLeftoverPlatformPackages(SCOPE, { cliName: 'flow-cli', probe });
		expect(scan.found).toEqual([{ name: '@wadeck-app/flow-cli-darwin-arm64', path: join(SCOPE, 'flow-cli-darwin-arm64') }]);
		expect(scan.unreadable).toEqual([]);
	});

	it('looks for the four default platforms unless told otherwise', () => {
		const seen: string[] = [];
		scanLeftoverPlatformPackages(SCOPE, { cliName: 'x-cli', probe: p => { seen.push(p); return 'absent'; } });
		expect(seen).toHaveLength(DEFAULT_LEFTOVER_PLATFORMS.length);
		const custom: string[] = [];
		scanLeftoverPlatformPackages(SCOPE, { cliName: 'x-cli', platforms: ['win32-x64'], probe: p => { custom.push(p); return 'absent'; } });
		expect(custom).toEqual([join(SCOPE, 'x-cli-win32-x64')]);
	});

	it('scans several scope folders (next to the package and nested), reporting each copy found', () => {
		const nested = nestedScopeDir(join('/n', 'node_modules', '@wadeck-app', 'x-cli'));
		const probe: LeftoverProbe = p => (p === join(SCOPE, 'x-cli-linux-x64') || p === join(nested, 'x-cli-linux-x64') ? 'present' : 'absent');
		const scan = scanLeftoverPlatformPackages([SCOPE, nested], { cliName: 'x-cli', probe });
		expect(scan.found.map(f => f.path)).toEqual([join(SCOPE, 'x-cli-linux-x64'), join(nested, 'x-cli-linux-x64')]);
	});

	it('an unreadable folder is reported, never read as absent', () => {
		const scan = scanLeftoverPlatformPackages(SCOPE, { cliName: 'x-cli', platforms: ['linux-x64'], probe: () => ({ unreadable: 'EACCES: permission denied' }) });
		expect(scan.found).toEqual([]);
		expect(scan.unreadable).toEqual([{ path: join(SCOPE, 'x-cli-linux-x64'), reason: 'EACCES: permission denied' }]);
	});

	it('the real probe says absent for a folder that does not exist', () => {
		const scan = scanLeftoverPlatformPackages(join(process.cwd(), 'no-such-dir-leftover-test'), { cliName: 'x-cli' });
		expect(scan).toEqual({ found: [], unreadable: [] });
	});
});

describe('warnings', () => {
	it('give the removal command and name the unreadable folder with its error', () => {
		expect(leftoverPlatformPackageWarnings([{ name: '@wadeck-app/x-cli-linux-x64', path: '/p' }], 'x-cli')[0]).toContain('Fix: npm uninstall -g @wadeck-app/x-cli-linux-x64');
		expect(unreadableLeftoverWarnings([{ path: '/p', reason: 'EPERM' }])[0]).toMatch(/could not check \/p .*\(EPERM\)/);
	});
});
