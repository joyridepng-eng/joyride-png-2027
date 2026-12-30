export type UserRole = 'rider' | 'driver' | 'admin';
export type AdminSubRole = 'super_admin' | 'support' | 'finance';
export type DriverApprovalStatus = 'pending' | 'approved' | 'rejected' | 'suspended';
export type DriverLevel = 'Bronze' | 'Silver' | 'Gold';
export type VehicleClass = 'economy_cab' | 'standard_taxi' | 'executive_cab' | 'family_cab';
export type ServiceTierMode = 'instant' | 'scheduled' | 'charter';

export type TripStatus =
  | 'searching'
  | 'accepted'
  | 'arrived'
  | 'started'
  | 'completed'
  | 'paid'
  | 'cancelled';

export type PaymentMethod = 'cash' | 'mobile' | 'card' | 'wallet';
export type PayoutStatus = 'pending' | 'approved' | 'paid' | 'rejected';
export type PngSmsCarrier = 'digicel_png' | 'vodafone_png' | 'telikom_png';

export interface CarrierGatewayStatus {
  carrier: PngSmsCarrier;
  label: string;
  prefixes: string[];
  mode: 'live_gateway' | 'preview_relay';
  sender_id: string;
  messages_sent: number;
  daily_sent?: number;
  daily_limit?: number;
  consecutive_failures?: number;
}

export interface SmsDeliveryLog {
  id: string;
  carrier: PngSmsCarrier;
  carrier_label: string;
  to_masked: string;
  category: 'otp' | 'sos' | 'broadcast' | 'trip_alert' | 'admin_mfa';
  status: 'sent' | 'simulated' | 'failed' | 'blocked_limit';
  failover_used: boolean;
  created_at: string;
}

export type LedgerAccount =
  | 'customer_cash'
  | 'customer_wallet'
  | 'mobile_money_clearing'
  | 'stripe_clearing'
  | 'driver_payable'
  | 'platform_commission'
  | 'gst_payable'
  | 'refund_expense'
  | 'promo_referral_expense'
  | 'payout_settlement';

export interface LedgerEntryRecord {
  id: string;
  transaction_id: string;
  idempotency_key?: string;
  reference_type: 'trip_payment' | 'wallet_topup' | 'driver_payout' | 'refund' | 'referral_bonus' | 'webhook_settlement';
  reference_id: string;
  account: LedgerAccount;
  direction: 'debit' | 'credit';
  amount_pgk: number;
  description: string;
  created_at: string;
}

export interface ReconciliationSummary {
  balanced: boolean;
  total_debits_pgk: number;
  total_credits_pgk: number;
  discrepancy_pgk: number;
  ledger_entry_count: number;
  transaction_count: number;
  unbalanced_transaction_count?: number;
  driver_wallets_total_pgk: number;
  driver_commission_due_total_pgk?: number;
  pending_payouts_total_pgk?: number;
  rider_wallets_total_pgk: number;
  refunds_total_pgk?: number;
  account_balances_pgk?: Record<string, number>;
  verified_webhook_settlements: number;
  generated_at: string;
}

export interface AdminAccountRecord {
  id: string;
  name: string;
  username?: string;
  email: string;
  sub_role: AdminSubRole;
  active: boolean;
  mfa_enabled: boolean;
  created_at: string;
  created_by?: string;
}

export interface SavedPlaceRecord {
  id: string;
  label: 'Home' | 'Work' | 'Favourite' | string;
  name: string;
  suburb: string;
  lat: number;
  lng: number;
}

export interface WalletTransaction {
  id: string;
  user_id: string;
  type: 'topup' | 'trip_payment' | 'trip_earning' | 'referral_bonus' | 'refund' | 'payout' | 'incentive';
  amount: number;
  description: string;
  method?: string;
  created_at: string;
}

export interface UserRecord {
  id: string;
  name: string;
  username?: string;
  phone: string;
  masked_phone?: string;
  email: string;
  role: UserRole;
  admin_sub_role?: AdminSubRole;
  phone_verified?: boolean;
  is_blocked?: boolean;
  avatar_url?: string;
  wallet_balance?: number;
  referral_code?: string;
  emergency_contact?: string;
  saved_places?: SavedPlaceRecord[];
  created_at: string;
}

