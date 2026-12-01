// Fila de envios do navegador: hash por bloco (4 MiB), deduplicação no servidor, retomada,
// pausa/cancelamento e criação das pastas de uma árvore arrastada.
import { Api, ErroApi, type Bloco } from './api.ts';
import { Medidor, ativo, pendente, precisaLoteNovo, resumir, titulo, type Fase, type ItemEnvio } from './envios-logica.ts';
import { mensagemErro } from './avisos.svelte.ts';

export const TAM_BLOCO = 4 * 1024 * 1024;
const SIMULTANEOS = 3;
const TENTATIVAS = 6;

export interface Envio extends ItemEnvio {
  id: number;
  nome: string;
  /** caminho relativo da pasta dentro do destino ('' = direto no destino) */
  pasta: string;
  paiId: string;
  erro: string | null;
}

/** Arquivo a enviar e a subpasta (relativa ao destino) onde ele deve ficar. */
export interface Entrada { arquivo: File; pasta: string }

export const envios = $state({
  itens: [] as Envio[],
  lote: 0,
  /** arquivos encontrados enquanto uma pasta arrastada ainda está sendo lida */
  lendo: 0,
  recolhido: false,
  titulo: '',
  progresso: 1,
});

// Dados pesados ficam fora do $state (File e listas de hash não precisam de proxy).
const arquivos = new Map<number, File>();
const hashes = new Map<number, Bloco[]>();
const parar = new Map<number, 'pausar' | 'cancelar'>();
const pastas = new Map<string, Promise<string>>();
const medidor = new Medidor();
let seq = 0;
let rodando = 0;
let relogio: ReturnType<typeof setInterval> | null = null;

class Interrompido extends Error {}
class Expirou extends Error {}

const aparelho = () => `Navegador – ${navigator.platform || 'web'}`.slice(0, 60);
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

function atualizar(amostrar = false) {
  const r = resumir(envios.itens, envios.lote);
  const temAtivos = envios.itens.some(ativo);
  if (amostrar) medidor.amostrar(r, performance.now(), temAtivos);
  envios.titulo = titulo(r, medidor, envios.lendo, envios.itens.some(pendente));
  envios.progresso = r.progresso;
  if (!envios.itens.some(pendente) && !envios.lendo && relogio) {
    clearInterval(relogio);
    relogio = null;
    medidor.zerar();
  }
}

function ligarRelogio() {
  if (!relogio) relogio = setInterval(() => atualizar(true), 1000);
}

/** Põe arquivos na fila para a pasta paiId. */
export function enviar(paiId: string, lista: Entrada[]) {
  if (!lista.length) return;
  if (precisaLoteNovo(envios.itens)) { envios.lote++; medidor.zerar(); }
  for (const { arquivo, pasta } of lista) {
    const id = ++seq;
    arquivos.set(id, arquivo);
    envios.itens.push({
      id, nome: arquivo.name, pasta, paiId, erro: null,
      fase: 'na_fila', lote: envios.lote, tamanho: arquivo.size, preparado: 0, enviado: 0, reaproveitado: 0,
    });
  }
  envios.recolhido = false;
  ligarRelogio();
  atualizar();
  bombear();
}

/** Arquivos de um <input type=file> (com ou sem webkitdirectory). */
export function deInput(lista: FileList | null): Entrada[] {
  return Array.from(lista ?? [], (arquivo) => {
    const rel = arquivo.webkitRelativePath || '';
    return { arquivo, pasta: rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '' };
  });
}

/** Arquivos (e árvores de pastas) de um arrastar-e-soltar. */
export async function deArrastar(dt: DataTransfer): Promise<Entrada[]> {
  const raizes: FileSystemEntry[] = [];
  const soltos: File[] = [];
  for (const it of Array.from(dt.items)) {
    if (it.kind !== 'file') continue;
    const en = it.webkitGetAsEntry?.();
    if (en) raizes.push(en);
    else { const f = it.getAsFile(); if (f) soltos.push(f); }
  }
  if (!raizes.length) return Array.from(soltos.length ? soltos : dt.files, (arquivo) => ({ arquivo, pasta: '' }));
  const saida: Entrada[] = soltos.map((arquivo) => ({ arquivo, pasta: '' }));
  envios.lendo = 0;
  ligarRelogio();
  try {
    for (const r of raizes) await percorrer(r, '', saida);
  } finally {
    envios.lendo = 0;
    atualizar();
  }
  return saida;
}

