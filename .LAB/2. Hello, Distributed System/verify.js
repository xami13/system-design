'use strict';
// Only terminate child processes created by this runner.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const children = new Set();
const evidence = [];
function launch(file, env = {}, args = []) {
  const child = spawn(process.execPath, [path.join(__dirname, file), ...args], {
    cwd: __dirname, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe']
  });
  children.add(child);
  const state = { child, output: '', exited: false };
  child.stdout.on('data', data => { state.output += data; });
  child.stderr.on('data', data => { state.output += data; });
  state.done = new Promise(resolve => child.on('exit', (code, signal) => {
    state.exited = true; children.delete(child); resolve({ code, signal });
  }));
  return state;
}
async function until(state, text) {
  const deadline = Date.now() + 10000;
  while (!state.output.includes(text)) {
    if (state.exited || Date.now() > deadline) throw Error(`Missing ${text}: ${state.output}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}
async function scenario(name, delay, kill) {
  const server = launch('server.js', { PORT: '0', ACK_DELAY_MS: String(delay) });
  try {
    await until(server, 'listening on');
    const port = server.output.match(/127\.0\.0\.1:(\d+)/)[1];
    const client = launch('client.js', { PORT: port });
    assert.notEqual(server.child.pid, client.child.pid);
    await until(client, 'heard ack for "hello-1"');
    if (kill) {
      assert.equal(client.exited, false);
      evidence.push(`Killed owned server PID ${server.child.pid}; client PID ${client.child.pid} was still running.`);
      server.child.kill('SIGKILL');
      await server.done;
    }
    const result = await client.done;
    const samples = [...client.output.matchAll(/RTT=([\d.]+)ms/g)].map(match => Number(match[1]));
    assert.equal(samples.length, kill ? 1 : 3);
    if (delay) assert.ok(samples.every(sample => sample >= delay - 10));
    assert.ok(client.output.includes('line closed'));
    if (!kill) { assert.equal(result.code, 0); assert.equal(server.exited, false); }
    evidence.push(`\n${name}: PASS; client exit=${result.code}, signal=${result.signal}\n${server.output}${client.output}`);
  } finally {
    if (!server.exited) { server.child.kill('SIGKILL'); await server.done; }
  }
}
(async () => {
  try {
    if (process.argv.includes('--chaos')) await scenario('Partial failure', 200, true);
    else {
      await scenario('Baseline', 0, false);
      await scenario('Added processing delay', 200, false);
      await scenario('Partial failure', 200, true);
      const probe = launch('server.js', { PORT: '0' });
      await until(probe, 'listening on');
      const port = probe.output.match(/127\.0\.0\.1:(\d+)/)[1];
      probe.child.kill('SIGKILL'); await probe.done;
      const refused = launch('client.js', { PORT: port });
      const result = await refused.done;
      assert.equal(result.code, 1); assert.match(refused.output, /ECONNREFUSED/);
      evidence.push(`\nUnavailable server: PASS\n${refused.output}`);
    }
  } catch (error) { evidence.push(`FAIL: ${error.stack}`); process.exitCode = 1; }
  finally {
    for (const child of children) child.kill('SIGKILL');
    const report = `Executed ${new Date().toISOString()} with ${process.version} on ${process.platform}\n` + evidence.join('\n');
    fs.writeFileSync(path.join(__dirname, 'verification.txt'), report);
    console.log(report);
  }
})();
