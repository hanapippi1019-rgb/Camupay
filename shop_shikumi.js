import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getDatabase, ref, get, set, update, remove, push } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { addMonthlySpending } from "./titles.js";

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

const ADMIN_NAMES = ['はなぴっぴ', 'は'];

let currentUserName = null;
let currentUser = null;
let pendingBuyId = null;

const restoreLoading = document.getElementById('restoreLoading');
const mainContent = document.getElementById('mainContent');
const notLoggedIn = document.getElementById('notLoggedIn');

function isVip(user) {
  if (!user) return false;
  if (user.premiumExpireAt) return user.premiumExpireAt > Date.now();
  return ['1month', '3month', '12month'].includes(user.premiumType) || user.isPremium === true || user.vip === true;
}

window.shopIsVip = () => isVip(currentUser);

async function init() {
  try {
    try { await signInAnonymously(auth); } catch {}

    currentUserName = localStorage.getItem('shimupay_user');
    if (!currentUserName) {
      notLoggedIn.style.display = 'block';
      return;
    }

    const snap = await get(ref(db, 'accounts/' + currentUserName));
    if (!snap.exists()) {
      localStorage.removeItem('shimupay_user');
      notLoggedIn.style.display = 'block';
      return;
    }

    currentUser = snap.val();
    const userNameElement = document.getElementById('userName');
    const userBalanceElement = document.getElementById('userBalance');
    if (userNameElement) userNameElement.textContent = currentUserName;
    if (userBalanceElement) userBalanceElement.textContent = currentUser.balance || 0;

    mainContent.style.display = 'block';
    loadMarket();
  } catch (error) {
    console.error('ショップ画面の読み込みエラー:', error);
    const stateMessage = document.getElementById('loginStateMessage');
    if (stateMessage) {
      stateMessage.textContent = 'ショップ画面の読み込みに失敗しました。ページを再読み込みしてください';
      stateMessage.style.color = '#c62828';
    }
    notLoggedIn.style.display = 'block';
  } finally {
    restoreLoading.style.display = 'none';
  }
}

// ===== タブ切り替え =====
window.showTab = function(tab) {
  ['market','sell','mine'].forEach(t => {
    document.getElementById(`tab-${t}`).style.display = t === tab ? 'block' : 'none';
    const tabButton = document.getElementById(`tab${t.charAt(0).toUpperCase()+t.slice(1)}`);
    tabButton.classList.toggle('active', t === tab);
    tabButton.style.setProperty('color', t === tab ? '#ffffff' : '#222222', 'important');
  });
  if (tab === 'mine') loadMyItems();
  if (tab === 'market') loadMarket();
};

// ===== マーケット読み込み =====
async function loadMarket() {
  const div = document.getElementById('itemList');
  div.innerHTML = '<p class="empty-state">読み込み中...</p>';

  const snap = await get(ref(db, 'shop_items')).catch(error => {
    console.error('ショップ商品の読み込みエラー:', error);
    div.innerHTML = '<p class="empty-state">商品を読み込めませんでした</p>';
    return null;
  });
  if (!snap) return;
  if (!snap.exists()) {
    div.innerHTML = '<p class="empty-state">出品されている商品はありません</p>';
    return;
  }

  const items = snap.val();
  const sorted = Object.entries(items)
    .filter(([, item]) => item.stock > 0)
    .sort((a, b) => b[1].createdAt - a[1].createdAt);

  if (!sorted.length) {
    div.innerHTML = '<p class="empty-state">出品されている商品はありません</p>';
    return;
  }

  div.innerHTML = sorted.map(([id, item]) => renderItemCard(id, item, false)).join('');
}

