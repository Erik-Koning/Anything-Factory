// The HTTP API answers only what came through the CDN, once the site has the secret the CDN sends: anyone else could say
// what address they come from, and get round what's counted by it. In a file of its own, since the site reads its
// settings once.
import assert from "node:assert/strict";
import { test } from "node:test";

const SECRET = "the-secret-only-the-cdn-sends-0123456789";
Object.assign(process.env, {
  ORIGIN_SECRET: SECRET,
  MONGODB_URI: "mongodb://127.0.0.1:1/none",
  BETTER_AUTH_SECRET: "a-secret-for-these-tests-alone-0123456789",
  BETTER_AUTH_URL: "http://localhost:3100",
});

test("a call round the CDN gets nothing, not even what there is", async () => {
  const { handleApi } = await import("../../server/api-v1.ts");
  const call = (path: string, headers: Record<string, string>) =>
    handleApi(new Request(`http://localhost:3100/api/v1/${path}`, { headers }), path.split("/"));
  for (const headers of [{}, { "x-a6g-origin": "guess" }, { "x-a6g-origin": `${SECRET}0` }, { authorization: `Bearer a6gt_${"A".repeat(43)}` }] as Record<
    string,
    string
  >[])
    for (const path of ["openapi.json", "teams", "teams/shop"]) {
      const refused = await call(path, headers);
      assert.deepEqual([refused.status, await refused.text()], [403, "Not here."]);
    }
  const through = { "x-a6g-origin": SECRET };
  assert.equal((await call("openapi.json", through)).status, 200);
  assert.equal((await call("teams", through)).status, 401, "and then it asks for a token");
});
