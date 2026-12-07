/**
 * Réexport de la librairie `virtual-gamepad` (dépendance `file:../virtual-gamepad`, repo sibling) : la logique
 * PURE de détection mobile (appareil tactile = pointeur grossier, portrait, paramètre `?touch=`, visibilité de
 * la manette virtuelle) vit dans la lib. Ce fichier garde le chemin d'import historique `mobile/device`.
 */
export {
  computeMobileUi,
  isPortrait,
  parseTouchParam,
  shouldShowVirtualPad,
  type MobileEnvironment,
  type MobileUiState,
  type TouchParam,
  type VirtualPadVisibilityInput,
} from 'virtual-gamepad';
