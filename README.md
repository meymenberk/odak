# Odak

macOS için kişisel odak/çalışma panosu. Python backend + vanilla JS frontend, Electron ile masaüstü uygulaması olarak paketli.

**Özellikler:** saat, pomodoro / etüt planı, görev listesi, sohbet kartına gömülü claude.ai, Spotify playlist entegrasyonu (Claude çalma listesinden şarkı seçiyor), sürükle-bırak düzenlenebilir kart grid'i, pixel-art ahtapot ve "sigara modu".

## Çalıştırma

```sh
./run.sh                       # tarayıcıda: http://127.0.0.1:8219
cd desktop && npm install && npm start   # Electron
cd desktop && npm run build    # desktop/dist/Odak.app
```

Gereksinimler: Python 3, Node.js, Spotify için Premium + kendi Spotify Developer app'inin Client ID'si (PKCE, secret gerekmez).

## Yapı

- `backend/` — HTTP sunucusu (127.0.0.1), görevler, sohbetler, Spotify API
- `frontend/` — pano arayüzü
- `desktop/` — Electron kabuğu ve macOS build script'i
- `design/` — görsel referanslar
- `API.md` — backend API sözleşmesi

Kişisel veriler (`backend/data/`, token'lar dahil) repoya girmez.
