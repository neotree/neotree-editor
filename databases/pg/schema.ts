import { relations, sql } from "drizzle-orm"
import {
  boolean,
  check,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { v4 as uuidv4 } from "uuid"

import type {
  ScreenReviewField,
  ScriptField,
  DiagnosisSymptom,
  DrugField,
  FeedField,
  Preferences,
  FileReference,
  ScriptItem,
  FluidField,
  EligibilityCriteria,
  ScreenTableConfig,
  ScriptPrintOrientation,
} from "@/types"
import type { IntegrityBaseline, IntegrityPolicy } from "@/lib/integrity-policy"
import type { ContentSyncSettings } from "@/lib/content-sync"
import { defaultPreferences } from "@/constants"
import { dataKeys, dataKeysDrafts } from "./_data-keys"

export * from "./_data-keys"
import { aliases } from "./aliases"

export * from "./aliases"

export const bytea = customType<{ data: Buffer; notNull: false; default: false }>({
  dataType() {
    return "bytea"
  },
})

export const dataKeysDraftsRelations = relations(dataKeysDrafts, ({ one }) => ({
  createdBy: one(users, {
    fields: [dataKeysDrafts.createdByUserId],
    references: [users.userId],
  }),
}))

// MAILER SETTINGS ENUM
export const mailerServiceEnum = pgEnum("mailer_service", ["gmail", "smtp"])

// ROLES
export const roleNameEnum = pgEnum("role_name", ["user", "admin", "super_user"])

// SITES
export const siteTypeEnum = pgEnum("site_type", ["nodeapi", "webeditor"])
export const siteEnvEnum = pgEnum("site_env", ["production", "stage", "development", "demo"])

// SCRIPT TYPES ENUM
export const scriptTypeEnum = pgEnum("script_type", ["admission", "discharge", "neolab", "drecord", 'dff_calculator'])

// SCREEN TYPES ENUM
export const screenTypeEnum = pgEnum("screen_type", [
  "diagnosis",
  "problems",
  "checklist",
  "form",
  "management",
  "multi_select",
  "single_select",
  "progress",
  "timer",
  "yesno",
  "drugs",
  "fluids",
  "feeds",
  "zw_edliz_summary_table",
  "mwi_edliz_summary_table",
  "edliz_summary_table",
  "dynamic_form",
])

// DRUG TYPE ENUM
export const drugTypeEnum = pgEnum("drug_type", ["drug", "fluid", "feed"])

// LIST STYLE ENUM
export const listStyleEnum = pgEnum("list_style", ["none", "number", "bullet"])

// CHANGE LOGS ACTION ENUM
export const changeLogActionEnum = pgEnum("change_log_action", [
  "create",
  "update",
  "delete",
  "publish",
  "restore",
  "rollback",
  "merge",
])

// CHANGE LOGS ENTITY ENUM
export const changeLogEntityEnum = pgEnum("change_log_entity", [
  "script",
  "screen",
  "diagnosis",
  "problem",
  "config_key",
  "drugs_library",
  "data_key",
  "alias",
  "hospital",
  "release",
  "user",
  "app_update_policy",
  "apk_release",
])

// DRAFT ORIGIN ENUM
export const draftOriginEnum = pgEnum("draft_origin", ["data_key_sync", "editor", "import", "other"])

// APP UPDATE ENUMS
export const apkReleaseStatusEnum = pgEnum("apk_release_status", ["uploaded", "validated", "approved", "available", "deprecated", "revoked", "rolled_back"])
export const mdmProviderEnum = pgEnum("mdm_provider", ["headwind"])
export const mdmManagementStateEnum = pgEnum("mdm_management_state", ["managed", "unmanaged", "unknown", "blocked", "stolen", "revoked"])
export const mdmEnrollmentStatusEnum = pgEnum("mdm_enrollment_status", ["pending", "enrolled", "unenrolled", "failed", "unknown"])
export const mdmInventoryMatchStatusEnum = pgEnum("mdm_inventory_match_status", [
  "unmatched",
  "auto_linked",
  "manually_linked",
  "needs_review",
  "conflict",
  "ignored",
])
export const appUpdateDeliveryModeEnum = pgEnum("app_update_delivery_mode", ["in_app", "mdm", "hybrid", "manual"])
export const deviceRolloutStateEnum = pgEnum("device_rollout_state", [
  "pending",
  "policy_seen",
  "mdm_push_requested",
  "mdm_push_acknowledged",
  "download_started",
  "download_completed",
  "install_started",
  "installed",
  "failed",
  "rolled_back",
])

// MAILER SETTINGS
export const mailerSettings = pgTable("nt_mailer_settings", {
  id: serial("id").primaryKey(),
  settingId: uuid("setting_id").notNull().unique().defaultRandom(),
  name: text("name").notNull().unique(),
  service: mailerServiceEnum("service").notNull(),
  authUsername: text("auth_username").notNull(),
  authPassword: text("auth_password").notNull(),
  authType: text("auth_type"),
  authMethod: text("auth_method"),
  host: text("host").notNull().default(""),
  port: integer("port"),
  encryption: text("encryption").notNull().default(""),
  fromAddress: text("from_address").notNull().default(""),
  fromName: text("from_name").notNull().default(""),
  isActive: boolean("is_active").default(false).notNull(),
  secure: boolean("secure").default(false).notNull(),
})

// EMAIL TEMPLATES
export const emailTemplates = pgTable("nt_email_templates", {
  id: serial("id").primaryKey(),
  templateId: uuid("template_id").notNull().unique().defaultRandom(),
  name: text("name").notNull().unique(),
  data: jsonb("data").notNull(),
})

// SYS
export const sys = pgTable("nt_sys", {
  _id: serial("_id").primaryKey(),
  id: uuid("id").notNull().unique().defaultRandom(),
  key: text("key").notNull().unique(),
  value: text("value").notNull(),
})

// TOKENS
export const tokens = pgTable("nt_tokens", {
  id: serial("id").primaryKey(),
  token: integer("token").notNull().unique(),
  userId: uuid("user_id").references(() => users.userId, { onDelete: "cascade" }),
  validUntil: timestamp("valid_until").notNull(),
})

export const tokensRelations = relations(tokens, ({ one }) => ({
  user: one(users, {
    fields: [tokens.userId],
    references: [users.userId],
  }),
}))

export const userRoles = pgTable("nt_user_roles", {
  id: serial("id").primaryKey(),
  name: roleNameEnum("name").notNull().unique(),
  description: text("description"),
})

export const rolesRelations = relations(userRoles, ({ many }) => ({
  users: many(users),
}))

// LANGUAGES
export const languages = pgTable("nt_languages", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  iso: text("iso").notNull().unique(),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp("deleted_at"),
})

// USERS
export const users = pgTable(
  "nt_users",
  {
    id: serial("id").primaryKey(),
    userId: uuid("user_id").notNull().unique().defaultRandom(),
    role: roleNameEnum("role")
      .references(() => userRoles.name, { onDelete: "cascade" })
      .default("user")
      .notNull(),
    email: text("email").notNull().unique(),
    password: text("password").notNull(),
    displayName: text("display_name").notNull(),
    firstName: text("first_name"),
    lastName: text("last_name"),

    avatar: text("avatar"),
    avatar_sm: text("avatar_sm"),
    avatar_md: text("avatar_md"),

    activationDate: timestamp("activation_date"),
    lastLoginDate: timestamp("last_login_date"),

    // Set while the account is switched off: the person cannot sign in (editor or mobile app) or do
    // anything else, but everything they created stays linked to them. Cleared to reactivate.
    deactivatedAt: timestamp("deactivated_at"),

    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
    deletedAt: timestamp("deleted_at"),
  },
  (table) => ({
    searchIndex: index("users_search_index").using(
      "gin",
      sql`(
                    to_tsvector('english', ${table.email}) ||
                    to_tsvector('english', ${table.displayName}) ||
                    to_tsvector('english', ${table.firstName}) ||
                    to_tsvector('english', ${table.lastName})
                )`,
    ),
  }),
)

export const usersRelations = relations(users, ({ many, one }) => ({
  authTokens: many(authClients),
  tokens: many(tokens),
  files: many(files),
  role: one(userRoles, {
    fields: [users.role],
    references: [userRoles.name],
  }),
}))

// AUTH CLIENTS
export const authClients = pgTable("nt_auth_clients", {
  id: serial("id").primaryKey(),
  clientId: uuid("client_id").notNull().unique().defaultRandom(),
  clientToken: text("client_token").notNull().unique(),
  userId: uuid("user_id").references(() => users.userId, { onDelete: "cascade" }),
  validUntil: timestamp("valid_until"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
})

export const authClientsRelations = relations(authClients, ({ one }) => ({
  user: one(users, {
    fields: [authClients.userId],
    references: [users.userId],
  }),
}))

// API KEYS
export const apiKeys = pgTable("nt_api_keys", {
  id: serial("id").primaryKey(),
  apiKeyId: uuid("api_key_id").notNull().unique().defaultRandom(),
  apiKey: text("api_key")
    .notNull()
    .unique()
    .$defaultFn(() => uuidv4()),
  validUntil: timestamp("valid_until"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
})

// MOBILE ANALYTICS (Superset) CONFIGURATION
// Single-row table (enforced by the singleton unique + check constraint). versionNumber is
// incremented transactionally by the mutation layer, only on an actual change.
export const mobileAnalyticsConfig = pgTable(
  "nt_mobile_analytics_config",
  {
    id: serial("id").primaryKey(),
    singleton: boolean("singleton").notNull().default(true).unique(),
    supersetUrl: text("superset_url").notNull(),
    inactivityTimeoutMinutes: integer("inactivity_timeout_minutes").notNull(),
    versionNumber: integer("version_number").notNull().default(1),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.userId, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    singletonCheck: check("nt_mobile_analytics_config_singleton_check", sql`${table.singleton} = true`),
    timeoutCheck: check("nt_mobile_analytics_config_timeout_check", sql`${table.inactivityTimeoutMinutes} > 0`),
  }),
)

// Reusable calculation formulas written in plain language with {placeholders} (BMI, BSA, MAP, EDD...).
// Managed by administrators; offered in the calculation editor under "Use a template".
export const calculationTemplates = pgTable(
  "nt_calculation_templates",
  {
    id: serial("id").primaryKey(),
    templateId: uuid("template_id").notNull().unique().defaultRandom(),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    resultType: text("result_type").$type<"number" | "date">().notNull(),
    formula: text("formula").notNull(),
    inputs: jsonb("inputs").$type<{ id: string; label: string; type: "number" | "date" }[]>().notNull().default([]),
    // The worked example the formula must reproduce to be saved (lib/calculation-templates.ts). Null only for
    // templates saved before it existed.
    example: jsonb("example").$type<{ values: Record<string, string>; expected: string } | null>(),
    sortOrder: integer("sort_order").notNull().default(0),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.userId, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    resultTypeCheck: check("nt_calculation_templates_result_type_check", sql`${table.resultType} IN ('number', 'date')`),
  }),
)

// Dedicated, revocable key for the mobile analytics config endpoints ONLY. Deliberately NOT stored in
// nt_api_keys so that general API keys can never read analytics config and this key can never
// authenticate anywhere else. Only a SHA-256 hash is stored; the plaintext is shown once on generation.
// Single-row table: regenerating overwrites the hash, which immediately invalidates the previous key.
export const mobileAnalyticsApiKey = pgTable(
  "nt_mobile_analytics_api_key",
  {
    id: serial("id").primaryKey(),
    singleton: boolean("singleton").notNull().default(true).unique(),
    keyHash: text("key_hash").notNull().unique(),
    keyHint: text("key_hint").notNull(),
    generatedByUserId: uuid("generated_by_user_id").references(() => users.userId, { onDelete: "set null" }),
    generatedAt: timestamp("generated_at").defaultNow().notNull(),
    lastUsedAt: timestamp("last_used_at"),
  },
  (table) => ({
    singletonCheck: check("nt_mobile_analytics_api_key_singleton_check", sql`${table.singleton} = true`),
  }),
)

