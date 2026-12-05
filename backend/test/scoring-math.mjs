import assert from "node:assert/strict";
import { demoKey, questionCount } from "../dist/scoring-contract.js";
import { normaliseAndRank, scoreSheet } from "../dist/scoring-math.js";

const answers = Array(questionCount).fill(null);
answers[11] = "C";
answers[12] = "A";
const provisional = demoKey();
assert.deepEqual(scoreSheet(answers, provisional), { rawQuarters: 3, wrongCount: 1 });
const revised = provisional.map((question, index) => {
  if (index === 11) return { accepted: ["B", "C"], dropped: false };
  if (index === 12 || index === 13) return { accepted: [], dropped: true };
  return question;
});
assert.deepEqual(scoreSheet(answers, revised), { rawQuarters: 12, wrongCount: 0 });

const { ranked } = normaliseAndRank([
  { candidateId: "a", shift: 1, rawQuarters: 0, wrongCount: 1, birthDate: "2000-01-01" },
  { candidateId: "b", shift: 1, rawQuarters: 20, wrongCount: 2, birthDate: "2000-01-02" },
  { candidateId: "c", shift: 2, rawQuarters: 40, wrongCount: 1, birthDate: "2000-01-02" },
  { candidateId: "d", shift: 2, rawQuarters: 60, wrongCount: 1, birthDate: "2000-01-01" },
]);
assert.deepEqual(ranked.map(({ candidateId, normalisedCents }) => [candidateId, normalisedCents]),
  [["d", 1309], ["b", 1309], ["a", 191], ["c", 191]]);

const singleton = normaliseAndRank([
  { candidateId: "x", shift: 1, rawQuarters: 20, wrongCount: 0, birthDate: "2000-01-01" },
  { candidateId: "y", shift: 3, rawQuarters: 40, wrongCount: 0, birthDate: "1999-01-01" },
]);
assert.deepEqual(singleton.ranked.map(({ candidateId, normalisedCents }) => [candidateId, normalisedCents]),
  [["y", 750], ["x", 750]]);
console.log("Scoring rules, population normalisation, and rank tie-breaks passed.");
