/**
 * GameScene : PUR RENDU + ENTRÉES. Aucune règle de jeu ici : la scène accumule le temps réel, appelle
 * `sim.step(SIM_STEP_MS, inputs)` (pas fixes, ≤ 5 par frame), puis synchronise des vues Phaser avec `GameState` et
 * joue les `SimEvent` (FX, sons placeholder, HUD).
 *
 * Écran partagé : une caméra Phaser par joueur (voir render/camera.ts + render/splitscreen.ts), une caméra d'interface
 * plein écran qui porte le HUD de chaque joueur DANS SA vue, le panneau d'équipe (3 joueurs), les bannières et la pause.
 *
 * TUTORIEL (`session.tutorial`) : même scène, niveau-données `tutorialLevel`, 2 joueurs simulés (le joueur + un partenaire SCRIPTÉ piloté
 * par `TutorialRuntime`) pour UNE seule vue ; aucune sauvegarde (pas d'`AutoSaver`), graine fixe. Tous les ajouts sont gardés par
 * `if (this.tutorial)` : la campagne ne change pas d'un octet. Voir `src/tutorial/` (logique pure) et `render/tutorialHud.ts` (dessin).
 *
 * DÉMO (`session.demo`, mode « attract » : src/attract/) : même scène, même simulation, mais les entrées viennent d'un PILOTE AUTOMATIQUE
 * (`DemoPilot` : il ne produit que des `ActionFrame`) ; les entrées humaines sont IGNORÉES par la simulation et ne servent qu'à SORTIR
 * (`ActivityWatcher` → `DemoFlow`). Ni sauvegarde, ni pause, ni son, ni bannières ; bandeau « DÉMO » et invite clignotants ; retour au
 * menu (avec fondu) quand la durée est écoulée ou dès que le joueur fait quelque chose. Tous les ajouts sont gardés par `if (this.demoFlow)`.
 *
 * RÉSEAU (`session.net`, docs/NET.md) : un joueur par appareil, HÔTE AUTORITAIRE. L'hôte (joueur 0) simule à 60 Hz avec ses entrées + celles des invités et diffuse l'état à 20 Hz (`HostSessionApi`) ;
 * l'invité NE SIMULE PAS : il applique l'état reçu à une simulation « miroir » (`GameSimulation.applyMirrorState`), rejoue les événements reçus (sons, FX) et interpole en affichant un intervalle
 * d'instantané de retard (`MirrorClock`). Les deux n'ont qu'UNE vue (comme le tutoriel), sur leur propre héros ; aucune sauvegarde, aucune pause qui fige, pas de campagne enchaînée (fin de niveau =
 * retour au salon). Tous les ajouts sont gardés par `if (this.net)` et la boucle réseau est SÉPARÉE (`updateNet`) : le chemin local ne change pas d'un octet. Logique pure : `netGame.ts`, `entities/netView.ts`.
 *
 * MUSIQUE (src/audio/) : jouée pendant le jeu (fondu d'entrée), jamais en démo, à moitié volume en tutoriel ; la pause la baisse (ducking, elle
 * continue) ; M coupe / remet tout le son (effets + musique) ; départ de la scène (fin de niveau, résultat, menu) : arrêt en fondu.
 *
 * Cycle de vie : à chaque événement `roomEntered`, la salle précédente est DÉTRUITE proprement (RoomView, pools
 * d'ennemis et de projectiles, FX) puis reconstruite. Au `shutdown`, tout est libéré (écouteurs, caméras, objets).
 */
import Phaser from 'phaser';
import { GAME_HEIGHT, GAME_WIDTH, PLAYER_COLORS, SIM_STEP_MS } from '../core/constants';
import { CHARACTERS } from '../core/characters';
import { AutoSaver } from '../core/autoSave';
import { cloneGear } from '../core/gear';
import { createSimulation, type GameSimulation } from '../core/simulation';
import { ActivityWatcher, takeCarriedActivity } from '../attract/activity';
import { ATTRACT_TIMEOUT_FADE_MS } from '../attract/config';
import { DemoFlow } from '../attract/demoFlow';
import { DemoPilot } from '../attract/DemoPilot';
import { DemoOverlay } from '../entities/demoOverlay';
import type { GameState, LevelDef, PlayerId, SimEvent, TickInputs, Vec2 } from '../core/types';
import { PlayerView } from '../entities/PlayerView';
import { EnemyViews } from '../entities/EnemyView';
import { ProjectileViews } from '../entities/ProjectileView';
import { LifeViews } from '../entities/LifeViews';
import { RoomView } from '../entities/RoomView';
import { DarkRoomView, torchLightPos } from '../entities/DarkRoomView';
import { forceDarkLevel, isDevDarkAllowed } from '../entities/devDark';
import { buildDevTestLevel, devTestKind } from '../entities/devRooms';
import { GameOverlay, PauseMenu } from '../entities/overlay';
import { getMusic, TUTORIAL_MUSIC_LEVEL } from '../audio/music';
import { Sfx, sfxForEvent } from '../entities/sfx';
import type { ViewContext } from '../entities/common';
import { HeartInputGuard, MAX_STEPS_PER_FRAME, mergeTickInputs, modeSimFlags, planSteps } from '../entities/loopLogic';
import { effectivePauseOwner, pauseIntentAllowed, pauseOwnerForPad, resolvePauseBack, resolvePauseConfirm } from '../entities/pauseLogic';
import { t, onLanguageChange } from '../i18n/i18n';
import { MenuNavigator, VIRTUAL_PAD_INDEX, inputManager, listGamepads } from '../input';
import { getLevelByIndex } from '../levels';
import { TUTORIAL_SEED, tutorialLevel } from '../levels/tutorial';
import { bonusLevel } from '../levels/bonus';
import { TUTORIAL_GEAR_TTL_MS, TutorialRuntime, applyScripted, tutorialPlayers } from '../entities/tutorialRuntime';
import { TutorialHud } from '../render/tutorialHud';
import { MiniMapHud } from '../render/MiniMapHud';
import { loadMapVisible, mapToggleMessageKey, saveMapVisible } from '../render/miniMap';
import { visibleRegionIds } from '../render/tutorialHudLogic';
import type { ButtonName } from '../tutorial/types';
import { ViewRig } from '../render/camera';
import { DEPTH_LABELS, FxManager, damageNumberColor, ensureFxTextures } from '../render/fx';
import { SpecialFx } from '../render/specialFx';
import { tacticColor } from '../render/tacticIndicator';
import { heartStoredTextKey, heartUsedFx } from '../render/heartSlotFx';
import { CRYSTAL_HALO_COLOR, pickupHaloColor, pickupTextColor, pickupTextFor } from '../render/lifeFx';
import { GEAR_FLOAT_WRAP_PX, buffColor, buffStartedText, gearLevelColor, gearPickedColor, gearPickedText, gearRecoverableText, gearSwappedText } from '../render/gearFx';
import { CallWorldFx } from '../render/callHud';
import { heroFrame } from '../render/art/animations';
import { spriteTier } from '../render/art/enemyTiers';
import { lanternBearers } from '../render/mechHud';
import { PlayerHud, TeamPanelHud, createSeparators, nearestNpc, reviveRatioFor, specialHintLabel, type HudEnv } from '../render/hud';
import { HUD_DEPTH, hudRect, hudText } from '../render/hud';
import { isSavingAllowed } from '../render/saveMenuLogic';
import { getSaveContext, getSaveRepository } from '../render/saveStore';
import { getQuickParams } from '../render/menuLogic';
import { SCENE_KEYS, type DialogueSceneData, type GameSceneData, type GameSession, type MenuSceneData, type NetLobbySceneData } from '../render/session';
import { computeLayout, type SplitLayout } from '../render/splitscreen';
import { MirrorClock, playerOfView, viewOfPlayer } from '../entities/netView';
import { NetViewRig } from '../entities/netViewRig';
import { noticeForClose, noticeForEnd, type ClientSessionApi, type HostSessionApi, type NetNotice, type NetSessionInfo, type NetSnapshot } from '../net/contracts';
import { clearNetRuntime, getClientSession, getHostSession } from '../net/netRuntime';
import { NetGameHud } from './NetGameHud';
import { NET_EMPTY_FRAME, SnapshotGate, composeHostInputs, levelEndAction, localNetFrame, lostPeers, playerDisplayName, stallStatus } from './netGame';
import { computeMobileUi } from '../mobile/device';
import { readEnvironment } from '../mobile/mobileUi';

/** Appareil tactile (pointeur principal grossier) ? Faux si l'environnement est illisible. */
function isTouchDevice(): boolean {
  try {
    return computeMobileUi(readEnvironment()).touch;
  } catch {
    return false;
  }
}

/** Durée (ms) de la célébration avant d'enchaîner sur le dialogue de fin de niveau. */
const CELEBRATION_MS = 3200;
/** Durée (ms) du fondu de sortie vers une autre scène. */
const LEAVE_FADE_MS = 320;
/** Période (ms) des tentatives de reprise du contexte audio (musique : politique d'autoplay, manettes). */
const MUSIC_NUDGE_MS = 500;
/** Bouton « Start » des manettes (mapping standard). */
const PAD_START_BUTTON = 9;
/** Boutons « Select / Back » (saut du tutoriel) et « A » (confirmer la carte de fin) des manettes (mapping standard). */
const PAD_SELECT_BUTTON = 8;
const PAD_A_BUTTON = 0;
/** Délai (ms) avant que Espace / Entrée / A confirment la carte de fin du tutoriel (le toucher ou le clic sur le bouton restent immédiats). */
const TUTORIAL_END_CONFIRM_DELAY_MS = 1200;
/** Période (ms de rendu) de relecture de l'appareil du tutoriel (libellés de boutons). */
const TUTORIAL_DEVICE_REFRESH_MS = 250;

let sessionCounter = 0;

/** État propre à une partie RÉSEAU de cette scène (voir `netGame.ts`) : sessions (vivantes, dans `netRuntime`), horloge d'interpolation, garde des instantanés, abonnements. */
interface NetMode {
  readonly info: NetSessionInfo;
  readonly host: HostSessionApi | null;
  readonly client: ClientSessionApi | null;
  readonly clock: MirrorClock;
  readonly gate: SnapshotGate;
  hud: NetGameHud | null;
  /** Instant (`performance.now`) du dernier instantané reçu (invité), null avant le premier. */
  lastSnapAtMs: number | null;
  /** Dernier masque des joueurs connectés connu (bit = identifiant de jeu), null avant le premier. */
  mask: number | null;
  /** Désabonnements (écouteurs des sessions) : libérés à la fermeture de la scène. */
  offs: (() => void)[];
  /** Un événement mal formé a déjà été signalé (un seul avertissement dans la console). */
  warned: boolean;
}

export class GameScene extends Phaser.Scene {
  private session!: GameSession;
  private level!: LevelDef;
  private sim!: GameSimulation;
  /** Sauvegarde automatique (début de salle, fin de niveau) ; null si la scène n'a pas pu démarrer. Aucune règle ici. */
  private autoSaver: AutoSaver | null = null;
  private layout!: SplitLayout;
  private rig!: ViewRig;
  private fx!: FxManager;
  private specialFx!: SpecialFx;
  /** Anneaux d'onde des appels (monde) : pur rendu des `callMs` de GameState. */
  private callFx!: CallWorldFx;
  private ctx!: ViewContext;

