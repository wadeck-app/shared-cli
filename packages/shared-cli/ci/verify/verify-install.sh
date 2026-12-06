#!/usr/bin/env bash
# Verifies, in an isolated temp environment, that a published version of a CLI package installs and works.
# Usage: VERIFY_PACKAGE=@scope/x-cli VERIFY_BIN=x bash verify-install.sh <version>   (inputs and hooks: README.md)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib.sh"

VERSION="${1:-}"
[ -n "$VERSION" ] || fail "usage: verify-install.sh <version>"

isolate_env
trap cleanup EXIT

step "(a) npm install -g $VERIFY_PACKAGE@$VERSION"
install_global "$VERIFY_PACKAGE@$VERSION"
assert_no_platform_package_installed

step "(b) $VERIFY_BIN $VERIFY_VERSION_ARGS prints exactly the version"
assert_equals "$VERIFY_BIN $VERIFY_VERSION_ARGS" "$VERSION" "$(installed_version)"

step "(c) self-check"
run_self_check

step "(d) CLI-specific checks"
run_hook verify_hook_install

echo
echo "verify-install: all steps passed for $VERSION on $(uname -s)"
