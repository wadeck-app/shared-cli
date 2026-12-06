import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UpdateManager } from './UpdateManager.js';
import type { UpdateState } from './UpdateManager.js';

const RELEASE = '2026.10.24-143-a4606f23';

// vi.mock is hoisted before imports — spawn is mocked when UpdateManager loads.
vi.mock('node:child_process', () => ({
	spawn: vi.fn(),
}));
vi.mock('./NpmRunner.js', () => ({ execNpm: vi.fn() }));

// ---------------------------------------------------------------------------
// scheduleBackgroundUpdate
// ---------------------------------------------------------------------------
describe('UpdateManager.scheduleBackgroundUpdate', () => {
	let tmpDir: string;

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-cli-test-'));
		vi.mocked(spawn).mockReset();
	});

	afterEach(() => {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	it('does nothing when no updater bundle exists in the bundle dir', () => {
		const mgr = new UpdateManager('@wadeck/flow-cli', tmpDir);

		mgr.scheduleBackgroundUpdate(path.join(tmpDir, 'flow.cjs'), 'flow-updater.cjs', RELEASE);

		expect(vi.mocked(spawn)).not.toHaveBeenCalled();
	});

	it('spawns the named updater when it exists', () => {
		const updaterPath = path.join(tmpDir, 'queue-updater.cjs');
		fs.writeFileSync(updaterPath, '');
		const bundlePath = path.join(tmpDir, 'queue.cjs');
		const mockChild = { unref: vi.fn() };
		vi.mocked(spawn).mockReturnValue(mockChild as never);

		const mgr = new UpdateManager('@wadeck-app/queue-cli', tmpDir);
		mgr.scheduleBackgroundUpdate(bundlePath, 'queue-updater.cjs', RELEASE);

		expect(vi.mocked(spawn)).toHaveBeenCalledWith(
			process.execPath,
			[updaterPath],
			expect.objectContaining({
				detached: true,
				stdio: 'ignore',
				windowsHide: true,
				env: expect.objectContaining({
					UPDATER_PKG_NAME: '@wadeck-app/queue-cli',
					LAUNCHER_BUNDLE_OVERRIDE: bundlePath,
				}),
			}),
		);
		expect(mockChild.unref).toHaveBeenCalled();
	});

	it.each(['0.1.0', '2026.10.25-143012-512-a1b2c3d4', ''])('does not spawn for dev build version "%s"', (version) => {
		fs.writeFileSync(path.join(tmpDir, 'queue-updater.cjs'), '');

		const mgr = new UpdateManager('@wadeck-app/queue-cli', tmpDir);
		mgr.scheduleBackgroundUpdate(path.join(tmpDir, 'queue.cjs'), 'queue-updater.cjs', version);

		expect(vi.mocked(spawn)).not.toHaveBeenCalled();
	});

	it('spawns for a GitHub Packages release version', () => {
		fs.writeFileSync(path.join(tmpDir, 'queue-updater.cjs'), '');
		vi.mocked(spawn).mockReturnValue({ unref: vi.fn() } as never);

		const mgr = new UpdateManager('@wadeck-app/queue-cli', tmpDir);
		mgr.scheduleBackgroundUpdate(path.join(tmpDir, 'queue.cjs'), 'queue-updater.cjs', '2026.10.24-143-a4606f23');

		expect(vi.mocked(spawn)).toHaveBeenCalledTimes(1);
	});

	// The build type-checks tests: if the version becomes optional again, the directive below is
	// reported as unused and the build fails.
	it('requires the version argument at compile time', () => {
		const mgr = new UpdateManager('@wadeck-app/queue-cli', tmpDir);
		// @ts-expect-error currentVersion is required: omitting it must not compile
		const omitted = () => mgr.scheduleBackgroundUpdate(path.join(tmpDir, 'queue.cjs'), 'queue-updater.cjs');
		expect(omitted).toBeTypeOf('function');
	});

	it('falls back to flow-updater.cjs when named updater is absent', () => {
		const fallbackPath = path.join(tmpDir, 'flow-updater.cjs');
		fs.writeFileSync(fallbackPath, '');
		const mockChild = { unref: vi.fn() };
		vi.mocked(spawn).mockReturnValue(mockChild as never);

		const mgr = new UpdateManager('@wadeck-app/queue-cli', tmpDir);
		mgr.scheduleBackgroundUpdate(path.join(tmpDir, 'queue.cjs'), 'queue-updater.cjs', RELEASE);

		expect(vi.mocked(spawn)).toHaveBeenCalledWith(
			process.execPath,
			[fallbackPath],
			expect.anything(),
		);
	});
});