export type DriverOperatorType = 'licensed_taxi' | 'private_cab' | 'executive_cab';

export interface DriverRecord {
  id: string;
  user_id: string;
  name: string;
  username?: string;
  phone: string;
  masked_phone: string;
  avatar_url: string;
  operator_type?: DriverOperatorType;
  vehicle_type: string;
  vehicle_class: VehicleClass;
  vehicle_plate: string;
  license_number?: string; // Masked or omitted outside admin documents endpoint
  license_expiry?: string;
  insurance_expiry?: string;
  license_doc_name?: string;
  vehicle_doc_name?: string;
  photo_verified?: boolean;
  status: DriverApprovalStatus;
  level: DriverLevel;
  auto_accept: boolean;
  max_distance_km: number;
  is_online: boolean;
  is_busy?: boolean;
  availability_status?: 'available' | 'busy' | 'offline';
  active_trip_status?: TripStatus | null;
  flagged_for_review?: boolean;
  lat: number;
  lng: number;
  last_loc_ts?: number | null;
  gps_stale?: boolean;
  gps_age_sec?: number | null;
  socket_connected?: boolean;
  is_demo?: boolean;
  rating: number;
  rating_count: number;
  total_trips: number;
  today_earnings: number;
  weekly_earnings?: number;
  monthly_earnings?: number;
  wallet_balance: number;
  commission_due?: number;
  distance_km?: number;
  eta_min?: number;
  revenue_report?: DriverRevenueReport;
}

export interface DriverDailyRevenueRecord {
  date: string; // YYYY-MM-DD in Pacific/Port_Moresby (UTC+10)
  day_label: string; // e.g., "Mon", "Tue", ..., "Today"
  full_label: string; // e.g., "Mon, 19 Dec"
  trips_count: number;
  gross_fare: number;
  owner_share: number;
  company_share: number;
  tips: number;
}

export interface DriverWeeklyRevenueRecord {
  week_start: string; // YYYY-MM-DD (Monday)
  week_end: string; // YYYY-MM-DD (Sunday)
  label: string; // e.g., "This Week" or "Dec 08 – Dec 14"
  trips_count: number;
  gross_fare: number;
  owner_share: number;
  company_share: number;
  tips: number;
}

export interface DriverRevenueReport {
  timezone: string;
  owner_pct: number;
  company_pct: number;
  current_week: DriverWeeklyRevenueRecord;
  daily_records: DriverDailyRevenueRecord[];
  recent_days: DriverDailyRevenueRecord[];
  weekly_records: DriverWeeklyRevenueRecord[];
}

export interface TripRecord {
  id: string;
  rider_id: string;
  rider_name: string;
  rider_phone: string; // Masked for driver
  driver_id: string | null;
  driver_name: string | null;
  driver_phone: string | null; // Masked for rider
  driver_avatar: string | null;
  driver_photo_verified?: boolean;
  vehicle_type: string | null;
  vehicle_class: VehicleClass;
  vehicle_plate: string | null;
  driver_rating: number | null;
  driver_lat?: number | null;
  driver_lng?: number | null;
  driver_heading_deg?: number | null;
  driver_distance_km?: number | null;
  driver_eta_min?: number | null;
  driver_updated_at?: string | null;
  pickup_lat: number;
  pickup_lng: number;
  pickup_address: string;
  dropoff_lat: number;
  dropoff_lng: number;
  dropoff_address: string;
  zone_name: string;
  status: TripStatus;
  start_pin?: string; // Visible ONLY to rider & admin, required by driver to start trip
  pin_verified: boolean;
  share_code: string;
  split_count: number;
  search_radius_km: number;
  fare: number;
  gst_amount: number;
  surge_multiplier: number;
  zone_multiplier: number;
  vehicle_multiplier: number;
  base_fare_applied: number;
  distance_fare_applied: number;
  duration_fare_applied: number;
  discount_applied: number;
  promo_code: string | null;
  driver_earning: number;
  admin_commission: number;
  commission_pct_applied: number;
  gst_pct_applied?: number;
  distance_km: number;
  duration_min: number;
  started_at?: string | null;
  completed_at?: string | null;
  paid_at?: string | null;
  actual_distance_km?: number;
  actual_duration_min?: number;
  live_meter_fare?: number;
  meter_last_lat?: number;
  meter_last_lng?: number;
  receipt_number?: string | null;
  receipt_generated_at?: string | null;
  payment_method: PaymentMethod | null;
  payment_status: 'unpaid' | 'paid' | 'refunded' | 'partial_refund';
  wallet_settled?: boolean;
  tip_amount?: number;
  refunded_amount?: number;
  rider_rated: boolean;
  fraud_flagged?: boolean;
  fraud_reason?: string | null;
  service_mode?: ServiceTierMode;
  charter_hours?: number;
  charter_stops?: string;
  offered_driver_id?: string | null;
  offer_expires_at?: string | null;
  declined_driver_ids?: string[];
  created_at: string;
  updated_at: string;
}

