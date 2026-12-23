import type { LangData } from "./types";

// Turkish patterns are matched against text lowercased with the Turkish locale (İ -> i, I -> ı).
// Stems (trailing `*`) cover inflection: "önbelleğe", "önbellekli", "indirimli", "indirimle", "uzun bağlamda".
// Consonant softening (k -> ğ) is spelled out: "önbelle[kğ]".
const TIER_QUALIFIERS = [
    "önbelle[kğ]*", "toplu", "toplu işlem*", "batch*", "uzun bağlam*", "hızlı mod*",
    // Aynı modelin daha hızlı sürümleri ("hızlı sürümü", "yüksek hızlı mod").
    "hızlı (?:sürüm|katman|seçenek|varyant|çıktı)*", "yüksek hız*", "öncelik*", "indirim*", "ek ücret*", "cache*",
    // İstem boyutu katmanları: "272.000 girdi tokenını aşan istekler", "200 bin tokenın üstünde".
    "(?:\\d[\\d.,]*\\s?(?:bin|milyon)?\\s+)?(?:girdi\\s+|istem\\s+)?token\\p{L}*\\s+(?:aşan|aşıl\\p{L}*|üst\\p{L}*|üzer\\p{L}*|ötes\\p{L}*)",
    // Türetilmiş ve indirimli katmanlar: arka plan istekleri ve tamamlama pencereleri ("2 saatlik pencere"),
    // ama bir modelin "bağlam penceresi" değil.
    "arka plan*", "(?<!bağlam[\\s-])pencere*", "tamamlan*", "saatlik", "esnek*", "flex", "priority", "background",
    // Uzun istem ücretleri, veri yerleşimi / bölgesel işleme.
    "uzun istem*", "long", "veri yerleşim*", "veri yerel*", "bölgesel*", "inference_geo",
    // Yüzde indirim ifadeleri ("%30 daha düşük", "%30 veya %40 altında", "%50 indirimli").
    "%\\s?\\d+(?:[.,]\\d+)?(?:'?[a-zçğıöşü]*)?(?:\\s+(?:veya|ya da|ile|ila)\\s+%\\s?\\d+(?:[.,]\\d+)?(?:'?[a-zçğıöşü]*)?)?(?:\\s+daha)?\\s+(?:düşük|ucuz|altında|altına|az|eksik|indirim)*",
    // Standart oranın katları ("Standard x 0,70", "x 0,6", "0,5x").
    "[x×]\\s?0[.,]\\d+", "0[.,]\\d+\\s?[x×]", "standar[dt]\\s?[x×]\\s?\\d+(?:[.,]\\d+)?",
];

