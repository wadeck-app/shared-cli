import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Each helper call starts a real bash (about a second on Windows), and update_to spawns the fake CLI 12 times.
vi.setConfig({ testTimeout: 60_000 });

// ci/verify/lib.sh is bash: the helpers are run in a real bash, with a fake executable on PATH standing for the CLI.
const LIB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'ci', 'verify', 'lib.sh').replace(/\\/g, '/');

let work: string;

beforeEach(() => {
	work = mkdtempSync(join(tmpdir(), 'ci-verify-lib-'));
	mkdirSync(join(work, 'bin'));
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

/** Writes an executable `fakecli` that runs the given bash body. */
function fakeCli(body: string): void {
	const file = join(work, 'bin', 'fakecli');
	writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
	chmodSync(file, 0o755);
}

/** Runs `script` in a bash that has sourced lib.sh, `sleep` disabled (the retries wait seconds), the fake CLI first on PATH. */
function bash(script: string, env: Record<string, string> = {}): { status: number | null; stdout: string; stderr: string } {
	const preamble = [
		`source ${LIB}`,
		'sleep() { :; }',
		'fakedir="$(cygpath -u "$FAKE_BIN" 2> /dev/null || echo "$FAKE_BIN")"',
		'export PATH="$fakedir:$PATH"',
	].join('\n');
	const result = spawnSync('bash', ['-c', `${preamble}\n${script}`], {
		encoding: 'utf8',
		env: {
			...process.env,
			VERIFY_PACKAGE: '@scope/fake-cli',
			VERIFY_BIN: 'fakecli',
			VERIFY_ROOT: work.replace(/\\/g, '/'),
			FAKE_BIN: join(work, 'bin'),
			NPM_CONFIG_USERCONFIG: join(work, 'npmrc'),
			// Not inherited: this test itself runs in GitHub Actions, where the annotations would always be on.
			GITHUB_ACTIONS: '',
			...env,
		},
	});
	if (result.error) throw new Error(`cannot run bash (needed by ci/verify/lib.sh): ${result.error.message}`);
	return result;
}

describe('ci/verify/lib.sh', () => {
	it('isolates npm, the config folder and the home in the temp root and switches the automatic update off', () => {
		const r = bash('isolate_env > /dev/null; echo "$npm_config_prefix"; echo "$XDG_CONFIG_HOME"; echo "$HOME"; echo "$VERIFY_CONFIG_DIR"; cat "$VERIFY_CONFIG_DIR/config.yml"; pwd');
		expect(r.status, r.stderr).toBe(0);
		const out = r.stdout.trim().split(/\r?\n/);
		const root = work.replace(/\\/g, '/').toLowerCase();
		for (const value of out.slice(0, 4)) expect(value.replace(/\\/g, '/').toLowerCase(), value).toContain(root);
		expect(out[3]!.replace(/\\/g, '/')).toMatch(/\/xdg\/fakecli$/);
		expect(out[4]).toBe('autoUpdate: false');
	});

	it("uses the CLI's own config variable when VERIFY_CONFIG_DIR_VAR is set, and the app name for the XDG folder otherwise", () => {
		const own = bash('isolate_env > /dev/null; echo "$MY_CONFIG_DIR"; echo "$VERIFY_CONFIG_DIR"', { VERIFY_CONFIG_DIR_VAR: 'MY_CONFIG_DIR' });
		const [value, dir] = own.stdout.trim().split(/\r?\n/);
		expect(value).toBe(dir);
		expect(dir!.replace(/\\/g, '/')).toMatch(/\/config$/);
		const named = bash('isolate_env > /dev/null; echo "$VERIFY_CONFIG_DIR"', { VERIFY_APP_NAME: 'orchestrator' });
		expect(named.stdout.trim().replace(/\\/g, '/')).toMatch(/\/xdg\/orchestrator$/);
	});

	it('fail stops with the reason on stderr and a non-zero status; assert_equals names both values', () => {
		const failed = bash('fail "version mismatch"');
		expect(failed.status).not.toBe(0);
		expect(failed.stderr).toContain('FAIL: version mismatch');
		const equal = bash('assert_equals "the version" "1" "1"');
		expect(equal.status).toBe(0);
		const different = bash('assert_equals "the version" "1" "2"');
		expect(different.status).not.toBe(0);
		expect(different.stderr).toContain("the version: expected '1', got '2'");
	});

	it('installed_version is the last non-empty stdout line, without carriage returns', () => {
		fakeCli('printf "banner\\n2026.1.1-1-abc\\r\\n\\n"');
		const r = bash('installed_version');
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout.trim()).toBe('2026.1.1-1-abc');
	});

	it('run_cli keeps stdout and stderr apart and returns the status of the CLI', () => {
		fakeCli('echo to-stdout; echo to-stderr >&2; exit 3');
		const r = bash('status=0; run_cli something 2> /dev/null || status=$?; echo "status=$status"; echo "out=[$(last_stdout)]"; echo "err=[$(last_stderr)]"');
		expect(r.stdout).toContain('status=3');
		expect(r.stdout).toContain('out=[to-stdout]');
		expect(r.stdout).toContain('err=[to-stderr]');
	});

	it('run_cli appends VERIFY_CLI_EXTRA_ARGS to every call and nothing when it is empty', () => {
		fakeCli('echo "args=$*"');
		expect(bash('run_cli cli update 2> /dev/null; last_stdout').stdout).toContain('args=cli update');
		const extra = bash('run_cli cli update 2> /dev/null; last_stdout', { VERIFY_CLI_EXTRA_ARGS: '--cli-foreground' });
		expect(extra.stdout).toContain('args=cli update --cli-foreground');
	});

	it('update_to retries until the wanted version is installed, then fails naming installed and wanted versions', () => {
		const counter = join(work, 'count').replace(/\\/g, '/');
		fakeCli(`if [ "$1" = "--version" ]; then n=$(cat "${counter}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${counter}"; if [ $n -ge 3 ]; then echo NEW; else echo OLD; fi; fi`);
		const ok = bash('update_to NEW');
		expect(ok.status, ok.stderr).toBe(0);
		expect(ok.stdout).toContain('update attempt 3');

		fakeCli('if [ "$1" = "--version" ]; then echo OLD; fi');
		const never = bash('update_to NEW');
		expect(never.status).not.toBe(0);
		expect(never.stderr).toContain("after 6 attempts the installed version is 'OLD', expected 'NEW'");
	});

	it('install_global retries a failing npm install, then fails after 6 attempts', () => {
		const counter = join(work, 'npmcount').replace(/\\/g, '/');
		const flaky = bash(`npm() { n=$(cat "${counter}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${counter}"; [ $n -ge 3 ]; }; install_global "@scope/fake-cli@1"`);
		expect(flaky.status, flaky.stderr).toBe(0);
		const broken = bash('npm() { return 1; }; install_global "@scope/fake-cli@1"');
		expect(broken.status).not.toBe(0);
		expect(broken.stderr).toContain('did not succeed after 6 attempts');
	});

	it('a failure inside GitHub Actions is annotated: last 15 lines, workflow-command encoding, 1500 characters at most; nothing outside Actions', () => {
		const lines = Array.from({ length: 100 }, (_, i) => `line-${i + 1}`).join('\n');
		writeFileSync(join(work, 'last-stdout.txt'), `100% done\r\n${lines}\n`);
		const inActions = bash('fail "boom"', { GITHUB_ACTIONS: 'true' });
		const annotation = inActions.stdout.split(/\r?\n/).find(l => l.startsWith('::error'));
		expect(annotation).toBeDefined();
		expect(annotation).toContain('title=verify::FAIL: boom%0A--- last stdout:%0A');
		expect(annotation).toContain('line-100');
		expect(annotation).not.toContain('line-80');
		expect(annotation).not.toContain('\n');
		const outside = bash('fail "boom"');
		expect(outside.stdout).not.toContain('::error');

		writeFileSync(join(work, 'last-stdout.txt'), `${'x%'.repeat(2000)}\n`);
		const long = bash('fail "boom"', { GITHUB_ACTIONS: 'true' });
		const message = long.stdout.split(/\r?\n/).find(l => l.startsWith('::error'))!;
		expect(message).toContain('%25');
		// 1500 characters of text before the encoding (each '%' becomes 3), plus the title.
		expect(message.length).toBeLessThan(1500 * 3 + 40);
	});

	it('assert_no_platform_package_installed fails on a platform package and on a native file, passes on plain JavaScript', () => {
		const pkg = join(work, 'root', '@scope', 'fake-cli');
		mkdirSync(pkg, { recursive: true });
		writeFileSync(join(pkg, 'cli.cjs'), '#!/usr/bin/env node\n');
		const root = join(work, 'root').replace(/\\/g, '/');
		const npmFn = (listing: string): string => `npm() { if [ "$1" = root ]; then echo "${root}"; else printf '%s\\n' ${listing}; fi; }`;

		const clean = bash(`${npmFn("'/g/@scope/fake-cli'")}; assert_no_platform_package_installed`);
		expect(clean.status, clean.stderr).toBe(0);

		const withPlatform = bash(`${npmFn("'/g/@scope/fake-cli' '/g/@scope/fake-cli-linux-x64'")}; assert_no_platform_package_installed`);
		expect(withPlatform.status).not.toBe(0);
		expect(withPlatform.stderr).toContain('old platform package');

		writeFileSync(join(pkg, 'tool'), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 0, 0]));
		const withNative = bash(`${npmFn("'/g/@scope/fake-cli'")}; assert_no_platform_package_installed`);
		expect(withNative.status).not.toBe(0);
		expect(withNative.stderr).toContain('native file in the installed package');

		const allowed = bash(`${npmFn("'/g/@scope/fake-cli-linux-x64'")}; assert_no_platform_package_installed`, { VERIFY_ALLOW_PLATFORM_PACKAGES: '1' });
		expect(allowed.status, allowed.stderr).toBe(0);
	});

	it('every script has a header telling how it is run', () => {
		for (const script of ['verify-install.sh', 'verify-update.sh']) {
			const header = readFileSync(LIB.replace('lib.sh', script), 'utf8').split('\n').slice(0, 6).join('\n');
			expect(header, script).toMatch(/Usage:/);
		}
	});
});
