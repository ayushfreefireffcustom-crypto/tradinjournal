import { z } from 'zod';

/** Worldwide location captured at signup / blocking modal. The modal also sends the
 *  trader's name and phone (E.164); editing the location in Settings sends neither. */
export const updateLocationSchema = z.object({
  country: z.string().trim().length(2).transform(s => s.toUpperCase()),
  city: z.string().trim().min(1).max(120),
  postalCode: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1, 'Add your name').max(80).optional(),
  phone: z.string().trim().regex(/^\+[1-9]\d{6,14}$/, 'Use the international format, like +919876543210').optional(),
});
export type UpdateLocationInput = z.infer<typeof updateLocationSchema>;

export const userLocationDtoSchema = z.object({
  country: z.string().nullable(),
  city: z.string().nullable(),
  postalCode: z.string().nullable(),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  locationUpdatedAt: z.string().nullable(),
  /** Country, city and postal code are all on file. */
  complete: z.boolean(),
  name: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  /** Name and phone are both on file (the first-visit popup asks until they are). */
  contactComplete: z.boolean().optional(),
});
export type UserLocationDto = z.infer<typeof userLocationDtoSchema>;

export const adminGeoPointSchema = z.object({
  country: z.string(),
  city: z.string().nullable(),
  postalCode: z.string().nullable(),
  lat: z.number(),
  lng: z.number(),
  userCount: z.number().int(),
});
export type AdminGeoPointDto = z.infer<typeof adminGeoPointSchema>;

export const adminGeoDtoSchema = z.object({
  points: z.array(adminGeoPointSchema),
  unlocated: z.number().int(),
  totalUsers: z.number().int(),
  locatedUsers: z.number().int(),
});
export type AdminGeoDto = z.infer<typeof adminGeoDtoSchema>;
