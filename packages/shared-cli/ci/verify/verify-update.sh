#!/usr/bin/env bash
# Verifies, in an isolated temp environment, the real update path: the PREVIOUS published version updates itself to <version>, rolls back,
# and updates again (a rollback blocks the version it left: the second update is a deliberate, explicit re-install).
# Usage: VERIFY_PACKAGE=@scope/x-cli VERIFY_BIN=x bash verify-update.sh <version>   (inputs and hooks: README.md)
# Skipped, with a log line, when no version precedes <version>.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib.sh"

VERSION="${1:-}"
[ -n "$VERSION" ] || fail "usage: verify-update.sh <version>"

isolate_env
trap cleanup EXIT
STATE_FILE="$VERIFY_CONFIG_DIR/update-state.json"
# Available to every hook.
export VERSION
BLOCKED_FILE="$VERIFY_CONFIG_DIR/blocked-versions.json"

step "(1) find the version published before $VERSION"
VERSIONS=""
status=1
for attempt in 1 2 3 4; do
  status=0
  VERSIONS="$(npm view "$VERIFY_PACKAGE" versions --json 2> "$(last_stderr_file)")" || status=$?
  [ "$status" -ne 0 ] || break
  echo "npm view $VERIFY_PACKAGE versions failed (attempt $attempt of 4), retrying in 10 s"
  cat "$(last_stderr_file)" >&2
  sleep 10
done
[ "$status" -eq 0 ] || fail "npm view $VERIFY_PACKAGE versions --json did not succeed after 4 attempts"
PREVIOUS="$(printf '%s' "$VERSIONS" | node "$VERIFY_LIB_DIR/previous-version.mjs" "$VERSION" | tr -d '\r')"
if [ -z "$PREVIOUS" ]; then
  echo "SKIPPED: there is no version published before $VERSION, nothing to update from (first publication)"
  exit 0
fi
echo "previous version: $PREVIOUS"
export PREVIOUS

step "(2) install $PREVIOUS"
install_global "$VERIFY_PACKAGE@$PREVIOUS"
assert_equals "installed version" "$PREVIOUS" "$(installed_version)"
run_hook verify_hook_after_previous_install

step "(3) $VERIFY_BIN cli update installs $VERSION"
update_to "$VERSION"
run_self_check
# The version check above is a command that ran AFTER the update: it must not have consumed the record `cli rollback` reads.
assert_file "the update record after a following command" "$STATE_FILE"
assert_contains "the update record" "\"previousVersion\": \"$PREVIOUS\"" "$(cat "$STATE_FILE")"
run_hook verify_hook_after_update

step "(4) $VERIFY_BIN cli rollback puts $PREVIOUS back and blocks $VERSION"
run_cli cli rollback || fail "$VERIFY_BIN cli rollback exited with status $?"
assert_equals "installed version after the rollback" "$PREVIOUS" "$(installed_version)"
assert_file "the blocklist written by the rollback" "$BLOCKED_FILE"
assert_contains "the blocklist" "$VERSION" "$(cat "$BLOCKED_FILE")"
run_hook verify_hook_after_rollback

step "(4b) a plain $VERIFY_BIN cli update after the rollback refuses the blocked $VERSION"
# Only a build whose updater has the blocklist can refuse: the installed (previous) package is searched for the message. Without it the step is skipped, loudly.
if grep -rqF "blocked by a rollback" "$(installed_package_dir)" --include='*.cjs' --include='*.js' 2> /dev/null; then
  status=0
  run_cli cli update || status=$?
  # The exit status is reported, not asserted: shared-updater sets 1 for an explicit update that was refused, and `cli update` may report it differently per build.
  echo "info: the refused update exited with status $status"
  assert_contains "the output of the refused update" "blocked by a rollback" "$(last_output)"
  assert_equals "installed version after the refused update" "$PREVIOUS" "$(installed_version)"
else
  echo "SKIPPED (4b): the installed $PREVIOUS has no 'blocked by a rollback' message: its updater predates the blocklist, so it cannot refuse"
fi

step "(5) $VERIFY_BIN cli update installs $VERSION again, on purpose"
if declare -F verify_hook_reinstall > /dev/null; then
  # The CLI does its own re-install (it knows how to lift the block for its previous build); the script then checks the result.
  echo "hook: verify_hook_reinstall"
  verify_hook_reinstall
  assert_equals "installed version after the re-install" "$VERSION" "$(installed_version)"
elif [ "$VERIFY_UNBLOCK" = "remove" ]; then
  # For a previous build that predates `cli update --allow-blocked`: remove the entry by hand, loudly.
  echo "info: VERIFY_UNBLOCK=remove, deleting $BLOCKED_FILE"
  rm -f "$BLOCKED_FILE"
  update_to "$VERSION"
elif [ "$VERIFY_UNBLOCK" = "flag" ]; then
  # The CLI declared --allow-blocked on its `cli update` and passes the raw arguments to cliUpdateCommand.
  update_to "$VERSION" --allow-blocked
else
  # Works for any CLI: cliUpdateCommand passes its environment to the updater. Needs shared-updater >= 2026.12.6-025 in the PREVIOUS build.
  UPDATER_ALLOW_BLOCKED=1 update_to "$VERSION"
fi
run_self_check
run_hook verify_hook_after_second_update

echo
echo "verify-update: all steps passed ($PREVIOUS -> $VERSION -> $PREVIOUS -> $VERSION) on $(uname -s)"
