// Criptografia do Pugoticloud: KEK fora do volume, DEK por usuário, blocos AES-256-GCM.
// Formato do bloco no disco: "PCB1" | versão(1) | nonce(12) | texto cifrado | tag(16).
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';

const MAGIC = Buffer.from('PCB1', 'ascii');
const VERSAO = 1;
const NONCE = 12;
const TAG = 16;
const CABECALHO = MAGIC.length + 1 + NONCE;

export interface Chaves {
  /** Cifra as DEKs dos usuários. Nunca sai da memória. */
  kek: Buffer;
  /** Deriva os ids dos blocos (nome no disco não revela o hash do conteúdo). */
  nomes: Buffer;
  /** Assina tokens efêmeros (download, CSRF). */
  tokens: Buffer;
}

/** Carrega a chave mestra de um arquivo (segredo do Docker) ou de hex em variável. */
export function carregarChaves(opts: { arquivo?: string; hex?: string }): Chaves {
  let mestra: Buffer;
  if (opts.arquivo) {
    const txt = readFileSync(opts.arquivo, 'utf8').trim();
    mestra = Buffer.from(txt, 'hex');
  } else if (opts.hex) {
    mestra = Buffer.from(opts.hex.trim(), 'hex');
  } else {
    throw new Error('Chave mestra ausente: defina PUGOTICLOUD_MASTER_KEY_FILE');
  }
  if (mestra.length !== 32) throw new Error('A chave mestra precisa ter 32 bytes (64 caracteres hex)');
  const derivar = (rotulo: string) => Buffer.from(hkdfSync('sha256', mestra, Buffer.alloc(0), `pugoticloud/${rotulo}`, 32));
  const chaves = { kek: derivar('kek'), nomes: derivar('nomes'), tokens: derivar('tokens') };
  mestra.fill(0);
  return chaves;
}

export function novaChaveMestraHex(): string {
  return randomBytes(32).toString('hex');
}

function cifrar(chave: Buffer, claro: Buffer, aad: Buffer): Buffer {
  const nonce = randomBytes(NONCE);
  const c = createCipheriv('aes-256-gcm', chave, nonce);
  c.setAAD(aad);
  const corpo = Buffer.concat([c.update(claro), c.final()]);
  return Buffer.concat([MAGIC, Buffer.from([VERSAO]), nonce, corpo, c.getAuthTag()]);
}

function decifrar(chave: Buffer, dado: Buffer, aad: Buffer): Buffer {
  if (dado.length < CABECALHO + TAG || !dado.subarray(0, 4).equals(MAGIC) || dado[4] !== VERSAO) {
    throw new Error('Bloco com formato inválido');
  }
  const nonce = dado.subarray(5, CABECALHO);
  const tag = dado.subarray(dado.length - TAG);
  const d = createDecipheriv('aes-256-gcm', chave, nonce);
  d.setAAD(aad);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(dado.subarray(CABECALHO, dado.length - TAG)), d.final()]);
}

/** Cria a DEK de um usuário e a devolve junto com a forma cifrada pela KEK (para o banco). */
export function novaDek(chaves: Chaves, usuarioId: string): { dek: Buffer; cifrada: Buffer } {
  const dek = randomBytes(32);
  return { dek, cifrada: cifrar(chaves.kek, dek, Buffer.from(`dek:${usuarioId}`)) };
}

export function abrirDek(chaves: Chaves, usuarioId: string, cifrada: Buffer): Buffer {
  return decifrar(chaves.kek, cifrada, Buffer.from(`dek:${usuarioId}`));
}

export function sha256Hex(dado: Buffer): string {
  return createHash('sha256').update(dado).digest('hex');
}

/** Id do bloco no disco: HMAC(nomes, usuário ‖ sha256). Dedup só dentro do usuário. */
export function idDoBloco(chaves: Chaves, usuarioId: string, sha256: string): string {
  return createHmac('sha256', chaves.nomes).update(`${usuarioId}\0${sha256}`).digest('hex');
}

export function cifrarBloco(dek: Buffer, blocoId: string, claro: Buffer): Buffer {
  return cifrar(dek, claro, Buffer.from(blocoId, 'hex'));
}

/** Decifra e confere o SHA-256 do conteúdo (defesa em profundidade além da tag GCM). */
export function decifrarBloco(dek: Buffer, blocoId: string, dado: Buffer, sha256Esperado: string): Buffer {
  const claro = decifrar(dek, dado, Buffer.from(blocoId, 'hex'));
  if (sha256Hex(claro) !== sha256Esperado) throw new Error('Bloco corrompido: hash não confere');
  return claro;
}

/** Token aleatório de 256 bits para sessões e links; o banco guarda só o hash. */
export function novoToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function iguaisSeguro(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
