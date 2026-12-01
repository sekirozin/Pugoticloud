// Importa uma pasta do disco para a nuvem de um usuário (ex.: dados antigos do Nextcloud).
// Só lê a origem. Pode rodar de novo: pastas existentes são reaproveitadas e arquivos com o mesmo tamanho são pulados.
// Roda ao lado do servidor no mesmo SQLite: quando o banco está ocupado ("database is locked"), espera e tenta de novo,
// em vez de desistir (antes, uma pasta que falhava levava junto tudo o que havia dentro dela).
// Uso: node src/importar.ts <pasta-origem> <login> [Pasta1,Pasta2,...]   (a lista limita às pastas de topo indicadas)
import { open, readdir } from 'node:fs/promises';
import { statfsSync } from 'node:fs';
import { join } from 'node:path';
import { BLOCO_PADRAO, Nuvem, validarNome, type No } from './nuvem.ts';
import { sha256Hex } from './crypto.ts';

class ParadaDisco extends Error {}
/** Pasta cujo disco é vigiado; a importação para se o espaço livre ficar baixo. */
export let vigiarDisco = '';

/** Erro de concorrência do SQLite: vale esperar e repetir. */
export const ocupado = (e: unknown) => /database is locked|SQLITE_BUSY/i.test(String((e as Error)?.message ?? e));

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Repete `f` enquanto o banco estiver ocupado, com espera crescente (0,25 s até 15 s; ~2 min no total). */
export async function comRetentativa<T>(f: () => T | Promise<T>, tentativas = 14, esperaInicial = 250): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await f();
    } catch (e) {
      if (!ocupado(e) || n >= tentativas) throw e;
      await dormir(Math.min(esperaInicial * 2 ** (n - 1), 15_000));
    }
  }
}

export interface Resumo {
  pastas: number;
  arquivos: number;
  pulados: number;
  bytes: number;
  erros: string[];
}

/** Troca caracteres que a nuvem não aceita, para não perder arquivos por causa do nome. */
export function nomeSeguro(bruto: string): string {
  let n = bruto.normalize('NFC').trim().replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/, '_');
  if (!n) n = 'sem nome';
  while (Buffer.byteLength(n) > 255) n = n.slice(0, -1);
  return n;
}

function filhos(nuvem: Nuvem, uid: string, pastaId: string): Map<string, No> {
  const mapa = new Map<string, No>();
  let cursor: string | undefined;
  do {
    const r = nuvem.listar(uid, pastaId, { cursor, limite: 1000 });
    for (const no of r.itens) mapa.set(validarNome(no.nome).chave, no);
    cursor = r.proximo ?? undefined;
  } while (cursor);
  return mapa;
}

async function lerBloco(caminho: string, inicio: number, tamanho: number): Promise<Buffer> {
  const fh = await open(caminho, 'r');
  try {
    const buf = Buffer.alloc(tamanho);
    const { bytesRead } = await fh.read(buf, 0, tamanho, inicio);
    if (bytesRead !== tamanho) throw new Error('arquivo mudou durante a leitura');
    return buf;
  } finally {
    await fh.close();
  }
}

async function enviarArquivo(nuvem: Nuvem, uid: string, paiId: string, nome: string, caminho: string): Promise<number> {
  const fh = await open(caminho, 'r');
  const blocos: Array<{ sha256: string; tamanho: number }> = [];
  let total = 0;
  try {
    const buf = Buffer.alloc(BLOCO_PADRAO);
    for (;;) {
      let cheio = 0;
      while (cheio < BLOCO_PADRAO) {
        const { bytesRead } = await fh.read(buf, cheio, BLOCO_PADRAO - cheio, total + cheio);
        if (!bytesRead) break;
        cheio += bytesRead;
      }
      if (!cheio) break;
      blocos.push({ sha256: sha256Hex(buf.subarray(0, cheio)), tamanho: cheio });
      total += cheio;
      if (cheio < BLOCO_PADRAO) break;
    }
  } finally {
    await fh.close();
  }
  const { envioId, faltam } = await nuvem.iniciarEnvio(uid, { paiId, nome, tamanho: total, blocos });
  for (const ordem of faltam) {
    await nuvem.enviarBloco(uid, envioId, ordem, await lerBloco(caminho, ordem * BLOCO_PADRAO, blocos[ordem].tamanho));
  }
  nuvem.concluirEnvio(uid, envioId, 'importacao');
  return total;
}

