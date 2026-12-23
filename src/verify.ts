import { type Documents, isOrigin } from "./documents.ts";
import { parseSignature, SENDER_HEADER, SIGNATURE_HEADER, verifySignature, type SignedRequest } from "./signature.ts";

export type Headers = Record<string, string | string[] | undefined>;

export function header(headers: Headers, name: string): string | undefined {
  const found = Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
  return Array.isArray(found) ? found[0] : found;
}

export interface IncomingRequest extends SignedRequest {
  headers: Headers;
}

export interface VerifyOptions {
  // Whether this origin may call. Asked before anything is read from it.
  isAllowed: (origin: string) => boolean | Promise<boolean>;
  documents: Documents;
  now?: number;
  // Accepts `http://localhost` senders, for local development
  allowLocalhost?: boolean;
}

export type Verified =
  { ok: true; sender: string } | { ok: false; status: 401 | 403 | 503; error: "invalid_signature" | "platform_not_approved" | "maintenance" };

// Who sent a signed request. `url` is the public URL of the receiver, not the one behind a proxy.
export async function verifyRequest(incoming: IncomingRequest, options: VerifyOptions): Promise<Verified> {
  const invalid = { ok: false, status: 401, error: "invalid_signature" } as const;
  const sender = header(incoming.headers, SENDER_HEADER);
  const parsed = parseSignature(header(incoming.headers, SIGNATURE_HEADER));
  if (!sender || !parsed || !isOrigin(sender, options.allowLocalhost)) return invalid;
  if (!(await options.isAllowed(sender))) return { ok: false, status: 403, error: "platform_not_approved" };
  const now = options.now ?? Date.now();
  const document = await options.documents.get(sender, parsed.keyId, now).catch(() => null);
  // Nothing to check against: the sender tries again later, a refusal would drop the call for good
  if (!document) return { ok: false, status: 503, error: "maintenance" };
  const key = document.keys.find((k) => k.id === parsed.keyId);
  return key && verifySignature(incoming, parsed, key.publicKey, now) ? { ok: true, sender } : invalid;
}
