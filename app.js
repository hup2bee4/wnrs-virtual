(function () {
const { EDITIONS, LEVEL_META } = window.WNRS_CARDS;
const {
  RoomSync,
  decodeSealedNote,
  encodeSealedNote,
  generateRoomCode,
  normalizeRoomCode,
  shuffleWithSeed,
} = window.WNRS_SYNC;

/* ==========================================================================
   APPLICATION STATE
   ========================================================================== */

const state = {
  view: "cover", // 'cover' | 'table'
  edition: "classic",
  level: 1, // 1 | 2 | 3 | 'final'
  seed: generateRoomCode(6),
  shuffleNonce: 0,
  includeWildcards: true,
  soundEnabled: true,
  players: [],

  // Per-level cursor (-1 = level intro card, 0..N-1 = card index)
  cursors: { 1: -1, 2: -1, 3: -1 },
  // Highest card count reached per level (for 15-card progress rule)
  maxDrawn: { 1: 0, 2: 0, 3: 0 },
  // Global draw counter for turn rotation
  turnStep: 0,
  // Dig Deeper modal synced state
  digDeeperOpen: false,
};

// Built decks per edition/seed/nonce/wildcards
let decks = { 1: [], 2: [], 3: [] };

// Active wildcard timer interval
let timerInterval = null;
let timerRemaining = 0;
let timerTotal = 0;

// Toast timeout
let toastTimer = null;

// Web Audio context (lazy-initialized)
let audioCtx = null;

/* ==========================================================================
   DOM ELEMENTS
   ========================================================================== */

const el = {
  coverView: document.getElementById("cover-view"),
  tableView: document.getElementById("table-view"),
  coverTagline: document.getElementById("cover-edition-tagline"),
  editionPills: Array.from(document.querySelectorAll(".edition-pill")),
  btnStartGame: document.getElementById("btn-start-game"),
  btnCoverRoom: document.getElementById("btn-cover-room"),
  btnCoverRules: document.getElementById("btn-cover-rules"),

  btnHome: document.getElementById("btn-home"),
  selectEdition: document.getElementById("select-edition"),
  levelTabs: Array.from(document.querySelectorAll(".level-tab")),
  btnRoom: document.getElementById("btn-room"),
  roomDot: document.getElementById("room-dot"),
  roomBtnLabel: document.getElementById("room-btn-label"),
  btnRules: document.getElementById("btn-rules"),
  btnTheme: document.getElementById("btn-theme"),

  turnIndicator: document.getElementById("turn-indicator"),
  progressIndicator: document.getElementById("progress-indicator"),
  progressText: document.getElementById("progress-text"),
  deckShadows: Array.from(document.querySelectorAll(".deck-shadow")),
  activeCard: document.getElementById("active-card"),
  cardBadge: document.getElementById("card-badge"),
  cardText: document.getElementById("card-text"),
  cardSubtext: document.getElementById("card-subtext"),

  wildcardTimerWrap: document.getElementById("wildcard-timer-wrap"),
  btnTimer: document.getElementById("btn-timer"),

  nudgeBar: document.getElementById("nudge-bar"),
  nudgeText: document.getElementById("nudge-text"),
  btnNudgeAction: document.getElementById("btn-nudge-action"),

  finalNoteBar: document.getElementById("final-note-bar"),
  btnOpenNoteComposer: document.getElementById("btn-open-note-composer"),

  btnPrev: document.getElementById("btn-prev"),
  btnDraw: document.getElementById("btn-draw"),
  btnDigDeeper: document.getElementById("btn-dig-deeper"),

  digDeeperOverlay: document.getElementById("dig-deeper-overlay"),
  btnCloseDigDeeper: document.getElementById("btn-close-dig-deeper"),

  rulesModal: document.getElementById("rules-modal"),
  inputPlayers: document.getElementById("input-players"),
  btnSavePlayers: document.getElementById("btn-save-players"),
  toggleWildcards: document.getElementById("toggle-wildcards"),
  toggleSound: document.getElementById("toggle-sound"),
  btnReshuffle: document.getElementById("btn-reshuffle"),

  roomModal: document.getElementById("room-modal"),
  roomActiveBox: document.getElementById("room-active-box"),
  roomSetupBox: document.getElementById("room-setup-box"),
  displayRoomCode: document.getElementById("display-room-code"),
  roomStatusText: document.getElementById("room-status-text"),
  btnCopyRoomLink: document.getElementById("btn-copy-room-link"),
  btnLeaveRoom: document.getElementById("btn-leave-room"),
  btnCreateRoom: document.getElementById("btn-create-room"),
  inputRoomCode: document.getElementById("input-room-code"),
  btnJoinRoom: document.getElementById("btn-join-room"),

  noteComposerModal: document.getElementById("note-composer-modal"),
  noteFrom: document.getElementById("note-from"),
  noteTo: document.getElementById("note-to"),
  noteMessage: document.getElementById("note-message"),
  btnSealNote: document.getElementById("btn-seal-note"),
  sealedResult: document.getElementById("sealed-result"),
  sealedLinkOutput: document.getElementById("sealed-link-output"),
  btnCopySealedLink: document.getElementById("btn-copy-sealed-link"),

  noteReaderOverlay: document.getElementById("note-reader-overlay"),
  envelopeCard: document.getElementById("envelope-card"),
  envelopeSealedState: document.getElementById("envelope-sealed-state"),
  envelopeOpenState: document.getElementById("envelope-open-state"),
  envelopeAddressed: document.getElementById("envelope-addressed"),
  btnUnsealNote: document.getElementById("btn-unseal-note"),
  openedNoteTo: document.getElementById("opened-note-to"),
  openedNoteMessage: document.getElementById("opened-note-message"),
  openedNoteFrom: document.getElementById("opened-note-from"),
  btnCloseNoteReader: document.getElementById("btn-close-note-reader"),

  toast: document.getElementById("toast"),
};

/* ==========================================================================
   DECK CONSTRUCTION (DETERMINISTIC)
   ========================================================================== */

function buildDecks() {
  const editionData = EDITIONS[state.edition] || EDITIONS.classic;
  const baseSeed = `${state.seed}:${state.edition}:${state.shuffleNonce}`;

  // Partition shuffled wildcards evenly across levels 1, 2, 3 so none repeat
  const shuffledWildcards = shuffleWithSeed(editionData.wildcards, `${baseSeed}:wildcards`);
  const wildBuckets = { 1: [], 2: [], 3: [] };
  shuffledWildcards.forEach((wc, idx) => {
    const bucket = (idx % 3) + 1;
    wildBuckets[bucket].push({
      type: "wildcard",
      text: wc.text,
      timer: wc.timer || null,
    });
  });

  [1, 2, 3].forEach((lvl) => {
    const questions = shuffleWithSeed(editionData.levels[lvl], `${baseSeed}:lvl${lvl}`).map(
      (text) => ({
        type: "question",
        text,
      })
    );

    if (!state.includeWildcards || wildBuckets[lvl].length === 0) {
      decks[lvl] = questions;
      return;
    }

    // Interleave wildcards organically (never first card, spaced out every ~5-6 cards)
    const combined = questions.slice();
    const levelWilds = wildBuckets[lvl];
    const spacing = Math.max(4, Math.floor(questions.length / (levelWilds.length + 1)));

    let insertAt = Math.min(3, combined.length);
    for (let i = 0; i < levelWilds.length; i++) {
      const pos = Math.min(combined.length, insertAt);
      combined.splice(pos, 0, levelWilds[i]);
      insertAt = pos + spacing + 1;
    }
    decks[lvl] = combined;
  });
}

/* ==========================================================================
   ROOM SYNC SETUP
   ========================================================================== */

const roomSync = new RoomSync({
  onStateReceived(remote) {
    applySyncedState(remote);
  },
  onStatusChange(status, detail) {
    updateRoomUI(status, detail);
  },
  onPeersChange(count) {
    if (roomSync.roomCode && roomSync.status === "live") {
      el.roomStatusText.textContent =
        count > 1 ? `Live sync · ${count} devices connected` : "Live room ready — share code with friends";
    }
  },
});

function getSyncSnapshot() {
  return {
    edition: state.edition,
    level: state.level,
    seed: state.seed,
    shuffleNonce: state.shuffleNonce,
    includeWildcards: state.includeWildcards,
    players: state.players,
    cursors: { ...state.cursors },
    maxDrawn: { ...state.maxDrawn },
    turnStep: state.turnStep,
    digDeeperOpen: state.digDeeperOpen,
  };
}

function broadcastState() {
  if (roomSync.roomCode) {
    roomSync.broadcast(getSyncSnapshot());
  }
}

function applySyncedState(remote) {
  const needsRebuild =
    remote.edition !== state.edition ||
    remote.seed !== state.seed ||
    remote.shuffleNonce !== state.shuffleNonce ||
    remote.includeWildcards !== state.includeWildcards;

  const cardChanged =
    remote.level !== state.level ||
    (remote.level !== "final" && remote.cursors?.[remote.level] !== state.cursors[state.level]);

  state.edition = remote.edition in EDITIONS ? remote.edition : state.edition;
  state.level = remote.level;
  state.seed = remote.seed || state.seed;
  state.shuffleNonce = remote.shuffleNonce ?? state.shuffleNonce;
  state.includeWildcards = Boolean(remote.includeWildcards);
  state.players = Array.isArray(remote.players) ? remote.players : state.players;
  state.cursors = remote.cursors ? { ...state.cursors, ...remote.cursors } : state.cursors;
  state.maxDrawn = remote.maxDrawn ? { ...state.maxDrawn, ...remote.maxDrawn } : state.maxDrawn;
  state.turnStep = remote.turnStep ?? state.turnStep;
  state.digDeeperOpen = Boolean(remote.digDeeperOpen);

  if (needsRebuild) {
    buildDecks();
  }

  // Sync UI inputs
  el.selectEdition.value = state.edition;
  el.toggleWildcards.checked = state.includeWildcards;
  el.inputPlayers.value = state.players.join(", ");

  if (state.view === "cover") {
    showTableView();
  }

  toggleDigDeeperUI(state.digDeeperOpen);
  renderTable(cardChanged ? "draw" : null);
}

function updateRoomUI(status, detail) {
  if (!roomSync.roomCode || status === "solo") {
    el.roomActiveBox.classList.add("hidden");
    el.roomSetupBox.classList.remove("hidden");
    el.btnRoom.classList.remove("is-connected");
    el.roomDot.classList.add("hidden");
    el.roomBtnLabel.textContent = "Room";
    return;
  }

  el.roomActiveBox.classList.remove("hidden");
  el.roomSetupBox.classList.add("hidden");
  el.displayRoomCode.textContent = roomSync.roomCode;
  el.roomStatusText.textContent = detail || "Room active";

  el.btnRoom.classList.add("is-connected");
  el.roomDot.classList.remove("hidden");
  el.roomDot.classList.toggle("is-seeded", status !== "live");
  el.roomBtnLabel.textContent = roomSync.roomCode;
}

/* ==========================================================================
   SOUND (SUBTLE SYNTHESIZED CARD SLIDE)
   ========================================================================== */

function playCardSound(kind = "draw") {
  if (!state.soundEnabled) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === "suspended") audioCtx.resume();

    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();

    if (kind === "chime") {
      osc.type = "sine";
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.exponentialRampToValueAtTime(659.25, now + 0.14);
      gain.gain.setValueAtTime(0.06, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.36);
      return;
    }

    // Soft tactile paper tap
    osc.type = "triangle";
    const startFreq = kind === "back" ? 180 : 230;
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(95, now + 0.055);

    gain.gain.setValueAtTime(0.05, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);

    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.065);
  } catch {
    // Ignore audio errors
  }
}

