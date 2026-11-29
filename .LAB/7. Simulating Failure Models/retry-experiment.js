"use strict";
/**
 * Retry policy benchmark for Lab 7: Simulating Failure Models.
 *
 * Empirically tests all 5 retry policies from the lab reference against:
 *   1. Crash failure (killed server behind TCP proxy -> fast ECONNRESET)
 *   2. Omission failure (random 50% reset_peer toxic, plus 600ms listener-toggle burst comparison)
 *   3. Temporal failure (2000ms latency toxic exceeding the 1500ms default timeout)
 *
 * Usage:
 *   node retry-experiment.js         # human-readable table
 *   node retry-experiment.js --json  # structured JSON output
 */

const http = require("http");
const { LocalToxiproxy, spawnNodeServer, httpJson, getFreePort } = require("./verify.js");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function singleHttpCall(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let settled = false;

    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const req = http.request(
      { host, port, path: "/ping", method: "GET", timeout: timeoutMs, agent: false },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          const rtt = Date.now() - t0;
          if (res.statusCode >= 200 && res.statusCode < 300) {
            done({ ok: true, rtt, error: null });
          } else {
            done({ ok: false, rtt, error: `HTTP_${res.statusCode}` });
          }
        });
        res.on("error", (err) => done({ ok: false, rtt: Date.now() - t0, error: err.code || err.message }));
      },
    );

    req.on("timeout", () => {
      done({ ok: false, rtt: Date.now() - t0, error: "timeout" });
      req.destroy();
    });
    req.on("error", (err) => {
      done({ ok: false, rtt: Date.now() - t0, error: err.code || err.message });
    });
    req.end();
  });
}

// Five retry policies matching Section 10 of the lab specification.
// Exponential backoff uses [500, 1000] ms across 3 attempts here so the full local suite
// completes quickly while still demonstrating the backoff waste on dead/slow nodes.
const POLICIES = [
  {
    id: "no-retry",
    label: "No retry",
    timeoutsMs: [1500],
    backoffMs: [],
  },
  {
    id: "bounded-retry",
    label: "Bounded retry + timeout",
    timeoutsMs: [1500, 1500, 1500],
    backoffMs: [200, 200],
  },
  {
    id: "fast-retry",
    label: "Fast retry, no backoff",
    timeoutsMs: [1500, 1500, 1500],
    backoffMs: [0, 0],
  },
  {
    id: "exponential-backoff",
    label: "Retry with exponential backoff",
    timeoutsMs: [1500, 1500, 1500],
    backoffMs: [500, 1000],
  },
  {
    id: "longer-timeout",
    label: "Retry with longer timeout",
    timeoutsMs: [1500, 3500, 3500],
    backoffMs: [0, 0],
  },
];

async function callWithPolicy(host, port, policy) {
  const start = Date.now();
  let attempts = 0;
  let lastError = null;

  for (let i = 0; i < policy.timeoutsMs.length; i++) {
    attempts++;
    const res = await singleHttpCall(host, port, policy.timeoutsMs[i]);
    if (res.ok) {
      return {
        ok: true,
        attempts,
        wallMs: Date.now() - start,
        lastError: null,
      };
    }
    lastError = res.error;
    if (i < policy.backoffMs.length && policy.backoffMs[i] > 0) {
      await sleep(policy.backoffMs[i]);
    }
  }

  return {
    ok: false,
    attempts,
    wallMs: Date.now() - start,
    lastError,
  };
}

async function runPolicySeries(host, port, policy, calls) {
  const results = [];
  for (let i = 0; i < calls; i++) {
    results.push(await callWithPolicy(host, port, policy));
  }
  const okCount = results.filter((r) => r.ok).length;
  const avgWallMs = Number(
    (results.reduce((sum, r) => sum + r.wallMs, 0) / results.length).toFixed(1),
  );
  const maxWallMs = Math.max(...results.map((r) => r.wallMs));
  const avgAttempts = Number(
    (results.reduce((sum, r) => sum + r.attempts, 0) / results.length).toFixed(2),
  );
  const errors = [...new Set(results.filter((r) => !r.ok).map((r) => r.lastError))];
  return {
    calls,
    ok: okCount,
    okRate: Number(((okCount / calls) * 100).toFixed(1)),
    avgAttempts,
    avgWallMs,
    maxWallMs,
    errors,
  };
}

