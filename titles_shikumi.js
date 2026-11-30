import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getDatabase, ref, get, update } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import {
  RARITY_DEFINITIONS,
  TITLE_DEFINITIONS,
  getTitleProgress,
  getTitleStats,
  getUnlockedTitleIds,
  isTitleUnlocked,
  titleBadgeHtml
} from "./titles.js";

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

let currentUserName = null;
let currentUser = null;
let titleExtras = {};

function $(id) { return document.getElementById(id); }
function numberOrZero(value) { return Number.isFinite(Number(value)) ? Number(value) : 0; }

function formatProgress(value, unit) {
  const number = numberOrZero(value);
  const display = Number.isInteger(number) ? number.toLocaleString() : number.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return `${display}${unit || ''}`;
}

async function loadExtras() {
  const [holdingsSnap, companiesSnap, lotterySnap] = await Promise.all([
    get(ref(db, `holdings/${currentUserName}`)),
    get(ref(db, 'companies')),
    get(ref(db, `lottery_logs/${currentUserName}`))
  ]);

  let holdingsValue = 0;
  if (holdingsSnap.exists() && companiesSnap.exists()) {
    const holdings = holdingsSnap.val();
    const companies = companiesSnap.val();
    holdingsValue = Object.entries(holdings).reduce((total, [companyId, shares]) => {
      const company = companies[companyId];
      return total + (company ? numberOrZero(company.price) * numberOrZero(shares) : 0);
    }, 0);
  }

  const lotteryHighPrizeWon = lotterySnap.exists() && Object.values(lotterySnap.val()).some(log => ['1等', '2等'].includes(log.rank));
  titleExtras = { holdingsValue, lotteryHighPrizeWon };
}

async function persistProgress() {
  const previousStats = getTitleStats(currentUser);
  const nextStats = { ...previousStats };
  if (titleExtras.holdingsValue > numberOrZero(previousStats.maxHoldingsValue)) {
    nextStats.maxHoldingsValue = Math.floor(titleExtras.holdingsValue);
  }
  if (titleExtras.lotteryHighPrizeWon) nextStats.lotteryHighPrizeWon = true;

  const nextUser = { ...currentUser, titleStats: nextStats };
  const unlockedTitles = getUnlockedTitleIds(nextUser, titleExtras);
  const statsChanged = JSON.stringify(previousStats) !== JSON.stringify(nextStats);
  const unlockedChanged = JSON.stringify(currentUser.unlockedTitles || []) !== JSON.stringify(unlockedTitles);

  if (statsChanged || unlockedChanged) {
    const updates = {};
    if (statsChanged) updates[`accounts/${currentUserName}/titleStats`] = nextStats;
    if (unlockedChanged) updates[`accounts/${currentUserName}/unlockedTitles`] = unlockedTitles;
    await update(ref(db), updates);
  }

  currentUser = { ...nextUser, unlockedTitles };
}

function renderEquipped() {
  const card = $('equippedCard');
  const badge = titleBadgeHtml(currentUser, titleExtras);
  card.innerHTML = badge
    ? `<div class="title-equipped-label">現在装備中</div><div class="title-equipped-name">${badge}</div><button class="btn-title-clear" onclick="clearEquippedTitle()">装備を外す</button>`
    : `<div class="title-equipped-label">現在装備中</div><div class="title-none">まだ称号を装備していません</div>`;
}