/* ==========================================================================
   WILDCARD TIMER
   ========================================================================== */

function clearWildcardTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
  timerRemaining = 0;
  timerTotal = 0;
  el.btnTimer.classList.remove("is-done");
}

function formatSeconds(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function startOrResetTimer(seconds) {
  if (timerInterval) {
    clearWildcardTimer();
    el.btnTimer.textContent = `Start ${seconds}s Timer`;
    return;
  }

  timerTotal = seconds;
  timerRemaining = seconds;
  el.btnTimer.classList.remove("is-done");
  el.btnTimer.textContent = `${formatSeconds(timerRemaining)} · Tap to Reset`;

  timerInterval = setInterval(() => {
    timerRemaining -= 1;
    if (timerRemaining <= 0) {
      clearInterval(timerInterval);
      timerInterval = null;
      el.btnTimer.classList.add("is-done");
      el.btnTimer.textContent = "Time's Up";
      playCardSound("chime");
    } else {
      el.btnTimer.textContent = `${formatSeconds(timerRemaining)} · Tap to Reset`;
    }
  }, 1000);
}

/* ==========================================================================
   RENDERING
   ========================================================================== */

function showCoverView() {
  state.view = "cover";
  el.tableView.classList.add("hidden");
  el.coverView.classList.remove("hidden");
  syncEditionCoverPills();
}

function showTableView() {
  state.view = "table";
  el.coverView.classList.add("hidden");
  el.tableView.classList.remove("hidden");
  el.selectEdition.value = state.edition;
  renderTable(null);
}

function syncEditionCoverPills() {
  const ed = EDITIONS[state.edition];
  el.coverTagline.textContent = ed.tagline;
  el.editionPills.forEach((pill) => {
    const active = pill.dataset.edition === state.edition;
    pill.classList.toggle("active", active);
    pill.setAttribute("aria-pressed", String(active));
  });
}

function animateCard(direction) {
  if (!direction) return;
  el.activeCard.classList.remove("anim-draw", "anim-back");
  // Trigger reflow to restart animation cleanly
  void el.activeCard.offsetWidth;
  el.activeCard.classList.add(direction === "back" ? "anim-back" : "anim-draw");
}

function renderTable(animDirection = null) {
  clearWildcardTimer();

  const editionData = EDITIONS[state.edition];
  const isFinal = state.level === "final";

  // Update level tabs & completion states
  el.levelTabs.forEach((tab) => {
    const tabVal = tab.dataset.level === "final" ? "final" : Number(tab.dataset.level);
    tab.classList.toggle("active", tabVal === state.level);
    if (tabVal !== "final") {
      tab.classList.toggle("is-complete", state.maxDrawn[tabVal] >= LEVEL_META[tabVal].goal);
    }
  });

  // Reset card modifiers
  el.activeCard.classList.remove("is-wildcard", "is-final");
  el.wildcardTimerWrap.classList.add("hidden");
  el.nudgeBar.classList.add("hidden");
  el.finalNoteBar.classList.add("hidden");

  // Update turn pill (only visible when players are configured and actively drawing)
  if (!isFinal && state.players.length >= 2 && state.cursors[state.level] >= 0) {
    const readerIdx = state.turnStep % state.players.length;
    const reader = state.players[readerIdx];
    const answerer = state.players[(readerIdx + 1) % state.players.length];
    el.turnIndicator.textContent =
      state.players.length === 2
        ? `${reader} reads · ${answerer} answers`
        : `${reader}'s turn to draw`;
    el.turnIndicator.classList.remove("hidden");
  } else {
    el.turnIndicator.classList.add("hidden");
  }

  // Final Card Rendering
  if (isFinal) {
    el.activeCard.classList.add("is-final");
    el.cardBadge.textContent = `FINAL CARD · ${editionData.name.toUpperCase()}`;
    el.cardText.textContent = editionData.finalCard.prompt;
    el.cardSubtext.textContent = "Seal a note below to exchange after you part ways.";
    el.progressIndicator.classList.add("hidden");
    el.finalNoteBar.classList.remove("hidden");
    el.noteMessage.placeholder = editionData.finalCard.notePlaceholder;

    // Hide deck stack shadows on Final Card
    el.deckShadows.forEach((s) => (s.style.opacity = "0"));

    el.btnPrev.disabled = false;
    el.btnDraw.textContent = "Write Sealed Note";
    animateCard(animDirection);
    return;
  }

  // Standard Level 1 / 2 / 3 Rendering
  const meta = LEVEL_META[state.level];
  const deck = decks[state.level] || [];
  const cursor = state.cursors[state.level];
  const drawnCount = state.maxDrawn[state.level];

  el.progressIndicator.classList.remove("hidden");
  el.progressText.textContent =
    drawnCount >= meta.goal
      ? `${drawnCount} drawn · Level complete`
      : `${drawnCount} / ${meta.goal}`;

  // Deck shadows reflect remaining cards
  const remaining = deck.length - 1 - cursor;
  el.deckShadows[0].style.opacity = remaining > 1 ? "0.42" : "0";
  el.deckShadows[1].style.opacity = remaining > 0 ? "0.75" : "0";

  if (cursor < 0) {
    // Level Intro Card
    el.cardBadge.textContent = `${meta.name.toUpperCase()} · ${meta.subtitle.toUpperCase()}`;
    if (state.level === 1) {
      el.cardText.textContent = "Stare into each other's eyes. First to blink draws first.";
      el.cardSubtext.textContent = "Level 1: Perception — Tap card to draw your first question.";
    } else if (state.level === 2) {
      el.cardText.textContent = "Ask the rarely asked questions.";
      el.cardSubtext.textContent = "Level 2: Connection — Tap card to go deeper.";
    } else {
      el.cardText.textContent = "Look back on what you've learned about each other.";
      el.cardSubtext.textContent = "Level 3: Reflection — Tap card to begin.";
    }

    el.btnPrev.disabled = true;
    el.btnDraw.textContent = "Draw Card";
  } else {
    const card = deck[cursor];
    if (card.type === "wildcard") {
      el.activeCard.classList.add("is-wildcard");
      el.cardBadge.textContent = "WILDCARD · ALL PLAYERS";
      el.cardText.textContent = card.text;
      el.cardSubtext.textContent = "";

      if (card.timer) {
        el.wildcardTimerWrap.classList.remove("hidden");
        el.btnTimer.textContent = `Start ${card.timer}s Timer`;
        el.btnTimer.dataset.seconds = String(card.timer);
      }
    } else {
      el.cardBadge.textContent = `${meta.name.toUpperCase()} · ${meta.subtitle.toUpperCase()}`;
      el.cardText.textContent = card.text;
      el.cardSubtext.textContent = "";
    }

    el.btnPrev.disabled = cursor <= 0;

    // Last card in this level's deck?
    if (cursor >= deck.length - 1) {
      el.btnDraw.textContent = state.level < 3 ? `Start Level ${state.level + 1} →` : "Open Final Card →";
    } else {
      el.btnDraw.textContent = "Draw Card";
    }

    // Gentle 15-card milestone nudge (official WNRS rule!)
    if (drawnCount >= meta.goal && cursor < deck.length - 1) {
      el.nudgeBar.classList.remove("hidden");
      if (state.level < 3) {
        const nextMeta = LEVEL_META[state.level + 1];
        el.nudgeText.textContent = `${meta.goal} cards played — ready for ${nextMeta.name} (${nextMeta.subtitle})?`;
        el.btnNudgeAction.textContent = `Go to ${nextMeta.name} →`;
      } else {
        el.nudgeText.textContent = `${meta.goal} cards played — ready for the Final Card?`;
        el.btnNudgeAction.textContent = "Final Card →";
      }
    }
  }

  animateCard(animDirection);
}

/* ==========================================================================
   GAME ACTIONS
   ========================================================================== */

function drawNextCard() {
  if (state.level === "final") {
    openModal(el.noteComposerModal);
    return;
  }

  const deck = decks[state.level];
  const cursor = state.cursors[state.level];

  // If at the very end of the deck, advance to next level or Final Card
  if (cursor >= deck.length - 1) {
    if (state.level < 3) {
      setLevel(state.level + 1);
    } else {
      setLevel("final");
    }
    return;
  }

  const nextCursor = cursor + 1;
  state.cursors[state.level] = nextCursor;
  state.maxDrawn[state.level] = Math.max(state.maxDrawn[state.level], nextCursor + 1);
  if (cursor >= 0) {
    state.turnStep += 1;
  }

  playCardSound("draw");
  renderTable("draw");
  broadcastState();
}

function drawPreviousCard() {
  if (state.level === "final") {
    setLevel(3);
    return;
  }

  const cursor = state.cursors[state.level];
  if (cursor <= 0) return;

  state.cursors[state.level] = cursor - 1;
  if (state.turnStep > 0) state.turnStep -= 1;

  playCardSound("back");
  renderTable("back");
  broadcastState();
}

function setLevel(targetLevel) {
  if (state.level === targetLevel) return;
  state.level = targetLevel;
  playCardSound("draw");
  renderTable("draw");
  broadcastState();
}

function setEdition(editionId, resetProgress = true) {
  if (!(editionId in EDITIONS)) return;
  state.edition = editionId;
  if (resetProgress) {
    state.level = 1;
    state.cursors = { 1: -1, 2: -1, 3: -1 };
    state.maxDrawn = { 1: 0, 2: 0, 3: 0 };
    state.turnStep = 0;
  }
  buildDecks();
  syncEditionCoverPills();
  el.selectEdition.value = editionId;
  if (state.view === "table") {
    renderTable("draw");
  }
  broadcastState();
}

function reshuffleCurrentDeck() {
  state.shuffleNonce += 1;
  state.cursors = { 1: -1, 2: -1, 3: -1 };
  state.maxDrawn = { 1: 0, 2: 0, 3: 0 };
  state.turnStep = 0;
  if (state.level === "final") state.level = 1;
  buildDecks();
  renderTable("draw");
  broadcastState();
  showToast("Deck reshuffled");
}

function toggleDigDeeperUI(open) {
  el.digDeeperOverlay.classList.toggle("hidden", !open);
}

function setDigDeeper(open) {
  state.digDeeperOpen = open;
  toggleDigDeeperUI(open);
  if (open) playCardSound("draw");
  broadcastState();
}

/* ==========================================================================
   MODALS, TOASTS & THEME
   ========================================================================== */

function openModal(modalEl) {
  modalEl.classList.remove("hidden");
}

function closeModal(modalEl) {
  modalEl.classList.add("hidden");
}

function closeAllModals() {
  closeModal(el.rulesModal);
  closeModal(el.roomModal);
  closeModal(el.noteComposerModal);
  if (state.digDeeperOpen) setDigDeeper(false);
}

function showToast(message) {
  el.toast.textContent = message;
  el.toast.classList.remove("hidden");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toast.classList.add("hidden");
  }, 2600);
}

