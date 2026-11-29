'use strict';
const net = require('node:net');
const port = Number(process.env.PORT || 4000);
const delay = Number(process.env.ACK_DELAY_MS || 0);
let counter = 0;
const sockets = new Set();
const log = text => console.log(`[server pid=${process.pid}] ${text}`);
const server = net.createServer(socket => {
  sockets.add(socket);
  const pending = new Set();
  socket.setEncoding('utf8');
  socket.on('error', error => log(`socket error: ${error.code || error.message}`));
  socket.on('end', () => log('client hung up'));
  socket.on('close', () => {
    sockets.delete(socket);
    for (const timer of pending) clearTimeout(timer);
  });
  socket.setTimeout(5000, () => { log('idle for 5000ms, dropping the line'); socket.end(); });
  log('client connected');
  socket.write(JSON.stringify({ type: 'greeting', pid: process.pid, counter: ++counter }) + '\n');
  let buffer = '';
  socket.on('data', chunk => {
    buffer += chunk;
    if (buffer.length > 65536) { log('frame too large'); socket.destroy(); return; }
    let index;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      log(`received "${line}"`);
      const timer = setTimeout(() => {
        pending.delete(timer);
        if (!socket.destroyed && !socket.writableEnded)
          socket.write(JSON.stringify({ type: 'ack', pid: process.pid, counter: ++counter, echo: line }) + '\n');
      }, delay);
      pending.add(timer);
    }
  });
});
server.on('error', error => { log(`server error: ${error.code || error.message}`); process.exitCode = 1; });
server.listen(port, '127.0.0.1', () => log(`listening on 127.0.0.1:${server.address().port}, ack delay=${delay}ms`));
process.on('SIGINT', () => { for (const socket of sockets) socket.destroy(); server.close(); });
