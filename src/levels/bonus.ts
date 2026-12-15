/**
 * Niveau BONUS — « La Quête de Clairval » (id `bonus`, thème variable par salle, ≈ 15-20 min). HORS CAMPAGNE : jamais dans
 * `LEVELS` (voir index.ts), joué via le menu « Aventure bonus » ou `?bonus=1` (`session.bonus`), sans sauvegarde.
 *
 * Mini-Zelda : une QUÊTE en pleine lumière — village, champs, forêt, rivière, hameau, puis le vieux château de Valombre où
 * les pillards ont caché le Sceau de Clairval. PNJ (`RoomDef.npcs`) dans les villages : approchez-vous, appuyez sur Action pour
 * faire avancer leur dialogue. La COOPÉRATION reste la clé : portes à plaques simultanées, leviers à fenêtre, bloc à deux,
 * clé personnelle, pont de lumière porté par un héros, statues jumelles.
 *
 * Rythme (12 salles, plus grandes que celles de la campagne) :
 *  1. `village`        Clairval (dawn)          PNJ : Mara (la quête), Tok, Léa — levier qui ouvre la porte est, slimes
 *  2. `fields`         Les Champs de Clairval   2 plaques simultanées (la 2ᵉ à partir de 2 joueurs) → porte est
 *  3. `forest_edge`   Lisière (grove)          énigme de runes (vue d'un seul héros) → porte est
 *  4. `forest`         La Forêt Sombre (grove, dark)  clé personnelle (slot 2) + porte à clé, braseros, objectif de chasse
 *  5. `deep_grove`     Le Cœur de la Forêt      bloc 2×2 à pousser à deux sur son réceptacle → porte est
 *  6. `river`          La Rivière aux Âmes      pont de lumière porté par le héros du slot 1, ennemis sur la rive est
 *  7. `hamlet`         Le Hameau (dawn)         PNJ : Bram le garde, Ose — 2 leviers à fenêtre simultanés → porte est
 *  8. `castle_court`   La Cour de Valombre (citadel)  3 plaques de couleur simultanées → grande porte est
 *  9. `castle_hall`    Le Grand Hall            statues jumelles → porte est
 * 10. `cellar`         Les Caves                DEMI-BOSS : spectre (`wraith`), salle de boss pure, cristaux de soin
 * 11. `tower`          La Tour de Garde         3 leviers à fenêtre en relais (la cadence) → porte est
 * 12. `throne`         Le Donjon (citadel, final scellé)  BOSS : golem de pierre (`golem`) + sbires, cristaux de soin
 *
 * Coop adaptative (1 à 4 joueurs) : mêmes règles que la campagne (plaques/leviers de couleur `minPlayers = slot + 1`, bloc plafonné,
 * fenêtre × ceil(leviers/n), ennemis `minPlayers` selon les joueurs, jamais la difficulté). Objectifs personnels (un par slot) :
 *  - slot 0 (bleu)   `gate`  : mécanisme — ouvrir la porte du village ;
 *  - slot 1 (rouge)  `runes` : mécanisme — résoudre l'énigme de runes de la lisière ;
 *  - slot 2 (vert)  `hunt`  : kills — 6 ennemis vaincus dans la forêt ;
 *  - slot 3 (jaune) `seal`  : mécanisme — poser le bloc du cœur de la forêt sur son réceptacle.
 *
 * Toutes les chaînes affichées sont des clés i18n (parts `src/i18n/parts/bonus.{fr,en}.json`).
 */

import type {
  DecorDef,
  DialogueLine,
  EnemyKind,
  EnemySpawnDef,
  LevelDef,
  MechanismDef,
  NpcDef,
  ObjectiveDef,
  RoomDef,
  SignDef,
  TileRect,
  TileXY,
} from '../core/types';

/** Graine fixe du niveau bonus (déterminisme des simulations). */
export const BONUS_SEED = 0xb055;

/** Id du niveau bonus (hors campagne). */
export const BONUS_LEVEL_ID = 'bonus';

// ───────────────────────────── Aides de construction ─────────────────────────────

function rect(x: number, y: number, w: number, h: number): TileRect {
  return { x, y, w, h };
}

/** Constructeur de grille : plein de murs, on creuse. Déterministe. */
class LayoutBuilder {
  private readonly cells: string[][];

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.cells = Array.from({ length: height }, () => Array.from({ length: width }, () => '#'));
  }

  private paint(x: number, y: number, w: number, h: number, glyph: string): this {
    for (let yy = y; yy < y + h; yy++) {
      for (let xx = x; xx < x + w; xx++) {
        if (yy >= 0 && yy < this.height && xx >= 0 && xx < this.width) this.cells[yy][xx] = glyph;
      }
    }
    return this;
  }

  floor(x: number, y: number, w: number, h: number): this {
    return this.paint(x, y, w, h, '.');
  }

  pit(x: number, y: number, w: number, h: number): this {
    return this.paint(x, y, w, h, '~');
  }

  pillar(...tiles: TileXY[]): this {
    for (const [x, y] of tiles) this.paint(x, y, 1, 1, 'o');
    return this;
  }

  rows(): string[] {
    return this.cells.map((row, y) => row.map((c, x) => (c === '.' && (x * 3 + y * 5) % 7 === 0 ? ',' : c)).join(''));
  }
}