export interface ScheduledTripRecord {
  id: string;
  rider_id: string;
  rider_name: string;
  pickup_lat: number;
  pickup_lng: number;
  pickup_address: string;
  dropoff_lat: number;
  dropoff_lng: number;
  dropoff_address: string;
  vehicle_class: VehicleClass;
  service_mode?: ServiceTierMode;
  charter_hours?: number;
  charter_stops?: string;
  scheduled_for: string;
  estimated_fare: number;
  status: 'scheduled' | 'reminded' | 'dispatched' | 'cancelled';
  created_at: string;
}

export interface PaymentRecord {
  id: string;
  trip_id: string;
  rider_name: string;
  driver_id: string | null;
  driver_name: string | null;
  method: PaymentMethod;
  amount: number;
  gst_amount: number;
  driver_earning: number;
  admin_commission: number;
  tip_amount?: number;
  status: 'pending' | 'paid' | 'refunded' | 'partial_refund';
  refunded_amount?: number;
  created_at: string;
}

export interface RatingRecord {
  id: string;
  trip_id: string;
  from_user_id: string;
  from_user_name: string;
  to_user_id: string;
  stars: number;
  comment: string;
  created_at: string;
}

export interface ZoneMultiplier {
  zone: string;
  multiplier: number;
  lat: number;
  lng: number;
  demand_score: number;
}

export interface PricingSettings {
  pricing_model?: 'distance_per_km';
  base_fare: number;
  per_km: number;
  per_min: number;
  min_fare: number;
  commission_pct: number;
  gst_pct: number;
  auto_surge_enabled: boolean;
  manual_surge_multiplier: number;
  active_surge_multiplier: number;
  vehicle_multipliers: Record<
    VehicleClass,
    { multiplier: number; min_fare: number; label: string; models?: string; seats: number }
  >;
  zones: ZoneMultiplier[];
  updated_at: string;
}

export interface FareEstimate {
  distance_km: number;
  duration_min: number;
  vehicle_class: VehicleClass;
  vehicle_multiplier: number;
  zone_name: string;
  zone_multiplier: number;
  surge_multiplier: number;
  base_fare: number;
  distance_fare: number;
  duration_fare: number;
  gst_amount: number;
  min_fare_applied: boolean;
  discount: number;
  promo_code: string | null;
  fare: number;
  driver_earning: number;
  admin_commission: number;
  commission_pct: number;
  per_km_rate?: number;
  pricing_model?: 'distance_per_km';
  service_mode?: ServiceTierMode;
  charter_hours?: number;
  charter_fee?: number;
  net_excl_gst_pgk?: number;
  gst_pct?: number;
  currency: 'PGK';
}

export interface PayoutRecord {
  id: string;
  driver_id: string;
  driver_name: string;
  driver_phone: string;
  amount: number;
  method: 'BSP Bank Transfer' | 'KunduPei Mobile Money' | 'CellMoni Wallet';
  account_ref: string;
  status: PayoutStatus;
  requires_dual_approval?: boolean;
  approved_by?: string | null;
  second_approved_by?: string | null;
  created_at: string;
  updated_at: string;
}

export interface PromoCodeRecord {
  id: string;
  code: string;
  discount_type: 'percent' | 'flat';
  discount_value: number;
  max_discount: number;
  active: boolean;
  uses: number;
  created_at: string;
}

export interface IncentiveRule {
  id: string;
  title: string;
  target_trips: number;
  bonus_pgk: number;
  min_rating: number;
  active: boolean;
  created_at: string;
}

