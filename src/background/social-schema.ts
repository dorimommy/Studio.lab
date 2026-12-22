import { LIMITS, UUID } from './catalog-schema.ts';

export interface ProfileBadges {
  verified: boolean;
  staff: boolean;
  moderator: boolean;
}

export interface PublicProfile {
  id: string;
  nickname: string;
  handle: string;
  revision: number;
  created_at: string;
  updated_at: string;
  followers: number;
  followingCount: number;
  publications: number;
  following: boolean;
  self: boolean;
  badges: ProfileBadges;
}

export interface ModeratorApplication {
  status: 'pending' | 'approved' | 'rejected';
  message: string;
  submitted_at: string;
  reviewed_at: string | null;
  response: string;
}

export interface MembershipInfo {
  capabilities: { owner: boolean; moderate: boolean };
  verification: { active: boolean; expires_at: string | null; price_usd_month: 1; billing_ready: boolean };
  application: ModeratorApplication | null;
}

export interface ModerationRecord {
  id: string;
  removed: boolean;
  reason: string;
  removed_at: string | null;
  restored_at: string | null;
  can_restore: boolean;
}

export interface SocialItem {
  id: string;
  likes: number;
  liked: boolean;
  saved: boolean;
  author: PublicProfile | null;
}

const PROFILE_KEYS = [
  'id', 'nickname', 'handle', 'revision', 'created_at', 'updated_at',
  'followers', 'followingCount', 'publications', 'following', 'self'
] as const;

function plain(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function exact(value: unknown, keys: readonly string[]): asserts value is Record<string, any> {
  if (!plain(value) || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) {
    throw new Error('Unsupported profile fields.');
  }
}

export function id(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new Error('Choose a valid profile or item.');
  return value.toLowerCase();
}

export function nickname(value: unknown): string {
  if (typeof value !== 'string' || value.length > 60 || /[\u0000-\u001f\u007f@]/.test(value) || !value.trim()) {
    throw new Error('Choose a nickname of 1–60 characters; email addresses are not public nicknames.');
  }
  return value.trim();
}

export function handle(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9_]{2,23}$/.test(value)) {
    throw new Error('Your tag must use 3–24 lowercase letters, numbers or underscores, starting with a letter.');
  }
  return value;
}

export function revision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value >= Number.MAX_SAFE_INTEGER) {
    throw new Error('Reload the profile before saving.');
  }
  return value;
}

export function sanitizeBadges(value: unknown): ProfileBadges {
  exact(value, ['verified', 'staff', 'moderator']);
  for (const flag of Object.values(value)) if (typeof flag !== 'boolean') throw new Error('Invalid profile badge.');
  return { verified: value.verified, staff: value.staff, moderator: value.moderator };
}

export function sanitizeProfile(value: unknown): PublicProfile {
  // Older deployed profile RPCs omit badges; treat them as unbadged.
  exact(value, Object.hasOwn((value as object) || {}, 'badges') ? [...PROFILE_KEYS, 'badges'] : PROFILE_KEYS);
  const profileId = id(value.id);
  const profileNickname = nickname(value.nickname);
  const profileHandle = handle(value.handle);
  const profileRevision = revision(value.revision);
  if (profileRevision < 1 || profileNickname !== value.nickname) throw new Error('Invalid profile record.');
  for (const key of ['created_at', 'updated_at']) {
    if (typeof value[key] !== 'string' || !Number.isFinite(Date.parse(value[key]))) throw new Error('Invalid profile date.');
  }
  for (const key of ['followers', 'followingCount', 'publications']) {
    if (!Number.isSafeInteger(value[key]) || value[key] < 0) throw new Error('Invalid profile count.');
  }
  for (const key of ['following', 'self']) {
    if (typeof value[key] !== 'boolean') throw new Error('Invalid profile relationship.');
  }
  if (value.self && value.following) throw new Error('A profile cannot follow itself.');
  return {
    id: profileId,
    nickname: profileNickname,
    handle: profileHandle,
    revision: profileRevision,
    created_at: value.created_at,
    updated_at: value.updated_at,
    followers: value.followers,
    followingCount: value.followingCount,
    publications: value.publications,
    following: value.following,
    self: value.self,
    badges: value.badges === undefined ? { verified: false, staff: false, moderator: false } : sanitizeBadges(value.badges)
  };
}

