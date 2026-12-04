import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { createClient } from '@libsql/client';

const root = new URL('../', import.meta.url);

export async function startVercelTracker(t) {
  const directory = await mkdtemp(join(tmpdir(), 'mcsf-ledger-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const organizerKey = randomUUID();
  const environment = {
    TURSO_DATABASE_URL: pathToFileURL(join(directory, 'tracker.db')).href,
    TURSO_AUTH_TOKEN: 'local-test',
    ORGANIZER_KEY: organizerKey,
  };

  const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
  Object.assign(process.env, environment);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const migrate = () => promisify(execFile)(process.execPath, ['scripts/migrate.mjs'], {
    cwd: root,
  });
  await migrate();

  const config = JSON.parse(await readFile(new URL('vercel.json', root), 'utf8'));
  const rewrite = config.rewrites.find(rule => /^\/api\/:\w+[+*]$/.test(rule.source));
  assert.ok(rewrite, 'A wildcard rewrite must forward nested API endpoints to the function');
  const parameter = rewrite.source.slice('/api/'.length, -1);
  const entrypoint = new URL(rewrite.destination, 'http://tracker.test').pathname;
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL(entrypoint.slice(1) + '.ts', root))],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    plugins: [{
      name: 'local-libsql-driver',
      setup(builder) {
        // Exercise the deployed function and its SQL adapter using a real local libSQL file.
        builder.onResolve({ filter: /^@libsql\/client\/web$/ }, () => ({
          path: import.meta.resolve('@libsql/client'),
          external: true,
        }));
      },
    }],
  });
  const { default: handler } = await import('data:text/javascript;base64,' +
    Buffer.from(bundle.outputFiles[0].text).toString('base64'));

  function dispatchFetch(url, init) {
    const requestUrl = new URL(url);
    const route = requestUrl.pathname.slice('/api/'.length);
    const rewritten = new URL(rewrite.destination.replace(parameter, route), requestUrl);
    for (const [key, value] of requestUrl.searchParams) rewritten.searchParams.append(key, value);
    return handler.fetch(new Request(rewritten, init));
  }
  const direct = await handler.fetch(new Request('http://tracker.test/api/events?from=organizer', {
    headers: { 'X-Organizer-Key': organizerKey },
  }));
  assert.equal(direct.status, 200, 'The original public API URL also works');
  const db = createClient({ url: environment.TURSO_DATABASE_URL });
  t.after(() => db.close());
  const firstValue = async (sql, id) => (await db.execute({ sql, args: [id] })).rows[0][0];
  return { dispatchFetch, organizerKey, migrate, firstValue };
}
