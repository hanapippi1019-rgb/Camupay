import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getDatabase, ref, get, set, update, remove, onValue, runTransaction } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";

const firebaseConfig = {
  apiKey: "AIzaSyAeZ6-QBxkvWLeHG-N20pjxvIHe05OK6Oc",
  authDomain: "simu-bank.firebaseapp.com",
  databaseURL: "https://simu-bank-default-rtdb.firebaseio.com",
  projectId: "simu-bank",
  storageBucket: "simu-bank.firebasestorage.app",
  messagingSenderId: "88269096434",
  appId: "1:88269096434:web:c030c1e599c9dc92af576b"
};

const app = initializeApp(firebaseConfig);
const db = getDatabase(app);
const auth = getAuth(app);

const MIN_BET = 1;
const MAX_BET = 100;
const AI_COUNT = 4;
const SUITS = ["♠", "♥", "♦", "♣"];
const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
const GEMINI_KEY_STORAGE = "blackjack_gemini_api_key";
const PRIVATE_MODE_STORAGE = "blackjack_private_mode";
const PRIVATE_ROOMS_PATH = "blackjack_rooms";
// gemini-3.5-flashが現行の安定版(GA)。gemini-2.5-flashは2026年10月16日に提供終了予定、
// gemini-3.1-flash-liteは軽量な最終フォールバックとして残す。
const GEMINI_MODELS = ["gemini-3.5-flash", "gemini-2.5-flash", "gemini-3.1-flash-lite"];

const AI_PROFILES = [
  { name: "AI 1", style: "勝率を優先する最適戦略派", standAt: 17 },
  { name: "AI 2", style: "プレイヤーを上回ることを狙う確率派", standAt: 17 },
  { name: "AI 3", style: "必要ならリスクを取る強気派", standAt: 17 },
  { name: "AI 4", style: "4人対戦の勝利数を意識する戦術派", standAt: 17 }
];

let currentUser = null;
let currentUserName = null;
let deck = [];
let playerHand = [];
let aiPlayers = [];
let currentBet = 0;
let roundOver = true;
let finishing = false;
let actionLocked = false;
let privateMode = localStorage.getItem(PRIVATE_MODE_STORAGE) === "true";
let activePrivateRoomCode = null;
let privateRoomData = null;
let privateRoomUnsubscribe = null;
let privateHostBusy = false;
let privateAiBusy = false;
let privateDeductedRound = null;
let privateSettledRound = null;
let privateCanPlay = true;
let privateRenderedRound = null;

function $(id) { return document.getElementById(id); }
function wait(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[character]));
}

// ===== 初期化 =====
function setupSettings() {
  const privateInput = $("privateMode");
  if (privateInput) {
    privateInput.checked = privateMode;
    privateInput.addEventListener("change", () => {
      privateMode = privateInput.checked;
      localStorage.setItem(PRIVATE_MODE_STORAGE, String(privateMode));
      if (!privateMode && activePrivateRoomCode) void leavePrivateRoom();
      else updatePrivacyUI();
    });
  }

  const savedKey = localStorage.getItem(GEMINI_KEY_STORAGE) || "";
  if ($("geminiApiKey")) $("geminiApiKey").value = savedKey;
  updateGeminiStatus();
  updatePrivacyUI();
}

async function init() {
  try {
    setupSettings();
    await signInAnonymously(auth);
    const saved = localStorage.getItem("shimupay_user");
    if (!saved) { showNotLoggedIn(); return; }
    const snap = await get(ref(db, "accounts/" + saved));
    if (!snap.exists()) { showNotLoggedIn(); return; }
    currentUser = snap.val();
    currentUserName = saved;

    $("restoreLoading").style.display = "none";
    $("mainContent").style.display = "block";
    updateBalanceDisplay();
    updatePrivacyUI();
  } catch (e) {
    console.error(e);
    showNotLoggedIn();
  }
}

function showNotLoggedIn() {
  $("restoreLoading").style.display = "none";
  $("notLoggedIn").style.display = "block";
}

function updateBalanceDisplay() {
  const bal = Math.trunc(Number(currentUser?.balance || 0));
  $("userName").textContent = currentUserName || "-";
  $("userBalance").textContent = bal;
}

function updatePrivacyUI() {
  const label = $("playerLabel");
  if (label) label.textContent = privateMode ? "🔒 あなた (Private)" : "👤 あなた";
  const input = $("privateMode");
  if (input) input.checked = privateMode;
  const panel = $("privatePanel");
  if (panel) panel.style.display = privateMode ? "block" : "none";
  const betButton = $("betCard")?.querySelector(".bet-row button");
  if (!privateMode && betButton && roundOver && !finishing) betButton.disabled = false;
  if (privateMode) {
    renderPrivateRoomPanel();
    renderPrivateRoomSeats(privateRoomData?.state || null);
  } else {
    renderNormalSeatLabels();
  }
}

function currentAuthUid() { return auth.currentUser?.uid || ""; }
function privateRoomRef(code = activePrivateRoomCode) { return ref(db, PRIVATE_ROOMS_PATH + "/" + code); }
function privateStateRef() { return ref(db, PRIVATE_ROOMS_PATH + "/" + activePrivateRoomCode + "/state"); }

function privateRoomSeats(room = privateRoomData) {
  if (!room?.players) return [];
  const players = Object.values(room.players).sort((a, b) => {
    if (a.uid === room.hostUid) return -1;
    if (b.uid === room.hostUid) return 1;
    return Number(a.joinedAt || 0) - Number(b.joinedAt || 0);
  });
  const seats = players.map(player => ({
    key: player.uid,
    type: "human",
    uid: player.uid,
    name: player.name || "参加者",
    isHost: player.uid === room.hostUid
  }));
  const aiCount = Math.max(0, 5 - seats.length);
  for (let i = 0; i < aiCount; i++) {
    const profile = AI_PROFILES[i];
    seats.push({ key: "AI" + (i + 1), type: "ai", aiIndex: i, name: profile.name, profile });
  }
  return seats;
}

