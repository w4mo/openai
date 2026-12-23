import type { LangData } from "./types";

const TIER_QUALIFIERS = [
    "cache[sd]?", "caching", "cache-(?:read|write)s?", "batch(?:ed|es|ing)?", "long[- ]context", "fast mode", "priority", "flex", "discount(?:s|ed)?",
    "surcharges?",
    // Faster variants of the same model ("its high-speed mode", "fast tier", "turbo mode"; not a model named "Turbo").
    "high[- ]speed", "fast (?:mode|tier|variant|version|option|lane|output|processing)s?", "(?:turbo|express) (?:mode|tier)s?",
    // Prompt-size tiers: "requests above 272,000 input tokens", "prompts over 200K tokens".
    "(?:above|over|beyond|exceeding|more than)\\s+\\d[\\d.,]*\\s?(?:k|m|thousand|million)?\\s+(?:input\\s+|prompt\\s+|context\\s+)?tokens?",
    // Derived and discounted tiers (a computed rate next to one of these is not the standard price):
    // background requests and their completion windows ("2-hour window", "eight-hour completion window"),
    // but not a model's "context window".
    "background", "(?<!context[\\s-])(?:completion\\s)?windows?", "(?:\\d+|one|two|four|six|eight|twelve|twenty-four)[- ]hours?",
    // "Long" rates for long prompts, data residency / regional processing.
    "long(?: rates?| prompts?| context|-prompt)", "residency", "regional", "inference_geo",
    // Percentage-off phrasing ("30% below Standard", "30% or 40% lower", "25 percent off").
    "\\d+(?:\\.\\d+)?\\s?(?:%|percent|per cent)(?:\\s+(?:or|and|to)\\s+\\d+(?:\\.\\d+)?\\s?(?:%|percent|per cent))?\\s+(?:below|lower|less|off|cheaper|under|reduction|lower than)",
    // Multipliers of the standard rate ("Standard x 0.70", "x 0.6", "0.5x", "Standard x 2").
    "[x×]\\s?0[.,]\\d+", "0[.,]\\d+\\s?[x×]", "standard\\s?[x×]\\s?\\d+(?:[.,]\\d+)?",
];