export interface SosAlertRecord {
  id: string;
  trip_id: string | null;
  user_id: string;
  user_name: string;
  user_role: UserRole;
  lat: number;
  lng: number;
  note: string;
  emergency_contact: string;
  status: 'active' | 'dispatched' | 'resolved';
  acknowledged_at?: string | null;
  acknowledged_by?: string | null;
  escalated_at?: string | null;
  created_at: string;
}

export interface FraudAlertRecord {
  id: string;
  type:
    | 'fake_gps'
    | 'collusion'
    | 'unrealistic_trip'
    | 'cancel_abuse'
    | 'duplicate_device'
    | 'low_rating'
    | 'token_reuse'
    | 'sms_abuse';
  severity: 'high' | 'medium';
  user_id?: string;
  driver_id?: string;
  trip_id?: string;
  summary: string;
  status: 'open' | 'reviewed' | 'dismissed';
  created_at: string;
}

export interface AuditLogRecord {
  id: string;
  actor_id: string;
  actor_name: string;
  actor_role: string;
  action: string;
  target_id: string;
  details: string;
  ip: string;
  prev_hash?: string;
  entry_hash?: string;
  created_at: string;
}

export interface TicketReply {
  id: string;
  sender_name: string;
  sender_role: UserRole;
  text: string;
  created_at: string;
}

export interface AssistantTranscriptItem {
  role: 'user' | 'assistant';
  text: string;
  created_at: string;
}

export interface AssistantChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  created_at: string;
  should_escalate?: boolean;
  suggested_category?: 'support' | 'lost_item' | 'dispute' | 'safety';
  suggested_subject?: string;
  escalation_reason?: string;
  quick_replies?: string[];
  escalated_ticket_id?: string | null;
}

export interface ComplaintRecord {
  id: string;
  trip_id: string | null;
  category: 'support' | 'lost_item' | 'dispute' | 'safety';
  reporter_id: string;
  reporter_name: string;
  reporter_role: UserRole;
  subject: string;
  details: string;
  status: 'open' | 'investigating' | 'resolved';
  replies: TicketReply[];
  source?: 'manual' | 'ai_escalation';
  escalation_reason?: string | null;
  assistant_transcript?: AssistantTranscriptItem[];
  created_at: string;
}

export interface PushNotificationRecord {
  id: string;
  audience: 'all' | 'riders' | 'drivers';
  title: string;
  body: string;
  channel: 'push' | 'sms' | 'in_app';
  sent_by: string;
  created_at: string;
}

export interface ErrorLogRecord {
  id: string;
  level: 'error' | 'warn';
  route: string;
  message: string;
  created_at: string;
}

export interface TripMessage {
  id: string;
  trip_id: string;
  sender_role: 'rider' | 'driver';
  sender_name: string;
  text: string;
  created_at: string;
}

export interface SocketSyncLog {
  id: string;
  event: string;
  summary: string;
  timestamp: string;
  payload: Record<string, unknown>;
}

export interface AdminStats {
  total_trips_today: number;
  active_drivers: number;
  available_drivers?: number;
  busy_drivers?: number;
  stale_drivers?: number;
  offline_drivers?: number;
  queued_trips?: number;
  total_drivers: number;
  pending_drivers: number;
  active_trips: number;
  dispatch_mode?: 'live' | 'demo';
  total_revenue: number;
  refunds_total?: number;
  net_revenue?: number;
  gst_collected?: number;
  commission_earned: number;
  driver_payouts_total: number;
  active_sos_count: number;
  open_fraud_count: number;
  open_tickets_count: number;
  scheduled_trips_count?: number;
  surge_multiplier: number;
  cache_hit_rate: number;
  last_backup_at: string | null;
}

export interface PortMoresbyPlace {
  id: string;
  name: string;
  suburb: string;
  lat: number;
  lng: number;
}

export interface PlaceSuggestion {
  id: string;
  name: string;
  suburb: string;
  address: string;
  lat: number;
  lng: number;
  source: 'landmark' | 'suburb' | 'osm' | 'saved';
}

export const PORT_MORESBY_CENTER = { lat: -9.4438, lng: 147.1803 };
export const PORT_MORESBY_CITY_LIMITS_RADIUS_KM = 25;

