// The first session after an install, played for real - the SessionStart hook and the bridge
// launcher start together against an empty data dir. Only npm is fake, a slow stub on PATH.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, utimes, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WANT = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8')).shortIoPlugin.mcpRemoteVersion;

// Unpacks in the wrong order for a careless reader - proxy.js lands well before the chunk it
// imports, as a real install can. Prints to stdout, which would corrupt the MCP channel.
const NPM = `#!/bin/sh
echo "npm says hello"
echo run >> "$NPM_LOG"
[ -n "$SHORT_IO_API_KEY" ] && echo "KEY REACHED NPM" >> "$NPM_LOG"
[ -n "$NPM_FAIL" ] && exit 1
d="$3/node_modules/mcp-remote"; mkdir -p "$d/dist"
printf '{ "name": "mcp-remote", "version": "${WANT}", "type": "module" }' > "$d/package.json"
echo 'import { readFileSync } from "node:fs"; import { said } from "./chunk.js"; readFileSync(process.argv.at(-1)); console.log(said);' > "$d/dist/proxy.js"
sleep 0.6
echo 'export const said = "bridge up";' > "$d/dist/chunk.js"
`;

async function world(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'short-io-install-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'bin'));
  await writeFile(path.join(dir, 'bin', 'npm'), NPM, { mode: 0o755 });
  const data = path.join(dir, 'data');
  const log = path.join(dir, 'npm.log');
  const env = {
    PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, HOME: dir, XDG_CONFIG_HOME: dir, NPM_LOG: log,
    CLAUDE_PLUGIN_ROOT: ROOT, SHORT_IO_PLUGIN_DATA: data,
  };
  const run = (cmd, args, over = {}) => new Promise((done) => {
    const p = spawn(cmd, args, { env: { ...env, ...over } });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => done({ code, out, err }));
  });
  return {
    data, lock: path.join(data, '.install.lock'),
    hook: (over) => run(path.join(ROOT, 'scripts', 'install-deps.sh'), [], over),
    bridge: (over) => run(process.execPath, [path.join(ROOT, 'scripts', 'run-mcp.mjs')], { SHORT_IO_API_KEY: 'sk_TEST', ...over }),
    npmLog: () => readFile(log, 'utf8').catch(() => ''),
  };
}

test('the first session connects - the bridge waits for the hook, and npm runs once', async (t) => {
  const w = await world(t);
  const [hook, first, second] = await Promise.all([w.hook(), w.bridge(), w.bridge()]);
  assert.equal(hook.code, 0);
  for (const b of [first, second]) {
    assert.equal(b.code, 0, b.err);
    assert.equal(b.out, 'bridge up\n', 'stdout is the MCP channel and carries nothing else');
  }
  assert.equal(await w.npmLog(), 'run\n');
  assert.deepEqual((await readdir(w.data)).filter((n) => /lock|headers/.test(n)), []);
});

test('the bridge installs mcp-remote itself when the hook never ran', async (t) => {
  const w = await world(t);
  const b = await w.bridge();
  assert.equal(b.code, 0, b.err);
  assert.equal(b.out, 'bridge up\n');
  assert.equal(await w.npmLog(), 'run\n', 'the key must not reach npm');
});

test('a failed install still exits 2 with the hint, and leaves no lock', async (t) => {
  const w = await world(t);
  const b = await w.bridge({ NPM_FAIL: '1' });
  assert.equal(b.code, 2);
  assert.match(b.err, /mcp-remote is not installed/);
  await assert.rejects(stat(w.lock));
});

test('a lock left by a killed install is taken over, and the half-unpacked copy replaced', async (t) => {
  const w = await world(t);
  await w.hook();
  await rm(path.join(w.data, 'node_modules', 'mcp-remote', 'dist', 'chunk.js'));
  await mkdir(w.lock);
  const old = new Date(Date.now() - 5 * 60 * 1000);
  await utimes(w.lock, old, old);
  const b = await w.bridge();
  assert.equal(b.code, 0, b.err);
  assert.equal(await w.npmLog(), 'run\nrun\n');
});

test('each start removes header files left by killed sessions, and keeps a fresh one', async (t) => {
  const w = await world(t);
  await mkdir(w.data, { recursive: true });
  const old = new Date(Date.now() - 2 * 60 * 1000);
  for (const name of ['mcp-remote-1.headers', 'mcp-remote-2.headers', 'mcp-remote-x.headers', 'notes.headers']) {
    await writeFile(path.join(w.data, name), 'Authorization: sk_OLD\n');
    await utimes(path.join(w.data, name), old, old);
  }
  await writeFile(path.join(w.data, 'mcp-remote-3.headers'), 'Authorization: sk_STARTING\n');
  const b = await w.bridge();
  assert.equal(b.code, 0, b.err);
  assert.deepEqual((await readdir(w.data)).filter((n) => n.endsWith('.headers')).sort(),
    ['mcp-remote-3.headers', 'mcp-remote-x.headers', 'notes.headers']);
});
