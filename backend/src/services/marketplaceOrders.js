const crypto = require("node:crypto");
const { Prisma, MarketplaceOrderStatus, SellerOrderStatus } = require("@prisma/client");
const prisma = require("../config/prisma");
const { centsText, calculateSellerSnapshot } = require("./marketplaceCommission");

const RESERVATION_TTL_MS = 30 * 60 * 1000;
const MAX_MONEY_CENTS = 999999999999n;

class MarketplaceError extends Error {
  constructor(code, message) { super(message); this.name = "MarketplaceError"; this.code = code; }
}

function cents(value) {
  const [whole, fraction = ""] = (typeof value === "string" ? value : value.toFixed(2)).split(".");
  return BigInt(whole) * 100n + BigInt(fraction);
}
function moneyString(valueCents) {
  return `${valueCents / 100n}.${String(valueCents % 100n).padStart(2, "0")}`;
}
function sumItems(items) {
  return items.reduce((sum, item) => sum + cents(item.unitPrice) * BigInt(item.quantity), 0n);
}

async function getOrCreateCart(tx, userId) {
  return tx.cart.upsert({ where: { userId }, create: { userId }, update: {}, select: { id: true } });
}

async function getCart(userId) {
  const cart = await prisma.cart.upsert({ where: { userId }, create: { userId }, update: {}, select: { id: true } });
  const rows = await prisma.cartItem.findMany({ where: { cartId: cart.id }, include: { product: { include: { category: true, organization: { select: { id: true, name: true, verificationStatus: true } } } } }, orderBy: { createdAt: "asc" } });
  const items = rows.map(({ id, productId, quantity, product }) => {
    const availableInventory = Math.max(0, product.inventory - product.reservedInventory);
    const available = product.isActive && product.organization.verificationStatus === "VERIFIED" && availableInventory >= quantity;
    return { id, productId, quantity, product: { id: product.id, name: product.name, description: product.description, category: product.category.name,
      price: product.price.toFixed(2), currency: product.currency, inventory: product.inventory, reservedInventory: product.reservedInventory,
      availableInventory, imagePath: product.imagePath, isActive: product.isActive, organization: product.organization },
    available, availabilityMessage: available ? null : !product.isActive ? "Product is inactive." : product.organization.verificationStatus !== "VERIFIED" ? "Seller is not verified." : "Available stock is lower than the cart quantity." };
  });
  return { id: cart.id, items, itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
    estimatedTotal: moneyString(items.reduce((sum, item) => sum + cents(item.product.price) * BigInt(item.quantity), 0n)) };
}

async function addCartItem(userId, productId, quantity, increment = true) {
  return prisma.$transaction(async (tx) => {
    const product = await tx.product.findUnique({ where: { id: productId }, include: { organization: { select: { verificationStatus: true } } } });
    if (!product || !product.isActive || product.organization.verificationStatus !== "VERIFIED") throw new MarketplaceError("PRODUCT_UNAVAILABLE", "This product is not available.");
    const cart = await getOrCreateCart(tx, userId);
    const current = await tx.cartItem.findUnique({ where: { cartId_productId: { cartId: cart.id, productId } }, select: { quantity: true } });
    const nextQuantity = increment ? (current?.quantity || 0) + quantity : quantity;
    if (nextQuantity > 100) throw new MarketplaceError("QUANTITY_LIMIT", "Cart quantity cannot exceed 100 per product.");
    if (product.inventory - product.reservedInventory < nextQuantity) throw new MarketplaceError("INSUFFICIENT_STOCK", "Available inventory is lower than the requested cart quantity.");
    if (current) await tx.cartItem.update({ where: { cartId_productId: { cartId: cart.id, productId } }, data: { quantity: nextQuantity } });
    else await tx.cartItem.create({ data: { cartId: cart.id, productId, quantity: nextQuantity } });
    return true;
  }, { isolationLevel: "Serializable" });
}

