import { describe, expect, it } from 'vitest';
import { parentRoute, parseRoute } from './route';

// Il tasto indietro di Android (native/android.ts) segue parentRoute: deve portare dove porta il
// pulsante in alto a sinistra di ogni schermata.
describe('parentRoute', () => {
  it('dalla home non si torna da nessuna parte', () => {
    expect(parentRoute(parseRoute('#/'))).toBeNull();
  });

  it('studio, libreria, impostazioni e telecomando tornano ai mazzi', () => {
    for (const hash of ['#/study/12', '#/library', '#/settings', '#/settings/decks/12', '#/remote']) {
      expect(parentRoute(parseRoute(hash))).toEqual({ name: 'decks' });
    }
  });

  it('«Aggiungi» torna allo studio del mazzo da cui si è partiti', () => {
    expect(parentRoute(parseRoute('#/add?deck=12'))).toEqual({ name: 'study', deckId: 12 });
    expect(parentRoute(parseRoute('#/add'))).toEqual({ name: 'decks' });
  });

  it('il consenso a un’app OAuth torna agli agenti, anche con la richiesta ancora nell’hash', () => {
    expect(parseRoute('#/authorize?request=abc')).toEqual({ name: 'authorize' });
    expect(parentRoute(parseRoute('#/authorize'))).toEqual({ name: 'settings', section: 'agents' });
  });
});
