import { z } from "zod";

export const VERSION = 1;

const id = z.string().min(1).max(64);
const date = z.iso.datetime().nullable();
const status = z.enum(["pending", "active", "completed"]);
const countries = z.array(z.string().length(3)).max(2);
// Links by network name
const socials = z.record(z.string(), z.string());

export const EVENTS = [
  "tournament.updated",
  "registration.team_entered",
  "registration.team_left",
  "team.updated",
  "roster.changed",
  "match.updated",
  "match.completed",
  "match.corrected",
  "bracket.updated",
] as const;
export type EventName = (typeof EVENTS)[number];

const keyId = z.string().regex(/^[A-Za-z0-9._-]{1,64}$/);
const ed25519Key = z.object({ id: keyId, alg: z.literal("ed25519"), publicKey: z.base64().length(44) });
// A key of an algorithm added later is left aside, it does not make the whole document unreadable
const otherKey = z.object({ id: keyId, alg: z.string().regex(/^(?!ed25519$).+$/) });

export const discovery = z.object({
  version: z.literal(VERSION),
  keys: z
    .array(z.union([ed25519Key, otherKey]))
    .min(1)
    .max(10)
    .transform((keys) => keys.filter((k): k is z.infer<typeof ed25519Key> => k.alg === "ed25519")),
  site: z.object({ name: z.string().min(1), apiUrl: z.url(), dataLicense: z.object({ name: z.string(), url: z.url() }) }).optional(),
  platform: z.object({ name: z.string().min(1), logoUrl: z.url().optional(), eventsUrl: z.url(), events: z.array(z.string()).min(1) }).optional(),
});

export const team = z.object({
  id,
  name: z.string(),
  shortName: z.string().nullable(),
  game: z.string(),
  logoUrl: z.string().nullable(),
  countries,
  socials,
});

