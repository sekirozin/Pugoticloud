<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { invoke, isTauri } from '@tauri-apps/api/core';
  import { open } from '@tauri-apps/plugin-dialog';
  type Pasta = { id: string; nome: string };
  type Config = { servidor: string; perfil: { nome: string; login: string; raizId: string; avatar?: string | null; administrador?: boolean }; selecao: null | { pastaLocal: string; tudo: boolean; pastas: string[] } };
  type Login = { id: string; codigo: string; expiraEm: number; intervalo: number };
  type Sync = { fase: string; item: string; bytes: number; total: number; ultima: number; atividade: string[]; erro: string | null; pausado: boolean; configurado: boolean; feitos: number; itens: number };
  const FASES: Record<string, string> = { sincronizado: 'Sincronizado', sincronizando: 'Sincronizando', verificando: 'Verificando', enviando: 'Enviando', baixando: 'Baixando', pausado: 'Pausado', erro: 'Erro', parado: 'Parado' };
  let etapa = $state(1);
  let aba = $state<'status' | 'pastas' | 'atividade' | 'configuracoes'>('status');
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
  let timer: ReturnType<typeof setTimeout> | undefined;
  let geracao = 0;
  let sync = $state<Sync | null>(null);
  let pulso: ReturnType<typeof setInterval> | undefined;
  const nativo = isTauri();
  const mensagem = (e: unknown) => e instanceof Error ? e.message : String(e);
  function esconderAvatar(e: Event) { (e.currentTarget as HTMLImageElement).hidden = true; }

  async function executar(fn: () => Promise<void>) {
    ocupado = true; erro = ''; aviso = '';
    try { await fn(); } catch (e) { erro = mensagem(e); } finally { ocupado = false; }
  }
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
    tudo = c.selecao?.tudo ?? true; pastaLocal = c.selecao?.pastaLocal ?? await invoke<string>('pasta_local_padrao');
    selecionadas = c.selecao?.pastas ?? [];
    if (c.selecao && !editar) { etapa = 3; aba = 'status'; return; }
    etapa = 2; caminho = [{ id: c.perfil.raizId, nome: 'Meus arquivos' }];
    await carregar(false);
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
  function selecionar(id: string) { selecionadas = selecionadas.includes(id) ? selecionadas.filter(x => x !== id) : [...selecionadas, id]; }
  async function escolherLocal() {
    await executar(async () => {
      const p = await open({ directory: true, multiple: false, title: 'Escolher pasta do Pugoticloud' });
      if (typeof p === 'string') pastaLocal = p;
    });
  }
  async function salvar() {
    await executar(async () => {
      config = await invoke<Config>('salvar_selecao', { selecao: { pastaLocal, tudo, pastas: selecionadas } });
      etapa = 3; aba = 'status';
    });
  }
  async function voltar() {
    pararConsulta(); login = null;
    await executar(async () => { await invoke('cancelar_login'); etapa = 1; config = null; servidor = ''; });
  }
  async function atualizarSync() { try { sync = await invoke<Sync>('status_sync'); } catch { /* tenta de novo no próximo pulso */ } }
  $effect(() => {
    if (!nativo || etapa !== 3) return;
    atualizarSync(); pulso = setInterval(atualizarSync, 2000);
    return () => clearInterval(pulso);
  });
  async function pausar() { if (sync) await executar(async () => { await invoke('pausar_sync', { pausado: !sync!.pausado }); await atualizarSync(); }); }
  async function agoraSync() { await executar(async () => { await invoke('sincronizar_agora'); await atualizarSync(); }); }
  const faseNome = (s: Sync | null) => s ? (s.pausado ? 'Pausado' : FASES[s.fase] ?? (s.fase || 'Aguardando')) : 'Aguardando';
  const ativo = (s: Sync | null) => !!s && !s.pausado && ['sincronizando', 'verificando', 'enviando', 'baixando'].includes(s.fase);
  function tamanho(b: number) { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; } return `${b.toFixed(i ? 1 : 0)} ${u[i]}`; }
  function quando(seg: number) { return seg ? new Date(seg * 1000).toLocaleString('pt-BR') : 'ainda não'; }
  onMount(() => { if (nativo) executar(async () => { const c = await invoke<Config | null>('carregar_conexao'); if (c) await configurar(c); }); });
  onDestroy(pararConsulta);
