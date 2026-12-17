import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import '@fontsource-variable/inter';
import App from './App';
import './index.css';
import {CUSTOM, startCustom} from './service/glasshouse';
import {DEFAULT_CONFIG} from './lib/config';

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

const view = createRoot(root);
if (CUSTOM) {
	// Conservar el aviso de recuperación del HTML si falta el kit.
	void startCustom(DEFAULT_CONFIG, (covered, home, revision) => {
		view.render(covered ? null : <App key={home} revision={revision} />);
	}).catch(() => { /* el HTML explica cómo elegir Glasshouse Minimal */ });
} else {
	view.render(<StrictMode><App /></StrictMode>);
}