  private roomView: RoomView | null = null;
  /** Obscurité de la salle courante (null si la salle n'est pas sombre). */
  private darkRoom: DarkRoomView | null = null;
  /** Message d'équipe « salle sombre » déjà affiché ? / délai (ms) avant affichage (< 0 : aucun en attente). */
  private darkIntroShown = false;
  private darkIntroDelayMs = -1;
  private viewRoomIndex = -1;
  private forceRebuild = false;
  private pendingReason: 'start' | 'next' | 'restart' = 'next';
  private playerViews: PlayerView[] = [];
  private enemyViews!: EnemyViews;
  private projViews!: ProjectileViews;
  /** Sources de vie : nourriture au sol et cristaux de soin (pur rendu de `room.pickups` / `room.healCrystals`). */
  private lifeViews!: LifeViews;
  private huds: PlayerHud[] = [];
  private teamPanel: TeamPanelHud | null = null;
  /** Minicarte du centre de l'écran (null en démo et en tutoriel : leur écran reste strictement celui d'avant). */
  private miniMap: MiniMapHud | null = null;
  private overlay!: GameOverlay;
  private pauseMenu!: PauseMenu;
  private pauseNav: MenuNavigator | null = null;
  /** Périphérique qui a ouvert la pause ('keyboard' | 'gamepad:<i>') ; null = pause de déconnexion, pilotable par tous. */
  private pauseOwner: string | null = null;
  /** Indice de la manette dont le front montant Start a été détecté le plus récemment. */
  private lastStartPad = 0;
  private sfx = new Sfx();
  /** Musique de fond demandée par CETTE scène (jamais en démo) : à relâcher au départ / à la fermeture. */
  private musicStarted = false;
  /** Cumul (ms) avant la prochaine tentative de reprise du contexte audio (politique d'autoplay, manettes). */
  private musicNudgeMs = 0;

  private accumulatorMs = 0;
  private latched: TickInputs | null = null;
  /** Garde du bouton B (« utiliser le cœur ») : masque B tant qu'il n'a pas été relâché après l'ouverture de la scène ou la fermeture de la pause (B y est « retour »). */
  private readonly heartGuard = new HeartInputGuard();
  private lastPolled: TickInputs = {};
  /** Dialogues de PNJ (niveau bonus) : index de la réplique courante par id de PNJ — état de RENDU uniquement (aucune règle de jeu). */
  private readonly npcTalk = new Map<string, number>();
  private readonly prevInteract: boolean[] = [];
  private paused = false;
  private snapCameras = true;
  private sinceEnterMs = 0;
  private padStartDown: boolean[] = [];
  /** Pause « manette déconnectée » : clé des joueurs concernés, message et rectangle d'affichage. */
  private padLostKey = '';
  private padPauseOwned = false;
  private padMsg: { text: Phaser.GameObjects.Text; back: Phaser.GameObjects.Rectangle } | null = null;

  private kills: number[] = [];
  private downs: number[] = [];
  private finishing = false;
  private finishMs = 0;
  private leaving: { key: string; data?: object; elapsedMs: number; fadeMs: number } | null = null;
  private failed = false;

  // ── Démo « attract » (null hors démo) ──
  private demoFlow: DemoFlow | null = null;
  private demoPilot: DemoPilot | null = null;
  private demoWatcher: ActivityWatcher | null = null;
  private demoOverlay: DemoOverlay | null = null;

  // ── Tutoriel (null hors tutoriel) ──
  private tutorial: TutorialRuntime | null = null;
  private tutorialHud: TutorialHud | null = null;
  private tutorialEnded = false;
  /** Instant (`time.now`) d'apparition de la carte de fin : les touches de confirmation sont ignorées juste après (un joueur qui martèle Espace ne la manque pas). */
  private tutorialEndedAt = 0;
  private tutorialLabels: Record<ButtonName, string> | null = null;
  private tutorialDeviceAccumMs = TUTORIAL_DEVICE_REFRESH_MS;
  private padEdgeDown: Record<number, boolean> = {};

  // ── Partie réseau (null hors réseau) ──
  private net: NetMode | null = null;

  private offLanguage: (() => void) | null = null;
  private readonly onEscape = (): void => {
    if (!this.paused && !this.leaving) this.openPause('keyboard');
  };
  /** Entrée : saute l'étape du tutoriel (ou confirme la carte de fin). */
  private readonly onEnter = (e?: KeyboardEvent): void => {
    if (!this.tutorial || e?.repeat || this.paused || this.leaving) return;
    if (this.tutorialEnded) {
      if (this.tutorialEndConfirmReady()) this.leaveTo(SCENE_KEYS.Menu);
    } else this.doTutorialSkip();
  };
  /** Espace : confirme la carte de fin du tutoriel (jamais pendant le jeu : c'est la touche d'action). */
  private readonly onSpaceEnd = (e?: KeyboardEvent): void => {
    if (!this.tutorial || e?.repeat || this.paused || this.leaving || !this.tutorialEnded || !this.tutorialEndConfirmReady()) return;
    this.leaveTo(SCENE_KEYS.Menu);
  };
  /** Toute touche : le clavier est bien l'appareil utilisé (libellés de boutons du tutoriel). */
  private readonly onAnyKey = (): void => {
    this.tutorial?.noteKeyboard();
  };
  /** M : coupe / remet TOUT le son (effets ET musique) pour la durée de la partie ; le réglage mémorisé du menu n'est pas modifié. */
  private readonly onMute = (): void => {
    const muted = !this.sfx.isMuted;
    this.sfx.setMuted(muted);
    getMusic().setMuted(muted);
  };
  /**
   * Tab (clavier) ou appui long sur le panneau (tactile / souris, via `MiniMapHud.onToggle`) : affiche / masque la minicarte
   * (préférence mémorisée, avec un court message dans chaque vue). M est déjà le « son » (onMute) :
   * la carte prend Tab, la touche de carte habituelle des jeux, qu'aucune action ne lie (voir src/input/defaultBindings.ts).
   */
  private readonly onToggleMap = (e?: KeyboardEvent): void => {
    const map = this.miniMap;
    if (!map || e?.repeat || this.leaving) return;
    const visible = !map.isVisible;
    map.setVisible(visible);
    saveMapVisible(visible);
    const text = t(mapToggleMessageKey(visible));
    for (const h of this.huds) h.showToast(text, 0xcfc8e8, 1400);
  };
  private readonly onWindowBlur = (): void => {
    inputManager.reset();
    this.latched = null;
  };
  private readonly onGameHidden = (): void => {
    // onglet masqué : Phaser suspend sa boucle ; au retour, aucune touche ne doit rester « collée » ni un retard s'accumuler
    inputManager.reset();
    this.latched = null;
    this.accumulatorMs = 0;
  };
  /** Position d'affichage (sprite interpolé) d'un joueur pour les anneaux d'appel ; objet réutilisé (aucune allocation par frame). */
  private readonly callScratch: Vec2 = { x: 0, y: 0 };
  private readonly callPosOf = (id: number): Vec2 | null => {
    const pv = this.playerViews[id];
    if (!pv) return null;
    this.callScratch.x = pv.x;
    this.callScratch.y = pv.y;
    return this.callScratch;
  };
  /** Centre monde de la caméra de la vue `v` (fondu de la minicarte sous un héros) ; fonction créée une fois (aucune allocation par frame). */
  private readonly mapCenterOf = (v: number): Vec2 => this.rig.centerOf(v);
  private readonly onShutdown = (): void => {
    this.cleanup();
  };

  constructor() {
    super(SCENE_KEYS.Game);
  }

  // ───────────────────────────── Cycle de vie ─────────────────────────────

  init(data: GameSceneData): void {
    this.session = data.session;
    this.autoSaver = null;
    this.roomView = null;
    this.darkRoom = null;
    this.darkIntroShown = false;
    this.darkIntroDelayMs = -1;
    this.viewRoomIndex = -1;
    this.forceRebuild = false;
    this.pendingReason = 'next';
    this.playerViews = [];
    this.huds = [];
    this.teamPanel = null;
    this.miniMap = null;
    this.pauseNav = null;
    this.pauseOwner = null;
    this.accumulatorMs = 0;
    this.latched = null;
    this.heartGuard.arm(); // la scène démarre peut-être avec B encore tenu (retour d'un menu / dialogue) : aucun soin tant qu'il n'est pas relâché
    this.lastPolled = {};
    this.paused = false;
    this.snapCameras = true;
    this.sinceEnterMs = 0;
    this.padStartDown = [];
    this.padLostKey = '';
    this.padPauseOwned = false;
    this.padMsg = null;
    this.finishing = false;
    this.finishMs = 0;
    this.leaving = null;
    this.failed = false;
    this.demoFlow = null;
    this.demoPilot = null;
    this.demoWatcher = null;
    this.demoOverlay = null;
    this.net = null;
    this.tutorial = null;
    this.tutorialHud = null;
    this.tutorialEnded = false;
    this.tutorialEndedAt = 0;
    this.tutorialLabels = null;
    this.tutorialDeviceAccumMs = TUTORIAL_DEVICE_REFRESH_MS;
    this.padEdgeDown = {};
    this.sfx = new Sfx();
    this.musicStarted = false;
    this.musicNudgeMs = 0;
  }

  create(): void {
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.onShutdown);
    // dev : `?dev=statues|hourglass|bridge|bosses` remplace le niveau par une salle de test (voir entities/devRooms.ts)
    const tut = this.session.tutorial;
    const demo = this.session.demo ?? null;
    // Partie réseau : les sessions vivent dans `netRuntime` ; sans elles (session.net présent mais rien d'ouvert), erreur lisible puis menu.
    const netInfo = this.session.net ?? null;
    const netHost = netInfo?.role === 'host' ? getHostSession() : null;
    const netClient = netInfo?.role === 'client' ? getClientSession() : null;
    if (netInfo && !netHost && !netClient) {
      clearNetRuntime();
      this.showFatalError();
      return;
    }
    // Session déjà fermée ou déjà revenue au salon pendant le fondu de lancement (le salon s'est désabonné : personne n'a été prévenu) : on ne démarre pas la partie.
    const netPhase = (netHost ?? netClient)?.phase;
    if (netInfo && netPhase !== undefined && netPhase !== 'playing') {
      this.failed = true;
      if (netPhase === 'closed') {
        clearNetRuntime();
        const menuData: MenuSceneData = { notice: { code: netHost ? 'aborted' : 'hostLost' } };
        this.time.delayedCall(0, () => this.scene.start(SCENE_KEYS.Menu, menuData));
      } else {
        const lobbyData: NetLobbySceneData = { entry: 'return', notice: { code: 'aborted' } };
        this.time.delayedCall(0, () => this.scene.start(SCENE_KEYS.NetLobby, lobbyData));
      }
      return;
    }
    const bonus = this.session.bonus === true;
    const devKind = tut || demo || netInfo || bonus ? null : devTestKind(typeof window !== 'undefined' ? window.location.search : '', import.meta.env.DEV);
    const baseLevel = tut ? tutorialLevel : bonus ? bonusLevel : devKind ? buildDevTestLevel(devKind) : getLevelByIndex(this.session.levelIndex);
    if (!baseLevel || this.session.players.length === 0) {
      this.showFatalError();
      return;
    }
    // dev : `?dark=1` force toutes les salles sombres (clone du niveau ; brasero virtuel en mode DEV uniquement)
    const search = typeof window !== 'undefined' ? window.location.search : '';
    const level = !tut && !demo && !netInfo && !bonus && isDevDarkAllowed(search, import.meta.env.DEV) ? forceDarkLevel(baseLevel, import.meta.env.DEV) : baseLevel;
    this.level = level;
    // Tutoriel : 2 joueurs simulés (le joueur + le partenaire scripté) mais UNE seule vue / UNE seule entrée humaine.
    const setups = tut ? tutorialPlayers(this.session.players[0]) : this.session.players;
    const playerCount = Math.max(1, Math.min(4, setups.length));
    const viewCount = tut || netInfo ? 1 : playerCount; // tutoriel et réseau : une seule vue (celle du joueur local) pour plusieurs joueurs simulés
    this.kills = Array.from({ length: playerCount }, () => 0);
    this.downs = Array.from({ length: playerCount }, () => 0);

