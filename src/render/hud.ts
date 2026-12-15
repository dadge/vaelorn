/**
 * HUD par joueur, dessiné DANS SA VUE (caméra d'interface plein écran, éléments positionnés dans le rectangle du joueur) :
 * cœurs, nom en couleur, objectifs personnels, clés, indicateur « à terre », invites contextuelles, bulles de panneaux,
 * flèches vers les alliés à terre hors de vue, demi-cercles d'appel au bord de la vue (voir `callHud.ts`), notifications — et
 * panneau d'équipe (3 joueurs).
 *
 * La partie PURE (formatage des cœurs et pourcentages, description des objectifs, invite contextuelle, sortie ouverte,
 * fondu, rapport de relevage…) est testée sans Phaser ; Phaser n'est utilisé que par TYPE.
 * Aucune chaîne en dur : tout texte passe par `t(clé)`.
 */
import type Phaser from 'phaser';
import { INTERACT_RANGE, PLAYER_COLORS, PLAYER_COLOR_NAMES, REVIVE_RANGE, ROOM_CLEAR_DELAY_MS, TILE, TORCH_MAX_MS, WIPE_RESTART_DELAY_MS } from '../core/constants';
import { HP_PER_HEART } from '../core/balance';
import { CHARACTERS, specialFraction } from '../core/characters';
import { hourglassLeverIndex, requiredPushers, statueRotationTarget } from '../core/mechanisms';
import { reviveDurationFor } from '../core/players';
import { resolveSlot } from '../core/slots';
import type {
  BrazierDef,
  EnemyState,
  GamePhase,
  GameState,
  KeyDef,
  LevelDef,
  NpcDef,
  PlayerId,
  PlayerState,
  RoomDef,
  SignDef,
  Vec2,
} from '../core/types';
import { t } from '../i18n/i18n';
import { ATLAS_KEY } from './art';
import { heartFrame, hourglassFrame, lanternFrame, torchIconFrame, uiKeyFrame } from './art/animations';
import {
  activeHourglass,
  hourglassBarColor,
  hourglassBarWidth,
  hourglassBlinkAlpha,
  lanternBearers,
  lanternHudInfo,
  type HourglassLevel,
} from './mechHud';
import { edgeIndicator } from './camera';
import { heartSlotBorderColor, heartSlotHintText, heartSlotSignature, heartSlotView } from './heartSlotHud';
import { BUFF_HUD_ORDER, buffHudEntries, buffHudSignature, gearEmptyFrame, gearHudSignature, gearHudSlots } from './gearFx';
import { CallEdgeHud } from './callHud';
import { hex } from './palettes';
import {
  MAX_GOAL_LINES,
  computeExitOpen,
  describePersonalObjectives,
  describeRoomGoals,
  enemiesRemaining,
  goalLineText,
  objectiveLineText,
  roomIndexOf,
  teamObjectiveText,
  type GoalLine,
} from './roomGoals';
import { mixColor as mixHex } from './specialFx';
import { HUD_MARGIN, SPECIAL_HINT_MAX_CHARS, bannerMaxWidth, hudAnchor, mainBlockMetrics, sideBlockMaxWidth, type HudAnchor } from './hudAnchor';
import { mapZone } from './mapZone';
import { SEPARATOR_COLOR, rectsOverlap, type ScreenRect, type SplitLayout } from './splitscreen';
import { showTorchHud, torchBarColor, torchBarWidth, torchBlinkAlpha, torchFraction, torchLevel, type TorchLevel } from './torchHud';
import type { ViewContext } from '../entities/common';
import type { HudRegionId } from '../tutorial/types';

// ───────────────────────────── Partie pure ─────────────────────────────

/** PV représentés par un cœur (source de vérité : `core/balance.ts` [B10]). */
export { HP_PER_HEART };
/** Nombre max de cœurs affichés (150 PV de résistance 10 ⇒ 15 ; marge de sécurité). */
export const MAX_HEARTS = 20;
/** Distance (px) à laquelle un panneau affiche son texte. */
export const SIGN_RANGE = 30;
/** Portée d'affichage du dialogue d'un PNJ (niveau bonus). */
export const NPC_RANGE = 36;
/** Distance (px) à laquelle l'invite « relever » apparaît près d'un allié à terre. */
export const REVIVE_PROMPT_RANGE = REVIVE_RANGE * 1.8;

/** Nombre de cœurs pour des PV max donnés (au moins 1, au plus MAX_HEARTS). */
export function heartCount(maxHp: number): number {
  if (!Number.isFinite(maxHp) || maxHp <= 0) return 1;
  return Math.max(1, Math.min(MAX_HEARTS, Math.ceil(maxHp / HP_PER_HEART)));
}

/** Noms de frames des cœurs (pleins / demi / vides) pour `hp` sur `maxHp`. */
export function heartFrames(hp: number, maxHp: number): string[] {
  const n = heartCount(maxHp);
  const safeHp = Number.isFinite(hp) ? Math.max(0, Math.min(maxHp, hp)) : 0;
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(heartFrame(i, safeHp, HP_PER_HEART));
  return out;
}

/** Progression 0..1 du relevage SUR `target` (0 si personne ne le relève). */
export function reviveRatioFor(target: PlayerState, players: readonly PlayerState[]): number {
  if (target.status !== 'down' || target.reviverId === null || !(target.reviveProgressMs > 0)) return 0;
  const reviver = players.find((p) => p.id === target.reviverId);
  if (!reviver) return 0;
  const dur = reviveDurationFor(reviver);
  return dur > 0 ? Math.max(0, Math.min(1, target.reviveProgressMs / dur)) : 0;
}

/** Proportion de PV du boss (0..1). */
export function bossBarRatio(e: Pick<EnemyState, 'hp' | 'maxHp'>): number {
  if (!(e.maxHp > 0)) return 0;
  return Math.max(0, Math.min(1, e.hp / e.maxHp));
}

// Aides d'objectifs (sortie ouverte, ennemis restants, objectifs visibles…) : voir `roomGoals.ts` (ré-exportées ici).
export {
  ENEMY_COUNTER_MAX,
  computeExitOpen,
  describeObjective,
  enemiesRemaining,
  formatPercent,
  objectiveTotals,
  pendingSpawnCount,
  visibleObjectives,
  type ObjectiveLine,
} from './roomGoals';

/** Les flèches de bord vers les derniers ennemis apparaissent à partir de ce nombre. */
export const ENEMY_ARROW_MAX = 3;

/** Positions des ennemis vivants, du plus proche de `from` au plus éloigné (au plus `max`). */
export function nearestEnemyPositions(state: GameState, from: Vec2, max: number): Vec2[] {
  const list: { pos: Vec2; d: number }[] = [];
  for (const e of state.room.enemies) {
    if (e.dead) continue;
    list.push({ pos: e.pos, d: Math.hypot(e.pos.x - from.x, e.pos.y - from.y) });
  }
  list.sort((a, b) => a.d - b.d);
  return list.slice(0, Math.max(0, max)).map((l) => l.pos);
}

/** Opacité (0..1) du fondu au noir : fermeture en fin de salle/défaite, ouverture à l'arrivée dans une salle. */
export function fadeAlpha(phase: GamePhase, phaseTimerMs: number, sinceEnterMs: number): number {
  const FADE_OUT_MS = 600;
  const FADE_IN_MS = 550;
  let out = 0;
  if (phase === 'roomCleared') out = Math.max(0, Math.min(1, (phaseTimerMs - (ROOM_CLEAR_DELAY_MS - FADE_OUT_MS)) / FADE_OUT_MS));
  else if (phase === 'wipe') out = Math.max(0, Math.min(1, (phaseTimerMs - (WIPE_RESTART_DELAY_MS - FADE_OUT_MS)) / FADE_OUT_MS));
  const inn = sinceEnterMs >= FADE_IN_MS ? 0 : Math.max(0, 1 - Math.max(0, sinceEnterMs) / FADE_IN_MS);
  return Math.max(out, inn);
}

/** Clé i18n du nom de couleur d'un joueur (`hint.slotcolor.blue` …). */
export function colorNameKey(playerId: number): string {
  return `hint.slotcolor.${PLAYER_COLOR_NAMES[((playerId % 4) + 4) % 4]}`;
}

/** Panneau à portée du joueur (le plus proche à ≤ SIGN_RANGE), ou null. */
export function nearestSign(room: RoomDef, p: Pick<PlayerState, 'pos' | 'status'>): SignDef | null {
  if (p.status !== 'alive' || !room.signs) return null;
  let best: SignDef | null = null;
  let bestD = SIGN_RANGE;
  for (const s of room.signs) {
    const d = Math.hypot(p.pos.x - (s.tile[0] + 0.5) * TILE, p.pos.y - (s.tile[1] + 0.5) * TILE);
    if (d <= bestD) {
      bestD = d;
      best = s;
    }
  }
  return best;
}

/** PNJ à portée du joueur (le plus proche à ≤ NPC_RANGE), ou null. */
export function nearestNpc(room: RoomDef, p: Pick<PlayerState, 'pos' | 'status'>): NpcDef | null {
  if (p.status !== 'alive' || !room.npcs) return null;
  let best: NpcDef | null = null;
  let bestD = NPC_RANGE;
  for (const npc of room.npcs) {
    const d = Math.hypot(p.pos.x - (npc.tile[0] + 0.5) * TILE, p.pos.y - (npc.tile[1] + 0.5) * TILE);
    if (d <= bestD) {
      bestD = d;
      best = npc;
    }
  }
  return best;
}

/** Réplique courante d'un PNJ (état de rendu `npcTalk` de la scène : index de ligne, boucle sur `lines`). */
export function npcCurrentLine(npc: NpcDef, talk: ReadonlyMap<string, number> | undefined): string {
  const lines = npc.lines ?? [];
  if (lines.length === 0) return '';
  const idx = ((talk?.get(npc.id) ?? 0) % lines.length + lines.length) % lines.length;
  return t(lines[idx]);
}

/** Slot propriétaire d'une clé, cherchée dans toutes les salles du niveau (icône de clé détenue). */
export function keyOwnerSlot(level: LevelDef, keyId: string): number | undefined {
  for (const r of level.rooms) {
    for (const m of r.mechanisms) if (m.type === 'key' && m.id === keyId) return m.ownerSlot;
  }
  return undefined;
}

/** Invite contextuelle : clé i18n + paramètres + couleur d'accent (slot concerné) éventuelle. */
export interface ContextPrompt {
  key: string;
  params?: Record<string, string | number>;
  /** Couleur d'accent (joueur concerné), ou null. */
  color: number | null;
  /** Catégorie (tests, icône) : 'revive' | 'lever' | 'door' | 'key' | 'rune' | 'block' | 'exit' | 'brazier' | 'npc'. */
  kind: 'revive' | 'lever' | 'door' | 'key' | 'rune' | 'block' | 'exit' | 'brazier' | 'statue' | 'hourglass' | 'npc';
}

function slotParams(slot: number, n: number): { params: Record<string, string>; color: number } {
  const pid = resolveSlot(slot, n);
  return { params: { color: t(colorNameKey(pid)) }, color: PLAYER_COLORS[pid] };
}

/**
 * Invite d'un brasero à portée : « recharger ta torche » (allumé, torche pas pleine), « allumer le brasero » (éteint,
 * torche non vide), « torche éteinte » (éteint et torche vide) ou « réservé au joueur X » (ownerSlot d'un autre).
 * Retourne null s'il n'y a rien à proposer (brasero allumé et torche pleine). `lit` : brasero allumé.
 */
export function brazierPrompt(def: Pick<BrazierDef, 'ownerSlot'>, lit: boolean, p: Pick<PlayerState, 'id' | 'torchMs'>, playerCount: number): ContextPrompt | null {
  if (lit) {
    if (p.torchMs >= TORCH_MAX_MS - 1) return null;
    return { key: 'hint.brazierRefuel', color: null, kind: 'brazier' };
  }
  if (def.ownerSlot !== undefined && resolveSlot(def.ownerSlot, playerCount) !== p.id) {
    const sp = slotParams(def.ownerSlot, playerCount);
    return { key: 'hint.slotRequired', params: sp.params, color: sp.color, kind: 'brazier' };
  }
  return { key: p.torchMs > 0 ? 'hint.brazierLight' : 'hint.brazierNoTorch', color: null, kind: 'brazier' };
}

/**
 * Invite contextuelle du joueur `playerId` (« Action : relever », levier, porte à clé, piédestal, bloc, sortie…),
 * ou null s'il n'y a rien à proposer. Priorité : relever un allié > mécanisme le plus proche > sortie.
 */
