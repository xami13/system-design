"use strict";
/**
 * Automated verification suite for Lab 7: Simulating Failure Models.
 *
 * Default mode (`node verify.js`):
 *   - Validates required lab files, JSON configs, docker-compose.yml structure, and JS syntax.
 *   - Spawns three real `server.js` processes and a local Toxiproxy-API-compatible TCP proxy
 *     (`LocalToxiproxy`) on loopback ports.
 *   - Runs the real `client.js` across Baseline, Crash (killed node-1), Omission (toggled node-2),
 *     Temporal delay (2000ms latency toxic on node-3), recovery resets, unreachable-proxy negative
 *     test, and the 5-policy retry experiment (`retry-experiment.js`).
 *
 * Live Docker mode (`node verify.js --live`):
 *   - Verifies a running Docker Compose stack + Shopify Toxiproxy on http://127.0.0.1:8474
 *     by executing real docker compose fault-injection and Admin API calls.
 */

const assert = require("assert");
const cp = require("child_process");
const fs = require("fs");
const http = require("http");
const net = require("net");
const path = require("path");

const LAB_DIR = __dirname;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function httpJson(method, urlStr, bodyObj) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlStr);
    const payload = bodyObj === undefined ? null : JSON.stringify(bodyObj);
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        agent: false,
        headers: payload
          ? {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(payload),
            }
          : {},
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          let parsed = data;
          try {
            parsed = data ? JSON.parse(data) : null;
          } catch {
            // Keep raw text when body is not JSON.
          }
          resolve({ status: res.statusCode, body: parsed, raw: data });
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function waitForPort(host, port, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const sock = net.connect({ host, port });
      sock.once("connect", () => {
        sock.destroy();
        resolve();
      });
      sock.once("error", () => {
        sock.destroy();
        if (Date.now() >= deadline) {
          reject(new Error(`Timed out waiting for ${host}:${port}`));
        } else {
          setTimeout(tryOnce, 50);
        }
      });
    };
    tryOnce();
  });
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/**
 * Minimal Toxiproxy-API-compatible TCP proxy for local automated verification when
 * Docker Engine / ghcr.io/shopify/toxiproxy is unavailable.
 *
 * Implements:
 *   GET    /proxies
 *   GET    /proxies/:name
 *   POST   /proxies/:name               (enable/disable listener)
 *   POST   /proxies/:name/toxics        (add latency or reset_peer toxic; 409 on duplicate)
 *   DELETE /proxies/:name/toxics/:toxic (remove toxic)
 */
class LocalToxiproxy {
  constructor(proxyDefs) {
    this.proxies = new Map();
    for (const def of proxyDefs) {
      this.proxies.set(def.name, {
        name: def.name,
        listenHost: def.listenHost || "127.0.0.1",
        listenPort: def.listenPort,
        upstreamHost: def.upstreamHost || "127.0.0.1",
        upstreamPort: def.upstreamPort,
        enabled: def.enabled !== false,
        toxics: new Map(),
        server: null,
        activeSockets: new Set(),
      });
    }
    this.adminServer = null;
    this.adminPort = null;
  }

