#!/usr/bin/env bash
# Shared helpers of verify-install.sh and verify-update.sh. Sourced, never run. Contract: README.md in this folder.

# --- configuration ----------------------------------------------------------------------------------------------------

: "${VERIFY_PACKAGE:?VERIFY_PACKAGE is required (e.g. @wadeck-app/flow-cli)}"
: "${VERIFY_BIN:?VERIFY_BIN is required (the command the package installs, e.g. flow)}"
VERIFY_APP_NAME="${VERIFY_APP_NAME:-$VERIFY_BIN}"
VERIFY_VERSION_ARGS="${VERIFY_VERSION_ARGS---version}"
# Appended to every call of the CLI (e.g. a flag its bin shim needs to keep the output when stdin is not a terminal).
VERIFY_CLI_EXTRA_ARGS="${VERIFY_CLI_EXTRA_ARGS-}"
VERIFY_SELF_CHECK="${VERIFY_SELF_CHECK-cli self-check}"
VERIFY_UNBLOCK="${VERIFY_UNBLOCK:-env}"
VERIFY_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# --- output ---------------------------------------------------------------------------------------------------------

step() { echo; echo "==> $*"; }

group_start() { if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::group::$*"; else echo "--- $*"; fi; }
group_end() { if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::endgroup::"; fi; return 0; }

# Where the output of the last run_cli / npm command is kept, for the checks and for the diagnosis of a failure.
last_stdout_file() { echo "${VERIFY_ROOT:-.}/last-stdout.txt"; }
last_stderr_file() { echo "${VERIFY_ROOT:-.}/last-stderr.txt"; }
last_stdout() { cat "$(last_stdout_file)" 2> /dev/null || true; }
last_stderr() { cat "$(last_stderr_file)" 2> /dev/null || true; }
# Both streams: an explicit update prints its reasons on either.
last_output() { last_stdout; last_stderr; }
last_line() { { tr -d '\r' < "$(last_stdout_file)" 2> /dev/null | grep -v '^[[:space:]]*$' | tail -n 1; } || true; }

# One GitHub annotation (readable through the check-runs API without the job log): the message and the last lines of the failing
# command's output, encoded as workflow commands require, 1500 characters at most.
annotate_error() {
  local text="$1" tail_out tail_err
  tail_out="$(tail -n 15 "$(last_stdout_file)" 2> /dev/null | tr -d '\r' || true)"
  tail_err="$(tail -n 15 "$(last_stderr_file)" 2> /dev/null | tr -d '\r' || true)"
  [ -z "$tail_out" ] || text="$text"$'\n'"--- last stdout:"$'\n'"$tail_out"
  [ -z "$tail_err" ] || text="$text"$'\n'"--- last stderr:"$'\n'"$tail_err"
  text="${text:0:1500}"
  text="${text//'%'/%25}"
  text="${text//$'\r'/%0D}"
  text="${text//$'\n'/%0A}"
  echo "::error title=verify::$text"
}

fail() {
  echo "FAIL: $*" >&2
  if [ -n "${GITHUB_ACTIONS:-}" ]; then annotate_error "FAIL: $*"; fi
  exit 1
}

assert_equals() {
  [ "$2" = "$3" ] || fail "$1: expected '$2', got '$3'"
  echo "ok: $1 is '$3'"
}

assert_contains() {
  case "$3" in
    *"$2"*) echo "ok: $1 contains '$2'" ;;
    *) fail "$1: expected it to contain '$2', got: $3" ;;
  esac
}

assert_file() {
  [ -f "$2" ] || fail "$1: the file $2 does not exist"
  echo "ok: $1 exists ($2)"
}

# --- hooks ----------------------------------------------------------------------------------------------------------

# VERIFY_HOOKS is an optional bash file defining any of: verify_hook_isolate, verify_hook_install, verify_hook_after_previous_install, verify_hook_after_update,
# verify_hook_after_rollback, verify_hook_after_second_update, verify_hook_cleanup. A hook that is not defined is skipped, and said.
if [ -n "${VERIFY_HOOKS:-}" ]; then
  [ -f "$VERIFY_HOOKS" ] || { echo "FAIL: VERIFY_HOOKS=$VERIFY_HOOKS does not exist" >&2; exit 1; }
  # Absolute: isolate_env changes the working directory.
  VERIFY_HOOKS="$(cd "$(dirname "$VERIFY_HOOKS")" && pwd)/$(basename "$VERIFY_HOOKS")"
  # shellcheck disable=SC1090
  source "$VERIFY_HOOKS"