export function computeContextPrompt(state: GameState, level: LevelDef, room: RoomDef, playerId: PlayerId): ContextPrompt | null {
  const p = state.players[playerId];
  if (!p || p.status !== 'alive') return null;
  const n = state.playerCount;

  // 1. allié à terre à proximité
  let bestDown: PlayerState | null = null;
  let bestDownD = REVIVE_PROMPT_RANGE;
  for (const q of state.players) {
    if (q.id === p.id || q.status !== 'down') continue;
    const d = Math.hypot(p.pos.x - q.pos.x, p.pos.y - q.pos.y);
    if (d <= bestDownD) {
      bestDownD = d;
      bestDown = q;
    }
  }
  if (bestDown) {
    const name = t(CHARACTERS[bestDown.characterId].nameKey);
    return {
      key: p.revivingId === bestDown.id ? 'hud.reviving' : 'hud.reviveHold',
      params: { name },
      color: PLAYER_COLORS[bestDown.id],
      kind: 'revive',
    };
  }

  // 2. mécanismes
  let best: ContextPrompt | null = null;
  let bestD = Infinity;
  let brazierBest: ContextPrompt | null = null;
  let brazierBestD = Infinity;
  const consider = (d: number, prompt: ContextPrompt): void => {
    if (d < bestD) {
      bestD = d;
      best = prompt;
    }
  };
  for (let i = 0; i < room.mechanisms.length; i++) {
    const def = room.mechanisms[i];
    let st = state.room.mechanisms[i];
    if (!st || st.id !== def.id) st = state.room.mechanisms.find((m) => m.id === def.id) as typeof st;
    if (!st || st.waived) continue;
    switch (def.type) {
      case 'lever': {
        const d = Math.hypot(p.pos.x - (def.tile[0] + 0.5) * TILE, p.pos.y - (def.tile[1] + 0.5) * TILE);
        if (d > INTERACT_RANGE) break;
        if (def.ownerSlot !== undefined && resolveSlot(def.ownerSlot, n) !== p.id) {
          const sp = slotParams(def.ownerSlot, n);
          consider(d, { key: 'hint.slotRequired', params: sp.params, color: sp.color, kind: 'lever' });
        } else if (!st.active || (def.windowMs ?? 0) > 0) {
          consider(d, { key: 'hint.useLever', color: null, kind: 'lever' });
        }
        break;
      }
      case 'door': {
        if (st.type !== 'door' || st.open) break;
        let d = Infinity;
        for (const tile of def.tiles) {
          d = Math.min(d, Math.hypot(p.pos.x - (tile[0] + 0.5) * TILE, p.pos.y - (tile[1] + 0.5) * TILE));
        }
        if (d > INTERACT_RANGE + 4) break;
        if (def.keyId !== undefined) {
          if (p.keys.includes(def.keyId)) {
            consider(d, { key: 'hint.useKey', color: null, kind: 'door' });
          } else {
            const owner = room.mechanisms.find((m): m is KeyDef => m.type === 'key' && m.id === def.keyId);
            if (owner && resolveSlot(owner.ownerSlot, n) === p.id) consider(d, { key: 'hint.needKey', color: null, kind: 'door' });
            else if (owner) {
              const sp = slotParams(owner.ownerSlot, n);
              consider(d, { key: 'hint.slotRequired', params: sp.params, color: sp.color, kind: 'door' });
            }
          }
        } else {
          consider(d, { key: 'hint.locked', color: null, kind: 'door' });
        }
        break;
      }
      case 'key': {
        if (st.type !== 'key' || st.collected || st.active) break;
        const d = Math.hypot(p.pos.x - (def.tile[0] + 0.5) * TILE, p.pos.y - (def.tile[1] + 0.5) * TILE);
        if (d > INTERACT_RANGE + 8) break;
        if (resolveSlot(def.ownerSlot, n) === p.id) consider(d, { key: 'game.prompt.walkOverKey', color: PLAYER_COLORS[p.id], kind: 'key' });
        else {
          const sp = slotParams(def.ownerSlot, n);
          consider(d, { key: 'hint.slotRequired', params: sp.params, color: sp.color, kind: 'key' });
        }
        break;
      }
      case 'runePuzzle': {
        if (st.active) break;
        for (const ped of def.pedestals) {
          const d = Math.hypot(p.pos.x - (ped.tile[0] + 0.5) * TILE, p.pos.y - (ped.tile[1] + 0.5) * TILE);
          if (d <= INTERACT_RANGE) {
            consider(d, { key: 'game.prompt.pedestal', params: { symbol: t(`mech.symbol.${ped.symbol}`) }, color: null, kind: 'rune' });
          }
        }
        break;
      }
      case 'block': {
        if (st.type !== 'block') break;
        const need = requiredPushers(def, n);
        const bx = st.pos.x;
        const by = st.pos.y;
        const size = 2 * TILE;
        const dx = Math.max(bx - p.pos.x, 0, p.pos.x - (bx + size));
        const dy = Math.max(by - p.pos.y, 0, p.pos.y - (by + size));
        const d = Math.hypot(dx, dy);
        if (d <= 12 && need > 1) consider(d, { key: 'hint.pushBlock', color: null, kind: 'block' });
        break;
      }
      case 'brazier': {
        if (st.type !== 'brazier') break;
        const d = Math.hypot(p.pos.x - (def.tile[0] + 0.5) * TILE, p.pos.y - (def.tile[1] + 0.5) * TILE);
        if (d > INTERACT_RANGE || d >= brazierBestD) break;
        const bp = brazierPrompt(def, st.active, p, n);
        if (bp) {
          brazierBest = bp;
          brazierBestD = d;
        }
        break;
      }
      case 'statuePair': {
        // debout sur un socle : l'appui Action fait pivoter l'AUTRE statue (la simulation arbitre, on ne fait qu'annoncer)
        if (st.type !== 'statuePair' || statueRotationTarget(def, st, p) === null) break;
        consider(0, { key: 'hint.rotateStatue', color: null, kind: 'statue' });
        break;
      }
      case 'hourglass': {
        if (st.type !== 'hourglass') break;
        const li = hourglassLeverIndex(def, p);
        if (li < 0) break;
        const lt = def.levers[li];
        consider(Math.hypot(p.pos.x - (lt[0] + 0.5) * TILE, p.pos.y - (lt[1] + 0.5) * TILE), { key: 'hint.flipHourglass', color: null, kind: 'hourglass' });
        break;
      }
      default:
        break;
    }
  }
  // PNJ (niveau bonus) : l'invite « parler » n'entre en lice que si aucun mécanisme prioritaire n'est à portée
  const npc = nearestNpc(room, p);
  if (npc) {
    const dn = Math.hypot(p.pos.x - (npc.tile[0] + 0.5) * TILE, p.pos.y - (npc.tile[1] + 0.5) * TILE);
    if (dn <= INTERACT_RANGE) consider(dn, { key: 'hud.talk', color: null, kind: 'npc' });
  }

  // priorité d'un appui Action : porte à clé > levier > rune > brasero (l'invite affichée annonce ce que fera l'appui)
  const picked = best as ContextPrompt | null;
  if (picked && (picked.kind === 'door' || picked.kind === 'lever' || picked.kind === 'rune')) return picked;
  const brazierPick = brazierBest as ContextPrompt | null;
  if (brazierPick) return brazierPick;
  if (picked) return picked;

  // 3. sortie
  const er = room.exit.rect;
  const dxe = Math.max(er.x * TILE - p.pos.x, 0, p.pos.x - (er.x + er.w) * TILE);
  const dye = Math.max(er.y * TILE - p.pos.y, 0, p.pos.y - (er.y + er.h) * TILE);
  const de = Math.hypot(dxe, dye);
  if (de <= TILE * 3) {
    if (computeExitOpen(state, level, room)) return { key: 'hint.gatherAtExit', color: null, kind: 'exit' };
    if (room.exit.sealed && de <= TILE * 1.5) return { key: 'hint.sealedExit', color: null, kind: 'exit' };
  }
  return null;
}

// ───────────────────────────── Attaque spéciale : partie pure ─────────────────────────────

/** Couleur de la jauge de spécial quand elle est prête (or). */
export const SPECIAL_READY_COLOR = 0xf5c53d;
/** Couleur de l'icône de spécial pendant la recharge. */
export const SPECIAL_CHARGING_TINT = 0x6e6a82;

/** État d'affichage du spécial d'un joueur. */
export interface SpecialStatus {
  /** Le personnage a-t-il un spécial ? */
  has: boolean;
  /** Charge 0..1 (1 = prêt). */
  ratio: number;
  ready: boolean;
  /** Secondes restantes avant d'être prêt (arrondi au supérieur, 0 si prêt). */
  secondsLeft: number;
}

/** Niveau de charge du spécial du joueur `p` (utilise `specialFraction` du moteur). Pur. */
export function specialStatus(p: Pick<PlayerState, 'characterId' | 'specialCooldownMs'> & { loadout?: PlayerState['loadout'] }): SpecialStatus {
  const def = CHARACTERS[p.characterId];
  if (!def || !def.special) return { has: false, ratio: 0, ready: false, secondsLeft: 0 };
  const ratio = specialFraction(p, def);
  const cd = Number.isFinite(p.specialCooldownMs) ? Math.max(0, p.specialCooldownMs) : 0;
  const ready = !(cd > 0);
  return { has: true, ratio: ready ? 1 : ratio, ready, secondsLeft: ready ? 0 : Math.ceil(cd / 1000) };
}

/** Pulsation 0..1 (~1,6 Hz) de l'état « PRÊT ». */
export function specialPulse(timeMs: number): number {
  return 0.5 + 0.5 * Math.sin(timeMs / 160);
}

