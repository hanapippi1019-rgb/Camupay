import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getDatabase, ref, get, set } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";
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

const ICON_SIZE = 128;       // 保存する画像の一辺(px)
const MAX_ICON_LENGTH = 60000; // Firebaseルール側の上限と揃える

let currentUser = null;
let currentUserName = null;
let pendingIconDataUrl = null;

function $(id) { return document.getElementById(id); }
function setMsg(text, color = "red") {
  const el = $("iconMsg");
  el.textContent = text;
  el.style.color = color;
}

// ===== 初期化 =====
async function init() {
  try {
    await signInAnonymously(auth);
    const saved = localStorage.getItem("shimupay_user");
    if (!saved) { showNotLoggedIn(); return; }
    const snap = await get(ref(db, "accounts/" + saved));
    if (!snap.exists()) { showNotLoggedIn(); return; }
    currentUser = snap.val();
    currentUserName = saved;

    $("restoreLoading").style.display = "none";
    $("mainContent").style.display = "block";
    $("userName").textContent = currentUserName;
    showPreview(currentUser.icon || null);
  } catch (e) {
    console.error(e);
    showNotLoggedIn();
  }
}

function showNotLoggedIn() {
  $("restoreLoading").style.display = "none";
  $("notLoggedIn").style.display = "block";
}

function showPreview(dataUrl) {
  const img = $("iconPreview");
  const placeholder = $("iconPlaceholder");
  if (dataUrl) {
    img.src = dataUrl;
    img.style.display = "block";
    placeholder.style.display = "none";
  } else {
    img.style.display = "none";
    placeholder.style.display = "flex";
  }
}

// ===== 画像の読み込み・正方形切り抜き・縮小 =====
function fileToImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("画像の読み込みに失敗しました"));
      img.src = e.target.result;
    };
    reader.onerror = () => reject(new Error("ファイルの読み込みに失敗しました"));
    reader.readAsDataURL(file);
  });
}

function cropToSquareAndResize(img, size) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const minSide = Math.min(img.width, img.height);
  const sx = (img.width - minSide) / 2;
  const sy = (img.height - minSide) / 2;
  ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
  return canvas.toDataURL("image/jpeg", 0.75);
}

$("iconFile").addEventListener("change", async () => {
  const file = $("iconFile").files[0];
  if (!file) return;
  setMsg("");
  if (!file.type.startsWith("image/")) {
    setMsg("画像ファイルを選んでください");
    $("iconFile").value = "";
    return;
  }
  try {
    const img = await fileToImage(file);
    pendingIconDataUrl = cropToSquareAndResize(img, ICON_SIZE);
    if (pendingIconDataUrl.length > MAX_ICON_LENGTH) {
      // それでも大きい場合は、さらに画質を落として再圧縮
      pendingIconDataUrl = cropToSquareAndResize(img, 96);
    }
    showPreview(pendingIconDataUrl);
  } catch (e) {
    console.error(e);
    setMsg("画像の読み込みに失敗しました");
  }
});

// ===== 保存・削除 =====
window.saveIcon = async function () {
  if (!pendingIconDataUrl) {
    setMsg("先に画像を選んでください");
    return;
  }
  if (pendingIconDataUrl.length > MAX_ICON_LENGTH) {
    setMsg("画像サイズが大きすぎます。別の画像を試してください");
    return;
  }
  try {
    await set(ref(db, "accounts/" + currentUserName + "/icon"), pendingIconDataUrl);
    currentUser.icon = pendingIconDataUrl;
    setMsg("保存しました！", "green");
  } catch (e) {
    console.error(e);
    setMsg("保存に失敗しました");
  }
};

window.removeIcon = async function () {
  try {
    await set(ref(db, "accounts/" + currentUserName + "/icon"), null);
    currentUser.icon = null;
    pendingIconDataUrl = null;
    $("iconFile").value = "";
    showPreview(null);
    setMsg("アイコンを削除しました", "green");
  } catch (e) {
    console.error(e);
    setMsg("削除に失敗しました");
  }
};

// ===== ドロワー =====
window.setDrawerOpen = function (isOpen) {
  $("drawer").classList.toggle("open", isOpen);
  $("drawerOverlay").classList.toggle("open", isOpen);
};
window.toggleDrawer = function () { setDrawerOpen(!$("drawer").classList.contains("open")); };
window.closeDrawer = function () { setDrawerOpen(false); };

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js");

init();