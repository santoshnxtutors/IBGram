/**
 * @vitest-environment node
 *
 * Real sockets on 127.0.0.1. The probe only ever runs in Node, and jsdom has
 * nothing to add to a UDP exchange.
 */
import { createHash, createHmac } from "node:crypto";
import { createSocket } from "node:dgram";
import { createServer, type AddressInfo, type Socket } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { checkTurn, parseTurnUrl } from "./turn";

/**
 * The TURN connection test, against a fake relay on localhost.
 *
 * What these tests protect is the badge. A TURN probe that turns green for a
 * wrong credential is worse than having none: it tells an operator the relay
 * for firewalled students is fine on the day it is not, and the only other
 * symptom is roughly one student in five quietly failing to connect.
 *
 * The fake relay checks MESSAGE-INTEGRITY with its own arithmetic, written from
 * RFC 5389 §15.4 rather than imported from `turn.ts`. A signing mistake shared
 * by the client and the check would pass every test here and fail against
 * every real TURN server, so the two are deliberately separate code.
 */

const USERNAME = "ibgram-classroom";
const PASSWORD = "correct-horse-battery-staple";
const REALM = "turn.ibgram.test";
const NONCE = "f//499k954d6OL34oL9FSTvy64sA";

const ALLOCATE = 0x0003;
const REFRESH = 0x0004;

type Seen = { method: number; signed: boolean; lifetime?: number };

/** The relay's half of the protocol, kept apart from the client's on purpose. */
function attributesOf(message: Buffer): Map<number, Buffer> {
  const out = new Map<number, Buffer>();
  for (let at = 20; at + 4 <= message.length; ) {
    const length = message.readUInt16BE(at + 2);
    out.set(message.readUInt16BE(at), message.subarray(at + 4, at + 4 + length));
    at += 4 + Math.ceil(length / 4) * 4;
  }
  return out;
}

function answer(request: Buffer, type: number, attributes: Array<[number, Buffer]> = []): Buffer {
  const body = Buffer.concat(
    attributes.map(([attribute, value]) => {
      const head = Buffer.alloc(4);
      head.writeUInt16BE(attribute, 0);
      head.writeUInt16BE(value.length, 2);
      return Buffer.concat([head, value, Buffer.alloc(Math.ceil(value.length / 4) * 4 - value.length)]);
    }),
  );
  // Same magic cookie and transaction id as the request: that is how the
  // client knows which question this answers.
  const header = Buffer.from(request.subarray(0, 20));
  header.writeUInt16BE(type, 0);
  header.writeUInt16BE(body.length, 2);
  return Buffer.concat([header, body]);
}

/** RFC 5389 §15.4 from the relay's side: is this request signed with `password`? */
function signedWith(request: Buffer, password: string): boolean {
  const integrity = request.subarray(request.length - 24);
  if (integrity.readUInt16BE(0) !== 0x0008) return false;
  // The length in the signed header must already count MESSAGE-INTEGRITY.
  if (request.readUInt16BE(2) !== request.length - 20) return false;
  const username = attributesOf(request).get(0x0006)?.toString("utf8") ?? "";
  const key = createHash("md5").update(`${username}:${REALM}:${password}`).digest();
  const expected = createHmac("sha1", key).update(request.subarray(0, request.length - 24)).digest();
  return expected.equals(integrity.subarray(4));
}

/** What a coturn-like relay says to one request. `password: null` is an open relay. */
function relay(request: Buffer, password: string | null, seen: Seen[]): Buffer {
  const method = request.readUInt16BE(0);
  const attributes = attributesOf(request);
  const signed = attributes.has(0x0008);
  seen.push({ method, signed, lifetime: attributes.get(0x000d)?.readUInt32BE(0) });
  if (password !== null && (!signed || !signedWith(request, password))) {
    return answer(request, method | 0x0110, [
      [0x0009, Buffer.concat([Buffer.from([0, 0, 4, 1]), Buffer.from("Unauthorized")])],
      [0x0014, Buffer.from(REALM)],
      [0x0015, Buffer.from(NONCE)],
    ]);
  }
  return answer(request, method | 0x0100);
}

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function udpRelay(password: string | null): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const socket = createSocket("udp4");
  socket.on("message", (request, from) => socket.send(relay(request, password, seen), from.port, from.address));
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", () => resolve()));
  closers.push(() => new Promise<void>((resolve) => socket.close(() => resolve())));
  return { url: `turn:127.0.0.1:${socket.address().port}`, seen };
}