function toggleTheme() {
  const isNight = document.documentElement.getAttribute("data-theme") === "night";
  const next = isNight ? "light" : "night";
  if (next === "night") {
    document.documentElement.setAttribute("data-theme", "night");
  } else {
    document.documentElement.removeAttribute("data-theme");
  }
  try {
    localStorage.setItem("wnrs_theme", next);
  } catch {
    // ignore
  }
}

function loadSavedPreferences() {
  try {
    const savedTheme = localStorage.getItem("wnrs_theme");
    if (savedTheme === "night") {
      document.documentElement.setAttribute("data-theme", "night");
    }
    const savedSound = localStorage.getItem("wnrs_sound");
    if (savedSound === "false") {
      state.soundEnabled = false;
      el.toggleSound.checked = false;
    }
  } catch {
    // ignore
  }
}

/* ==========================================================================
   SEALED FINAL NOTE FLOW
   ========================================================================== */

function buildShareBaseUrl() {
  const url = new URL(window.location.href);
  url.hash = "";
  url.search = "";
  return url.toString();
}

async function copyText(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg);
  } catch {
    // Fallback copy
    const tmp = document.createElement("textarea");
    tmp.value = text;
    document.body.appendChild(tmp);
    tmp.select();
    document.execCommand("copy");
    document.body.removeChild(tmp);
    showToast(successMsg);
  }
}

