// The one way out of a member's container: a connection this machine opens for it, to a host the team lists
// (team.json hosts) or the model's own API, or to a port of this machine the team lists. Judged by the name asked for,
// by where that name leads (a listed name that resolves to this network isn't outside), and by the name the TLS
// connection itself then asks for, so one listed host isn't a way to its neighbours on the same servers. Only on 443:
// plain HTTP names its host again in each request, and one server answers for many.
//
// What it can't do: tell what is sent to a host that's listed, nor read the host named inside TLS, once it's under way.
// A member can say anything it has read to a listed host, and to another its servers would pass that on to.
import { lookup as resolveName } from "node:dns/promises";
import { BlockList, connect, isIP, type Socket } from "node:net";
import type { Duplex } from "node:stream";

export const hostListed = (host: string, hosts: string[]): boolean => {
  const name = host.toLowerCase().replace(/\.$/, "");
  return hosts.some((listed) => (listed.startsWith("*.") ? name.endsWith(listed.slice(1)) && name.length > listed.length - 1 : name === listed));
};

// Every range that isn't the public internet: this machine, its networks, a cloud's metadata address, and the IPv6
// forms that carry an IPv4 one.
const PRIVATE = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const)
  PRIVATE.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
  ["::", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const)
  PRIVATE.addSubnet(net, bits, "ipv6");
export const privateAddress = (address: string): boolean => {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return PRIVATE.check(mapped, "ipv4");
  return PRIVATE.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
};

export class NotAllowed extends Error {}

export interface Ways {
  lookup?: (host: string) => Promise<string[]>;
  dial?: (address: string, port: number) => Promise<Socket>;
}
const addresses = async (host: string): Promise<string[]> => (await resolveName(host, { all: true })).map((found) => found.address);
const dialled = (address: string, port: number): Promise<Socket> =>
  new Promise((done, failed) => {
    const socket = connect({ host: address, port, timeout: 20_000 });
    socket.once("connect", () => {
      socket.setTimeout(0);
      done(socket);
    });
    socket.once("timeout", () => socket.destroy(new Error(`${address} didn't answer in 20 s`)));
    socket.once("error", failed);
  });

// A connection to a listed host, on 443.
export async function openHost(host: string, port: number, hosts: string[], { lookup = addresses, dial = dialled }: Ways = {}): Promise<Socket> {
  if (isIP(host.replace(/^\[|\]$/g, ""))) throw new NotAllowed(`${host} is an address; ask for a host by its name`);
  if (!hostListed(host, hosts)) throw new NotAllowed(`${host} isn't one of the hosts this team may reach (team.json hosts; the operator's to change)`);
  if (port !== 443) throw new NotAllowed(`${host}:${port}: only port 443 is open (HTTPS)`);
  const found = await lookup(host);
  const inner = found.find(privateAddress);
  if (inner) throw new NotAllowed(`${host} leads to ${inner}, which is on this machine's own network`);
  let last: Error = new Error(`${host} has no address`);
  // The addresses just judged, never the name again: it could lead elsewhere the second time.
  for (const address of found)
    try {
      return await dial(address, port);
    } catch (error) {
      last = error as Error;
    }
  throw last;
}

// The host a TLS connection asks for, from its first bytes (a ClientHello's server_name): null when it names none or
// isn't TLS, undefined while more bytes are needed.
export function askedFor(bytes: Buffer): string | null | undefined {
  // The handshake message, out of the records it may be split over.
  const parts: Buffer[] = [];
  let at = 0;
  let have = 0;
  let need = 4;
  while (have < need) {
    if (bytes.length < at + 5) return bytes.length && bytes[0] !== 22 ? null : undefined;
    if (bytes[at] !== 22) return null;
    const length = bytes.readUInt16BE(at + 3);
    if (!length || length > 16_640) return null;
    if (bytes.length < at + 5 + length) return undefined;
    parts.push(bytes.subarray(at + 5, at + 5 + length));
    have += length;
    at += 5 + length;
    if (need === 4 && have >= 4) {
      const head = Buffer.concat(parts);
      if (head[0] !== 1) return null;
      need = 4 + head.readUIntBE(1, 3);
      if (need > 65_536) return null;
    }
  }
  const hello = Buffer.concat(parts).subarray(0, need);
  try {
    let p = 4 + 2 + 32;
    p += 1 + hello.readUInt8(p);
    p += 2 + hello.readUInt16BE(p);
    p += 1 + hello.readUInt8(p);
    const end = p + 2 + hello.readUInt16BE(p);
    for (p += 2; p + 4 <= end;) {
      const type = hello.readUInt16BE(p);
      const length = hello.readUInt16BE(p + 2);
      if (type === 0 && hello.readUInt8(p + 6) === 0) return hello.toString("latin1", p + 9, p + 9 + hello.readUInt16BE(p + 7)).toLowerCase();
      p += 4 + length;
    }
  } catch {}
  return null;
}

// Joins a member's stream to the host it was let through to: nothing is passed on until the connection has asked, over
// TLS, for that same host. `tls` is null for a port of this machine, which is nobody else's.
export function join(member: Duplex, socket: Socket, tls: string | null): void {
  const end = (): void => {
    member.destroy();
    socket.destroy();
  };
  member.on("error", end).on("close", end);
  socket.on("error", end).on("close", () => member.end());
  if (tls === null) {
    member.pipe(socket);
    socket.pipe(member);
    return;
  }
  let first = Buffer.alloc(0);
  const judge = (chunk: Buffer): void => {
    first = Buffer.concat([first, chunk]);
    const asked = askedFor(first);
    if (asked === undefined && first.length < 131_072) return;
    member.off("data", judge);
    if (asked !== tls.toLowerCase().replace(/\.$/, "")) return end();
    member.pause();
    socket.write(first);
    member.pipe(socket);
    socket.pipe(member);
  };
  // It may have been stopped after what came before (broker.ts firstLine), and a listener alone doesn't start it again.
  member.on("data", judge).resume();
}
