import type { CapacitorConfig } from '@capacitor/cli';

const role = process.env.VITE_APP_ROLE === 'driver' ? 'driver' : 'rider';

const config: CapacitorConfig = {
  appId: `com.joyridepng.${role}`,
  appName: role === 'driver' ? 'JoyRide PNG Driver' : 'JoyRide PNG',
  webDir: 'dist'
};

export default config;
