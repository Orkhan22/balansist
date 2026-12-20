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
// Kargo maya/alış qiymətinə daxildir; reklam və paket əlavə xərc kimi kənarda qalır
const profitOf = o => Number(o.sell_price || 0) - Number(o.cost_price || 0);
const debtOf = o => Math.max(0, Number(o.sell_price || 0) - Number(o.paid_amount || 0));
const recipientIdOf = o => o.customs_recipient_id || o.recipient_id || "";

function matchesStatusFilter(o, st) {
  if (!st) return true;
  if (st === "DEBT_ONLY") return debtOf(o) > 0;
  if (st === "NO_CUSTOMS") return !recipientIdOf(o);
  return o.status === st;
}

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

function openCustomsModal() {
  const modal = $("trackerModal");
  if (!modal) return;
  if (!modal.classList.contains("hidden")) {
    modal.classList.add("hidden");
    return;
  }
  modal.classList.remove("hidden");
  const ym = S().customsMonth || (activeGlobalMonth() === "ALL" ? getAvailableMonths()[0] : activeGlobalMonth());
  renderCustomsList(ym);
}

function closeCustomsModal() {
  $("trackerModal")?.classList.add("hidden");
}

function bindEvents() {
  if (bindEvents._done) return;
  bindEvents._done = true;

  $("customsMonthSelect")?.addEventListener("change", e => {
    const ym = e.target.value;
    saveSettings({ ...S(), customsMonth: ym });
    renderCustomsList(ym);
  });

  $("trackerModal")?.addEventListener("click", e => {
    if (e.target === $("trackerModal")) closeCustomsModal();
  });

  document.addEventListener("change", async e => {
    const statusSel = e.target.closest("select[data-status]");
    if (statusSel) return quickChangeStatus(statusSel.dataset.status, statusSel.value);

    const customsSel = e.target.closest("select[data-customs]");
    if (customsSel) return quickAssignCustoms(customsSel.dataset.customs, customsSel.value);
  });

  document.addEventListener("click", async e => {
    const waBtn = e.target.closest("[data-wa]");
    if (waBtn) return sendWhatsAppReminder(waBtn.dataset.wa);

    const editBtn = e.target.closest("[data-edit]");
    if (editBtn) return editOrder(editBtn.dataset.edit);

    const delOrderBtn = e.target.closest("[data-del-order]");
    if (delOrderBtn) return deleteOrder(delOrderBtn.dataset.delOrder);

    const payBtn = e.target.closest("[data-pay-debt]");
    if (payBtn) return payRemainingDebt(payBtn.dataset.payDebt);

    const partBtn = e.target.closest("[data-part-pay]");
    if (partBtn) return addPartialPayment(partBtn.dataset.partPay);

    const delExpBtn = e.target.closest("[data-del-exp]");
    if (delExpBtn) return deleteExpense(delExpBtn.dataset.delExp);
  });
}

