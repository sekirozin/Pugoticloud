<script lang="ts">
  // Janela do Pugoticloud no estilo dos clientes de sincronização (como o do Nextcloud): compacta, com a
  // conta e atalhos no topo, o estado com o mesmo ícone da bandeja, a atividade recente e, numa tela à
  // parte, as configurações. Em navegador comum, ?demo mostra dados de exemplo para revisar o visual.
  import { onMount, onDestroy } from 'svelte';
  import { invoke, isTauri } from '@tauri-apps/api/core';
  import { open } from '@tauri-apps/plugin-dialog';
  import { DEMO_CONFIG, demoSync } from './demo';
  import type { Config, Evento, InfoAtualizacao, Login, Pasta, Sync } from './tipos';
  import logo from './assets/logo.svg';

  const nativo = isTauri();
  const demo = !nativo && new URLSearchParams(location.search).has('demo');

  type Tela = 'iniciando' | 'conectar' | 'escolher' | 'painel' | 'config';
  let tela = $state<Tela>(nativo || demo ? 'iniciando' : 'conectar');
  let aba = $state<'atividade' | 'problemas'>('atividade');
  let menuAberto = $state(false);
  let endereco = $state('https://cloud.pugotilab.com');
  let servidor = $state('');
  let nome = $state('Meu computador');
  let ocupado = $state(false);
  let erro = $state('');
  let aviso = $state('');
  let login = $state<Login | null>(null);
  let config = $state<Config | null>(null);
  let pastas = $state<Pasta[]>([]);
  let caminho = $state<Pasta[]>([]);
  let cursor = $state<string | null>(null);
  let selecionadas = $state<string[]>([]);
  let tudo = $state(true);
  let pastaLocal = $state('');
  let editando = $state(false);
  let autostart = $state<boolean | null>(null);
  let sync = $state<Sync | null>(null);
  let atualizacao = $state<InfoAtualizacao | null>(null);
  let atualizacaoAdiada = $state(false);
  let verificandoUpd = $state(false);
  let baixandoUpd = $state(false);
  let aplicandoUpd = $state(false);
  let agendadaAoFechar = $state(false);
  let liberandoEspaco = $state(false);
  let agora = $state(Date.now());
  let timer: ReturnType<typeof setTimeout> | undefined;
  let geracao = 0;
  let pulso: ReturnType<typeof setInterval> | undefined;

  const mensagem = (e: unknown) => (e instanceof Error ? e.message : String(e));
  function esconderAvatar(e: Event) { (e.currentTarget as HTMLImageElement).hidden = true; }

  async function executar(fn: () => Promise<void>) {
    ocupado = true; erro = ''; aviso = '';
    try { await fn(); } catch (e) { erro = mensagem(e); } finally { ocupado = false; }
  }

  // ---------- conexão ----------
  function pararConsulta() { geracao++; clearTimeout(timer); }
  async function conectar() {
    pararConsulta();
    await executar(async () => {
      servidor = await invoke<string>('descobrir_servidor', { endereco });
      login = await invoke<Login>('iniciar_login', { endereco: servidor, nome });
      try { await invoke('abrir_login'); } catch (e) { aviso = mensagem(e); }
      agendar(geracao);
    });
  }
  function agendar(g: number) { timer = setTimeout(() => consultar(g), (login?.intervalo ?? 3) * 1000); }
  async function consultar(g: number) {
    if (g !== geracao || !login) return;
    if (Date.now() >= login.expiraEm) { erro = 'A autorização expirou. Tente entrar novamente.'; login = null; return; }
    try {
      const r = await invoke<{ estado: string; config?: Config }>('consultar_login');
      if (g !== geracao) return;
      if (r.estado === 'autorizado' && r.config) { login = null; erro = ''; await configurar(r.config); return; }
      if (r.estado === 'negado') { erro = 'A conexão foi recusada no navegador.'; login = null; return; }
      erro = '';
    } catch (e) { if (g !== geracao) return; erro = mensagem(e); }
    if (g === geracao) agendar(g);
  }
  async function configurar(c: Config, editar = false) {
    config = c; servidor = c.servidor;
    tudo = c.selecao?.tudo ?? true;
    pastaLocal = c.selecao?.pastaLocal ?? (nativo ? await invoke<string>('pasta_local_padrao') : '~/Pugoticloud');
    selecionadas = c.selecao?.pastas ?? [];
    editando = editar;
    if (c.selecao && !editar) { tela = 'painel'; return; }
    tela = 'escolher'; caminho = [{ id: c.perfil.raizId, nome: 'Meus arquivos' }];
    if (nativo) await carregar(false);
  }
  async function carregar(mais: boolean) {
    await executar(async () => {
      const r = await invoke<{ itens: Pasta[]; proximo: string | null }>('listar_pastas', { id: caminho.at(-1)!.id, cursor: mais ? cursor : null });
      pastas = mais ? [...pastas, ...r.itens] : r.itens; cursor = r.proximo;
    });
  }
  async function navegar(pasta: Pasta, indice?: number) {
    caminho = indice === undefined ? [...caminho, pasta] : caminho.slice(0, indice + 1);
    pastas = []; cursor = null; await carregar(false);
  }
  function selecionar(id: string) { selecionadas = selecionadas.includes(id) ? selecionadas.filter((x) => x !== id) : [...selecionadas, id]; }
  async function escolherLocal() {
    await executar(async () => {
      const p = await open({ directory: true, multiple: false, title: 'Escolher pasta do Pugoticloud' });
      if (typeof p === 'string') pastaLocal = p;
    });
  }
  async function salvar() {
    await executar(async () => {
      const sobDemanda = config?.selecao?.sobDemanda;
      config = await invoke<Config>('salvar_selecao', { selecao: { pastaLocal, tudo, pastas: selecionadas, ...(sobDemanda !== undefined ? { sobDemanda } : {}) } });
      tela = editando ? 'config' : 'painel'; editando = false;
    });
  }
  async function desconectar() {
    pararConsulta(); login = null; menuAberto = false;
    await executar(async () => { await invoke('cancelar_login'); tela = 'conectar'; config = null; servidor = ''; });
  }

  let copiado = $state(false);
  async function copiarLink() {
    if (!login?.link) return;
    try { await navigator.clipboard.writeText(login.link); copiado = true; setTimeout(() => (copiado = false), 2000); }
    catch { aviso = 'Selecione o link e copie com Ctrl+C.'; }
  }

  // ---------- estado da sincronização ----------
  async function atualizarSync() {
    agora = Date.now();
    if (demo) { sync = demoSync(); return; }
    try { sync = await invoke<Sync>('status_sync'); } catch { /* tenta de novo no próximo pulso */ }
  }
  $effect(() => {
    if (!(nativo || demo) || (tela !== 'painel' && tela !== 'config')) return;
    atualizarSync(); pulso = setInterval(atualizarSync, 2000);
    return () => clearInterval(pulso);
  });
  async function pausar() { menuAberto = false; if (sync && nativo) await executar(async () => { await invoke('pausar_sync', { pausado: !sync!.pausado }); await atualizarSync(); }); }
  async function agoraSync() { menuAberto = false; if (nativo) await executar(async () => { await invoke('sincronizar_agora'); await atualizarSync(); }); }
  const abrirPasta = (c?: string) => nativo && executar(async () => { await invoke('abrir_local', { caminho: c ?? null }); });
  const abrirWeb = () => nativo && executar(async () => { await invoke('abrir_web'); });
  async function abrirConfig() {
    menuAberto = false; tela = 'config';
    if (nativo) try { autostart = await invoke<boolean | null>('inicio_automatico'); } catch { autostart = null; }
    else autostart = true;
  }
  async function alternarAutostart() {
    if (!nativo || autostart === null) return;
    await executar(async () => { autostart = await invoke<boolean>('definir_inicio_automatico', { ativo: !autostart }); });
  }
  function formatarBytes(b: number) {
    if (b < 1024) return `${b} B`;
    if (b < 1024 ** 2) return `${(b / 1024).toFixed(1)} KB`;
    if (b < 1024 ** 3) return `${(b / 1024 ** 2).toFixed(1)} MB`;
    return `${(b / 1024 ** 3).toFixed(2)} GB`;
  }
  async function alternarSobDemanda() {
    if (!nativo || !config?.selecao) return;
    await executar(async () => {
      config = await invoke<Config>('definir_sob_demanda', { ativo: !(config!.selecao!.sobDemanda ?? true) });
      await atualizarSync();
    });
  }
  async function liberarEspaco() {
    if (!nativo || liberandoEspaco) return;
    liberandoEspaco = true; erro = ''; aviso = '';
    try {
      const r = await invoke<{ arquivos: number; bytes: number }>('liberar_espaco_local');
      aviso = r.arquivos > 0
        ? `${r.arquivos} arquivo(s) liberado(s) (${formatarBytes(r.bytes)} economizados neste computador).`
        : 'Nenhum arquivo local elegível para liberar agora.';
    } catch (e) {
      erro = mensagem(e);
    } finally {
      liberandoEspaco = false;
    }
  }

  // ---------- atualizações (não-intrusivas, via Pugotistore) ----------
  async function verificarAtualizacao(silencioso = false) {
    if (!nativo || verificandoUpd) return;
    verificandoUpd = true;
    if (!silencioso) { erro = ''; aviso = ''; }
    try {
      const info = await invoke<InfoAtualizacao>('verificar_atualizacao');
      atualizacao = info;
      if (!silencioso) {
        if (info.disponivel) { atualizacaoAdiada = false; }
        else { aviso = `Você já está na versão mais recente (${info.versaoAtual}).`; }
      }
    } catch (e) {
      if (!silencioso) erro = mensagem(e);
    } finally {
      verificandoUpd = false;
    }
  }
  async function baixarAtualizacao() {
    if (!nativo || !atualizacao || baixandoUpd) return;
    baixandoUpd = true; erro = ''; aviso = '';
    try {
      atualizacao = await invoke<InfoAtualizacao>('baixar_atualizacao', { info: atualizacao });
      aviso = 'Atualização baixada e verificada (SHA-256). Escolha quando aplicar.';
    } catch (e) {
      erro = mensagem(e);
    } finally {
      baixandoUpd = false;
    }
  }
  async function aplicarAtualizacao(reiniciar: boolean) {
    if (!nativo || !atualizacao?.baixadoEm || aplicandoUpd) return;
    aplicandoUpd = true; erro = ''; aviso = '';
    try {
      const msg = await invoke<string>('aplicar_atualizacao', { arquivo: atualizacao.baixadoEm, reiniciar });
      if (!reiniciar) { agendadaAoFechar = true; atualizacaoAdiada = true; }
      aviso = msg;
    } catch (e) {
      erro = mensagem(e);
    } finally {
      aplicandoUpd = false;
    }
  }
  $effect(() => {
    if (!nativo || tela !== 'painel' || !config) return;
    const t0 = setTimeout(() => { void verificarAtualizacao(true); }, 5000);
    const t6h = setInterval(() => { void verificarAtualizacao(true); }, 6 * 3600 * 1000);
    return () => { clearTimeout(t0); clearInterval(t6h); };
  });

  // ---------- ícone de estado (o mesmo desenho da bandeja) ----------
  const icones = new Map<string, string>();
  let iconeUrl = $state('');
  async function desenharIcone(nomeIcone: string) {
    if (icones.has(nomeIcone)) { iconeUrl = icones.get(nomeIcone)!; return; }
    if (!nativo) { iconeUrl = ''; return; }
    const lado = 96;
    const rgba = await invoke<number[]>('icone_estado', { nome: nomeIcone, lado });
    const c = document.createElement('canvas'); c.width = c.height = lado;
    c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba), lado, lado), 0, 0);
    icones.set(nomeIcone, c.toDataURL()); iconeUrl = icones.get(nomeIcone)!;
  }
  $effect(() => { if (sync?.icone) void desenharIcone(sync.icone); });

  // ---------- atividade ----------
  const PROBLEMAS = new Set(['falha', 'ignorado']);
  const atividade = $derived((sync?.atividade ?? []).filter((e) => !PROBLEMAS.has(e.tipo)));
  const problemas = $derived((sync?.atividade ?? []).filter((e) => PROBLEMAS.has(e.tipo)));
  const ativo = $derived(!!sync && !sync.pausado && ['sincronizando', 'verificando', 'enviando', 'baixando'].includes(sync.fase));
  const pct = $derived(sync && sync.itens > 0 ? Math.min(100, (sync.feitos / sync.itens) * 100) : 0);

  const nomeDe = (c: string) => c.split('/').pop() || c;
  const pastaDe = (c: string) => { const i = c.lastIndexOf('/'); return i > 0 ? c.slice(0, i) : 'Pugoticloud'; };
  const ROTULO: Record<string, string> = { enviado: 'Enviado', baixado: 'Baixado', excluido: 'Apagado', conflito: 'Conflito', preservado: 'Apagado na nuvem', falha: 'Não sincronizado', ignorado: 'Ignorado', aviso: 'Aviso' };
  function relativo(seg: number) {
    const d = Math.max(0, Math.round(agora / 1000 - seg));
    if (d < 45) return 'agora';
    if (d < 3600) return `${Math.round(d / 60)} min`;
    if (d < 86400) return `${Math.round(d / 3600)} h`;
    return new Date(seg * 1000).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });
  }
  type Genero = 'pasta' | 'imagem' | 'video' | 'audio' | 'pdf' | 'texto' | 'compactado' | 'arquivo';
  const EXT: Record<string, Genero> = {};
  for (const e of 'jpg jpeg png gif webp avif heic bmp svg tif tiff'.split(' ')) EXT[e] = 'imagem';
  for (const e of 'mp4 mkv mov avi webm m4v'.split(' ')) EXT[e] = 'video';
  for (const e of 'mp3 flac wav ogg m4a opus aac'.split(' ')) EXT[e] = 'audio';
  for (const e of 'zip rar 7z tar gz xz zst iso'.split(' ')) EXT[e] = 'compactado';
  for (const e of 'txt md json js ts rs py html css svelte yml yaml toml csv xml sh doc docx odt xls xlsx ods'.split(' ')) EXT[e] = 'texto';
  EXT.pdf = 'pdf';
  function genero(e: Evento): Genero {
    const n = nomeDe(e.caminho); const p = n.lastIndexOf('.');
    return p > 0 ? EXT[n.slice(p + 1).toLowerCase()] ?? 'arquivo' : e.tipo === 'ignorado' ? 'pasta' : 'arquivo';
  }

  function fecharMenu(e: MouseEvent) { if (menuAberto && !(e.target as HTMLElement).closest('.menu, .mais')) menuAberto = false; }
  function tecla(e: KeyboardEvent) { if (e.key === 'Escape') { if (menuAberto) menuAberto = false; else if (tela === 'config') tela = 'painel'; } }

  onMount(() => {
    if (demo) { void configurar(DEMO_CONFIG); return; }
    if (nativo) executar(async () => {
      try { const c = await invoke<Config | null>('carregar_conexao'); if (c) await configurar(c); }
      finally { if (tela === 'iniciando') tela = 'conectar'; }
    });
  });
  onDestroy(pararConsulta);
