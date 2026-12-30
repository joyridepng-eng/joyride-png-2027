import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import {
  checkPostgresHealth,
  closePgPool,
  computeSqlChecksum,
  ensurePostgresSchema,
  getPgPool,
  isPostgresConfigured,
} from '../src/server/postgres.ts';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'joyride/backend/migrations');
const MIGRATION_LOCK_ID = 9042027;

interface MigrationFile {
  version: string;
  description: string;
  upPath: string;
  downPath: string | null;
  checksum: string;
  sql: string;
}

function discoverMigrations(): MigrationFile[] {
  if (!fs.existsSync(MIGRATIONS_DIR)) return [];
  const entries = fs.readdirSync(MIGRATIONS_DIR);
  const upFiles = entries
    .filter((f) => /^\d+_[a-z0-9_]+\.sql$/i.test(f) && !f.endsWith('.down.sql'))
    .sort();

  return upFiles.map((file) => {
    const version = file.replace(/\.sql$/i, '');
    const upPath = path.join(MIGRATIONS_DIR, file);
    const downCandidate = path.join(MIGRATIONS_DIR, `${version}.down.sql`);
    const sql = fs.readFileSync(upPath, 'utf8');
    const description = version
      .replace(/^\d+_/, '')
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
    return {
      version,
      description,
      upPath,
      downPath: fs.existsSync(downCandidate) ? downCandidate : null,
      checksum: computeSqlChecksum(sql),
      sql,
    };
  });
}

async function ensureMigrationsTable() {
  await getPgPool().query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      description TEXT NOT NULL,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

async function runStatus(migrations: MigrationFile[]) {
  await ensureMigrationsTable();
  const res = await getPgPool().query<{ version: string; description: string; checksum: string; applied_at: Date }>(
    `SELECT version, description, checksum, applied_at FROM schema_migrations ORDER BY version ASC`
  );
  const appliedMap = new Map(res.rows.map((r) => [r.version, r]));

  console.log('[JoyRide Migrate] Migration Status:');
  for (const row of res.rows) {
    if (row.version === '001_baseline_schema') {
      console.log(`  [APPLIED] ${row.version} (${new Date(row.applied_at).toISOString()}) — ${row.description}`);
    }
  }
  for (const mig of migrations) {
    const applied = appliedMap.get(mig.version);
    if (!applied) {
      console.log(`  [PENDING] ${mig.version} — ${mig.description} (down=${mig.downPath ? 'yes' : 'no'})`);
    } else if (applied.checksum !== mig.checksum) {
      console.log(`  [DRIFT!]  ${mig.version} — applied checksum differs from file on disk!`);
    } else {
      console.log(`  [APPLIED] ${mig.version} (${new Date(applied.applied_at).toISOString()}) — ${mig.description}`);
    }
  }
}

async function runUp(migrations: MigrationFile[]) {
  await ensurePostgresSchema();
  const client = await getPgPool().connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    const existingRes = await client.query<{ version: string; checksum: string }>(
      `SELECT version, checksum FROM schema_migrations`
    );
    const appliedMap = new Map(existingRes.rows.map((r) => [r.version, r.checksum]));

    let appliedCount = 0;
    for (const mig of migrations) {
      const priorChecksum = appliedMap.get(mig.version);
      if (priorChecksum) {
        if (priorChecksum !== mig.checksum) {
          throw new Error(
            `Checksum drift detected for already-applied migration ${mig.version}. Refusing to proceed.`
          );
        }
        console.log(`[JoyRide Migrate] Skipping already-applied ${mig.version}`);
        continue;
      }

      console.log(`[JoyRide Migrate] Applying ${mig.version} (${mig.description})...`);
      await client.query('BEGIN');
      try {
        await client.query(mig.sql);
        await client.query(
          `INSERT INTO schema_migrations (version, description, checksum, applied_at)
           VALUES ($1, $2, $3, NOW())`,
          [mig.version, mig.description, mig.checksum]
        );
        await client.query('COMMIT');
        appliedCount += 1;
        console.log(`[JoyRide Migrate] Applied ${mig.version}.`);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      }
    }

    console.log(`[JoyRide Migrate] Complete. Newly applied migrations: ${appliedCount}.`);
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]).catch(() => {});
    client.release();
  }
}

async function runDown(targetVersion: string, migrations: MigrationFile[]) {
  const mig = migrations.find((m) => m.version === targetVersion);
  if (!mig) {
    throw new Error(`Migration version '${targetVersion}' not found in ${MIGRATIONS_DIR}.`);
  }
  if (!mig.downPath || !fs.existsSync(mig.downPath)) {
    throw new Error(`No rollback script found for '${targetVersion}' (expected ${targetVersion}.down.sql).`);
  }
  const downSql = fs.readFileSync(mig.downPath, 'utf8');
  const client = await getPgPool().connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    const existingRes = await client.query(`SELECT version FROM schema_migrations WHERE version = $1`, [targetVersion]);
    if (!existingRes.rowCount) {
      console.log(`[JoyRide Migrate] Migration ${targetVersion} is not currently applied.`);
      return;
    }

    console.log(`[JoyRide Migrate] Rolling back ${targetVersion}...`);
    await client.query('BEGIN');
    try {
      await client.query(downSql);
      await client.query(`DELETE FROM schema_migrations WHERE version = $1`, [targetVersion]);
      await client.query('COMMIT');
      console.log(`[JoyRide Migrate] Rolled back ${targetVersion}.`);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]).catch(() => {});
    client.release();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const isStatus = args.includes('--status');
  const downIdx = args.indexOf('--down');
  const downVersion = downIdx >= 0 ? args[downIdx + 1] : null;

  if (!isPostgresConfigured()) {
    console.error('[JoyRide Migrate] ERROR: DATABASE_URL is not set or invalid.');
    process.exit(1);
  }

  const health = await checkPostgresHealth();
  if (!health.connected) {
    console.error(`[JoyRide Migrate] ERROR: Could not connect to PostgreSQL: ${health.error || 'unknown error'}`);
    process.exit(1);
  }

  const migrations = discoverMigrations();
  console.log(`[JoyRide Migrate] Connected to PostgreSQL (${health.latency_ms} ms). Discovered ${migrations.length} versioned migration(s).`);

  try {
    if (isStatus) {
      await runStatus(migrations);
    } else if (downIdx >= 0) {
      if (!downVersion) {
        console.error('[JoyRide Migrate] ERROR: --down requires a migration version (e.g. --down 002_financial_integrity_hardening).');
        process.exit(1);
      }
      await runDown(downVersion, migrations);
    } else {
      await runUp(migrations);
    }
  } finally {
    await closePgPool();
  }
}

main().catch((err) => {
  console.error('[JoyRide Migrate] Fatal failure:', err instanceof Error ? err.message : err);
  process.exit(1);
});