async function setCartQuantity(userId, productId, quantity) {
  return prisma.$transaction(async (tx) => {
    const cart = await tx.cart.findUnique({ where: { userId }, select: { id: true } });
    if (!cart) throw new MarketplaceError("CART_ITEM_NOT_FOUND", "Cart item not found.");
    const item = await tx.cartItem.findUnique({ where: { cartId_productId: { cartId: cart.id, productId } }, include: { product: { include: { organization: { select: { verificationStatus: true } } } } } });
    if (!item) throw new MarketplaceError("CART_ITEM_NOT_FOUND", "Cart item not found.");
    if (!item.product.isActive || item.product.organization.verificationStatus !== "VERIFIED") throw new MarketplaceError("PRODUCT_UNAVAILABLE", "This product is no longer available.");
    if (item.product.inventory - item.product.reservedInventory < quantity) throw new MarketplaceError("INSUFFICIENT_STOCK", "Available inventory is lower than the requested cart quantity.");
    await tx.cartItem.update({ where: { id: item.id }, data: { quantity } });
  }, { isolationLevel: "Serializable" });
}

async function removeCartItem(userId, productId) {
  const cart = await prisma.cart.findUnique({ where: { userId }, select: { id: true } });
  if (!cart) return false;
  const result = await prisma.cartItem.deleteMany({ where: { cartId: cart.id, productId } });
  return result.count > 0;
}

function serializeOrder(order) {
  return { id: order.id, status: order.status, paymentStatus: order.paymentStatus, totalAmount: order.totalAmount.toFixed(2),
    eligibleProductSubtotal: order.eligibleProductSubtotal?.toFixed(2) ?? null, commissionRatePercent: order.commissionRatePercent?.toFixed(2) ?? null,
    commissionAmount: order.commissionAmount?.toFixed(2) ?? null, sellerNetProceeds: order.sellerNetProceeds?.toFixed(2) ?? null, currency: order.currency,
    reservationExpiresAt: order.reservationExpiresAt, cancelledAt: order.cancelledAt, createdAt: order.createdAt,
    sellerOrders: order.sellerOrders?.map((seller) => ({ id: seller.id, organizationId: seller.organizationId, organizationName: seller.organizationNameSnapshot,
      status: seller.status, sellerTotal: seller.sellerTotal.toFixed(2), commissionRatePercent: seller.commissionRatePercent?.toFixed(2) ?? null,
      commissionAmount: seller.commissionAmount?.toFixed(2) ?? null, netProceeds: seller.netProceeds?.toFixed(2) ?? null, currency: seller.currency,
      items: seller.items?.map((item) => ({ productId: item.productId, productName: item.productNameSnapshot, organizationName: item.organizationNameSnapshot,
        unitPrice: item.unitPrice.toFixed(2), currency: item.currency, quantity: item.quantity, lineTotal: item.lineTotal.toFixed(2) })),
      events: seller.events?.map((event) => ({ action: event.action, fromStatus: event.fromStatus, toStatus: event.toStatus, reason: event.reason, createdAt: event.createdAt })) })),
    events: order.events?.filter((event) => !event.sellerOrderId).map((event) => ({ action: event.action, fromStatus: event.fromStatus, toStatus: event.toStatus, reason: event.reason, createdAt: event.createdAt })) };
}

