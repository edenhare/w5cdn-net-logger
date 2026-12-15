/**
 * @file src/electron/shared/types.ts — Core TypeScript interfaces for nets, check-ins, operators, radiograms, scripts, and preferences.
 * @project W5CDN Net Logger (w5cdn-net-logger)
 * @author Eden Blackfoot-Hare (Eden Hare), W5CDN
 * @copyright Copyright (C) 2026 Eden Blackfoot-Hare (Eden Hare), W5CDN. All rights reserved.
 * @license GPL-3.0-only
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, version 3 of the License.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */
import type { NetRollCallSort, NtsPrintLayout, SuitePreferenceGroupMeta } from "w5cdn-suite-core";

export type { NetRollCallSort, NtsPrintLayout, SuitePreferenceGroupMeta };

/**
 * Data contract and TypeScript shape for theme name.
 */
export type ThemeName =
  | "shack-dark"
  | "night-red"
  | "amber-crt"
  | "forest-eoc"
  | "daylight"
  | "paper-warm"
  | "eoc-light"
  | "sky-breeze"
  | "high-contrast";

/**
 * Data contract and TypeScript shape for UI font name.
 */
export type UiFontName = "system" | "humanist" | "geometric" | "serif" | "mono";
/**
 * Data contract and TypeScript shape for mono font name.
 */
export type MonoFontName = "cascadia" | "consolas" | "courier";
/**
 * Data contract and TypeScript shape for script panel orientation.
 */
export type ScriptPanelOrientation = "vertical" | "horizontal";
/**
 * Data contract and TypeScript shape for script panel position.
 */
export type ScriptPanelPosition = "left" | "right" | "top" | "bottom";

/**
 * Data contract and TypeScript shape for checkin status.
 */
export type CheckinStatus =
  | "ACTIVE"
  | "SHORT_TIME"
  | "TRAFFIC"
  | "MOBILE"
  | "PORTABLE"
  | "RELAY"
  | "LIAISON"
  | "CHECKED_OUT";

/**
 * Data contract and TypeScript shape for radiogram precedence.
 */
export type RadiogramPrecedence = "EMERGENCY" | "P" | "W" | "R";
/**
 * Data contract and TypeScript shape for radiogram status.
 */
export type RadiogramStatus =
  | "LISTED"
  | "ASSIGNED"
  | "RELAYED"
  | "DELIVERED"
  | "BOOKED"
  | "CANCELLED";

/**
 * Data contract and TypeScript shape for net record.
 */
export interface NetRecord {
  id: number;
  net_uuid?: string;
  name: string;
  net_type: string;
  frequency: string;
  band: string;
  mode: string;
  tone_offset: string;
  ncs_call: string;
  ncs_name: string;
  ncs_qth: string;
  ncs_grid: string;
  ncs_county: string;
  ncs_state: string;
  secondary_ncs: string;
  started_at: string;
  ended_at: string | null;
  notes: string;
  checkin_count?: number;
  active_count?: number;
  traffic_count?: number;
  radiogram_count?: number;
  operator_hours?: number;
  checkins?: CheckinRecord[];
}

/**
 * Data contract and TypeScript shape for checkin record.
 */
export interface CheckinRecord {
  id: number;
  net_id: number;
  callsign: string;
  name: string;
  qth: string;
  grid: string;
  county: string;
  state: string;
  status: CheckinStatus;
  has_traffic: boolean;
  signal_report: string;
  comments: string;
  spotter_id: string;
  races_id: string;
  checked_in_at: string;
  checked_out_at: string | null;
  last_heard_at: string;
  updated_at: string;
}

/**
 * Data contract and TypeScript shape for operator record.
 */
export interface OperatorRecord {
  callsign: string;
  name: string;
  qth: string;
  city: string;
  state: string;
  county: string;
  grid: string;
  country: string;
  license_class: string;
  preferred_name: string;
  spotter_id: string;
  races_id: string;
  notes: string;
  source: string;
  checkin_count: number;
  last_seen_at: string | null;
  cached_at: string;
}

/**
 * Data contract and TypeScript shape for script record.
 */
export interface ScriptRecord {
  id: number;
  name: string;
  category: string;
  body: string;
  is_default: boolean;
  updated_at: string;
}