</script>

<div class="app">
  <aside>
    <div class="brand"><span class="mark">p.</span>pugoticloud</div>
    {#if etapa < 3}
    <div class="intro"><span class="eyebrow">CONFIGURAÇÃO RÁPIDA</span><h1>Conecte e escolha.</h1><p>O navegador cuida do acesso. Você só decide onde os arquivos ficarão.</p></div>
    <ol class="steps" aria-label="Etapas da conexão">
      {#each ['Conectar', 'Escolher pastas', 'Pronto'] as titulo, i}
        <li class:active={etapa === i + 1} class:done={etapa > i + 1} aria-current={etapa === i + 1 ? 'step' : undefined}><span>{etapa > i + 1 ? '✓' : `0${i + 1}`}</span><div>{titulo}<small>{['Autorize no navegador', 'Defina local e conteúdo', 'Revise a configuração'][i]}</small></div></li>
      {/each}
    </ol>
    {:else if config}
      <div class="side-account"><span class="avatar">{config.perfil.nome.slice(0, 1).toUpperCase()}{#if config.perfil.avatar}<img src={config.perfil.avatar} alt="" onerror={esconderAvatar}>{/if}</span><div><strong>{config.perfil.nome}</strong><small>@{config.perfil.login}</small></div>{#if config.perfil.administrador}<span class="admin-badge">Administrador</span>{/if}</div>
      <nav class="app-nav" aria-label="Navegação principal">
        <button class:active={aba === 'status'} onclick={() => aba = 'status'}><span>◉</span>Status</button>
        <button class:active={aba === 'pastas'} onclick={() => aba = 'pastas'}><span>□</span>Pastas</button>
        <button class:active={aba === 'atividade'} onclick={() => aba = 'atividade'}><span>≡</span>Atividade</button>
        <button class:active={aba === 'configuracoes'} onclick={() => aba = 'configuracoes'}><span>⚙</span>Configurações</button>
      </nav>
    {/if}
    <footer>DESKTOP <span>Versão 0.4</span></footer>
  </aside>
  <main class:dashboard={etapa === 3}>
    <header><span>{etapa === 3 ? 'PUGOTICLOUD DESKTOP' : 'CONFIGURAR COMPUTADOR'}</span><span>{etapa === 3 ? servidor.replace(/^https?:\/\//, '') : `0${etapa} / 03`}</span></header>
    {#if !nativo}<div class="notice">Prévia da interface. Abra o aplicativo desktop para conectar uma conta.</div>{/if}
    {#if erro}<div class="error" role="alert">{erro}</div>{/if}
    {#if aviso}<div class="notice" role="status">{aviso}</div>{/if}
    {#if etapa === 1}
      <section class="welcome"><div class="symbol" aria-hidden="true">◎</div><h2>Bem-vindo ao Pugoticloud</h2><p>Conecte sua conta para acessar seus arquivos neste computador.</p>
        <form onsubmit={e => { e.preventDefault(); conectar(); }}>
          <label for="nome">Nome deste computador</label><input id="nome" bind:value={nome} maxlength="80" required disabled={ocupado || !!login}>
          <details class="advanced"><summary>Alterar servidor</summary><label for="servidor">Endereço do servidor</label><input id="servidor" bind:value={endereco} placeholder="https://nuvem.exemplo.com" spellcheck="false" autocomplete="url" required disabled={ocupado || !!login}></details>
          {#if login}<div class="code"><small>Confirme este código no navegador</small><strong>{login.codigo}</strong><span>Aguardando sua autorização…</span></div><button type="button" class="secondary reopen" onclick={() => executar(async () => { await invoke('abrir_login'); })} disabled={ocupado}>Abrir navegador novamente ↗</button>
          {:else}<button class="primary" disabled={ocupado || !nativo || !nome.trim()}>{ocupado ? 'Conectando…' : 'Entrar com Pugotilab Auth'} <span>↗</span></button>{/if}
        </form>
        <div class="footnote"><span aria-hidden="true">◇</span> Sua senha nunca é digitada ou armazenada neste aplicativo.</div>
      </section>
    {:else if etapa === 2 && config}
      <section class="folders"><h2>Escolha o que fica neste computador</h2><p>Você pode trazer tudo ou apenas algumas pastas.</p>
        <div class="account"><span class="avatar">{config.perfil.nome.slice(0, 1).toUpperCase()}</span><div><strong>{config.perfil.nome}</strong><small>{config.perfil.login} · {servidor}</small></div></div>
        <div class="local"><div><label for="escolher-local">Pasta local</label><span>{pastaLocal || 'Carregando pasta padrão…'}</span></div><button id="escolher-local" class="secondary" onclick={escolherLocal} disabled={ocupado}>Alterar…</button></div>
        <fieldset disabled={ocupado}><legend>Pastas da nuvem</legend><label class="option"><input type="radio" name="modo" checked={tudo} onchange={() => tudo = true}>Todos os arquivos e pastas</label><label class="option"><input type="radio" name="modo" checked={!tudo} onchange={() => tudo = false}>Somente as pastas que eu escolher</label></fieldset>
        {#if !tudo}<div class="browser"><nav aria-label="Caminho da pasta">{#each caminho as p, i}<button disabled={ocupado} onclick={() => navegar(p, i)}>{p.nome}</button>{#if i < caminho.length - 1}<span>/</span>{/if}{/each}</nav>
          <div class="folder-list">{#each pastas as p}<div class="folder-row"><label><input type="checkbox" checked={selecionadas.includes(p.id)} onchange={() => selecionar(p.id)} disabled={ocupado}><span aria-hidden="true">▱</span>{p.nome}</label><button aria-label={`Abrir ${p.nome}`} onclick={() => navegar(p)} disabled={ocupado}>→</button></div>{/each}
          {#if !pastas.length}<p class="empty">{ocupado ? 'Carregando pastas…' : 'Nenhuma subpasta nesta página.'}</p>{/if}
          {#if cursor}<button class="text" onclick={() => carregar(true)} disabled={ocupado}>Carregar mais</button>{/if}</div>
          <div class="selection">{selecionadas.length} pasta(s) selecionada(s) · inclui as subpastas</div></div>{/if}
        <button class="primary" onclick={salvar} disabled={ocupado || !pastaLocal || (!tudo && !selecionadas.length)}>{ocupado ? 'Salvando…' : 'Concluir configuração'}<span>→</span></button>
        <button class="text" onclick={voltar} disabled={ocupado}>Usar outra conta</button>
      </section>
    {:else if etapa === 3 && config}
      <section class="workspace">
        {#if aba === 'status'}
          <div class="page-title"><div><span class="eyebrow">VISÃO GERAL</span><h2>Seu Pugoticloud</h2><p>Conta conectada e configuração deste computador.</p></div><span class="state-chip" class:warn={sync?.pausado} class:bad={sync?.fase === 'erro'}><i></i>{faseNome(sync)}</span></div>
          <div class="status-card" class:bad={sync?.fase === 'erro'}><div class="status-icon">{sync?.fase === 'erro' ? '!' : sync?.pausado ? 'Ⅱ' : ativo(sync) ? '↻' : '✓'}</div><div class="status-body">
            <strong>{sync?.fase === 'erro' ? 'Falha na sincronização' : sync?.pausado ? 'Sincronização pausada' : ativo(sync) ? `${faseNome(sync)}…` : 'Arquivos em dia'}</strong>
            {#if sync?.erro}<span class="sync-error">{sync.erro}</span>{:else if ativo(sync) && sync?.item}<span>{sync.item}</span>{/if}
            {#if ativo(sync) && sync && sync.itens > 0}<div class="progress" role="progressbar" aria-label="Itens conferidos" aria-valuemin="0" aria-valuemax={sync.itens} aria-valuenow={sync.feitos}><i style:width={`${Math.min(100, sync.feitos / sync.itens * 100)}%`}></i></div><span>{sync.feitos.toLocaleString('pt-BR')} de {sync.itens.toLocaleString('pt-BR')} itens{sync.total > 0 ? ` · arquivo atual: ${tamanho(sync.bytes)} de ${tamanho(sync.total)}` : ''}</span>
            {:else if ativo(sync) && sync && sync.total > 0}<div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax={sync.total} aria-valuenow={sync.bytes}><i style:width={`${Math.min(100, sync.bytes / sync.total * 100)}%`}></i></div><span>{tamanho(sync.bytes)} de {tamanho(sync.total)}</span>{/if}
            <span>Última sincronização: {quando(sync?.ultima ?? 0)}</span>
          </div></div>
          <div class="sync-actions"><button class="secondary" onclick={pausar} disabled={ocupado || !sync}>{sync?.pausado ? 'Retomar' : 'Pausar'}</button><button class="secondary" onclick={agoraSync} disabled={ocupado || !sync || sync.pausado}>Sincronizar agora</button></div>
          <div class="workspace-grid">
            <article><small>CONTA</small><div class="identity"><span class="avatar">{config.perfil.nome.slice(0, 1).toUpperCase()}{#if config.perfil.avatar}<img src={config.perfil.avatar} alt="" onerror={esconderAvatar}>{/if}</span><div><strong>{config.perfil.nome}</strong><span>@{config.perfil.login}</span></div></div>{#if config.perfil.administrador}<span class="admin-badge wide">Administrador do Pugoticloud</span>{/if}</article>
            <article><small>PASTA LOCAL</small><strong class="path">{pastaLocal}</strong><span>{tudo ? 'Todos os arquivos e pastas' : `${selecionadas.length} pasta(s) selecionada(s)`}</span><button class="inline-action" onclick={() => aba = 'pastas'}>Gerenciar pastas →</button></article>
          </div>
        {:else if aba === 'pastas'}
          <div class="page-title"><div><span class="eyebrow">SINCRONIZAÇÃO</span><h2>Pastas</h2><p>Escolha o conteúdo que ficará disponível neste computador.</p></div><button class="secondary" onclick={() => configurar(config!, true)}>Editar seleção</button></div>
          <article class="folder-card"><div class="folder-large">□</div><div><strong>{pastaLocal}</strong><span>{tudo ? 'Todos os arquivos e pastas da nuvem' : `${selecionadas.length} pasta(s) escolhida(s), incluindo subpastas`}</span></div><span class="state-muted">{faseNome(sync)}</span></article>
        {:else if aba === 'atividade'}
          <div class="page-title"><div><span class="eyebrow">HISTÓRICO</span><h2>Atividade</h2><p>Acompanhe transferências, alterações e conflitos.</p></div></div>
          {#if sync?.atividade.length}<ul class="activity">{#each sync.atividade as a}<li>{a}</li>{/each}</ul>
          {:else}<div class="empty-state"><span>≡</span><h3>Nenhuma atividade ainda</h3><p>Envios, downloads e conflitos deste computador aparecerão aqui.</p></div>{/if}
        {:else}
          <div class="page-title"><div><span class="eyebrow">PREFERÊNCIAS</span><h2>Configurações</h2><p>Conta, servidor e opções deste computador.</p></div></div>
          <div class="settings-list"><div><span>Conta</span><strong>{config.perfil.nome} · @{config.perfil.login}</strong></div><div><span>Servidor</span><strong>{servidor}</strong></div><div><span>Pasta local</span><strong>{pastaLocal}</strong></div></div>
          <button class="secondary danger-soft" onclick={voltar} disabled={ocupado}>Desconectar e usar outra conta</button>
        {/if}
      </section>
      <section class="complete"><div class="success" aria-hidden="true">✓</div><span class="eyebrow">CONFIGURAÇÃO CONCLUÍDA</span><h2>Tudo pronto neste computador</h2><p>Sua conta e suas pastas foram salvas com segurança.</p>
        <div class="summary"><div><small>Conta</small><strong>{config.perfil.nome}</strong><span>{config.perfil.login}</span></div><div><small>Pasta local</small><strong>{pastaLocal}</strong><span>{tudo ? 'Todos os arquivos e pastas' : `${selecionadas.length} pasta(s) selecionada(s)`}</span></div></div>
        <button class="primary" onclick={() => configurar(config!, true)} disabled={ocupado}>Alterar pastas <span>→</span></button>
        <button class="text" onclick={voltar} disabled={ocupado}>Conectar outra conta ou servidor</button>
      </section>
    {/if}
  </main>
</div>
