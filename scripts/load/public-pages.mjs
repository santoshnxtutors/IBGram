#!/usr/bin/env node
/**
 * Stepped load test for public pages. No dependencies (Node 20+ fetch).
 *
 *   node scripts/load/public-pages.mjs https://ibgram.com --steps 10,25,50 --seconds 30
 *
 * Each step holds N concurrent virtual users for --seconds, each looping over
 * the paths. Stops early when a step's error rate passes --max-errors (default
 * 1%) or its p95 passes --max-p95 ms (default 3000), so it never keeps pushing
 * a site that is already struggling. Prints one line per step.
 *
 * Measures what it measures: requests through the public edge, from this
 * machine's network. It is not a capacity proof for logged-in or Studio load.
 */

const args = process.argv.slice(2);
const base = (args.find((a) => /^https?:\/\//.test(a)) ?? "http://localhost:3000").replace(/\/$/, "");
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const steps = flag("steps", "10,25,50").split(",").map(Number).filter((n) => n > 0);
const seconds = Number(flag("seconds", "30"));
const maxErrors = Number(flag("max-errors", "0.01"));
const maxP95 = Number(flag("max-p95", "3000"));
const paths = flag("paths", "/,/tutors/,/ib-tutor-in-gurgaon/,/blog/,/igcse/,/usa/").split(",");

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

async function step(users) {
  const until = Date.now() + seconds * 1000;
  const latencies = [];
  const statuses = new Map();
  let errors = 0;
  let bytes = 0;

  async function user(offset) {
    let i = offset;
    while (Date.now() < until) {
      const url = base + paths[i++ % paths.length];
      const started = performance.now();
      try {
        const response = await fetch(url, { headers: { "user-agent": "ibgram-loadtest/1" }, redirect: "manual" });
        const body = await response.arrayBuffer();
        bytes += body.byteLength;
        statuses.set(response.status, (statuses.get(response.status) ?? 0) + 1);
        if (response.status >= 500 || response.status === 429) errors++;
      } catch {
        errors++;
        statuses.set("net", (statuses.get("net") ?? 0) + 1);
      }
      latencies.push(performance.now() - started);
    }
  }

  await Promise.all(Array.from({ length: users }, (_, n) => user(n)));
  latencies.sort((a, b) => a - b);
  const total = latencies.length;
  return {
    users,
    requests: total,
    rps: +(total / seconds).toFixed(1),
    p50: Math.round(percentile(latencies, 50)),
    p95: Math.round(percentile(latencies, 95)),
    p99: Math.round(percentile(latencies, 99)),
    errorRate: total ? +(errors / total).toFixed(4) : 1,
    mbPerSec: +((bytes / seconds) / 1e6).toFixed(2),
    statuses: Object.fromEntries(statuses),
  };
}

console.log(`base=${base} steps=${steps.join(",")} hold=${seconds}s paths=${paths.length}`);
for (const users of steps) {
  const result = await step(users);
  console.log(JSON.stringify(result));
  if (result.errorRate > maxErrors || result.p95 > maxP95) {
    console.log(`stopped: step ${users} passed a limit (errors ${result.errorRate} > ${maxErrors} or p95 ${result.p95}ms > ${maxP95}ms)`);
    break;
  }
}