export const rosterMember = z.object({
  playerId: id,
  // Name on the site
  handle: z.string(),
  // Name in the game, the Riot ID ("name#tag") in Valorant
  inGameName: z.string().nullable(),
  role: z.string(),
  plays: z.boolean(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  aliases: z.array(z.string()),
  countries,
  socials,
});

const side = z.object({ entrantId: id, teamId: id.nullable(), name: z.string(), score: z.int().nullable() });

export const match = z.object({
  id,
  stageId: id,
  groupId: id,
  round: z.int(),
  // Order in the round of its group, from 1
  position: z.int().min(1),
  // Played only when needed, such as the reset of a grand final
  ifNecessary: z.boolean(),
  label: z.string().min(1),
  // Format of the series: 1 for a BO1, 3 for a BO3
  bestOf: z.int().min(1),
  status: z.enum(["pending", "ready", "live", "completed"]),
  scheduledAt: date,
  teamA: side.nullable(),
  teamB: side.nullable(),
  winnerEntrantId: id.nullable(),
  // A kind added later is read as a plain forfeit
  forfeit: z.enum(["forfeit", "no_show", "disqualification"]).nullable().catch("forfeit"),
});

export const veto = z.object({
  status: z.enum(["active", "done"]),
  history: z.array(
    z.object({
      seq: z.int(),
      kind: z.enum(["ban", "pick", "side", "decider"]),
      // Null for the decider, the map left at the end
      team: z.enum(["a", "b"]).nullable(),
      map: z.string().nullable(),
      side: z.enum(["attack", "defense"]).nullable().catch(null),
    }),
  ),
});

// Someone who played, with the names they had then
const participant = z.object({ playerId: id, teamId: id, handle: z.string(), inGameName: z.string().nullable() });

// One game of a series (a map in Valorant). The same shape for every title.
export const game = z.object({
  // Order in the series, from 1
  number: z.int().min(1),
  status: z.enum(["live", "completed"]),
  map: z.string().nullable(),
  startedAt: date,
  // In the unit of the title, for teamA and teamB of the match
  scoreA: z.int().nullable(),
  scoreB: z.int().nullable(),
  winner: z.enum(["a", "b"]).nullable(),
  // Identifiers of the game elsewhere, by "<provider>.<name>"
  refs: z.record(z.string().regex(/^[a-z0-9]+\.[A-Za-z0-9]+$/), z.string().min(1).max(200)),
  players: z.array(participant),
});

export const GROUP_FORMATS = ["single_elimination", "double_elimination", "triple_elimination", "round_robin", "swiss", "gsl", "custom"] as const;

const points = z.object({
  matchWin: z.number(),
  matchLoss: z.number(),
  mapWin: z.number(),
  mapLoss: z.number(),
  roundWin: z.number(),
  roundLoss: z.number(),
  forfeitWin: z.number(),
  forfeitLoss: z.number(),
});

// How a ranked group is played and ordered
const groupSettings = z.object({
  // Most rounds of a Swiss group
  rounds: z.int().min(1).nullable(),
  winsToQualify: z.int().min(1).nullable(),
  lossesToEliminate: z.int().min(1).nullable(),
  points: points.nullable(),
  // Criteria in the order they apply, "record" being wins then losses
  tiebreakers: z.array(z.string()),
  // Whether teams still tied after a criterion start the list again
  tiebreakerReset: z.boolean(),
});

// Where the entrants of a slot or a group come from, and where they go
const edge = z.object({
  from: z.union([
    z.object({ matchId: id, result: z.enum(["winner", "loser"]) }),
    z.object({ groupId: id, rank: z.int().min(1) }),
    z.object({ seed: z.int().min(1) }),
    z.object({ bye: z.literal(true) }),
  ]),
  to: z.union([z.object({ matchId: id, slot: z.enum(["a", "b"]) }), z.object({ groupId: id })]),
});

export const bracket = z.object({
  stages: z.array(
    z.object({
      id,
      name: z.string(),
      order: z.int(),
      status,
      groups: z.array(
        z.object({
          id,
          parentId: id.nullable(),
          name: z.string(),
          type: z.enum(["bracket", "group", "set"]),
          // Hints to display or convert the group, the matches and edges stay the reference
          format: z.enum(GROUP_FORMATS).catch("custom"),
          section: z.enum(["upper", "middle", "lower", "final"]).nullable().catch(null),
          settings: groupSettings.nullable(),
          status,
          standings: z.array(z.object({ entrantId: id, rank: z.int(), wins: z.int(), losses: z.int(), points: z.number().nullable() })),
        }),
      ),
    }),
  ),
  matches: z.array(match),
  edges: z.array(edge),
});

export const tournament = z.object({
  id,
  slug: z.string(),
  name: z.string(),
  game: z.string(),
  status: z.enum(["published", "archived"]),
  tagline: z.string().nullable(),
  startsAt: date,
  endsAt: date,
  timezone: z.string(),
  format: z.string().nullable(),
  // Plain text
  description: z.string().nullable(),
  // Names of the maps, as in a game and a veto. Empty when unknown.
  mapPool: z.array(z.string().min(1)),
  // Version of the game the tournament is played on
  patch: z.string().nullable(),
  location: z.string().nullable(),
  region: z.string().nullable(),
  logoUrl: z.string().nullable(),
  bannerUrl: z.string().nullable(),
  prizePool: z.number().nullable(),
  prizeCurrency: z.string().nullable(),
  maxTeams: z.int().nullable(),
});

export const tournamentOnly = z.object({ tournament });
export const teamRoster = z.object({ team, roster: z.array(rosterMember) });
export const teamOnly = z.object({ team });
export const teamLeft = z.object({ teamId: id });
// Why a completed match was changed. A receiver treats a code it does not know as "other".
export const CORRECTION_CODES = ["score_error", "ruling", "forfeit", "disqualification", "games_error", "reset", "other"] as const;
export type CorrectionCode = (typeof CORRECTION_CODES)[number];

export const correction = z.object({
  code: z.string().regex(/^[a-z_]{1,40}$/),
  // In English, public
  message: z.string().min(1).max(500),
  at: z.iso.datetime(),
});

export const result = z.object({
  match,
  games: z.array(game),
  players: z.array(participant),
  veto: veto.nullable(),
  // Oldest first, empty for a match never corrected
  corrections: z.array(correction),
});
export const correctedResult = result.extend({ corrections: z.array(correction).min(1) });

export const EVENT_DATA = {
  "tournament.updated": tournamentOnly,
  "registration.team_entered": teamRoster,
  "registration.team_left": teamLeft,
  "team.updated": teamOnly,
  "roster.changed": teamRoster,
  "match.updated": result,
  "match.completed": result,
  "match.corrected": correctedResult,
  "bracket.updated": bracket,
} as const satisfies Record<EventName, z.ZodType>;

export const envelope = z.object({
  id,
  type: z.string(),
  version: z.literal(VERSION),
  createdAt: z.iso.datetime(),
  tournamentId: id,
  data: z.unknown(),
});

export const linkBody = z.object({ tournamentUrl: z.url().max(500) });

export const linkResponse = z.object({
  linkId: id,
  duplicate: z.boolean(),
  tournament: z.object({ id, name: z.string(), game: z.string() }),
  snapshotUrl: z.url(),
});

export const snapshot = z.object({
  version: z.literal(VERSION),
  generatedAt: z.iso.datetime(),
  tournament,
  teams: z.array(teamRoster),
  bracket,
  results: z.array(result),
});

export type Discovery = z.infer<typeof discovery>;
export type Team = z.infer<typeof team>;
export type RosterMember = z.infer<typeof rosterMember>;
export type Match = z.infer<typeof match>;
export type Bracket = z.infer<typeof bracket>;
export type BracketGroup = Bracket["stages"][number]["groups"][number];
export type Edge = Bracket["edges"][number];
export type PointsConfig = z.infer<typeof points>;
export type Tournament = z.infer<typeof tournament>;
export type Game = z.infer<typeof game>;
export type Correction = z.infer<typeof correction>;
export type Result = z.infer<typeof result>;
export type LinkResponse = z.infer<typeof linkResponse>;
export type Snapshot = z.infer<typeof snapshot>;
export type Event = {
  [Name in EventName]: Omit<z.infer<typeof envelope>, "type" | "data"> & { type: Name; data: z.infer<(typeof EVENT_DATA)[Name]> };
}[EventName];
