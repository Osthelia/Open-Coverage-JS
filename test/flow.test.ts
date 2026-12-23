import assert from "node:assert/strict";
import { test } from "node:test";
import { toBracketEngine } from "../src/bracket-engine.ts";
import {
  arrangeBracket,
  bracket,
  BracketError,
  deliverEvent,
  Documents,
  EVENT_DATA,
  eventReceiver,
  game,
  generateKeys,
  veto,
  httpsTransport,
  isOrigin,
  isPrivateAddress,
  publicKeyOf,
  PlatformClient,
  signRequest,
  verifyRequest,
  type Event,
  type Transport,
} from "../src/index.ts";

const SITE = "https://site.example";
const PLATFORM = "https://stats.example";
const siteKey = generateKeys("s1");
const platformKey = generateKeys("p1");
const publish = (key: { id: string; publicKey: string }) => ({ id: key.id, alg: "ed25519", publicKey: key.publicKey });

const siteDocument = {
  version: 1,
  keys: [publish(siteKey)],
  site: { name: "Site", apiUrl: `${SITE}/api`, dataLicense: { name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/" } },
};
const platformDocument = {
  version: 1,
  keys: [publish(platformKey)],
  platform: { name: "Stats", eventsUrl: `${PLATFORM}/events`, events: ["team.updated"] },
};

const answer = (status: number, body: unknown) => ({ status, headers: {}, body: JSON.stringify(body) });
const documentsOf = (map: Record<string, unknown>, seen: string[] = []): Documents =>
  new Documents(async (url) => {
    seen.push(url);
    const found = map[new URL(url).origin];
    return found ? answer(200, found) : answer(404, {});
  });

const event: Event = {
  id: "e1",
  type: "team.updated",
  version: 1,
  createdAt: "2026-12-14T10:00:00.000Z",
  tournamentId: "t1",
  data: { team: { id: "a", name: "Owls", shortName: null, game: "valorant", logoUrl: null, countries: ["FRA"], socials: {} } },
};

const call = (url: string, body: string, now?: number) => ({
  method: "POST",
  url,
  body,
  headers: signRequest({ method: "POST", url, body }, platformKey, PLATFORM, now),
});

test("accepts a signed call of an approved platform only", async () => {
  const documents = documentsOf({ [PLATFORM]: platformDocument });
  const options = { documents, isAllowed: (origin: string) => origin === PLATFORM };
  const request = call(`${SITE}/api/links`, "{}");
  assert.deepEqual(await verifyRequest(request, options), { ok: true, sender: PLATFORM });
  for (const changed of [{ body: "{ }" }, { url: "https://other.example/api/links" }, { method: "GET" }]) {
    assert.equal((await verifyRequest({ ...request, ...changed }, options)).ok, false);
  }
  assert.equal((await verifyRequest(call(request.url, "{}", Date.now() - 600_000), options)).ok, false);
});

test("reads nothing from an origin that was not approved", async () => {
  const seen: string[] = [];
  const result = await verifyRequest(call(`${SITE}/api/links`, "{}"), { documents: documentsOf({}, seen), isAllowed: () => false });
  assert.deepEqual(result, { ok: false, status: 403, error: "platform_not_approved" });
  assert.equal(seen.length, 0);
});

test("reads a document again for a new key, not more than every 5 minutes", async () => {
  const seen: string[] = [];
  const map: Record<string, unknown> = { [PLATFORM]: platformDocument };
  const documents = documentsOf(map, seen);
  const start = Date.now();
  await documents.get(PLATFORM, "p1", start);
  map[PLATFORM] = { ...platformDocument, keys: [publish(generateKeys("p2"))] };
  await documents.get(PLATFORM, "p2", start + 1000);
  assert.equal(seen.length, 1);
  assert.equal((await documents.get(PLATFORM, "p2", start + 301_000)).keys[0]!.id, "p2");
  assert.equal(seen.length, 2);
});

test("keeps the last document while its origin cannot be read", async () => {
  const map: Record<string, unknown> = { [PLATFORM]: platformDocument };
  const documents = documentsOf(map);
  const start = Date.now();
  await documents.get(PLATFORM, "p1", start);
  delete map[PLATFORM];
  assert.equal((await documents.get(PLATFORM, "p1", start + 2 * 3600_000)).keys[0]!.id, "p1");
  assert.equal((await documents.get(PLATFORM, "unknown", start + 3 * 3600_000)).keys[0]!.id, "p1");
  await assert.rejects(documents.get(PLATFORM, "p1", start + 25 * 3600_000));
});

test("does not read an unreachable origin again at every unknown key", async () => {
  const seen: string[] = [];
  const map: Record<string, unknown> = { [PLATFORM]: platformDocument };
  const documents = documentsOf(map, seen);
  const start = Date.now();
  await documents.get(PLATFORM, "p1", start);
  delete map[PLATFORM];
  for (const later of [0, 1000, 2000]) await documents.get(PLATFORM, "unknown", start + 2 * 3600_000 + later);
  assert.equal(seen.length, 2);
});

test("asks to call again later when the document of a sender cannot be read", async () => {
  const result = await verifyRequest(call(`${SITE}/api/links`, "{}"), { documents: documentsOf({}), isAllowed: () => true });
  assert.deepEqual(result, { ok: false, status: 503, error: "maintenance" });
});

test("ignores what a later version may add", async () => {
  const keys = [{ id: "x", alg: "ml-dsa", publicKey: "whatever" }, publish(platformKey)];
  assert.deepEqual(
    (await documentsOf({ [PLATFORM]: { ...platformDocument, keys } }).get(PLATFORM)).keys.map((k) => k.id),
    ["p1"],
  );
  const [group] = bracket.parse({ ...small, stages: [{ ...small.stages[0]!, groups: [{ ...groupOf("g"), format: "ladder", section: "fourth" }] }] }).stages[0]!
    .groups;
  assert.deepEqual([group!.format, group!.section], ["custom", null]);
});

test("refuses a document pointing to another origin", async () => {
  const documents = documentsOf({ [PLATFORM]: { ...platformDocument, platform: { ...platformDocument.platform, eventsUrl: "https://other.example/x" } } });
  await assert.rejects(documents.get(PLATFORM));
});

test("delivers an event that the receiver accepts", async () => {
  const receive = eventReceiver({ eventsUrl: `${PLATFORM}/events`, isFollowed: (o) => o === SITE, documents: documentsOf({ [SITE]: siteDocument }) });
  let received: Awaited<ReturnType<typeof receive>> | undefined;
  const transport: Transport = async (_url, request) => {
    received = await receive(request.headers!, request.body!);
    return answer(received.status, {});
  };
  const outcome = await deliverEvent({ origin: SITE, key: siteKey, eventsUrl: `${PLATFORM}/events`, event, transport });
  assert.equal(outcome.delivered, true);
  assert.deepEqual(received, { ok: true, status: 200, site: SITE, event });
});

test("follows a tournament with a signature the site accepts", async () => {
  const documents = documentsOf({ [PLATFORM]: platformDocument });
  const transport: Transport = async (url, request) => {
    if (url.endsWith("open-coverage.json")) return answer(200, siteDocument);
    const from = await verifyRequest({ method: request.method, url, body: request.body, headers: request.headers! }, { documents, isAllowed: () => true });
    if (!from.ok) return answer(from.status, { error: from.error });
    return answer(201, { linkId: "l1", duplicate: false, tournament: { id: "t1", name: "Cup", game: "valorant" }, snapshotUrl: `${SITE}/api/links/l1` });
  };
  const client = new PlatformClient({ origin: PLATFORM, key: platformKey, transport });
  assert.equal((await client.follow(SITE, `${SITE}/tournaments/cup`)).linkId, "l1");
});

test("carries the identifiers of each game, whatever the title", () => {
  const one = { number: 1, status: "completed", map: null, startedAt: null, scoreA: 1, scoreB: 0, winner: "a", players: [] };
  assert.equal(game.safeParse({ ...one, refs: { "riot.matchId": "EUW1_1", "other.id": "x" } }).success, true);
  assert.equal(game.safeParse({ ...one, refs: { matchId: "x" } }).success, false);
});

test("names who played, in the game and on the site", () => {
  const one = { number: 1, status: "live", map: "Ascent", startedAt: null, scoreA: 0, scoreB: 0, winner: null, refs: {} };
  const player = { playerId: "p", teamId: "a", handle: "Owl", inGameName: "Owl#EUW" };
  assert.equal(game.safeParse({ ...one, players: [player] }).success, true);
  assert.equal(game.safeParse({ ...one, players: [{ playerId: "p", teamId: "a" }] }).success, false);
});

test("ends a veto with a decider no team chose", () => {
  const history = [{ seq: 1, kind: "decider", team: null, map: "Haven", side: null }];
  assert.equal(veto.safeParse({ status: "done", history }).success, true);
});

test("links a group rank to a match, and a match to a match or a group", () => {
  const edges = [
    { from: { groupId: "a", rank: 1 }, to: { matchId: "q1", slot: "a" } },
    { from: { matchId: "q1", result: "loser" }, to: { matchId: "l1", slot: "b" } },
    { from: { groupId: "a", rank: 2 }, to: { groupId: "swiss" } },
  ];
  assert.deepEqual(bracket.parse({ stages: [], matches: [], edges }).edges, edges);
  assert.equal(bracket.safeParse({ stages: [], matches: [], edges: [{ from: { groupId: "a" }, to: { groupId: "b" } }] }).success, false);
});

const played = (id: string, groupId: string, position: number) => ({
  id,
  stageId: "s",
  groupId,
  round: 1,
  position,
  ifNecessary: false,
  label: id,
  bestOf: 3,
  status: "pending" as const,
  scheduledAt: null,
  teamA: null,
  teamB: null,
  winnerEntrantId: null,
  forfeit: null,
});
const groupOf = (id: string) => ({
  id,
  parentId: null,
  name: id,
  type: "bracket" as const,
  format: "single_elimination" as const,
  section: null,
  settings: null,
  status: "pending" as const,
  standings: [],
});
const small = bracket.parse({
  stages: [{ id: "s", name: "Playoffs", order: 1, status: "pending", groups: [groupOf("g")] }],
  matches: [played("m2", "g", 2), played("m1", "g", 1)],
  edges: [
    { from: { seed: 1 }, to: { matchId: "m1", slot: "a" } },
    { from: { bye: true }, to: { matchId: "m1", slot: "b" } },
    { from: { matchId: "m1", result: "winner" }, to: { matchId: "m2", slot: "a" } },
  ],
});

test("orders the matches of a bracket and gives where each side comes from", () => {
  const [group] = arrangeBracket(small);
  const [first, second] = group!.rounds[0]!.matches;
  assert.deepEqual([first!.id, second!.id], ["m1", "m2"]);
  assert.deepEqual(first!.sources, { a: { seed: 1 }, b: { bye: true } });
});

test("refuses a bracket that does not hold together", () => {
  const loop = { from: { matchId: "m2", result: "winner" as const }, to: { matchId: "m1", slot: "a" as const } };
  assert.throws(() => arrangeBracket({ ...small, edges: [...small.edges.slice(1), loop] }), BracketError);
  assert.throws(() => arrangeBracket({ ...small, edges: [...small.edges, small.edges[0]!] }), BracketError);
});

test("converts to Bracket-Engine, and says what it cannot express", () => {
  const { graph } = toBracketEngine(small);
  assert.deepEqual(graph.matches[0]!.seeds, [
    { slot: "a", source: { type: "seed", seed: 1 } },
    { slot: "b", source: { type: "bye" } },
  ]);
  assert.deepEqual(graph.edges, [{ fromMatchId: "m1", fromResult: "winner", toMatchId: "m2", toSlot: "a" }]);
  const reset = { ...small, matches: small.matches.map((m) => ({ ...m, ifNecessary: true })) };
  assert.throws(() => toBracketEngine(reset), /only played if needed/);
});

test("requires the reason of a correction", () => {
  const data = {
    match: {
      id: "m1",
      stageId: "s",
      groupId: "g",
      round: 1,
      position: 1,
      ifNecessary: false,
      label: "Final",
      bestOf: 3,
      status: "completed",
      scheduledAt: null,
      teamA: null,
      teamB: null,
      winnerEntrantId: null,
      forfeit: null,
    },
    games: [],
    players: [],
    veto: null,
    corrections: [] as unknown[],
  };
  const schema = EVENT_DATA["match.corrected"];
  assert.equal(schema.safeParse(data).success, false);
  const reason = { code: "ruling", message: "Map awarded", at: "2026-12-06T09:12:00.000Z" };
  assert.equal(schema.safeParse({ ...data, corrections: [reason] }).success, true);
  assert.equal(schema.safeParse({ ...data, corrections: [{ ...reason, message: "" }] }).success, false);
});

test("never calls a private address", async () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "::1", "::ffff:127.0.0.1", "64:ff9b::a9fe:a9fe", "2002:7f00:1::", "::127.0.0.1", "fec0::1", "192.0.0.8"])
    assert.equal(isPrivateAddress(address), true, address);
  for (const address of ["93.184.215.14", "::ffff:93.184.215.14", "2606:4700:4700::1111"]) assert.equal(isPrivateAddress(address), false, address);
  for (const url of ["https://127.0.0.1/", "https://[::1]/", "https://localhost/", "http://site.example/"]) {
    await assert.rejects(httpsTransport()(url, { method: "GET" }), url);
  }
});

test("reaches http localhost only when asked to, and nothing else private", async () => {
  const { createServer } = await import("node:http");
  const server = createServer((_req, res) => res.end("{}"));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as { port: number }).port;
  try {
    const url = `http://127.0.0.1:${port}/`;
    await assert.rejects(httpsTransport()(url, { method: "GET" }));
    assert.equal((await httpsTransport({ allowLocalhost: true })(url, { method: "GET" })).status, 200);
    for (const other of ["http://10.1.2.3/", "http://site.example/", "https://10.1.2.3/"])
      await assert.rejects(httpsTransport({ allowLocalhost: true })(other, { method: "GET" }), other);
  } finally {
    server.close();
  }
  assert.equal(isOrigin("http://localhost:3000"), false);
  assert.equal(isOrigin("http://localhost:3000", true), true);
  assert.equal(isOrigin("http://[::1]:3000", true), true);
  assert.equal(isOrigin("http://site.example", true), false);
});

test("derives the public key of a private key", () => {
  assert.equal(publicKeyOf(siteKey), siteKey.publicKey);
});