export function isWithinPortMoresbyCityLimits(lat: number, lng: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat - PORT_MORESBY_CENTER.lat);
  const dLng = toRad(lng - PORT_MORESBY_CENTER.lng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(PORT_MORESBY_CENTER.lat)) * Math.cos(toRad(lat)) * Math.sin(dLng / 2) ** 2;
  const km = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return km <= PORT_MORESBY_CITY_LIMITS_RADIUS_KM;
}

export const PORT_MORESBY_PLACES: PortMoresbyPlace[] = [
  { id: 'vision-city', name: 'Vision City Mega Mall', suburb: 'Waigani', lat: -9.4379, lng: 147.1837 },
  { id: 'jacksons-airport', name: 'Jacksons International Airport', suburb: '7 Mile', lat: -9.4434, lng: 147.2200 },
  { id: 'waigani-gov', name: 'Waigani Government Offices', suburb: 'Waigani', lat: -9.4316, lng: 147.1889 },
  { id: 'boroko-centre', name: 'Boroko Shopping Centre', suburb: 'Boroko', lat: -9.4612, lng: 147.1943 },
  { id: 'ela-beach', name: 'Ela Beach Promenade', suburb: 'Town / CBD', lat: -9.4822, lng: 147.1526 },
  { id: 'harbour-city', name: 'Harbour City', suburb: 'Konedobu', lat: -9.4698, lng: 147.1544 },
  { id: 'pmgh', name: 'Port Moresby General Hospital', suburb: 'Korobosea', lat: -9.4709, lng: 147.1883 },
  { id: 'gordons-market', name: 'Gordons Market', suburb: 'Gordons', lat: -9.4452, lng: 147.1972 },
  { id: 'upng', name: 'UPNG Waigani Campus', suburb: 'Waigani', lat: -9.4066, lng: 147.1704 },
  { id: 'gerehu', name: 'Gerehu Stage 4 Market', suburb: 'Gerehu', lat: -9.3854, lng: 147.1636 },
  { id: 'four-mile', name: '4-Mile Bus & Taxi Hub', suburb: 'Boroko', lat: -9.4545, lng: 147.1912 },
  { id: 'hilton-pom', name: 'Hilton Port Moresby', suburb: 'Hohola', lat: -9.4436, lng: 147.1823 },
  { id: 'airways-hotel', name: 'Airways Hotel', suburb: '7 Mile', lat: -9.4472, lng: 147.2116 },
  { id: 'taurama', name: 'Taurama Aquatic Centre', suburb: 'Taurama', lat: -9.4835, lng: 147.2114 },
];

