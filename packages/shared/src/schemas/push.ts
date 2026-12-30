import { z } from 'zod';
import { PushPlatform } from '../enums/index.js';

/** Request payload for API-017 POST /push-tokens (docs/03 DB-013, §4). */
export const PushTokenReq = z.object({
  token: z.string().trim().min(10).max(512),
  platform: PushPlatform,
});
export type PushTokenReq = z.infer<typeof PushTokenReq>;
