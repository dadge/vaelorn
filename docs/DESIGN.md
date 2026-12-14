# DESIGN — Les Fragments de l'Aube

Document de conception **contractuel** : toutes les parties du code (core, niveaux, rendu, scènes, entrées, i18n)
s'y conforment. Si tu dois dévier d'une règle, documente-le ici (section « Déviations ») et dans ton rapport.

## 1. Architecture en couches

```
src/core/      LOGIQUE PURE — aucune dépendance à Phaser/DOM/Math.random/Date.now/window. Déterministe, JSON-sérialisable.
src/levels/    Données de niveaux (TS typé LevelDef) : level1.ts … level9.ts, index.ts (le tutoriel est hors campagne)
src/input/     Couche d'abstraction des entrées (clavier, manettes) → ActionFrame par joueur
src/i18n/      Internationalisation : fr.json, en.json, i18n.ts (+ parts/ temporaire, voir §6)
src/net/       Interface NetAdapter (vide de logique) pour le futur multijoueur en ligne
src/render/    Génération des sprites placeholder (atlas runtime), palettes, helpers de rendu Phaser
src/entities/  Vues Phaser (PlayerView, EnemyView, MechanismView, …) : LECTURE de GameState, zéro règle de jeu
src/scenes/    Scènes Phaser : Boot, Menu, CharacterSelect, Dialogue, Game, (Hud), Result
src/main.ts    Config Phaser (Scale.FIT, pixelArt) + liste des scènes
```

Règle d'or : **Phaser ne décide jamais d'une règle de jeu**. Les scènes lisent les entrées (src/input), les
envoient à `IGameSimulation.step()`, puis synchronisent des sprites avec `GameState` et jouent les `SimEvent`.

Fichiers déjà fournis (ne pas réécrire, seulement les utiliser) :
`src/core/types.ts` (tous les contrats), `src/core/constants.ts`, `src/core/slots.ts`, `src/core/grid.ts`.
Si un contrat de `types.ts` est insuffisant ou ambigu, tu peux faire une modification **additive et minimale**
(nouveau champ optionnel, nouveau type), jamais renommer/supprimer, et tu la signales dans ton rapport.

## 2. Propriétaires de fichiers (aucun fichier n'a deux propriétaires)

| Zone | Propriétaire (agent) |
|---|---|
| `src/core/{rng,geometry,balance,characters,enemies,players}.ts` + tests | core-team |
| `src/core/{mechanisms,objectives,levelValidation}.ts` + tests | core-mech |
| `src/input/**`, `src/net/**` | input |
| `src/i18n/{i18n.ts,fr.json,en.json}`, `scripts/merge-i18n.mjs`, tests i18n | i18n |
| `src/render/art/**`, `src/render/palettes.ts` | art |
| `src/levels/level1.ts` + `src/i18n/parts/level1.*.json` | level1 |
| `src/levels/level2.ts` + `src/i18n/parts/level2.*.json` | level2 |
| `src/levels/level3.ts` + `src/i18n/parts/level3.*.json` | level3 |
| `src/core/{simulation,collision,combat}.ts` + tests | sim |
| `src/core/{ai,bosses}.ts` + tests | ai |
| `src/main.ts`, `src/scenes/{Boot,Menu,CharacterSelect,Dialogue,Result}Scene.ts`, `src/render/{session,ui}.ts` | scenes-ui |
| `src/scenes/GameScene.ts`, `src/entities/**`, `src/render/{camera,splitscreen,hud,fx}.ts` | scenes-game |
| `src/audio/**`, `src/testing/fakeAudioContext.ts` | audio (musique de fond ; `src/entities/sfx.ts` y emprunte le contexte audio partagé) |
| `src/levels/index.ts` | level1 (le premier à finir ; les autres n'y touchent pas — l'intégrateur le finalise) |