fi

run_hook() {
  if declare -F "$1" > /dev/null; then
    echo "hook: $1"
    "$1"
  else
    echo "hook: $1 not defined, skipped"
  fi
}

# For an EXIT trap: whatever a hook started (a daemon, a server) must not outlive the script.
cleanup() {
  if declare -F verify_hook_cleanup > /dev/null; then verify_hook_cleanup || true; fi
}

# --- isolated environment -------------------------------------------------------------------------------------------

# A path the native node.exe understands too: C:/Users/... on Windows (git-bash), unchanged elsewhere.
native_path() { if command -v cygpath > /dev/null 2>&1; then cygpath -m "$1"; else echo "$1"; fi; }

# Everything happens in a temp folder: global npm prefix, home, XDG config home and the CLI's own config folder, so nothing of the runner or of the
# developer is read or written. Automatic updates are switched off (an explicit `cli update` still works: it forces), so a background update never races with a step.
isolate_env() {
  # npm authentication must survive the redirection of HOME: setup-node sets NPM_CONFIG_USERCONFIG; locally npm is asked where its user config is
  # before HOME moves. The file is never read or copied here.
  if [ -z "${NPM_CONFIG_USERCONFIG:-}" ]; then
    local userconfig
    # From a temp folder: inside a workspace package `npm config get` fails with ENOWORKSPACES.
    userconfig="$(cd "${TMPDIR:-/tmp}" && npm config get userconfig 2> /dev/null)" \
      || fail "cannot find the npm user config (npm config get userconfig failed): set NPM_CONFIG_USERCONFIG to the file holding the registry token"
    export NPM_CONFIG_USERCONFIG="$userconfig"
  fi
  local root="${VERIFY_ROOT:-$(mktemp -d)}"
  mkdir -p "$root"
  root="$(native_path "$root")"
  export VERIFY_ROOT="$root"
  export npm_config_prefix="$root/npm-prefix"
  export XDG_CONFIG_HOME="$root/xdg"
  export HOME="$root/home"
  export USERPROFILE="$root/home"
  if [ -n "${VERIFY_CONFIG_DIR_VAR:-}" ]; then
    # The CLI's own variable wins over XDG: set it, never inherit it.
    VERIFY_CONFIG_DIR="$root/config"
    export "$VERIFY_CONFIG_DIR_VAR=$VERIFY_CONFIG_DIR"
  else
    VERIFY_CONFIG_DIR="$XDG_CONFIG_HOME/$VERIFY_APP_NAME"
  fi
  export VERIFY_CONFIG_DIR
  mkdir -p "$npm_config_prefix" "$XDG_CONFIG_HOME" "$HOME" "$VERIFY_CONFIG_DIR"
  echo "autoUpdate: false" > "$VERIFY_CONFIG_DIR/config.yml"
  # The global bin folder: the prefix itself on Windows, <prefix>/bin elsewhere (git-bash PATH holds POSIX paths: a C:/ entry would be cut at its colon).
  local bin_dir
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*) bin_dir="$(cygpath -u "$npm_config_prefix")" ;;
    *) bin_dir="$npm_config_prefix/bin" ;;
  esac
  export PATH="$bin_dir:$PATH"
  # Outside the repository: no project .npmrc or workspace changes what npm does.
  cd "$root"
  # A CLI that talks to a local service (a daemon, a registry of modules) must point it at a folder / port of this temp environment here, else the
  # installed CLI and its updater reach the REAL service of the machine.
  run_hook verify_hook_isolate
  echo "isolated environment in $root (config folder: $VERIFY_CONFIG_DIR)"
}

# --- running the CLI ------------------------------------------------------------------------------------------------

# Runs the installed CLI with stdout and stderr kept apart in files (never mixed in a value to compare), shows both in the log, returns its status.
run_cli() {
  local status=0
  mkdir -p "${VERIFY_ROOT:-.}"
  # shellcheck disable=SC2086
  command "$VERIFY_BIN" "$@" $VERIFY_CLI_EXTRA_ARGS > "$(last_stdout_file)" 2> "$(last_stderr_file)" || status=$?
  {
    echo "--- $VERIFY_BIN $* (exit $status)"
    cat "$(last_stdout_file)"
    if [ -s "$(last_stderr_file)" ]; then echo "--- stderr:"; cat "$(last_stderr_file)"; fi
  } >&2
  return $status
}