/** Quatre spawns groupés (carré 2×2) de coin haut-gauche (x, y). */
function spawns(x: number, y: number): TileXY[] {
  return [
    [x, y],
    [x + 1, y],
    [x, y + 1],
    [x + 1, y + 1],
  ];
}

/** Tuiles d'une porte de coin haut-gauche (x, y). */
function doorTiles(x: number, y: number, w = 2, h = 2): TileXY[] {
  const out: TileXY[] = [];
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) out.push([xx, yy]);
  return out;
}

function roomKeys(id: string): { nameKey: string; introHintKey: string } {
  return { nameKey: `room.bonus.${id}.name`, introHintKey: `hintroom.bonus.${id}` };
}

function mechLabel(room: string, id: string): string {
  return `mech.bonus.${room}.${id}`;
}

/** Torches / bannières accrochées au mur nord d'une zone (retenues seulement si c'est un mur). */
function wallDecor(rows: readonly string[], type: 'torch' | 'banner', area: TileRect, step: number): DecorDef[] {
  const y = area.y - 1;
  const out: DecorDef[] = [];
  for (let x = area.x + 3; x < area.x + area.w; x += step) {
    if (rows[y]?.[x] === '#') out.push({ type, tile: [x, y] });
  }
  return out;
}

// ───────────────────────────── Salle 1 : Clairval ─────────────────────────────
//
// 48×26 (dawn). Le village de Clairval : Mara donne la quête (le Sceau volé par des pillards partis vers le château de Valombre).
// Un levier verrouillant au nord-ouest ouvre la porte est ; quelques slimes rôdent. Objectif du héros bleu : cette porte.

const village: RoomDef = (() => {
  const b = new LayoutBuilder(48, 26).floor(2, 2, 42, 22).floor(44, 12, 2, 2).floor(46, 10, 2, 6);
  b.pillar([20, 6], [30, 20], [12, 14]);
  const rows = b.rows();
  const npcs: NpcDef[] = [
    {
      id: 'mara',
      tile: [8, 5],
      kind: 'elder',
      nameKey: 'speaker.mara',
      lines: ['npc.bonus.mara.1', 'npc.bonus.mara.2', 'npc.bonus.mara.3', 'npc.bonus.mara.4'],
    },
    { id: 'tok', tile: [14, 9], kind: 'villager', nameKey: 'speaker.tok', lines: ['npc.bonus.tok.1', 'npc.bonus.tok.2'] },
    { id: 'lea', tile: [11, 18], kind: 'villager', nameKey: 'speaker.lea', lines: ['npc.bonus.lea.1', 'npc.bonus.lea.2'] },
  ];
  return {
    id: 'village',
    ...roomKeys('village'),
    theme: 'dawn',
    layout: rows,
    playerSpawns: spawns(4, 20),
    enemies: [
      { kind: 'slime', tile: [24, 8] },
      { kind: 'slime', tile: [36, 18] },
      { kind: 'slime', tile: [28, 14], minPlayers: 2 },
      { kind: 'bat', tile: [18, 20], minPlayers: 3 },
      { kind: 'bat', tile: [40, 6], minPlayers: 4 },
    ],
    mechanisms: [
      { id: 'gateLever', type: 'lever', tile: [5, 4], labelKey: mechLabel('village', 'gateLever') },
      { id: 'villageGate', type: 'door', tiles: doorTiles(44, 12), requires: ['gateLever'], labelKey: mechLabel('village', 'villageGate') },
    ],
    npcs,
    signs: [{ id: 'village.quest', tile: [6, 7], textKey: 'sign.bonus.village.quest' }],
    decor: [
      ...wallDecor(rows, 'torch', rect(2, 2, 42, 22), 9),
      { type: 'crate', tile: [40, 4] },
      { type: 'crate', tile: [41, 4] },
      { type: 'plant', tile: [24, 22] },
      { type: 'plant', tile: [34, 4] },
      { type: 'banner', tile: [2, 1] },
    ],
    exit: { rect: rect(46, 10, 2, 6), requires: ['villageGate', 'clear'] },
  };
})();

// ───────────────────────────── Salle 2 : Les Champs de Clairval ─────────────────────────────
//
// 60×32 (dawn). Champs et épouvantails : DEUX plaques doivent être tenues EN MÊME TEMPS (la plaque B n'existe qu'à 2+ joueurs ;
// en solo seule la plaque A compte). Porte est. Sortie est après la porte et le nettoyage.

