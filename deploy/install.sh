#!/usr/bin/env bash
# Установка и обновление «Антивора» на сервере tea-master-team.ru.
# Запускать под root:  bash /home/ivanc1539/anti-theft-mp/deploy/install.sh
# Повторный запуск безопасен: обновит код, ничего не сотрёт (.env и data/ остаются).
set -euo pipefail

U=ivanc1539
APP=/home/$U/anti-theft-mp
SITE_ENV=/home/$U/tea-market-v2/backend/.env
NGINX_DIR=/home/$U/conf/web/tea-master-team.ru
R="runuser -u $U -- env -u NODE_ENV HOME=/home/$U"

step() { echo; echo "=== $* ==="; }

step "1/7 Код"
if [ ! -d "$APP/.git" ]; then
  $R git clone https://github.com/Mark2803/Anti-Theft-MP.git "$APP"
else
  cd "$APP" && $R git pull --ff-only
fi
cd "$APP"

step "2/7 Библиотеки (Playwright)"
# onnxruntime-node (нейросеть для проверки на ПК): на сервере без дополнительных файлов CUDA (~280 МБ).
$R ONNXRUNTIME_NODE_INSTALL=skip npm install --omit=dev --no-audit --no-fund

step "3/7 Браузер для робота"
# apt с ограничением по времени: зеркало ru.archive.ubuntu.com иногда «висит» на «Waiting for headers»
# (01.12.2026), и вся установка останавливалась. Ждём не дольше 20 с на запрос, одна повторная попытка.
APT_OPTS="-o Acquire::http::Timeout=20 -o Acquire::https::Timeout=20 -o Acquire::Retries=1"
CHROME_BIN=""
# Робот работает с компьютера Марка (RUN_MODE=pc) — браузер на сервере не нужен, apt не трогаем.
# Поставить всё равно: FORCE_BROWSER=1 bash deploy/install.sh
if [ -f .env ] && grep -q '^RUN_MODE=pc' .env && [ "${FORCE_BROWSER:-0}" != "1" ]; then
  echo "Робот работает с компьютера — браузер и системные библиотеки на сервере не нужны, пропускаю (apt не запускается)."
  CHROME_BIN=$(command -v google-chrome-stable || true)
else
  # Системные библиотеки для Chromium (нужен root), затем сам браузер — для пользователя сайта.
  # Список пакетов берём у Playwright, а ставим сами: если какое-то стороннее хранилище
  # (например, пакеты PHP) временно отдаёт битый список, «apt-get update» падает,
  # и стандартный установщик Playwright останавливается целиком. Нам это хранилище не нужно.
  DRY=$(timeout 60 npx --yes playwright install-deps --dry-run chromium 2>&1 || true)
  PKGS=$(printf '%s\n' "$DRY" | grep -o 'apt-get install -y --no-install-recommends [^"]*' | head -1 | sed 's/apt-get install -y --no-install-recommends //' || true)
  if [ -z "$PKGS" ]; then
    echo "Playwright не выдал список библиотек (ответ: $(printf '%s' "$DRY" | head -c 300))"
    echo "Беру готовый список для Ubuntu 24.04."
    PKGS="libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libatspi2.0-0t64 libcairo2 libcups2t64 libdbus-1-3 libdrm2 libgbm1 libglib2.0-0t64 libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 fonts-noto-color-emoji fonts-liberation fonts-freefont-ttf libfontconfig1 libfreetype6 xfonts-cyrillic"
  fi
  echo "Ставлю библиотеки: $PKGS"
  timeout 180 apt-get $APT_OPTS update || echo "(хранилища Ubuntu не ответили за 3 минуты — продолжаю без обновления списка)"
  timeout 600 env DEBIAN_FRONTEND=noninteractive apt-get $APT_OPTS install -y --no-install-recommends $PKGS || echo "! Библиотеки для браузера не поставились (зеркало не отвечает?) — продолжаю установку кода. Как сменить зеркало — README, раздел «Установка зависла на apt»."

  # Сам браузер. Хранилище Playwright (cdn.playwright.dev) с этого сервера не открывается,
  # поэтому сначала ставим обычный Google Chrome из хранилища Google, и только если не вышло —
  # пробуем скачать Chromium от Playwright.
  if command -v google-chrome-stable >/dev/null; then
    CHROME_BIN=$(command -v google-chrome-stable)
    echo "Google Chrome уже установлен: $($CHROME_BIN --version)"
  else
    echo "Скачиваю Google Chrome с dl.google.com…"
    if curl -fL --connect-timeout 20 --max-time 600 -o /tmp/google-chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb; then
      timeout 600 env DEBIAN_FRONTEND=noninteractive apt-get $APT_OPTS install -y /tmp/google-chrome.deb && CHROME_BIN=$(command -v google-chrome-stable || true)
      rm -f /tmp/google-chrome.deb
    fi
  fi
  if [ -n "$CHROME_BIN" ]; then
    echo "Робот будет работать через $($CHROME_BIN --version)"
  else
    echo "Google Chrome поставить не удалось — пробую Chromium от Playwright…"
    timeout 600 $R npx --yes playwright install chromium || echo "! Chromium не скачался — робот на сервере работать не сможет (на компьютере это не мешает)."
  fi
fi

