import { Documents } from "./documents.ts";
import { httpsTransport, type Transport } from "./net.ts";
import { envelope, EVENT_DATA, linkResponse, snapshot, type Event, type EventName, type LinkResponse, type Snapshot } from "./schemas.ts";
import { signRequest, type SigningKey } from "./signature.ts";
import { verifyRequest, type Headers } from "./verify.ts";

export class OpenCoverageError extends Error {
  status: number;
  code: string;
  // Seconds, set on a 429 and a 503
  retryAfter: number | undefined;

  constructor(status: number, code: string, retryAfter?: number) {
    super(`${status} ${code}`);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export interface ClientOptions {
  // Origin of the platform, where its discovery document is
  origin: string;
  key: SigningKey;
  transport?: Transport;
  documents?: Documents;
  // Lets calls reach `http://localhost` sites, for local development
  allowLocalhost?: boolean;
}

// Calls of a platform to tournament sites
export class PlatformClient {
  private options: ClientOptions;
  private transport: Transport;
  private documents: Documents;

  constructor(options: ClientOptions) {
    this.options = options;
    this.transport = options.transport ?? httpsTransport({ allowLocalhost: options.allowLocalhost });
    this.documents = options.documents ?? new Documents(options.transport, { allowLocalhost: options.allowLocalhost });
  }

  async follow(siteOrigin: string, tournamentUrl: string): Promise<LinkResponse> {
    const url = `${await this.apiUrl(siteOrigin)}/links`;
    return linkResponse.parse(await this.call("POST", url, JSON.stringify({ tournamentUrl })));
  }

  async snapshot(siteOrigin: string, linkId: string): Promise<Snapshot> {
    const url = `${await this.apiUrl(siteOrigin)}/links/${encodeURIComponent(linkId)}`;
    return snapshot.parse(await this.call("GET", url));
  }

  private async apiUrl(siteOrigin: string): Promise<string> {
    const { site } = await this.documents.get(siteOrigin);
    if (!site) throw new Error(`${siteOrigin} is not a tournament site`);
    return site.apiUrl.replace(/\/$/, "");
  }

  private async call(method: "GET" | "POST", url: string, body?: string): Promise<unknown> {
    const headers = signRequest({ method, url, body }, this.options.key, this.options.origin);
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await this.transport(url, { method, headers, body });
    let json: unknown;
    try {
      json = JSON.parse(res.body);
    } catch {
      json = null;
    }
    if (res.status >= 200 && res.status < 300) return json;
    const code = (json as { error?: unknown } | null)?.error;
    const retryAfter = Number(res.headers["retry-after"]);
    throw new OpenCoverageError(res.status, typeof code === "string" ? code : "unknown", retryAfter > 0 ? retryAfter : undefined);
  }
}

export interface ReceiverOptions {
  // The public URL given as `eventsUrl` in the discovery document
  eventsUrl: string;
  // Whether this site is one the platform follows
  isFollowed: (siteOrigin: string) => boolean | Promise<boolean>;
  documents?: Documents;
  // Accepts `http://localhost` senders, for local development
  allowLocalhost?: boolean;
}

export type Received =
  // Answer `status` to the site. `event` is null for an event this version does not know.
  { ok: true; status: 200 | 202; site: string; event: Event | null } | { ok: false; status: 401 | 403 | 400 | 422 | 503; error: string };

// Checks an event posted by a site. Ignoring duplicates and older events stays with the caller.
export function eventReceiver(options: ReceiverOptions) {
  const documents = options.documents ?? new Documents(undefined, { allowLocalhost: options.allowLocalhost });
  return async (headers: Headers, body: string, now?: number): Promise<Received> => {
    const incoming = { method: "POST", url: options.eventsUrl, headers, body };
    const from = await verifyRequest(incoming, { isAllowed: options.isFollowed, documents, now, allowLocalhost: options.allowLocalhost });
    if (!from.ok) return from;
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      return { ok: false, status: 400, error: "invalid_json" };
    }
    const outer = envelope.safeParse(json);
    if (!outer.success) return { ok: false, status: 422, error: "invalid_body" };
    if (!Object.hasOwn(EVENT_DATA, outer.data.type)) return { ok: true, status: 202, site: from.sender, event: null };
    const data = EVENT_DATA[outer.data.type as EventName].safeParse(outer.data.data);
    if (!data.success) return { ok: false, status: 422, error: "invalid_body" };
    return { ok: true, status: 200, site: from.sender, event: { ...outer.data, data: data.data } as Event };
  };
}
