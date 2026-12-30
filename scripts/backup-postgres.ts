import 'dotenv/config';
import { saveEncryptedBackupBlob, verifyLatestBackup } from '../src/server/cache.ts';
import {
  checkPostgresHealth,
  closePgPool,
  exportPostgresBackupSnapshot,
  isPostgresConfigured,
} from '../src/server/postgres.ts';

async function main() {
  const verifyOnly = process.argv.includes('--verify');

  if (verifyOnly) {
    const check = verifyLatestBackup('joyride-pg');
    console.log('[JoyRide PG Backup Verify]', JSON.stringify(check, null, 2));
    if (!check.ok) process.exit(1);
    return;
  }

  if (!isPostgresConfigured()) {
    console.error('[JoyRide PG Backup] ERROR: DATABASE_URL is not set or invalid.');
    process.exit(1);
  }

  const health = await checkPostgresHealth();
  if (!health.connected) {
    console.error(`[JoyRide PG Backup] ERROR: PostgreSQL unreachable: ${health.error || 'unknown error'}`);
    process.exit(1);
  }

  try {
    const snapshotJson = await exportPostgresBackupSnapshot();
    const saved = saveEncryptedBackupBlob(snapshotJson, 'joyride-pg');
    if (!saved) {
      throw new Error('Failed to write encrypted PostgreSQL backup file.');
    }
    const verify = verifyLatestBackup('joyride-pg');
    console.log(
      '[JoyRide PG Backup] Success:',
      JSON.stringify(
        {
          file: saved.file,
          encrypted_bytes: saved.bytes,
          verified: verify.ok,
          checksum: verify.checksum,
          timestamp: saved.timestamp,
        },
        null,
        2
      )
    );
    if (!verify.ok) {
      throw new Error('Post-backup AES-256-GCM verification failed.');
    }
  } finally {
    await closePgPool();
  }
}

main().catch((err) => {
  console.error('[JoyRide PG Backup] Fatal error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