const fields: RoomDef = (() => {
  const b = new LayoutBuilder(60, 32).floor(2, 2, 54, 28).floor(56, 14, 2, 4).floor(58, 12, 2, 8);
  b.pillar([14, 8], [14, 24], [30, 16], [44, 8], [44, 24], [22, 16]);
  const rows = b.rows();
  return {
    id: 'fields',
    ...roomKeys('fields'),
    theme: 'dawn',
    layout: rows,
    playerSpawns: spawns(4, 15),
    enemies: [
      { kind: 'slime', tile: [18, 6] },
      { kind: 'slime', tile: [26, 26] },
      { kind: 'slime', tile: [38, 12] },
      { kind: 'skeleton', tile: [48, 20] },
      { kind: 'slime', tile: [12, 20], minPlayers: 2 },
      { kind: 'skeleton', tile: [34, 8], minPlayers: 2 },
      { kind: 'bat', tile: [50, 6], minPlayers: 3 },
      { kind: 'skeleton', tile: [20, 14], minPlayers: 4 },
    ],
    mechanisms: [
      { id: 'fieldPlateA', type: 'plate', tile: [10, 6], colorSlot: 0, labelKey: mechLabel('fields', 'fieldPlateA') },
      { id: 'fieldPlateB', type: 'plate', tile: [46, 26], colorSlot: 1, minPlayers: 2, labelKey: mechLabel('fields', 'fieldPlateB') },
      {
        id: 'fieldsDoor',
        type: 'door',
        tiles: doorTiles(56, 14),
        requires: ['fieldPlateA', 'fieldPlateB'],
        labelKey: mechLabel('fields', 'fieldsDoor'),
      },
    ],
    signs: [{ id: 'fields.plates', tile: [40, 24], textKey: 'sign.bonus.fields.plates' }],
    decor: [
      ...wallDecor(rows, 'torch', rect(2, 2, 54, 28), 12),
      { type: 'crate', tile: [30, 15] },
      { type: 'plant', tile: [8, 28] },
      { type: 'plant', tile: [52, 4] },
      { type: 'bones', tile: [36, 22] },
    ],
    exit: { rect: rect(58, 12, 2, 8), requires: ['fieldsDoor', 'clear'] },
  };
})();

// ───────────────────────────── Salle 3 : La Lisière ─────────────────────────────
//
// 44×28 (grove). Énigme de runes à vision partagée : seul le héros du slot 0 voit la séquence (soleil, lune, étoile) ; les autres
// actionnent les piédestaux dans l'ordre annoncé. Porte est. Objectif du héros rouge : cette énigme.

const forestEdge: RoomDef = (() => {
  const b = new LayoutBuilder(44, 28).floor(2, 2, 38, 24).floor(40, 12, 2, 4).floor(42, 10, 2, 8);
  b.pillar([10, 20], [24, 6], [32, 18]);
  const rows = b.rows();
  return {
    id: 'forest_edge',
    ...roomKeys('forest_edge'),
    theme: 'grove',
    layout: rows,
    playerSpawns: spawns(4, 13),
    enemies: [
      { kind: 'bat', tile: [16, 6] },
      { kind: 'spider', tile: [28, 22] },
      { kind: 'bat', tile: [34, 8], minPlayers: 2 },
      { kind: 'spider', tile: [12, 18], minPlayers: 3 },
      { kind: 'slime', tile: [30, 14], minPlayers: 4 },
    ],
    mechanisms: [
      {
        id: 'edgeRunes',
        type: 'runePuzzle',
        displayTile: [6, 4],
        visibleToSlot: 0,
        sequence: ['sun', 'moon', 'star'],
        pedestals: [
          { symbol: 'sun', tile: [16, 8] },
          { symbol: 'moon', tile: [30, 6] },
          { symbol: 'star', tile: [24, 20] },
        ],
        labelKey: mechLabel('forest_edge', 'edgeRunes'),
      },
      { id: 'edgeDoor', type: 'door', tiles: doorTiles(40, 12), requires: ['edgeRunes'], labelKey: mechLabel('forest_edge', 'edgeDoor') },
    ],
    signs: [{ id: 'forest_edge.runes', tile: [9, 6], textKey: 'sign.bonus.forest_edge.runes' }],
    decor: [...wallDecor(rows, 'torch', rect(2, 2, 38, 24), 10), { type: 'plant', tile: [36, 24] }, { type: 'bones', tile: [8, 22] }],
    exit: { rect: rect(42, 10, 2, 8), requires: ['edgeDoor', 'clear'] },
  };
})();

