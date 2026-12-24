import os
import json
import uuid
import requests
from datetime import datetime, date, timedelta, timezone
from typing import Dict, Any, Optional, List
from pathlib import Path
from config import BASE_DIR, DATA_DIR

YAZIO_TOKEN_FILE = DATA_DIR / "yazio_token.txt"
YAZIO_V22_TOKEN_FILE = DATA_DIR / "yazio_v22_token.txt"
NUTRITION_CACHE_FILE = DATA_DIR / "nutrition_cache.json"
PRODUCTS_CACHE_FILE = DATA_DIR / "products_cache.json"
PROFILE_CACHE_FILE = DATA_DIR / "profile_cache.json"

YAZIO_API_BASE = "https://yzapi.yazio.com"
YAZIO_API_V22 = "v22"
YAZIO_USER_AGENT = os.getenv(
    "YAZIO_USER_AGENT",
    "YAZIO/26.30.1 (com.yazio.ios.YAZIO; build:2607271240; iOS 27.0.0) Ktor",
)
# Public mobile app OAuth client credentials (from yazio-api-specification)
YAZIO_V22_CLIENT_ID = "3_5rbw4kehpugw8ogsc8ck8oo4ogswgckcskc04gcg8kk8k48ssw"
YAZIO_V22_CLIENT_SECRET = "25gdtt1hvdi8gwowoww4oo88sgsw0oo04o0og0kkgwwks8k0k"

