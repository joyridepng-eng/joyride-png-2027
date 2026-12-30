const __role = import.meta.env.VITE_APP_ROLE === "driver" ? "driver" : "rider";
const __iconHref = __role === "driver" ? "/driver-icon.png" : "/rider-icon.png";
const __iconEl = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
if (__iconEl) {
  __iconEl.href = __iconHref;
}
document.title = __role === "driver" ? "JoyRide PNG Driver" : "JoyRide PNG Rider";

import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