export const PORT_MORESBY_CITY_PLACES: PlaceSuggestion[] = [
  ...PORT_MORESBY_PLACES.map((p) => ({
    id: p.id,
    name: p.name,
    suburb: p.suburb,
    address: `${p.name}, ${p.suburb}, Port Moresby`,
    lat: p.lat,
    lng: p.lng,
    source: 'landmark' as const,
  })),
  // Additional city-limit locations (streets, hotels, markets, hospitals, suburbs) so riders can pick between same-name places
  { id: 'waigani-central', name: 'Waigani Central', suburb: 'Waigani', address: 'John Guise Dr, Waigani, Port Moresby', lat: -9.4355, lng: 147.1850, source: 'suburb' },
  { id: 'waigani-market', name: 'Waigani Market', suburb: 'Waigani', address: 'Waigani Drive, Waigani, Port Moresby', lat: -9.4292, lng: 147.1778, source: 'landmark' },
  { id: 'stanley-hotel', name: 'The Stanley Hotel & Suites', suburb: 'Waigani', address: 'Sir John Guise Dr, Waigani, Port Moresby', lat: -9.4368, lng: 147.1846, source: 'landmark' },
  { id: 'holiday-inn-pom', name: 'Holiday Inn & Suites', suburb: 'Waigani', address: 'Waigani Drive, Waigani, Port Moresby', lat: -9.4350, lng: 147.1865, source: 'landmark' },
  { id: 'boroko-foodworld', name: 'Boroko Foodworld', suburb: 'Boroko', address: 'Hubert Murray Hwy, Boroko, Port Moresby', lat: -9.4596, lng: 147.1932, source: 'landmark' },
  { id: 'boroko-market', name: 'Boroko Market', suburb: 'Boroko', address: 'Tabari Place, Boroko, Port Moresby', lat: -9.4623, lng: 147.1951, source: 'landmark' },
  { id: 'boroko-post', name: 'Boroko Post Office', suburb: 'Boroko', address: 'Angau Dr, Boroko, Port Moresby', lat: -9.4604, lng: 147.1924, source: 'landmark' },
  { id: 'gordons-plaza', name: 'Gordons Plaza', suburb: 'Gordons', address: 'Wards Rd, Gordons, Port Moresby', lat: -9.4470, lng: 147.1986, source: 'landmark' },
  { id: 'gordons-industrial', name: 'Gordons Industrial Centre', suburb: 'Gordons', address: 'Kennedy Rd, Gordons, Port Moresby', lat: -9.4420, lng: 147.1958, source: 'suburb' },
  { id: 'grand-papua', name: 'Grand Papua Hotel', suburb: 'Town / CBD', address: 'Mary St, Port Moresby Town', lat: -9.4789, lng: 147.1494, source: 'landmark' },
  { id: 'crown-hotel-pom', name: 'Crown Hotel Port Moresby', suburb: 'Town / CBD', address: 'Hunter St, Port Moresby Town', lat: -9.4778, lng: 147.1518, source: 'landmark' },
  { id: 'ela-beach-hotel', name: 'Ela Beach Hotel', suburb: 'Town / CBD', address: 'Bramell St, Ela Beach, Port Moresby', lat: -9.4810, lng: 147.1542, source: 'landmark' },
  { id: 'port-moresby-wharf', name: 'Port Moresby Wharf / Downtown', suburb: 'Town / CBD', address: 'Champion Parade, Town / CBD', lat: -9.4754, lng: 147.1476, source: 'landmark' },
  { id: 'koki-fish-market', name: 'Koki Fish Market', suburb: 'Koki', address: 'Healy Parade, Koki, Port Moresby', lat: -9.4812, lng: 147.1715, source: 'landmark' },
  { id: 'pih-3mile', name: 'Pacific International Hospital', suburb: '3 Mile / Korobosea', address: 'Taurama Rd, 3 Mile, Port Moresby', lat: -9.4682, lng: 147.1920, source: 'landmark' },
  { id: 'paradise-private-hospital', name: 'Paradise Private Hospital', suburb: 'Taurama / Boroko', address: 'Taurama Rd, Boroko, Port Moresby', lat: -9.4698, lng: 147.1965, source: 'landmark' },
  { id: 'gerehu-hospital', name: 'Gerehu General Hospital', suburb: 'Gerehu', address: 'Gerehu Stage 2, Port Moresby', lat: -9.3895, lng: 147.1672, source: 'landmark' },
  { id: 'jacksons-domestic', name: 'Jacksons Domestic Terminal', suburb: '7 Mile', address: 'Morea Tobo Rd, 7 Mile, Port Moresby', lat: -9.4420, lng: 147.2175, source: 'landmark' },
  { id: 'seven-mile-market', name: '7 Mile Market', suburb: '7 Mile', address: 'Morea Tobo Rd, 7 Mile, Port Moresby', lat: -9.4448, lng: 147.2240, source: 'landmark' },
  { id: 'six-mile', name: '6 Mile (Saraga)', suburb: '6 Mile', address: 'Hubert Murray Hwy, 6 Mile, Port Moresby', lat: -9.4515, lng: 147.2090, source: 'suburb' },
  { id: 'eight-mile', name: '8 Mile', suburb: '8 Mile', address: 'Port Moresby North-East, NCD', lat: -9.4235, lng: 147.2250, source: 'suburb' },
  { id: 'nine-mile-market', name: '9 Mile Market & Bush Wara', suburb: '9 Mile', address: 'Hubert Murray Hwy, 9 Mile, Port Moresby', lat: -9.4035, lng: 147.2320, source: 'suburb' },
  { id: 'hohola-market', name: 'Hohola Market', suburb: 'Hohola', address: 'Cameroon Rd, Hohola, Port Moresby', lat: -9.4465, lng: 147.1775, source: 'suburb' },
  { id: 'konedobu', name: 'Konedobu Waterfront', suburb: 'Konedobu', address: 'Poreporena Fwy, Konedobu, Port Moresby', lat: -9.4698, lng: 147.1544, source: 'suburb' },
  { id: 'korobosea', name: 'Korobosea', suburb: 'Korobosea', address: 'Korobosea Dr, Korobosea, Port Moresby', lat: -9.4709, lng: 147.1883, source: 'suburb' },
  { id: 'badili', name: 'Badili', suburb: 'Badili', address: 'Scratchley Rd, Badili, Port Moresby', lat: -9.4835, lng: 147.1765, source: 'suburb' },
  { id: 'sabama', name: 'Sabama Market', suburb: 'Sabama', address: 'Gabutu / Sabama Rd, Port Moresby', lat: -9.4788, lng: 147.1835, source: 'suburb' },
  { id: 'tokarara', name: 'Tokarara', suburb: 'Tokarara', address: 'Kumukumu St, Tokarara, Port Moresby', lat: -9.4285, lng: 147.1640, source: 'suburb' },
  { id: 'morata', name: 'Morata', suburb: 'Morata', address: 'Morata Rd, Waigani North, Port Moresby', lat: -9.4120, lng: 147.1580, source: 'suburb' },
  { id: 'june-valley', name: 'June Valley', suburb: 'Tokarara', address: 'June Valley, Tokarara, Port Moresby', lat: -9.4225, lng: 147.1620, source: 'suburb' },
  { id: 'erima', name: 'Erima Flyover', suburb: 'Erima', address: 'Hubert Murray Hwy, Erima, Port Moresby', lat: -9.4445, lng: 147.2045, source: 'suburb' },
  { id: 'rainbow', name: 'Rainbow Estate', suburb: 'Rainbow', address: 'Rainbow, Gerehu Rd, Port Moresby', lat: -9.3960, lng: 147.1680, source: 'suburb' },
  { id: 'hanuabada', name: 'Hanuabada Village', suburb: 'Hanuabada', address: 'Badihagwa / Hanuabada, Port Moresby', lat: -9.4618, lng: 147.1475, source: 'suburb' },
  { id: 'manu-autoport', name: 'Manu Autoport Market', suburb: 'Korobosea', address: 'Hubert Murray Hwy, Manu, Port Moresby', lat: -9.4658, lng: 147.1890, source: 'suburb' },
  { id: 'two-mile-hill', name: '2 Mile Hill', suburb: 'Badili / 2 Mile', address: 'Lawes Rd, 2 Mile, Port Moresby', lat: -9.4805, lng: 147.1628, source: 'suburb' },
  { id: 'paga-hill', name: 'Paga Hill Estate', suburb: 'Town / CBD', address: 'Paga Point Rd, Town, Port Moresby', lat: -9.4828, lng: 147.1438, source: 'landmark' },
];

