// SPDX-License-Identifier: GPL-3.0-or-later
// scripts/print-server.py with a printer on the network: a job posted to it
// arrives unchanged on the printer's raw TCP port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../scripts/print-server.py', import.meta.url));
const skip = spawnSync('python3', ['--version']).status !== 0 && 'needs python3';

const listen = (server) => new Promise((resolve) => { server.listen(0, '127.0.0.1', () => resolve(server.address().port)); });
async function freePort() {
  const s = net.createServer();
  const port = await listen(s);
  await new Promise((resolve) => { s.close(resolve); });
  return port;
}

// Runs the print server with these options until the test ends; returns its
// address once it answers.
async function serve(t, ...options) {
  const port = await freePort();
  const child = spawn('python3', [SCRIPT, '--bind', '127.0.0.1', '--port', String(port), ...options], { stdio: 'ignore' });
  t.after(() => child.kill());
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${base}/printer.json`)).ok) return base; } catch { /* not up yet */ }
    await new Promise((resolve) => { setTimeout(resolve, 50); });
  }
  throw new Error('the print server did not start');
}
const post = (base, body) => fetch(`${base}/print`, { method: 'POST', body });

test('--network: each job reaches the printer whole, on its own connection', { skip }, async (t) => {
  const jobs = [];
  let arrived;
  const printer = net.createServer((socket) => {
    const chunks = [];
    socket.on('data', (c) => chunks.push(c));
    socket.on('end', () => { jobs.push(Buffer.concat(chunks)); arrived?.(); });
  });
  const printerPort = await listen(printer);
  t.after(() => printer.close());
  const base = await serve(t, '--model', 'xprinter-xp-420b', '--name', 'Shipping', '--network', `127.0.0.1:${printerPort}`);

  const info = await (await fetch(`${base}/printer.json`)).json();
  assert.deepEqual(info, { api: 'web-label-print/1', name: 'Shipping', model: 'xprinter-xp-420b', accepts: 'raw' });

  // Every byte value, and more than one network packet.
  const big = Uint8Array.from({ length: 300000 }, (_, i) => i & 0xff);
  for (const job of [big, Uint8Array.from([0, 13, 10, 255])]) {
    const done = new Promise((resolve) => { arrived = resolve; });
    const res = await post(base, job);
    assert.equal(res.status, 200, await res.text());
    await done;
    assert.ok(jobs.at(-1).equals(Buffer.from(job)));
  }
  assert.equal(jobs.length, 2);
});

test('--network: a printer that answers while it reads slowly gets the whole job', { skip }, async (t) => {
  let got = 0;
  const printer = net.createServer((socket) => {
    socket.write('status');
    socket.on('data', (c) => { got += c.length; socket.pause(); setTimeout(() => socket.resume(), 5); });
    socket.on('error', () => {});
  });
  const printerPort = await listen(printer);
  t.after(() => printer.close());
  const base = await serve(t, '--model', 'xprinter-xp-420b', '--network', `127.0.0.1:${printerPort}`);
  const res = await post(base, new Uint8Array(1000000));
  assert.equal(res.status, 200, await res.text());
  assert.equal(got, 1000000, 'all of it, by the time the server says so');
});

// As an Xprinter XP-420B does it.
test('--network: a printer that ends with a reset once it has the job did print it', { skip }, async (t) => {
  let got = 0;
  let lastData = 0;
  let quiet = 0;
  const printer = net.createServer({ allowHalfOpen: true }, (socket) => {
    socket.on('error', () => {});
    socket.on('data', (c) => { got += c.length; lastData = Date.now(); });
    socket.on('end', () => { quiet = Date.now() - lastData; socket.resetAndDestroy(); });
  });
  const printerPort = await listen(printer);
  t.after(() => printer.close());
  const base = await serve(t, '--model', 'xprinter-xp-420b', '--network', `127.0.0.1:${printerPort}`);
  const res = await post(base, new Uint8Array(12000));
  assert.equal(res.status, 200, await res.text());
  assert.equal(got, 12000);
  assert.ok(quiet >= 300, `closed ${quiet} ms after the last data: it needs time to read it`);
});

test('--network: a printer that breaks off is not "Printed"', { skip }, async (t) => {
  const printer = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', () => socket.resetAndDestroy());
  });
  const printerPort = await listen(printer);
  t.after(() => printer.close());
  const base = await serve(t, '--model', 'xprinter-xp-420b', '--network', `127.0.0.1:${printerPort}`);
  // A large job, and one small enough to be sent before the break shows.
  for (const size of [300000, 9000]) {
    const res = await post(base, new Uint8Array(size));
    assert.equal(res.status, 500, `${size} bytes`);
    assert.match(await res.text(), /^The printer at 127\.0\.0\.1 broke off before it had the whole label/);
  }
});

test('--network: jobs sent at once take turns', { skip }, async (t) => {
  let open = 0;
  let most = 0;
  let jobs = 0;
  const printer = net.createServer({ allowHalfOpen: true }, (socket) => {
    most = Math.max(most, ++open);
    socket.resume();
    socket.on('end', () => setTimeout(() => { open--; jobs++; socket.end(); }, 50));
  });
  const printerPort = await listen(printer);
  t.after(() => printer.close());
  const base = await serve(t, '--model', 'xprinter-xp-420b', '--network', `127.0.0.1:${printerPort}`);
  const all = await Promise.all([1, 2, 3].map((n) => post(base, new Uint8Array(1000 * n))));
  assert.deepEqual(all.map((r) => r.status), [200, 200, 200]);
  assert.deepEqual([jobs, most], [3, 1]);
});

test('--network: a printer that is off is reported in plain words', { skip }, async (t) => {
  const base = await serve(t, '--model', 'xprinter-xp-420b', '--network', `127.0.0.1:${await freePort()}`);
  const res = await post(base, Uint8Array.from([1]));
  assert.equal(res.status, 500);
  assert.match(await res.text(), /^Could not reach the printer at 127\.0\.0\.1, port \d+ \(Connection refused\)\. Is it on/);
});

test('--network: takes HOST or HOST:PORT, not a URL', { skip }, () => {
  for (const bad of ['http://printer', 'printer:port', 'printer..lan', '']) {
    const r = spawnSync('python3', [SCRIPT, '--model', 'x', '--network', bad], { encoding: 'utf8', timeout: 5000 });
    assert.equal(r.status, 2, `"${bad}"`);
    assert.match(r.stderr, /argument --network: invalid/);
  }
});
