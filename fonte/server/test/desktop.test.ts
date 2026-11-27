import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { abrirDb } from '../src/db.ts';
import { Armazem } from '../src/blocos.ts';
import { carregarChaves, novaChaveMestraHex } from '../src/crypto.ts';
import { Nuvem } from '../src/nuvem.ts';
import { criarApp } from '../src/app.ts';
import { Sessoes, COOKIE } from '../src/sessoes.ts';
import type { Config } from '../src/config.ts';

const origem = 'https://cloud.example';
const headers = { 'x-pugoti': '1', origin: origem };
async function ambiente() {
  const dir = mkdtempSync(join(tmpdir(), 'pcl-desktop-'));
  const db = abrirDb(join(dir, 'teste.db'));
  const nuvem = new Nuvem(db, new Armazem(join(dir, 'blocos')), carregarChaves({ hex: novaChaveMestraHex() }));
  const config: Config = { porta: 3170, host: '127.0.0.1', dados: dir, arquivoChave: '', origem,
    loginDev: true, loginDevConteiner: false, web: join(dir, 'web'), producao: false,
    usuarios: ['alice', 'bob'], administradores: ['alice'], urlPerfil: null, urlLogin: 'https://auth.example/auth', urlSair: 'https://auth.example/logout' };
  const app = await criarApp(nuvem, config);
  const alice = nuvem.garantirUsuario('alice', 'Alice', 'https://auth.example/auth/avatar/alice');
  const bob = nuvem.garantirUsuario('bob', 'Bob');
  const sessoes = new Sessoes(db);
  const cookie = `${COOKIE}=${sessoes.criar(alice.id).token}`;
  const cookieBob = `${COOKIE}=${sessoes.criar(bob.id).token}`;
  const iniciar = async () => {
    const r = await app.inject({ method: 'POST', url: '/api/desktop/autorizacoes', headers, payload: { nome: 'Meu PC' } });
    assert.equal(r.statusCode, 200);
    return r.json();
  };
  const consultar = (segredo: string) => app.inject({ method: 'POST', url: '/api/desktop/consultar', headers, payload: { segredo } });
  const decidir = (a: { id: string; codigo: string }, permitir = true, extra = {}) => app.inject({
    method: 'POST', url: `/api/desktop/autorizacoes/${a.id}/decidir`, headers: { ...headers, cookie, ...extra },
    payload: { permitir, codigo: a.codigo },
  });
  return { app, db, nuvem, config, alice, bob, cookie, cookieBob, iniciar, consultar, decidir,
    fim: async () => { await app.close(); db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('servidor → autorização no navegador → Bearer → pastas; consulta repetível e revogação', async () => {
  const a = await ambiente();
  try {
    assert.equal((await a.app.inject('/api/desktop/config')).json().produto, 'pugoticloud');
    const login = await a.iniciar();
    assert.equal((await a.consultar(login.segredo)).json().estado, 'pendente');
    assert.equal((await a.decidir(login)).statusCode, 200);
    const r = (await a.consultar(login.segredo)).json();
    assert.equal(r.estado, 'autorizado');
    assert.deepEqual((await a.consultar(login.segredo)).json(), r);
    const auth = { authorization: `Bearer ${r.token}` };
    const eu = (await a.app.inject({ url: '/api/eu', headers: auth })).json();
    assert.equal(eu.administrador, true);
    assert.equal(eu.avatar, 'https://auth.example/auth/avatar/alice');
    assert.equal(eu.login, 'alice');
    assert.equal((await a.app.inject({ url: `/api/nos/${eu.raizId}/itens`, headers: auth })).statusCode, 200);
    assert.equal((await a.app.inject({ url: `/api/nos/${a.nuvem.raiz(a.bob.id).id}/itens`, headers: auth })).statusCode, 404);
    const linhas = JSON.stringify(a.db.prepare('SELECT * FROM autorizacoes_desktop').all()) + JSON.stringify(a.db.prepare('SELECT * FROM dispositivos').all());
    assert.equal(linhas.includes(login.segredo), false);
    assert.equal(linhas.includes(r.token), false);
    assert.equal((await a.decidir(login)).statusCode, 409);
    assert.equal((await a.app.inject({ method: 'DELETE', url: `/api/desktop/dispositivos/${r.dispositivoId}`, headers: { ...headers, cookie: a.cookieBob } })).statusCode, 404);
    assert.equal((await a.app.inject({ method: 'DELETE', url: `/api/desktop/dispositivos/${r.dispositivoId}`, headers: { ...headers, ...auth } })).statusCode, 200);
    assert.equal((await a.app.inject({ url: '/api/eu', headers: { ...auth, cookie: a.cookie } })).statusCode, 401);
    assert.equal((await a.consultar(login.segredo)).statusCode, 410);
  } finally { await a.fim(); }
});

test('aprovação exige sessão, código correto, origem e cabeçalho; dispositivo não aprova outro', async () => {
  const a = await ambiente();
  try {
    const login = await a.iniciar();
    assert.equal((await a.decidir(login, true, { cookie: '' })).statusCode, 401);
    assert.equal((await a.decidir(login, true, { origin: 'https://outro.example' })).statusCode, 403);
    assert.equal((await a.decidir(login, true, { 'x-pugoti': '' })).statusCode, 403);
    assert.equal((await a.decidir({ ...login, codigo: 'ERRADO' })).statusCode, 400);
    const info = (await a.app.inject({ url: `/api/desktop/autorizacoes/${login.id}`, headers: { cookie: a.cookie } })).json();
    assert.equal(info.codigo, undefined);
    assert.equal(info.segredo, undefined);
    await a.decidir(login);
    const { token } = (await a.consultar(login.segredo)).json();
    const outro = await a.iniciar();
    assert.equal((await a.decidir(outro, true, { authorization: `Bearer ${token}` })).statusCode, 403);
    a.config.usuarios = ['bob'];
    assert.equal((await a.app.inject({ url: '/api/eu', headers: { authorization: `Bearer ${token}` } })).statusCode, 401);
  } finally { await a.fim(); }
});

test('recusa, expiração, entradas inválidas e página sem dependência do bundle', async () => {
  const a = await ambiente();
  try {
    const login = await a.iniciar();
    await a.decidir(login, false);
    assert.deepEqual((await a.consultar(login.segredo)).json(), { estado: 'negado' });
    a.db.prepare('UPDATE autorizacoes_desktop SET expira_em = 0').run();
    assert.equal((await a.consultar(login.segredo)).statusCode, 410);
    assert.equal((await a.consultar('invalido')).statusCode, 400);
    assert.equal((await a.app.inject({ method: 'POST', url: '/api/desktop/autorizacoes', headers, payload: { nome: 123 } })).statusCode, 400);
    const pagina = await a.app.inject(`/desktop/autorizar/${login.id}`);
    assert.equal(pagina.statusCode, 200);
    assert.match(pagina.headers['content-security-policy'] as string, /frame-ancestors 'none'/);
    assert.equal(pagina.headers['cache-control'], 'no-store');
  } finally { await a.fim(); }
});