function handleSealNote() {
  const from = el.noteFrom.value.trim();
  const to = el.noteTo.value.trim();
  const message = el.noteMessage.value.trim();

  if (!message) {
    showToast("Write a short message first");
    el.noteMessage.focus();
    return;
  }

  const token = encodeSealedNote({ from, to, message, edition: state.edition });
  const link = `${buildShareBaseUrl()}#note=${token}`;
  el.sealedLinkOutput.value = link;
  el.sealedResult.classList.remove("hidden");
  copyText(link, "Sealed note link copied");
}

function checkIncomingSealedNote() {
  const hash = window.location.hash || "";
  if (!hash.startsWith("#note=")) return false;

  const token = hash.slice("#note=".length);
  const data = decodeSealedNote(token);
  if (!data) return false;

  // Prepare sealed envelope UI
  el.envelopeCard.classList.remove("is-opened");
  el.envelopeSealedState.classList.remove("hidden");
  el.envelopeOpenState.classList.add("hidden");

  if (data.to && data.from) {
    el.envelopeAddressed.textContent = `For ${data.to}, from ${data.from}.`;
  } else if (data.from) {
    el.envelopeAddressed.textContent = `A sealed note from ${data.from}.`;
  } else if (data.to) {
    el.envelopeAddressed.textContent = `A sealed note for ${data.to}.`;
  } else {
    el.envelopeAddressed.textContent = "A sealed note is waiting for you.";
  }

  el.openedNoteTo.textContent = data.to ? `Dear ${data.to},` : "For you,";
  el.openedNoteMessage.textContent = data.message;
  el.openedNoteFrom.textContent = data.from ? `— ${data.from}` : "— A friend";

  openModal(el.noteReaderOverlay);
  return true;
}

