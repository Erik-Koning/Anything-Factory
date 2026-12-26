import "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, test } from "node:test";
import { formerNames, isThisMachine, MACHINE_FILE, MACHINE_UID, machineId, machineName, savedMachineName, saveMachineName } from "../lib/machine.ts";
import { teamsDir } from "../lib/paths.ts";

const file = (): Record<string, unknown> => JSON.parse(readFileSync(MACHINE_FILE, "utf8")) as Record<string, unknown>;
const runsATeam = (): void => {
  mkdirSync(teamsDir, { recursive: true });
  writeFileSync(join(teamsDir, "shop.json"), "{}");
};

describe("this machine", () => {
  beforeEach(() => writeFileSync(MACHINE_FILE, "{}"));
  test("has an id that stays through a rename, beside a name saved before there were ids", () => {
    writeFileSync(MACHINE_FILE, JSON.stringify({ name: "studio" }));
    const id = machineId();
    assert.match(id, MACHINE_UID);
    assert.equal(savedMachineName(), "studio");
    saveMachineName("attic");
    assert.equal(machineId(), id);
    assert.equal(machineName(), "attic");
  });

  test("with no team, a name leaves nothing behind", () => {
    saveMachineName("studio");
    saveMachineName("attic");
    assert.deepEqual(formerNames(), []);
    assert.equal(isThisMachine("studio"), false);
  });

  test("with a team, it still answers to the names it had, the host's too", () => {
    runsATeam();
    const host = machineName();
    saveMachineName("studio");
    saveMachineName("attic");
    assert.deepEqual(formerNames(), ["studio", host]);
    for (const name of ["attic", "studio", host]) assert.equal(isThisMachine(name), true, name);
    for (const name of ["cellar", "", null, undefined]) assert.equal(isThisMachine(name), false);
    // Back to one it had: that one is its name again, and no longer a former one.
    saveMachineName("studio");
    assert.deepEqual(formerNames(), ["attic", host]);
  });

  test("a file somebody broke gives the host's name, and is mended by the next write", () => {
    writeFileSync(MACHINE_FILE, "not json");
    assert.equal(savedMachineName(), null);
    machineId();
    assert.match(String(file()["id"]), MACHINE_UID);
  });
});