/** Libellé court d'une touche (`KeyF` -> `F`, `Digit1` -> `1`, `Space` -> `Espace`...). */
export function keyCodeLabel(code: string): string {
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `Pav.${code.slice(6)}`;
  if (code === 'Space') return 'Espace';
  if (code.startsWith('Arrow')) return ({ ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' } as Record<string, string>)[code] ?? code;
  return code;
}

const PAD_LABELS = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT'];

/** Libellé d'un bouton de manette (mapping standard : 0..7 ; au-delà `B<n>`). */
export function padButtonLabel(index: number): string {
  return PAD_LABELS[index] ?? `B${index}`;
}

/** Entrée attribuée à un joueur (sous-ensemble de `PlayerAssignment`). */
export interface HintAssignment {
  label: string;
  anyDevice?: boolean;
}

/** Touches / boutons du spécial (sous-ensemble de `Bindings.special`). */
export interface HintBinding {
  keys: readonly string[];
  pad: readonly number[];
}

/**
 * Rappel du bouton du spécial pour un joueur : touches clavier (« F/X »), bouton de manette (« Y »), ou les deux
 * (« F/X / Y ») en solo « première source utilisée ». Sans information : « F/X » (valeurs par défaut).
 */
export function specialHintLabel(assignment: HintAssignment | undefined, binding: HintBinding | undefined): string {
  const keys = binding && binding.keys.length > 0 ? binding.keys : ['KeyF', 'KeyX'];
  const pad = binding && binding.pad.length > 0 ? binding.pad : [3];
  const kb = keys.slice(0, 2).map(keyCodeLabel).join('/');
  const pd = padButtonLabel(pad[0]);
  if (!assignment) return kb;
  if (assignment.anyDevice) return kb === pd ? kb : `${kb} / ${pd}`; // « B / B » (clavier et manette identiques, ex. cœur) : une seule fois
  return assignment.label === 'gamepad' ? pd : kb;
}

// ───────────────────────────── Fabriques d'éléments (Phaser) ─────────────────────────────

type Text = Phaser.GameObjects.Text;
type Img = Phaser.GameObjects.Image;
type Rect = Phaser.GameObjects.Rectangle;

/**
 * Profondeurs de l'interface. `map` : minicarte (au-dessus des séparateurs, `bg + 5`, et des pions...) ; `transient` : éléments passagers qui peuvent entrer dans la zone de la carte (invite
 * contextuelle, bulle de panneau, flèches et demi-cercles d'appel) : au-dessus de la carte (pions compris : `map + 0.7` au plus), sous les bandeaux et notifications (`banner`).
 */
export const HUD_DEPTH = { overlay: 5, bg: 10, content: 11, map: 16, transient: 17, banner: 20, fade: 100, pause: 200 } as const;

export interface HudTextOptions {
  size?: number;
  color?: number;
  bold?: boolean;
  originX?: number;
  originY?: number;
  wrap?: number;
  depth?: number;
  align?: 'left' | 'center' | 'right';
  strokeThickness?: number;
}

/** Crée un texte d'interface (enregistré dans la caméra d'interface seulement). */
export function hudText(ctx: ViewContext, x: number, y: number, str: string, o: HudTextOptions = {}): Text {
  const size = o.size ?? 14;
  const txt = ctx.scene.add.text(x, y, str, {
    fontFamily: 'monospace',
    fontStyle: o.bold === false ? 'normal' : 'bold',
    fontSize: `${size}px`,
    color: hex(o.color ?? 0xffffff),
    stroke: '#0b0912',
    strokeThickness: o.strokeThickness ?? Math.max(2, Math.round(size / 5)),
    align: o.align ?? 'left',
    wordWrap: o.wrap && o.wrap > 0 ? { width: o.wrap, useAdvancedWrap: true } : undefined,
  });
  txt.setOrigin(o.originX ?? 0, o.originY ?? 0);
  txt.setDepth(o.depth ?? HUD_DEPTH.content);
  ctx.rig.registerHud(txt);
  return txt;
}

/** Crée un rectangle plein d'interface. */
export function hudRect(ctx: ViewContext, x: number, y: number, w: number, h: number, color: number, alpha = 1, depth: number = HUD_DEPTH.bg): Rect {
  const r = ctx.scene.add.rectangle(x, y, w, h, color, alpha);
  r.setDepth(depth);
  ctx.rig.registerHud(r);
  return r;
}

/** Crée une icône d'atlas d'interface (échelle entière `scale`, origine en haut à gauche). */
export function hudIcon(ctx: ViewContext, x: number, y: number, frame: string, scale: number, depth: number = HUD_DEPTH.content): Img {
  const img = ctx.scene.add.image(x, y, ATLAS_KEY, frame);
  img.setOrigin(0, 0).setScale(scale).setDepth(depth);
  ctx.rig.registerHud(img);
  return img;
}

/** Fond translucide qui épouse un texte. */
function fitBg(bg: Rect, text: Text, padX: number, padY: number): void {
  bg.setSize(text.width + padX * 2, text.height + padY * 2);
}

/** Met à jour un texte seulement si la chaîne change (évite de re-rasteriser le canvas). */
export function setTextIfChanged(text: Text, value: string): boolean {
  if (text.text === value) return false;
  text.setText(value);
  return true;
}

// ───────────────────────────── Environnement ─────────────────────────────

export interface HudEnv {
  ctx: ViewContext;
  level: LevelDef;
  layout: SplitLayout;
  /** Rappel du bouton du spécial pour un joueur (« F/X », « Y »...), fourni par la scène (absent = « F/X »). */
  specialHint?: (playerId: PlayerId) => string;
  /** false : l'équipement est désactivé (démo, tutoriel) : ni rangée de 6 cases ni bonus temporaires (absent = true). */
  gear?: boolean;
  /** true : l'EMPLACEMENT CŒUR est actif (jeu, tutoriel) : petit emplacement à droite de la rangée de cœurs (absent / false = aucun, démo). */
  heartSlot?: boolean;
  /** Rappel du bouton « utiliser le cœur » pour un joueur (« B »...), fourni par la scène (absent = « B »). */
  heartHint?: (playerId: PlayerId) => string;
}

/** Rectangle en coordonnées écran. */
export interface ScreenBounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Rectangle écran d'un objet d'interface (via `getBounds`, qui tient compte de l'origine et de l'échelle). */
function screenBoundsOf(o: { getBounds(): { x: number; y: number; width: number; height: number } }): ScreenBounds {
  const b = o.getBounds();
  return { x0: b.x, y0: b.y, x1: b.x + b.width, y1: b.y + b.height };
}

/** Vrai si l'objet occupe une surface (un texte vide n'en a pas : il ne dessine rien). */
function hasArea(o: { width: number; height: number }): boolean {
  return o.width > 0 && o.height > 0;
}

/** Deux rectangles se recouvrent-ils (bords qui se touchent = non) ? Pur. */
export function boundsOverlap(a: ScreenBounds, b: ScreenBounds): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

/** Données passées à chaque mise à jour du HUD d'un joueur. */
export interface PlayerHudUpdate {
  /** Rectangles écran des bandeaux d'arrivée de salle / de sortie affichés (le bloc d'objectif de salle s'efface dessous). */
  banners?: readonly ScreenBounds[];
  state: GameState;
  room: RoomDef;
  dtMs: number;
  timeMs: number;
  exitOpen: boolean;
  /** Centre monde de la caméra de ce joueur et taille de sa vue (flèches vers les alliés hors champ). */
  camCenter: { x: number; y: number };
  /** État de rendu des dialogues de PNJ : index de la réplique courante par id de PNJ (niveau bonus). */
  npcTalk?: ReadonlyMap<string, number>;
}

const REFRESH_MS = 60;

// ───────────────────────────── HUD d'un joueur ─────────────────────────────

/** HUD d'UN joueur, dans SA vue. */
export class PlayerHud {
  private readonly env: HudEnv;
  private readonly vp: ScreenRect;
  private readonly u: number;
  private readonly fs: number;
  private readonly color: number;
  private readonly name: Text;
  private readonly hp: Text;
  private readonly hearts: Img[] = [];
  private readonly heartFramesCache: string[] = [];
  /** Emplacement cœur (option `HudEnv.heartSlot`) : cadre, icône du cœur / demi-cœur rangé (silhouette atténuée si vide) et rappel de la touche. */
  private heartSlotBg: Rect | null = null;
  private heartSlotIcon: Img | null = null;
  private heartSlotHint: Text | null = null;
  private heartSlotSig = '';
  private heartSlotHintAccumMs = 1e9;
  private readonly keyIcons: Img[] = [];
  /** Rangée d'équipement (6 cases sous les cœurs) : fond, icône et 3 pastilles de niveau par case. */
  private readonly gearBgs: Rect[] = [];
  private readonly gearIcons: Img[] = [];
  private readonly gearPips: Rect[][] = [];
  private gearSig = '';
  /** Icônes de bonus temporaires (une case par sorte, à droite de la rangée d'équipement) : icône, secondes restantes et anneau de compte à rebours. */
  private readonly buffIcons: Img[] = [];
  private readonly buffTexts: Text[] = [];
  private readonly buffRing: Phaser.GameObjects.Graphics;
  private readonly buffCell: number;
  private readonly buffX0: number;
  /** Pas (px) entre deux cases de bonus : positif à droite de l'équipement, négatif (colonne de droite) quand les bonus grandissent vers la gauche. */
  private readonly buffStep: number;
  private buffY0: number;
  private buffSig = '';
  private readonly objHeader: Text;
  private readonly objIcons: Img[] = [];
  private readonly objTexts: Text[] = [];
  private readonly objBg: Rect;
  private readonly promptBg: Rect;
  private readonly promptText: Text;
  private readonly signBg: Rect;
  private readonly signText: Text;
  private readonly downOverlay: Rect;
  private readonly downIcon: Img;
  private readonly downTitle: Text;
  private readonly downSub: Text;
  private readonly barBg: Rect;
  private readonly barFill: Rect;
  private readonly toastBg: Rect;
  private readonly toastText: Text;
  private readonly arrows: Img[] = [];
  private readonly enemyArrows: Img[] = [];
  /** Demi-cercles d'appel au bord de la vue (appelants hors champ) ; centres des flèches de bord = points à éviter. */
  private readonly callHud: CallEdgeHud;
  private readonly edgeAnchors: Vec2[] = Array.from({ length: 3 + ENEMY_ARROW_MAX }, () => ({ x: 0, y: 0 }));
  // bloc « Objectif de la salle » (haut à droite) : fond, en-tête, lignes cochables (icône + texte)
  private readonly goalBg: Rect;
  private readonly goalHeader: Text;
  private readonly goalIcons: Img[] = [];
  private readonly goalTexts: Text[] = [];
  /** Ancrage du HUD de cette vue (voir `hudAnchor.ts`) : côté du bloc principal, arête haut / bas, coin du bloc d'objectif de salle. */
  private readonly anchor: HudAnchor;
  /** X (écran) auquel s'accroche le contenu du bloc d'objectif de salle : son bord droit (coin droit) ou son bord gauche (coin gauche). */
  private readonly goalAnchorX: number;
  /** Y (écran) de l'arête extérieure du bloc d'objectif de salle : son bord haut (rangée du haut) ou son bord bas (rangée du bas). */
  private readonly goalEdgeY: number;
  private readonly goalIconCol: number;
  private goalSig = '';
  private goalShown = false;
  /** Rectangle écran du bloc d'objectif de salle ; réduit à son ancre quand il est masqué : notifications et bandeaux se placent à côté / contre lui. */
  private goalX0: number;
  private goalX1: number;
  private goalY0: number;
  private goalY1: number;
  /** Bloc masqué parce qu'un bandeau d'arrivée de salle passerait dessus (il réapparaît quand le bandeau s'efface). */
  private goalBlocked = false;
  private readonly goalRect: ScreenBounds = { x0: 0, y0: 0, x1: 0, y1: 0 };
  private enemyLeft: number | null = null;
  private readonly frameGfx: Phaser.GameObjects.Graphics;
  private readonly torchIcon: Img;
  private readonly torchBarBg: Rect;
  private readonly torchBarFill: Rect;
  private readonly torchBarW: number;
  private torchShown = false;
  private torchLvl: TorchLevel = 'full';
  private torchFrameCache = '';
  private torchWCache = -1;
  private torchFlashUntilMs = 0;
  private readonly spIcon: Img;
  private readonly spBarBg: Rect;
  private readonly spBarFill: Rect;
  private readonly spText: Text;
  private readonly spBarW: number;
  // sablier partagé (niveau 5) et lanterne du pont de lumière (niveau 6) : bandeaux en haut à droite de la vue
  private readonly puzBg: Rect;
  private readonly hgIcon: Img;
  private readonly hgBarBg: Rect;
  private readonly hgBarFill: Rect;
  private readonly hgText: Text;
  private readonly lanBg: Rect;
  private readonly lanIcon: Img;
  private readonly lanText: Text;
  private readonly hgBarW: number;
  private readonly puzRight: number;
  /** Largeur maximale (px) du fond d'un bandeau (sablier, lanterne) pour ne pas recouvrir le bloc principal (voir `bannerMaxWidth`). */
  private readonly bannerMaxW: number;
  private puzTop: number;
  /** Hauteur (px) du fond du bandeau de la lanterne (32, plus si le texte passe sur plusieurs lignes) et ordonnée de sa première ligne (pour ne recalculer que si elle change). */
  private lanH = 32;
  private lanY0 = -1e9;
  /** X (écran) de chaque élément des bandeaux sablier / lanterne dans leur mise en page « collée à droite » (décalés d'un même `shift` quand ils sont collés à gauche). */
  private readonly puzBase: { bg: number; hgIcon: number; hgBar: number; hgText: number; lanIcon: number; lanText: number };
  private hgShown = false;
  private hgLevel: HourglassLevel = 'ok';
  private hgRatio = 0;
  private hgFrame = '';
  private hgSig = '';
  private hgW = -1;
  private lanShown = false;
  private lanSig = '';
  private lanFrame = '';
  private spName = '';
  private spSig = '';
  private spHint = '';
  private spHintAccumMs = 1e9;
  private spFlashMs = 0;
  private spReadyPrev = true;
  private toastLeftMs = 0;
  private refreshAccum = REFRESH_MS;
  private objSig = '';
  private keySig = '';
  private promptSig = '';
  private signSig = '';
  private heartsN: number;
  /** Mode démo (attract) : ni notifications, ni invite contextuelle, ni bulle de panneau (elles s'adressent à un joueur humain). */
  private demoQuiet = false;
  /** Coin haut-gauche (écran) du bloc principal et hauteur de sa partie statique ; `blockObjs` = ses objets (recalés ensemble en bas de la vue, voir `reanchorBlock`). */
  private blockX = 0;
  private blockY = 0;
  private readonly blockStaticH: number;
  private readonly blockBottomEdge: number;
  /** Bord droit (écran) du bloc principal quand il est collé à droite : les objectifs perso, de largeur variable, s'y alignent. */
  private readonly blockRight: number;
  private readonly blockObjs: (Text | Img | Rect)[] = [];

  /** Active / désactive le mode silencieux de la démo (notifications et invites masquées). */
  setDemoQuiet(on: boolean): void {
    this.demoQuiet = on;
    if (on) {
      this.toastLeftMs = 0;
      this.toastText.setVisible(false);
      this.toastBg.setVisible(false);
    }
  }

  /**
   * @param viewIndex indice de la VUE (rectangle de `layout.viewports`) où ce HUD s'affiche ; par défaut l'identifiant du joueur (écran partagé : joueur i = vue i). En partie réseau, l'appareil local
   *   est le joueur 1..3 dans l'UNIQUE vue 0 (docs/NET.md § 7.2) : `new PlayerHud(env, id, p, 0)`.
   */
  constructor(env: HudEnv, readonly playerId: PlayerId, p: PlayerState, viewIndex: number = playerId) {
    this.env = env;
    const { ctx, layout } = env;
    this.vp = layout.viewports[viewIndex];
    this.u = layout.zoom;
    this.fs = this.u >= 3 ? 17 : 13;
    this.color = PLAYER_COLORS[playerId];
    const { x: vx, y: vy, w: vw, h: vh } = this.vp;
    const m = HUD_MARGIN;
    const u = this.u;
    this.anchor = hudAnchor(layout, viewIndex);

    // cadre coloré (liseré) autour de la vue, seulement en écran partagé
    this.frameGfx = ctx.scene.add.graphics();
    this.frameGfx.setDepth(HUD_DEPTH.bg);
    ctx.rig.registerHud(this.frameGfx);
    if (layout.playerCount > 1) {
      this.frameGfx.lineStyle(3, this.color, 0.95);
      this.frameGfx.strokeRect(vx + 1.5, vy + 1.5, vw - 3, vh - 3);
    }

    this.downOverlay = hudRect(ctx, vx + vw / 2, vy + vh / 2, vw, vh, 0x501018, 0.28, HUD_DEPTH.overlay);
    this.downOverlay.setVisible(false);

    // BLOC PRINCIPAL (nom, PV, cœurs, équipement, spécial, clés, torche, objectifs perso) : coin haut-gauche de la vue à 1 joueur ; à 2-4 joueurs il est collé au bord EXTÉRIEUR de l'écran
    // (gauche / droite selon la colonne, haut / bas selon la rangée : voir `hudAnchor.ts`). Toutes les positions ci-dessous sont relatives à (bx, by) ; les formules sont celles de `mainBlockMetrics`.
    const gearOn = env.gear !== false;
    const slotOn = env.heartSlot === true;
    this.heartsN = heartCount(p.maxHp);
    const spDef = CHARACTERS[p.characterId].special;
    const nameStr = t(CHARACTERS[p.characterId].nameKey);
    // largeur réelle du texte du spécial (libellés de la langue courante : « PRÊT [F/X / Y] » ou « Nom 99 s »), au lieu d'une estimation fixe très large : le bloc de la colonne de droite colle vraiment au bord
    const specialChars = spDef ? Math.max(t('specialhud.ready').length + 3 + SPECIAL_HINT_MAX_CHARS, t(spDef.nameKey).length + 1 + t('specialhud.wait', { seconds: 99 }).length) : 0;
    const mirror = this.anchor.alignX === 'right';
    const met = mainBlockMetrics({ u, fs: this.fs, vw, heartsN: this.heartsN, gearOn, slotOn, buffCount: BUFF_HUD_ORDER.length, mirror, nameChars: nameStr.length, specialChars });
    const bx = this.anchor.alignX === 'left' ? vx + m : vx + vw - m - met.w;
    // colonne de droite : chaque ligne est collée au bord droit individuellement (la plus large touche le bord gauche du bloc) ; colonne de gauche : lignes alignées à gauche (inchangé)
    const rowX = (rowW: number): number => (mirror ? bx + met.w - rowW : bx);
    const bxName = rowX(met.rows.name);
    const bxHearts = rowX(met.rows.hearts);
    const bxGear = rowX(met.rows.gear);
    const bxSp = rowX(met.rows.sp);
    const bxKeys = rowX(met.rows.keys);
    this.bannerMaxW = bannerMaxWidth(vw, met.w);
    this.blockBottomEdge = vy + vh - m;
    this.blockRight = vx + vw - m;
    const by = this.anchor.alignY === 'top' ? vy + m : this.blockBottomEdge - met.staticH; // en bas : recalé quand les objectifs perso apparaissent (`reanchorBlock`)
    this.blockY = by;
    this.blockStaticH = met.staticH;
    /** Enregistre un objet du bloc principal (pour le recaler verticalement en bas de la vue). */
    const blk = <T extends Text | Img | Rect>(o: T): T => {
      this.blockObjs.push(o);
      return o;
    };

    this.name = blk(hudText(ctx, bxName, by, nameStr, { size: this.fs + 2, color: this.color }));
    this.blockX = bxName;
    this.hp = blk(hudText(ctx, bxName + 120, by + 2, '', { size: this.fs - 2, color: 0xffffff }));

    const hy = by + met.hy;
    for (let i = 0; i < this.heartsN; i++) {
      const h = blk(hudIcon(ctx, bxHearts + i * (8 * u + u), hy, 'ui_heart_full', u));
      this.hearts.push(h);
      this.heartFramesCache.push('ui_heart_full');
    }
    // rangée d'équipement : 6 cases (bottes, protection, artefact, magie, arme, accessoire) sous les cœurs. Le niveau I-III s'affiche dans une BANDE dédiée sous
    // l'icône (jamais sur le dessin) : 1 à 3 pastilles pleines, sur un fond sombre, lisibles même à 640x360 ou sur téléphone.
    const gy = by + met.gy;
    const { pipH, slotH, slotW, hintSize } = met;
    const pipW = Math.max(4, Math.floor((8 * u - 2) / 3));
    // EMPLACEMENT CŒUR : en tête de la 2e ligne (celle de l'équipement, pas à la fin de la rangée de cœurs qui peut passer sous le bloc « Objectifs de la salle »), cadre discret de la même
    // hauteur que les cases d'équipement : cœur / demi-cœur rangé ou silhouette atténuée, suivi du rappel du bouton en petit (police >= 11 px, lisible à l'échelle mobile) ; l'équipement
    // et les bonus se décalent à sa droite. Absent (démo) : aucune position ne change.
    if (slotOn) {
      const sx = bxGear + met.slotX;
      const bg = blk(hudRect(ctx, sx - 1, gy - 1, slotW, slotH, 0x0b0912, 0.7));
      bg.setOrigin(0, 0).setStrokeStyle(1, heartSlotBorderColor(undefined, false), 0.9);
      this.heartSlotBg = bg;
      const v0 = heartSlotView(undefined);
      this.heartSlotIcon = blk(hudIcon(ctx, sx, gy, v0.frame, u).setTint(v0.tint ?? 0xffffff).setAlpha(v0.alpha));
      this.heartSlotHint = blk(hudText(ctx, sx + 8 * u + 3, gy + 4 * u, 'B', { size: hintSize, originY: 0.5, color: 0xcfc8e8, depth: HUD_DEPTH.content }));
    }
    const gearX0 = bxGear + met.gearX0;
    for (let i = 0; gearOn && i < 6; i++) {
      const gx = gearX0 + i * met.gearCell;
      const bg = blk(hudRect(ctx, gx - 1, gy - 1, 8 * u + 2, 8 * u + pipH + 4, 0x0b0912, 0.7));
      bg.setOrigin(0, 0);
      const ic = blk(hudIcon(ctx, gx, gy, 'gear_icon_boots_1', u));
      ic.setVisible(false);
      const pips: Rect[] = [];
      for (let k = 0; k < 3; k++) {
        const pip = blk(hudRect(ctx, gx + k * (pipW + 1), gy + 8 * u + 1, pipW, pipH, 0xffffff, 1, HUD_DEPTH.content + 0.5));
        pip.setOrigin(0, 0).setVisible(false);
        pips.push(pip);
      }
      this.gearBgs.push(bg);
      this.gearIcons.push(ic);
      this.gearPips.push(pips);
    }
    // bonus temporaires (potion, rage, étoile, cor) : icônes avec anneau de compte à rebours et secondes, à droite de la rangée d'équipement
    this.buffCell = met.buffCell;
    this.buffX0 = bxGear + met.buffX0;
    this.buffStep = met.buffStep;
    this.buffY0 = gy;
    this.buffRing = ctx.scene.add.graphics();
    this.buffRing.setDepth(HUD_DEPTH.content + 0.6);
    ctx.rig.registerHud(this.buffRing);
    for (let i = 0; gearOn && i < BUFF_HUD_ORDER.length; i++) {
      const ic = blk(hudIcon(ctx, this.buffX0 + i * this.buffStep, gy, 'gear_icon_buff_speed', u));
      ic.setVisible(false);
      this.buffIcons.push(ic);
      // secondes restantes : lisibles (>= 11 px de police à 4 joueurs, contour du texte compris) ; l'anneau reste l'indicateur principal
      const tx = blk(hudText(ctx, this.buffX0 + i * this.buffStep + 8 * u, gy + 8 * u, '', { size: Math.max(11, this.fs - 2), originX: 1, originY: 1, depth: HUD_DEPTH.content + 0.7 }));
      tx.setVisible(false);
      this.buffTexts.push(tx);
    }
    // indicateur d'attaque spéciale : icône + jauge + texte, sous la rangée d'équipement (équipement désactivé : directement sous les cœurs)
    const sy = by + met.sy;
    const rowMid = sy + 4 * u;
    this.spBarW = met.spBarW;
    this.spIcon = blk(hudIcon(ctx, bxSp, sy, 'ui_special', u));
    const spx = bxSp + 8 * u + 6;
    this.spBarBg = blk(hudRect(ctx, spx - 2, rowMid, this.spBarW + 4, Math.max(10, u * 3 + 4), 0x0b0912, 0.85));
    this.spBarBg.setOrigin(0, 0.5);
    this.spBarFill = blk(hudRect(ctx, spx, rowMid, 1, Math.max(6, u * 3), this.color, 1, HUD_DEPTH.content));
    this.spBarFill.setOrigin(0, 0.5);
    this.spText = blk(hudText(ctx, spx + this.spBarW + 10, rowMid, '', { size: this.fs - 1, originY: 0.5, color: 0xffffff }));
    for (const o of [this.spIcon, this.spBarBg, this.spBarFill, this.spText]) o.setVisible(!!spDef);
    this.spName = spDef ? t(spDef.nameKey) : '';
    const ky = by + met.ky;
    for (let i = 0; i < 3; i++) {
      const k = blk(hudIcon(ctx, bxKeys + i * (8 * u + u), ky, 'ui_key_0', u));
      k.setVisible(false);
      this.keyIcons.push(k);
    }

    // jauge de torche (salles sombres seulement) : icône + fine barre, à droite des clés
    const tx0 = bxKeys + met.tx0;
    this.torchBarW = met.torchBarW;
    this.torchIcon = blk(hudIcon(ctx, tx0, ky, torchIconFrame(1), u));
    const barH = Math.max(3, u + 1);
    const barY = ky + Math.round((8 * u - barH) / 2);
    this.torchBarBg = blk(hudRect(ctx, tx0 + 8 * u + 4 - 1, barY - 1, this.torchBarW + 2, barH + 2, 0x0b0912, 0.85));
    this.torchBarBg.setOrigin(0, 0);
    this.torchBarFill = blk(hudRect(ctx, tx0 + 8 * u + 4, barY, this.torchBarW, barH, torchBarColor('full'), 1, HUD_DEPTH.content));
    this.torchBarFill.setOrigin(0, 0);
    for (const o of [this.torchIcon, this.torchBarBg, this.torchBarFill]) o.setVisible(false);

    const oy = by + met.oy;
    this.objBg = blk(hudRect(ctx, bx - 4, oy - 3, 10, 10, 0x0b0912, 0.55));
    this.objBg.setOrigin(0, 0).setVisible(false);
    this.objHeader = blk(hudText(ctx, bx, oy, '', { size: this.fs - 1, color: 0xf0e2b0 }));
    // largeur réduite : le bloc « Objectif de la salle » occupe un coin de l'arête extérieure (jusqu'à 40 % de la vue)
    const wrapW = met.objWrap;
    for (let i = 0; i < 4; i++) {
      const ly = oy + this.fs + 6 + i * (this.fs + 8);
      const ic = blk(hudIcon(ctx, bx, ly + 1, 'ui_cross', met.objScale));
      ic.setVisible(false);
      this.objIcons.push(ic);
      const tx = blk(hudText(ctx, bx + 8 * met.objScale + 6, ly, '', { size: this.fs - 1, color: 0xffffff, wrap: wrapW }));
      tx.setVisible(false);
      this.objTexts.push(tx);
    }

    // invite contextuelle et bulle de panneau : en bas de la vue (rangée du haut / 1 joueur) ; EN HAUT dans la rangée du bas, dont le bord extérieur (bas) porte le bloc principal et l'objectif
    const bottomRow = this.anchor.alignY === 'bottom';
    const promptY = bottomRow ? vy + 26 : vy + vh - 26;
    const signY = bottomRow ? vy + 80 : vy + vh - 80;
    // profondeur « transitoire » : au-dessus de la minicarte (ces éléments peuvent passer dans sa zone et doivent rester lisibles)
    this.promptBg = hudRect(ctx, vx + vw / 2, promptY, 10, 10, 0x0b0912, 0.72, HUD_DEPTH.transient);
    this.promptBg.setVisible(false);
    this.promptText = hudText(ctx, vx + vw / 2, promptY, '', { size: this.fs, originX: 0.5, originY: 0.5, align: 'center', wrap: Math.floor(vw * 0.8), depth: HUD_DEPTH.transient + 0.1 });
    this.promptText.setVisible(false);
    this.signBg = hudRect(ctx, vx + vw / 2, signY, 10, 10, 0x1c1530, 0.86, HUD_DEPTH.transient);
    this.signBg.setStrokeStyle(2, 0xf0e2b0, 0.9).setVisible(false);
    this.signText = hudText(ctx, vx + vw / 2, signY, '', { size: this.fs, originX: 0.5, originY: 0.5, align: 'center', wrap: Math.floor(vw * 0.72), color: 0xfff6d8, depth: HUD_DEPTH.transient + 0.1 });
    this.signText.setVisible(false);

    // à terre
    this.downIcon = hudIcon(ctx, vx + vw / 2 - 4 * u * 2, vy + vh * 0.28, 'ui_down', u * 2, HUD_DEPTH.banner);
    this.downIcon.setVisible(false);
    this.downTitle = hudText(ctx, vx + vw / 2, vy + vh * 0.28 + 8 * u * 2 + 10, t('hud.down'), { size: this.fs + 8, color: 0xff6a6a, originX: 0.5, depth: HUD_DEPTH.banner });
    this.downTitle.setVisible(false);
    this.downSub = hudText(ctx, vx + vw / 2, vy + vh * 0.28 + 8 * u * 2 + 10 + this.fs + 14, '', { size: this.fs, color: 0xffffff, originX: 0.5, align: 'center', wrap: Math.floor(vw * 0.8), depth: HUD_DEPTH.banner });
    this.downSub.setVisible(false);
    const bw = Math.min(260, Math.floor(vw * 0.5));
    this.barBg = hudRect(ctx, vx + vw / 2, vy + vh * 0.28 + 8 * u * 2 + 10 + this.fs * 2 + 40, bw + 4, 12, 0x0b0912, 0.9, HUD_DEPTH.banner);
    this.barFill = hudRect(ctx, vx + vw / 2 - bw / 2, this.barBg.y, bw, 8, 0x7dffb0, 1, HUD_DEPTH.banner + 1);
    this.barFill.setOrigin(0, 0.5);
    this.barBg.setVisible(false);
    this.barFill.setVisible(false);

    // notification
    this.toastBg = hudRect(ctx, vx + vw / 2, vy + Math.round(vh * 0.24), 10, 10, 0x0b0912, 0.78, HUD_DEPTH.banner);
    this.toastBg.setVisible(false);
    this.toastText = hudText(ctx, vx + vw / 2, vy + Math.round(vh * 0.24), '', { size: this.fs, originX: 0.5, originY: 0.5, align: 'center', wrap: Math.floor(vw * 0.7), depth: HUD_DEPTH.banner + 1 });
    this.toastText.setVisible(false);

    // flèches vers les alliés à terre hors champ
    for (let i = 0; i < 3; i++) {
      const a = hudIcon(ctx, 0, 0, 'fx_marker', u, HUD_DEPTH.banner);
      a.setOrigin(0.5, 0.5).setVisible(false);
      this.arrows.push(a);
    }
    // flèches (rouges) vers les derniers ennemis quand la sortie exige « tout vaincre »
    for (let i = 0; i < ENEMY_ARROW_MAX; i++) {
      const a = hudIcon(ctx, 0, 0, 'fx_marker', u, HUD_DEPTH.banner);
      a.setOrigin(0.5, 0.5).setTint(0xff5a4a).setVisible(false);
      this.enemyArrows.push(a);
    }
    // demi-cercles d'appel (ondes sonores des alliés qui appellent, hors de la vue). Profondeur « transitoire » : AU-DESSUS de la minicarte (au centre de l'écran partagé, le bord de la vue
    // touche la carte : l'appel ne doit pas être voilé par son fond) ; leurs traits fins sont brefs et le HUD permanent est aux bords extérieurs, loin du centre.
    this.callHud = new CallEdgeHud(ctx, this.vp, HUD_DEPTH.transient, this.edgeAnchors.length);
    // bloc « Objectif de la salle » : fusionne l'ancien compteur d'ennemis restants. Coin droit de l'arête extérieure pour une vue de la colonne gauche (et à 1 joueur), coin gauche pour la colonne droite.
    this.goalAnchorX = this.anchor.goalAlignX === 'right' ? vx + vw - m - 6 : vx + m + 6;
    this.goalEdgeY = this.anchor.goalAlignY === 'top' ? vy + m : vy + vh - m;
    this.goalX0 = this.goalAnchorX;
    this.goalX1 = this.goalAnchorX;
    this.goalY0 = this.goalEdgeY;
    this.goalY1 = this.goalEdgeY;
    const goalScale = Math.max(1, u - 1);
    this.goalIconCol = 8 * goalScale + 6;
    // largeur bornée : le fond (texte + icône + 2 x 5 px de marge) ne recouvre jamais le bloc principal collé à l'autre bord (2 joueurs : vue de 638 px)
    const goalMaxW = Math.min(420, Math.floor(vw * 0.4), sideBlockMaxWidth(vw, met.w) - 10);
    const goalWrap = Math.max(60, goalMaxW - this.goalIconCol);
    // 2 joueurs (vues de 638 px, zoom 3) : le bloc est plus étroit pour laisser la place au bloc principal ; un corps d'1 px de moins garde sa hauteur au-dessus de la zone de la carte (milieu de l'écran)
    const goalFs = layout.playerCount === 2 ? this.fs - 2 : this.fs - 1;
    this.goalBg = hudRect(ctx, this.goalAnchorX, this.goalEdgeY, 10, 10, 0x0b0912, 0.66);
    this.goalBg.setOrigin(0, 0).setStrokeStyle(2, 0xf0e2b0, 0.7).setVisible(false);
    this.goalHeader = hudText(ctx, this.goalAnchorX, this.goalEdgeY, '', { size: goalFs, color: 0xf0e2b0 });
    this.goalHeader.setVisible(false);
    for (let i = 0; i < MAX_GOAL_LINES; i++) {
      const ic = hudIcon(ctx, this.goalAnchorX, this.goalEdgeY, 'ui_cross', goalScale);
      ic.setVisible(false);
      this.goalIcons.push(ic);
      const tx = hudText(ctx, this.goalAnchorX, this.goalEdgeY, '', { size: goalFs, color: 0xffffff, wrap: goalWrap });
      tx.setVisible(false);
      this.goalTexts.push(tx);
    }

    // bandeaux « sablier » et « lanterne » : empilés contre le bloc d'objectif de salle, dans son coin, vers l'intérieur de la vue (repositionnés dynamiquement) ;
    // construits « collés à droite », décalés d'un `shift` horizontal quand le coin est à gauche (largeur variable : voir `puzShift`)
    this.puzRight = vx + vw - m;
    this.puzTop = vy + m + 4;
    this.hgBarW = Math.max(70, Math.min(120, Math.floor(vw * 0.18)));
    this.puzBase = {
      bg: this.puzRight + 4,
      hgIcon: this.puzRight - 32,
      hgBar: this.puzRight - 32 - 6 - this.hgBarW,
      hgText: this.puzRight - 32 - 6,
      lanIcon: this.puzRight - 24,
      lanText: this.puzRight - 24 - 6,
    };
    this.puzBg = hudRect(ctx, this.puzBase.bg, this.puzTop - 4, 10, 10, 0x0b0912, 0.62);
    this.puzBg.setOrigin(1, 0).setStrokeStyle(2, 0xe8b44a, 0.8).setVisible(false);
    this.hgIcon = hudIcon(ctx, this.puzBase.hgIcon, this.puzTop, hourglassFrame(1), 2);
    const hgBarY = this.puzTop + this.fs + 8;
    this.hgBarBg = hudRect(ctx, this.puzBase.hgBar - 1, hgBarY - 1, this.hgBarW + 2, 10, 0x0b0912, 0.9);
    this.hgBarBg.setOrigin(0, 0);
    this.hgBarFill = hudRect(ctx, this.puzBase.hgBar, hgBarY, this.hgBarW, 8, hourglassBarColor('ok'), 1, HUD_DEPTH.content);
    this.hgBarFill.setOrigin(0, 0);
    this.hgText = hudText(ctx, this.puzBase.hgText, this.puzTop + 2, '', { size: this.fs - 2, originX: 1, color: 0xffe08a });
    for (const o of [this.hgIcon, this.hgBarBg, this.hgBarFill, this.hgText]) o.setVisible(false);
    this.lanBg = hudRect(ctx, this.puzBase.bg, this.puzTop - 4, 10, 10, 0x0b0912, 0.62);
    this.lanBg.setOrigin(1, 0).setStrokeStyle(2, 0xffd86a, 0.8).setVisible(false);
    this.lanIcon = hudIcon(ctx, this.puzBase.lanIcon, this.puzTop, lanternFrame(0), 3);
    this.lanText = hudText(ctx, this.puzBase.lanText, this.puzTop + 12, '', { size: this.fs - 2, originX: 1, originY: 0.5, color: 0xffe9a8, wrap: Math.max(60, Math.min(Math.floor(vw * 0.4), this.bannerMaxW - 42)), align: 'right' });
    for (const o of [this.lanIcon, this.lanText]) o.setVisible(false);
  }

  /**
   * Rectangles écran (lecture seule) des zones du HUD ACTUELLEMENT affichées : le tutoriel les encadre (« ici : tes objectifs »).
   * Une zone dont le bloc est absent ou masqué (bloc d'objectifs sous un bandeau, jauge de torche hors salle sombre…) n'est PAS
   * exposée : aucun cadre dans le vide. Ne modifie rien.
   */
  regions(): Partial<Record<HudRegionId, ScreenBounds>> {
    const out: Partial<Record<HudRegionId, ScreenBounds>> = {};
    const box = (x0: number, y0: number, x1: number, y1: number): ScreenBounds => ({ x0, y0, x1, y1 });
    const centered = (r: Rect): ScreenBounds => box(r.x - r.width / 2, r.y - r.height / 2, r.x + r.width / 2, r.y + r.height / 2);
    if (this.goalShown && !this.goalBlocked) out.roomGoals = box(this.goalBg.x, this.goalBg.y, this.goalBg.x + this.goalBg.width, this.goalBg.y + this.goalBg.height);
    if (this.objBg.visible) out.personalGoal = box(this.objBg.x, this.objBg.y, this.objBg.x + this.objBg.width, this.objBg.y + this.objBg.height);
    const h0 = this.hearts[0];
    const hN = this.hearts[this.hearts.length - 1];
    if (h0 && hN) out.hearts = box(h0.x - 3, h0.y - 3, hN.x + hN.displayWidth + 3, h0.y + h0.displayHeight + 3);
    if (this.spBarBg.visible) {
      const right = Math.max(this.spBarBg.x + this.spBarBg.width, this.spText.visible ? this.spText.x + this.spText.width : 0);
      out.special = box(this.spIcon.x - 3, this.spBarBg.y - this.spBarBg.height / 2 - 2, right + 3, this.spBarBg.y + this.spBarBg.height / 2 + 2);
    }
    if (this.heartSlotBg && this.heartSlotHint) {
      const bg = this.heartSlotBg;
      out.heartSlot = box(bg.x - 3, bg.y - 3, this.heartSlotHint.x + this.heartSlotHint.width + 3, bg.y + bg.height + 3);
    }
    const g0 = this.gearBgs[0];
    const gN = this.gearBgs[this.gearBgs.length - 1];
    if (g0 && gN) out.gear = box(g0.x - 3, g0.y - 3, gN.x + gN.width + 3, gN.y + gN.height + 3); // rangée d'équipement (absente en démo : aucune case créée)
    const k0 = this.keyIcons[0];
    const kN = this.keyIcons[this.keyIcons.length - 1];
    if (k0 && kN) out.keys = box(k0.x - 3, k0.y - 3, kN.x + kN.displayWidth + 3, k0.y + k0.displayHeight + 3);
    if (this.torchShown) out.torch = box(this.torchIcon.x - 3, this.torchIcon.y - 3, this.torchBarBg.x + this.torchBarBg.width + 3, this.torchIcon.y + this.torchIcon.displayHeight + 3);
    if (this.promptBg.visible) out.prompt = centered(this.promptBg);
    if (this.signBg.visible) out.sign = centered(this.signBg);
    return out;
  }

  /**
   * Rectangles écran (lecture seule) de tous les éléments PERMANENTS du HUD ACTUELLEMENT affichés : nom, PV, cœurs, équipement, bonus, spécial, clés, torche, objectifs perso, bloc
   * d'objectif de salle, bandeaux sablier / lanterne. Exclut les éléments transitoires (invite, bulle de panneau, notification, écran « à terre », flèches et demi-cercles d'appel), qui peuvent
   * passer sur la carte. Sert aux tests (« aucun texte permanent dans la zone réservée à la carte ») ; ne modifie rien.
   */
  permanentBounds(): ScreenBounds[] {
    const out: ScreenBounds[] = [];
    for (const o of this.blockObjs) if (o.visible && hasArea(o)) out.push(screenBoundsOf(o));
    for (const o of [this.goalBg, this.goalHeader, ...this.goalIcons, ...this.goalTexts, this.puzBg, this.hgIcon, this.hgBarBg, this.hgBarFill, this.hgText, this.lanBg, this.lanIcon, this.lanText]) {
      if (o.visible && hasArea(o)) out.push(screenBoundsOf(o));
    }
    return out;
  }

  /**
   * Rectangles écran (lecture seule) des éléments affichés du bloc principal SANS les objectifs perso (nom, PV, cœurs, équipement, bonus, spécial, clés, torche) : la partie dont
   * l'emprise est réservée sur l'arête de la vue. Sert aux tests (« l'objectif de salle et les bandeaux ne recouvrent pas le bloc principal »).
   */
  mainBlockBounds(): ScreenBounds[] {
    const personal = new Set<unknown>([this.objBg, this.objHeader, ...this.objIcons, ...this.objTexts]);
    const out: ScreenBounds[] = [];
    for (const o of this.blockObjs) if (!personal.has(o) && o.visible && hasArea(o)) out.push(screenBoundsOf(o));
    return out;
  }

  /** Rectangles écran (lecture seule) du bloc « Objectif de la salle » et des bandeaux sablier / lanterne AFFICHÉS. Sert aux tests. */
  sideBlockBounds(): ScreenBounds[] {
    const out: ScreenBounds[] = [];
    for (const o of [this.goalBg, this.puzBg, this.lanBg]) if (o.visible && hasArea(o)) out.push(screenBoundsOf(o));
    return out;
  }

  /** Force la re-traduction des textes au prochain rafraîchissement (changement de langue). */
  retranslate(p: PlayerState): void {
    this.name.setText(t(CHARACTERS[p.characterId].nameKey));
    this.downTitle.setText(t('hud.down'));
    const sp = CHARACTERS[p.characterId].special;
    this.spName = sp ? t(sp.nameKey) : '';
    this.spSig = '';
    this.hgSig = '';
    this.lanSig = '';
    this.objSig = '';
    this.goalSig = '';
    this.promptSig = '';
    this.signSig = '';
    this.refreshAccum = REFRESH_MS;
  }

  /** Affiche une notification brève dans la vue du joueur. */
  showToast(text: string, color = 0xffffff, durationMs = 2600): void {
    if (this.demoQuiet) return;
    // largeur disponible : entre les blocs posés sur l'arête haute (objectif de salle, bandeaux sablier/lanterne : jamais par-dessus ni sous eux)
    const lim = this.toastLimits();
    const avail = Math.max(80, Math.min(Math.floor(this.vp.w * 0.7), lim.right - lim.left - 8) - 24);
    this.toastText.setWordWrapWidth(avail, true);
    this.toastText.setText(text).setColor(hex(color));
    fitBg(this.toastBg, this.toastText, 12, 6);
    this.toastText.setVisible(true);
    this.toastBg.setVisible(true);
    this.toastLeftMs = durationMs;
    this.placeToast();
  }

  private readonly toastLim = { left: 0, right: 0 };

  /**
   * Bords (écran) entre lesquels la notification doit rester : elle évite le bloc d'objectif de salle et les bandeaux sablier/lanterne, qui sont dans un coin de l'arête haute
   * (à droite pour la colonne gauche et à 1 joueur, à gauche pour la colonne droite). Dans la rangée du bas ces blocs sont sur l'arête basse : aucune limite (la notification est en haut).
   */
  private toastLimits(): { left: number; right: number } {
    const lim = this.toastLim;
    lim.left = this.vp.x;
    lim.right = this.vp.x + this.vp.w;
    if (this.anchor.goalAlignY !== 'top') return lim;
    const left = this.anchor.goalAlignX === 'left';
    if (this.goalShown) {
      if (left) lim.left = Math.max(lim.left, this.goalX1 + 8);
      else lim.right = Math.min(lim.right, this.goalX0 - 8);
    }
    for (const bg of [this.puzBg, this.lanBg]) {
      if (!bg.visible) continue;
      if (left) lim.left = Math.max(lim.left, bg.x + 8);
      else lim.right = Math.min(lim.right, bg.x - bg.width - 8);
    }
    return lim;
  }

  /** Place la notification au centre haut de la vue, décalée pour ne pas recouvrir le bloc d'objectif de salle ni les bandeaux. */
  private placeToast(): void {
    const { x: vx, y: vy, w: vw, h: vh } = this.vp;
    let y = vy + Math.round(vh * 0.24);
    // rangée du bas : la bulle de panneau est dans la même zone haute que la notification (le bas porte le bloc principal) ; la notification s'empile SOUS la bulle (jamais par-dessus)
    if (this.anchor.alignY === 'bottom' && this.signBg.visible) y = Math.max(y, Math.round(this.signBg.y + this.signBg.height / 2 + 4 + this.toastBg.height / 2));
    const w = this.toastBg.width;
    let cx = vx + vw / 2;
    const lim = this.toastLimits();
    if (cx + w / 2 > lim.right) cx = Math.max(vx + 4 + w / 2, lim.right - w / 2);
    if (lim.left > vx && cx - w / 2 < lim.left) cx = Math.min(vx + vw - 4 - w / 2, lim.left + w / 2);
    if (this.toastBg.y !== y || this.toastBg.x !== cx) {
      this.toastBg.setPosition(cx, y);
      this.toastText.setPosition(cx, y);
    }
  }

  /** Flash de l'indicateur de spécial (il vient de redevenir prêt). */
  flashSpecialReady(): void {
    this.spFlashMs = 650;
  }

  /** Fait clignoter brièvement la jauge de torche (rechargement, alerte). */
  flashTorch(timeMs: number, durationMs = 700): void {
    this.torchFlashUntilMs = timeMs + durationMs;
  }

  /** Met à jour le HUD (texte rafraîchi ~16 Hz ; flèches, jauge de torche et notification à chaque frame). */
  update(a: PlayerHudUpdate): void {
    const { state } = a;
    const p = state.players[this.playerId];
    if (!p) return;
    this.updateTorchBlink(a.timeMs);
    this.refreshAccum += a.dtMs;
    if (this.refreshAccum >= REFRESH_MS) {
      this.refreshAccum = 0;
      this.refresh(p, a);
    }
    this.updateArrows(state, a);
    this.updateCallHud(state, a);
    this.updateSpecial(p, a);
    this.blinkHourglass(a.timeMs);
    if (this.toastLeftMs > 0) {
      this.toastLeftMs -= a.dtMs;
      if (this.toastLeftMs <= 0) {
        this.toastText.setVisible(false);
        this.toastBg.setVisible(false);
      } else if (this.toastLeftMs < 400) {
        const al = Math.max(0, this.toastLeftMs / 400);
        this.toastText.setAlpha(al);
        this.toastBg.setAlpha(al * 0.78);
      } else {
        this.toastText.setAlpha(1);
        this.toastBg.setAlpha(0.78);
      }
    }
  }

  /**
   * Rangée du bas : recale tout le bloc principal pour que son bord bas (partie statique, ou fond des objectifs perso s'ils sont affichés : `objBottom` > 0) touche le bord extérieur
   * (bas) de la vue. Appelé seulement quand les objectifs perso changent (jamais à chaque frame).
   */
  private reanchorBlock(objBottom: number): void {
    const bottom = Math.max(this.blockY + this.blockStaticH, objBottom);
    const dy = this.blockBottomEdge - bottom;
    if (dy === 0) return;
    this.blockY += dy;
    this.buffY0 += dy;
    for (const o of this.blockObjs) o.setY(o.y + dy);
  }

  /** Clignotement de la jauge de torche (à chaque frame : seulement l'opacité). */
  private updateTorchBlink(timeMs: number): void {
    if (!this.torchShown) return;
    let al = torchBlinkAlpha(this.torchLvl, timeMs);
    if (timeMs < this.torchFlashUntilMs) al = Math.max(0, Math.min(1, 0.4 + 0.6 * Math.abs(Math.sin(timeMs / 70))));
    this.torchIcon.setAlpha(al);
    this.torchBarFill.setAlpha(al);
  }

  /** Jauge de torche : visible seulement en salle sombre ; icône, largeur et couleur selon le combustible. */
  private refreshTorch(p: PlayerState, room: RoomDef): void {
    const show = showTorchHud(room);
    if (show !== this.torchShown) {
      this.torchShown = show;
      this.torchIcon.setVisible(show);
      this.torchBarBg.setVisible(show);
      this.torchBarFill.setVisible(show);
      this.torchWCache = -1;
      if (!show) {
        this.torchIcon.setAlpha(1);
        this.torchBarFill.setAlpha(1);
      }
    }
    if (!show) return;
    const lvl = torchLevel(p.torchMs);
    if (lvl !== this.torchLvl) {
      this.torchLvl = lvl;
      this.torchBarFill.setFillStyle(torchBarColor(lvl), 1);
    }
    const f = torchIconFrame(torchFraction(p.torchMs));
    if (f !== this.torchFrameCache) {
      this.torchFrameCache = f;
      this.torchIcon.setFrame(f);
    }
    const w = torchBarWidth(p.torchMs, this.torchBarW);
    if (w !== this.torchWCache) {
      this.torchWCache = w;
      this.torchBarFill.setSize(Math.max(0.001, w), this.torchBarFill.height);
      this.torchBarFill.setVisible(w > 0);
    }
  }

  /**
   * Bonus temporaires : une icône par bonus actif (ordre : vitesse, rage, étoile, cor), anneau de compte à rebours qui se vide et secondes restantes. L'anneau et le
   * nombre se redessinent à chaque rafraîchissement du HUD (60 ms) ; les icônes seulement quand l'ensemble change.
   */
  private refreshBuffs(p: PlayerState): void {
    if (this.buffIcons.length === 0) return; // équipement désactivé (démo, tutoriel) : pas de zone de bonus
    const entries = buffHudEntries(p.loadout?.buffs);
    const sig = buffHudSignature(p.loadout?.buffs);
    const u = this.u;
    const g = this.buffRing;
    g.clear();
    if (sig !== this.buffSig) {
      this.buffSig = sig;
      for (let i = 0; i < this.buffIcons.length; i++) {
        const e = entries[i];
        if (e) this.buffIcons[i].setFrame(e.frame).setVisible(true);
        else {
          this.buffIcons[i].setVisible(false);
          this.buffTexts[i].setVisible(false);
        }
      }
    }
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const bxi = this.buffX0 + i * this.buffStep;
      const cx = bxi + 4 * u;
      const cy = this.buffY0 + 4 * u;
      const r = 4 * u + 2;
      this.buffIcons[i].setPosition(bxi, this.buffY0);
      this.buffTexts[i].setPosition(bxi + 8 * u + 2, this.buffY0 + 8 * u + 2).setVisible(true);
      setTextIfChanged(this.buffTexts[i], String(e.seconds));
      g.lineStyle(2, 0x0b0912, 0.8);
      g.beginPath();
      g.arc(cx, cy, r, 0, Math.PI * 2, false);
      g.strokePath();
      g.lineStyle(2, e.color, 1);
      g.beginPath();
      g.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * e.fraction, false);
      g.strokePath();
    }
  }

  private refresh(p: PlayerState, a: PlayerHudUpdate): void {
    const { state, room } = a;
    const { level } = this.env;
    const down = p.status === 'down';
    this.refreshGoals(a, down);
    this.refreshTorch(p, room);
    this.refreshPuzzles(p, a);
    if (this.toastLeftMs > 0) this.placeToast();

    // PV
    const hpStr = `${t('hud.hp')} ${Math.max(0, Math.ceil(p.hp))}/${p.maxHp}`;
    setTextIfChanged(this.hp, hpStr);
    this.hp.setX(this.blockX + this.name.width + 14);
    for (let i = 0; i < this.hearts.length; i++) {
      const f = heartFrame(i, Math.max(0, p.hp), HP_PER_HEART);
      if (f !== this.heartFramesCache[i]) {
        this.hearts[i].setFrame(f);
        this.heartFramesCache[i] = f;
      }
    }

    // emplacement cœur : cœur / demi-cœur rangé (silhouette atténuée si vide), rafraîchi seulement quand le contenu change ; rappel du bouton relu ~4 fois par seconde
    if (this.heartSlotIcon && this.heartSlotHint) {
      const hSig = heartSlotSignature(p.heart, p.hp < p.maxHp);
      if (hSig !== this.heartSlotSig) {
        this.heartSlotSig = hSig;
        this.heartSlotBg?.setStrokeStyle(1, heartSlotBorderColor(p.heart, p.status === 'alive' && p.hp < p.maxHp), 0.9); // rappel FIXE (jamais clignotant) : liseré doré quand un cœur rangé peut servir
        this.heartSlotHintAccumMs = 1e9; // le « ½ » du rappel suit le contenu sans attendre le rafraîchissement du libellé
        const v = heartSlotView(p.heart);
        this.heartSlotIcon.setFrame(v.frame).setAlpha(v.alpha);
        if (v.tint === null) this.heartSlotIcon.clearTint();
        else this.heartSlotIcon.setTint(v.tint);
      }
      this.heartSlotHintAccumMs += a.dtMs;
      if (this.heartSlotHintAccumMs >= 250) {
        this.heartSlotHintAccumMs = 0;
        setTextIfChanged(this.heartSlotHint, heartSlotHintText(this.env.heartHint ? this.env.heartHint(this.playerId) : 'B', p.heart));
      }
    }

    // équipement : icônes (emplacement vide = silhouette atténuée) et pastilles de niveau, rafraîchis seulement quand la rangée change
    const gSig = gearHudSignature(p.loadout);
    if (this.gearIcons.length > 0 && gSig !== this.gearSig) {
      this.gearSig = gSig;
      const slots = gearHudSlots(p.loadout);
      for (let i = 0; i < slots.length; i++) {
        const s = slots[i];
        const ic = this.gearIcons[i];
        if (s.frame) ic.setFrame(s.frame).clearTint().setAlpha(1).setVisible(true);
        else ic.setFrame(gearEmptyFrame(s.slot)).setTint(0x9a96b8).setAlpha(0.4).setVisible(true); // silhouette claire atténuée (emplacement vide, type reconnaissable)
        for (let k = 0; k < 3; k++) this.gearPips[i][k].setFillStyle(s.color, 1).setVisible(k < s.level);
      }
    }

    this.refreshBuffs(p);

    // clés détenues
    const keySlots: number[] = [];
    for (const id of p.keys) {
      const s = keyOwnerSlot(level, id);
      if (s !== undefined) keySlots.push(s);
    }
    const keySig = keySlots.join(',');
    if (keySig !== this.keySig) {
      this.keySig = keySig;
      for (let i = 0; i < this.keyIcons.length; i++) {
        const k = this.keyIcons[i];
        if (i < keySlots.length) k.setFrame(uiKeyFrame(keySlots[i])).setVisible(true);
        else k.setVisible(false);
      }
    }

    // objectifs personnels (en-tête et lignes seulement s'il y a au moins une ligne à montrer)
    const pv = describePersonalObjectives(state, level, p.id, room);
    const header = pv.header;
    const lines = pv.lines;
    let sig = header;
    for (const l of lines) sig += `|${l.id}:${l.done ? 1 : 0}:${l.detail}:${l.percent}:${l.where}`;
    if (sig !== this.objSig) {
      this.objSig = sig;
      this.objHeader.setText(header).setVisible(header !== '');
      let maxW = this.objHeader.width;
      let bottom = this.objHeader.y + this.objHeader.height;
      for (let i = 0; i < this.objTexts.length; i++) {
        const tx = this.objTexts[i];
        const ic = this.objIcons[i];
        const l = lines[i];
        if (!l) {
          tx.setVisible(false);
          ic.setVisible(false);
          continue;
        }
        tx.setText(objectiveLineText(l));
        tx.setColor(l.done ? '#8dffa8' : '#ffffff');
        tx.setVisible(true);
        ic.setFrame(l.done ? 'ui_check' : 'ui_cross').setVisible(true);
        maxW = Math.max(maxW, tx.x - this.objHeader.x + tx.width);
        bottom = Math.max(bottom, tx.y + tx.height);
      }
      // empile verticalement selon la hauteur réelle de chaque texte
      let y = this.objHeader.y + this.objHeader.height + 4;
      for (let i = 0; i < this.objTexts.length; i++) {
        const tx = this.objTexts[i];
        if (!tx.visible) continue;
        tx.setY(y);
        this.objIcons[i].setY(y + 1);
        y += tx.height + 4;
        bottom = y;
      }
      const showBg = header !== '';
      this.objBg.setVisible(showBg);
      if (showBg) {
        this.objBg.setPosition(this.objHeader.x - 6, this.objHeader.y - 4);
        this.objBg.setSize(maxW + 14, bottom - this.objHeader.y + 6);
      }
      if (showBg && this.anchor.alignX === 'right') {
        // collé à droite : le bloc d'objectifs perso (largeur variable) touche le bord droit du bloc (ses lignes restent alignées à gauche entre elles)
        const dx = this.blockRight - (this.objBg.x + this.objBg.width);
        if (dx !== 0) for (const o of [this.objBg, this.objHeader, ...this.objIcons, ...this.objTexts]) o.setX(o.x + dx);
      }
      if (this.anchor.alignY === 'bottom') this.reanchorBlock(showBg ? this.objBg.y + this.objBg.height : 0);
    }

    // invite contextuelle
    const prompt = down || this.demoQuiet ? null : computeContextPrompt(state, level, room, p.id);
    const promptStr = prompt ? t(prompt.key, prompt.params) : '';
    if (promptStr !== this.promptSig) {
      this.promptSig = promptStr;
      const show = promptStr !== '';
      this.promptText.setVisible(show);
      this.promptBg.setVisible(show);
      if (show) {
        this.promptText.setText(promptStr);
        this.promptText.setColor(prompt && prompt.color !== null ? hex(prompt.color) : '#ffffff');
        fitBg(this.promptBg, this.promptText, 14, 7);
        this.promptBg.setStrokeStyle(2, prompt && prompt.color !== null ? prompt.color : 0x8890ac, 0.9);
      }
    }

    // bulle de panneau / de PNJ (le PNJ prioritaire quand les deux sont à portée)
    const npc = down || this.demoQuiet ? null : nearestNpc(room, p);
    const sign = !npc && !down && !this.demoQuiet ? nearestSign(room, p) : null;
    const signStr = npc ? `${t(npc.nameKey)} : ${npcCurrentLine(npc, a.npcTalk)}` : sign ? t(sign.textKey) : '';
    if (signStr !== this.signSig) {
      this.signSig = signStr;
      const show = signStr !== '';
      this.signText.setVisible(show);
      this.signBg.setVisible(show);
      if (show) {
        this.signText.setText(signStr);
        fitBg(this.signBg, this.signText, 16, 10);
      }
      if (this.toastLeftMs > 0) this.placeToast(); // la bulle apparaît / disparaît : la notification s'empile dessous ou reprend sa place
    }

    // à terre
    this.downOverlay.setVisible(down);
    this.downIcon.setVisible(down);
    this.downTitle.setVisible(down);
    this.downSub.setVisible(down);
    const ratio = down ? reviveRatioFor(p, state.players) : 0;
    this.barBg.setVisible(down && ratio > 0);
    this.barFill.setVisible(down && ratio > 0);
    if (down) {
      const reviver = p.reviverId !== null ? state.players[p.reviverId] : undefined;
      const sub = reviver ? t('hud.beingRevived', { name: t(CHARACTERS[reviver.characterId].nameKey) }) : t('game.downedWait');
      setTextIfChanged(this.downSub, sub);
      if (ratio > 0) this.barFill.setSize(Math.max(1, (this.barBg.width - 4) * ratio), 8);
    }
  }

  /**
   * Bloc « Objectif de la salle » : ce qu'il faut faire pour ouvrir la sortie, une ligne cochable par exigence (ennemis restants fusionnés dedans). Il est dans un coin de l'arête
   * extérieure de la vue (haut à droite à 1 joueur et dans la colonne gauche, haut / bas à gauche dans la colonne droite : voir `hudAnchor.ts`). Masqué quand le joueur est à terre.
   * Repositionne ensuite les bandeaux sablier/lanterne contre le bloc (rangée du haut ; dans la rangée du bas : `refreshPuzzles`). Re-dessiné seulement quand sa signature change.
   */
  private refreshGoals(a: PlayerHudUpdate, down: boolean): void {
    const { state, room } = a;
    const { level } = this.env;
    this.enemyLeft = enemiesRemaining(state, room);
    // le bandeau de nom de salle / d'indice est centré sur tout l'écran : il recouvrirait le bloc d'une vue qui touche le centre
    let blocked = false;
    if (this.goalShown && a.banners) {
      const r = this.goalRect;
      r.x0 = this.goalX0;
      r.x1 = this.goalX1;
      r.y0 = this.goalY0;
      r.y1 = this.goalY1;
      for (let i = 0; i < a.banners.length && !blocked; i++) blocked = boundsOverlap(r, a.banners[i]);
    }
    if (blocked !== this.goalBlocked) {
      this.goalBlocked = blocked;
      this.goalSig = '';
    }
    const lines: readonly GoalLine[] = down ? [] : describeRoomGoals(state, level, room);
    let sig = '';
    for (const l of lines) sig += `|${l.id}:${l.done ? 1 : 0}${l.highlight ? 1 : 0}:${l.label}:${l.detail}`;
    if (sig !== this.goalSig) {
      this.goalSig = sig;
      this.layoutGoals(lines);
    }
    if (this.anchor.goalAlignY === 'top') this.applyPuzTop(this.goalShown ? this.goalY1 + 12 : this.goalEdgeY + 4);
  }

  /** Remplit et dispose le bloc d'objectif de salle (largeur ajustée au contenu, collé à son coin : à droite = bord droit fixe, à gauche = bord gauche fixe ; en bas il grandit vers le haut). */
  private layoutGoals(lines: readonly GoalLine[]): void {
    const show = lines.length > 0;
    this.goalShown = show;
    const vis = show && !this.goalBlocked;
    this.goalBg.setVisible(vis);
    this.goalHeader.setVisible(vis);
    if (!show) {
      for (let i = 0; i < this.goalTexts.length; i++) {
        this.goalTexts[i].setVisible(false);
        this.goalIcons[i].setVisible(false);
      }
      this.goalX0 = this.goalAnchorX;
      this.goalX1 = this.goalAnchorX;
      this.goalY0 = this.goalEdgeY;
      this.goalY1 = this.goalEdgeY;
      return;
    }
    const pad = 5;
    const gap = 3;
    this.goalHeader.setText(t(lines.length > 1 ? 'goal.header.other' : 'goal.header.one'));
    let maxW = this.goalHeader.width;
    let highlight = false;
    for (let i = 0; i < this.goalTexts.length; i++) {
      const tx = this.goalTexts[i];
      const ic = this.goalIcons[i];
      const l = lines[i];
      if (!l) {
        tx.setVisible(false);
        ic.setVisible(false);
        continue;
      }
      if (l.highlight) highlight = true;
      tx.setText(goalLineText(l));
      tx.setColor(l.highlight ? '#ffe08a' : l.done ? '#8dffa8' : '#ffffff');
      tx.setVisible(vis);
      ic.setFrame(l.done || l.highlight ? 'ui_check' : 'ui_cross').setVisible(vis);
      maxW = Math.max(maxW, this.goalIconCol + tx.width);
    }
    const rightCorner = this.anchor.goalAlignX === 'right';
    const x0 = rightCorner ? this.goalAnchorX - maxW : this.goalAnchorX;
    // hauteur du bloc (en-tête + lignes), puis son bord haut : l'arête haute (rangée du haut) ou l'arête basse moins la hauteur (rangée du bas)
    let hh = pad + this.goalHeader.height + gap;
    for (let i = 0; i < this.goalTexts.length; i++) if (lines[i]) hh += this.goalTexts[i].height + gap;
    const h = hh - gap + pad;
    const top = this.anchor.goalAlignY === 'top' ? this.goalEdgeY : this.goalEdgeY - h;
    let y = top + pad;
    this.goalHeader.setPosition(x0, y);
    y += this.goalHeader.height + gap;
    for (let i = 0; i < this.goalTexts.length; i++) {
      const tx = this.goalTexts[i];
      if (!lines[i]) continue;
      tx.setPosition(x0 + this.goalIconCol, y);
      this.goalIcons[i].setPosition(x0, y + 1);
      y += tx.height + gap;
    }
    this.goalBg.setPosition(x0 - pad, top);
    this.goalBg.setSize(maxW + 2 * pad, h);
    this.goalBg.setStrokeStyle(2, highlight ? 0x8dffa8 : 0xf0e2b0, highlight ? 0.9 : 0.7);
    this.goalX0 = x0 - pad;
    this.goalX1 = rightCorner ? this.goalAnchorX : x0 + maxW + pad; // coin droit : l'ancre (comme avant) ; coin gauche : le vrai bord droit du fond
    this.goalY0 = top;
    this.goalY1 = top + h;
  }

  /** Décale les bandeaux sablier/lanterne pour que leur bord haut soit à `top` (écran). */
  private applyPuzTop(top: number): void {
    const dy = top - this.puzTop;
    if (dy === 0) return;
    this.puzTop = top;
    for (const o of [this.puzBg, this.hgIcon, this.hgBarBg, this.hgBarFill, this.hgText]) o.setY(o.y + dy);
  }

  /** Décalage horizontal (px) d'un bandeau de largeur `pw` : nul quand il est collé à droite ; collé à gauche (colonne droite), son bord gauche touche la marge de la vue. */
  private puzShift(pw: number): number {
    return this.anchor.goalAlignX === 'left' ? this.vp.x + HUD_MARGIN - 4 + pw - this.puzBase.bg : 0;
  }

  /** Place horizontalement le bandeau du sablier (fond de largeur `pw`). Sans effet quand le coin est à droite (positions de construction). */
  private placeHourglassX(pw: number): void {
    if (this.anchor.goalAlignX === 'right') return;
    const s = this.puzShift(pw);
    const b = this.puzBase;
    this.puzBg.setX(b.bg + s);
    this.hgIcon.setX(b.hgIcon + s);
    this.hgBarBg.setX(b.hgBar - 1 + s);
    this.hgBarFill.setX(b.hgBar + s);
    this.hgText.setX(b.hgText + s);
  }

  /** Sablier (temps de sable restant) et lanterne (porteur) : bandeaux de la vue, rafraîchis à ~16 Hz. */
  private refreshPuzzles(p: PlayerState, a: PlayerHudUpdate): void {
    const { state, room } = a;
    const hg = activeHourglass(state, room);
    const showHg = hg !== null && p.status === 'alive';
    if (showHg !== this.hgShown) {
      this.hgShown = showHg;
      for (const o of [this.hgIcon, this.hgBarBg, this.hgBarFill, this.hgText]) o.setVisible(showHg);
      this.hgSig = '';
    }
    const info = lanternHudInfo(lanternBearers(state, room), p.id);
    const showLan = info !== null && p.status === 'alive';
    // rangée du bas : les bandeaux sont posés AU-DESSUS du bloc d'objectif (ou de l'arête basse) ; leur bord haut dépend de ce qui est affiché (le haut est traité par `refreshGoals`)
    if (this.anchor.goalAlignY === 'bottom') {
      const bottomVisual = this.goalShown ? this.goalY0 - 8 : this.goalEdgeY;
      const extent = showLan ? (showHg ? 46 : 0) + (this.lanH - 4) : showHg ? 36 : 0; // bord bas visuel des bandeaux sous `puzTop` : sablier 36, lanterne 28 (plus si son texte passe à la ligne), les deux 46 + 28
      this.applyPuzTop(bottomVisual - extent);
    }
    let rowBottom = this.puzTop;
    let any = false;
    if (showHg && hg) {
      any = true;
      const s = hg.status;
      this.hgRatio = s.ratio;
      this.hgLevel = s.level;
      const f = hourglassFrame(s.ratio);
      if (f !== this.hgFrame) {
        this.hgFrame = f;
        this.hgIcon.setFrame(f);
      }
      const sig = s.level === 'empty' ? 'e' : `s${s.seconds}`;
      if (sig !== this.hgSig) {
        this.hgSig = sig;
        this.hgText.setText(s.level === 'empty' ? t('hud.hourglass.empty') : t('hud.hourglass.sand', { seconds: s.seconds }));
        this.hgBarFill.setFillStyle(hourglassBarColor(s.level), 1);
        this.hgW = -1;
        const w = Math.max(this.hgBarW + 38, this.hgText.width + 44);
        this.puzBg.setSize(w + 8, 32 + 8);
        this.placeHourglassX(w + 8);
      }
      const bw = hourglassBarWidth(s.ratio, this.hgBarW);
      if (bw !== this.hgW) {
        this.hgW = bw;
        this.hgBarFill.setSize(Math.max(0.001, bw), 8);
        this.hgBarFill.setVisible(bw > 0);
      }
      rowBottom = this.puzTop + 40;
    }
    this.puzBg.setVisible(any);

    if (showLan !== this.lanShown) {
      this.lanShown = showLan;
      this.lanIcon.setVisible(showLan);
      this.lanText.setVisible(showLan);
      this.lanBg.setVisible(showLan);
      this.lanSig = '';
    }
    if (showLan && info) {
      const sig = `${info.isBearer ? 'b' : 'f'}${info.bearerId}`;
      const y0 = any ? rowBottom + 6 : this.puzTop;
      if (sig !== this.lanSig || this.lanY0 !== y0) {
        this.lanSig = sig;
        this.lanY0 = y0;
        const bearer = state.players[info.bearerId];
        const name = bearer ? t(CHARACTERS[bearer.characterId].nameKey) : '';
        this.lanText.setText(info.isBearer ? t('hud.lantern.bearer') : t('hud.lantern.follow', { name }));
        this.lanText.setColor(info.isBearer ? '#ffe9a8' : hex(PLAYER_COLORS[info.bearerId] ?? 0xffffff));
        // le texte est replié à la largeur disponible (il ne recouvre pas le bloc principal) : le fond grandit avec le nombre de lignes, icône et texte restent centrés dedans
        const h = Math.max(32, Math.ceil(this.lanText.height) + 8);
        this.lanH = h;
        const dy = (h - 32) / 2;
        this.lanIcon.setY(y0 + dy);
        this.lanText.setY(y0 + 12 + dy);
        const w = this.lanText.width + 24 + 18;
        const sx = this.anchor.goalAlignX === 'right' ? 0 : this.puzShift(w);
        this.lanBg.setPosition(this.puzBase.bg + sx, y0 - 4).setSize(w, h);
        if (sx !== 0) {
          this.lanIcon.setX(this.puzBase.lanIcon + sx);
          this.lanText.setX(this.puzBase.lanText + sx);
        }
      }
      const lf = lanternFrame(a.timeMs);
      if (lf !== this.lanFrame) {
        this.lanFrame = lf;
        this.lanIcon.setFrame(lf);
      }
    }
  }

  /** Clignotement du bandeau de sablier quand il est presque vide / vide (à chaque frame : seulement l'opacité). */
  private blinkHourglass(timeMs: number): void {
    if (!this.hgShown) return;
    const al = hourglassBlinkAlpha(this.hgLevel, timeMs);
    this.hgIcon.setAlpha(al);
    this.hgBarFill.setAlpha(al);
    this.hgText.setAlpha(this.hgLevel === 'ok' ? 1 : 0.6 + 0.4 * al);
  }

  /** Jauge du spécial : remplissage, pulsation « PRÊT », flash au retour de la charge, texte (clé i18n). */
  private updateSpecial(p: PlayerState, a: PlayerHudUpdate): void {
    const st = specialStatus(p);
    if (!st.has) return;
    const vis = p.status !== 'down';
    this.spIcon.setVisible(vis);
    this.spBarBg.setVisible(vis);
    this.spBarFill.setVisible(vis);
    this.spText.setVisible(vis);
    if (!vis) return;
    if (st.ready && !this.spReadyPrev) this.spFlashMs = Math.max(this.spFlashMs, 650);
    this.spReadyPrev = st.ready;
    if (this.spFlashMs > 0) this.spFlashMs = Math.max(0, this.spFlashMs - a.dtMs);
    const flashing = this.spFlashMs > 0 && Math.floor(this.spFlashMs / 90) % 2 === 0;
    const pulse = specialPulse(a.timeMs);
    this.spBarFill.setSize(Math.max(1, Math.round(this.spBarW * st.ratio)), this.spBarFill.height);
    if (st.ready) {
      this.spBarFill.setFillStyle(flashing ? 0xffffff : mixHex(SPECIAL_READY_COLOR, 0xffffff, pulse * 0.7), 1);
      this.spBarBg.setStrokeStyle(2, mixHex(SPECIAL_READY_COLOR, 0xffffff, pulse), 1);
      this.spIcon.clearTint();
      this.spIcon.setAlpha(0.75 + 0.25 * pulse);
      if (flashing) this.spIcon.setTintFill(0xffffff);
    } else {
      this.spBarFill.setFillStyle(this.color, 1);
      this.spBarBg.setStrokeStyle(0, 0x000000, 0);
      this.spIcon.setTint(SPECIAL_CHARGING_TINT);
      this.spIcon.setAlpha(0.8);
    }
    // texte : seulement quand il change (re-rasterisation coûteuse) ; rappel du bouton relu toutes les secondes
    this.spHintAccumMs += a.dtMs;
    if (this.spHintAccumMs >= 1000) {
      this.spHintAccumMs = 0;
      this.spHint = this.env.specialHint ? this.env.specialHint(this.playerId) : '';
    }
    if (!this.spHint) this.spHint = specialHintLabel(undefined, undefined);
    const sig = st.ready ? `r|${this.spHint}` : `w|${st.secondsLeft}`;
    if (sig !== this.spSig) {
      this.spSig = sig;
      this.spText.setText(st.ready ? `${t('specialhud.ready')} [${this.spHint}]` : `${this.spName} ${t('specialhud.wait', { seconds: st.secondsLeft })}`);
      this.spText.setColor(st.ready ? hex(SPECIAL_READY_COLOR) : '#c8cde0');
    }
  }

  private updateArrows(state: GameState, a: PlayerHudUpdate): void {
    const { ctx } = this.env;
    const { x: vx, y: vy, w: vw, h: vh } = this.vp;
    const me = state.players[this.playerId];
    let n = 0;
    if (me) {
      for (let i = 0; i < state.players.length && n < this.arrows.length; i++) {
        const q = state.players[i];
        if (q.id === this.playerId || q.status !== 'down') continue;
        const e = edgeIndicator((q.pos.x - a.camCenter.x) * ctx.zoom, (q.pos.y - a.camCenter.y) * ctx.zoom, vw, vh, 22);
        if (!e.visible) continue;
        const arrow = this.arrows[n++];
        arrow.setVisible(true);
        arrow.setPosition(vx + e.x, vy + e.y);
        arrow.setRotation(e.angle - Math.PI / 2);
        arrow.setTint(PLAYER_COLORS[q.id]);
      }
    }
    for (; n < this.arrows.length; n++) this.arrows[n].setVisible(false);

    // flèches vers les derniers ennemis (≤ ENEMY_ARROW_MAX restants), seulement s'ils sont hors champ
    let k = 0;
    if (me && this.enemyLeft !== null && this.enemyLeft <= ENEMY_ARROW_MAX) {
      const targets = nearestEnemyPositions(state, a.camCenter, this.enemyArrows.length);
      for (let i = 0; i < targets.length && k < this.enemyArrows.length; i++) {
        const e = edgeIndicator((targets[i].x - a.camCenter.x) * ctx.zoom, (targets[i].y - a.camCenter.y) * ctx.zoom, vw, vh, 22);
        if (!e.visible) continue;
        const arrow = this.enemyArrows[k++];
        arrow.setVisible(true);
        arrow.setPosition(vx + e.x, vy + e.y);
        arrow.setRotation(e.angle - Math.PI / 2);
      }
    }
    for (; k < this.enemyArrows.length; k++) this.enemyArrows[k].setVisible(false);
  }

  /** Indicateurs d'appel de bord : s'écartent des flèches (alliés à terre, derniers ennemis) déjà placées ce frame. */
  private updateCallHud(state: GameState, a: PlayerHudUpdate): void {
    let n = this.collectEdgeAnchors(this.arrows, 0);
    n = this.collectEdgeAnchors(this.enemyArrows, n);
    this.callHud.update(state, this.playerId, a.camCenter, this.edgeAnchors, n);
  }

  /** Ajoute (repère de la vue) les centres des flèches visibles de `list` à `edgeAnchors` à partir de l'indice `n` ; retourne le nouveau compte. */
  private collectEdgeAnchors(list: readonly Img[], n: number): number {
    for (let i = 0; i < list.length && n < this.edgeAnchors.length; i++) {
      const arrow = list[i];
      if (!arrow.visible) continue;
      this.edgeAnchors[n].x = arrow.x - this.vp.x;
      this.edgeAnchors[n].y = arrow.y - this.vp.y;
      n++;
    }
    return n;
  }

  destroy(): void {
    this.callHud.destroy();
    const all: Phaser.GameObjects.GameObject[] = [
      this.frameGfx, this.name, this.hp, ...this.hearts, ...this.keyIcons, this.objHeader, ...this.objIcons, ...this.objTexts, this.objBg,
      this.promptBg, this.promptText, this.signBg, this.signText, this.downOverlay, this.downIcon, this.downTitle, this.downSub,
      this.barBg, this.barFill, this.toastBg, this.toastText, ...this.arrows, ...this.enemyArrows, this.goalBg, this.goalHeader, ...this.goalIcons, ...this.goalTexts, this.torchIcon, this.torchBarBg, this.torchBarFill, this.spIcon, this.spBarBg, this.spBarFill, this.spText,
      this.puzBg, this.hgIcon, this.hgBarBg, this.hgBarFill, this.hgText, this.lanBg, this.lanIcon, this.lanText,
      ...this.gearBgs, ...this.gearIcons, ...this.gearPips.flat(), ...this.buffIcons, ...this.buffTexts, this.buffRing,
      ...(this.heartSlotBg ? [this.heartSlotBg] : []), ...(this.heartSlotIcon ? [this.heartSlotIcon] : []), ...(this.heartSlotHint ? [this.heartSlotHint] : []),
    ];
    for (const o of all) o.destroy();
    this.heartSlotBg = null;
    this.blockObjs.length = 0;
    this.heartSlotIcon = null;
    this.heartSlotHint = null;
    this.gearBgs.length = 0;
    this.gearIcons.length = 0;
    this.gearPips.length = 0;
    this.buffIcons.length = 0;
    this.buffTexts.length = 0;
    this.hearts.length = 0;
    this.keyIcons.length = 0;
    this.objIcons.length = 0;
    this.objTexts.length = 0;
    this.arrows.length = 0;
    this.enemyArrows.length = 0;
    this.goalIcons.length = 0;
    this.goalTexts.length = 0;
  }
}