export const TRIP_STATUS_LABELS: Record<TripStatus, string> = {
  searching: 'Searching Drivers',
  accepted: 'Driver Accepted',
  arrived: 'Driver Arrived',
  started: 'Trip In Progress',
  completed: 'Trip Completed',
  paid: 'Paid & Closed',
  cancelled: 'Cancelled',
};

export const VEHICLE_CLASSES: VehicleClass[] = [
  'economy_cab',
  'standard_taxi',
  'executive_cab',
  'family_cab',
];

export const DEFAULT_CAB_CATEGORIES: Record<
  VehicleClass,
  { multiplier: number; min_fare: number; label: string; models: string; seats: number }
> = {
  economy_cab: {
    multiplier: 1.0,
    min_fare: 0,
    label: 'Economy Cab',
    models: 'Toyota Corolla, Fielder, Vitz',
    seats: 4,
  },
  standard_taxi: {
    multiplier: 1.15,
    min_fare: 0,
    label: 'Standard Taxi (Mark II)',
    models: 'Toyota Mark II, Premio, Allion',
    seats: 4,
  },
  executive_cab: {
    multiplier: 1.4,
    min_fare: 0,
    label: 'Executive Cab',
    models: 'Toyota Crown, Mark X, Harrier',
    seats: 4,
  },
  family_cab: {
    multiplier: 1.6,
    min_fare: 0,
    label: 'Large / Airport Cab',
    models: 'Toyota Wish, Noah, Rav4',
    seats: 6,
  },
};

