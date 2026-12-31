// The first session after an install, played for real - the SessionStart hook and the bridge
// launcher start together against an empty data dir. Only npm is fake, a slow stub on PATH.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WANT = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8')).shortIoPlugin.mcpRemoteVersion;

// Unpacks in the wrong order for a careless reader - proxy.js lands well before the chunk it
// imports, as a real install can. Anything that looks before the end sees a broken copy. Prints to stdout, which would corrupt the MCP channel.
const NPM = `#!/bin/sh
echo "npm says hello"
echo run >> "$NPM_LOG"
[ -n "$SHORT_IO_API_KEY" ] && echo "KEY REACHED NPM" >> "$NPM_LOG"
if [ -n "$NPM_FAIL" ]; then echo "npm broke" >&2; exit 1; fi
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
    data, run,
    hook: (over) => run(path.join(ROOT, 'scripts', 'install-deps.sh'), [], over),
    bridge: (over) => run(process.execPath, [path.join(ROOT, 'scripts', 'run-mcp.mjs')], { SHORT_IO_API_KEY: 'sk_TEST', ...over }),
    npmLog: () => readFile(log, 'utf8').catch(() => ''),
  };
}

const leftovers = async (dir) => (await readdir(dir)).filter((n) => n.startsWith('.install-') || n.endsWith('.headers'));

test('the first session connects - the hook and several bridges start together', async (t) => {
  const w = await world(t);
  const [hook, ...bridges] = await Promise.all([w.hook(), ...Array.from({ length: 6 }, () => w.bridge())]);
  assert.equal(hook.code, 0);
  for (const b of bridges) {
    assert.equal(b.code, 0, b.err);
    assert.equal(b.out, 'bridge up\n', 'stdout is the MCP channel and carries nothing else');
  }
  assert.doesNotMatch(await w.npmLog(), /KEY/, 'the key must not reach npm');
  assert.deepEqual(await leftovers(w.data), []);
  assert.equal((await w.hook()).out, '', 'a later session installs nothing');
});

test('a failed install exits 2 with the reason and a repair command that works', async (t) => {
  const w = await world(t);
  const b = await w.bridge({ NPM_FAIL: '1' });
  assert.equal(b.code, 2);
  assert.match(b.err, /mcp-remote is not installed/);
  assert.match(await readFile(path.join(w.data, 'install.log'), 'utf8'), /npm broke/);
  assert.deepEqual(await leftovers(w.data), []);
  const repair = b.err.match(/or run: (.*)\n/)[1];
  await w.run('bash', ['-c', repair], { CLAUDE_PLUGIN_ROOT: '', SHORT_IO_PLUGIN_DATA: '' });
  assert.equal((await w.bridge()).code, 0);
});

test('a data folder that cannot be written is named at once', async (t) => {
  const w = await world(t);
  await writeFile(w.data, 'a file where the folder should be');
  const b = await w.bridge();
  assert.equal(b.code, 2);
  assert.match(b.err, /cannot write to/);
  assert.equal(await w.npmLog(), '');
});

test('a damaged copy is replaced', async (t) => {
  const w = await world(t);
  const dist = path.join(w.data, `mcp-remote-${WANT}`, 'node_modules', 'mcp-remote', 'dist');
  await mkdir(dist, { recursive: true });
  await writeFile(path.join(dist, 'chunk.js'), 'proxy.js is gone');
  const b = await w.bridge();
  assert.equal(b.code, 0, b.err);
  assert.deepEqual(await leftovers(w.data), []);
});

test('the next install clears what a killed one left behind', async (t) => {
  const w = await world(t);
  const old = path.join(w.data, '.install-killed');
  await mkdir(path.join(old, 'node_modules'), { recursive: true });
  const when = new Date(Date.now() - 2 * 60 * 60 * 1000);
  await utimes(old, when, when);
  assert.equal((await w.bridge()).code, 0);
  assert.deepEqual(await leftovers(w.data), []);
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