/** A relay over TCP that splits every reply inside its header. */
async function tcpRelay(password: string): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const connections = new Set<Socket>();
  const server = createServer((connection) => {
    connections.add(connection);
    connection.on("error", () => undefined);
    let buffered = Buffer.alloc(0);
    connection.on("data", (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      while (buffered.length >= 20 && buffered.length >= 20 + buffered.readUInt16BE(2)) {
        const end = 20 + buffered.readUInt16BE(2);
        const reply = relay(buffered.subarray(0, end), password, seen);
        buffered = buffered.subarray(end);
        connection.write(reply.subarray(0, 7));
        setTimeout(() => connection.write(reply.subarray(7)), 25);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        for (const connection of connections) connection.destroy();
        server.close(() => resolve());
      }),
  );
  return { url: `turn:127.0.0.1:${(server.address() as AddressInfo).port}?transport=tcp`, seen };
}

/** A port that was free a moment ago, so nothing answers on it. */
async function silentUrl(): Promise<string> {
  const socket = createSocket("udp4");
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", () => resolve()));
  const { port } = socket.address();
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  return `turn:127.0.0.1:${port}`;
}

describe("checkTurn", () => {
  it("passes a relay that accepts the credential, then hands the relay back", async () => {
    const { url, seen } = await udpRelay(PASSWORD);

    const result = await checkTurn(url, USERNAME, PASSWORD, 3000);

    expect(result.ok, result.message).toBe(true);
    // The challenge, the signed Allocate, then the release: a signed Refresh
    // asking for a lifetime of zero. A test that left its relay running would
    // hold a port on the production TURN server for ten minutes per click.
    expect(seen.map(({ method, signed }) => [method, signed])).toEqual([
      [ALLOCATE, false],
      [ALLOCATE, true],
      [REFRESH, true],
    ]);
    expect(seen[2].lifetime).toBe(0);
  });

  it("fails a wrong credential, and says it is the credential rather than the server", async () => {
    const { url } = await udpRelay(PASSWORD);

    const result = await checkTurn(url, USERNAME, "last-weeks-password", 3000);

    expect(result.ok).toBe(false);
    expect(result.message).toContain("rejected the username or credential");
  });

  it("fails a relay that never asks for a credential", async () => {
    // An open relay "works", and it is also a free proxy for anybody who finds
    // it. Green is the wrong colour for that.
    const { url } = await udpRelay(null);

    const result = await checkTurn(url, USERNAME, PASSWORD, 3000);

    expect(result.ok).toBe(false);
    expect(result.message).toContain("open relay");
  });

  it("reports silence as silence, inside the deadline", async () => {
    // A firewall dropping UDP looks exactly like this, so it has to end in a
    // sentence rather than a probe that hangs the admin page.
    const url = await silentUrl();
    const started = Date.now();

    const result = await checkTurn(url, USERNAME, PASSWORD, 800);

    expect(result.ok).toBe(false);
    expect(result.message).toContain("did not answer within 0.8 seconds");
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("puts a TCP reply that arrives in pieces back together", async () => {
    // A stream has no message boundaries. Reading each chunk as a whole message
    // works on localhost on a good day and fails on a real network.
    const { url, seen } = await tcpRelay(PASSWORD);

    const result = await checkTurn(url, USERNAME, PASSWORD, 3000);

    expect(result.ok, result.message).toBe(true);
    expect(seen).toHaveLength(3);
  });

  it("tests every URL, and one dead URL fails the whole check", async () => {
    // The turns: listener on 443 is the one a firewalled student falls back to.
    // A check that stopped at the first healthy URL would never see it die.
    const good = await udpRelay(PASSWORD);
    const dead = await silentUrl();

    const result = await checkTurn(`${good.url}, ${dead}`, USERNAME, PASSWORD, 800);

    expect(result.ok).toBe(false);
    expect(result.message).toContain(`${good.url} accepted the credential`);
    expect(result.message).toContain(`${dead} did not answer`);
  });

  it("says so, rather than guessing, for a URL it cannot read", async () => {
    const result = await checkTurn("stun:turn.ibgram.com", USERNAME, PASSWORD, 800);

    expect(result.ok).toBe(false);
    expect(result.message).toContain("is not a TURN URL");
  });
});

describe("parseTurnUrl", () => {
  it.each([
    ["turn:turn.ibgram.com", { host: "turn.ibgram.com", port: 3478, transport: "udp" }],
    ["turn:turn.ibgram.com:443?transport=tcp", { host: "turn.ibgram.com", port: 443, transport: "tcp" }],
    ["turns:turn.ibgram.com", { host: "turn.ibgram.com", port: 5349, transport: "tls" }],
    ["turns:turn.ibgram.com:443?transport=tcp", { host: "turn.ibgram.com", port: 443, transport: "tls" }],
    ["turn:[2001:db8::1]:3478", { host: "2001:db8::1", port: 3478, transport: "udp" }],
  ])("reads %s with RFC 7065's defaults", (url, expected) => {
    expect(parseTurnUrl(url)).toMatchObject(expected);
  });

  // turns: over UDP is DTLS, which this test does not speak. Trying plain UDP
  // instead would check a different listener from the one configured.
  it.each([
    "turns:turn.ibgram.com?transport=udp",
    "stun:turn.ibgram.com",
    "https://turn.ibgram.com",
    "turn:",
    "turn:turn.ibgram.com:99999",
  ])("refuses %s", (url) => {
    expect(parseTurnUrl(url)).toBeNull();
  });
});
