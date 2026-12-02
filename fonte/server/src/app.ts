// API HTTP do Pugoticloud. Contrato único para web, Android e desktop.
import Fastify from 'fastify';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { Config } from './config.ts';
import { BLOCO_MAXIMO, ErroNuvem } from './nuvem.ts';
import type { No, Nuvem } from './nuvem.ts';
import { COOKIE, Limitador, Sessoes } from './sessoes.ts';
import { exibivelInline } from './mime.ts';
import { COOKIE_PUGOTILAB, ErroAuthIndisponivel, Pugotilab } from './pugotilab.ts';
import { Dispositivos } from './dispositivos.ts';
import { paginaDesktop, estiloDesktop, scriptDesktop } from './desktop-web.ts';

declare module 'fastify' {
  interface FastifyRequest {
    usuarioId: string | null;
    /** Conta Pugotilab válida, mas fora da lista de liberados. */
    naoLiberado: string | null;
    /** Foto da conta Pugotilab (só na sessão do auth). */
    avatar: string;
    dispositivoId: string | null;
  }
}

const montarCsp = (origemAvatar: string | null) => [
  "default-src 'self'",
  "script-src 'self'",
  // Estilos inline liberados (aprovado pelo usuário em 02/12/2026) para os editores de documento e planilha:
  // cores/fontes arbitrárias de .docx e tema do Univer. Scripts continuam só do próprio site, sem eval;
  // HTML de terceiros passa por sanitização.
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' blob: data:${origemAvatar ? ' ' + origemAvatar : ''}`,
  "media-src 'self' blob:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function noPublico(n: No) {
  return {
    id: n.id,
    paiId: n.pai_id,
    nome: n.nome,
    tipo: n.tipo,
    tamanho: n.tamanho,
    mime: n.mime,
    versaoId: n.versao_id,
    criadoEm: n.criado_em,
    modificadoEm: n.modificado_em,
    excluidoEm: n.excluido_em,
  };
}

