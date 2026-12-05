import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import express from "express";
import pg from "pg";
import { createAdmitCardRouter } from "./admit-card-routes.js";
import { createAllocationRouter, seedAllocationCentres } from "./allocation-routes.js";
import { createAuthRouter, seedDemoAccounts } from "./auth.js";
import { createCandidateApplicationRouter } from "./candidate-applications.js";
import { createExamFeeRouter } from "./exam-fees.js";
import { createObjectStorage, createPhotoStorage } from "./photo-storage.js";
import { createScanSeatLookup } from "./scan-seat-lookup.js";
import { createScoringProxy } from "./scoring-proxy.js";

const port = Number(process.env.PORT ?? 3000);
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is required");
}
const photoBucket = process.env.CANDIDATE_PHOTOS_BUCKET;
if (!photoBucket) {
  throw new Error("CANDIDATE_PHOTOS_BUCKET is required");
}

const gatewayUrl = process.env.PAYMENT_GATEWAY_URL;
const gatewayToken = process.env.PAYMENT_GATEWAY_TOKEN;
const callbackSecret = process.env.PAYMENT_CALLBACK_SECRET;
if (!gatewayUrl || !gatewayToken || !callbackSecret) {
  throw new Error("Payment gateway configuration is required");
}

const migrationClient = new pg.Client({ connectionString, connectionTimeoutMillis: 10000 });
await migrationClient.connect();
try {
  // Serialize schema updates if two API instances start together.
  await migrationClient.query("SELECT pg_advisory_lock(910406)");
  await migrate(drizzle(migrationClient), {
    migrationsFolder: fileURLToPath(new URL("../migrations/", import.meta.url)),
  });
} finally {
  await migrationClient.end();
}

const database = new pg.Pool({
  connectionString,
  connectionTimeoutMillis: 10000,
  query_timeout: 5000,
});
database.on("error", (error) => {
  console.error("PostgreSQL connection error", error);
});

const store = drizzle(database);
await seedDemoAccounts(store, {
  exam_admin: process.env.DEMO_ADMIN_PASSWORD,
  candidate: process.env.DEMO_CANDIDATE_PASSWORD,
  waived_candidate: process.env.DEMO_WAIVED_CANDIDATE_PASSWORD,
});

if (process.env.DEMO_SEED_CENTRES === "true") await seedAllocationCentres(store);

const app = express();
app.disable("x-powered-by");

app.get("/api/applications/health", async (_request, response) => {
  try {
    await database.query("SELECT 1");
    response.json({ status: "ready" });
  } catch {
    response.status(503).json({ status: "unavailable" });
  }
});

const scanSeatToken = process.env.SCANNER_SEAT_LOOKUP_TOKEN;
if (scanSeatToken) app.use("/internal/scan-seats", createScanSeatLookup(database, scanSeatToken));

const auth = createAuthRouter(store, process.env.SECURE_COOKIES !== "false");
app.use("/api/applications/auth", auth.router);
const scoringUrl = process.env.SCORING_API_URL;
const scoringToken = process.env.SCORING_TOKEN;
if (scoringUrl && scoringToken) {
  app.use("/api/applications/scoring", createScoringProxy(auth.getAccount, scoringUrl, scoringToken));
}
app.use("/api/applications/allocation", createAllocationRouter(store, auth.getAccount));
app.use("/api/applications/admit-cards", createAdmitCardRouter(
  store, auth.getAccount, createObjectStorage(photoBucket),
));
app.use("/api/applications/fee", createExamFeeRouter(store, auth.getAccount, {
  url: gatewayUrl,
  token: gatewayToken,
  callbackSecret,
}));
app.use("/api/applications/application", createCandidateApplicationRouter(
  store,
  auth.getAccount,
  createPhotoStorage(photoBucket),
));

const server = app.listen(port, "0.0.0.0", () => {
  console.log(`Applications API listening on port ${port}`);
});

function shutdown() {
  server.close(() => {
    void database.end();
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
