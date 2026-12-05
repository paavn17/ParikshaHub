import type { KeyQuestion, MarkedAnswers } from "./scoring-contract.js";

export function questionScore(answer: MarkedAnswers[number], question: KeyQuestion) {
  if (question.dropped) return 4;
  if (answer === null) return 0;
  return question.accepted.includes(answer) ? 4 : -1;
}

export function scoreSheet(answers: MarkedAnswers, key: KeyQuestion[]) {
  let rawQuarters = 0;
  let wrongCount = 0;
  for (let index = 0; index < answers.length; index++) {
    const score = questionScore(answers[index], key[index]);
    rawQuarters += score;
    if (score < 0) wrongCount++;
  }
  return { rawQuarters, wrongCount };
}

type Stats = { count: number; mean: number; deviation: number };
type RawScore = { candidateId: string; shift: number; birthDate: string; rawQuarters: number; wrongCount: number };

export function normaliseAndRank(rows: RawScore[]) {
  const totals = Array.from({ length: 4 }, () => ({ count: 0, sum: 0, squares: 0 }));
  for (const row of rows) {
    for (const group of [totals[0], totals[row.shift]]) {
      group.count++;
      group.sum += row.rawQuarters;
      group.squares += row.rawQuarters ** 2;
    }
  }

  // Population standard deviations are used because each run contains the full scored cohort.
  const stats: Stats[] = totals.map(({ count, sum, squares }) => {
    const mean = count ? sum / count : 0;
    return { count, mean: mean / 4, deviation: count ? Math.sqrt(Math.max(0, squares / count - mean ** 2)) / 4 : 0 };
  });
  const overall = stats[0];
  const ranked = rows.map((row) => {
    const group = stats[row.shift];
    const relative = group.deviation ? (row.rawQuarters / 4 - group.mean) / group.deviation : 0;
    const normalisedCents = Math.round((relative * overall.deviation + overall.mean) * 100);
    return { ...row, normalisedCents };
  });
  ranked.sort((a, b) => b.normalisedCents - a.normalisedCents || a.wrongCount - b.wrongCount
    || a.birthDate.localeCompare(b.birthDate) || a.candidateId.localeCompare(b.candidateId));
  return { stats, ranked };
}
