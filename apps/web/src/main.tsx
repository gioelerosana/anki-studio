import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { captureAuthorizeRequest } from './app/authorize';
import { captureLinkCode } from './app/link';
import { startAndroidApp } from './app/native';
import './index.css';

// Prima di tutto, anche del controllo della sessione: il codice di una TV nell'URL del QR e la
// richiesta di un'app OAuth non devono finire nel `next` del login (app/link.ts, app/authorize.ts).
captureLinkCode();
captureAuthorizeRequest();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// App Android: tasto indietro e barre di sistema (app/native.ts); fuori dall'app non fa niente.
startAndroidApp();

// PWA: solo nella build di produzione; in sviluppo /sw.js si autodistrugge (vite.config.ts).
// Anche nell'app Android, che apre la PWA dal server: è il service worker a farla partire offline.
// Non nell'app desktop: la build è sul disco accanto al backend locale e una shell in cache
// mostrerebbe la versione precedente al primo avvio dopo un aggiornamento del pacchetto.
if (import.meta.env.PROD && 'serviceWorker' in navigator && !window.ankiDesktop) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err: unknown) => {
      console.warn('Service worker non registrato:', err);
    });
  });
}
