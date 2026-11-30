import { z } from "zod";

export const TRANSPORTS = ["none", "walking_bus", "pickup"] as const;
export const PERIODS = ["term", "holidays", "both"] as const;
export const LISTING_TIERS = ["standard", "premium"] as const;
export type Transport = (typeof TRANSPORTS)[number];
export type Period = (typeof PERIODS)[number];
export type ListingTier = (typeof LISTING_TIERS)[number];

/** School years: 0 = Kindergarten ... 12 = Year 12. */
export const YEAR_LEVEL_MIN = 0;
export const YEAR_LEVEL_MAX = 12;

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const registrationDate = z.iso.date()
  .refine((date) => !date.startsWith("0000-"), "Enter a valid registration date.")
  .nullish().transform((date) => date ?? null);
const registrationSchema = z.object({
  opensOn: registrationDate,
  closesOn: registrationDate,
  url: z.string().trim().max(500).pipe(z.httpUrl({ error: "Enter the club’s full registration web address." })),
}).refine(({ opensOn, closesOn }) => !opensOn || !closesOn || opensOn <= closesOn, {
  message: "The closing date must be on or after the opening date.",
  path: ["closesOn"],
}).nullish().transform((v) => v ?? null);

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null));

/** "12 345 678 901" -> "12345678901". Only the 11-digit format is checked. */
export const abnSchema = z
  .string()
  .transform((v) => v.replace(/\s+/g, ""))
  .pipe(z.string().regex(/^\d{11}$/, "An ABN has 11 digits."));

export const sessionInputSchema = z
  .object({
    weekday: z.number().int().min(1).max(7).nullable().optional().transform((v) => v ?? null),
    startTime: z.string().regex(TIME).nullable().optional().transform((v) => v ?? null),
    endTime: z.string().regex(TIME).nullable().optional().transform((v) => v ?? null),
    location: z.string().trim().min(1).max(200),
    period: z.enum(PERIODS),
    transport: z.enum(TRANSPORTS),
    transportNotes: optionalText(500),
  })
  .refine((s) => (s.startTime === null) === (s.endTime === null), {
    message: "Give both a start and an end time, or neither.",
  })
  .refine((s) => s.startTime === null || s.endTime === null || s.startTime < s.endTime, {
    message: "The end time must be after the start time.",
  });

export const listingInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    categoryId: z.number().int().positive().max(2_147_483_647),
    description: z.string().trim().max(4000),
    area: z.string().trim().min(1).max(120),
    contactEmail: optionalText(254),
    contactPhone: optionalText(40),
    website: z
      .string()
      .trim()
      .max(500)
      .regex(/^https?:\/\/\S+$/i, "Use a full web address starting with https://")
      .optional()
      .nullable()
      .or(z.literal(""))
      .transform((v) => (v ? v : null)),
    logoId: z.uuid().nullable().optional().transform((v) => v ?? null),
    logoMediaId: z.uuid().nullable().optional().transform((v) => v ?? null),
    bannerMediaId: z.uuid().nullable().optional().transform((v) => v ?? null),
    tileMediaId: z.uuid().nullable().optional().transform((v) => v ?? null),
    abn: abnSchema.nullable().optional().or(z.literal("")).transform((v) => (v ? v : null)),
    notForProfit: z.boolean(),
    tier: z.enum(LISTING_TIERS),
    yearMin: z.number().int().min(YEAR_LEVEL_MIN).max(YEAR_LEVEL_MAX),
    yearMax: z.number().int().min(YEAR_LEVEL_MIN).max(YEAR_LEVEL_MAX),
    wwccConditionAccepted: z.literal(true, {
      error: "Accept the Working With Children Check condition to list.",
    }),
    byAppointment: z.boolean(),
    registration: registrationSchema,
    sessions: z.array(sessionInputSchema).max(20).default([]),
  })
  .refine((l) => l.yearMin <= l.yearMax, { message: "The year range is back to front.", path: ["yearMax"] })
  .refine((l) => l.notForProfit || l.abn !== null, { message: "Businesses must show an ABN.", path: ["abn"] })
  .refine((l) => l.registration !== null || l.sessions.length > 0, {
    message: "Add at least one session.", path: ["sessions"],
  })
  .refine(
    (l) => l.byAppointment || l.sessions.every((s) => s.weekday !== null && s.startTime !== null),
    { message: "Each session needs a day and times unless the listing is by appointment.", path: ["sessions"] },
  );

