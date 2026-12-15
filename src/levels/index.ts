import type { LevelDef } from '../core/types';
import { level1 } from './level1';
import { level2 } from './level2';
import { level3 } from './level3';
import { level4 } from './level4';
import { level5 } from './level5';
import { level6 } from './level6';
import { level7 } from './level7';
import { level8 } from './level8';
import { level9 } from './level9';

/** Niveaux du jeu, dans l'ordre de progression linéaire. Pour ajouter un niveau : créer levelN.ts et l'ajouter ici. */
export const LEVELS: readonly LevelDef[] = [level1, level2, level3, level4, level5, level6, level7, level8, level9];

/**
 * Niveau BONUS « mini-Zelda » (quête en extérieur, PNJ, château) : HORS campagne — jamais dans `LEVELS`, ni sauvegardé.
 * Lancé par le menu « Aventure bonus » / `?bonus=1` via `session.bonus` (voir `src/render/session.ts`).
 */
export { bonusLevel, BONUS_LEVEL_ID, BONUS_SEED } from './bonus';

/** Retourne le niveau d'identifiant `id` (ex. 'level1'), ou undefined. */
export function getLevel(id: string): LevelDef | undefined {
  return LEVELS.find((l) => l.id === id);
}

/** Retourne le niveau à l'indice donné (0-based), ou undefined s'il n'y en a plus. */
export function getLevelByIndex(index: number): LevelDef | undefined {
  return LEVELS[index];
}
