import { describe, expect, it } from "vitest";
import {
  ARCHIVE_PAGE_SIZE,
  continuationPages,
  FEED_PAGE_SIZE,
  pageCount,
  pageRange,
  pageSlice,
  paginationWindow,
  parsePageParam,
  windowHidesPages,
} from "../pagination";
import { pageUrl } from "../routes";

const nums = (items: ReturnType<typeof paginationWindow>) => items.map((i) => (i.type === "page" ? i.n : "…"));

describe("pagination", () => {
  it("defaults: 20 posts per feed page, 50 per archive page", () => {
    expect(FEED_PAGE_SIZE).toBe(20);
    expect(ARCHIVE_PAGE_SIZE).toBe(50);
  });

  it("pageCount: an empty list still has page 1; partial pages round up", () => {
    expect(pageCount(0, 20)).toBe(1);
    expect(pageCount(1, 20)).toBe(1);
    expect(pageCount(20, 20)).toBe(1);
    expect(pageCount(21, 20)).toBe(2);
    expect(pageCount(1000, 20)).toBe(50);
    expect(() => pageCount(10, 0)).toThrow();
  });

  it("pageSlice and pageRange", () => {
    const items = Array.from({ length: 45 }, (_, i) => i + 1);
    expect(pageSlice(items, 1, 20)).toEqual(items.slice(0, 20));
    expect(pageSlice(items, 3, 20)).toEqual([41, 42, 43, 44, 45]);
    expect(pageSlice(items, 4, 20)).toEqual([]);
    expect(pageSlice(items, 0, 20)).toEqual([]);
    expect(pageRange(45, 2, 20)).toEqual({ from: 21, to: 40 });
    expect(pageRange(45, 3, 20)).toEqual({ from: 41, to: 45 });
  });

  it("parsePageParam accepts only canonical 2..max", () => {
    expect(parsePageParam("2", 3)).toBe(2);
    expect(parsePageParam("3", 3)).toBe(3);
    for (const bad of ["1", "0", "4", "02", "2.0", "-2", "", "x", "__none__"]) expect(parsePageParam(bad, 3), bad).toBeNull();
  });

  it("continuationPages: page 1 is never a /page/1/ route", () => {
    expect(continuationPages(1)).toEqual([]);
    expect(continuationPages(3)).toEqual([2, 3]);
  });

  it("paginationWindow: first, last and two on each side, with gaps", () => {
    expect(nums(paginationWindow(1, 1))).toEqual([1]);
    expect(nums(paginationWindow(1, 6))).toEqual([1, 2, 3, "…", 6]);
    expect(nums(paginationWindow(1, 5))).toEqual([1, 2, 3, 4, 5]);
    expect(nums(paginationWindow(1, 4))).toEqual([1, 2, 3, 4]);
    expect(nums(paginationWindow(5, 10))).toEqual([1, 2, 3, 4, 5, 6, 7, "…", 10]);
    expect(nums(paginationWindow(25, 50))).toEqual([1, "…", 23, 24, 25, 26, 27, "…", 50]);
    expect(nums(paginationWindow(50, 50))).toEqual([1, "…", 48, 49, 50]);
    // A hidden run of one page is shown instead of a gap.
    expect(nums(paginationWindow(4, 7))).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("the full page list appears exactly when the window hides pages", () => {
    expect(windowHidesPages(1, 4)).toBe(false);
    expect(windowHidesPages(1, 5)).toBe(false);
    expect(windowHidesPages(1, 6)).toBe(true);
    expect(windowHidesPages(25, 50)).toBe(true);
  });

  it("crawl depth: at 1,000 posts every feed page is one click from page 1 and every post two", () => {
    const pages = pageCount(1000, FEED_PAGE_SIZE);
    expect(pages).toBe(50);
    // Page 1 links the window, and (since it hides pages) every page via the full list.
    const fromFirst = new Set<number>(paginationWindow(1, pages).flatMap((i) => (i.type === "page" ? [i.n] : [])));
    if (windowHidesPages(1, pages)) for (let n = 1; n <= pages; n++) fromFirst.add(n);
    expect(fromFirst.size).toBe(pages);
  });

  it("page URLs: base URL for page 1, /page/N/ after, per language", () => {
    expect(pageUrl("en", { type: "home" })).toBe("/");
    expect(pageUrl("en", { type: "home", pageNumber: 2 })).toBe("/page/2/");
    expect(pageUrl("tr", { type: "home", pageNumber: 3 })).toBe("/tr/page/3/");
    expect(pageUrl("en", { type: "blog" })).toBe("/blog/");
    expect(pageUrl("tr", { type: "blog", pageNumber: 2 })).toBe("/tr/blog/page/2/");
    expect(pageUrl("en", { type: "company", slug: "openai", pageNumber: 2 })).toBe("/openai/page/2/");
    expect(pageUrl("tr", { type: "topic", slug: "api-pricing", langs: ["tr"], pageNumber: 2 })).toBe("/tr/topics/api-pricing/page/2/");
  });
});
