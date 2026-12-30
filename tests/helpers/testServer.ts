import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

export interface IsolatedTestContext {
  tempDir: string;
  dataFile: string;
  webhookSecret: string;
  adminPassword: string;
  driverPassword: string;
  app: import('express').Express;
  httpServer: import('http').Server;
  io: import('socket.io').Server;
  getDb: () => import('../../src/server/storage.ts').JoyRideDatabase;
  close: () => Promise<void>;
}

/**
 * Spins up an isolated JoyRide PNG Express + Socket.io server backed by a fresh temp JSON file
 * and ephemeral synthetic credentials. Never reads `.joyride-data.json` or production secrets.
 */
export async function startIsolatedTestServer(): Promise<IsolatedTestContext> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'joyride-test-'));
  const dataFile = path.join(tempDir, 'test-db.json');
  const webhookSecret = `whsec_test_${crypto.randomBytes(16).toString('hex')}`;
  const adminPassword = `TestAdmin!${crypto.randomBytes(6).toString('hex')}`;
  const driverPassword = `TestDriver!${crypto.randomBytes(6).toString('hex')}`;

  process.env.NODE_ENV = 'test';
  delete process.env.DATABASE_URL;
  process.env.JOYRIDE_ADMIN_PASSCODE = '';
  process.env.JOYRIDE_ADMIN_EMAIL = '';
  process.env.JOYRIDE_ADMIN_EMAILS = '';
  process.env.JOYRIDE_DATA_FILE = dataFile;
  process.env.JOYRIDE_JWT_SECRET = `jwt_test_${crypto.randomBytes(24).toString('hex')}`;
  process.env.JOYRIDE_REFRESH_SECRET = `ref_test_${crypto.randomBytes(24).toString('hex')}`;
  process.env.JOYRIDE_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  process.env.JOYRIDE_WEBHOOK_SECRET = webhookSecret;
  process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;
  process.env.CELLMONI_WEBHOOK_SECRET = webhookSecret;
  process.env.KUNDUPEI_WEBHOOK_SECRET = webhookSecret;
  process.env.PAYMENT_WEBHOOK_SECRET = webhookSecret;
  process.env.ALLOW_UNSIGNED_LOCAL = 'false';
  process.env.JOYRIDE_BACKUP_KEY = crypto.randomBytes(32).toString('hex');

  // Dynamic import after env vars are set so module-level constants bind to the isolated test context
  const mod = await import('../../server.ts');
  const instance = await mod.createJoyRideServer({
    mountFrontend: false,
    startBackgroundTimers: false,
  });

  const close = async () => {
    await instance.close();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // best effort cleanup
    }
  };

  return {
    tempDir,
    dataFile,
    webhookSecret,
    adminPassword,
    driverPassword,
    ...instance,
    close,
  };
}

export function signTestWebhook(
  secret: string,
  rawBody: string,
  timestampSec = Math.floor(Date.now() / 1000)
): { signature: string; timestamp: string } {
  const timestamp = String(timestampSec);
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');
  return { signature: `t=${timestamp},v1=${sig}`, timestamp };
}