export const TR: LangData = {
  functionWords: [
    "ve", "bir", "bu", "için", "ile", "olarak", "de", "da", "ne", "çok", "daha", "gibi", "kadar", "her", "ise",
    "ama", "ancak", "veya", "ya", "en", "olan", "olduğu", "var", "yok", "değil", "den", "dan", "göre", "sonra",
    "önce", "arasında", "üzerinde", "içinde", "hem", "bunun", "şu", "o", "ki", "mi", "mı", "mu", "mü", "yalnızca",
    "sadece", "ayrıca", "tüm", "bazı", "aynı", "farklı", "olabilir", "eder", "etmek", "yani", "kendi", "birkaç",
  ],
  tells: [
    { pattern: "günümüzün (?:hızla )?(?:değişen|gelişen|dijital|modern)", label: "stock opener \"Günümüzün hızla değişen dünyasında\"" },
    { pattern: "hızla (?:değişen|gelişen) (?:dünya|teknoloji)*", label: "\"hızla değişen dünya\" opener" },
    { pattern: "sonuç olarak", label: "stock closer \"Sonuç olarak\"", anchor: "start" },
    { pattern: "özetle", label: "stock closer \"Özetle\"", anchor: "start" },
    { pattern: "kısacası", label: "stock closer \"Kısacası\"", anchor: "start" },
    { pattern: "belirtmek gerekir", label: "filler \"belirtmek gerekir ki\"" },
    { pattern: "unutulmamalıdır", label: "filler \"unutulmamalıdır ki\"" },
    { pattern: "şunu (?:belirtmekte fayda var|unutmamak gerekir)", label: "filler \"şunu belirtmekte fayda var\"" },
    { pattern: "dalış yap*", label: "\"derine dalış\" cliche" },
    { pattern: "derinlemesine bir bakış", label: "\"derinlemesine bir bakış\"" },
    { pattern: "oyun değiştirici", label: "\"oyun değiştirici\"" },
    { pattern: "devrim niteliğinde", label: "\"devrim niteliğinde\"" },
    { pattern: "çığır açan", label: "\"çığır açan\"" },
    { pattern: "hiç şüphesiz", label: "\"hiç şüphesiz\"" },
    { pattern: "son derece (?:önemli|etkileyici)", label: "\"son derece önemli\"" },
    { pattern: "bu (?:yazıda|makalede|rehberde),? .{0,40}(?:ele alacağız|inceleyeceğiz|keşfedeceğiz)", label: "announcing opener \"Bu yazıda ... ele alacağız\"" },
    { pattern: "gelin (?:birlikte )?(?:inceleyelim|keşfedelim|bakalım)", label: "\"gelin birlikte inceleyelim\"" },
    { pattern: "(?:geleceğin|gelecek) (?:parlak|umut verici)", label: "cliche closer \"gelecek parlak\"" },
    { pattern: "sorunsuz (?:bir )?deneyim", label: "\"sorunsuz deneyim\" filler" },
  ],
  rhetoricalHeadings: [
    "hazır mısınız",
    "(?:merak|araştırıyor) mu",
    "biliyor muydunuz",
    "peki ya",
    "ya (?:şimdi|ne olur)",
    "ne (?:bekliyor|dersiniz)",
    "neden (?:bu kadar )?önemli",
    "öğrenmek ister misiniz",
  ],
  superlatives: [
    "en iyi*", "en hızlı*", "en akıllı*", "en yetenekli*", "en güçlü*", "en gelişmiş*", "en başarılı*", "en doğru*",
    // "geçmek" is a superiority claim only with an object ("Beta Mini'yi geçiyor", "rakiplerini geçti", "onu geçecek"):
    // an accusative word at most three words before the verb, and no dative right before it ("GPT-6 Luna'ya geçti" =
    // switched to, "yerine geçti" = replaced, "olarak geçiyor" = is listed as).
    "(?=geç)(?<=(?:['’](?:y?[ıiuü]|n[ıiuü])|[ıiuü]n[ıiuü]|l[ae]r[ıi]|(?<![\\p{L}])(?:onu|onları|bunu|bunları|hepsini|tümünü|herkesi))\\s+(?:[\\p{L}\\p{N}'’.,-]+\\s+){0,3})(?<!['’]y?[ae]\\s+|(?<![\\p{L}])yerine\\s+)geç(?:ti|tiler|iyor|iyorlar|er|erler|ecek|ecekler|mektedir|miştir|miş)",
    "geride bırak*", "üstün", "üstündür", "üstünlük", "son teknoloji", "rakiplerini aş*", "rakiplerinden daha iyi",
    "eşi benzeri (?:yok|olmayan)", "sota",
  ],
  superlativeExempt: [
    "en iyi uygulama*", "en iyi çaba", "en fazla", "en az", "en yüksek çıktı", "en düşük", "en yüksek fiyat", "en iyi ihtimalle",
    // The rule targets superiority claims about models, products and companies: a superlative that describes an argument,
    // a criticism or a piece of evidence ("eleştirinin en güçlü hâli", "eleştirenlerin en güçlü noktası", "en güçlü argüman")
    // is not one ...
    "(?:eleştiri|eleştiren|itiraz|argüman|savunma|tartışma|görüş|iddia|gerekçe|yanıt|cevap|kanıt|endişe|şikâyet|şikayet)\\p{L}*(?:n[ıiuü]n|[ıiuü]n) en (?:iyi|güçlü|başarılı|doğru|gelişmiş)\\p{L}{0,20}",
    "en (?:iyi|güçlü|başarılı|doğru|gelişmiş)\\p{L}* (?:hâl|hal|nokta|argüman|eleştiri|itiraz|kanıt|gerekçe|yan[ıi]|taraf|yön|savunma|cevap|yanıt|örne[kğ]|soru|endişe|okuma|açıklama|tahmin|biçim|şekl|kaynak|belge)\\p{L}{0,20}",
    // ... nor is passing a test ("lisans testini geçiyor", "güvenlik değerlendirmesini geçti").
    "(?:test|sınav|değerlendirme|denetim|kontrol|eşi[kğ]|baraj|kriter|inceleme)\\p{L}*\\s+(?:[\\p{L}\\p{N}'’.,-]+\\s+){0,2}geç\\p{L}{0,20}",
  ],
  attribution: [
    "göre", "tanımlıyor", "tanımlıyorlar", "tanımlamış", "diyor", "diyorlar", "belirtiyor", "belirtmiş", "söylüyor", "ifade ediyor",
    "olarak (?:adlandırıyor|sunuyor|konumlandırıyor|tanıtıyor|listeliyor)", "iddia ediyor", "yayımlıyor", "yayımladığı", "sayfasında",
    "belgelerinde", "duyurusunda", "satıcı", "alıntı",
  ],
  verdict: [
    "kazanan*", "kazandı", "kazanıyor", "galip*", "birinci sırada", "açık ara önde", "açık ara lider", "bizim seçimimiz", "tavsiyemiz",
    "hükmü", "zirvede", "taçlandır*", "daha iyi (?:bir )?(?:seçim|model|seçenek)",
  ],
  // Stem-based (trailing `*`): Turkish verbs inflect ("seçmiyor", "belirlemez", "ilan etmemektedir"), so a
  // whole-word boundary after the stem would never match.
  verdictNegation: [
    "kazanan (?:ilan )?(?:etm|belirlem|seçm|göstermi|gösterm|açıklam|bildirm|belirtm|çıkm|bulunm|önermi|önerm|yok)*",
    "kazanan ilan*", "galip (?:ilan )?(?:etm|belirlem|seçm|göstermi|gösterm)*", "galip yok*",
    "sıralama (?:yapm|değil|sunm|yoktur|yok)*", "hiçbir (?:kazanan|sıralama|galip)*", "kazananı? (?:ilan etm|belirlem|seçm|göstermi)*",
    "kesin (?:bir )?(?:kazanan|lider) (?:yok|olm|belirlem|ilan etm)*", "açık (?:bir )?lider (?:yok|olm|bulunm)*",
  ],
  firstPerson: [
    "test ettik", "test ettim", "denedik", "denedim", "ölçtük", "ölçtüm", "karşılaştırma testi yaptık", "kendimiz denedik",
    "testlerimiz(?:de|e göre|e|den)?", "denemelerimiz(?:de|e göre)?", "testlerimde", "denemelerimde", "kendi (?:testlerimiz|denemelerimiz|deneyimimiz)",
    "deneyimimize göre", "deneyimlerimize göre", "deneyimlerim(?:e göre|de)", "elle (?:test|deneme)",
  ],
  hedges: [
    "iddiaya göre", "söylentilere göre", "söylenti*", "sızdırılan", "sızdı", "doğrulanmamış", "kulis", "tahminen", "tahmini olarak", "spekülasyon*",
    "olduğu söyleniyor", "olduğuna inanılıyor", "olduğu iddia",
  ],
  tierQualifiers: TIER_QUALIFIERS,
  adjacentQualifiers: [
    "aşan", "aştığı", "aşıl*", "aşar*", "yerine", "önceki", "eskiden", "üzerinde", "üstünde", "ötesinde", "yazma*", "['’][dt][ae]n",
    "den başlayan", "başlayan", "başlangıç*", "düşünme*",
  ],
  standardLabels: [
    // "standart" as a label ("standart fiyatla", "Standart katman"), not as the reference of a derived rate
    // ("Standard'dan %30 daha düşük", "standarda göre", "Standard x 0,70").
    "standar[dt](?!\\s?[x×])(?!['’]?(?:[dt][ae]n\\b|[ae]\\s+göre|[ae]\\s+kıyasla))*",
    "(?:normal|olağan|liste) (?:fiyat|oran|girdi|çıktı|ücret)*",
  ],
  tierNegationBefore: ["(?:olmayan|hariç)\\s$"],
  tierNegationAfter: ["^\\p{L}*?s[ıiuü]z", "^\\p{L}*\\s+(?:olmadan|hariç|dışında|kullanmadan|yok|olmayan|uygulanmadan)"],
  clauseContrast: ["ama", "fakat", "ancak", "oysa", "lakin", "halbuki", "buna karşın", "buna karşılık", "öte yandan", "yine de"],
  clauseCommaConjunctions: ["ve", "veya", "ya da", "yani", "üstelik"],
  // Turkish is verb-final: a phrase before a comma that ends in a finite verb is a clause of its own.
  finiteVerbEndings: [
    // Not the bare past tense "-dı/-di": it collides with the nouns "girdi" and "çıktı".
    "yor", "yorlar", "yordu", "[dt][ıiuü]lar", "[dt][ıiuü]ler", "m[ıiuü]ş", "[dt][ıiuü]r", "[dt][ıiuü]rlar", "[dt][ıiuü]rler",
    "maz", "mez", "malı", "meli",
  ],
  months: [
    "oca(?:k)?", "şub(?:at)?", "mar(?:t)?", "nis(?:an)?", "may(?:ıs)?", "haz(?:iran)?", "tem(?:muz)?", "ağu(?:stos)?", "eyl(?:ül)?", "eki(?:m)?",
    "kas(?:ım)?", "ara(?:lık)?",
  ],
  inputWords: ["girdi", "girdiler", "girdisi", "girdinin", "giriş"],
  outputWords: ["çıktı", "çıktılar", "çıktısı", "çıktının", "çıkış"],
  perMillion: ["milyon token başına", "milyon başına", "1m başına", "/ ?(?:1m|m|mtok)", "milyon tokenda"],
};