// ───────────────────────────── Salle 4 : La Forêt Sombre ─────────────────────────────
//
// 64×36 (grove, SOMBRE). Brasero allumé près de l'arrivée (recharge), deux braseros éteints à allumer en chemin. Clé personnelle du
// slot 2 (vert) au fond de la forêt + porte à clé à l'est. Objectif du héros vert : 6 ennemis vaincus dans la forêt.

const forest: RoomDef = (() => {
  const b = new LayoutBuilder(64, 36).floor(2, 2, 58, 32).floor(60, 16, 2, 4).floor(62, 14, 2, 8);
  b.pillar([16, 8], [16, 28], [32, 8], [32, 28], [48, 8], [48, 28], [24, 18], [40, 18]);
  const rows = b.rows();
  return {
    id: 'forest',
    ...roomKeys('forest'),
    theme: 'grove',
    layout: rows,
    playerSpawns: spawns(4, 19),
    dark: true,
    enemies: [
      { kind: 'spider', tile: [20, 6] },
      { kind: 'spider', tile: [28, 24] },
      { kind: 'bat', tile: [36, 12] },
      { kind: 'spider', tile: [44, 26] },
      { kind: 'slime', tile: [52, 10] },
      { kind: 'bat', tile: [24, 30] },
      { kind: 'spider', tile: [40, 4], minPlayers: 2 },
      { kind: 'bat', tile: [54, 24], minPlayers: 2 },
      { kind: 'slime', tile: [14, 16], minPlayers: 3 },
      { kind: 'spider', tile: [46, 30], minPlayers: 4 },
    ],
    mechanisms: [
      { id: 'forestBrazierSpawn', type: 'brazier', tile: [7, 19], lit: true, labelKey: mechLabel('forest', 'forestBrazierSpawn') },
      { id: 'forestBrazierN', type: 'brazier', tile: [32, 6], labelKey: mechLabel('forest', 'forestBrazierN') },
      { id: 'forestBrazierS', type: 'brazier', tile: [48, 30], labelKey: mechLabel('forest', 'forestBrazierS') },
      { id: 'forestKey', type: 'key', tile: [54, 5], ownerSlot: 2, doorId: 'forestDoor', labelKey: mechLabel('forest', 'forestKey') },
      {
        id: 'forestDoor',
        type: 'door',
        tiles: doorTiles(60, 16),
        requires: ['clear'],
        keyId: 'forestKey',
        labelKey: mechLabel('forest', 'forestDoor'),
      },
    ],
    signs: [{ id: 'forest.key', tile: [50, 7], textKey: 'sign.bonus.forest.key' }],
    decor: [...wallDecor(rows, 'torch', rect(2, 2, 58, 32), 8), { type: 'plant', tile: [10, 30] }, { type: 'bones', tile: [36, 20] }],
    exit: { rect: rect(62, 14, 2, 8), requires: ['forestDoor'] },
  };
})();

// ───────────────────────────── Salle 5 : Le Cœur de la Forêt ─────────────────────────────
//
// 52×30 (grove). Un bloc 2×2 à pousser À DEUX (plafonné à 1 joueur en solo) jusqu'au réceptacle au nord-est ; la porte est s'ouvre
// quand le bloc est posé. Objectif du héros jaune : ce réceptacle.

const deepGrove: RoomDef = (() => {
  const b = new LayoutBuilder(52, 30).floor(2, 2, 46, 26).floor(48, 13, 2, 4).floor(50, 11, 2, 8);
  b.pillar([12, 8], [12, 22], [28, 14], [38, 8], [38, 22]);
  const rows = b.rows();
  return {
    id: 'deep_grove',
    ...roomKeys('deep_grove'),
    theme: 'grove',
    layout: rows,
    playerSpawns: spawns(4, 14),
    enemies: [
      { kind: 'skeleton', tile: [18, 6] },
      { kind: 'spider', tile: [30, 24] },
      { kind: 'skeleton', tile: [42, 18] },
      { kind: 'bat', tile: [22, 16], minPlayers: 2 },
      { kind: 'skeleton', tile: [36, 6], minPlayers: 3 },
      { kind: 'spider', tile: [14, 26], minPlayers: 4 },
    ],
    mechanisms: [
      { id: 'groveBlock', type: 'block', tile: [8, 24], playersRequired: 2, labelKey: mechLabel('deep_grove', 'groveBlock') },
      { id: 'groveSocket', type: 'socket', tile: [42, 4], blockId: 'groveBlock', labelKey: mechLabel('deep_grove', 'groveSocket') },
      { id: 'groveDoor', type: 'door', tiles: doorTiles(48, 13), requires: ['groveSocket'], labelKey: mechLabel('deep_grove', 'groveDoor') },
    ],
    signs: [{ id: 'deep_grove.block', tile: [16, 24], textKey: 'sign.bonus.deep_grove.block' }],
    decor: [...wallDecor(rows, 'torch', rect(2, 2, 46, 26), 10), { type: 'plant', tile: [20, 8] }, { type: 'crystal', tile: [46, 26] }],
    exit: { rect: rect(50, 11, 2, 8), requires: ['groveDoor', 'clear'] },
  };
})();

