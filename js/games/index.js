/** Game registry. To add a game: create js/games/<name>/index.js implementing GameModule, then list it here. */
import FakeFacts from './fake-facts/index.js';
import FastFingers from './fast-fingers/index.js';
import DoodleDupes from './doodle-dupes/index.js';
import PunchlineCards from './punchline-cards/index.js';
import MostLikely from './most-likely/index.js';
import ClosestGuess from './closest-guess/index.js';
import TriviaDash from './trivia-dash/index.js';
import Backronyms from './backronyms/index.js';
import SecretSpy from './secret-spy/index.js';
import EmojiDecode from './emoji-decode/index.js';
import PollPosition from './poll-position/index.js';
import WordRush from './word-rush/index.js';

export const GAMES = [FakeFacts, TriviaDash, FastFingers, DoodleDupes, Backronyms, PunchlineCards, SecretSpy, MostLikely, PollPosition, EmojiDecode, ClosestGuess, WordRush];