function renderNormalSeatLabels() {
  AI_PROFILES.forEach((profile, index) => {
    if ($("aiLabel" + index)) $("aiLabel" + index).textContent = "🤖 " + profile.name;
    if ($("aiStatus" + index)) $("aiStatus" + index).textContent = "待機中";
    if ($("aiTotal" + index)) $("aiTotal" + index).textContent = "-";
    if ($("aiCards" + index)) $("aiCards" + index).innerHTML = "";
  });
}

function renderPrivateRoomSeats(state = null) {
  const seats = privateRoomSeats();
  const others = seats.filter(seat => seat.key !== currentAuthUid());
  for (let index = 0; index < AI_COUNT; index++) {
    const seat = others[index];
    const label = $("aiLabel" + index);
    if (!seat) {
      if (label) label.textContent = "空席";
      if ($("aiStatus" + index)) $("aiStatus" + index).textContent = "";
      if ($("aiTotal" + index)) $("aiTotal" + index).textContent = "-";
      if ($("aiCards" + index)) $("aiCards" + index).innerHTML = "";
      continue;
    }
    if (label) label.textContent = seat.type === "human" ? "👤 " + seat.name : "🤖 " + seat.name;
    if (!state) {
      $("aiStatus" + index).textContent = seat.type === "human" ? "参加待ち" : "待機中";
      $("aiTotal" + index).textContent = "-";
      $("aiCards" + index).innerHTML = "";
    }
  }
}

function renderPrivateRoomPanel() {
  const setup = $("privateSetup");
  const lobby = $("privateLobby");
  if (!setup || !lobby) return;
  const inRoom = Boolean(activePrivateRoomCode && privateRoomData);
  setup.style.display = inRoom ? "none" : "block";
  lobby.style.display = inRoom ? "block" : "none";
  const startButton = $("privateStartButton");
  const betButton = $("betCard")?.querySelector(".bet-row button");
  if (!inRoom) {
    if (betButton && privateMode) betButton.disabled = true;
    return;
  }

  $("privateInviteCode").textContent = activePrivateRoomCode;
  const players = Object.values(privateRoomData.players || {}).sort((a, b) => Number(a.joinedAt || 0) - Number(b.joinedAt || 0));
  $("privatePlayerList").innerHTML = players.map((player, index) =>
    `<div class="private-player-item">${player.uid === privateRoomData.hostUid ? "👑" : "👤"} ${escapeHtml(player.name || "参加者")}${index === 0 ? "（ホスト）" : ""}</div>`
  ).join("");

  const state = privateRoomData.state;
  const phase = state?.phase || "lobby";
  const isHost = privateRoomData.hostUid === currentAuthUid();
  const roundNumber = Number(privateRoomData.roundNumber || 0);
  const inRound = phase === "players" || phase === "ai";
  const gameOver = phase === "finished" && roundNumber >= 5;
  const canStart = isHost && !gameOver && (phase === "lobby" || phase === "finished");
  const statusText = gameOver
    ? "🏁 全5ラウンド終了しました！お疲れさまでした。"
    : phase === "players" ? "対戦中：各プレイヤーのターンです"
      : phase === "ai" ? "対戦中：AIが判断しています"
        : phase === "finished" ? `ラウンド終了(${roundNumber}/5)`
          : `${players.length}/5人参加中。AIは${Math.max(0, 5 - players.length)}人です。`;
  $("privateRoomStatus").textContent = statusText;
  if (startButton) {
    startButton.style.display = canStart ? "block" : "none";
    startButton.textContent = phase === "finished" ? `次のラウンドを開始(${roundNumber}/5終了)` : "参加者で開始";
  }
  if (betButton) betButton.disabled = !isHost || inRound || gameOver;
  const leaveButton = $("privateLeaveButton");
  if (leaveButton) leaveButton.style.display = inRound ? "none" : "block";
}

function cleanupPrivateRoom() {
  if (privateRoomUnsubscribe) privateRoomUnsubscribe();
  privateRoomUnsubscribe = null;
  activePrivateRoomCode = null;
  privateRoomData = null;
  privateHostBusy = false;
  privateAiBusy = false;
  privateDeductedRound = null;
  privateSettledRound = null;
  privateRenderedRound = null;
  privateCanPlay = true;
  $("actionCard").style.display = "none";
  $("betCard").style.display = "block";
  renderNormalSeatLabels();
  updatePrivacyUI();
}

function randomPrivateRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
}

function subscribePrivateRoom(code) {
  if (privateRoomUnsubscribe) privateRoomUnsubscribe();
  activePrivateRoomCode = code;
  privateRoomUnsubscribe = onValue(privateRoomRef(code), snapshot => {
    if (!snapshot.exists()) {
      setPrivateRoomMessage("ルームが終了しました。", true);
      cleanupPrivateRoom();
      return;
    }
    privateRoomData = snapshot.val();
    void handlePrivateRoomUpdate();
  }, error => {
    console.error(error);
    setPrivateRoomMessage(`ルーム同期に失敗しました。${error?.code ? ` (${error.code})` : " Firebaseルールを確認してください。"}`, true);
  });
  updatePrivacyUI();
}

function setPrivateRoomMessage(message, error = false) {
  const statuses = [$("privateRoomStatus"), $("privateSetupMessage")].filter(Boolean);
  statuses.forEach(status => {
    status.textContent = message;
    status.style.color = error ? "#c62828" : "#4caf50";
  });
}