// ───────────────────────────── Panneau d'équipe (3 joueurs) ─────────────────────────────

interface TeamRow {
  spIcon: Img;
  spBg: Rect;
  spFill: Rect;
  spW: number;
  /** Mini jauge de torche (salles sombres). */
  tIcon: Img;
  tBg: Rect;
  tFill: Rect;
  tW: number;
  tShown: boolean;
  tLvl: TorchLevel;
  tW0: number;
  tFrame: string;
  swatch: Rect;
  name: Text;
  state: Text;
  hearts: Img[];
  /** Mini emplacement cœur (option `HudEnv.heartSlot`) : à droite de la ligne des cœurs. */
  slot: Img | null;
  slotSig: string;
  keys: Img[];
  obj: Text;
  frames: string[];
  sig: string;
}

/** Marge (px) entre la zone réservée à la carte et la première ligne du panneau d'équipe. */
export const TEAM_ZONE_GAP = 6;
/** Hauteur (px) de la ligne « Équipe / salle » en bas du panneau d'équipe. */
export const TEAM_FOOTER_H = 28;

/** Panneau d'équipe : 4ᵉ quadrant quand il n'y a que 3 joueurs (PV, état, objectif, clés de chaque joueur). */
export class TeamPanelHud {
  private readonly rows: TeamRow[] = [];
  private readonly title: Text;
  private readonly bg: Rect;
  private readonly roomText: Text;
  private refreshAccum = REFRESH_MS;
  private roomSig = '';

