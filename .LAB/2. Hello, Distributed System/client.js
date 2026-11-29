'use strict';
const net = require('node:net');
const { performance } = require('node:perf_hooks');
const messages = process.argv[2] ? [process.argv[2]] : ['hello-1', 'hello-2', 'hello-3'];
if (messages.some(text => /[\r\n]/.test(text) || Buffer.byteLength(text) > 4096)) {
  console.error('Message must be one line of at most 4096 bytes.');
  process.exit(1);
}
const log = text => console.log(`[client pid=${process.pid}] ${text}`);
const sent = new Map();
const rtts = [];
const timers = new Set();
let index = 0;
let buffer = '';
const socket = net.createConnection({ host: '127.0.0.1', port: Number(process.env.PORT || 4000) });
socket.setEncoding('utf8');
const hardTimer = setTimeout(() => { log('hard timeout 8000ms'); process.exitCode = 1; socket.destroy(); }, 8000);
function schedule(ms) {
  const timer = setTimeout(() => { timers.delete(timer); sendNext(); }, ms);
  timers.add(timer);
}
function sendNext() {
  if (index >= messages.length || socket.destroyed || socket.writableEnded) return;
  const text = messages[index++];
  sent.set(text, performance.now());
  log(`-> saying "${text}"`);
  socket.write(text + '\n');
  if (index < messages.length) schedule(1000);
}
socket.on('connect', () => log(`connected to 127.0.0.1:${socket.remotePort}`));
socket.setTimeout(5000, () => { log('idle 5000ms, ending'); socket.end(); });
socket.on('data', chunk => {
  buffer += chunk;
  if (buffer.length > 65536) { process.exitCode = 1; socket.destroy(); return; }
  let end;
  while ((end = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
    let message;
    try { message = JSON.parse(line); } catch { log('ignored invalid JSON'); continue; }
    if (message.type === 'greeting') { log(`heard greet from server pid=${message.pid}`); schedule(250); }
    if (message.type === 'ack' && sent.has(message.echo)) {
      const rtt = Number((performance.now() - sent.get(message.echo)).toFixed(2));
      sent.delete(message.echo); rtts.push(rtt);
      log(`heard ack for "${message.echo}", RTT=${rtt}ms`);
    }
  }
});
socket.on('end', () => log('peer ended the TCP stream'));
socket.on('error', error => { log(`socket error: ${error.code || error.message}`); process.exitCode = 1; });
socket.on('close', () => {
  clearTimeout(hardTimer);
  for (const timer of timers) clearTimeout(timer);
  log(`line closed. RTT samples: [${rtts.join(', ')}] ms; unacknowledged=${sent.size}`);
});