export const sites = pgTable("nt_sites", {
  id: serial("id").primaryKey(),
  siteId: uuid("site_id").notNull().unique().defaultRandom(),
  name: text("name").notNull().unique(),
  link: text("link").notNull().unique(),
  apiKey: text("api_key").notNull(),
  type: siteTypeEnum("type").notNull(),
  env: siteEnvEnum("env").notNull().default("production"),
  displayName: text("display_name"),
  countryISO: text("country_iso"),
  countryName: text("country_name"),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp("deleted_at"),
})

// HOSPITALS
export const hospitals = pgTable(
  "nt_hospitals",
  {
    id: serial("id").primaryKey(),
    hospitalId: uuid("hospital_id").notNull().unique().defaultRandom(),
    oldHospitalId: text("old_hospital_id").unique(),
    name: text("name").notNull().unique(),
    country: text("country").default(""),
    version: integer("version").default(1).notNull(),

    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
    deletedAt: timestamp("deleted_at"),
  },
  (table) => ({
    searchIndex: index("hospitals_search_index").using(
      "gin",
      sql`(
                    to_tsvector('english', ${table.name})
                )`,
    ),
  }),
)

export const hospitalsRelations = relations(hospitals, ({ many, one }) => ({
  history: many(hospitalsHistory),
  draft: one(hospitalsDrafts, {
    fields: [hospitals.hospitalId],
    references: [hospitalsDrafts.hospitalId],
  }),
}))

// HOSPITALS DRAFTS
export const hospitalsDrafts = pgTable("nt_hospitals_drafts", {
  id: serial("id").primaryKey(),
  hospitalDraftId: uuid("hospital_draft_id").notNull().unique().defaultRandom(),
  hospitalId: uuid("hospital_id").references(() => hospitals.hospitalId, { onDelete: "cascade" }),
  data: jsonb("data").$type<typeof hospitals.$inferInsert>().notNull(),
  createdByUserId: uuid("created_by_user_id").references(() => users.userId, { onDelete: "set null" }),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
})

export const hospitalsDraftsRelations = relations(hospitalsDrafts, ({ one }) => ({
  hospital: one(hospitals, {
    fields: [hospitalsDrafts.hospitalId],
    references: [hospitals.hospitalId],
  }),
  createdBy: one(users, {
    fields: [hospitalsDrafts.createdByUserId],
    references: [users.userId],
  }),
}))

// HOSPITALS HISTORY
export const hospitalsHistory = pgTable("nt_hospitals_history", {
  id: serial("id").primaryKey(),
  version: integer("version").notNull(),
  hospitalId: uuid("hospital_id")
    .references(() => hospitals.hospitalId, { onDelete: "cascade" })
    .notNull(),
  restoreKey: uuid("restore_key"),
  changes: jsonb("data").default([]),

  createdAt: timestamp("created_at").defaultNow().notNull(),
})

export const hospitalsHistoryRelations = relations(hospitalsHistory, ({ one }) => ({
  hospital: one(hospitals, {
    fields: [hospitalsHistory.hospitalId],
    references: [hospitals.hospitalId],
  }),
}))

// DEVICES
export const editorInfo = pgTable("nt_editor_info", {
  id: serial("id").primaryKey(),
  dataVersion: integer("data_version").notNull().default(1),
  lastPublishDate: timestamp("last_publish_date"),
  lastDataKeysSyncDate: timestamp("last_data_keys_sync_date"),
  integrityPolicy: jsonb("integrity_policy").$type<IntegrityPolicy>().default({
    enforcementMode: "off",
    scanScope: "affected_scripts_only",
    triggerSources: {
      scriptEdits: false,
      dataKeyLibraryEdits: false,
      deletions: false,
      imports: false,
    },
    useBaseline: true,
  }).notNull(),
  integrityBaseline: jsonb("integrity_baseline").$type<IntegrityBaseline>().default({
    capturedAt: null,
    capturedByUserId: null,
    totalBlockingIssues: 0,
    totalScripts: 0,
    fingerprintVersion: 2,
    ruleSetVersion: "2026-04-26",
    fingerprints: [],
    acceptedImportFingerprints: [],
    acceptedImportFingerprintRefs: {},
  }).notNull(),
  // Content sync with another editor (source/target roles, editing lock, hotfixes): lib/content-sync.ts
  contentSync: jsonb("content_sync").$type<Partial<ContentSyncSettings>>().default({}).notNull(),
})

// DEVICES
export const devices = pgTable("nt_devices", {
  id: serial("id").primaryKey(),
  deviceId: text("device_id").notNull().unique(),
  deviceHash: text("device_hash").notNull().unique(),
  deviceAuthSecret: text("device_auth_secret"),
  deviceAuthSecretRotatedAt: timestamp("device_auth_secret_rotated_at"),
  details: jsonb("details").default({}),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp("deleted_at"),
})

// DEVICE AUTH NONCES (replay protection for signed mobile requests)
export const deviceAuthNonces = pgTable("nt_device_auth_nonces", {
  id: serial("id").primaryKey(),
  deviceId: text("device_id").notNull(),
  nonce: text("nonce").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  deviceNonceUnique: uniqueIndex("device_auth_nonce_unique").on(table.deviceId, table.nonce),
  expiresIndex: index("device_auth_nonce_expires_idx").on(table.expiresAt),
}))

// DEVICE UPDATE EVENTS
export const deviceUpdateEvents = pgTable("nt_device_update_events", {
  id: serial("id").primaryKey(),
  eventId: uuid("event_id").notNull().unique().defaultRandom(),

  deviceId: text("device_id").notNull(),

  eventType: text("event_type").notNull(),
  status: text("status"),
  countryISO: text("country_iso"),
  appVersion: text("app_version"),
  runtimeVersion: text("runtime_version"),
  updateRelease: text("update_release"),
  apkReleaseId: uuid("apk_release_id").references(() => apkReleases.apkReleaseId, { onDelete: "set null" }),
  otaUpdateId: text("ota_update_id"),
  otaChannel: text("ota_channel"),
  errorCode: text("error_code"),
  errorMessage: text("error_message"),
  payload: jsonb("payload").default("{}").notNull(),

  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  deviceIndex: index("device_update_events_device_idx").on(table.deviceId),
  typeIndex: index("device_update_events_type_idx").on(table.eventType),
}))

// DEVICE APP STATES
export const deviceAppStates = pgTable("nt_device_app_states", {
  id: serial("id").primaryKey(),

  deviceId: text("device_id").notNull(),

  appVersion: text("app_version").notNull(),
  runtimeVersion: text("runtime_version").notNull(),
  updateRelease: text("update_release"),
  countryISO: text("country_iso"),
  androidVersion: text("android_version"),
  androidSdk: integer("android_sdk"),
  manufacturer: text("manufacturer"),
  model: text("model"),
  deviceCapabilities: jsonb("device_capabilities").default({}).notNull(),

  otaUpdateId: text("ota_update_id"),
  otaChannel: text("ota_channel"),

  apkReleaseId: uuid("apk_release_id").references(() => apkReleases.apkReleaseId, { onDelete: "set null" }),
  lastPolicySeenVersion: integer("last_policy_seen_version"),
  lastPolicySeenAt: timestamp("last_policy_seen_at"),

  lastSeenAt: timestamp("last_seen_at").defaultNow().notNull(),
  reportedAt: timestamp("reported_at").defaultNow().notNull(),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull().$onUpdate(() => new Date()),
}, (table) => ({
  deviceUnique: uniqueIndex("device_app_state_unique").on(table.deviceId),
}))

export const deviceAppStatesRelations = relations(deviceAppStates, ({ one }) => ({
  apkRelease: one(apkReleases, {
    fields: [deviceAppStates.apkReleaseId],
    references: [apkReleases.apkReleaseId],
  }),
}))

// FILES
export const files = pgTable("nt_files", {
  id: serial("id").primaryKey(),
  fileId: uuid("file_id").notNull().unique().defaultRandom(),
  ownerId: uuid("owner_id").references(() => users.userId, { onDelete: "cascade" }),
  filename: text("filename").notNull(),
  contentType: text("content_type").notNull(),
  size: integer("size").notNull(),
  metadata: jsonb("metadata").default("{}").notNull(),
  data: bytea("data").notNull(),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp("deleted_at"),
})

export const filesRelations = relations(files, ({ many, one }) => ({
  aliases: many(filesAliases),
  owner: one(users, {
    fields: [files.ownerId],
    references: [users.userId],
  }),
}))

export const filesChunks = pgTable("nt_files_chunks", {
  id: serial("id").primaryKey(),
  chunkId: uuid("chunk_id").notNull().unique().defaultRandom(),
  fileId: uuid("file_id")
    .references(() => files.fileId, { onDelete: "cascade" })
    .notNull(),
  data: bytea("data").notNull(),
})

// FILES ALIASES
export const filesAliases = pgTable("nt_files_aliases", {
  id: serial("id").primaryKey(),
  fileId: uuid("file_id").references(() => files.fileId, { onDelete: "cascade" }),
  alias: text("alias").notNull(),
})

// MDM PROVIDER PROFILES
export const mdmProviderProfiles = pgTable("nt_mdm_provider_profiles", {
  id: serial("id").primaryKey(),
  profileId: uuid("profile_id").notNull().unique().defaultRandom(),

  name: text("name").notNull(),
  provider: mdmProviderEnum("provider").default("headwind").notNull(),
  countryISO: text("country_iso").notNull(),
  hospitalId: uuid("hospital_id").references(() => hospitals.hospitalId, { onDelete: "set null" }),
  environment: text("environment").default("production"),
  isSharedInstance: boolean("is_shared_instance").default(false).notNull(),

  baseUrl: text("base_url").notNull(),
  apiKey: text("api_key"),
  defaultKioskPolicy: text("default_kiosk_policy"),
  providerCapabilities: jsonb("provider_capabilities").default({}).notNull(),
  settings: jsonb("settings").default({}).notNull(),
  isEnabled: boolean("is_enabled").default(true).notNull(),
  lastConnectionStatus: text("last_connection_status"),
  lastConnectionCheckedAt: timestamp("last_connection_checked_at"),
  lastConnectionError: text("last_connection_error"),
  lastDeviceSyncStatus: text("last_device_sync_status"),
  lastDeviceSyncAt: timestamp("last_device_sync_at"),
  lastDeviceSyncError: text("last_device_sync_error"),
  autoSyncEnabled: boolean("auto_sync_enabled").default(true).notNull(),
  autoLinkEnabled: boolean("auto_link_enabled").default(true).notNull(),
  autoLinkMinConfidence: integer("auto_link_min_confidence").default(95).notNull(),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull().$onUpdate(() => new Date()),
  deletedAt: timestamp("deleted_at"),
}, (table) => ({
  providerIndex: index("mdm_provider_profiles_provider_idx").on(table.provider),
  countryIndex: index("mdm_provider_profiles_country_idx").on(table.countryISO),
}))

