<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { invoke, isTauri } from '@tauri-apps/api/core';
  import { open } from '@tauri-apps/plugin-dialog';
  type Pasta = { id: string; nome: string };
  type Config = { servidor: string; perfil: { nome: string; login: string; raizId: string }; selecao: null | { pastaLocal: string; tudo: boolean; pastas: string[] } };
  type Login = { id: string; codigo: string; expiraEm: number; intervalo: number };
  let etapa = $state(1);
  let endereco = $state('https://pugoticloud.pugotilab.com');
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
  let salvo = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let geracao = 0;
  const nativo = isTauri();
  const mensagem = (e: unknown) => e instanceof Error ? e.message : String(e);

  async function executar(fn: () => Promise<void>) {
    ocupado = true; erro = ''; aviso = '';
    try { await fn(); } catch (e) { erro = mensagem(e); } finally { ocupado = false; }
  }
  async function conferir() {
    await executar(async () => {
      servidor = await invoke<string>('descobrir_servidor', { endereco });
      etapa = 2;
    });
  }
  function pararConsulta() { geracao++; clearTimeout(timer); }
  async function entrar() {
    pararConsulta();
    await executar(async () => {
      login = await invoke<Login>('iniciar_login', { endereco: servidor, nome });
      try { await invoke('abrir_login'); } catch (e) { aviso = mensagem(e); }
      agendar(geracao);
    });
  }
  function agendar(g: number) {
    timer = setTimeout(() => consultar(g), (login?.intervalo ?? 3) * 1000);
  }
  async function consultar(g: number) {
    if (g !== geracao || !login) return;
    if (Date.now() >= login.expiraEm) { erro = 'A autorização expirou. Clique em entrar para tentar novamente.'; login = null; return; }
    try {
      const r = await invoke<{ estado: string; config?: Config }>('consultar_login');
      if (g !== geracao) return;
      if (r.estado === 'autorizado' && r.config) { login = null; erro = ''; await configurar(r.config); return; }
      if (r.estado === 'negado') { erro = 'A conexão foi recusada no navegador.'; login = null; return; }
      erro = '';
    } catch (e) { if (g !== geracao) return; erro = mensagem(e); }
    if (g === geracao) agendar(g);
  }
  async function configurar(c: Config) {
    config = c; servidor = c.servidor; etapa = 3;
    tudo = c.selecao?.tudo ?? true; pastaLocal = c.selecao?.pastaLocal ?? '';
    selecionadas = c.selecao?.pastas ?? []; salvo = !!c.selecao;
    caminho = [{ id: c.perfil.raizId, nome: 'Meus arquivos' }];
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
  function selecionar(id: string) {
    selecionadas = selecionadas.includes(id) ? selecionadas.filter(x => x !== id) : [...selecionadas, id]; salvo = false;
  }
  async function escolherLocal() {
    await executar(async () => {
      const p = await open({ directory: true, multiple: false, title: 'Escolher pasta do Pugoticloud' });
      if (typeof p === 'string') { pastaLocal = p; salvo = false; }
    });
  }
  async function salvar() {
    await executar(async () => {
      config = await invoke<Config>('salvar_selecao', { selecao: { pastaLocal, tudo, pastas: selecionadas } });
      salvo = true; aviso = 'Preferências salvas neste computador.';
    });
  }
  async function voltar() {
    pararConsulta(); login = null;
    await executar(async () => { await invoke('cancelar_login'); etapa = 1; config = null; });
  }
  onMount(() => {
    if (nativo) executar(async () => { const c = await invoke<Config | null>('carregar_conexao'); if (c) await configurar(c); });
  });
  onDestroy(pararConsulta);
</script>

<div class="app">
  <aside>
    <div class="brand"><span class="mark">p.</span>pugoticloud</div>
    <div class="intro"><span class="eyebrow">SEU ESPAÇO, EM TODO LUGAR</span><h1>Seus arquivos.<br>Do seu jeito.</h1><p>Conecte seu computador à sua nuvem e escolha o que fica por perto.</p></div>
    <ol class="steps" aria-label="Etapas da conexão">
      {#each ['Servidor', 'Sua conta', 'Suas pastas'] as titulo, i}
        <li class:active={etapa === i + 1} class:done={etapa > i + 1} aria-current={etapa === i + 1 ? 'step' : undefined}><span>{etapa > i + 1 ? '✓' : `0${i + 1}`}</span><div>{titulo}<small>{['Onde estão seus arquivos', 'Entre com Pugotilab Auth', 'Escolha o que sincronizar'][i]}</small></div></li>
      {/each}
    </ol>
    <footer>DESKTOP <span>Prévia · 0.1</span></footer>
  </aside>
  <main>
    <header><span>CONFIGURAR COMPUTADOR</span><span>0{etapa} / 03</span></header>
    {#if !nativo}<div class="notice">Prévia da interface. Abra o aplicativo desktop para conectar uma conta e escolher pastas locais.</div>{/if}
    {#if erro}<div class="error" role="alert">{erro}</div>{/if}
    {#if aviso}<div class="notice" role="status">{aviso}</div>{/if}
    {#if etapa === 1}
      <section class="welcome"><div class="symbol" aria-hidden="true">↗</div><h2>Qual é o seu servidor?</h2><p>Informe o endereço do Pugoticloud que você usa. Vamos conferir a conexão antes de continuar.</p>
        <form onsubmit={e => { e.preventDefault(); conferir(); }}>
          <label for="servidor">Endereço do servidor</label><input id="servidor" bind:value={endereco} placeholder="https://nuvem.exemplo.com" spellcheck="false" autocomplete="url" required disabled={ocupado}>
          <small class="hint">Use o endereço completo da sua instalação do Pugoticloud.</small>
          <button class="primary" disabled={ocupado || !nativo}>{ocupado ? 'Conferindo conexão…' : 'Continuar'} <span>→</span></button>
        </form>
        <div class="footnote"><span aria-hidden="true">◇</span> Sua conta será autorizada no navegador, pelo Pugotilab Auth.</div>
      </section>
    {:else if etapa === 2}
      <section class="welcome"><div class="symbol" aria-hidden="true">◎</div><h2>Conecte sua conta</h2><p>Entre com Pugotilab Auth e autorize este computador. Depois, volte aqui para escolher suas pastas.</p>
        <div class="server"><span class="dot"></span><span>{servidor}</span><small>Servidor verificado</small></div>
        <label for="nome">Nome deste computador</label><input id="nome" bind:value={nome} maxlength="80" disabled={ocupado || !!login}>
        {#if login}<div class="code"><small>Digite este código no navegador</small><strong>{login.codigo}</strong><span>Aguardando sua autorização…</span></div><button class="secondary" onclick={() => executar(async () => { await invoke('abrir_login'); })} disabled={ocupado}>Abrir navegador novamente ↗</button>
        {:else}<button class="primary" onclick={entrar} disabled={ocupado || !nome.trim()}>{ocupado ? 'Preparando conexão…' : 'Entrar com Pugotilab Auth'} <span>↗</span></button>{/if}
        <button class="text" onclick={voltar} disabled={ocupado}>← Alterar servidor</button>
      </section>
    {:else if config}
      <section class="folders"><h2>O que vem com você?</h2><p>Escolha as pastas da nuvem e onde elas ficarão neste computador.</p>
        <div class="account"><span class="avatar">{config.perfil.nome.slice(0, 1).toUpperCase()}</span><div><strong>{config.perfil.nome}</strong><small>{config.perfil.login} · {servidor}</small></div></div>
        <div class="local"><div><label for="escolher-local">Pasta neste computador</label><span>{pastaLocal || 'Escolha uma pasta local'}</span></div><button id="escolher-local" class="secondary" onclick={escolherLocal} disabled={ocupado}>Escolher…</button></div>
        <fieldset disabled={ocupado}><legend>Pastas da nuvem</legend><label class="option"><input type="radio" name="modo" checked={tudo} onchange={() => { tudo = true; salvo = false; }}>Todos os arquivos e pastas</label><label class="option"><input type="radio" name="modo" checked={!tudo} onchange={() => { tudo = false; salvo = false; }}>Somente as pastas que eu escolher</label></fieldset>
        {#if !tudo}<div class="browser"><nav aria-label="Caminho da pasta">{#each caminho as p, i}<button disabled={ocupado} onclick={() => navegar(p, i)}>{p.nome}</button>{#if i < caminho.length - 1}<span>/</span>{/if}{/each}</nav>
          <div class="folder-list">{#each pastas as p}<div class="folder-row"><label><input type="checkbox" checked={selecionadas.includes(p.id)} onchange={() => selecionar(p.id)} disabled={ocupado}><span aria-hidden="true">▱</span>{p.nome}</label><button aria-label={`Abrir ${p.nome}`} onclick={() => navegar(p)} disabled={ocupado}>→</button></div>{/each}
          {#if !pastas.length}<p class="empty">{ocupado ? 'Carregando pastas…' : 'Nenhuma subpasta nesta página.'}</p>{/if}
          {#if cursor}<button class="text" onclick={() => carregar(true)} disabled={ocupado}>Carregar mais</button>{/if}</div>
          <div class="selection">{selecionadas.length} pasta(s) selecionada(s) · inclui as subpastas</div></div>{/if}
        <div class="notice compact">Esta prévia salva sua configuração. A transferência automática de arquivos será habilitada na próxima etapa.</div>
        <button class="primary" onclick={salvar} disabled={ocupado || !pastaLocal || (!tudo && !selecionadas.length)}>{ocupado ? 'Salvando…' : salvo ? 'Configuração salva ✓' : 'Salvar configuração'}<span>→</span></button>
        <button class="text" onclick={voltar} disabled={ocupado}>Conectar outra conta ou servidor</button>
      </section>
    {/if}
  </main>
</div>
