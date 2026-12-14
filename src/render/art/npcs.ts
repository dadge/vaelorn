/**
 * PNJ (niveau bonus) : petites figurines 16×16, une par `NpcKind` (`npc_villager`, `npc_guard`, `npc_elder`).
 * Silhouettes humanoïdes lisibles à zoom 2 : contour sombre 1 px, aplats vifs.
 */
import { Bitmap } from './bitmap';
import { EYE, NPC_COLORS as C, OUTLINE } from '../palettes';

const SKIN = C.skin;
const HAIR = C.hair;
const HAIR_GREY = C.hairGrey;
const TUNIC = C.tunic;
const TUNIC_SHADE = C.tunicShade;
const ROBE = C.robe;
const ROBE_SHADE = C.robeShade;
const IRON = C.iron;
const IRON_SHADE = C.ironShade;
const IRON_DARK = C.ironDark;
const GOLD = C.gold;
const BOOTS = C.boots;
const WOOD = C.wood;

function villager(): Bitmap {
  const b = Bitmap.fromRows(
    [
      '................',
      '......HHHH......',
      '.....HHHHHH.....',
      '.....HSSSSH.....',
      '.....SESSES.....',
      '......SSSS......',
      '.....CCCCCC.....',
      '....CCCCCCCC....',
      '...CCCCCCCCCC...',
      '...ttCCCCCCtt...',
      '....CCCCCCCC....',
      '....CCCCCCCC....',
      '.....BBBB.......',
      '.....BBBB.......',
      '.....B..B.......',
      '................',
    ],
    { H: HAIR, S: SKIN, E: EYE, C: TUNIC, t: TUNIC_SHADE, B: BOOTS },
  );
  return b.outline(OUTLINE);
}

function guard(): Bitmap {
  const b = Bitmap.fromRows(
    [
      '................',
      '.......WW.......',
      '......IIIII.....',
      '.....IGGGGI.....',
      '.....ISSSSI.....',
      '......SSSS......',
      '.....IIIII......',
      '....IIIIIII.....',
      '...IIIIIIIII....',
      '...iiIIIIIIi....',
      '....IIIIIII.....',
      '....IIIIIII.....',
      '.....BBBB.......',
      '.....BBBB.......',
      '.....B..B.......',
      '................',
    ],
    { W: WOOD, I: IRON, G: GOLD, S: SKIN, i: IRON_SHADE, B: BOOTS },
  );
  b.set(7, 5, EYE);
  b.set(9, 5, EYE);
  b.vline(13, 2, 14, IRON_DARK); // pointe de la lance
  return b.outline(OUTLINE);
}

function elder(): Bitmap {
  const b = Bitmap.fromRows(
    [
      '................',
      '.......WW.......',
      '......HHHH......',
      '.....HHHHHH.....',
      '.....HSSSSH.....',
      '.....SSSSSS.....',
      '......SSSS......',
      '.....RRRRRR.....',
      '....RRRRRRRR....',
      '...RRRRRRRRRR...',
      '...rrRRRRRRrr...',
      '....RRRRRRRR....',
      '....RRRRRRRR....',
      '....RRRRRR......',
      '....RRRRRR......',
      '................',
    ],
    { W: WOOD, H: HAIR_GREY, S: SKIN, R: ROBE, r: ROBE_SHADE },
  );
  b.set(7, 4, EYE);
  b.set(9, 4, EYE);
  b.box(6, 6, 10, 7, HAIR_GREY); // longue barbe blanche
  b.set(13, 1, GOLD); // pommeau du bâton
  return b.outline(OUTLINE);
}

/** Frames des PNJ. */
export function buildNpcFrames(): Record<string, Bitmap> {
  return {
    npc_villager: villager(),
    npc_guard: guard(),
    npc_elder: elder(),
  };
}