// ---------------------------------------------------------------------------
// readAndClearState
// ---------------------------------------------------------------------------
describe('UpdateManager.readAndClearState', () => {
	let tmpDir: string;

	beforeEach(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-cli-test-'));
	});

	afterEach(() => {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	it('returns null when no state file exists', () => {
		const mgr = new UpdateManager('@wadeck/flow-cli', tmpDir);

		expect(mgr.readAndClearState()).toBeNull();
	});

	it('a success state is announced once and kept, so `cli rollback` still finds previousVersion (update -> any command -> rollback)', async () => {
		const stateFile = path.join(tmpDir, 'update-state.json');
		fs.writeFileSync(stateFile, JSON.stringify({ status: 'success', previousVersion: '1.0.0', targetVersion: '2.0.0', timestamp: Date.now() }), 'utf-8');
		const mgr = new UpdateManager('@wadeck/flow-cli', tmpDir);

		// first command after the update: the notice
		expect(mgr.readAndClearState()).toMatchObject({ status: 'success', targetVersion: '2.0.0' });
		// second command: no second notice, the record is still there
		expect(mgr.readAndClearState()).toBeNull();
		expect(JSON.parse(fs.readFileSync(stateFile, 'utf-8'))).toMatchObject({ previousVersion: '1.0.0', targetVersion: '2.0.0', noticeShown: true });

		// and the rollback finds it
		const { execNpm } = await import('./NpmRunner.js');
		vi.mocked(execNpm).mockReturnValue('');
		const { cliRollbackCommand } = await import('./CliMetaCommands.js');
		vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
		await cliRollbackCommand('@wadeck/flow-cli', tmpDir);
		expect(vi.mocked(execNpm)).toHaveBeenCalledWith(['install', '-g', '@wadeck/flow-cli@1.0.0'], expect.anything());
		expect(fs.existsSync(stateFile)).toBe(false);
	});

	it('reads a terminal success state (legacy newVersion) and normalizes it', () => {
		const state = {
			status: 'success',
			newVersion: '2.0.0',
			previousVersion: '1.0.0',
			timestamp: new Date().toISOString(),
		};
		const stateFile = path.join(tmpDir, 'update-state.json');
		fs.writeFileSync(stateFile, JSON.stringify(state), 'utf-8');

		const mgr = new UpdateManager('@wadeck/flow-cli', tmpDir);
		const result = mgr.readAndClearState();

		// newVersion is normalized to targetVersion on read
		expect(result).toMatchObject({ status: 'success', newVersion: '2.0.0', targetVersion: '2.0.0' });
		expect(fs.existsSync(stateFile)).toBe(true);
	});

	it('normalizes legacy update-failed status to failed', () => {
		const state = { status: 'update-failed', newVersion: '2.0.0', reason: 'npm error', timestamp: Date.now() };
		const stateFile = path.join(tmpDir, 'update-state.json');
		fs.writeFileSync(stateFile, JSON.stringify(state), 'utf-8');

		const mgr = new UpdateManager('@wadeck/flow-cli', tmpDir);
		const result = mgr.readAndClearState();

		expect(result).toMatchObject({ status: 'failed', targetVersion: '2.0.0', error: 'npm error' });
		expect(fs.existsSync(stateFile)).toBe(false);
	});

	it('reads and clears a rolled-back state', () => {
		const state: UpdateState = {
			status: 'rolled-back',
			newVersion: '2.0.0',
			previousVersion: '1.0.0',
			timestamp: new Date().toISOString(),
		};
		const stateFile = path.join(tmpDir, 'update-state.json');
		fs.writeFileSync(stateFile, JSON.stringify(state), 'utf-8');

		const mgr = new UpdateManager('@wadeck/flow-cli', tmpDir);
		const result = mgr.readAndClearState();

		expect(result).toMatchObject({ status: 'rolled-back' });
		expect(fs.existsSync(stateFile)).toBe(false);
	});

	it('does NOT clear the state file when status is "applying"', () => {
		const state: UpdateState = {
			status: 'applying',
			targetVersion: '2.0.0',
			timestamp: new Date().toISOString(),
		};
		const stateFile = path.join(tmpDir, 'update-state.json');
		fs.writeFileSync(stateFile, JSON.stringify(state), 'utf-8');

		const mgr = new UpdateManager('@wadeck/flow-cli', tmpDir);
		const result = mgr.readAndClearState();

		expect(result).toMatchObject({ status: 'applying' });
		// File must remain so the next startup can still see the in-progress state
		expect(fs.existsSync(stateFile)).toBe(true);
	});
});
