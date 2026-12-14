import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { applyDwell } from '../public/dwell.js';

test('Worker loads with only the runtime modules included in an Intrastack deploy', async () => {
  const root = new URL('../', import.meta.url);
  const config = JSON.parse(await readFile(new URL('intrastack.config.json', root), 'utf8'));
  const packed = await mkdtemp(join(tmpdir(), 'lightshow-runtime-'));
  try {
    await mkdir(join(packed, '.intrastack'));
    await copyFile(new URL(config.mainModule, root), join(packed, config.mainModule));
    await copyFile(new URL('.intrastack/sdk.mjs', root), join(packed, '.intrastack/sdk.mjs'));
    // Assets are served over HTTP; they are intentionally absent as ES modules.
    const loaded = await import(pathToFileURL(join(packed, config.mainModule)).href);
    assert.equal(typeof loaded.default.fetch, 'function');
    assert.ok(loaded.intrastackAutomations);
    assert.ok(loaded.intrastackWebhooks);
  } finally {
    await rm(packed, { recursive: true, force: true });
  }
});

test('self-contained Worker dwell matches the design-page dwell', async () => {
  const source = await readFile(new URL('../worker.mjs', import.meta.url), 'utf8');
  const context = vm.createContext({});
  vm.runInContext(source.slice(source.indexOf('function applyDwell('), source.indexOf('function dwellProgram(')), context);
  const pulses = [
    { startMs: 100, durationMs: 10 },
    { startMs: 200, durationMs: 20 },
    { startMs: 700, durationMs: 800 },
    { startMs: 1600, durationMs: 1 },
  ];
  for (const dwellMs of [0, 300, 500, 2000]) {
    const actual = context.applyDwell(pulses, dwellMs, 5000);
    assert.deepEqual(JSON.parse(JSON.stringify(actual)), applyDwell(pulses, dwellMs, 5000));
  }
  assert.equal(pulses[0].durationMs, 10);
});
