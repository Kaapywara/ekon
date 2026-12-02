const $ = (selector) => document.querySelector(selector);
const money = (cents) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[character]);
const saleLabel = (id) => `#${String(id).padStart(6, "0")}`;

function readStorage(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}

const saved = readStorage("ekon-pos-v1", {});
let cart = new Map(Array.isArray(saved.cart) ? saved.cart.filter(([id, line]) =>
  Number.isInteger(id) && line?.product?.id === id && Number.isInteger(line.qty) && line.qty > 0
) : []);
let discountCents = Number.isInteger(saved.discountCents) ? saved.discountCents : 0;
let customerName = saved.customerName || "Consumidor final";
let paymentMethod = saved.paymentMethod || null;
let requestKey = saved.requestKey || null;
let suspendedSales = readStorage("ekon-suspended-v1", []);
if (!Array.isArray(suspendedSales)) suspendedSales = [];
let catalogProducts = [];
let category = "Todos";
let activeView = "cart";
let selectedProductId = cart.keys().next().value || null;
let online = false;
let submitting = false;
let submissionUncertain = false;
let receiptSale = null;
let receiptExpanded = false;
let receiptText = "";
let searchTimer;
let searchSequence = 0;
let toastTimer;
let themeSpinTimer;

function saveState() {
  try {
    localStorage.setItem("ekon-pos-v1", JSON.stringify({
      cart: [...cart], discountCents, customerName, paymentMethod, requestKey
    }));
    localStorage.setItem("ekon-suspended-v1", JSON.stringify(suspendedSales));
  } catch { /* A venda ainda funciona durante esta sessao. */ }
}

function showToast(message, kind = "success") {
  const toast = $("#toast");
  toast.textContent = message;
  toast.dataset.kind = kind;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 4000);
}

async function api(path, options = {}) {
  let response;
  try {
    response = await fetch(path, {
      ...options,
      headers: { "Content-Type": "application/json", ...options.headers },
      cache: "no-store"
    });
  } catch {
    throw new Error("Sem conexão com o servidor. Confira se a API do Ekon está aberta.");
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = typeof body?.detail === "string" ? body.detail : `Erro ${response.status} no servidor`;
    throw new Error(detail);
  }
  return body;
}

function setOnline(value) {
  online = value;
  document.documentElement.dataset.connection = value ? "online" : "offline";
  $("#connectionLabel").textContent = value ? "Conectado" : "Sem conexão";
  $("#offlineNotice").classList.toggle("hidden", value);
  $("#finishSale").disabled = !value || !cart.size || submitting;
  $("#newProduct").disabled = !value;
}

async function checkConnection() {
  try {
    await api("/api/health");
    const wasOffline = !online;
    setOnline(true);
    if (wasOffline) await loadProducts($("#productSearch").value.trim());
  } catch {
    setOnline(false);
  }
}

function totals() {
  const subtotal = [...cart.values()].reduce((sum, { product, qty }) => sum + product.price_cents * qty, 0);
  const discount = Math.min(Math.max(discountCents, 0), subtotal);
  return { subtotal, discount, total: subtotal - discount };
}

function invalidateSubmission() {
  if (submissionUncertain) {
    showToast("Confirme ou cancele o envio pendente antes de alterar a venda.", "error");
    return false;
  }
  requestKey = null;
  saveState();
  return true;
}

