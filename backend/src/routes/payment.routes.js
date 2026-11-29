const express = require("express");
const { requireAuth, requirePlatformAdmin } = require("../middleware/auth.middleware");
const controller = require("../controllers/payment.controller");
const router = express.Router();
router.post("/donations/:id/session", requireAuth, controller.donationSession);
router.post("/marketplace-orders/:id/session", requireAuth, controller.marketplaceSession);
router.get("/mine", requireAuth, controller.mine);
router.post("/:paymentId/refunds", requireAuth, requirePlatformAdmin, controller.requestRefund);
module.exports = router;