Les agents n'éditent PAS les fichiers des autres. Ils lisent librement. Les erreurs `tsc` dans des fichiers qui
ne sont pas à toi (travail en cours d'un autre agent) sont à ignorer ; les tiennes doivent être à zéro.

## 3. Règles de la logique pure (src/core)

- Pas de `Math.random` : utiliser le PRNG `nextRandom(holder)` (mulberry32) dont l'état est dans `GameState.rngState`.
- Pas de `Date.now`/`performance.now` : le temps vient de `dtMs` passé à `step()`.
- Pas de classes/Map/Set/fonctions **dans GameState** : objets/tableaux/nombres/booléens/chaînes uniquement.
  (Des `Set`/`Map` temporaires locaux dans une fonction sont ok.)
- Mêmes entrées + même seed ⇒ même état (test de déterminisme obligatoire dans simulation).
- Pas mutation des définitions (`LevelDef`, `CHARACTERS`, `ENEMIES` sont en lecture seule).
- `step(dtMs, inputs)` : un pas fixe (`SIM_STEP_MS`). Le rendu accumule le temps réel et appelle step 0..N fois.
- Les fonctions de logique prennent/retournent des données ; elles mutent uniquement l'état qu'on leur passe
  explicitement (documenté dans leur JSDoc).

### Formules d'équilibrage (centralisées dans `src/core/balance.ts`, documentées dans le README)

- PV max joueur : `50 + 10 × résistance` (résistance 1..10).
- Réduction de dégâts du joueur : `2 % × résistance` (max 20 %).
- Dégâts de base du joueur : `(6 + 2.5 × force) × attack.damageMult`.
- Difficulté (par joueur, **n'affecte QUE les PV et dégâts des ennemis**, jamais leur nombre ni les mécanismes ni les PV joueur) :

  | Difficulté | PV ennemis ×  | Dégâts ennemis × |
  |---|---|---|
  | 1 facile | 0.7 | 0.6 |
  | 2 normal | 1.0 | 1.0 |
  | 3 difficile | 1.4 | 1.5 |

  Implémentation par joueur (ennemis partagés par tous) : dégâts infligés à un ennemi par le joueur P = brut ÷ multPV(diff(P)) ;
  dégâts reçus par P = brut × multDégâts(diff(P)) × (1 − réduction(P)).
- Invulnérabilité après coup : `PLAYER_INVULN_MS`. Les dégâts ne descendent jamais sous 1 une fois appliqués les multiplicateurs.
- Sources de vie : `HP_PER_HEART` = 10 PV ; nourriture demi = 5 PV / entier = 10 PV ; cristal = 50 PV ; table et courbe de besoin dans `balance.ts` [B10]–[B17] (voir §9 « Sources de vie »). Emplacement cœur : `HEART_HEAL_RADIUS` = portée du relevage, [B29] (voir §9 « Emplacement cœur »).

### Relevage, mort d'équipe (src/core/players.ts)

- À 0 PV → `status:'down'` : ne bouge plus, n'attaque plus, `reviveProgressMs=0`.
- Un allié **vivant** à ≤ `REVIVE_RANGE` d'un joueur à terre, qui **maintient** `revive` (et ne bouge pas : la simulation
  fige son mouvement tant que `revivingId !== null`), accumule la progression. Durée nominale `REVIVE_DURATION_MS × reviveTimeMult(sauveteur)`.
- Pendant le relevage le sauveteur subit les dégâts normalement (pas d'interruption sur simple coup).
  Si le sauveteur **tombe à terre**, ou relâche le bouton, ou s'éloigne : relevage interrompu ; la progression **retombe à 0**.
- Un ennemi dans `DOWNED_THREAT_RADIUS` d'un joueur à terre multiplie la vitesse de relevage par `REVIVE_THREAT_SLOW`.
  Un joueur à terre ne peut jamais être achevé (aucun dégât appliqué aux joueurs `down`).
- Terminé : `hp = maxHp`, `status:'alive'`, invulnérabilité courte, événement `playerRevived`. Illimité.
- Un seul sauveteur à la fois par joueur à terre (le premier arrivé garde la main).
- Tous les joueurs à terre simultanément ⇒ `teamWipe`, phase `'wipe'` puis la simulation recharge **la salle courante** :
  salles déjà validées conservées (`clearedRooms`, objectifs accomplis conservés), PV pleins, ennemis/mécanismes de la salle réinitialisés.
  (Un objectif accompli dans une salle précédente le reste. Dans la salle courante, les objectifs non accomplis se réinitialisent.)
- Passage à la salle suivante : les joueurs à terre sont relevés d'office à PV pleins sur le seuil de la nouvelle salle ; les joueurs **vivants gardent leurs PV** (seul le redémarrage de salle après une défaite remplit tout le monde).
- **Équipement** : un joueur qui tombe à 0 PV perd **tout** son équipement et ses buffs (`PlayerState.loadout`), éparpillés au sol et verrouillés pour lui tant qu'il est à terre (20 s) — règle stricte, **aussi à la défaite d'équipe** (la perte est faite par la simulation AVANT le test de mort d'équipe et le redémarrage) ; **relevé par un allié** (`updateRevive` → `recoverGearOnRevive`), le verrou 'life' de ses objets est levé (`lockedFor` = null, `GearDropState.recoverFor` garde le propriétaire : halo, appel automatique, sauvegarde) et leur durée de vie est remontée à `GEAR_RECOVER_GRACE_MS` (8 s, [B32]) au moins, sans dépasser `GEAR_TTL_MS` (grâce donnée une seule fois par objet, au déverrouillage) : il les reprend en marchant dessus (événement `gearRecoverable`, `gearPicked.recovered`) ; aucun autre chemin « debout » ne restitue (`reviveAllDowned`, redémarrage, défaite d'équipe) ; l'autosave écrit l'objet repris aussitôt (`withGearRecovered`, seulement l'objet repris ; aussi pour un accessoire repris par échange manuel). Le temps de relevage est celui de CELUI QUI RELÈVE, réduit par sa Magie (`reviveDurationFor`, plafond −50 %). Voir §9 « Équipement ».

### Visée en 8 directions : frappe en diagonale (src/core/geometry.ts, players.ts, combat.ts)

- **Pas de stick de visée** : la direction d'attaque dérive du déplacement. `Dir` reste à 4 directions (sprites, statues, niveaux, ennemis) ; la visée fine est `Aim8 = Dir | DiagDir` (`DiagDir` = `upLeft | upRight | downLeft | downRight`). Fonctions pures de `geometry.ts` : `aim8FromVec(v, fallback, hystérésisDeg)` (secteurs de 45°, frontières à 22,5° ; vecteur nul = repli ; l'hystérésis élargit le secteur courant), `dirVec` (`Aim8` : les diagonales sont NORMALISÉES, ±√½ : même vitesse de projectile, même portée de coup, même ruée qu'en cardinal), `isDiagonal`, `diagComponents`, `cardinalOfAim`.
- **État** : `PlayerState.aim?: DiagDir` + `aimGraceMs?` (posés seulement avec une diagonale ; champs SUPPRIMÉS, jamais `undefined`, sinon un état, un snapshot de simulation ou un replay qui ne bouge qu'en cardinal ne resteraient pas octet-identiques ; un ancien snapshot se charge tel quel) et `attackAim?` (diagonale de la dernière attaque, pour le rendu : retirée à la prochaine attaque cardinale, elle PERSISTE donc après une frappe diagonale tant que le joueur ne ré-attaque pas ; sans effet de jeu, le rendu n'y touche que pendant `attackAnimMs`). `facing` (4 directions) est calculé comme avant : en diagonale c'est une des deux composantes, `attackDir = facing`. **Direction effective = `playerAim(p)` = `aim ?? facing`** (mêlée via l'arc `isInArc`, projectile, nova, volée, ruée, fracas ; tourbillon / séisme / lumière / danse radiaux).
- **Mise à jour** (`applyMoveAim`, appelée par `movePlayers` AVANT le calcul du `facing`) : secteur diagonal → `aim` posé, grâce `AIM_GRACE_MS` ([B33], 120 ms) remise à plein ; secteur cardinal qui est l'une des deux composantes de la diagonale courante tant que la grâce n'est pas écoulée → `aim` conservé (relâchement non simultané des deux touches) ; tout autre mouvement → `aim` supprimé ; immobile → conservé (comme `facing`). La grâce décroît à chaque pas (`stepPlayerTimers`), même à l'arrêt ou à terre : un cardinal pressé après une longue pause n'hérite pas d'une vieille diagonale (elle ne concerne QUE le passage diagonale → composante en mouvement ; à l'arrêt complet, `aim` est gardé sans limite, comme `facing`). L'hystérésis du stick est centrée sur `aim` tant que la grâce court, sinon sur `facing` (une vieille diagonale ne biaise pas le coup de stick suivant). `GameSimulation.restore` supprime un `aim` / `attackAim` hors des 4 diagonales et ramène un `aimGraceMs` invalide à 0 (snapshot édité ou corrompu). Aucun PRNG touché (`rngState`, `lootRngState`, `gearRngState` inchangés).
- **Ligne de vue** : inchangée (`segmentBlocked` échantillonne le segment joueur → ennemi, quel que soit l'angle ; un coup ne traverse pas un mur en diagonale). Projectiles : `projectileHitsWall` avec `playerProjectileWallRadius` ; un tir qui effleure un coin de tuile à moins de 2 px est arrêté, comme sur les autres angles. Limite connue : deux murs qui ne se touchent que par un coin ne sont pas une cloison pour une mêlée en diagonale exacte (segment échantillonné, sans épaisseur) — même comportement qu'avant pour un ennemi placé en diagonale.
- **Événements** : `playerAttack` et `specialUsed` gardent `dir` (cardinal, compatible avec les consommateurs existants) et ajoutent `aim` SEULEMENT en diagonale.
- **Rendu** : arc d'épée (`slashPose` : l'arc de la composante horizontale pivoté de ±45°), projectiles (déjà orientés selon la vitesse), effets de spéciaux (`specialFx` : `dirAngle`/`dirUnit` en `Aim8`, `SpecialPlay.aim`), sprite du héros à 4 directions (composante dominante).
- **Tutoriel** : l'étape `diagonal` (salle `t_yard`, juste après `attack`, 46e étape du tutoriel) enseigne le geste ; elle est validée par la condition `event` avec `has: ['aim']` (un `playerAttack` du joueur portant une visée diagonale, journalisé seul par `isLoggedEvent` pour ne pas noyer le journal borné) ou par `enemiesGone` (jamais de soft-lock). Limite assumée : un coup porté avec une diagonale gardée à l'arrêt la valide aussi. Le texte (`tutorial.step.diagonal`, jetons `{move}` / `{attack}`) est testé résolu pour chaque appareil et chaque langue.
- **Bots / démo** : `predictAttackAim(p, v)` (pure) donne la direction d'attaque d'un pas qui bouge avec `v`, pour que `canMeleeHit` juge le coup comme la simulation. Les bots d'archers gardent leur tir cardinal sans attendre la grâce (mesuré : attendre fait perdre des tirs au boss final solo). Les parties de bots qui se déplacent en diagonale (chemins en 8 directions, cercles des empreintes) changent donc légèrement : `callTraits.test.ts` (empreintes recalculées, anciennes valeurs retrouvées avec la visée désactivée) et la durée solo du niveau 6 (711 → 739 s, plafond solo 12,5 min ; mesuré : sans visée dans la simulation on retrouve exactement 711,2 s, et remplacer `predictAttackAim` par l'ancien calcul donne les mêmes 739,4 s : l'écart vient du jeu, pas de la prédiction du bot). Les calibrages longs (`*Calibration.long.test.ts`) n'ont pas été rejoués.

### Coop adaptative (1 à 4 joueurs)

Tous les niveaux doivent être faisables de bout en bout à 1, 2, 3 et 4 joueurs :
- Slots → joueurs : `resolveSlot(slot, n) = slot % n` (clés, leviers `ownerSlot`, vision `visibleToSlot`, objectifs `slot`, `colorSlot`).
- `MechanismBase.minPlayers` : un mécanisme (plaque, levier…) avec `minPlayers > n` est **waived** (résolu d'office, rendu « déjà activé »).
  Ex. : porte à 3 plaques [A (min 1), B (min 2), C (min 3)] → à 1 joueur seule A est requise ; à 2 : A et B ; à 3+ : toutes.
- Bloc poussable : `playersRequired` (défaut 2) plafonné au nombre de joueurs (1 joueur peut pousser seul).
- Levier à fenêtre `windowMs` : la fenêtre effective est multipliée par `ceil(nbLeviersNonWaived / nbJoueurs)`.
- Le nombre d'ennemis dépend des joueurs via `EnemySpawnDef.minPlayers` (JAMAIS de la difficulté).
- La séquence de runes est visible pour `visibleToSlot % n` ; en solo c'est le même joueur (énigme de mémoire).
- Les objectifs de slots sans joueur propre sont assignés à `slot % n` (un joueur peut avoir plusieurs objectifs à 1–3 joueurs).

## 4. Rendu : écran, caméras, pixel art

- Canvas logique **1280×720** (`GAME_WIDTH/HEIGHT`), `Phaser.Scale.FIT` + `autoCenter`, `pixelArt: true`, `roundPixels: true`.
- Tuile = 16 px. **Tous les sprites partagent l'échelle de pixel 1:1** (aucun sprite agrandi à une échelle différente) ;
  seul le zoom de caméra (entier) agrandit : **zoom 3** pour 1 et 2 joueurs, **zoom 2** pour 3 et 4 joueurs.
- Splitscreen : 1 joueur = plein écran ; 2 joueurs = 2 moitiés côte à côte (640×720) ; 3 = 3 quadrants 640×360 + 4ᵉ quadrant occupé par
  un panneau d'équipe (PV/objectifs) ; 4 = 4 quadrants. Séparateurs nets (lignes 4 px de couleur sombre).
- Chaque joueur a une `Phaser.Cameras.Scene2D.Camera` indépendante, suivant son héros, bornée à la salle.
  Les éléments de HUD ne sont dessinés que dans la bonne vue (caméra HUD dédiée ou `cameras.ignore`).
- Vision partagée : les sprites de runes ne sont rendus que dans la caméra du joueur `resolveSlot(visibleToSlot, n)` (les autres caméras les ignorent).
- Marqueur de couleur par joueur : triangle/anneau de la couleur `PLAYER_COLORS[id]` sous/au-dessus du héros + liseré sur le HUD.
- Les sprites doivent rester lisibles à zoom 2 : contours sombres de 1 px, silhouettes distinctes, couleurs vives.

### Atlas de sprites et noms de frames (contrat art ↔ rendu)

Un seul atlas runtime, clé de texture `'atlas'`, construit dans `BootScene` par `buildAtlas(scene)` (module `src/render/art/index.ts`) :
dessin sur Canvas 2D depuis des matrices de pixels (chaînes de caractères + palette) puis `textures.addCanvas` + `texture.add(frame…)`.
Chaque frame est un rectangle de l'atlas. Tailles : 16×16 sauf mention. Le module exporte aussi :
`FRAME_NAMES: readonly string[]` (liste de toutes les frames), `hasFrame(name)`, `SPRITE_MANIFEST` (nom → description/« à remplacer par un vrai asset »).

| Famille | Noms de frames |
|---|---|
| Héros (16×16) | `hero_<characterId>_<down\|up\|left\|right>_<0\|1>` (marche 2 frames), `hero_<characterId>_<dir>_attack`, `hero_<characterId>_downed` |
| Ennemis (16×16) | `enemy_<kind>_<0\|1>` pour slime, bat, skeleton, archer, spider, wisp, knight (pas de frames gauche/droite : flipX) |
| Boss (48×48) | `boss_golem_<0\|1>`, `boss_morvane_<0\|1>`, `boss_<kind>_hurt` |
| Tuiles (16×16) | `tile_<theme>_floor`, `tile_<theme>_floor_alt`, `tile_<theme>_wall`, `tile_<theme>_wall_top`, `tile_<theme>_pillar`, `tile_<theme>_pit`, `tile_<theme>_void` — theme ∈ `crypt`,`grove`,`citadel`,`frost`,`ember`,`void`,`tide`,`dawn`,`brass` |
| Mécanismes | `plate_up`, `plate_down` (16), `lever_off`, `lever_on` (16), `door_closed`, `door_open` (16 par tuile de porte), `door_sealed` (16, sortie scellée), `key_<0..3>` (couleur du slot), `block` (32×32), `socket` (32×32), `socket_filled` (32×32), `exit_open`, `exit_closed` (16), `pedestal` (16), `rune_<sun\|moon\|star\|eye\|flame\|wave>` (16, glyphes symboliques), `rune_frame` (16) |
| Décors (16) | `decor_torch_<0\|1>`, `decor_statue`, `decor_banner`, `decor_crate`, `decor_bones`, `decor_plant`, `decor_crystal`, `sign` |
| PNJ (16, niveau bonus) | `npc_villager`, `npc_guard`, `npc_elder` |
| FX | `fx_slash_<up\|down\|left\|right>` (24×24), `fx_arrow`, `fx_bolt`, `fx_orb`, `fx_shard`, `fx_heal`, `fx_wave`, `fx_axe` (8×8, orientés vers la droite → rotation), `fx_hit_<0\|1\|2>` (16), `fx_revive_<0..3>` (16), `fx_marker` (8×8 triangle blanc à teinter) |
| UI | `ui_heart_full`, `ui_heart_half`, `ui_heart_empty` (8×8), `ui_check`, `ui_cross`, `ui_medcross` (croix médicale, appel automatique), `ui_down` (8×8), `ui_key_<0..3>` (8×8) |

Palettes (`src/render/palettes.ts`) : une palette cohérente par thème de donjon.
`crypt` (L1) : pierre bleu-gris, torches orange. `grove` (L2) : verts/ocres, racines, champignons lumineux.
`citadel` (L3) : violets/noirs, cristaux cyan, rouge Morvane. `tide` (L7) : nacre bleu-gris, corail turquoise, perles rosées ; `dawn` (L8) : grès rosé, brique mauve, or ; `brass` (L9) : laiton, rivets, engrenages (frost/ember/void : voir §7). Contours sombres nets, 8–12 couleurs max par thème, pas de dégradés.

## 5. Entrées (src/input)

- `ActionFrame` par joueur (voir types.ts). Couche d'abstraction : `InputSource` (interface) → `poll(): ActionFrame` ;
  `KeyboardSource`, `GamepadSource` implémentent l'interface ; la **manette virtuelle** tactile (`VirtualPad`, `src/mobile/touchControls.ts`) est une manette standard injectée via `registerExtraGamepad` (pas de `TouchSource`) ; plus tard `NetworkSource`.
- Bindings **remappables** (`Bindings` = objet JSON : action → liste d'entrées), valeurs par défaut dans `src/input/defaultBindings.ts`,
  persistance optionnelle dans `localStorage` (try/catch).
- Clavier J1 : flèches = déplacement, `Espace` = action (déclenche attack + interact + revive en même temps ; la simulation
  arbitre : relevage si un allié à terre est à portée > interaction si un mécanisme est à portée > attaque). Alternatives : `W/A/S/D` + `E`
  pour une seconde disposition (même joueur, aide au confort).
- **Attaque spéciale** : action `special` (clavier `F` ou `X`, manette `Y` seul) ; jamais mêlée à l'action contextuelle.
- **Appel** : action `call` (clavier `C`, manette `X` seul), champ optionnel `ActionFrame.call`, front montant détecté par la simulation (bouton dédié, jamais mêlé à l'action contextuelle).
  Règles dans le cœur (`CALL_FREEZE_MS` 1 s d'immobilisation, `CALL_DURATION_MS` 3 s de signal, `CALL_COOLDOWN_MS` 5 s depuis l'appui — **0 pour Romain, trait « parle beaucoup »** : `CharacterDef.callTraits`, lu par les fonctions pures de `src/core/callTraits.ts` (`callCooldownFor`, `autoCallCooldownFor`, `crossRepeatMsFor`, `crossSoftRepeatFor`), constantes [B31] ; le trait suit le HÉROS, pas l'indice du joueur ; `PlayerState.callMs` / `callCooldownMs` ;
  événement `callStarted`) ; rendu pur dans `src/render/callIndicator.ts` (projection au bord via `edgeIndicator`, phases des 3 arcs, point au bord, anneaux du monde), dessin dans `callHud.ts`.
- **Appel automatique** (objet laissé aux coéquipiers) : `src/core/autoCall.ts` (pur, déterministe, AUCUN tirage de flux aléatoire, purement informatif), appelé au pas (i4) de `GameSimulation.step` après les ramassages (phases `playing` et `roomCleared` : l'équipement du dernier ennemi y reste ramassable et le signal d'un objet pris y est purgé ; 2 joueurs ou plus, option `SimConfig.autoCall` vraie par défaut, fausse en démo / `BotRun` ; **vraie dans le tutoriel**, qui enseigne les 4 déclencheurs). Il a **4 déclencheurs** : (1) cœur qu'on ne peut pas ranger, (2) objet d'équipement refusé, (3) **accessoire échangé à la main** (l'ANCIEN, posé aux pieds avec le verrou de mode `leave`, déclenche un appel avec SON icône : `gearLeftBy` ; pas pour le mode `life` de l'éparpillement d'une chute) et (4) la **CROIX ROUGE** (voir plus bas). Un joueur vivant qui chevauche un cœur qu'il ne prend pas (avec `heartSlot` : son **emplacement cœur est ENTIER**, quels que soient ses PV — un emplacement vide ou à demi-cœur ramasse / fusionne —, destinataires = alliés vivants qui PEUVENT ranger : emplacement **libre** ou à **demi-cœur** (fusion) (`stepAutoCalls`, option `{ heartSlot }`) ; règle d'origine sans l'option : `canConsumeHeart`, PV pleins, aucun seuil, destinataires blessés) ou un objet d'équipement dont `pickupDecision` vaut `ignore` (jamais verrouillé pour lui, jamais `swap`) émet un signal de `AUTO_CALL_DURATION_MS` (3 s) **sans immobilisation** et sans toucher à `callMs` / `callCooldownMs`, seulement pour les alliés vivants pour qui l'objet serait utile (`equip` / `upgrade` ; cœur : blessés), distance sans effet ; aucun allié utile = aucun appel. État : `PlayerState.autoCall` (`icon` heart | half | gear, `item`, `ref` de l'objet, `ms`, `to` destinataires), `autoCallCooldownMs` (4 s, `AUTO_CALL_COOLDOWN_MS`) et `autoCallSeen` (un déclenchement par couple joueur / objet, ré-armé après rayon + 4 px) : champs optionnels créés au déclenchement, supprimés à leur terme, remis à zéro à l'entrée de salle / la chute, effacés par un appel manuel (`startCall`) ; `GameState.autoCallDisabled` posé seulement quand l'option est fausse. **Croix rouge = demande de soins** (`stepCross`, constantes [B30] `CROSS_CALL_THRESHOLD` 0,30 / `CROSS_CALL_REARM_FRACTION` 0,60 / `CROSS_CALL_REPEAT_MS` 10 s) : un joueur VIVANT à 30 % de ses PV max ou moins signale (`icon: 'cross'`, `ref: 'x'`, 3 s) aux alliés vivants qui PEUVENT soigner (`canHealWithCross` : cœur rangé utilisable avec `heartSlot`, ou Valentine) ; aucun soigneur = aucun appel, évalué à chaque pas tant que le joueur est bas ; à terre : rien ; répétition toutes les 10 s tant qu'il reste bas (suivi `PlayerState.autoCallCross = { ms }`, optionnel, supprimé à 60 % de PV et à l'entrée de salle ; son délai CONTINUE de courir entre 30 % et 60 % : pas de relance en entier, un rebond de PV juste au-dessus du seuil ne fait pas taire la demande) ; elle remplace un signal d'objet en cours (sa référence est retirée de `autoCallSeen` : l'objet repart ensuite), jamais un appel manuel en cours, n'est pas soumise au délai de 4 s des objets. **L'appel après échange** (déclencheur 3) est lui aussi exempté du délai de 4 s (il part à l'instant du geste et remplace un signal d'objet en cours ; seuls un appel manuel ou une croix en cours le retardent). Rendu : frame `ui_medcross` (croix médicale 8×8 de l'atlas provisoire, disque blanc cassé, mêmes tailles que les autres symboles). Événement `autoCallStarted` (son `autoCall` discret, ou `autoCallCross` — deux pips montants — pour la croix ; distincts de `callStarted`). Rendu : le point de l'indicateur de bord devient un symbole (`ui_heart_full` / `ui_heart_half` / icône 8×8 `gear_icon_*`) sur un disque cerclé de la couleur de l'émetteur (clair pour un cœur, sombre pour un objet ; 16 px × échelle, facteurs entiers), fixe (aucun clignotement), visible des seuls destinataires ; émetteur visible dans la vue d'un destinataire : le symbole flotte au-dessus de sa tête dans le HUD de ce seul destinataire (pas d'anneaux du monde, non filtrables par caméra) (`callIndicator.ts` : `callSymbolFor`, `isAutoCallVisibleTo`, `callSignalElapsedMs` ; `callHud.ts` : images d'atlas créées à la demande). Constantes : `balance.ts` [B28]. **Trait « parle beaucoup » (Romain, [B31], `callTraits.ts`)** : `stepAutoCalls` n'arme jamais `autoCallCooldownMs` pour lui et laisse un signal d'objet en cours être remplacé par un autre objet une fois affiché `AUTO_CALL_MIN_SHOW_MS_CHATTY` (1 s : lisibilité ; sans « oublier » l'objet remplacé : l'anti-spam par couple reste, sinon ping-pong entre deux objets voisins) ; `stepCross` répète la croix toutes les `crossRepeatMsFor(p)` (3 s : la croix repart au pas même où elle s'éteint, donc sans trou) et marque les vraies répétitions d'un `repeat: true` sur l'événement `autoCallStarted` (son `autoCallCrossRepeat`, plus court et plus doux ; `autoCallCross.idleMs`, propre aux héros à répétition douce, distingue une nouvelle alerte après une longue pause, au son complet) ; la restauration borne les minuteurs par la valeur du trait du héros ; les autres héros : états et événements inchangés (empreintes de la sérialisation complète, calculées avec le code d'avant le trait, dans `callTraits.test.ts`). Non sauvegardé. Voir README « Appel automatique ».
- **Utiliser le cœur** : action `heart` (clavier `B`, manette `B` seul, bouton B de la manette virtuelle), champ optionnel `ActionFrame.heart`, front montant détecté par la simulation (`PlayerState.prev.heart`, posé seulement avec l'option `heartSlot`) ; bouton dédié, jamais mêlé à l'action contextuelle. N'existe qu'en jeu actif (phase `playing`) : dans les menus, la pause et les dialogues B reste « retour » (`menu.back`). `GameScene` masque le B qui ferme la pause ou qui est tenu à l'ouverture de la scène tant qu'il n'est pas relâché (`HeartInputGuard`, `loopLogic.ts`) ; `mergeTickInputs` fusionne `heart` en OU comme les autres boutons. Arbitrage (`arbitrate`) : relevage > appel > **B** (sans effet pendant un relevage, un gel d'appel ou le même pas qu'un appel accepté) ; B ne change ni `attacking`, ni `interactPressed`. Anciens bindings sans `heart` : `mergeBindings` pose les valeurs par défaut. Règles complètes : README « Emplacement cœur » ; `src/core/heartSlot.ts` (pur) ; `SimConfig.heartSlot` / `GameState.heartSlot` (faux par défaut dans le moteur = ancien comportement exact, posé à vrai par `GameScene` en jeu et tutoriel).
- Manettes (schéma à QUATRE boutons) : stick gauche/croix = déplacement ; `A` (bouton 0) = action contextuelle (attack+interact+revive) ;
  `B` (1) = utiliser le cœur rangé ; `X` (2) = appel ; `Y` (3) = spécial ; `Start` (9) = pause (lu par `GameScene.pollPadStart`, hors bindings). TOUS les autres boutons
  (LB, RB, LT, RT, Back hors tutoriel, appuis de sticks, Home) sont SANS EFFET en jeu. Exceptions hors jeu : dans les menus A = confirmer et B = retour ;
  `Back / Select` (8) = « passer » du tutoriel (`GameScene.pollTutorialPad`). Dead-zone 0.25. Manettes non « standard » : mappage de repli
  (mêmes indices 0 / 1 / 2 / 3) signalé dans l'UI. Manette virtuelle tactile : A / B / X / Y envoient les VRAIS boutons 0 / 1 / 2 / 3, pause = Start.
  Persistance des bindings : clé `vaelorn.bindings.v2` ; l'ancienne clé `v1` (ancien schéma) est ignorée.
- **Attribution par réclamation d'emplacement** (écran de sélection) : chaque emplacement 1..N est libre jusqu'à ce qu'un appareil le réclame
  (A / Entrée / Espace) ; B / Échap annule « prêt » ou relâche l'emplacement ; un appareil = un emplacement ; le clavier peut occuper n'importe quel
  emplacement ; 4 joueurs peuvent jouer chacun à la manette. La sélection est appliquée à `inputManager.assignDevice` avant l'intro du niveau.
  Les attributions par défaut (J1 clavier, J2..J4 manettes d'indice 0..2, solo « première source utilisée ») ne subsistent que dans
  `InputManager` pour le démarrage rapide (`?quick=1`, `&pads=1`, `&kb=<n>`). L'option de menu « J1 = manette » a été remplacée par ce choix.
- Sources lisent l'état « tenu » ; aucune logique de jeu.

## 6. i18n

- `src/i18n/fr.json` et `en.json` : objets **plats** (clés pointées → chaîne). Aucune chaîne en dur dans `src/` (hors clés).
- API : `t(key, params?)` (paramètres `{name}`), `setLanguage('fr'|'en')`, `getLanguage()`, `onLanguageChange(cb)`.
  Langue persistée dans `localStorage` (try/catch). Clé manquante : retourne la clé et `console.warn` (une fois).
- Convention des clés :
  `menu.*`, `hud.*`, `select.*`, `result.*`, `hint.controls.*` (UI) ;
  `character.<id>.name|class|desc` ; `enemy.<kind>` ; `speaker.<id>` ;
  `level.<levelId>.name|intro.<n>|outro.<n>` ; `room.<levelId>.<roomId>.name` ;
  `objective.<levelId>.<objectiveId>` (libellé court) ; `mech.<levelId>.<…>` (étiquettes) ; `sign.<levelId>.<id>` ; `hintroom.<levelId>.<roomId>`.
- **Parts temporaires** : pour éviter les écritures concurrentes sur fr.json/en.json, chaque agent écrit ses clés dans
  `src/i18n/parts/<zone>.fr.json` et `src/i18n/parts/<zone>.en.json` (objets plats). À l'intégration, `npm run i18n:merge`
  (`scripts/merge-i18n.mjs`) fusionne les parts dans fr.json/en.json (tri alphabétique) puis supprime les parts.
  Un test (`i18n.test.ts`) vérifie la parité fr/en et l'absence de valeurs vides.
- Les noms de personnages familiaux (Sandrine, David, Valentine, Romain) sont des noms propres identiques en FR/EN.

## 7. Scénario et progression

Royaume de **Vaelorn**. Le **Cristal de l'Aube**, source de sa lumière, s'est brisé : l'ancien seigneur déchu **Morvane** a dispersé
ses fragments dans les profondeurs du royaume. Quatre héros partent les récupérer, à travers neuf niveaux.

| Niveau | Id | Thème | Nom FR | Contenu |
|---|---|---|---|---|
| 1 | `level1` | crypt | Les Cryptes Oubliées | Tutoriel : déplacement, attaque, relevage, 1ʳᵉ porte à plaques coopératives, clés personnelles simples. Sortie scellée à la fin (pas de boss). ~5–6 salles, 5–7 min. |
| 2 | `level2` | grove | Le Bosquet Putride | Mécanismes séparés simultanés (leviers à fenêtre, runes à vision partagée), premier boss : **Gorgrim**, golem de racines. ~6–7 salles, 6–8 min. |
| 3 | `level3` | citadel | La Citadelle de Morvane | Plus long (~8–9 salles, 8–10 min) : combine tout (plaques, leviers, clés, blocs 2 joueurs, runes), boss **Morvane** (3 phases). |
| 4 | `level4` | frost | Les Cavernes de Givre | Statue jumelle, salle sombre, deux demi-boss (gardien de givre), boss **reine du givre** (voir §10). |
| 5 | `level5` | ember | Les Forges Ardentes | Sablier partagé, bloc 2×2, salle sombre, deux demi-boss pyromanciens, boss **seigneur de la forge** (voir §10). |
| 6 | `level6` | void | Les Abysses du Néant | Sixième niveau (9 salles, ~9–10 min ; son outro annonce qu'un fragment manque encore) : pont de lumière (porteur de lanterne par slot, repris par le joueur vivant le plus proche s'il tombe), salles sombres, embuscades de rive d'arrivée, deux demi-boss spectres, boss **Seigneur du Néant** (voir §10). |
| 7 | `level7` | tide | Le Carillon Englouti | 8 salles, ~9–11 min. Le fragment manquant a été noyé. **Phare et Écho** (runes lues par un seul slot, île atteinte par un pont de lumière porté par un autre) et **Chœur** (4 leviers à fenêtre simultanés), salle sombre à braseros de couleur (`pearlcave`), demi-boss gardien et spectre, boss **écho de Morvane**. Aucune tactique de boss. |
| 8 | `level8` | dawn | Le Bastion des Stratèges | 8 salles, ~8–12 min. Identité : boss et demi-boss « malins » (`EnemySpawnDef.tactics`, §10 « Tactiques de boss » : gardien 1 tactique, pyromancien 4, seigneur de la forge 6). Chicane (runes d'un slot + sablier), cabinet (paire de statues + plaque gardée), fosses (rempart à tenir). Aucune salle sombre. |
| 9 | `level9` | brass | Le Clocher de l'Aube | **Dernier niveau** (8 salles, ~9–12 min) : **Cadence** (6 leviers à fenêtres échelonnées), contrepoids (plaques qui appellent des vagues), verger des échos (runes d'un slot + mesure), nef à abîmes ; demi-boss pyromancien et spectre, boss final **Seigneur du Néant**. Aucune tactique. |

**Niveau bonus hors campagne** : `bonusLevel` (`src/levels/bonus.ts`, id `bonus`, « La Quête de Clairval ») n'est PAS dans `LEVELS` :
mini-aventure « mini-Zelda » (12 salles en extérieur et château, thèmes `dawn`/`grove`/`citadel` par salle, PNJ, quête), lancée par le menu
« Aventure bonus » ou `?bonus=1` (`session.bonus`), sans sauvegarde, et dont l'outro retourne au menu (`nextAfterDialogue` → `menu`).

Personnages secondaires (proposés, documentés au README) : **Maître Aldric** (archiviste du roi, donne la mission), **Lyssa** (esprit du cristal,
voix dans les fragments), **Gorgrim** (golem gardien corrompu), **Morvane**, **le Seigneur du Néant**. Fin : Morvane vaincu, Lyssa révèle
qu'une ombre plus ancienne dort sous Vaelorn ; au niveau 6 les héros vainquent le Seigneur du Néant, mais un fragment manque encore : les niveaux 7 (le Carillon englouti, écho de Morvane),
8 (le Bastion des Stratèges) et 9 (le Clocher de l'Aube, retour du Seigneur du Néant) mènent à la fin. L'outro du niveau 9 conclut (le Carillon de l'Aube
sonne juste), le Cristal rayonne enfin sans ombre et le jeu se termine (plus d'« à suivre »). `isFinalVictory`, `nextAfterDialogue`, le menu « niveau de
départ » et la sauvegarde dérivent de `LEVELS.length` : aucune migration (une sauvegarde prise après le niveau 6 reste valide mais ne propose pas le niveau 7). Chaque niveau : intro (3–5 répliques) et conclusion (2–4 répliques) qui relie à la suite.

Familles (personnages jouables inspirés de proches, stylisés heroic fantasy) :
**David** — guerrier (fort, très résistant). **Sandrine** — magicienne (très offensive, plutôt fragile : force 8, résistance 4). **Romain** — éclaireur (rapide, moyen ; il PARLE BEAUCOUP : appels manuels et d'objets sans attente, croix rouge toutes les 3 s).
**Valentine** — guérisseuse-archère (portée, relevage plus rapide). Libres : **Aelith** (elfe archère), **Brokk** (nain tank),
**Grok** (troll brute), **Mira** (maraudeuse, dagues rapides).

Chaque salle contient au moins un mécanisme coopératif ; chaque niveau en combine plusieurs ; chaque joueur a un objectif personnel ;
le niveau n'est terminé que quand tous les objectifs sont remplis ET que la sortie finale (boss vaincu ou porte scellée ouverte) est franchie.
Alterner : salles où il faut coopérer ensemble (plaques, bloc 2 joueurs) et salles où chacun agit séparément et simultanément (leviers distincts, clés personnelles).
Chaque mécanisme porte une indication « qui doit faire quoi » (couleur du slot sur la plaque/levier/clé + panneau/hint).

## 8. Flot des scènes

`Boot` (génère l'atlas, charge i18n) → `Menu` (nb joueurs 1–4, difficulté par joueur 1–3, langue FR/EN, jouer) →
`CharacterSelect` (chaque joueur choisit un personnage unique, avec stats force/résistance) → `Dialogue` (intro niveau) →
`Game` (+ `Hud`) → `Dialogue` (outro) → niveau suivant, ou `Result` (fin) / retour menu.
Les scènes se passent un objet `GameSession` (voir `src/render/session.ts`) via `scene.start(key, data)` :
`{ playerCount, players: PlayerSetup[], levelIndex, language }` — sérialisable.

### Sauvegarde et reprise (ajout)

Sauvegarde de progression : `src/core/save.ts` (format `SaveGame`, validation, migrations v0 → v1 → v2, mises à jour « salle atteinte » /
« niveau terminé »), `src/core/saveRepository.ts` (`SaveRepository` + `LocalStorageSaveRepository` / `MemorySaveRepository`),
`src/core/autoSave.ts` (`AutoSaver` : branché sur les `SimEvent` `roomEntered` start|next et `levelCompleted`, jamais sur `restart`),
`src/render/saveMenuLogic.ts` (règles du menu et des dialogues, testables), `src/render/saveStore.ts` (dépôt par défaut = localStorage).
`SimConfig.startRoomIndex` (optionnel) fait démarrer la simulation dans une salle donnée. `Menu` → « Continuer » → `CharacterSelect`
en mode `resume` (équipe verrouillée, seuls les appareils sont attribués) → `Game` (ou `Dialogue` d'intro si reprise en salle 0).
`GameSession.completedLevelIds` porte les niveaux terminés d'un niveau à l'autre. Détails et choix : README « Sauvegarde de la progression ».

## 8 bis. Tutoriel

Un tutoriel jouable (« La cour d'entraînement ») explique toutes les mécaniques en les faisant faire. Principe : **un niveau-données joué par `GameScene` avec 2 joueurs simulés pour UNE vue**, un partenaire scripté, et un directeur pur qui observe la simulation.

- **Niveau** : `src/levels/tutorial.ts` (`tutorialLevel`, id `tutorial`, graine fixe `TUTORIAL_SEED`). Il n'est **jamais** dans `LEVELS` : ni campagne, ni sauvegarde (`saveContextFromLevels(LEVELS)` ne le connaît pas, `GameScene` ne construit pas d'`AutoSaver`, `isSavingAllowed({ tutorial: true })` → false). Il est validé par `validateLevel` comme les autres (chaque salle a un vrai mécanisme ou un brasero allumé de décor ; intro/outro jamais jouées mais exigées ; 4 objectifs couvrant les slots 0-3 : avec 2 joueurs, slots 0 et 2 → joueur, 1 et 3 → partenaire).
- **Logique pure** (`src/tutorial/`, aucune dépendance à Phaser/DOM/Date/Math.random) : `TutorialDirector` (une étape de `steps.ts` à la fois, validée par une `Condition` sur l'état/les événements ; temps = temps de SIMULATION ; état JSON : `snapshot()` / `restore()`), `partnerScript.ts` (mini machine virtuelle qui produit une `ActionFrame` par pas pour le joueur 1 : marche en ligne droite sur la rangée 6, tient une plaque, appuie une impulsion d'un pas, appelle toutes les ≥ 5,2 s, relève le joueur à terre ; il n'attaque jamais), `deviceHints.ts` (appareil et libellés de boutons par appareil). Le partenaire est piloté À CHAQUE pas de simulation (`decorate` dans la boucle de pas de `GameScene`), jamais via `mergeTickInputs`.
- **Changement du cœur (minimal, déterministe, testé)** : `markPlayerDown` (extrait de `applyDamageToPlayer`, comportement identique) et `GameSimulation.knockDown(id)` (hors `IGameSimulation`, à appeler ENTRE deux pas ; l'événement `playerDown` sort au pas suivant). Nécessaire parce qu'aucune `ActionFrame` ne peut mettre un joueur à terre et qu'une chute provoquée par un ennemi serait non déterministe (invulnérabilité, difficulté) ; muter `sim.state` depuis la scène contournerait `downCount`, l'annulation d'appel et l'événement. `step()` et `IGameSimulation` ne changent pas. Si un réseau est ajouté un jour, `knockDown` devra devenir une entrée datée.
- **Mises en scène du soin (emplacement cœur)** : `GameSimulation.woundPlayer(id, fraction)` (PV ramenés à une fraction, jamais à terre ni soignés) et `spawnScriptedHeart(pos, kind, ttlMs)` (cœur posé, 10 min de vie), appelés ENTRE deux pas comme `knockDown` ; le directeur les demande via `TutorialStepDef.script` (`takeScripted`, `applyScripted` partagée par la scène et le harnais). Salle `t_heart` (« La réserve », 5 étapes : `heartStore`, `heartSelf`, `heartAlly`, `heartFull`, `exit.heart`) ; condition `holdsHeart`, cible de partenaire `{ pickup: true }`, région du HUD `heartSlot`, jeton de texte `{heart}`. Le tutoriel joue avec `heartSlot` vrai, `autoCall` vrai, `loot: false` (emplacement vide à l'arrivée, tout est posé par le script), `gear: true` et `gearDrops: false` (équipement actif — rangée du HUD, ramassage, échange — mais aucun butin d'équipement ni bonus aléatoire : champ d'état `gearDropsDisabled`, aucun tirage de `gearRngState`).
- **Appels automatiques (46 étapes au total, 10 salles)** : mises en scène supplémentaires `equipScripted(id, item)`, `spawnScriptedGear(pos, item, ttlMs)` et `giveScriptedHeart(id, kind)` (`TutorialStepDef.script` : `equip`, `gear`, `giveHeart` ; `applyScripted`) ; cible de partenaire `{ gear: true }` ; région du HUD `gear` (rangée d'équipement) ; événements journalisés `gearPicked` / `gearSwapped`. Salle `t_revive` : l'étape `revive` équipe le partenaire (artefact II, `script.equip`) et le joueur du même objet (un niveau égal est refusé : il ne vole pas la démonstration) puis le partenaire tombe (`knockDown`), l'étape courte `reviveGear` (validée par `gearPicked` du partenaire avec `recovered`, ou par la condition `noGear` si plus aucun objet n'est au sol : jamais bloquée) le regarde reprendre ses objets (équipement récupérable). Salle `t_gear` (« L'armurerie » : `gearLeft` — objet moins puissant laissé, l'appel part avec son symbole et le partenaire le prend —, `gearSwap` — échange avec A, l'ancien est posé et signalé —, `exit.gear`), salle `t_cross` (« Le poste de soins », grande salle de 64 tuiles : le partenaire est à 47 tuiles, hors de la vue : `crossCall` — le partenaire tombe sous 30 %, un cœur est rangé d'office (`script.keepHeart` : redonné tant que le partenaire n'est pas soigné, pour qu'un B prématuré sur soi ne bloque pas), on le soigne avec B —, `crossWho` — qui voit la croix —, `exit.cross`), puis dans `t_call` deux pages RÉCAPITULATIVES `autoCallRecap1` / `autoCallRecap2` (tous les déclencheurs, symbole, destinataires, durée, anti-spam, exceptions, règle de Romain « parle beaucoup » sur la 1re page, qui dure 28 s ; la 2e dure 33 s : débit ≤ 26 caractères / s, et un test estime que chaque page tient dans la carte, au clavier comme en tactile). Le harnais `TutorialRun` joue les mêmes salles avec les mêmes options que `GameScene` (`modeSimFlags`).
- **Écarts assumés** : joué à 2 joueurs (en solo de campagne, plaque B / relevage / appel / soin d'un allié n'ont pas d'effet : la carte de fin le dit) ; bloc poussable à 1 héros (`playersRequired: 1`) ; une seule vue (zoom 3) donc le HUD enseigné est celui « 1 joueur » ; pas de vue du partenaire (le joueur voit l'indicateur réel quand il l'appelle) ; le partenaire ne combat pas ; pas de drapeau « tutoriel déjà vu » (rien n'est écrit).
- **Saut** : par étape (Entrée / Select / puce) ; sur une étape de sortie ou après 45 s sans progrès : relance de la scène à `startRoomIndex = roomIndex + 1` (les salles et objectifs précédents sont considérés faits par `createSimulation`). Les opérations « essentielles » du partenaire des étapes sautées sont conservées (backlog).

## 8 ter. Mode démo (attract mode)

Flux : `Menu` (écran-titre principal, minuterie d'inactivité `IdleTimer`) → `Game` avec `session.demo` (pilote automatique `DemoPilot`, aucune
entrée humaine dans la simulation, ni sauvegarde ni pause) → `Menu` (`afterDemo`, entrées avalées pendant une fenêtre de grâce). Toute
la logique de `src/attract/` est PURE (horloge et hasard injectés, aucun accès à Phaser / DOM sauf `ActivityWatcher`, couche fine) ; le
coeur (`src/core`) n'est pas modifié et ne voit jamais `Math.random` : seule `MenuScene` tire au hasard (`buildDemoSession(Math.random)`).
Détail, durées et paramètres d'URL : README « Mode démo (attract mode) ».

## 8 quater. Musique de fond

Flux : `GameScene.create` → `getMusic().start({ level })` (jamais en démo ; `level` = 0,5 en tutoriel) → fondu d'entrée ; pause → `setDucked(true)` (35 %, la musique continue) ; M → `setMuted` (aussi les effets) ; `leaveTo` → `stop(fadeMs)` (fondu synchrone du fondu d'écran) ; `cleanup` (shutdown) → `stop(0,25)` sans effet si déjà en fondu. Le menu n'appelle la musique qu'en **aperçu** (`start` / `stop` selon la ligne sélectionnée « Musique » / « Volume musique »).

Couches (`src/audio/`, **aucune dépendance de `src/core` vers l'audio**, ni de l'audio vers Phaser) :
- `theme.ts` (données typées du thème « Cavalcade du Cristal », variante D1 150 BPM, la mineur) → `sequencer.ts` (PUR, déterministe : `buildLoopSequence(theme, { transpose, bpm })` → événements triés d'UNE boucle, temps en secondes) ;
- `musicSynth.ts` : port du synthé de référence (WebAudio) ; `musicPlayer.ts` : machine d'états (`idle` → `playing` → `fadingOut` → `idle`), planification en lookahead sur l'horloge **audio** (jamais `Date`), boucle `t0 + n × loopSeconds` (aucune dérive), contexte / minuteurs / visibilité injectés (testé sans WebAudio : `src/testing/fakeAudioContext.ts`) ;
- `audioContext.ts` : **un seul `AudioContext`** pour `sfx.ts` et la musique, créé paresseusement, débloqué au premier geste (`installAudioUnlock`, appelé par `main.ts`) ; absence de WebAudio = `null` = silence ;
- `musicSettings.ts` : réglage persistant `vaelorn.music.v1` (lecture tolérante) et forçage `?music=0|1` ; `music.ts` : instance unique.

Choix : décisions par écran dans le README (« Musique ») ; Phaser `audio.noAudio: true` (son géré hors Phaser) ; `Sfx.destroy()` ne ferme plus le contexte (partagé) ; la touche M existante (effets) coupe désormais aussi la musique ; le menu pause n'a pas d'options, le réglage est donc dans le menu principal seulement ; la musique ne démarre qu'au premier geste utilisateur (autoplay).

## 9. Déviations

- **PNJ (niveau bonus)** : nouveau champ optionnel `RoomDef.npcs?: NpcDef[]` (`{ id, tile, kind: 'villager'|'guard'|'elder', nameKey, lines }`).
  La tuile du PNJ est SOLIDE (collisions personnages et projectiles via `staticSolidRects`, BFS de validation) ; `validateLevel` contrôle les ids,
  le `kind`, les clés i18n (`collectRequiredI18nKeys`) et tous les chevauchements. L'interaction « parler » est un état de RENDU
  (`GameScene.npcTalk` : index de réplique par PNJ, avancé sur front montant d'`interact` à portée) : bulle « nom : réplique » dans le HUD
  (`nearestNpc` / `npcCurrentLine` dans `render/hud.ts`, portée `NPC_RANGE`), invite `hud.talk` (`computeContextPrompt`, kind `'npc'`),
  sprites `npc_<kind>` (atlas, `src/render/art/npcs.ts`). Aucune règle de jeu, aucun état dans `GameState`.
- **Salles de boss sans mécanisme** : les deux salles de boss (niveau 2 « arene », niveau 3 « throne »/« arena » selon le cas) n'ont pas de
  mécanisme coopératif propre (règle « chaque salle en utilise au moins un » assouplie : `levelValidation` admet la « salle de boss pure »).
  Les objectifs personnels du niveau y sont néanmoins répartis (zone à tenir, kills…).
- **Objectifs « kills » accomplis d'office** : si la salle est vidée (aucun ennemi vivant ni en attente d'apparition) alors qu'un objectif
  `kills` n'est pas accompli, il s'accomplit d'office (`roomCleared` dans `updateObjectives`) : évite un blocage définitif quand les autres joueurs
  achèvent tous les ennemis.
- **Attaque spéciale** (ajout) : une par personnage, recharge 9–20 s, `special` dans `ActionFrame` ; plafond de dégâts par fenêtre sur les boss.
- **Torches** (ajout) : `RoomDef.dark`, `PlayerState.torchMs`, mécanisme `brazier`, jeton d'exigence `enter:<zoneId>`, couche d'obscurité
  (`src/render/darkness.ts`). Un brasero est solide (il bloque aussi les projectiles).
  **Lumière de la torche** : rayon = `lerp(LIGHT_EMPTY_TILES, LIGHT_FULL_TILES, f) × TILE` avec `f = torchMs / TORCH_MAX_MS` (`torchRadiusPx`, `src/core/light.ts`) : linéaire, donc le rayon baisse au même rythme que la jauge du HUD, entre un plancher de 1,75 tuile (jauge vide) et 6 tuiles (jauge pleine) ; la part de rayon perdue n'est pas la part de jauge perdue (à moitié : 3,875 tuiles = 65 % du rayon plein, 42 % de la surface). Ancienne courbe en paliers (plein jusqu'à 25 %, puis 3,5 tuiles) abandonnée à la demande de l'utilisateur ; `TORCH_LOW_FRACTION` ne règle plus que l'alerte de la jauge. Lumière = fonction pure de rendu (aucun effet sur la simulation). Mesures et options de réglage : `TODO.md`.
- **i18n** : les « parts » temporaires ont été fusionnées dans `fr.json`/`en.json` (`npm run i18n:merge`) ; le mécanisme de parts reste
  disponible (fusion automatique sous Vite/Vitest via `import.meta.glob`).
- **Entrées** : voir §5 (réclamation d'emplacement, plus d'option « J1 = manette »).
- **Sources de vie (équilibrage du solo)** : le jeu était trop difficile en solo (PV pleins à chaque redémarrage de salle ; entre deux salles, seuls les joueurs à terre sont relevés). Deux sources : (1) **butin
  de nourriture** sur les ennemis vaincus (table par PV de base dans `balance.ts` [B10]–[B16], logique pure `src/core/loot.ts`) : faible 85/12/3 %,
  standard 76/18/6 %, costaud 40/40/20 %, cœur entier garanti sur un demi-boss, rien sur un boss final ni sur un ennemi invoqué (marqueur existant
  `EnemyState.wave === SUMMON_WAVE`) ; probabilité × (0,5 à PV pleins, 1 à 50 %, 2 à ≤ 30 %) selon le joueur vivant le plus blessé, plafonnée à 90 % ;
  garantie anti-malchance (6 morts sèches ET le plus blessé < 70 % ⇒ au moins un demi-cœur) ; objets au sol 12 s (clignotent 3 s), ramassés au contact
  (14 px) par un joueur vivant blessé (ancien comportement, `heartSlot` faux ; avec l'emplacement cœur ils sont RANGÉS, voir « Emplacement cœur ») (soin = min(valeur, manque)), effacés à chaque entrée de salle ; (2) **cristaux de soin** fixes
  (`RoomDef.healCrystals`, 2 + 1 à partir de 3 joueurs) dans les 20 salles de boss / demi-boss des niveaux 2 à 9, à usage unique, 50 PV, rechargés au
  redémarrage de salle, validés par `levelValidation` (sol, accessible, ≥ 8 tuiles des arrivées, ≥ 17 tuiles du départ des boss (portée des projectiles)). **Déviation des
  règles « logique pure »** : aucune ; le tirage utilise un PRNG **dédié et sérialisé** (`GameState.lootRngState`, graine `seed ^ LOOT_SEED_XOR`) et
  des ids propres (`nextPickupId`) pour ne pas décaler le flux de la simulation ; champs d'état optionnels (ancien snapshot = valeurs par défaut) ;
  option `SimConfig.loot` (défaut vrai). Les taux ne dépendent NI de la difficulté NI du nombre de joueurs. Les bots (`BotRun`) jouent par défaut
  avec `loot: false` (sinon ils ramassent par hasard et leurs résultats changent) ; la brique de fond `eat` sert à la calibration.
  **Calibrage mesuré** (bots, `src/testing/lootCalibration.ts`, solo 20 graines par niveau, 4 joueurs 10 graines, difficulté 2 ; tableau complet au README « Butin de vie et
  cristaux de soin ») : la table validée est **conservée sans réglage** car l'objectif est atteint. Solo : défaites collectives 190 → 56 sur 120 parties (−71 % avec un bot
  qui va chercher la nourriture, −43 % avec un bot « passif » qui ne ramasse que par hasard ; l'humain est entre les deux, milieu ≈ −57 % ≈ « moitié moins »), PV perdus
  par salle −13 % (la menace reste), durée 520 → 481 s (maxi 12,8 min). 4 joueurs : 0 défaite avec ou sans, durée 409 → 401 s (−2 %). Les défaites restantes sont dans
  les boss finaux (sans butin, seuls les cristaux soignent). **Limite** : les bots sont un proxy (pas de vraie esquive, ramassage au plus près sans risque) : sens et
  ordre de grandeur fiables, pas le ressenti. La brique `eat` est branchée dans `attackUntilClear` (boucle de combat des scripts) en plus des comportements de fond :
  avant, les scripts ne cherchaient jamais la nourriture (seul le ramassage fortuit comptait, ce qui sous-estimait l'effet). Calibrage complet à la demande :
  `src/testing/lootCalibration.long.test.ts` (ignoré par `npm test`) ; test léger de sens et d'invariants dans la suite : `src/testing/lootCalibration.test.ts`.
- **Emplacement cœur (soin volontaire)** : décision de conception — se soigner ou soigner un allié doit être une action **volontaire** ; plus aucune consommation au contact. **Données** : `PlayerState.heart?: 'half' | 'full'` (un seul objet, jamais cumulé au-delà d'un cœur entier ; absent = vide), `GameState.heartSlot?: true` (posé seulement avec `SimConfig.heartSlot === true`), `PlayerState.prev.heart` (front montant, posé seulement avec l'option), événements `heartStored` (champ optionnel `merged: true` quand l'emplacement tenait un demi-cœur et passe à l'entier ; absent sinon) / `heartUsed` / `heartRefused` / `heartLost`. **Compatibilité** : sans l'option (défaut du moteur, `BotRun`, calibrage, démo) le comportement est exactement l'ancien (consommation au contact, cristal au contact) et l'état est identique à celui d'avant octet pour octet ; `GameScene` la pose à vrai en jeu normal et en tutoriel. **Logique pure** `src/core/heartSlot.ts` : `canAcceptHeart` (vivant ET emplacement vide OU demi-cœur), `mergeHeart` (vide → tel quel ; demi + demi ou demi + entier → entier, surplus perdu ; entier → refusé), `heartCollectorFor` (joueur vivant le plus proche qui peut ACCEPTER l'objet, blessé ou non), `woundedAllyNear` (rayon `HEART_HEAL_RADIUS` = `REVIVE_RANGE`, [B29]), `planHeartUse` (a : allié blessé à portée + cœur > b : cristal intact sous les pieds + joueur blessé > c : soi + cœur > d : rien), `heartUseAmount` (plafonné au manque), `normalizeHeartField` (lecture tolérante). **Simulation** : `stepHeartUse` (avant `stepLifeSources`, phase `playing`) puis rangement / FUSION dans `stepLifeSources` (ordre dans un même pas : B d'abord, rangement ensuite ; un demi-cœur utilisé libère l'emplacement et l'objet touché est alors simplement rangé ; le cristal n'y soigne plus au contact) ; `loseHeart` appelé par `loseGear` (donc par `markPlayerDown` au combat, `knockDown`, défaite d'équipe et le garde-fou « tout joueur à terre ») : le cœur devient une `PickupState` à ses pieds (`PICKUP_TTL_MS`, sans verrou). **Flux aléatoires** : aucun tirage ; le butin (`lootRngState`, `lootNeedMultiplier`) est inchangé. **Aimant** : `stepMagnets` n'attire un cœur que vers un porteur qui peut l'accepter (emplacement vide ou demi-cœur ; pas s'il est entier). **Appel automatique** : option `{ heartSlot }` de `stepAutoCalls` (déclencheur : emplacement ENTIER ; destinataires : alliés vivants à emplacement libre OU à demi-cœur, `heartSlotUsefulTo` = `canAcceptHeart`) ; le cœur rangé fait aussi de son porteur un destinataire de la **croix rouge** d'un allié à 30 % de ses PV max ou moins (si le cœur a au moins un PV à lui rendre). **Sauvegarde** : champ optionnel `SavedPlayer.heart` du schéma v3 (sans changement de version), `withHearts` / `withHeartLost`, `AutoSaver.heartProvider`, `SimConfig.initialHearts`, `GameSession.startHearts` (supprimé par `advanceLevel` / `replaySession`). **HUD** : `render/heartSlotHud.ts` (pur) + `PlayerHud` (en tête de la ligne d'équipement, qui se décale à sa droite) / `TeamPanelHud` (option `HudEnv.heartSlot`), région de tutoriel `heartSlot`. Tests : `heartSlot.test.ts`, `heartMerge.test.ts` (fusion), `heartSave.test.ts`, `autoCallHeart.test.ts`, `input/heartBindings.test.ts`, `entities/heartPause.test.ts`, `render/heartSlotHud.test.ts`, `i18n/heart.test.ts`, `testing/tutorial.run.test.ts`. À valider à la main : voir `TODO.md`.
- **Équipement (bonus « à la Bubble Bobble »)** : 6 emplacements (bottes, protection, artefact, magie, arme, accessoire) × 3 niveaux (I-III). Les 5 emplacements simples + l'**accessoire** (lanterne : torche −30 / −50 / −70 % ; aimant à cœurs : cœurs ET objets dans 50 / 80 / 120 px ; cor de guerre : l'appel donne +20 / +30 / +40 % de vitesse 3 s aux alliés proches ; anneau du vampire, niveau III seul, rare : +1 PV tous les 3 ennemis tués) et les **bonus temporaires** rares (potion de vitesse +40 % 8 s, éclair de rage +50 % dégâts 8 s, étoile invulnérable 4 s ; perdus à la chute). Types : `GearSlot`, `AccessoryKind`, `ActiveBuff` (+ 'horn'), `BuffDropState`, `pickupDecision` ('equip' / 'upgrade' / 'swap' / 'ignore'), `GearDropState.lockMode` 'life' | 'leave'. **Règle de l'accessoire** : vide → auto ; même sorte plus haute → amélioration auto ; même sorte égale / inférieure → ignoré ; **sorte différente → échange MANUEL** (invite « A : échanger », priorité relevage > interaction / échange > attaque ; l'ancien est lâché aux pieds, verrouillé pour le joueur jusqu'à ce qu'il quitte le rayon).
  **Données** : `PlayerState.loadout` (`PlayerGear` + `buffs` + `ringKills`, valeurs par défaut = vide ; un ancien snapshot est complété à la restauration), `RoomState.gearDrops` (objets au sol : objet, position, `ttlMs` 20 s, `lockedFor`, `lockMode`) et `gearBudget` (budget restant de la salle), `RoomState.buffDrops` / `buffBudget` (bonus temporaires au sol et budget entier tiré à l'entrée de salle : `floor(0,3 n)` + 1 avec la probabilité du reste), `GameState.gearEnabled` / `gearRngState` / `nextGearDropId`. **Logique pure** : `src/core/gear.ts` (aucun aléa hors du `random()` fourni) ; toutes les valeurs dans `balance.ts` [B18]-[B27].
  **Règles « logique pure »** : le tirage utilise un PRNG **isolé** `gearRngState` (graine `seed ^ GEAR_SEED_XOR`), distinct de `rngState` ET de `lootRngState`, donc les simulations existantes restent identiques tant que rien n'est ramassé. Option `SimConfig.gear` (défaut vrai) ; la difficulté n'intervient ni dans les taux ni dans les effets ; le nombre d'ennemis est inchangé.
  **Apparition** : budget par salle = nombre de joueurs ; chaque mort (hors invoqué et boss final) tire un objet avec `budgetRestant × poids / poidsRestants` (costaud ×4, standard ×1, faible ×0,5), seulement s'il ne laisse pas déjà un cœur (compensé par `1 / (1 − P(cœur))`) ; le demi-boss consomme un objet (niveau ≥ II, réservé dans le budget) ; niveaux I 75 / II 22 / III 3 % ; emplacements bottes 18, protection 22, arme 18, artefact 18, magie 12 (0 en solo), accessoire 12 (anneau du vampire rare, niveau III) ; ×2 pour un emplacement vide du joueur le moins équipé. **Bonus temporaires** : budget séparé (~0,3 par héros et par salle), même répartition par poids, **exclusif** avec le cœur et l'objet du même ennemi (probabilité compensée), jamais pour un invoqué, un demi-boss ou un boss final.
  **Armes à distance ([B34], `balance.ts` : `GEAR_THROW_DAMAGE_MULT`, `GEAR_WAVE_*`, `GEAR_AXE_THROW_*`)** : TOUTE arme équipée fait tirer un héros de MÊLÉE (`CharacterDef.attack.kind === 'melee'` : david, romain, brokk, grok, mira) ; `effectiveAttack(character, loadout)` renvoie alors une attaque `ranged` fabriquée par `thrownAttack` (animation et `damageMult` du personnage conservés ; épée → projectile `wave`, 140 px, 240 px/s, rayon 6, non perforant, délai ×1,1 ; hache → `axe`, 120 px, 170 px/s, rayon 5, PERFORANT, délai ×`GEAR_AXE_COOLDOWN_MULT` ; arc → `arrow`, 190 px, 260 px/s, délai ×1) ; `attackDamageMultiplier` multiplie le bonus d'arme par `GEAR_THROW_DAMAGE_MULT` (0,75) pour l'épée et la hache d'un héros de mêlée (arc : `GEAR_BOW_MELEE_DAMAGE_MULT` 0,70). Un héros qui TIRE déjà (sandrine, valentine, aelith) garde son `AttackDef` (même objet pour l'épée et l'arc, `{ ...atk, cooldownMs × 1,2 }` pour la hache : son `projectile` — orbe, soin, flèche — est inchangé) et le bonus de dégâts (+20 / +35 / +15 %). Sans arme : `effectiveAttack` renvoie `character.attack` (même objet) et le multiplicateur vaut 1 : l'état est octet-identique à celui d'avant (empreinte vérifiée à la main ; tests rejouables dans `weaponShot.test.ts` : clés de `PlayerState` figées, aucun projectile d'arme sans arme pour les 8 héros, `gear: false` sans arme ni tir). **Points de branchement** : `performPlayerAttack` / `buildPlayerProjectile` (combat.ts : 8 directions via `playerAim`, départ devant le héros, test de mur au rayon `playerProjectileWallRadius` = min(rayon, 2), plafond `MAX_PROJECTILES`, perforation via `hitIds`, pas de tir ami : seul `kind === 'heal'` agit sur les alliés), `meleeTargets` (n'est appelé que si l'attaque EFFECTIVE est de mêlée), bots (`botBrain.ts` : `decideCombat`, `engageMelee`, `engageRanged`, `decideInPlaceCombat` lisent `effectiveAttack` ; `shotClear` utilise `playerProjectileWallRadius` comme le cœur, et `engageRanged` passe par le chemin quand l'alignement est bloqué plus de 0,5 s : seulement pour le héros de mêlée ARMÉ, `isArmedMelee`, les bots tireurs d'origine restant identiques), `DemoPilot.ts`, `PlayerView` (l'arc d'épée du rendu n'apparaît que si l'attaque effective est de mêlée), `gearFx.ts` (`gearEffect(item, ranged)` : `gear.effect.sword.melee` / `axe.melee` / `bow.melee` pour un héros de mêlée, `sword` / `axe` / `bow.ranged` pour un tireur ; `ranged` = attaque de BASE à distance). **Types** : `ProjectileKind` gagne `'wave'` et `'axe'` (tables indexées par kind : atlas `fx_wave` / `fx_axe` (contrat, manifeste, `projectileFrame`), halo de `ProjectileView`, sons `shootWave` / `shootAxe` choisis par `sfxForEvent` sur `projectileFired.kind` ; aucune table de balance ni de FX d'impact n'est indexée par kind : l'impact est générique). `projectileRotation(kind, angle, lifeMs)` (animations.ts, pure) : angle de la vitesse (diagonale comprise) + rotation de la hache en vol (`AXE_SPIN_RAD_PER_MS` ≈ 2,9 tours/s × durée de vie restante : fonction de l'état, pas du temps de rendu ; paramètre `steady` = `prefers-reduced-motion` : angle de tir seul). **Sauvegarde** : aucun nouveau champ (`ProjectileState.kind` est une chaîne sérialisée telle quelle ; `loadout.weapon` existait déjà) ; aucun flux PRNG touché. Tests : `weaponShot.test.ts` (matrice héros × arme, 8 directions, murs, perforation, pas de tir ami, plafond, rage, état sans arme, sauvegarde, relevage, multi-joueurs), `gear.test.ts`, `gearSim.test.ts`, `gearBots.test.ts`, `render/art/art.test.ts`, `render/gearFx.test.ts`, `entities/sfx.test.ts`, `tutorial/steps.test.ts`.
  **Pas de simulation** : (i2) l'aimant tire cœurs, objets et bonus vers son porteur (`stepMagnets`) avant le ramassage ; (i3) équipement et bonus au sol (vieillissement, verrous, échange manuel d'accessoire sur front montant de l'action, ramassage du plus proche pour qui l'objet est strictement meilleur) après les sources de vie ; le cor de guerre agit au lancement de l'appel (`applyHorn`) ; l'anneau du vampire à la mort d'un ennemi (`vampireKill`) ; (j) tirage de l'équipement après celui du cœur ; les effets sont lus par `movePlayers` (vitesse), `applyDamageToPlayer` (protection), `performPlayerAttack` / `buildPlayerProjectile` (arme), `performPlayerSpecial` (recharge), `reviveDurationFor` (relevage), `stepPlayerTorch` (lanterne), `applyDamageToPlayer` (étoile), `speedBonus` (bottes + potion / cor, plafond global +60 %), `rageMultiplier` (rage, attaque et spécial). L'**étoile** ignore les dégâts comme l'invulnérabilité résiduelle. **Perte** : `onPlayerDowned` / `knockDown` / garde-fou de fin de pas → `loseGear` (éparpillement, verrou propriétaire 20 s).
  **Sauvegarde v3** : `SavedPlayer.gear` (omis quand vide), écrit par `AutoSaver` (option `gearProvider`) au début de chaque salle, remis à zéro à la fin du niveau, vidé **immédiatement** pour le joueur tombé (événement `gearLost` → `withGearLost` : pas de point de reprise, même en quittant avant le redémarrage de salle) et enregistré (vide) à la défaite d'équipe ; l'objet repris par son propriétaire après un relevage (`gearPicked.recovered`) est écrit aussitôt (`withGearRecovered`, `AutoSaver`, règle de ramassage habituelle, seul l'objet repris : « Continuer » ne restitue jamais ce qui n'a pas été repris, ni ne fait perdre ce qui l'a été) ; l'état des objets au sol n'est jamais dans la sauvegarde ; un équipement invalide dans le fichier est lu comme vide (la progression reste lisible) ; migration v2 → v3 sans équipement ; « Continuer » → `SimConfig.initialGear`. **Rendu** : `render/gearFx.ts` (pur, testé), `entities/LifeViews.ts` (objets au sol : dessin + halo, sans cadre), rangée de 6 icônes sous les cœurs dans `render/hud.ts` (niveau I-III en 1 à 3 pastilles dans une bande sous l'icône ; absente en démo / tutoriel), textes flottants d'équipement à retour à la ligne (`GEAR_FLOAT_WRAP_PX`), événements `gearDropped` / `gearPicked` / `gearSwapped` / `gearLost` / `buffDropped` / `buffStarted` / `vampireHeal` (texte flottant, effet « équipement perdu », sons provisoires), icônes de bonus avec anneau de compte à rebours dans le HUD, invite « A : échanger » au-dessus de l'objet (`LifeViews`, même règle `swapCandidate` que la simulation). Tests : `gear.test.ts`, `gearAccessories.test.ts`, `gearSim.test.ts`, `gearAccessoriesSim.test.ts`, `gearSave.test.ts`, `render/gearFx.test.ts`, `testing/gearBots.test.ts`.
  **Calibrage mesuré de l'équipement** (bots — MESURE d'avant [B34] : voir le README, « Mesure après toute arme fait tirer de loin » pour ce qui a changé —, `src/testing/gearCalibration.ts`, difficulté 2, butin de vie actif dans les deux modes, solo 15 graines et 4 joueurs 10 graines par niveau, 6 niveaux ; tableau complet dans le README, « Équipement et bonus ») : **0,9–1,0 objet par héros et par salle de combat** là où les bots tuent tout (niveaux 4 à 6), 0,4–0,7 aux niveaux 1–3 (les scripts passent des ennemis : le budget n'est dépensé que si on les tue) ; équipement moyen 0,2–3,2 pièces à mi-niveau, 3–5 en fin de niveau (niveaux 3–6), niveau moyen ≈ 1,2–1,6 ; **4 joueurs** : durée −3 à −7 %, PV perdus −14 % à ±0, défaites collectives 0 avant comme après (les bots ne perdent pas à 4 joueurs) ; **solo** : durée −1 à −15 %, PV perdus −5 à −40 %, défaites collectives 1,33 → 0,80 (niveau 3), 0,87 → 0,13 (niveau 5, un « mur » de boss que tout équipement ≈ +15 % franchit), 0,60 → 0,27 (niveau 6) : plus abordable, pas invulnérable. **Budget de puissance** (indice `powerIndex` : dégâts × cadence / dégâts reçus × vitesse × recharge, poids 0,3 / 0,2 / arc ×1,5 = estimations) : calcul exact des tirages **+22 à +25 % à l'entrée de la 4e salle**, +37 à +41 % après 6 salles, **+75 % (corps à corps) à +92 % (tireur) avec tout au niveau III** ; mesuré +14 à +23 % à la 4e salle là où le budget est dépensé. Réglages essayés (ablations par emplacement, niveaux I seuls, protection −8 / −15 / −22 % et arme −25 %, voir le README) : **aucun retenu, la table [B18]–[B27] est conservée** (les chances de niveaux II / III pèsent peu sur la puissance ; réduire les effets passerait la 4e salle sous la cible sans soulager le niveau 5 solo). Ordre des leviers : effets, puis chances de niveaux, en dernier la fréquence. **Les bots ne sont qu'un proxy** (pas d'esquive, arc maintenant pris en compte par les bots ([B34]), appel jamais lancé, pas d'échange) : l'impact réel est à valider en jeu (`TODO.md`). Test léger dans la suite : `src/testing/gearCalibration.test.ts` (budget de puissance en pur calcul, boss final du niveau 6 en solo avec équipement typique / tout au niveau III, budget d'une salle de combat) ; calibrage complet à la demande : `src/testing/gearCalibration.long.test.ts` (variables `GEAR_CALIB*`, non exécuté par `npm test`).

## 10. Demi-boss et boss des niveaux 4-9

Six ennemis à IA de boss (`src/core/bosses.ts` = moteur, `src/core/bossData.ts` = données : attaques, séquences par phase, profils).
Un **demi-boss** (`EnemyDef.isMiniBoss`, `isBoss = false`) est à vaincre dans sa salle (la sortie `'clear'` reste fermée tant qu'il vit,
sbires invoqués compris) ; un **boss de fin** (`isBoss`) a une barre de boss. Helpers pour le rendu et les niveaux (`enemies.ts`) :
`isBossKind`, `isMiniBossKind`, `isAnyBossKind`, `isFlyingKind`, listes `BOSS_KINDS` / `MINI_BOSS_KINDS` / `FLYING_KINDS`.
Clés i18n : `enemy.<kind>` (nom) et `enemy.<kind>.desc` (`src/i18n/parts/bosses.{fr,en}.json`).

| Ennemi | Niv. | Rôle | PV | Dégâts | Phases (seuils) | Particularités |
|---|---|---|---|---|---|---|
| `warden` gardien de givre | 4 | demi-boss | 270 (≈ 3 × chevalier) | 16 | 2 (rage à 50 %) | mêlée : coup lourd (zone 24 px à 18 px devant), coup de sol (zone 46 px ; + 10 éclats en rage), charge télégraphée ≥ 900 ms ; rage = ×1,35 vitesse, coup lourd enchaîné |
| `frostqueen` reine du givre | 4 | boss de fin | 1600 | 20 | 3 (70 / 40 %) | éventail de 5 (9 en phase 3) éclats, blizzard = anneau avec 2 brèches, invoque chauves-souris/squelettes (≤ 4), téléportation dès la phase 2, glissade avec trace d'éclats en phase 3 |
| `pyromancer` pyromancien | 5 | demi-boss | 320 | 14 | 2 (50 %) | garde ses distances (85-140 px), boules de feu en éventail (3, puis 5), nova télégraphée (zone 46 px + 12/16 orbes) lancée aussi en « panique » si on le colle, se replie en se téléportant après la nova, invoque ≤ 2 feux follets |
| `forgelord` seigneur de la forge | 5 | boss de fin | 1900 | 24 | 3 (70 / 35 %) | marteau (zone 36 px à 30 px devant) + onde de choc (14/16/20 orbes), rafale balayée de 6/8/10 boules de feu, invoque ≤ 2 chevaliers (phases 1-2 seulement), phase 3 « enrage » : ×1,45 vitesse, marteaux enchaînés, charge |
| `wraith` spectre | 6 | demi-boss, **volant** | 380 | 16 | 2 (50 %) | éventail de traits sombres (3, puis 5), anneau d'orbes en rage, disparaît/réapparaît (téléportation de 560 ms, destination connue) après chaque attaque |
| `voidlord` seigneur du Néant | 6 | boss de fin, **volant** | 2000 | 17 | 4 (75 / 50 / 25 %) | traits sombres, anneaux (18-24), spirales (2 puis 3 bras), **zones de danger** (2-3 cercles posés sous les joueurs, verrouillés puis persistants 1,4 s), invoque ≤ 3 chauves-souris/feux follets (phases 2-3), charge, téléportation après chaque attaque |

Règles communes (équité, 1 à 4 joueurs) :
- toute attaque est précédée d'un télégraphe (`windup`) d'au moins 600 ms ; fenêtres de récupération ×1,2 à 1 joueur, ×1,1 à 2 ; phase suivante = rugissement d'1 s sans attaque ;
- jamais étourdis ni repoussés (`stunEnemy`/`knockEnemy` : simple retard d'attaque ≤ 400 ms) ; aggro illimité une fois engagés ;
- invocations : plafond de sbires **vivants** par boss (les sbires invoqués portent `data.summoner` = id du boss ; seuls ceux-là comptent) ; la salle est limitée à `MAX_ALIVE_ENEMIES` ;
- la difficulté (1-3) n'est lue nulle part dans l'IA : le nombre d'ennemis, les attaques et les invocations sont identiques, seuls PV (÷ 0,7 / 1 / 1,4 sur les dégâts infligés) et dégâts reçus (× 0,6 / 1 / 1,5) changent ;
- **plafond de dégâts glissant** (`combat.damageEnemy`, état dans `enemy.data.dmgWinStartMs/dmgWinTaken`, fenêtre 2 s) : 20 % des PV max pour un boss de fin (`BOSS_DAMAGE_CAP_FRACTION`), 35 % pour un demi-boss (`MINIBOSS_DAMAGE_CAP_FRACTION`) ;
- une salle de demi-boss compte comme salle de boss : après un redémarrage, les spéciaux repartent à demi-recharge.

Équilibrage vérifié par `src/core/miniBosses.test.ts` (4 joueurs de difficulté 2, toutes les équipes possibles de 4 personnages, boss immobile et
tous les joueurs à portée) : en n'enchaînant que les spéciaux, le pire cas est ≈ 17 s pour un demi-boss (cible ≥ 12 s) et ≈ 36 s / 48 s / 52 s pour la reine
du givre / le seigneur de la forge / le seigneur du Néant (cible ≥ 35 s) ; en frappant sans arrêt avec attaques normales + spéciaux, le plafond impose ≥ 4 s
(demi-boss) et ≥ 9 s (boss). Un joueur seul de difficulté 3 vient à bout de chacun (< 45 s / < 150 s d'attaque continue idéale).

Données `enemy.data` utiles au rendu (en plus de celles de `ai.ts`) : `special` (`ENEMY_SPECIALS`, ajouts : SHOCKWAVE 16, FIREBALL 17, NOVA 18, DARKBOLT 19,
VOIDZONE 20, BLIZZARD 21, SLIDE 22), `telegraphRadius/Dist/Length/Spread`, `teleportToX/Y`, et pour VOIDZONE `zoneCount`, `zoneX0..2`, `zoneY0..2`,
`zoneRadius`. Projectiles utilisés : `shard` (glace), `orb` (feu / néant), `bolt` (traits sombres).

### Tactiques de boss (« boss malins », `src/core/tactics.ts`)

Un niveau peut rendre ses boss et demi-boss « malins » PAR DONNÉE : `EnemySpawnDef.tactics?: BossTacticId[]` (champ optionnel, validé par `levelValidation.ts` : boss / demi-boss présent dès 1 joueur, salle de boss pure sans abîme ni mécanisme, ids connus sans doublon, `campCrystal` exige des `healCrystals`). La simulation recopie le masque de bits dans `enemy.data.tact` à l'apparition (jamais pour un sbire invoqué). **Sans ce champ, rien ne change** : aucune clé `data` écrite, aucun tirage `ctx.random()` en plus, états identiques à l'octet (prouvé par hachage d'états des niveaux 1 à 6 avant / après, bots 1 et 3 joueurs, graine 7). `tactics.ts` n'appelle jamais `ctx.random()` ; seul `approach()` (détour quand le boss est bloqué) en consomme, et seulement pour un boss tactique. Seule la branche `'chase'` de `updateBoss` est modifiée : fenêtres, télégraphes (≥ 600 ms), phases et téléportations restent intacts.

| Rang = `tactKind` | Id | Comportement |
|---|---|---|
| 1 | `guardDowned` « veilleur » | se poste à 44 px (`GUARD_RING_PX`, au-delà de `DOWNED_THREAT_RADIUS` : le relevage n'est pas ralenti) du joueur À TERRE le plus proche ; seule tactique qui peut préempter un autre but avant la fin de son verrou |
| 2 | `campCrystal` « gardien de cristal » | se poste près d'UN seul cristal de soin intact (le plus proche du plus nécessiteux : joueur à terre, sinon vivant à ≤ 50 % de PV) ; ne le consomme, ne le verrouille ni ne le déplace jamais |
| 3 | `heedCalls` « oreille » | converge sur un appelant vivant ET isolé (croix rouge / cœur / demi-cœur, ou appel manuel à ≤ 50 % de PV ; jamais un appel d'équipement) |
| 4 | `interceptCarrier` | poursuit un porteur de cœur en réserve vivant ET isolé |
| 5 | `seizeItems` « rapace » | se poste sur le bonus le plus précieux (cœur entier 3, demi-cœur et bonus temporaire 2, équipement 1), JAMAIS sur un objet à moins de `GUARD_RING_PX` d'un joueur à terre (son cœur rangé ou son équipement tombé à ses pieds : le boss serait sur lui et le relevage ralenti à ×0,35) ; un demi-cœur ou bonus temporaire resté sous lui `SEIZE_DWELL_MS` est CONFISQUÉ (`itemSeized`) ; jamais un cœur entier, un équipement ni un cristal ; un ramassage par un joueur précède la confiscation |
| 6 | `huntWeak` « prédateur » | poursuit le joueur isolé le plus faible (≤ 60 % de PV, hors invulnérabilité) ; le bonus « soigneur » (`HUNT_HEALER_BONUS`) vaut 0 : choix de design à trancher à la main |
| 7 | (déstabilisé) | aucun but pendant `TACT_BREAK_COOL_MS` / `TACT_STUN_BREAK_MS` |

Pour 3, 4 et 6 le boss remplace sa cible par la « victime » (approche ET visée du télégraphe) ; elle est toujours un joueur VIVANT (un joueur à terre n'est jamais achevé : `hurtPlayer` l'ignore). Idées écartées : bloquer leviers et plaques (les ennemis n'actionnent aucun mécanisme, risque d'énigme insoluble, salles de boss pures), tenaille / repli (un seul ennemi tactique par salle : le repli devient la règle d'isolement), garder un cœur sans le ramasser (fusionné dans `seizeItems`).

**Cycle (chaque pas, mode `'chase'`)** : échauffement `TACT_WARMUP_MS` (4 s) après l'engagement ; un but actif est validé (référence, portée `TACT_REACH_PX`, budget, trajet ≤ `TACT_TRAVEL_MAX_MS`, blocage `TACT_STUCK_MS`) ; réévaluation seulement sans but ou verrou (`TACT_MIN_LOCK_MS` = 1,5 s) écoulé, dans l'ordre de priorité ; le budget ne compte que le temps POSTÉ près de l'ancre (ou la poursuite d'une victime), suivi d'une RELÂCHE obligatoire. Tous les paramètres sont par nombre de joueurs VIVANTS (`[_, 1, 2, 3, 4]`), jamais par difficulté : `GUARD_MS` 2,5 / 3,5 / 4,5 / 5 s, `GUARD_RELIEF_MS` 9 / 8 / 7 / 6 s, `CAMP_MS` 3 / 4 / 5 / 6 s, `CAMP_RELIEF_MS` 9 / 8 / 7 / 7 s ; appel 4 s + 6 s, porteur 4 s + 7 s, proie 5 s + 5 s, bonus 6 s + 8 s (voir `balance.ts` [B35]-[B40]).

**Contre-jeu garanti** : (1) DÉSTABILISATION par les dégâts : perdre 14 % (demi-boss) / 7 % (boss) de ses PV max × échelle (0,6 / 0,8 / 1 / 1 selon 1 à 4 vivants) en 2 s coupe tous les buts 6 s (code 7) ; (2) TOUT spécial de héros qui touche un boss tactique et le laisse en vie fait de même 5 s, sans l'étourdir (`CombatContext.disruptEnemy` appelé par `specialHit`, et par les flèches de l'éventail d'Aelith, reconnues à leur forme (`isFanArrow` : seules flèches de joueur perforantes) pour ne rien ajouter à l'état sérialisé ; le séisme de Brokk passe en plus par `stunEnemy`) ; (3) relâche obligatoire après chaque but ; (4) abandon de la veille d'un joueur après 30 s de chute continue ; (5) portée plafonnée ; (6) les tactiques « victime » exigent un joueur ISOLÉ (aucun allié vivant à 140 px) : une équipe groupée les neutralise ; (7) un brute posté sur une ancre n'attaque que si un joueur est à moins de 70 px (`TACT_ANCHOR_ATTACK_PX`), sans attaque forcée de lassitude ; un boss LÉVITANT (pyromancien, spectre, seigneur du Néant) n'attaque pas tant qu'il n'a pas rejoint son ancre (sinon windup / attack / recover l'immobilisent et il n'y arrive jamais) puis attaque normalement une fois posté ; tous rejoignent leur but à 1,25 × leur vitesse (`TACT_SPEED_MULT`) ; (8) le seuil de déstabilisation par les dégâts est mesuré en dégâts NORMALISÉS (équivalents difficulté « normal » : `combat.ts` accumule `tactAdj`), jamais selon la difficulté de l'attaquant ; la difficulté n'agit toujours que sur les PV / dégâts des ennemis. Preuves : `tactics.test.ts` (unitaire), `simulation.tactics.test.ts`, `tacticsFairness.run.test.ts` (équipe de bots comparée au même scénario SANS tactiques, aucune défaite en plus ; PIRE CAS d'un sauveteur seul qui ne frappe jamais : relevé en ≈ 3,7 s à 2-4 joueurs contre le gardien, le pyromancien et le seigneur de la forge ; SAUVETEUR TARDIF (il n'agit que 6 s après la chute, pendant la veille) : le boss se POSTE réellement à l'anneau avant le relevage (2,5 à 4,6 s pour le gardien et le seigneur de la forge, 2,6 à 6,4 s pour le pyromancien ; seul face à un sauveteur immédiat le pyromancien, occupé par son cycle d'attaque, n'a presque jamais le temps de se poster) et le relevage reste borné à 6 s + 3,7 s).

**Ce que la veille FAIT et NE FAIT PAS (choix de design, à valider à la main)** : l'anneau de 44 px est volontairement au-delà de `DOWNED_THREAT_RADIUS` (20 px) : un boss posté ne ralentit PAS le relevage (3,0 à 3,7 s mesurés avec ou sans tactiques). La veille est un DISSUASIF de position : le boss est à portée d'attaque (≤ 70 px) d'un sauveteur qui s'approche, donc ses télégraphes (≥ 600 ms, esquivables) le menacent, et il n'est pas ailleurs (cristaux, bonus). Un sauveteur qui arrive tard ou hésite se heurte à lui ; une équipe qui relève tout de suite (≈ 3 s) le prend de vitesse, ce que les bots font presque toujours (la veille n'a alors pas le temps de se poster : voir les journaux `postée` de `level8.run.test.ts`). Le contre-jeu (frapper fort, spécial, rester groupés, éloigner le boss) et le plafond de durée restent garantis ; si ce poids est jugé trop faible en jeu réel, la piste est de tenir l'anneau à `REVIVE_RANGE` ou de borner une pénalité de relevage pendant la veille postée (TODO.md).

**Lisibilité** (`src/render/tacticIndicator.ts`, formes pures dessinées par `EnemyView`) : icône de FORME distincte au-dessus du boss (anneau, losange, croix, triangle, carré, chevron ; grisée avec des étoiles quand il est déstabilisé), ligne pointillée vers l'ancre et anneau qui pulse ; légende sous la barre de boss (`tactic.label.*`, part `tactics.{fr,en}.json`) ; événements `bossTactic` (son + anneau de la couleur de la tactique) et `itemSeized`. Données `enemy.data` utiles au rendu : `tactKind`, `tactX`, `tactY`, `tactBreakMs`.
