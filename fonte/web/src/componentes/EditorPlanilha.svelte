<script lang="ts">
  // Editor de planilhas estilo Google Planilhas: Univer (Apache-2.0) com fórmulas, formatação, abas,
  // mesclagem e congelamento. Converte de/para .xlsx com planilha-xlsx.ts. Montado pelo Escritorio.svelte.
  import { onDestroy } from 'svelte';
  import { createUniver, LocaleType, mergeLocales } from '@univerjs/presets';
  import { UniverSheetsCorePreset } from '@univerjs/preset-sheets-core';
  import ptBR from '@univerjs/preset-sheets-core/locales/pt-BR';
  import '@univerjs/preset-sheets-core/lib/index.css';
  import { outroFormatoParaUniver, univerParaXlsx, xlsxParaUniver, type Livro } from '../planilha-xlsx.ts';
  import type { ApiEditor } from '../escritorio.ts';

  let { dados, nome, somenteLeitura, aoMudar, aoPronto }: {
    dados: ArrayBuffer;
    nome: string;
    somenteLeitura: boolean;
    aoMudar: () => void;
    aoPronto: (api: ApiEditor, avisos: string[]) => void;
  } = $props();

  let alvo = $state<HTMLDivElement | null>(null);
  let erro = $state<string | null>(null);
  let descartar: (() => void) | null = null;

  // Campos de visualização (rolagem, zoom, seleção) não contam como alteração do arquivo.
  const VISTA = new Set(['scrollTop', 'scrollLeft', 'zoomRatio', 'selections', 'rev']);
  const assinar = (livro: Livro) => JSON.stringify(livro, (k, v) => (VISTA.has(k) ? undefined : v));

  $effect(() => {
    if (!alvo || descartar) return;
    const container = alvo;
    (async () => {
      try {
        const xlsx = /\.(xlsx|xlsm)$/i.test(nome);
        const { livro, avisos } = xlsx ? await xlsxParaUniver(dados, nome) : await outroFormatoParaUniver(dados, nome);
        const { univer, univerAPI } = createUniver({
          locale: LocaleType.PT_BR,
          locales: { [LocaleType.PT_BR]: mergeLocales(ptBR) },
          presets: [UniverSheetsCorePreset({ container })],
        });
        const escuro = document.documentElement.dataset.pugotiTema === 'escuro';
        (univerAPI as unknown as { toggleDarkMode?: (v: boolean) => void }).toggleDarkMode?.(escuro);
        const fwb = univerAPI.createWorkbook(livro as never);
        if (somenteLeitura) fwb.setEditable(false);
        const ouvinte = fwb.onCommandExecuted((cmd) => { if (cmd.id.includes('.mutation.')) aoMudar(); });
        descartar = () => { ouvinte.dispose(); univer.dispose(); };
        const api: ApiEditor = {
          assinatura: () => assinar(fwb.save() as unknown as Livro),
          gerar: async () => new Uint8Array(await univerParaXlsx(fwb.save() as unknown as Livro)),
        };
        // O Univer ajusta alturas e calcula fórmulas logo depois de abrir; a referência é tirada depois disso.
        setTimeout(() => aoPronto(api, avisos), 800);
      } catch (e) {
        erro = e instanceof Error ? e.message : String(e);
      }
    })();
  });

  onDestroy(() => { descartar?.(); descartar = null; });
</script>

{#if erro}
  <div class="vazio"><p class="erro-texto">Não foi possível abrir a planilha: {erro}</p></div>
{/if}
<div class="editor-planilha" bind:this={alvo}></div>
