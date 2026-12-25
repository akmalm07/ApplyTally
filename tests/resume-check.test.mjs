import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

// The rules are plain functions, bundled here without the extension.
async function load(file) {
  const result = await build({
    entryPoints: [
      new URL(`../extension/src/${file}`, import.meta.url).pathname,
    ].map((path) => path.replace(/^\/([A-Za-z]:)/, "$1")),
    bundle: true,
    format: "esm",
    write: false,
  });
  return import(
    "data:text/javascript;base64," +
      Buffer.from(result.outputFiles[0].contents).toString("base64")
  );
}

const entry = (id, kind, title, detail = "", dates = "") => ({
  id,
  kind,
  source: "manual",
  title,
  organization: "",
  dates,
  detail,
  url: "",
});
const line = (title, bullets = [], stack = "") => ({
  evidenceId: "",
  title,
  organization: "",
  location: "",
  dates: "",
  stack,
  url: "",
  bullets,
});
const resume = (change) => ({
  summary: "",
  education: [],
  skills: [],
  experience: [],
  projects: [],
  leadership: [],
  certifications: [],
  ...change,
});

test("résumé check names, offers and reports missing requirements", async () => {
  const { checkCoverage } = await load("coverage.ts");
  const evidence = [
    entry("a", "experience", "Engineer", "Built REST APIs in C++."),
    entry("b", "project", "Deploy kit", "Runs Kubernetes with Terraform."),
  ];
  const shown = resume({
    experience: [line("Engineer", ["Built REST APIs in C++."])],
    education: [line("B.S. in Biology")],
  });
  const check = (text) =>
    checkCoverage([{ text, importance: "required" }], shown, evidence)[0];
  assert.equal(check("REST API design").status, "named");
  assert.equal(check("Bachelor's degree").status, "named");
  assert.equal(check("Master's degree in statistics").status, "missing");
  // C is a different language from C++.
  assert.equal(check("Expert C programming").status, "missing");
  assert.equal(check("Active RN license").status, "missing");
  const offered = check("Kubernetes in production");
  assert.equal(offered.status, "available");
  assert.equal(offered.entry.id, "b");
  // An entry matched by meaning is suggested, never reported as missing.
  const [related] = checkCoverage(
    [{ text: "Event-driven architecture", importance: "required" }],
    shown,
    evidence,
    [evidence[1]],
  );
  assert.equal(related.status, "related");
  assert.equal(related.entry.id, "b");
  // A number of years is never confirmed from wording.
  assert.equal(check("5+ years of REST APIs").amount, true);
  assert.equal(check("REST APIs").amount, false);
});

test("starting selection keeps recent work when few entries match", async () => {
  const { newestFirst, startingSelection } = await load("selection.ts");
  const evidence = [
    entry("edu", "education", "Degree"),
    entry("old", "experience", "Old job", "", "2010 - 2012"),
    entry("now", "experience", "Current job", "", "Mar 2021 – Present"),
    entry("mid", "experience", "Middle job", "", "2013–2020"),
    entry("skill", "skill", "Go"),
  ];
  assert.deepEqual(startingSelection(["edu"], evidence), [
    "edu",
    "now",
    "mid",
    "skill",
    "old",
  ]);
  const six = ["1", "2", "3", "4", "5", "6"].map((id) =>
    entry(id, "project", id),
  );
  assert.equal(
    startingSelection(["1", "2", "3", "4", "5", "6"], six).length,
    5,
  );
  assert.deepEqual(
    newestFirst([...evidence]).map(({ id }) => id),
    ["now", "mid", "old", "edu", "skill"],
  );
});