  async start(adminPort = 0) {
    for (const proxy of this.proxies.values()) {
      if (proxy.enabled) {
        await this._startListener(proxy);
      }
    }

    this.adminServer = http.createServer((req, res) => {
      this._handleAdmin(req, res).catch((err) => {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: err.message, status: 500 }));
      });
    });

    await new Promise((resolve, reject) => {
      this.adminServer.once("error", reject);
      this.adminServer.listen(adminPort, "127.0.0.1", () => {
        this.adminPort = this.adminServer.address().port;
        resolve();
      });
    });
  }

  async stop() {
    for (const proxy of this.proxies.values()) {
      await this._stopListener(proxy);
    }
    if (this.adminServer) {
      await new Promise((resolve) => this.adminServer.close(() => resolve()));
      this.adminServer = null;
    }
  }

  _serializeProxy(p) {
    return {
      name: p.name,
      listen: `${p.listenHost}:${p.listenPort}`,
      upstream: `${p.upstreamHost}:${p.upstreamPort}`,
      enabled: p.enabled,
      toxics: Array.from(p.toxics.values()),
    };
  }

  async _startListener(proxy) {
    if (proxy.server) return;
    const srv = net.createServer((clientSock) => this._handleConnection(proxy, clientSock));
    await new Promise((resolve, reject) => {
      srv.once("error", reject);
      srv.listen(proxy.listenPort, proxy.listenHost, () => {
        proxy.listenPort = srv.address().port;
        proxy.server = srv;
        resolve();
      });
    });
  }

  async _stopListener(proxy) {
    const srv = proxy.server;
    proxy.server = null;
    for (const sock of proxy.activeSockets) {
      try {
        sock.destroy();
      } catch {
        // Ignore already-closed sockets.
      }
    }
    proxy.activeSockets.clear();
    if (!srv) return;
    await new Promise((resolve) => srv.close(() => resolve()));
  }

  _handleConnection(proxy, clientSock) {
    proxy.activeSockets.add(clientSock);
    const pendingTimers = new Set();
    let closed = false;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      for (const timer of pendingTimers) clearTimeout(timer);
      pendingTimers.clear();
      proxy.activeSockets.delete(clientSock);
    };

    clientSock.on("close", cleanup);
    clientSock.on("error", cleanup);

    // Check reset_peer toxics (used to model independent probabilistic omission).
    for (const toxic of proxy.toxics.values()) {
      if (toxic.type === "reset_peer") {
        const toxicity = toxic.toxicity === undefined ? 1.0 : toxic.toxicity;
        if (Math.random() < toxicity) {
          const delayMs = (toxic.attributes && toxic.attributes.timeout) || 0;
          const fireReset = () => {
            if (!clientSock.destroyed) {
              if (typeof clientSock.resetAndDestroy === "function") {
                clientSock.resetAndDestroy();
              } else {
                clientSock.destroy();
              }
            }
          };
          if (delayMs > 0) {
            const t = setTimeout(fireReset, delayMs);
            pendingTimers.add(t);
          } else {
            fireReset();
          }
          return;
        }
      }
    }

    // Calculate total latency toxic delay for this connection.
    let downstreamDelayMs = 0;
    let upstreamDelayMs = 0;
    for (const toxic of proxy.toxics.values()) {
      if (toxic.type === "latency") {
        const toxicity = toxic.toxicity === undefined ? 1.0 : toxic.toxicity;
        if (Math.random() < toxicity) {
          const base = Number((toxic.attributes && toxic.attributes.latency) || 0);
          const jitter = Number((toxic.attributes && toxic.attributes.jitter) || 0);
          const delta = jitter > 0 ? Math.floor((Math.random() * 2 - 1) * jitter) : 0;
          const delay = Math.max(0, base + delta);
          if (toxic.stream === "upstream") {
            upstreamDelayMs += delay;
          } else {
            downstreamDelayMs += delay;
          }
        }
      }
    }

    const upstreamSock = net.connect({
      host: proxy.upstreamHost,
      port: proxy.upstreamPort,
    });
    proxy.activeSockets.add(upstreamSock);

    const scheduleWrite = (destSock, chunk, delayMs) => {
      if (delayMs <= 0) {
        if (!destSock.destroyed) destSock.write(chunk);
        return;
      }
      const t = setTimeout(() => {
        pendingTimers.delete(t);
        if (!destSock.destroyed) destSock.write(chunk);
      }, delayMs);
      pendingTimers.add(t);
    };

    const scheduleEnd = (destSock, delayMs) => {
      if (delayMs <= 0) {
        if (!destSock.destroyed) destSock.end();
        return;
      }
      const t = setTimeout(() => {
        pendingTimers.delete(t);
        if (!destSock.destroyed) destSock.end();
      }, delayMs);
      pendingTimers.add(t);
    };

    clientSock.on("data", (chunk) => scheduleWrite(upstreamSock, chunk, upstreamDelayMs));
    clientSock.on("end", () => scheduleEnd(upstreamSock, upstreamDelayMs));
    clientSock.on("close", () => {
      if (!upstreamSock.destroyed) upstreamSock.destroy();
    });

    upstreamSock.on("data", (chunk) => scheduleWrite(clientSock, chunk, downstreamDelayMs));
    upstreamSock.on("end", () => scheduleEnd(clientSock, downstreamDelayMs));
    upstreamSock.on("close", () => {
      proxy.activeSockets.delete(upstreamSock);
    });
    upstreamSock.on("error", () => {
      // Upstream died or refused connection (Crash failure): reset accepted client socket
      // so the client sees ECONNRESET, matching Toxiproxy forwarding to a dead node.
      proxy.activeSockets.delete(upstreamSock);
      if (!clientSock.destroyed) {
        if (typeof clientSock.resetAndDestroy === "function") {
          clientSock.resetAndDestroy();
        } else {
          clientSock.destroy();
        }
      }
    });
  }

  async _handleAdmin(req, res) {
    let rawBody = "";
    for await (const chunk of req) rawBody += chunk;
    const body = rawBody ? JSON.parse(rawBody) : null;

    const url = new URL(req.url, "http://127.0.0.1");
    const parts = url.pathname.split("/").filter(Boolean);

    const send = (status, obj) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(obj === null ? "" : JSON.stringify(obj));
    };

    if (req.method === "GET" && parts.length === 1 && parts[0] === "proxies") {
      const out = {};
      for (const [name, p] of this.proxies.entries()) out[name] = this._serializeProxy(p);
      return send(200, out);
    }

    if (parts[0] === "proxies" && parts.length >= 2) {
      const proxy = this.proxies.get(parts[1]);
      if (!proxy) return send(404, { error: "proxy not found", status: 404 });

      // GET /proxies/:name
      if (req.method === "GET" && parts.length === 2) {
        return send(200, this._serializeProxy(proxy));
      }

      // POST /proxies/:name (toggle enabled)
      if (req.method === "POST" && parts.length === 2) {
        if (body && typeof body.enabled === "boolean") {
          proxy.enabled = body.enabled;
          if (proxy.enabled) {
            await this._startListener(proxy);
          } else {
            await this._stopListener(proxy);
          }
        }
        return send(200, this._serializeProxy(proxy));
      }

      // POST /proxies/:name/toxics
      if (req.method === "POST" && parts.length === 3 && parts[2] === "toxics") {
        const toxicName = (body && body.name) || `${body.type}_${body.stream || "downstream"}`;
        if (proxy.toxics.has(toxicName)) {
          return send(409, { error: "toxic already exists", status: 409 });
        }
        const toxic = {
          name: toxicName,
          type: body.type,
          stream: body.stream || "downstream",
          toxicity: body.toxicity === undefined ? 1.0 : body.toxicity,
          attributes: body.attributes || {},
        };
        proxy.toxics.set(toxicName, toxic);
        return send(200, toxic);
      }

      // DELETE /proxies/:name/toxics/:toxicName
      if (req.method === "DELETE" && parts.length === 4 && parts[2] === "toxics") {
        const toxicName = decodeURIComponent(parts[3]);
        if (!proxy.toxics.has(toxicName)) {
          return send(404, { error: "toxic not found", status: 404 });
        }
        proxy.toxics.delete(toxicName);
        res.writeHead(204);
        res.end();
        return;
      }
    }

    return send(404, { error: "not found", status: 404 });
  }
}