function renderCart() {
  if (!cart.has(selectedProductId)) selectedProductId = cart.keys().next().value || null;
  $("#cartRows").innerHTML = [...cart].map(([id, { product, qty }]) => `
    <div class="table-row ${id === selectedProductId ? "selected" : ""}" data-row-id="${id}">
      <div class="product-info"><strong>${escapeHtml(product.name)}</strong>
        <small>${escapeHtml(product.detail || product.category)} &middot; COD ${escapeHtml(product.code)}</small>
        ${qty > 10 ? '<span class="item-notice warning">Quantidade incomum</span>' : ""}
      </div>
      <div class="quantity-control">
        <button data-action="decrease" data-id="${id}" aria-label="Diminuir quantidade">-</button>
        <span>${qty}</span>
        <button data-action="increase" data-id="${id}" aria-label="Aumentar quantidade">+</button>
      </div>
      <span>${money(product.price_cents)}</span>
      <strong>${money(product.price_cents * qty)}</strong>
      <button class="remove-button" data-action="remove" data-id="${id}" aria-label="Remover ${escapeHtml(product.name)}">&times;</button>
    </div>`).join("");
  const count = [...cart.values()].reduce((sum, line) => sum + line.qty, 0);
  $("#cartBadge").textContent = count;
  $("#itemCount").textContent = count;
  $("#summaryItemCount").textContent = count;
  $("#emptyCart").classList.toggle("hidden", cart.size > 0);
  $("#suspendSale").disabled = cart.size === 0 || submitting;
  const values = totals();
  $("#subtotal").textContent = money(values.subtotal);
  $("#discountValue").textContent = values.discount ? `- ${money(values.discount)}` : money(0);
  $(".totals-section").classList.toggle("has-discount", values.discount > 0);
  $("#grandTotal").innerHTML = `<small>R$</small> ${(values.total / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  $("#savingText").textContent = values.discount ? `Desconto de ${money(values.discount)} nesta venda` : "Nenhum desconto aplicado";
  renderFocusedItem();
  setOnline(online);
  saveState();
}

function renderFocusedItem() {
  const selected = cart.get(selectedProductId);
  $("#focusedItem").classList.toggle("hidden", !selected);
  if (!selected) return;
  $("#focusedItemName").textContent = `${selected.qty} × ${selected.product.name}`;
  $("#focusedItemTotal").textContent = money(selected.qty * selected.product.price_cents);
}

function renderCategories() {
  const names = ["Todos", ...new Set(catalogProducts.map((product) => product.category))];
  if (!names.includes(category)) category = "Todos";
  $("#categoryFilter").innerHTML = names.map((name) => `
    <button class="${name === category ? "active" : ""}" data-category="${escapeHtml(name)}" type="button">${escapeHtml(name)}</button>`).join("");
}

function renderProducts() {
  const visible = catalogProducts.filter((product) => category === "Todos" || product.category === category);
  $("#productGrid").innerHTML = visible.map((product) => `
    <button class="product-card" data-product-id="${product.id}" type="button">
      <span>${escapeHtml(product.category)}</span><strong>${escapeHtml(product.name)}</strong>
      <small>${escapeHtml(product.detail || product.code)}</small>
      <span class="product-card-footer"><span class="catalog-price"><b>${money(product.price_cents)}</b></span><em>Adicionar</em></span>
    </button>`).join("");
  $("#emptyProducts").classList.toggle("hidden", visible.length > 0);
}

async function loadProducts(query = "") {
  const sequence = ++searchSequence;
  try {
    const result = await api(`/api/products?q=${encodeURIComponent(query)}&limit=100`);
    if (sequence !== searchSequence) return result;
    catalogProducts = result;
    category = "Todos";
    renderCategories();
    renderProducts();
    setOnline(true);
    return result;
  } catch (error) {
    if (sequence === searchSequence) {
      setOnline(false);
      $("#productGrid").innerHTML = "";
      $("#emptyProducts").textContent = error.message;
      $("#emptyProducts").classList.remove("hidden");
    }
    throw error;
  }
}

function setView(view) {
  activeView = view;
  for (const name of ["cart", "products", "history"]) {
    $(`#${name}View`).classList.toggle("hidden", name !== view);
  }
  document.querySelectorAll(".tab-button").forEach((button) => {
    const active = button.dataset.view === view;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  });
  if (view === "history") loadHistory();
}

function addProduct(product, scannerQuery = null) {
  if (!invalidateSubmission()) return;
  const qty = cart.get(product.id)?.qty || 0;
  if (qty >= 999) return showToast("Limite de 999 unidades por produto.", "error");
  cart.set(product.id, { product, qty: qty + 1 });
  selectedProductId = product.id;
  renderCart();
  showToast(`${product.name} adicionado`);
  if (scannerQuery !== null) {
    if ($("#productSearch").value.trim() === scannerQuery) {
      $("#productSearch").value = "";
      setView("cart");
      $("#productSearch").focus();
    }
    const row = document.querySelector(`[data-row-id="${product.id}"]`);
    row?.classList.add("just-added");
    setTimeout(() => row?.classList.remove("just-added"), 450);
  }
}

function changeQuantity(id, delta) {
  if (!invalidateSubmission()) return;
  const line = cart.get(id);
  if (!line) return;
  const next = line.qty + delta;
  if (next > 999) return showToast("Limite de 999 unidades por produto.", "error");
  if (next <= 0) cart.delete(id);
  else cart.set(id, { ...line, qty: next });
  if (!cart.has(selectedProductId)) selectedProductId = cart.keys().next().value || null;
  renderCart();
}

