// ---------- Supabase ----------
const SUPABASE_URL = "https://tfeljeyagcvoahsocfpu.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRmZWxqZXlhZ2N2b2Foc29jZnB1Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTMyMTYyNTIsImV4cCI6MjEwODc5MjI1Mn0.29bfb_jAIeF0K1aL7OqqK14FpCOdoQQdEK06brME7fs";
const _supabase = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const LIMIT_USD = 300;
const LOW_STOCK = 10;
const ORDER_STATUSES = ["Sifariş gözləyir", "Sifariş olundu / Yolda", "Anbarda", "Təhvil verildi"];
const LOCAL_PREFS_KEY = "balansist_local_prefs_v1";

const CARGO_ALIAS_MAP = {
  netis: "Natəvan",
  natavan: "Natəvan",
  men: "Nərmin",
  asmar: "Əsmər",
  ismat: "İsmət",
  resad: "Reşad"
};

let pendingAvatar;
let orders = [], expenses = [], recipients = [], customsUsageRows = [];

const $ = id => document.getElementById(id);
const fmt = n => Number(n || 0).toFixed(2) + " ₼";
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = id => parseFloat($(id)?.value) || 0;
const val = id => ($(id)?.value ?? "").trim();
const orderNo = o => "#ORD-" + String(o.seq || 0).padStart(4, "0");

