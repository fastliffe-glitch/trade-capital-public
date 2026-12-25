CREATE TYPE "public"."payment_method" AS ENUM('carte', 'paypal', 'crypto');--> statement-breakpoint
CREATE TABLE "backup_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "email_tokens" ADD COLUMN "new_email" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "method" "payment_method" DEFAULT 'carte' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "backup_codes" ADD CONSTRAINT "backup_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "backup_codes_key" ON "backup_codes" USING btree ("user_id","code_hash");--> statement-breakpoint
CREATE OR REPLACE FUNCTION "audit_logs_protect"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Première exception : la suppression des lignes trop anciennes, demandée explicitement dans la transaction.
  IF TG_OP = 'DELETE' AND current_setting('app.audit_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  -- Seconde exception : l'adresse IP est effacée après 12 mois. Rien d'autre ne peut changer.
  IF TG_OP = 'UPDATE' AND OLD.at < now() - interval '12 months' AND NEW.ip IS NULL AND to_jsonb(NEW) - 'ip' = to_jsonb(OLD) - 'ip' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'audit_logs est en ajout seul';
END $$;
