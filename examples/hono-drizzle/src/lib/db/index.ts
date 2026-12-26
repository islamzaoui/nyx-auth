import path from "node:path";

import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";

const db = drizzle(":memory:");

// SQLite ignores foreign keys, including `onDelete`, unless enabled per connection
db.$client.run("PRAGMA foreign_keys = ON");

try {
	migrate(db, { migrationsFolder: path.join(process.cwd(), "migrations") });
} catch (error) {
	console.error("Migration failed:", error);
	process.exit(1);
}

export { db };
