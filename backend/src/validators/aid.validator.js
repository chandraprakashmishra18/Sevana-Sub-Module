const { z } = require("zod");

const categories = ["STUDENT_SPONSORSHIP", "MEDICAL_AID", "FOOD_SUPPORT", "CLOTHING_SUPPORT", "EMERGENCY_RELIEF", "EDUCATION", "HEALTH", "OTHER"];
const urgency = ["LOW", "MEDIUM", "HIGH", "CRITICAL"];

const submitAidRequestSchema = z.object({
  organizationId: z.string().uuid(),
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().min(20).max(5000),
  category: z.enum(categories),
  requestedAmount: z.coerce.number().positive().max(100000000).optional(),
  itemDescription: z.string().trim().max(2000).optional(),
  quantity: z.coerce.number().positive().max(1000000).optional(),
  unit: z.string().trim().max(40).optional(),
  urgency: z.enum(urgency).default("MEDIUM"),
}).strict();

const reviewAidRequestSchema = z.object({
  status: z.enum(["UNDER_REVIEW", "APPROVED", "REJECTED"]),
  reviewNotes: z.string().trim().max(2000).optional(),
}).strict();

const distributeAidSchema = z.object({
  amount: z.coerce.number().positive().max(100000000).optional(),
  itemDescription: z.string().trim().max(2000).optional(),
  quantity: z.coerce.number().positive().max(1000000).optional(),
  notes: z.string().trim().max(2000).optional(),
}).strict().refine((data) => data.amount !== undefined || (data.itemDescription && data.quantity !== undefined), {
  message: "Provide an amount or both an item description and quantity.",
});

module.exports = { submitAidRequestSchema, reviewAidRequestSchema, distributeAidSchema };