window.createPrivateRoom = async function() {
  if (!currentUserName || !currentAuthUid()) {
    setPrivateRoomMessage("ログイン情報を確認できません。ページを再読み込みしてください。", true);
    return;
  }
  const button = $("privateCreateButton");
  if (button) button.disabled = true;
  try {
    let code = randomPrivateRoomCode();
    for (let attempt = 0; attempt < 5; attempt++) {
      const existing = await get(privateRoomRef(code));
      if (!existing.exists()) break;
      code = randomPrivateRoomCode();
    }
    await set(privateRoomRef(code), {
      hostUid: currentAuthUid(),
      hostName: currentUserName,
      createdAt: Date.now(),
      status: "lobby",
      players: {
        [currentAuthUid()]: { uid: currentAuthUid(), name: currentUserName, joinedAt: Date.now() }
      }
    });
    subscribePrivateRoom(code);
  } catch (error) {
    console.error(error);
    setPrivateRoomMessage(`ルーム作成に失敗しました。${error.code ? ` (${error.code})` : ""}`, true);
  } finally {
    if (button) button.disabled = false;
  }
};

window.joinPrivateRoom = async function() {
  if (!currentUserName || !currentAuthUid()) {
    setPrivateRoomMessage("ログイン情報を確認できません。ページを再読み込みしてください。", true);
    return;
  }
  const input = $("privateJoinCode");
  const code = (input?.value || "").trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) {
    updatePrivacyUI();
    setPrivateRoomMessage("6文字の招待コードを入力してください。", true);
    return;
  }
  try {
    const roomSnapshot = await get(privateRoomRef(code));
    if (!roomSnapshot.exists()) throw new Error("room-not-found");
    const room = roomSnapshot.val();
    if (room.state?.phase === "players" || room.state?.phase === "ai") throw new Error("round-started");
    const result = await runTransaction(ref(db, `${PRIVATE_ROOMS_PATH}/${code}/players`), players => {
      const next = players || {};
      if (next[currentAuthUid()]) return next;
      if (Object.keys(next).length >= 5) return;
      next[currentAuthUid()] = { uid: currentAuthUid(), name: currentUserName || "参加者", joinedAt: Date.now() };
      return next;
    });
    if (!result.committed) throw new Error("room-full");
    subscribePrivateRoom(code);
  } catch (error) {
    console.error(error);
    const message = error.message === "room-not-found" ? "そのルームは見つかりません。"
      : error.message === "round-started" ? "そのルームはすでに対戦中です。"
        : error.message === "room-full" ? "満員です。最大5人まで参加できます."
          : `ルーム参加に失敗しました。${error.code ? ` (${error.code})` : " Firebaseルールまたは招待コードを確認してください。"}`;
    updatePrivacyUI();
    setPrivateRoomMessage(message, true);
  }
};

window.leavePrivateRoom = async function() {
  const code = activePrivateRoomCode;
  if (!code) { updatePrivacyUI(); return; }
  try {
    if (privateRoomData?.hostUid === currentAuthUid()) await remove(privateRoomRef(code));
    else await remove(ref(db, `${PRIVATE_ROOMS_PATH}/${code}/players/${currentAuthUid()}`));
  } catch (error) {
    console.error(error);
  } finally {
    cleanupPrivateRoom();
  }
};

window.copyPrivateInviteCode = async function() {
  if (!activePrivateRoomCode) return;
  try {
    await navigator.clipboard.writeText(activePrivateRoomCode);
    setPrivateRoomMessage("招待コードをコピーしました。", false);
  } catch {
    setPrivateRoomMessage(`招待コード：${activePrivateRoomCode}`, false);
  }
};

function getGeminiApiKey() {
  // A deployment may provide the key through a runtime config before this
  // module loads. Otherwise it is entered once and kept in this browser only.
  return String(globalThis.GEMINI_API_KEY || localStorage.getItem(GEMINI_KEY_STORAGE) || "").trim();
}

function updateGeminiStatus(message = "") {
  const status = $("geminiStatus");
  if (!status) return;
  status.textContent = message || (getGeminiApiKey()
    ? "接続の準備ができています。"
    : "APIキー未設定時はルール判定でプレイできます。");
  status.style.color = message?.includes("失敗") ? "#c62828" : "#4caf50";
}

window.saveGeminiApiKey = function() {
  const input = $("geminiApiKey");
  const key = input?.value.trim() || "";
  if (key) localStorage.setItem(GEMINI_KEY_STORAGE, key);
  else localStorage.removeItem(GEMINI_KEY_STORAGE);
  updateGeminiStatus(key ? "APIキーを保存しました。" : "APIキーを削除しました。ルール判定で動作します。");
};

// ===== ドロワー =====
window.setDrawerOpen = function(isOpen) {
  $("drawer").classList.toggle("open", isOpen);
  $("drawerOverlay").classList.toggle("open", isOpen);
};
window.toggleDrawer = function() { setDrawerOpen(!$("drawer").classList.contains("open")); };
window.closeDrawer = function() { setDrawerOpen(false); };

