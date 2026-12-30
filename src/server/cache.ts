import fs from 'fs';
import path from 'path';
import { encryptBackupPayload, verifyAndDecryptBackup } from './security.ts';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/**
 * Redis-compatible TTL cache layer for nearby drivers and pricing lookups.
 * Keeps hot geolocation reads sub-millisecond and invalidates cleanly on writes.
 */
export class JoyRideCache {
  private store = new Map<string, CacheEntry<unknown>>();
  public hits = 0;
  public misses = 0;

  get<T>(key: string): T | null {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses += 1;
      return null;
    }
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      this.misses += 1;
      return null;
    }
    this.hits += 1;
    return entry.value as T;
  }

  set<T>(key: string, value: T, ttlMs: number): void {
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  delPrefix(prefix: string): void {
    for (const k of this.store.keys()) {
      if (k.startsWith(prefix)) this.store.delete(k);
    }
  }

  getHitRate(): number {
    const total = this.hits + this.misses;
    if (total === 0) return 100;
    return Math.round((this.hits / total) * 100);
  }
}

export const BACKUP_DIR = path.resolve(process.cwd(), '.joyride-backups');

export function saveEncryptedBackupBlob(
  plainJson: string,
  prefix: 'joyride' | 'joyride-pg' = 'joyride'
): { timestamp: string; file: string; fullPath: string; bytes: number } | null {
  try {
    if (!fs.existsSync(BACKUP_DIR)) {
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
    }
    const dayStamp = new Date().toISOString().slice(0, 10);
    const file = `${prefix}-${dayStamp}.enc`;
    const backupPath = path.join(BACKUP_DIR, file);
    if (!backupPath.startsWith(BACKUP_DIR + path.sep)) {
      throw new Error('Invalid backup destination path.');
    }
    const encrypted = encryptBackupPayload(plainJson);
    const tmp = `${backupPath}.tmp`;
    fs.writeFileSync(tmp, encrypted, 'utf8');
    fs.renameSync(tmp, backupPath);

    // Enforce 7-day retention per backup prefix
    const files = fs
      .readdirSync(BACKUP_DIR)
      .filter((f) => {
        if (prefix === 'joyride-pg') return f.startsWith('joyride-pg-') && f.endsWith('.enc');
        return f.startsWith('joyride-') && !f.startsWith('joyride-pg-') && (f.endsWith('.enc') || f.endsWith('.json'));
      })
      .sort()
      .reverse();
    for (const stale of files.slice(7)) {
      const target = path.join(BACKUP_DIR, stale);
      if (target.startsWith(BACKUP_DIR + path.sep)) {
        fs.unlinkSync(target);
      }
    }
    return {
      timestamp: new Date().toISOString(),
      file,
      fullPath: backupPath,
      bytes: Buffer.byteLength(encrypted, 'utf8'),
    };
  } catch (err) {
    console.error('Encrypted backup warning:', err);
    return null;
  }
}

export function runDailyBackup(sourceFile: string): string | null {
  try {
    if (!fs.existsSync(sourceFile)) return null;
    const rawJson = fs.readFileSync(sourceFile, 'utf8');
    const saved = saveEncryptedBackupBlob(rawJson, 'joyride');
    return saved?.timestamp ?? null;
  } catch (err) {
    console.error('Daily backup warning:', err);
    return null;
  }
}

export function verifyLatestBackup(preferPrefix?: 'joyride-pg' | 'joyride'): {
  ok: boolean;
  file?: string;
  source?: 'postgresql' | 'json_dev';
  encrypted: boolean;
  checksum?: string;
  bytes?: number;
  backup_count: number;
  verified_at: string;
} {
  const verified_at = new Date().toISOString();
  try {
    if (!fs.existsSync(BACKUP_DIR)) {
      return { ok: false, encrypted: false, backup_count: 0, verified_at };
    }
    const allEncrypted = fs
      .readdirSync(BACKUP_DIR)
      .filter((f) => f.startsWith('joyride-') && f.endsWith('.enc'));
    const filtered = preferPrefix
      ? allEncrypted.filter((f) =>
          preferPrefix === 'joyride-pg'
            ? f.startsWith('joyride-pg-')
            : f.startsWith('joyride-') && !f.startsWith('joyride-pg-')
        )
      : allEncrypted;
    const candidates = (filtered.length > 0 ? filtered : allEncrypted).sort().reverse();
    if (candidates.length === 0) {
      return { ok: false, encrypted: false, backup_count: 0, verified_at };
    }
    const latest = candidates[0];
    const target = path.join(BACKUP_DIR, latest);
    if (!target.startsWith(BACKUP_DIR + path.sep)) {
      return { ok: false, encrypted: false, backup_count: candidates.length, verified_at };
    }
    const raw = fs.readFileSync(target, 'utf8');
    const check = verifyAndDecryptBackup(raw);
    return {
      ok: check.valid,
      file: latest,
      source: latest.startsWith('joyride-pg-') ? 'postgresql' : 'json_dev',
      encrypted: true,
      checksum: check.checksum,
      bytes: check.bytes,
      backup_count: candidates.length,
      verified_at,
    };
  } catch {
    return { ok: false, encrypted: false, backup_count: 0, verified_at };
  }
}
