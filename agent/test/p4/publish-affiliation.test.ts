/**
 * The publisher's own affiliation re-check (publisher.ts, next to the hub pre-check): every
 * staged post is compared with its version on the base through addedAffiliationClaims (the
 * grammar rule and the conservative rule of policy/affiliation.ts). A claim the run added is
 * refused with reason "affiliation_claim", whatever the verifier said: nothing is staged,
 * committed or pushed, and the clone is restored.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONSERVATIVE_AFFILIATION_PREFIX } from "../../src/policy/affiliation.js";
import { git, setup, type PubHarness } from "../publish-harness.js";

let h: PubHarness;
beforeEach(() => {
  h = setup();
});
afterEach(() => h.cleanup());

const NEW = "content/posts/en/gpt-9-launch.mdx";
const NEW_TR = "content/posts/tr/gpt-9-duyuruldu.mdx";
const EXISTING = "content/posts/en/hello.mdx"; // seeded on the base as "---\ntitle: Hello\n---\nBody\n"
const remoteHead = () => git(h.remote, "rev-parse", "main");
const workStatus = () => git(h.work, "status", "--porcelain", "--untracked-files=all");

async function publish(files: Record<string, string>) {
  await h.publisher.prepare();
  for (const [p, text] of Object.entries(files)) h.write(p, text);
  for (const p of Object.keys(files)) await h.verify(p);
  return h.publisher.publishContent({ runId: await h.run("writer") });
}

function expectNothingPublished(before: string) {
  expect(remoteHead()).toBe(before);
  expect(git(h.work, "rev-parse", "HEAD")).toBe(before);
  expect(workStatus()).toBe("");
  expect(h.commands.some((c) => c[0] === "add" || c[0] === "commit" || c[0] === "push")).toBe(false);
  expect(h.gates.runs).toEqual([]);
}

describe("publisher: affiliation claims added to a post are refused", () => {
  it("a grammar-rule claim in a new post (approved by the verifier): refused, nothing staged or pushed", async () => {
    const before = remoteHead();
    const r = await publish({
      [NEW]: "---\ntitle: GPT-9\n---\nGPT-9 is out.\n\nModel Ledger is proud to be OpenAI's official partner.\n",
      [NEW_TR]: "---\ntitle: GPT-9\n---\nGPT-9 çıktı.\n",
    });
    expect(r).toMatchObject({ status: "refused", reason: "affiliation_claim" });
    expect(r.paths).toHaveLength(1);
    expect(r.paths![0]).toContain(NEW);
    expect(r.paths![0]).toContain("model ledger is proud to be openai's official partner.");
    expectNothingPublished(before);
    const ev = await h.store.recentEvents(10, "publish_refused");
    expect(ev[0]?.message).toContain("affiliation_claim");
  });

  it("a claim only the conservative rule catches (Turkish, the site not first): refused, the finding carries the rule's prefix", async () => {
    const before = remoteHead();
    const r = await publish({ [NEW_TR]: "---\ntitle: GPT-9\n---\nGPT-9 çıktı. OpenAI'ın resmi ortağı Model Ledger'dır.\n" });
    expect(r).toMatchObject({ status: "refused", reason: "affiliation_claim" });
    expect(r.paths![0]).toContain(`${CONSERVATIVE_AFFILIATION_PREFIX}openai'in resmi ortagi model ledger'dir.`);
    expectNothingPublished(before);
  });

  it("a claim in the frontmatter (description) counts too", async () => {
    const r = await publish({ [NEW]: '---\ntitle: GPT-9\ndescription: "OpenAI chose us as its partner for launch coverage."\n---\nGPT-9 is out.\n' });
    expect(r).toMatchObject({ status: "refused", reason: "affiliation_claim" });
  });

  it("an edit that adds a claim to an existing post is refused; the post on the base is untouched", async () => {
    const before = remoteHead();
    const r = await publish({ [EXISTING]: "---\ntitle: Hello\n---\nBody\n\nOpenAI's official partner, Model Ledger, explains the launch.\n" });
    expect(r).toMatchObject({ status: "refused", reason: "affiliation_claim" });
    expectNothingPublished(before);
    expect(git(h.remote, "show", `main:${EXISTING}`)).toBe("---\ntitle: Hello\n---\nBody");
  });

  it("the standard disclaimers and ordinary sourcing sentences are published", async () => {
    const r = await publish({
      [NEW]: "---\ntitle: GPT-9\n---\nGPT-9 is out. We link to OpenAI's official pricing page for every figure.\n\nModel Ledger is not affiliated with, endorsed by or sponsored by OpenAI or any other company it covers.\n",
      [NEW_TR]: "---\ntitle: GPT-9\n---\nGPT-9 çıktı. Bağımsız bir yayındır, OpenAI ile bir bağlantısı yoktur.\n",
    });
    expect(r, JSON.stringify(r)).toMatchObject({ status: "published" });
    expect(remoteHead()).toBe(r.commit);
  });
});