# The installed version: the last non-empty stdout line of `<bin> $VERIFY_VERSION_ARGS`.
installed_version() {
  local status=0
  # shellcheck disable=SC2086
  run_cli $VERIFY_VERSION_ARGS || status=$?
  [ "$status" -eq 0 ] || fail "$VERIFY_BIN $VERIFY_VERSION_ARGS exited with status $status"
  last_line
}

run_self_check() {
  if [ -z "$VERIFY_SELF_CHECK" ]; then echo "self-check skipped (VERIFY_SELF_CHECK is empty)"; return 0; fi
  # shellcheck disable=SC2086
  run_cli $VERIFY_SELF_CHECK || fail "$VERIFY_BIN $VERIFY_SELF_CHECK exited with status $?"
  echo "ok: self-check passed"
}

# `<bin> cli update [extra args]` until the installed version is the wanted one: right after a publish the registry may still serve the previous dist-tag.
update_to() {
  local want="$1" attempt status got=""
  shift
  for attempt in 1 2 3 4 5 6; do
    status=0
    run_cli cli update "$@" || status=$?
    [ "$status" -eq 0 ] || fail "$VERIFY_BIN cli update $* exited with status $status"
    got="$(installed_version)"
    if [ "$got" = "$want" ]; then
      echo "ok: installed version is '$got' (update attempt $attempt)"
      return 0
    fi
    echo "installed '$got', wanted '$want' (the registry may still serve the previous dist-tag), retrying in 15 s ($attempt of 6)"
    sleep 15
  done
  fail "after 6 attempts the installed version is '$got', expected '$want'"
}

# `npm install -g` of a version that was just published may fail for a few seconds (the registry has not indexed it yet).
install_global() {
  local spec="$1" attempt status
  mkdir -p "${VERIFY_ROOT:-.}"
  group_start "npm install -g $spec"
  for attempt in 1 2 3 4 5 6; do
    status=0
    npm install -g "$spec" > "$(last_stdout_file)" 2> "$(last_stderr_file)" || status=$?
    cat "$(last_stdout_file)"
    cat "$(last_stderr_file)" >&2
    if [ "$status" -eq 0 ]; then group_end; return 0; fi
    echo "npm install -g $spec failed (attempt $attempt of 6), retrying in 10 s"
    sleep 10
  done
  group_end
  fail "npm install -g $spec did not succeed after 6 attempts"
}

# The folder npm installed the package in.
installed_package_dir() { echo "$(npm root -g)/$VERIFY_PACKAGE"; }

# A fresh install is ONE package: an old per-platform package (<package>-<os>-<cpu>) must not come with it. Set VERIFY_ALLOW_PLATFORM_PACKAGES=1 for a CLI that still ships them.
assert_no_platform_package_installed() {
  if [ "${VERIFY_ALLOW_PLATFORM_PACKAGES:-0}" = "1" ]; then echo "platform packages allowed (VERIFY_ALLOW_PLATFORM_PACKAGES=1)"; return 0; fi
  local listed
  listed="$(npm ls -g --all --parseable 2> /dev/null | grep "$VERIFY_PACKAGE-\(win32\|darwin\|linux\)-" || true)"
  [ -z "$listed" ] || fail "the install brought an old platform package: $listed (check the optionalDependencies of the published package)"
  # A plain-JavaScript package (a company MDM flags an unsigned executable): no native file (.exe, or PE / ELF / Mach-O magic bytes) outside node_modules.
  local pkg_dir f magic
  pkg_dir="$(installed_package_dir)"
  [ -d "$pkg_dir" ] || fail "the installed package folder $pkg_dir does not exist: npm install -g $VERIFY_PACKAGE did not put the package where 'npm root -g' says"
  while IFS= read -r -d '' f; do
    magic="$(head -c 4 "$f" | od -An -tx1 | tr -d ' \n')"
    case "$magic" in
      4d5a??00 | 7f454c46 | feedface | feedfacf | cefaedfe | cffaedfe | cafebabe | bebafeca) fail "native file in the installed package (magic $magic): $f" ;;
    esac
  done < <(find "$pkg_dir" -type f -not -path '*/node_modules/*' -print0)
  echo "ok: no platform package and no native file in the installed package"
}

# A TCP port where nothing listens (for hooks that start a daemon or a server).
free_port() { node "$VERIFY_LIB_DIR/free-port.mjs" || fail "cannot find a free port"; }
