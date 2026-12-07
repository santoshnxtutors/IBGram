/**
 * A TURN connection test that a server can run without a browser.
 *
 * A TURN server only shows that it accepts a credential by granting a relay,
 * so this asks for one: an unauthenticated Allocate to learn the realm and the
 * nonce, the same Allocate signed with the long-term credential (RFC 5389
 * §15.4, RFC 5766 §6), then a Refresh with lifetime 0 that hands the relay
 * straight back. A reachability ping would pass for a credential that was
 * rotated last week, which is the one state somebody opens the hub to find.
 *
 * node:dgram, node:net and node:tls carry it, so there is no dependency. What
 * it cannot show is whether a STUDENT's network reaches the relay: a school
 * firewall that drops port 3478 looks fine from here, and the card says so.
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { lookup } from "node:dns/promises";
import { connect as connectTcp, isIP, type Socket } from "node:net";
import { connect as connectTls } from "node:tls";

const MAGIC_COOKIE = 0x2112a442;

/** Message type = method | class. Allocate and Refresh are all this needs. */
const ALLOCATE = 0x0003;
const REFRESH = 0x0004;
const SUCCESS = 0x0100;
const FAILURE = 0x0110;

const USERNAME = 0x0006;
const MESSAGE_INTEGRITY = 0x0008;
const ERROR_CODE = 0x0009;
const LIFETIME = 0x000d;
const REALM = 0x0014;
const NONCE = 0x0015;
const REQUESTED_TRANSPORT = 0x0019;

type Attribute = [type: number, value: Buffer];
type Reply = { type: number; attributes: Map<number, Buffer> };

export type TurnTarget = { url: string; host: string; port: number; transport: "udp" | "tcp" | "tls" };

/**
 * `turn:host[:port][?transport=udp|tcp]` or `turns:host[:port]` (RFC 7065).
 *
 * Null for anything else, including `turns:` over UDP. That is DTLS, which
 * this does not speak, and quietly trying plain UDP instead would test a
 * different listener from the one configured.
 */
export function parseTurnUrl(raw: string): TurnTarget | null {
  const url = raw.trim();
  const match = /^(turns?):(\[[0-9a-f:.]+\]|[^\s:?[\]]+)(?::(\d{1,5}))?(?:\?transport=(udp|tcp))?$/i.exec(url);
  if (!match) return null;
  const secure = match[1].toLowerCase() === "turns";
  const transport = match[4]?.toLowerCase();
  if (secure && transport === "udp") return null;
  const port = match[3] ? Number(match[3]) : secure ? 5349 : 3478;
  if (port < 1 || port > 65535) return null;
  return {
    url,
    host: match[2].replace(/^\[|\]$/g, ""),
    port,
    transport: secure ? "tls" : transport === "tcp" ? "tcp" : "udp",
  };
}

function encode(type: number, attributes: Attribute[], key?: Buffer): Buffer {
  const body = Buffer.concat(
    attributes.map(([attribute, value]) => {
      const head = Buffer.alloc(4);
      head.writeUInt16BE(attribute, 0);
      head.writeUInt16BE(value.length, 2);
      // Values pad to a 4-byte boundary; the length field does not count it.
      return Buffer.concat([head, value, Buffer.alloc((4 - (value.length % 4)) % 4)]);
    }),
  );
  const header = Buffer.alloc(20);
  header.writeUInt16BE(type, 0);
  // With a key, the length already counts the 24-byte MESSAGE-INTEGRITY
  // appended below: RFC 5389 §15.4 signs the header in its final form, and a
  // length that leaves it out produces a signature every real server rejects.
  header.writeUInt16BE(body.length + (key ? 24 : 0), 2);
  header.writeUInt32BE(MAGIC_COOKIE, 4);
  randomBytes(12).copy(header, 8);
  const message = Buffer.concat([header, body]);
  if (!key) return message;
  const integrity = Buffer.alloc(4);
  integrity.writeUInt16BE(MESSAGE_INTEGRITY, 0);
  integrity.writeUInt16BE(20, 2);
  return Buffer.concat([message, integrity, createHmac("sha1", key).update(message).digest()]);
}

