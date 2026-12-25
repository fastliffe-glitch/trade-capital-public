CREATE TYPE "public"."account_kind" AS ENUM('trial', 'challenge', 'rewarded', 'contest');--> statement-breakpoint
CREATE TYPE "public"."account_status" AS ENUM('active', 'passed', 'failed', 'closed');--> statement-breakpoint
CREATE TYPE "public"."offer_kind" AS ENUM('standard', 'welcome');--> statement-breakpoint
CREATE TYPE "public"."order_status" AS ENUM('draft', 'awaiting_payment', 'paid', 'cancelled', 'expired', 'refunded');--> statement-breakpoint
CREATE TYPE "public"."trail_kind" AS ENUM('none', 'end_of_day', 'live');--> statement-breakpoint
CREATE TYPE "public"."user_status" AS ENUM('active', 'suspended', 'closed');--> statement-breakpoint
CREATE TABLE "account_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"formula" text NOT NULL,
	"version" integer NOT NULL,
	"name" text NOT NULL,
	"targets_bps" integer[] NOT NULL,
	"daily_loss_bps" integer NOT NULL,
	"max_loss_bps" integer NOT NULL,
	"trail" "trail_kind" NOT NULL,
	"min_trading_days" smallint NOT NULL,
	"best_day_bps" integer,
	"profit_share_bps" integer NOT NULL,
	"payout_cap_bps" integer NOT NULL,
	"first_payout_days" smallint NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_rules_version_key" UNIQUE("formula","version"),
	CONSTRAINT "account_rules_limits" CHECK ("account_rules"."daily_loss_bps" between 1 and 10000 and "account_rules"."max_loss_bps" between 1 and 10000 and "account_rules"."profit_share_bps" between 0 and 10000 and "account_rules"."payout_cap_bps" between 1 and 10000)
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_id" uuid,
	"actor_role" text,
	"action" text NOT NULL,
	"target_type" text,
	"target_id" text,
	"success" boolean NOT NULL,
	"ip" "inet",
	"request_id" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"kind" "offer_kind" NOT NULL,
	"rules_id" uuid NOT NULL,
	"size_cents" bigint NOT NULL,
	"price_cents" bigint,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"payout_cap_cents" bigint NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "offers_amounts" CHECK ("offers"."size_cents" > 0 and "offers"."payout_cap_cents" > 0 and ("offers"."price_cents" is null or "offers"."price_cents" > 0))
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"offer_id" uuid NOT NULL,
	"kind" "offer_kind" NOT NULL,
	"status" "order_status" DEFAULT 'draft' NOT NULL,
	"amount_cents" bigint NOT NULL,
	"currency" text NOT NULL,
	"payment_provider" text,
	"payment_reference" text,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_id_user_key" UNIQUE("id","user_id"),
	CONSTRAINT "orders_amount" CHECK ("orders"."amount_cents" > 0),
	CONSTRAINT "orders_paid_proof" CHECK ("orders"."status" not in ('paid', 'refunded') or ("orders"."payment_provider" is not null and "orders"."payment_reference" is not null and "orders"."paid_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "roles" (
	"key" text PRIMARY KEY NOT NULL,
	"description" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"ip" "inet",
	"user_agent" text,
	CONSTRAINT "sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "simulated_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"rules_id" uuid NOT NULL,
	"order_id" uuid,
	"kind" "account_kind" NOT NULL,
	"status" "account_status" DEFAULT 'active' NOT NULL,
	"status_reason" text,
	"phase" smallint DEFAULT 1 NOT NULL,
	"size_cents" bigint NOT NULL,
	"balance_cents" bigint NOT NULL,
	"day_start_cents" bigint NOT NULL,
	"peak_cents" bigint NOT NULL,
	"platform" text,
	"platform_account_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "simulated_accounts_order_id_unique" UNIQUE("order_id"),
	CONSTRAINT "accounts_size" CHECK ("simulated_accounts"."size_cents" > 0 and "simulated_accounts"."phase" >= 1),
	CONSTRAINT "accounts_challenge_order" CHECK ("simulated_accounts"."kind" <> 'challenge' or "simulated_accounts"."order_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"display_name" text NOT NULL,
	"role" text DEFAULT 'trader' NOT NULL,
	"status" "user_status" DEFAULT 'active' NOT NULL,
	"email_verified_at" timestamp with time zone,
	"age_confirmed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_rules_id_account_rules_id_fk" FOREIGN KEY ("rules_id") REFERENCES "public"."account_rules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "simulated_accounts" ADD CONSTRAINT "simulated_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "simulated_accounts" ADD CONSTRAINT "simulated_accounts_rules_id_account_rules_id_fk" FOREIGN KEY ("rules_id") REFERENCES "public"."account_rules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "simulated_accounts" ADD CONSTRAINT "accounts_order_owner_fk" FOREIGN KEY ("order_id","user_id") REFERENCES "public"."orders"("id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_role_roles_key_fk" FOREIGN KEY ("role") REFERENCES "public"."roles"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "account_rules_active_key" ON "account_rules" USING btree ("formula") WHERE "account_rules"."active";--> statement-breakpoint
CREATE INDEX "audit_at_idx" ON "audit_logs" USING btree ("at");--> statement-breakpoint
CREATE INDEX "audit_actor_idx" ON "audit_logs" USING btree ("actor_id","id");--> statement-breakpoint
CREATE INDEX "audit_action_idx" ON "audit_logs" USING btree ("action","id");--> statement-breakpoint
CREATE INDEX "audit_target_idx" ON "audit_logs" USING btree ("target_type","target_id");--> statement-breakpoint
CREATE UNIQUE INDEX "offers_active_key" ON "offers" USING btree ("code") WHERE "offers"."active";--> statement-breakpoint
CREATE INDEX "offers_rules_idx" ON "offers" USING btree ("rules_id");--> statement-breakpoint
CREATE INDEX "orders_user_idx" ON "orders" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "orders_status_idx" ON "orders" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_payment_key" ON "orders" USING btree ("payment_provider","payment_reference");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_welcome_once" ON "orders" USING btree ("user_id") WHERE "orders"."kind" = 'welcome' and "orders"."status" not in ('cancelled', 'expired');--> statement-breakpoint
CREATE INDEX "sessions_user_idx" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sessions_expires_idx" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "accounts_user_idx" ON "simulated_accounts" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "accounts_status_idx" ON "simulated_accounts" USING btree ("status");--> statement-breakpoint
CREATE INDEX "accounts_rules_idx" ON "simulated_accounts" USING btree ("rules_id");--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_one_active_trial" ON "simulated_accounts" USING btree ("user_id") WHERE "simulated_accounts"."kind" = 'trial' and "simulated_accounts"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_platform_key" ON "simulated_accounts" USING btree ("platform","platform_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_key" ON "users" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX "users_role_idx" ON "users" USING btree ("role");--> statement-breakpoint
CREATE INDEX "users_created_idx" ON "users" USING btree ("created_at","id");