async function createCheckout(userId, idempotencyKey) {
  const existing = await prisma.marketplaceOrder.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } }, include: { sellerOrders: { include: { items: true } }, events: true } });
  if (existing) return { order: serializeOrder(existing), replayed: true };
  try {
    const order = await prisma.$transaction(async (tx) => {
      const cart = await tx.cart.findUnique({ where: { userId }, include: { items: { orderBy: { productId: "asc" } } } });
      if (!cart?.items.length) throw new MarketplaceError("CART_EMPTY", "Your cart is empty.");
      const productIds = cart.items.map((item) => item.productId);
      const lockQuery = Prisma.sql`SELECT "id" FROM "Product" WHERE "id" IN (${Prisma.join(productIds.map((id) => Prisma.sql`${id}::uuid`))}) ORDER BY "id" FOR UPDATE`;
      await tx.$queryRaw(lockQuery);
      const products = await tx.product.findMany({ where: { id: { in: productIds } }, include: { organization: { select: { id: true, name: true, verificationStatus: true } } } });
      const byId = new Map(products.map((product) => [product.id, product]));
      const lines = cart.items.map((item) => {
        const product = byId.get(item.productId);
        if (!product || !product.isActive || product.organization.verificationStatus !== "VERIFIED") throw new MarketplaceError("PRODUCT_UNAVAILABLE", "A cart product is inactive or its seller is not verified.");
        if (product.inventory - product.reservedInventory < item.quantity) throw new MarketplaceError("INSUFFICIENT_STOCK", `Insufficient available stock for ${product.name}.`);
        return { product, quantity: item.quantity, unitPrice: product.price.toFixed(2) };
      });
      const orderCents = sumItems(lines.map((line) => ({ unitPrice: line.unitPrice, quantity: line.quantity })));
      if (orderCents > MAX_MONEY_CENTS) throw new MarketplaceError("ORDER_TOTAL_LIMIT", "Order total exceeds the supported amount.");
      const commissionConfig = await tx.marketplaceCommissionConfig.findUnique({ where: { key: "MARKETPLACE" }, select: { ratePercent: true } });
      if (!commissionConfig) throw new MarketplaceError("COMMISSION_CONFIGURATION_UNAVAILABLE", "Marketplace commission configuration is unavailable.");
      const commissionRatePercent = commissionConfig.ratePercent.toFixed(2);
      const expiresAt = new Date(Date.now() + RESERVATION_TTL_MS);

      // All products are row-locked in stable id order. Availability was re-read under those locks.
      for (const line of lines) {
        const reserved = await tx.$executeRaw`UPDATE "Product" SET "reservedInventory" = "reservedInventory" + ${line.quantity}, "updatedAt" = CURRENT_TIMESTAMP WHERE "id" = ${line.product.id}::uuid AND "isActive" = true AND "inventory" - "reservedInventory" >= ${line.quantity}`;
        if (reserved !== 1) throw new MarketplaceError("INSUFFICIENT_STOCK", `Insufficient available stock for ${line.product.name}.`);
      }

      const grouped = new Map();
      for (const line of lines) {
        const orgId = line.product.organizationId;
        if (!grouped.has(orgId)) grouped.set(orgId, { organizationId: orgId, organizationName: line.product.organization.name, lines: [] });
        grouped.get(orgId).lines.push(line);
      }
      const sellerOrderData = [...grouped.values()].map((seller) => {
        const sellerCents = sumItems(seller.lines.map((line) => ({ unitPrice: line.unitPrice, quantity: line.quantity })));
        if (sellerCents > MAX_MONEY_CENTS) throw new MarketplaceError("ORDER_TOTAL_LIMIT", "Seller order total exceeds the supported amount.");
        const financials = calculateSellerSnapshot(sellerCents, commissionRatePercent);
        return { ...seller, sellerTotal: moneyString(sellerCents), commissionRatePercent, commissionAmount: moneyString(financials.commissionCents), netProceeds: moneyString(financials.netCents), items: seller.lines.map((line) => ({
          productId: line.product.id, productNameSnapshot: line.product.name, organizationNameSnapshot: seller.organizationName,
          unitPrice: line.unitPrice, currency: line.product.currency, quantity: line.quantity,
          lineTotal: moneyString(cents(line.unitPrice) * BigInt(line.quantity)),
        })) };
      });
      const orderCommissionCents = sellerOrderData.reduce((sum, seller) => sum + BigInt(seller.commissionAmount.replace(".", "")), 0n);
      const orderNetProceedsCents = orderCents - orderCommissionCents;
      const created = await tx.marketplaceOrder.create({ data: {
        userId, idempotencyKey, totalAmount: moneyString(orderCents), eligibleProductSubtotal: moneyString(orderCents), commissionRatePercent,
        commissionAmount: moneyString(orderCommissionCents), sellerNetProceeds: moneyString(orderNetProceedsCents), currency: "INR", status: MarketplaceOrderStatus.AWAITING_PAYMENT,
        paymentStatus: "PENDING", reservationExpiresAt: expiresAt,
        sellerOrders: { create: sellerOrderData.map((seller) => ({ organizationId: seller.organizationId, organizationNameSnapshot: seller.organizationName,
          sellerTotal: seller.sellerTotal, commissionRatePercent: seller.commissionRatePercent, commissionAmount: seller.commissionAmount,
          netProceeds: seller.netProceeds, currency: "INR", items: { create: seller.items } })) },
      }, include: { sellerOrders: { include: { items: true } } } });
      await tx.marketplaceOrderEvent.create({ data: { orderId: created.id, actorUserId: userId, action: "CHECKOUT_CREATED", toStatus: created.status, reason: "Payment not initiated; inventory reserved temporarily." } });
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      return created;
    }, { isolationLevel: "Serializable", maxWait: 10000, timeout: 20000 });
    return { order: serializeOrder(order), replayed: false };
  } catch (error) {
    if (error?.code === "P2002") {
      const replay = await prisma.marketplaceOrder.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } }, include: { sellerOrders: { include: { items: true } }, events: true } });
      if (replay) return { order: serializeOrder(replay), replayed: true };
    }
    throw error;
  }
}