// ───────────────────────────── Salle 6 : La Rivière aux Âmes ─────────────────────────────
//
// 50×26 (grove). Une bande d'abîme traverse la salle d'ouest en est ; seul le pont de lumière (héros du slot 1 porteur de lanterne)
// permet de traverser. Ennemis terrestres sur la rive est. Sortie est après le nettoyage.

const river: RoomDef = (() => {
  const b = new LayoutBuilder(50, 26).floor(2, 2, 20, 22).pit(22, 2, 10, 22).floor(22, 11, 10, 4).floor(32, 2, 14, 22).floor(46, 12, 2, 2).floor(48, 10, 2, 6);
  const bridge: TileXY[] = [];
  for (let y = 11; y <= 14; y++) for (let x = 22; x <= 31; x++) bridge.push([x, y]);
  const rows = b.rows();
  return {
    id: 'river',
    ...roomKeys('river'),
    theme: 'grove',
    layout: rows,
    playerSpawns: spawns(4, 12),
    enemies: [
      { kind: 'slime', tile: [36, 6] },
      { kind: 'skeleton', tile: [42, 18] },
      { kind: 'spider', tile: [40, 8] },
      { kind: 'slime', tile: [34, 20], minPlayers: 2 },
      { kind: 'skeleton', tile: [44, 12], minPlayers: 3 },
      { kind: 'spider', tile: [38, 22], minPlayers: 4 },
    ],
    mechanisms: [
      {
        id: 'riverBridge',
        type: 'lightBridge',
        tiles: bridge,
        lanternSlot: 1,
        radiusTiles: 3,
        labelKey: mechLabel('river', 'riverBridge'),
      },
      { id: 'riverDoor', type: 'door', tiles: doorTiles(46, 12), requires: ['clear'], labelKey: mechLabel('river', 'riverDoor') },
    ],
    signs: [{ id: 'river.bridge', tile: [18, 8], textKey: 'sign.bonus.river.bridge' }],
    decor: [...wallDecor(rows, 'torch', rect(2, 2, 20, 22), 8), { type: 'plant', tile: [36, 3] }, { type: 'bones', tile: [42, 4] }],
    exit: { rect: rect(48, 10, 2, 6), requires: ['riverDoor'] },
  };
})();

// ───────────────────────────── Salle 7 : Le Hameau ─────────────────────────────
//
// 46×26 (dawn). Le hameau voisin : Bram le garde et Ose. DEUX leviers à fenêtre (12 s, ×2 à 2+ joueurs) tenus EN MÊME TEMPS ouvrent
// la porte est. Pillards (archers, squelettes) entre les maisons.

const hamlet: RoomDef = (() => {
  const b = new LayoutBuilder(46, 26).floor(2, 2, 40, 22).floor(42, 12, 2, 2).floor(44, 10, 2, 6);
  b.pillar([20, 6], [30, 18], [12, 16]);
  const rows = b.rows();
  return {
    id: 'hamlet',
    ...roomKeys('hamlet'),
    theme: 'dawn',
    layout: rows,
    playerSpawns: spawns(4, 12),
    enemies: [
      { kind: 'archer', tile: [16, 6] },
      { kind: 'skeleton', tile: [28, 20] },
      { kind: 'archer', tile: [36, 6] },
      { kind: 'skeleton', tile: [24, 14], minPlayers: 2 },
      { kind: 'archer', tile: [10, 20], minPlayers: 3 },
      { kind: 'skeleton', tile: [38, 18], minPlayers: 4 },
    ],
    mechanisms: [
      { id: 'hamletLeverA', type: 'lever', tile: [6, 20], windowMs: 12000, labelKey: mechLabel('hamlet', 'hamletLeverA') },
      { id: 'hamletLeverB', type: 'lever', tile: [36, 4], windowMs: 12000, minPlayers: 2, labelKey: mechLabel('hamlet', 'hamletLeverB') },
      { id: 'hamletDoor', type: 'door', tiles: doorTiles(42, 12), requires: ['hamletLeverA', 'hamletLeverB'], labelKey: mechLabel('hamlet', 'hamletDoor') },
    ],
    npcs: [
      { id: 'bram', tile: [10, 5], kind: 'guard', nameKey: 'speaker.bram', lines: ['npc.bonus.bram.1', 'npc.bonus.bram.2', 'npc.bonus.bram.3'] },
      { id: 'ose', tile: [18, 17], kind: 'villager', nameKey: 'speaker.ose', lines: ['npc.bonus.ose.1', 'npc.bonus.ose.2'] },
    ],
    signs: [{ id: 'hamlet.road', tile: [30, 10], textKey: 'sign.bonus.hamlet.road' }],
    decor: [...wallDecor(rows, 'torch', rect(2, 2, 40, 22), 9), { type: 'crate', tile: [26, 8] }, { type: 'plant', tile: [8, 4] }],
    exit: { rect: rect(44, 10, 2, 6), requires: ['hamletDoor', 'clear'] },
  };
})();

