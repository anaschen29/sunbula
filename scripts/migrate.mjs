import { createClient } from "@libsql/client";
import { readdir, readFile } from "node:fs/promises";

const url = process.env.TURSO_DATABASE_URL;
const authToken = process.env.TURSO_AUTH_TOKEN;
if (!url || (!url.startsWith("file:") && !authToken)) {
  throw new Error("Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN for the database you want to migrate.");
}

const db = createClient({ url, authToken });
const directory = new URL("../migrations/", import.meta.url);
const migrationFiles = (await readdir(directory)).filter(name => name.endsWith(".sql")).sort();
try {
  await db.execute("CREATE TABLE IF NOT EXISTS mcsf_migrations (name TEXT PRIMARY KEY)");
  for (const name of migrationFiles) {
    const lookup = { sql: "SELECT name FROM mcsf_migrations WHERE name = ?", args: [name] };
    if ((await db.execute(lookup)).rows.length) continue;

    const source = await readFile(new URL(name, directory), "utf8");
    const ddl = source.split("--> statement-breakpoint").map(sql => sql.trim()).filter(Boolean);
    try {
      await db.batch([
        ...ddl,
        { sql: "INSERT INTO mcsf_migrations (name) VALUES (?)", args: [name] },
      ], "write");
      console.log("Applied", name);
    } catch (error) {
      // Another production build can finish the same atomic migration first.
      if (!(await db.execute(lookup)).rows.length) throw error;
    }
  }
} finally {
  db.close();
}
