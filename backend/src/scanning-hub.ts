import { createHash, randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { readManifest, readSeatReference } from "./scan-contract.js";
import { choices, questionCount } from "./scoring-contract.js";

const { values } = parseArgs({
  options: {
    seat: { type: "string", multiple: true },
    "batch-id": { type: "string" },
    "stop-after": { type: "string" },
    replay: { type: "boolean" },
    help: { type: "boolean" },
  },
});

if (values.help || !values.seat?.length) {
  console.log("Usage: --seat 'Centre 001,1,121' [--seat 'Centre 001,1,122'] [--batch-id UUID] [--stop-after 1] [--replay]");
  process.exit(values.help ? 0 : 1);
}

const base = process.env.SCANNING_API_URL;
const token = process.env.SCAN_HUB_TOKEN;
if (!base || !token) throw new Error("Scanning simulator address and credentials are required");

// This is a synthetic PNG used to exercise the upload path.
const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR9sAAAAASUVORK5CYII=", "base64");
const sha256 = createHash("sha256").update(image).digest("hex");
const sheets = readManifest(values.seat.map((value) => {
  const parts = value.split(",");
  if (parts.length !== 3) return null;
  const [centre, shift, seatNumber] = parts;
  const seat = readSeatReference({ centre, shift: Number(shift), seatNumber: Number(seatNumber) });
  return seat && { ...seat, sha256 };
}));
if (!sheets) throw new Error("Supply unique assigned seats in centre,shift,seat order.");

const stopAfter = values["stop-after"] === undefined ? Infinity : Number(values["stop-after"]);
if (stopAfter !== Infinity && (!Number.isInteger(stopAfter) || stopAfter < 1)) {
  throw new Error("--stop-after must be a positive whole number.");
}

const id = values["batch-id"] ?? randomUUID();
const url = new URL(`/api/scanning/batches/${encodeURIComponent(id)}`, base);
console.log(`Batch ${id}`);

async function request(url: URL, options?: RequestInit) {
  const response = await fetch(url, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, ...options?.headers },
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new Error(detail?.error ?? `Scanning API responded with ${response.status}`);
  }
  return response;
}

type Progress = { received: number; expected: number; pending: number[]; pendingAnswers: number[] };
const opened = await request(url, {
  method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sheets }),
});
const progress: Progress = await opened.json();
const missing = values.replay ? sheets.map((_sheet, index) => index + 1)
  : [...new Set([...progress.pending, ...progress.pendingAnswers])].sort((a, b) => a - b);
for (const item of missing.slice(0, stopAfter)) {
  const sheetUrl = new URL(`${url.pathname}/sheets/${item}`, url);
  if (values.replay || progress.pending.includes(item)) {
    await request(sheetUrl, {
      method: "PUT", headers: { "Content-Type": "image/png" }, body: new Uint8Array(image),
    });
  }
  const { seatNumber } = sheets[item - 1];
  const answers = Array.from({ length: questionCount }, (_, index) => {
    if (index === 11) return "C";
    if ((index + seatNumber) % 7 === 0) return null;
    return choices[(index + (seatNumber % 3 === 0 ? 1 : 0)) % choices.length];
  });
  await request(new URL(`${sheetUrl.pathname}/answers`, sheetUrl), {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ answers }),
  });
}
const status: Progress = await (await request(url)).json();
console.log(`${status.received}/${status.expected} sheets received.`);
if (status.pending.length || status.pendingAnswers.length) console.log("Upload stopped. Rerun with the same batch ID and seat list to resume.");