export async function importarPasta(
  nuvem: Nuvem,
  uid: string,
  origem: string,
  destinoId: string,
  log: (msg: string) => void = () => {},
  resumo: Resumo = { pastas: 0, arquivos: 0, pulados: 0, bytes: 0, erros: [] },
  somente?: Set<string>,
): Promise<Resumo> {
  const existentes = await comRetentativa(() => filhos(nuvem, uid, destinoId));
  const entradas = (await readdir(origem, { withFileTypes: true }))
    .filter((e) => !somente || somente.has(e.name))
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entradas) {
    const caminho = join(origem, e.name);
    try {
      const nome = nomeSeguro(e.name);
      const chave = validarNome(nome).chave;
      const atual = existentes.get(chave);
      if (e.isDirectory()) {
        let pasta = atual;
        if (pasta && pasta.tipo !== 'pasta') throw new Error('já existe um arquivo com este nome');
        if (!pasta) {
          pasta = await comRetentativa(() => nuvem.criarPasta(uid, destinoId, nome));
          existentes.set(chave, pasta);
          resumo.pastas++;
        }
        await importarPasta(nuvem, uid, caminho, pasta.id, log, resumo);
      } else if (e.isFile()) {
        if (atual?.tipo === 'pasta') throw new Error('já existe uma pasta com este nome');
        const fh = await open(caminho, 'r');
        const { size } = await fh.stat();
        await fh.close();
        if (atual && atual.tamanho === size) {
          resumo.pulados++;
          continue;
        }
        if (vigiarDisco) {
          const s = statfsSync(vigiarDisco);
          if (s.bavail * s.bsize - size < 30e9) throw new ParadaDisco('menos de 30 GB livres no disco; importação parada');
        }
        resumo.bytes += await comRetentativa(() => enviarArquivo(nuvem, uid, destinoId, nome, caminho));
        resumo.arquivos++;
        if (resumo.arquivos % 200 === 0) log(`${resumo.arquivos} arquivos, ${(resumo.bytes / 1e9).toFixed(2)} GB`);
      }
      // links simbólicos e outros tipos são ignorados de propósito
    } catch (err) {
      if (err instanceof ParadaDisco) throw err;
      resumo.erros.push(`${caminho}: ${(err as Error).message}`);
      log(`ERRO ${caminho}: ${(err as Error).message}`);
    }
  }
  return resumo;
}

if (process.argv[1]?.endsWith('importar.ts')) {
  const [origem, login, lista] = process.argv.slice(2);
  const somente = lista ? new Set(lista.split(',').map((x) => x.trim()).filter(Boolean)) : undefined;
  if (!origem || !login) {
    console.error('Uso: node src/importar.ts <pasta-origem> <login>');
    process.exit(2);
  }
  const { lerConfig } = await import('./config.ts');
  const { abrirDb } = await import('./db.ts');
  const { Armazem } = await import('./blocos.ts');
  const { carregarChaves } = await import('./crypto.ts');
  const config = lerConfig();
  const db = abrirDb(join(config.dados, 'pugoticloud.db'));
  const nuvem = new Nuvem(db, new Armazem(join(config.dados, 'blocos')), carregarChaves({ arquivo: config.arquivoChave }));
  const u = db.prepare('SELECT id FROM usuarios WHERE login = ?').get(login) as { id: string } | undefined;
  if (!u) {
    console.error(`Usuário ${login} não existe no Pugoticloud`);
    process.exit(3);
  }
  vigiarDisco = config.dados;
  if (somente) console.log(`Somente: ${[...somente].join(', ')}`);
  const r = await importarPasta(nuvem, u.id, origem, nuvem.raiz(u.id).id, (m) => console.log(m), undefined, somente);
  db.close();
  console.log(`IMPORT_FIM pastas=${r.pastas} arquivos=${r.arquivos} pulados=${r.pulados} gb=${(r.bytes / 1e9).toFixed(2)} erros=${r.erros.length}`);
  process.exit(r.erros.length ? 1 : 0);
}
