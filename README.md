# Dinle Bi’ Sayfa

PDF kitaplarını tarayıcıdan Türkçe dinle. **Dinle Bi’ Sayfa**, seçtiğin sayfadan
okumaya başlar ve bir sonraki sayfaya otomatik geçer. Türkçe sesi EMA Lightning
modeli bilgisayarında üretir.

## Neler yapabilirsin?

- PDF dosyası açabilir veya uygulamadaki iki sayfalık örnekle başlayabilirsin.
- Keten tasarımı tek sayfayla açılır. Geniş ekranda **Çift sayfa** ile yan yana okuyabilir, **PDF görünümü** ile özgün sayfayı açabilirsin.
- Okunan kelimeyi sayfada takip edebilir, okumayı duraklatabilir ve hızı değiştirebilirsin.
- Oynatma çubuğu kitabın tamamındaki konumu ve 1× hızdaki toplam ses süresini gösterir. Uzun PDF’lerde önce kitaba yayılmış örnek sayfalardan **≈** işaretli bir tahmin çıkar. Cihaz, arka planda dalga verisi üretmeden gerçek süreleri partiler hâlinde hesaplar ve kalan sürenin tahminini günceller. Kaydedilen ölçümler aynı PDF tekrar açıldığında kullanılır.
- **Bölümler** listesinden başlık arayabilir ve ilgili sayfaya gidebilirsin. Uygulama önce PDF yer imlerini, sonra içindekiler sayfasını ve belirgin başlıkları kullanır.
- **Bölümler** listesindeki **WAV** düğmesi ilgili başlığın sesini hazırlar. Kitap tek WAV’ın boyut sınırını aşarsa ana indirme düğmesi bu listeyi açar. Başlık bulunmayan PDF’lerde sekiz sayfalık aralıklar sunulur. Uzun ses dosyalarını sırasıyla indirmek için **WAV dosyasını indir** ve **Sonraki parçayı hazırla** düğmelerini kullanabilirsin.
- **Not al** ile sesi duraklatabilir, o anda okunan cümleye yazılı not veya mikrofon kaydı ekleyebilirsin. **Notlarım** listesi notlarını bir arada gösterir ve kaldığın yerden dinlemeye döndürür.
- Model bir kez indikten sonra çevrimdışı dinleyebilirsin. Hesap veya API anahtarı gerekmez.

## İlk kurulum

Bu kurulum Linux’ta denenmiştir. Node.js 22.13 veya daha yeni bir 22.x sürümü
(ya da 24+), Python 3.12 ve `uv` gerekir. Ses üretimi işlemci üzerinde çalışır.

```bash
npm ci
npm run build
uv venv --python 3.12
uv pip install --index https://download.pytorch.org/whl/cpu 'torch==2.9.1'
uv pip install -r requirements.txt
```

## Çalıştırma

```bash
./baslat.sh
```

Tarayıcıda [uygulamayı aç](http://127.0.0.1:8765). Bir PDF seç veya **Örnek PDF’yi
aç** düğmesini kullan. İstediğin sayfaya gelip **Dinle**’ye bas. İlk
dinlemede modeli indirmek için internet bağlantısı gerekir.

## PDF, notlar ve ses

Uygulama metni seçilebilen PDF’leri destekler. Yalnızca sayfa görüntüsü
içeren taranmış belgeler metin tanıma gerektirir. PDF ve ses cihazında işlenir.
Yer imi bulunmayan veya OCR metni bozuk dosyalarda bölüm algılama eksik kalabilir.
Notlar kullandığın tarayıcıda PDF’ye bağlı olarak saklanır. Aynı dosyayı yeniden
açtığında notlarını görürsün. Tarayıcı verilerini silmek kayıtları da kaldırır.
Sesli not almak için tarayıcıda mikrofon izni vermen gerekir.

## Test

```bash
npm test
```

Gerçek EMA Lightning çıktısıyla Chrome’da uçtan uca denemek için uygulamayı
çalıştırıp başka bir terminalde `npm run test:browser` komutunu çalıştır.
Tarayıcı testi sesli not akışında yapay bir mikrofon girdisi kullanır.

## Kullanılan araçlar

- Türkçe ses için Canberk Aslan’ın [EMA Lightning modeli](https://huggingface.co/canberkkkkkk/ema-lightning) (Apache-2.0).
- PDF önizleme ve metin çıkarma için [PDF.js](https://mozilla.github.io/pdf.js/).
