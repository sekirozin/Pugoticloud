// Armazém de blocos cifrados no disco: <raiz>/ab/cd/<id>. Escrita atômica (tmp + fsync + rename + fsync do diretório).
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';

export class Armazem {
  readonly raiz: string;

  constructor(raiz: string) {
    this.raiz = raiz;
  }

  private caminho(id: string): string {
    if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('Id de bloco inválido');
    return join(this.raiz, id.slice(0, 2), id.slice(2, 4), id);
  }

  async gravar(id: string, dado: Buffer): Promise<void> {
    const destino = this.caminho(id);
    const pasta = dirname(destino);
    await mkdir(pasta, { recursive: true });
    const tmp = `${destino}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      const fh = await open(tmp, 'wx', 0o600);
      try {
        await fh.writeFile(dado);
        await fh.sync();
      } finally {
        await fh.close();
      }
      await rename(tmp, destino);
    } catch (e) {
      // Falhou no meio (ENOSPC, EIO...): não deixa .tmp órfão para trás.
      await rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
    // Sem isso o rename pode sumir numa queda de energia mesmo com o arquivo já sincronizado.
    await sincronizarPasta(pasta);
  }

  ler(id: string): Promise<Buffer> {
    return readFile(this.caminho(id));
  }

  /** True se o arquivo do bloco existe no disco e não está vazio. */
  async existe(id: string): Promise<boolean> {
    try {
      return (await stat(this.caminho(id))).size > 0;
    } catch {
      return false;
    }
  }

  /** Síncrono de propósito: a coleta apaga banco e arquivo sem ceder o event loop entre os dois. */
  apagarAgora(id: string): void {
    rmSync(this.caminho(id), { force: true });
  }
}

async function sincronizarPasta(pasta: string): Promise<void> {
  // Windows não abre pastas como arquivo (EISDIR/EPERM) e o NTFS já registra o rename no próprio diário.
  if (process.platform === 'win32') return;
  const fh = await open(pasta, 'r');
  try {
    await fh.sync();
  } finally {
    await fh.close();
  }
}
