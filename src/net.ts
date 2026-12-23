import { lookup } from "node:dns";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

const reserved = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  reserved.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [
  // "::", "::1" and the old "IPv4-compatible" form
  ["::", 96],
  // NAT64 (the embedded IPv4 address is not checked, so the whole range goes) and 6to4
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const)
  reserved.addSubnet(address, prefix, "ipv6");

export const isPrivateAddress = (address: string) => reserved.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");

// Local development only: `localhost` and loopback addresses, which may use http
export const isLocalHost = (host: string) => {
  const name = host.replace(/^\[|\]$/g, "").toLowerCase();
  return name === "localhost" || name === "::1" || /^127(\.\d{1,3}){3}$/.test(name);
};

export interface TransportOptions {
  timeoutMs?: number;
  maxBytes?: number;
  // Lets `http://localhost` and loopback addresses through. Never enable it in production.
  allowLocalhost?: boolean;
}

export interface OutgoingRequest {
  method: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
}

export interface IncomingResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export type Transport = (url: string, request: OutgoingRequest) => Promise<IncomingResponse>;

// Checked at connection time, so a name cannot resolve to another address between the check and the call
const publicLookup: LookupFunction = (host, options, callback) => {
  lookup(host, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "");
    if (addresses.some((a) => isPrivateAddress(a.address))) return callback(new Error(`${host} resolves to a private address`), "");
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};

// HTTPS to public addresses only (http to localhost with `allowLocalhost`), no redirect followed, bounded in time and size
export function httpsTransport({ timeoutMs = 10_000, maxBytes = 5 * 1024 * 1024, allowLocalhost = false }: TransportOptions = {}): Transport {
  return (url, outgoing) =>
    new Promise((resolve, reject) => {
      const target = new URL(url);
      const host = target.hostname.replace(/^\[|\]$/g, "");
      const local = allowLocalhost && isLocalHost(host);
      if (target.protocol !== "https:" && !(local && target.protocol === "http:")) return reject(new Error("Only https is allowed"));
      if (!local && isIP(host) && isPrivateAddress(host)) return reject(new Error(`${host} is a private address`));
      const req = (target.protocol === "http:" ? httpRequest : httpsRequest)(
        target,
        { method: outgoing.method, headers: outgoing.headers, ...(local ? {} : { lookup: publicLookup }), signal: AbortSignal.timeout(timeoutMs) },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxBytes) req.destroy(new Error("Response too large"));
            else chunks.push(chunk);
          });
          res.on("error", reject);
          res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
        },
      );
      req.on("error", reject);
      req.end(outgoing.body);
    });
}
