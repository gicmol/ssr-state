# SSR State

Автор: **bugkachu** · © 2026

Розширення Chrome з двома вкладками в DevTools:

- **SSR State** — після кожної дії на сторінці checkout викликає `GetState` і підсвічує, що змінилось (`~` змінилось, `+` зʼявилось, `−` зникло). Ходить у gRPC через локальний міст (`127.0.0.1:7777`, чистий Node.js, server reflection).
- **Redis Forms** — фільтр ключів `form:*` з Redis Commander: кілька Redis, requisites, paymentRequisite, viewOptions, позначки NEW / changed. Також відкривається окремою вкладкою по іконці розширення або Alt+Shift+F.

Детальна інструкція з налаштуваннями й типовими проблемами — у вікі команди.

## Встановлення (один раз)

Потрібні Node.js 18+ і git (`brew install node git`).

```bash
git clone https://github.com/gicmol/ssr-state.git ~/tools/ssr-state
cd ~/tools/ssr-state && bash install.sh
```

Далі `chrome://extensions` → *Developer mode* → *Load unpacked* → папка `~/tools/ssr-state`. Перевідкрий DevTools — поруч з Network будуть вкладки **SSR State** і **Redis Forms**.

Якщо перенесеш папку — `bash install.sh` ще раз. Прибрати реєстрацію моста — `./uninstall.sh`.

## Оновлення

У вкладці SSR State зʼявляється **«Є оновлення … [⟳ Оновити]»** — кнопка робить `git pull` і перезапускає розширення, потім перевідкрий DevTools. Вручну: `cd ~/tools/ssr-state && git pull` і ↻ на `chrome://extensions`. Обидві вкладки оновлюються разом.

## Випуск версії (для автора)

```bash
./release.sh 0.7.0 "що змінилось"
```

Піднімає версію в обох `manifest.json`, комітить і пушить.