function renderTitles(message = '') {
  const unlockedIds = getUnlockedTitleIds(currentUser, titleExtras);
  $('titleSummary').textContent = `${unlockedIds.length} / ${TITLE_DEFINITIONS.filter(title => title.available).length} 個達成`;
  $('titleMessage').textContent = message;
  $('titleMessage').style.color = message ? '#2e7d32' : '';
  renderEquipped();

  const renderTitleCard = title => {
    const progress = getTitleProgress(title, currentUser, titleExtras);
    const unlocked = isTitleUnlocked(title, currentUser, titleExtras);
    const unavailable = !title.available;
    const equipped = currentUser.equippedTitle === title.id && unlocked;
    const current = numberOrZero(progress.current);
    const target = Math.max(1, numberOrZero(progress.target));
    const percent = Math.min(100, Math.round((current / target) * 100));
    const progressText = unlocked
      ? '達成済み'
      : unavailable
        ? '準備中'
        : `${formatProgress(current, progress.unit)} / ${formatProgress(target, progress.unit)}`;
    const action = unavailable
      ? '<span class="title-coming-soon">今後追加</span>'
      : unlocked
        ? `<button class="title-equip-btn ${equipped ? 'equipped' : ''}" onclick="equipTitle('${title.id}')">${equipped ? '装備中' : 'この称号を装備'}</button>`
        : '<span class="title-locked">🔒 未達成</span>';

    return `<article class="title-card ${unlocked ? 'unlocked' : ''} ${unavailable ? 'unavailable' : ''}">
      <div class="title-card-top">
        <div class="title-icon">${title.icon}</div>
        <div class="title-card-name-wrap">
          <div class="title-genre">${title.genre}</div>
          <div class="title-name">${title.name}</div>
        </div>
        <div class="title-status">${progressText}</div>
      </div>
      <div class="title-condition">${title.condition}</div>
      <div class="title-progress-track"><div class="title-progress-bar" style="width:${unlocked ? 100 : percent}%;"></div></div>
      <div class="title-progress-row"><span>${progress.detail || ''}</span><span>${unlocked ? '✓' : `${percent}%`}</span></div>
      <div class="title-card-action">${action}</div>
    </article>`;
  };

  $('titleList').innerHTML = RARITY_DEFINITIONS.map(rarity => {
    const titles = TITLE_DEFINITIONS.filter(title => title.rarity === rarity.id);
    if (!titles.length) return '';
    const unlockedCount = titles.filter(title => isTitleUnlocked(title, currentUser, titleExtras)).length;
    return `<section class="title-rarity-group">
      <div class="title-rarity-heading">
        <span class="title-rarity-chip rarity-${rarity.id}">${rarity.id}</span>
        <span class="title-rarity-label">${rarity.label}</span>
        <span class="title-rarity-count">${unlockedCount} / ${titles.length}達成</span>
      </div>
      ${titles.map(renderTitleCard).join('')}
    </section>`;
  }).join('');
}

window.equipTitle = async function(titleId) {
  if (!isTitleUnlocked(titleId, currentUser, titleExtras)) {
    $('titleMessage').textContent = 'その称号はまだ取得していません';
    $('titleMessage').style.color = '#c62828';
    return;
  }
  try {
    await update(ref(db, `accounts/${currentUserName}`), { equippedTitle: titleId });
    currentUser.equippedTitle = titleId;
    renderTitles('称号を装備しました');
  } catch {
    $('titleMessage').textContent = '称号の装備に失敗しました';
    $('titleMessage').style.color = '#c62828';
  }
};

window.clearEquippedTitle = async function() {
  try {
    await update(ref(db, `accounts/${currentUserName}`), { equippedTitle: null });
    currentUser.equippedTitle = null;
    renderTitles('称号を外しました');
  } catch {
    $('titleMessage').textContent = '称号を外せませんでした';
    $('titleMessage').style.color = '#c62828';
  }
};

function setDrawerOpen(isOpen) {
  $('drawer').classList.toggle('open', isOpen);
  $('drawerOverlay').classList.toggle('open', isOpen);
}
window.toggleDrawer = () => setDrawerOpen(!$('drawer').classList.contains('open'));
window.closeDrawer = () => setDrawerOpen(false);

async function init() {
  try {
    await signInAnonymously(auth);
    currentUserName = localStorage.getItem('shimupay_user');
    if (!currentUserName) throw new Error('not logged in');
    const snap = await get(ref(db, `accounts/${currentUserName}`));
    if (!snap.exists()) throw new Error('account not found');
    currentUser = snap.val();
    await loadExtras();
    await persistProgress();
    $('restoreLoading').style.display = 'none';
    $('mainContent').style.display = 'block';
    renderTitles();
  } catch (error) {
    console.error(error);
    localStorage.removeItem('shimupay_user');
    $('restoreLoading').style.display = 'none';
    $('notLoggedIn').style.display = 'block';
  }
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
init();
