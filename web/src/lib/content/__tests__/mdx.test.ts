import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compileMdx } from "../mdx";
import { analyzeMdx, isSafeUrl } from "../mdx-safety";
import { PostBody } from "../post-body";

const messages = (body: string) => analyzeMdx(body).issues.map((i) => i.message);

describe("MDX safety gate", () => {
  it("accepts plain markdown, GFM, comments and allowlisted components with literal props", () => {
    const body = [
      "Text with **bold** and a [link](https://a.test) and [internal](/blog/x/).",
      "",
      "{/* an MDX comment is inert */}",
      "",
      "| a | b |",
      "| - | - |",
      "| 1 | 2 |",
      "",
      '<KeyTakeaways title="Short" items={["one", "two"]} count={2} meta={{ a: -1, b: true, c: null }} />',
      "",
      "H<sub>2</sub>O and <kbd>Ctrl</kbd>",
    ].join("\n");
    expect(messages(body)).toEqual([]);
    expect(analyzeMdx(body).componentsUsed).toEqual(["KeyTakeaways"]);
  });

  it("rejects import statements", () => {
    expect(messages('import x from "fs"\n\nHello')).toEqual([expect.stringMatching(/import.*not allowed/)]);
  });

  it("rejects export statements", () => {
    expect(messages("export const a = 1\n\nHello")).toEqual([expect.stringMatching(/export.*not allowed/)]);
  });

  it("rejects JS expressions in text and blocks", () => {
    expect(messages("Leak: {process.env.SECRET}")).toEqual([expect.stringMatching(/expressions are not allowed/)]);
    expect(messages("{(() => { throw 1 })()}")).toEqual([expect.stringMatching(/expressions are not allowed/)]);
  });

  it("rejects non-allowlisted elements", () => {
    expect(messages("<script>alert(1)</script>")[0]).toMatch(/<script> is not allowed/);
    expect(messages('<iframe src="https://x.test" />')[0]).toMatch(/<iframe> is not allowed/);
    expect(messages("<Evil />")[0]).toMatch(/<Evil> is not allowed/);
    expect(messages("<a href=\"https://x.test\">x</a>")[0]).toMatch(/<a> is not allowed/);
  });

  it("rejects expression props, spreads, handlers and style", () => {
    expect(messages("<Callout title={process.env.X} />")[0]).toMatch(/JSON-like literal/);
    expect(messages("<Callout title={`a${1}`} />")[0]).toMatch(/JSON-like literal/);
    expect(messages("<Callout items={[foo()]} />")[0]).toMatch(/JSON-like literal/);
    expect(messages("<Callout {...props} />")[0]).toMatch(/spread/);
    expect(messages('<Callout onClick="alert(1)" />')[0]).toMatch(/onClick/);
    expect(messages("<Callout style={{ color: 'red' }} />")[0]).toMatch(/style/);
    expect(messages('<Callout dangerouslySetInnerHTML={{ __html: "x" }} />')[0]).toMatch(/dangerouslySetInnerHTML/);
  });

  it("rejects unsafe URLs", () => {
    expect(messages("[x](javascript:alert(1))")[0]).toMatch(/unsafe URL/);
    expect(messages("![x](data:image/svg+xml;base64,AAAA)")[0]).toMatch(/unsafe URL/);
    expect(isSafeUrl("java\tscript:alert(1)")).toBe(false);
    expect(isSafeUrl("mailto:a@b.test")).toBe(true);
    expect(isSafeUrl("#section")).toBe(true);
  });

  it("rejects h1 in the body", () => {
    expect(messages("# Title")[0]).toMatch(/h1/);
  });

  it("reports syntax errors with a hint and a line number", () => {
    const issues = analyzeMdx("ok\n\nprice < 5 and {unclosed").issues;
    expect(issues).toHaveLength(1);
    expect(issues[0].line).toBeGreaterThan(0);
    expect(issues[0].message).toMatch(/MDX syntax error[\s\S]*escape/);
  });

  it("counts words of the visible text only", () => {
    expect(analyzeMdx("One two `three`.\n\n## Four five\n\n- six\n").wordCount).toBe(6);
  });
});

describe("compileMdx / PostBody", () => {
  const render = async (body: string, components = {}, lang: "en" | "tr" = "en") => {
    const Content = await compileMdx(body, lang);
    return renderToStaticMarkup(createElement(Content, { components }));
  };

  it("renders GFM tables, footnotes, heading ids and external link rel", async () => {
    const html = await render(
      [
        "## Price table",
        "",
        "### Sub heading",
        "",
        "| Model | Input |",
        "| --- | ---: |",
        "| A | 1.00 |",
        "",
        "A claim.[^1] See [docs](https://docs.test/x) and [home](/about/).",
        "",
        "[^1]: The footnote.",
      ].join("\n"),
    );
    expect(html).toContain('<h2 id="price-table">');
    expect(html).toContain('<h3 id="sub-heading">');
    expect(html).toMatch(/<table>[\s\S]*<td data-align="right">1\.00<\/td>/);
    expect(html).not.toContain("style=");
    expect(html).toContain('data-footnotes="true"');
    expect(html).toContain("The footnote.");
    expect(html).toContain('<a href="https://docs.test/x" rel="noopener noreferrer">');
    expect(html).toContain('<a href="/about/">home</a>');
    expect(html).not.toContain("nofollow");
  });

  it("localizes the footnote label and keeps Turkish heading ids stable", async () => {
    const html = await render("## Fiyat tablosu nasıl okunur?\n\nMetin.[^a]\n\n[^a]: Not.", {}, "tr");
    expect(html).toContain('id="fiyat-tablosu-nasıl-okunur"');
    expect(html).toContain("Dipnotlar");
  });

  it("uses the caller's component map", async () => {
    const html = await render("## Hi\n\n<Callout>Note</Callout>", {
      h2: (p: ComponentProps<"h2">) => createElement("h2", { ...p, className: "custom" }),
      Callout: (p: { children?: unknown }) => createElement("aside", null, p.children as string),
    });
    expect(html).toContain('<h2 id="hi" class="custom">');
    expect(html).toContain("<aside>Note</aside>");
  });

  it("refuses to compile unsafe MDX (import/export/expression)", async () => {
    await expect(compileMdx('import fs from "node:fs"\n\nx', "en")).rejects.toThrow(/import/);
    await expect(compileMdx("export const x = 1", "en")).rejects.toThrow(/export/);
    await expect(compileMdx("{process.env.HOME}", "en")).rejects.toThrow(/expressions/);
  });

  it("PostBody renders and requires used components to be supplied", async () => {
    const post = { body: "<KeyTakeaways>One</KeyTakeaways>", lang: "en" as const, filePath: "x.mdx", componentsUsed: ["KeyTakeaways"] };
    await expect(PostBody({ post })).rejects.toThrow(/KeyTakeaways/);
    const el = await PostBody({
      post,
      components: { KeyTakeaways: (p: { children?: unknown }) => createElement("div", { className: "kt" }, p.children as string) },
    });
    expect(renderToStaticMarkup(el)).toBe('<div class="kt">One</div>');
  });
});
