const { z } = require("zod");

const money = z.string().trim().regex(/^\d{1,10}(?:\.\d{1,2})?$/, "Enter an amount with up to two decimal places.")
  .refine((value) => {
    if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(value)) return false;
    const [whole, fractional = ""] = value.split(".");
    return BigInt(whole) * 100n + BigInt(fractional.padEnd(2, "0")) <= 999999999999n;
  }, "Amount exceeds the supported limit.")
  .transform((value) => {
    const [whole, fractional = ""] = value.split(".");
    return `${whole}.${fractional.padEnd(2, "0")}`;
  });

const imagePath = z.string().trim().max(500).regex(/^\/images\/marketplace\/[A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp)$/i, "Use a marketplace image path from the public image catalog.").nullable().optional();
const createProductSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().min(10).max(5000),
  categoryId: z.string().uuid(),
  price: money,
  currency: z.literal("INR").default("INR"),
  inventory: z.coerce.number().int().min(0).max(1000000),
  imagePath,
  isActive: z.boolean().default(true),
}).strict();

const updateProductSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  description: z.string().trim().min(10).max(5000).optional(),
  categoryId: z.string().uuid().optional(),
  price: money.optional(),
  currency: z.literal("INR").optional(),
  inventory: z.coerce.number().int().min(0).max(1000000).optional(),
  imagePath,
  isActive: z.boolean().optional(),
}).strict().refine((data) => Object.keys(data).length > 0, "At least one product field is required.");

const browseProductQuerySchema = z.object({
  category: z.string().trim().max(80).optional(),
  search: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(48).default(16),
});

module.exports = { createProductSchema, updateProductSchema, browseProductQuerySchema };
