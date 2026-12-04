// Build assets first so a frontend build failure leaves the database untouched.
await import("./build.mjs");

if (process.env.VERCEL_ENV === "production") {
  const required = ["ORGANIZER_KEY", "TURSO_DATABASE_URL", "TURSO_AUTH_TOKEN"];
  const missing = required.filter(name => !process.env[name]?.trim());
  if (missing.length) {
    throw new Error(
      "Vercel production setup is incomplete. Set " + missing.join(", ") +
      " in the project's Production environment, then redeploy."
    );
  }
  await import("./migrate.mjs");
}
