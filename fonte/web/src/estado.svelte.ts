// Estado global: rota (pushState), sessão e sincronização em tempo real (ws → /api/mudancas).
import { Api, ErroApi, type Config, type Eu, type Mudanca } from './api.ts';
import { limparPastas } from './pastas-cache.ts';
import { lerRota, urlRota, type Rota } from './rotas.ts';

export const app = $state({
  rota: lerRota(location.pathname, location.search) as Rota,
  config: null as Config | null,
  eu: null as Eu | null,
  /** 'carregando' até saber se há sessão */
  sessao: 'carregando' as 'carregando' | 'sim' | 'nao',
  online: true,
  /** incrementa a cada lote de mudanças recebido; as telas observam para recarregar */
  versao: 0,
  /** Mudanças do último lote do servidor; null quando a recarga veio de uma ação local (recarregar tudo). */
  ultimas: null as Mudanca[] | null,
});

export function navegar(r: Rota, substituir = false) {
  const url = urlRota(r);
  if (url !== location.pathname + location.search) {
    if (substituir) history.replaceState(null, '', url);
    else history.pushState(null, '', url);
  }
  app.rota = r;
}

// Só troca a rota se a URL mudou: Voltar que apenas fecha uma janela (camadas.svelte.ts) fica na mesma URL.
addEventListener('popstate', () => {
  if (urlRota(app.rota) !== location.pathname + location.search) app.rota = lerRota(location.pathname, location.search);
});

/** Intercepta cliques em <a href="/..."> internos para navegar sem recarregar. */
export function linkInterno(e: MouseEvent) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = (e.target as Element).closest('a');
  if (!a || a.target || a.hasAttribute('download') || a.hasAttribute('data-externo')) return;
  const u = new URL(a.href, location.href);
  if (u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  e.preventDefault();
  navegar(lerRota(u.pathname, u.search));
}

// ---------- sessão ----------

export async function iniciar() {
  try { app.config = await Api.config(); } catch { /* segue sem config */ }
  if (app.rota.tela === 'publico') { app.sessao = 'nao'; return; }
  await carregarEu();
}

export async function carregarEu() {
  try {
    app.eu = await Api.eu();
    app.sessao = 'sim';
    conectar();
  } catch (e) {
    app.eu = null;
    app.sessao = 'nao';
    if (!(e instanceof ErroApi && e.status === 401)) throw e;
  }
}

export async function sair() {
  desconectar();
  limparPastas();
  try { await Api.sair(); } catch { /* ignora */ }
  app.eu = null;
  app.sessao = 'nao';
  if (app.config?.urlSair) location.href = app.config.urlSair;
  else navegar({ tela: 'pasta', id: null }, true);
}

// ---------- tempo real ----------

type Ouvinte = (m: Mudanca[]) => void;
const ouvintes = new Set<Ouvinte>();
/** Registra um ouvinte de mudanças; devolve a função para cancelar. */
export function aoMudar(f: Ouvinte) { ouvintes.add(f); return () => { ouvintes.delete(f); }; }

let ws: WebSocket | null = null;
let seq = -1;
let espera = 1000;
let timer: ReturnType<typeof setTimeout> | null = null;
let buscando = false;
let deNovo = false;
let agrupando: ReturnType<typeof setTimeout> | null = null;

async function buscarMudancas() {
  if (buscando) { deNovo = true; return; }
  buscando = true;
  try {
    do {
      deNovo = false;
      if (seq < 0) { seq = (await Api.mudancas(Number.MAX_SAFE_INTEGER)).seq; continue; }
      const r = await Api.mudancas(seq);
      seq = r.seq;
      if (r.mudancas.length) {
        app.ultimas = r.mudancas;
        app.versao++;
        for (const f of ouvintes) f(r.mudancas);
        if (r.mudancas.length >= 1000) deNovo = true;
      }
    } while (deNovo);
  } catch (e) {
    if (e instanceof ErroApi && e.status === 401) { desconectar(); app.sessao = 'nao'; app.eu = null; }
  } finally { buscando = false; }
}

function conectar() {
  if (ws || app.sessao !== 'sim') return;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const s = new WebSocket(`${proto}//${location.host}/api/ws`);
  ws = s;
  s.onopen = () => { espera = 1000; app.online = true; void buscarMudancas(); };
  // Agrupa avisos: com o desktop enviando milhares de arquivos chega um aviso por arquivo.
  s.onmessage = () => {
    if (agrupando) return;
    agrupando = setTimeout(() => { agrupando = null; void buscarMudancas(); }, 1500);
  };
  s.onclose = (ev) => {
    if (ws !== s) return;
    ws = null;
    if (ev.code === 4401) { app.sessao = 'nao'; app.eu = null; return; }
    if (ev.code === 4403) return;
    app.online = false;
    timer = setTimeout(() => { timer = null; conectar(); }, espera);
    espera = Math.min(espera * 2, 30_000);
  };
}

function desconectar() {
  if (timer) clearTimeout(timer);
  timer = null;
  const s = ws;
  ws = null;
  s?.close();
  seq = -1;
}

addEventListener('online', () => { if (!ws && app.sessao === 'sim') { espera = 1000; conectar(); } });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && app.sessao === 'sim') { if (!ws) conectar(); else void buscarMudancas(); }
});
