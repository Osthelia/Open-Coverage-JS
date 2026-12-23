import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";

export const SIGNATURE_HEADER = "opencoverage-signature";
export const SENDER_HEADER = "opencoverage-sender";
export const EVENT_HEADER = "opencoverage-event";
export const DELIVERY_HEADER = "opencoverage-delivery";
export const TOLERANCE_SECONDS = 300;

// DER header of a PKCS8 Ed25519 private key, followed by the 32 bytes of the seed
const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

export interface SigningKey {
  id: string;
  // Base64 of the 32 bytes seed, secret
  privateKey: string;
}

export interface KeyPair extends SigningKey {
  // Base64 of the 32 raw bytes, published in the discovery document
  publicKey: string;
}

export function generateKeys(id: string): KeyPair {
  const pair = generateKeyPairSync("ed25519");
  const seed = pair.privateKey.export({ format: "der", type: "pkcs8" }).subarray(PKCS8_PREFIX.length);
  const x = pair.publicKey.export({ format: "jwk" }).x!;
  return { id, privateKey: seed.toString("base64"), publicKey: Buffer.from(x, "base64url").toString("base64") };
}

// The public key to publish for a private key, base64 of the 32 raw bytes
export function publicKeyOf(key: SigningKey): string {
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, Buffer.from(key.privateKey, "base64")]), format: "der", type: "pkcs8" });
  return Buffer.from(createPublicKey(privateKey).export({ format: "jwk" }).x!, "base64url").toString("base64");
}

export interface SignedRequest {
  method: string;
  // Full URL, exactly as requested
  url: string;
  // Raw body, empty when there is none
  body?: string;
}

const payload = (t: number, request: SignedRequest) =>
  Buffer.from(
    [
      t,
      request.method.toUpperCase(),
      request.url,
      createHash("sha256")
        .update(request.body ?? "")
        .digest("hex"),
    ].join("\n"),
  );

// Headers to add to an outgoing request
export function signRequest(request: SignedRequest, key: SigningKey, sender: string, now = Date.now()): Record<string, string> {
  const t = Math.floor(now / 1000);
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, Buffer.from(key.privateKey, "base64")]), format: "der", type: "pkcs8" });
  const signature = sign(null, payload(t, request), privateKey).toString("base64url");
  return { [SENDER_HEADER]: sender, [SIGNATURE_HEADER]: `keyid=${key.id},t=${t},sig=${signature}` };
}

export interface ParsedSignature {
  keyId: string;
  t: number;
  signature: string;
}

export function parseSignature(header: string | null | undefined): ParsedSignature | null {
  const found = /^keyid=([A-Za-z0-9._-]{1,64}),t=(\d{1,12}),sig=([A-Za-z0-9_-]{86})$/.exec(header ?? "");
  return found ? { keyId: found[1]!, t: Number(found[2]), signature: found[3]! } : null;
}

export function verifySignature(request: SignedRequest, parsed: ParsedSignature, publicKey: string, now = Date.now()): boolean {
  if (Math.abs(now / 1000 - parsed.t) > TOLERANCE_SECONDS) return false;
  try {
    const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(publicKey, "base64").toString("base64url") }, format: "jwk" });
    return verify(null, payload(parsed.t, request), key, Buffer.from(parsed.signature, "base64url"));
  } catch {
    return false;
  }
}
