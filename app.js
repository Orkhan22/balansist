// ---------- Supabase ----------
const SUPABASE_URL = "https://tfeljeyagcvoahsocfpu.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRmZWxqZXlhZ2N2b2Foc29jZnB1Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTMyMTYyNTIsImV4cCI6MjEwODc5MjI1Mn0.29bfb_jAIeF0K1aL7OqqK14FpCOdoQQdEK06brME7fs";
const _supabase = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const LIMIT_USD = 300;
const LOW_STOCK = 10;
const ORDER_STATUSES = ["Sifariş gözləyir", "Sifariş olundu / Yolda", "Anbarda", "Təhvil verildi"];
const LOCAL_PREFS_KEY = "balansist_local_prefs_v1";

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

const S = () => ({ usd: 1.7, eur: 1.85, cny: 0.24, pkgCost: 0.15, pkgStock: 50, customsMonth: "", ...(getPrefs().settings || {}) });
const rate = c => c === "AZN" ? 1 : (S()[c.toLowerCase()] || 0);
const profitOf = o => Number(o.sell_price) - Number(o.cost_price) - Number(o.cargo_fee) * rate(o.cargo_currency);
const debtOf = o => Math.max(0, Number(o.sell_price) - Number(o.paid_amount));
const recipientIdOf = o => o.customs_recipient_id || o.recipient_id || "";

async function saveSettings(obj) {
  setPrefs({ settings: obj });
  return true;
}

function getAvailableMonths() {
  const set = new Set();
  orders.forEach(o => { const k = monthKeyOf(o.created_at); if (k) set.add(k); });
  expenses.forEach(x => { const k = monthKeyOf(x.created_at); if (k) set.add(k); });
  if (!set.size) set.add(currentMonthKey());
  return [...set].sort().reverse();
}

function activeGlobalMonth() {
  const months = getAvailableMonths();
  const saved = getPrefs().globalMonth;
  if (!saved || saved === "ALL") return "ALL";
  return months.includes(saved) ? saved : "ALL";
}

function syncMonthSelect() {
  const sel = $("globalMonthSelect");
  if (!sel) return;
  const current = activeGlobalMonth();
  const months = getAvailableMonths();
  sel.innerHTML = `<option value="ALL">Hamısı</option>` + months.map(m => `<option value="${m}">${m}</option>`).join("");
  sel.value = current;
}

async function onGlobalMonthChange(valMonth) {
  setPrefs({ globalMonth: valMonth });
  if (valMonth !== "ALL") await saveSettings({ ...S(), customsMonth: valMonth });
  renderAll();
}

document.addEventListener("DOMContentLoaded", () => {
  switchTab("dashboard");
  calculateProfit();
  renderHeader();
  fillSettings();
  loadData();
});

function userAvatar() { return (getPrefs().profile || {}).avatar_url || ""; }

function renderHeader() {
  const p = getPrefs().profile || {};
  const full = [p.first_name, p.last_name].filter(Boolean).join(" ") || "İdarə Paneli";
  $("userGreeting").innerText = full;
  $("userCompanyInfo").innerText = p.company || "Balansist";
  $("appUserInitial").innerText = (full[0] || "B").toUpperCase();
  const av = userAvatar();
  $("appUserAvatarImg").classList.toggle("hidden", !av);
  $("appUserInitial").classList.toggle("hidden", !!av);
  if (av) $("appUserAvatarImg").src = av;
}

const TAB_ON = "px-3 py-1.5 text-xs font-extrabold rounded-xl bg-indigo-600 text-white shadow-xs cursor-pointer";
const TAB_OFF = "px-3 py-1.5 text-xs font-bold text-slate-600 hover:text-slate-900 rounded-xl cursor-pointer";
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

async function loadData() {
  const q = t => _supabase.from(t).select("*").order("created_at", { ascending: false });
  const [o, x, r, u] = await Promise.all([q("orders"), q("expenses"), q("recipients"), _supabase.from("v_customs_monthly_usage").select("*")]);
  const err = o.error || x.error || r.error;
  if (err) showToast("Baza xətası: " + err.message);
  orders = o.data || [];
  expenses = x.data || [];
  recipients = r.data || [];
  customsUsageRows = u.error ? [] : (u.data || []);
  renderAll();
}

