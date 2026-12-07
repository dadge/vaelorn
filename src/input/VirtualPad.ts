/**
 * Réexport de la librairie `virtual-gamepad` (dépendance `file:../virtual-gamepad`, repo sibling) : la logique
 * de la manette virtuelle (stick multi-touch, boutons A/B/X/Y/pause, instantané manette standard d'indice
 * `VIRTUAL_PAD_INDEX`) vit dans la lib, réutilisable dans d'autres jeux. Ce fichier garde le chemin d'import
 * historique `input/VirtualPad` pour tout le reste du code (input/index.ts, handover, menuLogic, deviceHints,
 * tests) : aucun autre fichier n'a changé.
 */
export {
  BUTTON_SLIDE_TOLERANCE,
  STICK_DEAD_ZONE,
  VIRTUAL_BUTTONS,
  VIRTUAL_BUTTON_INDEX,
  VIRTUAL_PAD_BUTTON_COUNT,
  VIRTUAL_PAD_INDEX,
  VirtualPad,
  computeStick,
  hasRealGamepad,
  isInsideCircle,
  type StickReading,
  type VirtualButton,
  type VirtualGamepad,
  type VirtualPadOptions,
  type VirtualPadSnapshot,
} from 'virtual-gamepad';
