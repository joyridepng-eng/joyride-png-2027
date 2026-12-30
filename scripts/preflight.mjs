import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

const isProdMode = process.argv.includes('--prod') || process.env.NODE_ENV === 'production';

// Core server runtime packages required to boot server.ts
const CORE_SERVER_PACKAGES = [
  '@google/genai',
  'bcryptjs',
  'dotenv',
  'express',
  'express-rate-limit',
  'helmet',
  'jsonwebtoken',
  'pg',
  'socket.io',
  'zod',
];

// Additional packages needed for development (Vite middleware, tsx, frontend build)
const DEV_AND_CLIENT_PACKAGES = [
  '@tailwindcss/vite',
  '@vitejs/plugin-react',
  'firebase',
  'leaflet',
  'lucide-react',
  'mapbox-gl',
  'motion',
  'react',
  'react-dom',
  'socket.io-client',
  'tsx',
  'vite',
];

function checkNodeVersion() {
  const major = Number(process.versions.node.split('.')[0] || 0);
  if (!Number.isFinite(major) || major < 20) {
    console.error(
      `[JoyRide Preflight] ERROR: Node.js >= 20 is required (found v${process.versions.node}).`
    );
    process.exit(1);
  }
}

function isPackageInstalled(pkgName) {
  const candidate = path.join(ROOT_DIR, 'node_modules', ...pkgName.split('/'), 'package.json');
  if (fs.existsSync(candidate)) {
    return true;
  }
  try {
    require.resolve(pkgName, { paths: [ROOT_DIR] });
    return true;
  } catch {
    return false;
  }
}

function detectInstallCommand() {
  if (fs.existsSync(path.join(ROOT_DIR, 'bun.lock')) || fs.existsSync(path.join(ROOT_DIR, 'bun.lockb'))) {
    return 'bun install --frozen-lockfile';
  }
  if (fs.existsSync(path.join(ROOT_DIR, 'package-lock.json'))) {
    return 'npm ci';
  }
  return 'npm install';
}

function main() {
  checkNodeVersion();

  const pkgJsonPath = path.join(ROOT_DIR, 'package.json');
  if (!fs.existsSync(pkgJsonPath)) {
    console.error('[JoyRide Preflight] ERROR: package.json not found in workspace root.');
    process.exit(1);
  }

  const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
  const declaredDeps = new Set(Object.keys(pkgJson.dependencies || {}));
  const declaredAll = new Set([
    ...declaredDeps,
    ...Object.keys(pkgJson.devDependencies || {}),
  ]);

  const missingFromManifest = CORE_SERVER_PACKAGES.filter((p) => !declaredDeps.has(p));
  if (missingFromManifest.length > 0) {
    console.error('[JoyRide Preflight] ERROR: Core runtime packages missing from package.json "dependencies":');
    for (const name of missingFromManifest) {
      console.error(`  - ${name}`);
    }
    process.exit(1);
  }

  const packagesToCheck = isProdMode
    ? CORE_SERVER_PACKAGES
    : [...CORE_SERVER_PACKAGES, ...DEV_AND_CLIENT_PACKAGES.filter((p) => declaredAll.has(p))];

  const missingInstalled = packagesToCheck.filter((p) => !isPackageInstalled(p));

  if (missingInstalled.length > 0) {
    const installCmd = detectInstallCommand();
    console.error('');
    console.error('============================================================');
    console.error('  JoyRide PNG — Missing Required Dependencies');
    console.error('============================================================');
    console.error(`  Mode: ${isProdMode ? 'production' : 'development'}`);
    console.error(`  Missing (${missingInstalled.length}):`);
    for (const name of missingInstalled) {
      console.error(`    - ${name}`);
    }
    console.error('');
    console.error(`  Fix: run "${installCmd}" and restart the server.`);
    console.error('============================================================');
    console.error('');
    process.exit(1);
  }

  if (isProdMode && !fs.existsSync(path.join(ROOT_DIR, 'dist', 'index.html'))) {
    console.warn(
      '[JoyRide Preflight] WARN: dist/index.html not found. Run "npm run build" before serving production frontend assets.'
    );
  }
}

main();
