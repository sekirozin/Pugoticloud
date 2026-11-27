// Login pela conta Pugotilab (pugotilab-auth), no mesmo padrão da Pugotistore:
// o auth grava o cookie `pugotilab_session` em .pugotilab.com e o app confere a sessão
// em /auth/api/profile pela rede interna do Docker. Cache curto: logout e revogação no
// auth valem aqui em até 60 s.
import { hashToken } from './crypto.ts';

export const COOKIE_PUGOTILAB = 'pugotilab_session';
const VALIDADE_CACHE = 60_000;

export interface PerfilPugotilab {
  username: string;
  displayName: string;
  /** Foto da conta (endereço do próprio auth) ou '' quando não há. */
  avatarUrl: string;
  avatarDados?: string;
}

export class ErroAuthIndisponivel extends Error {}

export class Pugotilab {
  private urlPerfil: string;
  /** Só aceita fotos servidas pela origem do auth (a CSP libera só ela). */
  private origemAvatar: string | null;
  private cache = new Map<string, { perfil: PerfilPugotilab | null; ate: number }>();

  constructor(urlPerfil: string, origemAvatar: string | null = null) {
    this.urlPerfil = urlPerfil;
    this.origemAvatar = origemAvatar;
  }

  private avatar(v: unknown): string {
    if (typeof v !== 'string' || !v || v.length > 2048 || !this.origemAvatar) return '';
    try {
      const u = new URL(v);
      return u.protocol === 'https:' && u.origin === this.origemAvatar ? u.href : '';
    } catch {
      return '';
    }
  }

  /** null = sessão inválida ou expirada. Lança ErroAuthIndisponivel se o auth não responder. */
  async perfil(token: string | undefined): Promise<PerfilPugotilab | null> {
    if (!token || token.length > 4096) return null;
    const chave = hashToken(token);
    const t = Date.now();
    const c = this.cache.get(chave);
    if (c && c.ate > t) return c.perfil;
    let r: Response;
    try {
      r = await fetch(this.urlPerfil, {
        headers: { cookie: `${COOKIE_PUGOTILAB}=${token}`, accept: 'application/json' },
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw new ErroAuthIndisponivel('Autenticação do Pugotilab indisponível');
    }
    let perfil: PerfilPugotilab | null = null;
    if (r.ok) {
      const d = (await r.json()) as { authenticated?: boolean; profile?: { username?: unknown; displayName?: unknown; avatarUrl?: unknown } };
      const u = d.profile?.username;
      if (d.authenticated !== false && typeof u === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(u)) {
        perfil = {
          username: u.toLowerCase(),
          displayName: typeof d.profile?.displayName === 'string' && d.profile.displayName ? d.profile.displayName : u,
          avatarUrl: this.avatar(d.profile?.avatarUrl),
        };
      }
    } else if (![401, 403, 404].includes(r.status)) {
      throw new ErroAuthIndisponivel('Autenticação do Pugotilab indisponível');
    }
    if (perfil) {
      perfil.avatarDados = '';
      if (perfil.avatarUrl) {
        const foto = new URL(perfil.avatarUrl);
        if (/^\/auth\/avatar\/[A-Za-z0-9_-]+$/.test(foto.pathname)) {
          try {
            const destino = new URL(foto.pathname + foto.search, this.urlPerfil);
            const resposta = await fetch(destino, {
              headers: { cookie: `${COOKIE_PUGOTILAB}=${token}` },
              redirect: 'error', signal: AbortSignal.timeout(5000),
            });
            const tipo = resposta.headers.get('content-type')?.split(';')[0];
            if (!resposta.ok || !/^image\/(png|jpeg|webp|gif)$/.test(tipo ?? '')) throw new Error('Avatar indisponível');
            const partes: Uint8Array[] = []; let tamanho = 0;
            for await (const parte of resposta.body!) {
              tamanho += parte.length;
              if (tamanho > 500_000) throw new Error('Avatar grande');
              partes.push(parte);
            }
            perfil.avatarDados = `data:${tipo};base64,${Buffer.concat(partes).toString('base64')}`;
          } catch { perfil.avatarDados = undefined; }
        }
      }
    }
    if (this.cache.size > 5000) this.cache.clear();
    this.cache.set(chave, { perfil, ate: t + VALIDADE_CACHE });
    return perfil;
  }
}
