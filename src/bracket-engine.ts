// Conversion to the model of @osthelia/bracket-engine. The types mirror its own, so it is not a dependency.
import { arrangeBracket, BracketError, type ArrangedGroup, type Source } from "./arrange.ts";
import type { Bracket, PointsConfig } from "./schemas.ts";

const TIEBREAKERS = [
  "points",
  "buchholz",
  "buchholz_median",
  "map_diff",
  "round_diff",
  "head_to_head",
  "head_to_head_points",
  "h2h_map_diff",
  "h2h_round_diff",
  "seed",
] as const;
export type EngineTiebreaker = (typeof TIEBREAKERS)[number];

export type EngineSeedSource = { type: "seed"; seed: number } | { type: "group_rank"; containerId: string; rank: number } | { type: "bye" };

export interface EngineMatch {
  id: string;
  containerId: string;
  round: number;
  label: string;
  bestOf: number;
  status: "pending" | "ready" | "live" | "completed";
  entrantAId: string | null;
  entrantBId: string | null;
  seeds: { slot: "a" | "b"; source: EngineSeedSource }[];
}

export interface EngineGraph {
  matches: EngineMatch[];
  edges: { fromMatchId: string; fromResult: "winner" | "loser"; toMatchId: string; toSlot: "a" | "b" }[];
}

export interface EngineContainer {
  id: string;
  stageId: string;
  parentId: string | null;
  name: string;
  type: "bracket" | "group" | "set";
  // Settings of a ranked group, null for the others
  config: {
    type: "swiss" | "round_robin";
    qualifyAtWins: number | null;
    eliminateAtLosses: number | null;
    maxRounds: number | null;
    tiebreakers: EngineTiebreaker[];
    tiebreakerReset: boolean;
    pointsConfig: PointsConfig | null;
  } | null;
  // Where the entrants of a group without matches yet come from
  slots: EngineSeedSource[];
}

export interface EngineBracket {
  containers: EngineContainer[];
  graph: EngineGraph;
}

function seedSource(source: Exclude<Source, { matchId: string }>): EngineSeedSource {
  if ("groupId" in source) return { type: "group_rank", containerId: source.groupId, rank: source.rank };
  if ("seed" in source) return { type: "seed", seed: source.seed };
  return { type: "bye" };
}

// Ids are those of the site. Throws a BracketError on what the engine cannot express.
export function toBracketEngine(bracket: Bracket): EngineBracket {
  const groups = arrangeBracket(bracket);
  const issues: string[] = [];

  const config = (group: ArrangedGroup): EngineContainer["config"] => {
    const { settings } = group;
    if (group.type !== "group" || !settings) return null;
    // The engine always orders by record first
    const [first, ...rest] = settings.tiebreakers;
    if (first !== undefined && first !== "record") issues.push(`group ${group.id} is not ordered by record first`);
    const unknown = rest.filter((code) => !(TIEBREAKERS as readonly string[]).includes(code));
    if (unknown.length > 0) issues.push(`group ${group.id} has unsupported tiebreakers: ${unknown.join(", ")}`);
    return {
      type: group.format === "swiss" ? "swiss" : "round_robin",
      qualifyAtWins: settings.winsToQualify,
      eliminateAtLosses: settings.lossesToEliminate,
      maxRounds: settings.rounds,
      tiebreakers: rest as EngineTiebreaker[],
      tiebreakerReset: settings.tiebreakerReset,
      pointsConfig: settings.points,
    };
  };

  const graph: EngineGraph = { matches: [], edges: [] };
  const containers = groups.map((group): EngineContainer => {
    for (const { matches } of group.rounds) {
      for (const match of matches) {
        if (match.ifNecessary) issues.push(`match ${match.id} is only played if needed`);
        const seeds: EngineMatch["seeds"] = [];
        for (const slot of ["a", "b"] as const) {
          const source = match.sources[slot];
          if (!source) continue;
          if ("matchId" in source) graph.edges.push({ fromMatchId: source.matchId, fromResult: source.result, toMatchId: match.id, toSlot: slot });
          else seeds.push({ slot, source: seedSource(source) });
        }
        graph.matches.push({
          id: match.id,
          containerId: group.id,
          round: match.round,
          label: match.label,
          bestOf: match.bestOf,
          status: match.status,
          entrantAId: match.teamA?.entrantId ?? null,
          entrantBId: match.teamB?.entrantId ?? null,
          seeds,
        });
      }
    }
    const slots: EngineSeedSource[] = [];
    for (const source of group.entries) {
      if ("matchId" in source) issues.push(`group ${group.id} is fed by the result of a match`);
      else slots.push(seedSource(source));
    }
    return { id: group.id, stageId: group.stageId, parentId: group.parentId, name: group.name, type: group.type, config: config(group), slots };
  });

  if (issues.length > 0) throw new BracketError(issues);
  return { containers, graph };
}