/* ==========================================================================
   ROOM ACTIONS
   ========================================================================== */

function createRoom() {
  const code = generateRoomCode(4);
  state.seed = code;
  state.shuffleNonce = 0;
  buildDecks();

  roomSync.host(code, getSyncSnapshot());
  if (state.view === "cover") {
    showTableView();
  } else {
    renderTable(null);
  }
  showToast(`Room ${code} opened`);
}

function joinRoomByCode(rawCode) {
  const code = normalizeRoomCode(rawCode);
  if (code.length < 3) {
    showToast("Enter a valid room code");
    return;
  }
  state.seed = code;
  state.shuffleNonce = 0;
  buildDecks();

  roomSync.join(code);
  if (state.view === "cover") {
    showTableView();
  } else {
    renderTable(null);
  }
  closeModal(el.roomModal);
  showToast(`Joined room ${code}`);
}

function copyRoomInviteLink() {
  if (!roomSync.roomCode) return;
  const base = buildShareBaseUrl();
  const invite = `${base}?room=${encodeURIComponent(roomSync.roomCode)}&ed=${encodeURIComponent(
    state.edition
  )}`;
  copyText(invite, `Invite link copied (Code: ${roomSync.roomCode})`);
}

/* ==========================================================================
   EVENT LISTENERS
   ========================================================================== */

