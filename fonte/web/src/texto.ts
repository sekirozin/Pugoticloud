// Arquivos de texto no Pugotitext: o que pode ser editado, em que linguagem abre, e como ler/salvar.
// Salvar usa o mesmo envio em blocos de 4 MiB do resto da nuvem (dedup no servidor, versão nova a cada gravação).
import { Api, urlConteudo, type No } from './api.ts';

export const TAM_BLOCO = 4 * 1024 * 1024;
/** Acima disso o arquivo abre só para baixar/visualizar: o editor não é para arquivos enormes. */
export const LIMITE_EDITOR = 5 * 1024 * 1024;

// Extensão → id de linguagem do Pugoti Editor (mesmos apelidos de editor-notas.js).
const LINGUAGEM: Record<string, string> = {
  md: 'markdown', markdown: 'markdown',
  txt: 'texto', text: 'texto', log: 'texto', csv: 'texto', tsv: 'texto', ini: 'texto', conf: 'texto', cfg: 'texto',
  toml: 'texto', env: 'texto', properties: 'texto', srt: 'texto', gitignore: 'texto', editorconfig: 'texto',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript', svelte: 'html', vue: 'html',
  py: 'python', sql: 'sql', html: 'html', htm: 'html', xml: 'html', svg: 'html',
  css: 'css', scss: 'css', json: 'json', jsonc: 'json', yaml: 'yaml', yml: 'yaml',
  sh: 'bash', bash: 'bash', zsh: 'bash', fish: 'bash', ps1: 'powershell',
  cs: 'csharp', java: 'java', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp',
  lua: 'lua', go: 'go', rs: 'rust', rb: 'ruby', swift: 'swift',
};
// Nomes sem extensão que são texto.
const NOMES: Record<string, string> = { dockerfile: 'dockerfile', makefile: 'texto', readme: 'markdown', license: 'texto', '.gitignore': 'texto', '.env': 'texto' };

const extensao = (nome: string) => {
  const n = nome.toLowerCase();
  const p = n.lastIndexOf('.');
  return p > 0 ? n.slice(p + 1) : p === 0 ? n.slice(1) : '';
};

/** Linguagem em que o arquivo abre no editor; desconhecido vira texto simples. */
export function linguagemDoNome(nome: string): string {
  const n = nome.trim().toLowerCase();
  return NOMES[n] ?? LINGUAGEM[extensao(n)] ?? 'texto';
}

/** O arquivo abre no Pugotitext? (texto conhecido pela extensão ou pelo mime, até 5 MiB) */
export function editavel(no: Pick<No, 'tipo' | 'nome' | 'mime' | 'tamanho'>): boolean {
  if (no.tipo !== 'arquivo' || no.tamanho > LIMITE_EDITOR) return false;
  const n = no.nome.trim().toLowerCase();
  if (n in NOMES || extensao(n) in LINGUAGEM) return true;
  const m = no.mime ?? '';
  return m.startsWith('text/') || /^application\/(json|xml|javascript|x-sh|sql|yaml|toml)/.test(m);
}

/** Lê o conteúdo como UTF-8. Falha (em vez de estragar o arquivo) se não for texto válido. */
export async function lerTexto(no: No): Promise<string> {
  const r = await fetch(urlConteudo(no.id), { credentials: 'same-origin' });
  if (!r.ok) throw new Error(`Não foi possível abrir o arquivo (erro ${r.status}).`);
  const bytes = await r.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, '');
  } catch {
    throw new Error('Este arquivo não é texto UTF-8; abra pela prévia ou baixe.');
  }
}

const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');

/** Blocos de 4 MiB com SHA-256, como o servidor espera. */
export async function blocosDe(dados: Uint8Array<ArrayBuffer>): Promise<Array<{ sha256: string; tamanho: number; parte: Uint8Array<ArrayBuffer> }>> {
  const saida = [];
  for (let i = 0; i < dados.length; i += TAM_BLOCO) {
    const parte = dados.slice(i, Math.min(i + TAM_BLOCO, dados.length));
    saida.push({ sha256: hex(await crypto.subtle.digest('SHA-256', parte)), tamanho: parte.length, parte });
  }
  return saida;
}

/**
 * Grava texto como arquivo. Com versaoBase vira versão nova desse arquivo; se outra pessoa mudou o arquivo
 * antes, o servidor guarda esta gravação como cópia de conflito (conflito = true) e nada se perde.
 * exclusivo: arquivo novo; se o nome já existir, também vira cópia de conflito em vez de sobrescrever.
 */
export async function salvarTexto(o: { paiId: string; nome: string; texto: string; versaoBase?: string | null; exclusivo?: boolean }): Promise<{ no: No; conflito: boolean }> {
  return salvarDados({ ...o, dados: new TextEncoder().encode(o.texto), aparelho: 'Pugotitext' });
}

/** Grava bytes como arquivo (mesmas regras de versão-base/exclusivo de salvarTexto). */
export async function salvarDados(o: { paiId: string; nome: string; dados: Uint8Array<ArrayBuffer>; versaoBase?: string | null; exclusivo?: boolean; aparelho?: string }): Promise<{ no: No; conflito: boolean }> {
  const dados = o.dados;
  const blocos = await blocosDe(dados);
  const { envioId, faltam } = await Api.iniciarEnvio({
    paiId: o.paiId,
    nome: o.nome,
    tamanho: dados.length,
    blocos: blocos.map(({ sha256, tamanho }) => ({ sha256, tamanho })),
    versaoBase: o.versaoBase ?? undefined,
    exclusivo: o.exclusivo,
  });
  for (const i of faltam) await Api.enviarBloco(envioId, i, new Blob([blocos[i].parte]));
  return Api.concluirEnvio(envioId, o.aparelho ?? 'Pugoticloud');
}
