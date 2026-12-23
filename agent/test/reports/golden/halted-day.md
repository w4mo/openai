# Model Ledger günlük rapor: 2026-12-22

Saat dilimi: Europe/Istanbul. Kapsam: 2026-12-22 00:00:00 (dahil) ile 2026-12-23 00:00:00 (hariç) arası, 24 saat.
Bu rapor yapay zeka çağrısı yapılmadan, yalnızca depodaki kayıtlardan üretilmiştir.

## Durum

- **Sistem durduruldu.** Neden: aylık bütçe tavanına ulaşıldı (harcanan 200,00 $); durdurulma zamanı: 2026-12-22 07:40:01 UTC+03:00.
- **Kod değişiklikleri durduruldu.** Neden: health check failed after deploy.
- Durum, raporun üretildiği andaki durumdur; gün içindeki durdurma olayları aşağıda "Güvenlik ve sınırlar" bölümündedir.

## Dikkatinizi gerektirenler

- Sistem durdurulmuş durumda (neden: aylık bütçe tavanına ulaşıldı (harcanan 200,00 $)). Yeniden başlatmak için neden giderildikten sonra `agent resume` çalıştırın.
- Kod değişiklikleri durduruldu (neden: health check failed after deploy). Sorunu inceleyip elle açmanız gerekir.

## Harcama

Maliyetler Claude Agent SDK'nın tahminidir; Anthropic faturasıyla birebir aynı olmayabilir. Hatalı ya da çöken çalıştırmalar, gerçek maliyet bilinmediğinde ayrılan tavan tutarı üzerinden yazılır.

| Dönem | Harcanan (tahmini) | Tavan | Doluluk |
|---|---:|---:|---:|
| Bugün (2026-12-22) | 1,00 $ | 10,00 $ | %10,0 |
| Ay başından bu günün sonuna (2026-12) | 1,00 $ | 200,00 $ | %0,5 |

Role göre dağılım (bu gün):

| Rol | Çalıştırma | Girdi token | Çıktı token | Önbellek (okuma / yazma) token | Maliyet (tahmini) |
|---|---:|---:|---:|---:|---:|
| tarayıcı (scout) | 2 | 0 | 0 | 0 / 0 | 0,00 $ |
| yazar (writer) | 1 | 0 | 0 | 0 / 0 | 1,00 $ |
| doğrulayıcı (verifier) | 0 | 0 | 0 | 0 / 0 | 0,00 $ |
| denetçi (auditor) | 0 | 0 | 0 | 0 / 0 | 0,00 $ |
| **Toplam** | 3 | 0 | 0 | 0 / 0 | 1,00 $ |

## Çalıştırmalar

Her çalıştırma başladığı günün raporuna yazılır. Gece yarısını aşan çalıştırma başlangıç gününde sayılır ve satırında belirtilir.

Durumlara göre: başarılı 1, reddedildi 2.

| Başlangıç | Rol | Model | Durum | Süre | Maliyet (tahmini) | Deneme (dry-run) | Sonuç |
|---|---|---|---|---:|---:|---|---|
| 07:30:00 | writer | claude-opus-5-5 | başarılı | 10 dk 0 sn | 1,00 $ | hayır | tamamlandı; 0 dosya değişikliği; 0 reddedilen araç çağrısı |
| 08:15:00 | scout | claude-haiku-5-5 | reddedildi | 0 sn | 0,00 $ | hayır | sistem durdurulmuş olduğu için reddedildi |
| 12:15:00 | scout | claude-haiku-5-5 | reddedildi | 0 sn | 0,00 $ | hayır | sistem durdurulmuş olduğu için reddedildi |

## İçerik

### Yayımlanan ve taslak yazılar

Bu gün yayımlanan ya da taslak olarak yazılan yazı yok.

### Doğrulayıcının reddettiği taslaklar

Bu gün doğrulayıcı reddi yok.

### Taranan konular ve puanları

Bu gün sıraya yeni konu eklenmedi.

### Konu sırası

Sırada bekleyen konu sayısı: 0.

## Kaynaklar

Kayıtlı kaynak: 0 (etkin: 0). Kaynak sağlığı raporun üretildiği andaki durumdur.

Bu gün yapılan tarama: 0.
Bu gün bulunan yeni öğe: 0.

3 gün ya da daha uzun süredir hata veren kaynak yok.

## Güvenlik ve sınırlar

- Yetki reddi (reddedilen araç çağrısı): 0
- Dosya ağacı ihlali (izinli yolların dışında değişiklik): 0
- Bütçe durdurması: 0
- Sistemin durdurulması: 1
- Kod değişikliklerinin durdurulması: 0
- Geri alma (revert): 0
- Sistem durdurulmuşken reddedilen çalıştırma isteği: 2

| Saat | Rol | Olay | Ne denendi / ne oldu |
|---|---|---|---|
| 07:40:01 | - | Sistemin durdurulması | sistem durduruldu: aylık bütçe tavanına ulaşıldı (harcanan 200,00 $) |