  constructor(
    private readonly env: HudEnv,
    private readonly panel: ScreenRect,
    players: readonly PlayerState[],
  ) {
    const { ctx } = env;
    const { x, y, w, h } = panel;
    this.bg = hudRect(ctx, x + w / 2, y + h / 2, w, h, 0x14121f, 1, HUD_DEPTH.bg - 1);
    // Le coin haut-gauche de ce quadrant touche le centre de l'écran, où se trouve la carte (`mapZone`) : les lignes des joueurs commencent SOUS la zone réservée, et le titre / la salle
    // passent sur le bord BAS (extérieur) du panneau. Les textes à droite (état, jauges) restent contre le bord droit de l'écran.
    const zone = mapZone(env.layout);
    const rowsTop = zone !== null && rectsOverlap(zone, panel) ? Math.max(32, zone.y + zone.h - y + TEAM_ZONE_GAP) : 32;
    this.title = hudText(ctx, x + 12, y + h - 8, t('hud.team'), { size: 15, color: 0xf0e2b0, originY: 1 });
    this.roomText = hudText(ctx, x + w - 12, y + h - 9, '', { size: 12, color: 0xb8c0d8, originX: 1, originY: 1, bold: false });
    const rowH = Math.floor((h - rowsTop - TEAM_FOOTER_H) / Math.max(1, players.length));
    players.forEach((p, i) => {
      const ry = y + rowsTop + i * rowH;
      const color = PLAYER_COLORS[p.id];
      const swatch = hudRect(ctx, x + 12, ry, 6, rowH - 8, color, 1, HUD_DEPTH.content);
      swatch.setOrigin(0, 0);
      const name = hudText(ctx, x + 26, ry - 2, t(CHARACTERS[p.characterId].nameKey), { size: 15, color });
      const state = hudText(ctx, x + w - 12, ry - 1, '', { size: 13, originX: 1, color: 0xffffff });
      const hearts: Img[] = [];
      const n = heartCount(p.maxHp);
      for (let k = 0; k < n; k++) hearts.push(hudIcon(ctx, x + 26 + k * 13, ry + 20, 'ui_heart_full', 1.5));
      const slot = env.heartSlot === true ? hudIcon(ctx, x + 26 + n * 13 + 6, ry + 20, 'ui_heart_full', 1.5).setTint(heartSlotView(undefined).tint ?? 0xffffff).setAlpha(heartSlotView(undefined).alpha) : null;
      const keys: Img[] = [];
      for (let k = 0; k < 3; k++) {
        const ic = hudIcon(ctx, x + 26 + k * 14, ry + 38, 'ui_key_0', 1.5);
        ic.setVisible(false);
        keys.push(ic);
      }
      const obj = hudText(ctx, x + 26 + 3 * 14 + 4, ry + 36, '', { size: 12, bold: false, wrap: w - 190 });
      // mini jauge de spécial (à droite de la ligne des cœurs)
      const spW = 64;
      const spX = x + w - 12 - spW;
      const spIcon = hudIcon(ctx, spX - 16, ry + 17, 'ui_special', 1.5);
      const spBg = hudRect(ctx, spX - 1, ry + 23, spW + 2, 8, 0x0b0912, 0.85);
      spBg.setOrigin(0, 0.5);
      const spFill = hudRect(ctx, spX, ry + 23, 1, 6, color, 1, HUD_DEPTH.content);
      spFill.setOrigin(0, 0.5);
      const hasSp = !!CHARACTERS[p.characterId].special;
      for (const o of [spIcon, spBg, spFill]) o.setVisible(hasSp);
      // mini jauge de torche (ligne des clés, à droite) : visible seulement dans une salle sombre
      const tW = spW;
      const tIcon = hudIcon(ctx, spX - 16, ry + 36, torchIconFrame(1), 1.5);
      const tBg = hudRect(ctx, spX - 1, ry + 42, tW + 2, 8, 0x0b0912, 0.85);
      tBg.setOrigin(0, 0.5);
      const tFill = hudRect(ctx, spX, ry + 42, tW, 6, torchBarColor('full'), 1, HUD_DEPTH.content);
      tFill.setOrigin(0, 0.5);
      for (const o of [tIcon, tBg, tFill]) o.setVisible(false);
      this.rows.push({ spIcon, spBg, spFill, spW, tIcon, tBg, tFill, tW, tShown: false, tLvl: 'full', tW0: -1, tFrame: '', swatch, name, state, hearts, slot, slotSig: '', keys, obj, frames: hearts.map(() => 'ui_heart_full'), sig: '' });
    });
  }

