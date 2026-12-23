import path from "node:path";
import { SMOKE_ORIGIN } from "../support/ports.mjs";
import { discoverPages } from "../support/site";

/** Origin of the smoke suite's static server (TEST_PORT, default 4310). */
export const ORIGIN = SMOKE_ORIGIN;
export const OUT_DIR = path.resolve(import.meta.dirname, "../../out");
/** Every public page of the real export (404 excluded). */
export const PAGES = discoverPages(OUT_DIR);