function renderAll() {
  syncMonthSelect();
  const gm = activeGlobalMonth();
  const scopedOrders = gm === "ALL" ? orders : orders.filter(o => monthKeyOf(o.created_at) === gm);
  const scopedExpenses = gm === "ALL" ? expenses : expenses.filter(x => monthKeyOf(x.created_at) === gm);

  const turn = scopedOrders.reduce((s, o) => s + Number(o.sell_price || 0), 0);
  const totProfit = scopedOrders.reduce((s, o) => s + profitOf(o), 0);
  const totExp = scopedExpenses.reduce((s, x) => s + Number(x.amount || 0), 0);
  const net = totProfit - totExp;

  $("statTotalTurnover").innerText = fmt(turn);
  $("statTurnoverBadge").innerText = gm === "ALL" ? "Bütün dövr" : `${gm} dövriyyəsi`;
  $("statNetProfit").innerText = fmt(net);
  $("statNetProfit").className = "text-lg font-black num " + (net < 0 ? "text-rose-600" : "text-indigo-600");
  $("statTotalCost").innerText = fmt(scopedOrders.reduce((s, o) => s + Number(o.cost_price || 0), 0));
  $("statTotalDebt").innerText = fmt(scopedOrders.reduce((s, o) => s + debtOf(o), 0));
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
  a.innerHTML = `<option value="">— seçilməyib —</option>` + opts;
  b.innerHTML = `<option value="">Gömrük Şəxsi</option>` + opts;
  a.value = va; b.value = vb;
}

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

  const recipientId = $("recipientSelect").value || null;
  const recObj = recipients.find(r => String(r.id) === String(recipientId));
  const cargoCompanyVal = val("cargoCompany") || null;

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
    cargo_recipient: recObj?.name || val("cargoRecipient") || null,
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
  if (rem <= 0) return showToast("Qalıq borc yoxdur.");
  const { error } = await _supabase.from("orders").update({ paid_amount: Number(o.sell_price) }).eq("id", id);
  if (error) return showToast("Xəta: " + error.message);
  showToast(`Qalıq ${fmt(rem)} ödənildi!`); loadData();
}

async function addPartialPayment(id) {
  const o = orders.find(x => x.id === id); if (!o) return;
  const rem = debtOf(o);
  if (rem <= 0) return showToast("Borc qalmayıb.");
  const input = prompt(`Əlavə ödəniş (Qalıq: ${rem.toFixed(2)} ₼):`, rem.toFixed(2));
  if (input === null) return;
  const add = parseFloat(input);
  if (isNaN(add) || add <= 0) return showToast("Düzgün məbləğ yazın.");
  const newPaid = Math.min(Number(o.sell_price), Number(o.paid_amount) + add);
  const { error } = await _supabase.from("orders").update({ paid_amount: newPaid }).eq("id", id);
  if (error) return showToast("Xəta: " + error.message);
  showToast(`${fmt(add)} ödəniş qeydə alındı!`); loadData();
}

function sendWhatsAppReminder(id) {
  const o = orders.find(x => x.id === id); if (!o) return;
  const rem = debtOf(o);
  const msg = rem > 0
    ? `Salam ${o.customer_name}, ${orderNo(o)} "${o.product_name}" sifarişiniz: ${o.status}. Qalıq borc: ${rem.toFixed(2)} ₼.`
    : `Salam ${o.customer_name}, ${orderNo(o)} "${o.product_name}" sifarişiniz tam ödənilib.`;
  window.open(`https://wa.me/994${o.customer_phone}?text=${encodeURIComponent(msg)}`, "_blank", "noopener");
}