document.addEventListener("DOMContentLoaded", () => {
  bindEvents();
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
  if ($("userGreeting")) $("userGreeting").innerText = full;
  if ($("userCompanyInfo")) $("userCompanyInfo").innerText = p.company || "Balansist";
  if ($("appUserInitial")) $("appUserInitial").innerText = (full[0] || "B").toUpperCase();
  const av = userAvatar();
  $("appUserAvatarImg")?.classList.toggle("hidden", !av);
  $("appUserInitial")?.classList.toggle("hidden", !!av);
  if (av && $("appUserAvatarImg")) $("appUserAvatarImg").src = av;
}

const TAB_ON = "px-3 py-1.5 text-xs font-extrabold rounded-xl bg-indigo-600 text-white shadow-xs cursor-pointer";
const TAB_OFF = "px-3 py-1.5 text-xs font-bold text-slate-600 hover:text-slate-900 rounded-xl cursor-pointer";
function switchTab(tab) {
  ["dashboard", "orders", "expenses", "settings"].forEach(t => {
    const N = t[0].toUpperCase() + t.slice(1);
    $(`tab${N}Content`)?.classList.toggle("hidden", t !== tab);
    if ($(`tab${N}Btn`)) $(`tab${N}Btn`).className = t === tab ? TAB_ON : TAB_OFF;
  });
}

function showToast(text) {
  const t = $("toastNotification");
  if (!t || !$("toastText")) return console.log(text);
  $("toastText").innerText = text;
  t.classList.remove("hidden");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => t.classList.add("hidden"), 3000);
}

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
  syncMonthSelect();
  const gm = activeGlobalMonth();
  const scopedOrders = gm === "ALL" ? orders : orders.filter(o => monthKeyOf(o.created_at) === gm);
  const scopedExpenses = gm === "ALL" ? expenses : expenses.filter(x => monthKeyOf(x.created_at) === gm);

  const turn = scopedOrders.reduce((s, o) => s + Number(o.sell_price || 0), 0);
  const grossProfit = scopedOrders.reduce((s, o) => s + profitOf(o), 0);
  const totExp = scopedExpenses.reduce((s, x) => s + Number(x.amount || 0), 0);
  const net = grossProfit - totExp;

  if ($("statTotalTurnover")) $("statTotalTurnover").innerText = fmt(turn);
  if ($("statTurnoverBadge")) $("statTurnoverBadge").innerText = gm === "ALL" ? "Bütün dövr" : `${gm} dövriyyəsi`;
  if ($("statNetProfit")) {
    $("statNetProfit").innerText = fmt(net);
    $("statNetProfit").className = "text-lg font-black num " + (net < 0 ? "text-rose-600" : "text-indigo-600");
  }
  if ($("statTotalCost")) $("statTotalCost").innerText = fmt(scopedOrders.reduce((s, o) => s + Number(o.cost_price || 0), 0));
  if ($("statTotalDebt")) $("statTotalDebt").innerText = fmt(scopedOrders.reduce((s, o) => s + debtOf(o), 0));
  if ($("statTotalExpenses")) $("statTotalExpenses").innerText = fmt(totExp);

  const stock = S().pkgStock;
  $("packageWarningBanner")?.classList.toggle("hidden", stock > LOW_STOCK);
  if ($("warningPackageCount")) $("warningPackageCount").innerText = stock;
  if ($("editOrderId") && !$("editOrderId").value && $("nextIdPreview")) {
    $("nextIdPreview").innerText = "#ORD-" + String(Math.max(0, ...orders.map(o => o.seq || 0)) + 1).padStart(4, "0");
  }

  fillRecipientSelects();
  renderDashboardOrders();
  updateOrdersUI();
  renderExpenses();
  renderRecipientsSettings();
  renderCustomsList(S().customsMonth || (gm === "ALL" ? getAvailableMonths()[0] : gm));
}

function fillRecipientSelects() {
  const opts = recipients.map(r => `<option value="${esc(r.id)}">${esc(r.name)} (${esc(r.fin)})</option>`).join("");
  const a = $("recipientSelect"), b = $("filterRecipient");
  if (a) { const va = a.value; a.innerHTML = `<option value="">— seçilməyib —</option>` + opts; a.value = va; }
  if (b) { const vb = b.value; b.innerHTML = `<option value="">Gömrük Şəxsi</option>` + opts; b.value = vb; }
}

function calculateProfit() {
  const p = num("sellPrice") - num("costPrice");
  if ($("liveDebt")) $("liveDebt").innerText = Math.max(0, num("sellPrice") - num("paidAmount")).toFixed(2) + " ₼";
  if ($("liveProfit")) {
    $("liveProfit").innerText = p.toFixed(2) + " ₼";
    $("liveProfit").className = "font-extrabold num " + (p < 0 ? "text-rose-600" : "text-emerald-600");
  }
}

