import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { apiRequest } from "../../shared/apiClient";
import { useAuth } from "../../shared/useAuth";
import "./marketplace.css";
import "./marketplace-images.css";

const money = (amount, currency = "INR") => new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 2 }).format(Number(amount));
const emptyProduct = { name: "", description: "", categoryId: "", price: "", inventory: "0", imagePath: "", isActive: true };

function ProductArtwork({ product }) {
  const [failed, setFailed] = useState(false);
  return failed || !product.imagePath
    ? <span aria-hidden="true">🎁</span>
    : <img src={product.imagePath} alt={`${product.name}`} loading="lazy" onError={() => setFailed(true)} />;
}

function ProductCard({ product, add }) {
  return <article className="market-card">
    <Link className="market-art market-art--sage" to={`/marketplace/products/${product.id}`} aria-label={`View ${product.name}`}><ProductArtwork product={product} /><small>{product.inventory > 0 ? `${product.inventory} available` : "Sold out"}</small></Link>
    <div className="market-card__body"><small className="market-kicker">{product.category}</small><h2><Link to={`/marketplace/products/${product.id}`}>{product.name}</Link></h2><p>{product.organization.name}</p><div className="market-card__foot"><strong>{money(product.price, product.currency)}</strong><button className="market-button" disabled={product.inventory < 1} onClick={() => add(product)}>{product.inventory ? "Add to cart" : "Sold out"}</button></div></div>
  </article>;
}

function LoadingError({ loading, error, retry }) {
  if (loading) return <p role="status" className="market-empty">Loading marketplace…</p>;
  if (error) return <div className="market-empty" role="alert"><p>{error}</p><button className="market-secondary" onClick={retry}>Retry</button></div>;
  return null;
}