// ───────────────────────────── Salle 8 : La Cour de Valombre ─────────────────────────────
//
// 56×34 (citadel). La cour du vieux château : TROIS plaques de couleur (bleu dès 1 joueur, rouge à 2, vert à 3) tenues EN MÊME TEMPS
// ouvrent la grande porte est. Gardes en armure (knights) et archers.

const castleCourt: RoomDef = (() => {
  const b = new LayoutBuilder(56, 34).floor(2, 2, 50, 30).floor(52, 15, 2, 4).floor(54, 13, 2, 8);
  b.pillar([12, 8], [12, 26], [28, 8], [28, 26], [44, 8], [44, 26], [20, 17], [36, 17]);
  const rows = b.rows();
  return {
    id: 'castle_court',
    ...roomKeys('castle_court'),
    theme: 'citadel',
    layout: rows,
    playerSpawns: spawns(4, 16),
    enemies: [
      { kind: 'knight', tile: [18, 6] },
      { kind: 'skeleton', tile: [30, 28] },
      { kind: 'archer', tile: [40, 6] },
      { kind: 'knight', tile: [46, 26] },
      { kind: 'skeleton', tile: [10, 24], minPlayers: 2 },
      { kind: 'archer', tile: [34, 12], minPlayers: 2 },
      { kind: 'knight', tile: [24, 24], minPlayers: 3 },
      { kind: 'skeleton', tile: [40, 20], minPlayers: 4 },
    ],
    mechanisms: [
      { id: 'courtPlateA', type: 'plate', tile: [8, 6], colorSlot: 0, labelKey: mechLabel('castle_court', 'courtPlateA') },
      { id: 'courtPlateB', type: 'plate', tile: [30, 28], colorSlot: 1, minPlayers: 2, labelKey: mechLabel('castle_court', 'courtPlateB') },
      { id: 'courtPlateC', type: 'plate', tile: [46, 6], colorSlot: 2, minPlayers: 3, labelKey: mechLabel('castle_court', 'courtPlateC') },
      { id: 'courtGate', type: 'door', tiles: doorTiles(52, 15), requires: ['courtPlateA', 'courtPlateB', 'courtPlateC'], labelKey: mechLabel('castle_court', 'courtGate') },
    ],
    signs: [{ id: 'castle_court.gate', tile: [48, 12], textKey: 'sign.bonus.castle_court.gate' }],
    decor: [
      ...wallDecor(rows, 'banner', rect(2, 2, 50, 30), 8),
      ...wallDecor(rows, 'torch', rect(2, 2, 50, 30), 12),
      { type: 'statue', tile: [4, 4] },
      { type: 'statue', tile: [48, 30] },
      { type: 'bones', tile: [24, 10] },
    ],
    exit: { rect: rect(54, 13, 2, 8), requires: ['courtGate', 'clear'] },
  };
})();

// ───────────────────────────── Salle 9 : Le Grand Hall ─────────────────────────────
//
// 52×30 (citadel). Statues jumelles : un héros sur chaque socle fait pivoter l'autre statue ; résolues quand toutes deux regardent le
// haut. La porte est s'ouvre alors.

const castleHall: RoomDef = (() => {
  const b = new LayoutBuilder(52, 30).floor(2, 2, 46, 26).floor(48, 13, 2, 4).floor(50, 11, 2, 8);
  b.pillar([24, 8], [24, 22], [36, 8], [36, 22]);
  const rows = b.rows();
  return {
    id: 'castle_hall',
    ...roomKeys('castle_hall'),
    theme: 'citadel',
    layout: rows,
    playerSpawns: spawns(4, 14),
    enemies: [
      { kind: 'archer', tile: [14, 6] },
      { kind: 'knight', tile: [30, 20] },
      { kind: 'skeleton', tile: [42, 6] },
      { kind: 'archer', tile: [20, 24], minPlayers: 2 },
      { kind: 'knight', tile: [40, 24], minPlayers: 3 },
      { kind: 'skeleton', tile: [34, 14], minPlayers: 4 },
    ],
    mechanisms: [
      {
        id: 'hallStatues',
        type: 'statuePair',
        statues: [
          { tile: [10, 8], standTile: [10, 11], facing: 'down' },
          { tile: [40, 22], standTile: [40, 19], facing: 'left' },
        ],
        targetDir: 'up',
        labelKey: mechLabel('castle_hall', 'hallStatues'),
      },
      { id: 'hallDoor', type: 'door', tiles: doorTiles(48, 13), requires: ['hallStatues'], labelKey: mechLabel('castle_hall', 'hallDoor') },
    ],
    signs: [{ id: 'castle_hall.statues', tile: [14, 12], textKey: 'sign.bonus.castle_hall.statues' }],
    decor: [...wallDecor(rows, 'banner', rect(2, 2, 46, 26), 8), ...wallDecor(rows, 'torch', rect(2, 2, 46, 26), 12), { type: 'crystal', tile: [46, 26] }],
    exit: { rect: rect(50, 11, 2, 8), requires: ['hallDoor', 'clear'] },
  };
})();