async function saveOrder(e) {
  e.preventDefault();
  const phone = $("customerPhone").value.trim();
  if (!/^\d{9}$/.test(phone)) return showToast("Nömrə 9 rəqəm olmalıdır (məs: 501234567)!");
  if (num("costPrice") <= 0) return showToast("Maya qiyməti mütləq daxil edilməlidir!");

  const recipientId = $("recipientSelect").value || null;
  const recObj = recipients.find(r => String(r.id) === String(recipientId));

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
    cargo_company: val("cargoCompany") || null,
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

async function quickAssignCustoms(orderId, recId) {
  const rec = recipients.find(r => String(r.id) === String(recId));
  const patch = rec
    ? { recipient_id: rec.id, customs_recipient_id: rec.id, customs_fullname: rec.name, customs_fin: rec.fin }
    : { recipient_id: null, customs_recipient_id: null, customs_fullname: null, customs_fin: null };
  const { error } = await _supabase.from("orders").update(patch).eq("id", orderId);
  if (error) return showToast("Xəta: " + error.message);
  showToast(rec ? `Gömrük bağlandı: ${rec.name}` : "Gömrük bağlantısı silindi");
  loadData();
}

async function quickChangeStatus(id, status) {
  const { error } = await _supabase.from("orders").update({ status }).eq("id", id);
  if (error) return showToast("Xəta: " + error.message);
  showToast(`Status: ${status}`); loadData();
}

async function deleteOrder(id) {
  if (!confirm("Sifarişi silmək istəyirsən?")) return;
  const { error } = await _supabase.from("orders").delete().eq("id", id);
  if (error) return showToast("Xəta: " + error.message);
  showToast("Sifariş silindi."); loadData();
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
  if ($("formTitleText")) $("formTitleText").innerText = "✏️ Sifarişi redaktə et";
  if ($("nextIdPreview")) $("nextIdPreview").innerText = orderNo(o);
  if ($("submitOrderBtn")) $("submitOrderBtn").innerText = "Dəyişiklikləri Saxla";
  $("cancelEditBtn")?.classList.remove("hidden");
  calculateProfit(); switchTab("dashboard"); window.scrollTo({ top: 0, behavior: "smooth" });
}

function resetOrderForm() {
  $("orderForm")?.reset();
  if ($("editOrderId")) $("editOrderId").value = "";
  if ($("formTitleText")) $("formTitleText").innerText = "➕ Yeni Sifariş";
  if ($("submitOrderBtn")) $("submitOrderBtn").innerText = "Sifarişi Yadda Saxla";
  $("cancelEditBtn")?.classList.add("hidden");
  calculateProfit(); renderAll();
}

function resetFilters() {
  ["searchInput", "filterStatus", "filterRecipient", "filterDate"].forEach(i => { if ($(i)) $(i).value = ""; });
  updateOrdersUI();
}

const STATUS_CLR = {
  "Sifariş gözləyir": "bg-amber-50 text-amber-700 border-amber-200",
  "Sifariş olundu / Yolda": "bg-sky-50 text-sky-700 border-sky-200",
  "Anbarda": "bg-violet-50 text-violet-700 border-violet-200",
  "Təhvil verildi": "bg-emerald-50 text-emerald-700 border-emerald-200"
};

function renderQuickCustomsControl(o) {
  if (recipientIdOf(o)) return "";
  const opts = recipients.map(r => `<option value="${esc(r.id)}">${esc(r.name)} (${esc(r.fin)})</option>`).join("");
  return `<select data-customs="${esc(o.id)}" class="px-2 py-1.5 rounded-xl border border-amber-300 bg-amber-50 text-amber-900 text-[11px] font-bold cursor-pointer"><option value="">⚠️ Gömrük seç...</option>${opts}</select>`;
}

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
        ${(recLabel || o.cargo_company) ? `<div class="text-[10px] text-slate-500">🛃 ${esc(recLabel || "Seçilməyib")}${finLabel ? ` (${esc(finLabel)})` : ""}${o.cargo_company ? ` · 🚚 ${esc(o.cargo_company)}` : ""}</div>` : `<div class="text-[10px] text-amber-700 font-semibold">⚠️ Gömrük seçilməyib</div>`}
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
      ${renderQuickCustomsControl(o)}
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
    matchesStatusFilter(o, st)
  );
  if ($("dashOrdersCountBadge")) $("dashOrdersCountBadge").innerText = `${list.length} sifariş`;
  if ($("dashOrdersList")) $("dashOrdersList").innerHTML = list.length ? list.map(orderCardHTML).join("") : `<p class="text-xs text-slate-400 text-center py-8">Sifariş tapılmadı.</p>`;
}

function updateOrdersUI() {
  const gm = activeGlobalMonth();
  const q = ($("searchInput")?.value || "").trim().toLowerCase();
  const st = $("filterStatus")?.value || "";
  const rc = $("filterRecipient")?.value || "";
  const dt = $("filterDate")?.value || "";
  const list = orders.filter(o =>
    (gm === "ALL" || monthKeyOf(o.created_at) === gm) &&
    (!q || [o.customer_name, o.customer_phone, o.product_name, o.cargo_company, o.customs_fullname, o.customs_fin, orderNo(o)].some(v => String(v || "").toLowerCase().includes(q))) &&
    matchesStatusFilter(o, st) &&
    (!rc || recipientIdOf(o) === rc) &&
    (!dt || new Date(o.created_at).toLocaleDateString("sv") === dt));
  if ($("ordersCountBadge")) $("ordersCountBadge").innerText = `${list.length} sifariş`;
  if ($("ordersTotalSumBadge")) $("ordersTotalSumBadge").innerText = list.reduce((s, o) => s + Number(o.sell_price), 0).toFixed(2) + " ₼";
  if ($("ordersList")) $("ordersList").innerHTML = list.length ? list.map(orderCardHTML).join("") : `<p class="text-xs text-slate-400 text-center py-8 col-span-full">Sifariş tapılmadı.</p>`;
}

