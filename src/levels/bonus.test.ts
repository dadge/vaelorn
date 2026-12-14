/**
 * Niveau BONUS « La Quête de Clairval » (mini-Zelda, hors campagne) : données valides pour 1-4 joueurs en fr/en (PNJ compris),
 * jamais dans LEVELS ni dans la sauvegarde, structure coop/boss, progression des PNJ hors campagne, et validation des PNJ
 * (tuile solide, pas de chevauchement, clés i18n).
 */
import { describe, expect, it } from 'vitest';
import { collectRequiredI18nKeys, makeTestRoom, validateBossStructure, validateLevel } from '../core/levelValidation';
import { isAnyBossKind } from '../core/enemies';
import { saveContextFromLevels } from '../core/save';
import { getDictionary, t } from '../i18n/i18n';
import { isSavingAllowed } from '../render/saveMenuLogic';
import { nearestNpc, npcCurrentLine } from '../render/hud';
import { nextAfterDialogue, sessionForBonus } from '../render/menuLogic';
import type { GameSession } from '../render/session';
import type { NpcDef } from '../core/types';
import { BONUS_LEVEL_ID, LEVELS, bonusLevel, getLevel, getLevelByIndex } from './index';
import { makeTestLevel } from '../core/levelValidation';

const fr = getDictionary('fr');
const en = getDictionary('en');

describe('niveau bonus : données', () => {
  it('est valide pour 1, 2, 3 et 4 joueurs, fr et en, orateurs compris', () => {
    const errors = validateLevel(bonusLevel, {
      dictionaries: { fr: fr as Record<string, string>, en: en as Record<string, string> },
      checkSpeakers: true,
    });
    expect(errors).toEqual([]);
  });

  it('a toutes ses clés i18n (PNJ compris) en fr et en', () => {
    for (const ref of collectRequiredI18nKeys(bonusLevel, { checkSpeakers: true })) {
      expect(getDictionary('fr')[ref.key], `${ref.context} (fr)`).toBeTruthy();
      expect(getDictionary('en')[ref.key], `${ref.context} (en)`).toBeTruthy();
    }
  });

  it("n'est PAS dans la campagne : LEVELS inchangé (9 niveaux), introuvable par id et par indice", () => {
    expect(LEVELS.length).toBe(9);
    expect(getLevel(BONUS_LEVEL_ID)).toBeUndefined();
    expect(LEVELS.some((l) => l.id === BONUS_LEVEL_ID)).toBe(false);
    expect(getLevelByIndex(9)).toBeUndefined();
  });

  it("n'apparaît pas dans le contexte de sauvegarde et ne sauvegarde jamais", () => {
    const ctx = saveContextFromLevels(LEVELS);
    expect(ctx.levels.map((l) => l.id)).not.toContain(BONUS_LEVEL_ID);
    expect(isSavingAllowed({ quick: false, search: '', bonus: true })).toBe(false);
    expect(isSavingAllowed({ quick: false, search: '?bonus=1' })).toBe(false);
    expect(isSavingAllowed({ quick: false, search: '' })).toBe(true);
  });

  it('a 12 salles, la dernière est finale et scellée', () => {
    expect(bonusLevel.rooms.map((r) => r.id)).toEqual([
      'village',
      'fields',
      'forest_edge',
      'forest',
      'deep_grove',
      'river',
      'hamlet',
      'castle_court',
      'castle_hall',
      'cellar',
      'tower',
      'throne',
    ]);
    const last = bonusLevel.rooms[bonusLevel.rooms.length - 1];
    expect(last.exit.final).toBe(true);
    expect(last.exit.sealed).toBe(true);
    expect(bonusLevel.rooms.filter((r) => r.exit.final === true)).toHaveLength(1);
  });

  it('est plus grand que les niveaux de campagne (12 salles contre 8-9) et couvre les 4 slots d objectifs', () => {
    expect(bonusLevel.rooms.length).toBeGreaterThan(Math.max(...LEVELS.map((l) => l.rooms.length)));
    expect(new Set(bonusLevel.objectives.map((o) => o.slot))).toEqual(new Set([0, 1, 2, 3]));
  });

  it('chaque salle a un mécanisme coopératif dès 1 joueur, ou est une salle de boss pure', () => {
    for (const r of bonusLevel.rooms) {
      const coop = r.mechanisms.some((m) => (m.minPlayers ?? 1) <= 1);
      const pureBoss = r.mechanisms.length === 0 && r.enemies.some((e) => isAnyBossKind(e.kind));
      expect(coop || pureBoss, r.id).toBe(true);
    }
  });

  it('a un demi-boss et un boss final présents à chaque nombre de joueurs (structure boss)', () => {
    expect(validateBossStructure(bonusLevel, { minMiniBosses: 1 })).toEqual([]);
  });

  it("le nombre d'ennemis croît strictement de 1 à 4 joueurs", () => {
    const total = (n: number): number => bonusLevel.rooms.reduce((s, r) => s + r.enemies.filter((e) => (e.minPlayers ?? 1) <= n).length, 0);
    for (let n = 1; n < 4; n++) expect(total(n + 1), `${n + 1} joueurs`).toBeGreaterThan(total(n));
  });

  it('a des PNJ dans les deux villages, avec nom et répliques i18n', () => {
    const npcs = bonusLevel.rooms.flatMap((r) => r.npcs ?? []);
    expect(npcs.map((n) => n.id).sort()).toEqual(['bram', 'lea', 'mara', 'ose', 'tok']);
    for (const npc of npcs) {
      expect(npc.lines.length).toBeGreaterThanOrEqual(2);
      expect(fr[npc.nameKey], npc.id).toBeTruthy();
    }
    expect(bonusLevel.rooms.find((r) => r.id === 'village')?.npcs?.some((n) => n.kind === 'elder')).toBe(true);
    expect(bonusLevel.rooms.find((r) => r.id === 'hamlet')?.npcs?.some((n) => n.kind === 'guard')).toBe(true);
  });

  it('la forêt est une salle sombre avec brasero allumé près de l arrivée', () => {
    const forest = bonusLevel.rooms.find((r) => r.id === 'forest');
    expect(forest?.dark).toBe(true);
    expect(forest?.mechanisms.some((m) => m.type === 'brazier' && m.lit === true)).toBe(true);
  });
});

