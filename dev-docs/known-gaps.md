# Known gaps, dated and additive

## 2026-09-16 - first session after install shows the bridge as closed

The plugin's MCP server is spawned at session start, at the same moment the SessionStart
hook installs mcp-remote into the plugin data dir. On the very first session after an
install the launcher can run before `dist/proxy.js` exists, exits 2 with the install hint,
and the session reports `plugin:short-io:short-io ... Connection closed`. Observed on the
maintainer's machine: install.log written 14:42:03, mcp-remote package.json 14:42:05, bridge
already attempted. The next session connects normally. Workaround - open a new session, or
run `scripts/install-deps.sh` with `CLAUDE_PLUGIN_ROOT` set before the first session.
Possible fix for 0.1.1 - have `run-mcp.mjs` run the installer itself when `proxy.js` is
missing, then continue, instead of exiting.

## 2026-11-05 - hosted MCP session lost, the app keeps reporting the bridge as connected

Seen in one client session. Every hosted MCP call returned `Bad
Request: No valid session ID provided` from mcp-remote, while the REST CLI worked with the
same machine and network. The app did not re-dial the server, because it still reported it as
connected. A fresh session's bridge answered `get-domains` normally the same day. Workaround -
open a new session, or use the CLI for the operation. Possible fix - have the launcher restart
mcp-remote when it reports a lost session, if mcp-remote exposes that; check upstream first.

## 2026-11-05 - the settings field and the config file can point at different accounts

The plugin settings field reaches only the MCP bridge (Claude Code passes it as
`SHORT_IO_API_KEY` to the bridge, never to the Bash tool), and the environment wins over the
config file. With one account's key in the settings field and another's in `config.toml`, the
MCP tools and the CLI in the same session write to different Short.io accounts with no
warning. Proved on the maintainer's machine - `get-domains` answered one account's domains and
`short-io whoami` the other's. The fix is the multi-account design (named accounts in
`config.toml`, the bridge picking its account by session folder, and an error when the settings
field is also set), planned for 0.2.0.

## 2026-11-05 - fixed in 0.2.0 - the settings field and the config file

Named accounts close the split in the entry above. Each account has its own key in
`config.toml`, and any Short.io setting in the environment beside them is an error.

A single-key setup can still split the same way, because its chain did not change. With one key
in the settings field and a different top-level `api_key` in the file, the MCP tools and the CLI
still use different accounts. The fix for that user is named accounts, or one key in one place.

## 2026-11-05 - fixed in 0.2.0 - create failed on any new destination

`create` and `bulk create` stopped with `links/multiple-by-url: No links found` whenever the
destination had no link on that domain yet. The by-URL lookup answers 404 in that case, and the
client treated it as an error. The 0.1.0 audit recorded only the case with a match, and its write
smoke used a destination that already had links, so neither saw it. The 0.2.0 dry run found it
on both accounts. Only the exact message counts as "no links", so a reworded message fails loud
and cannot create a duplicate link.

## 2026-11-08 - fixed in 0.2.1 docs - a blank settings field is not cleared

After 0.2.0 installed, the maintainer cleared the plugin settings fields in `/plugin manage`, and
every new session's bridge kept refusing for three days. `claude plugin configure` still listed
the API key field as "sensitive, set". Piping a blank value to `claude plugin configure
--values-stdin` answered "No configuration changes", and a null value is refused ("The input on stdin isn't a
JSON object of strings"). A
reinstall with `--keep-data` cleared it. The docs and the error message now give that step.
Possible plugin-side fix, not taken - ignore a settings key that equals one of the named accounts'
keys, which would reverse the rule that any setting beside named accounts is an error.

## 2027-01-01 - fixed, unreleased - first session after install shows the bridge as closed

Closes the 2026-09-16 entry. When `mcp-remote` is missing, `run-mcp.mjs` runs `install-deps.sh`
itself and then continues. The hook and any number of bridges can run that script at once. Each
installs into a temporary folder and renames it to `mcp-remote-<version>`, which either works
completely or finds a complete copy already there. `test/install.test.js` plays the first session
with the real hook and launcher and a slow stand-in for npm.

A lock was tried first and dropped. Review found it could loop for ever on a lock it could not
remove, let several installs run after a killed one, and start a half-unpacked copy.

The folder that 0.2.2 and earlier used, `node_modules` in the plugin data folder, is left in place,
because an older session may still be running from it.

## 2027-01-01 - fixed, unreleased - killed sessions left the key on disk

The data folder on the maintainer's machine held 326 `mcp-remote-<pid>.headers` files going back to
2026-10-08, each with a live key in plain text (mode 0600). The launcher removed its file only when
`mcp-remote` exited first. `mcp-remote` 0.14.2 reads the file once, at startup (`readHeaderFile`,
called only while it parses its arguments), so the file is now removed after a minute, and each
start removes any older than that. Check this again when the pin moves.

## 2027-01-01 - open - many sessions in one minute hit the hosted rate limit

`Connection closed` has a second cause, and it is behind almost every failure in the saved logs. From
2026-11-30 to 2027-01-01 the maintainer's machine logged 718 bridge starts, not counting 76 from
another tool's scheduled jobs that replace the server command. Of the 718, 16 failed. One timed out,
and 15 were Short.io's `429 Rate limit exceeded, retry in N seconds`. Those 15 fell in four separate
minutes. In the busiest, 7 bridges connected and 8 were refused. None of the 16 was the install race.

Claude Code allows 30 seconds for a connection and restarts the bridge once, at once, so the restart
meets the same limit. Workaround - wait a minute and reconnect from `/mcp`. Possible fix, not built -
the launcher holds back the first message, waits the time Short.io asks for when that fits inside the
30 seconds, and tries again. That means passing all bridge traffic through the launcher instead of
handing it straight to `mcp-remote`, and it would not help when the wait is longer than the time
left. Looked at and ruled out - Claude Code's own HTTP client with a `headersHelper`. A plugin's
helper runs in the plugin's folder, so it could not pick the account from the session's folder.