export type ListingInput = z.output<typeof listingInputSchema>;
export type SessionInput = z.output<typeof sessionInputSchema>;

/**
 * Admin schema: allows preserving unstated (null) year levels, unstated
 * session periods, and absent ABNs on legacy/seeded listings while still
 * validating any values that are provided.
 */
export const adminSessionInputSchema = z
  .object({
    weekday: z.number().int().min(1).max(7).nullable().optional().transform((v) => v ?? null),
    startTime: z.string().regex(TIME).nullable().optional().transform((v) => v ?? null),
    endTime: z.string().regex(TIME).nullable().optional().transform((v) => v ?? null),
    location: z.string().trim().min(1).max(200),
    period: z.enum(PERIODS).nullable().optional().transform((v) => v ?? null),
    transport: z.enum(TRANSPORTS),
    transportNotes: optionalText(500),
  })
  .refine((s) => (s.startTime === null) === (s.endTime === null), {
    message: "Give both a start and an end time, or neither.",
  })
  .refine((s) => s.startTime === null || s.endTime === null || s.startTime < s.endTime, {
    message: "The end time must be after the start time.",
  });

export const adminListingInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    categoryId: z.number().int().positive().max(2_147_483_647),
    description: z.string().trim().max(4000),
    area: z.string().trim().min(1).max(120),
    contactEmail: optionalText(254),
    contactPhone: optionalText(40),
    website: z
      .string()
      .trim()
      .max(500)
      .regex(/^https?:\/\/\S+$/i, "Use a full web address starting with https://")
      .optional()
      .nullable()
      .or(z.literal(""))
      .transform((v) => (v ? v : null)),
    logoId: z.uuid().nullable().optional().transform((v) => v ?? null),
    logoMediaId: z.uuid().nullable().optional().transform((v) => v ?? null),
    bannerMediaId: z.uuid().nullable().optional().transform((v) => v ?? null),
    tileMediaId: z.uuid().nullable().optional().transform((v) => v ?? null),
    abn: abnSchema.nullable().optional().or(z.literal("")).transform((v) => (v ? v : null)),
    notForProfit: z.boolean(),
    tier: z.enum(LISTING_TIERS).optional().default("standard"),
    yearMin: z.number().int().min(YEAR_LEVEL_MIN).max(YEAR_LEVEL_MAX).nullable().optional().transform((v) => v ?? null),
    yearMax: z.number().int().min(YEAR_LEVEL_MIN).max(YEAR_LEVEL_MAX).nullable().optional().transform((v) => v ?? null),
    wwccConditionAccepted: z.boolean().optional().default(true),
    byAppointment: z.boolean(),
    registration: registrationSchema,
    sessions: z.array(adminSessionInputSchema).max(20).default([]),
  })
  .refine((l) => l.registration !== null || l.sessions.length > 0, {
    message: "Add at least one session.", path: ["sessions"],
  })
  .refine((l) => (l.yearMin === null) === (l.yearMax === null), {
    message: "Set both youngest and oldest year, or leave both blank.",
    path: ["yearMax"],
  })
  .refine((l) => l.yearMin === null || l.yearMax === null || l.yearMin <= l.yearMax, {
    message: "The year range is back to front.",
    path: ["yearMax"],
  });

export type AdminListingInput = z.output<typeof adminListingInputSchema>;
