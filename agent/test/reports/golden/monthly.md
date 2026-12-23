# Model Ledger aylık rapor: 2026-12

Saat dilimi: Europe/Istanbul. Kapsam: 2026-12-01 00:00:00 UTC+03:00 (dahil) ile 2027-01-01 00:00:00 UTC+03:00 (hariç) arası.
Bu rapor yapay zeka çağrısı yapılmadan, yalnızca depodaki kayıtlardan üretilmiştir.

## Harcama

Maliyetler Claude Agent SDK'nın tahminidir; Anthropic faturasıyla birebir aynı olmayabilir.

Ay boyunca harcanan: 169,46 $ / aylık tavan 200,00 $ (%84,7).

| Rol | Çalıştırma | Girdi token | Çıktı token | Önbellek (okuma / yazma) token | Maliyet (tahmini) |
|---|---:|---:|---:|---:|---:|
| tarayıcı (scout) | 2 | 21.000 | 3.400 | 120.000 / 0 | 0,53 $ |
| yazar (writer) | 24 | 180.000 | 41.250 | 900.000 / 30.000 | 166,64 $ |
| doğrulayıcı (verifier) | 2 | 60.000 | 5.000 | 0 / 0 | 0,79 $ |
| denetçi (auditor) | 1 | 0 | 0 | 0 / 0 | 1,50 $ |
| **Toplam** | 29 | 261.000 | 49.650 | 1.020.000 / 30.000 | 169,46 $ |

## Yazılar

- İngilizce yayımlanan yazı: 2
- Türkçe yayımlanan yazı: 1
- Taslak olarak kalan: 1

## Arama görünürlüğü (Google Search Console)

Bu ay için arama verisi yok: bu ay için hiç anlık görüntü kaydedilmemiş (Search Console henüz bağlı değil ya da mülkte henüz veri yok). Aşağıdaki göstergeler hesaplanmadı; hiçbiri sıfır olarak yorumlanmamalıdır.

## Doğrulama

- Onaylanan: 1
- Reddedilen: 2
- Ret oranı: %66,7

## Çalıştırmalar

Toplam 29 çalıştırma. Durumlara göre:

- başarılı: 25
- başarısız: 1
- bütçe aşıldı: 1
- yetki ihlali: 1
- reddedildi: 1

## En sık görülen başarısızlık nedenleri

- 1 kez: günlük bütçe tavanı aşılacağı için reddedildi
- 1 kez: per-run budget reached
- 1 kez: source fetch failed: ECONNRESET while reading https://example.com/feed?token=abc | retry later
- 1 kez: writer changed paths outside its allowlist

## Sistemin durdurulduğu günler

2 gün: 2026-12-03, 2026-12-04.
