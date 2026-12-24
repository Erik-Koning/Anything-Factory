// Keeps the secret an organisation's identity provider gave us sealed where it's stored. Better Auth's SSO add-on keeps
// the provider's settings, its client's secret among them, as text in `ssoProvider`; this says of that one field, in the
// words any add-on has for its own, how it's written and read. The key is the site's own secret: a copy of the database
// alone doesn't open it. With a new BETTER_AUTH_SECRET each provider has to be set up again.
import type { BetterAuthPlugin } from "better-auth";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";

const SEALED = "sealed:";
export function sealedProvider(secret: string): BetterAuthPlugin {
  const input = async (value: unknown): Promise<string | null | undefined> =>
    typeof value === "string" && !value.startsWith(SEALED)
      ? `${SEALED}${await symmetricEncrypt({ key: secret, data: value })}`
      : (value as string | null | undefined);
  // One written before this was, as it is.
  const output = async (value: unknown): Promise<string | null | undefined> =>
    typeof value === "string" && value.startsWith(SEALED)
      ? await symmetricDecrypt({ key: secret, data: value.slice(SEALED.length) })
      : (value as string | null | undefined);
  return {
    id: "sealed-provider",
    schema: { ssoProvider: { fields: { oidcConfig: { type: "string", required: false, transform: { input, output } } } } },
  } as BetterAuthPlugin;
}
