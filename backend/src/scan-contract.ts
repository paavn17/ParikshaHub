export const maxBatchSheets = 500;

export type SeatReference = { centre: string; shift: number; seatNumber: number };
export type ManifestSheet = SeatReference & { sha256: string };
export type ResolvedSeat = { candidateId: string; centreShiftId: number; shift: number; seatNumber: number };

export function readSeatReference(value: unknown): SeatReference | null {
  if (!value || typeof value !== "object") return null;
  const { centre, shift, seatNumber } = value as Partial<SeatReference>;
  if (typeof centre !== "string" || !centre.trim() || centre.length > 120
    || typeof shift !== "number" || !Number.isInteger(shift) || shift < 1 || shift > 3
    || typeof seatNumber !== "number" || !Number.isInteger(seatNumber) || seatNumber < 1 || seatNumber > 1200) {
    return null;
  }
  return { centre: centre.trim(), shift, seatNumber };
}

export function readManifest(value: unknown): ManifestSheet[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > maxBatchSheets) return null;
  const seats = new Set<string>();
  const sheets: ManifestSheet[] = [];
  for (const entry of value) {
    const seat = readSeatReference(entry);
    if (!seat || typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(entry.sha256)) return null;
    const reference = JSON.stringify(seat);
    if (seats.has(reference)) return null;
    seats.add(reference);
    sheets.push({ ...seat, sha256: entry.sha256 });
  }
  return sheets;
}
