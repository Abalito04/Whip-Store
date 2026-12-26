(function () {
  function fmt(n) {
    const val = Number(n) || 0;
    const neg = val < 0 ? "-" : "";
    const totalCents = Math.round(Math.abs(val) * 100);
    const cents = totalCents % 100;
    const intPart = Math.floor(totalCents / 100)
      .toString()
      .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    return cents > 0 ? `${neg}$ ${intPart},${String(cents).padStart(2, "0")}` : `${neg}$ ${intPart}`;
  }

  function cldUrl(url, width = 480) {
    const u = String(url || "").trim();
    if (!u) return u;
    const w = Number(width) >= 800 ? 1000 : 480;
    const proxyMatch = u.match(/^(?:https?:\/\/[^/]+)?\/cdn-img\/\d+\/([a-z0-9_-]{2,40})\/(.+?)\.(?:webp|jpg)$/i);
    if (proxyMatch) {
      const origRest = proxyMatch[2];
      if (!origRest.includes("..") && /^[A-Za-z0-9_./%-]+$/.test(origRest)) {
        return `/cdn-img/${w}/${proxyMatch[1].toLowerCase()}/${origRest}.webp`;
      }
      return u;
    }
    const cldMatch = u.match(/^https?:\/\/res\.cloudinary\.com\/([a-z0-9_-]{2,40})\/image\/upload\/(.+)$/i);
    if (!cldMatch) return u;
    const cloud = cldMatch[1].toLowerCase();
    let rest = cldMatch[2].split("?")[0].split("#")[0].replace(/^\/+/, "");
    while (rest.includes("/")) {
      const slashIdx = rest.indexOf("/");
      const firstSeg = rest.slice(0, slashIdx);
      if (firstSeg.includes(",") || /^(?:f_|q_|w_|h_|c_|dpr_|ar_|e_|g_|fl_)/.test(firstSeg)) {
        rest = rest.slice(slashIdx + 1);
      } else {
        break;
      }
    }
    if (!rest || rest.includes("..") || rest.includes("://") || !/^[A-Za-z0-9_./%-]+$/.test(rest)) {
      return u;
    }
    return `/cdn-img/${w}/${cloud}/${rest}.webp`;
  }

  function fmtInputARS(val, allowZero = false) {
    if (val === null || val === undefined || val === "") return "";
    if (typeof val === "number") {
      if (!Number.isFinite(val) || (val < 0) || (!allowZero && val === 0)) return "";
      if (val === 0) return "0";
      const hasCents = Math.round(val * 100) % 100 !== 0;
      const fixed = hasCents ? val.toFixed(2) : String(Math.round(val));
      const [iPart, dPart] = fixed.split(".");
      const iFmt = iPart.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
      return dPart ? `${iFmt},${dPart}` : iFmt;
    }
    const cleaned = String(val).replace(/[^\d,]/g, "");
    if (!cleaned) return "";
    const parts = cleaned.split(",");
    const intRaw = parts[0].replace(/^0+(?=\d)/, "");
    const intFmt = intRaw.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    if (parts.length > 1) {
      const dec = parts.slice(1).join("").slice(0, 2);
      return `${intFmt || "0"},${dec}`;
    }
    return intFmt;
  }

  function parseInputARS(str) {
    const cleaned = String(str ?? "").trim().replace(/\./g, "").replace(",", ".");
    const num = parseFloat(cleaned);
    return Number.isFinite(num) && num > 0 ? Math.round(num) : 0;
  }

  document.addEventListener("input", (e) => {
    const el = e.target;
    if (!el || !el.classList || !el.classList.contains("ars-price-input")) return;
    const oldVal = el.value;
    const caret = el.selectionStart ?? oldVal.length;
    const sigBefore = oldVal.slice(0, caret).replace(/[^\d,]/g, "").length;
    const formatted = fmtInputARS(oldVal);
    if (formatted === oldVal) return;
    el.value = formatted;
    let seen = 0;
    let newCaret = formatted.length;
    for (let i = 0; i < formatted.length; i++) {
      if (/[\d,]/.test(formatted[i])) seen++;
      if (seen >= sigBefore) {
        newCaret = sigBefore === 0 ? 0 : i + 1;
        break;
      }
    }
    try {
      el.setSelectionRange(newCaret, newCaret);
    } catch {
      // ignore
    }
  });
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const state = {
    products: [],
    lowStock: [],
    activeSession: null,
    closedSessions: [],
    recentSales: [],
    recentMovements: [],
    andreaniOrigin: { code: "", name: "", address: "" },
    andreaniOriginBranches: null,
    cart: [], // { variant_id, product_id, name, size, color, sku, price, stock, quantity }
    selectedCategory: "todas",
    selectedSubcat: "",
    selectedBrand: "TODAS",
    posCatalogLimit: 24,
    salesFilter: "ALL",
    stockCategory: "todas",
    stockSubcat: "",
    stockBrand: "TODAS",
    stockPage: 1,
    stockPageSize: 10,
    activeColorByProduct: {},
    channel: "LOCAL",
    paymentMethod: "EFECTIVO",
    priceMode: "CASH",
  };

  function toast(msg, isError = false) {
    const el = document.getElementById("posToast");
    if (!el) return;
    el.textContent = msg;
    el.className = "pos-toast show" + (isError ? " error" : "");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), 2800);
  }

  // ---------------- LOGIN ----------------
  const loginForm = document.getElementById("posLoginForm");
  if (loginForm) {
    loginForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = document.getElementById("posLoginEmail").value.trim();
      const password = document.getElementById("posLoginPassword").value.trim();
      const err = document.getElementById("posLoginError");
      err.textContent = "";
      try {
        const res = await fetch("/api/admin/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password }),
        });
        const data = await res.json();
        if (data.ok) {
          window.location.reload();
        } else {
          err.textContent = data.error || "Error de acceso";
        }
      } catch {
        err.textContent = "Error de conexión.";
      }
    });
    return;
  }

  // ---------------- STATE FETCH ----------------
  async function loadState() {
    try {
      const res = await fetch("/api/pos/state");
      if (res.status === 401) {
        window.location.reload();
        return;
      }
      const data = await res.json();
      if (!data.ok) return;

      state.products = data.products || [];
      state.lowStock = data.low_stock || [];
      state.activeSession = data.active_session || null;
      state.closedSessions = data.closed_sessions || [];
      state.recentSales = data.recent_sales || [];
      state.recentMovements = data.recent_movements || [];
      state.andreaniOrigin = data.andreani_origin || { code: "", name: "", address: "" };
      renderAndreaniOriginSummary();

      renderHeaderStatus();
      renderBrands();
      renderCatalog();
      renderStockTab();
      renderCart();
      renderCashTab();
      renderStockMovementsTab();
      renderRecentSalesTab();
      if (currentDetailOrderId !== null && document.getElementById("orderDetailModal")?.classList.contains("open")) {
        const stillExists = state.recentSales.some((x) => x.id === currentDetailOrderId);
        if (stillExists) {
          openOrderDetail(currentDetailOrderId);
        } else {
          closeOrderDetail();
        }
      }
    } catch (e) {
      toast("No se pudo actualizar el estado del POS", true);
    }
  }

  function renderHeaderStatus() {
    const pill = document.getElementById("cashStatusPill");
    const dot = document.getElementById("cashStatusDot");
    const txt = document.getElementById("cashStatusText");
    if (!pill) return;
    if (state.activeSession) {
      pill.className = "pos-status-pill open";
      dot.textContent = "🟢";
      txt.textContent = "Caja Abierta · " + fmt(state.activeSession.expected_cash);
    } else {
      pill.className = "pos-status-pill closed";
      dot.textContent = "🔴";
      txt.textContent = "Caja Cerrada (Abrir)";
    }
  }

  // ---------------- CATALOG & SCANNER ----------------
  function matchesPosCategory(p, cat) {
    if (cat === "todas") return true;
    if (cat === "outlet") return Boolean(p.is_outlet);
    if (p.category_slug !== cat) return false;
    if (cat === "indumentaria" && state.selectedSubcat) {
      return (p.subcategory || "") === state.selectedSubcat;
    }
    return true;
  }

  function renderBrands() {
    const activeProds = state.products.filter((p) => p.is_active);
    const setCnt = (id, n) => {
      const el = document.getElementById(id);
      if (el) el.textContent = `${n} u.`;
    };
    setCnt("posCatCountTodas", activeProds.length);
    setCnt("posCatCountCascos", activeProds.filter((p) => p.category_slug === "cascos").length);
    setCnt("posCatCountIndumentaria", activeProds.filter((p) => p.category_slug === "indumentaria").length);
    setCnt("posCatCountAntiparras", activeProds.filter((p) => p.category_slug === "antiparras").length);
    setCnt("posCatCountOutlet", activeProds.filter((p) => p.is_outlet).length);

    const drawer = document.getElementById("posBrandDrawer");
    const subWrap = document.getElementById("posSubcatWrap");
    const wrap = document.getElementById("posBrandPills");
    if (!drawer || !wrap) return;

    if (state.selectedCategory === "todas") {
      drawer.style.display = "none";
      return;
    }
    if (subWrap) {
      subWrap.style.display = state.selectedCategory === "indumentaria" ? "block" : "none";
    }
    const catProds = activeProds.filter((p) => matchesPosCategory(p, state.selectedCategory));
    const brands = ["TODAS", ...Array.from(new Set(catProds.map((p) => p.brand))).sort()];
    wrap.innerHTML = brands
      .map(
        (b) =>
          `<button type="button" class="pill-btn ${state.selectedBrand === b ? "active" : ""}" onclick="window.WhipPOS.setBrand('${b.replace(/'/g, "\\'")}')">${b === "TODAS" ? "Todas las marcas" : b}</button>`
      )
      .join("");
    drawer.style.display = "block";
  }

  function getProductColors(p) {
    if (Array.isArray(p.colors) && p.colors.length) return p.colors;
    const out = [];
    for (const v of p.variants || []) {
      const c = (v.color || "").trim();
      if (c && !out.includes(c)) out.push(c);
    }
    return out;
  }

  function getActiveProductColor(p) {
    const colors = getProductColors(p);
    if (!colors.length) return "";
    const chosen = state.activeColorByProduct[p.id];
    return colors.includes(chosen) ? chosen : colors[0];
  }

  function getProductImageForColor(p, colorName, width = 480) {
    const raw =
      colorName && p.color_images && p.color_images[colorName]
        ? p.color_images[colorName]
        : (p.images && p.images[0]) || "/static/images/cat-cascos.jpg";
    return cldUrl(raw, width);
  }

  function selectProductColor(productId, colorName, ev) {
    if (ev && ev.stopPropagation) ev.stopPropagation();
    state.activeColorByProduct[productId] = colorName;
    renderCatalog();
    renderStockTab();
  }

  function loadMorePosCatalog() {
    state.posCatalogLimit += 24;
    renderCatalog();
  }

  function renderCatalog() {
    const grid = document.getElementById("posCatalogGrid");
    const panel = document.getElementById("pos-tab-mostrador");
    if (!grid) return;
    // Evitar montar 500+ imágenes si la pestaña Mostrador está oculta
    if (panel && panel.style.display === "none") return;
    const q = (document.getElementById("posScannerInput")?.value || "").trim().toLowerCase();

    const filtered = state.products.filter((p) => {
      if (!p.is_active) return false;
      if (!matchesPosCategory(p, state.selectedCategory)) return false;
      if (state.selectedBrand !== "TODAS" && p.brand !== state.selectedBrand) return false;
      if (!q) return true;
      const inMeta = p.name.toLowerCase().includes(q) || p.brand.toLowerCase().includes(q);
      const inSku = p.variants.some((v) => v.sku.toLowerCase().includes(q) || (v.color || "").toLowerCase().includes(q));
      return inMeta || inSku;
    });

    if (!filtered.length) {
      grid.innerHTML = `<div class="card-panel" style="grid-column:1/-1; padding:26px; text-align:center; color:var(--muted);">No se encontraron productos con ese filtro.</div>`;
      return;
    }

    const visibleSlice = filtered.slice(0, state.posCatalogLimit);
    const remaining = filtered.length - visibleSlice.length;

    const cardsHtml = visibleSlice
      .map((p) => {
        const colors = getProductColors(p);
        const isMultiColor = colors.length > 1;
        const activeCol = getActiveProductColor(p);
        const img = esc(getProductImageForColor(p, activeCol, 480));

        const colorPillsHtml = isMultiColor
          ? `<div class="pos-color-pills" style="padding:0 10px 4px;">` +
            colors
              .map((c) => {
                const colStock = (p.variants || []).filter((v) => v.color === c).reduce((s, v) => s + v.stock, 0);
                const cJs = c.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
                return `<button type="button" class="pos-color-pill ${c === activeCol ? "active" : ""}" onclick="window.WhipPOS.selectProductColor(${p.id}, '${cJs}', event)">${esc(c)} (${colStock})</button>`;
              })
              .join("") +
            `</div>`
          : "";

        const visibleVariants = isMultiColor ? (p.variants || []).filter((v) => v.color === activeCol) : p.variants || [];
        const variantsHtml = visibleVariants
          .map((v) => {
            const disabled = v.stock <= 0 ? "disabled" : "";
            const lowCls = v.stock > 0 && v.stock <= 2 ? "low" : "";
            return `<button type="button" class="pos-size-btn ${lowCls}" ${disabled} title="${esc(v.color)} · SKU: ${esc(v.sku)}" onclick="event.stopPropagation(); window.WhipPOS.addVariant(${v.id})">
              <span>${esc(v.size)}</span>
              <span class="st-qty">${v.stock}</span>
            </button>`;
          })
          .join("");

        return `<article class="pos-card" onclick="window.WhipPOS.clickProductCard(${p.id})" title="Clic para agregar o elegir talle">
          <div class="pos-card-top">
            <div class="pos-card-thumb"><img src="${img}" alt="${esc(p.name)}" loading="lazy" decoding="async"></div>
            <div class="pos-card-info">
              <div class="pos-card-brand">${esc(p.brand)}</div>
              <div class="pos-card-name">${esc(p.name)}</div>
              <div class="pos-card-price" style="font-size:12.5px;">3 s/int: ${fmt(p.price)}</div>
              ${p.local_list_price ? `<div style="font-size:11px; color:#1d4ed8; font-weight:700;">Lista: ${fmt(p.local_list_price)}</div>` : ""}
              <div style="font-size:11px; color:#00a650; font-weight:700;">Ef/Tr: ${fmt(p.transfer_price)}</div>
            </div>
          </div>
          ${colorPillsHtml}
          <div class="pos-variants">${variantsHtml}</div>
        </article>`;
      })
      .join("");

    const moreHtml =
      remaining > 0
        ? `<div style="grid-column:1/-1; text-align:center; padding:10px 0;">
             <button type="button" class="btn btn-outline" style="height:38px; padding:0 20px; font-size:12.5px; background:#fff;" onclick="window.WhipPOS.loadMorePosCatalog()">
               Mostrar más productos (${remaining} restantes)
             </button>
           </div>`
        : "";

    grid.innerHTML = cardsHtml + moreHtml;
  }

  function clickProductCard(productId) {
    const p = state.products.find((x) => x.id === productId);
    if (!p) return;
    const available = (p.variants || []).filter((v) => v.stock > 0);
    if (available.length === 0) {
      toast("Sin stock disponible para " + p.name, true);
      return;
    }
    if (available.length === 1) {
      addVariant(available[0].id);
      return;
    }
    const isMultiColor = getProductColors(p).length > 1;
    // Múltiples talles disponibles -> abrir selector rápido
    document.getElementById("pickVariantTitle").textContent = p.name;
    document.getElementById("pickVariantSub").textContent =
      `${p.brand} · 3 s/int: ${fmt(p.price)}` +
      (p.local_list_price ? ` · Lista: ${fmt(p.local_list_price)}` : "") +
      ` · Ef/Tr: ${fmt(p.transfer_price)}`;
    document.getElementById("pickVariantButtons").innerHTML = available
      .map(
        (v) => `<button type="button" class="btn btn-outline" style="height:56px; flex-direction:column; gap:2px; border-color:#111; color:#111;" onclick="window.WhipPOS.addVariant(${v.id}); document.getElementById('posPickVariantModal').classList.remove('open');">
          <strong style="font-size:14px;">Talle ${esc(v.size)}${isMultiColor ? ` · ${esc(v.color)}` : ""}</strong>
          <span style="font-size:11px; color:#00a650; font-weight:700;">Stock: ${v.stock} u.</span>
        </button>`
      )
      .join("");
    document.getElementById("posPickVariantModal").classList.add("open");
  }

  function findVariantLocally(variantId) {
    for (const p of state.products) {
      const v = p.variants.find((x) => x.id === variantId);
      if (v) return { product: p, variant: v };
    }
    return null;
  }

  function addVariant(variantId) {
    const found = findVariantLocally(variantId);
    if (!found) return;
    const { product, variant } = found;
    if (variant.stock <= 0) {
      toast("Sin stock disponible para " + product.name + " (" + variant.size + ")", true);
      return;
    }
    const existing = state.cart.find((c) => c.variant_id === variant.id);
    if (existing) {
      if (existing.quantity >= variant.stock) {
        toast("Stock máximo alcanzado (" + variant.stock + " u.)", true);
        return;
      }
      existing.quantity += 1;
    } else {
      state.cart.push({
        variant_id: variant.id,
        product_id: product.id,
        name: product.name,
        size: variant.size,
        color: variant.color,
        sku: variant.sku,
        price: product.price,
        local_list_price: product.local_list_price || null,
        transfer_price: product.transfer_price,
        stock: variant.stock,
        quantity: 1,
      });
    }
    renderCart();
    const multiCol = getProductColors(product).length > 1;
    toast(`+1 ${product.name} (${variant.size}${multiCol ? " · " + variant.color : ""})`);
  }

  async function scanLookup() {
    const input = document.getElementById("posScannerInput");
    const code = (input?.value || "").trim();
    if (!code) return;
    try {
      const res = await fetch(`/api/pos/lookup?code=${encodeURIComponent(code)}`);
      const data = await res.json();
      if (data.ok && data.variant) {
        addVariant(data.variant.id);
        input.value = "";
        renderCatalog();
        input.focus();
      } else {
        toast(data.error || "SKU no encontrado", true);
      }
    } catch {
      toast("Error buscando SKU", true);
    }
  }

  const scannerInput = document.getElementById("posScannerInput");
  if (scannerInput) {
    scannerInput.addEventListener("input", renderCatalog);
    scannerInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        scanLookup();
      }
    });
  }

  // ---------------- CART & CHECKOUT ----------------
  function getActiveUnitPrice(item) {
    if (state.priceMode === "CASH") return item.transfer_price || item.price;
    if (state.priceMode === "LIST_LOCAL") return item.local_list_price || item.price;
    return item.price;
  }

  function renderCart() {
    const wrap = document.getElementById("posCartItems");
    const countLabel = document.getElementById("posCartCountLabel");
    if (!wrap) return;

    const totalUnits = state.cart.reduce((acc, i) => acc + i.quantity, 0);
    countLabel.textContent = `${totalUnits} ${totalUnits === 1 ? "ítem" : "ítems"}`;

    if (!state.cart.length) {
      wrap.innerHTML = `<div style="text-align:center; padding:28px 12px; color:var(--muted); font-size:13px;">Escaneá un SKU o tocá un talle para agregar productos al ticket.</div>`;
    } else {
      wrap.innerHTML = state.cart
        .map(
          (item) => `<div class="pos-cart-row">
            <div class="pos-cart-row-info">
              <div class="pos-cart-row-title">${esc(item.name)}</div>
              <div class="pos-cart-row-sub">Talle ${esc(item.size)}${item.color ? ` · ${esc(item.color)}` : ""} · ${esc(item.sku)} · ${fmt(getActiveUnitPrice(item))}</div>
            </div>
            <div class="pos-qty-ctrl">
              <button type="button" onclick="window.WhipPOS.changeQty(${item.variant_id}, -1)">-</button>
              <strong style="min-width:20px; text-align:center; font-size:13px;">${item.quantity}</strong>
              <button type="button" onclick="window.WhipPOS.changeQty(${item.variant_id}, 1)">+</button>
            </div>
          </div>`
        )
        .join("");
    }

    const subtotal = state.cart.reduce((acc, i) => acc + getActiveUnitPrice(i) * i.quantity, 0);
    const manualDesc = Math.max(0, parseInputARS(document.getElementById("posManualDiscount")?.value));
    const discount = Math.min(subtotal, manualDesc);
    const total = Math.max(0, subtotal - discount);

    document.getElementById("posSubtotal").textContent = fmt(subtotal);
    document.getElementById("posDiscount").textContent = "-" + fmt(discount);
    document.getElementById("posTotal").textContent = fmt(total);

    const mobCount = document.getElementById("posMobileCartCount");
    const mobTotal = document.getElementById("posMobileCartTotal");
    if (mobCount) mobCount.textContent = `${totalUnits} ${totalUnits === 1 ? "ítem" : "ítems"} en el ticket`;
    if (mobTotal) mobTotal.textContent = fmt(total);
  }

  function changeQty(variantId, delta) {
    const idx = state.cart.findIndex((c) => c.variant_id === variantId);
    if (idx === -1) return;
    const item = state.cart[idx];
    const next = item.quantity + delta;
    if (next <= 0) {
      state.cart.splice(idx, 1);
    } else if (next > item.stock) {
      toast("Stock máximo disponible: " + item.stock, true);
      return;
    } else {
      item.quantity = next;
    }
    renderCart();
  }

  async function submitSale() {
    if (!state.cart.length) {
      toast("Agregá productos al ticket primero.", true);
      return;
    }
    const btn = document.getElementById("posSubmitBtn");
    btn.disabled = true;
    btn.textContent = "Procesando venta...";

    try {
      const payRef = (document.getElementById("posPaymentRef")?.value || "").trim();
      const payload = {
        items: state.cart.map((c) => ({ variant_id: c.variant_id, quantity: c.quantity, unit_price: getActiveUnitPrice(c) })),
        channel: state.channel,
        payment_method: state.paymentMethod,
        price_mode: state.priceMode,
        payment_ref: payRef,
        notes: payRef ? `Comp: ${payRef}` : "",
        apply_transfer_discount: state.priceMode === "CASH",
        discount_amount: parseInputARS(document.getElementById("posManualDiscount")?.value),
        customer_name: document.getElementById("posCustomerName")?.value.trim() || "Cliente Mostrador",
        customer_phone: document.getElementById("posCustomerPhone")?.value.trim() || "-",
      };

      const res = await fetch("/api/pos/sales", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!data.ok) {
        toast(data.error || "No se pudo registrar la venta", true);
        return;
      }

      state.cart = [];
      document.getElementById("posManualDiscount").value = "0";
      document.getElementById("posCustomerName").value = "";
      document.getElementById("posCustomerPhone").value = "";
      if (document.getElementById("posPaymentRef")) document.getElementById("posPaymentRef").value = "";
      document.getElementById("posApplyTransferDiscount").checked = state.paymentMethod === "EFECTIVO" || state.paymentMethod === "TRANSFERENCIA";

      toast(`✅ Venta #${data.order.order_number} registrada` + (data.cash_recorded ? " y sumada a Caja" : ""));
      openReceiptModal(data.order);
      await loadState();
    } catch {
      toast("Error de conexión al cobrar.", true);
    } finally {
      btn.disabled = false;
      btn.textContent = "✅ Cobrar y Descontar Stock";
    }
  }

  let currentReceiptOrder = null;

  function formatArWhatsAppPhone(raw) {
    let d = String(raw || "").replace(/\D/g, "");
    if (!d) return "";
    if (d.startsWith("549") && d.length >= 12) return d;
    if (d.startsWith("54") && !d.startsWith("549") && d.length >= 11) {
      d = d.slice(2);
    }
    if (d.startsWith("0")) d = d.slice(1);
    if (d.length === 12) {
      if (d.startsWith("1115")) d = "11" + d.slice(4);
      else if (d.slice(3, 5) === "15") d = d.slice(0, 3) + d.slice(5);
      else if (d.slice(4, 6) === "15") d = d.slice(0, 4) + d.slice(6);
    }
    if (d.length >= 10 && !d.startsWith("54")) {
      return "549" + d;
    }
    return d.length >= 8 ? (d.startsWith("54") ? d : "549" + d) : "";
  }

  function openReceiptModal(order) {
    currentReceiptOrder = order;
    const area = document.getElementById("receiptPrintArea");
    const waBtn = document.getElementById("receiptWhatsappBtn");
    const itemsRows = (order.items || [])
      .map(
        (i) => `<div style="display:flex; justify-content:space-between; margin-bottom:4px;">
          <span>${i.quantity}x ${esc(i.product_name)}<br><small>${esc(i.variant_label)}</small></span>
          <strong>${fmt(i.unit_price * i.quantity)}</strong>
        </div>`
      )
      .join("");

    area.innerHTML = `
      <h3>WHIP HELMETS ARGENTINA</h3>
      <div style="text-align:center; font-size:11px;">Comprobante interno de venta</div>
      <div class="receipt-divider"></div>
      <div><strong>Ticket:</strong> #${esc(order.order_number)}</div>
      <div><strong>Fecha:</strong> ${esc(order.created_at)}</div>
      <div><strong>Canal:</strong> ${esc(order.channel)} · <strong>Pago:</strong> ${esc(order.payment_method)}</div>
      ${order.notes ? `<div><strong>Comprobante:</strong> ${esc(order.notes.replace(/^Comp:\s*/i, ""))}</div>` : ""}
      <div><strong>Cliente:</strong> ${esc(order.customer_name)}</div>
      <div class="receipt-divider"></div>
      ${itemsRows}
      <div class="receipt-divider"></div>
      <div style="display:flex; justify-content:space-between;"><span>Subtotal:</span><span>${fmt(order.subtotal)}</span></div>
      ${order.discount_amount > 0 ? `<div style="display:flex; justify-content:space-between;"><span>Descuento:</span><span>-${fmt(order.discount_amount)}</span></div>` : ""}
      <div style="display:flex; justify-content:space-between; font-size:16px; font-weight:800; margin-top:4px;"><span>TOTAL:</span><span>${fmt(order.total)}</span></div>
      <div class="receipt-divider"></div>
      <div style="text-align:center; font-size:11px;">¡Gracias por elegir Whip Store!<br>Santa Rosa, La Pampa</div>
    `;

    const waText = encodeURIComponent(
      `🏍️ *Whip Store — Comprobante #${order.order_number}*\n` +
        order.items.map((i) => `• ${i.quantity}x ${i.product_name} (${i.variant_label}) - ${fmt(i.unit_price * i.quantity)}`).join("\n") +
        `\n\n*Total:* ${fmt(order.total)} (${order.payment_method})\n¡Gracias por tu compra!`
    );
    const waPhone = formatArWhatsAppPhone(order.customer_phone);
    waBtn.href = waPhone ? `https://wa.me/${waPhone}?text=${waText}` : `https://wa.me/?text=${waText}`;

    document.getElementById("receiptModal").classList.add("open");
  }

  function renderReceiptToBlob(order) {
    return new Promise((resolve) => {
      const items = order.items || [];
      const W = 440;
      const lineH = 22;
      const H = 310 + items.length * 46 + (order.discount_amount > 0 ? 24 : 0);

      const canvas = document.createElement("canvas");
      canvas.width = W * 2;
      canvas.height = H * 2;
      const ctx = canvas.getContext("2d");
      ctx.scale(2, 2);

      // Fondo blanco
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = "#e5e7eb";
      ctx.lineWidth = 1;
      ctx.strokeRect(0.5, 0.5, W - 1, H - 1);

      let y = 34;
      const pad = 24;

      const drawDash = () => {
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = "#9ca3af";
        ctx.beginPath();
        ctx.moveTo(pad, y);
        ctx.lineTo(W - pad, y);
        ctx.stroke();
        ctx.restore();
        y += 18;
      };

      ctx.fillStyle = "#111111";
      ctx.font = "bold 18px 'Courier New', monospace";
      ctx.textAlign = "center";
      ctx.fillText("WHIP HELMETS ARGENTINA", W / 2, y);
      y += 18;
      ctx.fillStyle = "#6b7280";
      ctx.font = "12px 'Courier New', monospace";
      ctx.fillText("Comprobante interno de venta", W / 2, y);
      y += 14;
      drawDash();

      ctx.textAlign = "left";
      ctx.fillStyle = "#111111";
      ctx.font = "13px 'Courier New', monospace";
      ctx.fillText(`Ticket:  #${order.order_number}`, pad, y); y += lineH;
      ctx.fillText(`Fecha:   ${order.created_at}`, pad, y); y += lineH;
      ctx.fillText(`Canal:   ${order.channel}  |  Pago: ${order.payment_method}`, pad, y); y += lineH;
      ctx.fillText(`Cliente: ${order.customer_name}`, pad, y); y += 16;
      drawDash();

      for (const i of items) {
        const title = `${i.quantity}x ${i.product_name}`.slice(0, 32);
        ctx.fillStyle = "#111111";
        ctx.font = "bold 13px 'Courier New', monospace";
        ctx.textAlign = "left";
        ctx.fillText(title, pad, y);
        ctx.textAlign = "right";
        ctx.fillText(fmt(i.unit_price * i.quantity), W - pad, y);
        y += 17;
        ctx.fillStyle = "#6b7280";
        ctx.font = "11.5px 'Courier New', monospace";
        ctx.textAlign = "left";
        ctx.fillText(String(i.variant_label || "").slice(0, 40), pad, y);
        y += 24;
      }

      drawDash();
      ctx.fillStyle = "#4b5563";
      ctx.font = "13px 'Courier New', monospace";
      ctx.textAlign = "left";
      ctx.fillText("Subtotal:", pad, y);
      ctx.textAlign = "right";
      ctx.fillText(fmt(order.subtotal), W - pad, y);
      y += lineH;

      if (order.discount_amount > 0) {
        ctx.fillStyle = "#00a650";
        ctx.textAlign = "left";
        ctx.fillText("Descuento:", pad, y);
        ctx.textAlign = "right";
        ctx.fillText("-" + fmt(order.discount_amount), W - pad, y);
        y += lineH;
      }

      ctx.fillStyle = "#111111";
      ctx.font = "bold 18px 'Courier New', monospace";
      ctx.textAlign = "left";
      ctx.fillText("TOTAL:", pad, y + 4);
      ctx.textAlign = "right";
      ctx.fillText(fmt(order.total), W - pad, y + 4);
      y += 22;
      drawDash();

      ctx.fillStyle = "#4b5563";
      ctx.font = "12px 'Courier New', monospace";
      ctx.textAlign = "center";
      ctx.fillText("¡Gracias por elegir Whip Store!", W / 2, y);
      y += 17;
      ctx.fillText("Santa Rosa, La Pampa", W / 2, y);

      canvas.toBlob((blob) => resolve(blob), "image/png");
    });
  }

  async function shareReceiptImage() {
    if (!currentReceiptOrder) return;
    const blob = await renderReceiptToBlob(currentReceiptOrder);
    if (!blob) return;

    const filename = `ticket-whip-${currentReceiptOrder.order_number}.png`;
    const file = new File([blob], filename, { type: "image/png" });

    // 1. En celular: compartir directo a WhatsApp como imagen
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: `Ticket #${currentReceiptOrder.order_number}` });
        return;
      } catch {
        // si el usuario cancela, seguimos al fallback
      }
    }

    // 2. En PC: copiar imagen al portapapeles (listo para Ctrl+V en WhatsApp Web)
    if (navigator.clipboard && window.ClipboardItem) {
      try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        toast("📋 Ticket copiado como imagen — pegalo con Ctrl+V en WhatsApp");
        return;
      } catch {
        // fallback a descarga
      }
    }

    // 3. Fallback universal: descargar PNG
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast("📥 Ticket descargado como imagen PNG");
  }

  // ---------------- CAJA DIARIA ----------------
  function renderCashTab() {
    const openGate = document.getElementById("cashOpenGate");
    const activeWrap = document.getElementById("cashActiveWrap");
    if (!openGate || !activeWrap) return;

    if (!state.activeSession) {
      openGate.style.display = "block";
      activeWrap.style.display = "none";
    } else {
      openGate.style.display = "none";
      activeWrap.style.display = "block";

      const s = state.activeSession;
      const sum = s.summary;
      const digitalTotal =
        (sum.by_method.TRANSFERENCIA || 0) +
        (sum.by_method.DEBITO || 0) +
        (sum.by_method.CREDITO || 0) +
        (sum.by_method.MERCADOPAGO || 0);

      document.getElementById("cashOpenedAt").textContent = `· Desde ${s.opened_at}`;
      document.getElementById("kpiCashExpected").textContent = fmt(s.expected_cash);
      document.getElementById("kpiCashOpeningSub").textContent = `Apertura: ${fmt(s.opening_amount)} + Efectivo: ${fmt(sum.by_method.EFECTIVO || 0)}`;
      document.getElementById("kpiCashSales").textContent = fmt(sum.sales_total);
      document.getElementById("kpiCashSalesCount").textContent = `${sum.sales_count} ventas registradas`;
      document.getElementById("kpiCashDigital").textContent = fmt(digitalTotal);
      document.getElementById("kpiCashDigitalSub").textContent = `Transf: ${fmt(sum.by_method.TRANSFERENCIA || 0)} · Tarj/MP: ${fmt((sum.by_method.DEBITO || 0) + (sum.by_method.CREDITO || 0) + (sum.by_method.MERCADOPAGO || 0))}`;
      document.getElementById("kpiCashOut").textContent = fmt(sum.cash_out);

      const movBody = document.getElementById("cashMovementsBody");
      const movs = s.movements || [];
      movBody.innerHTML = movs.length
        ? movs
            .map((m) => {
              const isOut = m.movement_type === "EGRESO";
              return `<tr>
                <td>${esc(m.created_at)}</td>
                <td><span class="ch-badge ${isOut ? "" : "ch-WHATSAPP"}" style="${isOut ? "background:rgba(239,68,68,0.18);color:#fca5a5;" : ""}">${esc(m.movement_type)}</span></td>
                <td>${esc(m.payment_method)}</td>
                <td>${esc(m.description)}</td>
                <td style="text-align:right;" class="${isOut ? "mov-neg" : "mov-pos"}">${isOut ? "-" : "+"}${fmt(m.amount)}</td>
              </tr>`;
            })
            .join("")
        : `<tr><td colspan="5" style="text-align:center; color:var(--muted); padding:20px;">Sin movimientos aún en este turno.</td></tr>`;
    }

    const closedBody = document.getElementById("closedSessionsBody");
    closedBody.innerHTML = state.closedSessions.length
      ? state.closedSessions
          .map((c) => {
            const diff = c.difference || 0;
            const diffCls = diff === 0 ? "" : diff > 0 ? "mov-pos" : "mov-neg";
            return `<tr>
              <td>${c.opened_at}</td>
              <td>${c.closed_at || "-"}</td>
              <td>${fmt(c.summary.sales_total)} (${c.summary.sales_count})</td>
              <td>${fmt(c.expected_cash)}</td>
              <td>${fmt(c.closing_amount)}</td>
              <td class="${diffCls}">${diff > 0 ? "+" : ""}${fmt(diff)}</td>
            </tr>`;
          })
          .join("")
      : `<tr><td colspan="6" style="text-align:center; color:var(--muted); padding:20px;">Todavía no hay cierres de caja registrados.</td></tr>`;
  }

  document.getElementById("openCashForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const opening_amount = parseInputARS(document.getElementById("cashOpeningAmount").value);
    const notes = document.getElementById("cashOpeningNotes").value.trim();
    const res = await fetch("/api/pos/cash/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ opening_amount, notes }),
    });
    const data = await res.json();
    if (data.ok) {
      toast("🟢 Caja abierta correctamente");
      await loadState();
    } else {
      toast(data.error || "Error al abrir caja", true);
    }
  });

  document.getElementById("cashMovementForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const movement_type = document.getElementById("cmType").value;
    const amount = parseInputARS(document.getElementById("cmAmount").value);
    const description = document.getElementById("cmDesc").value.trim();
    const res = await fetch("/api/pos/cash/movement", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ movement_type, amount, description, payment_method: "EFECTIVO" }),
    });
    const data = await res.json();
    if (data.ok) {
      document.getElementById("cmAmount").value = "";
      document.getElementById("cmDesc").value = "";
      toast("Movimiento registrado en caja");
      await loadState();
    } else {
      toast(data.error || "Error al registrar movimiento", true);
    }
  });

  function openCloseCashModal() {
    if (!state.activeSession) return;
    document.getElementById("closeExpectedLabel").textContent = fmt(state.activeSession.expected_cash);
    document.getElementById("closeCountedAmount").value = fmtInputARS(state.activeSession.expected_cash, true);
    document.getElementById("closeNotes").value = "";
    updateCloseDiff();
    document.getElementById("closeCashModal").classList.add("open");
  }

  function updateCloseDiff() {
    if (!state.activeSession) return;
    const counted = parseInputARS(document.getElementById("closeCountedAmount").value);
    const diff = counted - state.activeSession.expected_cash;
    const lbl = document.getElementById("closeDiffLabel");
    if (diff === 0) {
      lbl.style.color = "#00a650";
      lbl.textContent = "✅ Caja cuadrada ($ 0 diferencia)";
    } else if (diff > 0) {
      lbl.style.color = "#d97706";
      lbl.textContent = `⚠️ Sobrante de ${fmt(diff)}`;
    } else {
      lbl.style.color = "#e63946";
      lbl.textContent = `❌ Faltante de ${fmt(Math.abs(diff))}`;
    }
  }

  document.getElementById("closeCashForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const closing_amount = parseInputARS(document.getElementById("closeCountedAmount").value);
    const notes = document.getElementById("closeNotes").value.trim();
    const res = await fetch("/api/pos/cash/close", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ closing_amount, notes }),
    });
    const data = await res.json();
    if (data.ok) {
      document.getElementById("closeCashModal").classList.remove("open");
      toast("🔒 Caja cerrada y arqueo guardado");
      await loadState();
    } else {
      toast(data.error || "Error al cerrar caja", true);
    }
  });

  // ---------------- STOCK MOVEMENTS (KARDEX) ----------------
  function renderStockMovementsTab() {
    const sel = document.getElementById("smVariantSelect");
    if (sel) {
      const prev = sel.value;
      const opts = [];
      for (const p of state.products) {
        for (const v of p.variants) {
          opts.push(`<option value="${v.id}">${p.brand} ${p.name} — Talle ${v.size} [${v.sku}] (Stock: ${v.stock})</option>`);
        }
      }
      sel.innerHTML = opts.join("");
      if (prev) sel.value = prev;
    }

    const wrap = document.getElementById("stockMovementsGrouped");
    if (!wrap) return;
    if (!state.recentMovements.length) {
      wrap.innerHTML = `<div class="card-panel" style="padding:24px; text-align:center; color:#6b7280;">Aún no hay movimientos de stock registrados.</div>`;
      return;
    }

    const groups = new Map();
    for (const m of state.recentMovements) {
      const dateKey = (m.created_at || "Sin fecha").split(" ")[0];
      if (!groups.has(dateKey)) groups.set(dateKey, []);
      groups.get(dateKey).push(m);
    }

    let gIdx = 0;
    const htmlParts = [];
    for (const [dateKey, list] of groups.entries()) {
      const openAttr = gIdx === 0 ? "open" : "";
      gIdx++;
      const rowsHtml = list
        .map((m) => {
          const pos = m.quantity_delta > 0;
          const timePart = (m.created_at || "").split(" ")[1] || "";
          return `<tr>
            <td style="white-space:nowrap;">${esc(timePart || m.created_at)}</td>
            <td><span class="ch-badge ${m.movement_type === "VENTA_WEB" ? "ch-WEB" : m.movement_type === "VENTA_LOCAL" ? "ch-LOCAL" : "ch-WHATSAPP"}">${esc(m.movement_type)}</span></td>
            <td><strong>${esc(m.product_name)}</strong><div style="font-size:11.5px; color:#6b7280;">${esc(m.variant_label)}</div></td>
            <td style="font-family:monospace; font-size:12px;">${esc(m.sku)}</td>
            <td class="${pos ? "mov-pos" : "mov-neg"}">${pos ? "+" : ""}${m.quantity_delta}</td>
            <td><strong>${m.stock_after}</strong></td>
            <td style="color:#6b7280; font-size:12.5px;">${esc(m.reason)}</td>
          </tr>`;
        })
        .join("");

      htmlParts.push(`
        <details class="card-panel" style="padding:0; overflow:hidden; margin-bottom:0;" ${openAttr}>
          <summary style="padding:13px 18px; background:#f8f9fa; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; cursor:pointer; list-style:none;">
            <div style="display:flex; align-items:center; gap:10px;">
              <strong style="font-size:14px; color:#111;">📅 ${dateKey}</strong>
              <span style="font-size:12px; font-weight:700; color:#6b7280;">${list.length} movimiento(s)</span>
            </div>
            <span style="font-size:12px; color:#4b5563; font-weight:700;">Desplegar ▾</span>
          </summary>
          <div style="overflow-x:auto; border-top:1px solid #e5e7eb;">
            <table class="data-table">
              <thead><tr><th>Hora</th><th>Tipo</th><th>Producto / Talle</th><th>SKU</th><th>Cambio</th><th>Stock Final</th><th>Motivo</th></tr></thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
        </details>
      `);
    }
    wrap.innerHTML = htmlParts.join("");
  }

  document.getElementById("stockMovementForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const variant_id = parseInt(document.getElementById("smVariantSelect").value || "0", 10);
    const movement_type = document.getElementById("smType").value;
    let quantity_delta = parseInt(document.getElementById("smQty").value || "0", 10);
    const reason = document.getElementById("smReason").value.trim();

    if ((movement_type === "INGRESO" || movement_type === "DEVOLUCION") && quantity_delta < 0) {
      quantity_delta = Math.abs(quantity_delta);
    }

    const res = await fetch("/api/pos/stock-movement", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ variant_id, movement_type, quantity_delta, reason }),
    });
    const data = await res.json();
    if (data.ok) {
      document.getElementById("smReason").value = "";
      toast("✅ Stock actualizado y registrado en historial");
      await loadState();
    } else {
      toast(data.error || "Error actualizando stock", true);
    }
  });

  // ---------------- STOCK & PRODUCTS (UNIFICADO) ----------------
  function matchesStockCategory(p, cat) {
    if (cat === "todas") return true;
    if (cat === "outlet") return Boolean(p.is_outlet);
    if (p.category_slug !== cat) return false;
    if (cat === "indumentaria" && state.stockSubcat) {
      return (p.subcategory || "") === state.stockSubcat;
    }
    return true;
  }

  function renderStockFilters() {
    const allProds = state.products || [];
    const setCnt = (id, n) => {
      const el = document.getElementById(id);
      if (el) el.textContent = `${n} prod.`;
    };
    setCnt("stockCatCountTodas", allProds.length);
    setCnt("stockCatCountCascos", allProds.filter((p) => p.category_slug === "cascos").length);
    setCnt("stockCatCountIndumentaria", allProds.filter((p) => p.category_slug === "indumentaria").length);
    setCnt("stockCatCountAntiparras", allProds.filter((p) => p.category_slug === "antiparras").length);
    setCnt("stockCatCountOutlet", allProds.filter((p) => p.is_outlet).length);

    const drawer = document.getElementById("stockBrandDrawer");
    const subWrap = document.getElementById("stockSubcatWrap");
    const wrap = document.getElementById("stockBrandPills");
    if (!drawer || !wrap) return;

    if (state.stockCategory === "todas") {
      drawer.style.display = "none";
      return;
    }
    if (subWrap) {
      subWrap.style.display = state.stockCategory === "indumentaria" ? "block" : "none";
    }
    const catProds = allProds.filter((p) => matchesStockCategory(p, state.stockCategory));
    const brands = ["TODAS", ...Array.from(new Set(catProds.map((p) => p.brand))).sort()];
    wrap.innerHTML = brands
      .map(
        (b) =>
          `<button type="button" class="pill-btn ${state.stockBrand === b ? "active" : ""}" onclick="window.WhipPOS.setStockBrand('${b.replace(/'/g, "\\'")}')">${b === "TODAS" ? "Todas las marcas" : esc(b)}</button>`
      )
      .join("");
    drawer.style.display = "block";
  }

  function renderStockTab() {
    renderStockFilters();
    refreshBulkPriceBrandsAndPreview();
    const badgeLow = document.getElementById("posBadgeLowStock");
    if (badgeLow) badgeLow.textContent = state.lowStock.length ? `(${state.lowStock.length})` : "";

    const lowCard = document.getElementById("posLowStockCard");
    const lowBody = document.getElementById("posLowStockBody");
    const lowCount = document.getElementById("posLowStockCount");
    if (lowCard && lowBody) {
      if (!state.lowStock.length) {
        lowCard.style.display = "none";
      } else {
        lowCard.style.display = "block";
        lowCount.textContent = `${state.lowStock.length} variantes con bajo stock`;
        lowBody.innerHTML = state.lowStock
          .slice(0, 12)
          .map(
            (x) => `<tr>
              <td><strong>${esc(x.product_name)}</strong> <span style="font-size:11.5px; color:var(--muted);">(${esc(x.brand)})</span></td>
              <td><strong>${esc(x.size)}</strong></td>
              <td style="font-family:monospace; font-size:12px;">${esc(x.sku)}</td>
              <td><span class="${x.stock === 0 ? "mov-neg" : ""}" style="${x.stock > 0 ? "color:#d97706;font-weight:800;" : ""}">${x.stock} u.</span></td>
              <td style="text-align:right;">
                <button type="button" class="btn btn-cta" style="height:28px; padding:0 10px; font-size:11.5px;" onclick="window.WhipPOS.quickRestock(${x.variant_id}, ${x.stock + 3})">+3 u.</button>
              </td>
            </tr>`
          )
          .join("");
      }
    }

    const tbody = document.getElementById("posStockProductsBody");
    const pagWrap = document.getElementById("posStockPagination");
    if (!tbody) return;
    const q = (document.getElementById("posStockSearch")?.value || "").trim().toLowerCase();
    const list = state.products.filter((p) => {
      if (!matchesStockCategory(p, state.stockCategory)) return false;
      if (state.stockBrand !== "TODAS" && p.brand !== state.stockBrand) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.brand.toLowerCase().includes(q) ||
        p.variants.some((v) => v.sku.toLowerCase().includes(q) || (v.color || "").toLowerCase().includes(q))
      );
    });

    const totalPages = Math.max(1, Math.ceil(list.length / state.stockPageSize));
    if (state.stockPage > totalPages) state.stockPage = totalPages;
    if (state.stockPage < 1) state.stockPage = 1;

    const startIdx = (state.stockPage - 1) * state.stockPageSize;
    const pageItems = list.slice(startIdx, startIdx + state.stockPageSize);

    tbody.innerHTML = pageItems.length
      ? pageItems
          .map((p) => {
            const colors = getProductColors(p);
            const isMultiColor = colors.length > 1;
            const activeCol = getActiveProductColor(p);
            const img = esc(getProductImageForColor(p, activeCol));

            const colorPillsHtml = isMultiColor
              ? `<div class="pos-color-pills">` +
                colors
                  .map((c) => {
                    const colStock = (p.variants || []).filter((v) => v.color === c).reduce((s, v) => s + v.stock, 0);
                    const cJs = c.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
                    return `<button type="button" class="pos-color-pill ${c === activeCol ? "active" : ""}" onclick="window.WhipPOS.selectProductColor(${p.id}, '${cJs}', event)">${esc(c)} (${colStock})</button>`;
                  })
                  .join("") +
                `</div>`
              : "";

            const visibleVariants = isMultiColor ? (p.variants || []).filter((v) => v.color === activeCol) : p.variants || [];
            const variantsHtml =
              colorPillsHtml +
              visibleVariants
                .map(
                  (v) => `<div style="display:inline-flex; align-items:center; gap:4px; margin:2px 4px 2px 0; padding:3px 6px; border-radius:7px; background:#f8f9fa; border:1px solid #e5e7eb; font-size:12px;" title="${esc(v.color)} · SKU: ${esc(v.sku)}">
                    <strong style="min-width:20px; color:#111;">${esc(v.size)}</strong>
                    <button type="button" onclick="window.WhipPOS.setVariantStock(${v.id}, ${Math.max(0, v.stock - 1)})" style="width:22px;height:22px;border-radius:5px;border:1px solid #d1d5db;background:#fff;color:#111;cursor:pointer;font-weight:800;">-</button>
                    <span style="min-width:18px;text-align:center;font-weight:800;color:${v.stock === 0 ? "#e63946" : v.stock <= 2 ? "#d97706" : "#00a650"};">${v.stock}</span>
                    <button type="button" onclick="window.WhipPOS.setVariantStock(${v.id}, ${v.stock + 1})" style="width:22px;height:22px;border-radius:5px;border:1px solid #d1d5db;background:#fff;color:#111;cursor:pointer;font-weight:800;">+</button>
                  </div>`
                )
                .join("");

            return `<tr>
              <td>
                <div style="display:flex; align-items:center; gap:10px;">
                  <img src="${img}" alt="" loading="lazy" decoding="async" title="Clic para ampliar fotos" onclick="window.WhipPOS.openProductGallery(${p.id})" style="width:42px;height:42px;border-radius:7px;object-fit:contain;background:#f8f9fa;border:1px solid #e5e7eb;padding:2px;cursor:zoom-in;">
                  <div>
                    <div style="font-weight:700; font-size:13px; color:#111;">${esc(p.name)}</div>
                    <div style="font-size:11.5px; color:#6b7280;">${esc(p.brand)} · Total: ${p.total_stock} u.</div>
                  </div>
                </div>
              </td>
              <td>
                <div style="display:flex; flex-direction:column; gap:5px;">
                  <div style="display:flex; align-items:center; gap:5px;">
                    <span style="font-size:10.5px; color:#6b7280; min-width:46px; font-weight:700;">3 s/int:</span>
                    <input type="text" inputmode="decimal" class="ars-price-input" id="price-in-${p.id}" value="${fmtInputARS(p.price)}" style="width:108px; height:28px; padding:0 7px; border-radius:6px; border:1px solid #d1d5db; background:#fff; color:#111; font-weight:700; font-size:12px;">
                  </div>
                  <div style="display:flex; align-items:center; gap:5px;">
                    <span style="font-size:10.5px; color:#1d4ed8; min-width:46px; font-weight:700;">Lista:</span>
                    <input type="text" inputmode="decimal" class="ars-price-input" id="local-list-in-${p.id}" value="${p.local_list_price ? fmtInputARS(p.local_list_price) : ""}" placeholder="Solo local" style="width:108px; height:28px; padding:0 7px; border-radius:6px; border:1px solid #93c5fd; background:#eff6ff; color:#1e40af; font-weight:700; font-size:12px;">
                  </div>
                  <div style="display:flex; align-items:center; gap:5px;">
                    <span style="font-size:10.5px; color:#00a650; min-width:46px; font-weight:700;">Ef/Tr:</span>
                    <input type="text" inputmode="decimal" class="ars-price-input" id="cash-in-${p.id}" value="${fmtInputARS(p.cash_price || p.transfer_price)}" style="width:108px; height:28px; padding:0 7px; border-radius:6px; border:1px solid #86efac; background:#f0fdf4; color:#065f46; font-weight:700; font-size:12px;">
                    <button type="button" class="btn btn-outline" style="height:28px; padding:0 8px; font-size:11px;" onclick="window.WhipPOS.savePrice(${p.id})">Guardar</button>
                  </div>
                </div>
              </td>
              <td>${variantsHtml}</td>
              <td>
                <div style="display:flex; flex-direction:column; gap:5px; align-items:flex-start;">
                  <button type="button" class="ch-badge ${p.is_active ? "ch-WHATSAPP" : ""}" style="border:none; cursor:pointer; ${p.is_active ? "" : "background:#fee2e2;color:#b91c1c;"}" onclick="window.WhipPOS.toggleActive(${p.id}, ${!p.is_active})">
                    ${p.is_active ? "● Activo" : "○ Pausado"}
                  </button>
                  <button type="button" class="ch-badge" style="border:1px solid ${p.is_outlet ? "#111" : "#d1d5db"}; cursor:pointer; background:${p.is_outlet ? "#111" : "#f8f9fa"}; color:${p.is_outlet ? "#fff" : "#6b7280"};" onclick="window.WhipPOS.toggleOutlet(${p.id}, ${!p.is_outlet})" title="Clic para marcar o quitar de Outlet">
                    ${p.is_outlet ? "🏷️ Outlet" : "Nuevo"}
                  </button>
                </div>
              </td>
              <td style="text-align:right; white-space:nowrap;">
                <button type="button" class="btn btn-outline" style="height:30px; padding:0 9px; font-size:11.5px; margin-right:4px;" title="Generar e imprimir códigos de barras" onclick="window.WhipPOS.openBarcodeModal(${p.id})">🏷️ Códigos</button>
                <button type="button" class="btn btn-outline" style="height:30px; padding:0 9px; font-size:11.5px; margin-right:4px;" onclick="window.WhipPOS.openEditProduct(${p.id})">✏️ Editar</button>
                <button type="button" class="btn btn-outline" style="height:30px; padding:0 9px; font-size:11px; border-color:#e63946; color:#e63946;" onclick="window.WhipPOS.deleteProduct(${p.id})">Eliminar</button>
              </td>
            </tr>`;
          })
          .join("")
      : `<tr><td colspan="5" style="text-align:center; padding:24px; color:var(--muted);">No se encontraron productos.</td></tr>`;

    if (pagWrap) {
      if (!list.length) {
        pagWrap.innerHTML = "";
      } else {
        const from = startIdx + 1;
        const to = Math.min(startIdx + state.stockPageSize, list.length);
        const curr = state.stockPage;
        const compactItems =
          totalPages <= 7
            ? Array.from({ length: totalPages }, (_, i) => i + 1)
            : curr <= 4
            ? [1, 2, 3, 4, 5, "…", totalPages]
            : curr >= totalPages - 3
            ? [1, "…", totalPages - 4, totalPages - 3, totalPages - 2, totalPages - 1, totalPages]
            : [1, "…", curr - 1, curr, curr + 1, "…", totalPages];

        let controlsHtml = "";
        if (totalPages > 1) {
          const pageBtns = compactItems
            .map((item) =>
              item === "…"
                ? `<span style="min-width:22px; text-align:center; color:#9ca3af; font-weight:800; font-size:12.5px; user-select:none;">…</span>`
                : `<button type="button" class="pill-btn ${item === curr ? "active" : ""}" style="min-width:30px; height:30px; padding:0 8px; font-size:12px; border-radius:8px; border:${item === curr ? "none" : "1px solid transparent"}; background:${item === curr ? "#111" : "transparent"}; color:${item === curr ? "#fff" : "#374151"};" onclick="window.WhipPOS.setStockPage(${item})">${item}</button>`
            )
            .join("");
          controlsHtml = `
            <div style="display:inline-flex; align-items:center; gap:4px; background:#f8f9fa; padding:4px; border-radius:10px; border:1px solid #e5e7eb;">
              <button type="button" class="btn btn-outline" style="height:30px; padding:0 10px; font-size:12px; border:none; background:transparent;" ${curr <= 1 ? "disabled" : ""} onclick="window.WhipPOS.setStockPage(${curr - 1})">‹ Anterior</button>
              ${pageBtns}
              <button type="button" class="btn btn-outline" style="height:30px; padding:0 10px; font-size:12px; border:none; background:transparent;" ${curr >= totalPages ? "disabled" : ""} onclick="window.WhipPOS.setStockPage(${curr + 1})">Siguiente ›</button>
            </div>
          `;
        }
        pagWrap.innerHTML = `
          <span>Mostrando <strong>${from}–${to}</strong> de <strong>${list.length}</strong> productos</span>
          ${controlsHtml}
        `;
      }
    }
  }

  async function setVariantStock(variantId, newStock) {
    const res = await fetch(`/api/admin/variant/${variantId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stock: newStock }),
    });
    const data = await res.json();
    if (data.ok) {
      toast(`Stock actualizado a ${data.variant.stock} u.`);
      await loadState();
    } else {
      toast(data.error || "Error actualizando stock", true);
    }
  }

  async function savePrice(productId) {
    const val = parseInputARS(document.getElementById(`price-in-${productId}`)?.value);
    const localListVal = parseInputARS(document.getElementById(`local-list-in-${productId}`)?.value) || null;
    const cashVal = parseInputARS(document.getElementById(`cash-in-${productId}`)?.value) || null;
    if (val <= 0) return toast("Precio 3 s/interés inválido", true);
    const res = await fetch(`/api/admin/product/${productId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ price: val, local_list_price: localListVal, cash_price: cashVal }),
    });
    const data = await res.json();
    if (data.ok) {
      toast("Precios actualizados en Local y Web");
      await loadState();
    } else {
      toast(data.error || "Error actualizando precios", true);
    }
  }

  // ---------------- BULK PRICE ADJUSTMENT (± x.x% POR CATEGORÍA) ----------------
  function parsePercentInput(raw) {
    const s = String(raw || "").trim().replace(",", ".").replace(/[^\d.]/g, "");
    const n = parseFloat(s);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function matchesBulkCategory(p, catKey) {
    if (catKey === "todas") return true;
    if (catKey === "outlet") return Boolean(p.is_outlet);
    if (catKey.includes(":")) {
      const [baseCat, subCat] = catKey.split(":");
      return p.category_slug === baseCat && (p.subcategory || "").toLowerCase() === subCat;
    }
    return p.category_slug === catKey;
  }

  function syncBulkCategoryFromStockFilter() {
    const catSel = document.getElementById("bpCategory");
    const brandSel = document.getElementById("bpBrand");
    if (!catSel) return;
    if (state.stockCategory === "indumentaria" && state.stockSubcat) {
      catSel.value = `indumentaria:${state.stockSubcat}`;
    } else if (state.stockCategory) {
      catSel.value = state.stockCategory;
    }
    refreshBulkPriceBrandsAndPreview(state.stockBrand || "TODAS");
    if (brandSel && state.stockBrand) {
      brandSel.value = state.stockBrand;
      updateBulkPricePreview();
    }
  }

  function refreshBulkPriceBrandsAndPreview(preferredBrand) {
    const catSel = document.getElementById("bpCategory");
    const brandSel = document.getElementById("bpBrand");
    if (!catSel || !brandSel) return;
    const prevBrand = preferredBrand || brandSel.value || "TODAS";
    const catProds = (state.products || []).filter((p) => matchesBulkCategory(p, catSel.value));
    const brands = Array.from(new Set(catProds.map((p) => p.brand).filter(Boolean))).sort();
    brandSel.innerHTML =
      `<option value="TODAS">Todas las marcas (${catProds.length})</option>` +
      brands.map((b) => `<option value="${esc(b)}">${esc(b)}</option>`).join("");
    brandSel.value = brands.includes(prevBrand) ? prevBrand : "TODAS";
    updateBulkPricePreview();
  }

  function onBulkCategoryChange() {
    refreshBulkPriceBrandsAndPreview("TODAS");
  }

  function getSelectedBulkTargets() {
    const targets = [];
    if (document.getElementById("bpTargetPrice")?.checked) targets.push("price");
    if (document.getElementById("bpTargetLocalList")?.checked) targets.push("local_list_price");
    if (document.getElementById("bpTargetCash")?.checked) targets.push("cash_price");
    return targets;
  }

  function calcAdjustedPricePreview(val, direction, pct, roundTo) {
    const mult = direction === "increase" ? 1 + pct / 100 : 1 - pct / 100;
    const raw = Number(val) * mult;
    const res = roundTo > 1 ? Math.round(raw / roundTo) * roundTo : Math.round(raw);
    return Math.max(1, res);
  }

  function updateBulkPricePreview() {
    const box = document.getElementById("bpPreviewBox");
    if (!box) return;
    const catSel = document.getElementById("bpCategory");
    const brandVal = document.getElementById("bpBrand")?.value || "TODAS";
    const direction = document.getElementById("bpDirection")?.value || "increase";
    const pct = parsePercentInput(document.getElementById("bpPercent")?.value);
    const roundTo = parseInt(document.getElementById("bpRoundTo")?.value || "1", 10) || 1;
    const targets = getSelectedBulkTargets();

    const matched = (state.products || []).filter((p) => {
      if (!matchesBulkCategory(p, catSel?.value || "cascos")) return false;
      if (brandVal !== "TODAS" && p.brand !== brandVal) return false;
      return true;
    });

    if (!matched.length) {
      box.innerHTML = `<span style="color:#e63946; font-weight:700;">No hay productos en esta categoría/marca.</span>`;
      return;
    }
    if (!targets.length) {
      box.innerHTML = `<span style="color:#d97706; font-weight:700;">Tildá al menos un tipo de precio (3 s/interés, Lista o Efectivo).</span>`;
      return;
    }
    if (!pct) {
      box.innerHTML = `Productos alcanzados: <strong>${matched.length}</strong>. Ingresá un porcentaje (ej: <strong>5</strong> o <strong>7.5</strong>) para previsualizar cómo quedan.`;
      return;
    }
    if (direction === "decrease" && pct >= 100) {
      box.innerHTML = `<span style="color:#e63946; font-weight:700;">La disminución debe ser menor al 100%.</span>`;
      return;
    }

    const sample = matched.find((p) => (targets.includes("local_list_price") ? p.local_list_price > 0 : true)) || matched[0];
    const signStr = direction === "increase" ? `+${pct}%` : `-${pct}%`;
    const sampleParts = [];
    if (targets.includes("price") && sample.price > 0) {
      sampleParts.push(`3 s/int: ${fmt(sample.price)} → <strong>${fmt(calcAdjustedPricePreview(sample.price, direction, pct, roundTo))}</strong>`);
    }
    if (targets.includes("local_list_price")) {
      if (sample.local_list_price > 0) {
        sampleParts.push(`Lista: ${fmt(sample.local_list_price)} → <strong>${fmt(calcAdjustedPricePreview(sample.local_list_price, direction, pct, roundTo))}</strong>`);
      } else {
        const withLocalCount = matched.filter((x) => x.local_list_price > 0).length;
        sampleParts.push(`Lista: <em>(${withLocalCount} de ${matched.length} tienen Lista cargada)</em>`);
      }
    }
    if (targets.includes("cash_price")) {
      const baseCash = sample.cash_price || sample.transfer_price || sample.price;
      if (baseCash > 0) {
        sampleParts.push(`Ef/Tr: ${fmt(baseCash)} → <strong>${fmt(calcAdjustedPricePreview(baseCash, direction, pct, roundTo))}</strong>`);
      }
    }

    box.innerHTML = `
      <div><strong>${signStr}</strong> sobre <strong>${matched.length} producto(s)</strong> · Ejemplo en <em>${esc(sample.name)}</em>: ${sampleParts.join(" · ")}</div>
    `;
  }

  async function applyBulkPriceAdjust() {
    const catSel = document.getElementById("bpCategory");
    const catLabel = catSel?.options[catSel.selectedIndex]?.text || "";
    const brandVal = document.getElementById("bpBrand")?.value || "TODAS";
    const direction = document.getElementById("bpDirection")?.value || "increase";
    const pct = parsePercentInput(document.getElementById("bpPercent")?.value);
    const roundTo = parseInt(document.getElementById("bpRoundTo")?.value || "1", 10) || 1;
    const targets = getSelectedBulkTargets();

    if (!targets.length) return toast("Elegí al menos un precio a modificar", true);
    if (!pct) return toast("Ingresá un porcentaje válido (ej: 5 o 7.5)", true);
    if (direction === "decrease" && pct >= 100) return toast("La disminución debe ser menor al 100%", true);

    const targetNames = [];
    if (targets.includes("price")) targetNames.push("Precio 3 s/interés");
    if (targets.includes("local_list_price")) targetNames.push("Precio Lista (Local)");
    if (targets.includes("cash_price")) targetNames.push("Precio Efectivo / Transf.");

    const actionVerb = direction === "increase" ? `AUMENTAR +${pct}%` : `DISMINUIR -${pct}%`;
    const brandLabel = brandVal === "TODAS" ? "Todas las marcas" : `Marca: ${brandVal}`;
    const ok = confirm(
      `¿Confirmás ${actionVerb}?\n\n` +
      `• Categoría: ${catLabel}\n` +
      `• Filtro: ${brandLabel}\n` +
      `• Precios afectados: ${targetNames.join(", ")}\n\n` +
      `Se actualizarán todos los productos que coincidan en la base de datos.`
    );
    if (!ok) return;

    const btn = document.getElementById("bpApplyBtn");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Aplicando...";
    }

    try {
      const res = await fetch("/api/admin/products/bulk-price", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category: catSel.value,
          brand: brandVal,
          direction,
          percent: pct,
          targets,
          round_to: roundTo,
        }),
      });
      const data = await res.json();
      if (data.ok) {
        toast(`✅ Ajuste (${direction === "increase" ? "+" : "-"}${pct}%) aplicado en ${data.updated_count} producto(s)`);
        document.getElementById("bpPercent").value = "";
        await loadState();
      } else {
        toast(data.error || "No se pudo aplicar el ajuste", true);
      }
    } catch {
      toast("Error de conexión al actualizar precios", true);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "⚡ Aplicar ajuste";
      }
    }
  }

  async function toggleActive(productId, isActive) {
    const res = await fetch(`/api/admin/product/${productId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ is_active: isActive }),
    });
    const data = await res.json();
    if (data.ok) {
      toast(isActive ? "Producto visible en la web" : "Producto pausado en la web");
      await loadState();
    }
  }

  async function toggleOutlet(productId, isOutlet) {
    const res = await fetch(`/api/admin/product/${productId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ is_outlet: isOutlet }),
    });
    const data = await res.json();
    if (data.ok) {
      toast(isOutlet ? "🏷️ Marcado como Outlet (Usado)" : "Quitado de Outlet (Nuevo)");
      await loadState();
    }
  }

  async function deleteProduct(productId, name) {
    const prodName = name || (state.products.find((x) => x.id === productId) || {}).name || "este producto";
    if (!confirm(`¿Eliminar "${prodName}" de la base de datos?`)) return;
    const res = await fetch(`/api/admin/product/${productId}`, { method: "DELETE" });
    const data = await res.json();
    if (data.ok) {
      toast("Producto eliminado");
      await loadState();
    }
  }

  // ---------------- EDITAR PRODUCTO COMPLETO ----------------
  let editImages = [];

  function renderImageListHtml(images, mode) {
    if (!images.length) {
      return `<div style="font-size:12px; color:#6b7280;">Sin fotos cargadas todavía. La primera que subas será la <strong>Portada</strong>.</div>`;
    }
    return images
      .map((url, idx) => {
        const isCover = idx === 0;
        return `<div style="position:relative; width:112px; border-radius:10px; background:#ffffff; padding:5px; border:${isCover ? "2px solid #111111" : "1px solid #d1d5db"}; display:flex; flex-direction:column; gap:4px; align-items:center;">
          <div onclick="window.WhipPOS.openImageGallery('${mode}', ${idx})" title="Clic para ver en grande" style="position:relative; width:100px; height:88px; border-radius:6px; background:#f8f9fa; padding:3px; display:flex; align-items:center; justify-content:center; overflow:hidden; cursor:zoom-in;">
            <img src="${esc(cldUrl(url, 480))}" alt="" loading="lazy" decoding="async" style="width:100%; height:100%; object-fit:contain;">
            <span style="position:absolute; bottom:3px; right:3px; background:rgba(17,17,17,0.72); color:#fff; font-size:9.5px; font-weight:700; padding:1px 5px; border-radius:999px; pointer-events:none;">🔍 Ver</span>
          </div>
          <button type="button" onclick="window.WhipPOS.removeImage('${mode}', ${idx})" title="Quitar foto" style="position:absolute; top:-7px; right:-7px; width:20px; height:20px; border-radius:50%; border:none; background:#e63946; color:#fff; font-size:11px; font-weight:800; cursor:pointer; display:flex; align-items:center; justify-content:center;">✕</button>
          ${
            isCover
              ? `<span style="width:100%; text-align:center; font-size:10px; font-weight:800; background:#111111; color:#ffffff; padding:2px 4px; border-radius:5px;">★ PORTADA</span>`
              : `<button type="button" onclick="window.WhipPOS.setCoverImage('${mode}', ${idx})" title="Usar como foto principal" style="width:100%; font-size:10px; font-weight:700; background:#f3f4f6; color:#111; border:1px solid #d1d5db; padding:2px 4px; border-radius:5px; cursor:pointer;">★ Portada</button>`
          }
          <div style="display:flex; justify-content:space-between; align-items:center; width:100%; gap:3px;">
            <button type="button" ${idx === 0 ? "disabled" : ""} onclick="window.WhipPOS.moveImage('${mode}', ${idx}, -1)" title="Mover a la izquierda" style="flex:1; height:20px; font-size:11px; font-weight:800; border-radius:4px; border:1px solid #d1d5db; background:#fff; color:#111; cursor:pointer; opacity:${idx === 0 ? "0.35" : "1"};">‹</button>
            <span style="font-size:10px; color:#6b7280; font-weight:700;">#${idx + 1}</span>
            <button type="button" ${idx === images.length - 1 ? "disabled" : ""} onclick="window.WhipPOS.moveImage('${mode}', ${idx}, 1)" title="Mover a la derecha" style="flex:1; height:20px; font-size:11px; font-weight:800; border-radius:4px; border:1px solid #d1d5db; background:#fff; color:#111; cursor:pointer; opacity:${idx === images.length - 1 ? "0.35" : "1"};">›</button>
          </div>
        </div>`;
      })
      .join("");
  }

  // ---------------- MINI GALERÍA LIGHTBOX EN POS ----------------
  const galleryState = {
    mode: "edit", // 'edit' | 'new' | 'readonly'
    images: [],
    idx: 0,
    title: "Vista de fotos",
  };

  function syncPosGalleryModal() {
    const modal = document.getElementById("posGalleryModal");
    if (!modal) return;
    const list = galleryState.mode === "edit" ? editImages : galleryState.mode === "new" ? newImages : galleryState.images;
    if (!list || !list.length) {
      modal.classList.remove("open");
      return;
    }
    if (galleryState.idx >= list.length) galleryState.idx = list.length - 1;
    if (galleryState.idx < 0) galleryState.idx = 0;

    document.getElementById("posGalleryTitle").textContent = galleryState.title || "Vista de fotos";
    document.getElementById("posGalleryCounter").textContent = `${galleryState.idx + 1} / ${list.length}${galleryState.idx === 0 ? " · ★ Portada principal" : ""}`;
    document.getElementById("posGalleryImg").src = cldUrl(list[galleryState.idx], 1000);

    const prevBtn = document.getElementById("posGalleryPrev");
    const nextBtn = document.getElementById("posGalleryNext");
    if (prevBtn) prevBtn.style.display = list.length > 1 ? "flex" : "none";
    if (nextBtn) nextBtn.style.display = list.length > 1 ? "flex" : "none";

    const coverBtn = document.getElementById("posGallerySetCoverBtn");
    const delBtn = document.getElementById("posGalleryDeleteBtn");
    const isEditable = galleryState.mode === "edit" || galleryState.mode === "new";
    if (coverBtn) {
      coverBtn.style.display = isEditable ? "inline-flex" : "none";
      coverBtn.disabled = galleryState.idx === 0;
      coverBtn.textContent = galleryState.idx === 0 ? "★ Portada actual" : "★ Usar como Portada";
      coverBtn.style.opacity = galleryState.idx === 0 ? "0.55" : "1";
    }
    if (delBtn) {
      delBtn.style.display = isEditable ? "inline-flex" : "none";
    }

    const thumbsWrap = document.getElementById("posGalleryThumbs");
    if (thumbsWrap) {
      thumbsWrap.style.display = list.length > 1 ? "flex" : "none";
      thumbsWrap.innerHTML = list
        .map(
          (u, i) => `<button type="button" class="gallery-thumb ${i === galleryState.idx ? "active" : ""}" onclick="window.WhipPOS.selectImageGallery(${i})" title="Foto #${i + 1}">
            <img src="${esc(cldUrl(u, 480))}" alt="" loading="lazy" decoding="async">
          </button>`
        )
        .join("");
    }
  }

  function openImageGallery(mode, idx = 0) {
    const list = mode === "new" ? newImages : editImages;
    if (!list || !list.length) return;
    galleryState.mode = mode;
    galleryState.idx = idx;
    galleryState.title = mode === "edit"
      ? (document.getElementById("epName")?.value || "Editar fotos del producto")
      : (document.getElementById("pnpName")?.value || "Fotos del nuevo producto");
    syncPosGalleryModal();
    document.getElementById("posGalleryModal")?.classList.add("open");
  }

  function openProductGallery(productId) {
    const p = state.products.find((x) => x.id === productId);
    if (!p || !p.images || !p.images.length) return;
    galleryState.mode = "readonly";
    galleryState.images = [...p.images];
    galleryState.idx = 0;
    galleryState.title = `${p.brand} — ${p.name}`;
    syncPosGalleryModal();
    document.getElementById("posGalleryModal")?.classList.add("open");
  }

  function stepImageGallery(delta) {
    const list = galleryState.mode === "edit" ? editImages : galleryState.mode === "new" ? newImages : galleryState.images;
    if (!list || list.length < 2) return;
    galleryState.idx = (galleryState.idx + delta + list.length) % list.length;
    syncPosGalleryModal();
  }

  function selectImageGallery(idx) {
    galleryState.idx = idx;
    syncPosGalleryModal();
  }

  function setCoverFromGallery() {
    if (galleryState.mode !== "edit" && galleryState.mode !== "new") return;
    if (galleryState.idx <= 0) return;
    setCoverImage(galleryState.mode, galleryState.idx);
    galleryState.idx = 0;
    syncPosGalleryModal();
    toast("★ Foto establecida como Portada");
  }

  function deleteFromGallery() {
    if (galleryState.mode !== "edit" && galleryState.mode !== "new") return;
    removeImage(galleryState.mode, galleryState.idx);
    syncPosGalleryModal();
  }

  document.addEventListener("keydown", (e) => {
    const modal = document.getElementById("posGalleryModal");
    if (!modal || !modal.classList.contains("open")) return;
    if (e.key === "Escape") {
      e.stopPropagation();
      modal.classList.remove("open");
    } else if (e.key === "ArrowLeft") {
      stepImageGallery(-1);
    } else if (e.key === "ArrowRight") {
      stepImageGallery(1);
    }
  });

  function renderEditImages() {
    const wrap = document.getElementById("epImagesList");
    if (wrap) wrap.innerHTML = renderImageListHtml(editImages, "edit");
    if (colorEditor.edit.groups.length) {
      syncColorEditorFromDom("edit");
      renderColorEditor("edit");
    }
  }

  function setCoverImage(mode, idx) {
    const arr = mode === "new" ? newImages : editImages;
    if (idx <= 0 || idx >= arr.length) return;
    const [picked] = arr.splice(idx, 1);
    arr.unshift(picked);
    mode === "new" ? renderNewImages() : renderEditImages();
  }

  function moveImage(mode, idx, delta) {
    const arr = mode === "new" ? newImages : editImages;
    const target = idx + delta;
    if (target < 0 || target >= arr.length) return;
    const tmp = arr[idx];
    arr[idx] = arr[target];
    arr[target] = tmp;
    mode === "new" ? renderNewImages() : renderEditImages();
  }

  function removeImage(mode, idx) {
    const arr = mode === "new" ? newImages : editImages;
    arr.splice(idx, 1);
    mode === "new" ? renderNewImages() : renderEditImages();
  }

  // ---------------- COMPACT COLOR-TAB VARIANT EDITOR (NEW + EDIT) ----------------
  const colorEditor = {
    new: { activeIdx: 0, groups: [] },
    edit: { activeIdx: 0, groups: [] },
  };

  function getDefaultNewColorGroups() {
    return [
      {
        color: "Negro Mate",
        image: "",
        sizes: [
          { id: "", size: "S", sku: "", stock: 1 },
          { id: "", size: "M", sku: "", stock: 3 },
          { id: "", size: "L", sku: "", stock: 2 },
          { id: "", size: "XL", sku: "", stock: 1 },
        ],
      },
    ];
  }

  function syncColorEditorFromDom(mode) {
    const wrapId = mode === "new" ? "pnpColorEditorWrap" : "epColorEditorWrap";
    const wrap = document.getElementById(wrapId);
    const st = colorEditor[mode];
    if (!wrap || !st.groups.length) return;
    const g = st.groups[st.activeIdx];
    if (!g) return;

    const colInp = wrap.querySelector(".ce-color-name-input");
    if (colInp) {
      g.color = colInp.value.trim() || g.color || "Único";
    }
    const imgSel = wrap.querySelector(".ce-color-img-select");
    if (imgSel) {
      g.image = imgSel.value || "";
    }
    const rows = Array.from(wrap.querySelectorAll(".ce-size-row"));
    if (rows.length) {
      g.sizes = rows.map((r) => ({
        id: r.querySelector(".ce-vid")?.value || "",
        size: (r.querySelector(".ce-vsize")?.value || "").trim(),
        sku: (r.querySelector(".ce-vsku")?.value || "").trim(),
        stock: Math.max(0, parseInt(r.querySelector(".ce-vstock")?.value || "0", 10) || 0),
      }));
    }
  }

  function renderColorEditor(mode) {
    const wrapId = mode === "new" ? "pnpColorEditorWrap" : "epColorEditorWrap";
    const wrap = document.getElementById(wrapId);
    if (!wrap) return;
    const st = colorEditor[mode];
    if (!st.groups.length) {
      st.groups = getDefaultNewColorGroups();
      st.activeIdx = 0;
    }
    if (st.activeIdx >= st.groups.length) st.activeIdx = st.groups.length - 1;
    if (st.activeIdx < 0) st.activeIdx = 0;

    const imgs = mode === "new" ? newImages : editImages;
    const g = st.groups[st.activeIdx];
    if (g.image && !imgs.includes(g.image)) {
      g.image = "";
    }

    const tabsHtml =
      st.groups
        .map((grp, idx) => {
          const sumStock = (grp.sizes || []).reduce((s, x) => s + (Number(x.stock) || 0), 0);
          return `<button type="button" class="ce-tab-btn ${idx === st.activeIdx ? "active" : ""}" onclick="window.WhipPOS.selectEditorColorTab('${mode}', ${idx})">
            <span class="ce-tab-lbl">${esc(grp.color || "Color")}</span>
            <span style="font-size:10.5px; opacity:0.8;">(${sumStock})</span>
          </button>`;
        })
        .join("") +
      `<button type="button" class="ce-tab-add" onclick="window.WhipPOS.addEditorColorTab('${mode}')">+ Agregar color</button>`;

    const imgOpts =
      `<option value="">Portada principal</option>` +
      imgs
        .map(
          (u, idx) =>
            `<option value="${esc(u)}" ${g.image === u ? "selected" : ""}>Foto #${idx + 1}${idx === 0 ? " (Portada)" : ""}</option>`
        )
        .join("");
    const previewImg = g.image || imgs[0] || "";

    const sizeRowsHtml = (g.sizes || [])
      .map(
        (sz, sIdx) => `<div class="ce-size-row" style="display:grid; grid-template-columns:86px 1fr 78px 30px; gap:6px; align-items:center;">
          <input type="hidden" class="ce-vid" value="${sz.id || ""}">
          <input type="text" class="ce-vsize" value="${esc(sz.size || "")}" placeholder="M / Único" required style="height:32px; padding:0 8px; border-radius:7px; border:1px solid #d1d5db; background:#fff; color:#111; font-weight:700; font-size:12.5px;">
          <input type="text" class="ce-vsku" value="${esc(sz.sku || "")}" placeholder="Auto SKU" style="height:32px; padding:0 8px; border-radius:7px; border:1px solid #d1d5db; background:#fff; color:#111; font-size:11.5px; font-family:monospace;">
          <input type="number" class="ce-vstock" value="${sz.stock ?? 0}" min="0" oninput="window.WhipPOS.refreshEditorTabCounts('${mode}')" style="height:32px; padding:0 8px; border-radius:7px; border:1px solid #d1d5db; background:#fff; color:#111; font-weight:800; font-size:12.5px;">
          <button type="button" onclick="window.WhipPOS.removeEditorSizeRow('${mode}', ${sIdx})" title="Quitar talle" style="width:28px; height:32px; border-radius:7px; border:1px solid #fecaca; background:#fef2f2; color:#e63946; cursor:pointer; font-weight:800;">✕</button>
        </div>`
      )
      .join("");

    wrap.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px; flex-wrap:wrap;">
        <strong style="font-size:13px; color:#111;">🎨 Colores y Talles</strong>
        <div style="display:flex; gap:5px; align-items:center;">
          <button type="button" class="btn btn-outline" style="height:25px; padding:0 8px; font-size:11px;" onclick="window.WhipPOS.applyEditorSizePreset('${mode}', 'unico')">Talle Único</button>
          <button type="button" class="btn btn-outline" style="height:25px; padding:0 8px; font-size:11px;" onclick="window.WhipPOS.applyEditorSizePreset('${mode}', 'smlxl')">S / M / L / XL</button>
          <button type="button" class="btn btn-outline" style="height:25px; padding:0 9px; font-size:11px; border-color:#111; color:#111;" onclick="window.WhipPOS.addEditorSizeRow('${mode}')">+ Talle</button>
        </div>
      </div>

      <div class="ce-tabs-bar">${tabsHtml}</div>

      <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; padding:8px 10px; border-radius:8px; background:#ffffff; border:1px solid #e5e7eb; margin-bottom:8px;">
        <div style="flex:1; min-width:130px;">
          <label style="display:block; font-size:10.5px; font-weight:800; color:#6b7280; margin-bottom:2px;">COLOR ACTIVO</label>
          <input type="text" class="ce-color-name-input" value="${esc(g.color)}" placeholder="Ej: Negro Mate" oninput="window.WhipPOS.onEditorColorNameInput('${mode}', this.value)" style="width:100%; height:30px; padding:0 8px; border-radius:6px; border:1px solid #d1d5db; font-size:12.5px; font-weight:700;">
        </div>
        <div style="flex:1.2; min-width:155px;">
          <label style="display:block; font-size:10.5px; font-weight:800; color:#6b7280; margin-bottom:2px;">FOTO DE ESTE COLOR</label>
          <div style="display:flex; align-items:center; gap:6px;">
            <select class="ce-color-img-select" onchange="window.WhipPOS.onEditorColorImageChange('${mode}', this.value)" style="flex:1; height:30px; padding:0 6px; border-radius:6px; border:1px solid #d1d5db; font-size:12px; background:#fff;">
              ${imgOpts}
            </select>
            ${previewImg ? `<img src="${esc(cldUrl(previewImg, 480))}" alt="" loading="lazy" decoding="async" style="width:30px; height:30px; border-radius:6px; object-fit:contain; border:1px solid #e5e7eb; background:#f8f9fa; padding:1px;">` : ""}
          </div>
        </div>
        ${
          st.groups.length > 1
            ? `<button type="button" onclick="window.WhipPOS.removeEditorColorTab('${mode}', ${st.activeIdx})" title="Eliminar este color y sus talles" style="align-self:flex-end; height:30px; padding:0 9px; border-radius:6px; border:1px solid #fecaca; background:#fef2f2; color:#e63946; font-size:11px; font-weight:700; cursor:pointer;">Eliminar color</button>`
            : ""
        }
      </div>

      <div style="display:grid; grid-template-columns:86px 1fr 78px 30px; gap:6px; font-size:10.5px; color:#6b7280; margin-bottom:4px; font-weight:800; padding:0 2px;">
        <span>TALLE</span><span>SKU / CÓDIGO</span><span>STOCK</span><span></span>
      </div>
      <div style="display:flex; flex-direction:column; gap:5px;">
        ${sizeRowsHtml || `<div style="font-size:12px; color:#6b7280; padding:6px 2px;">Sin talles en este color. Tocá <strong>+ Talle</strong> arriba.</div>`}
      </div>
    `;
  }

  function selectEditorColorTab(mode, idx) {
    syncColorEditorFromDom(mode);
    colorEditor[mode].activeIdx = idx;
    renderColorEditor(mode);
  }

  function addEditorColorTab(mode) {
    syncColorEditorFromDom(mode);
    const st = colorEditor[mode];
    const entered = window.prompt("Nombre del nuevo color (ej: Rojo, Blanco, Azul):", "");
    if (entered === null) return;
    const newCol = entered.trim();
    if (!newCol) return toast("Ingresá un nombre de color válido", true);
    if (st.groups.some((x) => x.color.toLowerCase() === newCol.toLowerCase())) {
      return toast("Ese color ya existe en este producto", true);
    }
    const templateSizes =
      st.groups[0] && st.groups[0].sizes.length
        ? st.groups[0].sizes.map((s) => ({ id: "", size: s.size || "M", sku: "", stock: 0 }))
        : [
            { id: "", size: "S", sku: "", stock: 0 },
            { id: "", size: "M", sku: "", stock: 0 },
            { id: "", size: "L", sku: "", stock: 0 },
            { id: "", size: "XL", sku: "", stock: 0 },
          ];
    st.groups.push({ color: newCol, image: "", sizes: templateSizes });
    st.activeIdx = st.groups.length - 1;
    renderColorEditor(mode);
  }

  function removeEditorColorTab(mode, idx) {
    syncColorEditorFromDom(mode);
    const st = colorEditor[mode];
    if (st.groups.length <= 1) return;
    const colName = st.groups[idx]?.color || "este color";
    if (!confirm(`¿Quitar el color "${colName}" y todos sus talles?`)) return;
    st.groups.splice(idx, 1);
    if (st.activeIdx >= st.groups.length) st.activeIdx = st.groups.length - 1;
    renderColorEditor(mode);
  }

  function onEditorColorNameInput(mode, val) {
    const st = colorEditor[mode];
    const g = st.groups[st.activeIdx];
    if (!g) return;
    g.color = val.trim() || "Color";
    const wrapId = mode === "new" ? "pnpColorEditorWrap" : "epColorEditorWrap";
    const activeTabLbl = document.querySelector(`#${wrapId} .ce-tab-btn.active .ce-tab-lbl`);
    if (activeTabLbl) activeTabLbl.textContent = g.color;
  }

  function onEditorColorImageChange(mode, val) {
    syncColorEditorFromDom(mode);
    const st = colorEditor[mode];
    if (st.groups[st.activeIdx]) st.groups[st.activeIdx].image = val || "";
    renderColorEditor(mode);
  }

  function refreshEditorTabCounts(mode) {
    syncColorEditorFromDom(mode);
    const st = colorEditor[mode];
    const wrapId = mode === "new" ? "pnpColorEditorWrap" : "epColorEditorWrap";
    const btns = document.querySelectorAll(`#${wrapId} .ce-tab-btn`);
    btns.forEach((b, i) => {
      const grp = st.groups[i];
      if (!grp) return;
      const sum = (grp.sizes || []).reduce((s, x) => s + (Number(x.stock) || 0), 0);
      const spans = b.querySelectorAll("span");
      if (spans[1]) spans[1].textContent = `(${sum})`;
    });
  }

  function addEditorSizeRow(mode) {
    syncColorEditorFromDom(mode);
    const st = colorEditor[mode];
    const g = st.groups[st.activeIdx];
    if (!g) return;
    g.sizes.push({ id: "", size: "", sku: "", stock: 1 });
    renderColorEditor(mode);
  }

  function removeEditorSizeRow(mode, sIdx) {
    syncColorEditorFromDom(mode);
    const st = colorEditor[mode];
    const g = st.groups[st.activeIdx];
    if (!g) return;
    g.sizes.splice(sIdx, 1);
    renderColorEditor(mode);
  }

  function applyEditorSizePreset(mode, preset) {
    syncColorEditorFromDom(mode);
    const st = colorEditor[mode];
    const g = st.groups[st.activeIdx];
    if (!g) return;
    if (preset === "unico") {
      const keepId = g.sizes.find((x) => (x.size || "").toLowerCase() === "único" || (x.size || "").toLowerCase() === "unico")?.id || "";
      g.sizes = [{ id: keepId, size: "Único", sku: "", stock: 1 }];
    } else {
      const bySize = new Map((g.sizes || []).map((x) => [(x.size || "").toUpperCase(), x]));
      g.sizes = ["S", "M", "L", "XL"].map((sz) => bySize.get(sz) || { id: "", size: sz, sku: "", stock: 1 });
    }
    renderColorEditor(mode);
  }

  function collectEditorVariantsAndColorImages(mode) {
    syncColorEditorFromDom(mode);
    const st = colorEditor[mode];
    const variants = [];
    const color_images = {};
    for (const grp of st.groups) {
      const cName = (grp.color || "").trim() || "Único";
      if (grp.image) {
        color_images[cName] = grp.image;
      }
      for (const sz of grp.sizes || []) {
        const sName = (sz.size || "").trim();
        if (!sName) continue;
        variants.push({
          id: sz.id || null,
          size: sName,
          color: cName,
          sku: (sz.sku || "").trim(),
          stock: Math.max(0, parseInt(sz.stock || 0, 10) || 0),
        });
      }
    }
    return { variants, color_images };
  }

  function openNewProductModal() {
    if (!colorEditor.new.groups.length) {
      colorEditor.new.groups = getDefaultNewColorGroups();
      colorEditor.new.activeIdx = 0;
    }
    renderColorEditor("new");
    document.getElementById("posNewProductModal")?.classList.add("open");
  }

  function openEditProduct(productId) {
    const p = state.products.find((x) => x.id === productId);
    if (!p) return;

    document.getElementById("epId").value = p.id;
    document.getElementById("epName").value = p.name || "";
    document.getElementById("epBrand").value = p.brand || "";
    document.getElementById("epCategory").value = p.category_slug || "cascos";
    const epSubField = document.getElementById("epSubcatField");
    if (epSubField) epSubField.style.display = (p.category_slug === "indumentaria") ? "block" : "none";
    const epSubSel = document.getElementById("epSubcategory");
    if (epSubSel) epSubSel.value = p.subcategory || "competicion";
    document.getElementById("epPrice").value = fmtInputARS(p.price || 0);
    document.getElementById("epLocalListPrice").value = p.local_list_price ? fmtInputARS(p.local_list_price) : "";
    document.getElementById("epCashPrice").value = fmtInputARS(p.cash_price || p.transfer_price || 0);
    document.getElementById("epComparePrice").value = p.compare_at_price ? fmtInputARS(p.compare_at_price) : "";
    document.getElementById("epIsActive").checked = Boolean(p.is_active);
    document.getElementById("epIsFeatured").checked = Boolean(p.is_featured);
    document.getElementById("epIsOutlet").checked = Boolean(p.is_outlet);
    document.getElementById("epDescription").value = p.description || "";
    document.getElementById("epImageUrlInput").value = "";

    editImages = [...(p.images || [])];

    // Agrupar variantes existentes por color
    const groupedMap = new Map();
    const cImgs = p.color_images || {};
    for (const v of p.variants || []) {
      const cName = (v.color || "Único").trim() || "Único";
      if (!groupedMap.has(cName)) {
        groupedMap.set(cName, { color: cName, image: cImgs[cName] || "", sizes: [] });
      }
      groupedMap.get(cName).sizes.push({
        id: v.id,
        size: v.size,
        sku: v.sku,
        stock: v.stock,
      });
    }
    colorEditor.edit.groups = groupedMap.size ? Array.from(groupedMap.values()) : getDefaultNewColorGroups();
    colorEditor.edit.activeIdx = 0;

    renderEditImages();
    renderColorEditor("edit");

    document.getElementById("posEditProductModal").classList.add("open");
  }

  async function uploadEditImage(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    try {
      const res = await fetch("/api/admin/upload-image", { method: "POST", body: fd });
      const data = await res.json();
      if (data.ok && data.url) {
        editImages.push(data.url);
        renderEditImages();
        toast("📷 Foto subida correctamente");
      } else {
        toast(data.error || "Error subiendo imagen", true);
      }
    } catch {
      toast("Error de conexión al subir imagen", true);
    } finally {
      input.value = "";
    }
  }

  function addEditImageUrl() {
    const inp = document.getElementById("epImageUrlInput");
    const url = (inp?.value || "").trim();
    if (!url) return;
    editImages.push(url);
    inp.value = "";
    renderEditImages();
  }

  function removeEditImage(idx) {
    editImages.splice(idx, 1);
    renderEditImages();
  }

  document.getElementById("posEditProductForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = parseInt(document.getElementById("epId").value, 10);
    const { variants, color_images } = collectEditorVariantsAndColorImages("edit");
    if (!variants.length) {
      return toast("Agregá al menos un talle al producto.", true);
    }

    const btn = document.getElementById("epSaveBtn");
    btn.disabled = true;
    btn.textContent = "Guardando...";

    const payload = {
      name: document.getElementById("epName").value.trim(),
      brand: document.getElementById("epBrand").value.trim(),
      category_slug: document.getElementById("epCategory").value,
      subcategory: document.getElementById("epCategory").value === "indumentaria" ? (document.getElementById("epSubcategory")?.value || "competicion") : "",
      price: parseInputARS(document.getElementById("epPrice").value),
      local_list_price: parseInputARS(document.getElementById("epLocalListPrice").value) || null,
      cash_price: parseInputARS(document.getElementById("epCashPrice").value) || null,
      compare_at_price: parseInputARS(document.getElementById("epComparePrice").value) || null,
      is_active: document.getElementById("epIsActive").checked,
      is_featured: document.getElementById("epIsFeatured").checked,
      is_outlet: document.getElementById("epIsOutlet").checked,
      description: document.getElementById("epDescription").value.trim(),
      images: editImages,
      color_images,
      variants,
    };

    try {
      const res = await fetch(`/api/admin/product/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (data.ok) {
        document.getElementById("posEditProductModal").classList.remove("open");
        toast("✅ Producto actualizado en Local y Web");
        await loadState();
      } else {
        toast(data.error || "Error al guardar cambios", true);
      }
    } catch {
      toast("Error de conexión al guardar.", true);
    } finally {
      btn.disabled = false;
      btn.textContent = "Guardar Cambios";
    }
  });

  let newImages = [];

  function renderNewImages() {
    const wrap = document.getElementById("pnpImagesList");
    if (wrap) wrap.innerHTML = renderImageListHtml(newImages, "new");
    if (colorEditor.new.groups.length) {
      syncColorEditorFromDom("new");
      renderColorEditor("new");
    }
  }

  async function uploadNewImage(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    try {
      const res = await fetch("/api/admin/upload-image", { method: "POST", body: fd });
      const data = await res.json();
      if (data.ok && data.url) {
        newImages.push(data.url);
        renderNewImages();
        toast("📷 Foto subida correctamente");
      } else {
        toast(data.error || "Error subiendo imagen", true);
      }
    } catch {
      toast("Error de conexión al subir imagen", true);
    } finally {
      input.value = "";
    }
  }

  function addNewImageUrl() {
    const inp = document.getElementById("pnpImageUrlInput");
    const url = (inp?.value || "").trim();
    if (!url) return;
    newImages.push(url);
    inp.value = "";
    renderNewImages();
  }

  function removeNewImage(idx) {
    newImages.splice(idx, 1);
    renderNewImages();
  }

  async function importProductsFile(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    toast("⏳ Importando productos...");
    try {
      const res = await fetch("/api/admin/import-products", { method: "POST", body: fd });
      const data = await res.json();
      if (!data.ok) {
        toast(data.error || "Error importando archivo", true);
        return;
      }
      let msg = `✅ ${data.created} producto(s) y ${data.variants} variante(s) importados.`;
      if (data.errors && data.errors.length) {
        msg += ` (${data.errors.length} fila(s) omitidas)`;
        alert(msg + "\n\nObservaciones:\n" + data.errors.join("\n"));
      } else {
        toast(msg);
      }
      await loadState();
    } catch {
      toast("Error de conexión al importar.", true);
    } finally {
      input.value = "";
    }
  }

  document.getElementById("posNewProductForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const { variants, color_images } = collectEditorVariantsAndColorImages("new");
    if (!variants.length) {
      return toast("Agregá al menos un talle al producto.", true);
    }
    const payload = {
      name: document.getElementById("pnpName").value.trim(),
      brand: document.getElementById("pnpBrand").value.trim(),
      category_slug: document.getElementById("pnpCategory").value,
      subcategory: document.getElementById("pnpCategory").value === "indumentaria" ? (document.getElementById("pnpSubcategory")?.value || "competicion") : "",
      price: parseInputARS(document.getElementById("pnpPrice").value),
      local_list_price: parseInputARS(document.getElementById("pnpLocalListPrice").value) || null,
      cash_price: parseInputARS(document.getElementById("pnpCashPrice").value) || null,
      compare_at_price: parseInputARS(document.getElementById("pnpComparePrice").value) || null,
      color: variants[0]?.color || "Negro Mate",
      description: document.getElementById("pnpDescription").value.trim(),
      images: newImages,
      color_images,
      variants,
      is_outlet: Boolean(document.getElementById("pnpIsOutlet")?.checked),
    };
    const res = await fetch("/api/admin/products", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (data.ok) {
      document.getElementById("posNewProductModal").classList.remove("open");
      document.getElementById("pnpName").value = "";
      document.getElementById("pnpLocalListPrice").value = "";
      document.getElementById("pnpComparePrice").value = "";
      document.getElementById("pnpCashPrice").value = "";
      document.getElementById("pnpDescription").value = "";
      document.getElementById("pnpImageUrlInput").value = "";
      newImages = [];
      colorEditor.new.groups = getDefaultNewColorGroups();
      colorEditor.new.activeIdx = 0;
      renderNewImages();
      renderColorEditor("new");
      toast("✅ Producto creado y publicado en la tienda");
      await loadState();
    } else {
      toast(data.error || "Error creando producto", true);
    }
  });

  // ---------------- CÓDIGOS DE BARRAS (CODE 128) ----------------
  let barcodeProduct = null;

  function openBarcodeModal(productId) {
    const p = state.products.find((x) => x.id === productId);
    if (!p) return;
    barcodeProduct = p;
    const isMultiColor = getProductColors(p).length > 1;

    document.getElementById("barcodeProductTitle").textContent = `${p.brand} — ${p.name}`;
    const qtyWrap = document.getElementById("barcodeQtyControls");
    qtyWrap.innerHTML = (p.variants || [])
      .map(
        (v) => `<div style="display:inline-flex; align-items:center; gap:6px; padding:6px 10px; border-radius:8px; background:#fff; border:1px solid #d1d5db; font-size:12px;">
          <strong style="color:#111;">Talle ${esc(v.size)}${isMultiColor ? ` (${esc(v.color)})` : ""}</strong>
          <span style="font-family:monospace; color:#6b7280; font-size:11px;">${esc(v.sku)}</span>
          <input type="number" class="bc-qty-input" data-variant-id="${v.id}" value="${v.stock > 0 ? v.stock : 1}" min="0" max="50" oninput="window.WhipPOS.renderBarcodePreview()" style="width:52px; height:28px; padding:0 6px; border-radius:6px; border:1px solid #d1d5db; background:#f8f9fa; color:#111; font-weight:700; text-align:center;">
        </div>`
      )
      .join("");

    renderBarcodePreview();
    document.getElementById("barcodeModal").classList.add("open");
  }

  function renderBarcodePreview() {
    const area = document.getElementById("barcodePrintArea");
    if (!area || !barcodeProduct) return;

    const showList = Boolean(document.getElementById("bcShowListPrice")?.checked);
    const showLocalList = Boolean(document.getElementById("bcShowLocalListPrice")?.checked);
    const showCash = Boolean(document.getElementById("bcShowCashPrice")?.checked);
    const inputs = Array.from(document.querySelectorAll("#barcodeQtyControls .bc-qty-input"));

    area.innerHTML = "";
    let totalLabels = 0;

    for (const inp of inputs) {
      const vid = parseInt(inp.dataset.variantId, 10);
      const qty = Math.min(50, Math.max(0, parseInt(inp.value || "0", 10) || 0));
      const v = (barcodeProduct.variants || []).find((x) => x.id === vid);
      if (!v || qty <= 0) continue;

      for (let i = 0; i < qty; i++) {
        totalLabels++;
        const card = document.createElement("div");
        card.className = "barcode-label";
        const svgId = `bc-svg-${vid}-${i}`;
        const priceParts = [];
        if (showList) priceParts.push(`<span>3 s/int: ${fmt(barcodeProduct.price)}</span>`);
        if (showLocalList && barcodeProduct.local_list_price) {
          priceParts.push(`<span>Lista: ${fmt(barcodeProduct.local_list_price)}</span>`);
        }
        if (showCash) priceParts.push(`<span>Ef/Tr: ${fmt(barcodeProduct.transfer_price)}</span>`);

        card.innerHTML = `
          <div class="barcode-label-brand">WHIP STORE · ${barcodeProduct.brand}</div>
          <div class="barcode-label-name">${barcodeProduct.name}</div>
          <div class="barcode-label-meta">Talle ${v.size} · ${v.color}</div>
          <svg id="${svgId}"></svg>
          ${priceParts.length ? `<div class="barcode-label-prices">${priceParts.join("")}</div>` : ""}
        `;
        area.appendChild(card);

        if (window.JsBarcode) {
          try {
            window.JsBarcode(`#${svgId}`, v.sku, {
              format: "CODE128",
              width: 1.5,
              height: 40,
              displayValue: true,
              fontSize: 11,
              margin: 4,
              background: "#ffffff",
              lineColor: "#000000",
            });
          } catch {
            // fallback si el SKU tuviera caracteres no válidos
          }
        }
      }
    }

    if (totalLabels === 0) {
      area.innerHTML = `<div style="grid-column:1/-1; text-align:center; padding:20px; color:var(--muted); font-size:13px;">Elegí al menos 1 etiqueta para previsualizar.</div>`;
    }
  }

  function printBarcodes() {
    document.body.classList.add("printing-barcodes");
    window.print();
    setTimeout(() => document.body.classList.remove("printing-barcodes"), 400);
  }

  // ---------------- RECENT SALES & WEB ORDERS ----------------
  function renderRecentSalesTab() {
    const wrap = document.getElementById("recentSalesGrouped");
    if (!wrap) return;

    const pendingCount = state.recentSales.filter(
      (o) => o.payment_status === "PENDING" || (o.payment_status === "PAID" && o.shipping_status !== "DELIVERED" && o.shipping_status !== "SHIPPED")
    ).length;
    const badgePending = document.getElementById("posBadgePending");
    if (badgePending) badgePending.textContent = pendingCount ? `(${pendingCount})` : "";

    const filtered = state.recentSales.filter((o) => {
      const ch = o.channel || "WEB";
      if (state.salesFilter === "LOCAL") return ch !== "WEB";
      if (state.salesFilter === "WEB") return ch === "WEB";
      if (state.salesFilter === "PENDING") return o.payment_status === "PENDING";
      if (state.salesFilter === "TO_SHIP") return o.payment_status === "PAID" && o.shipping_status !== "DELIVERED" && o.shipping_status !== "SHIPPED";
      return true;
    });

    if (!filtered.length) {
      wrap.innerHTML = `<div class="card-panel" style="padding:24px; text-align:center; color:#6b7280;">No hay ventas/pedidos para este filtro.</div>`;
      return;
    }

    const MONTHS_ES = [
      "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
      "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre",
    ];
    const DAYS_ES = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];

    const pad2 = (n) => String(n).padStart(2, "0");
    const parseArDate = (dateStr) => {
      const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec((dateStr || "").trim());
      if (!m) return null;
      return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
    };
    const getWeekBounds = (d) => {
      const dow = (d.getDay() + 6) % 7; // Lunes = 0 ... Domingo = 6
      const mon = new Date(d.getFullYear(), d.getMonth(), d.getDate() - dow);
      const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);
      const key = `${mon.getFullYear()}-${pad2(mon.getMonth() + 1)}-${pad2(mon.getDate())}`;
      const label = `Semana del ${pad2(mon.getDate())}/${pad2(mon.getMonth() + 1)} al ${pad2(sun.getDate())}/${pad2(sun.getMonth() + 1)}`;
      return { key, label };
    };

    const now = new Date();
    const todayKey = `${pad2(now.getDate())}/${pad2(now.getMonth() + 1)}/${now.getFullYear()}`;
    const currentMonthKey = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
    const currentWeekKey = getWeekBounds(now).key;
    const isUrgentFilter = state.salesFilter === "PENDING" || state.salesFilter === "TO_SHIP";

    // Jerarquía: Mes -> Semana -> Día
    const monthsMap = new Map();
    let hasTodayOrders = false;

    for (const o of filtered) {
      const dateKey = (o.created_at || "Sin fecha").split(" ")[0];
      const dt = parseArDate(dateKey);
      if (dateKey === todayKey) hasTodayOrders = true;

      const monthKey = dt ? `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}` : "0000-00";
      const monthLabel = dt ? `${MONTHS_ES[dt.getMonth()]} ${dt.getFullYear()}` : "Sin fecha";
      const weekInfo = dt ? getWeekBounds(dt) : { key: "0000-00-00", label: "Sin fecha" };
      const dayLabel = dt ? `${DAYS_ES[dt.getDay()]} ${dateKey}` : dateKey;

      if (!monthsMap.has(monthKey)) {
        monthsMap.set(monthKey, { key: monthKey, label: monthLabel, orders: [], weeks: new Map() });
      }
      const mObj = monthsMap.get(monthKey);
      mObj.orders.push(o);

      if (!mObj.weeks.has(weekInfo.key)) {
        mObj.weeks.set(weekInfo.key, { key: weekInfo.key, label: weekInfo.label, orders: [], days: new Map() });
      }
      const wObj = mObj.weeks.get(weekInfo.key);
      wObj.orders.push(o);

      if (!wObj.days.has(dateKey)) {
        wObj.days.set(dateKey, { key: dateKey, label: dayLabel, orders: [] });
      }
      wObj.days.get(dateKey).orders.push(o);
    }

    const renderOrderRow = (o) => {
      const ch = o.channel || "WEB";
      const timePart = (o.created_at || "").split(" ")[1] || "";
      const itemsSummary = (o.items || []).map((i) => `${i.quantity}x ${i.product_name} (${i.variant_label})`).join(" · ");
      return `<tr>
        <td class="order-cell-clickable" title="Clic para abrir el detalle completo de la venta" onclick="window.WhipPOS.openOrderDetail(${o.id})">
          <span class="order-num-pill">#${o.order_number}</span>
        </td>
        <td class="order-cell-clickable" title="Clic para abrir el detalle completo de la venta" onclick="window.WhipPOS.openOrderDetail(${o.id})">
          <span class="ch-badge ch-${ch}">${ch}</span>
          <div style="font-size:11px; color:#6b7280; margin-top:3px;">${timePart || o.created_at}</div>
        </td>
        <td class="order-cell-clickable" title="Clic para ver todos los datos del cliente, dirección, DNI y productos" onclick="window.WhipPOS.openOrderDetail(${o.id})">
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <strong style="text-decoration:underline; text-decoration-color:#d1d5db; text-underline-offset:2px;">${esc(o.customer_name)}</strong>
            ${o.customer_dni ? `<span style="font-size:10.5px; color:#4b5563; background:#f3f4f6; padding:1px 6px; border-radius:4px; font-weight:700;">DNI ${esc(o.customer_dni)}</span>` : ""}
          </div>
          <div style="font-size:11.5px; color:#6b7280; max-width:260px;">${esc(itemsSummary)}</div>
          ${
            ch === "WEB" && (o.shipping_option || "").toUpperCase() !== "RETIRO_LOCAL" && o.shipping_address
              ? `<div style="font-size:11px; color:#4b5563; margin-top:3px; max-width:260px;">📍 ${esc(o.shipping_address)}, ${esc(o.city || "")}${o.province ? `, ${esc(o.province)}` : ""} (CP ${esc(o.postal_code || "")})</div>`
              : ""
          }
        </td>
        <td class="order-cell-clickable" title="Clic para ver desglose completo" onclick="window.WhipPOS.openOrderDetail(${o.id})">
          <strong>${fmt(o.total)}</strong>
          <div style="font-size:11px; color:#6b7280;">${esc(o.payment_method)}</div>
          ${o.notes ? `<div style="font-size:10.5px; color:#111; font-family:monospace;">${esc(o.notes)}</div>` : ""}
        </td>
        <td>
          <select onchange="window.WhipPOS.updateOrderField(${o.id}, 'payment_status', this.value)" style="height:30px; border-radius:7px; border:1px solid #d1d5db; background:#fff; color:#111; font-size:12px; padding:0 6px;">
            <option value="PENDING" ${o.payment_status === "PENDING" ? "selected" : ""}>Pendiente</option>
            <option value="PAID" ${o.payment_status === "PAID" ? "selected" : ""}>Pagado</option>
            <option value="CANCELLED" ${o.payment_status === "CANCELLED" ? "selected" : ""}>Cancelado</option>
          </select>
        </td>
        <td>
          <div style="display:flex; flex-direction:column; gap:4px;">
            <select onchange="window.WhipPOS.updateOrderField(${o.id}, 'shipping_status', this.value)" style="height:28px; border-radius:7px; border:1px solid #d1d5db; background:#fff; color:#111; font-size:11.5px; padding:0 6px;">
              <option value="UNFULFILLED" ${o.shipping_status === "UNFULFILLED" ? "selected" : ""}>Sin preparar</option>
              <option value="PREPARING" ${o.shipping_status === "PREPARING" ? "selected" : ""}>Preparando</option>
              <option value="SHIPPED" ${o.shipping_status === "SHIPPED" ? "selected" : ""}>Enviado</option>
              <option value="DELIVERED" ${o.shipping_status === "DELIVERED" ? "selected" : ""}>Entregado</option>
            </select>
            ${ch === "WEB" ? `<div style="display:flex; gap:4px;">
              <input type="text" id="trk-${o.id}" value="${esc(o.tracking_code || "")}" placeholder="Tracking 36000..." style="width:112px; height:26px; font-size:11px; padding:0 6px; border-radius:6px; border:1px solid #d1d5db; background:#fff; color:#111;">
              <button type="button" class="btn btn-outline" style="height:26px; padding:0 6px; font-size:10.5px;" onclick="window.WhipPOS.saveTracking(${o.id})">OK</button>
            </div>` : ""}
            ${
              ch === "WEB" && o.payment_status !== "CANCELLED"
                ? `<button type="button" class="btn btn-outline" style="height:26px; padding:0 8px; font-size:11px; border-color:#86efac; background:#f0fdf4; color:#065f46; font-weight:700;" title="Abrir WhatsApp del cliente con el seguimiento listo" onclick="window.WhipPOS.sendOrderTrackingWhatsApp(${o.id})">
                     💬 ${((o.shipping_option || "").toUpperCase() === "RETIRO_LOCAL") ? "Avisar retiro (Wsp)" : "Enviar Tracking (Wsp)"}
                   </button>`
                : ""
            }
            ${
              ch === "WEB" && o.payment_status !== "CANCELLED" && (o.shipping_option || "").toUpperCase() !== "RETIRO_LOCAL"
                ? o.andreani_pedido_id
                  ? `<div style="display:flex; flex-direction:column; gap:3px; margin-top:2px;">
                       <span style="font-size:10.5px; font-weight:700; color:#00a650;">✅ Andreani #${esc(o.andreani_pedido_id)}</span>
                       <div style="display:flex; gap:4px;">
                         <a href="https://pymes.andreani.com/ver-envios?tab=integraciones" target="_blank" rel="noopener" class="btn btn-outline" style="flex:1; height:24px; padding:0 7px; font-size:10.5px; display:inline-flex; align-items:center; justify-content:center; text-decoration:none; border-color:#111; color:#111;">🖨️ Pagar / Etiqueta ↗</a>
                         <button type="button" id="andreani-btn-${o.id}" title="Volver a enviar a Andreani con medidas actualizadas" class="btn btn-outline" style="height:24px; padding:0 6px; font-size:10.5px; border-color:#6b7280; color:#374151;" onclick="window.WhipPOS.createAndreaniShipment(${o.id}, true)">↻</button>
                       </div>
                     </div>`
                  : `<button type="button" id="andreani-btn-${o.id}" class="btn btn-outline" style="height:26px; padding:0 8px; font-size:11px; margin-top:2px; border-color:#e63946; color:#e63946; font-weight:700;" onclick="window.WhipPOS.createAndreaniShipment(${o.id}, false)">🚚 Enviar a Andreani</button>`
                : ""
            }
          </div>
        </td>
        <td style="text-align:right; white-space:nowrap;">
          <button type="button" class="btn btn-dark" style="height:30px; padding:0 10px; font-size:11.5px; margin-right:4px;" title="Ver toda la información de la venta" onclick="window.WhipPOS.openOrderDetail(${o.id})">👁️ Detalle</button>
          <button type="button" class="btn btn-outline" style="height:30px; padding:0 10px; font-size:11.5px;" onclick="window.WhipPOS.reprintOrder(${o.id})">🧾 Ticket</button>
          ${o.payment_status !== "CANCELLED" ? `<button type="button" class="btn btn-outline" style="height:30px; padding:0 10px; font-size:11.5px; border-color:#e63946; color:#e63946; margin-left:4px;" onclick="window.WhipPOS.cancelOrder(${o.id})">Anular</button>` : `<span style="font-size:11.5px; font-weight:700; color:#e63946; margin-left:6px;">Anulado</span>`}
          <button type="button" class="btn btn-outline" title="Eliminar venta definitivamente" style="height:30px; padding:0 9px; font-size:11.5px; border-color:#991b1b; color:#991b1b; margin-left:4px;" onclick="window.WhipPOS.deleteOrder(${o.id}, ${o.order_number})">🗑️</button>
        </td>
      </tr>`;
    };

    const htmlParts = [];

    if (!hasTodayOrders && !isUrgentFilter) {
      htmlParts.push(`
        <div class="card-panel" style="padding:12px 18px; background:#f0fdf4; border:1px solid #bbf7d0; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:0;">
          <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
            <span style="background:#00a650; color:#fff; font-size:10.5px; font-weight:800; padding:2px 8px; border-radius:999px;">HOY</span>
            <strong style="font-size:13.5px; color:#111;">${DAYS_ES[now.getDay()]} ${todayKey}</strong>
            <span style="font-size:12.5px; color:#4b5563;">Todavía no hay ventas registradas hoy.</span>
          </div>
          <span style="font-size:12px; font-weight:700; color:#00a650;">Pagado: $ 0</span>
        </div>
      `);
    }

    for (const mObj of monthsMap.values()) {
      const monthPaidTotal = mObj.orders.filter((o) => o.payment_status === "PAID").reduce((s, o) => s + (o.total || 0), 0);
      const isCurrentMonth = mObj.key === currentMonthKey;
      const monthOpenAttr = isCurrentMonth || isUrgentFilter ? "open" : "";

      const weeksHtmlParts = [];
      for (const wObj of mObj.weeks.values()) {
        const weekPaidTotal = wObj.orders.filter((o) => o.payment_status === "PAID").reduce((s, o) => s + (o.total || 0), 0);
        const isCurrentWeek = wObj.key === currentWeekKey;
        const weekOpenAttr = isCurrentWeek || isUrgentFilter ? "open" : "";

        const daysHtmlParts = [];
        for (const dObj of wObj.days.values()) {
          const dayPaidTotal = dObj.orders.filter((o) => o.payment_status === "PAID").reduce((s, o) => s + (o.total || 0), 0);
          const isToday = dObj.key === todayKey;
          const dayOpenAttr = isToday || isUrgentFilter ? "open" : "";
          const rowsHtml = dObj.orders.map(renderOrderRow).join("");

          daysHtmlParts.push(`
            <details style="border:1px solid ${isToday ? "#86efac" : "#e5e7eb"}; border-radius:9px; background:#fff; overflow:hidden;" ${dayOpenAttr}>
              <summary style="padding:10px 14px; background:${isToday ? "#f0fdf4" : "#ffffff"}; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; cursor:pointer; list-style:none;">
                <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                  ${isToday ? `<span style="background:#00a650; color:#fff; font-size:10px; font-weight:800; padding:2px 7px; border-radius:999px;">HOY</span>` : ""}
                  <strong style="font-size:13px; color:#111;">${isToday ? "📌" : "📅"} ${esc(dObj.label)}</strong>
                  <span style="font-size:11.5px; font-weight:700; color:#6b7280;">${dObj.orders.length} pedido(s)</span>
                  <span style="font-size:12px; font-weight:800; color:#00a650;">Pagado: ${fmt(dayPaidTotal)}</span>
                </div>
                <span style="font-size:11.5px; color:#4b5563; font-weight:700;">Ver día ▾</span>
              </summary>
              <div style="overflow-x:auto; border-top:1px solid #e5e7eb;">
                <table class="data-table">
                  <thead><tr><th>Pedido</th><th>Canal / Hora</th><th>Cliente y Productos</th><th>Total / Pago</th><th>Estado Pago</th><th>Envío / Tracking</th><th style="text-align:right;">Acciones</th></tr></thead>
                  <tbody>${rowsHtml}</tbody>
                </table>
              </div>
            </details>
          `);
        }

        weeksHtmlParts.push(`
          <details style="border:1px solid #e5e7eb; border-radius:10px; background:#f8f9fa; overflow:hidden;" ${weekOpenAttr}>
            <summary style="padding:10px 14px; background:#f8f9fa; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; cursor:pointer; list-style:none;">
              <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                <strong style="font-size:13px; color:#111;">📆 ${esc(wObj.label)}</strong>
                ${isCurrentWeek ? `<span style="background:#111; color:#fff; font-size:10px; font-weight:700; padding:2px 7px; border-radius:999px;">Semana actual</span>` : ""}
                <span style="font-size:12px; font-weight:700; color:#6b7280;">${wObj.orders.length} pedido(s) · ${wObj.days.size} día(s)</span>
                <span style="font-size:12px; font-weight:800; color:#00a650;">Pagado: ${fmt(weekPaidTotal)}</span>
              </div>
              <span style="font-size:11.5px; color:#4b5563; font-weight:700;">Desplegar ▾</span>
            </summary>
            <div style="padding:10px 12px; display:flex; flex-direction:column; gap:8px; border-top:1px solid #e5e7eb; background:#fff;">
              ${daysHtmlParts.join("")}
            </div>
          </details>
        `);
      }

      htmlParts.push(`
        <details class="card-panel" style="padding:0; overflow:hidden; margin-bottom:0;" ${monthOpenAttr}>
          <summary style="padding:13px 18px; background:#f3f4f6; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; cursor:pointer; list-style:none;">
            <div style="display:flex; align-items:center; gap:12px; flex-wrap:wrap;">
              <strong style="font-size:14.5px; color:#111;">🗓️ ${esc(mObj.label)}</strong>
              ${isCurrentMonth ? `<span style="background:#111; color:#fff; font-size:10.5px; font-weight:700; padding:2px 8px; border-radius:999px;">Mes actual</span>` : ""}
              <span style="font-size:12px; font-weight:700; color:#6b7280;">${mObj.orders.length} pedido(s) · ${mObj.weeks.size} semana(s)</span>
              <span style="font-size:13px; font-weight:800; color:#00a650;">Pagado: ${fmt(monthPaidTotal)}</span>
            </div>
            <span style="font-size:12px; color:#4b5563; font-weight:700;">Desplegar ▾</span>
          </summary>
          <div style="padding:12px 14px; display:flex; flex-direction:column; gap:10px; border-top:1px solid #e5e7eb; background:#fff;">
            ${weeksHtmlParts.join("")}
          </div>
        </details>
      `);
    }
    wrap.innerHTML = htmlParts.join("");
  }

  async function updateOrderField(orderId, field, value) {
    const res = await fetch(`/api/admin/order/${orderId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [field]: value }),
    });
    const data = await res.json();
    if (data.ok) {
      toast("Pedido actualizado");
      await loadState();
    }
  }

  async function saveTracking(orderId) {
    const val = document.getElementById(`trk-${orderId}`)?.value.trim() || "";
    await updateOrderField(orderId, "tracking_code", val);
  }

  function renderAndreaniOriginSummary() {
    const lbl = document.getElementById("andreaniOriginSummaryLbl");
    if (!lbl) return;
    const orig = state.andreaniOrigin || {};
    if (orig.code) {
      lbl.textContent = orig.name ? orig.name : `Código ${orig.code}`;
    } else {
      lbl.textContent = "Automático (Sucursal central)";
    }
  }

  async function toggleAndreaniOriginPanel() {
    const panel = document.getElementById("andreaniOriginPanel");
    const sel = document.getElementById("andreaniOriginSelect");
    if (!panel || !sel) return;
    const isOpening = panel.style.display === "none";
    panel.style.display = isOpening ? "block" : "none";
    if (!isOpening) return;

    sel.innerHTML = `<option value="">Consultando puntos Andreani / Pickit en CP 6300...</option>`;
    try {
      const res = await fetch("/api/admin/andreani/origin-branches");
      const data = await res.json();
      if (!data.ok) {
        sel.innerHTML = `<option value="">${esc(data.error || "No se pudieron cargar los puntos")}</option>`;
        return;
      }
      state.andreaniOriginBranches = data.branches || [];
      const currCode = data.current_code || "";
      const opts = [
        `<option value="" ${!currCode ? "selected" : ""}>🏢 Automático — Sucursal central asignada por Andreani</option>`,
      ];
      for (const b of state.andreaniOriginBranches) {
        const typeTag = b.type ? `[${b.type}] ` : "";
        const addrTag = b.address ? ` — ${b.address}` : "";
        const hrsTag = b.hours ? ` (${b.hours})` : "";
        opts.push(
          `<option value="${esc(b.code)}" data-name="${esc(b.name)}" data-address="${esc(b.address)}" ${b.code === currCode ? "selected" : ""}>${esc(typeTag + b.name + addrTag + hrsTag)}</option>`
        );
      }
      sel.innerHTML = opts.join("");
    } catch {
      sel.innerHTML = `<option value="">Error de conexión consultando puntos de origen</option>`;
    }
  }

  async function saveAndreaniOriginBranch() {
    const sel = document.getElementById("andreaniOriginSelect");
    const btn = document.getElementById("andreaniOriginSaveBtn");
    if (!sel) return;
    const opt = sel.options[sel.selectedIndex];
    const code = sel.value || "";
    const name = opt?.dataset?.name || "";
    const address = opt?.dataset?.address || "";

    if (btn) {
      btn.disabled = true;
      btn.textContent = "Guardando...";
    }
    try {
      const res = await fetch("/api/admin/andreani/origin-branch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, name, address }),
      });
      const data = await res.json();
      if (data.ok) {
        state.andreaniOrigin = data.andreani_origin || { code, name, address };
        renderAndreaniOriginSummary();
        document.getElementById("andreaniOriginPanel").style.display = "none";
        toast(code ? `📍 Punto de origen fijado: ${name || code}` : "📍 Origen restablecido a Sucursal automática");
      } else {
        toast(data.error || "Error al guardar punto de origen", true);
      }
    } catch {
      toast("Error de conexión al guardar punto de origen", true);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Guardar por defecto";
      }
    }
  }

  let currentDetailOrderId = null;

  function findVariantInfo(variantId) {
    if (!variantId) return null;
    for (const p of state.products || []) {
      const v = (p.variants || []).find((x) => x.id === variantId);
      if (v) {
        const colorImg = p.color_images && v.color && p.color_images[v.color] ? p.color_images[v.color] : "";
        const img = colorImg || (p.images && p.images[0]) || "";
        return { sku: v.sku || "", image: img, brand: p.brand || "", slug: p.slug || "" };
      }
    }
    return null;
  }

  function closeOrderDetail() {
    currentDetailOrderId = null;
    document.getElementById("orderDetailModal")?.classList.remove("open");
  }

  async function saveDetailTracking(orderId) {
    const val = document.getElementById(`detail-trk-${orderId}`)?.value.trim() || "";
    const rowInp = document.getElementById(`trk-${orderId}`);
    if (rowInp) rowInp.value = val;
    await updateOrderField(orderId, "tracking_code", val);
  }

  async function copyOrderShippingInfo(orderId) {
    const o = state.recentSales.find((x) => x.id === orderId);
    if (!o) return;
    const shipOptMap = {
      ANDREANI_DOMICILIO: "Envío a Domicilio (Andreani)",
      ANDREANI_SUCURSAL: "Retiro en Sucursal Andreani",
      RETIRO_LOCAL: "Retiro por el local (Santa Rosa)",
    };
    const modeLabel = shipOptMap[(o.shipping_option || "").toUpperCase()] || (o.channel === "WEB" ? (o.shipping_option || "Envío") : "Mostrador / Local");
    const lines = [
      `Pedido #${o.order_number} (${o.channel || "WEB"}) — ${o.created_at || ""}`,
      `Cliente: ${o.customer_name || "—"}`,
      o.customer_dni ? `DNI: ${o.customer_dni}` : null,
      o.customer_phone && o.customer_phone !== "-" ? `Teléfono: ${o.customer_phone}` : null,
      o.customer_email && !o.customer_email.startsWith("mostrador@") ? `Email: ${o.customer_email}` : null,
      `Entrega: ${modeLabel}`,
      o.shipping_address ? `Dirección: ${o.shipping_address}` : null,
      o.city || o.province || o.postal_code
        ? `Localidad: ${[o.city, o.province].filter(Boolean).join(", ")}${o.postal_code ? ` (CP ${o.postal_code})` : ""}`
        : null,
      o.tracking_code ? `Seguimiento Andreani: ${o.tracking_code}` : null,
    ].filter(Boolean);
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      toast("📋 Datos de la venta copiados al portapapeles");
    } catch {
      toast("No se pudo copiar automáticamente", true);
    }
  }

  function openOrderDetail(orderId) {
    const o = state.recentSales.find((x) => x.id === orderId);
    if (!o) return;
    currentDetailOrderId = orderId;

    const modal = document.getElementById("orderDetailModal");
    const headEl = document.getElementById("orderDetailHeaderTitle");
    const bodyEl = document.getElementById("orderDetailBody");
    if (!modal || !headEl || !bodyEl) return;

    const ch = o.channel || "WEB";
    const payStatusMap = {
      PAID: { label: "Pagado", bg: "#dcfce7", color: "#166534", border: "#86efac" },
      PENDING: { label: "Pendiente de pago", bg: "#fef3c7", color: "#92400e", border: "#fde68a" },
      CANCELLED: { label: "Cancelado / Anulado", bg: "#fee2e2", color: "#991b1b", border: "#fecaca" },
    };
    const shipStatusMap = {
      UNFULFILLED: { label: "Sin preparar", bg: "#f3f4f6", color: "#374151" },
      PREPARING: { label: "Preparando", bg: "#dbeafe", color: "#1e40af" },
      SHIPPED: { label: "Enviado", bg: "#ede9fe", color: "#5b21b6" },
      DELIVERED: { label: "Entregado", bg: "#dcfce7", color: "#166534" },
    };
    const shipOptMap = {
      ANDREANI_DOMICILIO: "🚚 Envío a Domicilio (Andreani)",
      ANDREANI_SUCURSAL: "🏢 Retiro en Sucursal Andreani",
      RETIRO_LOCAL: "📍 Retiro en local (Santa Rosa)",
    };

    const ps = payStatusMap[o.payment_status] || { label: o.payment_status, bg: "#f3f4f6", color: "#111", border: "#d1d5db" };
    const ss = shipStatusMap[o.shipping_status] || { label: o.shipping_status, bg: "#f3f4f6", color: "#111" };
    const optUpper = (o.shipping_option || "").toUpperCase();
    const isPickup = optUpper === "RETIRO_LOCAL";
    const deliveryLabel = shipOptMap[optUpper] || (ch === "WEB" ? (o.shipping_option || "🚚 Envío / A coordinar") : "🏪 Venta presencial / directa");

    headEl.innerHTML = `
      <h2 style="margin:0; font-size:16.5px; font-weight:800;">Pedido #${esc(o.order_number)}</h2>
      <span class="ch-badge ch-${esc(ch)}">${esc(ch)}</span>
      <span style="font-size:11.5px; font-weight:800; padding:3px 9px; border-radius:999px; background:${ps.bg}; color:${ps.color}; border:1px solid ${ps.border};">${ps.label}</span>
      <span style="font-size:11.5px; font-weight:700; padding:3px 9px; border-radius:999px; background:${ss.bg}; color:${ss.color};">${ss.label}</span>
      <span style="font-size:12px; color:#6b7280; font-weight:600;">🕒 ${esc(o.created_at || "")}</span>
    `;

    const hasRealPhone = Boolean(o.customer_phone && o.customer_phone !== "-" && o.customer_phone.replace(/\D/g, "").length >= 6);
    const waPhone = hasRealPhone ? formatArWhatsAppPhone(o.customer_phone) : "";
    const directWaHref = waPhone
      ? `https://wa.me/${waPhone}?text=${encodeURIComponent(`¡Hola ${(o.customer_name || "").split(" ")[0] || ""}! Te escribimos de Whip Store por tu pedido #${o.order_number}.`)}`
      : "";
    const hasRealEmail = Boolean(o.customer_email && o.customer_email !== "-" && !o.customer_email.startsWith("mostrador@"));

    const cleanTrk = String(o.tracking_code || "").trim().replace(/\s+/g, "");
    const andreaniTrackHref = cleanTrk ? `https://www.andreani.com/#!/informacionEnvio/${encodeURIComponent(cleanTrk)}` : "";

    const itemsCount = (o.items || []).reduce((acc, it) => acc + (Number(it.quantity) || 0), 0);
    const itemsHtml = (o.items || [])
      .map((it) => {
        const vInfo = findVariantInfo(it.variant_id);
        const rawImg = it.image_url || (vInfo && vInfo.image) || "";
        const thumb = rawImg ? cldUrl(rawImg, 480) : "";
        const sku = vInfo && vInfo.sku ? vInfo.sku : "";
        const lineTotal = (Number(it.unit_price) || 0) * (Number(it.quantity) || 0);
        return `
          <div class="order-detail-item">
            ${
              thumb
                ? `<img src="${esc(thumb)}" alt="" loading="lazy" decoding="async" style="width:46px; height:46px; border-radius:8px; object-fit:contain; background:#f8f9fa; border:1px solid #e5e7eb; padding:2px; flex-shrink:0;">`
                : `<div style="width:46px; height:46px; border-radius:8px; background:#f3f4f6; border:1px solid #e5e7eb; display:flex; align-items:center; justify-content:center; font-size:18px; flex-shrink:0;">📦</div>`
            }
            <div style="flex:1; min-width:0;">
              <div style="font-size:13px; font-weight:800; color:#111;">${esc(it.product_name)}</div>
              <div style="font-size:11.5px; color:#4b5563; display:flex; gap:8px; flex-wrap:wrap; margin-top:2px;">
                <span>${esc(it.variant_label || "Único")}</span>
                ${sku ? `<span style="font-family:monospace; color:#6b7280; background:#f3f4f6; padding:0 5px; border-radius:4px;">SKU: ${esc(sku)}</span>` : ""}
              </div>
            </div>
            <div style="text-align:right; flex-shrink:0;">
              <div style="font-size:13.5px; font-weight:800; color:#111;">${fmt(lineTotal)}</div>
              <div style="font-size:11px; color:#6b7280;">${it.quantity} × ${fmt(it.unit_price)}</div>
            </div>
          </div>
        `;
      })
      .join("");

    const stockNote = o.stock_restored
      ? `<span style="color:#b91c1c;">↩ Stock reintegrado (venta anulada)</span>`
      : o.stock_deducted
      ? `<span style="color:#166534;">✓ Descontado del inventario</span>`
      : `<span style="color:#92400e;">⏳ Pendiente de descuento (hasta acreditar pago)</span>`;

    bodyEl.innerHTML = `
      <div class="order-detail-grid">
        <!-- CLIENTE -->
        <div class="order-detail-card">
          <div class="order-detail-card-title">
            <span>👤 Datos del Cliente</span>
            <button type="button" class="btn btn-outline" style="height:24px; padding:0 8px; font-size:11px; background:#fff;" onclick="window.WhipPOS.copyOrderShippingInfo(${o.id})">📋 Copiar todo</button>
          </div>
          <dl class="order-detail-kv">
            <dt>Nombre</dt>
            <dd>${esc(o.customer_name || "Consumidor Final")}</dd>
            <dt>DNI</dt>
            <dd>${o.customer_dni ? `<span style="font-family:monospace; font-size:13px;">${esc(o.customer_dni)}</span>` : `<span style="color:#9ca3af; font-weight:500;">No informado</span>`}</dd>
            <dt>Teléfono / Wsp</dt>
            <dd>
              ${
                hasRealPhone
                  ? `<div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                       <span>${esc(o.customer_phone)}</span>
                       ${directWaHref ? `<a href="${directWaHref}" target="_blank" rel="noopener" style="font-size:11px; font-weight:800; color:#065f46; background:#dcfce7; border:1px solid #86efac; padding:1px 7px; border-radius:999px; text-decoration:none;">💬 Abrir Wsp ↗</a>` : ""}
                     </div>`
                  : `<span style="color:#9ca3af; font-weight:500;">No informado</span>`
              }
            </dd>
            <dt>Email</dt>
            <dd>${hasRealEmail ? `<a href="mailto:${esc(o.customer_email)}" style="color:#111; text-decoration:underline;">${esc(o.customer_email)}</a>` : `<span style="color:#9ca3af; font-weight:500;">No informado</span>`}</dd>
          </dl>
        </div>

        <!-- PAGO -->
        <div class="order-detail-card">
          <div class="order-detail-card-title">
            <span>💳 Pago y Estado</span>
          </div>
          <dl class="order-detail-kv">
            <dt>Medio de pago</dt>
            <dd>${esc(o.payment_method || "—")}</dd>
            <dt>Estado pago</dt>
            <dd>
              <select onchange="window.WhipPOS.updateOrderField(${o.id}, 'payment_status', this.value)" style="height:28px; border-radius:7px; border:1px solid #d1d5db; background:#fff; color:#111; font-size:12px; font-weight:700; padding:0 8px;">
                <option value="PENDING" ${o.payment_status === "PENDING" ? "selected" : ""}>Pendiente</option>
                <option value="PAID" ${o.payment_status === "PAID" ? "selected" : ""}>Pagado</option>
                <option value="CANCELLED" ${o.payment_status === "CANCELLED" ? "selected" : ""}>Cancelado</option>
              </select>
            </dd>
            ${
              o.mp_payment_id
                ? `<dt>ID Mercado Pago</dt><dd><code style="background:#fff; border:1px solid #e5e7eb; padding:1px 6px; border-radius:5px; font-size:12px;">#${esc(o.mp_payment_id)}</code></dd>`
                : ""
            }
            ${
              o.notes
                ? `<dt>Notas / Comp.</dt><dd><span style="font-family:monospace; background:#fff; border:1px solid #e5e7eb; padding:1px 6px; border-radius:5px; font-size:12px;">${esc(o.notes)}</span></dd>`
                : ""
            }
            <dt>Inventario</dt>
            <dd style="font-size:11.5px;">${stockNote}</dd>
          </dl>
        </div>
      </div>

      <!-- ENTREGA Y ENVÍO -->
      <div class="order-detail-card">
        <div class="order-detail-card-title">
          <span>🚚 Datos de Entrega / Envío</span>
          <select onchange="window.WhipPOS.updateOrderField(${o.id}, 'shipping_status', this.value)" style="height:27px; border-radius:7px; border:1px solid #d1d5db; background:#fff; color:#111; font-size:11.5px; font-weight:700; padding:0 8px; text-transform:none; letter-spacing:normal;">
            <option value="UNFULFILLED" ${o.shipping_status === "UNFULFILLED" ? "selected" : ""}>Estado: Sin preparar</option>
            <option value="PREPARING" ${o.shipping_status === "PREPARING" ? "selected" : ""}>Estado: Preparando</option>
            <option value="SHIPPED" ${o.shipping_status === "SHIPPED" ? "selected" : ""}>Estado: Enviado</option>
            <option value="DELIVERED" ${o.shipping_status === "DELIVERED" ? "selected" : ""}>Estado: Entregado</option>
          </select>
        </div>
        <dl class="order-detail-kv">
          <dt>Modalidad</dt>
          <dd>${esc(deliveryLabel)}</dd>
          <dt>Dirección</dt>
          <dd>${esc(o.shipping_address || "—")}</dd>
          <dt>Ciudad / Prov.</dt>
          <dd>${esc([o.city, o.province].filter(Boolean).join(", ") || "—")}</dd>
          <dt>Código Postal</dt>
          <dd>${o.postal_code ? `<span style="font-family:monospace; font-size:13px;">${esc(o.postal_code)}</span>` : "—"}</dd>
          ${
            o.andreani_pedido_id
              ? `<dt>Pre-envío Andreani</dt>
                 <dd style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                   <span style="color:#00a650; font-family:monospace;">#${esc(o.andreani_pedido_id)}</span>
                   <a href="https://pymes.andreani.com/ver-envios?tab=integraciones" target="_blank" rel="noopener" style="font-size:11px; font-weight:800; color:#111; background:#fff; border:1px solid #111; padding:1px 8px; border-radius:6px; text-decoration:none;">🖨️ Pagar / Etiqueta ↗</a>
                 </dd>`
              : ""
          }
        </dl>

        ${
          ch === "WEB"
            ? `<div style="margin-top:4px; padding-top:10px; border-top:1px dashed #d1d5db; display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                 ${
                   !isPickup
                     ? `<div style="display:flex; gap:6px; align-items:center; flex:1; min-width:220px;">
                          <input type="text" id="detail-trk-${o.id}" value="${esc(o.tracking_code || "")}" placeholder="Tracking Andreani (ej: 36000...)" style="flex:1; height:32px; font-size:12px; padding:0 10px; border-radius:7px; border:1px solid #d1d5db; background:#fff; color:#111;">
                          <button type="button" class="btn btn-outline" style="height:32px; padding:0 10px; font-size:11.5px; background:#fff;" onclick="window.WhipPOS.saveDetailTracking(${o.id})">Guardar</button>
                          ${andreaniTrackHref ? `<a href="${andreaniTrackHref}" target="_blank" rel="noopener" class="btn btn-outline" style="height:32px; padding:0 9px; font-size:11.5px; background:#fff;" title="Abrir seguimiento en Andreani">🔎 Ver ↗</a>` : ""}
                        </div>`
                     : ""
                 }
                 ${
                   o.payment_status !== "CANCELLED"
                     ? `<button type="button" class="btn btn-outline" style="height:32px; padding:0 11px; font-size:11.5px; border-color:#86efac; background:#f0fdf4; color:#065f46; font-weight:800;" onclick="window.WhipPOS.sendOrderTrackingWhatsApp(${o.id})">
                          💬 ${isPickup ? "Avisar retiro (Wsp)" : "Enviar Tracking (Wsp)"}
                        </button>`
                     : ""
                 }
                 ${
                   o.payment_status !== "CANCELLED" && !isPickup && !o.andreani_pedido_id
                     ? `<button type="button" class="btn btn-outline" style="height:32px; padding:0 11px; font-size:11.5px; border-color:#e63946; color:#e63946; background:#fff; font-weight:800;" onclick="window.WhipPOS.createAndreaniShipment(${o.id}, false)">🚚 Enviar a Andreani</button>`
                     : ""
                 }
               </div>`
            : ""
        }
      </div>

      <!-- PRODUCTOS Y DESGLOSE -->
      <div class="order-detail-card" style="background:#fff;">
        <div class="order-detail-card-title">
          <span>🛍️ Productos comprados (${itemsCount} u.)</span>
        </div>
        <div style="display:flex; flex-direction:column; gap:7px;">
          ${itemsHtml || `<div style="font-size:12.5px; color:#6b7280;">Sin detalle de productos.</div>`}
        </div>
        <div style="margin-top:6px; padding-top:10px; border-top:1px solid #e5e7eb; display:flex; flex-direction:column; gap:5px; font-size:13px;">
          <div style="display:flex; justify-content:space-between; color:#4b5563;">
            <span>Subtotal productos</span>
            <strong>${fmt(o.subtotal)}</strong>
          </div>
          ${
            (o.discount_amount || 0) > 0
              ? `<div style="display:flex; justify-content:space-between; color:#00a650;">
                   <span>Descuento aplicado</span>
                   <strong>- ${fmt(o.discount_amount)}</strong>
                 </div>`
              : ""
          }
          ${
            ch === "WEB" || (o.shipping_cost || 0) > 0
              ? `<div style="display:flex; justify-content:space-between; color:#4b5563;">
                   <span>Costo de envío</span>
                   <strong>${(o.shipping_cost || 0) > 0 ? fmt(o.shipping_cost) : "Sin cargo"}</strong>
                 </div>`
              : ""
          }
          <div style="display:flex; justify-content:space-between; font-size:16.5px; font-weight:800; color:#111; padding-top:6px; border-top:1px dashed #d1d5db; margin-top:2px;">
            <span>TOTAL</span>
            <span>${fmt(o.total)}</span>
          </div>
        </div>
      </div>

      <!-- ACCIONES INFERIORES -->
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; padding-top:2px;">
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button type="button" class="btn btn-dark" style="height:34px; padding:0 14px; font-size:12px;" onclick="window.WhipPOS.reprintOrder(${o.id})">🧾 Ver / Imprimir Ticket</button>
          ${
            o.payment_status !== "CANCELLED"
              ? `<button type="button" class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px; border-color:#e63946; color:#e63946;" onclick="window.WhipPOS.cancelOrder(${o.id})">Anular venta</button>`
              : ""
          }
          <button type="button" class="btn btn-outline" style="height:34px; padding:0 12px; font-size:12px; border-color:#991b1b; color:#991b1b;" onclick="window.WhipPOS.deleteOrder(${o.id}, ${o.order_number})">🗑️ Eliminar</button>
        </div>
        <button type="button" class="btn btn-outline" style="height:34px; padding:0 16px; font-size:12px;" onclick="window.WhipPOS.closeOrderDetail()">Cerrar</button>
      </div>
    `;

    modal.classList.add("open");
  }

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const receiptModal = document.getElementById("receiptModal");
    if (receiptModal?.classList.contains("open")) {
      receiptModal.classList.remove("open");
      return;
    }
    const detailModal = document.getElementById("orderDetailModal");
    if (detailModal?.classList.contains("open")) {
      closeOrderDetail();
    }
  });

  function sendOrderTrackingWhatsApp(orderId) {
    const o = state.recentSales.find((x) => x.id === orderId);
    if (!o) return;

    const firstName = String(o.customer_name || "Cliente").trim().split(/\s+/)[0] || "Cliente";
    const itemsLines = (o.items || [])
      .map((i) => `• ${i.quantity}x ${i.product_name}${i.variant_label ? ` (${i.variant_label})` : ""}`)
      .join("\n");
    const isPickup = (o.shipping_option || "").toUpperCase() === "RETIRO_LOCAL";

    let msg = "";
    if (isPickup) {
      msg =
        `¡Hola *${firstName}*! 👋 Te escribimos de *Whip Store*.\n\n` +
        `¡Tu pedido *#${o.order_number}* ya está preparado y listo para retirar por nuestro local en Santa Rosa! 📍🏍️\n` +
        (itemsLines ? `${itemsLines}\n\n` : "\n") +
        `¡Te esperamos! Cualquier consulta escribinos por acá. 🙌`;
    } else {
      const detailInp = document.getElementById(`detail-trk-${orderId}`);
      const inp = document.getElementById(`trk-${orderId}`);
      let trk = ((detailInp && detailInp.value.trim()) || (inp && inp.value.trim()) || o.tracking_code || "").trim();
      const isOnlyInternalPedidoId =
        Boolean(o.andreani_pedido_id) && trk === o.andreani_pedido_id && !/^36\d{10,}$/.test(trk);

      if (!trk || isOnlyInternalPedidoId) {
        const entered = window.prompt(
          "Pegá el código de seguimiento de Andreani de la etiqueta (15 dígitos, ej: 36000...):",
          isOnlyInternalPedidoId ? "" : trk
        );
        if (entered === null) return;
        trk = entered.trim();
        if (!trk) {
          toast("Ingresá el número de seguimiento para enviarlo por WhatsApp.", true);
          return;
        }
        if (inp) inp.value = trk;
      }

      if (trk !== (o.tracking_code || "").trim()) {
        updateOrderField(orderId, "tracking_code", trk);
      }

      const cleanTrk = trk.replace(/\s+/g, "");
      const trackingUrl = `https://www.andreani.com/#!/informacionEnvio/${encodeURIComponent(cleanTrk)}`;
      const isSucursal = (o.shipping_option || "").toUpperCase() === "ANDREANI_SUCURSAL";
      const destLine = isSucursal
        ? `Modalidad: *Retiro en Sucursal Andreani* (${o.city || "tu localidad"})`
        : o.shipping_address
        ? `Destino: *${o.shipping_address}, ${o.city || ""}*`
        : "";

      msg =
        `¡Hola *${firstName}*! 👋 Te escribimos de *Whip Store*.\n\n` +
        `¡Tu pedido *#${o.order_number}* ya fue despachado por *Andreani*! 🚚📦\n` +
        (itemsLines ? `${itemsLines}\n` : "") +
        (destLine ? `${destLine}\n` : "") +
        `\n🔎 *Código de seguimiento:* ${cleanTrk}\n` +
        `👉 *Seguí tu envío en vivo acá:*\n${trackingUrl}\n\n` +
        `Cualquier consulta estamos a disposición. ¡Muchas gracias por tu compra! 🏍️🔥`;
    }

    const waPhone = formatArWhatsAppPhone(o.customer_phone);
    const waUrl = waPhone
      ? `https://wa.me/${waPhone}?text=${encodeURIComponent(msg)}`
      : `https://wa.me/?text=${encodeURIComponent(msg)}`;
    window.open(waUrl, "_blank", "noopener");
  }

  async function createAndreaniShipment(orderId, isResend = false) {
    const o = state.recentSales.find((x) => x.id === orderId);
    if (isResend) {
      if (!confirm("¿Generar un nuevo pre-envío en Andreani PyMEs para este pedido?\n\nRecordá descartar/no pagar el borrador anterior en el panel de Andreani.")) {
        return;
      }
    }
    let dni = (o && o.customer_dni ? String(o.customer_dni) : "").replace(/\D/g, "");
    if (!dni) {
      const entered = window.prompt("Ingresá el DNI del destinatario (requerido por Andreani PyMEs):", "");
      if (entered === null) return;
      dni = entered.replace(/\D/g, "");
      if (dni.length < 7) {
        toast("Ingresá un DNI válido (7 u 8 dígitos).", true);
        return;
      }
    }

    const btn = document.getElementById(`andreani-btn-${orderId}`);
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Cargando...";
    }

    try {
      const res = await fetch(`/api/admin/order/${orderId}/andreani-create`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dni }),
      });
      const data = await res.json();
      if (data.ok) {
        toast(`✅ Envío #${data.pedido_id} cargado en Andreani PyMEs`);
        await loadState();
      } else {
        toast(data.error || "Error al crear envío en Andreani", true);
        if (btn) {
          btn.disabled = false;
          btn.textContent = "🚚 Enviar a Andreani";
        }
      }
    } catch {
      toast("Error de conexión con Andreani", true);
      if (btn) {
        btn.disabled = false;
        btn.textContent = "🚚 Enviar a Andreani";
      }
    }
  }

  async function cancelOrder(orderId) {
    if (!confirm("¿Anular esta venta y devolver las unidades al stock?")) return;
    const res = await fetch(`/api/admin/order/${orderId}/restore-stock`, { method: "POST" });
    const data = await res.json();
    if (data.ok) {
      toast("Venta anulada y stock reintegrado");
      await loadState();
    } else {
      toast(data.error || "Error al anular", true);
    }
  }

  async function deleteOrder(orderId, orderNumber) {
    const o = state.recentSales.find((x) => x.id === orderId);
    const note = o && o.payment_status !== "CANCELLED"
      ? "\n\nSi la venta no estaba anulada, se devolverá el stock automáticamente."
      : "";
    if (!confirm(`¿Eliminar definitivamente el pedido #${orderNumber || orderId}? Esta acción no se puede deshacer.${note}`)) return;
    const res = await fetch(`/api/admin/order/${orderId}`, { method: "DELETE" });
    const data = await res.json();
    if (data.ok) {
      toast(`🗑️ Pedido #${data.order_number || orderId} eliminado`);
      await loadState();
    } else {
      toast(data.error || "Error al eliminar la venta", true);
    }
  }

  // ---------------- PUBLIC API ----------------
  window.WhipPOS = {
    switchTab(name) {
      document.querySelectorAll(".pos-tab-panel").forEach((el) => (el.style.display = "none"));
      document.querySelectorAll(".admin-tab").forEach((el) => el.classList.toggle("active", el.dataset.tab === name));
      const target = document.getElementById("pos-tab-" + name);
      if (target) target.style.display = "block";
      if (name === "mostrador") {
        renderCatalog();
        setTimeout(() => document.getElementById("posScannerInput")?.focus(), 50);
      }
    },
    setPosCategory(cat, btn) {
      state.selectedCategory = cat;
      state.selectedSubcat = "";
      state.selectedBrand = "TODAS";
      state.posCatalogLimit = 24;
      document.querySelectorAll("#posCategoryCards .pos-cat-card").forEach((b) => b.classList.remove("active"));
      if (btn) btn.classList.add("active");
      document.querySelectorAll("#posSubcatPills .pill-btn").forEach((b) => b.classList.toggle("active", b.dataset.sub === ""));
      renderBrands();
      renderCatalog();
    },
    setPosSubcat(sub, btn) {
      state.selectedSubcat = sub;
      state.selectedBrand = "TODAS";
      state.posCatalogLimit = 24;
      document.querySelectorAll("#posSubcatPills .pill-btn").forEach((b) => b.classList.remove("active"));
      if (btn) btn.classList.add("active");
      renderBrands();
      renderCatalog();
    },
    setBrand(b) {
      state.selectedBrand = b;
      state.posCatalogLimit = 24;
      renderBrands();
      renderCatalog();
    },
    clickProductCard,
    selectProductColor,
    loadMorePosCatalog,
    setChannel(ch, btn) {
      state.channel = ch;
      document.querySelectorAll("#posChannelGroup .pos-choice-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
    },
    setPriceMode(mode, btn) {
      state.priceMode = mode;
      document.querySelectorAll("#posPriceModeGroup .pos-choice-btn").forEach((b) => {
        b.classList.toggle("active", btn ? b === btn : b.dataset.val === mode);
      });
      renderCart();
    },
    setPayment(pm, btn) {
      state.paymentMethod = pm;
      document.querySelectorAll("#posPaymentGroup .pos-choice-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const autoMode =
        pm === "EFECTIVO" || pm === "TRANSFERENCIA"
          ? "CASH"
          : pm === "DEBITO"
          ? "LIST_LOCAL"
          : "INSTALLMENTS_3";
      state.priceMode = autoMode;
      document.querySelectorAll("#posPriceModeGroup .pos-choice-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.val === autoMode);
      });

      const refWrap = document.getElementById("posPaymentRefWrap");
      const refLabel = document.getElementById("posPaymentRefLabel");
      const refInput = document.getElementById("posPaymentRef");
      if (refWrap) {
        if (pm === "EFECTIVO") {
          refWrap.style.display = "none";
          if (refInput) refInput.value = "";
        } else {
          refWrap.style.display = "block";
          if (pm === "TRANSFERENCIA") {
            if (refLabel) refLabel.textContent = "Nro. de transferencia";
            if (refInput) refInput.placeholder = "Ej: Nro. de operación / transferencia";
          } else if (pm === "MERCADOPAGO") {
            if (refLabel) refLabel.textContent = "Nro. de operación Mercado Pago";
            if (refInput) refInput.placeholder = "Ej: 1234567890";
          } else {
            if (refLabel) refLabel.textContent = "Nro. de ticket / cupón tarjeta";
            if (refInput) refInput.placeholder = "Ej: Cupón / lote posnet";
          }
        }
      }
      renderCart();
    },
    addVariant,
    scanLookup,
    changeQty,
    clearCart() {
      state.cart = [];
      renderCart();
    },
    renderCart,
    submitSale,
    openCloseCashModal,
    updateCloseDiff,
    reprintOrder(orderId) {
      const o = state.recentSales.find((x) => x.id === orderId);
      if (o) openReceiptModal(o);
    },
    shareReceiptImage,
    renderStockTab,
    setStockCategory(cat, btn) {
      state.stockCategory = cat;
      state.stockSubcat = "";
      state.stockBrand = "TODAS";
      state.stockPage = 1;
      document.querySelectorAll("#stockCategoryCards .pos-cat-card").forEach((b) => b.classList.remove("active"));
      if (btn) btn.classList.add("active");
      document.querySelectorAll("#stockSubcatPills .pill-btn").forEach((b) => b.classList.toggle("active", b.dataset.sub === ""));
      syncBulkCategoryFromStockFilter();
      renderStockTab();
    },
    setStockSubcat(sub, btn) {
      state.stockSubcat = sub;
      state.stockBrand = "TODAS";
      state.stockPage = 1;
      document.querySelectorAll("#stockSubcatPills .pill-btn").forEach((b) => b.classList.remove("active"));
      if (btn) btn.classList.add("active");
      syncBulkCategoryFromStockFilter();
      renderStockTab();
    },
    setStockBrand(b) {
      state.stockBrand = b;
      state.stockPage = 1;
      syncBulkCategoryFromStockFilter();
      renderStockTab();
    },
    onStockSearch() {
      state.stockPage = 1;
      renderStockTab();
    },
    setStockPage(page) {
      state.stockPage = page;
      renderStockTab();
    },
    quickRestock: setVariantStock,
    setVariantStock,
    savePrice,
    onBulkCategoryChange,
    updateBulkPricePreview,
    applyBulkPriceAdjust,
    toggleActive,
    toggleOutlet,
    deleteProduct,
    openNewProductModal,
    openEditProduct,
    selectEditorColorTab,
    addEditorColorTab,
    removeEditorColorTab,
    onEditorColorNameInput,
    onEditorColorImageChange,
    refreshEditorTabCounts,
    addEditorSizeRow,
    removeEditorSizeRow,
    applyEditorSizePreset,
    openBarcodeModal,
    renderBarcodePreview,
    printBarcodes,
    uploadEditImage,
    addEditImageUrl,
    removeEditImage,
    uploadNewImage,
    addNewImageUrl,
    removeNewImage,
    setCoverImage,
    moveImage,
    removeImage,
    openImageGallery,
    openProductGallery,
    stepImageGallery,
    selectImageGallery,
    setCoverFromGallery,
    deleteFromGallery,
    importProductsFile,
    setSalesFilter(f, btn) {
      state.salesFilter = f;
      document.querySelectorAll(".sales-filter-btn").forEach((b) => b.classList.remove("active"));
      if (btn) btn.classList.add("active");
      renderRecentSalesTab();
    },
    updateOrderField,
    saveTracking,
    openOrderDetail,
    closeOrderDetail,
    saveDetailTracking,
    copyOrderShippingInfo,
    toggleAndreaniOriginPanel,
    saveAndreaniOriginBranch,
    sendOrderTrackingWhatsApp,
    createAndreaniShipment,
    cancelOrder,
    deleteOrder,
    async logout() {
      await fetch("/api/admin/logout", { method: "POST" });
      window.location.reload();
    },
  };

  // ---------------- NOTIFICACIONES EN TIEMPO REAL DE VENTAS WEB ----------------
  let lastSeenWebOrderId = null;

  function playSaleChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      [587.33, 880].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + idx * 0.14);
        gain.gain.setValueAtTime(0.001, now + idx * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.18, now + idx * 0.14 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.32);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.14);
        osc.stop(now + idx * 0.14 + 0.35);
      });
    } catch {
      // Silencioso si el navegador bloquea audio sin interacción previa
    }
  }

  function showWebOrderAlert(order) {
    const stack = document.getElementById("webOrderAlertStack");
    if (!stack) return;

    const itemsSummary = (order.items || [])
      .map((it) => `${it.quantity}× ${it.product_name}${it.variant_label ? ` (${it.variant_label})` : ""}`)
      .join(", ");

    const card = document.createElement("div");
    card.className = "web-order-alert";
    card.innerHTML = `
      <div class="web-order-alert-head">
        <span class="web-order-alert-title">🌐 ¡Nueva venta web! #${esc(order.order_number)}</span>
        <button type="button" class="web-order-alert-close" aria-label="Cerrar">✕</button>
      </div>
      <div class="web-order-alert-body">
        <div><strong>${esc(order.customer_name || "Cliente web")}</strong> · ${fmt(order.total)} (${esc(order.payment_method)})</div>
        ${itemsSummary ? `<div style="margin-top:4px; color:#d1d5db;">${esc(itemsSummary)}</div>` : ""}
      </div>
      <div class="web-order-alert-actions">
        <button type="button" class="btn btn-cta" style="height:32px; padding:0 12px; font-size:12px; flex:1;">Ver en Ventas y Pedidos →</button>
      </div>
    `;

    card.querySelector(".web-order-alert-close").addEventListener("click", () => card.remove());
    card.querySelector(".btn-cta").addEventListener("click", () => {
      card.remove();
      window.WhipPOS.switchTab("ventas");
      const webFilterBtn = document.querySelector('.sales-filter-btn[onclick*="WEB"]');
      window.WhipPOS.setSalesFilter("WEB", webFilterBtn || null);
      if (order.id) window.WhipPOS.openOrderDetail(order.id);
    });
    stack.prepend(card);

    if ("Notification" in window && Notification.permission === "granted") {
      try {
        new Notification(`¡Nueva venta web! Pedido #${order.order_number}`, {
          body: `${order.customer_name || "Cliente"} · ${fmt(order.total)}\n${itemsSummary}`,
        });
      } catch {
        // ignore
      }
    }
  }

  async function pollWebOrders(isInitial = false) {
    try {
      const qs = !isInitial && lastSeenWebOrderId !== null ? `?after_id=${lastSeenWebOrderId}` : "";
      const res = await fetch(`/api/pos/web-orders-ping${qs}`);
      if (!res.ok) return;
      const data = await res.json();
      if (!data.ok) return;

      if (isInitial || lastSeenWebOrderId === null) {
        lastSeenWebOrderId = data.latest_id || 0;
        return;
      }

      if (Array.isArray(data.new_orders) && data.new_orders.length > 0) {
        lastSeenWebOrderId = Math.max(lastSeenWebOrderId, data.latest_id || 0);
        playSaleChime();
        data.new_orders.forEach((o) => showWebOrderAlert(o));
        loadState();
      }
    } catch {
      // Reintentará en el próximo intervalo
    }
  }

  // Pedir permiso de notificaciones de escritorio en la primera interacción del usuario en /pos
  document.addEventListener(
    "click",
    () => {
      if ("Notification" in window && Notification.permission === "default") {
        Notification.requestPermission().catch(() => {});
      }
    },
    { once: true }
  );

  loadState();
  pollWebOrders(true);
  setInterval(() => pollWebOrders(false), 30 * 60 * 1000);
})();
