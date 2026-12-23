// Writes the JSON Schemas and the signature vectors into the specification repository: node scripts/spec-files.ts ../OpenCoverage
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import * as schemas from "../src/schemas.ts";
import { signRequest } from "../src/signature.ts";

const target = process.argv[2];
if (!target) throw new Error("Usage: node scripts/spec-files.ts <specification repository>");
const write = (folder: string, name: string, content: unknown) => {
  mkdirSync(join(target, folder), { recursive: true });
  writeFileSync(join(target, folder, name), JSON.stringify(content, null, 2) + "\n");
};

const published = {
  discovery: schemas.discovery,
  envelope: schemas.envelope,
  "link-body": schemas.linkBody,
  "link-response": schemas.linkResponse,
  snapshot: schemas.snapshot,
  "data-tournament": schemas.tournamentOnly,
  "data-team-roster": schemas.teamRoster,
  "data-team": schemas.teamOnly,
  "data-team-left": schemas.teamLeft,
  "data-result": schemas.result,
  "data-result-corrected": schemas.correctedResult,
  "data-bracket": schemas.bracket,
  game: schemas.game,
};
// "input" keeps unknown fields allowed, as a receiver must ignore them
for (const [name, schema] of Object.entries(published)) write("schemas", `${name}.json`, z.toJSONSchema(schema, { io: "input" }));

// A test key, never to be used elsewhere: the seed is 32 bytes of value 7
const key = { id: "test", privateKey: Buffer.alloc(32, 7).toString("base64"), publicKey: "6kpsY+KcUgq+9VB7Ey7F+ZVHdq6+vnuSQh7qaRRG0iw=" };
const now = 1796000000;
const vectors = [
  { method: "POST", url: "https://site.example/api/open-coverage/v1/links", body: '{"tournamentUrl":"https://site.example/tournaments/spring-cup"}' },
  { method: "GET", url: "https://site.example/api/open-coverage/v1/links/7b2e4c10", body: "" },
  { method: "POST", url: "https://stats.example/open-coverage/events?v=1", body: '{"name":"Équipe"}' },
].map((request) => ({ ...request, t: now, signature: signRequest(request, key, "https://sender.example", now * 1000)["opencoverage-signature"] }));
write("vectors", "signature.json", { key, vectors });
