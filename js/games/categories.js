/**
 * Game shelves for the lobby picker (TV and VIP phone). Each game's meta.category is one of these ids.
 * Shelves run from "anyone can play" to "needs a crowd", so the picker reads top to bottom by group size.
 */
export const CATEGORIES = [
  { id: 'quick', icon: '⚡', label: 'Quick thinking', blurb: 'Trivia and reflexes. Works with any group, even solo.' },
  { id: 'create', icon: '✍️', label: 'Write, draw & bluff', blurb: 'Make things up and fool your friends.' },
  { id: 'social', icon: '👀', label: 'Read the room', blurb: 'Games about the people playing.' },
];

/** Groups games (anything with a meta-like .category) into shelves, in CATEGORIES order. Unknown ids go last. */
export function shelve(games) {
  const known = new Set(CATEGORIES.map((c) => c.id));
  const shelves = CATEGORIES.map((c) => ({ ...c, games: games.filter((g) => g.category === c.id) }));
  const rest = games.filter((g) => !known.has(g.category));
  if (rest.length) shelves.push({ id: 'other', icon: '🎲', label: 'More games', blurb: '', games: rest });
  return shelves.filter((s) => s.games.length);
}
