import type { Bracket, BracketGroup, Edge, Match } from "./schemas.ts";

export type Source = Edge["from"];
export type Slot = "a" | "b";

export interface ArrangedMatch extends Match {
  // Where each side comes from, null when the site did not tell
  sources: Record<Slot, Source | null>;
}

export interface ArrangedGroup extends BracketGroup {
  stageId: string;
  // Rounds in order, each with its matches by position
  rounds: { round: number; matches: ArrangedMatch[] }[];
  // What feeds the group itself, for one that gets its matches later
  entries: Source[];
}

export class BracketError extends Error {
  issues: string[];

  constructor(issues: string[]) {
    super(`Invalid bracket: ${issues.join(", ")}`);
    this.issues = issues;
  }
}

// The groups of a bracket with their matches in order, a base to convert it to another model.
// Throws a BracketError when the bracket does not hold together.
export function arrangeBracket(bracket: Bracket): ArrangedGroup[] {
  const issues: string[] = [];
  const groups = new Map<string, ArrangedGroup>();
  for (const stage of [...bracket.stages].sort((a, b) => a.order - b.order)) {
    for (const group of stage.groups) {
      if (groups.has(group.id)) issues.push(`group ${group.id} is listed twice`);
      groups.set(group.id, { ...group, stageId: stage.id, rounds: [], entries: [] });
    }
  }
  for (const group of groups.values()) {
    if (group.parentId !== null && !groups.has(group.parentId)) issues.push(`group ${group.id} has an unknown parent`);
  }

  const matches = new Map<string, ArrangedMatch>();
  for (const match of bracket.matches) {
    if (matches.has(match.id)) issues.push(`match ${match.id} is listed twice`);
    if (!groups.has(match.groupId)) issues.push(`match ${match.id} is in an unknown group`);
    matches.set(match.id, { ...match, sources: { a: null, b: null } });
  }

  const next = new Map<string, string[]>();
  for (const { from, to } of bracket.edges) {
    if ("matchId" in from && !matches.has(from.matchId)) issues.push(`an edge comes from the unknown match ${from.matchId}`);
    if ("groupId" in from && !groups.has(from.groupId)) issues.push(`an edge comes from the unknown group ${from.groupId}`);
    if ("matchId" in to) {
      const target = matches.get(to.matchId);
      if (!target) issues.push(`an edge goes to the unknown match ${to.matchId}`);
      else if (target.sources[to.slot]) issues.push(`slot ${to.slot} of match ${to.matchId} is fed twice`);
      else target.sources[to.slot] = from;
      if ("matchId" in from) next.set(from.matchId, [...(next.get(from.matchId) ?? []), to.matchId]);
    } else {
      const target = groups.get(to.groupId);
      if (!target) issues.push(`an edge goes to the unknown group ${to.groupId}`);
      else target.entries.push(from);
    }
  }

  // Following the edges must never come back to a match
  const state = new Map<string, "open" | "done">();
  const loops = (id: string): boolean => {
    if (state.has(id)) return state.get(id) === "open";
    state.set(id, "open");
    if ((next.get(id) ?? []).some(loops)) return true;
    state.set(id, "done");
    return false;
  };
  if ([...next.keys()].some(loops)) issues.push("the edges make a loop");

  if (issues.length > 0) throw new BracketError(issues);

  for (const match of [...matches.values()].sort((a, b) => a.round - b.round || a.position - b.position)) {
    const { rounds } = groups.get(match.groupId)!;
    if (rounds.at(-1)?.round !== match.round) rounds.push({ round: match.round, matches: [] });
    rounds.at(-1)!.matches.push(match);
  }
  return [...groups.values()];
}
