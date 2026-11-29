const { z } = require("zod");
const prisma = require("../config/prisma");
const { createProductSchema, updateProductSchema, browseProductQuerySchema } = require("../validators/product.validator");

function parse(schema, value, res) {
  const result = schema.safeParse(value);
  if (!result.success) { res.status(400).json({ success: false, message: "Validation failed.", errors: result.error.issues }); return null; }
  return result.data;
}
function serialize(product) {
  return { ...product, price: product.price.toFixed(2), availableInventory: Math.max(0, product.inventory - (product.reservedInventory || 0)), category: product.category.name, categorySlug: product.category.slug,
    organization: { id: product.organization.id, name: product.organization.name, verificationStatus: product.organization.verificationStatus } };
}
function publicWhere(query) {
  return { isActive: true, organization: { verificationStatus: "VERIFIED" },
    ...(query.category ? { category: { slug: query.category.toLowerCase() } } : {}),
    ...(query.search ? { OR: ["name", "description"].map((field) => ({ [field]: { contains: query.search, mode: "insensitive" } })) } : {}),
  };
}

async function listCategories(_req, res) {
  try {
    const data = await prisma.productCategory.findMany({ where: { isActive: true }, select: { id: true, slug: true, name: true }, orderBy: { name: "asc" } });
    return res.json({ success: true, data });
  } catch (error) { console.error("List marketplace categories failed.", error?.code || "unknown"); return res.status(503).json({ success: false, message: "Unable to retrieve product categories." }); }
}

async function browse(req, res) {
  const query = parse(browseProductQuerySchema, req.query, res); if (!query) return;
  try {
    const where = publicWhere(query);
    const [rows, total] = await Promise.all([
      prisma.product.findMany({ where, include: { category: true, organization: { select: { id: true, name: true, verificationStatus: true } } }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: (query.page - 1) * query.limit, take: query.limit }),
      prisma.product.count({ where }),
    ]);
    return res.json({ success: true, data: rows.map(serialize), pagination: { page: query.page, limit: query.limit, total, pages: Math.ceil(total / query.limit) } });
  } catch (error) { console.error("Browse marketplace products failed.", error?.code || "unknown"); return res.status(503).json({ success: false, message: "Unable to retrieve marketplace products." }); }
}

async function getPublic(req, res) {
  if (!z.string().uuid().safeParse(req.params.id).success) return res.status(404).json({ success: false, message: "Product not found." });
  try {
    const product = await prisma.product.findFirst({ where: { id: req.params.id, isActive: true, organization: { verificationStatus: "VERIFIED" } }, include: { category: true, organization: { select: { id: true, name: true, verificationStatus: true } } } });
    if (!product) return res.status(404).json({ success: false, message: "Product not found." });
    return res.json({ success: true, data: serialize(product) });
  } catch (error) { console.error("Get marketplace product failed.", error?.code || "unknown"); return res.status(503).json({ success: false, message: "Unable to retrieve product." }); }
}

async function listMine(req, res) {
  try {
    const products = await prisma.product.findMany({ where: { organizationId: req.organizationContext.id }, include: { category: true, organization: { select: { id: true, name: true, verificationStatus: true } } }, orderBy: [{ updatedAt: "desc" }, { id: "asc" }] });
    return res.json({ success: true, data: products.map(serialize) });
  } catch (error) { console.error("List organization products failed.", error?.code || "unknown"); return res.status(503).json({ success: false, message: "Unable to retrieve organization products." }); }
}

async function create(req, res) {
  const data = parse(createProductSchema, req.body, res); if (!data) return;
  try {
    const category = await prisma.productCategory.findFirst({ where: { id: data.categoryId, isActive: true }, select: { id: true } });
    if (!category) return res.status(400).json({ success: false, message: "Choose an active product category." });
    const product = await prisma.product.create({ data: { ...data, organizationId: req.organizationContext.id }, include: { category: true, organization: { select: { id: true, name: true, verificationStatus: true } } } });
    return res.status(201).json({ success: true, data: serialize(product) });
  } catch (error) { console.error("Create organization product failed.", error?.code || "unknown"); return res.status(503).json({ success: false, message: "Unable to create product." }); }
}

async function update(req, res) {
  if (!z.string().uuid().safeParse(req.params.id).success) return res.status(404).json({ success: false, message: "Product not found." });
  const data = parse(updateProductSchema, req.body, res); if (!data) return;
  try {
    const current = await prisma.product.findFirst({ where: { id: req.params.id, organizationId: req.organizationContext.id }, select: { id: true } });
    if (!current) return res.status(404).json({ success: false, message: "Product not found in the selected organization." });
    if (data.categoryId) {
      const category = await prisma.productCategory.findFirst({ where: { id: data.categoryId, isActive: true }, select: { id: true } });
      if (!category) return res.status(400).json({ success: false, message: "Choose an active product category." });
    }
    const product = await prisma.product.update({ where: { id: current.id }, data, include: { category: true, organization: { select: { id: true, name: true, verificationStatus: true } } } });
    return res.json({ success: true, data: serialize(product) });
  } catch (error) { console.error("Update organization product failed.", error?.code || "unknown"); return res.status(503).json({ success: false, message: "Unable to update product." }); }
}

async function deactivate(req, res) {
  if (!z.string().uuid().safeParse(req.params.id).success) return res.status(404).json({ success: false, message: "Product not found." });
  try {
    const result = await prisma.product.updateMany({ where: { id: req.params.id, organizationId: req.organizationContext.id }, data: { isActive: false } });
    if (!result.count) return res.status(404).json({ success: false, message: "Product not found in the selected organization." });
    return res.json({ success: true, data: { id: req.params.id, isActive: false } });
  } catch (error) { console.error("Deactivate organization product failed.", error?.code || "unknown"); return res.status(503).json({ success: false, message: "Unable to deactivate product." }); }
}

module.exports = { listCategories, browse, getPublic, listMine, create, update, deactivate };