// DEVICE MDM LINKS
export const deviceMdmLinks = pgTable("nt_device_mdm_links", {
  id: serial("id").primaryKey(),
  linkId: uuid("link_id").notNull().unique().defaultRandom(),

  deviceId: text("device_id").notNull().references(() => devices.deviceId, { onDelete: "cascade" }),
  provider: mdmProviderEnum("provider").default("headwind").notNull(),
  profileId: uuid("profile_id").references(() => mdmProviderProfiles.profileId, { onDelete: "set null" }),

  mdmDeviceId: text("mdm_device_id"),
  mdmConfigId: text("mdm_config_id"),
  mdmConfigName: text("mdm_config_name"),
  mdmGroupId: text("mdm_group_id"),
  mdmGroupName: text("mdm_group_name"),
  countryISO: text("country_iso"),
  hospitalId: uuid("hospital_id").references(() => hospitals.hospitalId, { onDelete: "set null" }),
  enrollmentStatus: mdmEnrollmentStatusEnum("enrollment_status").default("unknown").notNull(),
  managementState: mdmManagementStateEnum("management_state").default("unknown").notNull(),

  serialNumber: text("serial_number"),
  androidVersion: text("android_version"),
  deviceCapabilities: jsonb("device_capabilities").default({}).notNull(),
  lastMdmSeenAt: timestamp("last_mdm_seen_at"),
  lastSyncedAt: timestamp("last_synced_at"),
  lastSyncStatus: text("last_sync_status"),
  lastSyncError: text("last_sync_error"),
  linkSource: text("link_source").default("manual").notNull(),
  matchConfidence: integer("match_confidence"),
  matchReasons: jsonb("match_reasons").$type<string[]>().default([]).notNull(),
  payload: jsonb("payload").default({}).notNull(),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull().$onUpdate(() => new Date()),
}, (table) => ({
  deviceProviderUnique: uniqueIndex("device_mdm_link_device_provider_unique").on(table.deviceId, table.provider),
  deviceIndex: index("device_mdm_links_device_idx").on(table.deviceId),
  mdmDeviceIndex: index("device_mdm_links_mdm_device_idx").on(table.mdmDeviceId),
  profileIndex: index("device_mdm_links_profile_idx").on(table.profileId),
  countryIndex: index("device_mdm_links_country_idx").on(table.countryISO),
}))

export const mdmDeviceInventory = pgTable("nt_mdm_device_inventory", {
  id: serial("id").primaryKey(),
  inventoryId: uuid("inventory_id").notNull().unique().defaultRandom(),

  provider: mdmProviderEnum("provider").default("headwind").notNull(),
  profileId: uuid("profile_id").references(() => mdmProviderProfiles.profileId, { onDelete: "cascade" }).notNull(),
  mdmDeviceId: text("mdm_device_id").notNull(),
  suggestedDeviceId: text("suggested_device_id").references(() => devices.deviceId, { onDelete: "set null" }),
  linkedDeviceId: text("linked_device_id").references(() => devices.deviceId, { onDelete: "set null" }),

  countryISO: text("country_iso"),
  mdmConfigId: text("mdm_config_id"),
  mdmConfigName: text("mdm_config_name"),
  mdmGroupId: text("mdm_group_id"),
  mdmGroupName: text("mdm_group_name"),
  enrollmentStatus: mdmEnrollmentStatusEnum("enrollment_status").default("unknown").notNull(),
  managementState: mdmManagementStateEnum("management_state").default("unknown").notNull(),

  serialNumber: text("serial_number"),
  androidVersion: text("android_version"),
  androidSdk: integer("android_sdk"),
  manufacturer: text("manufacturer"),
  model: text("model"),
  deviceCapabilities: jsonb("device_capabilities").default({}).notNull(),
  lastMdmSeenAt: timestamp("last_mdm_seen_at"),

  matchStatus: mdmInventoryMatchStatusEnum("match_status").default("unmatched").notNull(),
  matchConfidence: integer("match_confidence").default(0).notNull(),
  matchReasons: jsonb("match_reasons").$type<string[]>().default([]).notNull(),
  reviewNote: text("review_note"),
  ignoredAt: timestamp("ignored_at"),
  reviewedAt: timestamp("reviewed_at"),
  reviewedByUserId: uuid("reviewed_by_user_id").references(() => users.userId, { onDelete: "set null" }),
  payload: jsonb("payload").default({}).notNull(),

  firstSeenAt: timestamp("first_seen_at").defaultNow().notNull(),
  lastSeenAt: timestamp("last_seen_at").defaultNow().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull().$onUpdate(() => new Date()),
}, (table) => ({
  profileMdmDeviceUnique: uniqueIndex("mdm_device_inventory_profile_device_unique").on(table.profileId, table.mdmDeviceId),
  profileIndex: index("mdm_device_inventory_profile_idx").on(table.profileId),
  matchStatusIndex: index("mdm_device_inventory_match_status_idx").on(table.matchStatus),
  suggestedDeviceIndex: index("mdm_device_inventory_suggested_device_idx").on(table.suggestedDeviceId),
  linkedDeviceIndex: index("mdm_device_inventory_linked_device_idx").on(table.linkedDeviceId),
  serialIndex: index("mdm_device_inventory_serial_idx").on(table.serialNumber),
}))

export const mdmProviderProfilesRelations = relations(mdmProviderProfiles, ({ one, many }) => ({
  hospital: one(hospitals, {
    fields: [mdmProviderProfiles.hospitalId],
    references: [hospitals.hospitalId],
  }),
  deviceLinks: many(deviceMdmLinks),
  deviceInventory: many(mdmDeviceInventory),
}))

export const deviceMdmLinksRelations = relations(deviceMdmLinks, ({ one }) => ({
  device: one(devices, {
    fields: [deviceMdmLinks.deviceId],
    references: [devices.deviceId],
  }),
  profile: one(mdmProviderProfiles, {
    fields: [deviceMdmLinks.profileId],
    references: [mdmProviderProfiles.profileId],
  }),
  hospital: one(hospitals, {
    fields: [deviceMdmLinks.hospitalId],
    references: [hospitals.hospitalId],
  }),
}))

export const mdmDeviceInventoryRelations = relations(mdmDeviceInventory, ({ one }) => ({
  profile: one(mdmProviderProfiles, {
    fields: [mdmDeviceInventory.profileId],
    references: [mdmProviderProfiles.profileId],
  }),
  suggestedDevice: one(devices, {
    fields: [mdmDeviceInventory.suggestedDeviceId],
    references: [devices.deviceId],
    relationName: "mdmInventorySuggestedDevice",
  }),
  linkedDevice: one(devices, {
    fields: [mdmDeviceInventory.linkedDeviceId],
    references: [devices.deviceId],
    relationName: "mdmInventoryLinkedDevice",
  }),
  reviewedBy: one(users, {
    fields: [mdmDeviceInventory.reviewedByUserId],
    references: [users.userId],
  }),
}))

// APK RELEASES
export const apkReleases = pgTable("nt_apk_releases", {
  id: serial("id").primaryKey(),
  apkReleaseId: uuid("apk_release_id").notNull().unique().defaultRandom(),
  runtimeVersion: text("runtime_version").notNull(),
  versionName: text("version_name").notNull(),
  versionCode: integer("version_code").notNull(),
  status: apkReleaseStatusEnum("status").notNull().default("uploaded"),
  isAvailable: boolean("is_available").default(false).notNull(),

  fileId: uuid("file_id").references(() => files.fileId, { onDelete: "set null" }),
  fileSize: integer("file_size"),
  checksumSha256: text("checksum_sha256"),
  signatureSha256: text("signature_sha256"),

  validatedAt: timestamp("validated_at"),
  approvedAt: timestamp("approved_at"),

  releaseNotes: text("release_notes").default(""),
  releasedAt: timestamp("released_at"),
  createdByUserId: uuid("created_by_user_id").references(() => users.userId, { onDelete: "set null" }),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull().$onUpdate(() => new Date()),
  deletedAt: timestamp("deleted_at"),
}, (table) => ({
  uniqueVersionCode: uniqueIndex("apk_release_unique_version").on(table.versionCode),
  statusIndex: index("apk_release_status_index").on(table.status),
}))

export const apkReleasesRelations = relations(apkReleases, ({ one }) => ({
  file: one(files, {
    fields: [apkReleases.fileId],
    references: [files.fileId],
  }),
  createdBy: one(users, {
    fields: [apkReleases.createdByUserId],
    references: [users.userId],
  }),
}))

// OTA RELEASES
export const otaReleases = pgTable("nt_ota_releases", {
  id: serial("id").primaryKey(),
  otaReleaseId: uuid("ota_release_id").notNull().unique().defaultRandom(),
  label: text("label").notNull(),
  appVersion: text("app_version"),
  runtimeVersion: text("runtime_version").notNull(),
  channel: text("channel").notNull(),
  platform: text("platform").default("android").notNull(),
  easUpdateGroupId: text("eas_update_group_id"),
  easUpdateId: text("eas_update_id"),
  message: text("message").default(""),
  publishedAt: timestamp("published_at").defaultNow().notNull(),
  createdByUserId: uuid("created_by_user_id").references(() => users.userId, { onDelete: "set null" }),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull().$onUpdate(() => new Date()),
  deletedAt: timestamp("deleted_at"),
}, (table) => ({
  uniqueReleasePerChannelRuntime: uniqueIndex("ota_release_unique_label_channel_runtime").on(table.label, table.channel, table.runtimeVersion),
  channelIndex: index("ota_release_channel_idx").on(table.channel),
  runtimeIndex: index("ota_release_runtime_idx").on(table.runtimeVersion),
}))

export const otaReleasesRelations = relations(otaReleases, ({ one }) => ({
  createdBy: one(users, {
    fields: [otaReleases.createdByUserId],
    references: [users.userId],
  }),
}))

// APP UPDATE POLICIES
export const appUpdatePolicies = pgTable("nt_app_update_policies", {
  id: serial("id").primaryKey(),
  policyId: uuid("policy_id").notNull().unique().defaultRandom(),
  runtimeVersion: text("runtime_version").notNull(),
  policyVersion: integer("policy_version").default(1).notNull(),

  otaEnabled: boolean("ota_enabled").default(true).notNull(),
  otaChannel: text("ota_channel").default("production").notNull(),

  apkAutoDownload: boolean("apk_auto_download").default(true).notNull(),
  apkDeliveryMode: appUpdateDeliveryModeEnum("apk_delivery_mode").default("in_app").notNull(),
  apkForceInstall: boolean("apk_force_install").default(false).notNull(),
  apkGracePeriodHours: integer("apk_grace_period_hours"),
  apkForceAfter: timestamp("apk_force_after"),
  apkInstallWindow: text("apk_install_window").default("on_restart"),

  apkMessageTitle: text("apk_message_title").default(""),
  apkMessageBody: text("apk_message_body").default(""),

  // Fleet data-cost control: when true, tablets only auto-download the APK over an
  // unmetered (Wi-Fi/Ethernet) connection. Enforced client-side by the background
  // download controller; the device still receives the policy on any network.
  apkWifiOnly: boolean("apk_wifi_only").default(false).notNull(),

  // Staged canary rollout. `apk_rollout_percentage` (0-100) deterministically gates
  // what fraction of eligible devices are served the current release; the rest stay
  // on their version until the percentage is ramped. `apk_rollout_halted` freezes the
  // rollout (no device is served the current release) — set manually or automatically
  // when post-install health regresses past the auto-halt thresholds below.
  apkRolloutPercentage: integer("apk_rollout_percentage").default(100).notNull(),
  apkRolloutHalted: boolean("apk_rollout_halted").default(false).notNull(),
  apkRolloutHaltedReason: text("apk_rollout_halted_reason"),
  // Post-install health / auto-halt tuning.
  apkHealthCheckHours: integer("apk_health_check_hours").default(24).notNull(),
  apkAutoHaltThresholdPercent: integer("apk_auto_halt_threshold_percent").default(25).notNull(),
  apkAutoHaltMinDevices: integer("apk_auto_halt_min_devices").default(5).notNull(),

  currentApkReleaseId: uuid("current_apk_release_id").references(() => apkReleases.apkReleaseId, { onDelete: "set null" }),
  rollbackApkReleaseId: uuid("rollback_apk_release_id").references(() => apkReleases.apkReleaseId, { onDelete: "set null" }),
  targetScope: text("target_scope").default("country").notNull(),
  targetGroupId: text("target_group_id"),
  targetHospitalId: uuid("target_hospital_id").references(() => hospitals.hospitalId, { onDelete: "set null" }),
  targetCountryISO: text("target_country_iso"),
  rollbackEnabled: boolean("rollback_enabled").default(false).notNull(),
  createdByUserId: uuid("created_by_user_id").references(() => users.userId, { onDelete: "set null" }),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull().$onUpdate(() => new Date()),
  deletedAt: timestamp("deleted_at"),
}, (table) => ({
}))