function bindEvents() {
  // Cover edition selection
  el.editionPills.forEach((pill) => {
    pill.addEventListener("click", () => {
      setEdition(pill.dataset.edition, true);
    });
  });

  el.btnStartGame.addEventListener("click", () => {
    showTableView();
  });

  el.btnCoverRules.addEventListener("click", () => openModal(el.rulesModal));
  el.btnCoverRoom.addEventListener("click", () => openModal(el.roomModal));

  // Header controls
  el.btnHome.addEventListener("click", () => showCoverView());
  el.selectEdition.addEventListener("change", (e) => {
    setEdition(e.target.value, true);
    showToast(`Switched to ${EDITIONS[e.target.value].name} Edition`);
  });

  el.levelTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      const target = tab.dataset.level === "final" ? "final" : Number(tab.dataset.level);
      setLevel(target);
    });
  });

  el.btnRoom.addEventListener("click", () => openModal(el.roomModal));
  el.btnRules.addEventListener("click", () => openModal(el.rulesModal));
  el.btnTheme.addEventListener("click", toggleTheme);

  // Card interaction
  el.activeCard.addEventListener("click", (e) => {
    // Ignore clicks on inline timer button
    if (e.target.closest("#wildcard-timer-wrap")) return;
    drawNextCard();
  });

  el.activeCard.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      drawNextCard();
    }
  });

  // Inline wildcard timer
  el.btnTimer.addEventListener("click", (e) => {
    e.stopPropagation();
    const secs = Number(el.btnTimer.dataset.seconds) || 30;
    startOrResetTimer(secs);
  });

  // Milestone nudge action
  el.btnNudgeAction.addEventListener("click", () => {
    if (state.level === 1) setLevel(2);
    else if (state.level === 2) setLevel(3);
    else if (state.level === 3) setLevel("final");
  });

  // Bottom dock
  el.btnDraw.addEventListener("click", drawNextCard);
  el.btnPrev.addEventListener("click", drawPreviousCard);
  el.btnDigDeeper.addEventListener("click", () => setDigDeeper(true));
  el.btnCloseDigDeeper.addEventListener("click", () => setDigDeeper(false));

  // Modal backdrop & close buttons
  document.querySelectorAll("[data-close]").forEach((node) => {
    node.addEventListener("click", () => {
      const target = node.dataset.close;
      if (target === "rules") closeModal(el.rulesModal);
      else if (target === "room") closeModal(el.roomModal);
      else if (target === "note-composer") closeModal(el.noteComposerModal);
      else if (target === "dig-deeper") setDigDeeper(false);
      else if (target === "note-reader") closeModal(el.noteReaderOverlay);
    });
  });

  // Rules / Settings
  el.btnSavePlayers.addEventListener("click", () => {
    const names = el.inputPlayers.value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    state.players = names;
    state.turnStep = 0;
    renderTable(null);
    broadcastState();
    showToast(names.length >= 2 ? `Turn order set for ${names.length} players` : "Turn order cleared");
  });

  el.toggleWildcards.addEventListener("change", (e) => {
    state.includeWildcards = e.target.checked;
    buildDecks();
    // Clamp cursors safely
    [1, 2, 3].forEach((lvl) => {
      if (state.cursors[lvl] >= decks[lvl].length) {
        state.cursors[lvl] = decks[lvl].length - 1;
      }
    });
    renderTable(null);
    broadcastState();
  });

  el.toggleSound.addEventListener("change", (e) => {
    state.soundEnabled = e.target.checked;
    try {
      localStorage.setItem("wnrs_sound", String(state.soundEnabled));
    } catch {
      // ignore
    }
  });

  el.btnReshuffle.addEventListener("click", () => {
    reshuffleCurrentDeck();
    closeModal(el.rulesModal);
  });

  // Room controls
  el.btnCreateRoom.addEventListener("click", createRoom);
  el.btnJoinRoom.addEventListener("click", () => joinRoomByCode(el.inputRoomCode.value));
  el.inputRoomCode.addEventListener("keydown", (e) => {
    if (e.key === "Enter") joinRoomByCode(el.inputRoomCode.value);
  });
  el.btnCopyRoomLink.addEventListener("click", copyRoomInviteLink);
  el.btnLeaveRoom.addEventListener("click", () => {
    roomSync.disconnect();
    showToast("Left room");
  });

  // Final Note Composer & Reader
  el.btnOpenNoteComposer.addEventListener("click", () => {
    el.sealedResult.classList.add("hidden");
    openModal(el.noteComposerModal);
  });
  el.btnSealNote.addEventListener("click", handleSealNote);
  el.btnCopySealedLink.addEventListener("click", () => {
    copyText(el.sealedLinkOutput.value, "Sealed note link copied");
  });

  el.btnUnsealNote.addEventListener("click", () => {
    playCardSound("draw");
    el.envelopeCard.classList.add("is-opened");
    el.envelopeSealedState.classList.add("hidden");
    el.envelopeOpenState.classList.remove("hidden");
  });

  el.btnCloseNoteReader.addEventListener("click", () => {
    closeModal(el.noteReaderOverlay);
    // Clear hash cleanly without jumping
    if (window.location.hash.startsWith("#note=")) {
      history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  });

  // Global keyboard shortcuts (active on game table when no input is focused)
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeAllModals();
      return;
    }

    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

    const anyModalOpen =
      !el.rulesModal.classList.contains("hidden") ||
      !el.roomModal.classList.contains("hidden") ||
      !el.noteComposerModal.classList.contains("hidden") ||
      !el.noteReaderOverlay.classList.contains("hidden");

    if (anyModalOpen) return;
    if (state.view !== "table") return;

    if (e.key === "d" || e.key === "D") {
      e.preventDefault();
      setDigDeeper(!state.digDeeperOpen);
      return;
    }

    if (state.digDeeperOpen) return;

    if (e.key === "ArrowRight") {
      e.preventDefault();
      drawNextCard();
    } else if (e.key === " ") {
      // Avoid double-trigger if a button or the card itself is focused
      if (document.activeElement === el.activeCard || tag === "BUTTON") return;
      e.preventDefault();
      drawNextCard();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      drawPreviousCard();
    } else if (e.key === "1") {
      setLevel(1);
    } else if (e.key === "2") {
      setLevel(2);
    } else if (e.key === "3") {
      setLevel(3);
    } else if (e.key === "r" || e.key === "R") {
      openModal(el.rulesModal);
    }
  });

  window.addEventListener("hashchange", checkIncomingSealedNote);
}

/* ==========================================================================
   INITIALIZATION
   ========================================================================== */

function init() {
  loadSavedPreferences();

  // Check URL query parameters (?room=ABCD&ed=friends)
  const params = new URLSearchParams(window.location.search);
  const urlEdition = params.get("ed");
  const urlRoom = normalizeRoomCode(params.get("room"));

  if (urlEdition && urlEdition in EDITIONS) {
    state.edition = urlEdition;
  }

  if (urlRoom) {
    state.seed = urlRoom;
  }

  buildDecks();
  syncEditionCoverPills();
  bindEvents();

  if (urlRoom) {
    showTableView();
    const joinNow = () => roomSync.join(urlRoom);
    if (document.readyState === "complete") {
      joinNow();
    } else {
      window.addEventListener("load", joinNow, { once: true });
    }
  } else {
    showCoverView();
  }

  checkIncomingSealedNote();
}

init();
})();
