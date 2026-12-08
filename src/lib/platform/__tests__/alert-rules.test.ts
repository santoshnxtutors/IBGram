import { describe, expect, it } from "vitest";

import { ALERT_KINDS, evaluateAlerts, MAX_FIRING, openKeyOf, type AlertReadings } from "../alert-rules";

const UNREADABLE: AlertReadings = {
  postgres: null,
  processes: null,
  traffic: null,
  email: null,
  disk: null,
  certificates: null,
  deploy: null,
  webhooks: null,
  emailQueue: null,
};

const HEALTHY: AlertReadings = {
  postgres: { serverTotal: 40, maxConnections: 100 },
  processes: [{ name: "ibgram-nextjs", looping: false, restarts: 2, unstableRestarts: 0 }],
  traffic: { parsed: 1000, fiveXx: 3 },
  email: { sent: 500, bounced: 5, complained: 0 },
  disk: { disk: { mount: "/", usedPercent: 60 } },
  certificates: [{ domain: "ibgram.com", daysLeft: 60, error: null }],
  deploy: { run: { id: 1, conclusion: "success", sha: "abc1234", url: "https://github.com/x" } },
  webhooks: [],
  emailQueue: { stuck: 0 },
};

describe("evaluateAlerts", () => {
  it("raises nothing and evaluates everything on a healthy box", () => {
    const { firing, evaluated, truncated } = evaluateAlerts(HEALTHY);
    expect(firing).toEqual([]);
    expect([...evaluated].sort()).toEqual([...ALERT_KINDS].sort());
    expect(truncated).toBe(false);
  });

  it("evaluates nothing it could not read — an unreadable check is not a healthy one", () => {
    const { firing, evaluated } = evaluateAlerts(UNREADABLE);
    expect(firing).toEqual([]);
    expect(evaluated.size).toBe(0);
  });

  it("fires each check at its threshold, with severity", () => {
    const { firing } = evaluateAlerts({
      postgres: { serverTotal: 91, maxConnections: 100 },
      processes: [
        { name: "ibgram-nextjs", looping: true, restarts: 12, unstableRestarts: 4 },
        { name: "ibgram-backend", looping: false, restarts: 0, unstableRestarts: 0 },
      ],
      traffic: { parsed: 200, fiveXx: 12 },
      email: { sent: 90, bounced: 5, complained: 0 },
      disk: { disk: { mount: "/", usedPercent: 86 } },
      certificates: [
        { domain: "ibgram.com", daysLeft: 2, error: null },
        { domain: "www.ibgram.com", daysLeft: 20, error: null },
        { domain: "api.ibgram.com", daysLeft: null, error: "ENOENT" },
      ],
      deploy: { run: { id: 9, conclusion: "failure", sha: "def5678", url: "https://github.com/run/9" } },
      webhooks: [{ source: "razorpay", failed: 2 }],
      emailQueue: { stuck: 7 },
    });

    const byKey = Object.fromEntries(firing.map((alert) => [openKeyOf(alert), alert.severity]));
    expect(byKey).toEqual({
      "pg_connections:": "critical",
      "pm2_restart_loop:ibgram-nextjs": "critical",
      "http_5xx:": "warn",
      "ses_reputation:bounce": "critical",
      "disk_full:/": "warn",
      "tls_expiry:ibgram.com": "critical",
      "tls_expiry:api.ibgram.com": "warn",
      "deploy_failed:": "critical",
      "webhook_failed:razorpay": "critical",
      "email_queue_stuck:": "warn",
    });
  });

  it("does not fire on the boundary or on too little traffic", () => {
    const { firing } = evaluateAlerts({
      ...HEALTHY,
      postgres: { serverTotal: 80, maxConnections: 100 },
      traffic: { parsed: 30, fiveXx: 30 },
      email: { sent: 10, bounced: 5, complained: 1 },
      disk: { disk: { mount: "/", usedPercent: 85 } },
      certificates: [{ domain: "ibgram.com", daysLeft: 15, error: null }],
      deploy: { run: { id: 2, conclusion: "cancelled", sha: "aaa", url: "u" } },
      emailQueue: { stuck: 4 },
    });
    expect(firing).toEqual([]);
  });

  it("says when it had to cut the list, so the sweep resolves nothing on that pass", () => {
    const certificates = Array.from({ length: MAX_FIRING + 5 }, (_, index) => ({
      domain: `d${index}.example`,
      daysLeft: 1,
      error: null,
    }));
    const { firing, truncated } = evaluateAlerts({ ...HEALTHY, certificates });
    expect(firing).toHaveLength(MAX_FIRING);
    expect(truncated).toBe(true);
  });
});