// ===== 自分の出品 =====
async function loadMyItems() {
  const div = document.getElementById('myItemList');
  div.innerHTML = '<p class="empty-state">読み込み中...</p>';

  const snap = await get(ref(db, 'shop_items')).catch(error => {
    console.error('出品商品の読み込みエラー:', error);
    div.innerHTML = '<p class="empty-state">出品商品を読み込めませんでした</p>';
    return null;
  });
  if (!snap) return;
  if (!snap.exists()) {
    div.innerHTML = '<p class="empty-state">出品している商品はありません</p>';
    return;
  }

  const items = snap.val();
  const mine = Object.entries(items).filter(([, item]) => item.seller === currentUserName);

  if (!mine.length) {
    div.innerHTML = '<p class="empty-state">出品している商品はありません</p>';
    return;
  }

  div.innerHTML = mine.map(([id, item]) => renderItemCard(id, item, true)).join('');
}

// ===== カードHTML =====
function renderItemCard(id, item, showDelete) {
  const isSoldOut = item.stock <= 0;
  const isLow = item.stock > 0 && item.stock <= 3;
  const isMine = item.seller === currentUserName;
  const isAdmin = ADMIN_NAMES.includes(currentUserName);
  const canDelete = isMine || isAdmin;

  const stockClass = isSoldOut ? 'sold-out' : isLow ? 'low' : '';
  const stockText = isSoldOut ? '売り切れ' : `残り ${item.stock} 個`;

  return `
    <div class="item-card">
      <div class="item-card-top">
        <div>
          <div class="item-name">${item.name}</div>
          <div class="item-seller">出品者: ${item.seller}</div>
        </div>
        <div class="item-price">${item.price} <span>かむ</span></div>
      </div>
      <div class="item-desc">${item.desc || '説明なし'}</div>
      <div class="item-stock ${stockClass}">${stockText}</div>
      <div class="item-actions">
        ${!isSoldOut && !isMine ? `<button class="btn-buy" onclick="openBuyModal('${id}')">購入する</button>` : ''}
        ${isSoldOut ? `<button class="btn-buy" disabled>売り切れ</button>` : ''}
        ${isMine && !isSoldOut ? `<button class="btn-buy" disabled style="opacity:0.4;">自分の出品</button>` : ''}
        ${canDelete ? `<button class="btn-delete-sm" onclick="deleteItem('${id}')">削除</button>` : ''}
      </div>
    </div>`;
}

// ===== 出品する =====
window.listItem = async function() {
  const msg = document.getElementById('sellMsg');
  const name = document.getElementById('itemName').value.trim();
  const desc = document.getElementById('itemDesc').value.trim();
  const price = parseInt(document.getElementById('itemPrice').value);
  const stock = parseInt(document.getElementById('itemStock').value);

  if (!name || !price || !stock || price < 1 || stock < 1) {
    msg.style.color = 'red';
    msg.textContent = '全て入力してください';
    return;
  }
  if (price > 10000) {
    msg.style.color = 'red';
    msg.textContent = '価格は10000かむ以下にしてください';
    return;
  }
  if (stock > 999) {
    msg.style.color = 'red';
    msg.textContent = '在庫は999個以下にしてください';
    return;
  }

  try {
    await push(ref(db, 'shop_items'), {
      name, desc, price, stock,
      seller: currentUserName,
      createdAt: Date.now()
    });

    msg.style.color = 'green';
    msg.textContent = '出品しました！';
    document.getElementById('itemName').value = '';
    document.getElementById('itemDesc').value = '';
    document.getElementById('itemPrice').value = '';
    document.getElementById('itemStock').value = '';
  } catch (e) {
    msg.style.color = 'red';
    msg.textContent = '出品に失敗しました：' + (e.message || e);
  }
};

