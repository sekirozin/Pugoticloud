<script lang="ts">
  // Leitor de .docx (somente leitura): mammoth converte em HTML semântico (títulos, listas, tabelas,
  // negrito, imagens embutidas como data:) e o DOMPurify limpa o resultado antes de exibir. Formatação
  // fina (fontes, cores, colunas, cabeçalho/rodapé) não é reproduzida; para isso, baixar o arquivo.
  import DOMPurify from 'dompurify';
  // @ts-ignore build do navegador (UMD) sem tipos próprios
  import mammoth from 'mammoth/mammoth.browser.min.js';

  let { dados }: { dados: ArrayBuffer } = $props();

  let html = $state('');
  let avisos = $state(0);
  let erro = $state<string | null>(null);

  const limpeza = DOMPurify();
  limpeza.addHook('afterSanitizeAttributes', (no) => {
    if (no.tagName === 'A') {
      const href = no.getAttribute('href') ?? '';
      if (href.startsWith('#')) return;
      no.setAttribute('target', '_blank');
      no.setAttribute('rel', 'noopener noreferrer');
    }
    // Imagens só embutidas no próprio documento (data:); nada de buscar endereços de fora.
    if (no.tagName === 'IMG' && !/^data:image\//i.test(no.getAttribute('src') ?? '')) no.removeAttribute('src');
  });

  (async () => {
    try {
      const r = await (mammoth as { convertToHtml(o: { arrayBuffer: ArrayBuffer }): Promise<{ value: string; messages: unknown[] }> })
        .convertToHtml({ arrayBuffer: dados });
      html = limpeza.sanitize(r.value, {
        USE_PROFILES: { html: true },
        FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'object', 'embed', 'script'],
        FORBID_ATTR: ['style'],
      }) as string;
      avisos = r.messages.length;
    } catch (e) {
      erro = e instanceof Error ? e.message : String(e);
    }
  })();
</script>

<div class="leitor-word">
  {#if erro}
    <div class="vazio"><p class="erro-texto">Não foi possível ler o documento: {erro}</p></div>
  {:else if !html}
    <div class="carregando">Abrindo…</div>
  {:else}
    <!-- HTML do mammoth já limpo pelo DOMPurify (sem script, style, formulários nem links javascript:). -->
    <article class="word-pagina">{@html html}</article>
    {#if avisos}<p class="suave pequeno word-aviso">Alguns elementos do documento não têm equivalente aqui e foram simplificados.</p>{/if}
  {/if}
</div>
