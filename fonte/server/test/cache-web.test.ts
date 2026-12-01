import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { criarApp } from '../src/app.ts';
import { abrirDb } from '../src/db.ts';
import { Armazem } from '../src/blocos.ts';
import { carregarChaves, novaChaveMestraHex } from '../src/crypto.ts';
import { Nuvem } from '../src/nuvem.ts';
import { lerConfig } from '../src/config.ts';
import { versionarWeb } from '../../scripts/versionar-web.mjs';
import { chromium } from 'playwright';

test('navegação normal supera bundle legado immutable e preserva aba aberta', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pcl-cache-'));
  const web = join(dir, 'web'); mkdirSync(join(web, 'assets'), { recursive: true });
  const index = join(web, 'index.html');
  const bundle = join(web, 'assets/index-Envios01.js');
  const html = '<!doctype html><p id="versao"></p><input id="trabalho"><script src="/assets/index-Envios01.js"></script>';
  writeFileSync(index, html); writeFileSync(bundle, 'document.querySelector("#versao").textContent="versao antiga"');
  const db = abrirDb(join(dir, 'teste.db'));
  const nuvem = new Nuvem(db, new Armazem(join(dir, 'blocos')), carregarChaves({ hex: novaChaveMestraHex() }));
  const config = lerConfig({ PUGOTICLOUD_DADOS: dir, PUGOTICLOUD_WEB: web, PUGOTICLOUD_MASTER_KEY_FILE: join(dir, 'unused'), PUGOTILAB_PROFILE_URL: '' });
  const app = await criarApp(nuvem, config);
  let legado = true;
  // Reproduz a política publicada anteriormente com um nome fixo e cache de um ano.
  app.addHook('onSend', async (req, rep, payload) => {
    if (legado && req.url.startsWith('/assets/')) rep.header('cache-control', 'public, max-age=31536000, immutable');
    return payload;
  });
  const origin = await app.listen({ port: 0, host: '127.0.0.1' });
  const browser = await chromium.launch({ headless: true, ...(process.env.PQA_CHROMIUM ? { executablePath: process.env.PQA_CHROMIUM } : {}) });
  try {
    const page = await browser.newPage();
    await page.goto(origin); await page.waitForFunction(() => document.querySelector('#versao')?.textContent === 'versao antiga');
    await page.locator('#trabalho').fill('trabalho em andamento');
    const antiga = await page.evaluate(() => fetch('/assets/index-Envios01.js').then(r => r.text()));
    legado = false;
    writeFileSync(bundle, 'document.querySelector("#versao").textContent="versao nova"');
    versionarWeb(web);
    const primeira = readFileSync(index, 'utf8'); versionarWeb(web); assert.equal(readFileSync(index, 'utf8'), primeira);
    assert.match(primeira, /\?v=[a-f0-9]{64}/);
    assert.equal(await page.locator('#trabalho').inputValue(), 'trabalho em andamento');
    assert.equal(await page.locator('#versao').innerText(), 'versao antiga');
    // Comprova que o perfil ainda tem o JS antigo; não limpar cache nem desabilitá-lo.
    assert.equal(await page.evaluate(() => fetch('/assets/index-Envios01.js').then(r => r.text())), antiga);
    await page.goto(origin);
    await page.waitForFunction(() => document.querySelector('#versao')?.textContent === 'versao nova');
    for (const path of ['/', '/pasta/qualquer']) assert.equal((await app.inject(path)).headers['cache-control'], 'no-store');
    assert.equal((await app.inject('/assets/index-Envios01.js')).headers['cache-control'], 'no-cache, must-revalidate');
    assert.equal((await app.inject('/assets/inexistente.js')).statusCode, 404);
  } finally { await browser.close(); await app.close(); db.close(); rmSync(dir, { recursive: true, force: true }); }
});