</script>

<svelte:window onclick={fecharMenu} onkeydown={tecla} />

{#snippet icone(n: string)}
  <svg class="ic" viewBox="0 0 24 24" aria-hidden="true">
    {#if n === 'pasta'}<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2h8.4A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
    {:else if n === 'web'}<circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.6 2.6 2.6 14.4 0 17M12 3.5c-2.6 2.6-2.6 14.4 0 17" />
    {:else if n === 'mais'}<circle cx="6" cy="12" r="1.4" class="cheio" /><circle cx="12" cy="12" r="1.4" class="cheio" /><circle cx="18" cy="12" r="1.4" class="cheio" />
    {:else if n === 'voltar'}<path d="M15 5l-7 7 7 7" />
    {:else if n === 'enviado'}<path d="M12 19V6M6.5 11.5 12 6l5.5 5.5" />
    {:else if n === 'baixado'}<path d="M12 5v13M6.5 12.5 12 18l5.5-5.5" />
    {:else if n === 'excluido' || n === 'preservado'}<path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" />
    {:else if n === 'conflito'}<path d="M7 4v10M7 14a3 3 0 1 0 0 .01M17 4v4a5 5 0 0 1-5 5H9" />
    {:else if n === 'falha' || n === 'aviso'}<path d="M12 4 21 19H3z" /><path d="M12 10v4M12 16.5v.5" />
    {:else if n === 'ignorado'}<circle cx="12" cy="12" r="8" /><path d="M6.5 17.5l11-11" />
    {:else if n === 'pausa'}<path d="M9 6v12M15 6v12" />
    {:else if n === 'sincronizar'}<path d="M19 12a7 7 0 0 1-12 4.9M5 12a7 7 0 0 1 12-4.9M17 3.5v3.6h-3.6M7 20.5v-3.6h3.6" />
    {:else if n === 'config'}<circle cx="12" cy="12" r="3" /><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8" />
    {:else if n === 'sair'}<path d="M14 5h5v14h-5M10 8l-4 4 4 4M6 12h10" />
    {/if}
  </svg>
{/snippet}

{#snippet arquivo(g: Genero)}
  <span class="tipo {g}" aria-hidden="true">
    <svg viewBox="0 0 24 24">
      {#if g === 'pasta'}<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2h8.4A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
      {:else}<path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4" />
        {#if g === 'imagem'}<path d="M8.5 17l2.5-3 2 2 1.5-2 1.5 3z" class="cheio" />
        {:else if g === 'video'}<path d="M10 11v5l4-2.5z" class="cheio" />
        {:else if g === 'audio'}<path d="M11 17.5a1.5 1.5 0 1 1 0-.01V11l4-1" />
        {:else if g === 'pdf' || g === 'texto'}<path d="M9 12h6M9 15h6M9 18h4" />
        {:else if g === 'compactado'}<path d="M12 8v1M12 11v1M12 14v1M11 16.5h2v2h-2z" />{/if}
      {/if}
    </svg>
  </span>
{/snippet}

<div class="janela">
  {#if erro}<div class="faixa erro" role="alert">{erro}<button aria-label="Fechar aviso" onclick={() => (erro = '')}>×</button></div>{/if}
  {#if aviso}<div class="faixa" role="status">{aviso}</div>{/if}
  {#if !nativo && !demo}<div class="faixa">Prévia da interface. Abra o aplicativo desktop para conectar uma conta (ou use ?demo).</div>{/if}

  {#if tela === 'iniciando'}
    <section class="abrindo" aria-busy="true"><img class="logo" src={logo} alt="" /><span>Abrindo o Pugoticloud…</span></section>

  {:else if tela === 'conectar'}
    <section class="boas-vindas">
      <div class="marca"><img class="logo" src={logo} alt="" /><span>pugoticloud</span></div>
      <h1>Seus arquivos, neste computador</h1>
      <p>Conecte sua conta para manter uma pasta deste computador sincronizada com o Pugoticloud.</p>
      <form onsubmit={(e) => { e.preventDefault(); conectar(); }}>
        <label for="nome">Nome deste computador</label>
        <input id="nome" bind:value={nome} maxlength="80" required disabled={ocupado || !!login} />
        <details><summary>Outro servidor</summary>
          <label for="servidor">Endereço do servidor</label>
          <input id="servidor" bind:value={endereco} placeholder="https://nuvem.exemplo.com" spellcheck="false" autocomplete="url" required disabled={ocupado || !!login} />
        </details>
        {#if login}
          <div class="codigo"><small>Confirme este código no navegador</small><strong>{login.codigo}</strong><span>Aguardando autorização…</span></div>
          {#if login.link}
            <div class="link-login">
              <small>Se o navegador não abrir, copie este link e abra nele:</small>
              <div><input readonly value={login.link} onfocus={(e) => (e.currentTarget as HTMLInputElement).select()} aria-label="Link de autorização" />
                <button type="button" class="botao pequeno" onclick={copiarLink}>{copiado ? 'Copiado' : 'Copiar'}</button></div>
            </div>
          {/if}
          <button type="button" class="botao" onclick={() => executar(async () => { await invoke('abrir_login'); })} disabled={ocupado}>Abrir o navegador de novo</button>
        {:else}
          <button class="botao primario" disabled={ocupado || !nativo || !nome.trim()}>{ocupado ? 'Conectando…' : 'Entrar com a conta Pugotilab'}</button>
        {/if}
      </form>
      <p class="nota">A senha é digitada só no navegador; este aplicativo nunca a vê.</p>
    </section>

  {:else if tela === 'escolher' && config}
    <header class="topo simples">
      {#if editando}<button class="icone-botao" title="Voltar" onclick={() => (tela = 'config')}>{@render icone('voltar')}</button>{/if}
      <h2>{editando ? 'Pastas sincronizadas' : 'Escolha o que sincronizar'}</h2>
    </header>
    <section class="escolher">
      <div class="campo"><div><small>Pasta neste computador</small><strong title={pastaLocal}>{pastaLocal || 'Carregando…'}</strong></div><button class="botao" onclick={escolherLocal} disabled={ocupado}>Alterar…</button></div>
      <fieldset disabled={ocupado}>
        <label class="opcao"><input type="radio" name="modo" checked={tudo} onchange={() => (tudo = true)} /><span><strong>Tudo</strong><small>Todos os arquivos e pastas da nuvem</small></span></label>
        <label class="opcao"><input type="radio" name="modo" checked={!tudo} onchange={() => (tudo = false)} /><span><strong>Só algumas pastas</strong><small>Escolha abaixo; as subpastas vêm junto</small></span></label>
      </fieldset>
      {#if !tudo}
        <div class="navegador">
          <nav aria-label="Caminho">{#each caminho as p, i}<button disabled={ocupado} onclick={() => navegar(p, i)}>{p.nome}</button>{#if i < caminho.length - 1}<span>›</span>{/if}{/each}</nav>
          <div class="lista-pastas">
            {#each pastas as p (p.id)}
              <div class="linha-pasta"><label><input type="checkbox" checked={selecionadas.includes(p.id)} onchange={() => selecionar(p.id)} disabled={ocupado} />{@render arquivo('pasta')}<span>{p.nome}</span></label><button class="icone-botao" aria-label={`Abrir ${p.nome}`} onclick={() => navegar(p)} disabled={ocupado}>›</button></div>
            {/each}
            {#if !pastas.length}<p class="vazio-curto">{ocupado ? 'Carregando…' : 'Nenhuma subpasta aqui.'}</p>{/if}
            {#if cursor}<button class="link" onclick={() => carregar(true)} disabled={ocupado}>Carregar mais</button>{/if}
          </div>
          <small class="contagem">{selecionadas.length} pasta(s) selecionada(s)</small>
        </div>
      {/if}
    </section>
    <footer class="rodape-acoes">
      {#if !editando}<button class="link" onclick={desconectar} disabled={ocupado}>Usar outra conta</button>{/if}
      <button class="botao primario" onclick={salvar} disabled={ocupado || !pastaLocal || (!tudo && !selecionadas.length) || !nativo}>{ocupado ? 'Salvando…' : editando ? 'Salvar' : 'Começar a sincronizar'}</button>
    </footer>

  {:else if tela === 'painel' && config}
    <header class="topo">
      <div class="conta">
        <span class="avatar">{config.perfil.nome.slice(0, 1).toUpperCase()}{#if config.perfil.avatar}<img src={config.perfil.avatar} alt="" onerror={esconderAvatar} />{/if}</span>
        <div><strong>{config.perfil.nome}</strong><small>{servidor.replace(/^https?:\/\//, '').replace(/\/$/, '')}</small></div>
      </div>
      <div class="atalhos">
        <button class="icone-botao" title="Abrir a pasta do Pugoticloud" onclick={() => abrirPasta()}>{@render icone('pasta')}</button>
        <button class="icone-botao" title="Abrir no navegador" onclick={abrirWeb}>{@render icone('web')}</button>
        <button class="icone-botao mais" title="Mais opções" aria-haspopup="menu" aria-expanded={menuAberto} onclick={() => (menuAberto = !menuAberto)}>{@render icone('mais')}</button>
        {#if menuAberto}
          <div class="menu" role="menu">
            <button role="menuitem" onclick={pausar} disabled={!sync}>{@render icone(sync?.pausado ? 'sincronizar' : 'pausa')}{sync?.pausado ? 'Retomar sincronização' : 'Pausar sincronização'}</button>
            <button role="menuitem" onclick={agoraSync} disabled={!sync || sync.pausado}>{@render icone('sincronizar')}Sincronizar agora</button>
            <hr />
            <button role="menuitem" onclick={abrirConfig}>{@render icone('config')}Configurações</button>
          </div>
        {/if}
      </div>
    </header>

    {#if atualizacao?.disponivel && !atualizacaoAdiada}
      <div class="faixa atualizacao" role="status">
        <div class="upd-texto">
          <strong>{atualizacao.pronto ? `Atualização pronta (${atualizacao.rotulo || atualizacao.versao})` : `Nova versão disponível (${atualizacao.rotulo || atualizacao.versao})`}</strong>
          {#if atualizacao.notas}<small>{atualizacao.notas}</small>{/if}
        </div>
        <div class="upd-acoes">
          {#if baixandoUpd}
            <span class="upd-status">Baixando…</span>
          {:else if atualizacao.pronto}
            <button class="botao pequeno primario" onclick={() => aplicarAtualizacao(true)} disabled={aplicandoUpd}>Reiniciar agora</button>
            <button class="botao pequeno" onclick={() => aplicarAtualizacao(false)} disabled={aplicandoUpd}>Ao fechar</button>
          {:else}
            <button class="botao pequeno primario" onclick={baixarAtualizacao}>Baixar</button>
            <button class="botao pequeno" onclick={() => (atualizacaoAdiada = true)}>Mais tarde</button>
          {/if}
        </div>
      </div>
    {/if}

    <section class="estado" class:erro={sync?.icone === 'erro'} class:offline={sync?.icone === 'offline'}>
      {#if iconeUrl}<img class="icone-estado" src={iconeUrl} alt="" />{:else}<span class="icone-estado reserva" class:girando={ativo}></span>{/if}
      <div class="texto-estado">
        <strong>{sync?.titulo ?? 'Iniciando…'}</strong>
        {#each (sync?.detalhe ?? '').split('\n').filter(Boolean) as linha}<span>{linha}</span>{/each}
        {#if ativo && sync && sync.itens > 0}<div class="barra" role="progressbar" aria-label="Progresso" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(pct)}><i style:width={`${pct}%`}></i></div>{/if}
      </div>
      {#if sync?.pausado}<button class="botao pequeno" onclick={pausar}>Retomar</button>{/if}
    </section>

    <div class="abas" role="tablist">
      <button role="tab" aria-selected={aba === 'atividade'} class:ativa={aba === 'atividade'} onclick={() => (aba = 'atividade')}>Atividade</button>
      <button role="tab" aria-selected={aba === 'problemas'} class:ativa={aba === 'problemas'} onclick={() => (aba = 'problemas')}>Não sincronizados{#if problemas.length}<span class="contador">{problemas.length}</span>{/if}</button>
    </div>

    <section class="lista" role="tabpanel">
      {#each aba === 'atividade' ? atividade : problemas as e, i (i + e.caminho + e.quando)}
        {#if e.caminho && e.tipo !== 'aviso'}
          <button class="evento" title={`${e.texto}\n${e.caminho}`} onclick={() => abrirPasta(e.caminho)}>
            {@render arquivo(genero(e))}
            <span class="corpo">
              <span class="nome">{nomeDe(e.caminho)}</span>
              {#if e.tipo === 'enviado' || e.tipo === 'baixado'}
                <span class="detalhe"><span class="acao {e.tipo}">{@render icone(e.tipo)}{ROTULO[e.tipo]}</span><span class="sep">·</span>{pastaDe(e.caminho)}</span>
              {:else}
                <span class="detalhe"><span class="acao {e.tipo}">{@render icone(e.tipo)}{ROTULO[e.tipo] ?? e.tipo}</span><span class="sep">·</span>{pastaDe(e.caminho)}</span>
                <span class="detalhe longo">{e.texto}</span>
              {/if}
            </span>
            <time>{relativo(e.quando)}</time>
          </button>
        {:else}
          <div class="evento informativo">
            <span class="tipo aviso" aria-hidden="true">{@render icone('aviso')}</span>
            <span class="corpo"><span class="detalhe longo">{e.texto}</span></span>
            <time>{relativo(e.quando)}</time>
          </div>
        {/if}
      {:else}
        <div class="vazio">
          {#if aba === 'atividade'}<strong>Nenhuma atividade recente</strong><span>Arquivos enviados e baixados por este computador aparecem aqui.</span>
          {:else}<strong>Tudo sincronizado</strong><span>Arquivos que não puderem ser sincronizados aparecem aqui, com o motivo.</span>{/if}
        </div>
      {/each}
    </section>

  {:else if tela === 'config' && config}
    <header class="topo simples">
      <button class="icone-botao" title="Voltar" onclick={() => (tela = 'painel')}>{@render icone('voltar')}</button>
      <h2>Configurações</h2>
    </header>
    <section class="config">
      <h3>Conta</h3>
      <div class="grupo">
        <div class="item-config conta">
          <span class="avatar">{config.perfil.nome.slice(0, 1).toUpperCase()}{#if config.perfil.avatar}<img src={config.perfil.avatar} alt="" onerror={esconderAvatar} />{/if}</span>
          <div><strong>{config.perfil.nome} {#if config.perfil.administrador}<span class="selo">admin</span>{/if}</strong><small>@{config.perfil.login} · {servidor.replace(/^https?:\/\//, '').replace(/\/$/, '')}</small></div>
        </div>
        <div class="item-config"><button class="link perigo" onclick={desconectar} disabled={ocupado}>{@render icone('sair')}Desconectar esta conta</button></div>
      </div>

      <h3>Sincronização</h3>
      <div class="grupo">
        <div class="item-config"><div><span>Pasta neste computador</span><small title={pastaLocal}>{pastaLocal}</small></div><button class="botao pequeno" onclick={() => abrirPasta()}>Abrir</button></div>
        <div class="item-config"><div><span>Pastas da nuvem</span><small>{tudo ? 'Tudo' : `${selecionadas.length} pasta(s) escolhida(s)`}</small></div><button class="botao pequeno" onclick={() => configurar(config!, true)}>Alterar…</button></div>
        {#if sync?.sobDemandaDisponivel}
          <label class="item-config alternar">
            <div>
              <span>Arquivos sob demanda</span>
              <small>{sync.sobDemandaErro ? `Indisponível agora: ${sync.sobDemandaErro}` : sync.sobDemandaAtivo ? 'Baixa arquivos só quando você abrir' : 'Mantém apenas na nuvem até abrir no Explorador'}</small>
            </div>
            <input type="checkbox" role="switch" checked={config.selecao?.sobDemanda ?? true} disabled={ocupado || !config.selecao} onchange={alternarSobDemanda} />
          </label>
          {#if sync.sobDemandaAtivo}
            <div class="item-config">
              <div><span>Espaço neste computador</span><small>Transforma arquivos já salvos na nuvem em "somente online"</small></div>
              <button class="botao pequeno" onclick={liberarEspaco} disabled={ocupado || liberandoEspaco}>{liberandoEspaco ? 'Liberando…' : 'Liberar espaço'}</button>
            </div>
          {/if}
        {/if}
        <div class="item-config"><div><span>Não sincronizadas</span><small>Pastas geradas por ferramentas de programação: node_modules, .venv, __pycache__, build do Gradle e target do Rust/Maven.</small></div></div>
      </div>

      <h3>Geral</h3>
      <div class="grupo">
        <label class="item-config alternar">
          <div><span>Iniciar com o sistema</span><small>{autostart === null ? 'Ainda não disponível neste sistema' : 'Abre minimizado na área de notificações'}</small></div>
          <input type="checkbox" role="switch" checked={!!autostart} disabled={autostart === null || ocupado} onchange={alternarAutostart} />
        </label>
        <div class="item-config">
          <div>
            <span>Atualizações</span>
            <small>{agendadaAoFechar ? 'Nova versão pronta: será aplicada ao fechar o app' : atualizacao?.disponivel ? `Versão ${atualizacao.rotulo || atualizacao.versao} disponível` : `Versão atual: ${atualizacao?.versaoAtual ?? '0.5.0'}`}</small>
          </div>
          {#if atualizacao?.disponivel && atualizacao.pronto}
            <button class="botao pequeno primario" onclick={() => aplicarAtualizacao(true)} disabled={aplicandoUpd}>Reiniciar</button>
          {:else if atualizacao?.disponivel}
            <button class="botao pequeno primario" onclick={baixarAtualizacao} disabled={baixandoUpd}>{baixandoUpd ? 'Baixando…' : 'Baixar'}</button>
          {:else}
            <button class="botao pequeno" onclick={() => verificarAtualizacao(false)} disabled={!nativo || verificandoUpd}>{verificandoUpd ? 'Verificando…' : 'Verificar'}</button>
          {/if}
        </div>
      </div>
      <p class="versao"><img src={logo} alt="" />Pugoticloud para desktop · versão {atualizacao?.versaoAtual ?? '0.5.0'}</p>
    </section>
  {/if}
</div>
