import type { TutorialPack } from './tutorials.js';

/** Matches context and a described decision, not just a technique name. */
export const VIDEO_EDITING_PACK: TutorialPack = {
  id: 'video',
  title: 'Montaje de vídeo',
  trigger: 'Al editar, revisar o planificar un montaje de vídeo o una demo de producto.',
  techniques: [
    {
      id: 'movimiento',
      signals: [
        /\b(cut on (?:the )?(?:action|movement)|cort\w* (?:en mitad de|durante|sobre) (?:el |la )?(?:movimiento|accion))\b/,
        /\b(continu\w*|match\w*|misma direccion|same direction|enlaz\w*|carry)\b/,
      ],
      step: 'Corta durante el movimiento y comprueba que la acción y su dirección continúen en el plano siguiente.',
    },
    {
      id: 'sonido',
      signals: [
        /\b(j[ -]?cut|l[ -]?cut|sound bridge|puente de sonido|puente sonoro)\b/,
        /\b(before|after|overlap\w*|carry|antes|despues|solap\w*|prolong\w*|anticip\w*)\b/,
      ],
      step: 'Prueba un puente sonoro: anticipa el audio del plano siguiente o deja que el del plano anterior continúe bajo el corte.',
    },
    {
      id: 'ritmo',
      signals: [
        /\b(pacing|rhythm|pace|ritmo)\b/,
        /\b(hold\w*|linger\w*|paus\w*|manten\w*|deja respirar|compress\w*|recort\w*)\b/,
      ],
      step: 'Conserva tiempo para entender una acción o idea nueva. Acorta esperas y repeticiones que no aporten información.',
    },
    {
      id: 'pulso',
      signals: [
        /\b(cut\w* (?:on|to) (?:the )?beats?|beat sync|sync\w* (?:to|with) (?:the )?beats?|sincroni[zs]\w* (?:con|al) (?:el )?(?:ritmo|pulso|golpe))\b/,
        /\b(accent\w*|impact\w*|important|clave|acent\w*|destac\w*|momento)\b/,
      ],
      step: 'Marca los acentos de la música y alinea solo algunos cortes clave con ellos. Revisa que el montaje funcione también sin música.',
    },
    {
      id: 'demo',
      signals: [
        /\b(product demo|demo(?:stracion)? (?:de |del )?producto)\b/,
        /\b(show|demonstrat\w*|muestra|ensena|demuestra)\b/,
        /\b(result\w*|outcome|benefit\w*|beneficio|before and after|antes y despues)\b/,
      ],
      step: 'Presenta el problema, muestra una acción del producto y deja visible su resultado antes de cambiar de tema.',
    },
  ],
};
