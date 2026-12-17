import {launchApp, listLaunchPoints} from './luna.js';

// Identificadores de las versiones webOS. Ni nombres parecidos ni builds de
// desarrollo son una señal de que exista un cliente que podamos abrir.
export const MOONLIGHT_ID = 'com.limelight.webos';
export const AURORA_ID = 'com.aurora.gamestream';
const CLIENTS = [
	{id: MOONLIGHT_ID, name: 'Moonlight TV'},
	{id: AURORA_ID, name: 'Aurora'}
] as const;
export type GameClient = typeof CLIENTS[number];

/** El inventario normal de webOS basta. Una lista ilegible no equivale a
 * «no hay clientes»; la UI debe permitir comprobar de nuevo en ambos casos. */
export async function installedClients (): Promise<GameClient[]> {
	const {launchPoints} = await listLaunchPoints();
	if (!Array.isArray(launchPoints)) throw new Error('Inventario no disponible');
	const ids = new Set(launchPoints.map((p) => p?.id));
	return CLIENTS.filter((client) => ids.has(client.id));
}

/** Solo acepta una opción del inventario mostrado, nunca un id libre. No
 * reintenta un lanzamiento si la respuesta se pierde o llega incompleta. */
export async function openClient (clients: GameClient[], index: number): Promise<void> {
	const client = clients[index];
	if (!client || !CLIENTS.some((c) => c.id === client.id)) throw new Error('Cliente no disponible');
	const reply = await launchApp(client.id) as {returnValue?: boolean};
	if (reply?.returnValue !== true) throw new Error('Apertura sin confirmar');
}
