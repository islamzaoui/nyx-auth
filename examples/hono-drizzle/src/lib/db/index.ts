import { Database } from "bun:sqlite";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";

const client = new Database(":memory:");
client.run("PRAGMA foreign_keys = ON");

const db = drizzle({ client });

migrate(db, {
	migrationsFolder: join(import.meta.dir, "../../../migrations"),
});

export { db };
