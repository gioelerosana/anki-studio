import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { androidVersion } from './version.mjs';

const base = { packageVersion: '26.0.1' };

describe('androidVersion', () => {
  it('release dal tag vAA.V.M', () => {
    assert.deepEqual(androidVersion({ ...base, refType: 'tag', refName: 'v26.0.1' }), {
      name: '26.0.1',
      code: 26000199,
      release: true,
    });
    assert.equal(androidVersion({ ...base, refType: 'tag', refName: 'v26.12.34' }).code, 26123499);
  });

  it('le rc vengono prima della release e dopo la precedente', () => {
    const rc = androidVersion({ ...base, refType: 'tag', refName: 'v26.0.1-rc.2' });
    assert.equal(rc.name, '26.0.1-rc.2');
    assert.equal(rc.code, 26000102);
    assert.ok(rc.code > androidVersion({ ...base, refType: 'tag', refName: 'v26.0.0' }).code);
    assert.ok(rc.code < androidVersion({ ...base, refType: 'tag', refName: 'v26.0.1' }).code);
  });

  it('il codice sale con anno, versione e release minore', () => {
    const codes = ['v26.0.9', 'v26.1.0', 'v26.9.99', 'v27.0.1'].map(
      (refName) => androidVersion({ ...base, refType: 'tag', refName }).code,
    );
    assert.deepEqual([...codes].sort((a, b) => a - b), codes);
  });

  it('rifiuta tag fuori schema', () => {
    for (const refName of [
      '26.0.1',
      'v2026.0.1',
      'v26.100.1',
      'v26.0.1-beta.1',
      'v26.0.1-rc.0',
      'v26.0.1-rc.99',
      // zeri iniziali: stesso versionCode di v26.2.4 e di rc.1
      'v26.02.4',
      'v26.2.04',
      'v26.0.1-rc.01',
    ]) {
      assert.throws(() => androidVersion({ ...base, refType: 'tag', refName }), refName);
    }
  });

  it('build di prova: numero della run e commit', () => {
    assert.deepEqual(androidVersion({ ...base, refType: 'branch', refName: 'main', runNumber: '42', sha: 'abcdef0123456' }), {
      name: '26.0.1-dev.42.gabcdef0',
      code: 42,
      release: false,
    });
    assert.throws(() => androidVersion({ ...base, refType: 'branch', runNumber: '0' }));
  });
});
