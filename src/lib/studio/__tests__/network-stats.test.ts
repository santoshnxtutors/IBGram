import { describe, expect, it } from "vitest";

import { networkReport, networkReportSchema, readNetwork, sampleNetwork } from "../network-stats";

/**
 * A browser's own WebRTC stats, read for the two figures the SFU cannot give:
 * whether media went through a TURN relay, and how much incoming was lost.
 * Shaped like real `RTCStatsReport`s from Chrome and Firefox.
 */

const report = (...stats: Array<Record<string, unknown>>) => new Map(stats.map((stat) => [String(stat.id), stat]));

const chrome = (candidateType: string) =>
  report(
    { id: "T01", type: "transport", selectedCandidatePairId: "CP1" },
    { id: "CP1", type: "candidate-pair", localCandidateId: "L1", remoteCandidateId: "R1", state: "succeeded", nominated: true },
    { id: "CP2", type: "candidate-pair", localCandidateId: "L2", remoteCandidateId: "R1", state: "failed" },
    { id: "L1", type: "local-candidate", candidateType },
    { id: "L2", type: "local-candidate", candidateType: candidateType === "relay" ? "host" : "relay" },
    { id: "IN1", type: "inbound-rtp", kind: "video", packetsLost: 30, packetsReceived: 970 },
    { id: "IN2", type: "inbound-rtp", kind: "audio", packetsLost: 0, packetsReceived: 1000 },
  );

describe("readNetwork", () => {
  it("follows the transport's selected pair to its local candidate, not any relay candidate that exists", () => {
    expect(readNetwork([chrome("relay")]).relayed).toBe(true);
    expect(readNetwork([chrome("srflx")]).relayed).toBe(false);
  });

  it("finds the path in Firefox's shape too, where the pair is marked selected", () => {
    const firefox = report(
      { id: "p1", type: "candidate-pair", localCandidateId: "c1", selected: true, state: "succeeded" },
      { id: "c1", type: "local-candidate", candidateType: "relay" },
    );
    expect(readNetwork([firefox]).relayed).toBe(true);
  });

  it("sums incoming loss across every stream and track", () => {
    const reading = readNetwork([chrome("host"), report({ id: "IN3", type: "inbound-rtp", packetsLost: 10, packetsReceived: 990 })]);
    expect(reading).toEqual({ relayed: false, packetsLost: 40, packetsReceived: 2960 });
  });

  it("says unknown, not direct, when no candidate pair is in the report", () => {
    expect(readNetwork([report({ id: "IN1", type: "inbound-rtp", packetsLost: 1, packetsReceived: 99 })]).relayed).toBeNull();
  });
});

describe("networkReport", () => {
  it("gives loss as a share of packets expected, to one decimal, and none with no packets", () => {
    expect(networkReport({ relayed: true, packetsLost: 30, packetsReceived: 1970 })).toEqual({ relayed: true, packetLossPercent: 1.5 });
    expect(networkReport({ relayed: null, packetsLost: 0, packetsReceived: 0 }).packetLossPercent).toBeNull();
  });
});

describe("sampleNetwork", () => {
  it("reads every track, skipping one whose stats call fails", async () => {
    const sample = await sampleNetwork([
      undefined,
      { getRTCStatsReport: async () => chrome("relay") },
      {
        getRTCStatsReport: async () => {
          throw new Error("track ended");
        },
      },
    ]);
    expect(sample).toEqual({ relayed: true, packetLossPercent: 1.5 });
  });

  it("has nothing to send before any track exists", async () => {
    expect(await sampleNetwork([])).toBeNull();
    expect(await sampleNetwork([{ getRTCStatsReport: async () => undefined }])).toBeNull();
  });
});

describe("networkReportSchema", () => {
  it("takes a real reading and refuses anything that is not one", () => {
    expect(networkReportSchema.safeParse({ relayed: false, packetLossPercent: 2.5 }).success).toBe(true);
    expect(networkReportSchema.safeParse({ relayed: null, packetLossPercent: null }).success).toBe(true);
    for (const bad of [{ relayed: "yes", packetLossPercent: 1 }, { relayed: true, packetLossPercent: 101 }, { relayed: true, packetLossPercent: -1 }, { relayed: true, packetLossPercent: Number.POSITIVE_INFINITY }, null]) {
      expect(networkReportSchema.safeParse(bad).success).toBe(false);
    }
  });
});