async function main() {
  const jsonMode = process.argv.includes("--json");
  const serverPorts = [await getFreePort(), await getFreePort(), await getFreePort()];
  const proxyPorts = [await getFreePort(), await getFreePort(), await getFreePort()];

  const nodes = {};
  const proxy = new LocalToxiproxy([
    { name: "node-1", listenPort: proxyPorts[0], upstreamPort: serverPorts[0], enabled: true },
    { name: "node-2", listenPort: proxyPorts[1], upstreamPort: serverPorts[1], enabled: true },
    { name: "node-3", listenPort: proxyPorts[2], upstreamPort: serverPorts[2], enabled: true },
  ]);

  const matrix = {
    crash: {},
    omission_random: {},
    omission_burst_600ms: {},
    temporal: {},
  };

  try {
    nodes["node-1"] = await spawnNodeServer(1, serverPorts[0]);
    nodes["node-2"] = await spawnNodeServer(2, serverPorts[1]);
    nodes["node-3"] = await spawnNodeServer(3, serverPorts[2]);
    await proxy.start(0);
    const adminBase = `http://127.0.0.1:${proxy.adminPort}`;

    // 1. Crash failure: kill node-1
    await nodes["node-1"].kill();
    for (const policy of POLICIES) {
      matrix.crash[policy.id] = await runPolicySeries("127.0.0.1", proxyPorts[0], policy, 3);
    }

    // 2a. Independent random 50% omission (reset_peer toxicity: 0.5 on node-2)
    await httpJson("POST", `${adminBase}/proxies/node-2/toxics`, {
      name: "drop-half",
      type: "reset_peer",
      toxicity: 0.5,
      attributes: { timeout: 0 },
    });
    for (const policy of POLICIES) {
      matrix.omission_random[policy.id] = await runPolicySeries(
        "127.0.0.1",
        proxyPorts[1],
        policy,
        24,
      );
    }
    await httpJson("DELETE", `${adminBase}/proxies/node-2/toxics/drop-half`);

    // 2b. Burst 600ms listener-toggle omission (listener disabled for 600ms, then enabled)
    // Demonstrates why fast retry (0ms backoff) still fails inside a correlated 600ms outage
    // unless backoff spans the outage window.
    for (const policy of [POLICIES[0], POLICIES[2], POLICIES[3]]) {
      const results = [];
      for (let i = 0; i < 3; i++) {
        await httpJson("POST", `${adminBase}/proxies/node-2`, { enabled: false });
        const reEnable = sleep(600).then(() =>
          httpJson("POST", `${adminBase}/proxies/node-2`, { enabled: true }),
        );
        const r = await callWithPolicy("127.0.0.1", proxyPorts[1], policy);
        await reEnable;
        results.push(r);
      }
      const okCount = results.filter((r) => r.ok).length;
      matrix.omission_burst_600ms[policy.id] = {
        calls: results.length,
        ok: okCount,
        okRate: Number(((okCount / results.length) * 100).toFixed(1)),
        avgAttempts: Number(
          (results.reduce((s, r) => s + r.attempts, 0) / results.length).toFixed(2),
        ),
        avgWallMs: Number(
          (results.reduce((s, r) => s + r.wallMs, 0) / results.length).toFixed(1),
        ),
        errors: [...new Set(results.filter((r) => !r.ok).map((r) => r.lastError))],
      };
    }

    // 3. Temporal failure: 2000ms latency toxic on node-3
    await httpJson("POST", `${adminBase}/proxies/node-3/toxics`, {
      name: "slow-down",
      type: "latency",
      attributes: { latency: 2000 },
    });
    for (const policy of POLICIES) {
      matrix.temporal[policy.id] = await runPolicySeries("127.0.0.1", proxyPorts[2], policy, 2);
    }
    await httpJson("DELETE", `${adminBase}/proxies/node-3/toxics/slow-down`);
  } finally {
    await proxy.stop();
    for (const n of Object.values(nodes)) {
      if (n) await n.kill();
    }
  }

  const output = {
    nodeVersion: process.version,
    policies: POLICIES,
    matrix,
  };

  if (jsonMode) {
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  console.log("=== Retry Policy Experiment (Local TCP Harness) ===\n");
  for (const [scenario, rows] of Object.entries(matrix)) {
    console.log(`Scenario: ${scenario}`);
    for (const policy of POLICIES) {
      const r = rows[policy.id];
      if (!r) continue;
      console.log(
        `  ${policy.label.padEnd(32)} | ok=${String(r.ok).padStart(2)}/${String(r.calls).padEnd(2)} (${String(r.okRate).padStart(5)}%) | ` +
          `avg_attempts=${String(r.avgAttempts).padStart(4)} | avg_wall=${String(r.avgWallMs).padStart(6)}ms | errs=[${r.errors.join(",")}]`,
      );
    }
    console.log("");
  }
}

main().catch((err) => {
  console.error("RETRY EXPERIMENT FAILED:", err);
  process.exit(1);
});