async function percorrer(en: FileSystemEntry, pasta: string, saida: Entrada[]) {
  if (en.isFile) {
    const arquivo = await new Promise<File>((ok, falha) => (en as FileSystemFileEntry).file(ok, falha));
    saida.push({ arquivo, pasta });
    envios.lendo++;
    if (envios.lendo % 50 === 0) atualizar();
    return;
  }
  if (!en.isDirectory) return;
  const sub = pasta ? `${pasta}/${en.name}` : en.name;
  const leitor = (en as FileSystemDirectoryEntry).createReader();
  for (;;) {
    const lote = await new Promise<FileSystemEntry[]>((ok, falha) => leitor.readEntries(ok, falha));
    if (!lote.length) break;
    for (const f of lote) await percorrer(f, sub, saida);
  }
}

export function pausar(id: number) {
  const it = envios.itens.find((i) => i.id === id);
  if (!it) return;
  if (it.fase === 'na_fila') it.fase = 'pausado';
  else if (ativo(it)) parar.set(id, 'pausar');
  atualizar();
}

export function retomar(id: number) {
  const it = envios.itens.find((i) => i.id === id);
  if (!it || (it.fase !== 'pausado' && it.fase !== 'erro')) return;
  if (it.fase === 'erro' && precisaLoteNovo(envios.itens)) { envios.lote++; medidor.zerar(); }
  if (it.fase === 'erro') { it.lote = envios.lote; it.enviado = 0; it.reaproveitado = 0; }
  it.fase = 'na_fila';
  it.erro = null;
  ligarRelogio();
  atualizar();
  bombear();
}

export function cancelar(id: number) {
  const it = envios.itens.find((i) => i.id === id);
  if (!it) return;
  if (ativo(it)) parar.set(id, 'cancelar');
  else if (it.fase !== 'concluido') { it.fase = 'cancelado'; liberar(id); }
  atualizar();
}

export const pausarTudo = () => { for (const i of envios.itens) if (pendente(i)) pausar(i.id); };
export const retomarTudo = () => { for (const i of envios.itens) if (i.fase === 'pausado' || i.fase === 'erro') retomar(i.id); };
export const cancelarTudo = () => { for (const i of envios.itens) if (pendente(i) || i.fase === 'pausado') cancelar(i.id); };

/** Tira da lista o que já terminou (concluído ou cancelado). */
export function limpar() {
  envios.itens = envios.itens.filter((i) => i.fase !== 'concluido' && i.fase !== 'cancelado');
  atualizar();
}

export const temPendentes = () => envios.itens.some(pendente);

function liberar(id: number) {
  arquivos.delete(id);
  hashes.delete(id);
  parar.delete(id);
}

function bombear() {
  while (rodando < SIMULTANEOS) {
    const it = envios.itens.find((i) => i.fase === 'na_fila');
    if (!it) return;
    it.fase = 'preparando';
    rodando++;
    void processar(it).finally(() => { rodando--; atualizar(); bombear(); });
  }
}

function checar(id: number) {
  if (parar.has(id)) throw new Interrompido();
}

/** Repete chamadas que falharam por rede, 5xx, 408 ou 429, com espera crescente. */
async function comRetry<T>(id: number, f: () => Promise<T>): Promise<T> {
  for (let n = 0; ; n++) {
    checar(id);
    try {
      return await f();
    } catch (e) {
      const st = e instanceof ErroApi ? e.status : 0;
      const temporario = !(e instanceof ErroApi) || st >= 500 || st === 408 || st === 429;
      if (!temporario || n >= TENTATIVAS - 1) throw e;
      await espera(Math.min(1000 * 2 ** n, 30_000));
      while (!navigator.onLine) { checar(id); await espera(2000); }
    }
  }
}

async function sha256(b: Blob): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', await b.arrayBuffer()));
  return Array.from(h, (x) => x.toString(16).padStart(2, '0')).join('');
}