function editOrder(id) {
  const o = orders.find(x => x.id === id); if (!o) return;
  $("editOrderId").value = o.id;
  const set = {
    productName: o.product_name, storePlatform: o.store_platform, productNote: o.product_note,
    customerName: o.customer_name, customerPhone: o.customer_phone,
    recipientSelect: recipientIdOf(o), cargoCompany: o.cargo_company || "",
    cargoRecipient: o.cargo_recipient || "",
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
  $("cancelEditBtn").classList.add("hidden"); calculateProfit(); renderAll();
}

function resetFilters() { ["searchInput", "filterStatus", "filterRecipient", "filterDate"].forEach(i => $(i).value = ""); updateOrdersUI(); }

const STATUS_CLR = {
  "Sifariş gözləyir": "bg-amber-50 text-amber-700 border-amber-200",
  "Sifariş olundu / Yolda": "bg-sky-50 text-sky-700 border-sky-200",
  "Anbarda": "bg-violet-50 text-violet-700 border-violet-200",
  "Təhvil verildi": "bg-emerald-50 text-emerald-700 border-emerald-200"
};

function orderCardHTML(o) {
  const r = recipients.find(x => x.id === recipientIdOf(o));
  const recLabel = o.customs_fullname || r?.name || "";
  const finLabel = o.customs_fin || r?.fin || "";
  const d = debtOf(o), p = profitOf(o);
  const statusOpts = ORDER_STATUSES.map(s => `<option value="${s}" ${o.status === s ? "selected" : ""}>${s}</option>`).join("");
  return `<div class="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 space-y-2.5">
    <div class="flex justify-between items-start gap-2">
      <div class="min-w-0 space-y-0.5">
        <div class="flex items-center gap-1.5 text-[11px]">
          <span class="font-mono font-extrabold text-indigo-600">${orderNo(o)}</span>
          <span class="text-slate-400">·</span>
          <span class="text-slate-500">${new Date(o.created_at).toLocaleDateString("az")}</span>
        </div>
        <div class="text-xs font-extrabold text-slate-900 truncate">${esc(o.product_name)}${o.store_platform ? ` <span class="text-slate-500 font-semibold">(${esc(o.store_platform)})</span>` : ""}</div>
        <div class="text-[11px] text-slate-700">${esc(o.customer_name)} · <span class="font-mono text-slate-500">+994 ${esc(o.customer_phone)}</span></div>
        ${(recLabel || o.cargo_company) ? `<div class="text-[10px] text-slate-500">🛃 ${esc(recLabel)}${finLabel ? ` (${esc(finLabel)})` : ""}${o.cargo_company ? ` · 🚚 ${esc(o.cargo_company)}` : ""}</div>` : ""}
      </div>
      <div class="flex items-center gap-1 shrink-0">
        <button type="button" data-wa="${o.id}" class="px-2 py-1 bg-emerald-50 text-emerald-700 rounded-xl text-[11px] font-bold cursor-pointer">WA</button>
        <button type="button" data-edit="${o.id}" class="p-1.5 bg-white border rounded-xl text-xs cursor-pointer">✏️</button>
        <button type="button" data-del-order="${o.id}" class="p-1.5 bg-white border rounded-xl text-xs cursor-pointer">🗑️</button>
      </div>
    </div>
    <div class="grid grid-cols-4 gap-1.5 bg-white p-2 rounded-xl border text-center">
      <div><div class="text-[9px] text-slate-400">Satış</div><div class="text-[11px] font-extrabold num">${fmt(o.sell_price)}</div></div>
      <div><div class="text-[9px] text-slate-400">Ödənilib</div><div class="text-[11px] font-extrabold num">${fmt(o.paid_amount)}</div></div>
      <div><div class="text-[9px] text-slate-400">Borc</div><div class="text-[11px] font-extrabold num ${d > 0 ? "text-rose-600" : "text-emerald-600"}">${fmt(d)}</div></div>
      <div><div class="text-[9px] text-slate-400">Mənfəət</div><div class="text-[11px] font-extrabold num ${p < 0 ? "text-rose-600" : "text-emerald-600"}">${fmt(p)}</div></div>
    </div>
    <div class="flex flex-wrap items-center gap-2">
      <select data-status="${o.id}" class="px-2.5 py-1.5 rounded-xl border text-[11px] font-bold cursor-pointer ${STATUS_CLR[o.status] || "bg-slate-100"}">${statusOpts}</select>
      ${d > 0 ? `
        <button type="button" data-pay-debt="${o.id}" class="flex-1 py-1.5 px-3 bg-emerald-600 text-white rounded-xl text-[11px] font-bold cursor-pointer num">+${fmt(d)} Bağla</button>
        <button type="button" data-part-pay="${o.id}" class="py-1.5 px-2.5 bg-white border rounded-xl text-[11px] font-bold cursor-pointer">Hissə</button>
      ` : `<span class="ml-auto text-[11px] font-bold text-emerald-600">✓ Tam ödənilib</span>`}
    </div>
  </div>`;
}

function renderDashboardOrders() {
  const gm = activeGlobalMonth();
  const q = ($("dashSearchInput")?.value || "").trim().toLowerCase();
  const st = $("dashFilterStatus")?.value || "";
  const list = orders.filter(o =>
    (gm === "ALL" || monthKeyOf(o.created_at) === gm) &&
    (!q || [o.customer_name, o.customer_phone, o.product_name, o.cargo_company, o.customs_fullname, o.customs_fin, orderNo(o)].some(v => String(v || "").toLowerCase().includes(q))) &&
    (!st || (st === "DEBT_ONLY" ? debtOf(o) > 0 : o.status === st))
  );
  $("dashOrdersCountBadge").innerText = `${list.length} sifariş`;
  $("dashOrdersList").innerHTML = list.length ? list.map(orderCardHTML).join("") : `<p class="text-xs text-slate-400 text-center py-8">Sifariş tapılmadı.</p>`;
}

function updateOrdersUI() {
  const gm = activeGlobalMonth();
  const q = $("searchInput").value.trim().toLowerCase(), st = $("filterStatus").value, rc = $("filterRecipient").value, dt = $("filterDate").value;
  const list = orders.filter(o =>
    (gm === "ALL" || monthKeyOf(o.created_at) === gm) &&
    (!q || [o.customer_name, o.customer_phone, o.product_name, o.cargo_company, o.customs_fullname, o.customs_fin, orderNo(o)].some(v => String(v || "").toLowerCase().includes(q))) &&
    (!st || (st === "DEBT_ONLY" ? debtOf(o) > 0 : o.status === st)) &&
    (!rc || recipientIdOf(o) === rc) &&
    (!dt || new Date(o.created_at).toLocaleDateString("sv") === dt));
  $("ordersCountBadge").innerText = `${list.length} sifariş`;
  $("ordersTotalSumBadge").innerText = list.reduce((s, o) => s + Number(o.sell_price), 0).toFixed(2) + " ₼";
  $("ordersList").innerHTML = list.length ? list.map(orderCardHTML).join("") : `<p class="text-xs text-slate-400 text-center py-8 col-span-full">Sifariş tapılmadı.</p>`;
}

function renderExpenses() {
  const gm = activeGlobalMonth();
  const list = gm === "ALL" ? expenses : expenses.filter(x => monthKeyOf(x.created_at) === gm);
  $("expensesTotalBadge").innerText = "Cəmi: " + list.reduce((s, x) => s + Number(x.amount), 0).toFixed(2) + " ₼";
  $("expensesFullListContainer").innerHTML = list.length ? list.map(x => `
    <div class="flex items-center justify-between gap-2 bg-slate-50 border rounded-2xl px-3.5 py-2.5">
      <div><div class="text-xs font-bold">${esc(x.title)}</div>
        <div class="text-[11px] text-slate-500">${esc(x.category)} · <strong class="num">${fmt(x.amount)}</strong> · ${new Date(x.created_at).toLocaleDateString("az")}</div></div>
      <button type="button" data-del-exp="${x.id}" class="p-1.5 bg-white border rounded-xl text-xs cursor-pointer">🗑️</button>
    </div>`).join("") : `<p class="text-xs text-slate-400 text-center py-6">Xərc yoxdur.</p>`;
}

async function addExpense() {
  const category = $("expenseCategory").value, amount = parseFloat($("expenseAmount").value), title = $("expenseTitle").value.trim() || category;
  if (isNaN(amount) || amount <= 0) return showToast("Məbləği daxil edin!");
  const { error } = await _supabase.from("expenses").insert({ category, title, amount });
  if (error) return showToast("Xəta: " + error.message);
  $("expenseAmount").value = ""; $("expenseTitle").value = ""; showToast("Xərc əlavə olundu!"); loadData();
}

async function addPackageExpensePrompt() {
  const n = 50, cost = Math.round(n * S().pkgCost * 100) / 100;
  if (!confirm(`${n} paket alınsın? (${fmt(cost)})`)) return;
  const { error } = await _supabase.from("expenses").insert({ category: "📦 Qablaşdırma", title: `${n} ədəd paket`, amount: cost });
  if (error) return showToast("Xəta: " + error.message);
  await saveSettings({ ...S(), pkgStock: S().pkgStock + n });
  fillSettings(); loadData();
}

function usedUsdForMonth(rid, ym) {
  const usdRate = S().usd || 1;
  const monthOrders = orders.filter(o => recipientIdOf(o) === rid && monthKeyOf(o.created_at) === ym);
  const totalAzn = monthOrders.reduce((s, o) => s + Number(o.cost_price || 0), 0);
  const cargos = [...new Set(monthOrders.map(o => o.cargo_company).filter(Boolean))];
  return { usd: totalAzn / usdRate, count: monthOrders.length, cargos };
}

function renderCustomsList(activeMonth) {
  const months = getAvailableMonths();
  $("customsMonthSelect").innerHTML = months.map(ym => `<option value="${ym}" ${ym === activeMonth ? "selected" : ""}>${ym}</option>`).join("");

  $("recipientsList").innerHTML = recipients.length ? recipients.map(r => {
    const viewRow = activeMonth === currentMonthKey() ? customsUsageRows.find(x => x.recipient_id === r.id) : null;
    const calc = viewRow
      ? { usd: Number(viewRow.used_usd || 0), count: Number(viewRow.order_count || 0), cargos: (viewRow.cargo_companies || "").split(", ").filter(Boolean) }
      : usedUsdForMonth(r.id, activeMonth);
    const u = calc.usd, p = Math.min(100, u / LIMIT_USD * 100), left = LIMIT_USD - u;
    const clr = u >= LIMIT_USD ? "bg-rose-500" : p >= 80 ? "bg-amber-500" : "bg-emerald-500";
    const cargoTxt = calc.cargos.length ? ` · 🚚 ${esc(calc.cargos.join(", "))}` : "";
    return `<div class="bg-slate-50 border rounded-2xl px-3.5 py-3 space-y-2">
      <div class="flex justify-between items-center gap-2 text-xs">
        <span class="font-bold">${esc(r.name)} <span class="font-mono text-indigo-600">${esc(r.fin)}</span><span class="text-slate-500">${cargoTxt}</span></span>
        <span class="font-extrabold num ${left < 0 ? "text-rose-600" : ""}">$${u.toFixed(2)} / $${LIMIT_USD}</span>
      </div>
      <div class="h-2 bg-slate-200 rounded-full overflow-hidden"><div class="${clr} h-full" style="width:${p}%"></div></div>
      <div class="flex justify-between text-[11px] ${left < 0 ? "text-rose-600 font-bold" : "text-slate-500"}">
        <span>${left >= 0 ? `Qalan: $${left.toFixed(2)}` : `$${(-left).toFixed(2)} aşılıb`}</span>
        <span>${calc.count} sifariş (${activeMonth})</span>
      </div>
    </div>`;
  }).join("") : `<p class="text-xs text-slate-400">Gömrük şəxsi əlavə edilməyib.</p>`;
}

function openCustomsModal() {
  const m = $("trackerModal"); m.classList.toggle("hidden");
  if (!m.classList.contains("hidden")) {
    const months = getAvailableMonths();
    const gm = activeGlobalMonth();
    const targetMonth = gm !== "ALL" ? gm : (months.includes(S().customsMonth) ? S().customsMonth : months[0]);
    renderCustomsList(targetMonth);
  }
}

function renderRecipientsSettings() {
  $("settingsRecipientsList").innerHTML = recipients.map(r => `
    <div class="flex items-center justify-between bg-slate-50 border rounded-xl px-3 py-2 text-xs">
      <span class="font-bold">${esc(r.name)} <span class="font-mono text-indigo-600">${esc(r.fin)}</span></span>
      <button type="button" data-del-rec="${r.id}" class="text-rose-600 font-bold cursor-pointer">✕</button>
    </div>`).join("");
}

async function addRecipientFromSettings() {
  const name = $("settingsNewRecipientName").value.trim(), fin = $("settingsNewRecipientFin").value.trim().toUpperCase();
  if (!name || !/^[A-Z0-9]{7}$/.test(fin)) return showToast("Ad və 7 simvolluq FİN yazın!");
  const { error } = await _supabase.from("recipients").insert({ name, fin });
  if (error) return showToast("Xəta: " + error.message);
  $("settingsNewRecipientName").value = ""; $("settingsNewRecipientFin").value = ""; showToast("Əlavə olundu!"); loadData();
}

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
  pendingAvatar = undefined; renderHeader(); showToast("Profil saxlanıldı!");
}

