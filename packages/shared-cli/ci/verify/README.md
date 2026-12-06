# CI verification of a published CLI

Two scripts any CLI package calls from CI, once the version is published. Nothing here names a CLI or assumes a daemon.

```
VERIFY_PACKAGE=@wadeck-app/x-cli VERIFY_BIN=x \
  bash node_modules/@wadeck-app/shared-cli/ci/verify/verify-install.sh <version>
  bash node_modules/@wadeck-app/shared-cli/ci/verify/verify-update.sh  <version>
```

Needs bash (git-bash on Windows), node >= 24, npm configured for the registry. Everything runs in a temp folder (npm prefix, home, config folder); the runner's own files are never touched.

| Script | Checks |
|---|---|
| `verify-install.sh` | `npm install -g`, no old platform package and no native file (PE / ELF / Mach-O magic bytes) in the package, `--version` equals the version, self-check, then the `verify_hook_install` hook |
| `verify-update.sh` | install the previous published version, `cli update` to `<version>`, the update record survives a following command, `cli rollback` restores the previous version and blocks `<version>`, a plain `cli update` is refused ("blocked by a rollback", installed version unchanged; its exit status is printed, not asserted; skipped, loudly, when the previous build predates the blocklist), then `cli update` with the block lifted (see `VERIFY_UNBLOCK`) installs it again |

## Consuming it

Ships in the npm package from `@wadeck-app/shared-cli` 2026.12.6-057 (no `ci/` folder before). Add the package as a dependency of the repo that publishes the CLI, then call it from `node_modules`: `bash node_modules/@wadeck-app/shared-cli/ci/verify/verify-update.sh <version>`. In a workspace the folder is at the repository root `node_modules` after `npm ci`.

## Inputs (environment)

| Variable | Default | Meaning |
|---|---|---|
| `VERIFY_PACKAGE` | required | npm package, e.g. `@wadeck-app/flow-cli` |
| `VERIFY_BIN` | required | the installed command |
| `VERIFY_APP_NAME` | `VERIFY_BIN` | name passed to `ConfigDir.get`; set it when it differs from the command (orchestrator: `orch` vs `orchestrator`) |
| `VERIFY_CONFIG_DIR_VAR` | none | the CLI's own config-folder variable, if it has one; otherwise the folder is `$XDG_CONFIG_HOME/<app name>` |
| `VERIFY_VERSION_ARGS` | `--version` | arguments that print the version as the last stdout line |
| `VERIFY_CLI_EXTRA_ARGS` | empty | arguments appended to every call of the CLI (e.g. `--cli-foreground` for a bin shim that discards the output when stdin is not a terminal) |
| `VERIFY_SELF_CHECK` | `cli self-check` | arguments of the self-check; empty skips it |
| `VERIFY_UNBLOCK` | `env` | how step 5 lifts the block: `env` runs `cli update` with `UPDATER_ALLOW_BLOCKED=1` (no CLI change needed; previous build needs shared-updater >= 2026.12.6-025); `flag` runs `cli update --allow-blocked` (the CLI must declare that option and pass the raw arguments to `cliUpdateCommand`); `remove` deletes `blocked-versions.json` (previous build older than the updater above) |
| `VERIFY_ALLOW_PLATFORM_PACKAGES` | `0` | `1` for a CLI that still ships per-platform packages |
| `VERIFY_HOOKS` | none | bash file with the hooks below |

## Hooks (all optional)

Defined in the `VERIFY_HOOKS` file; the CLI is on `PATH`, `VERIFY_CONFIG_DIR` and `free_port` are available, plus `run_cli`, `assert_equals`, `assert_contains`, `assert_file`, `fail` from `lib.sh`.

| Hook | Runs |
|---|---|
| `verify_hook_isolate` | end of the environment isolation: export what points the CLI and its updater at this temp environment instead of a real local service (a port, a service config folder). Without it a CLI that registers itself with a local service reaches the real one |
| `verify_hook_install` | end of `verify-install.sh`: functional smoke test |
| `verify_hook_after_previous_install` | previous version installed (start its daemon here) |
| `verify_hook_after_update` | after the update to `<version>` |
| `verify_hook_after_rollback` | after the rollback |
| `verify_hook_reinstall` | replaces the default re-install of step 5 (see `VERIFY_UNBLOCK`); it must leave `<version>` installed, the script checks it |
| `verify_hook_after_second_update` | after the second update |

`PREVIOUS` and `VERSION` (update script) are exported to every hook; `last_stdout`, `last_stderr`, `last_output` return the output of the last `run_cli`.
| `verify_hook_cleanup` | on exit, success or failure (stop what a hook started) |

A CLI without a daemon defines none of them.

## Probing a previous build

To know whether a build has the blocklist, search its bundle for `blocked by a rollback` (step 4b does). Do not search for `allow-blocked`: the refusal message of shared-updater >= 025 contains it even when the CLI declares no such option. The config folder is `$VERIFY_ROOT/config` only when `VERIFY_CONFIG_DIR_VAR` is set, else `$VERIFY_ROOT/xdg/<app name>`.

## Failure annotation

A failed script prints a GitHub annotation with the last output lines. For a step that only has a log file, `node ci/verify/annotate-failure.mjs <title> <log file>` in an `if: failure()` step prints the same kind of annotation (reports a missing or empty log; always exits 0 once printed, usage error exits 2).

## Requirements on the version under test

The update, rollback and block steps need `@wadeck-app/shared-cli` >= 2026.12.6-054 (writes the block, keeps the update record) and `@wadeck-app/shared-updater` >= 2026.12.5-024 (reads the block; an older updater silently does not block) inside the published package; a build without them fails the matching step on purpose. Lifting the block needs, in the PREVIOUS build, shared-updater >= 2026.12.6-025 (`env`), or a CLI that wired `--allow-blocked` (`flag`); otherwise use `VERIFY_UNBLOCK=remove`.
