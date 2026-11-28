import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { androidApp, startAndroidApp } from './app/native';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// App Android: splash, barre di sistema e tasto indietro (app/native.ts).
if (androidApp) startAndroidApp();

// PWA: solo nella build di produzione; in sviluppo /sw.js si autodistrugge (vite.config.ts).
// Anche nell'app Android, che apre la PWA dal server: è il service worker a farla partire offline.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err: unknown) => {
      console.warn('Service worker non registrato:', err);
    });
  });
}
