import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

export async function initializeServiceDatabase(connectionString: string, migrationsFolder: string, create: boolean) {
  if (create) {
    const maintenanceUrl = new URL(connectionString);
    const databaseName = maintenanceUrl.pathname.slice(1);
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(databaseName)) throw new Error("Invalid database name");
    maintenanceUrl.pathname = "/postgres";
    const maintenance = new pg.Client({ connectionString: maintenanceUrl.href, connectionTimeoutMillis: 10000 });
    await maintenance.connect();
    try {
      await maintenance.query("SELECT pg_advisory_lock(910407)");
      const existing = await maintenance.query("SELECT 1 FROM pg_database WHERE datname = $1", [databaseName]);
      if (!existing.rowCount) await maintenance.query(`CREATE DATABASE "${databaseName}"`);
    } finally {
      await maintenance.end();
    }
  }

  const migration = new pg.Client({ connectionString, connectionTimeoutMillis: 10000 });
  await migration.connect();
  try {
    await migration.query("SELECT pg_advisory_lock(910408)");
    await migrate(drizzle(migration), { migrationsFolder });
  } finally {
    await migration.end();
  }
}
