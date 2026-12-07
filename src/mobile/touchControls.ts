/**
 * Façade vaelorn de la librairie `virtual-gamepad` (dépendance `file:../virtual-gamepad`, repo sibling) : la
 * manette virtuelle tactile (logique pure `VirtualPad` + overlay DOM stick / A-B-X-Y / pause) vit dans la lib,
 * réutilisable dans d'autres jeux. Ce fichier ne fait que la brancher sur le jeu :
 *  - libellés i18n (`touch.*` du jeu) passés à la lib, et `setLabels` au changement de langue ;
 *  - enregistrement comme manette « extra » via `registerExtraGamepad` de `GamepadSource` (indice
 *    `VIRTUAL_PAD_INDEX`) : InputManager, menus, écran « rejoindre » et pause la lisent comme une vraie manette ;
 *  - fournisseur de manettes = `defaultGamepadProvider` (navigator.getGamepads() + extras) ;
 *  - `onVisibilityChange` → handover vers une vraie manette apparue / reprise de la virtuelle
 *    (`virtualPadHandover.ts`, inchangé et toujours testé par `virtualPadInput.test.ts`).
 *
 * `installTouchControls()` garde la signature d'avant (appelée une fois dans main.ts, après `installMobileUi`)
 * et ne lève jamais (retourne null en cas d'échec). `setVirtualPadSuspended` est réexporté tel quel de la lib.
 */
import { defaultGamepadProvider, listGamepads, registerExtraGamepad } from '../input/GamepadSource';
import { inputManager } from '../input/InputManager';
import { handOverToRealPad, handOverToVirtualPad } from '../input/virtualPadHandover';
import { onLanguageChange, t } from '../i18n/i18n';
import {
  installTouchControls as installVirtualGamepad,
  setVirtualPadSuspended,
  type TouchControlsHandle,
  type TouchLabels,
} from 'virtual-gamepad';

export { setVirtualPadSuspended };
export type { TouchControlsHandle };

/** Libellés tactiles du jeu (i18n), mappés sur le contrat `TouchLabels` de la lib. */
function touchLabels(): TouchLabels {
  return {
    padName: t('touch.padName'),
    group: t('touch.group'),
    stick: t('touch.stick'),
    a: t('touch.a'),
    b: t('touch.b'),
    x: t('touch.x'),
    y: t('touch.y'),
    pause: t('touch.pause'),
  };
}

/**
 * Installe la manette virtuelle (lib `virtual-gamepad`) branchée sur le jeu. À appeler une fois, après
 * `installMobileUi`. Ne lève jamais : retourne `null` en cas d'échec (le jeu reste jouable sans tactile).
 */
export function installTouchControls(): TouchControlsHandle | null {
  const handle = installVirtualGamepad({
    labels: touchLabels(),
    registerExtraGamepad: (getter) => registerExtraGamepad(getter),
    listGamepads: () => defaultGamepadProvider(),
    onVisibilityChange: (shown, realIndices) => {
      try {
        // même handover qu'avant : overlay affiché → un joueur sans manette réelle reprend la virtuelle ;
        // overlay masqué (vraie manette branchée) → le joueur sur la virtuelle reprend une vraie manette
        if (shown) handOverToVirtualPad(inputManager, listGamepads().map((g) => g.index));
        else handOverToRealPad(inputManager, realIndices);
      } catch {
        /* jamais bloquant */
      }
    },
  });
  if (handle) onLanguageChange(() => handle.setLabels(touchLabels()));
  return handle;
}