export const appUpdatePoliciesRelations = relations(appUpdatePolicies, ({ one }) => ({
  currentApkRelease: one(apkReleases, {
    fields: [appUpdatePolicies.currentApkReleaseId],
    references: [apkReleases.apkReleaseId],
    relationName: "currentApkRelease",
  }),
  rollbackApkRelease: one(apkReleases, {
    fields: [appUpdatePolicies.rollbackApkReleaseId],
    references: [apkReleases.apkReleaseId],
    relationName: "rollbackApkRelease",
  }),
  createdBy: one(users, {
    fields: [appUpdatePolicies.createdByUserId],
    references: [users.userId],
  }),
  targetHospital: one(hospitals, {
    fields: [appUpdatePolicies.targetHospitalId],
    references: [hospitals.hospitalId],
  }),
}))

// DEVICE ROLLOUT STATES
export const deviceRolloutStates = pgTable("nt_device_rollout_states", {
  id: serial("id").primaryKey(),
  rolloutStateId: uuid("rollout_state_id").notNull().unique().defaultRandom(),

  deviceId: text("device_id").notNull(),
  apkReleaseId: uuid("apk_release_id").references(() => apkReleases.apkReleaseId, { onDelete: "cascade" }),
  countryISO: text("country_iso"),
  deliveryMode: appUpdateDeliveryModeEnum("delivery_mode").default("in_app").notNull(),
  rolloutState: deviceRolloutStateEnum("rollout_state").default("pending").notNull(),
  downloadProgress: integer("download_progress").default(0),

  mdmPushRequestedAt: timestamp("mdm_push_requested_at"),
  mdmPushAcknowledgedAt: timestamp("mdm_push_acknowledged_at"),
  downloadStartedAt: timestamp("download_started_at"),
  downloadCompletedAt: timestamp("download_completed_at"),
  installStartedAt: timestamp("install_started_at"),
  installCompletedAt: timestamp("install_completed_at"),
  rollbackRequired: boolean("rollback_required").default(false).notNull(),
  lastErrorCode: text("last_error_code"),
  lastErrorMessage: text("last_error_message"),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull().$onUpdate(() => new Date()),
}, (table) => ({
  deviceApkUnique: uniqueIndex("device_rollout_state_device_apk_unique").on(table.deviceId, table.apkReleaseId),
  deviceIndex: index("device_rollout_states_device_idx").on(table.deviceId),
  releaseIndex: index("device_rollout_states_release_idx").on(table.apkReleaseId),
  stateIndex: index("device_rollout_states_state_idx").on(table.rolloutState),
  countryIndex: index("device_rollout_states_country_idx").on(table.countryISO),
}))

export const deviceRolloutStatesRelations = relations(deviceRolloutStates, ({ one }) => ({
  apkRelease: one(apkReleases, {
    fields: [deviceRolloutStates.apkReleaseId],
    references: [apkReleases.apkReleaseId],
  }),
}))

// APK RELEASES DRAFTS
export const apkReleasesDrafts = pgTable("nt_apk_releases_drafts", {
  id: serial("id").primaryKey(),
  apkReleaseDraftId: uuid("apk_release_draft_id").notNull().unique().defaultRandom(),
  apkReleaseId: uuid("apk_release_id").references(() => apkReleases.apkReleaseId, { onDelete: "cascade" }),
  data: jsonb("data").$type<typeof apkReleases.$inferInsert>().notNull(),
  createdByUserId: uuid("created_by_user_id").references(() => users.userId, { onDelete: "set null" }),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull().$onUpdate(() => new Date()),
})

export const apkReleasesDraftsRelations = relations(apkReleasesDrafts, ({ one }) => ({
  apkRelease: one(apkReleases, {
    fields: [apkReleasesDrafts.apkReleaseId],
    references: [apkReleases.apkReleaseId],
  }),
  createdBy: one(users, {
    fields: [apkReleasesDrafts.createdByUserId],
    references: [users.userId],
  }),
}))

// APP UPDATE POLICIES DRAFTS
export const appUpdatePoliciesDrafts = pgTable("nt_app_update_policies_drafts", {
  id: serial("id").primaryKey(),
  policyDraftId: uuid("policy_draft_id").notNull().unique().defaultRandom(),
  policyId: uuid("policy_id").references(() => appUpdatePolicies.policyId, { onDelete: "cascade" }),
  data: jsonb("data").$type<typeof appUpdatePolicies.$inferInsert>().notNull(),
  createdByUserId: uuid("created_by_user_id").references(() => users.userId, { onDelete: "set null" }),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull().$onUpdate(() => new Date()),
})

export const appUpdatePoliciesDraftsRelations = relations(appUpdatePoliciesDrafts, ({ one }) => ({
  policy: one(appUpdatePolicies, {
    fields: [appUpdatePoliciesDrafts.policyId],
    references: [appUpdatePolicies.policyId],
  }),
  createdBy: one(users, {
    fields: [appUpdatePoliciesDrafts.createdByUserId],
    references: [users.userId],
  }),
}))

export const filesAliasesRelations = relations(filesAliases, ({ one }) => ({
  owner: one(files, {
    fields: [filesAliases.fileId],
    references: [files.fileId],
  }),
}))

// CONFIG KEYS
export const configKeys = pgTable(
  "nt_config_keys",
  {
    id: serial("id").primaryKey(),
    configKeyId: uuid("config_key_id").notNull().unique().defaultRandom(),
    oldConfigKeyId: text("old_config_key_id").unique(),
    position: integer("position").notNull(),
    version: integer("version").notNull(),

    key: text("key").notNull().unique(),
    label: text("label").notNull().unique(),
    summary: text("summary").notNull(),
    source: text("source").default("editor"),
    preferences: jsonb("preferences").default(JSON.stringify(defaultPreferences)).notNull(),

    publishDate: timestamp("publish_date").defaultNow().notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
    deletedAt: timestamp("deleted_at"),
  },
  (table) => ({
    searchIndex: index("config_keys_search_index").using(
      "gin",
      sql`(
                    to_tsvector('english', ${table.key}) ||
                    to_tsvector('english', ${table.label}) ||
                    to_tsvector('english', ${table.summary})
                )`,
    ),
  }),
)

export const configKeysRelations = relations(configKeys, ({ many, one }) => ({
  history: many(configKeysHistory),
  draft: one(configKeysDrafts, {
    fields: [configKeys.configKeyId],
    references: [configKeysDrafts.configKeyId],
  }),
}))

