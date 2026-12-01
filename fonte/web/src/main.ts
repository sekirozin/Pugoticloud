import { mount } from 'svelte';
import './estilo.css';
import App from './App.svelte';

const alvo = document.getElementById('app')!;
// Remove a tela de "Abrindo…" (inicio.js só mostra o aviso enquanto .pcl-inicio existir).
alvo.replaceChildren();
mount(App, { target: alvo });