function renderCustomer() {
  $("#customerName").textContent = customerName;
  $("#summaryCustomer").textContent = customerName;
  saveState();
}

function setPayment(method) {
  paymentMethod = method;
  $("#paymentName").textContent = method || "A definir";
  $("#paymentDetail").textContent = method ? "Conferir fora do Ekon" : "Selecionar forma";
  $("#checkoutPaymentName").textContent = method || "A definir";
  document.querySelectorAll(".payment-options button").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.value === method));
  });
  saveState();
}

function renderSuspended() {
  $("#suspendedBadge").textContent = suspendedSales.length;
  $("#suspendedList").innerHTML = suspendedSales.length ? suspendedSales.map((sale) => `
    <div class="suspended-item">
      <div><span class="state-badge suspended">Neste navegador</span><strong>${escapeHtml(sale.customerName)}</strong><span>${sale.count} itens &middot; ${escapeHtml(sale.time)}</span></div>
      <strong>${money(sale.total)}</strong><button data-restore-sale="${sale.id}" type="button">Retomar</button>
    </div>`).join("") : '<div class="empty-state"><strong>Nenhuma venda suspensa</strong></div>';
  saveState();
}

function resetSale() {
  cart.clear();
  discountCents = 0;
  customerName = "Consumidor final";
  paymentMethod = null;
  requestKey = null;
  submissionUncertain = false;
  selectedProductId = null;
  setPayment(null);
  renderCustomer();
  renderCart();
}

function suspendSale() {
  if (!cart.size || submitting || submissionUncertain) return;
  suspendedSales.unshift({
    id: Date.now(), cart: [...cart], discountCents, customerName, paymentMethod,
    count: [...cart.values()].reduce((sum, line) => sum + line.qty, 0), total: totals().total,
    time: new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" }).format(new Date())
  });
  resetSale();
  renderSuspended();
  showToast("Venda suspensa neste navegador.");
}

function restoreSale(id) {
  if (submissionUncertain) return showToast("Confirme o envio pendente antes de retomar outra venda.", "error");
  if (cart.size && !confirm("Suspender a venda atual antes de retomar esta?")) return;
  if (cart.size) suspendSale();
  const index = suspendedSales.findIndex((sale) => sale.id === id);
  if (index < 0) return;
  const sale = suspendedSales.splice(index, 1)[0];
  cart = new Map(sale.cart);
  discountCents = sale.discountCents;
  customerName = sale.customerName;
  selectedProductId = cart.keys().next().value || null;
  setPayment(sale.paymentMethod);
  renderCustomer();
  renderCart();
  renderSuspended();
  $("#suspendedDialog").close();
  setView("cart");
}

async function loadHistory() {
  try {
    const sales = await api("/api/sales?limit=50");
    $("#historyList").innerHTML = sales.map((sale) => `
      <button class="history-row" type="button" data-history-id="${sale.id}">
        <span><strong>Venda ${saleLabel(sale.id)}</strong><small>${escapeHtml(sale.customer_name)} &middot; ${new Date(sale.created_at).toLocaleString("pt-BR")}</small></span>
        <span><strong>${money(sale.total_cents)}</strong><small>${escapeHtml(sale.payment_method)}</small></span>
      </button>`).join("");
    $("#emptyHistory").classList.toggle("hidden", sales.length > 0);
    setOnline(true);
  } catch (error) {
    setOnline(false);
    $("#historyList").innerHTML = "";
    $("#emptyHistory").textContent = error.message;
    $("#emptyHistory").classList.remove("hidden");
  }
}

function renderReceiptItems() {
  const items = receiptSale?.items || [];
  $("#receiptItems").innerHTML = (receiptExpanded ? items : items.slice(0, 5)).map((item) => `
    <div><span>${item.quantity}x ${escapeHtml(item.product_name)}</span><strong>${money(item.line_total_cents)}</strong></div>`).join("");
  const count = items.reduce((sum, item) => sum + item.quantity, 0);
  $("#receiptItemCount").textContent = `${count} ${count === 1 ? "item" : "itens"}`;
  $("#toggleReceiptItems").classList.toggle("hidden", items.length <= 5);
  $("#toggleReceiptItems").textContent = receiptExpanded ? "Mostrar menos" : `Ver todos (${items.length})`;
  $("#toggleReceiptItems").setAttribute("aria-expanded", String(receiptExpanded));
}

