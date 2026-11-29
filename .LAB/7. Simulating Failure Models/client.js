"use strict";
const http = require("http");

// One round of calls = one call per node.
// Runs N rounds so we get enough samples to see failure patterns.
const ROUNDS = parseInt(process.env.ROUNDS || "20", 10);
const TIMEOUT_MS = parseInt(process.env.TIMEOUT_MS || "1500", 10);
const ROUND_DELAY_MS = parseInt(process.env.ROUND_DELAY_MS || "250", 10);
const PROXY_HOST = process.env.PROXY_HOST || "toxiproxy";

const TARGETS = [
  { name: "node-1", host: PROXY_HOST, port: parseInt(process.env.NODE1_PORT || "30001", 10) },
  { name: "node-2", host: PROXY_HOST, port: parseInt(process.env.NODE2_PORT || "30002", 10) },
  { name: "node-3", host: PROXY_HOST, port: parseInt(process.env.NODE3_PORT || "30003", 10) },
];

const stats = {};
for (const t of TARGETS) stats[t.name] = { ok: 0, fail: 0, ok_rtts: [], fail_rtts: [] };

function callOne(target) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    // Guard against double-counting: calling req.destroy() after a timeout
    // also emits an 'error' event on the same request in Node.js.
    let settled = false;

    const finishOk = (rtt, body) => {
      if (settled) return;
      settled = true;
      stats[target.name].ok++;
      stats[target.name].ok_rtts.push(rtt);
      resolve({ ok: true, rtt, body });
    };

    const finishFail = (rtt, error) => {
      if (settled) return;
      settled = true;
      stats[target.name].fail++;
      stats[target.name].fail_rtts.push(rtt);
      resolve({ ok: false, rtt, error });
    };

    const req = http.request(
      {
        host: target.host,
        port: target.port,
        path: "/ping",
        method: "GET",
        timeout: TIMEOUT_MS,
        // Use a fresh TCP connection per call so listener toggles (enabled: false)
        // reliably surface as ECONNREFUSED and idle keep-alive sockets do not delay exit.
        agent: false,
      },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          const rtt = Date.now() - t0;
          if (res.statusCode >= 200 && res.statusCode < 300) {
            finishOk(rtt, data);
          } else {
            finishFail(rtt, `HTTP_${res.statusCode}`);
          }
        });
        res.on("error", (err) => {
          finishFail(Date.now() - t0, err.code || err.message);
        });
      },
    );

    req.on("timeout", () => {
      const rtt = Date.now() - t0;
      finishFail(rtt, "timeout");
      req.destroy();
    });

    req.on("error", (err) => {
      const rtt = Date.now() - t0;
      finishFail(rtt, err.code || err.message);
    });

    req.end();
  });
}

function summarize(arr) {
  if (!arr.length) return { avg: "-", max: "-" };
  const avg = (arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1);
  const max = Math.max(...arr);
  return { avg, max };
}

(async () => {
  console.log(
    `[client] starting ${ROUNDS} rounds, ${TIMEOUT_MS}ms timeout per call`,
  );

  for (let r = 0; r < ROUNDS; r++) {
    const results = await Promise.all(TARGETS.map(callOne));
    for (let i = 0; i < TARGETS.length; i++) {
      const t = TARGETS[i];
      const res = results[i];
      if (res.ok) {
        console.log(
          `round ${r + 1} ${t.name} OK rtt=${res.rtt}ms body=${res.body.slice(0, 60)}`,
        );
      } else {
        console.log(
          `round ${r + 1} ${t.name} FAIL rtt=${res.rtt}ms err=${res.error}`,
        );
      }
    }
    if (r < ROUNDS - 1 && ROUND_DELAY_MS > 0) {
      await new Promise((r2) => setTimeout(r2, ROUND_DELAY_MS));
    }
  }

  console.log("\n=== summary ===");
  for (const t of TARGETS) {
    const s = stats[t.name];
    const total = s.ok + s.fail;
    const rate = total === 0 ? "0.0" : ((s.ok / total) * 100).toFixed(1);
    const ok = summarize(s.ok_rtts);
    const fail = summarize(s.fail_rtts);
    console.log(
      `${t.name}: ${s.ok}/${total} ok (${rate}%) ` +
        `ok_avg_rtt=${ok.avg}ms ok_max_rtt=${ok.max}ms ` +
        `fail_avg_rtt=${fail.avg}ms fail_max_rtt=${fail.max}ms`,
    );
  }
})();