function renderExpenses() {
  const gm = activeGlobalMonth();
  const list = gm === "ALL" ? expenses : expenses.filter(x => monthKeyOf(x.created_at) === gm);
  if ($("expensesTotalBadge")) $("expensesTotalBadge").innerText = "Cəmi: " + list.reduce((s, x) => s + Number(x.amount), 0).toFixed(2) + " ₼";
  if ($("expensesFullListContainer")) {
    $("expensesFullListContainer").innerHTML = list.length ? list.map(x => `
      <div class="flex items-center justify-between gap-2 bg-slate-50 border rounded-2xl px-3.5 py-2.5">
        <div><div class="text-xs font-bold">${esc(x.title)}</div>
          <div class="text-[11px] text-slate-500">${esc(x.category)} · <strong class="num">${fmt(x.amount)}</strong> · ${new Date(x.created_at).toLocaleDateString("az")}</div></div>
        <button type="button" data-del-exp="${x.id}" class="p-1.5 bg-white border rounded-xl text-xs cursor-pointer">🗑️</button>
      </div>`).join("") : `<p class="text-xs text-slate-400 text-center py-6">Xərc yoxdur.</p>`;
  }
}

async function addExpense() {
  const category = $("expenseCategory").value, amount = parseFloat($("expenseAmount").value), title = $("expenseTitle").value.trim() || category;
  if (isNaN(amount) || amount <= 0) return showToast("Məbləği daxil edin!");
  const { error } = await _supabase.from("expenses").insert({ category, title, amount });
  if (error) return showToast("Xəta: " + error.message);
  $("expenseAmount").value = ""; $("expenseTitle").value = ""; showToast("Xərc əlavə olundu!"); loadData();
}

async function deleteExpense(id) {
  if (!confirm("Xərci silmək istəyirsən?")) return;
  const { error } = await _supabase.from("expenses").delete().eq("id", id);
  if (error) return showToast("Xəta: " + error.message);
  showToast("Xərc silindi."); loadData();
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
  const sel = $("customsMonthSelect"), listEl = $("recipientsList");
  if (!sel || !listEl) return;
  const months = getAvailableMonths();
  const ym = months.includes(activeMonth) ? activeMonth : months[0];
  sel.innerHTML = months.map(m => `<option value="${m}" ${m === ym ? "selected" : ""}>${m}</option>`).join("");
  listEl.innerHTML = recipients.length ? recipients.map(r => {
    const u = usedUsdForMonth(r.id, ym);
    const pct = Math.min(100, (u.usd / LIMIT_USD) * 100);
    return `<div class="bg-slate-50 border rounded-2xl p-3 space-y-1.5">
      <div class="flex justify-between items-center text-xs">
        <span class="font-extrabold">${esc(r.name)} <span class="font-mono text-slate-500">(${esc(r.fin)})</span></span>
        <span class="font-bold num ${u.usd > LIMIT_USD ? "text-rose-600" : "text-slate-700"}">$${u.usd.toFixed(2)} / $${LIMIT_USD}</span>
      </div>
      <div class="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
        <div class="h-full ${u.usd > LIMIT_USD ? "bg-rose-500" : "bg-indigo-600"}" style="width:${pct}%"></div>
      </div>
      <div class="text-[10px] text-slate-500">${u.count} sifariş${u.cargos.length ? ` · ${esc(u.cargos.join(", "))}` : ""}</div>
    </div>`;
  }).join("") : `<p class="text-xs text-slate-400">Gömrük şəxsi yoxdur.</p>`;
}

function renderRecipientsSettings() {
  if (!$("settingsRecipientsList")) return;
  $("settingsRecipientsList").innerHTML = recipients.map(r => `<div class="text-xs py-1 border-b last:border-0">${esc(r.name)} · <span class="font-mono">${esc(r.fin)}</span></div>`).join("");
}

function fillSettings() {
  const s = S();
  if ($("usdRate")) $("usdRate").value = s.usd;
  if ($("eurRate")) $("eurRate").value = s.eur;
  if ($("cnyRate")) $("cnyRate").value = s.cny;
  if ($("settingsPackageCost")) $("settingsPackageCost").value = s.pkgCost;
  if ($("settingsPackageStock")) $("settingsPackageStock").value = s.pkgStock;
  const p = getPrefs().profile || {};
  if ($("settingsName")) $("settingsName").value = p.first_name || "";
  if ($("settingsSurname")) $("settingsSurname").value = p.last_name || "";
  if ($("settingsCompanyName")) $("settingsCompanyName").value = p.company || "";
}

