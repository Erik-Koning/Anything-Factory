// Setting up an organisation's identity provider, as Better Auth's SSO add-on keeps it (`ssoProvider`). Its own
// endpoints for that aren't served (auth.ts): the organisation's Sign-on page is the one way in, after its checks.
import { X509Certificate } from "node:crypto";
import {
  computeDiscoveryUrl,
  fetchDiscoveryDocument,
  normalizeDiscoveryUrls,
  selectTokenEndpointAuthMethod,
  validateDiscoveryDocument,
} from "@better-auth/sso";
import { Refused } from "../../lib/tasks/model.ts";
import { auth } from "./auth.ts";
import { ensureSignOnIndexes } from "./auth-indexes.ts";
import { config } from "./config.ts";
import { authDb } from "./db.ts";
import { changeSignOn, provenDomains, providerOf, type SignOn, signOnOf } from "./sign-on.ts";

// What to give the provider when it's set up there.
export const ourAddresses = (id: string): { oidc: string; saml: string; entity: string; directory: string } => {
  const base = `${config().baseURL}/api/auth`;
  const provider = providerOf(id);
  return {
    oidc: `${base}/sso/callback/${provider}`,
    saml: `${base}/sso/saml2/sp/acs/${provider}`,
    entity: `${base}/sso/saml2/sp/metadata?providerId=${provider}`,
    directory: `${base}/scim/v2`,
  };
};

export type Asked =
  { kind: "oidc"; issuer: string; clientId: string; clientSecret: string } | { kind: "saml"; issuer: string; entryPoint: string; certificate: string };

// No domain proven yet, no address it may answer for. (The add-on wants a name; .invalid is nobody's.)
const domainsOf = (s: SignOn): string => provenDomains(s).join(",") || "none.invalid";
const where = (id: string) => [{ field: "providerId", value: providerOf(id) }];

// Keeps the provider to the domains the organisation has proven, after each change to them.
export async function syncProvider(id: string): Promise<void> {
  const settings = await signOnOf(id);
  const { adapter } = await auth().$context;
  await adapter.update({
    model: "ssoProvider",
    where: where(id),
    update: { domain: domainsOf(settings), domainVerified: provenDomains(settings).length > 0 },
  });
}

// Sets the provider up, or changes it: what it says about itself is read first, so a wrong address is found now.
export async function setProvider(id: string, asked: Asked, headers: Headers): Promise<void> {
  const settings = await signOnOf(id);
  const at = ourAddresses(id);
  const base = { providerId: providerOf(id), issuer: asked.kind === "oidc" ? asked.issuer : at.entity, domain: domainsOf(settings) };
  const body = asked.kind === "oidc" ? { ...base, oidcConfig: await discovered(asked) } : { ...base, samlConfig: saml(asked, at) };
  await ensureSignOnIndexes(authDb());
  const { adapter } = await auth().$context;
  const before = await adapter.findOne<Record<string, unknown>>({ model: "ssoProvider", where: where(id) });
  if (before) await adapter.delete({ model: "ssoProvider", where: where(id) });
  try {
    await auth().api.registerSSOProvider({ body, headers });
  } catch (error) {
    if (before) await adapter.create({ model: "ssoProvider", data: before, forceAllowId: true });
    throw new Refused(`That didn't set up: ${(error as Error).message}`);
  }
  await changeSignOn(id, (s) => {
    s.provider = { kind: asked.kind, issuer: asked.issuer, at: new Date() };
  });
  await syncProvider(id);
}

export async function removeProvider(id: string): Promise<void> {
  await changeSignOn(id, (s) => {
    s.provider = null;
  });
  const { adapter } = await auth().$context;
  await adapter.delete({ model: "ssoProvider", where: where(id) });
  // Who each person was there: a provider set up again starts afresh, by their addresses.
  await adapter.deleteMany({ model: "account", where: where(id) });
}

const isOwn = (url: string): boolean => config().signOnOrigins.includes(new URL(url).origin);
async function discovered({ issuer, clientId, clientSecret }: Extract<Asked, { kind: "oidc" }>) {
  let address: URL;
  try {
    address = new URL(issuer);
  } catch {
    throw new Refused("The issuer is an address, such as https://login.example.com.");
  }
  if (address.protocol !== "https:" && !isOwn(issuer)) throw new Refused("The issuer's address starts with https://.");
  if (!clientId || !clientSecret) throw new Refused("Give the client's id and secret, as the provider shows them.");
  try {
    const document = await fetchDiscoveryDocument(computeDiscoveryUrl(issuer), 10_000, isOwn);
    validateDiscoveryDocument(document, issuer);
    // Each address is asked again whether it's a public one as it's used (the add-on's own check).
    const found = normalizeDiscoveryUrls(document, issuer, () => true);
    return {
      clientId,
      clientSecret,
      skipDiscovery: true,
      pkce: true,
      scopes: ["openid", "email", "profile"],
      authorizationEndpoint: found.authorization_endpoint,
      tokenEndpoint: found.token_endpoint,
      jwksEndpoint: found.jwks_uri,
      ...(found.userinfo_endpoint ? { userInfoEndpoint: found.userinfo_endpoint } : {}),
      tokenEndpointAuthentication: selectTokenEndpointAuthMethod(found),
    };
  } catch (error) {
    throw new Refused(`The provider at ${address.host} didn't say how to sign in with it: ${(error as Error).message}`);
  }
}

function saml({ issuer, entryPoint, certificate }: Extract<Asked, { kind: "saml" }>, at: { saml: string; entity: string }) {
  if (!issuer) throw new Refused("Give the provider's entity id, as it shows it.");
  if (!/^https:\/\/\S+$/.test(entryPoint) && !(URL.canParse(entryPoint) && isOwn(entryPoint)))
    throw new Refused("The provider's sign-in address starts with https://.");
  let cert: X509Certificate;
  try {
    cert = new X509Certificate(
      certificate.includes("BEGIN CERTIFICATE") ? certificate : `-----BEGIN CERTIFICATE-----\n${certificate}\n-----END CERTIFICATE-----`
    );
  } catch {
    throw new Refused("That isn't a certificate: paste the provider's signing certificate, from BEGIN to END.");
  }
  if (Date.parse(cert.validTo) < Date.now()) throw new Refused(`That certificate ran out on ${cert.validTo}: ask the provider for its current one.`);
  return {
    entryPoint,
    cert: cert.toString(),
    audience: at.entity,
    callbackUrl: `${config().baseURL}/`,
    idpMetadata: { entityID: issuer },
    spMetadata: { entityID: at.entity },
    wantAssertionsSigned: true,
    identifierFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
  };
}