// ===== デッキと手札 =====
function newShuffledDeck() {
  const d = [];
  for (const suit of SUITS) for (const rank of RANKS) d.push({ suit, rank });
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

function drawCard() {
  if (deck.length === 0) deck = newShuffledDeck();
  return deck.pop();
}

function handValue(hand) {
  let total = 0, aces = 0;
  for (const c of hand) {
    if (c.rank === "A") { aces++; total += 11; }
    else if (["J", "Q", "K"].includes(c.rank)) total += 10;
    else total += Number(c.rank);
  }
  while (total > 21 && aces > 0) { total -= 10; aces--; }
  return total;
}

// 勝敗用の点数。21を最高点とし、22以上は0点として比較する。
// handValue()はAIのHIT/STAY判断とバースト判定で使うため、元の合計値を返し続ける。
function handScore(hand) {
  const total = handValue(hand);
  return total > 21 ? 0 : total;
}

function calculatePayout(bet, wins, losses, pushes) {
  const opponentCount = wins + losses + pushes;
  if (!bet || opponentCount !== 4 || losses > 0) return 0;
  if (pushes === 0 && wins === 4) return bet * 4;
  if (pushes === 4) return bet;
  return Math.floor((bet * 4) / (pushes + 1));
}

function isBlackjack(hand) { return hand.length === 2 && handValue(hand) === 21; }

function resetAiPlayers() {
  aiPlayers = AI_PROFILES.map((profile, index) => ({
    ...profile,
    index,
    hand: [],
    lastReason: "",
    finished: false
  }));
}

function cardText(card) { return `${card.rank}${card.suit}`; }

// ===== 描画とアニメーション =====
function renderCard(card, hidden = false, animation = "", delay = 0) {
  if (hidden) return `<div class="card back ${animation}" style="--card-delay:${delay}ms">?</div>`;
  const red = card.suit === "♥" || card.suit === "♦";
  return `<div class="card ${red ? "red" : ""} ${animation}" style="--card-delay:${delay}ms">${card.rank}<span class="card-suit">${card.suit}</span></div>`;
}

function renderHand(hand, hideAll = false, animation = "", initial = false) {
  return hand.map((card, index) => {
    const cardAnimation = initial ? "card-deal" : (animation && index === hand.length - 1 ? animation : "");
    return renderCard(card, hideAll, cardAnimation, initial ? index * 90 : 0);
  }).join("");
}

function renderHands({ hideAiCards = true, initial = false, animatePlayer = "", animateAiIndex = -1 } = {}) {
  $("playerCards").innerHTML = renderHand(playerHand, false, animatePlayer, initial);
  $("playerTotal").textContent = handScore(playerHand);

  aiPlayers.forEach((ai, index) => {
    const animation = index === animateAiIndex ? "card-hit" : "";
    $("aiCards" + index).innerHTML = renderHand(ai.hand, hideAiCards, animation, initial);
    $("aiTotal" + index).textContent = hideAiCards ? "?" : handScore(ai.hand);
  });
}

function setAiStatus(index, message, thinking = false) {
  const seat = $("aiSeat" + index);
  const status = $("aiStatus" + index);
  if (status) status.textContent = message;
  if (seat) seat.classList.toggle("is-thinking", thinking);
  if (seat) seat.classList.toggle("is-done", !thinking && Boolean(message));
}

function showResult(type, text) {
  const banner = $("resultBanner");
  banner.className = "result-banner result-" + type;
  banner.textContent = text;
  banner.style.display = "block";
  requestAnimationFrame(() => banner.classList.add("result-pop"));
}

function setActionButtonsDisabled(disabled) {
  $("actionCard").querySelectorAll("button").forEach(button => { button.disabled = disabled; });
}

// ===== Gemini =====
function parseGeminiDecision(text) {
  const cleaned = String(text || "").replace(/```json|```/gi, "").trim();
  let parsed;
  try { parsed = JSON.parse(cleaned); }
  catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      try { parsed = JSON.parse(match[0]); } catch { /* fallback below */ }
    }
  }
  const action = String(parsed?.action || "").toLowerCase();
  if (action !== "hit" && action !== "stand") throw new Error("Geminiの判定形式が不正です");
  return { action, reason: String(parsed.reason || "手札とバーストリスクを確認しました").slice(0, 70) };
}

function fallbackDecision(ai) {
  const total = handValue(ai.hand);
  const playerTotal = privateMode ? 0 : handValue(playerHand);
  // APIキーなしでも、プレイヤーを上回ることを優先するハード設定。
  if (total < ai.standAt || (playerTotal <= 21 && total <= playerTotal && total < 20)) {
    return { action: "hit", reason: `合計${total}から相手を上回る狙いです` };
  }
  return { action: "stand", reason: `合計${total}でバーストを避けます` };
}

function enforceHardMode(ai, decision) {
  const total = handValue(ai.hand);
  const playerTotal = handValue(playerHand);
  if (total >= 21) return { ...decision, action: "stand" };
  if (total < 17 && decision.action === "stand") {
    return { ...decision, action: "hit", reason: "HARDモードのため17未満ではHITします" };
  }
  if (!privateMode && playerTotal <= 21 && total <= playerTotal && total < 20 && decision.action === "stand") {
    return { ...decision, action: "hit", reason: "相手を上回るためHITします" };
  }
  return decision;
}

async function askGemini(ai) {
  const apiKey = getGeminiApiKey();
  if (!apiKey) return { ...fallbackDecision(ai), source: "rule" };

  const prompt = [
    "あなたはブラックジャックの対戦AIです。次の自分の手札を見て、HITかSTANDを自分で決めてください。",
    `あなたの役割: ${ai.style}`,
    `自分の手札: ${ai.hand.map(cardText).join(", ")}`,
    `自分の合計: ${handValue(ai.hand)}`,
    privateMode
      ? "プレイヤーの現在の合計: 非公開（プライベートモード）"
      : `プレイヤーの現在の合計: ${handValue(playerHand)}`,
    "勝敗は点数が高い方が勝ちです。21が最高点で、22以上は0点として扱います。同点は引き分けです。",
    "これはHARDモードです。プレイヤーに勝つことを最優先にし、合計がプレイヤー以下なら17以上でも必要に応じてHITしてください。ただし21超えは避けてください。",
    "JSONだけで返してください。形式は {\"action\":\"hit\" または \"stand\",\"reason\":\"日本語で短い理由\"} です。",
    "ユーザー名などの個人情報は使わず、手札とゲーム状況だけで判断してください。"
  ].join("\n");

  let lastError;
  for (const model of GEMINI_MODELS) {
    try {
      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: "ブラックジャックの意思決定だけを行うアシスタントです。" }] },
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.45, maxOutputTokens: 120, responseMimeType: "application/json" }
        })
      });
      if (!response.ok) throw new Error(`Gemini API ${response.status}`);
      const data = await response.json();
      const text = data.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("") || "";
      return { ...enforceHardMode(ai, parseGeminiDecision(text)), source: "gemini" };
    } catch (error) {
      lastError = error;
    }
  }

  console.warn("Geminiの判定に失敗したためルール判定へ切り替えます", lastError);
  return { ...fallbackDecision(ai), source: "rule", error: true };
}

