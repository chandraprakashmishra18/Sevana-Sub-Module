const { z } = require("zod");
const orders = require("../services/marketplaceOrders");
const schemas = require("../validators/marketplaceOrder.validator");
const { ORGANIZATION_MANAGER_ROLES } = require("../middleware/auth.middleware");

function parse(schema, value, res) { const result = schema.safeParse(value); if (!result.success) { res.status(400).json({ success: false, message: "Validation failed." }); return null; } return result.data; }
function fail(res, error) {
  if (error?.code === "P2034" || (error?.code === "P2010" && error?.meta?.code === "40001")) return res.status(409).json({ success: false, message: "The inventory changed during checkout. Please review your cart and try again." });
  const status = ({ CART_EMPTY: 400, PRODUCT_UNAVAILABLE: 409, INSUFFICIENT_STOCK: 409, QUANTITY_LIMIT: 400, ORDER_TOTAL_LIMIT: 400, CART_ITEM_NOT_FOUND: 404 })[error.code];
  if (status) return res.status(status).json({ success: false, message: error.message });
  console.error("Marketplace order request failed.", error?.code || "unknown");
  return res.status(503).json({ success: false, message: "Unable to process marketplace order request." });
}
const withExpiry = (handler) => async (req, res) => { try { await orders.releaseExpiredReservations(); return await handler(req, res); } catch (error) { return fail(res, error); } };

exports.getCart = withExpiry(async (req, res) => res.json({ success: true, data: await orders.getCart(req.user.id) }));
exports.addCartItem = withExpiry(async (req, res) => { const data = parse(schemas.cartAddSchema, req.body, res); if (!data) return; await orders.addCartItem(req.user.id, data.productId, data.quantity); return res.status(201).json({ success: true, data: await orders.getCart(req.user.id) }); });
exports.setCartItem = withExpiry(async (req, res) => { const params = parse(schemas.cartItemParamsSchema, req.params, res); const data = parse(schemas.cartQuantitySchema, req.body, res); if (!params || !data) return; await orders.setCartQuantity(req.user.id, params.productId, data.quantity); return res.json({ success: true, data: await orders.getCart(req.user.id) }); });
exports.removeCartItem = withExpiry(async (req, res) => { const params = parse(schemas.cartItemParamsSchema, req.params, res); if (!params) return; await orders.removeCartItem(req.user.id, params.productId); return res.json({ success: true, data: await orders.getCart(req.user.id) }); });
exports.checkout = withExpiry(async (req, res) => { const key = parse(schemas.checkoutKeySchema, req.get("Idempotency-Key"), res); if (!key) return; const result = await orders.createCheckout(req.user.id, key); return res.status(result.replayed ? 200 : 201).json({ success: true, data: result.order, replayed: result.replayed }); });
exports.listCustomerOrders = withExpiry(async (req, res) => res.json({ success: true, data: await orders.listCustomerOrders(req.user.id) }));
exports.getCustomerOrder = withExpiry(async (req, res) => { if (!z.string().uuid().safeParse(req.params.id).success) return res.status(404).json({ success: false, message: "Order not found." }); const data = await orders.getCustomerOrder(req.user.id, req.params.id); return data ? res.json({ success: true, data }) : res.status(404).json({ success: false, message: "Order not found." }); });
exports.cancelCustomerOrder = withExpiry(async (req, res) => { if (!z.string().uuid().safeParse(req.params.id).success) return res.status(404).json({ success: false, message: "Order not found." }); const result = await orders.cancelCustomerOrder(req.user.id, req.params.id); if (result.missing) return res.status(404).json({ success: false, message: "Order not found." }); return result.conflict ? res.status(409).json({ success: false, message: "Order is no longer awaiting payment." }) : res.json({ success: true, data: { status: "CANCELLED" } }); });
exports.listSellerOrders = withExpiry(async (req, res) => res.json({ success: true, data: await orders.listSellerOrders(req.organizationContext.id) }));
exports.updateSellerStatus = withExpiry(async (req, res) => { const params = z.string().uuid().safeParse(req.params.id); const data = parse(schemas.sellerOrderStatusSchema, req.body, res); if (!params.success) return res.status(404).json({ success: false, message: "Seller order not found." }); if (!data) return; if (data.status !== "CANCELLED") return res.status(409).json({ success: false, message: "Fulfillment is unavailable until payment processing is integrated." }); const result = await orders.cancelSellerOrder(req.user.id, req.organizationContext.id, params.data); if (result.missing) return res.status(404).json({ success: false, message: "Seller order not found." }); return result.conflict ? res.status(409).json({ success: false, message: "Order is no longer awaiting payment." }) : res.json({ success: true, data: { status: "CANCELLED" } }); });