    // simulation (graine dérivée d'un compteur + horloge : la scène peut utiliser Date.now, pas le core)
    sessionCounter++;
    const seed = tut ? TUTORIAL_SEED : demo ? demo.seed : netInfo ? netInfo.seed : (Date.now() ^ Math.imul(sessionCounter, 0x9e3779b1)) >>> 0; // réseau : graine tirée par l'hôte (commune aux deux rôles)
    // Salle de départ : reprise d'une sauvegarde ou dev `?room=N` (honorée par la simulation, voir SimConfig.startRoomIndex).
    const players = setups.slice(0, playerCount);
    // Appel automatique (objet laissé aux coéquipiers, échange d'accessoire, croix rouge) : partie normale ET tutoriel (il y enseigne les 4 déclencheurs), pas en démo ; aucun autre effet sur le jeu.
    // Équipement : actif en partie normale (butin des ennemis compris) et dans le tutoriel (objets POSÉS par script uniquement, aucun tirage) ; inactif en démo ; « Continuer » restitue l'équipement sauvegardé.
    // Emplacement cœur : partie normale et tutoriel (le tutoriel l'enseigne) ; PAS en démo (les pilotes automatiques n'utilisent pas B : ancien comportement, soin au contact) ;
    // « Continuer » restitue aussi le cœur rangé.
    this.sim = createSimulation(
      {
        levelId: level.id,
        players,
        seed,
        startRoomIndex: netInfo ? undefined : this.session.startRoomIndex, // réseau : toujours la première salle (ni reprise, ni dev)
        // gear / gearDrops / loot / autoCall / heartSlot selon le mode (testé : `modeSimFlags`). Tutoriel : aucun butin aléatoire (les cœurs et les objets d'équipement sont posés par le script : l'emplacement est vide à l'arrivée dans la salle du cœur) ; l'équipement y est actif (rangée du HUD, ramassage, échange, appel).
        ...modeSimFlags({ tutorial: !!tut, demo: !!demo }),
        initialGear: tut || demo || netInfo ? undefined : this.session.startGear,
        initialHearts: tut || demo || netInfo ? undefined : this.session.startHearts,
      },
      level,
    );

    // Sauvegarde automatique : désactivée en démarrage rapide, `?nosave=1` et paramètres de dev (la vraie sauvegarde n'est jamais écrasée).
    // Tutoriel : AUCUN AutoSaver (le niveau n'est pas dans le contexte de sauvegarde, et rien ne doit jamais être écrit).
    // Démo : AUCUN AutoSaver non plus (`isSavingAllowed({ demo: true })` vaut false) : la démo n'écrit jamais rien.
    // Réseau : AUCUN AutoSaver non plus (ni côté hôte ni côté invité : une partie réseau n'écrit jamais de sauvegarde).
    if (!tut && !demo && !netInfo && !bonus) {
      this.autoSaver = new AutoSaver({
        repository: getSaveRepository(),
        context: getSaveContext(),
        levelId: level.id,
        players,
        completedLevelIds: this.session.completedLevelIds,
        gearProvider: () => this.sim.state.players.map((p) => cloneGear(p.loadout)), // équipement porté, sauvegardé au début de chaque salle
        heartProvider: () => this.sim.state.players.map((p) => p.heart), // cœur rangé, sauvegardé au début de chaque salle (la perte est écrite dès la chute)
        enabled: isSavingAllowed({ quick: getQuickParams()?.quick === true, search, bonus }),
        onError: (err) => {
          const text = err.code === 'quota' ? t('save.error.quota') : t('save.error.unavailable');
          this.huds[0]?.showToast(text, 0xff8a6a, 5000);
        },
      });
    }

    inputManager.setPlayerCount(viewCount);
    inputManager.reset();

    // vues
    ensureFxTextures(this);
    this.layout = computeLayout(viewCount);
    this.rig = netInfo ? new NetViewRig(this, this.layout, netInfo.localPlayerId) : new ViewRig(this, this.layout);
    this.fx = new FxManager(this, this.rig, this.layout.zoom);
    this.specialFx = new SpecialFx(this, this.rig, this.fx);
    this.ctx = { scene: this, rig: this.rig, fx: this.fx, zoom: this.layout.zoom, playerCount };
    // anneaux d'appel : au-dessus de l'obscurité des salles sombres (DEPTH_LABELS - 0.5) : un appel doit se voir dans le noir
    this.callFx = new CallWorldFx(this.ctx, DEPTH_LABELS - 0.25);
    this.enemyViews = new EnemyViews(this.ctx);
    this.projViews = new ProjectileViews(this.ctx);
    this.lifeViews = new LifeViews(this.ctx);

    const state = this.sim.state;
    this.playerViews = state.players.map((p, i) => new PlayerView(this.ctx, i, p));

    // interface
    const env: HudEnv = {
      ctx: this.ctx,
      level,
      layout: this.layout,
      specialHint: (id) => specialHintLabel(inputManager.getAssignments()[netInfo ? 0 : id], inputManager.getBindings().special), // réseau : l'appareil local est l'entrée 0, quel que soit son identifiant de jeu
      gear: state.gearEnabled !== false, // rangée d'équipement : partie et tutoriel (équipement actif, sans butin aléatoire) ; pas dans la démo
      heartSlot: state.heartSlot === true, // emplacement cœur (partie et tutoriel, pas la démo)
      heartHint: (id) => specialHintLabel(inputManager.getAssignments()[netInfo ? 0 : id], inputManager.getBindings().heart),
    };
    createSeparators(this.ctx, this.layout);
    // réseau : le HUD du joueur local (identifiant 1..3 pour un invité) dans l'unique vue 0 ; sinon joueur i = vue i
    this.huds = netInfo ? [new PlayerHud(env, netInfo.localPlayerId, state.players[netInfo.localPlayerId], 0)] : state.players.slice(0, viewCount).map((p) => new PlayerHud(env, p.id, p));
    if (this.layout.teamPanel) this.teamPanel = new TeamPanelHud(env, this.layout.teamPanel, state.players);
    // Minicarte : partie normale et partie réseau (hôte / invité) ; jamais en démo ni en tutoriel (leur écran reste inchangé).
    if (!demo && !tut) {
      // Appui long tactile sur le panneau = même bascule que Tab (préférence + toast dans chaque vue).
      this.miniMap = new MiniMapHud({ ...env, onToggle: () => this.onToggleMap() });
      this.miniMap.setVisible(loadMapVisible());
    }
    this.overlay = new GameOverlay(this.ctx, level);
    this.pauseMenu = new PauseMenu(this.ctx);
    if (this.miniMap) this.pauseMenu.setMapHelp(true, isTouchDevice()); // rappel : touche Tab, ou appui long sur appareil tactile (jamais en démo ni en tutoriel)
    if (demo) {
      // Démo : pilote automatique sur le joueur 0, aucun son, aucune bannière ; bandeau « DÉMO » + invite clignotants.
      this.sfx.setMuted(true);
      this.overlay.setQuiet(true);
      for (const h of this.huds) h.setDemoQuiet(true); // pas de notifications ni d'invites « Appuie sur… » : elles s'adressent à un humain
      this.demoPilot = new DemoPilot(this.sim, { playerId: 0, seed: demo.seed ^ 0x5bd1e995 });
      this.demoFlow = new DemoFlow(demo.durationMs);
      this.demoOverlay = new DemoOverlay(this.ctx);
      this.demoWatcher = new ActivityWatcher();
      this.demoWatcher.start();
      // une action pendant le fondu du menu vers la démo : on s'arrête tout de suite
      if (takeCarriedActivity()) this.demoFlow.interrupt();
      const exit = this.demoFlow.exit;
      if (exit) this.leaveDemo(exit.fadeMs);
    }
    if (tut) {
      this.pauseMenu.setTutorial(true); // confirmation de sortie propre au tutoriel (rien n'est sauvegardé ni perdu)
      this.tutorial = new TutorialRuntime(level, { initialDevice: tut.initialDevice, startRoomIndex: this.session.startRoomIndex });
      this.tutorialHud = new TutorialHud(this.ctx, this.layout.viewports[0]);
      this.tutorialHud.setSkipHandler(() => this.doTutorialSkip());
    }

    if (netInfo) this.initNet(netInfo, netHost, netClient);

    // construction de la vue de la salle de départ
    this.buildRoom('start');

