import { httpsTransport, isLocalHost, type Transport } from "./net.ts";
import { discovery, type Discovery } from "./schemas.ts";

const TTL_MS = 60 * 60 * 1000;
const REFRESH_MS = 5 * 60 * 1000;
// How long the last document read stays usable while its origin cannot be read
const STALE_MS = 24 * 60 * 60 * 1000;
const MAX_BYTES = 64 * 1024;

export const WELL_KNOWN = "/.well-known/open-coverage.json";

// With `allowLocalhost`, `http://localhost` and loopback origins are accepted too (local development)
export function isOrigin(value: string, allowLocalhost = false): boolean {
  try {
    const url = new URL(value);
    if (url.origin !== value) return false;
    return url.protocol === "https:" || (allowLocalhost && url.protocol === "http:" && isLocalHost(url.hostname));
  } catch {
    return false;
  }
}

interface Entry {
  document: Promise<Discovery>;
  // Last attempt, and when the next one is due
  triedAt: number;
  expiresAt: number;
  // Last successful read, kept while a later one fails
  good?: { document: Discovery; at: number };
}

// Discovery documents of the other parties, kept in memory
export class Documents {
  private entries = new Map<string, Entry>();
  private transport: Transport;
  private allowLocalhost: boolean;

  constructor(transport?: Transport, { allowLocalhost = false } = {}) {
    this.allowLocalhost = allowLocalhost;
    this.transport = transport ?? httpsTransport({ maxBytes: MAX_BYTES, allowLocalhost });
  }

  // With `keyId`, the document is read again when it does not list that key
  async get(origin: string, keyId?: string, now = Date.now()): Promise<Discovery> {
    let entry = this.entries.get(origin);
    if (!entry || now > entry.expiresAt) entry = this.read(origin, now);
    const document = await entry.document;
    if (keyId === undefined || document.keys.some((k) => k.id === keyId) || now - entry.triedAt < REFRESH_MS) return document;
    return this.read(origin, now).document;
  }

  // A failure is kept too, so an unreachable origin is not read again at every call. It never replaces a document read less
  // than a day ago: a short outage of a party must not make its signatures fail.
  private read(origin: string, now: number): Entry {
    const previous = this.entries.get(origin)?.good;
    const entry: Entry = { document: Promise.resolve(undefined as never), triedAt: now, expiresAt: now + TTL_MS, good: previous };
    entry.document = this.fetch(origin).then(
      (document) => {
        entry.good = { document, at: now };
        return document;
      },
      (error) => {
        entry.expiresAt = now + REFRESH_MS;
        if (entry.good && now - entry.good.at < STALE_MS) return entry.good.document;
        throw error;
      },
    );
    entry.document.catch(() => {});
    this.entries.set(origin, entry);
    return entry;
  }

  private async fetch(origin: string): Promise<Discovery> {
    if (!isOrigin(origin, this.allowLocalhost)) throw new Error(`Not an https origin: ${origin}`);
    const res = await this.transport(origin + WELL_KNOWN, { method: "GET" });
    if (res.status !== 200 || Buffer.byteLength(res.body) > MAX_BYTES) throw new Error(`No discovery document at ${origin}`);
    const document = discovery.parse(JSON.parse(res.body));
    for (const url of [document.site?.apiUrl, document.platform?.eventsUrl]) {
      if (url !== undefined && new URL(url).origin !== origin) throw new Error(`${url} is not on ${origin}`);
    }
    return document;
  }
}
