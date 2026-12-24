// People's names and addresses, by their account's id: the organisation's pages show them, and the organisation itself
// keeps only the ids (lib/tasks/organisation.ts). And an account for someone new, with a sign-in link by email.
import { accessOf, type Viewer } from "./access.ts";
import { auth, isAdminRole } from "./auth.ts";
import type { Organisation } from "./organisations.ts";
import { memberships } from "./people.ts";
import { BY_DIRECTORY } from "./sign-on.ts";

export interface Account {
  id: string;
  name: string;
  email: string;
  admin: boolean;
  banned: boolean;
  // Banned by their organisation's directory: they left it (sign-on.ts), and it can bring them back.
  left: boolean;
}
type Row = { id: string; name: string; email: string; role?: string | null; banned?: boolean | null; banReason?: string | null };
const accountOf = (user: Row): Account => ({
  id: user.id,
  name: user.name,
  email: user.email,
  admin: isAdminRole(user.role),
  banned: user.banned === true,
  left: user.banned === true && user.banReason === BY_DIRECTORY,
});

export async function accountsOf(ids: readonly string[]): Promise<Map<string, Account>> {
  const context = await auth().$context;
  const found = await Promise.all([...new Set(ids)].map((id) => context.internalAdapter.findUserById(id) as Promise<Row | null>));
  return new Map(found.flatMap((user) => (user ? [[user.id, accountOf(user)] as const] : [])));
}

// What the account `id` may do now, as access.ts asks it, signed in fully; null for one that's gone or banned. For
// someone whose earlier yes is acted on while they're away (approvals.ts).
export async function accessOfAccount(id: string, above: readonly Organisation[]): Promise<Viewer | null> {
  const account = (await accountsOf([id])).get(id);
  if (!account || account.banned) return null;
  const rows = await memberships({ userId: id });
  const settled = { secondFactor: true, twoFactor: true, ipConfirmed: true, ipCheck: true, authenticatorDue: false };
  return { userId: id, admin: account.admin, ...settled, ...accessOf(id, rows, above) };
}

// The account at `email`, made when there's none (no password: they sign in by a link, a passkey, or their
// organisation's own sign-in), and whether it's new. For someone who's being given a part here.
export async function accountAt(email: string, name: string): Promise<{ account: Account; made: boolean }> {
  const { internalAdapter } = await auth().$context;
  const known = (await internalAdapter.findUserByEmail(email.toLowerCase()))?.user as Row | undefined;
  if (known) {
    await forgetUnproven(known.id);
    return { account: accountOf(known), made: false };
  }
  const user = (await internalAdapter.createUser(
    { email: email.toLowerCase(), name, emailVerified: false, role: "user" },
    { method: "admin" }
  )) as unknown as Row;
  return { account: accountOf(user), made: true };
}

// An account whose address nobody has confirmed was made by whoever typed it. When it's given a part here, or an
// organisation's word lets its owner in, the password it was made with goes: it may be a stranger's.
export async function forgetUnproven(userId: string): Promise<void> {
  const { internalAdapter } = await auth().$context;
  const user = await internalAdapter.findUserById(userId);
  if (!user || user.emailVerified) return;
  const password = await internalAdapter.findCredentialAccount(userId);
  if (password) await internalAdapter.deleteAccount(password.id);
}