function openReceipt(sale, fromHistory = false) {
  receiptSale = sale;
  receiptExpanded = false;
  $("#receiptSale").textContent = `Venda ${saleLabel(sale.id)}`;
  $("#receiptTime").textContent = new Date(sale.created_at).toLocaleString("pt-BR");
  $("#receiptPayment").textContent = `Forma informada: ${sale.payment_method}`;
  $("#receiptTotal").textContent = money(sale.total_cents);
  $("#newSale").textContent = fromHistory ? "Fechar" : "Nova venda";
  renderReceiptItems();
  receiptText = [
    `Ekon - resumo nao fiscal - venda ${saleLabel(sale.id)}`,
    $("#receiptTime").textContent,
    ...sale.items.map((item) => `${item.quantity}x ${item.product_name} - ${money(item.line_total_cents)}`),
    `Subtotal: ${money(sale.subtotal_cents)}`,
    `Desconto: ${money(sale.discount_cents)}`,
    `Total: ${money(sale.total_cents)}`,
    `Forma informada: ${sale.payment_method}`
  ].join("\n");
  $("#receiptDialog").showModal();
}

function updateCheckout() {
  $("#checkoutTotal").textContent = money(totals().total);
  $("#checkoutPaymentName").textContent = paymentMethod || "A definir";
  $("#checkoutError").classList.add("hidden");
}

function openCheckout() {
  if (!cart.size || !online) return;
  updateCheckout();
  if (!$("#checkoutDialog").open) $("#checkoutDialog").showModal();
}

async function finalizeSale() {
  if (submitting) return;
  if (!paymentMethod) {
    $("#checkoutError").textContent = "Escolha a forma informada antes de registrar a venda.";
    $("#checkoutError").classList.remove("hidden");
    $("#checkoutPayment").focus();
    return;
  }
  if (!requestKey) requestKey = crypto.randomUUID();
  saveState();
  submitting = true;
  $("#confirmSale").disabled = true;
  $("#confirmSale").textContent = "Registrando...";
  renderCart();
  try {
    const sale = await api("/api/sales", {
      method: "POST",
      body: JSON.stringify({
        request_key: requestKey,
        items: [...cart].map(([product_id, line]) => ({ product_id, quantity: line.qty })),
        discount_cents: discountCents,
        customer_name: customerName,
        payment_method: paymentMethod
      })
    });
    submissionUncertain = false;
    $("#checkoutDialog").close();
    resetSale();
    openReceipt(sale);
    showToast(`Venda ${saleLabel(sale.id)} registrada no banco.`);
    if (activeView === "history") loadHistory();
  } catch (error) {
    submissionUncertain = error.message.startsWith("Sem conexão");
    if (submissionUncertain) setOnline(false);
    $("#checkoutError").textContent = submissionUncertain
      ? "Não foi possível confirmar o registro. Verifique a conexão e tente novamente; o mesmo envio não cria outra venda."
      : error.message;
    $("#checkoutError").classList.remove("hidden");
  } finally {
    submitting = false;
    $("#confirmSale").disabled = false;
    $("#confirmSale").textContent = "Finalizar venda";
    renderCart();
  }
}

document.addEventListener("click", async (event) => {
  const action = event.target.closest("[data-action]");
  if (action) {
    const id = Number(action.dataset.id);
    selectedProductId = id;
    if (action.dataset.action === "remove") {
      if (invalidateSubmission()) { cart.delete(id); renderCart(); }
    } else changeQuantity(id, action.dataset.action === "increase" ? 1 : -1);
    return;
  }
  const product = event.target.closest("[data-product-id]");
  if (product) { addProduct(catalogProducts.find((item) => item.id === Number(product.dataset.productId))); return; }
  const categoryButton = event.target.closest("[data-category]");
  if (categoryButton) { category = categoryButton.dataset.category; renderCategories(); renderProducts(); return; }
  const restore = event.target.closest("[data-restore-sale]");
  if (restore) { restoreSale(Number(restore.dataset.restoreSale)); return; }
  const history = event.target.closest("[data-history-id]");
  if (history) {
    try { openReceipt(await api(`/api/sales/${Number(history.dataset.historyId)}`), true); }
    catch (error) { showToast(error.message, "error"); }
    return;
  }
  const row = event.target.closest("[data-row-id]");
  if (row) {
    selectedProductId = Number(row.dataset.rowId);
    document.querySelectorAll("[data-row-id]").forEach((item) => item.classList.toggle("selected", item === row));
    renderFocusedItem();
  }
});

