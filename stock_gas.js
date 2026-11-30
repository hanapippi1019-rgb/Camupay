// ===================================================
// かむ株式市場 - Google Apps Script
// 10分ごとの株価変動 + 月次給料自動支払い
// ===================================================

const FIREBASE_URL = "https://simu-bank-default-rtdb.firebaseio.com";

// ===== Firebaseからデータ取得 =====
function firebaseGet(path) {
  const url = `${FIREBASE_URL}/${path}.json`;
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  console.log('firebaseGet', url, res.getResponseCode(), res.getContentText());
  try {
    return JSON.parse(res.getContentText());
  } catch (e) {
    console.error('firebaseGet JSON parse error', e);
    return null;
  }
}

// ===== Firebaseにデータ書き込み =====
function firebaseSet(path, data) {
  const url = `${FIREBASE_URL}/${path}.json`;
  const res = UrlFetchApp.fetch(url, {
    method: 'PUT',
    contentType: 'application/json',
    payload: JSON.stringify(data),
    muteHttpExceptions: true
  });
  console.log('firebaseSet', url, res.getResponseCode(), res.getContentText());
}

// ===== Firebaseに複数箇所を一括書き込み =====
// 会社ごとにPUTを繰り返さず、1回のPATCHでまとめて更新する
function firebasePatch(path, updates) {
  const url = `${FIREBASE_URL}/${path}.json`;
  const res = UrlFetchApp.fetch(url, {
    method: 'PATCH',
    contentType: 'application/json',
    payload: JSON.stringify(updates),
    muteHttpExceptions: true
  });
  console.log('firebasePatch', url, res.getResponseCode(), res.getContentText());
  return res.getResponseCode() >= 200 && res.getResponseCode() < 300;
}

// ===== 10分ごとの株価変動 =====
// GASのトリガーで10分ごとに実行する
function updateStockPrices() {
  const companies = firebaseGet('companies');
  if (!companies) return;

  const updates = {};

  Object.entries(companies).forEach(([id, company]) => {
    const stock = company.stock;
    if (!stock) return;

    const currentPrice = stock.price || 1;

    // 株価変動（穏やかに。50%上昇/下降）
    const rand = Math.random();
    let change;

    if (rand < 0.08) {
      change = 0.5;       // 8%
    } else if (rand < 0.16) {
      change = -0.5;      // 8%
    } else if (rand < 0.34) {
      change = 1;       // 18%
    } else if (rand < 0.52) {
      change = -1;      // 18%
    } else if (rand < 0.68) {
      change = 1.5;       // 16%
    } else {
      change = -1.5;      // 32%
    }

    const newPrice = Math.max(1, Number((currentPrice + change).toFixed(2)));

    // 株価履歴を更新
    const history = stock.priceHistory || [];
    history.push(newPrice);
    if (history.length > 20) history.shift();

    updates[`${id}/stock/price`] = newPrice;
    updates[`${id}/stock/priceHistory`] = history;
  });

  if (Object.keys(updates).length > 0) {
    firebasePatch('companies', updates);
  }

  console.log('株価を更新しました: ' + new Date().toLocaleString('ja-JP'));
}

// 以前のトリガーが呼び出しても止まらないための互換関数
// 保存後に setTriggers() を1回実行すると、古いトリガーは削除されます。
function updateAllStockPrices() {
  return updateStockPrices();
}

// ===== 月次給料支払い =====
// GASのトリガーで毎月1日に実行する
function payMonthlySalary() {
  const companies = firebaseGet('companies');
  const accounts = firebaseGet('accounts');
  if (!companies || !accounts) return;

  Object.entries(companies).forEach(([id, company]) => {
    const treasury = company.treasury || 0;
    if (treasury <= 0) return;

    const owner = company.owner;
    if (!accounts[owner]) return;

    // 給与支払い（80%を支払、20%は経済安定化税）
    const salaryAmount = Math.floor(treasury * 0.8);
    const taxAmount = Math.floor(treasury * 0.2);

    // オーナーの残高に給料を追加
    const ownerAccount = accounts[owner];
    const newBalance = (ownerAccount.balance || 0) + salaryAmount;
    const newHistory = [...(ownerAccount.history || []),
      `💰 ${company.name} 株式給料 +${salaryAmount} かむ（税金 -${taxAmount}）`
    ].slice(-10);

    firebaseSet(`accounts/${owner}/balance`, newBalance);
    firebaseSet(`accounts/${owner}/history`, newHistory);

    // 積立をリセット
    firebaseSet(`companies/${id}/treasury`, 0);

    console.log(`${owner} に ${salaryAmount} かむ の給料を支払いました（税金: ${taxAmount}）`);
  });
}

// ===== トリガー設定 =====
// 以下の関数を一度だけ実行してトリガーを登録する
function setTriggers() {
  // 既存のトリガーを削除
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));

  // 10分ごとの株価変動
  ScriptApp.newTrigger('updateStockPrices')
    .timeBased()
    .everyMinutes(10)
    .create();

  // 毎月1日の給料支払い
  ScriptApp.newTrigger('payMonthlySalary')
    .timeBased()
    .onMonthDay(1)
    .atHour(9)
    .create();

  console.log('トリガーを設定しました');
}