    // écouteurs
    if (!demo) {
      this.input.keyboard?.on('keydown-ESC', this.onEscape);
      this.input.keyboard?.on('keydown-M', this.onMute);
      this.input.keyboard?.on('keydown-TAB', this.onToggleMap);
      if (this.miniMap) this.input.keyboard?.addCapture('TAB'); // sans cela, Tab déplace le focus du navigateur hors du jeu
    }
    if (tut) {
      this.input.keyboard?.on('keydown-ENTER', this.onEnter);
      this.input.keyboard?.on('keydown-SPACE', this.onSpaceEnd);
      this.input.keyboard?.on('keydown', this.onAnyKey);
    }
    // Musique de fond : jamais en démo (arcade : on attire l'œil, pas l'oreille) ; basse pendant le tutoriel ; fondu d'entrée.
    if (!demo) {
      const music = getMusic();
      music.setMuted(false); // comme les effets sonores : la coupure (M) vaut pour la durée d'une partie (remise aussi à zéro par stop())
      music.setDucked(false);
      music.start({ level: tut ? TUTORIAL_MUSIC_LEVEL : 1 });
      this.musicStarted = true;
    }
    window.addEventListener('blur', this.onWindowBlur);
    this.game.events.on(Phaser.Core.Events.HIDDEN, this.onGameHidden);
    this.offLanguage = onLanguageChange(() => this.retranslate());
    // mémorise l'état « tenu » initial des boutons Start pour ne pas déclencher une pause fantôme
    this.pollPadStart();
    this.padEdge(PAD_SELECT_BUTTON);
    this.padEdge(PAD_A_BUTTON);
  }

  /** Affiche une erreur lisible puis retourne au menu (niveau introuvable, session vide). */
  private showFatalError(): void {
    this.failed = true;
    this.add
      .text(GAME_WIDTH / 2, GAME_HEIGHT / 2, t('game.error.level'), { fontFamily: 'monospace', fontSize: '24px', color: '#ff8a8a', align: 'center' })
      .setOrigin(0.5);
    const back: MenuSceneData | undefined = this.session.demo ? { afterDemo: true } : undefined;
    this.time.delayedCall(2200, () => this.scene.start(SCENE_KEYS.Menu, back));
  }

  // ───────────────────────────── Construction de salle ─────────────────────────────

  private buildRoom(reason: 'start' | 'next' | 'restart'): void {
    const s = this.sim.state;
    this.npcTalk.clear(); // les dialogues de PNJ repartent à zéro à chaque salle
    this.prevInteract.fill(false);
    this.roomView?.destroy();
    this.enemyViews.clear();
    this.projViews.clear();
    this.fx.clear();
    this.specialFx.clear();
    this.callFx.clear();
    this.darkRoom?.destroy();
    this.darkRoom = null;
    this.roomView = new RoomView(this.ctx, this.level, this.sim.room);
    this.lifeViews.build(this.sim.room);
    // salle sombre : couche d'obscurité (au-dessus du monde, sous le HUD) ; message d'équipe à la première
    if (this.sim.room.dark) {
      this.darkRoom = new DarkRoomView(this, this.rig, this.sim.room, this.roomView.widthPx, this.roomView.heightPx);
      if (!this.darkIntroShown) this.darkIntroDelayMs = 1600;
    } else {
      this.darkIntroDelayMs = -1;
    }
    this.viewRoomIndex = s.roomIndex;
    this.forceRebuild = false;
    this.rig.setRoom(this.roomView.widthPx, this.roomView.heightPx, this.roomView.backgroundColor);
    s.players.forEach((p, i) => this.playerViews[i]?.interp.reset(p.pos.x, p.pos.y));
    this.snapCameras = true;
    this.sinceEnterMs = 0;
    this.overlay.onRoomEntered(this.sim.room, s.roomIndex, reason);
  }

  // ───────────────────────────── Boucle ─────────────────────────────

  update(_time: number, delta: number): void {
    if (this.failed) return;
    const dt = delta > 0 && Number.isFinite(delta) ? Math.min(delta, 250) : 0;
    // Autoplay : une manette ne compte pas toujours comme un geste, on retente régulièrement de reprendre le contexte audio.
    this.musicNudgeMs += dt;
    if (this.musicNudgeMs >= MUSIC_NUDGE_MS) {
      this.musicNudgeMs = 0;
      if (this.musicStarted) getMusic().nudge();
    }

    if (this.leaving) {
      this.leaving.elapsedMs += dt;
      this.overlay.setExtraFade(Math.min(1, this.leaving.elapsedMs / this.leaving.fadeMs));
      if (this.leaving.elapsedMs >= this.leaving.fadeMs) {
        const { key, data } = this.leaving;
        this.leaving = null;
        this.scene.start(key, data);
        return;
      }
    }

    // Partie réseau : boucle séparée (hôte : simulation + diffusion ; invité : miroir), le reste de `update` est le chemin LOCAL, inchangé.
    if (this.net) {
      this.updateNet(dt);
      return;
    }

    // Démo : chronomètre en temps réel + détection d'activité (toute action du joueur interrompt la démo).
    const demoFlow = this.demoFlow;
    if (demoFlow) {
      const exit = demoFlow.update(dt, this.demoWatcher?.poll() ?? false);
      if (exit) this.leaveDemo(exit.fadeMs);
    } else {
      if (this.pollPadStart() && !this.leaving) {
        if (this.paused) this.closePause();
        else this.openPause(pauseOwnerForPad(this.lastStartPad));
      }

      this.updatePadDisconnect();
    }

    if (this.paused) {
      this.updatePause();
      this.syncViews(0, false, 1);
      return;
    }

    const state = this.sim.state;
    // Démo : les entrées humaines ne sont JAMAIS lues (le pilote automatique joue seul) ; elles ne servent qu'à sortir.
    // B (utiliser le cœur) est masqué tant qu'il n'a pas été relâché après l'ouverture de la scène / la fermeture de la pause : B y est « retour », il ne doit jamais soigner par ricochet
    const cur: TickInputs = demoFlow ? {} : this.heartGuard.filter(inputManager.poll());
    this.lastPolled = cur;
    this.trackNpcTalk(cur); // PNJ (niveau bonus) : un appui sur Action à portée fait avancer le dialogue
    this.latched = mergeTickInputs(this.latched, cur);
    const plan = planSteps(this.accumulatorMs, dt, SIM_STEP_MS, MAX_STEPS_PER_FRAME);
    this.accumulatorMs = plan.accumulatorMs;
    let stepped = false;
    // Tutoriel : zones du HUD visibles (condition `regionVisible`) et touches de saut / de confirmation des manettes.
    const tutorial = this.tutorial;
    const regionIds = tutorial && this.huds[0] ? visibleRegionIds(this.huds[0].regions()) : [];
    if (tutorial) this.pollTutorialPad();
    if (!this.leaving) {
      for (let i = 0; i < plan.steps; i++) {
        let inputs = i === 0 ? (this.latched ?? cur) : cur;
        // Tutoriel : le partenaire scripté est le joueur 1 (entrées posées À CHAQUE pas, jamais fusionnées ni mémorisées).
        if (tutorial) inputs = tutorial.decorate(inputs, state);
        if (this.demoPilot) inputs = { 0: this.demoPilot.decide(state) };
        const events = this.sim.step(SIM_STEP_MS, inputs);
        if (i === 0) this.latched = null;
        stepped = true;
        this.autoSaver?.handleEvents(events); // début de salle, fin de niveau, et (en pleine salle) perte / reprise d'équipement et de cœur
        for (let k = 0; k < events.length; k++) this.handleEvent(events[k], state);
        if (tutorial) {
          tutorial.observe(events, state, regionIds);
          for (const id of tutorial.takeKnockDowns()) this.sim.knockDown(id, TUTORIAL_GEAR_TTL_MS); // chute scénarisée (relevage, mort d'équipe) ; l'équipement perdu reste longtemps au sol (le joueur lit avant de relever)
          for (const a of tutorial.takeScripted()) applyScripted(this.sim, a); // blessure / cœurs posés (soin d'un coéquipier)
        }
      }
    }
    if (state.roomIndex !== this.viewRoomIndex || this.forceRebuild) this.buildRoom(this.pendingReason);
    this.syncViews(dt, stepped, plan.alpha);
    this.demoOverlay?.update(demoFlow?.elapsedMs ?? 0);

    if (this.finishing && !this.leaving) {
      this.finishMs += dt;
      if (this.finishMs >= CELEBRATION_MS) {
        if (this.tutorial) this.showTutorialEnd();
        else if (demoFlow) this.leaveDemo(ATTRACT_TIMEOUT_FADE_MS); // niveau terminé pendant la démo : retour au menu, rien n'est enregistré
        else this.finishLevel();
      }
    }
  }

  /** Synchronise vues, caméras, FX, HUD et bandeaux avec l'état courant. */
  private syncViews(dtMs: number, stepped: boolean, alpha: number, timeOverrideMs?: number): void {
    const s = this.sim.state;
    const timeMs = timeOverrideMs ?? s.timeMs; // invité réseau : temps d'animation interpolé entre deux instantanés
    this.sinceEnterMs += dtMs;

    for (let i = 0; i < this.playerViews.length; i++) {
      const p = s.players[i];
      if (p) this.playerViews[i].update(p, timeMs, stepped, alpha, reviveRatioFor(p, s.players), dtMs);
    }
    // porteur(s) de lanterne du pont de lumière : halo doré (rendu seulement)
    const bearers = lanternBearers(s, this.sim.room);
    for (let i = 0; i < this.playerViews.length; i++) {
      const b = bearers.find((x) => x.playerId === i);
      this.playerViews[i].setLantern(b ? b.radiusPx : null);
    }
    this.enemyViews.sync(s.room.enemies, timeMs, stepped, alpha, dtMs);
    this.projViews.sync(s.room.projectiles, stepped, alpha);
    this.lifeViews.sync(s, timeMs);

    const exitOpen = this.sim.isExitOpen();
    this.roomView?.update(s, timeMs, exitOpen);
    this.darkRoom?.update(s, timeMs, (id) => {
      const pv = this.playerViews[id];
      return pv ? torchLightPos(pv.x, pv.y) : null;
    });
    this.updateDarkIntro(dtMs);

    const snap = this.snapCameras;
    this.snapCameras = false;
    if (this.net) {
      // réseau : une seule caméra (vue 0), sur le héros de CET appareil
      const mine = this.playerViews[this.net.info.localPlayerId];
      if (mine) this.rig.follow(0, { x: mine.x, y: mine.y - 3 }, dtMs, snap);
    } else {
      for (let i = 0; i < this.playerViews.length; i++) {
        const pv = this.playerViews[i];
        this.rig.follow(i, { x: pv.x, y: pv.y - 3 }, dtMs, snap);
      }
    }

    this.fx.update(dtMs);
    this.specialFx.update(dtMs);
    this.callFx.update(s, this.callPosOf);

    const banners = this.overlay.activeBanners();
    for (let i = 0; i < this.huds.length; i++) {
      this.huds[i].update({ state: s, room: this.sim.room, dtMs, timeMs, exitOpen, camCenter: this.rig.centerOf(i), banners, npcTalk: this.npcTalk });
    }
    this.teamPanel?.update(s, this.sim.room, dtMs);
    // carte : TOUJOURS mise à jour (même masquée ou en pause : la découverte continue) ; centre de la caméra de chaque vue pour s'estomper sous un héros (1 vue comme 2-4 vues)
    this.miniMap?.update(s, this.sim.room, dtMs, timeMs, this.mapCenterOf);
    this.updateTutorialHud(dtMs);
    this.overlay.update({
      phase: s.phase,
      phaseTimerMs: s.phaseTimerMs,
      dtMs,
      sinceEnterMs: this.sinceEnterMs,
      exitOpen,
      bosses: this.enemyViews.bossBars,
    });
  }

  /** Message d'équipe de la première salle sombre : affiché après un court délai (laisse passer la bannière de salle). */
  private updateDarkIntro(dtMs: number): void {
    if (this.darkIntroDelayMs < 0) return;
    this.darkIntroDelayMs -= dtMs;
    if (this.darkIntroDelayMs > 0) return;
    this.darkIntroDelayMs = -1;
    this.darkIntroShown = true;
    for (const h of this.huds) h.showToast(t('hud.torch.first'), 0xffc86a, 4200);
  }

  // ───────────────────────────── Événements ─────────────────────────────

  private playerPos(id: PlayerId, state: GameState): Vec2 {
    return state.players[id]?.pos ?? { x: 0, y: 0 };
  }

  private handleEvent(e: SimEvent, state: GameState): void {
    const snd = sfxForEvent(e);
    if (snd) this.sfx.play(snd);
    const fx = this.fx;
    switch (e.type) {
      case 'roomEntered':
        if (e.reason === 'start' && this.roomView && this.viewRoomIndex === e.roomIndex) break; // déjà construite à la création
        this.forceRebuild = true;
        this.pendingReason = e.reason;
        break;
      case 'playerHit': {
        fx.hit(e.pos.x, e.pos.y);
        fx.damageNumber(e.pos.x, e.pos.y - 4, e.damage, 0xff6a6a, true);
        this.playerViews[e.playerId]?.flashHit();
        this.rig.shake(110, 0.004, e.playerId);
        break;
      }
      case 'playerDown': {
        const pos = this.playerPos(e.playerId, state);
        fx.downBurst(pos.x, pos.y);
        if (this.downs[e.playerId] !== undefined) this.downs[e.playerId]++;
        const downed = state.players[e.playerId];
        if (downed) {
          const name = t(`character.${downed.characterId}.name`);
          for (let j = 0; j < this.huds.length; j++) {
            const owner = playerOfView(this.net?.info.localPlayerId ?? null, j); // joueur dont le HUD est la vue j (identité hors réseau)
            if (owner !== e.playerId && state.players[owner]?.status === 'alive') this.huds[j].showToast(t('game.allyDown', { name }), PLAYER_COLORS[e.playerId], 2400);
          }
        }
        this.rig.shake(240, 0.006, e.playerId);
        break;
      }
      case 'playerRevived': {
        const pos = this.playerPos(e.playerId, state);
        fx.reviveBurst(pos.x, pos.y);
        break;
      }
      case 'reviveInterrupted': {
        const pos = this.playerPos(e.targetId, state);
        fx.burst(pos.x, pos.y - 6, 5, 0xff9a9a, 28, 300, 40);
        break;
      }
      case 'teamWipe':
        this.overlay.flash(0xb01830, 0.55, 700);
        this.rig.shake(450, 0.01);
        break;
      case 'enemyHit': {
        fx.hit(e.pos.x, e.pos.y);
        fx.damageNumber(e.pos.x, e.pos.y - 6, e.damage, damageNumberColor(e.byPlayer));
        break;
      }
      case 'enemyDied': {
        const tier = spriteTier(e.kind); // 'small' | 'mini' (demi-boss) | 'boss'
        fx.enemyDeath(e.pos.x, e.pos.y, e.kind, tier !== 'small');
        if (e.byPlayer !== null && this.kills[e.byPlayer] !== undefined) this.kills[e.byPlayer]++;
        if (tier === 'boss') {
          this.rig.shake(700, 0.012);
          this.overlay.flash(0xffffff, 0.7, 500);
        } else if (tier === 'mini') {
          this.rig.shake(380, 0.008);
          this.overlay.flash(0xffffff, 0.35, 300);
        }
        break;
      }
      case 'enemySpawned':
        fx.spawnPoof(e.pos.x, e.pos.y, 0xc8b0ff);
        break;
      case 'pickupDropped':
        // la nourriture apparaît dans un éclat doré (le halo permanent est dessiné par LifeViews) ; pas d'éclat pendant la défaite d'équipe (le cœur perdu n'existera plus à la reprise : salle neuve)
        if (state.phase === 'wipe') break;
        fx.sparkles(e.pos.x, e.pos.y - 4, pickupHaloColor(e.kind), 7, 6);
        break;
      case 'pickupCollected': {
        const pos = this.playerPos(e.playerId, state);
        fx.sparkles(pos.x, pos.y - 6, 0xff8fa0, 9, 7);
        fx.ring(pos.x, pos.y, 0xffe27a, 18, 360);
        // « +½ ♥ » / « +♥ » si le soin est complet, « +N PV » quand il est plafonné au manque du joueur
        const txt = pickupTextFor(e.kind, e.healed);
        fx.floatText(pos.x, pos.y - 12, t(txt.key, txt.params), pickupTextColor(e.kind), 900, 16, 8);
        break;
      }
      case 'heartStored': {
        // le cœur / demi-cœur est RANGÉ dans l'emplacement (aucun soin) : petit éclat et texte flottant discret ; FUSION (demi-cœur → cœur entier) : plus d'éclats, couleur du cœur entier, « Cœur complet »
        const pos = this.playerPos(e.playerId, state);
        const merged = e.merged === true;
        const shown = merged ? 'full' : e.kind;
        fx.sparkles(pos.x, pos.y - 6, pickupHaloColor(shown), merged ? 9 : 6, 6);
        fx.floatText(pos.x, pos.y - 12 - e.playerId * 9, t(heartStoredTextKey(e.kind, merged)), pickupTextColor(shown), merged ? 1100 : 900, 15, 8); // décalé par joueur : deux rangements côte à côte restent lisibles
        break;
      }
      case 'heartUsed': {
        // B : le cœur rangé soigne `targetId` (soi ou un allié) : éclat sur la cible, anneau et « +N PV » (même texte que les autres soins)
        const fxSpec = heartUsedFx(e.kind, e.amount);
        const dest = this.playerPos(e.targetId, state);
        fx.sparkles(dest.x, dest.y - 6, fxSpec.color, fxSpec.sparkles, 7);
        fx.ring(dest.x, dest.y, 0xffe27a, 18, 360);
        fx.floatText(dest.x, dest.y - 12, t('loot.crystal.heal', { n: Math.round(e.amount) }), fxSpec.color, 1000, 18, 8);
        break;
      }
      case 'crystalUsed': {
        const pos = this.playerPos(e.playerId, state);
        fx.burst(e.pos.x, e.pos.y - 6, 14, CRYSTAL_HALO_COLOR, 46, 520, -10);
        fx.ring(e.pos.x, e.pos.y, CRYSTAL_HALO_COLOR, 30, 520);
        fx.sparkles(pos.x, pos.y - 6, CRYSTAL_HALO_COLOR, 12, 8);
        fx.floatText(pos.x, pos.y - 12, t('loot.crystal.heal', { n: e.healed }), CRYSTAL_HALO_COLOR, 1000, 18, 8);
        break;
      }
      case 'gearDropped':
        // l'objet apparaît dans un éclat de la couleur de son niveau (le halo permanent est dessiné par LifeViews)
        fx.sparkles(e.pos.x, e.pos.y - 4, gearLevelColor(e.item.level), e.scattered ? 5 : 8, 6);
        break;
      case 'gearPicked': {
        const pos = this.playerPos(e.playerId, state);
        const picker = state.players[e.playerId];
        const ranged = picker ? CHARACTERS[picker.characterId].attack.kind === 'ranged' : false;
        fx.sparkles(pos.x, pos.y - 6, gearPickedColor(e.item), 10, 7);
        fx.ring(pos.x, pos.y, gearPickedColor(e.item), 20, 380);
        // « Bottes ailées III : +30 % vitesse » (retour à la ligne : le texte reste dans la vue en écran partagé)
        fx.floatText(pos.x, pos.y - 14, gearPickedText(e.item, ranged, t), gearPickedColor(e.item), 1500, 18, 8, GEAR_FLOAT_WRAP_PX);
        break;
      }
      case 'gearSwapped': {
        // échange manuel : l'accessoire équipé s'annonce comme un ramassage ; l'ancien (lâché aux pieds) arrive dans le `gearDropped` suivant
        const pos = this.playerPos(e.playerId, state);
        fx.sparkles(pos.x, pos.y - 6, gearPickedColor(e.item), 10, 7);
        fx.ring(pos.x, pos.y, gearPickedColor(e.item), 20, 380);
        fx.floatText(pos.x, pos.y - 14, gearSwappedText(e.item, t), gearPickedColor(e.item), 1500, 18, 8, GEAR_FLOAT_WRAP_PX);
        break;
      }
      case 'buffDropped':
        fx.sparkles(e.pos.x, e.pos.y - 4, buffColor(e.kind), 8, 6);
        break;
      case 'buffStarted': {
        // le bonus (ramassé, ou reçu du cor de guerre d'un allié) démarre : anneau et texte flottant de la couleur du bonus
        const pos = this.playerPos(e.playerId, state);
        const holder = state.players[e.playerId];
        const buff = holder?.loadout?.buffs?.find((b) => b.kind === e.kind);
        fx.sparkles(pos.x, pos.y - 6, buffColor(e.kind), 10, 7);
        fx.ring(pos.x, pos.y, buffColor(e.kind), 20, 380);
        fx.floatText(pos.x, pos.y - 14, buffStartedText(e.kind, buff?.power, e.durationMs, t), buffColor(e.kind), 1500, 18, 8, GEAR_FLOAT_WRAP_PX);
        break;
      }
      case 'bossTactic': {
        // tactiques de boss : sursaut de la couleur de la tactique autour du boss (aucun effet sur l'état) ; code 0 : rien
        const boss = state.room.enemies.find((q) => q.id === e.enemyId);
        if (boss && e.kind > 0) fx.ring(boss.pos.x, boss.pos.y, tacticColor(e.kind), 22, 420);
        break;
      }
      case 'itemSeized':
        // un boss confisque un bonus : petite gerbe sombre à l'endroit où il était
        fx.burst(e.pos.x, e.pos.y - 4, 8, 0x7a5a9a, 40, 420, 50);
        break;
      case 'vampireHeal': {
        // +1 PV de l'anneau du vampire : petit texte rouge sombre, discret (il peut tomber souvent)
        const pos = this.playerPos(e.playerId, state);
        fx.floatText(pos.x, pos.y - 12, t('gear.vampire.heal', { n: e.healed }), 0xff5a7a, 700, 14, 8);
        break;
      }
      case 'gearRecoverable': {
        // joueur RELEVÉ : « Reprends tes objets ! » à sa couleur (ses objets restés au sol portent un anneau de la même couleur, dessiné par LifeViews) ; jamais émis sans objet récupérable
        const pos = this.playerPos(e.playerId, state);
        const color = PLAYER_COLORS[e.playerId] ?? 0xffffff;
        fx.ring(pos.x, pos.y, color, 24, 520);
        fx.floatText(pos.x, pos.y - 18, gearRecoverableText(t), color, 2200, 18, 9, GEAR_FLOAT_WRAP_PX);
        break;
      }
      case 'gearLost': {
        // les icônes éclatent (une gerbe par objet, de la couleur de son niveau), puis « Équipement perdu ! »
        const pos = this.playerPos(e.playerId, state);
        for (const item of e.items) fx.burst(pos.x, pos.y - 6, 9, gearLevelColor(item.level), 64, 560, 70, 1.4);
        fx.floatText(pos.x, pos.y - 16, t('gear.lost'), 0xff6a6a, 1500, 20, 9);
        break;
      }
      case 'specialUsed': {
        const caster = state.players[e.playerId];
        const def = caster ? CHARACTERS[caster.characterId]?.special : undefined;
        const allies =
          e.kind === 'healNova'
            ? state.players.filter((q) => q.status === 'alive').map((q) => ({ id: q.id, x: q.pos.x, y: q.pos.y }))
            : undefined;
        this.specialFx.play({
          playerId: e.playerId,
          kind: e.kind,
          pos: e.pos,
          dir: e.dir,
          aim: e.aim,
          casterPos: caster?.pos,
          heroFrame: caster ? heroFrame(caster.characterId, e.dir, 0, 'attack') : undefined,
          playerColor: PLAYER_COLORS[e.playerId] ?? 0xffffff,
          def,
          name: def ? t(def.nameKey) : '',
          allies: allies && def ? allies.filter((q) => Math.hypot(q.x - e.pos.x, q.y - e.pos.y) <= def.radius + 4) : allies,
          healText: t('specialhud.heal'),
        });
        this.playerViews[e.playerId]?.flashSpecial();
        break;
      }
      case 'callStarted': {
        // petit éclat de départ à l'appui ; les ondes (monde et bords de vue) sont dessinées à partir de GameState
        const pos = this.playerPos(e.playerId, state);
        fx.ring(pos.x, pos.y, PLAYER_COLORS[e.playerId] ?? 0xffffff, 20, 420);
        break;
      }
      case 'specialReady': {
        this.hudOf(e.playerId)?.flashSpecialReady();
        const pos = this.playerPos(e.playerId, state);
        this.specialFx.readyFlash(pos.x, pos.y, PLAYER_COLORS[e.playerId] ?? 0xffffff);
        break;
      }
      case 'projectileFired':
        fx.burst(e.pos.x, e.pos.y, 3, 0xffffff, 26, 180, 0);
        break;
      case 'bossPhase':
        if (spriteTier(e.kind) === 'mini') {
          this.rig.shake(400, 0.008);
          this.overlay.flash(0xffffff, 0.3, 300);
        } else {
          this.rig.shake(600, 0.011);
          this.overlay.flash(0xffffff, 0.5, 400);
        }
        break;
      case 'statueRotated': {
        const c = this.roomView?.mechanismPartCenter(e.mechanismId, e.index);
        if (c) {
          fx.ring(c.x, c.y, 0x7af0ff, 26, 420);
          fx.burst(c.x, c.y - 6, 10, 0xbfeaff, 40, 450, 20);
          fx.dust(c.x, c.y + 6, 6, 8);
        }
        this.rig.shake(100, 0.0025);
        break;
      }
      case 'hourglassFlipped': {
        const c = this.roomView?.centerOfMechanism(e.mechanismId);
        if (c) {
          fx.pulse(c.x, c.y, 0xffc24a);
          fx.ring(c.x, c.y, 0xffe08a, 28, 500);
          fx.sparkles(c.x, c.y - 6, 0xffe08a, 10, 8);
        }
        break;
      }
      case 'hourglassEmpty': {
        const c = this.roomView?.centerOfMechanism(e.mechanismId);
        if (c) {
          fx.ring(c.x, c.y, 0xff4a3a, 34, 600);
          fx.burst(c.x, c.y - 4, 10, 0xff6a4a, 44, 500, 30);
        }
        this.rig.shake(160, 0.004);
        for (let j = 0; j < this.huds.length; j++) {
          if (state.players[playerOfView(this.net?.info.localPlayerId ?? null, j)]?.status === 'alive') this.huds[j].showToast(t('hud.hourglass.emptyToast'), 0xff7a4a, 2600);
        }
        break;
      }
      case 'gateClosed': {
        const c = this.roomView?.mechanismPartCenter(e.mechanismId, Math.max(0, e.closedCount - 1));
        if (c) {
          fx.dust(c.x, c.y + 4, 8, 8);
          fx.ring(c.x, c.y, 0xc8c0b0, 18, 300);
        }
        this.rig.shake(120, 0.003);
        break;
      }
      case 'brazierLit': {
        const c = this.roomView?.centerOfMechanism(e.brazierId);
        if (c) {
          fx.pulse(c.x, c.y - 4, 0xffb347);
          fx.ring(c.x, c.y - 2, 0xffd08a, 30, 520);
          fx.burst(c.x, c.y - 6, 12, 0xffa03c, 46, 600, -24);
          fx.sparkles(c.x, c.y - 8, 0xffe0a0, 10, 8);
        }
        this.hudOf(e.playerId)?.showToast(t('hud.brazier.lit'), 0xffc86a, 1500);
        break;
      }
      case 'torchRefueled': {
        const pos = this.playerPos(e.playerId, state);
        fx.sparkles(pos.x, pos.y - 4, 0xffc860, 14, 9);
        fx.ring(pos.x, pos.y, 0xffd27a, 26, 450);
        const c = this.roomView?.centerOfMechanism(e.brazierId);
        if (c) fx.pulse(c.x, c.y - 4, 0xffd27a);
        this.hudOf(e.playerId)?.showToast(t('hud.torch.refueled'), 0xffd27a, 1400);
        this.hudOf(e.playerId)?.flashTorch(state.timeMs);
        break;
      }
      case 'torchLow':
        this.hudOf(e.playerId)?.showToast(t('hud.torch.low'), 0xffa040, 3200);
        this.hudOf(e.playerId)?.flashTorch(state.timeMs, 1400);
        break;
      case 'torchOut': {
        const pos = this.playerPos(e.playerId, state);
        fx.burst(pos.x, pos.y - 8, 7, 0xa8a8b8, 22, 650, -14);
        this.hudOf(e.playerId)?.showToast(t('hud.torch.out'), 0xff5a5a, 3200);
        this.hudOf(e.playerId)?.flashTorch(state.timeMs, 1400);
        break;
      }
      case 'mechanismChanged': {
        const c = this.roomView?.centerOfMechanism(e.mechanismId);
        if (c && e.active) fx.pulse(c.x, c.y, 0xffe27a);
        else if (c && e.expired === true) fx.pulse(c.x, c.y, 0xff6a5a); // levier à fenêtre qui retombe
        break;
      }
      case 'keyPicked': {
        const pos = this.playerPos(e.playerId, state);
        fx.sparkles(pos.x, pos.y - 4, PLAYER_COLORS[e.playerId], 12, 8);
        this.hudOf(e.playerId)?.showToast(t('hud.key.have'), PLAYER_COLORS[e.playerId]);
        break;
      }
      case 'doorOpened': {
        const c = this.roomView?.centerOfMechanism(e.doorId);
        if (c) {
          fx.dust(c.x, c.y, 10, 10);
          fx.ring(c.x, c.y, 0xfff6c8, 26, 450);
        }
        this.rig.shake(160, 0.003);
        break;
      }
      case 'runeProgress': {
        const rs = state.room.mechanisms.find((m) => m.id === e.mechanismId);
        const idx = rs && rs.type === 'runePuzzle' ? rs.lastPedestal : -1;
        const c = (idx >= 0 ? this.roomView?.pedestalCenter(e.mechanismId, idx) : null) ?? this.roomView?.centerOfMechanism(e.mechanismId);
        if (c) {
          if (e.ok) fx.sparkles(c.x, c.y - 6, 0x9affc8, 8, 7);
          else {
            fx.burst(c.x, c.y - 4, 8, 0xff5a5a, 40, 380, 60);
            this.rig.shake(140, 0.004);
          }
        }
        break;
      }
      case 'objectiveCompleted': {
        const def = this.level.objectives.find((o) => o.id === e.objectiveId);
        const pos = this.playerPos(e.playerId, state);
        fx.sparkles(pos.x, pos.y - 6, 0x7dffb0, 14, 9);
        fx.ring(pos.x, pos.y, 0x7dffb0, 30, 520);
        if (def) this.hudOf(e.playerId)?.showToast(`${t('hud.done')} - ${t(def.labelKey)}`, 0x8dffa8);
        break;
      }
      case 'roomCleared': {
        const c = this.roomView?.exitCenterPx;
        if (c) fx.confetti(c.x, c.y, 60, 24);
        break;
      }
      case 'levelCompleted': {
        const c = this.roomView?.exitCenterPx ?? { x: 0, y: 0 };
        fx.confetti(c.x, c.y, 120, 70);
        this.finishing = true;
        this.finishMs = 0;
        break;
      }
      default:
        break;
    }
  }

  // ───────────────────────────── Partie réseau ─────────────────────────────

  /** HUD du joueur `id` (undefined s'il n'en a pas : en réseau, seul le joueur de CET appareil en a un). Hors réseau : `huds[id]`, comme toujours. */
  private hudOf(id: PlayerId): PlayerHud | undefined {
    return this.huds[viewOfPlayer(this.net?.info.localPlayerId ?? null, id)];
  }

  /** Branche la scène sur les sessions réseau (créées par le salon, rangées dans `netRuntime`) : bandeau d'état, fin de partie, perte de l'hôte, perte d'un invité. */
  private initNet(info: NetSessionInfo, host: HostSessionApi | null, client: ClientSessionApi | null): void {
    const net: NetMode = { info, host, client, clock: new MirrorClock(), gate: new SnapshotGate(), hud: null, lastSnapAtMs: null, mask: null, offs: [], warned: false };
    this.net = net;
    net.hud = new NetGameHud(this.ctx, info.localPlayerId, info.names);
    if (client) {
      net.hud.setStall('waiting'); // jusqu'au premier instantané : « En attente de l'hôte… »
      // l'hôte met fin à la partie (niveau terminé, il quitte) : tout le monde retourne au salon, la liaison reste ouverte
      net.offs.push(
        client.onEnd((reason) => {
          if (this.leaving || this.failed) return;
          this.leaveToLobby(noticeForEnd(reason));
        }),
      );
      // l'hôte est perdu ou a fermé le salon : retour au menu avec un message
      net.offs.push(
        client.onClosed((closed) => {
          if (this.leaving || this.failed) return;
          this.leaveToMenu(noticeForClose(closed) ?? undefined);
        }),
      );
    }
    if (host) {
      // un invité perdu : sa partie continue sans lui (frame vide, son héros reste immobile) ; on le dit
      net.offs.push(
        host.onPeerEvent((e) => {
          if (e.type === 'joined') return;
          this.huds[0]?.showToast(t('net.game.peerLost', { name: e.name }), 0xff9a6a, 3200);
        }),
      );
    }
  }

  /** Boucle d'une partie réseau (appelée par `update` à la place du chemin local). */
  private updateNet(dt: number): void {
    const net = this.net as NetMode;
    const now = performance.now(); // même horloge que le salon : les sessions mesurent leurs silences avec elle
    // Pause : le menu s'ouvre et se ferme comme d'habitude, mais la partie CONTINUE (docs/NET.md § 7.5) ; pas de pause « manette déconnectée » en réseau.
    if (this.pollPadStart() && !this.leaving) {
      if (this.paused) this.closePause();
      else this.openPause(pauseOwnerForPad(this.lastStartPad));
    }
    if (this.paused) this.updatePause();
    if (net.host) this.updateNetHost(net, net.host, dt, now);
    else if (net.client) this.updateNetClient(net, net.client, dt, now);

    // Fin de niveau : la célébration puis, côté hôte, fin de la partie pour tous (le salon) ; l'invité attend le message `end` de l'hôte.
    if (this.finishing && !this.leaving) {
      this.finishMs += dt;
      if (levelEndAction(net.info.role, true, this.finishMs, CELEBRATION_MS) === 'endGame' && net.host) {
        net.host.endGame('levelCompleted');
        this.leaveToLobby(noticeForEnd('levelCompleted'));
      }
    }
  }

  /** Hôte : simulation à 60 Hz avec SES entrées (joueur 0) et celles des invités, instantané diffusé par la session tous les 3 pas. */
  private updateNetHost(net: NetMode, host: HostSessionApi, dt: number, now: number): void {
    const state = this.sim.state;
    let stepped = false;
    let alpha = 1;
    if (!this.leaving) {
      host.update(now);
      // B (utiliser le cœur) masqué tant qu'il n'a pas été relâché ; menu de pause ouvert : le joueur local ne pilote plus (frame vide), la partie continue
      const cur: TickInputs = this.paused ? {} : this.heartGuard.filter(inputManager.poll());
      this.lastPolled = cur;
      this.latched = mergeTickInputs(this.latched, cur);
      const plan = planSteps(this.accumulatorMs, dt, SIM_STEP_MS, MAX_STEPS_PER_FRAME);
      this.accumulatorMs = plan.accumulatorMs;
      alpha = plan.alpha;
      for (let i = 0; i < plan.steps; i++) {
        const local = i === 0 ? (this.latched ?? cur) : cur; // appuis courts conservés comme en local
        const inputs = composeHostInputs(host.pollRemoteInputs(), localNetFrame(this.paused, local));
        const events = this.sim.step(SIM_STEP_MS, inputs);
        if (i === 0) this.latched = null;
        stepped = true;
        host.afterStep(state, events); // accumule les événements, émet un instantané tous les 3 pas
        for (let k = 0; k < events.length; k++) this.handleEvent(events[k], state);
      }
    }
    if (state.roomIndex !== this.viewRoomIndex || this.forceRebuild) this.buildRoom(this.pendingReason);
    this.syncViews(dt, stepped, alpha);
    net.hud?.update(state, host.connectedMask(), dt);
  }

  /** Invité : AUCUN pas de simulation. Envoie ses entrées, applique le dernier instantané reçu au miroir, rejoue les événements reçus, interpole avec un intervalle de retard. */
  private updateNetClient(net: NetMode, client: ClientSessionApi, dt: number, now: number): void {
    const state = this.sim.state;
    if (!this.leaving) {
      client.update(now); // peut fermer la session (hôte perdu) : `leaveToMenu` est alors déjà parti
      if (!this.leaving) {
        const cur: TickInputs = this.paused ? {} : this.heartGuard.filter(inputManager.poll());
        this.lastPolled = cur;
        client.sendInput(localNetFrame(this.paused, cur) ?? NET_EMPTY_FRAME, now); // la session cadence (30 Hz) et mémorise les appuis courts
        const snap = client.takeSnapshot();
        if (snap && net.gate.accept(snap)) this.applyNetSnapshot(net, snap);
      }
    }
    if (state.roomIndex !== this.viewRoomIndex || this.forceRebuild) this.buildRoom(this.pendingReason);
    const view = net.clock.advance(dt);
    this.syncViews(dt, view.stepped, view.alpha, net.clock.hasSnapshot ? view.timeMs : undefined);
    net.hud?.setStall(stallStatus(now, net.lastSnapAtMs));
    net.hud?.update(state, net.mask, dt);
  }

  /** Applique un instantané : état (validé par le miroir), horloge d'interpolation, joueurs perdus, événements (sons, FX, textes) ; un état invalide quitte la partie. */
  private applyNetSnapshot(net: NetMode, snap: NetSnapshot): void {
    const result = this.sim.applyMirrorState(snap.state);
    if (!result.ok) {
      console.warn('[net] état reçu rejeté :', result.reason);
      this.leaveToMenu({ code: 'protocolError' });
      return;
    }
    const state = this.sim.state;
    net.clock.feed(state.timeMs, snap.intervalMs);
    net.lastSnapAtMs = snap.receivedAtMs;
    for (const id of lostPeers(net.mask, snap.connectedMask, state.playerCount, net.info.localPlayerId)) {
      this.huds[0]?.showToast(t('net.game.peerLost', { name: playerDisplayName(net.info.names, id) }), 0xff9a6a, 3200);
    }
    net.mask = snap.connectedMask;
    // un événement mal formé ne doit jamais faire tomber le rendu
    for (const e of snap.events) {
      try {
        this.handleEvent(e, state);
      } catch (err) {
        if (!net.warned) {
          net.warned = true;
          console.warn('[net] événement reçu ignoré :', err);
        }
      }
    }
  }

  /** Quitter la partie depuis le menu de pause : l'hôte met fin à la partie pour tous et retourne au salon ; l'invité part (session libérée) et retourne au menu, sans message. */
  private quitNetGame(): void {
    const net = this.net;
    if (!net || this.leaving) return;
    if (net.host) {
      net.host.endGame('hostQuit');
      this.leaveToLobby();
    } else this.leaveToMenu();
  }

  /** Retour au salon réseau : la session (liaisons) survit, le salon la retrouve dans `netRuntime`. */
  private leaveToLobby(notice?: NetNotice): void {
    const data: NetLobbySceneData = { entry: 'return', ...(notice ? { notice } : {}) };
    this.leaveTo(SCENE_KEYS.NetLobby, data);
  }

  /** Sortie du multijoueur : la session est libérée (`leave` envoyé, liaisons fermées) puis retour au menu, avec un message éventuel. */
  private leaveToMenu(notice?: NetNotice): void {
    if (this.leaving) return;
    clearNetRuntime();
    const data: MenuSceneData | undefined = notice ? { notice } : undefined;
    this.leaveTo(SCENE_KEYS.Menu, data);
  }

  // ───────────────────────────── Tutoriel ─────────────────────────────

  /** Relit l'appareil (clavier / manette / PlayStation / tactile) et les libellés de boutons ; rendu seulement. */
  private refreshTutorialLabels(): void {
    const tut = this.tutorial;
    if (!tut) return;
    const a = inputManager.getAssignments()[0];
    tut.refreshDevice({
      label: a?.label ?? 'keyboard',
      gamepadIndex: a?.gamepadIndex,
      gamepadName: a?.gamepadName,
      virtualPadConnected: listGamepads().some((p) => p.index === VIRTUAL_PAD_INDEX),
    });
    this.tutorialLabels = tut.labels(inputManager.getBindings());
  }

  /** Met à jour l'interface du tutoriel (carte, cadres, repères, puce) depuis la vue du directeur. */
  private updateTutorialHud(dtMs: number): void {
    const tut = this.tutorial;
    const hud = this.tutorialHud;
    const human = this.sim.state.players[0];
    const partner = this.sim.state.players[1];
    if (!tut || !hud || !human || !partner || !this.huds[0]) return;
    this.tutorialDeviceAccumMs += dtMs;
    if (this.tutorialDeviceAccumMs >= TUTORIAL_DEVICE_REFRESH_MS || !this.tutorialLabels) {
      this.tutorialDeviceAccumMs = 0;
      this.refreshTutorialLabels();
    }
    const special = CHARACTERS[human.characterId]?.special;
    hud.update({
      view: tut.view(),
      labels: this.tutorialLabels as Record<ButtonName, string>,
      partnerName: t(`character.${partner.characterId}.name`),
      specialName: special ? t(special.nameKey) : '',
      regions: this.huds[0].regions(),
      camCenter: this.rig.centerOf(0),
      timeMs: this.time.now,
      touch: tut.currentDevice === 'touch',
    });
  }

  /** Saute l'étape courante ; si le directeur propose de sauter la salle, relance la scène à la salle suivante (ou termine). */
  private doTutorialSkip(): void {
    const tut = this.tutorial;
    if (!tut || this.leaving || this.paused || this.tutorialEnded || this.finishing) return;
    const r = tut.skip();
    if (r.kind === 'step') return;
    if (r.nextRoomIndex >= this.level.rooms.length) {
      this.finishing = true; // la dernière salle est sautée : carte de fin
      this.finishMs = CELEBRATION_MS;
      return;
    }
    const data: GameSceneData = { session: { ...this.session, startRoomIndex: r.nextRoomIndex } };
    this.leaveTo(SCENE_KEYS.Game, data);
  }

  /** La carte de fin est-elle affichée depuis assez longtemps pour qu'une touche la confirme (délai anti-martèlement) ? */
  private tutorialEndConfirmReady(): boolean {
    return this.time.now - this.tutorialEndedAt >= TUTORIAL_END_CONFIRM_DELAY_MS;
  }

  /** Carte de fin du tutoriel : rien n'est sauvegardé ; le bouton (ou Entrée / Espace / A / toucher) revient au menu. */
  private showTutorialEnd(): void {
    const hud = this.tutorialHud;
    if (!hud || this.tutorialEnded) return;
    this.tutorialEnded = true;
    this.tutorialEndedAt = this.time.now;
    const solo = (this.session.tutorial?.campaignPlayers ?? 1) === 1;
    hud.showEnd(this.tutorialEndLabels(), solo, () => {
      if (!this.leaving) this.leaveTo(SCENE_KEYS.Menu);
    });
  }

  /** Libellés de la carte de fin : « Entrée » au clavier, « A » (ou le gros bouton A) à la manette / au tactile pour confirmer. */
  private tutorialEndLabels(): Record<ButtonName, string> {
    this.refreshTutorialLabels();
    const labels = { ...(this.tutorialLabels as Record<ButtonName, string>) };
    if (this.tutorial?.currentDevice === 'keyboard') labels.action = labels.skip;
    return labels;
  }

  /**
   * PNJ (niveau bonus) : front montant de `interact` à portée d'un PNJ → réplique suivante (état de rendu, pas de règle de jeu).
   */
  private trackNpcTalk(cur: TickInputs): void {
    const room = this.sim?.room;
    if (!room?.npcs?.length || !this.sim) return;
    for (const p of this.sim.state.players) {
      const held = cur[p.id]?.interact === true;
      const pressed = held && !this.prevInteract[p.id];
      this.prevInteract[p.id] = held;
      if (!pressed || p.status !== 'alive') continue;
      const npc = nearestNpc(room, p);
      if (!npc || npc.lines.length === 0) continue;
      this.npcTalk.set(npc.id, ((this.npcTalk.get(npc.id) ?? 0) + 1) % npc.lines.length);
    }
  }

  /** Select / Back : saute l'étape ; A : confirme la carte de fin. */
  private pollTutorialPad(): void {
    if (this.leaving || this.paused) {
      this.padEdge(PAD_SELECT_BUTTON);
      this.padEdge(PAD_A_BUTTON);
      return;
    }
    if (this.padEdge(PAD_SELECT_BUTTON) && !this.tutorialEnded) this.doTutorialSkip();
    if (this.padEdge(PAD_A_BUTTON) && this.tutorialEnded && this.tutorialEndConfirmReady()) this.leaveTo(SCENE_KEYS.Menu);
  }

  /** Front montant d'un bouton de n'importe quelle manette (état mémorisé par bouton). */
  private padEdge(button: number): boolean {
    let down = false;
    for (const pad of listGamepads()) {
      const b = pad.buttons[button];
      if (b && (b.pressed || b.value > 0.5)) down = true;
    }
    const was = this.padEdgeDown[button] === true;
    this.padEdgeDown[button] = down;
    return down && !was;
  }

  // ───────────────────────────── Fin de niveau ─────────────────────────────

  /** Reporte les statistiques du niveau dans la session puis enchaîne sur le dialogue de fin. */
  private finishLevel(): void {
    const s = this.sim.state;
    const stats = this.session.stats;
    stats.timeMs += s.timeMs;
    const n = this.kills.length;
    while (stats.downs.length < n) stats.downs.push(0);
    while (stats.kills.length < n) stats.kills.push(0);
    for (let i = 0; i < n; i++) {
      stats.downs[i] += Math.max(this.downs[i] ?? 0, s.players[i]?.downCount ?? 0);
      stats.kills[i] += this.kills[i] ?? 0;
    }
    // Niveaux terminés reportés dans la session (la sauvegarde a déjà été écrite à l'événement `levelCompleted`).
    if (this.autoSaver) this.session.completedLevelIds = [...this.autoSaver.completedLevelIds];
    const data: DialogueSceneData = { session: this.session, stage: 'outro' };
    this.leaveTo(SCENE_KEYS.Dialogue, data);
  }

  private leaveTo(key: string, data?: object, fadeMs: number = LEAVE_FADE_MS): void {
    if (this.leaving) return;
    this.leaving = { key, data, elapsedMs: 0, fadeMs: Math.max(1, fadeMs) };
    inputManager.reset();
    // Fin de partie, résultat, dialogue de fin de niveau, retour au menu : la musique s'arrête en fondu, en même temps que l'écran.
    if (this.musicStarted) getMusic().stop(Math.max(1, fadeMs) / 1000);
  }

  /**
   * Fin de la démo (durée écoulée, ou action du joueur) : fondu au noir puis retour au menu, qui avale les entrées pendant une courte
   * fenêtre de grâce (`afterDemo`) pour que l'entrée qui a interrompu la démo ne valide aucun élément. Aucune session n'est renvoyée :
   * la démo ne touche ni aux choix du menu ni à la sauvegarde.
   */
  private leaveDemo(fadeMs: number): void {
    const data: MenuSceneData = { afterDemo: true };
    this.leaveTo(SCENE_KEYS.Menu, data, fadeMs);
  }

  // ───────────────────────────── Pause ─────────────────────────────

  private openPause(owner: string | null): void {
    if (this.paused || this.failed || this.demoFlow) return; // jamais de pause en démo
    this.paused = true;
    this.pauseOwner = owner;
    if (this.musicStarted) getMusic().setDucked(true); // la musique continue, volume baissé (~35 %)
    inputManager.reset();
    this.latched = null;
    this.accumulatorMs = 0;
    this.pauseNav = new MenuNavigator(); // ignore les touches déjà tenues (celle qui a ouvert la pause)
    this.pauseMenu.show();
    if (this.net) this.huds[0]?.showToast(t('net.game.pauseNote'), 0xffd27a, 3500); // la partie continue pendant ce menu
  }

  /** `restoreMusic = false` : la partie se quitte, la musique reste baissée jusqu'à son fondu de sortie (lancé par `leaveTo`). */
  private closePause(restoreMusic: boolean = true): void {
    if (!this.paused) return;
    this.paused = false;
    if (restoreMusic && this.musicStarted) getMusic().setDucked(false);
    this.pauseNav = null;
    this.pauseOwner = null;
    this.pauseMenu.hide();
    inputManager.reset();
    this.latched = null;
    this.accumulatorMs = 0;
    this.heartGuard.arm(); // le B qui ferme la pause (« retour ») ne soigne pas ; il faut le relâcher avant le prochain appui
  }

  private updatePause(): void {
    const nav = this.pauseNav;
    if (!nav) return;
    // Seul le périphérique qui a ouvert la pause la pilote (sauf pause de déconnexion) ; si sa manette a disparu, tous peuvent.
    this.pauseOwner = effectivePauseOwner(
      this.pauseOwner,
      listGamepads().map((p) => p.index),
    );
    for (const intent of nav.pollMenu()) {
      if (!pauseIntentAllowed(this.pauseOwner, intent.source)) continue;
      switch (intent.action) {
        case 'up':
          this.pauseMenu.move(-1);
          break;
        case 'down':
          this.pauseMenu.move(1);
          break;
        case 'back':
          if (resolvePauseBack(this.pauseMenu.confirming) === 'cancelQuit') {
            this.pauseMenu.cancelQuit();
            break;
          }
          this.closePause();
          return;
        case 'confirm': {
          const r = resolvePauseConfirm(this.pauseMenu.confirming, this.pauseMenu.choice);
          if (r === 'askQuit') this.pauseMenu.askQuit();
          else if (r === 'cancelQuit') this.pauseMenu.cancelQuit();
          else if (r === 'resume') {
            this.closePause();
            return;
          } else {
            // Quitter : pas de dé-ducking (la musique remonterait de 35 % vers 100 % pendant 0,15 s juste avant son fondu de sortie).
            this.closePause(false);
            if (this.net) this.quitNetGame();
            else this.leaveTo(SCENE_KEYS.Menu);
            return;
          }
          break;
        }
        default:
          break;
      }
    }
  }

  /**
   * Manette d'un joueur actif déconnectée : pause + message « Manette du joueur n déconnectée — reconnecte-la ou
   * appuie sur Échap ». Reprise automatique à la reconnexion (si la pause a été ouverte par la déconnexion) ; Échap
   * (ou Start) reprend la partie sans la manette, et la pause ne se rouvre que pour une NOUVELLE déconnexion.
   */
  private updatePadDisconnect(): void {
    if (this.leaving || this.failed) return;
    const lost = inputManager.getDisconnectedPlayers();
    const key = lost.join(',');
    if (key !== this.padLostKey) {
      this.padLostKey = key;
      if (lost.length > 0) {
        if (!this.paused) {
          this.padPauseOwned = true;
          this.openPause(null);
        }
        this.showPadMessage(lost);
      } else if (this.padPauseOwned) {
        this.padPauseOwned = false;
        if (this.paused) this.closePause();
      }
    }
    if (!this.paused && lost.length === 0) this.padPauseOwned = false;
    if (this.padMsg) {
      const visible = lost.length > 0 && this.paused;
      this.padMsg.text.setVisible(visible);
      this.padMsg.back.setVisible(visible);
    }
  }

  private showPadMessage(lost: PlayerId[]): void {
    const cx = GAME_WIDTH / 2;
    const cy = GAME_HEIGHT / 2 - 232;
    if (!this.padMsg) {
      const back = hudRect(this.ctx, cx, cy + 20, GAME_WIDTH - 160, 76, 0x3a1420, 0.95, HUD_DEPTH.pause + 5);
      back.setStrokeStyle(3, 0xff8a6a, 1);
      const text = hudText(this.ctx, cx, cy + 20, '', { size: 22, originX: 0.5, originY: 0.5, color: 0xffd0c0, depth: HUD_DEPTH.pause + 6, wrap: GAME_WIDTH - 220, align: 'center' });
      this.padMsg = { text, back };
    }
    // Manette virtuelle masquée (téléphone en portrait…) : pas d'Échap sur un téléphone, le message dit quoi faire.
    const virtual = lost.some((p) => {
      const d = inputManager.getAssignedDevice(p);
      return d !== null && d.kind === 'gamepad' && d.index === VIRTUAL_PAD_INDEX;
    });
    this.padMsg.text.setText(t(virtual ? 'touch.game.disconnected' : 'pad.game.disconnected', { n: lost.map((p) => p + 1).join(', ') }));
  }

  /** Détecte un front montant du bouton Start d'une manette (ouvre / ferme la pause). */
  private pollPadStart(): boolean {
    let pressed = false;
    const pads = listGamepads();
    for (const pad of pads) {
      const b = pad.buttons[PAD_START_BUTTON];
      const down = !!b && (b.pressed || b.value > 0.5);
      if (down && !this.padStartDown[pad.index]) {
        pressed = true;
        this.lastStartPad = pad.index;
      }
      this.padStartDown[pad.index] = down;
    }
    return pressed;
  }

  // ───────────────────────────── Langue, nettoyage ─────────────────────────────

  private retranslate(): void {
    if (this.failed) return;
    const players = this.sim.state.players;
    this.roomView?.retranslate();
    this.lifeViews?.retranslate();
    this.huds.forEach((h, i) => h.retranslate(players[playerOfView(this.net?.info.localPlayerId ?? null, i)]));
    this.net?.hud?.retranslate();
    this.teamPanel?.retranslate(players);
    this.miniMap?.retranslate();
    this.overlay.retranslate();
    this.demoOverlay?.retranslate();
    this.pauseMenu.retranslate();
    this.tutorialLabels = null;
    this.tutorialHud?.retranslate(this.tutorialEnded ? this.tutorialEndLabels() : undefined);
  }

  private cleanup(): void {
    this.demoWatcher?.stop();
    this.demoWatcher = null;
    this.demoOverlay?.destroy();
    this.demoOverlay = null;
    this.demoPilot = null;
    this.demoFlow = null;
    this.offLanguage?.();
    this.offLanguage = null;
    if (this.net) {
      for (const off of this.net.offs) off(); // la session réseau n'est PAS fermée ici : elle survit (retour au salon) ou est libérée par la sortie
      this.net.offs.length = 0;
      this.net.hud?.destroy();
      this.net.hud = null;
    }
    this.input.keyboard?.off('keydown-ESC', this.onEscape);
    this.input.keyboard?.off('keydown-M', this.onMute);
    this.input.keyboard?.off('keydown-TAB', this.onToggleMap);
    if (this.miniMap) this.input.keyboard?.removeCapture('TAB');
    this.input.keyboard?.off('keydown-ENTER', this.onEnter);
    this.input.keyboard?.off('keydown-SPACE', this.onSpaceEnd);
    this.input.keyboard?.off('keydown', this.onAnyKey);
    window.removeEventListener('blur', this.onWindowBlur);
    this.game.events.off(Phaser.Core.Events.HIDDEN, this.onGameHidden);
    this.events.off(Phaser.Scenes.Events.SHUTDOWN, this.onShutdown);
    if (this.failed) return;
    inputManager.reset();
    for (const h of this.huds) h.destroy();
    this.huds = [];
    this.teamPanel?.destroy();
    this.teamPanel = null;
    this.miniMap?.destroy();
    this.miniMap = null;
    this.pauseMenu?.destroy();
    this.tutorialHud?.destroy();
    this.tutorialHud = null;
    this.tutorial = null;
    this.overlay?.destroy();
    this.darkRoom?.destroy();
    this.darkRoom = null;
    this.roomView?.destroy();
    this.roomView = null;
    this.enemyViews?.destroy();
    this.projViews?.destroy();
    this.lifeViews?.destroy();
    for (const pv of this.playerViews) pv.destroy();
    this.playerViews = [];
    this.specialFx?.destroy();
    this.callFx?.destroy();
    this.fx?.destroy();
    this.rig?.destroy();
    this.sfx.destroy();
    if (this.musicStarted) {
      this.musicStarted = false;
      const music = getMusic();
      music.setDucked(false);
      music.stop(0.25); // fermeture de la scène : arrêt propre (sans effet si le fondu de sortie est déjà lancé)
    }
    this.pauseNav = null;
  }
}

