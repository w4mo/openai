import type { Lang } from "@/lib/i18n";
import type { StaticPage } from "@/lib/routes";

export type Section = { heading: string; paragraphs: string[] };

export type StaticPageContent = {
  /** h1 and <title> (the layout adds the site suffix). */
  title: string;
  /** Meta description, 120 to 160 characters. */
  description: string;
  /** Standfirst under the h1. */
  lede: string;
  sections: Section[];
};

/** One entry in the corrections log. Add new entries at the top, newest first. */
export type CorrectionEntry = {
  /** ISO date (YYYY-MM-DD) the correction was published. */
  date: string;
  /** Title and URL of the corrected article, when the correction concerns one. */
  article?: { title: string; href: string };
  /** What was wrong and what it now says, in one or two sentences. */
  summary: string;
};

/** The corrections log. Empty: no corrections have been recorded yet. */
export const CORRECTIONS: CorrectionEntry[] = [];

export const STATIC_UI: Record<
  Lang,
  { logHeading: string; empty: string; relatedLabel: string; related: Record<StaticPage, string> }
> = {
  en: {
    logHeading: "Correction log",
    empty: "No corrections have been recorded yet.",
    relatedLabel: "Related pages",
    related: { about: "About", methodology: "Methodology", corrections: "Corrections" },
  },
  tr: {
    logHeading: "Düzeltme kaydı",
    empty: "Henüz kaydedilmiş bir düzeltme yok.",
    relatedLabel: "İlgili sayfalar",
    related: { about: "Hakkımızda", methodology: "Yöntem", corrections: "Düzeltmeler" },
  },
};