document.querySelectorAll(".tab-button").forEach((button) => button.addEventListener("click", () => setView(button.dataset.view)));
$("#openProducts").addEventListener("click", () => setView("products"));
$("#emptyAddProduct").addEventListener("click", () => setView("products"));
$("#refreshHistory").addEventListener("click", loadHistory);
$("#connectionToggle").addEventListener("click", async () => { await checkConnection(); showToast(online ? "Servidor conectado." : "Servidor indisponível.", online ? "success" : "error"); });
$("#productSearch").addEventListener("input", (event) => {
  setView("products");
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadProducts(event.target.value.trim()).catch(() => {}), 180);
});
$("#productSearch").addEventListener("keydown", async (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  clearTimeout(searchTimer);
  const query = event.currentTarget.value.trim();
  if (!query) return;
  try {
    const found = await loadProducts(query);
    const exact = found.find((product) => product.code.toLowerCase() === query.toLowerCase());
    if (exact) addProduct(exact, query);
    else if (!found.length) { showToast("Produto não encontrado. Confira o código ou tente outro nome.", "error"); $("#productSearch").select(); }
  } catch (error) { showToast(error.message, "error"); }
});

const productDialog = $("#productDialog");
$("#newProduct").addEventListener("click", () => { $("#productForm").reset(); $("#productError").classList.add("hidden"); productDialog.showModal(); $("#productCode").focus(); });
$("#productForm").addEventListener("submit", async (event) => {
  if (event.submitter?.value === "cancel") return;
  event.preventDefault();
  const rawPrice = Number($("#productPrice").value);
  if (!Number.isFinite(rawPrice) || rawPrice < 0) return;
  $("#saveProduct").disabled = true;
  try {
    const product = await api("/api/products", { method: "POST", body: JSON.stringify({
      code: $("#productCode").value.trim(), name: $("#productName").value.trim(),
      detail: $("#productDetail").value.trim(), category: $("#productCategory").value.trim(),
      price_cents: Math.round(rawPrice * 100)
    }) });
    productDialog.close();
    $("#productSearch").value = "";
    await loadProducts();
    showToast(`${product.name} cadastrado.`);
  } catch (error) {
    $("#productError").textContent = error.message;
    $("#productError").classList.remove("hidden");
  } finally { $("#saveProduct").disabled = false; }
});

const paymentDialog = $("#paymentDialog");
const openPayment = () => { if (!paymentDialog.open) paymentDialog.showModal(); };
$("#paymentMethod").addEventListener("click", openPayment);
$("#checkoutPayment").addEventListener("click", openPayment);
document.querySelectorAll(".payment-options button").forEach((button) => button.addEventListener("click", () => {
  if (!invalidateSubmission()) return;
  setPayment(button.value);
  updateCheckout();
}));

const discountDialog = $("#discountDialog");
$("#applyDiscount").addEventListener("click", () => {
  $("#discountInput").value = discountCents ? (discountCents / 100).toFixed(2) : "";
  $("#discountError").classList.add("hidden");
  discountDialog.showModal();
});
$("#discountForm").addEventListener("submit", (event) => {
  if (event.submitter?.value === "cancel") return;
  event.preventDefault();
  const value = Math.round((Number($("#discountInput").value) || 0) * 100);
  if (value < 0 || value > totals().subtotal) {
    $("#discountError").textContent = "O desconto deve ficar entre zero e o subtotal.";
    $("#discountError").classList.remove("hidden");
    return;
  }
  if (!invalidateSubmission()) return;
  discountCents = value;
  renderCart();
  discountDialog.close();
});

const customerDialog = $("#customerDialog");
$("#customerButton").addEventListener("click", () => {
  $("#customerInputName").value = customerName === "Consumidor final" ? "" : customerName;
  customerDialog.showModal();
});
$("#customerForm").addEventListener("submit", (event) => {
  if (event.submitter?.value === "cancel") return;
  event.preventDefault();
  if (!invalidateSubmission()) return;
  customerName = event.submitter?.value === "clear" ? "Consumidor final" : $("#customerInputName").value.trim() || "Consumidor final";
  renderCustomer();
  customerDialog.close();
});