export default function Marketplace({ view = "shop" }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const { isAuthenticated, activeOrganizationId } = useAuth();
  const [categories, setCategories] = useState([]);
  const [category, setCategory] = useState("");
  const [searchText, setSearchText] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState({ key: "", data: [], pagination: null, loading: true, error: "" });
  const [detail, setDetail] = useState({ key: "", product: null, loading: true, error: "" });
  const [cartProducts, setCartProducts] = useState({ key: "", data: [], loading: true, error: "" });
  const [cart, setCart] = useState({ items: [], estimatedTotal: "0.00", itemCount: 0 });
  const [order, setOrder] = useState(null);
  const [history, setHistory] = useState([]);
  const [sellerOrders, setSellerOrders] = useState([]);
  const [busy, setBusy] = useState(false);
  const checkoutKey = useRef("");
  const [form, setForm] = useState(emptyProduct);
  const [editingId, setEditingId] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const cartCount = cart.itemCount;

  const browseKey = `${view}|${category}|${search}|${page}|${activeOrganizationId}|${retry}`;
  const detailKey = `${id || ""}|${retry}`;
  const cartKey = `${retry}|${view}`;
  const cartRows = cart.items;
  const cartTotal = Number(cart.estimatedTotal);

  useEffect(() => {
    let active = true;
    apiRequest("/products/categories").then((response) => { if (active) setCategories(response.data || []); }).catch(() => { if (active) setCategories([]); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return undefined;
    let active = true;
    apiRequest("/marketplace/cart").then((response) => { if (active) setCart(response.data); }).catch(() => { /* cart view provides retry and error details */ });
    return () => { active = false; };
  }, [isAuthenticated]);

  useEffect(() => {
    if (view !== "shop" && view !== "products") return undefined;
    let active = true;
    const path = view === "products"
      ? "/products/mine"
      : `/products?${new URLSearchParams({ ...(category ? { category } : {}), ...(search ? { search } : {}), page: String(page), limit: "16" })}`;
    apiRequest(path).then((response) => {
      if (active) setResult({ key: browseKey, data: response.data || [], pagination: response.pagination || null, loading: false, error: "" });
    }).catch((e) => {
      if (active) setResult({ key: browseKey, data: [], pagination: null, loading: false, error: e.message || "Unable to load products." });
    });
    return () => { active = false; };
  }, [view, category, search, page, activeOrganizationId, retry, browseKey]);

  useEffect(() => {
    if (view !== "detail") return undefined;
    let active = true;
    apiRequest(`/products/${encodeURIComponent(id || "")}`).then((response) => {
      if (active) setDetail({ key: detailKey, product: response.data, loading: false, error: "" });
    }).catch((e) => {
      if (active) setDetail({ key: detailKey, product: null, loading: false, error: e.message || "Unable to load this product." });
    });
    return () => { active = false; };
  }, [view, id, retry, detailKey]);

  useEffect(() => {
    if (!["cart", "checkout"].includes(view)) return undefined;
    let active = true;
    apiRequest("/marketplace/cart").then((response) => { if (active) { setCart(response.data); setCartProducts({ key: cartKey, data: response.data.items, loading: false, error: "" }); } })
      .catch((e) => { if (active) setCartProducts({ key: cartKey, data: [], loading: false, error: e.message || "Unable to load your cart." }); });
    return () => { active = false; };
  }, [view, cartKey]);

  useEffect(() => {
    let active = true;
    if (view === "order" && id) apiRequest(`/marketplace/orders/${encodeURIComponent(id)}`).then((r) => { if (active) setOrder(r.data); }).catch((e) => { if (active) setError(e.message); });
    if (view === "history") apiRequest("/marketplace/orders").then((r) => { if (active) setHistory(r.data || []); }).catch((e) => { if (active) setError(e.message); });
    if (view === "sellerOrders") apiRequest("/marketplace/seller-orders").then((r) => { if (active) setSellerOrders(r.data || []); }).catch((e) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [view, id, activeOrganizationId, retry]);

  const addToCart = async (product) => {
    if (!isAuthenticated) { navigate("/login", { state: { from: { pathname: "/marketplace" } } }); return; }
    setBusy(true); setError("");
    try { const r = await apiRequest("/marketplace/cart/items", { method: "POST", body: { productId: product.id, quantity: 1 } }); setCart(r.data); setNotice("Added to your saved cart."); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  async function updateCart(productId, quantity) {
    setBusy(true); setError("");
    try { const r = quantity <= 0 ? await apiRequest(`/marketplace/cart/items/${productId}`, { method: "DELETE" }) : await apiRequest(`/marketplace/cart/items/${productId}`, { method: "PATCH", body: { quantity } }); setCart(r.data); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  async function placeOrder() {
    setBusy(true); setError("");
    try {
      if (!checkoutKey.current) checkoutKey.current = crypto.randomUUID();
      const r = await apiRequest("/marketplace/checkout", { method: "POST", headers: { "Idempotency-Key": checkoutKey.current } });
      setOrder(r.data); navigate(`/marketplace/orders/${r.data.id}`);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  async function payOrder(orderId) {
    setBusy(true); setError(""); setNotice("");
    try {
      const { data } = await apiRequest(`/payments/marketplace-orders/${encodeURIComponent(orderId)}/session`, { method: "POST" });
      if (!window.Cashfree) {
        await new Promise((resolve, reject) => {
          const script = document.createElement("script");
          script.src = "https://sdk.cashfree.com/js/v3/cashfree.js";
          script.async = true; script.onload = resolve; script.onerror = () => reject(new Error("Cashfree checkout could not be loaded."));
          document.head.appendChild(script);
        });
      }
      if (typeof window.Cashfree !== "function") throw new Error("Cashfree checkout is unavailable.");
      const cashfree = window.Cashfree({ mode: "sandbox" });
      const result = await cashfree.checkout({ paymentSessionId: data.paymentSessionId });
      if (result?.error) setError(result.error.message || "Payment is still awaiting server verification.");
      else setNotice("Checkout returned. Order payment status changes only after a verified Cashfree webhook.");
      const refreshed = await apiRequest(`/marketplace/orders/${encodeURIComponent(orderId)}`);
      setOrder(refreshed.data);
    } catch (e) { setError(e.message || "Unable to start sandbox checkout."); }
    finally { setBusy(false); }
  }

  async function saveProduct(event) {
    event.preventDefault(); setSaving(true); setError(""); setNotice("");
    try {
      const body = { ...form, inventory: Number(form.inventory), imagePath: form.imagePath || null };
      if (editingId) await apiRequest(`/products/${encodeURIComponent(editingId)}`, { method: "PATCH", body });
      else await apiRequest("/products", { method: "POST", body });
      setForm(emptyProduct); setEditingId(""); setNotice(editingId ? "Product updated." : "Product created."); setRetry((value) => value + 1);
    } catch (e) { setError(e.message || "Unable to save product."); }
    finally { setSaving(false); }
  }

  function beginEdit(product) {
    setEditingId(product.id);
    setForm({ name: product.name, description: product.description, categoryId: product.categoryId, price: String(product.price), inventory: String(product.inventory), imagePath: product.imagePath || "", isActive: product.isActive });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function toggleActive(product) {
    setError(""); setNotice("");
    try {
      if (product.isActive) await apiRequest(`/products/${encodeURIComponent(product.id)}`, { method: "DELETE" });
      else await apiRequest(`/products/${encodeURIComponent(product.id)}`, { method: "PATCH", body: { isActive: true } });
      setNotice(product.isActive ? "Product deactivated." : "Product activated."); setRetry((value) => value + 1);
    } catch (e) { setError(e.message || "Unable to change product status."); }
  }

  const title = view === "cart" ? "Your cart" : view === "history" ? "Your orders" : view === "sellerOrders" ? "Seller orders" : view === "products" ? "My products" : view === "admin" ? "Marketplace moderation" : view === "order" ? "Order details" : "Made by community. Shared with care.";
  const currentResult = result.key === browseKey ? result : { loading: true, data: [], pagination: null, error: "" };
  const currentDetail = detail.key === detailKey ? detail : { loading: true, product: null, error: "" };
  const currentCart = cartProducts.key === cartKey ? cartProducts : { loading: true, data: [], error: "" };

  return <main className="marketplace"><div className="market-shell">
    <div className="market-demo"><span>COMMUNITY MARKETPLACE</span> Orders reserve stock temporarily. Cashfree checkout is sandbox-only and requires approved seller onboarding.</div>
    <header className="market-hero"><div><span className="market-kicker">SEVANA · COMMUNITY COMMERCE</span><h1>{title}</h1><p>{view === "products" ? "Manage product listings and inventory for the selected organization." : "Discover thoughtful handmade goods and support the communities behind them."}</p>{isAuthenticated && <nav className="market-actions"><Link to="/marketplace/orders">My orders</Link><Link to="/marketplace/seller-orders">Seller orders</Link></nav>}</div><Link className="market-cart-link" to="/marketplace/cart">Cart <b>{cartCount}</b></Link></header>
    {notice && <p className="market-notice" role="status">{notice}</p>}{error && <p className="market-notice" role="alert">{error}</p>}

    {view === "shop" && <>
      <form className="market-tools" onSubmit={(event) => { event.preventDefault(); setPage(1); setSearch(searchText.trim()); }}><label>Category<select value={category} onChange={(event) => { setCategory(event.target.value); setPage(1); }}><option value="">All categories</option>{categories.map((item) => <option key={item.id} value={item.slug}>{item.name}</option>)}</select></label><label>Search products<input value={searchText} maxLength={100} onChange={(event) => setSearchText(event.target.value)} placeholder="Search products" /></label><button className="market-button">Search</button>{isAuthenticated && <Link className="market-text-link" to="/marketplace/products">My Products →</Link>}</form>
      <LoadingError loading={currentResult.loading} error={currentResult.error} retry={() => setRetry((value) => value + 1)} />
      {!currentResult.loading && !currentResult.error && <><div className="market-grid">{currentResult.data.map((product) => <ProductCard key={product.id} product={product} add={addToCart} />)}</div>{!currentResult.data.length && <p className="market-empty">No products match those filters.</p>}{currentResult.pagination?.pages > 1 && <nav className="market-actions" aria-label="Marketplace pages"><button className="market-secondary" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>Previous</button><span>Page {page} of {currentResult.pagination.pages}</span><button className="market-secondary" disabled={page >= currentResult.pagination.pages} onClick={() => setPage((value) => value + 1)}>Next</button></nav>}</>}
    </>}

    {view === "detail" && <><LoadingError loading={currentDetail.loading} error={currentDetail.error} retry={() => setRetry((value) => value + 1)} />{!currentDetail.loading && !currentDetail.error && currentDetail.product && <div className="market-detail"><div className="market-art market-art--sage"><ProductArtwork product={currentDetail.product} /><small>{currentDetail.product.inventory > 0 ? `${currentDetail.product.inventory} available` : "Sold out"}</small></div><div><span className="market-kicker">{currentDetail.product.category} · {currentDetail.product.organization.name}</span><h2>{currentDetail.product.name}</h2><p>{currentDetail.product.description}</p><strong className="market-price">{money(currentDetail.product.price, currentDetail.product.currency)}</strong><div className="market-actions"><button className="market-button" disabled={currentDetail.product.inventory < 1} onClick={() => addToCart(currentDetail.product)}>Add to cart</button><Link className="market-text-link" to="/marketplace">Continue browsing</Link></div></div></div>}</>}

    {view === "cart" && <section className="market-panel">
      <h2>Review your items</h2>
      <LoadingError loading={currentCart.loading} error={currentCart.error} retry={() => setRetry((value) => value + 1)} />
      {!currentCart.loading && !currentCart.error && (cartRows.length ? <>
        {cartRows.map(({ product, quantity, available, availabilityMessage }) => <div className="market-row" key={product.id}>
          <div><b>{product.name}</b><small>{product.organization.name} · {money(product.price, product.currency)} each{!available ? ` · ${availabilityMessage}` : ""}</small></div>
          <div className="market-quantity">
            <button aria-label={`Remove one ${product.name}`} disabled={busy} onClick={() => updateCart(product.id, quantity - 1)}>−</button>
            <span>{quantity}</span>
            <button aria-label={`Add one ${product.name}`} disabled={busy || quantity >= product.availableInventory} onClick={() => updateCart(product.id, quantity + 1)}>+</button>
          </div>
          <b>{money(Number(product.price) * quantity, product.currency)}</b>
        </div>)}
        <div className="market-total"><span>Estimated total</span><strong>{money(cartTotal)}</strong></div>
        <button className="market-button" disabled={busy || cartRows.some((row) => !row.available)} onClick={() => navigate("/marketplace/checkout")}>Review checkout</button>
      </> : <p>Your cart is empty. <Link to="/marketplace">Explore handmade goods</Link></p>)}
    </section>}

    {view === "checkout" && <section className="market-panel"><h2>Confirm your order</h2><LoadingError loading={currentCart.loading} error={currentCart.error} retry={() => setRetry((v) => v + 1)} />{!currentCart.loading && !currentCart.error && <><p>Final prices and stock are checked again when you place this order. Stock is reserved for 30 minutes. Payment remains pending until server-side webhook verification.</p>{cartRows.map(({ product, quantity }) => <div className="market-row" key={product.id}><span>{product.name} × {quantity}</span><b>{money(Number(product.price) * quantity, product.currency)}</b></div>)}<div className="market-total"><span>Estimated total</span><strong>{money(cartTotal)}</strong></div><button className="market-button" disabled={busy || !cartRows.length} onClick={placeOrder}>{busy ? "Creating order…" : "Place order"}</button></>}<p><Link to="/marketplace/cart">Return to cart</Link></p></section>}
    {view === "order" && <section className="market-panel">{order ? <><h2>Order {order.id.slice(0, 8)}</h2><p role="status">Order {order.status.replaceAll("_", " ")} · payment {order.paymentStatus.replaceAll("_", " ").toLowerCase()}{order.reservationExpiresAt && ` · reservation until ${new Date(order.reservationExpiresAt).toLocaleString()}`}</p><p>Cashfree checkout runs in sandbox. A browser return never confirms payment; the order changes only after a verified provider webhook.</p>{order.sellerOrders.map((seller) => <div key={seller.id}><h3>{seller.organizationName} · {seller.status.replaceAll("_", " ")}</h3>{seller.items.map((item) => <div className="market-row" key={item.productId}><span>{item.productName} × {item.quantity}</span><b>{money(item.lineTotal, item.currency)}</b></div>)}</div>)}{["AWAITING_PAYMENT", "PAYMENT_PROCESSING"].includes(order.status) && <button className="market-button" disabled={busy} onClick={() => payOrder(order.id)}>{busy ? "Starting sandbox checkout…" : "Pay with Cashfree sandbox"}</button>}{order.status === "AWAITING_PAYMENT" && <button className="market-secondary" disabled={busy} onClick={async () => { try { await apiRequest(`/marketplace/orders/${order.id}/cancel`, { method: "POST" }); setRetry((v) => v + 1); setOrder({ ...order, status: "CANCELLED" }); } catch (e) { setError(e.message); } }}>Cancel unpaid order</button>}</> : <p>Loading order…</p>}<p><Link to="/marketplace/orders">Order history</Link></p></section>}
    {view === "history" && <section className="market-panel">{error && <p role="alert">{error}</p>}{history.length ? history.map((item) => <div className="market-row" key={item.id}><div><b><Link to={`/marketplace/orders/${item.id}`}>Order {item.id.slice(0, 8)}</Link></b><small>{item.status.replaceAll("_", " ")} · payment {item.paymentStatus.toLowerCase()}</small></div><b>{money(item.totalAmount, item.currency)}</b></div>) : <p>No orders yet.</p>}</section>}
    {view === "sellerOrders" && <section className="market-panel"><p>Only seller orders for the selected organization are shown. Financial figures are snapshots and ledger totals; estimated net proceeds are not money received.</p>{error && <p role="alert">{error}</p>}{sellerOrders.map((seller) => <article className="market-row" key={seller.id}><div><b>{seller.order.user.fullName} · {seller.status.replaceAll("_", " ")}</b><small>{seller.items.map((item) => `${item.productNameSnapshot} × ${item.quantity}`).join(", ")}</small><small>Gross eligible product sales: {money(seller.grossEligibleProductSales, seller.currency)} · Platform commission: {seller.platformCommission == null ? "Not recorded for this legacy order" : money(seller.platformCommission, seller.currency)}</small><small>Eligible refunds: {money(seller.eligibleRefunds, seller.currency)} · Commission reversed: {money(seller.platformCommissionReversed, seller.currency)}</small><small>Provider fees: Not available · Net proceeds before provider charges: {seller.netProceedsBeforeProviderCharges == null ? "Not recorded for this legacy order" : money(seller.netProceedsBeforeProviderCharges, seller.currency)}</small><small>Settlement: {seller.settlementStatus.replaceAll("_", " ")}{seller.settlementEntries.some((entry) => entry.status === "SETTLED") && ` · ${seller.settlementEntries.filter((entry) => entry.status === "SETTLED").length} provider settlement record(s)`}</small></div><b>{money(seller.grossEligibleProductSales, seller.currency)}</b></article>)}</section>}
    {view === "admin" && <section className="market-panel"><h2>Marketplace moderation is not implemented</h2><p>This route no longer changes listings in browser memory. Platform marketplace moderation needs a dedicated audited API.</p></section>}

    {view === "products" && <section className="market-panel"><h2>{editingId ? "Edit product" : "Create product"}</h2><p className="market-muted">Management is scoped to your selected organization. Prices are stored in INR with exact two-decimal precision.</p>{!activeOrganizationId ? <p role="alert">Select an organization in your account menu first.</p> : <form className="market-form" onSubmit={saveProduct}>
      <label>Product name<input required maxLength={120} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
      <label>Category<select required value={form.categoryId} onChange={(event) => setForm({ ...form, categoryId: event.target.value })}><option value="">Choose category</option>{categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label className="market-form-wide">Description<textarea required minLength={10} maxLength={5000} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} /></label>
      <label>Price (₹)<input required type="text" inputMode="decimal" pattern="[0-9]{1,10}(\.[0-9]{1,2})?" value={form.price} onChange={(event) => setForm({ ...form, price: event.target.value })} /></label>
      <label>Available quantity<input required type="number" min="0" max="1000000" step="1" value={form.inventory} onChange={(event) => setForm({ ...form, inventory: event.target.value })} /></label>
      <label className="market-form-wide">Product image<select value={form.imagePath} onChange={(event) => setForm({ ...form, imagePath: event.target.value })}><option value="">Use default artwork</option><option value="/images/marketplace/hand-bound-journal.jpg">Hand-bound journal</option><option value="/images/marketplace/handloom-bag.jpg">Handloom bag</option><option value="/images/marketplace/clay-bird.jpg">Clay birds</option><option value="/images/marketplace/handmade-earrings.jpg">Handmade earrings</option></select><small>Image uploads and external URLs are not enabled.</small></label>
      {editingId && <label className="market-check"><input type="checkbox" checked={form.isActive} onChange={(event) => setForm({ ...form, isActive: event.target.checked })} /> Active listing</label>}
      <div className="market-form-wide market-actions"><button className="market-button" disabled={saving}>{saving ? "Saving…" : editingId ? "Save changes" : "Create product"}</button>{editingId && <button type="button" className="market-secondary" onClick={() => { setEditingId(""); setForm(emptyProduct); }}>Cancel edit</button>}</div>
    </form>}
    <h2 className="market-subhead">Products for this organization</h2><LoadingError loading={currentResult.loading} error={currentResult.error} retry={() => setRetry((value) => value + 1)} />{!currentResult.loading && !currentResult.error && (currentResult.data.length ? currentResult.data.map((product) => <div className="market-row" key={product.id}><div><b>{product.name}</b><small>{product.category} · {money(product.price, product.currency)} · {product.inventory} available · {product.isActive ? "Active" : "Inactive"}</small></div><div className="market-actions"><button className="market-secondary" onClick={() => beginEdit(product)}>Edit</button><button className="market-secondary" onClick={() => toggleActive(product)}>{product.isActive ? "Deactivate" : "Activate"}</button></div></div>) : <p className="market-muted">No products for this organization yet.</p>)}</section>}
  </div></main>;
}