// ───────────────────────────── Salle 10 : Les Caves (demi-boss) ─────────────────────────────
//
// 40×24 (citadel). Salle de boss pure : le spectre (`wraith`) et ses sbires volants, deux cristaux de soin. Sortie ouest exigée après
// le « clear ».

const cellar: RoomDef = (() => {
  const b = new LayoutBuilder(40, 24).floor(2, 2, 36, 20);
  b.pillar([14, 8], [14, 16], [26, 8], [26, 16]);
  const rows = b.rows();
  return {
    id: 'cellar',
    ...roomKeys('cellar'),
    theme: 'citadel',
    layout: rows,
    playerSpawns: spawns(4, 11),
    enemies: [
      { kind: 'wraith', tile: [32, 12] },
      { kind: 'bat', tile: [12, 5] },
      { kind: 'wisp', tile: [24, 18] },
      { kind: 'bat', tile: [20, 5], minPlayers: 2 },
      { kind: 'wisp', tile: [30, 18], minPlayers: 3 },
      { kind: 'bat', tile: [8, 18], minPlayers: 4 },
    ],
    mechanisms: [],
    signs: [{ id: 'cellar.wraith', tile: [8, 13], textKey: 'sign.bonus.cellar.wraith' }],
    decor: [...wallDecor(rows, 'torch', rect(2, 2, 36, 20), 8), { type: 'bones', tile: [18, 12] }, { type: 'crystal', tile: [34, 4] }],
    healCrystals: [
      { id: 'cellar_heal1', tile: [10, 4] },
      { id: 'cellar_heal2', tile: [8, 20] },
      { id: 'cellar_heal3', tile: [6, 20], minPlayers: 3 },
    ],
    exit: { rect: rect(3, 3, 3, 2), requires: ['clear'] },
  };
})();

// ───────────────────────────── Salle 11 : La Tour de Garde ─────────────────────────────
//
// 40×44 (citadel). Tour verticale : TROIS leviers à fenêtre (9 s, ×3 en solo) à activer en relais du bas vers le haut ; la porte est
// s'ouvre quand les trois sont actifs en même temps. Archers sur les créneaux.

const tower: RoomDef = (() => {
  const b = new LayoutBuilder(40, 44).floor(2, 2, 36, 40).floor(38, 20, 2, 4);
  b.pillar([10, 10], [28, 10], [10, 22], [28, 22], [10, 34], [28, 34], [19, 16], [19, 28]);
  const rows = b.rows();
  return {
    id: 'tower',
    ...roomKeys('tower'),
    theme: 'citadel',
    layout: rows,
    playerSpawns: spawns(4, 38),
    enemies: [
      { kind: 'archer', tile: [8, 6] },
      { kind: 'skeleton', tile: [30, 16] },
      { kind: 'archer', tile: [8, 30] },
      { kind: 'skeleton', tile: [30, 36] },
      { kind: 'archer', tile: [20, 8], minPlayers: 2 },
      { kind: 'skeleton', tile: [20, 24], minPlayers: 3 },
      { kind: 'archer', tile: [30, 26], minPlayers: 4 },
    ],
    mechanisms: [
      { id: 'towerLeverA', type: 'lever', tile: [5, 36], windowMs: 9000, labelKey: mechLabel('tower', 'towerLeverA') },
      { id: 'towerLeverB', type: 'lever', tile: [5, 8], windowMs: 8500, minPlayers: 2, labelKey: mechLabel('tower', 'towerLeverB') },
      { id: 'towerLeverC', type: 'lever', tile: [33, 20], windowMs: 8000, minPlayers: 3, labelKey: mechLabel('tower', 'towerLeverC') },
      { id: 'towerDoor', type: 'door', tiles: doorTiles(38, 20), requires: ['towerLeverA', 'towerLeverB', 'towerLeverC'], labelKey: mechLabel('tower', 'towerDoor') },
    ],
    signs: [{ id: 'tower.relay', tile: [8, 33], textKey: 'sign.bonus.tower.relay' }],
    decor: [...wallDecor(rows, 'torch', rect(2, 2, 36, 40), 10), ...wallDecor(rows, 'banner', rect(38, 20, 2, 4), 2)],
    exit: { rect: rect(38, 20, 2, 4), requires: ['towerDoor', 'clear'] },
  };
})();

