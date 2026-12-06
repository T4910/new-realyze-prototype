/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as admin from "../admin.js";
import type * as auth from "../auth.js";
import type * as chat from "../chat.js";
import type * as conversations from "../conversations.js";
import type * as credentials from "../credentials.js";
import type * as credits from "../credits.js";
import type * as crons from "../crons.js";
import type * as dashboard from "../dashboard.js";
import type * as duplicates from "../duplicates.js";
import type * as emails from "../emails.js";
import type * as eviction from "../eviction.js";
import type * as favorites from "../favorites.js";
import type * as feedback from "../feedback.js";
import type * as http from "../http.js";
import type * as lib_aiAdapters from "../lib/aiAdapters.js";
import type * as lib_auth from "../lib/auth.js";
import type * as lib_autoTopup from "../lib/autoTopup.js";
import type * as lib_credits from "../lib/credits.js";
import type * as lib_crypto from "../lib/crypto.js";
import type * as lib_devLogin from "../lib/devLogin.js";
import type * as lib_email from "../lib/email.js";
import type * as lib_notify from "../lib/notify.js";
import type * as lib_paystack from "../lib/paystack.js";
import type * as lib_serverSecret from "../lib/serverSecret.js";
import type * as lib_time from "../lib/time.js";
import type * as lib_users from "../lib/users.js";
import type * as lib_verifyKey from "../lib/verifyKey.js";
import type * as listings_extract from "../listings/extract.js";
import type * as listings_fixtures from "../listings/fixtures.js";
import type * as listings_pipeline from "../listings/pipeline.js";
import type * as listings_queries from "../listings/queries.js";
import type * as listings_refresh from "../listings/refresh.js";
import type * as listings_store from "../listings/store.js";
import type * as payments from "../payments.js";
import type * as paystackWebhook from "../paystackWebhook.js";
import type * as recheck from "../recheck.js";
import type * as scraping_actions from "../scraping/actions.js";
import type * as scraping_backoff from "../scraping/backoff.js";
import type * as scraping_fetchPage from "../scraping/fetchPage.js";
import type * as scraping_jobs from "../scraping/jobs.js";
import type * as scraping_providers from "../scraping/providers.js";
import type * as scraping_sites from "../scraping/sites.js";
import type * as search from "../search.js";
import type * as shared_aiFailure from "../shared/aiFailure.js";
import type * as shared_chat from "../shared/chat.js";
import type * as shared_countries from "../shared/countries.js";
import type * as shared_duplicates from "../shared/duplicates.js";
import type * as shared_feedback from "../shared/feedback.js";
import type * as shared_freshness from "../shared/freshness.js";
import type * as shared_ledger from "../shared/ledger.js";
import type * as shared_listing from "../shared/listing.js";
import type * as shared_notifications from "../shared/notifications.js";
import type * as shared_pricing from "../shared/pricing.js";
import type * as shared_providers from "../shared/providers.js";
import type * as shared_searchParams from "../shared/searchParams.js";
import type * as shared_searchUrl from "../shared/searchUrl.js";
import type * as shared_url from "../shared/url.js";
import type * as siteConfigs from "../siteConfigs.js";
import type * as users from "../users.js";
import type * as validators from "../validators.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  admin: typeof admin;
  auth: typeof auth;
  chat: typeof chat;
  conversations: typeof conversations;
  credentials: typeof credentials;
  credits: typeof credits;
  crons: typeof crons;
  dashboard: typeof dashboard;
  duplicates: typeof duplicates;
  emails: typeof emails;
  eviction: typeof eviction;
  favorites: typeof favorites;
  feedback: typeof feedback;
  http: typeof http;
  "lib/aiAdapters": typeof lib_aiAdapters;
  "lib/auth": typeof lib_auth;
  "lib/autoTopup": typeof lib_autoTopup;
  "lib/credits": typeof lib_credits;
  "lib/crypto": typeof lib_crypto;
  "lib/devLogin": typeof lib_devLogin;
  "lib/email": typeof lib_email;
  "lib/notify": typeof lib_notify;
  "lib/paystack": typeof lib_paystack;
  "lib/serverSecret": typeof lib_serverSecret;
  "lib/time": typeof lib_time;
  "lib/users": typeof lib_users;
  "lib/verifyKey": typeof lib_verifyKey;
  "listings/extract": typeof listings_extract;
  "listings/fixtures": typeof listings_fixtures;
  "listings/pipeline": typeof listings_pipeline;
  "listings/queries": typeof listings_queries;
  "listings/refresh": typeof listings_refresh;
  "listings/store": typeof listings_store;
  payments: typeof payments;
  paystackWebhook: typeof paystackWebhook;
  recheck: typeof recheck;
  "scraping/actions": typeof scraping_actions;
  "scraping/backoff": typeof scraping_backoff;
  "scraping/fetchPage": typeof scraping_fetchPage;
  "scraping/jobs": typeof scraping_jobs;
  "scraping/providers": typeof scraping_providers;
  "scraping/sites": typeof scraping_sites;
  search: typeof search;
  "shared/aiFailure": typeof shared_aiFailure;
  "shared/chat": typeof shared_chat;
  "shared/countries": typeof shared_countries;
  "shared/duplicates": typeof shared_duplicates;
  "shared/feedback": typeof shared_feedback;
  "shared/freshness": typeof shared_freshness;
  "shared/ledger": typeof shared_ledger;
  "shared/listing": typeof shared_listing;
  "shared/notifications": typeof shared_notifications;
  "shared/pricing": typeof shared_pricing;
  "shared/providers": typeof shared_providers;
  "shared/searchParams": typeof shared_searchParams;
  "shared/searchUrl": typeof shared_searchUrl;
  "shared/url": typeof shared_url;
  siteConfigs: typeof siteConfigs;
  users: typeof users;
  validators: typeof validators;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  betterAuth: import("@convex-dev/better-auth/_generated/component.js").ComponentApi<"betterAuth">;
  resend: import("@convex-dev/resend/_generated/component.js").ComponentApi<"resend">;
};
