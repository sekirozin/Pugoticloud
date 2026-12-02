// Janelas por cima da página (editor, prévia, detalhes, mover) e o botão Voltar do navegador/mouse.
// Cada janela aberta ganha uma entrada no histórico com a mesma URL; Voltar fecha a janela de cima em vez de trocar
// a página por trás. Fechar pelo X/Esc retira a entrada, para o histórico não acumular passos vazios.
// O editor com alterações pergunta antes de fechar (e, se a pessoa desistir, a entrada volta).
import { untrack } from 'svelte';
import { app } from './estado.svelte.ts';
import { ui } from './ui.svelte.ts';

export type Camada = 'mover' | 'detalhes' | 'previa' | 'documento' | 'editor';
const CAMADAS: Camada[] = ['mover', 'detalhes', 'previa', 'documento', 'editor'];

/** Ordem em que as janelas abriram; cada uma corresponde a uma entrada nossa no histórico. */
const pilha: Camada[] = [];
/** popstate causados por nós mesmos (history.go ao fechar pelo X), que não devem fechar nada. */
let ignorar = 0;

/** O editor registra aqui como fechar pedindo confirmação; devolve true se fechou. */
let fecharEditor: (() => Promise<boolean>) | null = null;
export function aoFecharEditor(f: (() => Promise<boolean>) | null) { fecharEditor = f; }

const empilhar = (c: Camada) => { pilha.push(c); history.pushState({ pcCamada: pilha.length }, ''); };

function sincronizar(abertas: Camada[]) {
  const fechadas = pilha.filter((c) => !abertas.includes(c));
  if (fechadas.length) {
    for (const c of fechadas) pilha.splice(pilha.indexOf(c), 1);
    ignorar += 1;
    history.go(-fechadas.length);
  }
  for (const c of abertas) if (!pilha.includes(c)) empilhar(c);
}

async function aoVoltar() {
  if (ignorar > 0) { ignorar -= 1; return; }
  const topo = pilha.at(-1);
  if (!topo) return; // sem janela aberta: navegação normal (estado.svelte.ts troca a rota)
  pilha.pop();
  if (topo === 'editor' && fecharEditor) {
    // Mantém a janela enquanto pergunta; se a pessoa desistir, a entrada volta ao histórico.
    empilhar('editor');
    const fechou = await fecharEditor();
    if (!fechou) return;
    return; // ui.editor = null → sincronizar retira a entrada
  }
  ui[topo] = null;
}

let iniciado = false;
export function iniciarCamadas() {
  if (iniciado) return;
  iniciado = true;
  addEventListener('popstate', () => { void aoVoltar(); });
  $effect.root(() => {
    $effect(() => {
      const abertas = CAMADAS.filter((c) => ui[c] !== null);
      untrack(() => sincronizar(abertas));
    });
    // Trocar de página (link, busca, Voltar com a URL mudando) fecha as janelas sem mexer no histórico:
    // as entradas delas ficam para trás e Voltar por elas só repete a mesma página.
    let rota = app.rota;
    $effect(() => {
      const nova = app.rota;
      untrack(() => {
        if (nova === rota) return;
        rota = nova;
        pilha.length = 0;
        ui.previa = null;
        ui.detalhes = null;
        ui.mover = null;
        ui.documento = null;
        ui.menu = null;
        if (ui.editor) empilhar('editor'); // editor continua aberto e fechável pelo Voltar
      });
    });
  });
}
