(function () {
  const CART_KEY = "whip_py_cart_v1";
  const TRANSFER_DISCOUNT_PCT = 15;

  const ANNOUNCEMENTS = [
    "🚚 Envíos a todo el país por Andreani",
    "💳 Hasta 3 CUOTAS SIN INTERÉS con todas las tarjetas",
    "💸 Descuento especial abonando por Transferencia o Efectivo",
  ];

  function formatARS(amount) {
    const val = Number(amount) || 0;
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

  function getCart() {
    try {
      const raw = localStorage.getItem(CART_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveCart(cart) {
    localStorage.setItem(CART_KEY, JSON.stringify(cart));
    if (window.location.pathname !== "/checkout") {
      try {
        sessionStorage.removeItem("whip_checkout_deadline_ms");
      } catch {}
    }
    renderCartUI();
  }

  function addToCart(item, openDrawer = true) {
    const cart = getCart();
    const existing = cart.find((c) => c.variant_id === item.variant_id);
    const nextQty = (existing ? existing.quantity : 0) + (item.quantity || 1);

    if (item.max_stock <= 0) {
      return { ok: false, error: "Sin stock disponible para este talle." };
    }
    if (nextQty > item.max_stock) {
      return {
        ok: false,
        error: `Solo quedan ${item.max_stock} unidad(es) en stock para talle ${item.size}.`,
      };
    }

    const resolvedCashPrice =
      Number(item.cash_price) > 0 ? Number(item.cash_price) : Number(item.price) || 0;

    if (existing) {
      existing.quantity = nextQty;
      existing.max_stock = item.max_stock;
      existing.price = Number(item.price) || existing.price;
      existing.cash_price = resolvedCashPrice;
    } else {
      cart.push({
        product_id: item.product_id,
        variant_id: item.variant_id,
        name: item.name,
        slug: item.slug,
        size: item.size,
        color: item.color,
        price: Number(item.price) || 0,
        cash_price: resolvedCashPrice,
        image: item.image,
        max_stock: item.max_stock,
        quantity: item.quantity || 1,
      });
    }

    saveCart(cart);
    if (openDrawer) openCart();
    return { ok: true };
  }

  function updateQty(variantId, delta) {
    const cart = getCart();
    const idx = cart.findIndex((c) => c.variant_id === variantId);
    if (idx === -1) return;
    const next = cart[idx].quantity + delta;
    if (next <= 0) {
      cart.splice(idx, 1);
    } else {
      cart[idx].quantity = Math.min(next, Math.max(1, cart[idx].max_stock || 99));
    }
    saveCart(cart);
  }

  function removeItem(variantId) {
    const cart = getCart().filter((c) => c.variant_id !== variantId);
    saveCart(cart);
  }

  function clearCart() {
    saveCart([]);
  }

  function openCart() {
    document.getElementById("cartBackdrop")?.classList.add("open");
    document.getElementById("cartDrawer")?.classList.add("open");
  }

  function closeCart() {
    document.getElementById("cartBackdrop")?.classList.remove("open");
    document.getElementById("cartDrawer")?.classList.remove("open");
  }

  function renderCartUI() {
    const cart = getCart();
    const totalCount = cart.reduce((acc, i) => acc + i.quantity, 0);
    const subtotal = cart.reduce((acc, i) => acc + i.price * i.quantity, 0);

    const badge = document.getElementById("headerCartCount");
    const headerTotal = document.getElementById("headerCartTotal");
    if (badge) badge.textContent = String(totalCount);
    if (headerTotal) headerTotal.textContent = formatARS(subtotal);

    const listEl = document.getElementById("cartItemsList");
    const footEl = document.getElementById("cartFooter");
    if (!listEl || !footEl) return;

    if (cart.length === 0) {
      listEl.innerHTML = `
        <div style="text-align:center; padding: 48px 16px;">
          <div style="font-size:36px; margin-bottom:10px;">🛍️</div>
          <p style="font-weight:800; margin:0 0 6px;">Tu carrito está vacío</p>
          <p style="font-size:13px; color:#6b7280; margin:0 0 20px;">Elegí tu casco favorito y aprovechá hasta 3 cuotas sin interés.</p>
          <button type="button" class="btn btn-dark" onclick="window.WhipStore.closeCart()">Seguir comprando</button>
        </div>
      `;
      footEl.style.display = "none";
      return;
    }

    footEl.style.display = "block";
    listEl.innerHTML = cart
      .map(
        (item) => `
      <div class="cart-item">
        <a href="/producto/${item.slug}">
          <img src="${cldUrl(item.image, 480)}" alt="${item.name}" loading="lazy" decoding="async">
        </a>
        <div style="flex:1; min-width:0;">
          <div style="display:flex; justify-content:space-between; gap:8px;">
            <a href="/producto/${item.slug}" style="font-size:13px; font-weight:700; line-height:1.3;">${item.name}</a>
            <button type="button" onclick="window.WhipStore.removeItem(${item.variant_id})" style="background:none; border:none; color:#9ca3af; cursor:pointer;" title="Quitar">✕</button>
          </div>
          <div style="font-size:11.5px; color:#6b7280; margin-top:2px;">Talle <strong>${item.size}</strong> · ${item.color}</div>
          <div style="display:flex; justify-content:space-between; align-items:center; margin-top:10px;">
            <div class="qty-box">
              <button type="button" onclick="window.WhipStore.updateQty(${item.variant_id}, -1)">−</button>
              <span>${item.quantity}</span>
              <button type="button" onclick="window.WhipStore.updateQty(${item.variant_id}, 1)" ${item.quantity >= item.max_stock ? "disabled style='opacity:0.35'" : ""}>+</button>
            </div>
            <strong style="font-size:14px;">${formatARS(item.price * item.quantity)}</strong>
          </div>
        </div>
      </div>
    `
      )
      .join("");

    const transferTotal = cart.reduce(
      (acc, i) => acc + (Number(i.cash_price) > 0 ? Number(i.cash_price) : Number(i.price)) * i.quantity,
      0
    );
    const subEl = document.getElementById("cartSubtotal");
    const trEl = document.getElementById("cartTransferTotal");
    if (subEl) subEl.textContent = formatARS(subtotal);
    if (trEl) trEl.textContent = formatARS(transferTotal);
  }

  async function syncCartPrices() {
    const cart = getCart();
    if (!cart.length) return cart;
    try {
      const vids = cart.map((i) => i.variant_id).filter(Boolean).join(",");
      const res = await fetch(`/api/cart/prices?vids=${encodeURIComponent(vids)}`);
      const data = await res.json();
      if (data && data.ok && data.prices) {
        let changed = false;
        cart.forEach((item) => {
          const info = data.prices[String(item.variant_id)];
          if (info) {
            if (item.price !== info.price || item.cash_price !== info.cash_price) {
              item.price = info.price;
              item.cash_price = info.cash_price;
              changed = true;
            }
          }
        });
        if (changed) {
          localStorage.setItem(CART_KEY, JSON.stringify(cart));
          renderCartUI();
        }
      }
    } catch {}
    return cart;
  }

  // Topbar rotation
  function initTopbar() {
    const el = document.getElementById("topbarText");
    if (!el) return;
    let idx = 0;
    const render = () => (el.textContent = ANNOUNCEMENTS[idx]);
    document.getElementById("topbarPrev")?.addEventListener("click", () => {
      idx = (idx - 1 + ANNOUNCEMENTS.length) % ANNOUNCEMENTS.length;
      render();
    });
    document.getElementById("topbarNext")?.addEventListener("click", () => {
      idx = (idx + 1) % ANNOUNCEMENTS.length;
      render();
    });
    setInterval(() => {
      idx = (idx + 1) % ANNOUNCEMENTS.length;
      render();
    }, 4500);
  }

  // Live search (Desktop + Mobile)
  function bindLiveSearch(inputId, dropdownId) {
    const input = document.getElementById(inputId);
    const dropdown = document.getElementById(dropdownId);
    if (!input || !dropdown) return;

    const form = input.closest("form");
    form?.addEventListener("submit", (e) => {
      const q = input.value.trim();
      if (!q) {
        e.preventDefault();
        input.focus();
      } else {
        dropdown.classList.remove("open");
      }
    });

    let timer = null;
    input.addEventListener("input", () => {
      clearTimeout(timer);
      const q = input.value.trim();
      if (!q) {
        dropdown.classList.remove("open");
        dropdown.innerHTML = "";
        return;
      }
      timer = setTimeout(async () => {
        try {
          const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
          const payload = await res.json();
          const items = Array.isArray(payload) ? payload : payload.items || [];
          const total = Array.isArray(payload) ? items.length : Number(payload.total || items.length);
          const esc = (s) =>
            String(s ?? "")
              .replace(/&/g, "&amp;")
              .replace(/</g, "&lt;")
              .replace(/>/g, "&gt;")
              .replace(/"/g, "&quot;")
              .replace(/'/g, "&#39;");
          if (!items.length) {
            dropdown.innerHTML = `<div style="padding:14px; font-size:13px; color:#6b7280; text-align:center;">Sin resultados para "${esc(q)}"</div>`;
          } else {
            const rowsHtml = items
              .map(
                (p) => `
              <a class="search-item" href="/producto/${encodeURIComponent(p.slug)}">
                <img src="${esc(cldUrl(p.images[0] || "/static/images/cat-cascos.jpg", 480))}" alt="${esc(p.name)}" loading="lazy" decoding="async">
                <div class="search-item-info">
                  <div class="search-item-title">${esc(p.name)}</div>
                  <div class="search-item-brand">${esc(p.brand)}</div>
                </div>
                <div class="search-item-price">${formatARS(p.price)}</div>
              </a>
            `
              )
              .join("");
            const seeAllHtml = `<a class="search-see-all" href="/buscar?q=${encodeURIComponent(q)}">Ver todos los resultados (${total}) →</a>`;
            dropdown.innerHTML = rowsHtml + seeAllHtml;
          }
          dropdown.classList.add("open");
        } catch {
          // ignore
        }
      }, 180);
    });

    document.addEventListener("click", (e) => {
      if (!input.contains(e.target) && !dropdown.contains(e.target)) {
        dropdown.classList.remove("open");
      }
    });
  }

  function initSearch() {
    bindLiveSearch("desktopSearchInput", "desktopSearchDropdown");
    bindLiveSearch("mobileSearchInput", "mobileSearchDropdown");

    const openBtn = document.getElementById("mobileSearchBtn");
    const closeBtn = document.getElementById("mobileSearchClose");
    const bar = document.getElementById("mobileSearchBar");
    const input = document.getElementById("mobileSearchInput");
    const dropdown = document.getElementById("mobileSearchDropdown");

    openBtn?.addEventListener("click", () => {
      const isOpen = bar?.classList.toggle("open");
      if (isOpen) {
        setTimeout(() => input?.focus(), 60);
      } else {
        dropdown?.classList.remove("open");
      }
    });

    closeBtn?.addEventListener("click", () => {
      bar?.classList.remove("open");
      if (input) input.value = "";
      dropdown?.classList.remove("open");
    });
  }

  // Mobile menu
  function initMobileMenu() {
    const btn = document.getElementById("mobileMenuBtn");
    const backdrop = document.getElementById("mobileDrawerBackdrop");
    const drawer = document.getElementById("mobileDrawer");
    const closeBtn = document.getElementById("mobileDrawerClose");
    if (!btn || !backdrop || !drawer) return;

    const close = () => {
      backdrop.classList.remove("open");
      drawer.classList.remove("open");
    };
    btn.addEventListener("click", () => {
      backdrop.classList.add("open");
      drawer.classList.add("open");
    });
    backdrop.addEventListener("click", close);
    closeBtn?.addEventListener("click", close);
  }

  function selectCardSize(btn) {
    const card = btn.closest(".product-card");
    if (!card) return;
    card.querySelectorAll(".size-chip-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
  }

  function selectCardColor(btn) {
    const card = btn.closest(".product-card");
    if (!card) return;
    const chosenColor = btn.dataset.color || "";
    const chosenImg = btn.dataset.image || "";

    card.querySelectorAll(".color-chip-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");

    if (chosenImg) {
      const imgEl = card.querySelector("img.primary");
      if (imgEl) imgEl.src = chosenImg;
      card.querySelectorAll(".card-cta, .card-cart-mini").forEach((actionBtn) => {
        actionBtn.dataset.image = chosenImg;
      });
    }

    let activatedFirst = false;
    card.querySelectorAll(".size-chip-btn").forEach((sBtn) => {
      const match = sBtn.dataset.color === chosenColor;
      sBtn.style.display = match ? "" : "none";
      sBtn.classList.remove("active");
      if (match && !activatedFirst) {
        sBtn.classList.add("active");
        activatedFirst = true;
      }
    });
  }

  function quickAddFromCard(btn) {
    const card = btn.closest(".product-card");
    const activeSizeBtn = card?.querySelector(".size-chip-btn.active");
    if (!activeSizeBtn) return;

    const res = addToCart({
      product_id: Number(btn.dataset.productId),
      variant_id: Number(activeSizeBtn.dataset.variantId),
      name: btn.dataset.name,
      slug: btn.dataset.slug,
      size: activeSizeBtn.dataset.size,
      color: activeSizeBtn.dataset.color,
      price: Number(btn.dataset.price),
      cash_price: Number(btn.dataset.cashPrice) || Number(btn.dataset.price),
      image: btn.dataset.image,
      max_stock: Number(activeSizeBtn.dataset.stock),
      quantity: 1,
    }, true);

    if (!res.ok && res.error) {
      alert(res.error);
    }
  }

  function quickBuyFromCard(btn) {
    const card = btn.closest(".product-card");
    const activeSizeBtn = card?.querySelector(".size-chip-btn.active");
    if (!activeSizeBtn) return;

    const res = addToCart({
      product_id: Number(btn.dataset.productId),
      variant_id: Number(activeSizeBtn.dataset.variantId),
      name: btn.dataset.name,
      slug: btn.dataset.slug,
      size: activeSizeBtn.dataset.size,
      color: activeSizeBtn.dataset.color,
      price: Number(btn.dataset.price),
      cash_price: Number(btn.dataset.cashPrice) || Number(btn.dataset.price),
      image: btn.dataset.image,
      max_stock: Number(activeSizeBtn.dataset.stock),
      quantity: 1,
    }, false);

    if (!res.ok && res.error) {
      alert(res.error);
      return;
    }
    window.location.href = "/checkout?init=1";
  }

  window.WhipStore = {
    formatARS,
    cldUrl,
    getCart,
    addToCart,
    updateQty,
    removeItem,
    clearCart,
    openCart,
    closeCart,
    selectCardSize,
    selectCardColor,
    quickAddFromCard,
    quickBuyFromCard,
    syncCartPrices,
  };

  document.addEventListener("DOMContentLoaded", () => {
    if (window.location.pathname !== "/checkout") {
      try {
        sessionStorage.removeItem("whip_checkout_deadline_ms");
      } catch {}
    }
    initTopbar();
    initSearch();
    initMobileMenu();
    renderCartUI();
    const initialCart = getCart();
    if (initialCart.some((i) => !i.cash_price)) {
      syncCartPrices();
    }
  });
})();
