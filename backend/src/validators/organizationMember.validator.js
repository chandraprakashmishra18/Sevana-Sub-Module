const { z } = require("zod");

const manageableRoles = ["ADMIN", "COORDINATOR", "MEMBER"];
const inviteOrganizationMemberSchema = z.object({
  email: z.string().trim().email().max(255).transform((email) => email.toLowerCase()),
  role: z.enum(manageableRoles).default("MEMBER"),
}).strict();
const invitationTokenSchema = z.object({ token: z.string().trim().min(40).max(200) }).strict();
const updateOrganizationMemberSchema = z.object({ role: z.enum(manageableRoles) }).strict();

module.exports = { inviteOrganizationMemberSchema, invitationTokenSchema, updateOrganizationMemberSchema };
