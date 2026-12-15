# Бесплатный 24/7 Keep-Alive для Render (чтобы уведомления Hevy и вечерний отчёт не опаздывали)

Бесплатный Render даёт **750 часов/месяц**, а в 31-дневном месяце — **744 часа**.
Если на аккаунте Render работает только один Web Service (`fitness-bot`), он может **вообще не засыпать 24/7 за $0**, если на него приходит хотя бы один HTTP-запрос каждые 5–10 минут (до истечения 15-минутного таймера сна).

GitHub Actions `cron: '*/5 * * * *'` для этого не подходит: GitHub часто задерживает или пропускает запуски на 15–120+ минут, из-за чего Render засыпает и опрос после тренировки приходит на несколько часов позже.

Ниже — два полностью бесплатных способа с точной доставкой.

---

## Способ 1 (самый простой, 2 минуты): cron-job.org

1. Зарегистрируйся бесплатно на https://cron-job.org.
2. Нажми **Create Cronjob**:
   - **Title:** `FitPulse Keep-Alive`
   - **URL:** `https://fitness-bot-9f8m.onrender.com/health`
   - **Execution schedule:** `Every 5 minutes` (или `Every 10 minutes`)
   - **Request method:** `GET`
   - Сохрани.
3. *(Опционально, но рекомендуется как страховка после рестартов Render)* Создай второй cronjob:
   - **Title:** `FitPulse Scheduler Tick`
   - **URL:** `https://fitness-bot-9f8m.onrender.com/api/scheduler/tick`
   - **Execution schedule:** `Every 5 minutes`
   - **Request method:** `POST`
   - **Headers:**
     - `Authorization`: `Bearer <значение APP_SCHEDULER_TOKEN из GitHub Secrets>`
     - `Content-Type`: `application/json`
   - **Body:** `{}`

Готово — Render перестанет засыпать, фоновый монитор Hevy будет проверять новые тренировки каждые 20–90 секунд, и опрос в Telegram придёт ровно через 20 минут после окончания тренировки.

---

## Способ 2: Cloudflare Worker (100 000 запросов/день бесплатно)

1. Установи Wrangler и войди в бесплатный аккаунт Cloudflare:
   ```powershell
   cd integrations/keepalive-worker
   npx wrangler login
   ```
2. Задай секрет планировщика (тот же `APP_SCHEDULER_TOKEN`, что и в GitHub Secrets):
   ```powershell
   npx wrangler secret put APP_SCHEDULER_TOKEN
   ```
3. Задеплой:
   ```powershell
   npx wrangler deploy
   ```

Worker будет сам запускаться строго каждые 5 минут по расписанию Cloudflare.