function decode(message: Buffer): Reply {
  const attributes = new Map<number, Buffer>();
  const end = Math.min(message.length, 20 + message.readUInt16BE(2));
  for (let at = 20; at + 4 <= end; ) {
    const length = message.readUInt16BE(at + 2);
    attributes.set(message.readUInt16BE(at), message.subarray(at + 4, at + 4 + length));
    at += 4 + length + ((4 - (length % 4)) % 4);
  }
  return { type: message.readUInt16BE(0), attributes };
}

function errorOf(reply: Reply): { code: number; reason: string } | null {
  const value = reply.attributes.get(ERROR_CODE);
  if (!value || value.length < 4) return null;
  // Class in the low three bits of byte 2, number in byte 3 (RFC 5389 §15.6).
  return { code: (value[2] & 0x07) * 100 + value[3], reason: value.subarray(4).toString("utf8").trim() };
}

class TurnTimeout extends Error {}

/**
 * One request in flight at a time, matched to its answer by transaction id.
 *
 * UDP loses packets, so a UDP request is sent again every half second until it
 * is answered or the deadline passes, as RFC 5389 §7.2.1 does. A stream does
 * its own retransmission and is written once.
 */
function makeLink(write: (message: Buffer) => void, close: () => void, deadline: number, resend: boolean) {
  let pending: { id: Buffer; settle: (outcome: Buffer | Error) => void } | null = null;
  return {
    deliver(message: Buffer) {
      if (pending && message.length >= 20 && message.subarray(8, 20).equals(pending.id)) pending.settle(message);
    },
    fail(error: Error) {
      pending?.settle(error);
    },
    send(message: Buffer): Promise<Reply> {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => pending?.settle(new TurnTimeout()), Math.max(0, deadline - Date.now()));
        const again = resend ? setInterval(() => write(message), 500) : undefined;
        pending = {
          id: message.subarray(8, 20),
          settle(outcome) {
            clearTimeout(timer);
            clearInterval(again);
            pending = null;
            if (outcome instanceof Error) reject(outcome);
            else resolve(decode(outcome));
          },
        };
        write(message);
      });
    },
    close,
  };
}

type Link = ReturnType<typeof makeLink>;

async function openUdp(target: TurnTarget, deadline: number): Promise<Link> {
  const { address, family } = await lookup(target.host);
  const socket = createSocket(family === 6 ? "udp6" : "udp4");
  const link = makeLink((message) => socket.send(message, target.port, address), () => socket.close(), deadline, true);
  socket.on("message", (message) => link.deliver(message));
  // An 'error' event with no listener throws, and what it would take down is
  // the server process, not this test.
  socket.on("error", (error) => link.fail(error));
  return link;
}

function openStream(target: TurnTarget, deadline: number): Promise<Link> {
  return new Promise((resolve, reject) => {
    const tls = target.transport === "tls";
    const socket: Socket = tls
      ? connectTls({ host: target.host, port: target.port, servername: isIP(target.host) ? undefined : target.host })
      : connectTcp({ host: target.host, port: target.port });
    const link = makeLink((message) => socket.write(message), () => socket.destroy(), deadline, false);

    // A stream has no message boundaries of its own. Each STUN header says how
    // long its message is, so a reply split across packets is put back
    // together here, and two replies in one packet are told apart.
    let buffered = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      while (buffered.length >= 20 && buffered.length >= 20 + buffered.readUInt16BE(2)) {
        const end = 20 + buffered.readUInt16BE(2);
        link.deliver(buffered.subarray(0, end));
        buffered = buffered.subarray(end);
      }
    });

    const timer = setTimeout(() => {
      socket.destroy();
      reject(new TurnTimeout());
    }, Math.max(0, deadline - Date.now()));
    socket.once(tls ? "secureConnect" : "connect", () => {
      clearTimeout(timer);
      resolve(link);
    });
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
      link.fail(error);
    });
    socket.on("close", () => link.fail(new Error("the relay closed the connection")));
  });
}