// ===== プライベートルーム対戦 =====
function clonePrivateState(state) {
  return JSON.parse(JSON.stringify(state));
}

function privateDeductedStorageKey() {
  return activePrivateRoomCode ? `blackjack_private_deducted_${activePrivateRoomCode}` : "";
}

function privateSettledStorageKey() {
  return activePrivateRoomCode ? `blackjack_private_settled_${activePrivateRoomCode}` : "";
}

async function ensurePrivateBetDeducted(state) {
  if (!state?.roundId) return;
  const storedRound = localStorage.getItem(privateDeductedStorageKey());
  if (privateDeductedRound === state.roundId || storedRound === state.roundId) {
    privateDeductedRound = state.roundId;
    return;
  }
  if (state.phase === "finished") {
    privateCanPlay = false;
    return;
  }
  privateDeductedRound = state.roundId;
  localStorage.setItem(privateDeductedStorageKey(), state.roundId);

  if (privateRoomData?.hostUid === currentAuthUid()) {
    privateCanPlay = true;
    return;
  }
  const accountSnap = await get(ref(db, "accounts/" + currentUserName));
  const account = accountSnap.val();
  const balance = Math.trunc(Number(account?.balance || 0));
  if (balance < Number(state.bet || 0)) {
    privateCanPlay = false;
    setPrivateRoomMessage(`かむが不足しているため、このラウンドには参加できません（所持: ${balance}かむ）`, true);
    return;
  }
  await set(ref(db, "accounts/" + currentUserName + "/balance"), balance - Number(state.bet || 0));
  currentUser.balance = balance - Number(state.bet || 0);
  updateBalanceDisplay();
  privateCanPlay = true;
}

function privateVisibleStatus(seat, state) {
  if (state.phase === "finished") return "ラウンド終了";
  if (seat.type === "human") return "参加者の手番";
  if (state.statuses?.[seat.key] === "thinking") return "AIが思考中…";
  if (state.statuses?.[seat.key] === "bust") return "バースト";
  if (state.statuses?.[seat.key] === "stood") return "STAY";
  return state.phase === "ai" ? "AI対戦中" : "参加中";
}

function renderPrivateGameState(state) {
  if (!state) return;
  const seats = privateRoomSeats();
  const ownKey = currentAuthUid();
  const ownHand = state.hands?.[ownKey] || [];
  const firstRender = privateRenderedRound !== state.roundId;
  privateRenderedRound = state.roundId;
  playerHand = ownHand;
  $("playerCards").innerHTML = renderHand(ownHand, false, "", firstRender);
  $("playerTotal").textContent = handScore(ownHand);

  const others = seats.filter(seat => seat.key !== ownKey);
  others.forEach((seat, index) => {
    if (index >= AI_COUNT) return;
    const hand = state.hands?.[seat.key] || [];
    const hidden = state.phase !== "finished";
    $("aiCards" + index).innerHTML = renderHand(hand, hidden, "", firstRender);
    $("aiTotal" + index).textContent = hidden ? "?" : handScore(hand);
    $("aiStatus" + index).textContent = privateVisibleStatus(seat, state);
  });

  const ownStatus = state.statuses?.[ownKey];
  const canAct = state.phase === "players" && ownStatus === "playing" && privateCanPlay;
  $("actionCard").style.display = canAct ? "block" : "none";
  if (canAct) {
    actionLocked = false;
    setActionButtonsDisabled(false);
    $("actionMsg").textContent = "";
  } else if (state.phase === "players" && ownStatus !== "playing") {
    $("actionMsg").textContent = `現在の状態では操作できません（${ownStatus || "参加者情報を同期中"}）。`;
  } else if (state.phase === "players" && !privateCanPlay) {
    $("actionMsg").textContent = "このラウンドには参加できません。所持金または参加状態を確認してください。";
  }
  $("betCard").style.display = state.phase === "finished" ? "block" : "none";
  renderPrivateRoomSeats(state);
}

async function settlePrivateRound(state) {
  const result = state.results?.[currentAuthUid()];
  if (!result || privateSettledRound === state.roundId) return;
  const storedRound = localStorage.getItem(privateSettledStorageKey());
  if (storedRound === state.roundId) {
    privateSettledRound = state.roundId;
    return;
  }
  privateSettledRound = state.roundId;
  localStorage.setItem(privateSettledStorageKey(), state.roundId);
  if (!privateCanPlay) return;

  const accountSnap = await get(ref(db, "accounts/" + currentUserName));
  const account = accountSnap.val();
  const balance = Math.trunc(Number(account?.balance || 0));
  const payout = Number(result.payout || 0);
  const newBalance = Math.min(10000, balance + payout);
  const profitText = result.profit >= 0 ? `+${result.profit}` : `${result.profit}`;
  const history = [...(account.history || []), `🃏 プライベートブラックジャック ${result.wins}勝 ${result.losses}敗 ${result.pushes}引き分け ${profitText}かむ`].slice(-10);
  if (payout > 0) await set(ref(db, "accounts/" + currentUserName + "/balance"), newBalance);
  await set(ref(db, "accounts/" + currentUserName + "/history"), history);
  currentUser.balance = newBalance;
  currentUser.history = history;
  updateBalanceDisplay();
  showResult(result.outcome === "blackjack" ? "blackjack" : result.profit > 0 ? "win" : result.profit === 0 ? "push" : "lose",
    `${result.wins}勝 ${result.losses}敗 ${result.pushes}引き分け　${result.profit >= 0 ? "利益" : "損失"}: ${profitText}かむ`);
}

