import { describe, expect, it } from 'vitest';
import { formatCode, isTvPath, isTvUserAgent, linkUrl, normalizeCode } from './tv';
import { parentRoute, parseRoute, routeToHash } from './route';

// User-Agent veri (o quasi) delle TV e di dispositivi che NON devono sembrare TV: un falso
// positivo toglierebbe il login automatico a un telefono o a un computer.
const TVS = [
  // LG webOS 24 e un webOS più vecchio
  'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36 WebAppManager',
  'Mozilla/5.0 (Linux; NetCast; U) AppleWebKit/537.31 (KHTML, like Gecko) Chrome/26.0.1410.33 Safari/537.31 SmartTV/6.0',
  'Mozilla/5.0 (webOS; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.79 Safari/537.36',
  // Samsung Tizen
  'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.0) AppleWebKit/537.36 (KHTML, like Gecko) 76.0.3809.146/6.0 TV Safari/537.36',
  // HbbTV (Philips), Android TV (Sony), Fire TV, Chromecast con Google TV
  'Opera/9.80 (Linux mips; U; HbbTV/1.1.1 (; Philips; ; ; ; ) CE-HTML/1.0 NETTV/3.2.1; en) Presto/2.6.33 Version/10.70',
  'Mozilla/5.0 (Linux; Android 12; BRAVIA 4K VH2 Build/STT1.211025.001.Z4) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0 Safari/537.36',
  'Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7633) AppleWebKit/537.36 (KHTML, like Gecko) Silk/112.3.1 like Chrome/112.0 Safari/537.36',
  'Mozilla/5.0 (Linux; Android 12; Chromecast) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0 Safari/537.36 CrKey/1.56.500000 DeviceType/AndroidTV',
];

const NOT_TVS = [
  'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36 AnkiStudioAndroid/26.1.0',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  // orologio Samsung: Tizen ma non TV
  'Mozilla/5.0 (Linux; Tizen 5.5; SAMSUNG SM-R820) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/1.0 Chrome/69.0 Mobile Safari/537.36',
];

describe('riconoscimento della TV', () => {
  it.each(TVS)('TV: %s', (ua) => expect(isTvUserAgent(ua)).toBe(true));
  it.each(NOT_TVS)('non TV: %s', (ua) => expect(isTvUserAgent(ua)).toBe(false));

  it('`/tv` forza la schermata della TV, altri percorsi no', () => {
    expect(isTvPath('/tv')).toBe(true);
    expect(isTvPath('/tv/')).toBe(true);
    expect(isTvPath('/')).toBe(false);
    expect(isTvPath('/tvx')).toBe(false);
    expect(isTvPath('/api/tv')).toBe(false);
  });
});

describe('codice', () => {
  it('si mostra in due gruppi e si accetta come lo scrive una persona', () => {
    expect(formatCode('ACDE3479')).toBe('ACDE-3479');
    expect(normalizeCode(' acde-3479 ')).toBe('ACDE3479');
  });

  it('il QR apre «Collega un dispositivo» con il codice, e solo quello', () => {
    expect(linkUrl('https://anki.jshep.xyz', 'ACDE3479')).toBe('https://anki.jshep.xyz/#/link?code=ACDE3479');
  });

  it('la rotta #/link esiste e torna ai dispositivi', () => {
    const route = parseRoute('#/link?code=ACDE3479');
    expect(route).toEqual({ name: 'link' });
    expect(routeToHash(route)).toBe('#/link');
    expect(parentRoute(route)).toEqual({ name: 'settings', section: 'devices' });
    expect(parseRoute('#/settings/devices')).toEqual({ name: 'settings', section: 'devices' });
  });
});
