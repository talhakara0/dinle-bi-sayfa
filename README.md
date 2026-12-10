# Dinle Bi’ Sayfa

PDF kitaplarını tarayıcıdan Türkçe dinle. **Dinle Bi’ Sayfa**, seçtiğin sayfadan
okumaya başlar ve bir sonraki sayfaya otomatik geçer. Türkçe sesi EMA Lightning
modeli bilgisayarında üretir.

## Neler yapabilirsin?

- PDF dosyası açabilir veya uygulamadaki iki sayfalık örnekle başlayabilirsin.
- Sayfa önizlemesinden istediğin yere geçip okunan metni takip edebilirsin.
- Okumayı duraklatabilir, kaldığın yerden sürdürebilir ve hızını değiştirebilirsin.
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

Tarayıcıda [uygulamayı aç](http://127.0.0.1:8765). Bir PDF seç veya **Örnek PDF
ile dene** düğmesini kullan. İstediğin sayfaya gelip **Dinle**’ye bas. İlk
dinlemede modeli indirmek için internet bağlantısı gerekir.

## İlk sürüm

Uygulama metni seçilebilen PDF’leri destekler. Yalnızca sayfa görüntüsü
içeren taranmış belgeler metin tanıma gerektirir. PDF ve ses cihazında işlenir.

## Kullanılan araçlar

- Türkçe ses için Canberk Aslan’ın [EMA Lightning modeli](https://huggingface.co/canberkkkkkk/ema-lightning) (Apache-2.0).
- PDF önizleme ve metin çıkarma için [PDF.js](https://mozilla.github.io/pdf.js/).