function calculatePrivateResults(state, seats) {
  const humanSeats = seats.filter(seat => seat.type === "human");
  const results = {};
  for (const player of humanSeats) {
    const playerHand = state.hands[player.key] || [];
    const playerScore = handScore(playerHand);
    const playerBJ = isBlackjack(playerHand);
    const opponents = seats.filter(seat => seat.key !== player.key);
    let wins = 0;
    let pushes = 0;
    for (const opponent of opponents) {
      const opponentHand = state.hands[opponent.key] || [];
      const opponentScore = handScore(opponentHand);
      if (playerScore > opponentScore) wins++;
      else if (playerScore === opponentScore) pushes++;
    }
    const losses = opponents.length - wins - pushes;
    const payout = calculatePayout(state.bet, wins, losses, pushes);
    const profit = payout - state.bet;
    results[player.key] = {
      wins, losses, pushes, payout, profit,
      outcome: playerBJ && payout > 0 ? "blackjack" : profit > 0 ? "win" : profit === 0 ? "push" : "lose"
    };
  }
  return results;
}

async function runPrivateAiTurns(initialState) {
  let state = clonePrivateState(initialState);
  const seats = privateRoomSeats();
  playerHand = state.hands[privateRoomData.hostUid] || [];
  for (const seat of seats.filter(item => item.type === "ai")) {
    if (state.statuses[seat.key] === "stood" || state.statuses[seat.key] === "bust") continue;
    state.statuses[seat.key] = "thinking";
    await set(privateStateRef(), state);
    const ai = { ...seat.profile, index: seat.aiIndex, hand: state.hands[seat.key] || [] };
    while (handValue(ai.hand) < 21 && ai.hand.length < 9) {
      await wait(260);
      const decision = await askGemini(ai);
      if (decision.action !== "hit") {
        state.statuses[seat.key] = "stood";
        break;
      }
      const card = state.deck.pop();
      if (!card) break;
      ai.hand.push(card);
      state.hands[seat.key] = ai.hand;
      state.statuses[seat.key] = handValue(ai.hand) > 21 ? "bust" : "thinking";
      await set(privateStateRef(), state);
      await wait(430);
      if (handValue(ai.hand) > 21) break;
    }
    if (handValue(ai.hand) === 21 && state.statuses[seat.key] !== "bust") state.statuses[seat.key] = "stood";
    state.hands[seat.key] = ai.hand;
    if (state.statuses[seat.key] === "thinking") state.statuses[seat.key] = "stood";
    await set(privateStateRef(), state);
  }
  state.phase = "finished";
  state.results = calculatePrivateResults(state, seats);
  await set(privateStateRef(), state);
}

async function processPrivateActions(room) {
  if (privateHostBusy || !room?.state || room.state.phase !== "players") return;
  const actions = room.actions || {};
  const next = clonePrivateState(room.state);
  next.processedActions = next.processedActions || {};
  const humanSeats = privateRoomSeats(room).filter(seat => seat.type === "human");
  let changed = false;
  for (const seat of humanSeats) {
    const action = actions[seat.key];
    const previousNonce = Number(next.processedActions?.[seat.key] || 0);
    if (!action || Number(action.nonce || 0) <= previousNonce || next.statuses[seat.key] !== "playing") continue;
    next.processedActions[seat.key] = action.nonce;
    changed = true;
    if (action.action === "hit") {
      const card = next.deck.pop();
      if (card) next.hands[seat.key].push(card);
      if (handValue(next.hands[seat.key]) > 21) next.statuses[seat.key] = "bust";
    } else if (action.action === "stand") {
      next.statuses[seat.key] = "stood";
    }
  }
  if (!changed) return;
  const allHumanDone = humanSeats.every(seat => next.statuses[seat.key] !== "playing");
  if (allHumanDone) next.phase = "ai";
  privateHostBusy = true;
  try {
    await set(privateStateRef(), next);
    if (allHumanDone) {
      privateAiBusy = true;
      await runPrivateAiTurns(next);
      privateAiBusy = false;
    }
  } finally {
    privateHostBusy = false;
  }
}

async function handlePrivateRoomUpdate() {
  if (!privateRoomData) return;
  renderPrivateRoomPanel();
  const state = privateRoomData.state;
  renderPrivateRoomSeats(state || null);
  if (!state) {
    $("actionCard").style.display = "none";
    $("betCard").style.display = "block";
    return;
  }
  await ensurePrivateBetDeducted(state);
  renderPrivateGameState(state);
  if (state.phase === "players" && privateRoomData.hostUid === currentAuthUid()) await processPrivateActions(privateRoomData);
  if (state.phase === "ai" && privateRoomData.hostUid === currentAuthUid() && !privateAiBusy) {
    privateAiBusy = true;
    try { await runPrivateAiTurns(state); } finally { privateAiBusy = false; }
  }
  if (state.phase === "finished") await settlePrivateRound(state);
}

