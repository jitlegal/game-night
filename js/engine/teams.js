/**
 * Team play. Any game can be played in teams (the engine's Teams switch, 4+ players): players are
 * split into two balanced teams that stay together across games, everyone still scores as usual,
 * and the team score is the members' points added up. When the teams are uneven, the smaller team's
 * total is scaled up to the bigger team's size so neither side gets an edge from headcount.
 * Team-only games set `meta.teamGame = true`; games that make no sense in teams set `meta.teams = false`.
 */
export const TEAMS = [
  { id: 0, name: 'Red Rockets', short: 'Red', emoji: '🚀', color: '#ff4d6d' },
  { id: 1, name: 'Blue Sharks', short: 'Blue', emoji: '🦈', color: '#3a86ff' },
];
export const MIN_TEAM_PLAYERS = 4;

/** Puts players without a team on the smaller team, then evens the sides out (never more than one apart). */
export function balance(teamOf, ids, { shuffle = false } = {}) {
  if (shuffle) for (const id of ids) teamOf.delete(id);
  for (const id of [...teamOf.keys()]) if (!ids.includes(id)) teamOf.delete(id);
  const order = shuffle ? [...ids].sort(() => Math.random() - 0.5) : ids;
  const size = (t) => [...teamOf.values()].filter((x) => x === t).length;
  for (const id of order) if (!teamOf.has(id)) teamOf.set(id, size(0) <= size(1) ? 0 : 1);
  // even out: move the most recent joiners from the bigger team
  for (let guard = 0; guard < ids.length && Math.abs(size(0) - size(1)) > 1; guard++) {
    const big = size(0) > size(1) ? 0 : 1;
    const mover = [...ids].reverse().find((id) => teamOf.get(id) === big);
    teamOf.set(mover, 1 - big);
  }
  return teamOf;
}

/** Team standings from per-player scores: [{ ...TEAM, members, raw, score }] sorted best first. */
export function teamTotals(teamOf, scores, ids) {
  const rows = TEAMS.map((t) => ({ ...t, members: ids.filter((id) => teamOf.get(id) === t.id), raw: 0 }));
  for (const r of rows) r.raw = r.members.reduce((a, id) => a + (scores.get(id) || 0), 0);
  const biggest = Math.max(1, ...rows.map((r) => r.members.length));
  for (const r of rows) r.score = r.members.length ? Math.round((r.raw * biggest) / r.members.length / 10) * 10 : 0;
  return rows.sort((a, b) => b.score - a.score);
}

/** "4,200" for speech and screens. */
export const fmt = (n) => Number(n || 0).toLocaleString('en-US');