async function prepararBlocos(it: Envio, arquivo: File): Promise<Bloco[]> {
  const prontos = hashes.get(it.id);
  if (prontos) { it.preparado = it.tamanho; return prontos; }
  const blocos: Bloco[] = [];
  it.preparado = 0;
  for (let ini = 0; ini < arquivo.size || (ini === 0 && blocos.length === 0); ini += TAM_BLOCO) {
    checar(it.id);
    const parte = arquivo.slice(ini, ini + TAM_BLOCO);
    blocos.push({ sha256: await sha256(parte), tamanho: parte.size });
    it.preparado += parte.size;
    if (arquivo.size === 0) break;
  }
  hashes.set(it.id, blocos);
  return blocos;
}

/** Garante que a subpasta exista dentro de paiId; reaproveita a que já existir com o mesmo nome. */
function garantirPasta(paiId: string, caminho: string): Promise<string> {
  if (!caminho) return Promise.resolve(paiId);
  const chave = `${paiId}/${caminho}`;
  let p = pastas.get(chave);
  if (!p) {
    const corte = caminho.lastIndexOf('/');
    const nome = caminho.slice(corte + 1);
    p = garantirPasta(paiId, corte < 0 ? '' : caminho.slice(0, corte)).then((pai) => criarOuAchar(pai, nome));
    pastas.set(chave, p);
    p.catch(() => pastas.delete(chave));
  }
  return p;
}

async function criarOuAchar(paiId: string, nome: string): Promise<string> {
  try {
    return (await Api.criarPasta(paiId, nome)).id;
  } catch (e) {
    if (!(e instanceof ErroApi && e.status === 409)) throw e;
    let cursor: string | null = null;
    do {
      const pg = await Api.itens(paiId, cursor, 500);
      const achou = pg.itens.find((n) => n.tipo === 'pasta' && n.nome === nome);
      if (achou) return achou.id;
      cursor = pg.proximo;
    } while (cursor);
    throw e;
  }
}

async function processar(it: Envio) {
  const arquivo = arquivos.get(it.id);
  if (!arquivo) { it.fase = 'erro'; it.erro = 'Arquivo não está mais disponível. Escolha-o de novo.'; return; }
  try {
    const destino = await comRetry(it.id, () => garantirPasta(it.paiId, it.pasta));
    const blocos = await prepararBlocos(it, arquivo);
    for (let reinicios = 0; ; reinicios++) {
      try {
        await enviarUmaVez(it, arquivo, destino, blocos);
        break;
      } catch (e) {
        if (e instanceof Expirou && reinicios < 3) continue;
        throw e instanceof Expirou ? new Error('O envio expirou no servidor.') : e;
      }
    }
    it.fase = 'concluido';
    it.enviado = it.tamanho;
    liberar(it.id);
  } catch (e) {
    const pedido = parar.get(it.id);
    parar.delete(it.id);
    if (e instanceof Interrompido && pedido === 'pausar') { it.fase = 'pausado'; return; }
    if (e instanceof Interrompido) { it.fase = 'cancelado'; liberar(it.id); return; }
    it.fase = 'erro';
    it.erro = mensagemErro(e);
  }
}

async function enviarUmaVez(it: Envio, arquivo: File, destino: string, blocos: Bloco[]) {
  it.fase = 'enviando' satisfies Fase;
  const { envioId, faltam } = await comRetry(it.id, () =>
    Api.iniciarEnvio({ paiId: destino, nome: it.nome, tamanho: it.tamanho, blocos }));
  const falta = new Set(faltam);
  it.reaproveitado = blocos.reduce((s, b, i) => (falta.has(i) ? s : s + b.tamanho), 0);
  it.enviado = it.reaproveitado;
  for (const ordem of faltam) {
    const ini = ordem * TAM_BLOCO;
    const parte = arquivo.slice(ini, ini + blocos[ordem]!.tamanho);
    try {
      await comRetry(it.id, () => Api.enviarBloco(envioId, ordem, parte));
    } catch (e) {
      if (e instanceof ErroApi && e.status === 404) throw new Expirou();
      throw e;
    }
    it.enviado += parte.size;
  }
  checar(it.id);
  it.fase = 'concluindo';
  try {
    await comRetry(it.id, () => Api.concluirEnvio(envioId, aparelho()));
  } catch (e) {
    if (e instanceof ErroApi && e.status === 409) return; // já concluído
    if (e instanceof ErroApi && e.status === 404) throw new Expirou();
    throw e;
  }
}

addEventListener('beforeunload', (ev) => {
  if (temPendentes()) ev.preventDefault();
});