// ───────────────────────────── Salle 12 : Le Donjon (final) ─────────────────────────────
//
// 52×32 (citadel), sortie SCELLÉE au nord. BOSS : le golem de pierre qui garde le Sceau de Clairval, avec des vagues de sbires.
// Cristaux de soin. La salle ne se termine que quand le golem est vaincu ET les quatre objectifs personnels sont remplis.

const throne: RoomDef = (() => {
  const b = new LayoutBuilder(52, 32).floor(2, 2, 48, 28).floor(22, 1, 8, 2);
  b.pillar([12, 8], [12, 24], [26, 8], [26, 24], [40, 8], [40, 24], [19, 16], [33, 16]);
  const rows = b.rows();
  return {
    id: 'throne',
    ...roomKeys('throne'),
    theme: 'citadel',
    layout: rows,
    playerSpawns: spawns(4, 16),
    enemies: [
      { kind: 'golem', tile: [44, 24] },
      { kind: 'slime', tile: [16, 6] },
      { kind: 'skeleton', tile: [24, 28] },
      { kind: 'slime', tile: [34, 6] },
      { kind: 'skeleton', tile: [44, 6], minPlayers: 2 },
      { kind: 'bat', tile: [20, 20], minPlayers: 2 },
      { kind: 'slime', tile: [30, 20], minPlayers: 3 },
      { kind: 'skeleton', tile: [38, 28], minPlayers: 3 },
      { kind: 'bat', tile: [12, 28], minPlayers: 4 },
    ],
    mechanisms: [],
    signs: [{ id: 'throne.seal', tile: [6, 18], textKey: 'sign.bonus.throne.seal' }],
    decor: [
      ...wallDecor(rows, 'banner', rect(2, 4, 48, 26), 8),
      ...wallDecor(rows, 'torch', rect(2, 4, 48, 26), 12),
      { type: 'statue', tile: [24, 1] },
      { type: 'statue', tile: [27, 1] },
      { type: 'crystal', tile: [46, 28] },
    ],
    healCrystals: [
      { id: 'throne_heal1', tile: [10, 6] },
      { id: 'throne_heal2', tile: [10, 28] },
      { id: 'throne_heal3', tile: [20, 6], minPlayers: 3 },
    ],
    exit: {
      rect: rect(22, 1, 8, 2),
      requires: ['clear', 'obj:gate', 'obj:runes', 'obj:hunt', 'obj:seal'],
      final: true,
      sealed: true,
    },
  };
})();

// ───────────────────────────── Dialogues et objectifs ─────────────────────────────

const intro: DialogueLine[] = [
  { speaker: 'narrator', textKey: 'level.bonus.intro.1' },
  { speaker: 'mara', textKey: 'level.bonus.intro.2' },
  { speaker: 'heroes', textKey: 'level.bonus.intro.3' },
  { speaker: 'mara', textKey: 'level.bonus.intro.4' },
];

const outro: DialogueLine[] = [
  { speaker: 'mara', textKey: 'level.bonus.outro.1' },
  { speaker: 'heroes', textKey: 'level.bonus.outro.2' },
  { speaker: 'narrator', textKey: 'level.bonus.outro.3' },
];

const objectives: ObjectiveDef[] = [
  { id: 'gate', slot: 0, roomId: 'village', kind: 'mechanism', mechanismId: 'villageGate', labelKey: 'objective.bonus.gate' },
  { id: 'runes', slot: 1, roomId: 'forest_edge', kind: 'mechanism', mechanismId: 'edgeRunes', labelKey: 'objective.bonus.runes' },
  { id: 'hunt', slot: 2, roomId: 'forest', kind: 'kills', count: 6, labelKey: 'objective.bonus.hunt' },
  { id: 'seal', slot: 3, roomId: 'deep_grove', kind: 'mechanism', mechanismId: 'groveSocket', labelKey: 'objective.bonus.seal' },
];

/**
 * Niveau bonus — « La Quête de Clairval ». Données pures (aucune logique) : voir l'en-tête du fichier.
 * HORS CAMPAGNE : exporté à part, jamais dans `LEVELS`.
 */
export const bonusLevel: LevelDef = {
  id: BONUS_LEVEL_ID,
  nameKey: 'level.bonus.name',
  theme: 'dawn',
  estimatedMinutes: 18,
  intro,
  outro,
  rooms: [village, fields, forestEdge, forest, deepGrove, river, hamlet, castleCourt, castleHall, cellar, tower, throne],
  objectives,
};