function monthKeyOf(dateInput) {
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
const currentMonthKey = () => monthKeyOf(new Date());

function getPrefs() {
  try { return JSON.parse(localStorage.getItem(LOCAL_PREFS_KEY) || "{}"); } catch { return {}; }
}
function setPrefs(patch) {
  const next = { ...getPrefs(), ...patch };
  localStorage.setItem(LOCAL_PREFS_KEY, JSON.stringify(next));
  return next;
}

const S = () => ({ usd: 1.7, eur: 1.85, cny: 0.24, pkgCost: 0.15, pkgStock: 50, customsMonth: currentMonthKey(), ...(getPrefs().settings || {}) });
const rate = c => c === "AZN" ? 1 : (S()[c.toLowerCase()] || 0);
const profitOf = o => Number(o.sell_price) - Number(o.cost_price) - Number(o.cargo_fee) * rate(o.cargo_currency);
const debtOf = o => Math.max(0, Number(o.sell_price) - Number(o.paid_amount));
const recipientIdOf = o => o.customs_recipient_id || o.recipient_id || "";

async function saveSettings(obj) {
  setPrefs({ settings: obj });
  return true;
}

// ---------- Kargo & Ad Uyğunlaşdırma (tək mənbə) ----------
function detectCargoCompany(text = "") {
  const t = String(text).toLowerCase();
  if (t.includes("kango")) return "Kango";
  if (t.includes("koli")) return "Koli";
  if (t.includes("trendyol")) return "Trendyol";
  if (t.includes("camex")) return "Camex";
  if (t.includes("starex")) return "Starex";
  if (t.includes("dynamex")) return "Dynamex";
  return "";
}

function normAzName(s = "") {
  return String(s)
    .toLowerCase()
    .replace(/ə/g, "e").replace(/ğ/g, "g").replace(/[ıi̇]/g, "i")
    .replace(/ö/g, "o").replace(/ü/g, "u").replace(/ç/g, "c").replace(/ş/g, "s")
    .replace(/\b(koli|kango|trendyol|cargo|kargo|camex|starex|dynamex|xala|xanim|bey)\b/g, " ")
    .replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

function similarityScore(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) return 0.9;
  const setA = new Set(a.split("")), setB = new Set(b.split(""));
  const inter = [...setA].filter(ch => setB.has(ch)).length;
  return inter / Math.max(setA.size, setB.size);
}

function matchRecipient(rawText) {
  const rawNorm = normAzName(rawText);
  if (!rawNorm) return null;
  const mapped = CARGO_ALIAS_MAP[rawNorm] || CARGO_ALIAS_MAP[rawNorm.split(" ")[0]] || rawNorm;
  const q = normAzName(mapped);
  let best = null;
  for (const r of recipients) {
    const score = similarityScore(q, normAzName(r.name));
    if (!best || score > best.score) best = { recipient: r, score };
  }
  return best && best.score >= 0.65 ? best : null;
}

function suggestFromText(rawText) {
  const detectedCargo = detectCargoCompany(rawText);
  if ($("cargoCompany") && !val("cargoCompany") && detectedCargo) {
    $("cargoCompany").value = detectedCargo;
  }
  const match = matchRecipient(rawText);
  if (match && match.score >= 0.72 && $("recipientSelect") && !$("recipientSelect").value) {
    $("recipientSelect").value = match.recipient.id;
  }
  if ($("cargoMatchHint")) {
    const parts = [];
    if (detectedCargo) parts.push(`Kargo: ${detectedCargo}`);
    if (match) parts.push(`${match.recipient.name} (${match.recipient.fin})`);
    $("cargoMatchHint").textContent = parts.join(" · ");
  }
}

// ---------- Başlanğıc ----------
document.addEventListener("DOMContentLoaded", () => {
  switchTab("dashboard");
  calculateProfit();
  renderHeader();
  fillSettings();
  loadData();

  $("cargoRecipient")?.addEventListener("input", e => suggestFromText(e.target.value));
});

function userAvatar() { return (getPrefs().profile || {}).avatar_url || ""; }

function renderHeader() {
  const p = getPrefs().profile || {};
  const full = [p.first_name, p.last_name].filter(Boolean).join(" ") || "İdarə Paneli";
  $("userGreeting").innerText = full;
  $("userCompanyInfo").innerText = p.company || "Balansist";
  $("userContactInfo").innerText = "";
  $("appUserInitial").innerText = (full[0] || "B").toUpperCase();
  const av = userAvatar();
  $("appUserAvatarImg").classList.toggle("hidden", !av);
  $("appUserInitial").classList.toggle("hidden", !!av);
  if (av) $("appUserAvatarImg").src = av;
}

const TAB_ON = "flex-1 md:flex-initial px-3 py-1.5 text-[11px] font-bold rounded-xl bg-indigo-600 text-white shadow-xs transition-all cursor-pointer text-center";
const TAB_OFF = "flex-1 md:flex-initial px-3 py-1.5 text-[11px] font-bold text-slate-600 hover:text-slate-900 rounded-xl transition-all cursor-pointer text-center";
function switchTab(tab) {
  ["dashboard", "orders", "expenses", "settings"].forEach(t => {
    const N = t[0].toUpperCase() + t.slice(1);
    $(`tab${N}Content`).classList.toggle("hidden", t !== tab);
    $(`tab${N}Btn`).className = t === tab ? TAB_ON : TAB_OFF;
  });
}

function showToast(text) {
  const t = $("toastNotification"); $("toastText").innerText = text; t.classList.remove("hidden");
  clearTimeout(showToast._t); showToast._t = setTimeout(() => t.classList.add("hidden"), 3000);
}

// ---------- Məlumat ----------
async function loadData() {
  const q = t => _supabase.from(t).select("*").order("created_at", { ascending: false });
  const [o, x, r, u] = await Promise.all([
    q("orders"),
    q("expenses"),
    q("recipients"),
    _supabase.from("v_customs_monthly_usage").select("*")
  ]);
  const err = o.error || x.error || r.error;
  if (err) showToast("Baza xətası: " + err.message);
  orders = o.data || [];
  expenses = x.data || [];
  recipients = r.data || [];
  customsUsageRows = u.error ? [] : (u.data || []);
  renderAll();
}

function renderAll() {
  const activeMonth = S().customsMonth || currentMonthKey();
  const mo = orders.filter(o => monthKeyOf(o.created_at) === activeMonth);
  const turn = mo.reduce((s, o) => s + Number(o.sell_price), 0);
  const totProfit = orders.reduce((s, o) => s + profitOf(o), 0);
  const totExp = expenses.reduce((s, x) => s + Number(x.amount), 0);
  const net = totProfit - totExp;

  $("statTotalTurnover").innerText = fmt(turn);
  $("statTurnoverBadge").innerText = `${activeMonth} dövriyyəsi`;
  $("statNetProfit").innerText = fmt(net);
  $("statNetProfit").className = "text-lg font-black num " + (net < 0 ? "text-rose-600" : "text-indigo-600");
  $("statTotalCost").innerText = fmt(orders.reduce((s, o) => s + Number(o.cost_price), 0));
  $("statTotalDebt").innerText = fmt(orders.reduce((s, o) => s + debtOf(o), 0));
  $("statTotalExpenses").innerText = fmt(totExp);

  const stock = S().pkgStock;
  $("packageWarningBanner").classList.toggle("hidden", stock > LOW_STOCK);
  $("warningPackageCount").innerText = stock;
  if (!$("editOrderId").value) $("nextIdPreview").innerText = "#ORD-" + String(Math.max(0, ...orders.map(o => o.seq || 0)) + 1).padStart(4, "0");

  fillRecipientSelects();
  renderDashboardOrders();
  updateOrdersUI();
  renderExpenses();
  renderRecipientsSettings();
}

function fillRecipientSelects() {
  const opts = recipients.map(r => `<option value="${r.id}">${esc(r.name)} (${esc(r.fin)})</option>`).join("");
  const a = $("recipientSelect"), b = $("filterRecipient"), va = a.value, vb = b.value;
  if (a) { a.innerHTML = `<option value="">— seçilməyib —</option>` + opts; a.value = va; }
  if (b) { b.innerHTML = `<option value="">Gömrük Şəxsi</option>` + opts; b.value = vb; }
}

// ---------- Sifarişlər ----------
function calculateProfit() {
  const p = num("sellPrice") - num("costPrice") - num("cargoFee") * rate($("cargoCurrency").value);
  $("liveDebt").innerText = Math.max(0, num("sellPrice") - num("paidAmount")).toFixed(2) + " ₼";
  $("liveProfit").innerText = p.toFixed(2) + " ₼";
  $("liveProfit").className = "font-extrabold num " + (p < 0 ? "text-rose-600" : "text-emerald-600");
}

async function saveOrder(e) {
  e.preventDefault();
  const phone = $("customerPhone").value.trim();
  if (!/^\d{9}$/.test(phone)) return showToast("Nömrə 9 rəqəm olmalıdır (məs: 501234567)!");
  if (num("costPrice") <= 0) return showToast("Maya qiyməti mütləq daxil edilməlidir!");

  let recipientId = $("recipientSelect")?.value || null;
  const rawName = val("cargoRecipient") || "";
  if (!recipientId && rawName) {
    const m = matchRecipient(rawName);
    if (m && m.score >= 0.72) recipientId = m.recipient.id;
  }

  const recObj = recipients.find(r => String(r.id) === String(recipientId));
  const cargoCompanyVal = val("cargoCompany") || detectCargoCompany(rawName) || null;

  const row = {
    product_name: $("productName").value.trim(),
    store_platform: $("storePlatform").value.trim(),
    product_note: $("productNote").value.trim(),
    customer_name: $("customerName").value.trim(),
    customer_phone: phone,
    recipient_id: recipientId,
    customs_recipient_id: recipientId,
    customs_fullname: recObj?.name || null,
    customs_fin: recObj?.fin || null,
    cargo_company: cargoCompanyVal,
    cargo_recipient: recObj?.name || rawName || null,
    status: $("orderStatus").value,
    sell_price: num("sellPrice"),
    paid_amount: num("paidAmount"),
    cost_price: num("costPrice"),
    cargo_fee: num("cargoFee"),
    cargo_currency: $("cargoCurrency").value
  };

  const id = $("editOrderId").value;
  let error;
  if (id) ({ error } = await _supabase.from("orders").update(row).eq("id", id));
  else {
    const r = await _supabase.from("orders").insert(row).select().single();
    error = r.error;
    if (!error) {
      const x = await _supabase.from("expenses").insert({ category: "📦 Qablaşdırma", title: `Paket · ${orderNo(r.data)}`, amount: S().pkgCost });
      if (x.error) showToast("Paket xərci yazılmadı: " + x.error.message);
    }
  }
  if (error) return showToast("Xəta: " + error.message);
  if (!id) await saveSettings({ ...S(), pkgStock: Math.max(0, S().pkgStock - 1) });
  showToast(id ? "Sifariş yeniləndi!" : "Sifariş əlavə olundu!");
  resetOrderForm(); loadData(); fillSettings();
}

async function quickChangeStatus(id, status) {
  const { error } = await _supabase.from("orders").update({ status }).eq("id", id);
  if (error) return showToast("Xəta: " + error.message);
  showToast(`Status: ${status}`); loadData();
}

async function payRemainingDebt(id) {
  const o = orders.find(x => x.id === id); if (!o) return;
  const rem = debtOf(o);
  if (rem <= 0) return showToast("Bu sifarişdə qalıq borc yoxdur.");
  const markDelivered = o.status !== "Təhvil verildi" && confirm("Mal təhvil verildi kimi qeyd olunsun?");
  const { error } = await _supabase.from("orders").update({ paid_amount: Number(o.sell_price), ...(markDelivered ? { status: "Təhvil verildi" } : {}) }).eq("id", id);
  if (error) return showToast("Xəta: " + error.message);
  showToast(`Qalıq ${fmt(rem)} ödənildi!`); loadData();
}

async function addPartialPayment(id) {
  const o = orders.find(x => x.id === id); if (!o) return;
  const rem = debtOf(o);
  if (rem <= 0) return showToast("Bu sifarişdə borc qalmayıb.");
  const valInput = prompt(`${o.customer_name} üçün əlavə ödəniş məbləğini yazın (Qalıq: ${rem.toFixed(2)} ₼):`, rem.toFixed(2));
  if (valInput === null) return;
  const add = parseFloat(valInput);
  if (isNaN(add) || add <= 0) return showToast("Düzgün məbləğ daxil edin.");
  const newPaid = Math.min(Number(o.sell_price), Number(o.paid_amount) + add);
  const fullPaid = newPaid >= Number(o.sell_price);
  const markDelivered = fullPaid && o.status !== "Təhvil verildi" && confirm("Borc tam bağlandı. Status 'Təhvil verildi' edilsin?");
  const { error } = await _supabase.from("orders").update({ paid_amount: newPaid, ...(markDelivered ? { status: "Təhvil verildi" } : {}) }).eq("id", id);
  if (error) return showToast("Xəta: " + error.message);
  showToast(`${fmt(add)} ödəniş qeydə alındı!`); loadData();
}

function sendWhatsAppReminder(id) {
  const o = orders.find(x => x.id === id); if (!o) return;
  const rem = debtOf(o);
  const msg = rem > 0
    ? `Salam ${o.customer_name}, ${orderNo(o)} nömrəli "${o.product_name}" sifarişinizin statusu: ${o.status}. Tam qiymət: ${Number(o.sell_price).toFixed(2)} ₼, ödənilib: ${Number(o.paid_amount).toFixed(2)} ₼, qalıq borc: ${rem.toFixed(2)} ₼.`
    : `Salam ${o.customer_name}, ${orderNo(o)} nömrəli "${o.product_name}" sifarişinizin statusu: ${o.status}. Ödəniş tam tamamlanıb (${Number(o.sell_price).toFixed(2)} ₼). Təşəkkür edirik!`;
  window.open(`https://wa.me/994${o.customer_phone}?text=${encodeURIComponent(msg)}`, "_blank", "noopener");
}

function editOrder(id) {
  const o = orders.find(x => x.id === id); if (!o) return;
  $("editOrderId").value = o.id;
  const set = {
    productName: o.product_name, storePlatform: o.store_platform, productNote: o.product_note,
    customerName: o.customer_name, customerPhone: o.customer_phone,
    recipientSelect: recipientIdOf(o), cargoCompany: o.cargo_company || "",
    cargoRecipient: o.customs_fullname || o.cargo_recipient || "",
    orderStatus: o.status, sellPrice: o.sell_price, paidAmount: o.paid_amount,
    costPrice: o.cost_price, cargoFee: o.cargo_fee, cargoCurrency: o.cargo_currency
  };
  Object.entries(set).forEach(([k, v]) => { if ($(k)) $(k).value = v ?? ""; });
  $("formTitleText").innerText = "✏️ Sifarişi redaktə et"; $("nextIdPreview").innerText = orderNo(o);
  $("submitOrderBtn").innerText = "Dəyişiklikləri Saxla"; $("cancelEditBtn").classList.remove("hidden");
  calculateProfit(); switchTab("dashboard"); window.scrollTo({ top: 0, behavior: "smooth" });
}

function resetOrderForm() {
  $("orderForm").reset(); $("editOrderId").value = "";
  $("formTitleText").innerText = "➕ Yeni Sifariş"; $("submitOrderBtn").innerText = "Sifarişi Yadda Saxla";
  $("cancelEditBtn").classList.add("hidden"); if ($("cargoMatchHint")) $("cargoMatchHint").textContent = "";
  calculateProfit(); renderAll();
}

function resetFilters() { ["searchInput", "filterStatus", "filterRecipient", "filterDate"].forEach(i => { if ($(i)) $(i).value = ""; }); updateOrdersUI(); }

const STATUS_CLR = {
  "Sifariş gözləyir": "bg-amber-50 text-amber-700 border-amber-200",
  "Sifariş olundu / Yolda": "bg-sky-50 text-sky-700 border-sky-200",
  "Anbarda": "bg-violet-50 text-violet-700 border-violet-200",
  "Təhvil verildi": "bg-emerald-50 text-emerald-700 border-emerald-200"
};

function orderCardHTML(o) {
  const r = recipients.find(x => x.id === recipientIdOf(o));
  const recLabel = o.customs_fullname || r?.name || o.cargo_recipient || "";
  const finLabel = o.customs_fin || r?.fin || "";
  const cargoComp = o.cargo_company || detectCargoCompany(o.cargo_recipient || "") || "";
  const d = debtOf(o), p = profitOf(o);
  const statusOpts = ORDER_STATUSES.map(s => `<option value="${s}" ${o.status === s ? "selected" : ""}>${s}</option>`).join("");
  return `<div class="bg-slate-50/70 hover:bg-white border border-slate-200/90 rounded-2xl p-3.5 space-y-2.5 transition shadow-2xs">
    <div class="flex justify-between items-start gap-2">
      <div class="min-w-0 space-y-0.5">
        <div class="flex items-center gap-1.5 text-[11px]">
          <span class="font-mono font-extrabold text-indigo-600">${orderNo(o)}</span>
          <span class="text-slate-400">·</span>
          <span class="text-slate-500 font-medium">${new Date(o.created_at).toLocaleDateString("az")}</span>
        </div>
        <div class="text-xs font-extrabold text-slate-900 truncate">${esc(o.product_name)}${o.store_platform ? ` <span class="font-semibold text-slate-500">(${esc(o.store_platform)})</span>` : ""}</div>
        ${o.product_note ? `<div class="text-[11px] text-slate-500">${esc(o.product_note)}</div>` : ""}
        <div class="text-[11px] text-slate-700 font-medium">${esc(o.customer_name)} · <span class="font-mono text-slate-500">+994 ${esc(o.customer_phone)}</span></div>
        ${(recLabel || cargoComp) ? `<div class="text-[10px] text-slate-500">🛃 ${esc(recLabel)}${finLabel ? ` (${esc(finLabel)})` : ""}${cargoComp ? ` · 🚚 ${esc(cargoComp)}` : ""}</div>` : ""}
      </div>
      <div class="flex items-center gap-1 shrink-0">
        <button type="button" data-wa="${o.id}" class="px-2.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200/70 rounded-xl text-[11px] font-bold cursor-pointer">💬 WA</button>
        <button type="button" data-edit="${o.id}" class="p-1.5 bg-white hover:bg-indigo-50 text-slate-600 hover:text-indigo-600 border border-slate-200 rounded-xl text-xs cursor-pointer">✏️</button>
        <button type="button" data-del-order="${o.id}" class="p-1.5 bg-white hover:bg-rose-50 text-slate-600 hover:text-rose-600 border border-slate-200 rounded-xl text-xs cursor-pointer">🗑️</button>
      </div>
    </div>
    <div class="grid grid-cols-4 gap-1.5 bg-white p-2 rounded-xl border border-slate-200/70 text-center">
      <div><div class="text-[9px] font-semibold text-slate-400">Satış</div><div class="text-[11px] font-extrabold text-slate-800 num">${fmt(o.sell_price)}</div></div>
      <div><div class="text-[9px] font-semibold text-slate-400">Ödənilib</div><div class="text-[11px] font-extrabold text-slate-700 num">${fmt(o.paid_amount)}</div></div>
      <div class="${d > 0 ? "bg-rose-50 rounded-lg" : ""}"><div class="text-[9px] font-semibold ${d > 0 ? "text-rose-500" : "text-slate-400"}">Qalıq Borc</div><div class="text-[11px] font-extrabold ${d > 0 ? "text-rose-600" : "text-emerald-600"} num">${fmt(d)}</div></div>
      <div><div class="text-[9px] font-semibold text-slate-400">Mənfəət</div><div class="text-[11px] font-extrabold ${p < 0 ? "text-rose-600" : "text-emerald-600"} num">${p >= 0 ? "+" : ""}${fmt(p)}</div></div>
    </div>
    <div class="flex flex-wrap items-center gap-2 pt-0.5">
      <select data-status="${o.id}" class="px-2.5 py-1.5 rounded-xl border text-[11px] font-bold outline-none cursor-pointer ${STATUS_CLR[o.status] || "bg-slate-100 border-slate-200"}">${statusOpts}</select>
      ${d > 0 ? `
        <button type="button" data-pay-debt="${o.id}" class="flex-1 py-1.5 px-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-[11px] font-bold cursor-pointer shadow-2xs transition num">💳 +${fmt(d)} Borcu Bağla</button>
        <button type="button" data-part-pay="${o.id}" class="py-1.5 px-2.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-xl text-[11px] font-bold cursor-pointer">Hissə</button>
      ` : `<span class="ml-auto text-[11px] font-bold text-emerald-600">✓ Tam ödənilib</span>`}
    </div>
  </div>`;
}

function renderDashboardOrders() {
  const q = ($("dashSearchInput")?.value || "").trim().toLowerCase();
  const st = $("dashFilterStatus")?.value || "";
  const list = orders.filter(o =>
    (!q || [o.customer_name, o.customer_phone, o.product_name, o.cargo_company, o.customs_fullname, o.customs_fin, orderNo(o)].some(v => String(v || "").toLowerCase().includes(q))) &&
    (!st || (st === "DEBT_ONLY" ? debtOf(o) > 0 : o.status === st))
  );
  if ($("dashOrdersCountBadge")) $("dashOrdersCountBadge").innerText = `${list.length} sifariş`;
  if ($("dashOrdersList")) $("dashOrdersList").innerHTML = list.length ? list.map(orderCardHTML).join("") : `<p class="text-xs text-slate-400 text-center py-8">Uyğun sifariş tapılmadı.</p>`;
}

function updateOrdersUI() {
  const q = $("searchInput").value.trim().toLowerCase(), st = $("filterStatus").value, rc = $("filterRecipient").value, dt = $("filterDate").value;
  const list = orders.filter(o =>
    (!q || [o.customer_name, o.customer_phone, o.product_name, o.cargo_company, o.customs_fullname, o.customs_fin, orderNo(o)].some(v => String(v || "").toLowerCase().includes(q))) &&
    (!st || (st === "DEBT_ONLY" ? debtOf(o) > 0 : o.status === st)) &&
    (!rc || recipientIdOf(o) === rc) &&
    (!dt || new Date(o.created_at).toLocaleDateString("sv") === dt));
  $("ordersCountBadge").innerText = `${list.length} sifariş`;
  $("ordersTotalSumBadge").innerText = list.reduce((s, o) => s + Number(o.sell_price), 0).toFixed(2) + " ₼";
  $("ordersList").innerHTML = list.length ? list.map(orderCardHTML).join("") : `<p class="text-xs text-slate-400 text-center py-8 col-span-full">Sifariş tapılmadı.</p>`;
}

// ---------- Xərclər ----------
function renderExpenses() {
  $("expensesTotalBadge").innerText = "Cəmi: " + expenses.reduce((s, x) => s + Number(x.amount), 0).toFixed(2) + " ₼";
  $("expensesFullListContainer").innerHTML = expenses.length ? expenses.map(x => `
    <div class="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200/80 rounded-2xl px-3.5 py-2.5">
      <div class="min-w-0"><div class="text-xs font-bold text-slate-900 truncate">${esc(x.title)}</div>
        <div class="text-[11px] text-slate-500">${esc(x.category)} · <span class="font-bold text-amber-700 num">${fmt(x.amount)}</span> · ${new Date(x.created_at).toLocaleDateString("az")}</div></div>
      <button type="button" data-del-exp="${x.id}" class="p-1.5 bg-white hover:bg-rose-50 text-rose-600 border border-slate-200 rounded-xl text-xs cursor-pointer">🗑️</button>
    </div>`).join("") : `<p class="text-xs text-slate-400 text-center py-6">Hələ xərc yoxdur.</p>`;
}

async function addExpense() {
  const category = $("expenseCategory").value, amount = parseFloat($("expenseAmount").value), title = $("expenseTitle").value.trim() || category;
  if (isNaN(amount) || amount <= 0) return showToast("Məbləği daxil edin!");
  const { error } = await _supabase.from("expenses").insert({ category, title, amount });
  if (error) return showToast("Xəta: " + error.message);
  $("expenseAmount").value = ""; $("expenseTitle").value = ""; showToast("Xərc qeydə alındı!"); loadData();
}

async function addPackageExpensePrompt() {
  const n = 50, cost = Math.round(n * S().pkgCost * 100) / 100;
  if (!confirm(`${n} ədəd paket alınsın? Xərc: ${fmt(cost)}`)) return;
  const { error } = await _supabase.from("expenses").insert({ category: "📦 Qablaşdırma", title: `${n} ədəd paket`, amount: cost });
  if (error) return showToast("Xəta: " + error.message);
  await saveSettings({ ...S(), pkgStock: S().pkgStock + n });
  showToast(`${n} paket əlavə olundu.`); fillSettings(); loadData();
}

// ---------- Gömrük ($300 Aylıq Limit) ----------
function usedUsdForMonth(rid, ym) {
  const usdRate = S().usd || 1;
  const monthOrders = orders.filter(o => recipientIdOf(o) === rid && monthKeyOf(o.created_at) === ym);
  const totalAzn = monthOrders.reduce((s, o) => s + Number(o.cost_price || 0), 0);
  const cargos = [...new Set(monthOrders.map(o => o.cargo_company || detectCargoCompany(o.cargo_recipient || "")).filter(Boolean))];
  return { usd: totalAzn / usdRate, count: monthOrders.length, cargos };
}

function renderCustomsList(activeMonth) {
  if ($("customsMonthSelect")) {
    const months = [...new Set([currentMonthKey(), "2026-11", ...orders.map(o => monthKeyOf(o.created_at)).filter(Boolean)])].sort().reverse();
    $("customsMonthSelect").innerHTML = months.map(ym => `<option value="${ym}" ${ym === activeMonth ? "selected" : ""}>${ym}</option>`).join("");
  }

  $("recipientsList").innerHTML = recipients.length ? recipients.map(r => {
    const viewRow = activeMonth === currentMonthKey() ? customsUsageRows.find(x => x.recipient_id === r.id) : null;
    const calc = viewRow
      ? { usd: Number(viewRow.used_usd || 0), count: Number(viewRow.order_count || 0), cargos: (viewRow.cargo_companies || "").split(", ").filter(Boolean) }
      : usedUsdForMonth(r.id, activeMonth);
    const u = calc.usd, p = Math.min(100, u / LIMIT_USD * 100), left = LIMIT_USD - u;
    const clr = u >= LIMIT_USD ? "bg-rose-500" : p >= 80 ? "bg-amber-500" : "bg-emerald-500";
    const cargoLabel = calc.cargos.length ? ` · 🚚 ${esc(calc.cargos.join(", "))}` : "";
    return `<div class="bg-slate-50 border border-slate-200 rounded-2xl px-3.5 py-3 space-y-2">
      <div class="flex justify-between items-center gap-2 text-xs">
        <span class="font-bold text-slate-900">${esc(r.name)} <span class="font-mono text-indigo-600">${esc(r.fin)}</span><span class="text-slate-500 font-medium">${cargoLabel}</span></span>
        <span class="font-extrabold num ${left < 0 ? "text-rose-600" : "text-slate-700"}">$${u.toFixed(2)} / $${LIMIT_USD}</span>
      </div>
      <div class="h-2 bg-slate-200 rounded-full overflow-hidden"><div class="${clr} h-full" style="width:${p}%"></div></div>
      <div class="flex justify-between text-[11px] font-medium ${left < 0 ? "text-rose-600" : "text-slate-500"}">
        <span>${left >= 0 ? `Qalan limit: $${left.toFixed(2)}` : `Limit $${(-left).toFixed(2)} aşılıb!`}</span>
        <span>${calc.count} sifariş (${activeMonth})</span>
      </div>
    </div>`;
  }).join("") : `<p class="text-xs text-slate-400">Əvvəlcə Ayarlar bölməsindən gömrük şəxsi əlavə edin.</p>`;
}

function openCustomsModal() {
  const m = $("trackerModal"); m.classList.toggle("hidden");
  if (m.classList.contains("hidden")) return;
  renderCustomsList(S().customsMonth || currentMonthKey());
}

function renderRecipientsSettings() {
  $("settingsRecipientsList").innerHTML = recipients.map(r => `
    <div class="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs">
      <span class="font-bold text-slate-800">${esc(r.name)} <span class="font-mono text-indigo-600">${esc(r.fin)}</span></span>
      <button type="button" data-del-rec="${r.id}" class="text-rose-500 hover:text-rose-700 font-bold cursor-pointer">✕</button></div>`).join("");
}

async function addRecipientFromSettings() {
  const name = $("settingsNewRecipientName").value.trim(), fin = $("settingsNewRecipientFin").value.trim().toUpperCase();
  if (!name || !/^[A-Z0-9]{7}$/.test(fin)) return showToast("Ad və 7 simvolluq FİN kodu daxil edin!");
  const { error } = await _supabase.from("recipients").insert({ name, fin });
  if (error) return showToast("Xəta: " + error.message);
  $("settingsNewRecipientName").value = ""; $("settingsNewRecipientFin").value = ""; showToast("Əlavə olundu!"); loadData();
}

// ---------- Ayarlar ----------
function fillSettings() {
  const p = getPrefs().profile || {}, s = S();
  $("settingsName").value = p.first_name || ""; $("settingsSurname").value = p.last_name || ""; $("settingsCompanyName").value = p.company || "";
  $("usdRate").value = s.usd; $("eurRate").value = s.eur; $("cnyRate").value = s.cny;
  $("settingsPackageCost").value = s.pkgCost; $("settingsPackageStock").value = s.pkgStock;
  showAvatarPreview(userAvatar());
}
function showAvatarPreview(src) {
  $("settingsAvatarPreview").classList.toggle("hidden", !src); $("settingsAvatarPlaceholder").classList.toggle("hidden", !!src);
  $("removeAvatarBtn").classList.toggle("hidden", !src); if (src) $("settingsAvatarPreview").src = src;
}
function previewSettingsAvatar(e) {
  const f = e.target.files[0]; if (!f) return;
  const img = new Image(); img.onload = () => {
    const c = document.createElement("canvas"); c.width = c.height = 128;
    const s = Math.min(img.width, img.height); c.getContext("2d").drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 128, 128);
    pendingAvatar = c.toDataURL("image/jpeg", 0.8); showAvatarPreview(pendingAvatar); URL.revokeObjectURL(img.src);
  }; img.src = URL.createObjectURL(f);
}
function removeAvatar() { pendingAvatar = ""; showAvatarPreview(""); }

