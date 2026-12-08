/**
 * What a participant's own WebRTC stats say about their line: whether media
 * went through a TURN relay, and how many packets were lost on the way in.
 *
 * LiveKit's server API carries neither (`health.ts` explains), so the browser
 * reads them from `getStats()` and sends them with its connection grade.
 * Pure: the browser half hands in the reports, the server half validates what
 * arrives with `networkReportSchema`.
 */

import { z } from "zod";

/** `RTCStatsReport` as far as this reads it: a map-like of stats objects. */
export type StatsReportLike = { forEach(callback: (stat: unknown) => void): void };

export type NetworkReading = {
  /** The selected candidate pair's local side is a TURN relay. Null when no pair was found. */
  relayed: boolean | null;
  packetsLost: number;
  packetsReceived: number;
};

export type NetworkReport = { relayed: boolean | null; packetLossPercent: number | null };

type Stat = Record<string, unknown> & { id?: unknown; type?: unknown };

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

/**
 * Fold one or more stats reports (one per track) into one reading.
 *
 * The path: the transport's `selectedCandidatePairId`, or — Firefox has no
 * such field — the candidate pair marked `selected`, or nominated and
 * succeeded. Any relayed path counts as relayed. The loss: every inbound RTP
 * stream's `packetsLost` and `packetsReceived`, summed — what this person
 * received, which is what the class looked and sounded like to them.
 */
export function readNetwork(reports: readonly StatsReportLike[]): NetworkReading {
  const byId = new Map<string, Stat>();
  const all: Stat[] = [];
  for (const report of reports) {
    report.forEach((raw) => {
      if (!raw || typeof raw !== "object") return;
      const stat = raw as Stat;
      all.push(stat);
      if (typeof stat.id === "string") byId.set(stat.id, stat);
    });
  }

  const pairs = new Set<Stat>();
  for (const stat of all) {
    if (stat.type === "transport" && typeof stat.selectedCandidatePairId === "string") {
      const pair = byId.get(stat.selectedCandidatePairId);
      if (pair) pairs.add(pair);
    }
  }
  if (pairs.size === 0) {
    for (const stat of all) {
      if (stat.type === "candidate-pair" && (stat.selected === true || (stat.nominated === true && stat.state === "succeeded"))) {
        pairs.add(stat);
      }
    }
  }

  let relayed: boolean | null = null;
  for (const pair of pairs) {
    const local = typeof pair.localCandidateId === "string" ? byId.get(pair.localCandidateId) : undefined;
    if (typeof local?.candidateType !== "string") continue;
    relayed = relayed === true || local.candidateType === "relay";
  }

  let packetsLost = 0;
  let packetsReceived = 0;
  for (const stat of all) {
    if (stat.type !== "inbound-rtp") continue;
    packetsLost += count(stat.packetsLost);
    packetsReceived += count(stat.packetsReceived);
  }

  return { relayed, packetsLost, packetsReceived };
}

/** The reading as it is reported: loss as a percentage of packets expected, to one decimal. */
export function networkReport(reading: NetworkReading): NetworkReport {
  const expected = reading.packetsLost + reading.packetsReceived;
  return {
    relayed: reading.relayed,
    packetLossPercent: expected > 0 ? Math.round((reading.packetsLost / expected) * 1000) / 10 : null,
  };
}

/**
 * Read every track's stats and fold them. Null when there was nothing to
 * read (no tracks yet), so the caller sends the grade alone. Never rejects: a
 * stats call failing must not lose the grade it travels with.
 */
export async function sampleNetwork(
  tracks: Iterable<{ getRTCStatsReport(): Promise<StatsReportLike | undefined> } | undefined>,
): Promise<NetworkReport | null> {
  const reports: StatsReportLike[] = [];
  for (const track of tracks) {
    if (!track) continue;
    try {
      const report = await track.getRTCStatsReport();
      if (report) reports.push(report);
    } catch {
      // A track that ended mid-read; the others still count.
    }
  }
  if (reports.length === 0) return null;
  const report = networkReport(readNetwork(reports));
  return report.relayed === null && report.packetLossPercent === null ? null : report;
}

/** What a browser may claim. It reaches two columns, so it is closed and bounded. */
export const networkReportSchema = z.object({
  relayed: z.boolean({ message: "relayed must be true, false or null." }).nullable(),
  packetLossPercent: z
    .number({ message: "packetLossPercent must be a number or null." })
    .min(0, { message: "packetLossPercent cannot be below 0." })
    .max(100, { message: "packetLossPercent cannot be above 100." })
    .nullable(),
});
