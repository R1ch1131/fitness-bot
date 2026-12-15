export interface MealProduct {
  name: string;
  amount: number;
  calories: number;
  protein?: number;
  fat?: number;
  carbs?: number;
}

export interface MealCategory {
  title: string;
  calories: number;
  products: MealProduct[];
}

export interface NutritionData {
  calories: number;
  calories_goal: number;
  protein: number;
  protein_goal: number;
  carbs: number;
  fat: number;
  water_ml: number;
  meals: Record<string, MealCategory>;
}

export interface NextRoutinePreview {
  routine_title: string;
  exercises: {
    title: string;
    target_sets: number;
    target_reps: string;
    last_weight: string;
  }[];
}

export interface TodayWorkout {
  title: string;
  total_tonnage_kg: number;
  total_working_sets: number;
  date: string;
}

export interface WorkoutStatus {
  today_completed: boolean;
  today_workout?: TodayWorkout | null;
  next_routine?: NextRoutinePreview | null;
}

export interface WeightEntry {
  date: string;
  weight: number;
}

export interface UserProfile {
  current_weight: number;
  start_weight: number;
  goal_weight: number;
  weight_history: WeightEntry[];
}

export interface DashboardData {
  date: string;
  date_formatted?: string;
  weekday: string;
  weekday_short?: string;
  time: string;
  week_dates?: Record<string, string>;
  nutrition: NutritionData;
  workout: WorkoutStatus;
  profile: UserProfile;
}

export interface HabitItem {
  id: string;
  title: string;
  category: string;
  target_days: number;
  history: Record<string, boolean>;
  created_at: string;
  current_streak: number;
  record_streak: number;
}

export interface HabitsResponse {
  habits: HabitItem[];
  today_summary: string;
}

export interface GoalForecast {
  source?: 'apple_health' | 'yazio';
  as_of: string;
  measured_on: string | null;
  start_weight: number;
  current_weight: number | null;
  goal_weight: number;
  lost_kg: number | null;
  remaining_kg: number | null;
  progress_percent: number | null;
  rate_kg_week: number | null;
  status: 'insufficient' | 'stale' | 'reached' | 'projected' | 'not_losing';
  sample_count: number;
  span_days: number;
  milestones: {
    weight: number;
    reached: boolean;
    eta: string | null;
    weeks: number | null;
  }[];
}

export interface WeeklyDayItem {
  date: string;
  weekday: string;
  calories: number;
  protein: number;
  fat: number;
  carbs: number;
  is_logged: boolean;
  is_future: boolean;
  workout_count: number;
  workout_titles: string[];
  tonnage_kg: number;
}

export interface WeeklyResponse {
  goal_forecast?: GoalForecast;
  period_start: string;
  period_end: string;
  as_of: string;
  workout_count: number;
  tonnage_kg: number;
  weight_change: number | null;
  warnings: string[];
  report_markdown: string;
  days: WeeklyDayItem[];
  averages: {
    calories: number | null;
    protein: number | null;
    fat: number | null;
    carbs: number | null;
    tracked_days: number;
  };
}

export interface SleepNight {
  date: string;
  start?: string | null;
  end?: string | null;
  sleep_minutes: number | null;
  core_minutes: number;
  deep_minutes: number;
  rem_minutes: number;
  asleep_minutes: number;
  awake_minutes: number;
}

export interface SleepResponse {
  nights: SleepNight[];
  tracked_nights: number;
  average_minutes: number | null;
  imported_at: string | null;
}

export type MediaKind = 'game' | 'movie' | 'series' | 'anime';
export type MediaStatus = 'planned' | 'active' | 'finished';

export interface CatalogInfo {
  source?: string;
  external_id?: string;
  title?: string;
  description_source?: string | null;
  image?: string | null;
  poster_source?: string | null;
  author?: string;
  year?: string;
  genres?: string[];
  description?: string;
  pages?: number | null;
  episodes?: number | null;
  seasons?: number | null;
  runtime?: number | null;
  score?: number | null;
  studio?: string;
  publisher?: string;
  original_title?: string;
}

export interface CatalogPosterOption {
  id: string | number;
  title: string;
  year?: string;
  image: string;
  url?: string;
}

export interface MediaDraft {
  title: string;
  kind: MediaKind;
  status: MediaStatus;
  progress: number;
  total: number | null;
  rating: number | null;
  notes: string;
  cover_image?: string | null;
  catalog?: CatalogInfo | null;
  manual_playtime_minutes?: number | null;
}

export interface MediaItem extends MediaDraft {
  id: string;
  updated_at: string;
  steam_appid?: number;
  steam_playtime_minutes?: number;
  steam_last_played?: number;
  steam_recent_minutes?: number;
  steam_header_image?: string | null;
  steam_genres?: string[];
  steam_achievements?: { unlocked: number; total: number };
}

export interface EnergyDrink {
  id: string;
  title: string;
  image: string | null;
  rating: number | null;
  notes: string;
  image_source?: 'UPCitemdb' | 'Open Food Facts' | 'Serper' | null;
  image_page?: string | null;
}

export interface EnergySearchResult {
  id: string;
  title: string;
  brand: string;
  quantity: string;
  image: string;
  source?: 'UPCitemdb' | 'Open Food Facts' | 'Serper';
  image_page?: string | null;
}

export interface BookItem {
  id: string;
  title: string;
  author: string;
  category: string;
  status: 'reading' | 'finished' | 'planned';
  current_page?: number;
  total_pages?: number;
  rating?: number;
  notes?: string;
  finished_date?: string;
  created_at: string;
  cover_image?: string | null;
  catalog?: CatalogInfo | null;
}

export interface BooksResponse {
  books: BookItem[];
  stats: {
    total: number;
    finished: number;
    reading: number;
    planned: number;
    total_pages_read: number;
    library_total_pages?: number;
  };
}

export interface ReminderDraft {
  title: string;
  body: string;
  time: string; // HH:MM
  weekdays: number[]; // 0 = Пн .. 6 = Вс
  enabled: boolean;
}

export interface ReminderItem extends ReminderDraft {
  id: string;
  created_at?: string;
  next_run?: string | null;
}

export interface ServerNotificationSettings {
  gym: { enabled: boolean; time: string };
  laundry: { enabled: boolean; time: string };
  nutrition: { enabled: boolean; time: string };
  weekly: { enabled: boolean; time: string };
  checkin: { enabled: boolean; delay_minutes: number };
}

export interface LocalBuiltInSchedule {
  gymEnabled: boolean;
  gymTime: string; // HH:MM, Пн–Пт
  laundryEnabled: boolean;
  laundryTime: string; // HH:MM, ежедневно
}

export interface ChatMessage {
  id: string;
  sender: 'user' | 'coach';
  text: string;
  timestamp: string;
}