function disposicao(nome: string, inline: boolean): string {
  const ascii = nome.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(nome)}`;
}

/** Interpreta um único intervalo "bytes=a-b". */
function intervalo(cabecalho: string | undefined, tamanho: number): { inicio: number; fim: number } | null | 'invalido' {
  if (!cabecalho) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(cabecalho.trim());
  if (!m || (m[1] === '' && m[2] === '')) return 'invalido';
  let inicio: number;
  let fim: number;
  if (m[1] === '') {
    inicio = Math.max(0, tamanho - Number(m[2]));
    fim = tamanho - 1;
  } else {
    inicio = Number(m[1]);
    fim = m[2] === '' ? tamanho - 1 : Math.min(Number(m[2]), tamanho - 1);
  }
  if (inicio > fim || inicio >= tamanho) return 'invalido';
  return { inicio, fim };
}

function ehLoopback(ip: string): boolean {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

export async function criarApp(nuvem: Nuvem, config: Config): Promise<FastifyInstance> {
  const app = Fastify({
    logger: config.producao ? { level: 'info' } : { level: 'warn' },
    bodyLimit: 1024 * 1024,
    // Atrás do proxy do Zima (rede do Docker); o IP real só serve para limitar tentativas.
    trustProxy: config.producao ? 'loopback,linklocal,uniquelocal' : false,
  });
  const sessoes = new Sessoes(nuvem.db);
  const dispositivos = new Dispositivos(nuvem.db);
  const limiteDesktop = new Limitador(12, 60_000);
  const limiteConsulta = new Limitador(120, 60_000);
  const limiteDecisao = new Limitador(10, 60_000);
  const limiteLogin = new Limitador(10, 60_000);
  const limiteLink = new Limitador(30, 60_000);
  // A foto da conta vem do auth (https://pugotilab.com/auth/avatar/...), com o cookie da sessão.
  const origemAvatar = config.urlPerfil && config.urlLogin.startsWith('https://') ? new URL(config.urlLogin).origin : null;
  const CSP = montarCsp(origemAvatar);
  const pugotilab = config.urlPerfil ? new Pugotilab(config.urlPerfil, origemAvatar) : null;
  const liberado = (login: string) => config.usuarios.includes('*') || config.usuarios.includes(login.toLowerCase());

  await app.register(cookie);
  await app.register(websocket, { options: { maxPayload: 1024 } });
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: BLOCO_MAXIMO }, (_req, corpo, feito) => feito(null, corpo));
  app.decorateRequest('usuarioId', null);
  app.decorateRequest('naoLiberado', null);
  app.decorateRequest('avatar', '');
  app.decorateRequest('dispositivoId', null);

  app.addHook('onRequest', async (req, rep) => {
    rep.header('content-security-policy', CSP);
    rep.header('x-content-type-options', 'nosniff');
    rep.header('referrer-policy', 'no-referrer');
    rep.header('cross-origin-opener-policy', 'same-origin');
    rep.header('cross-origin-resource-policy', 'same-origin');
    rep.header('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    if (config.producao) rep.header('strict-transport-security', 'max-age=31536000; includeSubDomains');

    if (!req.url.startsWith('/api/')) return;
    rep.header('cache-control', 'no-store');
    // CSRF: toda mutação exige o cabeçalho próprio e, se houver Origin, que seja a nossa.
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (req.headers['x-pugoti'] !== '1') throw new ErroNuvem(403, 'csrf', 'Requisição recusada');
      const origem = req.headers.origin;
      if (origem) {
        const esperada = config.origem ?? `${req.protocol}://${req.headers.host}`;
        if (origem !== esperada) throw new ErroNuvem(403, 'origem', 'Origem recusada');
      }
    }
    // Um Bearer inválido não pode cair silenciosamente na sessão do navegador.
    if (req.headers.authorization) {
      const token = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization)?.[1];
      const dispositivo = token ? dispositivos.validar(token) : null;
      if (!dispositivo || !liberado(nuvem.usuario(dispositivo.usuario_id)?.login ?? '')) {
        throw new ErroNuvem(401, 'dispositivo', 'Reconecte este computador');
      }
      req.usuarioId = dispositivo.usuario_id;
      req.dispositivoId = dispositivo.id;
    } else req.usuarioId = sessoes.validar(req.cookies[COOKIE]);
    // Conta Pugotilab: confere a sessão no pugotilab-auth e aplica a lista de liberados.
    if (!req.usuarioId && pugotilab && req.cookies[COOKIE_PUGOTILAB] && !req.url.startsWith('/api/publico/')) {
      const perfil = await pugotilab.perfil(req.cookies[COOKIE_PUGOTILAB]);
      if (perfil) {
        if (liberado(perfil.username)) {
          req.usuarioId = nuvem.garantirUsuario(perfil.username, perfil.displayName, perfil.avatarUrl).id;
          req.avatar = perfil.avatarUrl;
          if (perfil.avatarDados !== undefined) {
            nuvem.db.prepare('UPDATE usuarios SET avatar = ? WHERE id = ?').run(perfil.avatarDados, req.usuarioId);
          }
        } else req.naoLiberado = perfil.username;
      }
    }
  });

  app.setErrorHandler((erro, req, rep) => {
    if (erro instanceof ErroNuvem) return rep.status(erro.status).send({ erro: erro.codigo, mensagem: erro.message });
    if (erro instanceof ErroAuthIndisponivel) return rep.status(503).send({ erro: 'auth_indisponivel', mensagem: erro.message });
    const e = erro as { statusCode?: number; code?: string };
    if (e.statusCode && e.statusCode < 500) {
      return rep.status(e.statusCode).send({ erro: e.code ?? 'requisicao', mensagem: 'Requisição inválida' });
    }
    req.log.error(erro);
    return rep.status(500).send({ erro: 'interno', mensagem: 'Erro interno' });
  });

  const exigir = (req: FastifyRequest): string => {
    if (req.naoLiberado) throw new ErroNuvem(403, 'nao_liberado', 'Sua conta Pugotilab ainda não tem acesso ao Pugoticloud');
    if (!req.usuarioId) throw new ErroNuvem(401, 'sessao', 'Faça login');
    return req.usuarioId;
  };

  const ids = (corpo: unknown): string[] => {
    const lista = (corpo as { ids?: unknown })?.ids;
    if (!Array.isArray(lista) || lista.length === 0 || lista.length > 5000 || !lista.every((x) => typeof x === 'string')) {
      throw new ErroNuvem(400, 'ids', 'Lista de itens inválida');
    }
    return lista as string[];
  };

  // ---------- sessão ----------

  app.get('/api/saude', async () => ({ ok: true }));

  // Como o app web deve entrar e sair (público, sem dados de usuário).
  app.get('/api/config', async () => ({
    loginPugotilab: pugotilab !== null,
    loginDev: config.loginDev,
    urlLogin: config.urlLogin,
    urlSair: config.urlSair,
  }));

  // ---------- conexão do desktop ----------
  app.get('/api/desktop/config', async () => ({
    produto: 'pugoticloud', protocolo: 1, sincronizacao: 1, loginPugotilab: pugotilab !== null,
  }));
  app.get('/desktop/autorizar/:id', async (_req, rep) =>
    rep.header('cache-control', 'no-store').type('text/html').send(paginaDesktop));
  app.get('/desktop/autorizar.js', async (_req, rep) =>
    rep.header('cache-control', 'no-cache').type('text/javascript').send(scriptDesktop));
  app.get('/desktop/autorizar.css', async (_req, rep) =>
    rep.header('cache-control', 'no-cache').type('text/css').send(estiloDesktop));

  app.post<{ Body: { nome?: unknown } }>('/api/desktop/autorizacoes', async (req) => {
    if (!pugotilab && !config.loginDev) throw new ErroNuvem(503, 'login_indisponivel', 'Configure o Pugotilab Auth neste servidor');
    if (!limiteDesktop.permitir(req.ip)) throw new ErroNuvem(429, 'limite', 'Aguarde antes de iniciar outra conexão');
    return dispositivos.iniciar(req.body?.nome);
  });
  app.post<{ Body: { segredo?: unknown } }>('/api/desktop/consultar', async (req) => {
    if (!limiteConsulta.permitir(req.ip)) throw new ErroNuvem(429, 'limite', 'Aguarde antes de consultar novamente');
    return dispositivos.consultar(req.body?.segredo);
  });
  const exigirNavegador = (req: FastifyRequest) => {
    const uid = exigir(req);
    if (req.dispositivoId) throw new ErroNuvem(403, 'navegador', 'Autorize pelo navegador com sua conta Pugotilab');
    return uid;
  };
  app.get<{ Params: { id: string } }>('/api/desktop/autorizacoes/:id', async (req) => {
    exigirNavegador(req);
    const a = dispositivos.obter(req.params.id);
    return { nome: a.nome, estado: a.estado, expiraEm: a.expira_em };
  });
  app.post<{ Params: { id: string }; Body: { permitir?: unknown; codigo?: unknown } }>(
    '/api/desktop/autorizacoes/:id/decidir', async (req) => {
      const uid = exigirNavegador(req);
      if (!limiteDecisao.permitir(uid)) throw new ErroNuvem(429, 'limite', 'Muitas tentativas; aguarde um minuto');
      if (typeof req.body?.permitir !== 'boolean') throw new ErroNuvem(400, 'decisao', 'Decisão inválida');
      const a = dispositivos.obter(req.params.id);
      if (req.body.permitir && req.body.codigo !== a.codigo) throw new ErroNuvem(400, 'codigo', 'Confira o código exibido no app');
      return dispositivos.decidir(a.id, uid, req.body.permitir);
    });
  app.get('/api/desktop/dispositivos', async (req) => ({ dispositivos: dispositivos.listar(exigir(req)) }));
  app.delete<{ Params: { id: string } }>('/api/desktop/dispositivos/:id', async (req) => {
    const uid = exigir(req);
    if (req.dispositivoId && req.dispositivoId !== req.params.id) throw new ErroNuvem(403, 'dispositivo', 'Revogue outros computadores pelo navegador');
    dispositivos.revogar(uid, req.params.id);
    return { ok: true };
  });

  app.post('/api/auth/dev', async (req, rep) => {
    if (!config.loginDev || !(config.loginDevConteiner || ehLoopback(req.socket.remoteAddress ?? ''))) throw new ErroNuvem(404, 'nao_encontrado', 'Não encontrado');
    if (!limiteLogin.permitir(req.ip)) throw new ErroNuvem(429, 'limite', 'Muitas tentativas; aguarde um minuto');
    const login = String((req.body as { login?: unknown })?.login ?? '').trim().toLowerCase();
    if (!/^[a-z0-9_.-]{2,32}$/.test(login)) throw new ErroNuvem(400, 'login', 'Login inválido');
    if (!liberado(login)) throw new ErroNuvem(403, 'nao_liberado', 'Esta conta ainda não tem acesso ao Pugoticloud');
    const u = nuvem.garantirUsuario(login, login);
    const s = sessoes.criar(u.id, req.headers['user-agent']);
    nuvem.auditar(u.id, 'login', 'dev', req.ip);
    rep.setCookie(COOKIE, s.token, { path: '/', httpOnly: true, secure: true, sameSite: 'strict', expires: new Date(s.expira) });
    return { ok: true };
  });

  app.post('/api/auth/sair', async (req, rep) => {
    sessoes.encerrar(req.cookies[COOKIE]);
    rep.clearCookie(COOKIE, { path: '/', httpOnly: true, secure: true, sameSite: 'strict' });
    return { ok: true };
  });

  app.get('/api/eu', async (req) => {
    const uid = exigir(req);
    const u = nuvem.usuario(uid)!;
    return {
      id: u.id,
      login: u.login,
      nome: u.nome,
      raizId: nuvem.raiz(uid).id,
      avatar: req.avatar || u.avatar,
      loginDev: config.loginDev,
      administrador: config.administradores.includes(u.login.toLowerCase()),
    };
  });

  app.get<{ Querystring: { apos?: string; seq?: string } }>('/api/desktop/inventario', async (req) => {
    const seq = req.query.seq === undefined ? undefined : Number(req.query.seq);
    if (seq !== undefined && (!Number.isSafeInteger(seq) || seq < 0)) throw new ErroNuvem(400, 'seq', 'Cursor inválido');
    const r = nuvem.inventarioDesktop(exigir(req), req.query.apos, seq);
    return { ...r, itens: r.itens.map((n) => ({ ...noPublico(n), sha256: n.conteudo_sha256 ?? null })) };
  });
  app.get<{ Params: { id: string; versao: string } }>('/api/desktop/nos/:id/manifesto/:versao', async (req) =>
    nuvem.manifestoDesktop(exigir(req), req.params.id, req.params.versao));
  app.post<{ Params: { id: string }; Body: { paiId: string; nome: string; versaoId: string | null } }>('/api/desktop/nos/:id/excluir', async (req) =>
    nuvem.excluirDesktop(exigir(req), req.params.id, req.body));

  // ---------- explorador ----------

  app.get<{ Params: { id: string } }>('/api/nos/:id', async (req) => {
    const uid = exigir(req);
    const a = nuvem.acesso(uid, req.params.id);
    let caminho = nuvem.caminho(a.donoId, a.no.id);
    if (a.raizCompartilhada) caminho = caminho.slice(Math.max(0, caminho.findIndex((c) => c.id === a.raizCompartilhada)));
    return { no: noPublico(a.no), caminho, permissao: a.permissao };
  });

  app.get<{ Params: { id: string }; Querystring: { cursor?: string; limite?: string } }>('/api/nos/:id/itens', async (req) => {
    const uid = exigir(req);
    const a = nuvem.acesso(uid, req.params.id);
    const r = nuvem.listar(a.donoId, req.params.id, { cursor: req.query.cursor, limite: req.query.limite ? Number(req.query.limite) : undefined });
    return { itens: r.itens.map(noPublico), proximo: r.proximo };
  });

  app.post<{ Params: { id: string }; Body: { nome: string } }>('/api/nos/:id/pastas', async (req) => {
    const a = nuvem.acessoEscrita(exigir(req), req.params.id);
    return noPublico(nuvem.criarPasta(a.donoId, req.params.id, req.body?.nome));
  });

  app.patch<{ Params: { id: string }; Body: { nome: string } }>('/api/nos/:id', async (req) => {
    return noPublico(nuvem.renomear(exigir(req), req.params.id, req.body?.nome));
  });

  app.post<{ Body: { ids: string[]; destino: string } }>('/api/mover', async (req) => {
    return { itens: nuvem.mover(exigir(req), ids(req.body), String(req.body.destino)).map(noPublico) };
  });

  app.post<{ Body: { ids: string[]; destino: string } }>('/api/copiar', async (req) => {
    return { itens: nuvem.copiar(exigir(req), ids(req.body), String(req.body.destino)).map(noPublico) };
  });

  app.post('/api/excluir', async (req) => {
    nuvem.excluir(exigir(req), ids(req.body));
    return { ok: true };
  });

  app.get('/api/lixeira', async (req) => ({ itens: nuvem.lixeira(exigir(req)).map(noPublico) }));

  app.post('/api/lixeira/restaurar', async (req) => ({ itens: nuvem.restaurar(exigir(req), ids(req.body)).map(noPublico) }));

  app.post('/api/lixeira/apagar', async (req) => {
    nuvem.excluirDefinitivo(exigir(req), ids(req.body));
    return { ok: true };
  });

  app.get<{ Querystring: { q?: string } }>('/api/busca', async (req) => {
    const uid = exigir(req);
    return { itens: nuvem.buscar(uid, String(req.query.q ?? '').slice(0, 200)).map(noPublico) };
  });

  app.get<{ Params: { id: string } }>('/api/nos/:id/versoes', async (req) => ({ versoes: nuvem.versoes(exigir(req), req.params.id) }));

  app.post<{ Params: { id: string; vid: string } }>('/api/nos/:id/versoes/:vid/restaurar', async (req) =>
    noPublico(nuvem.restaurarVersao(exigir(req), req.params.id, req.params.vid)),
  );

  // ---------- envio ----------

  app.post<{ Body: { paiId: string; nome: string; tamanho: number; blocos: Array<{ sha256: string; tamanho: number }>; versaoBase?: string; exclusivo?: boolean } }>(
    '/api/envios',
    { bodyLimit: 16 * 1024 * 1024 },
    async (req) => nuvem.iniciarEnvio(nuvem.acessoEscrita(exigir(req), String(req.body?.paiId)).donoId, req.body),
  );

  app.put<{ Params: { id: string; ordem: string }; Body: Buffer }>('/api/envios/:id/blocos/:ordem', async (req) => {
    const uid = exigir(req);
    if (!Buffer.isBuffer(req.body)) throw new ErroNuvem(415, 'tipo', 'Envie o bloco como application/octet-stream');
    await nuvem.enviarBloco(nuvem.donoDoEnvio(uid, req.params.id), req.params.id, Number(req.params.ordem), req.body);
    return { ok: true };
  });

  app.post<{ Params: { id: string }; Body: { aparelho?: string } }>('/api/envios/:id/concluir', async (req) => {
    const r = nuvem.concluirEnvio(nuvem.donoDoEnvio(exigir(req), req.params.id), req.params.id, req.body?.aparelho?.slice(0, 60));
    return { no: noPublico(r.no), conflito: r.conflito };
  });

  // ---------- download ----------

  async function servirConteudo(req: FastifyRequest, rep: FastifyReply, donoId: string, n: No, versaoId?: string, inline = false) {
    if (n.tipo !== 'arquivo') throw new ErroNuvem(400, 'nao_e_arquivo', 'Não é um arquivo');
    let tamanho = n.tamanho;
    let etag = n.versao_id;
    if (versaoId) {
      const v = nuvem.versoes(donoId, n.id).find((x) => x.id === versaoId);
      if (!v) throw new ErroNuvem(404, 'nao_encontrado', 'Versão não encontrada');
      tamanho = v.tamanho;
      etag = v.id;
    }
    const podeInline = inline && exibivelInline(n.mime);
    rep.header('content-type', podeInline ? n.mime! : 'application/octet-stream');
    rep.header('content-disposition', disposicao(n.nome, podeInline));
    rep.header('accept-ranges', 'bytes');
    rep.header('etag', `"${etag}"`);
    rep.header('cache-control', 'private, no-cache');
    if (podeInline) rep.header('content-security-policy', "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'");
    if (req.headers['if-none-match'] === `"${etag}"`) return rep.status(304).send();
    if (tamanho === 0) return rep.header('content-length', 0).send('');
    const r = intervalo(req.headers.range, tamanho);
    if (r === 'invalido') return rep.status(416).header('content-range', `bytes */${tamanho}`).send();
    const { inicio, fim } = r ?? { inicio: 0, fim: tamanho - 1 };
    if (r) rep.status(206).header('content-range', `bytes ${inicio}-${fim}/${tamanho}`);
    rep.header('content-length', fim - inicio + 1);
    return rep.send(Readable.from(nuvem.ler(donoId, n.id, inicio, fim, versaoId)));
  }

  app.get<{ Params: { id: string }; Querystring: { versao?: string; inline?: string } }>('/api/nos/:id/conteudo', async (req, rep) => {
    const uid = exigir(req);
    const a = nuvem.acesso(uid, req.params.id);
    return servirConteudo(req, rep, a.donoId, a.no, a.permissao === 'dono' ? req.query.versao : undefined, req.query.inline === '1');
  });

  // ---------- compartilhamento ----------

  app.get('/api/compartilhados', async (req) => ({
    itens: nuvem.compartilhadosComigo(exigir(req)).map((n) => ({
      ...noPublico(n), donoLogin: n.dono_login, donoNome: n.dono_nome, permissao: n.permissao,
    })),
  }));

  app.get<{ Params: { id: string } }>('/api/nos/:id/compartilhamentos', async (req) => ({
    compartilhamentos: nuvem.compartilhamentos(exigir(req), req.params.id),
  }));

  app.post<{ Params: { id: string }; Body: { login?: string; permissao?: string } }>('/api/nos/:id/compartilhamentos', async (req) =>
    nuvem.compartilhar(exigir(req), req.params.id, req.body?.login, req.body?.permissao ?? 'leitura'),
  );

  app.delete<{ Params: { id: string } }>('/api/compartilhamentos/:id', async (req) => {
    nuvem.revogarCompartilhamento(exigir(req), req.params.id);
    return { ok: true };
  });

  // ---------- sincronização ----------

  app.get<{ Querystring: { desde?: string } }>('/api/mudancas', async (req) => {
    const uid = exigir(req);
    const r = nuvem.mudancas(uid, Number(req.query.desde ?? 0) || 0);
    return { seq: r.seq, mudancas: r.mudancas.map((m) => ({ seq: m.seq, op: m.op, id: m.no_id, no: m.no ? { ...noPublico(m.no), sha256: m.no.conteudo_sha256 ?? null } : null })) };
  });

  // Avisos em tempo real: o servidor só diz "seq=N"; o cliente busca /api/mudancas.
  const ouvintes = new Map<string, Set<{ send: (s: string) => void }>>();
  nuvem.on('mudanca', (donoId: string, seq: number) => {
    for (const s of ouvintes.get(donoId) ?? []) s.send(JSON.stringify({ seq }));
  });
  app.get('/api/ws', { websocket: true }, (socket, req) => {
    const uid = req.usuarioId;
    if (!uid) return socket.close(4401, 'sessao');
    const origem = req.headers.origin;
    if (origem && origem !== (config.origem ?? `${req.protocol}://${req.headers.host}`)) return socket.close(4403, 'origem');
    const conj = ouvintes.get(uid) ?? new Set();
    conj.add(socket);
    ouvintes.set(uid, conj);
    const vivo = setInterval(() => socket.ping(), 30_000);
    socket.on('close', () => {
      clearInterval(vivo);
      conj.delete(socket);
    });
  });

  // ---------- links ----------

  app.post<{ Params: { id: string }; Body: { expiraEm?: number | null; senha?: string | null; podeEnviar?: boolean } }>('/api/nos/:id/links', async (req) => {
    const b = req.body ?? {};
    if (b.senha != null && (typeof b.senha !== 'string' || b.senha.length > 200)) throw new ErroNuvem(400, 'senha', 'Senha inválida');
    return nuvem.criarLink(exigir(req), req.params.id, { expiraEm: b.expiraEm ?? null, senha: b.senha || null, podeEnviar: !!b.podeEnviar });
  });

  app.get<{ Params: { id: string } }>('/api/nos/:id/links', async (req) => ({ links: nuvem.links(exigir(req), req.params.id) }));

  app.delete<{ Params: { id: string } }>('/api/links/:id', async (req) => {
    nuvem.revogarLink(exigir(req), req.params.id);
    return { ok: true };
  });

  // Acesso público por link: a senha vai no cabeçalho, nunca na URL (não fica em logs).
  async function link(req: FastifyRequest<{ Params: { token: string } }>) {
    if (!limiteLink.permitir(req.ip)) throw new ErroNuvem(429, 'limite', 'Muitas tentativas; aguarde um minuto');
    const senha = req.headers['x-senha-link'];
    return nuvem.resolverLink(req.params.token, typeof senha === 'string' ? decodeURIComponent(senha) : undefined);
  }

  app.get<{ Params: { token: string }; Querystring: { pasta?: string; cursor?: string } }>('/api/publico/:token', async (req) => {
    const l = await link(req);
    const base = { raiz: noPublico(l.no), podeEnviar: l.podeEnviar };
    if (l.no.tipo !== 'pasta') return base;
    const pasta = req.query.pasta ?? l.no.id;
    if (!nuvem.dentroDe(pasta, l.no.id)) throw new ErroNuvem(404, 'nao_encontrado', 'Item não encontrado');
    const r = nuvem.listar(l.donoId, pasta, { cursor: req.query.cursor });
    const caminho = nuvem.caminho(l.donoId, pasta);
    const corte = caminho.findIndex((c) => c.id === l.no.id);
    return { ...base, pasta, caminho: caminho.slice(corte), itens: r.itens.map(noPublico), proximo: r.proximo };
  });

  app.get<{ Params: { token: string; id: string }; Querystring: { inline?: string } }>('/api/publico/:token/conteudo/:id', async (req, rep) => {
    const l = await link(req as unknown as FastifyRequest<{ Params: { token: string } }>);
    if (!nuvem.dentroDe(req.params.id, l.no.id)) throw new ErroNuvem(404, 'nao_encontrado', 'Item não encontrado');
    return servirConteudo(req, rep, l.donoId, nuvem.no(l.donoId, req.params.id), undefined, req.query.inline === '1');
  });

  // ---------- app web ----------

  if (existsSync(join(config.web, 'index.html'))) {
    // wildcard: serve os arquivos que existem na hora (build novo não exige reiniciar).
    await app.register(fastifyStatic, {
      root: config.web,
      wildcard: true,
      index: false,
      cacheControl: false,
      // Patches também usam nomes fixos em /assets/: a pasta não garante imutabilidade.
      // O build versiona as URLs pelo conteúdo; revalidar protege referências legadas.
      setHeaders: (res, caminho) => res.header('cache-control',
        caminho.endsWith('.html') ? 'no-store' : 'no-cache, must-revalidate'),
    });
    app.get('/', (_req, rep) => rep.header('cache-control', 'no-store').sendFile('index.html', { maxAge: 0, immutable: false }));
    app.setNotFoundHandler((req, rep) => {
      // Asset que não existe é 404 de verdade; só rotas do app caem no index.html.
      if (req.url.startsWith('/api/') || req.url.startsWith('/assets/') || req.method !== 'GET' || /\.[a-z0-9]{1,8}(\?|$)/i.test(req.url)) {
        return rep.status(404).send({ erro: 'nao_encontrado', mensagem: 'Não encontrado' });
      }
      return rep.header('cache-control', 'no-store').sendFile('index.html', { maxAge: 0, immutable: false });
    });
  }

  return app;
}
