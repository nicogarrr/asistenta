import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import '@fontsource-variable/inter';
import App from './App';
import './index.css';

document.documentElement.classList.add('dark');

// Resolución lógica de appinfo.json, no la resolución física del panel.
// Una escala común evita volver a escalar el canvas o retocar cada ficha.
const root = document.getElementById('root')!;
const WIDTH = 1920;
const HEIGHT = 1080;
root.style.setProperty('--tv-width', WIDTH + 'px');
root.style.setProperty('--tv-height', HEIGHT + 'px');
function fitHome () {
	const scale = Math.min(window.innerWidth / WIDTH, window.innerHeight / HEIGHT);
	root.style.setProperty('--tv-transform', scale === 1 ? 'none' : `scale(${scale})`);
}
fitHome();
window.addEventListener('resize', fitHome);

createRoot(root).render(
	<StrictMode>
		<App />
	</StrictMode>
);