/**
 * Data contract and TypeScript shape for radiogram record.
 */
export interface RadiogramRecord {
  id: number;
  net_id: number | null;
  msg_number: string;
  precedence: RadiogramPrecedence;
  hx: string;
  station_of_origin: string;
  check_count: number;
  check_text: string;
  place_of_origin: string;
  time_filed: string;
  date_filed: string;
  to_name: string;
  to_address: string;
  to_city_state_zip: string;
  to_phone: string;
  to_email: string;
  message_text: string;
  signature: string;
  status: RadiogramStatus;
  received_from: string;
  received_at: string;
  sent_to: string;
  sent_at: string;
  notes: string;
  file_path: string;
  is_net_report: boolean;
  report_month: string;
  created_at: string;
  updated_at: string;
}

/**
 * Data contract and TypeScript shape for panel layout entry.
 */
export interface PanelLayoutEntry {
  visible: boolean;
  position?: ScriptPanelPosition;
}

/**
 * Data contract and TypeScript shape for net type default entry.
 */
export interface NetTypeDefaultEntry {
  name: string;
  frequency: string;
  band: string;
  mode: string;
  tone_offset: string;
}

/**
 * Data contract and TypeScript shape for NWS contact config.
 */
export interface NwsContactConfig {
  wfo_name: string;
  phone: string;
  email: string;
  nwschat_url: string;
  radio_liaison: string;
  winlink_address: string;
  reporting_notes: string;
}

/**
 * Data contract and TypeScript shape for digital routing config.
 */
export interface DigitalRoutingConfig {
  winlink_enabled: boolean;
  packet_enabled: boolean;
  station_mode: "local" | "remote_lan" | "remote_station";
  remote_system_name: string;
  remote_contact_method: string;
  remote_operator_call: string;
  remote_contact_info: string;
  remote_access_url: string;
  transport: string;
  bpq_user: string;
  bpq_bbs_cmd: string;
  bpq_nts_msg_type: "SP" | "ST";
  bpq_winlink_prefix: string;
  bpq_webmail_url: string;
  winlink_callsign: string;
  winlink_mode: string;
  winlink_frequency: string;
  winlink_digipeater: string;
  winlink_to_default: string;
  packet_bbs_call: string;
  packet_frequency: string;
  packet_digipeater: string;
  tnc_protocol: string;
  tnc_host: string;
  tnc_port: number;
  serial_port: string;
  pat_url: string;
  outbox_dir: string;
  routing_notes: string;
  push_method?: "bpq_telnet" | "outbox";
  winlink_target_configured?: boolean;
  packet_target_configured?: boolean;
  bpq_pass_set?: boolean;
}

export type QrzVerificationStatus = "verified" | "invalid" | "unverified";

/**
 * Data contract and TypeScript shape for preferences response.
 */
export interface PreferencesResponse {
  theme: ThemeName;
  ui_font: UiFontName;
  mono_font: MonoFontName;
  font_size: number;
  callsign_font_size: number;
  script_panel_orientation: ScriptPanelOrientation;
  script_panel_position: ScriptPanelPosition;
  panel_layout: Record<string, PanelLayoutEntry>;
  operator_call: string;
  operator_name?: string;
  operator_qth?: string;
  home_grid?: string;
  lookup_cache_ttl_days?: number;
  default_secondary_ncs: string;
  net_default_signal_report?: string;
  net_roll_call_sort?: NetRollCallSort;
  nts_start_msg_number?: number;
  nts_default_precedence?: RadiogramPrecedence;
  nts_default_hx?: string;
  nts_default_print_layout?: NtsPrintLayout;
  nts_auto_sync_interval_sec?: number;
  qrz_user: string;
  qrz_pass_set: boolean;
  qrz_source: "preferences" | "mixed" | "env" | "none";
  qrz_configured: boolean;
  qrz_status: QrzVerificationStatus;
  qrz_verified: boolean;
  radiograms_dir: string;
  nws_county: string;
  nws_state: string;
  nws_contact: NwsContactConfig;
  net_type_defaults: Record<string, NetTypeDefaultEntry>;
  digital_routing: DigitalRoutingConfig;
  ncs_script: string;
  preference_groups?: readonly SuitePreferenceGroupMeta[];
}