// CONFIG KEYS DRAFTS
export const configKeysDrafts = pgTable("nt_config_keys_drafts", {
  id: serial("id").primaryKey(),
  configKeyDraftId: uuid("config_key_draft_id").notNull().unique().defaultRandom(),
  configKeyId: uuid("config_key_id").references(() => configKeys.configKeyId, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  data: jsonb("data").$type<typeof configKeys.$inferInsert>().notNull(),
  createdByUserId: uuid("created_by_user_id").references(() => users.userId, { onDelete: "set null" }),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
})

export const configKeysDraftsRelations = relations(configKeysDrafts, ({ one }) => ({
  configKey: one(configKeys, {
    fields: [configKeysDrafts.configKeyId],
    references: [configKeys.configKeyId],
  }),
  createdBy: one(users, {
    fields: [configKeysDrafts.createdByUserId],
    references: [users.userId],
  }),
}))

// CONFIG KEYS HISTORY
export const configKeysHistory = pgTable("nt_config_keys_history", {
  id: serial("id").primaryKey(),
  version: integer("version").notNull(),
  configKeyId: uuid("config_key_id")
    .references(() => configKeys.configKeyId, { onDelete: "cascade" })
    .notNull(),
  restoreKey: uuid("restore_key"),
  changes: jsonb("data").default([]),

  createdAt: timestamp("created_at").defaultNow().notNull(),
})

export const configKeysHistoryRelations = relations(configKeysHistory, ({ one }) => ({
  configKey: one(configKeys, {
    fields: [configKeysHistory.configKeyId],
    references: [configKeys.configKeyId],
  }),
}))

// SCRIPTS
export const scripts = pgTable(
  "nt_scripts",
  {
    id: serial("id").primaryKey(),
    scriptId: uuid("script_id").notNull().unique().defaultRandom(),
    oldScriptId: text("old_script_id").unique(),
    version: integer("version").notNull(),

    type: scriptTypeEnum("type").notNull().default("admission"),
    position: integer("position").notNull(),
    source: text("source").default("editor"),
    title: text("title").notNull(),
    printTitle: text("print_title").notNull(),
    description: text("description").notNull().default(""),
    hospitalId: uuid("hospital_id").references(() => hospitals.hospitalId, { onDelete: "set null" }),
    exportable: boolean("exportable").notNull().default(true),
    // Which session ID the app generates and accepts for this script: "nuid" or "muid" (lib/script-id-type.ts).
    idType: text("id_type").$type<"nuid" | "muid">().notNull().default("nuid"),
    nuidSearchEnabled: boolean("nuid_search_enabled").notNull().default(false),
    nuidSearchFields: jsonb("nuid_search_fields").default("[]").notNull(),
    eligibilityCriteria: jsonb("eligibility_criteria").$type<EligibilityCriteria | null>(),
    conditionErrorReport: jsonb("condition_error_report").$type<{
      count: number
      findings: { location: string; href?: string; message?: string }[]
      configurationSignature?: string
    } | null>(),
    reviewable: boolean("reviewable").notNull().default(false),
    reviewConfigurations: jsonb("review_configurations").default("[]").notNull(),
    preferences: jsonb("preferences").default(JSON.stringify(defaultPreferences)).notNull(),
    printConfig: jsonb("print_config")
      .notNull()
      .default(`{
              "headerFormat": "",
              "headerFields": [],
              "footerFields": [],
              "sections": []
            }`)
      .$type<{
        headerFormat?: string
        headerFields: string[]
        footerFields: string[]
        sections: any[]
        /** Page orientation of the printout. Missing = portrait. */
        orientation?: ScriptPrintOrientation
      }>(),
    printSections: jsonb("print_sections").default("[]").notNull(),

    archived: boolean('archived').notNull().default(false),
    publishDate: timestamp("publish_date").defaultNow().notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
    deletedAt: timestamp("deleted_at"),
  },
  (table) => ({
    searchIndex: index("scripts_search_index").using(
      "gin",
      sql`(
                    to_tsvector('english', ${table.title}) ||
                    to_tsvector('english', ${table.description})
                )`,
    ),
    idTypeCheck: check("nt_scripts_id_type_check", sql`${table.idType} IN ('nuid', 'muid')`),
  }),
)

export const scriptsRelations = relations(scripts, ({ many, one }) => ({
  screens: many(screens),
  screensDrafts: many(screensDrafts),
  screensHistory: many(screensHistory),
  diagnoses: many(diagnoses),
  diagnosesDrafts: many(diagnosesDrafts),
  diagnosesHistory: many(diagnosesHistory),
  problems: many(problems),
  problemsDrafts: many(problemsDrafts),
  problemsHistory: many(problemsHistory),
  history: many(scriptsHistory),
  drugsLibrary: many(drugsLibrary),
  draft: one(scriptsDrafts, {
    fields: [scripts.scriptId],
    references: [scriptsDrafts.scriptId],
  }),
}))

// SCRIPTS DRAFTS
export const scriptsDrafts = pgTable("nt_scripts_drafts", {
  id: serial("id").primaryKey(),
  scriptDraftId: uuid("script_draft_id").notNull().unique().defaultRandom(),
  scriptId: uuid("script_id").references(() => scripts.scriptId, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  hospitalId: uuid("hospital_id").references(() => hospitals.hospitalId, { onDelete: "set null" }),
  data: jsonb("data")
    .$type<
      typeof scripts.$inferInsert & { nuidSearchFields: ScriptField[] } & { reviewConfigurations: ScreenReviewField[] } & { eligibilityCriteria?: EligibilityCriteria | null }
    >()
    .notNull(),
  draftOrigin: draftOriginEnum("draft_origin").notNull().default("editor"),
  createdByUserId: uuid("created_by_user_id").references(() => users.userId, { onDelete: "set null" }),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
  archived: boolean('archived').notNull().default(false),
})

export const scriptsDraftsRelations = relations(scriptsDrafts, ({ one, many }) => ({
  screensDrafts: many(screensDrafts),
  diagnosesDrafts: many(diagnosesDrafts),
  problemsDrafts: many(problemsDrafts),
  script: one(scripts, {
    fields: [scriptsDrafts.scriptId],
    references: [scripts.scriptId],
  }),
  createdBy: one(users, {
    fields: [scriptsDrafts.createdByUserId],
    references: [users.userId],
  }),
}))

// SCRIPTS HISTORY
export const scriptsHistory = pgTable("nt_scripts_history", {
  id: serial("id").primaryKey(),
  version: integer("version").notNull(),
  scriptId: uuid("script_id")
    .references(() => scripts.scriptId, { onDelete: "cascade" })
    .notNull(),
  restoreKey: uuid("restore_key"),
  changes: jsonb("data").default([]),

  createdAt: timestamp("created_at").defaultNow().notNull(),
})

export const scriptsHistoryRelations = relations(scriptsHistory, ({ one }) => ({
  script: one(scripts, {
    fields: [scriptsHistory.scriptId],
    references: [scripts.scriptId],
  }),
}))

// SCREENS
export const screens = pgTable(
  "nt_screens",
  {
    id: serial("id").primaryKey(),
    screenId: uuid("screen_id").notNull().unique().defaultRandom(),
    oldScreenId: text("old_screen_id").unique(),
    oldScriptId: text("old_script_id"),
    version: integer("version").notNull(),
    scriptId: uuid("script_id")
      .references(() => scripts.scriptId, { onDelete: "cascade" })
      .notNull(),

    type: screenTypeEnum("type").notNull(),
    position: integer("position").notNull(),
    source: text("source").default("editor"),
    sectionTitle: text("section_title").notNull(),
    previewTitle: text("preview_title").notNull().default(""),
    previewPrintTitle: text("preview_print_title").notNull().default(""),
    condition: text("condition").notNull().default(""),
    skipToCondition: text("skip_to_condition").notNull().default(""),
    skipToScreenId: text("skip_to_screen_id"),
    epicId: text("epic_id").notNull().default(""),
    storyId: text("story_id").notNull().default(""),
    refId: text("ref_id").notNull().default(""),
    refIdDataKey: text("ref_id_data_key").notNull().default(""),
    refKey: text("ref_key").notNull().default(""),
    refKeyDataKey: text("ref_key_data_key").notNull().default(""),
    step: text("step").notNull().default(""),
    actionText: text("action_text").notNull().default(""),
    contentText: text("content_text").notNull().default(""),
    contentTextImage: jsonb("content_text_image").$type<null | FileReference>(),
    infoText: text("info_text").notNull().default(""),
    title: text("title").notNull(),
    title1: text("title1").notNull().default(""),
    title2: text("title2").notNull().default(""),
    title3: text("title3").notNull().default(""),
    title4: text("title4").notNull().default(""),
    text1: text("text1").notNull().default(""),
    text2: text("text2").notNull().default(""),
    text3: text("text3").notNull().default(""),
    image1: jsonb("image1").$type<null | FileReference>(),
    image2: jsonb("image2").$type<null | FileReference>(),
    image3: jsonb("image3").$type<null | FileReference>(),
    instructions: text("instructions").notNull().default(""),
    instructions2: text("instructions2").notNull().default(""),
    instructions3: text("instructions3").notNull().default(""),
    instructions4: text("instructions4").notNull().default(""),
    hcwDiagnosesInstructions: text("hcw_diagnoses_instructions").notNull().default(""),
    suggestedDiagnosesInstructions: text("suggested_diagnoses_instructions").notNull().default(""),
    hcwProblemsInstructions: text("hcw_problems_instructions").notNull().default(""),
    suggestedProblemsInstructions: text("suggested_problems_instructions").notNull().default(""),
    notes: text("notes").notNull().default(""),
    dataType: text("data_type").notNull().default(""),
    key: text("key").notNull().default(""),
    keyId: text("key_id").notNull().default(""),
    label: text("label").notNull().default(""),
    negativeLabel: text("negative_label").notNull().default(""),
    positiveLabel: text("positive_label").notNull().default(""),
    timerValue: integer("timer_value"),
    multiplier: integer("multiplier"),
    minValue: integer("min_value"),
    maxValue: integer("max_value"),
    exportable: boolean("exportable").notNull().default(true),
    printable: boolean("printable"),
    skippable: boolean("skippable").notNull().default(false),
    confidential: boolean("confidential").notNull().default(false),
    confidentialLabelOnly: boolean("confidential_label_only").notNull().default(false),
    prePopulate: jsonb("pre_populate").default("[]").$type<string[]>().notNull(),
    fields: jsonb("fields").default("[]").$type<ScriptField[]>().notNull(),
    items: jsonb("items").default("[]").$type<ScriptItem[]>().notNull(),
    preferences: jsonb("preferences").default(JSON.stringify(defaultPreferences)).$type<Preferences>().notNull(),
    drugs: jsonb("drugs").default("[]").$type<DrugField[]>().notNull(),
    fluids: jsonb("fluids").default("[]").$type<FluidField[]>().notNull(),
    feeds: jsonb("feeds").default("[]").$type<FeedField[]>().notNull(),
    reasons: jsonb("reasons").default("[]").notNull().$type<{ key: string; value: string }[]>(),
    listStyle: listStyleEnum("list_style").default("none").notNull(),
    printDisplayColumns: integer('print_display_columns').default(2).notNull(),
    rankItems: boolean("rank_items").notNull().default(false),

    publishDate: timestamp("publish_date").defaultNow().notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
    deletedAt: timestamp("deleted_at"),
    collectionName: text("collection_name").notNull().default(""),
    collectionLabel: text("collection_label").notNull().default(""),
    repeatable: boolean("repeatable"),
    // Table display of a repeatable form (null = ordinary repeatable form).
    tableConfig: jsonb("table_config").$type<ScreenTableConfig | null>(),
  },
  (table) => ({
    searchIndex: index("screens_search_index").using(
      "gin",
      sql`(
                    to_tsvector('english', ${table.title})
                )`,
    ),
  }),
)

export const screensRelations = relations(screens, ({ many, one }) => ({
  history: many(screensHistory),
  script: one(scripts, {
    fields: [screens.scriptId],
    references: [scripts.scriptId],
  }),
  draft: one(screensDrafts, {
    fields: [screens.screenId],
    references: [screensDrafts.screenId],
  }),
}))

// SCREENS DRAFTS
export const screensDrafts = pgTable("nt_screens_drafts", {
  id: serial("id").primaryKey(),
  screenDraftId: uuid("screen_draft_id").notNull().unique().defaultRandom(),
  screenId: uuid("screen_id").references(() => screens.screenId, { onDelete: "cascade" }),
  scriptId: uuid("script_id").references(() => scripts.scriptId, { onDelete: "cascade" }),
  scriptDraftId: uuid("script_draft_id").references(() => scriptsDrafts.scriptDraftId, { onDelete: "cascade" }),
  type: screenTypeEnum("type").notNull(),
  position: integer("position").notNull(),
  data: jsonb("data").$type<typeof screens.$inferInsert>().notNull(),
  draftOrigin: draftOriginEnum("draft_origin").notNull().default("editor"),
  createdByUserId: uuid("created_by_user_id").references(() => users.userId, { onDelete: "set null" }),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
})

export const screensDraftsRelations = relations(screensDrafts, ({ one }) => ({
  screen: one(screens, {
    fields: [screensDrafts.screenId],
    references: [screens.screenId],
  }),
  scriptDraft: one(scriptsDrafts, {
    fields: [screensDrafts.scriptDraftId],
    references: [scriptsDrafts.scriptDraftId],
  }),
  script: one(scripts, {
    fields: [screensDrafts.scriptId],
    references: [scripts.scriptId],
  }),
  createdBy: one(users, {
    fields: [screensDrafts.createdByUserId],
    references: [users.userId],
  }),
}))

// SCREENS HISTORY
export const screensHistory = pgTable("nt_screens_history", {
  id: serial("id").primaryKey(),
  version: integer("version").notNull(),
  screenId: uuid("screen_id")
    .references(() => screens.screenId, { onDelete: "cascade" })
    .notNull(),
  scriptId: uuid("script_id")
    .references(() => scripts.scriptId, { onDelete: "cascade" })
    .notNull(),
  restoreKey: text("restore_key"),
  changes: jsonb("data").default([]),

  createdAt: timestamp("created_at").defaultNow().notNull(),
})

export const screensHistoryRelations = relations(screensHistory, ({ one }) => ({
  screen: one(screens, {
    fields: [screensHistory.screenId],
    references: [screens.screenId],
  }),
  script: one(scripts, {
    fields: [screensHistory.scriptId],
    references: [scripts.scriptId],
  }),
}))

// DIAGNOSES
export const diagnoses = pgTable(
  "nt_diagnoses",
  {
    id: serial("id").primaryKey(),
    diagnosisId: uuid("diagnosis_id").notNull().unique().defaultRandom(),
    oldDiagnosisId: text("old_diagnosis_id").unique(),
    oldScriptId: text("old_script_id"),
    version: integer("version").notNull(),
    scriptId: uuid("script_id")
      .references(() => scripts.scriptId, { onDelete: "cascade" })
      .notNull(),

    position: integer("position").notNull(),
    source: text("source").default("editor"),
    expression: text("expression").notNull(),
    name: text("name").notNull().default(""),
    description: text("description").notNull().default(""),
    key: text("key").default(""),
    keyId: text("key_id").notNull().default(""),
    severityOrder: integer("severity_order"),
    expressionMeaning: text("expression_meaning").notNull().default(""),
    symptoms: jsonb("symptoms").default("[]").$type<DiagnosisSymptom[]>().notNull(),
    text1: text("text1").notNull().default(""),
    text2: text("text2").notNull().default(""),
    text3: text("text3").notNull().default(""),
    image1: jsonb("image1").$type<null | FileReference>(),
    image2: jsonb("image2").$type<null | FileReference>(),
    image3: jsonb("image3").$type<null | FileReference>(),
    preferences: jsonb("preferences").default(JSON.stringify(defaultPreferences)).$type<Preferences>().notNull(),

    publishDate: timestamp("publish_date").defaultNow().notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
    deletedAt: timestamp("deleted_at"),
  },
  (table) => ({
    searchIndex: index("diagnoses_search_index").using(
      "gin",
      sql`(
                    to_tsvector('english', ${table.name})
                )`,
    ),
  }),
)

export const diagnosesRelations = relations(diagnoses, ({ many, one }) => ({
  history: many(diagnosesHistory),
  script: one(scripts, {
    fields: [diagnoses.scriptId],
    references: [scripts.scriptId],
  }),
  draft: one(diagnosesDrafts, {
    fields: [diagnoses.diagnosisId],
    references: [diagnosesDrafts.diagnosisId],
  }),
}))

// DIAGNOSES DRAFTS
export const diagnosesDrafts = pgTable("nt_diagnoses_drafts", {
  id: serial("id").primaryKey(),
  diagnosisDraftId: uuid("diagnosis_draft_id").notNull().unique().defaultRandom(),
  diagnosisId: uuid("diagnosis_id").references(() => diagnoses.diagnosisId, { onDelete: "cascade" }),
  scriptId: uuid("script_id").references(() => scripts.scriptId, { onDelete: "cascade" }),
  scriptDraftId: uuid("script_draft_id").references(() => scriptsDrafts.scriptDraftId, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  data: jsonb("data").$type<typeof diagnoses.$inferInsert>().notNull(),
  draftOrigin: draftOriginEnum("draft_origin").notNull().default("editor"),
  createdByUserId: uuid("created_by_user_id").references(() => users.userId, { onDelete: "set null" }),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
})

export const diagnosesDraftsRelations = relations(diagnosesDrafts, ({ one }) => ({
  diagnosis: one(diagnoses, {
    fields: [diagnosesDrafts.diagnosisId],
    references: [diagnoses.diagnosisId],
  }),
  scriptDraft: one(scriptsDrafts, {
    fields: [diagnosesDrafts.scriptDraftId],
    references: [scriptsDrafts.scriptDraftId],
  }),
  script: one(scripts, {
    fields: [diagnosesDrafts.scriptId],
    references: [scripts.scriptId],
  }),
  createdBy: one(users, {
    fields: [diagnosesDrafts.createdByUserId],
    references: [users.userId],
  }),
}))

// DIAGNOSES HISTORY
export const diagnosesHistory = pgTable("nt_diagnoses_history", {
  id: serial("id").primaryKey(),
  version: integer("version").notNull(),
  diagnosisId: uuid("diagnosis_id")
    .references(() => diagnoses.diagnosisId, { onDelete: "cascade" })
    .notNull(),
  scriptId: uuid("script_id")
    .references(() => scripts.scriptId, { onDelete: "cascade" })
    .notNull(),
  restoreKey: text("restore_key"),
  changes: jsonb("data").default([]),

  createdAt: timestamp("created_at").defaultNow().notNull(),
})

export const diagnosesHistoryRelations = relations(diagnosesHistory, ({ one }) => ({
  diagnosis: one(diagnoses, {
    fields: [diagnosesHistory.diagnosisId],
    references: [diagnoses.diagnosisId],
  }),
  script: one(scripts, {
    fields: [diagnosesHistory.scriptId],
    references: [scripts.scriptId],
  }),
}))

// PROBLEMS
export const problems = pgTable(
  "nt_problems",
  {
    id: serial("id").primaryKey(),
    problemId: uuid("problem_id").notNull().unique().defaultRandom(),
    oldScriptId: text("old_script_id"),
    version: integer("version").notNull(),
    scriptId: uuid("script_id")
      .references(() => scripts.scriptId, { onDelete: "cascade" })
      .notNull(),

    position: integer("position").notNull(),
    source: text("source").default("editor"),
    expression: text("expression").notNull(),
    name: text("name").notNull().default(""),
    description: text("description").notNull().default(""),
    key: text("key").default(""),
    keyId: text("key_id").notNull().default(""),
    severityOrder: integer("severity_order"),
    expressionMeaning: text("expression_meaning").notNull().default(""),
    symptoms: jsonb("symptoms").default("[]").$type<DiagnosisSymptom[]>().notNull(),
    text1: text("text1").notNull().default(""),
    text2: text("text2").notNull().default(""),
    text3: text("text3").notNull().default(""),
    image1: jsonb("image1").$type<null | FileReference>(),
    image2: jsonb("image2").$type<null | FileReference>(),
    image3: jsonb("image3").$type<null | FileReference>(),
    preferences: jsonb("preferences").default(JSON.stringify(defaultPreferences)).$type<Preferences>().notNull(),

    publishDate: timestamp("publish_date").defaultNow().notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
    deletedAt: timestamp("deleted_at"),
  },
  (table) => ({
    searchIndex: index("problems_search_index").using(
      "gin",
      sql`(
                    to_tsvector('english', ${table.name})
                )`,
    ),
  }),
)

export const problemsRelations = relations(problems, ({ many, one }) => ({
  history: many(problemsHistory),
  script: one(scripts, {
    fields: [problems.scriptId],
    references: [scripts.scriptId],
  }),
  draft: one(problemsDrafts, {
    fields: [problems.problemId],
    references: [problemsDrafts.problemId],
  }),
}))

// DIAGNOSES DRAFTS
export const problemsDrafts = pgTable("nt_problems_drafts", {
  id: serial("id").primaryKey(),
  problemDraftId: uuid("problem_draft_id").notNull().unique().defaultRandom(),
  problemId: uuid("problem_id").references(() => problems.problemId, { onDelete: "cascade" }),
  scriptId: uuid("script_id").references(() => scripts.scriptId, { onDelete: "cascade" }),
  scriptDraftId: uuid("script_draft_id").references(() => scriptsDrafts.scriptDraftId, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  data: jsonb("data").$type<typeof problems.$inferInsert>().notNull(),
  draftOrigin: draftOriginEnum("draft_origin").notNull().default("editor"),
  createdByUserId: uuid("created_by_user_id").references(() => users.userId, { onDelete: "set null" }),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
})

export const problemsDraftsRelations = relations(problemsDrafts, ({ one }) => ({
  problem: one(problems, {
    fields: [problemsDrafts.problemId],
    references: [problems.problemId],
  }),
  scriptDraft: one(scriptsDrafts, {
    fields: [problemsDrafts.scriptDraftId],
    references: [scriptsDrafts.scriptDraftId],
  }),
  script: one(scripts, {
    fields: [problemsDrafts.scriptId],
    references: [scripts.scriptId],
  }),
  createdBy: one(users, {
    fields: [problemsDrafts.createdByUserId],
    references: [users.userId],
  }),
}))

// DIAGNOSES HISTORY
export const problemsHistory = pgTable("nt_problems_history", {
  id: serial("id").primaryKey(),
  version: integer("version").notNull(),
  problemId: uuid("problem_id")
    .references(() => problems.problemId, { onDelete: "cascade" })
    .notNull(),
  scriptId: uuid("script_id")
    .references(() => scripts.scriptId, { onDelete: "cascade" })
    .notNull(),
  restoreKey: text("restore_key"),
  changes: jsonb("data").default([]),

  createdAt: timestamp("created_at").defaultNow().notNull(),
})

export const problemsHistoryRelations = relations(problemsHistory, ({ one }) => ({
  problem: one(problems, {
    fields: [problemsHistory.problemId],
    references: [problems.problemId],
  }),
  script: one(scripts, {
    fields: [problemsHistory.scriptId],
    references: [scripts.scriptId],
  }),
}))

// DRUGS LIBRARY
export const drugsLibraryItemValidationType = pgEnum("dff_item_validation_type", ["default", "condition"])

export const drugsLibrary = pgTable("nt_drugs_library", {
  id: serial("id").primaryKey(),
  itemId: uuid("item_id").notNull().unique().defaultRandom(),
  key: text("key").notNull().unique(),
  keyId: text("key_id").notNull().default(""),
  type: drugTypeEnum("type").notNull().default("drug"),
  drug: text("drug").notNull().default(""),
  minGestation: doublePrecision("min_gestation"),
  maxGestation: doublePrecision("max_gestation"),
  minWeight: doublePrecision("min_weight"),
  maxWeight: doublePrecision("max_weight"),
  minAge: doublePrecision("min_age"),
  maxAge: doublePrecision("max_age"),
  hourlyFeed: doublePrecision("hourly_feed"),
  hourlyFeedDivider: doublePrecision("hourly_feed_divider"),
  dosage: doublePrecision("dosage"),
  dosageMultiplier: doublePrecision("dosage_multiplier"),
  dayOfLife: text("day_of_life").notNull().default(""),
  dosageText: text("dosage_text").notNull().default(""),
  managementText: text("management_text").notNull().default(""),
  gestationKey: text("gestation_key").notNull().default(""),
  weightKey: text("weight_key").notNull().default(""),
  diagnosisKey: text("diagnosis_key").notNull().default(""),
  ageKey: text("age_key").notNull().default(""),
  ageKeyId: text("age_key_id").notNull().default(""),
  gestationKeyId: text("gestation_key_id").notNull().default(""),
  weightKeyId: text("weight_key_id").notNull().default(""),
  diagnosisKeyId: text("diagnosis_key_id").notNull().default(""),
  administrationFrequency: text("administration_frequency").notNull().default(""),
  drugUnit: text("drug_unit").notNull().default(""),
  routeOfAdministration: text("route_of_administration").notNull().default(""),
  position: integer("position").notNull(),
  condition: text("condition").notNull().default(""),
  calculator_condition: text("calculator_condition").notNull().default(""),
  validationType: drugsLibraryItemValidationType("validation_type").default("default"),
  version: integer("version").notNull(),

  publishDate: timestamp("publish_date").defaultNow().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
  deletedAt: timestamp("deleted_at"),
})

export const drugsLibraryRelations = relations(drugsLibrary, ({ many, one }) => ({
  history: many(drugsLibraryHistory),
  draft: one(drugsLibraryDrafts, {
    fields: [drugsLibrary.itemId],
    references: [drugsLibraryDrafts.itemId],
  }),
}))

// DRUGS LIBRARY DRAFTS
export const drugsLibraryDrafts = pgTable("nt_drugs_library_drafts", {
  id: serial("id").primaryKey(),
  itemDraftId: uuid("item_draft_id").notNull().unique().defaultRandom(),
  itemId: uuid("item_id").references(() => drugsLibrary.itemId, { onDelete: "cascade" }),
  key: text("key").notNull(),
  type: drugTypeEnum("type").notNull().default("drug"),
  position: integer("position").notNull(),
  data: jsonb("data").$type<typeof drugsLibrary.$inferInsert>().notNull(),
  createdByUserId: uuid("created_by_user_id").references(() => users.userId, { onDelete: "set null" }),

  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
})

export const drugsLibraryDraftsRelations = relations(drugsLibraryDrafts, ({ one }) => ({
  item: one(drugsLibrary, {
    fields: [drugsLibraryDrafts.itemId],
    references: [drugsLibrary.itemId],
  }),
  createdBy: one(users, {
    fields: [drugsLibraryDrafts.createdByUserId],
    references: [users.userId],
  }),
}))

// DRUGS LIBRARY HISTORY
export const drugsLibraryHistory = pgTable("nt_drugs_library_history", {
  id: serial("id").primaryKey(),
  version: integer("version").notNull(),
  itemId: uuid("item_id")
    .references(() => drugsLibrary.itemId, { onDelete: "cascade" })
    .notNull(),
  restoreKey: uuid("restore_key"),
  changes: jsonb("data").default([]),

  createdAt: timestamp("created_at").defaultNow().notNull(),
})

export const drugsLibraryHistoryRelations = relations(drugsLibraryHistory, ({ one }) => ({
  item: one(drugsLibrary, {
    fields: [drugsLibraryHistory.itemId],
    references: [drugsLibrary.itemId],
  }),
}))

// PENDING DELETION
export const pendingDeletion = pgTable("nt_pending_deletion", {
  id: serial("id").primaryKey(),
  scriptId: uuid("script_id").references(() => scripts.scriptId, { onDelete: "cascade" }),
  screenId: uuid("screen_id").references(() => screens.screenId, { onDelete: "cascade" }),
  screenScriptId: uuid("screen_script_id").references(() => scripts.scriptId, { onDelete: "cascade" }),
  diagnosisId: uuid("diagnosis_id").references(() => diagnoses.diagnosisId, { onDelete: "cascade" }),
  problemId: uuid("problem_id").references(() => problems.problemId, { onDelete: "cascade" }),
  diagnosisScriptId: uuid("diagnosis_script_id").references(() => scripts.scriptId, { onDelete: "cascade" }),
  problemScriptId: uuid("problem_script_id").references(() => scripts.scriptId, { onDelete: "cascade" }),
  configKeyId: uuid("config_key_id").references(() => configKeys.configKeyId, { onDelete: "cascade" }),
  hospitalId: uuid("hospital_id").references(() => hospitals.hospitalId, { onDelete: "cascade" }),
  drugsLibraryItemId: uuid("drugs_library_item_id").references(() => drugsLibrary.itemId, { onDelete: "cascade" }),
  scriptDraftId: uuid("script_draft_id").references(() => scriptsDrafts.scriptDraftId, { onDelete: "cascade" }),
  screenDraftId: uuid("screen_draft_id").references(() => screensDrafts.screenDraftId, { onDelete: "cascade" }),
  diagnosisDraftId: uuid("diagnosis_draft_id").references(() => diagnosesDrafts.diagnosisDraftId, {
    onDelete: "cascade",
  }),
  problemDraftId: uuid("problem_draft_id").references(() => problemsDrafts.problemDraftId, {
    onDelete: "cascade",
  }),
  configKeyDraftId: uuid("config_key_draft_id").references(() => configKeysDrafts.configKeyDraftId, {
    onDelete: "cascade",
  }),
  hospitalDraftId: uuid("hospital_draft_id").references(() => hospitalsDrafts.hospitalDraftId, {
    onDelete: "cascade",
  }),
  drugsLibraryItemDraftId: uuid("drugs_library_item_draft_id").references(() => drugsLibraryDrafts.itemDraftId, {
    onDelete: "cascade",
  }),
  dataKeyId: uuid("data_key_id").references(() => dataKeys.uuid, { onDelete: "cascade" }),
  dataKeyDraftId: uuid("data_key_draft_id").references(() => dataKeys.uuid, { onDelete: "cascade" }),
  aliasId: uuid("alias_id").references(() => aliases.uuid, { onDelete: "cascade" }),
  draftOrigin: draftOriginEnum("draft_origin").notNull().default("editor"),
  createdByUserId: uuid("created_by_user_id").references(() => users.userId, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
})

export const pendingDeletionRelations = relations(pendingDeletion, ({ one }) => ({
  script: one(scripts, {
    fields: [pendingDeletion.scriptId],
    references: [scripts.scriptId],
  }),
  screen: one(screens, {
    fields: [pendingDeletion.screenId],
    references: [screens.screenId],
  }),
  screenScript: one(scripts, {
    fields: [pendingDeletion.screenScriptId],
    references: [scripts.scriptId],
  }),
  diagnosis: one(diagnoses, {
    fields: [pendingDeletion.diagnosisId],
    references: [diagnoses.diagnosisId],
  }),
  diagnosisScript: one(scripts, {
    fields: [pendingDeletion.diagnosisScriptId],
    references: [scripts.scriptId],
  }),
  problem: one(problems, {
    fields: [pendingDeletion.problemId],
    references: [problems.problemId],
  }),
  problemScript: one(scripts, {
    fields: [pendingDeletion.problemDraftId],
    references: [scripts.scriptId],
  }),
  configKey: one(configKeys, {
    fields: [pendingDeletion.configKeyId],
    references: [configKeys.configKeyId],
  }),
  hospital: one(hospitals, {
    fields: [pendingDeletion.hospitalId],
    references: [hospitals.hospitalId],
  }),
  drugsLibraryItem: one(drugsLibrary, {
    fields: [pendingDeletion.drugsLibraryItemId],
    references: [drugsLibrary.itemId],
  }),
  scriptDraft: one(scriptsDrafts, {
    fields: [pendingDeletion.scriptId],
    references: [scriptsDrafts.scriptDraftId],
  }),
  screenDraft: one(screensDrafts, {
    fields: [pendingDeletion.screenId],
    references: [screensDrafts.screenDraftId],
  }),
  diagnosisDraft: one(diagnosesDrafts, {
    fields: [pendingDeletion.diagnosisId],
    references: [diagnosesDrafts.diagnosisDraftId],
  }),
  problemDraft: one(problemsDrafts, {
    fields: [pendingDeletion.problemId],
    references: [problemsDrafts.problemDraftId],
  }),
  configKeyDraft: one(configKeysDrafts, {
    fields: [pendingDeletion.configKeyId],
    references: [configKeysDrafts.configKeyDraftId],
  }),
  hospitalDraft: one(hospitalsDrafts, {
    fields: [pendingDeletion.hospitalId],
    references: [hospitalsDrafts.hospitalDraftId],
  }),
  drugsLibraryItemDraft: one(drugsLibraryDrafts, {
    fields: [pendingDeletion.drugsLibraryItemDraftId],
    references: [drugsLibraryDrafts.itemDraftId],
  }),
  dataKey: one(dataKeys, {
    fields: [pendingDeletion.dataKeyId],
    references: [dataKeys.uuid],
  }),
  dataKeyDraft: one(dataKeysDrafts, {
    fields: [pendingDeletion.dataKeyDraftId],
    references: [dataKeysDrafts.uuid],
  }),
  alias: one(aliases, {
    fields: [pendingDeletion.aliasId],
    references: [aliases.uuid],
  }),
  createdBy: one(users, {
    fields: [pendingDeletion.createdByUserId],
    references: [users.userId],
  }),
}))

// CHANGE LOGS
export const changeLogs = pgTable(
  "nt_change_logs",
  {
    id: serial("id").primaryKey(),
    changeLogId: uuid("change_log_id").notNull().unique().defaultRandom(),

    // Version tracking
    version: integer("version").notNull(),

    // Entity tracking
    entityType: changeLogEntityEnum("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),

    // Parent version tracking
    parentVersion: integer("parent_version"),
    mergedFromVersion: integer("merged_from_version"),

    // Script/Screen specific tracking
    // Keep changelog rows even if the referenced entity is deleted to preserve audit history
    scriptId: uuid("script_id").references(() => scripts.scriptId, { onDelete: "set null" }),
    screenId: uuid("screen_id").references(() => screens.screenId, { onDelete: "set null" }),
    diagnosisId: uuid("diagnosis_id").references(() => diagnoses.diagnosisId, { onDelete: "set null" }),
    problemId: uuid("problem_id").references(() => problems.problemId, { onDelete: "set null" }),
    configKeyId: uuid("config_key_id").references(() => configKeys.configKeyId, { onDelete: "set null" }),
    hospitalId: uuid("hospital_id").references(() => hospitals.hospitalId, { onDelete: "set null" }),
    drugsLibraryItemId: uuid("drugs_library_item_id").references(() => drugsLibrary.itemId, { onDelete: "set null" }),
    dataKeyId: uuid("data_key_id").references(() => dataKeys.uuid, { onDelete: "set null" }),
    aliasId: uuid("alias_id").references(() => aliases.uuid, { onDelete: "set null" }),

    // Action tracking
    action: changeLogActionEnum("action").notNull(),

    // Change details - field by field tracking
    changes: jsonb("changes")
      .$type<
        {
          field: string
          fieldPath?: string
          previousValue: any
          newValue: any
          dataType?: string
          mergedFrom?: "parent" | "merged_version"
        }[]
      >()
      .default([])
      .notNull(),

    // Complete snapshot of the entity after change
    fullSnapshot: jsonb("full_snapshot").$type<any>().notNull(),
    // Snapshot immediately before the change (pre-change state)
    previousSnapshot: jsonb("previous_snapshot").$type<any>().default({}).notNull(),
    snapshotHash: text("snapshot_hash"),

    // Context and metadata
    description: text("description").notNull().default(""),
    changeReason: text("change_reason").notNull().default(""),

    // Version state - NEW
    isActive: boolean("is_active").default(true).notNull(),
    supersededBy: integer("superseded_by"),
    supersededAt: timestamp("superseded_at"),

    // User tracking. RESTRICT, not SET NULL: the column is NOT NULL, so a SET NULL
    // cascade would fail anyway — this makes "audited users cannot be hard-deleted" explicit.
    userId: uuid("user_id")
      .references(() => users.userId, { onDelete: "restrict" })
      .notNull(),

    // Timestamps
    dateOfChange: timestamp("date_of_change").defaultNow().notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),

    dataVersion: integer("data_version"),
  },
  (table) => ({
    uniqueVersionPerEntity: uniqueIndex("unique_version_per_entity").on(table.entityType, table.entityId, table.version),
    singleActiveVersionIndex: uniqueIndex("change_logs_single_active_version_idx")
      .on(table.entityType, table.entityId)
      .where(sql`${table.isActive} = true`),
    activeVersionIndex: index("active_version_index").on(table.entityType, table.entityId, table.isActive),
    entityIndex: index("change_logs_entity_index").on(table.entityType, table.entityId),
    versionChainIndex: index("version_chain_index").on(table.entityId, table.parentVersion),
    userIndex: index("change_logs_user_index").on(table.userId),
    dateIndex: index("change_logs_date_index").on(table.dateOfChange),
    dataVersionIndex: index("change_logs_data_version_index").on(table.dataVersion),
  }),
)

export const adminAuditLogs = pgTable(
  "nt_admin_audit_logs",
  {
    id: serial("id").primaryKey(),
    auditLogId: uuid("audit_log_id").notNull().unique().defaultRandom(),
    area: text("area").notNull(),
    action: text("action").notNull(),
    actorUserId: uuid("actor_user_id").references(() => users.userId, { onDelete: "set null" }),
    beforeState: jsonb("before_state").$type<any>().default({}).notNull(),
    afterState: jsonb("after_state").$type<any>().default({}).notNull(),
    metadata: jsonb("metadata").$type<any>().default({}).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => ({
    areaIndex: index("admin_audit_logs_area_index").on(table.area),
    actionIndex: index("admin_audit_logs_action_index").on(table.action),
    actorUserIndex: index("admin_audit_logs_actor_user_index").on(table.actorUserId),
    createdAtIndex: index("admin_audit_logs_created_at_index").on(table.createdAt),
  }),
)

export const integrityImportSnapshotStatusEnum = pgEnum("integrity_import_snapshot_status", [
  "pending_review",
  "accepted",
  "rejected",
])

export const integrityImportSnapshots = pgTable(
  "nt_integrity_import_snapshots",
  {
    id: serial("id").primaryKey(),
    snapshotId: uuid("snapshot_id").notNull().unique().defaultRandom(),
    status: integrityImportSnapshotStatusEnum("status").notNull().default("pending_review"),
    sourceType: text("source_type").notNull(),
    sourceLabel: text("source_label"),
    importedScriptIds: jsonb("imported_script_ids").$type<string[]>().default([]).notNull(),
    importedDataKeyIds: jsonb("imported_data_key_ids").$type<string[]>().default([]).notNull(),
    fingerprintVersion: integer("fingerprint_version").notNull(),
    ruleSetVersion: text("rule_set_version").notNull(),
    totalBlockingIssues: integer("total_blocking_issues").notNull().default(0),
    totalScripts: integer("total_scripts").notNull().default(0),
    fingerprints: jsonb("fingerprints").$type<string[]>().default([]).notNull(),
    metadata: jsonb("metadata").$type<any>().default({}).notNull(),
    createdByUserId: uuid("created_by_user_id").references(() => users.userId, { onDelete: "set null" }),
    acceptedByUserId: uuid("accepted_by_user_id").references(() => users.userId, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    acceptedAt: timestamp("accepted_at"),
  },
  (table) => ({
    statusIndex: index("integrity_import_snapshots_status_index").on(table.status),
    sourceTypeIndex: index("integrity_import_snapshots_source_type_index").on(table.sourceType),
    createdByIndex: index("integrity_import_snapshots_created_by_index").on(table.createdByUserId),
    acceptedByIndex: index("integrity_import_snapshots_accepted_by_index").on(table.acceptedByUserId),
    createdAtIndex: index("integrity_import_snapshots_created_at_index").on(table.createdAt),
  }),
)

export const changeLogsRelations = relations(changeLogs, ({ one }) => ({
  user: one(users, {
    fields: [changeLogs.userId],
    references: [users.userId],
    relationName: "changeLogUser",
  }),
  script: one(scripts, {
    fields: [changeLogs.scriptId],
    references: [scripts.scriptId],
  }),
  screen: one(screens, {
    fields: [changeLogs.screenId],
    references: [screens.screenId],
  }),
  diagnosis: one(diagnoses, {
    fields: [changeLogs.diagnosisId],
    references: [diagnoses.diagnosisId],
  }),
  problem: one(problems, {
    fields: [changeLogs.problemId],
    references: [problems.problemId],
  }),
  configKey: one(configKeys, {
    fields: [changeLogs.configKeyId],
    references: [configKeys.configKeyId],
  }),
  hospital: one(hospitals, {
    fields: [changeLogs.hospitalId],
    references: [hospitals.hospitalId],
  }),
  drugsLibraryItem: one(drugsLibrary, {
    fields: [changeLogs.drugsLibraryItemId],
    references: [drugsLibrary.itemId],
  }),
  dataKey: one(dataKeys, {
    fields: [changeLogs.dataKeyId],
    references: [dataKeys.uuid],
  }),
  alias: one(aliases, {
    fields: [changeLogs.aliasId],
    references: [aliases.uuid],
  }),
}))

export const adminAuditLogsRelations = relations(adminAuditLogs, ({ one }) => ({
  actor: one(users, {
    fields: [adminAuditLogs.actorUserId],
    references: [users.userId],
  }),
}))

export const integrityImportSnapshotsRelations = relations(integrityImportSnapshots, ({ one }) => ({
  createdBy: one(users, {
    fields: [integrityImportSnapshots.createdByUserId],
    references: [users.userId],
    relationName: "integrityImportSnapshotCreatedBy",
  }),
  acceptedBy: one(users, {
    fields: [integrityImportSnapshots.acceptedByUserId],
    references: [users.userId],
    relationName: "integrityImportSnapshotAcceptedBy",
  }),
}))

// applied: saved as drafts, revertible until published. Publishing or discarding
// those drafts settles it as published or discarded; reverting it, as reverted.
export const dataKeyMergeStatusEnum = pgEnum("data_key_merge_status", ["applied", "reverted", "published", "discarded"])

// One row per recorded data key operation (merge, delete/replace, replace or
// remove in selected scripts, unlink from a parent): what was asked, what
// changed (report) and the draft rows before/after it (snapshot), which is what
// makes a revert possible until it is published. "survivor" is the key the
// operation is about; "merged" are the keys it removed or replaced.
export const dataKeyMerges = pgTable(
  "nt_data_key_merges",
  {
    id: serial("id").primaryKey(),
    mergeId: uuid("merge_id").notNull().unique().defaultRandom(),
    // merge | delete (library delete/replace) | scripts (replace/remove in selected scripts) | unlink
    kind: text("kind").$type<"merge" | "delete" | "scripts" | "unlink">().notNull().default("merge"),
    title: text("title").notNull().default(""),
    status: dataKeyMergeStatusEnum("status").notNull().default("applied"),
    scope: text("scope").$type<"library" | "scripts">().notNull(),
    survivorUniqueKey: text("survivor_unique_key").notNull(),
    survivorName: text("survivor_name").notNull().default(""),
    mergedUniqueKeys: jsonb("merged_unique_keys").$type<string[]>().default([]).notNull(),
    scriptIds: jsonb("script_ids").$type<string[]>().default([]).notNull(),
    request: jsonb("request").$type<any>().default({}).notNull(),
    report: jsonb("report").$type<any>().default({}).notNull(),
    snapshot: jsonb("snapshot").$type<any>().default({}).notNull(),
    createdByUserId: uuid("created_by_user_id").references(() => users.userId, { onDelete: "set null" }),
    revertedByUserId: uuid("reverted_by_user_id").references(() => users.userId, { onDelete: "set null" }),
    publishedByUserId: uuid("published_by_user_id").references(() => users.userId, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    revertedAt: timestamp("reverted_at"),
    publishedAt: timestamp("published_at"),
    // The release (editor data version) that published it.
    publishedDataVersion: integer("published_data_version"),
    discardedAt: timestamp("discarded_at"),
  },
  (table) => ({
    statusIndex: index("data_key_merges_status_index").on(table.status),
    createdAtIndex: index("data_key_merges_created_at_index").on(table.createdAt),
  }),
)

// Duplicate groups a user marked as "not a duplicate", keyed by the sorted
// uniqueKeys of the group so the same group stays hidden.
export const dataKeyDuplicateDismissals = pgTable(
  "nt_data_key_duplicate_dismissals",
  {
    id: serial("id").primaryKey(),
    groupKey: text("group_key").notNull().unique(),
    uniqueKeys: jsonb("unique_keys").$type<string[]>().default([]).notNull(),
    reason: text("reason").notNull().default(""),
    createdByUserId: uuid("created_by_user_id").references(() => users.userId, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
)

// LINKED OPTION LISTS (NEOAPP-1606)
// Option lists that must stay identical although they sit under different data keys or places: an
// option added to or removed from one member is applied to the others as drafts. Editor configuration
// only; never published or sent to the app. See lib/linked-option-lists.ts for the member kinds.
export type LinkedOptionListMember =
  | { kind: "data_key"; dataKeyId: string }
  | { kind: "screen_items"; screenId: string }
  | { kind: "field_items"; screenId: string; fieldKeyId: string }
  | { kind: "cds_diagnoses"; scriptId: string }
  | { kind: "cds_problems"; scriptId: string }

export const linkedOptionLists = pgTable("nt_linked_option_lists", {
  id: serial("id").primaryKey(),
  groupId: uuid("group_id").notNull().unique().defaultRandom(),
  name: text("name").notNull(),
  members: jsonb("members").$type<LinkedOptionListMember[]>().default([]).notNull(),
  createdByUserId: uuid("created_by_user_id").references(() => users.userId, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
})

// SCRIPT IMPORT SOURCES
// One row per script on this editor that was imported from another editor (e.g. LIVE <- DEV).
// - base_snapshot: the source content this script's PUBLISHED state corresponds to (the common ancestor
//   for the next import's three-way merge), plus the source-id -> local-id map that keeps screen,
//   diagnosis and problem ids stable across imports.
// - pending_snapshot: the same for an import that has been saved as drafts but not yet published.
//   Publishing promotes it to base_snapshot; discarding the drafts clears it.
export type ScriptImportSnapshot = {
  sourceScriptId: string
  importedAt: string
  script: Record<string, any>
  screens: Record<string, any>[]
  diagnoses: Record<string, any>[]
  problems: Record<string, any>[]
  dataKeys: Record<string, { name: string; label: string; dataType: string; options: string[] }>
  idMap: {
    screens: Record<string, string>
    diagnoses: Record<string, string>
    problems: Record<string, string>
  }
  /**
   * 2: `dataKeys` holds, for keys that existed here, the names and labels this editor ended up with (an
   * import that only adds options keeps this editor's), and `target` is recorded when the import settles.
   * Older snapshots may hold source values this editor never took, so they are not trusted for that.
   */
  version?: 2
  /**
   * This editor's own copy of the script once the import was published (or right away when the import
   * changed nothing that needed publishing): the other half of the merge base (lib/import-merge.ts).
   */
  target?: ScriptImportTargetSnapshot | null
  /**
   * Set while the import is pending, when only some of its drafts were published or discarded (selective
   * publish / discard): once its last drafts go, an import that went out in part is settled as published,
   * never forgotten, and one that lost drafts to a discard takes this editor's published copy as its target.
   */
  partial?: { published?: boolean; discarded?: boolean }
  /**
   * The drafts and queued deletions the import itself wrote (draft origin "import"), by the ids the pending
   * draft queue uses. Set while it is pending, so that a selective publish or discard only counts as taking
   * part of the import when it takes some of these: other drafts of the script are this editor's own.
   * Missing on records from before it was kept: every draft of the script counts then.
   */
  rows?: ScriptImportRows
}

export type ScriptImportRows = {
  scriptDraftIds: string[]
  screenDraftIds: string[]
  diagnosisDraftIds: string[]
  problemDraftIds: string[]
  pendingDeletionIds: number[]
}

export type ScriptImportTargetSnapshot = {
  capturedAt: string
  script: Record<string, any>
  screens: Record<string, any>[]
  diagnoses: Record<string, any>[]
  problems: Record<string, any>[]
}

export const scriptImportSources = pgTable(
  "nt_script_import_sources",
  {
    id: serial("id").primaryKey(),
    targetScriptId: uuid("target_script_id").notNull().unique(),
    sourceSiteId: uuid("source_site_id"),
    sourceSiteLink: text("source_site_link"),
    sourceScriptId: uuid("source_script_id").notNull(),
    baseSnapshot: jsonb("base_snapshot").$type<ScriptImportSnapshot | null>(),
    pendingSnapshot: jsonb("pending_snapshot").$type<ScriptImportSnapshot | null>(),
    pendingByUserId: uuid("pending_by_user_id").references(() => users.userId, { onDelete: "set null" }),
    // Content sync: fingerprints of the source content imported and of this editor's published content
    // right after that import was published (the last sync point), see lib/content-sync.ts.
    sourceFingerprint: text("source_fingerprint"),
    targetFingerprint: text("target_fingerprint"),
    syncedAt: timestamp("synced_at"),
    pendingSourceFingerprint: text("pending_source_fingerprint"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => ({
    sourceIndex: index("script_import_sources_source_index").on(table.sourceSiteId, table.sourceScriptId),
  }),
)

// CONTENT SYNC HOTFIXES
// On a target editor (content comes from the source editor), an admin can open a hotfix on one script so it
// can be edited here in an emergency. While open, edits to that script are allowed; the change must then be
// brought back to the source editor.
export const contentSyncHotfixes = pgTable(
  "nt_content_sync_hotfixes",
  {
    id: serial("id").primaryKey(),
    hotfixId: uuid("hotfix_id").notNull().unique().defaultRandom(),
    scriptId: uuid("script_id").notNull(),
    reason: text("reason").notNull().default(""),
    openedByUserId: uuid("opened_by_user_id").references(() => users.userId, { onDelete: "set null" }),
    openedAt: timestamp("opened_at").defaultNow().notNull(),
    closedByUserId: uuid("closed_by_user_id").references(() => users.userId, { onDelete: "set null" }),
    closedAt: timestamp("closed_at"),
    closeNote: text("close_note"),
  },
  (table) => ({
    scriptIndex: index("content_sync_hotfixes_script_index").on(table.scriptId),
  }),
)