async function releaseOrder(orderId, { status = MarketplaceOrderStatus.CANCELLED, actorUserId = null, reason, sellerOrderId = null } = {}) {
  return prisma.$transaction(async (tx) => {
    const order = await tx.marketplaceOrder.findUnique({ where: { id: orderId }, select: { id: true, status: true, reservationExpiresAt: true } });
    if (!order || order.status !== MarketplaceOrderStatus.AWAITING_PAYMENT) return { changed: false, order };
    if (sellerOrderId) {
      const sellerOrder = await tx.sellerOrder.findFirst({ where: { id: sellerOrderId, orderId, status: SellerOrderStatus.AWAITING_PAYMENT }, select: { id: true, status: true } });
      if (!sellerOrder) return { changed: false, order };
    }
    const changed = await tx.marketplaceOrder.updateMany({ where: { id: orderId, status: MarketplaceOrderStatus.AWAITING_PAYMENT }, data: { status, cancelledAt: status === MarketplaceOrderStatus.CANCELLED ? new Date() : null } });
    if (!changed.count) return { changed: false, order };
    const lines = await tx.marketplaceOrderItem.findMany({ where: { sellerOrder: { orderId } }, select: { productId: true, quantity: true } });
    const quantities = new Map();
    for (const line of lines) quantities.set(line.productId, (quantities.get(line.productId) || 0) + line.quantity);
    for (const [productId, quantity] of quantities) {
      const released = await tx.product.updateMany({ where: { id: productId, reservedInventory: { gte: quantity } }, data: { reservedInventory: { decrement: quantity } } });
      if (released.count !== 1) throw new Error("Inventory reservation integrity check failed during release.");
    }
    await tx.sellerOrder.updateMany({ where: { orderId, status: SellerOrderStatus.AWAITING_PAYMENT }, data: { status: SellerOrderStatus.CANCELLED } });
    await tx.marketplaceOrderEvent.create({ data: { orderId, sellerOrderId, actorUserId, action: status === MarketplaceOrderStatus.EXPIRED ? "RESERVATION_EXPIRED" : "ORDER_CANCELLED", fromStatus: order.status, toStatus: status, reason } });
    if (sellerOrderId) await tx.marketplaceOrderEvent.create({ data: { orderId, sellerOrderId, actorUserId, action: "SELLER_ORDER_CANCELLED", fromStatus: SellerOrderStatus.AWAITING_PAYMENT, toStatus: SellerOrderStatus.CANCELLED, reason } });
    return { changed: true, order: { ...order, status } };
  }, { isolationLevel: "Serializable", maxWait: 10000, timeout: 20000 });
}

async function releaseExpiredReservations(limit = 50) {
  const expired = await prisma.marketplaceOrder.findMany({ where: { status: MarketplaceOrderStatus.AWAITING_PAYMENT, reservationExpiresAt: { lte: new Date() } }, select: { id: true }, orderBy: { reservationExpiresAt: "asc" }, take: limit });
  let releasedCount = 0;
  for (const { id } of expired) {
    const result = await releaseOrder(id, { status: MarketplaceOrderStatus.EXPIRED, reason: "Temporary stock reservation expired." });
    if (result.changed) releasedCount += 1;
  }
  return releasedCount;
}

async function listCustomerOrders(userId) {
  await releaseExpiredReservations();
  const rows = await prisma.marketplaceOrder.findMany({ where: { userId }, include: { sellerOrders: { include: { items: true, events: { orderBy: { createdAt: "asc" } } } }, events: { orderBy: { createdAt: "asc" } } }, orderBy: { createdAt: "desc" }, take: 100 });
  return rows.map(serializeOrder);
}