async function saveProfileSettings() {
  const prev = getPrefs().profile || {};
  setPrefs({ profile: { first_name: $("settingsName").value.trim(), last_name: $("settingsSurname").value.trim(), company: $("settingsCompanyName").value.trim(), avatar_url: pendingAvatar !== undefined ? pendingAvatar : (prev.avatar_url || "") } });
  pendingAvatar = undefined; renderHeader(); showToast("Məlumatlar yadda saxlanıldı!");
}

async function savePackageStock() {
  const ok = await saveSettings({ ...S(), usd: num("usdRate"), eur: num("eurRate"), cny: num("cnyRate"), pkgCost: num("settingsPackageCost"), pkgStock: parseInt($("settingsPackageStock").value, 10) || 0 });
  if (ok) { showToast("Ayarlar saxlanıldı!"); renderAll(); calculateProfit(); }
}

// ---------- Excel / Backup ----------
function exportToCSV() {
  if (typeof XLSX === "undefined") return showToast("Excel kitabxanası yüklənmədi.");
  const dt = x => new Date(x.created_at).toLocaleDateString("az");
  const ords = orders.map(o => {
    const r = recipients.find(x => x.id === recipientIdOf(o)) || {};
    return {
      "№": orderNo(o), "Tarix": dt(o), "Məhsul": o.product_name, "Mağaza": o.store_platform,
      "Qeyd/Ölçü/Rəng": o.product_note, "Müştəri": o.customer_name, "Nömrə": "+994" + o.customer_phone,
      "Kargo şirkəti": o.cargo_company || detectCargoCompany(o.cargo_recipient || "") || "",
      "Gömrük şəxsi": o.customs_fullname || r.name || o.cargo_recipient || "",
      "FİN": o.customs_fin || r.fin || "",
      "Status": o.status, "Satış (₼)": +o.sell_price, "Alınan (₼)": +o.paid_amount,
      "Maya (₼)": +o.cost_price, "Kargo": +o.cargo_fee, "Valyuta": o.cargo_currency,
      "Qalıq borc (₼)": debtOf(o), "Mənfəət (₼)": +profitOf(o).toFixed(2)
    };
  });
  const exps = expenses.map(x => ({ "Tarix": dt(x), "Kateqoriya": x.category, "Açıqlama": x.title, "Məbləğ (₼)": +x.amount }));
  if (!ords.length && !exps.length) return showToast("Export üçün məlumat yoxdur.");
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(ords), "Sifarişlər");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(exps), "Xərclər");
  XLSX.writeFile(wb, `balansist-hesabat-${new Date().toISOString().slice(0, 10)}.xlsx`);
}

