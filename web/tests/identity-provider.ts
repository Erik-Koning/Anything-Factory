// A company's identity provider, as the tests run one on this machine: OpenID Connect over HTTP (discovery, a page that
// asks who you are, codes with PKCE, signed id tokens) and SAML answers signed as a real one signs them. It has never
// been a real provider: what those do differently, these tests don't show.
import { execFileSync } from "node:child_process";
import { createHash, createSign, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";

export const CLIENT = { id: "anything-factory", secret: "a-client-secret-for-these-tests-alone" };

export interface Provider {
  issuer: string;
  // What the token endpoint was sent, for a test that asks whether it was sent at all.
  exchanged: number;
  close(): Promise<void>;
}

// Its sign-in page lists `people` by address; choosing one sends the browser back signed in as them.
export async function openidProvider(port: number, people: Record<string, string>): Promise<Provider> {
  const issuer = `http://localhost:${port}`;
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
  const codes = new Map<string, { email: string; challenge: string; redirect: string; nonce: string | null }>();
  const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");
  const tokenFor = (claims: Record<string, unknown>): string => {
    const signed = `${encode({ alg: "RS256", kid: "k1", typ: "JWT" })}.${encode(claims)}`;
    return `${signed}.${sign("sha256", Buffer.from(signed), privateKey).toString("base64url")}`;
  };
  const provider = { issuer, exchanged: 0 } as Provider;
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", issuer);
    const json = (status: number, body: unknown): void => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (url.pathname === "/.well-known/openid-configuration")
      return json(200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/keys`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic"],
        code_challenge_methods_supported: ["S256"],
      });
    if (url.pathname === "/keys") return json(200, { keys: [jwk] });
    if (url.pathname === "/authorize") {
      const q = url.searchParams;
      const as = q.get("as");
      if (!as) {
        response.writeHead(200, { "content-type": "text/html" });
        const links = Object.keys(people).map(
          (email) => `<li><a href="/authorize?${new URLSearchParams([...q, ["as", email]]).toString()}">${email}</a></li>`
        );
        response.end(`<!doctype html><title>Acme sign-in</title><h1>Acme sign-in</h1><ul>${links.join("")}</ul>`);
        return;
      }
      const code = randomBytes(12).toString("hex");
      codes.set(code, { email: as, challenge: q.get("code_challenge") ?? "", redirect: q.get("redirect_uri") ?? "", nonce: q.get("nonce") });
      const back = new URL(q.get("redirect_uri") ?? "");
      back.search = new URLSearchParams({ code, state: q.get("state") ?? "" }).toString();
      response.writeHead(302, { location: back.toString() });
      response.end();
      return;
    }
    if (url.pathname === "/token") {
      let body = "";
      request.on("data", (part: Buffer) => (body += part.toString()));
      request.on("end", () => {
        provider.exchanged += 1;
        const sent = new URLSearchParams(body);
        const code = sent.get("code") ?? "";
        const found = codes.get(code);
        codes.delete(code);
        const basic = `Basic ${Buffer.from(`${CLIENT.id}:${CLIENT.secret}`).toString("base64")}`;
        const proof = createHash("sha256")
          .update(sent.get("code_verifier") ?? "")
          .digest("base64url");
        if (!found || request.headers.authorization !== basic || proof !== found.challenge || sent.get("redirect_uri") !== found.redirect)
          return json(400, { error: "invalid_grant" });
        const now = Math.floor(Date.now() / 1000);
        const claims = {
          iss: issuer,
          aud: CLIENT.id,
          sub: createHash("sha256").update(found.email).digest("hex").slice(0, 24),
          email: found.email,
          name: people[found.email] ?? found.email,
          iat: now,
          exp: now + 300,
          ...(found.nonce ? { nonce: found.nonce } : {}),
        };
        json(200, { access_token: randomBytes(16).toString("hex"), token_type: "Bearer", expires_in: 300, id_token: tokenFor(claims) });
      });
      return;
    }
    json(404, { error: "not_found" });
  });
  await new Promise<void>((up) => server.listen(port, "localhost", up));
  provider.close = () =>
    new Promise((down) => {
      server.close(() => down());
      server.closeAllConnections();
    });
  return provider;
}

// --- SAML -------------------------------------------------------------------------------------------------------------

export interface SamlKeys {
  key: string;
  certificate: string;
}
// A key of the provider's own and its certificate, made for this run (openssl comes with macOS and every CI image).
export function samlKeys(days = 2): SamlKeys {
  const dir = mkdtempSync(join(tmpdir(), "a6g-idp-"));
  try {
    const [key, certificate] = [join(dir, "key.pem"), join(dir, "certificate.pem")];
    execFileSync(
      "openssl",
      ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", certificate, "-days", String(days), "-subj", "/CN=idp.acme.example"],
      { stdio: "ignore" }
    );
    return { key: readFileSync(key, "utf8"), certificate: readFileSync(certificate, "utf8") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// What the site asked the provider: the request's id, and where to answer, from the address it sent the browser to.
export function samlAsk(address: string): { id: string; relayState: string } {
  const url = new URL(address);
  const xml = inflateRawSync(Buffer.from(url.searchParams.get("SAMLRequest") ?? "", "base64")).toString();
  return { id: /\bID="([^"]+)"/.exec(xml)?.[1] ?? "", relayState: url.searchParams.get("RelayState") ?? "" };
}

// The provider's answer, its assertion signed (RSA-SHA256 over exclusive canonical XML, enveloped): written here in the
// canonical form already, so what's signed is the text itself.
export function samlAnswer(
  keys: SamlKeys,
  {
    issuer,
    audience,
    recipient,
    inResponseTo,
    email,
    at = new Date(),
    algorithm = "sha256",
  }: { issuer: string; audience: string; recipient: string; inResponseTo: string; email: string; at?: Date; algorithm?: "sha256" | "sha1" }
): string {
  const [now, later] = [at.toISOString(), new Date(at.getTime() + 5 * 60_000).toISOString()];
  const id = `_${randomBytes(16).toString("hex")}`;
  const open = `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${id}" IssueInstant="${now}" Version="2.0"><saml:Issuer>${issuer}</saml:Issuer>`;
  const rest =
    `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${email}</saml:NameID>` +
    `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData InResponseTo="${inResponseTo}" NotOnOrAfter="${later}" Recipient="${recipient}"></saml:SubjectConfirmationData></saml:SubjectConfirmation></saml:Subject>` +
    `<saml:Conditions NotBefore="${now}" NotOnOrAfter="${later}"><saml:AudienceRestriction><saml:Audience>${audience}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
    `<saml:AuthnStatement AuthnInstant="${now}" SessionIndex="${id}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
    `</saml:Assertion>`;
  const digest = createHash(algorithm)
    .update(open + rest)
    .digest("base64");
  const method =
    algorithm === "sha1"
      ? ["http://www.w3.org/2000/09/xmldsig#rsa-sha1", "http://www.w3.org/2000/09/xmldsig#sha1"]
      : ["http://www.w3.org/2001/04/xmldsig-more#rsa-sha256", "http://www.w3.org/2001/04/xmlenc#sha256"];
  const signedInfo = (namespace: string): string =>
    `<ds:SignedInfo${namespace}><ds:CanonicalizationMethod Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"></ds:CanonicalizationMethod><ds:SignatureMethod Algorithm="${method[0]}"></ds:SignatureMethod>` +
    `<ds:Reference URI="#${id}"><ds:Transforms><ds:Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"></ds:Transform><ds:Transform Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"></ds:Transform></ds:Transforms>` +
    `<ds:DigestMethod Algorithm="${method[1]}"></ds:DigestMethod><ds:DigestValue>${digest}</ds:DigestValue></ds:Reference></ds:SignedInfo>`;
  const ds = ` xmlns:ds="http://www.w3.org/2000/09/xmldsig#"`;
  const value = createSign(`RSA-${algorithm.toUpperCase()}`).update(signedInfo(ds)).sign(keys.key, "base64");
  const certificate = keys.certificate.replace(/-----[A-Z ]+-----|\s+/g, "");
  const signature = `<ds:Signature${ds}>${signedInfo("")}<ds:SignatureValue>${value}</ds:SignatureValue><ds:KeyInfo><ds:X509Data><ds:X509Certificate>${certificate}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></ds:Signature>`;
  const xml =
    `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_${randomBytes(16).toString("hex")}" Version="2.0" IssueInstant="${now}" Destination="${recipient}" InResponseTo="${inResponseTo}">` +
    `<saml:Issuer>${issuer}</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"></samlp:StatusCode></samlp:Status>${open}${signature}${rest}</samlp:Response>`;
  return Buffer.from(xml).toString("base64");
}
