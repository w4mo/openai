/**
 * Chart colours. Few on purpose: the site is black ink on white, and a figure should read like
 * one in a careful print publication. Every value was checked with the dataviz skill's
 * validator (scripts/validate_palette.js) against the page surface #ffffff:
 *
 *   ink      #191919  one series, and the emphasised mark of an emphasis chart. Contrast 17.4:1.
 *   context  #c8c8c8  the other marks of an emphasis chart ("this model among its siblings").
 *                     1.7:1 by design: those marks are context, every one is labelled and the
 *                     values are in the figure's data table (the method's relief rule).
 *   measures #8f8f8f (input) -> #191919 (output): two measures of one thing, an ordinal ramp
 *                     on one (neutral) hue. `--ordinal`: monotone, adjacent ΔL >= 0.06, light end
 *                     3.23:1. Grey and black stay apart in greyscale print and under every CVD.
 *   series   #2a78d6 (blue), #eb6834 (orange): identity of two overlaid series (two models in
 *                     one price history, two companies on one timeline). Slots 1-2 of the skill's
 *                     validated categorical order, re-run all-pairs on white: lightness band and
 *                     chroma pass, worst CVD ΔE 24.7 (protan), normal-vision ΔE 33.6, both >= 3:1.
 *                     Never more than two overlaid: a third model becomes a small multiple.
 *
 * Text never wears a data colour: labels are ink, axis and secondary text soft (#6b6b6b,
 * 5.3:1). Gridlines are the site's line token, the axis baseline neutral-300.
 */
export const INK = "#191919";
export const SOFT = "#6b6b6b";
export const CONTEXT = "#c8c8c8";
export const GRID = "#ebebeb";
export const AXIS = "#d4d4d4";
export const SURFACE = "#ffffff";

/** Two measures (input, output): ordinal grey -> ink. */
export const MEASURE = { input: "#8f8f8f", output: INK } as const;

/** Identity of up to two overlaid series, fixed order (colour follows the entity's position in the props, never its rank). */
export const SERIES = ["#2a78d6", "#eb6834"] as const;
