/** Game registry. To add a game: create js/games/<name>/index.js implementing GameModule, then list it here. */
import FakeFacts from './fake-facts/index.js';
import FastFingers from './fast-fingers/index.js';
import DoodleDupes from './doodle-dupes/index.js';
import MajorityRules from './majority-rules/index.js';
import ClosestGuess from './closest-guess/index.js';

export const GAMES = [FakeFacts, FastFingers, DoodleDupes, MajorityRules, ClosestGuess];
