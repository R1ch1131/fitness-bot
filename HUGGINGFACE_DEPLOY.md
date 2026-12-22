# Переезд FitPulse на бесплатный Hugging Face Spaces (2 vCPU, 16 ГБ ОЗУ)

## Почему это лучше бесплатного Render
- **16 ГБ ОЗУ и 2 ядра** (против 512 МБ и 0.1 CPU на Render).
- Засыпает только через **48 часов** бездействия (а не через 15 минут) — с пингом `cron-job.org` раз в 30–60 минут **работает 24/7 без холодных стартов и `429`**.
- **Полная приватность:** с настроенным `HEALTH_IMPORT_TOKEN` весь API закрыт на замок (`Authorization: Bearer <ключ>`). Посторонние по ссылке видят только пустую заглушку, а все API-ключи лежат в зашифрованных **Secrets** Space.
- **Все твои данные сохраняются**, потому что база хранится в твоём же **Upstash Redis**.

---

## Шаг 1. Создай Docker Space на Hugging Face (1 минута)
1. Зарегистрируйся / войди на https://huggingface.co (зарубежная карта не нужна).
2. Открой https://huggingface.co/new-space:
   - **Space name:** `fitpulse`
   - **License:** `mit`
   - **Select the Space SDK:** выбери **Docker** → **Blank**
   - **Space hardware:** **CPU basic · 2 vCPU · 16 GB · Free**
   - Нажми **Create Space**.

---

## Шаг 2. Перенеси ключи в Secrets (2 минуты)
В созданном Space открой вкладку **Settings → Variables and secrets → New secret** и перенеси свои переменные с Render (из Render Dashboard → `fitness-bot` → Environment):
- `HEALTH_IMPORT_TOKEN` *(обязательно! Этот ключ закрывает весь API на замок + используется в iPhone, расширении и Командах Apple Health)*
- `HEVY_API_KEY`
- `YAZIO_EMAIL` и `YAZIO_PASSWORD` *(или те переменные YAZIO, что у тебя заданы на Render)*
- `GEMINI_API_KEY`
- `UPSTASH_REDIS_REST_URL` и `UPSTASH_REDIS_REST_TOKEN`
- `TELEGRAM_BOT_TOKEN` и `TELEGRAM_USER_CHAT_ID`
- `STEAM_API_KEY` и `STEAM_ID` *(если используешь Steam)*
- `TMDB_READ_TOKEN` *(для поиска постеров фильмов/сериалов/аниме)*
- `SERPER_API_KEY` *(для поиска фото энергетиков)*

*(Telegram webhook переключится на новый адрес Hugging Face автоматически через встроенную переменную `SPACE_HOST`!)*

---

## Шаг 3. Залей код в Space (1 минута)
Открой PowerShell в папке репозитория и запушь код в свой Space (замени `ТВОЙ_НИК` на свой логин на Hugging Face; при запросе пароля вставь Access Token с правами Write с https://huggingface.co/settings/tokens):

```powershell
cd C:\Users\cfyz1\.gemini\antigravity\scratch\fitness-bot
git remote add hf https://huggingface.co/spaces/ТВОЙ_НИК/fitpulse
git push hf main
```

Через ~1–2 минуты во вкладке **App** статус станет **Running**, а адрес сервера будет:
`https://ТВОЙ_НИК-fitpulse.hf.space`

Проверь в браузере:
- `https://ТВОЙ_НИК-fitpulse.hf.space/` → покажет заглушку «Личный сервер закрыт ключом доступа»
- `https://ТВОЙ_НИК-fitpulse.hf.space/health` → `{"status":"ok",...}`
- `https://ТВОЙ_НИК-fitpulse.hf.space/api/habits` → `401 Доступ закрыт` (проверка замка!)

---

## Шаг 4. Переключи клиенты на новый адрес (2 минуты)
1. **iPhone (FitPulse):** открой колокольчик → внизу «Подключение к бэкенду» → вставь новый URL `https://ТВОЙ_НИК-fitpulse.hf.space` и свой `HEALTH_IMPORT_TOKEN` → **«Сохранить сервер и ключ»**.
2. **Расширение Yanima (ПК):** обнови расширение (`↻` в `chrome://extensions`, станет версия **1.6.0**) → нажми на иконку расширения → вставь новый URL и `HEALTH_IMPORT_TOKEN` → **«Сохранить настройки»**.
3. **cron-job.org:** измени URL в `FitPulse Keep-Alive` на `https://ТВОЙ_НИК-fitpulse.hf.space/health` (можно раз в 30 минут).
4. **Команда Apple Health на iPhone:** замени URL на `https://ТВОЙ_НИК-fitpulse.hf.space/api/health/sleep` (заголовок `Authorization: Bearer ...` уже стоит тот же!).
5. **Старый Render:** после проверки зайди на Render и нажми **Suspend** у старого сервиса, чтобы он не перехватывал Telegram webhook.