async function allocate(link: Link, username: string, credential: string): Promise<{ ok: boolean; said: string }> {
  // A relay for UDP (protocol 17), which is what WebRTC media asks for.
  const relay: Attribute = [REQUESTED_TRANSPORT, Buffer.from([17, 0, 0, 0])];
  let auth: Attribute[] = [];
  let key: Buffer | undefined;

  let reply = await link.send(encode(ALLOCATE, [relay]));
  if (reply.type === (ALLOCATE | FAILURE) && errorOf(reply)?.code === 401) {
    const realm = reply.attributes.get(REALM);
    const nonce = reply.attributes.get(NONCE);
    if (!realm || !nonce) {
      return { ok: false, said: "asked for a credential without sending the realm and nonce to sign it with" };
    }
    key = createHash("md5").update(`${username}:${realm.toString("utf8")}:${credential}`).digest();
    auth = [[USERNAME, Buffer.from(username, "utf8")], [REALM, realm], [NONCE, nonce]];
    reply = await link.send(encode(ALLOCATE, [relay, ...auth], key));
  }

  if (reply.type === (ALLOCATE | SUCCESS)) {
    // Hand the relay straight back. A connection test leaves nothing running.
    await link.send(encode(REFRESH, [[LIFETIME, Buffer.alloc(4)], ...auth], key)).catch(() => undefined);
    return key
      ? { ok: true, said: "accepted the credential and granted a relay" }
      : { ok: false, said: "granted a relay without asking for any credential, so it is an open relay anybody can use" };
  }

  const error = errorOf(reply);
  if (error?.code === 401) return { ok: false, said: "rejected the username or credential (401)" };
  if (error) return { ok: false, said: `refused the relay: ${error.code}${error.reason ? ` ${error.reason}` : ""}` };
  return { ok: false, said: "answered with something that is not a TURN reply" };
}

function failure(error: unknown, timeoutMs: number): string {
  if (error instanceof TurnTimeout) {
    return `did not answer within ${timeoutMs / 1000} seconds. Over UDP that is also exactly what a firewall dropping the packets looks like`;
  }
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "does not resolve: there is no such host";
  if (code === "ECONNREFUSED") return "refused the connection: nothing is listening on that port";
  return `failed: ${error instanceof Error ? error.message : String(error)}`;
}

/**
 * Test every configured URL, in parallel, against one deadline.
 *
 * Every URL rather than the first: the `turns:` listener on 443 is the one a
 * firewalled student falls back to, and its certificate expiring is exactly
 * the failure that a UDP-only check would report as healthy.
 */
export async function checkTurn(
  urls: string,
  username: string,
  credential: string,
  timeoutMs: number,
): Promise<{ ok: boolean; message: string }> {
  const list = urls.split(/[\s,]+/).filter(Boolean);
  if (list.length === 0) return { ok: false, message: "No TURN URL is set, so there was nothing to test." };
  const deadline = Date.now() + timeoutMs;

  const results = await Promise.all(
    list.map(async (url) => {
      const target = parseTurnUrl(url);
      if (!target) {
        return {
          ok: false,
          line: `${url} is not a TURN URL this test can use: it must look like turn:host:3478 or turns:host:5349.`,
        };
      }
      let link: Link | undefined;
      try {
        link = target.transport === "udp" ? await openUdp(target, deadline) : await openStream(target, deadline);
        const { ok, said } = await allocate(link, username, credential);
        return { ok, line: `${url} ${said}.` };
      } catch (error) {
        return { ok: false, line: `${url} ${failure(error, timeoutMs)}.` };
      } finally {
        link?.close();
      }
    }),
  );

  return { ok: results.every((result) => result.ok), message: results.map((result) => result.line).join(" ") };
}
