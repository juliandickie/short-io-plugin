#!/usr/bin/env bash
# Installs mcp-remote into the persistent plugin data dir (never the plugin root, which is
# replaced on update). Runs as the SessionStart hook, and from run-mcp.mjs when the bridge
# starts before the hook has finished. Quiet and idempotent - prints one line only when it
# installs, and never fails the session start.
#
# Any number of runs may overlap. Each installs into a folder of its own and renames it into
# place in one step, so a reader sees a complete copy or none. The folder is named for the
# version, so an update never replaces files that a running bridge is using.
set -uo pipefail
ROOT="${CLAUDE_PLUGIN_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
# Same precedence as dataDir() in lib/config.mjs - the override wins, then the plugin data
# dir, then the default location.
DATA="${SHORT_IO_PLUGIN_DATA:-${CLAUDE_PLUGIN_DATA:-$HOME/.claude/plugins/data/short-io}}"
WANT="$(ROOT="$ROOT" node -p "require(process.env.ROOT + '/package.json').shortIoPlugin.mcpRemoteVersion" 2>/dev/null || echo "")"
if [ -z "$WANT" ]; then echo "short-io: could not read the pinned mcp-remote version from package.json" >&2; exit 0; fi
DIR="$DATA/mcp-remote-$WANT"
PROXY="$DIR/node_modules/mcp-remote/dist/proxy.js"
if [ -f "$PROXY" ]; then exit 0; fi
if ! { mkdir -p "$DATA" && TMP="$(mktemp -d "$DATA/.install-XXXXXX")"; } 2>/dev/null; then
  echo "short-io: cannot write to $DATA, so the Short.io MCP bridge is unavailable, the short-io CLI still works" >&2
  exit 0
fi
trap 'rm -rf "$TMP" "$TMP.damaged"' EXIT
# Left behind by installs that were killed.
find "$DATA" -maxdepth 1 -name '.install-*' -mmin +60 -exec rm -rf {} + 2>/dev/null
printf '{ "name": "short-io-plugin-data", "private": true }\n' > "$TMP/package.json"
if npm install --prefix "$TMP" --no-audit --no-fund --no-package-lock --ignore-scripts --loglevel=error "mcp-remote@$WANT" >/dev/null 2>"$TMP/install.log"; then
  # A copy only ever arrives whole, so a folder without proxy.js was damaged later. Move it aside.
  if [ -d "$DIR" ] && [ ! -f "$PROXY" ]; then mv "$DIR" "$TMP.damaged" 2>/dev/null; fi
  # rename() refuses a folder that is already there, so when another run was first its copy stays.
  node -e 'require("fs").renameSync(process.argv[1], process.argv[2])' "$TMP" "$DIR" 2>/dev/null \
    && echo "short-io: installed mcp-remote $WANT into the plugin data dir"
fi
if [ ! -f "$PROXY" ]; then
  cp "$TMP/install.log" "$DATA/install.log" 2>/dev/null
  echo "short-io: mcp-remote install failed (see $DATA/install.log); the Short.io MCP bridge is unavailable this session, the short-io CLI still works" >&2
fi
exit 0
