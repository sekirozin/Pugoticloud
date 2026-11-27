import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { novaChaveMestraHex } from './crypto.ts';

export interface Config {
  porta: number;
  host: string;
  dados: string;
  arquivoChave: string;
  /** Origem pública (ex.: https://cloud.pugotilab.com); mutações de outra origem são recusadas. */
  origem: string | null;
  /** Login de desenvolvimento, só aceito pelo loopback. Nunca em produção. */
  loginDev: boolean;
  /** Contêiner local de teste: aceita o login dev vindo da rede do Docker (porta presa ao 127.0.0.1 do host). */
  loginDevConteiner: boolean;
  web: string;
  producao: boolean;
  /** Contas Pugotilab liberadas (decisão do usuário, 26/11: só `sekiro` no início). */
  usuarios: string[];
  /** Contas com papel administrativo no Pugoticloud. NÃ£o amplia a lista de contas liberadas. */
  administradores: string[];
  /** Endpoint interno do pugotilab-auth que confere a sessão; null desliga o login Pugotilab. */
  urlPerfil: string | null;
  /** Página de login do Pugotilab (recebe ?return=). */
  urlLogin: string;
  urlSair: string;
}

export function lerConfig(env = process.env): Config {
  const producao = env.NODE_ENV === 'production';
  const dados = resolve(env.PUGOTICLOUD_DADOS ?? './.dados');
  mkdirSync(dados, { recursive: true });
  let arquivoChave = env.PUGOTICLOUD_MASTER_KEY_FILE ?? '';
  if (!arquivoChave) {
    if (producao) throw new Error('Em produção, PUGOTICLOUD_MASTER_KEY_FILE é obrigatório (segredo fora do volume de dados).');
    // Desenvolvimento: chave gerada ao lado dos dados, nunca dentro do volume publicado.
    const dev = resolve('.dev');
    mkdirSync(dev, { recursive: true });
    arquivoChave = join(dev, 'chave-mestra.hex');
    if (!existsSync(arquivoChave)) writeFileSync(arquivoChave, novaChaveMestraHex() + '\n', { mode: 0o600 });
  }
  const loginDev = env.PUGOTICLOUD_LOGIN_DEV === '1';
  if (producao && loginDev) throw new Error('PUGOTICLOUD_LOGIN_DEV não pode ser usado em produção.');
  if (producao && !env.PUGOTICLOUD_ORIGEM) throw new Error('Em produção, defina PUGOTICLOUD_ORIGEM (ex.: https://cloud.pugotilab.com).');
  return {
    porta: Number(env.PUGOTICLOUD_PORTA ?? 3170),
    host: env.PUGOTICLOUD_HOST ?? '127.0.0.1',
    dados,
    arquivoChave,
    origem: env.PUGOTICLOUD_ORIGEM ?? null,
    loginDev,
    loginDevConteiner: loginDev && env.PUGOTICLOUD_LOGIN_DEV_CONTEINER === '1',
    web: resolve(env.PUGOTICLOUD_WEB ?? '../web/dist'),
    producao,
    usuarios: (env.PUGOTICLOUD_USUARIOS ?? 'sekiro')
      .split(',')
      .map((u) => u.trim().toLowerCase())
      .filter(Boolean),
    administradores: (env.PUGOTICLOUD_ADMINISTRADORES ?? 'sekiro')
      .split(',')
      .map((u) => u.trim().toLowerCase())
      .filter(Boolean),
    urlPerfil: env.PUGOTILAB_PROFILE_URL === '' ? null : (env.PUGOTILAB_PROFILE_URL ?? (producao ? 'http://pugotilab-auth:8080/auth/api/profile' : null)),
    urlLogin: env.PUGOTILAB_LOGIN_URL ?? 'https://pugotilab.com/auth',
    urlSair: env.PUGOTILAB_LOGOUT_URL ?? 'https://pugotilab.com/auth/logout',
  };
}
