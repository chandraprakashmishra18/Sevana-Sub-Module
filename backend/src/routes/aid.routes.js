const express = require("express");
const { requireAuth, requireOrganizationContext, ORGANIZATION_MANAGER_ROLES } = require("../middleware/auth.middleware");
const controller = require("../controllers/aid.controller");
const router = express.Router();

router.post("/", requireAuth, controller.submit);
router.get("/mine", requireAuth, controller.listMine);
router.get("/organization", requireAuth, requireOrganizationContext(ORGANIZATION_MANAGER_ROLES), controller.listOrganization);
router.patch("/:id/review", requireAuth, requireOrganizationContext(ORGANIZATION_MANAGER_ROLES), controller.review);
router.post("/:id/distributions", requireAuth, requireOrganizationContext(ORGANIZATION_MANAGER_ROLES), controller.distribute);
router.get("/:id/distributions", requireAuth, requireOrganizationContext(ORGANIZATION_MANAGER_ROLES), controller.history);

module.exports = router;