  /** Rectangles écran (lecture seule) des textes et icônes du panneau (hors fond plein) : voir `PlayerHud.permanentBounds`. */
  permanentBounds(): ScreenBounds[] {
    const out: ScreenBounds[] = [screenBoundsOf(this.title), screenBoundsOf(this.roomText)];
    for (const r of this.rows) {
      const all: (Text | Img | Rect)[] = [r.swatch, r.name, r.state, ...r.hearts, ...r.keys, r.obj, r.spIcon, r.spBg, r.spFill, r.tIcon, r.tBg, r.tFill];
      if (r.slot) all.push(r.slot);
      for (const o of all) if (o.visible && hasArea(o)) out.push(screenBoundsOf(o));
    }
    return out;
  }

  retranslate(players: readonly PlayerState[]): void {
    this.title.setText(t('hud.team'));
    players.forEach((p, i) => this.rows[i]?.name.setText(t(CHARACTERS[p.characterId].nameKey)));
    for (const r of this.rows) r.sig = '';
    this.roomSig = '';
    this.refreshAccum = REFRESH_MS;
  }

  update(state: GameState, room: RoomDef, dtMs: number): void {
    this.refreshAccum += dtMs;
    if (this.refreshAccum < REFRESH_MS) return;
    this.refreshAccum = 0;
    const { level } = this.env;
    const idx = roomIndexOf(level, room.id);
    const roomStr = `${t(room.nameKey)} (${t('hud.room.number', { n: idx + 1, total: level.rooms.length })})`;
    if (roomStr !== this.roomSig) {
      this.roomSig = roomStr;
      this.roomText.setText(roomStr);
    }
    for (let i = 0; i < this.rows.length; i++) {
      const p = state.players[i];
      const row = this.rows[i];
      if (!p) continue;
      for (let k = 0; k < row.hearts.length; k++) {
        const f = heartFrame(k, Math.max(0, p.hp), HP_PER_HEART);
        if (f !== row.frames[k]) {
          row.hearts[k].setFrame(f);
          row.frames[k] = f;
        }
      }
      if (row.slot) {
        const hSig = heartSlotSignature(p.heart);
        if (hSig !== row.slotSig) {
          row.slotSig = hSig;
          const v = heartSlotView(p.heart);
          row.slot.setFrame(v.frame).setAlpha(v.alpha);
          if (v.tint === null) row.slot.clearTint();
          else row.slot.setTint(v.tint);
        }
      }
      const sp = specialStatus(p);
      if (sp.has) {
        row.spFill.setSize(Math.max(1, Math.round(row.spW * sp.ratio)), 6);
        row.spFill.setFillStyle(sp.ready ? mixHex(SPECIAL_READY_COLOR, 0xffffff, specialPulse(state.timeMs) * 0.6) : PLAYER_COLORS[p.id], 1);
        row.spIcon.setTint(sp.ready ? 0xffffff : SPECIAL_CHARGING_TINT);
        if (sp.ready) row.spIcon.clearTint();
      }
      this.updateTorchRow(row, p, room, state.timeMs);
      const status = p.status === 'down' ? t('hud.down') : `${t('hud.hp')} ${Math.max(0, Math.ceil(p.hp))}/${p.maxHp}`;
      setTextIfChanged(row.state, status);
      row.state.setColor(p.status === 'down' ? '#ff6a6a' : '#ffffff');
      const keySlots: number[] = [];
      for (const id of p.keys) {
        const s = keyOwnerSlot(level, id);
        if (s !== undefined) keySlots.push(s);
      }
      for (let k = 0; k < row.keys.length; k++) {
        if (k < keySlots.length) row.keys[k].setFrame(uiKeyFrame(keySlots[k])).setVisible(true);
        else row.keys[k].setVisible(false);
      }
      const objStr = teamObjectiveText(state, level, p.id, room);
      setTextIfChanged(row.obj, objStr);
    }
  }

