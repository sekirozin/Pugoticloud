<script lang="ts">
  import { envios, pausar, retomar, cancelar, pausarTudo, retomarTudo, cancelarTudo, limpar, temPendentes, type Envio } from '../envios.svelte.ts';
  import { pendente } from '../envios-logica.ts';
  import { confirmar } from '../avisos.svelte.ts';
  import { bytes } from '../formato.ts';
  import Icone from '../Icone.svelte';

  const visivel = $derived(envios.itens.length > 0 || envios.lendo > 0);
  const algumPendente = $derived(envios.itens.some(pendente));
  const algumParado = $derived(envios.itens.some((i) => i.fase === 'pausado' || i.fase === 'erro'));
  const erros = $derived(envios.itens.some((i) => i.fase === 'erro'));
  // Mostra primeiro o que está andando, depois fila, pausados/erros e por último os concluídos.
  const PESO: Record<Envio['fase'], number> = { enviando: 0, concluindo: 0, preparando: 1, erro: 2, pausado: 3, na_fila: 4, concluido: 5, cancelado: 6 };
  const ordenados = $derived([...envios.itens].sort((a, b) => PESO[a.fase] - PESO[b.fase] || a.id - b.id).slice(0, 300));

  function estado(i: Envio): string {
    switch (i.fase) {
      case 'na_fila': return 'Na fila';
      case 'preparando': return `Preparando… ${pct(i.preparado, i.tamanho)}`;
      case 'enviando': return `${bytes(i.enviado)} de ${bytes(i.tamanho)}`;
      case 'concluindo': return 'Concluindo…';
      case 'pausado': return 'Pausado';
      case 'erro': return i.erro || 'Erro';
      case 'cancelado': return 'Cancelado';
      case 'concluido': return i.reaproveitado >= i.tamanho && i.tamanho > 0 ? 'Enviado (já estava no servidor)' : 'Enviado';
    }
  }
  const pct = (a: number, t: number) => `${t ? Math.floor((a / t) * 100) : 100}%`;
  const progresso = (i: Envio) =>
    i.fase === 'concluido' ? 1 : i.tamanho ? Math.min(1, (0.15 * i.preparado + 0.85 * i.enviado) / i.tamanho) : 0;

  // Ao fechar com envios em andamento, cancela e esconde; os que ainda estão parando somem ao terminar.
  let fechando = $state(false);
  $effect(() => {
    if (fechando && !algumPendente) { esvaziar(); fechando = false; }
  });
  function esvaziar() {
    limpar();
    envios.itens = envios.itens.filter((i) => i.fase !== 'pausado' && i.fase !== 'erro');
  }
  // Tudo enviado sem erro: o painel some sozinho depois de alguns segundos (espera se o mouse estiver em cima).
  // Com erro, pausa ou envio em andamento ele fica até a pessoa resolver ou fechar.
  const ESPERA_FECHAR = 5000;
  let sobre = $state(false);
  const tudoConcluido = $derived(envios.itens.length > 0 && !envios.lendo && envios.itens.every((i) => i.fase === 'concluido' || i.fase === 'cancelado'));
  $effect(() => {
    if (!tudoConcluido || sobre) return;
    const t = setTimeout(esvaziar, ESPERA_FECHAR);
    return () => clearTimeout(t);
  });

  async function fechar() {
    if (temPendentes() || envios.itens.some((i) => i.fase === 'pausado')) {
      if (!(await confirmar('Cancelar os envios?', 'Os arquivos que ainda não terminaram não serão enviados.', 'Cancelar envios', true))) return;
      cancelarTudo();
      fechando = true;
    } else esvaziar();
  }
</script>

{#if visivel && !fechando}
  <section class="envios" aria-label="Envios" aria-live="polite" onmouseenter={() => (sobre = true)} onmouseleave={() => (sobre = false)} onfocusin={() => (sobre = true)} onfocusout={() => (sobre = false)}>
    <header>
      <Icone nome="enviar" tam="p" />
      <span class="titulo cortar" title={envios.titulo}>{envios.titulo}</span>
      {#if algumPendente}
        <button class="icone" title="Pausar tudo" onclick={pausarTudo}><Icone nome="pausar" tam="p" /></button>
      {/if}
      {#if algumParado}
        <button class="icone" title={erros ? 'Tentar de novo' : 'Retomar tudo'} onclick={retomarTudo}><Icone nome="retomar" tam="p" /></button>
      {/if}
      <button class="icone" title={envios.recolhido ? 'Mostrar lista' : 'Recolher'} aria-expanded={!envios.recolhido}
        onclick={() => (envios.recolhido = !envios.recolhido)}>
        <Icone nome={envios.recolhido ? 'esq' : 'dir'} tam="p" classe={envios.recolhido ? 'gira-cima' : 'gira-baixo'} />
      </button>
      <button class="icone" title="Fechar" onclick={fechar}><Icone nome="fechar" tam="p" /></button>
    </header>
    <div class="barra geral" class:ok={!algumPendente && !erros} class:erro={erros && !algumPendente}>
      <i style:width="{envios.progresso * 100}%"></i>
    </div>
    {#if !envios.recolhido}
      <ul>
        {#each ordenados as i (i.id)}
          <li>
            <div class="linha">
              <span class="cresce cortar" title={i.pasta ? `${i.pasta}/${i.nome}` : i.nome}>{i.nome}</span>
              {#if pendente(i)}
                <button class="icone" title="Pausar" onclick={() => pausar(i.id)}><Icone nome="pausar" tam="p" /></button>
              {:else if i.fase === 'pausado' || i.fase === 'erro'}
                <button class="icone" title={i.fase === 'erro' ? 'Tentar de novo' : 'Retomar'} onclick={() => retomar(i.id)}><Icone nome="retomar" tam="p" /></button>
              {/if}
              {#if pendente(i) || i.fase === 'pausado' || i.fase === 'erro'}
                <button class="icone" title="Cancelar" onclick={() => cancelar(i.id)}><Icone nome="fechar" tam="p" /></button>
              {:else if i.fase === 'concluido'}
                <Icone nome="ok" tam="p" classe="ok-ic" />
              {/if}
            </div>
            <div class="barra" class:ok={i.fase === 'concluido'} class:erro={i.fase === 'erro'}><i style:width="{progresso(i) * 100}%"></i></div>
            <span class="pequeno cortar" class:suave={i.fase !== 'erro'} class:erro-texto={i.fase === 'erro'}>
              {estado(i)}{i.pasta ? ` · ${i.pasta}` : ''}
            </span>
          </li>
        {/each}
        {#if envios.itens.length > 300}<li class="pequeno suave">… e mais {envios.itens.length - 300}</li>{/if}
      </ul>
    {/if}
  </section>
{/if}
