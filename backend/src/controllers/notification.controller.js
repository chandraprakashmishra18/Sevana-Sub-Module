const prisma = require("../config/prisma");
const { z } = require("zod");
async function notificationScope(req, res) {
  const organizationId = req.headers["x-organization-id"];
  if (organizationId) {
    if (!z.string().uuid().safeParse(organizationId).success) { res.status(400).json({ success: false, message: "Invalid organization context." }); return null; }
    const membership = await prisma.organizationMember.findUnique({ where: { organizationId_userId: { organizationId, userId: req.user.id } }, select: { organizationId: true } });
    if (!membership) { res.status(403).json({ success: false, message: "You do not belong to the selected organization." }); return null; }
    return { userId: req.user.id, organizationId };
  }
  return { userId: req.user.id, OR: [{ organizationId: null }, { organization: { members: { some: { userId: req.user.id } } } }] };
}
async function list(req, res) {
  try {
    const where = await notificationScope(req, res); if (!where) return;
    const [rows, unreadCount] = await Promise.all([
      prisma.notification.findMany({ where, orderBy: { createdAt: "desc" }, take: 100 }),
      prisma.notification.count({ where: { ...where, isRead: false } }),
    ]);
    return res.json({ success: true, data: rows.map((row) => ({ ...row, read: row.isRead })), unreadCount });
  } catch (error) { console.error("Notifications error:", error); return res.status(500).json({ success: false, message: "Unable to retrieve notifications." }); }
}
async function markRead(req, res) {
  try {
    const scope = await notificationScope(req, res); if (!scope) return;
    const result = await prisma.notification.updateMany({ where: { id: req.params.id, ...scope }, data: { isRead: true } });
    if (!result.count) return res.status(404).json({ success: false, message: "Notification not found." });
    return res.json({ success: true, data: { id: req.params.id, read: true } });
  } catch (error) { console.error("Mark notification read error:", error); return res.status(500).json({ success: false, message: "Unable to update notification." }); }
}
async function markAllRead(req, res) {
  try { const scope = await notificationScope(req, res); if (!scope) return; const result = await prisma.notification.updateMany({ where: { ...scope, isRead: false }, data: { isRead: true } }); return res.json({ success: true, data: { updatedCount: result.count } }); }
  catch (error) { console.error("Mark all notifications read error:", error); return res.status(500).json({ success: false, message: "Unable to update notifications." }); }
}
module.exports = { list, markRead, markAllRead };