async function addRecipientFromSettings() {
  const name = val("settingsNewRecipientName");
  const fin = val("settingsNewRecipientFin").toUpperCase();
  if (!name || fin.length !== 7) return showToast("Ad və 7 simvolluq FİN daxil edin!");
  const { error } = await _supabase.from("recipients").insert({ name, fin });
  if (error) return showToast("Xəta: " + error.message);
  $("settingsNewRecipientName").value = "";
  $("settingsNewRecipientFin").value = "";
  showToast("Gömrük şəxsi əlavə olundu!");
  loadData();
}

async function savePackageStock() {
  await saveSettings({
    ...S(),
    usd: num("usdRate") || 1.7,
    eur: num("eurRate") || 1.85,
    cny: num("cnyRate") || 0.24,
    pkgCost: num("settingsPackageCost") || 0.15,
    pkgStock: parseInt($("settingsPackageStock")?.value, 10) || 0
  });
  showToast("Ayarlar saxlandı!");
  renderAll();
}

function saveProfileSettings() {
  setPrefs({
    profile: {
      ...(getPrefs().profile || {}),
      first_name: val("settingsName"),
      last_name: val("settingsSurname"),
      company: val("settingsCompanyName"),
      avatar_url: pendingAvatar !== undefined ? pendingAvatar : (getPrefs().profile || {}).avatar_url || ""
    }
  });
  pendingAvatar = undefined;
  renderHeader();
  showToast("Profil yeniləndi!");
}

function previewSettingsAvatar(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    pendingAvatar = reader.result;
    $("settingsAvatarPreview")?.classList.remove("hidden");
    $("settingsAvatarPlaceholder")?.classList.add("hidden");
    if ($("settingsAvatarPreview")) $("settingsAvatarPreview").src = reader.result;
    $("removeAvatarBtn")?.classList.remove("hidden");
  };
  reader.readAsDataURL(file);
}

function removeAvatar() {
  pendingAvatar = "";
  $("settingsAvatarPreview")?.classList.add("hidden");
  $("settingsAvatarPlaceholder")?.classList.remove("hidden");
  $("removeAvatarBtn")?.classList.add("hidden");
}

function exportToCSV() {
  if (typeof XLSX === "undefined") return showToast("XLSX kitabxanası tapılmadı.");
  const wb = XLSX.utils.book_new();
  const months = getAvailableMonths();
  const rowOf = o => ({
    ID: o.id, No: orderNo(o), Ay: monthKeyOf(o.created_at), Müştəri: o.customer_name || "",
    Məhsul: o.product_name || "", Kargo: o.cargo_company || "", Gömrük: o.customs_fullname || "",
    FİN: o.customs_fin || "", Status: o.status || "", Maya: Number(o.cost_price || 0),
    Satış: Number(o.sell_price || 0), Ödənilib: Number(o.paid_amount || 0),
    Borc: debtOf(o), Mənfəət: profitOf(o)
  });

  const summary = months.map(m => {
    const mo = orders.filter(o => monthKeyOf(o.created_at) === m);
    const mx = expenses.filter(x => monthKeyOf(x.created_at) === m);
    const gross = mo.reduce((s, o) => s + profitOf(o), 0);
    const expTotal = mx.reduce((s, x) => s + Number(x.amount || 0), 0);
    return {
      Ay: m, Sifariş: mo.length, Gömrüksüz: mo.filter(o => !recipientIdOf(o)).length,
      Satış: mo.reduce((s, o) => s + Number(o.sell_price || 0), 0),
      Maya: mo.reduce((s, o) => s + Number(o.cost_price || 0), 0),
      Borc: mo.reduce((s, o) => s + debtOf(o), 0),
      Brüt_Mənfəət: gross,
      Xərc: expTotal,
      Xalis_Mənfəət: gross - expTotal
    };
  });
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summary), "Xülasə");
  months.forEach(m => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(orders.filter(o => monthKeyOf(o.created_at) === m).map(rowOf)), m));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(orders.map(rowOf)), "Hamısı");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(expenses.map(x => ({
    Ay: monthKeyOf(x.created_at), Kateqoriya: x.category, Başlıq: x.title, Məbləğ: Number(x.amount || 0)
  }))), "Xərclər");
  XLSX.writeFile(wb, "balansist_hesabat.xlsx");
}

function exportBackupData() {
  const blob = new Blob([JSON.stringify({ orders, expenses, recipients, prefs: getPrefs() }, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `balansist_backup_${currentMonthKey()}.json`;
  a.click();
}

async function importBackupData(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  const data = JSON.parse(await file.text());
  if (data.prefs) localStorage.setItem(LOCAL_PREFS_KEY, JSON.stringify(data.prefs));
  showToast("Backup oxundu (bazaya yazmaq üçün ayrıca yoxla).");
}
