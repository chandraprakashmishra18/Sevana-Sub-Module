const express = require("express");
const { requireAuth, requireOrganizationContext, ORGANIZATION_MANAGER_ROLES } = require("../middleware/auth.middleware");
const controller = require("../controllers/product.controller");
const router = express.Router();

router.get("/categories", controller.listCategories);
router.get("/mine", requireAuth, requireOrganizationContext(ORGANIZATION_MANAGER_ROLES), controller.listMine);
router.post("/", requireAuth, requireOrganizationContext(ORGANIZATION_MANAGER_ROLES), controller.create);
router.get("/", controller.browse);
router.get("/:id", controller.getPublic);
router.patch("/:id", requireAuth, requireOrganizationContext(ORGANIZATION_MANAGER_ROLES), controller.update);
router.delete("/:id", requireAuth, requireOrganizationContext(ORGANIZATION_MANAGER_ROLES), controller.deactivate);

module.exports = router;
