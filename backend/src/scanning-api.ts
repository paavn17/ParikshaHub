import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import express from "express";
import pg from "pg";
import { createObjectStorage } from "./photo-storage.js";
import { createScanIntakeRouter } from "./scan-intake.js";
import { publishScanOutbox } from "./scan-messaging.js";
import { createScanningRouter } from "./scanning-routes.js";
import { initializeServiceDatabase } from "./service-database.js";

const connectionString = process.env.SCANNING_DATABASE_URL;
const applicationUrl = process.env.APPLICATIONS_API_URL;
const lookupToken = process.env.SCANNER_SEAT_LOOKUP_TOKEN;
const bucket = process.env.SCANNED_SHEETS_BUCKET;
const primaryToken = process.env.SCAN_HUB_TOKEN;
const secondaryToken = process.env.SCAN_HUB_2_TOKEN;

if (!connectionString || !applicationUrl || !lookupToken || !bucket || !primaryToken) {
  throw new Error("Scanning database, seat lookup, storage, and hub credentials are required");
}

await initializeServiceDatabase(
  connectionString,
  fileURLToPath(new URL("../scanning-migrations/", import.meta.url)),
  process.env.SCANNING_CREATE_DATABASE === "true",
);

const database = new pg.Pool({ connectionString, connectionTimeoutMillis: 10000 });
database.on("error", (error) => console.error("Scanning database connection error", error.name));

const hubTokens = new Map([[primaryToken, "district-hub-01"]]);
if (secondaryToken) {
  if (secondaryToken === primaryToken) throw new Error("Scanning hub tokens must be distinct");
  hubTokens.set(secondaryToken, "district-hub-02");
}

const app = express();
app.disable("x-powered-by");
app.get("/health", async (_request, response) => {
  try {
    await database.query("SELECT 1");
    response.json({ status: "ready" });
  } catch {
    response.status(503).json({ status: "unavailable" });
  }
});
const publicationToken = process.env.SCAN_PUBLICATION_TOKEN;
if (publicationToken) {
  app.use("/internal/intake", createScanIntakeRouter(drizzle(database), publicationToken));
}
app.use("/api/scanning", createScanningRouter(
  drizzle(database), createObjectStorage(bucket), hubTokens, { url: applicationUrl, token: lookupToken },
));

const port = Number(process.env.PORT ?? 3010);
const server = app.listen(port, "0.0.0.0", () => console.log(`Scanning API listening on port ${port}`));

const publisher = new AbortController();
const broker = process.env.RABBITMQ_URL;
const publishing = broker ? publishScanOutbox(database, broker, publisher.signal) : Promise.resolve();

function shutdown() {
  publisher.abort();
  server.close(() => { void publishing.finally(() => database.end()); });
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