async function startPrivateRound() {
  if (!activePrivateRoomCode || !privateRoomData || privateRoomData.hostUid !== currentAuthUid()) return;
  const state = privateRoomData.state;
  if (state?.phase === "players" || state?.phase === "ai") return;
  const roundNumber = Number(privateRoomData.roundNumber || 0);
  if (roundNumber >= 5) {
    $("betMsg").textContent = "5ラウンド終了しました。新しいルームを作成してください。";
    return;
  }
  const bet = Number($("betAmount").value);
  const msg = $("betMsg");
  msg.style.color = "red";
  msg.textContent = "";
  if (!bet || bet < MIN_BET) { msg.textContent = `最低${MIN_BET}かむから賭けられます`; return; }
  if (bet > MAX_BET) { msg.textContent = `1回のベットは${MAX_BET}かむまでです`; return; }
  const accountSnap = await get(ref(db, "accounts/" + currentUserName));
  const account = accountSnap.val();
  const balance = Math.trunc(Number(account.balance || 0));
  if (balance < bet) { msg.textContent = `かむが不足しています(所持: ${balance}かむ)`; return; }

  const seats = privateRoomSeats();
  const roundDeck = newShuffledDeck();
  const hands = {};
  const statuses = {};
  for (const seat of seats) {
    hands[seat.key] = [roundDeck.pop(), roundDeck.pop()];
    statuses[seat.key] = seat.type === "human" ? "playing" : "waiting";
  }
  const roundId = String(Date.now());
  const nextRoundNumber = roundNumber + 1;
  const nextState = { roundId, phase: "players", bet, deck: roundDeck, hands, statuses, processedActions: {}, results: null, roundNumber: nextRoundNumber };
  await set(ref(db, "accounts/" + currentUserName + "/balance"), balance - bet);
  currentUser.balance = balance - bet;
  privateDeductedRound = roundId;
  privateCanPlay = true;
  localStorage.setItem(privateDeductedStorageKey(), roundId);
  updateBalanceDisplay();
  await update(privateRoomRef(), { status: "playing", state: nextState, actions: {}, roundNumber: nextRoundNumber });
}

async function sendPrivateAction(action) {
  const state = privateRoomData?.state;
  const uid = currentAuthUid();
  if (!activePrivateRoomCode || !state) {
    $("actionMsg").textContent = "ルーム情報を同期中です。少し待ってから再度押してください。";
    return;
  }
  if (state.phase !== "players" || state.statuses?.[uid] !== "playing" || !privateCanPlay) {
    $("actionMsg").textContent = `現在は操作できません（状態: ${state.statuses?.[uid] || "同期中"}）。`;
    return;
  }
  actionLocked = true;
  setActionButtonsDisabled(true);
  let actionFinished = false;
  const actionTimeout = setTimeout(() => {
    if (actionFinished) return;
    actionLocked = false;
    setActionButtonsDisabled(false);
    $("actionMsg").textContent = "操作を送信しましたが、対戦状態の更新を待っています。Firebaseルールとホストの接続を確認してください。";
  }, 5000);
  try {
    await set(ref(db, `${PRIVATE_ROOMS_PATH}/${activePrivateRoomCode}/actions/${uid}`), {
      action,
      nonce: Date.now() + Math.floor(Math.random() * 1000)
    });
    if (privateRoomData?.hostUid === uid) {
      const latestRoom = await get(privateRoomRef());
      if (latestRoom.exists()) await processPrivateActions(latestRoom.val());
    }
    actionFinished = true;
    clearTimeout(actionTimeout);
  } catch (error) {
    actionFinished = true;
    clearTimeout(actionTimeout);
    console.error(error);
    actionLocked = false;
    setActionButtonsDisabled(false);
    const errorCode = error?.code || "unknown-error";
    const errorMessage = String(error?.message || "Firebaseから詳細なエラーが返りませんでした").replace(/\s+/g, " ").slice(0, 180);
    const actionPath = `${PRIVATE_ROOMS_PATH}/${activePrivateRoomCode}/actions/${uid}`;
    console.error("Private action write failed", {
      code: errorCode,
      message: errorMessage,
      path: actionPath,
      databaseURL: firebaseConfig.databaseURL,
      authUid: uid
    });
    $("actionMsg").textContent = `操作を同期できませんでした。${errorCode}: ${errorMessage} 書き込み先: ${actionPath}`;
  }
}

// ===== ラウンド開始 =====
window.startRound = async function() {
  if (privateMode) {
    if (!activePrivateRoomCode || !privateRoomData) {
      $("betMsg").textContent = "先にプライベートルームを作成するか、招待コードで参加してください。";
      return;
    }
    if (privateRoomData.hostUid !== currentAuthUid()) {
      $("betMsg").textContent = "ラウンドを開始できるのはホストです。";
      return;
    }
    await startPrivateRound();
    return;
  }
  if (!roundOver || finishing) return;
  const msg = $("betMsg");
  msg.style.color = "red";
  msg.textContent = "";
  const bet = Number($("betAmount").value);

  if (!bet || bet < MIN_BET) { msg.textContent = `最低${MIN_BET}かむから賭けられます`; return; }
  if (bet > MAX_BET) { msg.textContent = `1回のベットは${MAX_BET}かむまでです`; return; }

  const accSnap = await get(ref(db, "accounts/" + currentUserName));
  const account = accSnap.val();
  const balance = Math.trunc(Number(account.balance || 0));
  if (balance < bet) { msg.textContent = `かむが不足しています(所持: ${balance}かむ)`; return; }

  const startButton = $("betCard").querySelector(".bet-row button");
  if (startButton) startButton.disabled = true;

  await set(ref(db, "accounts/" + currentUserName + "/balance"), balance - bet);
  currentUser.balance = balance - bet;
  updateBalanceDisplay();

  currentBet = bet;
  roundOver = false;
  finishing = false;
  actionLocked = false;
  if (deck.length < 18) deck = newShuffledDeck();
  resetAiPlayers();

  playerHand = [drawCard(), drawCard()];
  aiPlayers.forEach(ai => { ai.hand = [drawCard(), drawCard()]; });
  aiPlayers.forEach((ai, index) => setAiStatus(index, isBlackjack(ai.hand) ? "BLACK JACK" : "待機中"));

  $("resultBanner").style.display = "none";
  $("betCard").style.display = "none";
  $("actionCard").style.display = "block";
  renderHands({ hideAiCards: true, initial: true });
  await wait(760);

  const playerBJ = isBlackjack(playerHand);
  const allAiBJ = aiPlayers.every(ai => isBlackjack(ai.hand));
  if (playerBJ || allAiBJ) await finishRound();
  else setActionButtonsDisabled(false);
};

