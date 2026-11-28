import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { startAndroidApp } from './app/native';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// App Android: tasto indietro e barre di sistema (app/native.ts); fuori dall'app non fa niente.
startAndroidApp();

// PWA: solo nella build di produzione; in sviluppo /sw.js si autodistrugge (vite.config.ts).
// Anche nell'app Android, che apre la PWA dal server: è il service worker a farla partire offline.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err: unknown) => {
      console.warn('Service worker non registrato:', err);
    });
  });
}
