# Handover для продолжения работы на macOS (MacBook Pro 2019 i7)

Этот файл предназначен для агента Antigravity на macOS, чтобы бесшовно продолжить доработку **My Spotify Suite** на MacBook без потери контекста из Windows-сессии.

---

## 1. Репозиторий и ключевые файлы
- **GitHub:** `https://github.com/sha01n/my-spotify-suite` (ветка `main`, сейчас Private).
- **Главный файл расширения:** `extensions/fractal-gamemode.js` — единый самодостаточный скрипт для Spicetify (CSS + DOM + WebGL шейдеры + логика).
- **Установщик для macOS:** `install-mac.sh`
  - Копирует `extensions/fractal-gamemode.js` в `~/.config/spicetify/Extensions/fractal-gamemode.js`
  - Проверяет права записи в `/Applications/Spotify.app/Contents/Resources` (на macOS Sequoia/Sonoma требуется: **Системные настройки → Конфиденциальность и безопасность → Управление приложениями → Терминал**, затем перезапуск `Cmd+Q`)
  - Обновляет Spicetify до актуальной версии (`>= 2.46.7`), делает `spicetify restore` и `spicetify backup apply`.

### Быстрая проверка/применение правок на macOS:
После редактирования `extensions/fractal-gamemode.js` в репозитории на Mac:
```bash
cp -f ~/my-spotify-suite/extensions/fractal-gamemode.js ~/.config/spicetify/Extensions/fractal-gamemode.js
spicetify apply
```

---

## 2. Что уже реализовано в `extensions/fractal-gamemode.js`
1. **3 плавных WebGL-шейдера:**
   - `0`: `🌌 1. Неоновая Аврора` (`renderAuroraWaves`) — плавные волны северного сияния.
   - `1`: `🌊 2. Жидкостный Градиент` (`renderLiquidGradient`) — перетекающий градиент в палитре трека.
   - `2` (по умолчанию): `🚀 3. Скорость света (Звёзды)` (`renderLightspeedStars`) — 3-слойный гиперпрыжок со шлейфами.
2. **Два режима визуала:**
   - **Живой фон (`🎨 Фон: ON`):** WebGL `<canvas>` (`#agy-visualizer-overlay.bg-mode`) на весь экран (`inset: 0`, `z-index: 0`), поверх него единое полупрозрачное матовое стекло на `.Root__main-view`, `.Root__nav-bar`, `.Root__right-sidebar` (`--agy-panel-alpha`).
   - **Полноэкранный плеер (`🌌 Экран`):** оверлей (`z-index: 9990`) с управлением треками, перемоткой `-5/+5 сек`, скроллом прогресса, громкостью и нижней панелью переключения режимов.
   - **Настройки (`⚙️`):** модальное окно с пресетами (`Дзен`, `Поток`, `Клуб`), прозрачностью панелей, лимитом FPS фона (`15–60 FPS`, по умолчанию `30 FPS`), яркостью, плавностью, скоростью, реакцией на бит, зумом и палитрами.
3. **Оптимизации производительности (важно сохранить!):**
   - `scheduleNextFrame()` в режиме фона спит через `setTimeout` до следующего кадра (без холостых 120/240 Гц пробуждений), в фоне/на паузе сбрасывает FPS до `12–15 FPS`, при сворачивании (`document.hidden`) останавливается в `0%`.
   - В `renderLoop()` используются `window.innerWidth` / `window.innerHeight` (никаких `clientWidth` внутри цикла, чтобы не вызывать layout reflow при наведении).
   - У тултипов (`.tippy-box`, `.main-contextMenu-tippy`, `[role="tooltip"]`) и выпадающих меню отключён `backdrop-filter: blur(...)` и анимации, чтобы не было микрофризов при наведении на кнопки Play.
   - На `.Root__main-view` стоит `contain: layout style`.
4. **Что уже пофикшено в CSS под Spotify `1.3.9`:**
   - Убраны прямоугольные швы и затемняющие шторки на главной, в плейлистах (`.playlist-playlist-actionBarBackground-background`, `.main-actionBarBackground-background`, `.main-entityHeader-backgroundColor`), на странице артиста (40vh скролл-шторка `.venMPE3QitySGonlITLf:after`, `.AE3dcjFNJ9068_vrnLB6:after`, `[data-testid="overscroll-background"]`), с плавным растворением фото артиста через `--scroll`.
   - Сделан плотный тёмный фон (`rgba(12, 13, 21, 0.96)`) на внутренней карточке поиска (`#search-dropdown > div`, `.ATzSlFakPhgCcp6m2wgQ`), контекстных меню и модалках.
   - Убран сплошной фон и правый шов в режиме текста песен (Lyrics) и полноэкранном Cinema NowPlaying (`body.agy-cinema-active` через лёгкий `MutationObserver` с `subtree: false`, без тяжёлых `:has()` на `.Root__top-container`).
   - Вызов `http://127.0.0.1:29876/status` (для Windows CS2 Guard) обёрнут в `try/catch` и на macOS просто молча игнорируется.

---

## 3. На что обратить внимание при доработке интерфейса на macOS
На MacBook (macOS + Retina + своя версия Spotify) возможны следующие отличия, которые нужно проверить с пользователем по его скринам:
1. **Верхняя панель (`Root__globalNav`) и «светофоры» macOS (`🔴 🟡 🟢`):**
   - На macOS слева в топбаре есть отступ под системные кнопки окна, а `.spotify__os--is-macos` может иметь другие CSS-классы, `padding` или области перетаскивания (`-webkit-app-region: drag`) рядом с кнопками `#agy-topbar-wrap` (`🎨 Фон`, `🌌 Экран`, `⚙️`, `🎮 CS2`).
   - Кнопку `🎮 CS2` на macOS при желании пользователя можно скрывать (или оставлять — уточнить).
2. **Другая версия клиента Spotify на Mac (`xpui`):**
   - В Spotify для Windows использовались обфусцированные классы из билда `1.3.9.2055` (например `.ATzSlFakPhgCcp6m2wgQ`, `.venMPE3QitySGonlITLf`, `.AE3dcjFNJ9068_vrnLB6`, `.MlWLm9_5qALi6Ay0_OCr`, `.Ii0P5lvVrAzHgsutQTVz`, `.wtCMUhX_QmNKSCghbq4h`).
   - Если на Mac версия Spotify отличается, часть обфусцированных хэш-классов может не совпадать — их легко найти скриптом в `/Applications/Spotify.app/Contents/Resources/Apps/xpui/*.css` (или через DevTools в Spotify после `spicetify enable-devtools`).
3. **Retina (2x DPR) и нагрев на MacBook Pro 2019 Intel i7:**
   - В `renderLoop()` масштаб канваса считается от `window.innerWidth * baseScale` (не от `devicePixelRatio`), что уже защищает MacBook Intel от лишней нагрузки на Retina-экране. Не увеличивать `baseScale` без необходимости.
4. **Скроллбары и отступы на macOS:**
   - В `xpui-snapshot.css` есть специфичные правила `.spotify__os--is-macos ::-webkit-scrollbar-thumb` и другие отступы контейнеров.

---

## 4. Как продолжить работу в новой сессии на MacBook
1. Открой папку `~/my-spotify-suite` в Antigravity на MacBook.
2. Попроси агента прочитать `HANDOVER_MAC.md` и покажи ему скриншоты того, что на Mac отображается криво.
3. После правок на Mac не забудь сделать `git add extensions/fractal-gamemode.js && git commit -m "..." && git push`, чтобы синхронизировать фиксы и для Windows-ПК.
