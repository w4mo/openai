/**
 * Per-language tuning data for the quality gate. Edit `en.ts` / `tr.ts` to tune
 * the lists; no rule code needs to change.
 *
 * Pattern syntax: plain regular-expression sources matched case-insensitively
 * (Unicode) against lowercased text. A word boundary is added in front and
 * behind automatically; end a pattern with `*` to allow any word ending
 * (a stem, useful for Turkish suffixes: "kazanan*" matches "kazananı").
 */
export interface TellPattern {
  pattern: string;
  /** What it is, for the message. */
  label: string;
  /** "start": only counts at the start of a paragraph, heading or sentence (openers/closers). */
  anchor?: "start";
}

export interface LangData {
  /** Frequent function words, used to guess the language of a text. Lowercase. */
  functionWords: string[];
  /** Stock phrases and filler that mark unedited LLM output. */
  tells: TellPattern[];
  /** Question headings that are rhetorical hooks ("Ready to dive in?"), not answerable questions. */
  rhetoricalHeadings: string[];
  /** Benchmark/quality superlatives the site promised not to assert without a citation. */
  superlatives: string[];
  /** Phrases that make a superlative match harmless ("best practices"). */
  superlativeExempt: string[];
  /** Words showing a sentence attributes the claim to a source ("X describes it as the best"). */
  attribution: string[];
  /** Verdict language that declares a winner (comparison posts: error). */
  verdict: string[];
  /** Negations that make verdict words harmless ("no winner is declared"). */
  verdictNegation: string[];
  /** First-person experience claims an AI cannot truthfully make (error). */
  firstPerson: string[];
  /** Hedge/rumour words next to a figure ("reportedly $5"): unsourced-figure warning. */
  hedges: string[];
  /*
   * Price qualifiers (sourcing/price-contradiction). A price is compared with the model's standard
   * price unless a qualifier ATTACHES to it (see rules/sourcing.ts for the grammar):
   * - a specific tier term in the same table cell, in that column's header, or in the price's own
   *   clause (prose);
   * - a broad word right next to the price (at most three words before it, two after it, never
   *   across the model's name, never from a column header);
   * and no standard label is closer to the price than the tier term.
   * Patterns are matched against text lowercased per character (Turkish: Turkish locale, so
   * "İndirim" reads "indirim"), and also against the plain lowercase form.
   */
  /**
   * Specific derived or discounted processing tiers (batch, flex, priority, cached input, background
   * completion windows, long-prompt rates, data residency, percentage-off and multiplier phrasing).
   */
  tierQualifiers: string[];
  /** Broad words ("from", "up to", "previously", "instead of") that qualify a price only when adjacent to it. */
  adjacentQualifiers: string[];
  /** A price labelled with one of these ("standard", "standart fiyatla") is always the standard price. */
  standardLabels: string[];
  /** Directly before a tier term, these negate it ("without batch"). Matched against the text ending at the term. */
  tierNegationBefore: string[];
  /** Directly after a tier term (rest of its word included), these negate it ("indirimsiz", "önbellek olmadan"). */
  tierNegationAfter: string[];
  /** Words that always start a new clause, with or without a comma ("but", "while", "ama", "fakat"). */
  clauseContrast: string[];
  /** Conjunctions that start a new clause after a comma (", and", ", ve"). */
  clauseCommaConjunctions: string[];
  /**
   * How to tell a fronted adverbial phrase ("At 30% below Standard, X costs ...") from an independent
   * clause before a comma. English: the phrase starts with one of `frontedOpeners`. Turkish (verb-final):
   * the phrase is a clause when its last word ends with one of `finiteVerbEndings`.
   */
  frontedOpeners?: string[];
  finiteVerbEndings?: string[];
  /** Month names/abbreviations for detecting dated timeline items. */
  months: string[];
  /** Words that mean "input" and "output" for price-sentence checks. */
  inputWords: string[];
  outputWords: string[];
  /** "per million" phrases following a single price. */
  perMillion: string[];
}