// ===== 購入モーダル =====
window.openBuyModal = async function(itemId) {
  const snap = await get(ref(db, 'shop_items/' + itemId));
  if (!snap.exists()) return;
  const item = snap.val();

  pendingBuyId = itemId;
  document.getElementById('buyModalTitle').textContent = item.name;
  document.getElementById('buyModalInfo').innerHTML = `
    <b>${item.price} かむ</b> で購入しますか？<br>
    出品者: ${item.seller}<br>
    残り在庫: ${item.stock} 個<br><br>
    現在の残高: ${currentUser.balance || 0} かむ<br>
    購入後: ${(currentUser.balance || 0) - item.price} かむ
  `;
  document.getElementById('buyMsg').textContent = '';
  document.getElementById('buyModal').classList.add('open');
};

window.closeBuyModal = function() {
  document.getElementById('buyModal').classList.remove('open');
  pendingBuyId = null;
};

window.confirmBuy = async function() {
  const msg = document.getElementById('buyMsg');
  const btn = document.getElementById('buyConfirmBtn');
  if (!pendingBuyId) return;

  btn.disabled = true;

  try {
    const itemSnap = await get(ref(db, 'shop_items/' + pendingBuyId));
    if (!itemSnap.exists()) { msg.textContent = '商品が見つかりません'; btn.disabled = false; return; }
    const item = itemSnap.val();

    if (item.stock <= 0) { msg.textContent = '売り切れです'; btn.disabled = false; return; }
    if ((currentUser.balance || 0) < item.price) { msg.textContent = '残高が不足しています'; btn.disabled = false; return; }

    // 売り手の残高取得
    const sellerSnap = await get(ref(db, 'accounts/' + item.seller));
    if (!sellerSnap.exists()) { msg.textContent = '出品者が見つかりません'; btn.disabled = false; return; }
    const seller = sellerSnap.val();

    const newBuyerBalance = (currentUser.balance || 0) - item.price;
    const newSellerBalance = (seller.balance || 0) + item.price;
    const newStock = item.stock - 1;

    const buyerHistory = [...(currentUser.history || []), `🛍️ ${item.name} を購入 -${item.price}かむ`].slice(-10);
    const sellerHistory = [...(seller.history || []), `💰 ${item.name} が売れた +${item.price}かむ（${currentUserName}）`].slice(-10);
    const buyerTitleStats = addMonthlySpending(currentUser, item.price);

    const updates = {};
    updates[`accounts/${currentUserName}/balance`] = newBuyerBalance;
    updates[`accounts/${currentUserName}/history`] = buyerHistory;
    updates[`accounts/${currentUserName}/titleStats`] = buyerTitleStats;
    updates[`accounts/${item.seller}/balance`] = newSellerBalance;
    updates[`accounts/${item.seller}/history`] = sellerHistory;
    updates[`shop_items/${pendingBuyId}/stock`] = newStock;

    await update(ref(db), updates);

    currentUser.balance = newBuyerBalance;
    currentUser.history = buyerHistory;
    currentUser.titleStats = buyerTitleStats;
    document.getElementById('userBalance').textContent = newBuyerBalance;

    closeBuyModal();
    loadMarket();
    msg.style.color = 'green';
    document.getElementById('buyMsg').textContent = '';
    alert(`${item.name} を購入しました！出品者（${item.seller}）から受け取ってください。`);
  } catch (e) {
    msg.style.color = 'red';
    msg.textContent = '購入に失敗しました：' + (e.message || e);
  } finally {
    btn.disabled = false;
  }
};

// ===== 商品削除 =====
window.deleteItem = async function(itemId) {
  if (!confirm('この商品を削除しますか？')) return;
  try {
    await remove(ref(db, 'shop_items/' + itemId));
    loadMarket();
    loadMyItems();
  } catch (e) {
    alert('削除に失敗しました：' + (e.message || e));
  }
};

// ===== ドロワー =====
function setDrawerOpen(isOpen) {
  document.getElementById('drawer').classList.toggle('open', isOpen);
  document.getElementById('drawerOverlay').classList.toggle('open', isOpen);
}
window.toggleDrawer = () => setDrawerOpen(!document.getElementById('drawer').classList.contains('open'));
window.closeDrawer = () => setDrawerOpen(false);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');

init();