  /** Mini jauge de torche d'un joueur (visible seulement dans une salle sombre). */
  private updateTorchRow(row: TeamRow, p: PlayerState, room: RoomDef, timeMs: number): void {
    const show = showTorchHud(room);
    if (show !== row.tShown) {
      row.tShown = show;
      row.tW0 = -1;
      for (const o of [row.tIcon, row.tBg, row.tFill]) o.setVisible(show);
    }
    if (!show) return;
    const lvl = torchLevel(p.torchMs);
    if (lvl !== row.tLvl) {
      row.tLvl = lvl;
      row.tFill.setFillStyle(torchBarColor(lvl), 1);
    }
    const f = torchIconFrame(torchFraction(p.torchMs));
    if (f !== row.tFrame) {
      row.tFrame = f;
      row.tIcon.setFrame(f);
    }
    const w = torchBarWidth(p.torchMs, row.tW);
    if (w !== row.tW0) {
      row.tW0 = w;
      row.tFill.setSize(Math.max(0.001, w), row.tFill.height);
      row.tFill.setVisible(w > 0);
    }
    const al = torchBlinkAlpha(lvl, timeMs);
    row.tIcon.setAlpha(al);
    row.tFill.setAlpha(al);
  }

  destroy(): void {
    this.bg.destroy();
    this.title.destroy();
    this.roomText.destroy();
    for (const r of this.rows) {
      r.swatch.destroy();
      r.name.destroy();
      r.state.destroy();
      for (const h of r.hearts) h.destroy();
      r.slot?.destroy();
      for (const k of r.keys) k.destroy();
      r.obj.destroy();
      r.spIcon.destroy();
      r.spBg.destroy();
      r.spFill.destroy();
      r.tIcon.destroy();
      r.tBg.destroy();
      r.tFill.destroy();
    }
    this.rows.length = 0;
  }
}

// ───────────────────────────── Séparateurs ─────────────────────────────

/** Dessine les séparateurs nets de 4 px entre les vues (une seule fois, caméra d'interface). */
export function createSeparators(ctx: ViewContext, layout: SplitLayout): Phaser.GameObjects.Graphics {
  const g = ctx.scene.add.graphics();
  g.setDepth(HUD_DEPTH.bg + 5);
  ctx.rig.registerHud(g);
  g.fillStyle(SEPARATOR_COLOR, 1);
  for (const s of layout.separators) g.fillRect(s.x, s.y, s.w, s.h);
  return g;
}