async function savePackageStock() {
  await saveSettings({ ...S(), usd: num("usdRate"), eur: num("eurRate"), cny: num("cnyRate"), pkgCost: num("settingsPackageCost"), pkgStock: parseInt($("settingsPackageStock").value, 10) || 0 });
  showToast("Ayarlar saxlanıldı!"); renderAll(); calculateProfit();
}

function exportToCSV() {
  if (typeof XLSX === "undefined") return showToast("XLSX yüklənmədi.");
  const dt = x => new Date(x.created_at).toLocaleDateString("az");
  const mapOrder = o => {
    const r = recipients.find(x => x.id === recipientIdOf(o)) || {};
    return {
      "№": orderNo(o), "Tarix": dt(o), "Məhsul": o.product_name, "Mağaza": o.store_platform,
      "Qeyd": o.product_note, "Müştəri": o.customer_name, "Nömrə": "+994" + o.customer_phone,
      "Gömrük şəxsi": o.customs_fullname || r.name || "", "FİN": o.customs_fin || r.fin || "",
      "Kargo": o.cargo_company || "", "Status": o.status,
      "Satış (₼)": +o.sell_price, "Ödənilib (₼)": +o.paid_amount, "Maya (₼)": +o.cost_price,
      "Kargo haqqı": +o.cargo_fee, "Valyuta": o.cargo_currency,
      "Borc (₼)": +debtOf(o).toFixed(2), "Mənfəət (₼)": +profitOf(o).toFixed(2)
    };
  };

  const months = getAvailableMonths();
  const wb = XLSX.utils.book_new();

  const summary = months.map(ym => {
    const mo = orders.filter(o => monthKeyOf(o.created_at) === ym);
    const me = expenses.filter(x => monthKeyOf(x.created_at) === ym);
    const turnover = mo.reduce((s, o) => s + Number(o.sell_price || 0), 0);
    const cost = mo.reduce((s, o) => s + Number(o.cost_price || 0), 0);
    const debt = mo.reduce((s, o) => s + debtOf(o), 0);
    const expSum = me.reduce((s, x) => s + Number(x.amount || 0), 0);
    const gross = mo.reduce((s, o) => s + profitOf(o), 0);
    return {
      "Ay": ym, "Sifariş": mo.length, "Dövriyyə (₼)": +turnover.toFixed(2),
      "Maya (₼)": +cost.toFixed(2), "Borc (₼)": +debt.toFixed(2),
      "Xərc (₼)": +expSum.toFixed(2), "Xalis Mənfəət (₼)": +(gross - expSum).toFixed(2)
    };
  });
  summary.push({
    "Ay": "CƏMİ", "Sifariş": orders.length,
    "Dövriyyə (₼)": +orders.reduce((s, o) => s + Number(o.sell_price || 0), 0).toFixed(2),
    "Maya (₼)": +orders.reduce((s, o) => s + Number(o.cost_price || 0), 0).toFixed(2),
    "Borc (₼)": +orders.reduce((s, o) => s + debtOf(o), 0).toFixed(2),
    "Xərc (₼)": +expenses.reduce((s, x) => s + Number(x.amount || 0), 0).toFixed(2),
    "Xalis Mənfəət (₼)": +(orders.reduce((s, o) => s + profitOf(o), 0) - expenses.reduce((s, x) => s + Number(x.amount || 0), 0)).toFixed(2)
  });
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summary), "Xülasə");

  for (const ym of months) {
    const mo = orders.filter(o => monthKeyOf(o.created_at) === ym).map(mapOrder);
    if (mo.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(mo), ym.slice(0, 31));
  }

  if (orders.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(orders.map(mapOrder)), "Hamısı");
  const exps = expenses.map(x => ({ "Ay": monthKeyOf(x.created_at), "Tarix": dt(x), "Kateqoriya": x.category, "Açıqlama": x.title, "Məbləğ (₼)": +x.amount }));
  if (exps.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(exps), "Xərclər");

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
    if (!confirm("Backup əlavə olunsun?")) return;
    const map = {}, strip = ({ id, user_id, seq, ...x }) => x;
    for (const r of b.recipients || []) {
      const { data, error } = await _supabase.from("recipients").insert({ name: r.name, fin: r.fin }).select().single();
      if (error) throw error; map[r.id] = data.id;
    }
    if (b.orders?.length) { const { error } = await _supabase.from("orders").insert(b.orders.map(o => ({ ...strip(o), recipient_id: map[o.recipient_id] || null, customs_recipient_id: map[o.customs_recipient_id] || map[o.recipient_id] || null }))); if (error) throw error; }
    if (b.expenses?.length) { const { error } = await _supabase.from("expenses").insert(b.expenses.map(strip)); if (error) throw error; }
    if (b.settings) await saveSettings({ ...S(), ...b.settings });
    showToast("Backup bərpa olundu!"); fillSettings(); loadData();
  } catch (err) { showToast("Xəta: " + (err.message || err)); }
}

document.addEventListener("change", async e => {
  const sel = e.target.closest("select[data-status]");
  if (sel) await quickChangeStatus(sel.dataset.status, sel.value);
  if (e.target?.id === "customsMonthSelect") {
    await saveSettings({ ...S(), customsMonth: e.target.value });
    setPrefs({ globalMonth: e.target.value });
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
