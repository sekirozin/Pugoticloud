// Mesmos nomes, IDs e chaves locais do seletor Pugotilab (pugoti-conta.js).
export const paletas = [
  { id: 'lima', nome: 'Lima' }, { id: 'laranja', nome: 'Laranja' },
  { id: 'brasa', nome: 'Brasa' }, { id: 'neon', nome: 'Neon' },
  { id: 'volt', nome: 'Volt' }, { id: 'selva', nome: 'Selva' }, { id: 'ouro', nome: 'Ouro' },
] as const;
export const modos = [{ id: 'sistema', nome: 'Sistema' }, { id: 'claro', nome: 'Claro' }, { id: 'escuro', nome: 'Escuro' }] as const;
type Modo = typeof modos[number]['id'];
type Paleta = typeof paletas[number]['id'];
export const aparencia = $state<{ modo: Modo; paleta: Paleta }>({ modo: 'sistema', paleta: 'lima' });
function ler(chave: string) { try { return localStorage.getItem(chave); } catch { return null; } }
function aplicar() {
  document.documentElement.dataset.pugotiTema = aparencia.modo === 'sistema'
    ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'escuro' : 'claro') : aparencia.modo;
  document.documentElement.dataset.pugotiPaleta = aparencia.paleta;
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
