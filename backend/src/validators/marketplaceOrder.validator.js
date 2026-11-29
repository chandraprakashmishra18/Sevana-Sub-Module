const { z } = require("zod");

const productId = z.string().uuid();
const cartAddSchema = z.object({ productId, quantity: z.coerce.number().int().min(1).max(100) }).strict();
const cartQuantitySchema = z.object({ quantity: z.coerce.number().int().min(1).max(100) }).strict();
const cartItemParamsSchema = z.object({ productId });
const checkoutKeySchema = z.string().uuid();
const sellerOrderStatusSchema = z.object({ status: z.string().trim().max(40) }).strict();

module.exports = { cartAddSchema, cartQuantitySchema, cartItemParamsSchema, checkoutKeySchema, sellerOrderStatusSchema };