describe('niveau bonus : navigation hors campagne', () => {
  const session = sessionForBonus({ playerCount: 2, difficulties: [2, 2, 2, 2], startLevel: 5, player1Gamepad: false } as never, [], 9);

  it('sessionForBonus pose bonus: true et ramène levelIndex à 0', () => {
    expect(session.bonus).toBe(true);
    expect(session.levelIndex).toBe(0);
    expect(session.playerCount).toBe(2);
  });

  it("intro du bonus → Game ; outro du bonus → retour au menu (jamais niveau suivant ni victoire finale)", () => {
    const s = { ...session } as GameSession;
    expect(nextAfterDialogue(s, 'intro', 9)).toEqual({ to: 'game', session: s });
    expect(nextAfterDialogue(s, 'outro', 9)).toEqual({ to: 'menu', session: s });
    // la campagne normale est inchangée
    const camp = { ...session, bonus: undefined } as GameSession;
    expect(nextAfterDialogue(camp, 'outro', 9).to).toBe('dialogue');
  });
});

describe('PNJ : validation et aides de rendu', () => {
  it('un PNJ valide passe la validation', () => {
    const room = makeTestRoom({
      id: 'r1',
      npcs: [{ id: 'n1', tile: [7, 4], kind: 'villager', nameKey: 'speaker.tok', lines: ['npc.bonus.tok.1'] }],
      exit: { rect: { x: 9, y: 5, w: 2, h: 2 }, requires: ['p1'], final: true },
    });
    const level = makeTestLevel({ rooms: [room] });
    expect(validateLevel(level)).toEqual([]);
  });

  it('rejette : kind inconnu, lines vide, tuile sur un mur, chevauchement avec un spawn / un ennemi / un autre PNJ', () => {
    const base = makeTestRoom({ id: 'r1' });
    const withNpc = (npc: unknown): string[] => validateLevel(makeTestLevel({ rooms: [makeTestRoom({ id: 'r1', npcs: [npc as never] })] }));
    expect(withNpc({ id: 'n1', tile: [7, 4], kind: 'dragon', nameKey: 'speaker.tok', lines: ['a'] }).join('\n')).toMatch(/kind inconnu/);
    expect(withNpc({ id: 'n1', tile: [7, 4], kind: 'villager', nameKey: 'speaker.tok', lines: [] }).join('\n')).toMatch(/lines/);
    expect(withNpc({ id: 'n1', tile: [0, 0], kind: 'villager', nameKey: 'speaker.tok', lines: ['a'] }).join('\n')).toMatch(/mur/);
    // [2,2] est un playerSpawn du test room
    expect(withNpc({ id: 'n1', tile: [2, 2], kind: 'villager', nameKey: 'speaker.tok', lines: ['a'] }).join('\n')).toMatch(/playerSpawns/);
    const two = validateLevel(
      makeTestLevel({
        rooms: [
          makeTestRoom({
            id: 'r1',
            npcs: [
              { id: 'n1', tile: [7, 4], kind: 'villager', nameKey: 'speaker.tok', lines: ['a'] },
              { id: 'n2', tile: [7, 4], kind: 'guard', nameKey: 'speaker.bram', lines: ['b'] },
            ],
          }),
        ],
      }),
    );
    expect(two.join('\n')).toMatch(/recouvre le PNJ/);
    expect(base.id).toBe('r1');
  });

  it('nearestNpc : le plus proche à portée, vivant seulement', () => {
    const room = makeTestRoom({
      id: 'r1',
      npcs: [
        { id: 'far', tile: [10, 6], kind: 'villager', nameKey: 'speaker.tok', lines: ['a'] },
        { id: 'near', tile: [3, 3], kind: 'elder', nameKey: 'speaker.mara', lines: ['b'] },
      ],
    });
    // joueur en [2,2]*16 px = centre [40,40] ; near en [3.5,3.5]*16 = [56,56] → ~22 px ; far bien plus loin
    expect(nearestNpc(room, { pos: { x: 40, y: 40 }, status: 'alive' })?.id).toBe('near');
    expect(nearestNpc(room, { pos: { x: 40, y: 40 }, status: 'down' })).toBeNull();
    expect(nearestNpc(room, { pos: { x: 400, y: 400 }, status: 'alive' })).toBeNull();
  });

  it('npcCurrentLine boucle sur les répliques selon npcTalk', () => {
    const npc: NpcDef = { id: 'mara', tile: [8, 5], kind: 'elder', nameKey: 'speaker.mara', lines: ['npc.bonus.mara.1', 'npc.bonus.mara.2', 'npc.bonus.mara.3', 'npc.bonus.mara.4'] };
    expect(npcCurrentLine(npc, undefined)).toBe(t('npc.bonus.mara.1'));
    expect(npcCurrentLine(npc, new Map([['mara', 2]]))).toBe(t('npc.bonus.mara.3'));
    expect(npcCurrentLine(npc, new Map([['mara', 4]]))).toBe(t('npc.bonus.mara.1')); // boucle
    expect(npcCurrentLine(npc, new Map([['mara', -1]]))).toBe(t('npc.bonus.mara.4')); // indice négatif normalisé
  });
});
