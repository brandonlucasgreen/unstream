// Whether the account behind a token has been deleted since the token was issued.
//
// Asked by the endpoint wrapper only after a request has already failed, so it costs nothing on
// the way everything normally goes. The auth server is the only thing that knows: a deleted
// account's token still verifies locally until it expires.

import { getClient } from './db';

/** True only when the auth server says there is no such user. "Couldn't ask" is not "gone". */
export async function accountIsGone(userId: string): Promise<boolean> {
  try {
    const client = getClient();
    if (!client) return false;
    const { error } = await client.auth.admin.getUserById(userId);
    return error?.status === 404 || error?.code === 'user_not_found';
  } catch {
    return false;
  }
}