function exportBackupData() {
  const blob = new Blob([JSON.stringify({ version: 1, orders, expenses, recipients, settings: S() }, null, 2)], { type: "application/json" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
  a.download = `balansist-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click(); URL.revokeObjectURL(a.href);
}

async function importBackupData(e) {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  try {
    const b = JSON.parse(await f.text());
    if (!confirm("Backup-dakı məlumatlar mövcud məlumatlara ƏLAVƏ olunacaq. Davam edək?")) return;
    const map = {}, strip = ({ id, user_id, seq, ...x }) => x;
    for (const r of b.recipients || []) {
      const { data, error } = await _supabase.from("recipients").insert({ name: r.name, fin: r.fin }).select().single();
      if (error) throw error; map[r.id] = data.id;
    }
    if (b.orders?.length) { const { error } = await _supabase.from("orders").insert(b.orders.map(o => ({ ...strip(o), recipient_id: map[o.recipient_id] || null }))); if (error) throw error; }
    if (b.expenses?.length) { const { error } = await _supabase.from("expenses").insert(b.expenses.map(strip)); if (error) throw error; }
    if (b.settings) await saveSettings({ ...S(), ...b.settings });
    showToast("Backup bərpa olundu!"); fillSettings(); loadData();
  } catch (err) { showToast("Bərpa xətası: " + (err.message || err)); }
}

// ---------- Düymələr (event delegation) ----------
document.addEventListener("change", async e => {
  const sel = e.target.closest("select[data-status]");
  if (sel) await quickChangeStatus(sel.dataset.status, sel.value);
  if (e.target?.id === "customsMonthSelect") {
    await saveSettings({ ...S(), customsMonth: e.target.value });
    renderCustomsList(e.target.value);
    renderAll();
  }
});

document.addEventListener("click", async e => {
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.edit) return editOrder(b.dataset.edit);
  if (b.dataset.payDebt) return payRemainingDebt(b.dataset.payDebt);
  if (b.dataset.partPay) return addPartialPayment(b.dataset.partPay);
  if (b.dataset.wa) return sendWhatsAppReminder(b.dataset.wa);
  const map = { delOrder: "orders", delExp: "expenses", delRec: "recipients" };
  const key = Object.keys(map).find(k => b.dataset[k]); if (!key) return;
  if (!confirm("Silinsin?")) return;
  const { error } = await _supabase.from(map[key]).delete().eq("id", b.dataset[key]);
  if (error) return showToast("Xəta: " + error.message);
  showToast("Silindi."); loadData();
});
