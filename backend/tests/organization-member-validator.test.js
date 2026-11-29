const assert = require("node:assert/strict");
const { test } = require("node:test");
const { inviteOrganizationMemberSchema, invitationTokenSchema, updateOrganizationMemberSchema } = require("../src/validators/organizationMember.validator");

test("staff invitation email is normalized and role defaults to MEMBER", () => {
  assert.deepEqual(inviteOrganizationMemberSchema.parse({ email: " Staff@Example.Test " }), { email: "staff@example.test", role: "MEMBER" });
});

test("staff invitations and role changes cannot grant OWNER or accept extra client fields", () => {
  assert.equal(inviteOrganizationMemberSchema.safeParse({ email: "staff@example.test", role: "OWNER" }).success, false);
  assert.equal(updateOrganizationMemberSchema.safeParse({ role: "OWNER" }).success, false);
  assert.equal(updateOrganizationMemberSchema.safeParse({ role: "ADMIN", userId: "attacker-id" }).success, false);
});

test("invitation tokens require a bounded nonempty string", () => {
  assert.equal(invitationTokenSchema.safeParse({ token: "synthetic-token-that-is-long-enough-for-validation" }).success, true);
  assert.equal(invitationTokenSchema.safeParse({ token: "short" }).success, false);
});