$("#suspendSale").addEventListener("click", suspendSale);
$("#openSuspended").addEventListener("click", () => { renderSuspended(); $("#suspendedDialog").showModal(); });
$("#closeSuspended").addEventListener("click", () => $("#suspendedDialog").close());
$("#cancelSale").addEventListener("click", () => {
  if (cart.size && !confirm(submissionUncertain
    ? "O envio pode ter sido registrado. Confira o histórico antes de cancelar. Continuar?"
    : "Cancelar esta venda e remover todos os itens?")) return;
  resetSale();
  showToast("Venda atual limpa.");
});

$("#finishSale").addEventListener("click", openCheckout);
$("#closeCheckout").addEventListener("click", () => $("#checkoutDialog").close());
$("#backCheckout").addEventListener("click", () => $("#checkoutDialog").close());
$("#confirmSale").addEventListener("click", finalizeSale);
$("#toggleReceiptItems").addEventListener("click", () => { receiptExpanded = !receiptExpanded; renderReceiptItems(); });
function closeReceipt() { $("#receiptDialog").close(); $("#productSearch").focus(); }
$("#closeReceipt").addEventListener("click", closeReceipt);
$("#newSale").addEventListener("click", closeReceipt);
$("#printReceipt").addEventListener("click", () => window.print());
window.addEventListener("beforeprint", () => { receiptExpanded = true; renderReceiptItems(); });
window.addEventListener("afterprint", () => { receiptExpanded = false; renderReceiptItems(); });
$("#copyReceipt").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(receiptText); showToast("Resumo copiado."); }
  catch { showToast("Não foi possível copiar o resumo.", "error"); }
});

function applyTheme(theme, animate = false) {
  if (animate) {
    const symbol = document.querySelector(".brand-symbol");
    symbol?.classList.remove("theme-spin");
    if (symbol) void symbol.offsetWidth;
    symbol?.classList.add("theme-spin");
    clearTimeout(themeSpinTimer);
    themeSpinTimer = setTimeout(() => symbol?.classList.remove("theme-spin"), 700);
  }
  document.documentElement.dataset.theme = theme;
  $("#themeLabel").textContent = theme === "dark" ? "Modo claro" : "Modo escuro";
  $("#themeToggle").setAttribute("aria-pressed", String(theme === "dark"));
  try { localStorage.setItem("ekon-theme", theme); } catch { /* Preferencia opcional. */ }
}
$("#themeToggle").addEventListener("click", () => applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark", true));
function updateClock() {
  $("#currentDate").textContent = new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit"
  }).format(new Date());
}
document.addEventListener("keydown", (event) => {
  const openDialog = document.querySelector("dialog[open]");
  if (openDialog && event.key !== "F10" && event.key !== "Escape") return;
  const editing = event.target.matches("input, textarea");
  if (event.key === "F2") { event.preventDefault(); $("#productSearch").focus(); $("#productSearch").select(); }
  if (event.key === "F4") { event.preventDefault(); $("#customerButton").click(); }
  if (event.key === "F6") { event.preventDefault(); $("#applyDiscount").click(); }
  if (event.key === "F8") { event.preventDefault(); openPayment(); }
  if (event.key === "F10") {
    event.preventDefault();
    if (!openDialog) openCheckout();
    else if (openDialog === $("#checkoutDialog")) finalizeSale();
  }
  if (event.key === "Escape" && !openDialog && activeView === "products") setView("cart");
  if (!editing && (event.key === "+" || event.key === "=")) { event.preventDefault(); changeQuantity(selectedProductId, 1); }
  if (!editing && event.key === "-") { event.preventDefault(); changeQuantity(selectedProductId, -1); }
});

async function start() {
  applyTheme(readStorage("ekon-theme", "light"));
  setPayment(paymentMethod);
  renderCustomer();
  renderCart();
  renderSuspended();
  updateClock();
  await checkConnection();
  if (online && cart.size) {
    let changed = false;
    for (const [id, line] of cart) {
      try {
        const product = await api(`/api/products/${id}`);
        if (product.price_cents !== line.product.price_cents) changed = true;
        cart.set(id, { ...line, product });
      } catch { /* A API validara o produto quando a venda for registrada. */ }
    }
    if (changed) { requestKey = null; showToast("Preços do carrinho atualizados pelo catálogo."); }
    renderCart();
  }
  setInterval(checkConnection, 15000);
  setInterval(updateClock, 30000);
}
start();
