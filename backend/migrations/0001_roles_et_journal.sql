INSERT INTO "roles" ("key", "description") VALUES
  ('trader', 'Client : voit et gère seulement ses propres données'),
  ('support', 'Consulte les clients et les comptes, sans rien modifier'),
  ('admin', 'Gère les utilisateurs et lit le journal');
--> statement-breakpoint
CREATE FUNCTION "audit_logs_protect"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Seule exception : la suppression des lignes trop anciennes, demandée explicitement dans la transaction.
  IF TG_OP = 'DELETE' AND current_setting('app.audit_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_logs est en ajout seul';
END $$;
--> statement-breakpoint
CREATE TRIGGER "audit_logs_no_change" BEFORE UPDATE OR DELETE ON "audit_logs" FOR EACH ROW EXECUTE FUNCTION "audit_logs_protect"();
--> statement-breakpoint
CREATE TRIGGER "audit_logs_no_truncate" BEFORE TRUNCATE ON "audit_logs" FOR EACH STATEMENT EXECUTE FUNCTION "audit_logs_protect"();
