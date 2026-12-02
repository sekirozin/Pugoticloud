<script lang="ts">
  import { type No } from '../api.ts';
  import { abrirLeitor, baixarUrl } from '../acoes.ts';
  import { tipoDocumento } from '../documentos.ts';
  import { avisarErro, avisos, mensagemErro } from '../avisos.svelte.ts';
  import { bytes, genero } from '../formato.ts';
  import { ui } from '../ui.svelte.ts';
  import Icone from '../Icone.svelte';

  const LIMITE_TEXTO = 2 * 1024 * 1024;

  // Montado só enquanto ui.previa existe (ver Layout/Publico).
  const p = $derived(ui.previa!);
  const no = $derived(p.itens[p.i]);
  const g = $derived(genero(no));
  const exibivel = $derived(g === 'imagem' || g === 'video' || g === 'audio' || (g === 'texto' && no.tamanho <= LIMITE_TEXTO));

  let src = $state<string | null>(null);
  let texto = $state<string | null>(null);
  let erro = $state<string | null>(null);

  // Carrega o conteúdo do item atual; troca de item cancela a carga anterior.
  $effect(() => {
    const n = no, pv = p, gen = g;
    src = null; texto = null; erro = null;
    if (!exibivel) return;
    let vivo = true;
    let objeto: string | null = null;
    (async () => {
      try {
        if (gen === 'texto') {
          const r = pv.blob ? await pv.blob(n) : await (await falhaHttp(fetch(pv.url(n, true), { credentials: 'same-origin' }))).blob();
          const t = await r.text();
          if (vivo) texto = t;
        } else if (pv.blob) {
          const b = await pv.blob(n);
          if (!vivo) return;
          objeto = URL.createObjectURL(b);
          src = objeto;
        } else src = pv.url(n, true);
      } catch (e) { if (vivo) erro = mensagemErro(e); }
    })();
    return () => { vivo = false; if (objeto) URL.revokeObjectURL(objeto); };
  });

  async function falhaHttp(r: Promise<Response>) {
    const x = await r;
    if (!x.ok) throw new Error('Não foi possível abrir o arquivo (erro ' + x.status + ').');
    return x;
  }

  const fechar = () => (ui.previa = null);
  function ir(d: number) {
    const n = p.itens.length;
    if (n > 1) p.i = (p.i + d + n) % n;
  }
  async function baixar() {
    if (!p.blob) { baixarUrl(p.url(no, false), no.nome); return; }
    try {
      const u = URL.createObjectURL(await p.blob(no));
      baixarUrl(u, no.nome);
      setTimeout(() => URL.revokeObjectURL(u), 60_000);
    } catch (e) { avisarErro(e); }
  }
  function tecla(e: KeyboardEvent) {
    if (e.defaultPrevented || avisos.dialogo) return;
    if (e.key === 'Escape') { e.preventDefault(); fechar(); }
    else if (e.key === 'ArrowRight') ir(1);
    else if (e.key === 'ArrowLeft') ir(-1);
  }
  const iconeDe = (n: No) => genero(n);
  // Leitor de PDF/planilha/Word só para arquivos da conta (a página pública não tem sessão para o leitor baixar).
  const leitor = $derived(!p.blob && p.url(no, false).startsWith('/api/nos/') && tipoDocumento(no) !== null);
  function abrirNoLeitor() { const n = no; ui.previa = null; abrirLeitor(n); }
</script>

<svelte:window onkeydown={tecla} />

<div class="previa" role="dialog" aria-modal="true" aria-label="Prévia de {no.nome}">
  <header>
    <Icone nome={iconeDe(no)} />
    <strong class="cortar cresce" title={no.nome}>{no.nome}</strong>
    {#if p.itens.length > 1}<span class="pequeno">{p.i + 1} de {p.itens.length}</span>{/if}
    <button class="icone" title="Baixar" onclick={baixar}><Icone nome="baixar" /></button>
    <button class="icone" title="Fechar (Esc)" onclick={fechar}><Icone nome="fechar" /></button>
  </header>
  <div class="palco">
    {#if erro}
      <p>{erro}</p>
    {:else if !exibivel}
      <div class="coluna sem-previa">
        <Icone nome={iconeDe(no)} tam="g" />
        <p>Sem prévia para este tipo de arquivo ({bytes(no.tamanho)}).</p>
        <div class="linha">
          {#if leitor}<button class="primario" onclick={abrirNoLeitor}><Icone nome="olho" tam="p" /> Abrir no leitor</button>{/if}
          <button class:primario={!leitor} onclick={baixar}><Icone nome="baixar" tam="p" /> Baixar</button>
        </div>
      </div>
    {:else if g === 'texto'}
      {#if texto === null}<p>Carregando…</p>{:else}<pre>{texto}</pre>{/if}
    {:else if !src}
      <p>Carregando…</p>
    {:else if g === 'imagem'}
      <img {src} alt={no.nome} />
    {:else if g === 'video'}
      <!-- svelte-ignore a11y_media_has_caption -->
      <video {src} controls autoplay></video>
    {:else if g === 'audio'}
      <audio {src} controls autoplay></audio>
    {/if}
    {#if p.itens.length > 1}
      <button class="icone seta esq" title="Anterior (←)" onclick={() => ir(-1)}><Icone nome="esq" /></button>
      <button class="icone seta dir" title="Próximo (→)" onclick={() => ir(1)}><Icone nome="dir" /></button>
    {/if}
  </div>
</div>