function memberText(value: unknown, minimum: number, maximum: number, label: string): string {
  if (typeof value !== 'string' || value.trim() !== value || value.length < minimum || value.length > maximum || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(label + ' must contain ' + minimum + '–' + maximum + ' characters on one line.');
  }
  return value;
}

function memberDate(value: unknown, nullable = false): string | null {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || value.length > 100 || !Number.isFinite(Date.parse(value))) throw new Error('Invalid membership date.');
  return value;
}

export function sanitizeApplication(value: unknown): ModeratorApplication | null {
  if (value === null) return null;
  exact(value, ['status', 'message', 'submitted_at', 'reviewed_at', 'response']);
  if (!['pending', 'approved', 'rejected'].includes(value.status)) throw new Error('Invalid application status.');
  const result: ModeratorApplication = {
    status: value.status,
    message: memberText(value.message, 20, 2000, 'Application'),
    submitted_at: memberDate(value.submitted_at) as string,
    reviewed_at: memberDate(value.reviewed_at, true),
    response: memberText(value.response, 0, 500, 'Response')
  };
  if ((result.status === 'pending') !== (result.reviewed_at === null)) throw new Error('Invalid application review.');
  return result;
}

export function sanitizeMembership(value: unknown): MembershipInfo {
  exact(value, ['capabilities', 'verification', 'application']);
  exact(value.capabilities, ['owner', 'moderate']);
  exact(value.verification, ['active', 'expires_at', 'price_usd_month', 'billing_ready']);
  const { owner, moderate } = value.capabilities;
  const { active, expires_at, price_usd_month, billing_ready } = value.verification;
  if ([owner, moderate, active, billing_ready].some(flag => typeof flag !== 'boolean') || (owner && !moderate) || price_usd_month !== 1) {
    throw new Error('Invalid membership permissions.');
  }
  const expiry = memberDate(expires_at, true);
  if (active && expiry === null) throw new Error('Invalid paid membership.');
  return {
    capabilities: { owner, moderate },
    verification: { active, expires_at: expiry, price_usd_month: 1, billing_ready },
    application: sanitizeApplication(value.application)
  };
}

export function sanitizeModeration(value: unknown): ModerationRecord {
  exact(value, ['id', 'removed', 'reason', 'removed_at', 'restored_at', 'can_restore']);
  if (typeof value.removed !== 'boolean' || typeof value.can_restore !== 'boolean' || (value.can_restore && !value.removed)) {
    throw new Error('Invalid moderation permissions.');
  }
  const result: ModerationRecord = {
    id: id(value.id),
    removed: value.removed,
    reason: memberText(value.reason, value.removed ? 10 : 0, 500, 'Reason'),
    removed_at: memberDate(value.removed_at, true),
    restored_at: memberDate(value.restored_at, true),
    can_restore: value.can_restore
  };
  if (result.removed && result.removed_at === null) throw new Error('Invalid moderation removal.');
  return result;
}

export function sanitizeItem(value: unknown): SocialItem {
  exact(value, ['id', 'likes', 'liked', 'saved', 'author']);
  if (!Number.isSafeInteger(value.likes) || value.likes < 0 || typeof value.liked !== 'boolean' || typeof value.saved !== 'boolean') {
    throw new Error('Invalid item reactions.');
  }
  return {
    id: id(value.id),
    likes: value.likes,
    liked: value.liked,
    saved: value.saved,
    author: value.author === null ? null : sanitizeProfile(value.author)
  };
}

export function ids(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > LIMITS.page) throw new Error('Choose up to 20 items.');
  const values = value.map(id);
  if (new Set(values).size !== values.length) throw new Error('Each item may appear only once.');
  return values;
}

export const applicationMessage = (value: unknown): string => memberText(value, 20, 2000, 'Application');
export const reviewResponse = (value: unknown): string => memberText(value, 0, 500, 'Response');
export const moderationReason = (value: unknown): string => memberText(value, 10, 500, 'Reason');
