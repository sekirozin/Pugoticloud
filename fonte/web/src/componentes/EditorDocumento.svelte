<script lang="ts">
  // Editor de documentos estilo Google Docs: TipTap/ProseMirror (MIT) sobre uma folha com as medidas do
  // documento. Lê .docx com docx-importar.ts e grava com docx-exportar.ts. Montado pelo Escritorio.svelte.
  import { onDestroy, onMount } from 'svelte';
  import { Editor, Node, mergeAttributes } from '@tiptap/core';
  import StarterKit from '@tiptap/starter-kit';
  import { TextStyle, Color, FontFamily, FontSize } from '@tiptap/extension-text-style';
  import Highlight from '@tiptap/extension-highlight';
  import TextAlign from '@tiptap/extension-text-align';
  import { Table, TableRow, TableCell, TableHeader } from '@tiptap/extension-table';
  import Image from '@tiptap/extension-image';
  import Subscript from '@tiptap/extension-subscript';
  import Superscript from '@tiptap/extension-superscript';
  import { TaskList, TaskItem } from '@tiptap/extension-list';
  import { Placeholder } from '@tiptap/extensions';
  import { importarDocx, PAGINA_A4, type NoPM, type Pagina } from '../docx-importar.ts';
  import { exportarDocx } from '../docx-exportar.ts';
  import { perguntar, avisar } from '../avisos.svelte.ts';
  import type { ApiEditor } from '../escritorio.ts';
  import Icone from '../Icone.svelte';

  let { dados, somenteLeitura, aoMudar, aoPronto }: {
    dados: ArrayBuffer;
    nome: string;
    somenteLeitura: boolean;
    aoMudar: () => void;
    aoPronto: (api: ApiEditor, avisos: string[]) => void;
  } = $props();

  const FONTES = ['Arial', 'Calibri', 'Cambria', 'Comic Sans MS', 'Courier New', 'Georgia', 'Garamond', 'Roboto', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana'];
  const ZOOMS = [50, 75, 90, 100, 125, 150, 200];
  const LIMITE_IMAGEM = 8 * 1024 * 1024;

  // Quebra de página (o Word guarda como <w:br w:type="page"/>).
  const QuebraPagina = Node.create({
    name: 'quebraPagina', group: 'block', atom: true, selectable: true,
    parseHTML: () => [{ tag: 'div[data-quebra-pagina]' }],
    renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-quebra-pagina': '', class: 'quebra-pagina' })],
  });

  let alvo = $state<HTMLDivElement | null>(null);
  let inputImagem = $state<HTMLInputElement | null>(null);
  let editor: Editor | null = null;
  let versao = $state(0); // muda a cada transação, para a barra refletir a seleção
  let erro = $state<string | null>(null);
  let pagina = $state<Pagina>(PAGINA_A4);
  let fontePadrao = $state('Arial');
  let tamanhoPadrao = $state(11);
  let zoom = $state(100);

  onMount(async () => {
    try {
      const r = await importarDocx(dados);
      pagina = r.pagina; fontePadrao = r.fontePadrao; tamanhoPadrao = r.tamanhoPadrao;
      editor = new Editor({
        element: alvo!,
        editable: !somenteLeitura,
        extensions: [
          StarterKit.configure({ heading: { levels: [1, 2, 3, 4, 5, 6] }, link: { openOnClick: false, autolink: true, protocols: ['http', 'https', 'mailto'] } }),
          TextStyle, Color, FontFamily, FontSize, Highlight.configure({ multicolor: true }),
          TextAlign.configure({ types: ['heading', 'paragraph'] }),
          Table.configure({ resizable: true }), TableRow, TableHeader, TableCell,
          Image.configure({ allowBase64: true, resize: { enabled: true, alwaysPreserveAspectRatio: true } }),
          Subscript, Superscript, TaskList, TaskItem.configure({ nested: true }),
          Placeholder.configure({ placeholder: 'Comece a escrever…' }),
          QuebraPagina,
        ],
        content: r.doc as object,
        // Adiado: o ProseMirror também dispara transação no blur de quando o Svelte remove a folha,
        // e o estado não pode mudar no meio dessa atualização.
        onTransaction: () => queueMicrotask(() => { if (!fechando) versao++; }),
        onUpdate: () => queueMicrotask(() => { if (!fechando) aoMudar(); }),
      });
      const api: ApiEditor = {
        assinatura: () => JSON.stringify(editor!.getJSON()),
        gerar: async () => new Uint8Array(await exportarDocx(editor!.getJSON() as NoPM, { pagina, fontePadrao, tamanhoPadrao })),
      };
      aoPronto(api, r.avisos);
      if (!somenteLeitura) editor.commands.focus('start');
    } catch (e) {
      erro = e instanceof Error ? e.message : String(e);
    }
  });
  // Ao fechar, o TipTap ainda dispara uma transação; ela não pode mexer no estado durante a desmontagem.
  let fechando = false;
  onDestroy(() => { fechando = true; const e = editor; editor = null; queueMicrotask(() => e?.destroy()); });

  // ---------- estado da barra ----------
  const ativo = (nome: string, attrs?: Record<string, unknown>) => { void versao; return !!editor?.isActive(nome, attrs); };
  const estiloAtual = $derived.by(() => {
    void versao;
    for (const n of [1, 2, 3, 4]) if (editor?.isActive('heading', { level: n })) return `h${n}`;
    return 'p';
  });
  const fonteAtual = $derived.by(() => { void versao; return String(editor?.getAttributes('textStyle').fontFamily ?? fontePadrao).replace(/['"]/g, '').split(',')[0]; });
  const tamanhoAtual = $derived.by(() => {
    void versao;
    const t = String(editor?.getAttributes('textStyle').fontSize ?? '');
    const m = /^([\d.]+)(pt|px)$/.exec(t);
    return m ? Math.round(m[2] === 'px' ? Number(m[1]) * 0.75 : Number(m[1])) : tamanhoPadrao;
  });
  const corAtual = $derived.by(() => { void versao; return String(editor?.getAttributes('textStyle').color ?? '#000000'); });
  const marcaAtual = $derived.by(() => { void versao; return String(editor?.getAttributes('highlight').color ?? '#FFFF00'); });
  const naTabela = $derived.by(() => { void versao; return !!editor?.isActive('table'); });
  const alinhamento = $derived.by(() => {
    void versao;
    for (const a of ['center', 'right', 'justify']) if (editor?.isActive({ textAlign: a })) return a;
    return 'left';
  });

  const c = () => editor!.chain().focus();
  function estilo(v: string) { if (v === 'p') c().setParagraph().run(); else c().setHeading({ level: Number(v[1]) as 1 | 2 | 3 | 4 }).run(); }
  function fonte(f: string) { if (f === fontePadrao) c().unsetFontFamily().run(); else c().setFontFamily(f).run(); }
  function tamanho(n: number) { const v = Math.max(6, Math.min(96, Math.round(n))); if (v === tamanhoPadrao) c().unsetFontSize().run(); else c().setFontSize(`${v}pt`).run(); }
  async function link() {
    const atual = String(editor?.getAttributes('link').href ?? 'https://');
    const href = await perguntar('Inserir link', { valor: atual, rotulo: 'Endereço (https://… ou mailto:…)', validar: (v) => (/^(https?:\/\/|mailto:)\S+$/i.test(v) ? null : 'Use um endereço começando com https:// ou mailto:') }, 'Aplicar');
    if (href) c().extendMarkRange('link').setLink({ href }).run();
  }
  function escolherImagem() {
    const f = inputImagem?.files?.[0];
    if (inputImagem) inputImagem.value = '';
    if (!f) return;
    if (!/^image\/(png|jpe?g|gif|bmp)$/.test(f.type)) { avisar('Use uma imagem PNG, JPEG, GIF ou BMP.', 'erro'); return; }
    if (f.size > LIMITE_IMAGEM) { avisar('Imagem muito grande (máximo 8 MB).', 'erro'); return; }
    const leitor = new FileReader();
    leitor.onload = () => c().setImage({ src: String(leitor.result) }).run();
    leitor.readAsDataURL(f);
  }
  // Como no Google Docs: clicar na margem da folha (fora do texto) põe o cursor no fim do documento.
  function cliqueNaFolha(e: MouseEvent) {
    if (e.target !== alvo || !editor || somenteLeitura) return;
    e.preventDefault();
    editor.commands.focus('end');
  }
  function imprimir() { window.print(); }
  function tecla(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p' && editor) { e.preventDefault(); imprimir(); }
  }
</script>

<svelte:window onkeydown={tecla} />

<div class="editor-doc">
  <div class="doc-barra" role="toolbar" aria-label="Formatação">
    {#if !somenteLeitura}
      <button class="icone" title="Desfazer (Ctrl+Z)" aria-label="Desfazer" onclick={() => c().undo().run()}>↶</button>
      <button class="icone" title="Refazer (Ctrl+Y)" aria-label="Refazer" onclick={() => c().redo().run()}>↷</button>
    {/if}
    <button class="icone" title="Imprimir (Ctrl+P)" aria-label="Imprimir" onclick={imprimir}>⎙</button>
    <select class="doc-zoom" bind:value={zoom} aria-label="Zoom">{#each ZOOMS as z (z)}<option value={z}>{z}%</option>{/each}</select>
    {#if !somenteLeitura}
      <span class="doc-sep"></span>
      <select aria-label="Estilo" value={estiloAtual} onchange={(e) => estilo(e.currentTarget.value)}>
        <option value="p">Texto normal</option><option value="h1">Título 1</option><option value="h2">Título 2</option><option value="h3">Título 3</option><option value="h4">Título 4</option>
      </select>
      <select aria-label="Fonte" class="doc-fonte" value={fonteAtual} onchange={(e) => fonte(e.currentTarget.value)}>
        {#each [...new Set([fontePadrao, fonteAtual, ...FONTES])] as f (f)}<option value={f}>{f}</option>{/each}
      </select>
      <span class="doc-tamanho">
        <button class="icone" title="Diminuir fonte" onclick={() => tamanho(tamanhoAtual - 1)}>−</button>
        <input aria-label="Tamanho da fonte" value={tamanhoAtual} onchange={(e) => tamanho(Number(e.currentTarget.value))} />
        <button class="icone" title="Aumentar fonte" onclick={() => tamanho(tamanhoAtual + 1)}>+</button>
      </span>
      <span class="doc-sep"></span>
      <button class="icone" class:ativo={ativo('bold')} title="Negrito (Ctrl+B)" aria-label="Negrito" onclick={() => c().toggleBold().run()}><b>N</b></button>
      <button class="icone" class:ativo={ativo('italic')} title="Itálico (Ctrl+I)" aria-label="Itálico" onclick={() => c().toggleItalic().run()}><i>I</i></button>
      <button class="icone" class:ativo={ativo('underline')} title="Sublinhado (Ctrl+U)" aria-label="Sublinhado" onclick={() => c().toggleUnderline().run()}><u>S</u></button>
      <button class="icone" class:ativo={ativo('strike')} title="Tachado" aria-label="Tachado" onclick={() => c().toggleStrike().run()}><s>T</s></button>
      <label class="doc-cor" title="Cor do texto"><span class="doc-cor-letra" style:border-bottom-color={corAtual}>A</span><input type="color" value={corAtual} oninput={(e) => c().setColor(e.currentTarget.value).run()} aria-label="Cor do texto" /></label>
      <label class="doc-cor" title="Cor de destaque"><span class="doc-cor-marca" style:background={marcaAtual}>✎</span><input type="color" value={marcaAtual} oninput={(e) => c().setHighlight({ color: e.currentTarget.value }).run()} aria-label="Cor de destaque" /></label>
      <span class="doc-sep"></span>
      <button class="icone" class:ativo={ativo('link')} title="Link (Ctrl+K)" aria-label="Link" onclick={link}><Icone nome="link" tam="p" /></button>
      <button class="icone" title="Inserir imagem" aria-label="Inserir imagem" onclick={() => inputImagem?.click()}><Icone nome="imagem" tam="p" /></button>
      <input bind:this={inputImagem} class="oculto" type="file" accept="image/png,image/jpeg,image/gif,image/bmp" onchange={escolherImagem} />
      <span class="doc-sep"></span>
      {#each [['left', 'Alinhar à esquerda', '⇤'], ['center', 'Centralizar', '↔'], ['right', 'Alinhar à direita', '⇥'], ['justify', 'Justificar', '☰']] as [a, rot, sim] (a)}
        <button class="icone" class:ativo={alinhamento === a} title={rot} aria-label={rot} onclick={() => c().setTextAlign(a).run()}>{sim}</button>
      {/each}
      <span class="doc-sep"></span>
      <button class="icone" class:ativo={ativo('bulletList')} title="Lista com marcadores" aria-label="Lista com marcadores" onclick={() => c().toggleBulletList().run()}>•≡</button>
      <button class="icone" class:ativo={ativo('orderedList')} title="Lista numerada" aria-label="Lista numerada" onclick={() => c().toggleOrderedList().run()}>1≡</button>
      <button class="icone" class:ativo={ativo('taskList')} title="Lista de verificação" aria-label="Lista de verificação" onclick={() => c().toggleTaskList().run()}>☑</button>
      <button class="icone" title="Diminuir recuo" aria-label="Diminuir recuo" onclick={() => c().liftListItem(ativo('taskItem') ? 'taskItem' : 'listItem').run()}>⇠</button>
      <button class="icone" title="Aumentar recuo" aria-label="Aumentar recuo" onclick={() => c().sinkListItem(ativo('taskItem') ? 'taskItem' : 'listItem').run()}>⇢</button>
      <span class="doc-sep"></span>
      <button class="icone" title="Inserir tabela" aria-label="Inserir tabela" onclick={() => c().insertTable({ rows: 3, cols: 3, withHeaderRow: false }).run()}>⊞</button>
      <button class="icone" class:ativo={ativo('superscript')} title="Sobrescrito" aria-label="Sobrescrito" onclick={() => c().toggleSuperscript().run()}>x²</button>
      <button class="icone" class:ativo={ativo('subscript')} title="Subscrito" aria-label="Subscrito" onclick={() => c().toggleSubscript().run()}>x₂</button>
      <button class="icone" title="Quebra de página" aria-label="Quebra de página" onclick={() => c().insertContent({ type: 'quebraPagina' }).run()}>⤓</button>
      <button class="icone" title="Limpar formatação" aria-label="Limpar formatação" onclick={() => c().unsetAllMarks().clearNodes().run()}>T̸</button>
    {/if}
  </div>
  {#if naTabela && !somenteLeitura}
    <div class="doc-barra doc-barra-tabela" role="toolbar" aria-label="Tabela">
      <span class="pequeno suave">Tabela:</span>
      <button class="texto" onclick={() => c().addRowAfter().run()}>+ linha</button>
      <button class="texto" onclick={() => c().addColumnAfter().run()}>+ coluna</button>
      <button class="texto" onclick={() => c().deleteRow().run()}>− linha</button>
      <button class="texto" onclick={() => c().deleteColumn().run()}>− coluna</button>
      <button class="texto" onclick={() => c().mergeOrSplit().run()}>Mesclar/dividir</button>
      <button class="texto" onclick={() => c().toggleHeaderRow().run()}>Cabeçalho</button>
      <button class="texto perigo-texto" onclick={() => c().deleteTable().run()}>Excluir tabela</button>
    </div>
  {/if}
  <div class="doc-area">
    {#if erro}<div class="vazio"><p class="erro-texto">Não foi possível abrir o documento: {erro}</p></div>{/if}
    <div class="doc-escala" style:zoom={zoom / 100}>
      <div class="doc-folha" style:width="{pagina.largura}px" style:min-height="{pagina.altura}px"
        style:padding="{pagina.margens.topo}px {pagina.margens.direita}px {pagina.margens.baixo}px {pagina.margens.esquerda}px"
        style:font-family={fontePadrao} style:font-size="{tamanhoPadrao}pt"
        style:--altura-util="{pagina.altura - pagina.margens.topo - pagina.margens.baixo}px"
        bind:this={alvo} onmousedown={cliqueNaFolha} role="presentation"></div>
    </div>
  </div>
</div>
