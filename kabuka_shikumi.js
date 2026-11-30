import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getDatabase, ref, get, set, onValue } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { addDailyTrade, addMonthlySpending } from "./titles.js";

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

const EXCHANGE_RATE = 10000; // 1かむ = 10000円
const LOT_SIZE = 100; // 売買は100株単位

let serverTimeOffset = 0;

function isMarketOpen() {
  const utcMs = Date.now() + serverTimeOffset;
  const jst = new Date(utcMs + 9 * 60 * 60 * 1000); // JSTはUTC+9
  const day = jst.getUTCDay(); // 0=日, 6=土
  if (day === 0 || day === 6) return false;
  const totalMin = jst.getUTCHours() * 60 + jst.getUTCMinutes();
  return totalMin >= 9 * 60 && totalMin <= 15 * 60 + 30; // 平日9:00〜15:30
}

let currentUser = null, currentUserName = null;
let latestCompanies = {};
let latestHoldingCosts = {};
let tradeCompanyId = null, tradeType = null;

function esc(s){return String(s||'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));}
function $(id){return document.getElementById(id);}

async function dbGet(path) {
  return await get(ref(db, path));
}
async function dbSet(path, value) {
  return await set(ref(db, path), value);
}

window.setDrawerOpen = function(isOpen) {
  $('drawer').classList.toggle('open', isOpen);
  $('drawerOverlay').classList.toggle('open', isOpen);
};
window.toggleDrawer = function() { setDrawerOpen(!$('drawer').classList.contains('open')); };
window.closeDrawer = function() { setDrawerOpen(false); };

// ===== 初期化 =====
async function init() {
  try {
    await signInAnonymously(auth);
    const saved = localStorage.getItem('shimupay_user');
    if (!saved) { showNotLoggedIn(); return; }
    const snap = await dbGet('accounts/' + saved);
    if (!snap.exists()) { showNotLoggedIn(); return; }
    currentUser = snap.val();
    currentUserName = saved;

    if (currentUser.yen === undefined) {
      currentUser.yen = 0;
      await dbSet('accounts/' + currentUserName + '/yen', 0);
    }

    $('restoreLoading').style.display = 'none';
    $('mainContent').style.display = 'block';
    updateWalletDisplay();

    onValue(ref(db, '.info/serverTimeOffset'), snap => {
      serverTimeOffset = snap.val() || 0;
      loadMarket();
    });
    loadHoldings();
  } catch (e) {
    console.error(e);
    showNotLoggedIn();
  }
}

function showNotLoggedIn() {
  $('restoreLoading').style.display = 'none';
  $('notLoggedIn').style.display = 'block';
}

function updateWalletDisplay() {
  const kamu = Math.trunc(Number(currentUser?.balance || 0));
  const yen = Math.trunc(Number(currentUser?.yen || 0));
  if ($('userName')) $('userName').textContent = currentUserName || '-';
  if ($('userBalance')) $('userBalance').textContent = kamu;
  if ($('userYen')) $('userYen').textContent = yen;
  if ($('walletKamu')) $('walletKamu').textContent = kamu;
  if ($('walletYen')) $('walletYen').textContent = yen;
}

// ===== タブ =====
window.showTab = function(tab) {
  ['market', 'exchange', 'holdings'].forEach(t => {
    $('tab-' + t).style.display = t === tab ? 'block' : 'none';
  });
  document.querySelectorAll('.tab-btn').forEach((btn, i) => {
    const isActive = ['market', 'exchange', 'holdings'][i] === tab;
    btn.classList.toggle('active', isActive);
    btn.style.setProperty('color', isActive ? '#ffffff' : '#222222', 'important');
  });
  if (tab === 'holdings') loadHoldings();
};

// ===== ミニチャート描画 =====
function renderMiniChart(container, history, currentPrice) {
  const prices = [...(history || []).slice(-8), currentPrice];
  if (prices.length < 2) { container.innerHTML = ''; return; }
  const max = Math.max(...prices), min = Math.min(...prices);
  const range = max - min || 1;
  const points = prices.map((p, i) => {
    const x = (i / (prices.length - 1)) * 100;
    const y = 90 - ((p - min) / range) * 80;
    return `${x},${y}`;
  }).join(' ');
  const trend = prices[prices.length - 1] > prices[0] ? 'up' : prices[prices.length - 1] < prices[0] ? 'down' : 'same';
  container.innerHTML = `
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" class="mini-line-chart ${trend}">
      <polyline points="${points}" />
      ${prices.map((p, i) => {
        const x = (i / (prices.length - 1)) * 100;
        const y = 90 - ((p - min) / range) * 80;
        return `<circle cx="${x}" cy="${y}" r="2.5" />`;
      }).join('')}
    </svg>`;
}

// ===== 市場 =====
function loadMarket() {
  onValue(ref(db, 'companies'), snap => {
    const list = $('companyList');
    if (!snap.exists()) { list.innerHTML = '<p class="empty-state">企業データがまだありません</p>'; return; }
    latestCompanies = snap.val();
    const open = isMarketOpen();

    const banner = open ? '' : `<div class="notice" style="background:#fff3e0;border-left:3px solid #fb8c00;padding:10px 14px;border-radius:8px;font-size:0.85em;color:#e65100;margin-bottom:12px;">🕒 市場は今閉まっています(平日9:00〜15:30のみ売買できます)。表示中の価格は直近の終値です。</div>`;

    const cards = Object.entries(latestCompanies).map(([id, c]) => {
      const price = Math.round(Number(c.price || 0));
      const updated = c.updatedAt ? new Date(c.updatedAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-';
      return `
        <div class="company-card">
          <div class="company-card-top">
            <div>
              <div class="company-card-name">🏢 ${esc(c.name || id)}</div>
              <div class="company-card-updated">更新: ${updated}</div>
            </div>
            <div class="company-card-price">${price.toLocaleString()}<span> 円/株</span></div>
          </div>
          <div class="mini-chart" id="mini-${id}"></div>
          <div class="company-card-actions">
            <button class="btn-sm btn-blue" ${open ? '' : 'disabled'} onclick="openTrade('${id}','buy')">📈 買う</button>
            <button class="btn-sm btn-red-s" ${open ? '' : 'disabled'} onclick="openTrade('${id}','sell')">📉 売る</button>
          </div>
        </div>`;
    }).join('');

    list.innerHTML = banner + cards;

    Object.entries(latestCompanies).forEach(([id, c]) => {
      const el = $('mini-' + id);
      if (el) renderMiniChart(el, c.priceHistory || [], Math.round(Number(c.price || 0)));
    });
    if ($('tab-holdings')?.style.display !== 'none') loadHoldings();
  });
}

// ===== 売買モーダル =====
window.openTrade = function(companyId, type) {
  if (!isMarketOpen()) { alert('市場は今閉まっています(平日9:00〜15:30のみ売買できます)'); return; }
  const c = latestCompanies[companyId];
  if (!c) return;
  tradeCompanyId = companyId; tradeType = type;
  const price = Math.round(Number(c.price || 0));
  $('tradeTitle').textContent = type === 'buy' ? `📈 ${c.name} の株を買う` : `📉 ${c.name} の株を売る`;
  $('tradeInfo').innerHTML = `現在の株価: <strong>${price.toLocaleString()} 円/株</strong>（${LOT_SIZE}株単位で取引されます）` +
    (type === 'buy' ? `<br>あなたの円: ${Math.trunc(currentUser.yen || 0).toLocaleString()} 円`
                    : `<br>保有株数を確認してから売却されます`);
  $('tradeAmount').value = LOT_SIZE;
  $('tradeCost').textContent = '';
  $('tradeMsg').textContent = '';
  $('tradeConfirmBtn').textContent = type === 'buy' ? '購入する' : '売却する';
  $('tradeConfirmBtn').onclick = async function() {
    this.disabled = true;
    try { await executeTrade(); }
    catch (e) { console.error(e); $('tradeMsg').textContent = 'エラーが発生しました'; }
    finally { this.disabled = false; }
  };
  $('tradeModal').classList.add('open');
};

window.closeModal = function() { $('tradeModal').classList.remove('open'); };

$('tradeAmount').addEventListener('input', function() {
  const amount = Number(this.value);
  const c = latestCompanies[tradeCompanyId];
  if (!amount || amount < 1 || !c) { $('tradeCost').textContent = ''; return; }
  const price = Math.round(Number(c.price || 0));
  const total = price * amount;
  $('tradeCost').textContent = tradeType === 'buy'
    ? `合計: ${total.toLocaleString()} 円が必要`
    : `受け取り額: ${total.toLocaleString()} 円`;
});

async function executeTrade() {
  const msg = $('tradeMsg'); msg.style.color = 'red';
  if (!isMarketOpen()) { msg.textContent = '市場は今閉まっています'; return; }
  const amount = Number($('tradeAmount').value);
  if (!amount || amount < 1) { msg.textContent = '株数を入力してください'; return; }
  if (amount % LOT_SIZE !== 0) { msg.textContent = `${LOT_SIZE}株単位で入力してください(例: ${LOT_SIZE}, ${LOT_SIZE * 2})`; return; }

  const c = latestCompanies[tradeCompanyId];
  if (!c) { msg.textContent = '企業が見つかりません'; return; }
  const price = Math.round(Number(c.price || 0));
  const total = price * amount;

  const accSnap = await dbGet('accounts/' + currentUserName);
  const account = accSnap.val();
  const yen = Math.trunc(Number(account.yen || 0));

  if (tradeType === 'buy') {
    if (yen < total) { msg.textContent = `円が不足しています(必要: ${total.toLocaleString()}円 / 所持: ${yen.toLocaleString()}円)`; return; }

    const holdSnap = await dbGet('holdings/' + currentUserName + '/' + tradeCompanyId);
    const held = Number(holdSnap.exists() ? holdSnap.val() : 0);
    const costSnap = await dbGet('holdingCosts/' + currentUserName + '/' + tradeCompanyId);
    const invested = Number(costSnap.exists() ? costSnap.val() : 0);

    const newYen = yen - total;
    const newHist = [...(account.history || []), `📈 ${c.name} 株 ${amount}株 購入 -${total}円`].slice(-10);
    const tradeAt = Date.now();
    const titleStats = addDailyTrade(
      { ...account, titleStats: addMonthlySpending(account, total / EXCHANGE_RATE, tradeAt) },
      tradeAt
    );
    await dbSet('accounts/' + currentUserName + '/yen', newYen);
    await dbSet('accounts/' + currentUserName + '/history', newHist);
    await dbSet('accounts/' + currentUserName + '/titleStats', titleStats);
    await dbSet('holdings/' + currentUserName + '/' + tradeCompanyId, held + amount);
    await dbSet('holdingCosts/' + currentUserName + '/' + tradeCompanyId, invested + total);

    currentUser.yen = newYen; currentUser.history = newHist; currentUser.titleStats = titleStats;
    updateWalletDisplay();
    msg.style.color = 'green'; msg.textContent = `${amount}株を購入しました！`;
  } else {
    const holdSnap = await dbGet('holdings/' + currentUserName + '/' + tradeCompanyId);
    const held = Number(holdSnap.exists() ? holdSnap.val() : 0);
    if (held < amount) { msg.textContent = `保有株が不足しています(保有: ${held}株)`; return; }
    const costSnap = await dbGet('holdingCosts/' + currentUserName + '/' + tradeCompanyId);
    const invested = Number(costSnap.exists() ? costSnap.val() : 0);
    const allocatedCost = invested > 0 ? Math.round(invested * amount / held) : 0;
    const profit = invested > 0 ? total - allocatedCost : null;

    const newYen = yen + total;
    const newHist = [...(account.history || []), `📉 ${c.name} 株 ${amount}株 売却 +${total}円`].slice(-10);
    const titleStats = addDailyTrade(account);
    await dbSet('accounts/' + currentUserName + '/yen', newYen);
    await dbSet('accounts/' + currentUserName + '/history', newHist);
    await dbSet('accounts/' + currentUserName + '/titleStats', titleStats);
    await dbSet('holdings/' + currentUserName + '/' + tradeCompanyId, held - amount);
    if (invested > 0) {
      await dbSet('holdingCosts/' + currentUserName + '/' + tradeCompanyId, Math.max(0, invested - allocatedCost));
    }

    currentUser.yen = newYen; currentUser.history = newHist; currentUser.titleStats = titleStats;
    updateWalletDisplay();
    msg.style.color = 'green';
    msg.textContent = `${amount}株を売却しました！+${total.toLocaleString()}円` +
      (profit === null ? '' : `（損益 ${profit >= 0 ? '+' : ''}${profit.toLocaleString()}円）`);
  }

  setTimeout(() => { closeModal(); loadHoldings(); }, 1200);
}

// ===== 換金所 =====
window.exchangeToYen = async function() {
  const msg = $('toYenMsg'); msg.style.color = 'red';
  const amount = Number($('toYenAmount').value);
  if (!amount || amount < 1) { msg.textContent = 'かむの数を入力してください'; return; }

  const accSnap = await dbGet('accounts/' + currentUserName);
  const account = accSnap.val();
  const kamu = Math.trunc(Number(account.balance || 0));
  if (kamu < amount) { msg.textContent = `かむが不足しています(所持: ${kamu}かむ)`; return; }

  const newKamu = kamu - amount;
  const newYen = Math.trunc(Number(account.yen || 0)) + amount * EXCHANGE_RATE;
  const newHist = [...(account.history || []), `💱 両替 -${amount}かむ → +${amount * EXCHANGE_RATE}円`].slice(-10);

  await dbSet('accounts/' + currentUserName + '/balance', newKamu);
  await dbSet('accounts/' + currentUserName + '/yen', newYen);
  await dbSet('accounts/' + currentUserName + '/history', newHist);

  currentUser.balance = newKamu; currentUser.yen = newYen; currentUser.history = newHist;
  updateWalletDisplay();
  $('toYenAmount').value = '';
  msg.style.color = 'green'; msg.textContent = `${amount}かむ → ${(amount * EXCHANGE_RATE).toLocaleString()}円に両替しました`;
};

window.exchangeToKamu = async function() {
  const msg = $('toKamuMsg'); msg.style.color = 'red';
  const amount = Number($('toKamuAmount').value);
  if (!amount || amount < 1) { msg.textContent = '円の額を入力してください'; return; }

  const accSnap = await dbGet('accounts/' + currentUserName);
  const account = accSnap.val();
  const yen = Math.trunc(Number(account.yen || 0));
  if (yen < amount) { msg.textContent = `円が不足しています(所持: ${yen.toLocaleString()}円)`; return; }

  const gainedKamu = Math.floor(amount / EXCHANGE_RATE);
  if (gainedKamu < 1) { msg.textContent = `${EXCHANGE_RATE}円未満はかむに両替できません`; return; }
  const usedYen = gainedKamu * EXCHANGE_RATE;

  const newYen = yen - usedYen;
  const newKamu = Math.trunc(Number(account.balance || 0)) + gainedKamu;
  const newHist = [...(account.history || []), `💱 両替 -${usedYen}円 → +${gainedKamu}かむ`].slice(-10);

  await dbSet('accounts/' + currentUserName + '/balance', newKamu);
  await dbSet('accounts/' + currentUserName + '/yen', newYen);
  await dbSet('accounts/' + currentUserName + '/history', newHist);

  currentUser.balance = newKamu; currentUser.yen = newYen; currentUser.history = newHist;
  updateWalletDisplay();
  $('toKamuAmount').value = '';
  msg.style.color = 'green'; msg.textContent = `${usedYen.toLocaleString()}円 → ${gainedKamu}かむに両替しました`;
};

// ===== 保有株 =====
async function loadHoldings() {
  const list = $('holdingsList');
  const snap = await dbGet('holdings/' + currentUserName);
  const costSnap = await dbGet('holdingCosts/' + currentUserName);
  latestHoldingCosts = costSnap.exists() ? (costSnap.val() || {}) : {};
  if (!snap.exists()) { list.innerHTML = '<p class="empty-state">保有している株はありません</p>'; return; }
  const holdings = snap.val();
  const rows = Object.entries(holdings).map(([id, shares]) => {
    const c = latestCompanies[id];
    const sharesNum = Number(shares || 0);
    if (!c || sharesNum <= 0) return '';
    const price = Math.round(Number(c.price || 0));
    const val = price * sharesNum;
    const invested = Number(latestHoldingCosts[id] || 0);
    const profit = invested > 0 ? val - invested : null;
    const profitHTML = profit === null
      ? '<div class="holding-profit unknown">購入履歴がないため損益判定不可</div>'
      : `<div class="holding-profit ${profit >= 0 ? 'positive' : 'negative'}">今売ると ${profit >= 0 ? '+' : ''}${profit.toLocaleString()}円</div>`;
    return `<div class="holding-row">
      <div class="holding-info">
        <div class="holding-name">🏢 ${esc(c.name || id)}</div>
        <div class="holding-detail">${sharesNum}株 × ${price.toLocaleString()}円/株</div>
        ${profitHTML}
      </div>
      <div class="holding-val">${val.toLocaleString()}円</div>
    </div>`;
  }).join('');
  list.innerHTML = rows || '<p class="empty-state">保有している株はありません</p>';
}

init();