export const OPERATOR_TYPE_LABELS: Record<DriverOperatorType, string> = {
  licensed_taxi: 'Licensed Taxi',
  private_cab: 'Private Cab',
  executive_cab: 'Airport / Executive Cab',
};

export function normalizeVehicleClass(raw?: string | null): VehicleClass {
  switch (raw) {
    case 'economy_cab':
    case 'standard_taxi':
    case 'executive_cab':
    case 'family_cab':
      return raw;
    case 'bike':
      return 'economy_cab';
    case 'sedan':
      return 'standard_taxi';
    case 'suv':
      return 'executive_cab';
    case 'van':
      return 'family_cab';
    default:
      return 'standard_taxi';
  }
}

export function normalizeOperatorType(raw?: string | null): DriverOperatorType {
  switch (raw) {
    case 'licensed_taxi':
    case 'private_cab':
    case 'executive_cab':
      return raw;
    case 'taxi_cab':
      return 'licensed_taxi';
    case 'shuttle_van':
      return 'executive_cab';
    case 'rideshare':
    case 'motorbike':
      return 'private_cab';
    default:
      return 'licensed_taxi';
  }
}

export function getCabCategoryLabel(vehicleClass?: string | null): string {
  const normalized = normalizeVehicleClass(vehicleClass);
  return DEFAULT_CAB_CATEGORIES[normalized].label;
}

export function getOperatorTypeLabel(operatorType?: string | null): string {
  const normalized = normalizeOperatorType(operatorType);
  return OPERATOR_TYPE_LABELS[normalized];
}

export type MilestoneTier = 'bronze' | 'silver' | 'gold' | 'platinum';

export interface MonthlyBonusMilestone {
  id: string;
  title: string;
  tier: MilestoneTier;
  target_earnings_pgk: number;
  bonus_pgk: number;
  min_rating: number;
  active: boolean;
  created_at: string;
}

export interface MilestoneClaimRecord {
  id: string;
  driver_id: string;
  driver_name: string;
  milestone_id: string;
  milestone_title: string;
  month_key: string; // YYYY-MM
  bonus_pgk: number;
  awarded_by: 'driver_claim' | 'admin_award';
  claimed_at: string;
}

export interface DriverLeaderboardEntry {
  rank: number;
  driver_id: string;
  name: string;
  username?: string;
  avatar_url: string;
  vehicle_type: string;
  vehicle_class: VehicleClass;
  vehicle_plate: string;
  level: DriverLevel;
  rating: number;
  month_earnings_pgk: number;
  month_trips: number;
  month_bonuses_pgk: number;
  highest_milestone_title: string | null;
  milestones_achieved: number;
  is_me?: boolean;
}

export interface MonthlyLeaderboardResponse {
  month_key: string;
  month_label: string;
  available_months: { key: string; label: string }[];
  total_partners: number;
  total_pool_earnings_pgk: number;
  total_bonuses_paid_pgk: number;
  milestones: MonthlyBonusMilestone[];
  entries: DriverLeaderboardEntry[];
  my_entry: DriverLeaderboardEntry | null;
  my_claimed_milestone_ids: string[];
  recent_claims: MilestoneClaimRecord[];
}

export const DEFAULT_MONTHLY_MILESTONES: MonthlyBonusMilestone[] = [
  {
    id: 'ms_harbour_starter',
    title: 'Harbour Starter',
    tier: 'bronze',
    target_earnings_pgk: 500,
    bonus_pgk: 40,
    min_rating: 4.5,
    active: true,
    created_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'ms_waigani_pro',
    title: 'Waigani Pro',
    tier: 'silver',
    target_earnings_pgk: 1500,
    bonus_pgk: 120,
    min_rating: 4.6,
    active: true,
    created_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'ms_jacksons_elite',
    title: 'Jacksons Elite',
    tier: 'gold',
    target_earnings_pgk: 3000,
    bonus_pgk: 280,
    min_rating: 4.7,
    active: true,
    created_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'ms_pom_champion',
    title: 'Port Moresby Champion',
    tier: 'platinum',
    target_earnings_pgk: 5000,
    bonus_pgk: 500,
    min_rating: 4.8,
    active: true,
    created_at: '2026-01-01T00:00:00.000Z',
  },
];

export function formatPGK(amount: number): string {
  return `K ${Number(amount || 0).toFixed(2)}`;
}
