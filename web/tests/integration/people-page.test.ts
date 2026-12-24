// People leads an admin to organisations before there is one: nothing else on the site does.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { as, closeSite, site, type Site, someone, type Someone } from "../site.ts";

let s: Site;
let op: Someone;
before(async () => {
  s = await site();
  op = await someone("op@host.example", { admin: true });
});
after(closeSite);

test("an admin's People says what an organisation is for, and where to set one up", async () => {
  assert.deepEqual(await s.organisationsNow(), []);
  const people = await import("../../app/admin/people/page.tsx");
  const { renderToReadableStream } = await import("react-dom/server");
  const drawn = await as(op, async () => {
    const stream = await renderToReadableStream(await people.default({ searchParams: Promise.resolve({}) }));
    await stream.allReady;
    return new Response(stream).text();
  });
  assert.match(drawn, /each with its own people and rules\? Put their teams in <a href="\/organisation">an organisation<\/a>/);
});