step "4/7 Настройки .env"
if [ ! -f .env ]; then
  $R cp .env.example .env
  SECRET=$(openssl rand -hex 32)
  DB=$(grep -E '^DATABASE_URL=' "$SITE_ENV" | head -1 | cut -d= -f2- | tr -d '"' | tr -d "'")
  if [ -z "$DB" ]; then echo "Не нашёл DATABASE_URL в $SITE_ENV — впишите его в $APP/.env вручную (nano .env)"; fi
  SECRET="$SECRET" DB="$DB" awk '
    /^SESSION_SECRET=/ { print "SESSION_SECRET=" ENVIRON["SECRET"]; next }
    /^DATABASE_URL=/   { print "DATABASE_URL=" ENVIRON["DB"]; next }
    { print }' .env > .env.new
  mv .env.new .env
  chown $U:$U .env
  chmod 600 .env
  echo ".env создан (секрет сгенерирован, база — как у сайта)."
else
  echo ".env уже есть — не трогаю."
fi
# Ключ для робота на компьютере Марка и режим «робот работает с компьютера» (решение Марка 27.11.2026).
if ! grep -q '^AGENT_TOKEN=.\{32,\}' .env; then
  sed -i '/^AGENT_TOKEN=/d' .env
  echo "AGENT_TOKEN=$(openssl rand -hex 24)" >> .env
  echo "Создан ключ робота AGENT_TOKEN."
fi
grep -q '^RUN_MODE=' .env || echo "RUN_MODE=pc" >> .env
# Свои SKU для TXT (03.12.2026): общий ключ «Антивора» и «Менеджмента» — создаётся сам и вписывается в оба .env.
MGMT_ENV=/home/$U/managment/backend/.env
grep -q '^OWN_SKUS_URL=.' .env || { sed -i '/^OWN_SKUS_URL=/d' .env; echo "OWN_SKUS_URL=http://127.0.0.1:3100/management/api/own-skus" >> .env; }
if ! grep -q '^OWN_SKUS_TOKEN=.\{32,\}' .env; then
  KEY=$(grep -s '^OWN_SKUS_TOKEN=' "$MGMT_ENV" | cut -d= -f2- || true)
  [ ${#KEY} -ge 32 ] || KEY=$(openssl rand -hex 32)
  sed -i '/^OWN_SKUS_TOKEN=/d' .env
  echo "OWN_SKUS_TOKEN=$KEY" >> .env
  echo "Создан ключ OWN_SKUS_TOKEN (свои SKU из «Менеджмента»)."
fi
KEY=$(grep '^OWN_SKUS_TOKEN=' .env | cut -d= -f2-)
if [ -f "$MGMT_ENV" ]; then
  if ! grep -qx "OWN_SKUS_TOKEN=$KEY" "$MGMT_ENV"; then
    sed -i '/^OWN_SKUS_TOKEN=/d' "$MGMT_ENV"
    echo "OWN_SKUS_TOKEN=$KEY" >> "$MGMT_ENV"
    systemctl restart management-backend 2>/dev/null || true
    echo "Ключ OWN_SKUS_TOKEN вписан в «Менеджмент», служба management-backend перезапущена."
  fi
else
  echo "Не нашёл $MGMT_ENV — свои SKU будут браться только из настроек «Антивора»."
fi
chown $U:$U .env && chmod 600 .env
# Путь к Chrome — в .env (меняем только эту строку).
if [ -n "$CHROME_BIN" ]; then
  CHROME_BIN="$CHROME_BIN" awk '/^CHROME_PATH=/ { print "CHROME_PATH=" ENVIRON["CHROME_BIN"]; f=1; next } { print } END { if (!f) print "CHROME_PATH=" ENVIRON["CHROME_BIN"] }' .env > .env.new
  mv .env.new .env && chown $U:$U .env && chmod 600 .env
  echo "CHROME_PATH=$CHROME_BIN записан в .env"
fi

step "5/7 Автотесты"
$R npm test 2>&1 | grep -E '^# (pass|fail)'

step "6/7 Службы: страница + ночной запуск робота"
cp deploy/anti-theft.service deploy/anti-theft-ozon.service deploy/anti-theft-ozon.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable anti-theft >/dev/null
systemctl restart anti-theft
if grep -q '^RUN_MODE=pc' .env; then
  # Робот работает с компьютера Марка — ночной запуск на сервере выключен.
  systemctl disable --now anti-theft-ozon.timer >/dev/null 2>&1 || true
  echo "Режим: робот запускается с компьютера (ночной запуск на сервере выключен)."
else
  systemctl enable anti-theft-ozon.timer >/dev/null
  systemctl restart anti-theft-ozon.timer
fi

step "7/7 nginx"
cp deploy/nginx.ssl.conf_anti-theft "$NGINX_DIR/"
nginx -t && systemctl reload nginx

sleep 2
echo
echo "Страница:     $(systemctl is-active anti-theft)  $(curl -s http://127.0.0.1:3420/api/health)"
if grep -q '^RUN_MODE=pc' .env; then
  echo "Ключ робота для приложения на компьютере (скопируйте целиком):"
  echo "  $(grep '^AGENT_TOKEN=' .env | cut -d= -f2-)"
else
  echo "Ночной робот: $(systemctl list-timers anti-theft-ozon.timer --no-legend | awk '{print "следующий запуск " $1, $2, $3}')"
fi
echo "Свои SKU:     $(curl -s -o /dev/null -w '%{http_code}' -H "X-Service-Token: $(grep '^OWN_SKUS_TOKEN=' .env | cut -d= -f2-)" http://127.0.0.1:3100/management/api/own-skus) (200 — «Менеджмент» отдаёт список своих SKU)"
echo "Готово."