async function spawnNodeServer(nodeId, port) {
  const child = cp.spawn(process.execPath, [path.join(LAB_DIR, "server.js"), String(nodeId), String(port)], {
    cwd: LAB_DIR,
    env: { ...process.env, HOST: "127.0.0.1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout.on("data", (d) => (logs += d.toString()));
  child.stderr.on("data", (d) => (logs += d.toString()));

  await waitForPort("127.0.0.1", port, 5000);
  return {
    nodeId,
    port,
    child,
    getLogs: () => logs,
    kill: () =>
      new Promise((resolve) => {
        if (child.exitCode !== null || child.killed) return resolve();
        child.once("exit", () => resolve());
        child.kill("SIGKILL");
      }),
  };
}

function runClientProcess(envOverrides) {
  return new Promise((resolve, reject) => {
    const child = cp.spawn(process.execPath, [path.join(LAB_DIR, "client.js")], {
      cwd: LAB_DIR,
      env: { ...process.env, ...envOverrides },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function parseClientOutput(stdout) {
  const rounds = { "node-1": [], "node-2": [], "node-3": [] };
  const summary = {};
  const lines = stdout.split(/\r?\n/);

  for (const line of lines) {
    const okMatch = line.match(/^round (\d+) (node-[123]) OK rtt=(\d+)ms body=(.*)$/);
    if (okMatch) {
      rounds[okMatch[2]].push({
        round: Number(okMatch[1]),
        ok: true,
        rtt: Number(okMatch[3]),
        body: okMatch[4],
      });
      continue;
    }
    const failMatch = line.match(/^round (\d+) (node-[123]) FAIL rtt=(\d+)ms err=(.+)$/);
    if (failMatch) {
      rounds[failMatch[2]].push({
        round: Number(failMatch[1]),
        ok: false,
        rtt: Number(failMatch[3]),
        error: failMatch[4].trim(),
      });
      continue;
    }
    const sumMatch = line.match(
      /^(node-[123]): (\d+)\/(\d+) ok \(([\d.]+)%\) ok_avg_rtt=([\d.-]+)ms ok_max_rtt=([\d.-]+)ms fail_avg_rtt=([\d.-]+)ms fail_max_rtt=([\d.-]+)ms$/,
    );
    if (sumMatch) {
      summary[sumMatch[1]] = {
        ok: Number(sumMatch[2]),
        total: Number(sumMatch[3]),
        rate: Number(sumMatch[4]),
        okAvgRtt: sumMatch[5] === "-" ? null : Number(sumMatch[5]),
        okMaxRtt: sumMatch[6] === "-" ? null : Number(sumMatch[6]),
        failAvgRtt: sumMatch[7] === "-" ? null : Number(sumMatch[7]),
        failMaxRtt: sumMatch[8] === "-" ? null : Number(sumMatch[8]),
        raw: line,
      };
    }
  }
  return { rounds, summary };
}

function runStaticChecks() {
  const required = [
    "docker-compose.yml",
    "toxiproxy.json",
    "package.json",
    "server.js",
    "client.js",
    "retry-experiment.js",
    "verify.js",
  ];
  for (const file of required) {
    assert(fs.existsSync(path.join(LAB_DIR, file)), `Missing required file: ${file}`);
  }

  const toxiproxyConfig = JSON.parse(fs.readFileSync(path.join(LAB_DIR, "toxiproxy.json"), "utf8"));
  assert(Array.isArray(toxiproxyConfig) && toxiproxyConfig.length === 3, "toxiproxy.json must define 3 proxies");
  for (const idx of [1, 2, 3]) {
    const entry = toxiproxyConfig.find((p) => p.name === `node-${idx}`);
    assert(entry, `Missing node-${idx} in toxiproxy.json`);
    assert.strictEqual(entry.listen, `0.0.0.0:3000${idx}`);
    assert.strictEqual(entry.upstream, `node-${idx}:3000`);
    assert.strictEqual(entry.enabled, true);
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(LAB_DIR, "package.json"), "utf8"));
  assert(pkg.scripts && pkg.scripts.up && pkg.scripts.down && pkg.scripts.logs, "package.json missing docker scripts");

  const compose = fs.readFileSync(path.join(LAB_DIR, "docker-compose.yml"), "utf8");
  for (const token of [
    "node-1:",
    "node-2:",
    "node-3:",
    "toxiproxy:",
    "client:",
    "node:20-alpine",
    "ghcr.io/shopify/toxiproxy:2.9.0",
    "8474:8474",
    "http://127.0.0.1:3000/ping",
    "labnet:",
    "driver: bridge",
  ]) {
    assert(compose.includes(token), `docker-compose.yml missing expected token: ${token}`);
  }

  for (const jsFile of ["server.js", "client.js", "retry-experiment.js", "verify.js"]) {
    const res = cp.spawnSync(process.execPath, ["--check", path.join(LAB_DIR, jsFile)], {
      encoding: "utf8",
    });
    assert.strictEqual(res.status, 0, `Syntax check failed for ${jsFile}: ${res.stderr}`);
  }
}

async function runLocalVerification() {
  const report = { mode: "local-harness", nodeVersion: process.version, tests: [] };
  const record = (name, status, details) => {
    report.tests.push({ name, status, details });
    console.log(`[${status}] ${name}: ${details}`);
  };

  // Test 1: Static files, config, and syntax
  runStaticChecks();
  record(
    "test_01_files_config_and_syntax",
    "PASS",
    "All 7 required code/config files present, toxiproxy.json + docker-compose.yml validated, node --check passed",
  );

  // Allocate ephemeral ports for 3 real server.js nodes and 3 proxy listeners
  const serverPorts = [await getFreePort(), await getFreePort(), await getFreePort()];
  const proxyPorts = [await getFreePort(), await getFreePort(), await getFreePort()];

  const nodes = {};
  const proxy = new LocalToxiproxy([
    { name: "node-1", listenPort: proxyPorts[0], upstreamPort: serverPorts[0], enabled: true },
    { name: "node-2", listenPort: proxyPorts[1], upstreamPort: serverPorts[1], enabled: true },
    { name: "node-3", listenPort: proxyPorts[2], upstreamPort: serverPorts[2], enabled: true },
  ]);

  const baseEnv = {
    PROXY_HOST: "127.0.0.1",
    NODE1_PORT: String(proxyPorts[0]),
    NODE2_PORT: String(proxyPorts[1]),
    NODE3_PORT: String(proxyPorts[2]),
    ROUNDS: "20",
    TIMEOUT_MS: "1500",
    ROUND_DELAY_MS: "250",
  };

  try {
    nodes["node-1"] = await spawnNodeServer(1, serverPorts[0]);
    nodes["node-2"] = await spawnNodeServer(2, serverPorts[1]);
    nodes["node-3"] = await spawnNodeServer(3, serverPorts[2]);
    await proxy.start(0);
    const adminBase = `http://127.0.0.1:${proxy.adminPort}`;

    // Test 2: Baseline
    const baseRun = await runClientProcess(baseEnv);
    assert.strictEqual(baseRun.code, 0, `Baseline client exited ${baseRun.code}: ${baseRun.stderr}`);
    const baseParsed = parseClientOutput(baseRun.stdout);
    for (const n of ["node-1", "node-2", "node-3"]) {
      assert.strictEqual(baseParsed.summary[n].ok, 20, `Baseline ${n} expected 20/20`);
      assert.strictEqual(baseParsed.summary[n].total, 20);
    }
    report.baseline = baseParsed.summary;
    record(
      "test_02_baseline_healthy_cluster",
      "PASS",
      `node-1=${baseParsed.summary["node-1"].raw} | node-2=${baseParsed.summary["node-2"].raw} | node-3=${baseParsed.summary["node-3"].raw}`,
    );

    // Test 3: Failure 1 — Crash (kill node-1)
    await nodes["node-1"].kill();
    const crashRun = await runClientProcess(baseEnv);
    assert.strictEqual(crashRun.code, 0, `Crash client exited ${crashRun.code}`);
    const crashParsed = parseClientOutput(crashRun.stdout);
    assert.strictEqual(crashParsed.summary["node-1"].ok, 0);
    assert.strictEqual(crashParsed.summary["node-1"].total, 20);
    assert.strictEqual(crashParsed.summary["node-2"].ok, 20);
    assert.strictEqual(crashParsed.summary["node-3"].ok, 20);
    const crashErrors = [...new Set(crashParsed.rounds["node-1"].map((r) => r.error))];
    assert(
      crashErrors.every((e) => e === "ECONNRESET" || e === "socket hang up"),
      `Unexpected crash errors: ${crashErrors.join(", ")}`,
    );
    assert(crashParsed.summary["node-1"].failAvgRtt < 200, "Crash failure should fail fast");
    report.crash = {
      summary: crashParsed.summary,
      node1Errors: crashErrors,
      node1Rtts: crashParsed.rounds["node-1"].map((r) => r.rtt),
    };

    // Reset node-1 and confirm recovery
    nodes["node-1"] = await spawnNodeServer(1, serverPorts[0]);
    const crashRecover = parseClientOutput(
      (await runClientProcess({ ...baseEnv, ROUNDS: "4", ROUND_DELAY_MS: "50" })).stdout,
    );
    assert.strictEqual(crashRecover.summary["node-1"].ok, 4, "node-1 did not recover after restart");
    record(
      "test_03_failure_1_crash_and_recovery",
      "PASS",
      `${crashParsed.summary["node-1"].raw} errs=[${crashErrors.join(",")}] (node-2 & node-3 20/20; recovered 4/4 after restart)`,
    );

    // Test 4: Failure 2 — Omission (toggle node-2 listener enabled false/true every 600ms)
    let toggleDone = false;
    const toggleLoop = (async () => {
      for (let i = 0; i < 5; i++) {
        await httpJson("POST", `${adminBase}/proxies/node-2`, { enabled: false });
        await sleep(600);
        await httpJson("POST", `${adminBase}/proxies/node-2`, { enabled: true });
        await sleep(600);
      }
      toggleDone = true;
    })();
    await sleep(150);
    const omissionRun = await runClientProcess(baseEnv);
    await toggleLoop;
    assert(toggleDone, "Toggle loop did not complete");
    assert.strictEqual(omissionRun.code, 0);
    const omissionParsed = parseClientOutput(omissionRun.stdout);
    const n2Summary = omissionParsed.summary["node-2"];
    assert.strictEqual(n2Summary.total, 20);
    assert(
      n2Summary.ok >= 4 && n2Summary.ok <= 16,
      `Expected ~50% ok on node-2 under toggle omission, got ${n2Summary.ok}/20`,
    );
    assert.strictEqual(omissionParsed.summary["node-1"].ok, 20);
    assert.strictEqual(omissionParsed.summary["node-3"].ok, 20);
    const omissionErrors = [
      ...new Set(omissionParsed.rounds["node-2"].filter((r) => !r.ok).map((r) => r.error)),
    ];
    assert(
      omissionErrors.includes("ECONNREFUSED"),
      `Expected ECONNREFUSED on omission failures, got [${omissionErrors.join(", ")}]`,
    );
    report.omission = {
      summary: omissionParsed.summary,
      node2Errors: omissionErrors,
      node2FailRtts: omissionParsed.rounds["node-2"].filter((r) => !r.ok).map((r) => r.rtt),
      node2OkRtts: omissionParsed.rounds["node-2"].filter((r) => r.ok).map((r) => r.rtt),
    };

    // Confirm recovery after listener stays enabled
    await httpJson("POST", `${adminBase}/proxies/node-2`, { enabled: true });
    const omissionRecover = parseClientOutput(
      (await runClientProcess({ ...baseEnv, ROUNDS: "4", ROUND_DELAY_MS: "50" })).stdout,
    );
    assert.strictEqual(omissionRecover.summary["node-2"].ok, 4, "node-2 did not recover after re-enable");
    record(
      "test_04_failure_2_omission_and_recovery",
      "PASS",
      `${n2Summary.raw} errs=[${omissionErrors.join(",")}] (node-1 & node-3 20/20; recovered 4/4)`,
    );

    // Test 5: Failure 3 — Temporal (2000ms latency toxic on node-3)
    const addToxic = await httpJson("POST", `${adminBase}/proxies/node-3/toxics`, {
      type: "latency",
      attributes: { latency: 2000 },
      name: "slow-down",
    });
    assert.strictEqual(addToxic.status, 200, "Failed to add slow-down toxic");

    // Duplicate toxic check (real Toxiproxy returns 409)
    const dupToxic = await httpJson("POST", `${adminBase}/proxies/node-3/toxics`, {
      type: "latency",
      attributes: { latency: 2000 },
      name: "slow-down",
    });
    assert.strictEqual(dupToxic.status, 409, "Expected HTTP 409 on duplicate toxic name");

    const temporalRun = await runClientProcess(baseEnv);
    assert.strictEqual(temporalRun.code, 0);
    const temporalParsed = parseClientOutput(temporalRun.stdout);
    const n3Summary = temporalParsed.summary["node-3"];
    assert.strictEqual(n3Summary.ok, 0);
    assert.strictEqual(
      n3Summary.total,
      20,
      `Expected 20 total calls (no timeout+error double-counting), got ${n3Summary.total}`,
    );
    assert.strictEqual(temporalParsed.summary["node-1"].ok, 20);
    assert.strictEqual(temporalParsed.summary["node-2"].ok, 20);
    const temporalErrors = [...new Set(temporalParsed.rounds["node-3"].map((r) => r.error))];
    assert.deepStrictEqual(temporalErrors, ["timeout"]);
    assert(
      n3Summary.failAvgRtt >= 1450 && n3Summary.failAvgRtt <= 1750,
      `Expected fail_avg_rtt near 1500ms, got ${n3Summary.failAvgRtt}ms`,
    );
    report.temporal = {
      summary: temporalParsed.summary,
      node3Errors: temporalErrors,
      node3Rtts: temporalParsed.rounds["node-3"].map((r) => r.rtt),
    };

    // Remove toxic and confirm recovery
    const delToxic = await httpJson("DELETE", `${adminBase}/proxies/node-3/toxics/slow-down`);
    assert.strictEqual(delToxic.status, 204, "Failed to delete slow-down toxic");
    const temporalRecover = parseClientOutput(
      (await runClientProcess({ ...baseEnv, ROUNDS: "4", ROUND_DELAY_MS: "50" })).stdout,
    );
    assert.strictEqual(temporalRecover.summary["node-3"].ok, 4, "node-3 did not recover after DELETE toxic");
    record(
      "test_05_failure_3_temporal_and_recovery",
      "PASS",
      `${n3Summary.raw} errs=[${temporalErrors.join(",")}] (409 duplicate check ok; no 0/40 double-count; recovered 4/4)`,
    );

    // Test 6: Negative check — unreachable proxy fails cleanly without crashing client.js
    const deadPorts = [await getFreePort(), await getFreePort(), await getFreePort()];
    const deadRun = await runClientProcess({
      PROXY_HOST: "127.0.0.1",
      NODE1_PORT: String(deadPorts[0]),
      NODE2_PORT: String(deadPorts[1]),
      NODE3_PORT: String(deadPorts[2]),
      ROUNDS: "2",
      TIMEOUT_MS: "500",
      ROUND_DELAY_MS: "50",
    });
    assert.strictEqual(deadRun.code, 0, `Unreachable-proxy run crashed with code ${deadRun.code}`);
    const deadParsed = parseClientOutput(deadRun.stdout);
    for (const n of ["node-1", "node-2", "node-3"]) {
      assert.strictEqual(deadParsed.summary[n].ok, 0);
      assert.strictEqual(deadParsed.summary[n].total, 2);
      assert(deadParsed.rounds[n].every((r) => r.error === "ECONNREFUSED"));
    }
    record(
      "test_06_unreachable_proxy_fails_cleanly",
      "PASS",
      "client.js exited 0 and reported 0/2 ECONNREFUSED on all 3 unreachable ports without throwing",
    );
  } finally {
    await proxy.stop();
    for (const n of Object.values(nodes)) {
      if (n) await n.kill();
    }
  }

  // Test 7: Retry policy matrix experiment
  const retryProc = cp.spawnSync(process.execPath, [path.join(LAB_DIR, "retry-experiment.js"), "--json"], {
    cwd: LAB_DIR,
    encoding: "utf8",
  });
  assert.strictEqual(retryProc.status, 0, `retry-experiment.js failed: ${retryProc.stderr}`);
  const retryData = JSON.parse(retryProc.stdout);
  // Assert core engineering claims across the 3 failure models:
  assert.strictEqual(retryData.matrix.crash["no-retry"].ok, 0);
  assert.strictEqual(retryData.matrix.crash["exponential-backoff"].ok, 0);
  assert(
    retryData.matrix.crash["exponential-backoff"].avgWallMs >
      retryData.matrix.crash["no-retry"].avgWallMs + 1000,
    "Exponential backoff on crash should waste significantly more wall time than no-retry",
  );
  assert(
    retryData.matrix.omission_random["fast-retry"].okRate >
      retryData.matrix.omission_random["no-retry"].okRate,
    "Fast retry should improve success rate over no-retry under random 50% omission",
  );
  assert.strictEqual(retryData.matrix.temporal["no-retry"].ok, 0);
  assert.strictEqual(retryData.matrix.temporal["bounded-retry"].ok, 0);
  assert.strictEqual(retryData.matrix.temporal["fast-retry"].ok, 0);
  assert.strictEqual(retryData.matrix.temporal["exponential-backoff"].ok, 0);
  assert.strictEqual(
    retryData.matrix.temporal["longer-timeout"].ok,
    retryData.matrix.temporal["longer-timeout"].calls,
    "Retry with longer timeout should succeed 100% under 2000ms temporal delay",
  );
  report.retryMatrix = retryData.matrix;
  record(
    "test_07_retry_policy_matrix_experiment",
    "PASS",
    `Crash no-retry=${retryData.matrix.crash["no-retry"].avgWallMs}ms vs exp-backoff=${retryData.matrix.crash["exponential-backoff"].avgWallMs}ms; ` +
      `Random omission no-retry=${retryData.matrix.omission_random["no-retry"].okRate}% vs fast-retry=${retryData.matrix.omission_random["fast-retry"].okRate}%; ` +
      `Temporal longer-timeout=${retryData.matrix.temporal["longer-timeout"].okRate}% (avg ${retryData.matrix.temporal["longer-timeout"].avgWallMs}ms)`,
  );

  if (process.argv.includes("--json")) {
    console.log("\n=== VERIFY_JSON ===");
    console.log(JSON.stringify(report, null, 2));
  }
  console.log(`\nALL ${report.tests.length}/${report.tests.length} LOCAL VERIFICATION CHECKS PASSED.`);
}

async function runLiveDockerVerification() {
  const adminBase = process.env.TOXIPROXY_ADMIN_URL || "http://127.0.0.1:8474";
  const dockerExec = (args) => {
    const res = cp.spawnSync("docker", args, { cwd: LAB_DIR, encoding: "utf8" });
    if (res.error) throw res.error;
    if (res.status !== 0) {
      throw new Error(`docker ${args.join(" ")} failed (${res.status}): ${res.stderr}`);
    }
    return res.stdout;
  };

  runStaticChecks();
  console.log("[PASS] Static checks passed");

  const proxiesRes = await httpJson("GET", `${adminBase}/proxies`);
  assert.strictEqual(proxiesRes.status, 200, `Toxiproxy Admin API unreachable at ${adminBase}`);
  for (const name of ["node-1", "node-2", "node-3"]) {
    assert(proxiesRes.body && proxiesRes.body[name], `Missing proxy ${name} in Toxiproxy`);
  }
  console.log(`[PASS] Toxiproxy Admin API reachable at ${adminBase}`);

  const runClientInDocker = async () => {
    const since = new Date().toISOString();
    dockerExec(["compose", "restart", "client"]);
    // Wait for client container to finish and exit
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      const ps = dockerExec(["compose", "ps", "-a", "--format", "{{.Service}} {{.State}}"]);
      if (ps.includes("client exited")) break;
      await sleep(500);
    }
    const logs = dockerExec(["compose", "logs", "--no-color", "--since", since, "client"]);
    // Strip docker compose prefix `client  | `
    const cleaned = logs
      .split(/\r?\n/)
      .map((l) => l.replace(/^[^|]*\|\s?/, ""))
      .join("\n");
    return parseClientOutput(cleaned);
  };

  try {
    // 1. Baseline
    const base = await runClientInDocker();
    for (const n of ["node-1", "node-2", "node-3"]) {
      assert.strictEqual(base.summary[n].ok, 20, `Live baseline ${n} expected 20/20`);
    }
    console.log("[PASS] Live Baseline: all 3 nodes 20/20 ok");

    // 2. Crash node-1
    dockerExec(["compose", "kill", "node-1"]);
    const crash = await runClientInDocker();
    assert.strictEqual(crash.summary["node-1"].ok, 0);
    assert.strictEqual(crash.summary["node-1"].total, 20);
    assert.strictEqual(crash.summary["node-2"].ok, 20);
    assert.strictEqual(crash.summary["node-3"].ok, 20);
    console.log(`[PASS] Live Crash: ${crash.summary["node-1"].raw}`);
    dockerExec(["compose", "start", "node-1"]);
    await sleep(2500);

    // 3. Omission node-2
    const toggle = (async () => {
      for (let i = 0; i < 5; i++) {
        await httpJson("POST", `${adminBase}/proxies/node-2`, {
          name: "node-2",
          listen: "0.0.0.0:30002",
          upstream: "node-2:3000",
          enabled: false,
        });
        await sleep(600);
        await httpJson("POST", `${adminBase}/proxies/node-2`, {
          name: "node-2",
          listen: "0.0.0.0:30002",
          upstream: "node-2:3000",
          enabled: true,
        });
        await sleep(600);
      }
    })();
    await sleep(500);
    const omission = await runClientInDocker();
    await toggle;
    assert(omission.summary["node-2"].ok >= 2 && omission.summary["node-2"].ok <= 18);
    console.log(`[PASS] Live Omission: ${omission.summary["node-2"].raw}`);

    // 4. Temporal node-3
    await httpJson("POST", `${adminBase}/proxies/node-3/toxics`, {
      type: "latency",
      attributes: { latency: 2000 },
      name: "slow-down",
    });
    const temporal = await runClientInDocker();
    assert.strictEqual(temporal.summary["node-3"].ok, 0);
    assert.strictEqual(temporal.summary["node-3"].total, 20);
    console.log(`[PASS] Live Temporal: ${temporal.summary["node-3"].raw}`);
  } finally {
    // Restore clean state regardless of failures
    try {
      dockerExec(["compose", "start", "node-1"]);
    } catch {
      // Ignore cleanup errors
    }
    try {
      await httpJson("POST", `${adminBase}/proxies/node-2`, {
        name: "node-2",
        listen: "0.0.0.0:30002",
        upstream: "node-2:3000",
        enabled: true,
      });
    } catch {
      // Ignore cleanup errors
    }
    try {
      await httpJson("DELETE", `${adminBase}/proxies/node-3/toxics/slow-down`);
    } catch {
      // Ignore cleanup errors
    }
  }
  console.log("\nALL LIVE DOCKER COMPOSE CHECKS PASSED.");
}

if (require.main === module) {
  const runner = process.argv.includes("--live")
    ? runLiveDockerVerification
    : runLocalVerification;
  runner().catch((err) => {
    console.error("VERIFICATION FAILED:", err);
    process.exit(1);
  });
}

module.exports = {
  LocalToxiproxy,
  spawnNodeServer,
  httpJson,
  waitForPort,
  getFreePort,
  parseClientOutput,
};