class YazioManager:
    """Manager for retrieving nutrition and calorie data from YAZIO."""

    def __init__(self, email: Optional[str] = None, password: Optional[str] = None):
        self.email = email or os.getenv("YAZIO_EMAIL", "")
        self.password = password or os.getenv("YAZIO_PASSWORD", "")
        self.token = os.getenv("YAZIO_TOKEN", "")
        self._v22_token = ""
        self.client = None
        self._init_client()

    def _init_client(self):
        try:
            from yazio_exporter.client import YazioClient
            from yazio_exporter.auth import load_token, login_and_save

            self.client = YazioClient()

            # 1. Try reading from token file or env
            if not self.token and YAZIO_TOKEN_FILE.exists():
                with open(YAZIO_TOKEN_FILE, "r", encoding="utf-8") as f:
                    self.token = f.read().strip()

            if self.token:
                self.client.set_token(self.token)
                return

            # 2. Try logging in if credentials exist
            if self.email and self.password:
                token = login_and_save(self.email, self.password, str(YAZIO_TOKEN_FILE))
                self.token = token
                self.client.set_token(token)
        except Exception as e:
            # Client will stay unauthenticated until credentials provided
            pass

    def is_configured(self) -> bool:
        return bool(self.token or (self.email and self.password))

    def authenticate(self, email: str, password: str) -> bool:
        """Authenticates with YAZIO and caches the token."""
        try:
            from yazio_exporter.client import YazioClient
            from yazio_exporter.auth import login_and_save

            self.email = email
            self.password = password
            self.client = YazioClient()
            token = login_and_save(email, password, str(YAZIO_TOKEN_FILE))
            self.token = token
            self.client.set_token(token)
            return True
        except Exception as e:
            raise RuntimeError(f"Ошибка авторизации в YAZIO: {e}")

    def _execute_with_retry(self, func, *args, **kwargs):
        """Executes a function, auto-refreshing authentication on 401 Unauthorized errors."""
        try:
            return func(*args, **kwargs)
        except Exception as e:
            err_msg = str(e).lower()
            if ("401" in err_msg or "unauthorized" in err_msg or "token" in err_msg) and self.email and self.password:
                print("🔄 YAZIO токен истек, выполняю автоматический повторный вход...")
                try:
                    self.authenticate(self.email, self.password)
                    from yazio_exporter.client import YazioClient
                    new_args = [self.client if isinstance(a, YazioClient) else a for a in args]
                    return func(*new_args, **kwargs)
                except Exception as auth_err:
                    print(f"Ошибка повторной авторизации YAZIO: {auth_err}")
            raise

    def _load_profile_cache(self) -> Optional[Dict[str, Any]]:
        if PROFILE_CACHE_FILE.exists():
            try:
                data = json.loads(PROFILE_CACHE_FILE.read_text(encoding="utf-8"))
                if isinstance(data, dict) and data.get("current_weight_kg") is not None:
                    return data
            except Exception:
                pass
        return None

    def _save_profile_cache(self, profile: Dict[str, Any]) -> None:
        try:
            PROFILE_CACHE_FILE.parent.mkdir(parents=True, exist_ok=True)
            PROFILE_CACHE_FILE.write_text(json.dumps(profile, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception:
            pass

    def _fetch_latest_weight_v22(self, today_str: str) -> Optional[float]:
        """Fallback lookup for the latest logged weight via YAZIO v22 bodyvalues endpoint."""
        try:
            resp = self._v22_request("GET", f"user/bodyvalues/weight/last?date={today_str}", timeout=12)
            if resp.ok:
                data = resp.json()
                val = data.get("value") if isinstance(data, dict) else None
                if isinstance(val, (int, float)) and 30 <= float(val) <= 250:
                    return round(float(val), 1)
        except Exception:
            pass
        return None

    def get_user_profile(self) -> Dict[str, Any]:
        """Fetches live personal metrics (weight, height, age, goal) strictly from YAZIO."""
        if not self.client or not self.token:
            if self.email and self.password:
                self.authenticate(self.email, self.password)
            else:
                raise RuntimeError("YAZIO не авторизован.")

        try:
            from yazio_exporter.export_profile import fetch_user
            from yazio_exporter.export_body import fetch_weight_range

            user = self._execute_with_retry(fetch_user, self.client) or {}

            # Calculate age
            dob_str = user.get("date_of_birth")
            age = 0
            today = datetime.now(timezone(timedelta(hours=6))).date()
            if dob_str:
                dob = datetime.strptime(dob_str, "%Y-%m-%d").date()
                age = today.year - dob.year - ((today.month, today.day) < (dob.month, dob.day))

            # Fetch recent weight (180-day window so occasional weigh-ins are never missed)
            start_d = (today - timedelta(days=180)).strftime("%Y-%m-%d")
            end_d = today.strftime("%Y-%m-%d")
            weights = self._execute_with_retry(fetch_weight_range, self.client, start_d, end_d) or {}

            latest_weight: Optional[float] = None
            if weights:
                latest_date = max(weights.keys())
                latest_weight = round(float(weights[latest_date]), 1)
            if latest_weight is None:
                latest_weight = self._fetch_latest_weight_v22(end_d)
            if latest_weight is None and user.get("start_weight") is not None:
                latest_weight = round(float(user["start_weight"]), 1)

            start_weight = round(float(user["start_weight"]), 1) if user.get("start_weight") is not None else 103.0
            weight_change = round(latest_weight - start_weight, 1) if latest_weight is not None else None

            profile = {
                "sex": user.get("sex", "male"),
                "height_cm": int(user.get("body_height") or 182),
                "age": age or 22,
                "current_weight_kg": latest_weight,
                "start_weight_kg": start_weight,
                "weight_change_kg": weight_change,
                "weight_history": weights,
                "goal": user.get("goal", "lose"),
                "activity_degree": user.get("activity_degree", "high"),
            }
            if latest_weight is not None:
                self._save_profile_cache(profile)
            return profile
        except Exception as e:
            print(f"Error fetching YAZIO user profile ({e}), checking last cached YAZIO profile...")
            cached = self._load_profile_cache()
            if cached:
                return cached
            return {
                "sex": "male",
                "height_cm": 182,
                "age": 22,
                "current_weight_kg": None,
                "start_weight_kg": 103.0,
                "weight_change_kg": None,
                "weight_history": {},
                "goal": "lose",
                "activity_degree": "high",
            }

    def get_daily_summary(self, target_date: Optional[date] = None) -> Dict[str, Any]:
        """Fetches calories and macronutrient breakdown for a given date as a clean dict."""
        if not self.client or not self.token:
            if self.email and self.password:
                self.authenticate(self.email, self.password)
            else:
                return {}

        d = target_date or datetime.now(timezone(timedelta(hours=6))).date()
        from yazio_exporter.export_days import fetch_daily_summary

        try:
            summary = self._execute_with_retry(fetch_daily_summary, self.client, d)
            if not summary:
                return {}

            total_cal = 0.0
            total_prot = 0.0
            total_fat = 0.0
            total_carb = 0.0
            meals_dict = {}

            meal_names_ru = {
                "breakfast": "Завтрак",
                "lunch": "Обед",
                "dinner": "Ужин",
                "snack": "Перекус"
            }

            for m_key, m_val in getattr(summary, "meals", {}).items():
                nut = m_val.get("nutrients", {})
                m_cal = float(nut.get("energy.energy", 0.0))
                m_prot = float(nut.get("nutrient.protein", 0.0))
                m_fat = float(nut.get("nutrient.fat", 0.0))
                m_carb = float(nut.get("nutrient.carb", 0.0))

                total_cal += m_cal
                total_prot += m_prot
                total_fat += m_fat
                total_carb += m_carb

                if m_cal > 0 or m_prot > 0:
                    meals_dict[meal_names_ru.get(m_key, m_key)] = {
                        "calories": round(m_cal, 1),
                        "protein": round(m_prot, 1),
                        "fat": round(m_fat, 1),
                        "carbs": round(m_carb, 1)
                    }

            goals = getattr(summary, "goals", {}) or {}

            return {
                "date": d.strftime("%d.%m.%Y"),
                "raw_date": d.strftime("%Y-%m-%d"),
                "calories": round(total_cal, 1),
                "protein": round(total_prot, 1),
                "fat": round(total_fat, 1),
                "carbs": round(total_carb, 1),
                "water_ml": getattr(summary, "water_intake", 0),
                "steps": getattr(summary, "steps", 0),
                "goals": {
                    "calories": round(goals.get("energy.energy", 0), 1),
                    "protein": round(goals.get("nutrient.protein", 0), 1),
                    "fat": round(goals.get("nutrient.fat", 0), 1),
                    "carbs": round(goals.get("nutrient.carb", 0), 1),
                    "water_ml": goals.get("water", 0),
                    "steps": goals.get("activity.step", 0),
                    "weight_kg": goals.get("bodyvalue.weight", 0)
                },
                "meals": meals_dict
            }
        except Exception as e:
            raise RuntimeError(f"Не удалось получить данные из YAZIO за {d}: {e}")

    def _load_products_cache(self) -> Dict[str, Any]:
        if PRODUCTS_CACHE_FILE.exists():
            try:
                with open(PRODUCTS_CACHE_FILE, "r", encoding="utf-8") as f:
                    return json.load(f)
            except Exception:
                return {}
        return {}

    def _save_products_cache(self, cache: Dict[str, Any]):
        try:
            with open(PRODUCTS_CACHE_FILE, "w", encoding="utf-8") as f:
                json.dump(cache, f, ensure_ascii=False, indent=2)
        except Exception as e:
            pass

    def get_consumed_products(self, target_date: Optional[date] = None) -> Dict[str, Any]:
        """Fetches detailed list of consumed foods and products for a given date with local caching."""
        if not self.client or not self.token:
            if self.email and self.password:
                self.authenticate(self.email, self.password)
            else:
                raise RuntimeError("YAZIO не авторизован.")

        from yazio_exporter.export_days import fetch_consumed
        from yazio_exporter.export_products import fetch_product

        d = target_date or datetime.now(timezone(timedelta(hours=6))).date()
        consumed = self._execute_with_retry(fetch_consumed, self.client, d)
        if not consumed or not getattr(consumed, "products", None):
            return {"date": d.strftime("%d.%m.%Y"), "meals": {}}

        cache = self._load_products_cache()
        cache_updated = False

        meal_names_ru = {
            "breakfast": "Завтрак",
            "lunch": "Обед",
            "dinner": "Ужин",
            "snack": "Перекус"
        }

        meals_dict = {
            "Завтрак": [],
            "Обед": [],
            "Ужин": [],
            "Перекус": []
        }

        for item in consumed.products:
            pid = item.get("product_id")
            amount = item.get("amount", 0)
            daytime = item.get("daytime", "snack")
            meal_key = meal_names_ru.get(daytime, "Перекус")

            prod_info = cache.get(pid)
            if not prod_info:
                try:
                    prod_info = fetch_product(self.client, pid)
                    if prod_info:
                        cache[pid] = prod_info
                        cache_updated = True
                except Exception:
                    prod_info = {"name": "Продукт"}

            name = prod_info.get("name", "Продукт") if prod_info else "Продукт"
            producer = prod_info.get("producer") if prod_info else None

            # Approximate calories if available
            nut = prod_info.get("nutrients", {}) if prod_info else {}
            cal_per_g = float(nut.get("energy.energy", 0.0))
            cal = round(amount * cal_per_g) if cal_per_g > 0 else None

            meals_dict[meal_key].append({
                "name": name,
                "producer": producer,
                "amount_g": amount,
                "calories": cal
            })

        if cache_updated:
            self._save_products_cache(cache)

        filtered_meals = {k: v for k, v in meals_dict.items() if v}

        return {
            "date": d.strftime("%d.%m.%Y"),
            "meals": filtered_meals
        }

    def get_weekly_nutrition(self, days_count: int = 7) -> Dict[str, Any]:
        """Fetches daily nutrition summaries for the past N days and calculates averages."""
        if not self.client or not self.token:
            raise RuntimeError("YAZIO не авторизован.")

        today = datetime.now(timezone(timedelta(hours=6))).date()
        weekday_names = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"]

        days_list = []
        total_cal = 0.0
        total_prot = 0.0
        total_fat = 0.0
        total_carb = 0.0
        logged_days = 0

        for i in range(days_count - 1, -1, -1):
            cur_date = today - timedelta(days=i)
            try:
                summary = self.get_daily_summary(cur_date)
                cal = summary.get("calories", 0.0)
                prot = summary.get("protein", 0.0)
                fat = summary.get("fat", 0.0)
                carb = summary.get("carbs", 0.0)

                is_logged = (cal > 0 or prot > 0)
                if is_logged:
                    total_cal += cal
                    total_prot += prot
                    total_fat += fat
                    total_carb += carb
                    logged_days += 1

                days_list.append({
                    "date": cur_date.strftime("%d.%m"),
                    "full_date": cur_date.strftime("%d.%m.%Y"),
                    "weekday": weekday_names[cur_date.weekday()],
                    "calories": round(cal),
                    "protein": round(prot, 1),
                    "fat": round(fat, 1),
                    "carbs": round(carb, 1),
                    "is_today": (cur_date == today),
                    "is_logged": is_logged
                })
            except Exception:
                continue

        avg_cal = round(total_cal / logged_days) if logged_days > 0 else 0
        avg_prot = round(total_prot / logged_days, 1) if logged_days > 0 else 0
        avg_fat = round(total_fat / logged_days, 1) if logged_days > 0 else 0
        avg_carb = round(total_carb / logged_days, 1) if logged_days > 0 else 0

        return {
            "start_date": (today - timedelta(days=days_count - 1)).strftime("%d.%m"),
            "end_date": today.strftime("%d.%m"),
            "days": days_list,
            "logged_days_count": logged_days,
            "avg_calories": avg_cal,
            "avg_protein": avg_prot,
            "avg_fat": avg_fat,
            "avg_carbs": avg_carb,
            "total_calories": round(total_cal)
        }

    # ==================== WRITE API (v22 custom products & favorites) ====================

    def _v22_headers(self, token: Optional[str] = None) -> Dict[str, str]:
        tok = (token or self._v22_token or self.token or "").strip()
        headers = {
            "User-Agent": YAZIO_USER_AGENT,
            "Accept": "application/json",
            "Content-Type": "application/json",
        }
        if tok:
            headers["Authorization"] = f"Bearer {tok}"
        return headers

    def _load_cached_v22_token(self) -> str:
        if self._v22_token:
            return self._v22_token
        if YAZIO_V22_TOKEN_FILE.exists():
            try:
                tok = YAZIO_V22_TOKEN_FILE.read_text(encoding="utf-8").strip()
                if tok:
                    self._v22_token = tok
                    return tok
            except Exception:
                pass
        return self.token or ""

    def _authenticate_v22(self) -> str:
        """Obtains a fresh OAuth token via YAZIO v22 (falling back to yazio_exporter auth)."""
        if not (self.email and self.password):
            raise RuntimeError("Не заданы YAZIO_EMAIL / YAZIO_PASSWORD для обновления токена.")

        url = f"{YAZIO_API_BASE}/{YAZIO_API_V22}/oauth/token"
        try:
            resp = requests.post(
                url,
                data={
                    "client_id": YAZIO_V22_CLIENT_ID,
                    "client_secret": YAZIO_V22_CLIENT_SECRET,
                    "username": self.email,
                    "password": self.password,
                    "grant_type": "password",
                },
                headers={
                    "User-Agent": YAZIO_USER_AGENT,
                    "Accept": "application/json",
                    "Content-Type": "application/x-www-form-urlencoded",
                },
                timeout=20,
            )
            if resp.ok:
                data = resp.json()
                access_token = (data.get("access_token") or "").strip()
                if access_token:
                    self._v22_token = access_token
                    try:
                        YAZIO_V22_TOKEN_FILE.parent.mkdir(parents=True, exist_ok=True)
                        with open(YAZIO_V22_TOKEN_FILE, "w", encoding="utf-8") as f:
                            f.write(access_token)
                    except Exception:
                        pass
                    return access_token
        except Exception as err:
            print(f"[YAZIO v22 auth] fallback to yazio_exporter: {err}")

        self.authenticate(self.email, self.password)
        self._v22_token = self.token
        return self._v22_token

    def _v22_request(
        self,
        method: str,
        endpoint: str,
        *,
        json_body: Optional[Dict[str, Any]] = None,
        timeout: int = 20,
    ) -> requests.Response:
        """Executes an authenticated request against YAZIO v22 API with 401/403 token auto-refresh."""
        tok = self._load_cached_v22_token()
        if not tok:
            if self.email and self.password:
                tok = self._authenticate_v22()
            else:
                raise RuntimeError("YAZIO не авторизован (нет токена и логина/пароля).")

        url = f"{YAZIO_API_BASE}/{YAZIO_API_V22}/{endpoint.lstrip('/')}"
        resp = requests.request(
            method.upper(),
            url,
            headers=self._v22_headers(tok),
            json=json_body,
            timeout=timeout,
        )

        body_lower = (resp.text or "").lower()
        if resp.status_code == 403 and "version_blocked" in body_lower:
            raise RuntimeError(
                "YAZIO отклонил версию клиента (version_blocked). Нужно обновить переменную YAZIO_USER_AGENT на сервере."
            )

        if resp.status_code in (401, 403) and self.email and self.password:
            print(f"🔄 YAZIO v22 вернул {resp.status_code}, обновляю v22 OAuth токен...")
            tok = self._authenticate_v22()
            resp = requests.request(
                method.upper(),
                url,
                headers=self._v22_headers(tok),
                json=json_body,
                timeout=timeout,
            )
            if resp.status_code == 403 and "version_blocked" in (resp.text or "").lower():
                raise RuntimeError(
                    "YAZIO отклонил версию клиента (version_blocked). Нужно обновить переменную YAZIO_USER_AGENT на сервере."
                )
        return resp

    def list_custom_products(self) -> List[str]:
        """Lists UUIDs of user-created custom products in YAZIO."""
        resp = self._v22_request("GET", "user/products")
        if not resp.ok:
            raise RuntimeError(f"YAZIO list_custom_products error {resp.status_code}: {resp.text[:200]}")
        data = resp.json()
        return data if isinstance(data, list) else []

    def add_favorite_product(
        self,
        product_id: str,
        *,
        amount: float = 100.0,
        base_unit: str = "g",
    ) -> bool:
        """Adds a product UUID to the user's YAZIO Favorites in grams/ml."""
        unit_serving = "milliliter" if str(base_unit or "g").strip().lower() in ("ml", "мл") else "gram"
        payload = {
            "id": str(uuid.uuid4()),
            "product_id": str(product_id),
            "amount": round(max(1.0, float(amount)), 1),
            "serving_quantity": 1.0,
            "serving": unit_serving,
        }
        resp = self._v22_request("PUT", "user/favorites/products", json_body=payload)
        return resp.status_code in (200, 201, 204)

    def create_custom_product(
        self,
        *,
        name: str,
        kcal_per_100g: float,
        protein_per_100g: float,
        fat_per_100g: float,
        carbs_per_100g: float,
        base_unit: str = "g",
        producer: Optional[str] = "Домашнее",
        portion_g: Optional[float] = None,
        fiber_per_100g: Optional[float] = None,
        sugar_per_100g: Optional[float] = None,
        saturated_per_100g: Optional[float] = None,
        add_to_favorites: bool = True,
    ) -> Dict[str, Any]:
        """Creates a private custom product (dish) in YAZIO so any gram weight can be logged.

        YAZIO stores product nutrients per 1 base_unit (1 g or 1 ml), NOT per 100 g.
        """
        clean_name = " ".join(str(name or "").split()).strip()
        if not clean_name:
            raise ValueError("Название блюда не может быть пустым.")
        clean_name = clean_name[:120]

        kcal = float(kcal_per_100g)
        prot = float(protein_per_100g)
        fat = float(fat_per_100g)
        carb = float(carbs_per_100g)

        if not (0.0 <= kcal <= 950.0):
            raise ValueError(f"Некорректная калорийность на 100 г: {kcal}")
        if not (0.0 <= prot <= 100.0 and 0.0 <= fat <= 100.0 and 0.0 <= carb <= 100.0):
            raise ValueError(f"Некорректные БЖУ на 100 г: Б={prot}, Ж={fat}, У={carb}")

        unit = "ml" if str(base_unit or "g").strip().lower() in ("ml", "мл") else "g"
        product_id = str(uuid.uuid4())

        # Per 1 g / 1 ml — matches live YAZIO iOS POST /v22/user/products capture
        nutrients: Dict[str, float] = {
            "energy.energy": round(kcal / 100.0, 6),
            "nutrient.protein": round(prot / 100.0, 6),
            "nutrient.fat": round(fat / 100.0, 6),
            "nutrient.carb": round(carb / 100.0, 6),
        }
        if fiber_per_100g is not None and float(fiber_per_100g) >= 0:
            nutrients["nutrient.dietaryfiber"] = round(min(100.0, float(fiber_per_100g)) / 100.0, 6)
        if sugar_per_100g is not None and float(sugar_per_100g) >= 0:
            nutrients["nutrient.sugar"] = round(min(100.0, float(sugar_per_100g)) / 100.0, 6)
        if saturated_per_100g is not None and float(saturated_per_100g) >= 0:
            nutrients["nutrient.saturated"] = round(min(100.0, float(saturated_per_100g)) / 100.0, 6)

        servings: List[Dict[str, Any]] = []
        if portion_g is not None:
            try:
                p_val = float(portion_g)
                if 1.0 <= p_val <= 5000.0:
                    servings.append({"serving": "portion", "amount": round(p_val, 1)})
            except (TypeError, ValueError):
                pass
        if not servings:
            servings.append({"serving": "portion", "amount": 100.0})

        clean_producer = " ".join(str(producer or "").split()).strip()[:80] or None
        payload: Dict[str, Any] = {
            "id": product_id,
            "name": clean_name,
            "category": "miscellaneous",
            "base_unit": unit,
            "is_private": True,
            "producer": clean_producer,
            "nutrients": nutrients,
            "servings": servings,
        }

        resp = self._v22_request("POST", "user/products", json_body=payload)
        if resp.status_code not in (200, 201, 204):
            detail = (resp.text or "").strip()[:240]
            raise RuntimeError(f"YAZIO вернул HTTP {resp.status_code}{(': ' + detail) if detail else ''}")

        favorited = False
        if add_to_favorites:
            try:
                favorited = self.add_favorite_product(
                    product_id,
                    amount=100.0,
                    base_unit=unit,
                )
            except Exception as fav_err:
                print(f"[YAZIO] Favorite product note: {fav_err}")

        return {
            "created": True,
            "product_id": product_id,
            "name": clean_name,
            "producer": clean_producer,
            "base_unit": unit,
            "portion_g": servings[0]["amount"],
            "favorited": favorited,
            "per_100": {
                "calories": round(kcal, 1),
                "protein": round(prot, 1),
                "fat": round(fat, 1),
                "carbs": round(carb, 1),
            },
        }

    def delete_custom_product(self, product_id: str) -> bool:
        """Deletes a user-created custom product from YAZIO by UUID."""
        pid = str(product_id or "").strip()
        if not pid:
            raise ValueError("product_id обязателен.")
        resp = self._v22_request("DELETE", f"user/products/{pid}")
        if resp.status_code not in (200, 204):
            raise RuntimeError(f"YAZIO delete error {resp.status_code}: {(resp.text or '')[:200]}")
        return True