async function getCustomerOrder(userId, orderId) {
  await releaseExpiredReservations();
  const order = await prisma.marketplaceOrder.findFirst({ where: { id: orderId, userId }, include: { sellerOrders: { include: { items: true, events: { orderBy: { createdAt: "asc" } } } }, events: { orderBy: { createdAt: "asc" } } } });
  return order ? serializeOrder(order) : null;
}

async function listSellerOrders(organizationId) {
  await releaseExpiredReservations();
  const rows = await prisma.sellerOrder.findMany({ where: { organizationId }, include: {
    order: { select: { id: true, status: true, paymentStatus: true, reservationExpiresAt: true, createdAt: true, user: { select: { fullName: true } } } },
    items: true, events: { orderBy: { createdAt: "asc" } },
    settlementEntries: { select: { id: true, amount: true, currency: true, status: true, providerSettlementId: true, updatedAt: true } },
    commissionRefundReversals: { select: { eligibleRefundAmount: true, commissionAmount: true, sellerNetProceedsAmount: true } },
  }, orderBy: { createdAt: "desc" }, take: 100 });
  return rows.map((seller) => {
    const refundTotals = seller.commissionRefundReversals.reduce((sum, reversal) => ({
      eligible: sum.eligible + cents(reversal.eligibleRefundAmount), commission: sum.commission + cents(reversal.commissionAmount),
      sellerNet: sum.sellerNet + cents(reversal.sellerNetProceedsAmount),
    }), { eligible: 0n, commission: 0n, sellerNet: 0n });
    const settlementEntries = seller.settlementEntries.map((entry) => ({ id: entry.id, amount: entry.amount.toFixed(2), currency: entry.currency,
      status: entry.status === "SETTLED" && !entry.providerSettlementId ? "SETTLEMENT_UNVERIFIED" : entry.status,
      providerSettlementId: entry.providerSettlementId, updatedAt: entry.updatedAt }));
    const settlementStatus = !settlementEntries.length ? "NOT_STARTED"
      : settlementEntries.every((entry) => entry.status === "SETTLED") ? "SETTLED"
        : settlementEntries.some((entry) => entry.status === "SETTLEMENT_UNVERIFIED") ? "SETTLEMENT_UNVERIFIED"
          : settlementEntries.every((entry) => entry.status === settlementEntries[0].status) ? settlementEntries[0].status : "IN_PROGRESS";
    return { ...seller, grossEligibleProductSales: seller.sellerTotal.toFixed(2), platformCommission: seller.commissionAmount?.toFixed(2) ?? null,
      platformCommissionReversed: centsText(refundTotals.commission), eligibleRefunds: centsText(refundTotals.eligible),
      netProceedsBeforeProviderCharges: seller.netProceeds == null ? null : centsText(cents(seller.netProceeds) - refundTotals.sellerNet),
      providerFees: null, settlementEntries, settlementStatus };
  });
}

async function cancelCustomerOrder(userId, orderId, reason = "Cancelled by customer.") {
  const order = await prisma.marketplaceOrder.findFirst({ where: { id: orderId, userId }, select: { id: true } });
  if (!order) return { missing: true };
  const result = await releaseOrder(order.id, { actorUserId: userId, reason });
  return result.changed ? { cancelled: true } : { conflict: true };
}

async function cancelSellerOrder(userId, organizationId, sellerOrderId, reason = "Cancelled by seller before payment.") {
  const sellerOrder = await prisma.sellerOrder.findFirst({ where: { id: sellerOrderId, organizationId }, select: { id: true, orderId: true } });
  if (!sellerOrder) return { missing: true };
  const result = await releaseOrder(sellerOrder.orderId, { actorUserId: userId, sellerOrderId: sellerOrder.id, reason });
  return result.changed ? { cancelled: true } : { conflict: true };
}

function startReservationExpiryWorker(intervalMs = 60000) {
  const timer = setInterval(() => releaseExpiredReservations().catch((error) => console.error("Marketplace reservation expiry failed.", error?.code || "unknown")), intervalMs);
  timer.unref();
  return timer;
}

module.exports = { MarketplaceError, getCart, addCartItem, setCartQuantity, removeCartItem, createCheckout, listCustomerOrders, getCustomerOrder,
  listSellerOrders, cancelCustomerOrder, cancelSellerOrder, releaseOrder, releaseExpiredReservations, startReservationExpiryWorker, RESERVATION_TTL_MS };
