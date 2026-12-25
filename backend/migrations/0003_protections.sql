CREATE FUNCTION "append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% est en ajout seul', TG_TABLE_NAME;
END $$;
--> statement-breakpoint
CREATE TRIGGER "account_events_no_change" BEFORE UPDATE OR DELETE ON "account_events" FOR EACH ROW EXECUTE FUNCTION "append_only"();
--> statement-breakpoint
CREATE TRIGGER "account_events_no_truncate" BEFORE TRUNCATE ON "account_events" FOR EACH STATEMENT EXECUTE FUNCTION "append_only"();
--> statement-breakpoint
CREATE TRIGGER "invoices_no_change" BEFORE UPDATE OR DELETE ON "invoices" FOR EACH ROW EXECUTE FUNCTION "append_only"();
--> statement-breakpoint
CREATE TRIGGER "invoices_no_truncate" BEFORE TRUNCATE ON "invoices" FOR EACH STATEMENT EXECUTE FUNCTION "append_only"();
--> statement-breakpoint
UPDATE "roles" SET "description" = 'Consulte les clients, répond au support et contrôle les identités' WHERE "key" = 'support';
--> statement-breakpoint
UPDATE "roles" SET "description" = 'Gère les clients, les comptes, les remboursements, les versements et le journal' WHERE "key" = 'admin';
--> statement-breakpoint
INSERT INTO "agents" ("key", "name", "permissions") VALUES
  ('support', 'Support', '{lire_tickets,proposer_reponse}'),
  ('risques', 'Surveillance des risques', '{lire_comptes,signaler}'),
  ('analyse', 'Analyse administrative', '{lire_statistiques,signaler}'),
  ('fraude', 'Détection de fraude', '{lire_comptes,lire_commandes,signaler}');
--> statement-breakpoint
INSERT INTO "settings" ("key", "value") VALUES ('agents_stopped', true);