/**
 * Data contract and TypeScript shape for a single month bucket in NTS History.
 */
export interface NtsHistoryMonthBucket {
  month: string;
  month_label: string;
  month_completed: boolean;
  sessions_count: number;
  checkins_count: number;
  messages_count: number;
  cancelled_count: number;
  open_count: number;
  operator_hours: number;
  net_reports: RadiogramRecord[];
  radiograms: RadiogramRecord[];
}

/**
 * Data contract and TypeScript shape for `getNtsHistory()` response.
 */
export interface NtsHistoryResponse {
  current_month: string;
  total_messages: number;
  total_net_reports: number;
  total_cancelled: number;
  months: NtsHistoryMonthBucket[];
}

/**
 * Data contract and TypeScript shape for `buildMonthlyReportPreview()` response.
 */
export interface MonthlyNetReportPreviewResponse {
  month: string;
  month_label: string;
  current_month: string;
  month_completed: boolean;
  can_finalize: boolean;
  can_save_report: boolean;
  sessions_count: number;
  checkins_count: number;
  traffic_count: number;
  radiograms_count: number;
  cancelled_radiograms_count: number;
  operator_hours: number;
  existing_report: RadiogramRecord | null;
  validation_warnings: string[];
  suggested_msg_number: string;
  suggested_message_text: string;
  suggested_check_count: number;
  suggested_check_text: string;
  operator_call: string;
}

export interface HandoffRollCallState {
  round: number;
  called_callsigns: string[];
}

export interface HandoffCheckinSnapshot {
  callsign: string;
  name: string;
  qth: string;
  grid: string;
  county: string;
  state: string;
  status: CheckinStatus;
  has_traffic: boolean;
  signal_report: string;
  comments: string;
  spotter_id: string;
  races_id: string;
  checked_in_at: string;
  checked_out_at: string | null;
  last_heard_at: string;
}

export interface HandoffRadiogramSnapshot {
  msg_number: string;
  precedence: RadiogramPrecedence;
  hx: string;
  station_of_origin: string;
  place_of_origin: string;
  time_filed: string;
  date_filed: string;
  to_name: string;
  to_address: string;
  to_city_state_zip: string;
  to_phone: string;
  to_email: string;
  message_text: string;
  signature: string;
  status: RadiogramStatus;
  received_from: string;
  received_at: string;
  sent_to: string;
  sent_at: string;
  notes: string;
  created_at: string;
}

export interface HandoffPackageV1 {
  schema: "w5cdn-net-handoff/1";
  exported_at: string;
  exported_by: string;
  net: {
    net_uuid: string;
    name: string;
    net_type: string;
    frequency: string;
    band: string;
    mode: string;
    tone_offset: string;
    ncs_call: string;
    ncs_name: string;
    ncs_qth: string;
    ncs_grid: string;
    ncs_county: string;
    ncs_state: string;
    secondary_ncs: string;
    started_at: string;
    ended_at: string | null;
    notes: string;
  };
  checkins: HandoffCheckinSnapshot[];
  radiograms: HandoffRadiogramSnapshot[];
  roll_call: HandoffRollCallState;
}

export interface HandoffBuildResult {
  package: HandoffPackageV1;
  briefing_text: string;
  encoded_block: string;
  combined_text: string;
  json_text: string;
  briefing_bytes: number;
  block_bytes: number;
  combined_bytes: number;
  filename: string;
}

export interface HandoffImportPreview {
  valid: true;
  source_format: "json" | "block";
  package: HandoffPackageV1;
  existing_match: {
    id: number;
    net_uuid: string;
    name: string;
    net_type: string;
    ncs_call: string;
    started_at: string;
    ended_at: string | null;
    checkin_count: number;
    radiogram_count: number;
  } | null;
}

export interface HandoffImportResult {
  action: "created" | "updated";
  net: NetRecord;
  roll_call: HandoffRollCallState;
  imported_checkins: number;
  updated_checkins: number;
  imported_radiograms: number;
}

/**
 * Encapsulates API error state, persistence, and domain operations.
 */
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, detail: string) {
    super(detail);
    this.status = status;
  }
}