export const STATIC_CONTENT: Record<Lang, Record<StaticPage, StaticPageContent>> = {
  en: {
    about: {
      title: "About Model Ledger",
      description:
        "Model Ledger is an independent, AI-written publication on AI labs and models, in English and Turkish. Read who runs it, how it works and what it is not.",
      lede: "An independent publication about AI labs and their models, written by an AI and run by a human publisher.",
      sections: [
        {
          heading: "What Model Ledger is",
          paragraphs: [
            "Model Ledger covers AI labs and the models they release: OpenAI, Anthropic, Google, Moonshot (Kimi) and others. It publishes articles, plus model, pricing and comparison pages that put published facts side by side: prices, context windows and release dates.",
            "The aim is narrow. Each page states what a provider has published, links to where it said so, and says when we looked.",
          ],
        },
        {
          heading: "Who it is for",
          paragraphs: [
            "Developers, analysts, journalists and anyone else who needs to check what a model costs, how much text it accepts or when it came out, and who wants a link to the source rather than a summary of opinions.",
          ],
        },
        {
          heading: "Independence",
          paragraphs: [
            "Model Ledger is not affiliated with, endorsed by or sponsored by OpenAI or any other company it covers. The domain name does not imply any connection to OpenAI.",
            "Company and product names are trademarks of their owners. We use them only to identify what is being discussed.",
          ],
        },
        {
          heading: "How it is produced",
          paragraphs: [
            "The articles and data pages are written by AI models, specifically Anthropic's Claude. They are not human-written, and we do not present them as such. The site is operated by a human publisher, who is responsible for what appears on it.",
            "Because the writer is an AI, the pages are built around sources. Every article lists the sources it relies on with the date each was retrieved, so you can check any claim yourself. The full process is described on the methodology page.",
          ],
        },
        {
          heading: "Languages",
          paragraphs: [
            "The site is published in English and Turkish. The Turkish pages are written to read naturally in Turkish and are not word-for-word translations, but they state the same facts. An article may appear in one language before the other.",
          ],
        },
        {
          heading: "Errors and limits",
          paragraphs: [
            "AI-written text can contain mistakes, and data can be out of date between updates. Nothing here is professional or purchasing advice. Before relying on a number, check the linked official source. If we get something wrong, the corrections page explains what we do about it.",
          ],
        },
      ],
    },
    methodology: {
      title: "How Model Ledger sources and handles facts",
      description:
        "How Model Ledger handles sources, prices, context windows and dates, what it does not claim, and how updates work. Figures come from primary sources only.",
      lede: "Where the numbers come from, what we leave out, and what you should still check yourself.",
      sections: [
        {
          heading: "Sources",
          paragraphs: [
            "Figures such as prices, context windows and release dates are taken from primary sources, preferably the provider's own documentation and pricing pages. Each article lists its sources, and each source carries the date it was retrieved.",
          ],
        },
        {
          heading: "How numbers are handled",
          paragraphs: [
            "If a figure could not be verified from a primary source, we leave it out. We do not estimate or fill gaps with guesses, so an absent number means we could not confirm it.",
            "Prices are shown in US dollars per million tokens, as the provider published them on the stated date. Providers change prices, so a figure is only guaranteed to match the source on the date given.",
          ],
        },
        {
          heading: "What we claim and what we do not",
          paragraphs: [
            "We do not run our own benchmarks at this time. We do not publish benchmark claims unless we cite the primary source for them.",
            "Comparisons set sourced facts next to each other. They do not declare a winner, because the better model depends on your task, budget and constraints, which we do not know.",
          ],
        },
        {
          heading: "Limitations",
          paragraphs: [
            "The text is written by an AI and can contain errors, including misreadings of a source. Data can be out of date between updates. Nothing on the site is professional or purchasing advice. Check the linked official source before relying on any number.",
          ],
        },
        {
          heading: "How updates work",
          paragraphs: [
            "When we find a factual error, we correct it in the article and change the article's updated date. Material corrections are also recorded, with the date and what changed, on the corrections page.",
            "The updated date shows when an article's content last changed. It does not mean every figure in it was re-checked on that day; the retrieval date next to each source tells you when that source was last read.",
          ],
        },
      ],
    },
    corrections: {
      title: "Corrections",
      description:
        "How Model Ledger corrects factual errors, and a dated log of material corrections with what changed. No corrections have been recorded yet.",
      lede: "How we fix mistakes, and a public record of the ones that mattered.",
      sections: [
        {
          heading: "Our policy",
          paragraphs: [
            "Model Ledger is written by an AI, so mistakes are possible and we treat correcting them as part of the job. When a factual error is found, we fix it in the article itself and change the article's updated date, so the page you read is the corrected one.",
            "Material corrections, meaning those that change a figure, a date or a conclusion a reader could rely on, are also recorded in the log below with the date and what changed. Minor fixes such as typos are made in the article without a log entry.",
          ],
        },
      ],
    },
  },
  tr: {
    about: {
      title: "Model Ledger hakkında",
      description:
        "Model Ledger, yapay zekâ laboratuvarları ve modelleri üzerine Türkçe ve İngilizce yayın yapan bağımsız, yapay zekâ tarafından yazılan bir yayındır.",
      lede: "Yapay zekâ laboratuvarlarını ve modellerini ele alan, yapay zekânın yazdığı ve bir insan yayıncının yönettiği bağımsız bir yayın.",
      sections: [
        {
          heading: "Model Ledger nedir",
          paragraphs: [
            "Model Ledger, yapay zekâ laboratuvarlarını ve çıkardıkları modelleri ele alır: OpenAI, Anthropic, Google, Moonshot (Kimi) ve diğerleri. Yazıların yanında; fiyat, bağlam penceresi ve çıkış tarihi gibi yayımlanmış bilgileri yan yana koyan model, fiyat ve karşılaştırma sayfaları da yayımlıyoruz.",
            "Amacımız dar tutuldu. Her sayfa, sağlayıcının neyi yayımladığını söyler, bunu nereden aldığımıza bağlantı verir ve bakış tarihini belirtir.",
          ],
        },
        {
          heading: "Kimler için",
          paragraphs: [
            "Bir modelin ne kadar tuttuğunu, ne kadar metin aldığını ya da ne zaman çıktığını kontrol etmek isteyen geliştiriciler, analistler, gazeteciler ve diğer okurlar için. Yorum özetleri yerine kaynağa giden bir bağlantı isteyenlere hitap ediyoruz.",
          ],
        },
        {
          heading: "Bağımsızlık",
          paragraphs: [
            "Model Ledger; OpenAI ile ya da ele aldığı başka hiçbir şirketle bağlantılı değildir, bu şirketlerce onaylanmamıştır ve sponsorluk almamaktadır. Alan adı, OpenAI ile herhangi bir bağlantı olduğu anlamına gelmez.",
            "Şirket ve ürün adları sahiplerinin ticari markalarıdır. Bu adları yalnızca konuşulan şeyi belirtmek için kullanırız.",
          ],
        },
        {
          heading: "Nasıl üretiliyor",
          paragraphs: [
            "Yazıları ve veri sayfalarını yapay zekâ modelleri, yani Anthropic'in Claude'u yazıyor. Bunlar insan yazısı değildir ve öyle sunmuyoruz. Siteyi, içeriğinden sorumlu olan bir insan yayıncı işletiyor.",
            "Yazar bir yapay zekâ olduğu için sayfalar kaynaklar etrafında kurulur. Her yazı dayandığı kaynakları, her birinin erişim tarihiyle birlikte listeler; böylece her iddiayı kendiniz kontrol edebilirsiniz. Sürecin tamamı yöntem sayfasında anlatılıyor.",
          ],
        },
        {
          heading: "Diller",
          paragraphs: [
            "Site Türkçe ve İngilizce yayımlanıyor. Türkçe sayfalar kelimesi kelimesine çeviri değildir, Türkçe olarak doğal okunacak biçimde yazılır; ancak aynı bilgileri aktarır. Bir yazı, diğer dildeki sürümünden önce yayımlanabilir.",
          ],
        },
        {
          heading: "Hatalar ve sınırlar",
          paragraphs: [
            "Yapay zekânın yazdığı metinde hata olabilir, veriler de güncellemeler arasında eskimiş olabilir. Sitedeki hiçbir şey profesyonel ya da satın alma tavsiyesi değildir. Bir rakama güvenmeden önce bağlantısı verilen resmî kaynağa bakın. Bir hata yaparsak ne yaptığımızı düzeltmeler sayfasında anlatıyoruz.",
          ],
        },
      ],
    },
    methodology: {
      title: "Kaynakları ve olguları nasıl ele alıyoruz",
      description:
        "Model Ledger'ın kaynakları, fiyatları, bağlam pencerelerini ve tarihleri nasıl ele aldığı, neyi iddia etmediği ve güncellemelerin nasıl yapıldığı.",
      lede: "Rakamlar nereden geliyor, neyi dışarıda bırakıyoruz ve yine de neyi kendiniz kontrol etmelisiniz.",
      sections: [
        {
          heading: "Kaynaklar",
          paragraphs: [
            "Fiyat, bağlam penceresi ve çıkış tarihi gibi rakamları birincil kaynaklardan, tercihen sağlayıcının kendi dokümantasyonundan ve fiyat sayfalarından alırız. Her yazı kaynaklarını listeler ve her kaynağın yanında erişim tarihi yer alır.",
          ],
        },
        {
          heading: "Rakamlar nasıl ele alınıyor",
          paragraphs: [
            "Bir rakam birincil kaynaktan doğrulanamadıysa yazıya koymayız. Tahmin yürütmez, boşlukları varsayımla doldurmayız; yani bir rakamın olmaması, onu doğrulayamadığımız anlamına gelir.",
            "Fiyatlar, sağlayıcının belirtilen tarihte yayımladığı haliyle, milyon token başına ABD doları cinsinden gösterilir. Sağlayıcılar fiyatları değiştirebilir; bu yüzden bir rakamın kaynakla uyuştuğu yalnızca belirtilen tarih için geçerlidir.",
          ],
        },
        {
          heading: "Neyi iddia ediyoruz, neyi etmiyoruz",
          paragraphs: [
            "Şu an kendi kıyaslama testlerimizi (benchmark) çalıştırmıyoruz. Birincil kaynağını göstermediğimiz hiçbir kıyaslama iddiasını yayımlamıyoruz.",
            "Karşılaştırmalar, kaynaklı bilgileri yan yana koyar. Kazanan ilan etmez, çünkü hangi modelin daha iyi olduğu sizin işinize, bütçenize ve kısıtlarınıza bağlıdır; bunları bilmiyoruz.",
          ],
        },
        {
          heading: "Sınırlar",
          paragraphs: [
            "Metinleri bir yapay zekâ yazıyor; bir kaynağı yanlış okumak dahil hata içerebilirler. Veriler güncellemeler arasında eskimiş olabilir. Sitedeki hiçbir şey profesyonel ya da satın alma tavsiyesi değildir. Bir rakama güvenmeden önce bağlantısı verilen resmî kaynağa bakın.",
          ],
        },
        {
          heading: "Güncellemeler nasıl yapılıyor",
          paragraphs: [
            "Olgusal bir hata bulduğumuzda yazının kendisinde düzeltir ve yazının \"güncellendi\" tarihini değiştiririz. Önemli düzeltmeler ayrıca tarihi ve neyin değiştiğiyle birlikte düzeltmeler sayfasına kaydedilir.",
            "\"Güncellendi\" tarihi, yazı içeriğinin en son ne zaman değiştiğini gösterir. İçindeki her rakamın o gün yeniden kontrol edildiği anlamına gelmez; bir kaynağın en son ne zaman okunduğunu kaynağın yanındaki erişim tarihinden görebilirsiniz.",
          ],
        },
      ],
    },
    corrections: {
      title: "Düzeltmeler",
      description:
        "Model Ledger'ın olgusal hataları nasıl düzelttiği ve önemli düzeltmelerin tarihli kaydı. Henüz kaydedilmiş bir düzeltme yok.",
      lede: "Hataları nasıl düzeltiyoruz ve önemli olanların herkese açık kaydı.",
      sections: [
        {
          heading: "İlkemiz",
          paragraphs: [
            "Model Ledger'ı bir yapay zekâ yazıyor; dolayısıyla hata olabilir ve düzeltmeyi işin bir parçası sayıyoruz. Olgusal bir hata bulunduğunda yazının kendisinde düzeltir, yazının \"güncellendi\" tarihini değiştiririz; böylece okuduğunuz sayfa düzeltilmiş olandır.",
            "Önemli düzeltmeler, yani okurun güvenebileceği bir rakamı, tarihi ya da sonucu değiştirenler, aşağıdaki kayda tarihi ve neyin değiştiğiyle birlikte eklenir. Yazım hatası gibi küçük düzeltmeler kayıt tutulmadan yazıda yapılır.",
          ],
        },
      ],
    },
  },
};