export const EN: LangData = {
  functionWords: [
    "the", "and", "of", "to", "is", "are", "was", "were", "for", "with", "that", "this", "on", "as", "by",
    "it", "from", "at", "be", "or", "an", "not", "which", "their", "its", "has", "have", "than", "more",
    "can", "but", "if", "when", "each", "all", "only", "into", "also", "does", "do", "per", "between",
    "what", "how", "your", "you", "they", "these", "those", "there", "so", "such", "will", "may",
  ],
  tells: [
    { pattern: "in today's (?:fast-paced|ever-changing|digital|modern)", label: "stock opener \"In today's fast-paced world\"" },
    { pattern: "in (?:the|an) ever-(?:evolving|changing|shifting)", label: "\"ever-evolving\" opener" },
    { pattern: "in the (?:rapidly|ever) (?:evolving|changing|growing)", label: "\"rapidly evolving\" opener" },
    { pattern: "in conclusion", label: "stock closer \"In conclusion\"" },
    { pattern: "in summary", label: "stock closer \"In summary\"", anchor: "start" },
    { pattern: "to sum up", label: "stock closer \"To sum up\"", anchor: "start" },
    { pattern: "all in all", label: "stock closer \"All in all\"", anchor: "start" },
    { pattern: "(?:it(?:'s| is)|it’s) (?:worth|important to) (?:noting|note|mentioning|mention)", label: "filler \"it's worth noting\"" },
    { pattern: "(?:delve|delves|delved|delving)", label: "\"delve\"" },
    { pattern: "dive (?:deep )?into", label: "\"dive into\"" },
    { pattern: "tapestry", label: "\"tapestry\"" },
    { pattern: "navigat(?:e|ing) the (?:complex )?landscape", label: "\"navigate the landscape\"" },
    { pattern: "(?:technological|ai|digital) landscape", label: "\"landscape\" filler" },
    { pattern: "game[- ]changer", label: "\"game-changer\"" },
    { pattern: "unlock(?:s|ing)? the (?:full )?(?:power|potential)", label: "\"unlock the power\"" },
    { pattern: "in the realm of", label: "\"in the realm of\"" },
    { pattern: "(?:let's|let us) (?:explore|dive|take a look)", label: "\"let's explore\"" },
    { pattern: "at the end of the day", label: "\"at the end of the day\"" },
    { pattern: "look no further", label: "\"look no further\"" },
    { pattern: "buckle up", label: "\"buckle up\"" },
    { pattern: "revolutioni[sz](?:e|es|ed|ing)", label: "\"revolutionize\"" },
    { pattern: "cutting-edge", label: "\"cutting-edge\"" },
    { pattern: "seamless(?:ly)?", label: "\"seamless\"" },
    { pattern: "in this (?:article|post|guide),? we (?:will|'ll|are going to)", label: "announcing opener \"In this article, we will\"" },
    { pattern: "whether you(?:'re| are) a", label: "\"whether you're a ...\" opener" },
    { pattern: "stay (?:ahead of the curve|tuned)", label: "cliche closer" },
    { pattern: "the future (?:of [a-z ]+ )?(?:is|looks) (?:bright|exciting)", label: "cliche closer \"the future is bright\"" },
  ],
  rhetoricalHeadings: [
    "(?:are|were) you (?:ready|looking|wondering|tired)",
    "ready to",
    "(?:looking|wondering) (?:for|why|how|if)",
    "did you know",
    "have you ever",
    "what if",
    "why (?:does|do|is|are) (?:it|this|that) (?:matter|important)",
    "so what",
    "what(?:'s| is) the (?:big )?(?:deal|catch|secret)",
    "want to (?:know|learn)",
  ],
  superlatives: [
    "best", "fastest", "smartest", "most (?:capable|powerful|intelligent|accurate|advanced)", "top[- ]performing",
    "outperform(?:s|ed|ing)?", "beats?", "beating", "surpass(?:es|ed|ing)?", "state[- ]of[- ]the[- ]art", "sota",
    "leading model", "unmatched", "unrivall?ed", "second to none", "better than", "superior",
  ],
  superlativeExempt: [
    "best practices?", "best[- ]effort", "best (?:known|suited|for (?:your|each|a))", "best case", "at best", "one of the best[- ]known",
    "best fit",
    // Not a claim about a model, product or company: a superlative past participle ("best-documented harm",
    // "best-understood case") or one that grades an argument or piece of evidence ("the best evidence").
    "best[- ](?:documented|known|understood|studied|attested|sourced|researched|described|evidenced|recorded|preserved|explained|reported)",
    "(?:best|most (?:accurate|powerful|capable)) (?:argument|arguments|case|criticism|critique|objection|evidence|reading|version|defen[cs]e|answer|response|rebuttal|explanation|guess|estimate|summary|account|source|sources|record|example|point)",
  ],
  attribution: [
    "according to", "describes?", "described", "describing", "states (?:that|its|on|in)", "stated", "says?", "said", "calls?", "called", "lists?",
    "labell?ed?", "claims?", "claimed", "advertises", "positions?", "positioned", "markets?", "marketed", "quotes?", "quoted",
    "its (?:page|docs|documentation|announcement|post)", "vendor", "publishes", "published",
  ],
  verdict: [
    "winners?", "wins? (?:overall|outright|the)", "who wins", "the victor", "hands[- ]down", "crowned", "our (?:pick|verdict|choice|recommendation)",
    "clear (?:leader|choice)", "comes out ahead", "comes out on top", "takes the crown", "is the better (?:choice|model|option)",
  ],
  verdictNegation: [
    "no (?:clear |single |overall |obvious |definitive |outright )?(?:winners?|leaders?|victors?)", "no (?:clear|single|overall|obvious|definitive|outright) (?:choice|pick)", "not (?:a |an |the )?(?:clear |single |overall |obvious |definitive |outright )(?:winner|leader|victor|choice)",
    "(?:isn't|is not|are not|aren't) (?:a |the )?(?:clear |single |overall |obvious |definitive )?(?:winners?|leaders?)", "(?:nobody|no one) (?:wins|is the winner)", "not (?:declare|name|pick|crown)", "without (?:declaring|naming|picking) a winner",
    "does not (?:declare|pick|name)", "doesn't (?:declare|pick|name)", "no verdict", "makes? no (?:claim|ranking)", "not a ranking",
    "declares? no", "declare no", "neither", "never a winner",
  ],
  firstPerson: [
    "we (?:tested|tried|benchmarked|measured|experimented|ran (?:a|the|our|some) (?:tests?|benchmarks?|experiments?|evals?))",
    "we (?:personally|ourselves) (?:tested|tried|used|compared|ran)",
    "in our (?:own )?(?:tests?|testing|benchmarks?|experience|experiments?|hands-on|evaluation)",
    "our (?:own )?(?:tests?|testing|benchmarks?|experiments?|hands-on|evaluation) (?:show|showed|found|reveal|revealed|suggest)",
    "i (?:tested|tried|ran|benchmarked|measured|used|spent|personally)",
    "in my (?:own )?(?:tests?|testing|experience|experiments?)",
    "my (?:own )?(?:tests?|testing|benchmarks?|experience) (?:show|showed|found|suggest)",
    "hands-on (?:testing|experience|time) with",
    "when we (?:tested|tried|ran|used)",
    "after (?:testing|trying|using) (?:it|them|both) (?:for|ourselves)",
  ],
  hedges: [
    "reportedly", "allegedly", "rumou?red?", "rumou?rs?", "supposedly", "insiders?", "leaked", "leaks?", "unconfirmed",
    "sources (?:say|said|familiar)", "speculat(?:ed|ion|ive)", "is said to", "are said to", "thought to (?:cost|be|have)", "believed to",
  ],
  tierQualifiers: TIER_QUALIFIERS,
  adjacentQualifiers: [
    "above", "over", "beyond", "instead of", "rather than", "previously", "used to", "from", "starting", "up to", "write", "writes", "thinking",
  ],
  standardLabels: [
    // "standard" as a label, not as the reference of a derived rate ("30% below standard", "half the standard rate", "Standard x 0.70").
    "(?<!(?:below|under|than|off|of|vs\\.?|versus|from|to|with|times|half|twice|double|quarter|fraction|percent|%)\\s(?:the\\s)?)standard(?!\\s?[x×])",
    "(?:regular|normal|base|list) (?:price|rate|input|output)s?",
  ],
  // "without batch", "without the batch discount" (one word may sit between), "batch API disabled".
  tierNegationBefore: ["(?<![\\p{L}])(?:without|no|not|non|excluding|except|minus)[\\s-](?:the\\s|a\\s|an\\s|any\\s)?(?:[\\p{L}\\p{N}-]+\\s)?$"],
  tierNegationAfter: ["^\\p{L}*(?:\\s+[\\p{L}-]+)?\\s+(?:is\\s+|are\\s+)?(?:not\\s+)?(?:disabled|excluded|turned off|switched off|not used)(?![\\p{L}])"],
  clauseContrast: ["but", "while", "whereas", "although", "though", "however", "yet"],
  clauseCommaConjunctions: ["and", "or", "so", "nor", "plus"],
  frontedOpeners: [
    "at", "with", "for", "in", "on", "under", "over", "after", "before", "from", "using", "via", "through", "during", "when", "if", "once",
    "by", "across", "beyond", "above", "below", "per", "compared", "relative", "as", "assuming", "given", "\\d", "%", "\\$",
    "effective", "starting", "beginning",
  ],
  months: [
    "jan(?:uary)?", "feb(?:ruary)?", "mar(?:ch)?", "apr(?:il)?", "may", "jun(?:e)?", "jul(?:y)?", "aug(?:ust)?", "sep(?:t(?:ember)?)?",
    "oct(?:ober)?", "nov(?:ember)?", "dec(?:ember)?",
  ],
  inputWords: ["input", "inputs"],
  outputWords: ["output", "outputs"],
  perMillion: ["per (?:1m|1 million|million|m|mtok|1m tokens|million tokens)", "/ ?(?:1m|m|mtok)", "per 1,000,000"],
};
