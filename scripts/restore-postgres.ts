import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { BACKUP_DIR } from '../src/server/cache.ts';
import {
  checkPostgresHealth,
  closePgPool,
  ensurePostgresSchema,
  isPostgresConfigured,
  syncDatabaseToPostgres,
} from '../src/server/postgres.ts';
import { decryptBackupPayload } from '../src/server/security.ts';
import { hydrateDatabase, type JoyRideDatabase } from '../src/server/storage.ts';

function resolveBackupFile(arg?: string): string {
  if (arg) {
    const candidate = path.isAbsolute(arg) ? path.resolve(arg) : path.resolve(process.cwd(), arg);
    if (!fs.existsSync(candidate)) {
      throw new Error(`Backup file not found: ${candidate}`);
    }
    return candidate;
  }
  if (!fs.existsSync(BACKUP_DIR)) {
    throw new Error(`Backup directory not found: ${BACKUP_DIR}`);
  }
  const files = fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => f.startsWith('joyride-pg-') && f.endsWith('.enc'))
    .sort()
    .reverse();
  if (files.length === 0) {
    throw new Error('No encrypted PostgreSQL backup (joyride-pg-*.enc) found.');
  }
  return path.join(BACKUP_DIR, files[0]);
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const fileArg = args.find((a) => !a.startsWith('--'));

  const backupPath = resolveBackupFile(fileArg);
  const encryptedBlob = fs.readFileSync(backupPath, 'utf8');
  const decrypted = decryptBackupPayload(encryptedBlob);
  if (!decrypted.valid || !decrypted.payload) {
    throw new Error('Backup integrity check failed (invalid AES-256-GCM envelope or SHA-256 checksum mismatch).');
  }

  const parsedEnvelope = JSON.parse(decrypted.payload) as {
    backup_source?: string;
    exported_at?: string;
    table_counts?: Record<string, number>;
    snapshot?: Partial<JoyRideDatabase> | null;
  };

  const snapshotRaw = parsedEnvelope.snapshot ?? (parsedEnvelope as Partial<JoyRideDatabase>);
  if (!snapshotRaw || !Array.isArray(snapshotRaw.users) || !Array.isArray(snapshotRaw.drivers)) {
    throw new Error('Decrypted backup does not contain a valid JoyRide database snapshot.');
  }

  const { db } = hydrateDatabase(snapshotRaw);

  console.log(
    '[JoyRide PG Restore] Verified backup:',
    JSON.stringify(
      {
        file: path.basename(backupPath),
        source: parsedEnvelope.backup_source || 'legacy_json',
        exported_at: parsedEnvelope.exported_at || null,
        checksum: decrypted.checksum,
        users: db.users.length,
        drivers: db.drivers.length,
        trips: db.trips.length,
        payouts: db.payouts.length,
        ledger_entries: db.ledger_entries.length,
        dry_run: dryRun,
      },
      null,
      2
    )
  );

  if (dryRun) {
    console.log('[JoyRide PG Restore] DRY RUN complete. No database writes were performed.');
    return;
  }

  if (!isPostgresConfigured()) {
    throw new Error('DATABASE_URL is not set or invalid.');
  }
  const health = await checkPostgresHealth();
  if (!health.connected) {
    throw new Error(`PostgreSQL unreachable: ${health.error || 'unknown error'}`);
  }

  try {
    await ensurePostgresSchema();
    await syncDatabaseToPostgres(db);
    console.log('[JoyRide PG Restore] Transactional restore to PostgreSQL complete.');
  } finally {
    await closePgPool();
  }
}

main().catch((err) => {
  console.error('[JoyRide PG Restore] Fatal error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
