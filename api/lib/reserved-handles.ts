// Reserved handles that cannot be used as public usernames.
// Shared between the DB CHECK constraint (via migration) and server-side validation.
// Keep in sync with the reserved-handle list used by isReservedHandle() in user-sharing.ts.

export const RESERVED_HANDLES = [
  'admin', 'api', 'settings', 'login', 'signup', 'signin', 'register',
  'logout', 'support', 'about', 'privacy', 'terms', 'dashboard',
  'u', 'a', 'artist', 'www', 'mail', 'ftp', 'root', 'help', 'docs',
  'status', 'blog',
  // Handles that read as Unstream itself speaking. A public list at /u/unstream or /u/security
  // would look official to whoever was sent the link.
  'unstream', 'official', 'staff', 'team', 'security', 'billing', 'moderator', 'abuse',
  'postmaster',
] as const;

export function isReservedHandle(handle: string): boolean {
  return RESERVED_HANDLES.includes(handle as (typeof RESERVED_HANDLES)[number]);
}