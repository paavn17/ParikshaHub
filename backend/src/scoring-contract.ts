export const questionCount = 150;
export const choices = ["A", "B", "C", "D"] as const;
export type Choice = typeof choices[number];
export type MarkedAnswers = (Choice | null)[];
export type KeyQuestion = { accepted: Choice[]; dropped: boolean };
export type SheetReady = {
  version: 1;
  candidateId: string;
  shift: number;
  objectKey: string;
  answers: MarkedAnswers;
};

export function isChoice(value: unknown): value is Choice {
  return choices.some((choice) => choice === value);
}

export function readAnswers(value: unknown): MarkedAnswers | null {
  return Array.isArray(value) && value.length === questionCount
    && value.every((answer) => answer === null || isChoice(answer)) ? value : null;
}

export function readSheetReady(value: unknown): SheetReady | null {
  if (!value || typeof value !== "object") return null;
  const entry = value as Partial<SheetReady>;
  const answers = readAnswers(entry.answers);
  if (entry.version !== 1 || !answers || typeof entry.candidateId !== "string"
    || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(entry.candidateId)
    || typeof entry.shift !== "number" || ![1, 2, 3].includes(entry.shift)
    || typeof entry.objectKey !== "string" || !entry.objectKey.startsWith("answer-sheets/")) return null;
  return { version: 1, candidateId: entry.candidateId, shift: entry.shift, objectKey: entry.objectKey, answers };
}

export function demoKey(shift = 1): KeyQuestion[] {
  return Array.from({ length: questionCount }, (_, index) => ({
    accepted: [index === 11 ? "B" : choices[(index + shift - 1) % choices.length]], dropped: false,
  }));
}