// ===== プレイヤーの操作 =====
window.playerHit = async function() {
  if (privateMode && activePrivateRoomCode) {
    await sendPrivateAction("hit");
    return;
  }
  if (roundOver || finishing || actionLocked) return;
  actionLocked = true;
  setActionButtonsDisabled(true);
  playerHand.push(drawCard());
  renderHands({ hideAiCards: true, animatePlayer: "card-hit" });
  await wait(470);
  if (handValue(playerHand) > 21) await finishRound();
  else {
    actionLocked = false;
    setActionButtonsDisabled(false);
  }
};

window.playerStand = async function() {
  if (privateMode && activePrivateRoomCode) {
    await sendPrivateAction("stand");
    return;
  }
  if (roundOver || finishing || actionLocked) return;
  actionLocked = true;
  setActionButtonsDisabled(true);
  await finishRound();
};

// ===== AIのターン =====
async function runAiTurn(ai) {
  const index = ai.index;
  if (isBlackjack(ai.hand)) {
    setAiStatus(index, "BLACK JACK！");
    return;
  }

  while (handValue(ai.hand) < 21 && ai.hand.length < 9) {
    setAiStatus(index, "AIが思考中…", true);
    await wait(260);
    const decision = await askGemini(ai);
    ai.lastReason = decision.reason;

    if (decision.action === "hit") {
      setAiStatus(index, "HITを選択");
      ai.hand.push(drawCard());
      renderHands({ hideAiCards: true, animateAiIndex: index });
      await wait(500);
      if (handValue(ai.hand) > 21) {
        setAiStatus(index, "バースト…");
        break;
      }
    } else {
      setAiStatus(index, "STAYを選択");
      break;
    }
  }

  if (handValue(ai.hand) === 21 && !isBlackjack(ai.hand)) setAiStatus(index, "21でSTAY");
  else if (handValue(ai.hand) < 21 && ai.hand.length >= 9) setAiStatus(index, "STAY：カード上限");
  $("aiSeat" + index).classList.remove("is-thinking");
}

// ===== 決着 =====
async function finishRound() {
  if (finishing) return;
  finishing = true;
  roundOver = true;
  actionLocked = true;
  $("actionCard").style.display = "none";

  const playerTotal = handValue(playerHand);
  if (playerTotal > 21) {
    aiPlayers.forEach((ai, index) => setAiStatus(index, "プレイヤーがバーストしたため判定終了"));
  } else {
    for (const ai of aiPlayers) await runAiTurn(ai);
  }

  renderHands({ hideAiCards: false });
  const playerBJ = isBlackjack(playerHand);
  const playerScore = handScore(playerHand);
  const results = aiPlayers.map(ai => {
    const aiScore = handScore(ai.hand);
    let outcome = "lose";
    let payout = 0;
    if (playerScore > aiScore) {
      outcome = playerBJ ? "blackjack" : "win";
      payout = playerBJ ? Math.floor(currentBet * 2.5) : currentBet * 2;
    } else if (playerScore === aiScore) {
      outcome = "push"; payout = currentBet;
    }
    return { ...ai, total: aiScore, outcome, payout };
  });

  const wins = results.filter(result => result.outcome === "win" || result.outcome === "blackjack").length;
  const pushes = results.filter(result => result.outcome === "push").length;
  const losses = results.length - wins - pushes;
  const payout = calculatePayout(currentBet, wins, losses, pushes);
  const profit = payout - currentBet;
  let bannerType = profit > 0 ? "win" : (profit === 0 ? "push" : "lose");
  if (playerBJ && payout > 0) bannerType = "blackjack";
  const detail = `${AI_COUNT}人中 ${wins}勝 ${losses}敗 ${pushes}引き分け`;
  const profitText = profit >= 0 ? `+${profit}` : `${profit}`;
  showResult(bannerType, `${detail}　払戻し: ${payout}かむ　${profit > 0 ? "勝ち" : profit === 0 ? "引き分け" : "負け"} (${profitText}かむ)`);

  const accSnap = await get(ref(db, "accounts/" + currentUserName));
  const account = accSnap.val();
  const balance = Math.trunc(Number(account.balance || 0));
  const newBalance = Math.min(10000, balance + payout);
  const historyLabel = playerBJ && payout > 0
    ? `🃏 ブラックジャック ${detail} BLACK JACK ${profitText}かむ`
    : `🃏 ブラックジャック ${detail} ${profitText}かむ`;
  const newHistory = [...(account.history || []), historyLabel].slice(-10);
  if (payout > 0) await set(ref(db, "accounts/" + currentUserName + "/balance"), newBalance);
  await set(ref(db, "accounts/" + currentUserName + "/history"), newHistory);
  currentUser.balance = newBalance;
  currentUser.history = newHistory;
  updateBalanceDisplay();

  currentBet = 0;
  finishing = false;
  actionLocked = false;
  $("betCard").style.display = "block";
  $("betMsg").textContent = "";
  const startButton = $("betCard").querySelector(".bet-row button");
  if (startButton) startButton.disabled = false;
}

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });

init();
