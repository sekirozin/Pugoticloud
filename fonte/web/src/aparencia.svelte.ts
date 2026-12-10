// Mesmos nomes, IDs e chaves locais do seletor Pugotilab (pugoti-conta.js).
export const paletas = [
  { id: 'lima', nome: 'Lima' }, { id: 'laranja', nome: 'Laranja' },
  { id: 'brasa', nome: 'Brasa' }, { id: 'neon', nome: 'Neon' },
  { id: 'volt', nome: 'Volt' }, { id: 'selva', nome: 'Selva' }, { id: 'ouro', nome: 'Ouro' },
  // Temas completos (09/12/2026): fundo, texto e destaque próprios; fixam o modo. Nomes de criaturas mitológicas gregas;
  // os IDs antigos ficam (já estão salvos nas contas).
  { id: 'amendoa', nome: 'Cila', modo: 'claro' }, { id: 'grafite', nome: 'Medusa', modo: 'escuro' },
  { id: 'pedra', nome: 'Caríbdis', modo: 'claro' }, { id: 'grafitedeep', nome: 'Kraken', modo: 'escuro' },
  { id: 'blackdeep', nome: 'Quimera', modo: 'escuro' }, { id: 'cerbero', nome: 'Cérbero', modo: 'escuro' },
  { id: 'hidra', nome: 'Hidra', modo: 'escuro' }, { id: 'minotauro', nome: 'Minotauro', modo: 'escuro' },
  { id: 'tifao', nome: 'Tifão', modo: 'escuro' }, { id: 'aquiles', nome: 'Aquiles', modo: 'claro' },
  { id: 'hercules', nome: 'Hércules', modo: 'escuro' }, { id: 'odisseu', nome: 'Odisseu', modo: 'claro' },
] as const;
/** Modo fixo do tema completo escolhido (ou undefined para as cores de destaque). */
export function modoFixo(id: string): 'claro' | 'escuro' | undefined {
  const p = paletas.find(x => x.id === id);
  return p && 'modo' in p ? p.modo : undefined;
}
export const modos = [{ id: 'sistema', nome: 'Sistema' }, { id: 'claro', nome: 'Claro' }, { id: 'escuro', nome: 'Escuro' }] as const;
type Modo = typeof modos[number]['id'];
type Paleta = typeof paletas[number]['id'];
export const aparencia = $state<{ modo: Modo; paleta: Paleta }>({ modo: 'sistema', paleta: 'lima' });
function ler(chave: string) { try { return localStorage.getItem(chave); } catch { return null; } }
function aplicar() {
  document.documentElement.dataset.pugotiTema = modoFixo(aparencia.paleta) ?? (aparencia.modo === 'sistema'
    ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'escuro' : 'claro') : aparencia.modo);
  document.documentElement.dataset.pugotiPaleta = aparencia.paleta;
  // Marca de tema completo (regra universal: os menus usam html[data-pugoti-completo]).
  if (modoFixo(aparencia.paleta)) document.documentElement.dataset.pugotiCompleto = ""; else delete document.documentElement.dataset.pugotiCompleto;
}
export function escolherModo(modo: Modo) {
  aparencia.modo = modo;
  try { localStorage.setItem('pugoti-tema', modo); } catch { /* continua nesta aba */ }
  aplicar();
}
export function escolherPaleta(paleta: Paleta) {
  aparencia.paleta = paleta;
  try { localStorage.setItem('pugoti-paleta', paleta); } catch { /* continua nesta aba */ }
  aplicar();
}
function carregar() {
  aparencia.modo = modos.find(m => m.id === ler('pugoti-tema'))?.id ?? 'sistema';
  aparencia.paleta = paletas.find(p => p.id === ler('pugoti-paleta'))?.id ?? 'lima';
  aplicar();
}
export function iniciarAparencia() {
  carregar();
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (aparencia.modo === 'sistema') aplicar(); });
  window.addEventListener('storage', e => { if (!e.key || ['pugoti-tema', 'pugoti-paleta'].includes(e.key)) carregar(); });
}
