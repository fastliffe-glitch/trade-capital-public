"""Parcours complet dans un vrai navigateur, contre une API lancée avec PAYMENT_PROVIDER=sandbox et MAIL_PROVIDER=file.

Usage : python tests/e2e.py http://127.0.0.1:3100 /dossier/des/mails URL_POSTGRES [largeur] [dossier_captures]
La base doit être une base de test : le script crée des clients et nomme un administrateur.
"""
import base64, glob, hashlib, hmac, json, os, re, struct, subprocess, sys, time
from playwright.sync_api import sync_playwright, expect

BASE, MAILS, DB = sys.argv[1:4]
WIDTH = int(sys.argv[4]) if len(sys.argv) > 4 else 1280
SHOTS = sys.argv[5] if len(sys.argv) > 5 else None
STAMP = f"{int(time.time())}{WIDTH}"
# Certificat local de Caddy, seulement pour un essai sur cette machine.
LOCAL_TLS = BASE.startswith("https://localhost")
PASSWORD = "phrase-de-test-9f2k"
problems = []


def sql(q):
    return subprocess.run(["psql", DB, "-Atc", q], check=True, capture_output=True, text=True).stdout.strip()


def mail_link(address, kind):
    """Lit le lien secret dans l'e-mail écrit par le worker."""
    for _ in range(60):
        for f in sorted(glob.glob(f"{MAILS}/*.json"), reverse=True):
            m = json.load(open(f))
            if m["to"] == address and (found := re.search(rf"#/{kind}/[\w-]+", m["text"])):
                return found.group(0)
        time.sleep(0.5)
    raise AssertionError(f"aucun e-mail {kind} pour {address}")


def totp(secret):
    """Le code à 6 chiffres d'une application comme Google Authenticator."""
    h = hmac.new(base64.b32decode(secret), struct.pack(">Q", int(time.time()) // 30), hashlib.sha1).digest()
    return f"{(struct.unpack('>I', h[h[-1] & 15:][:4])[0] & 0x7FFFFFFF) % 1_000_000:06d}"


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        ctx = browser.new_context(viewport={"width": WIDTH, "height": 860}, device_scale_factor=2 if SHOTS else 1, locale="fr-FR", accept_downloads=True, ignore_https_errors=LOCAL_TLS)
        page = ctx.new_page()
        expect.set_options(timeout=10_000)
        page.set_default_timeout(10_000)
        page.on("pageerror", lambda e: problems.append(f"erreur {page.url} : {e}"))
        # Les refus attendus (401, 409) sont aussi écrits dans la console : seuls les blocages de script comptent.
        page.on("console", lambda m: m.type == "error" and "Failed to load resource" not in m.text and problems.append(f"console {page.url} : {m.text}"))

        def look(name):
            page.wait_for_timeout(250)
            wide = page.evaluate("document.documentElement.scrollWidth-innerWidth")
            if wide > 1:
                problems.append(f"{name} déborde de {wide}px à {WIDTH}")
            if SHOTS:
                page.evaluate("document.fonts.ready")
                page.screenshot(path=f"{SHOTS}/{WIDTH}-{name}.png", full_page=True)

        def open_(hash_, title, file="espace.html"):
            page.goto(f"{BASE}/{file}{hash_}")
            expect(page.locator("#main h1").first).to_contain_text(title)

        def register(who):
            email = f"{who}-{STAMP}@exemple.fr"
            page.get_by_label("Prénom").fill(who.capitalize())
            page.get_by_label("Nom", exact=True).fill("Test")
            page.get_by_label("Adresse e-mail").fill(email)
            page.get_by_label("Mot de passe").fill(PASSWORD)
            page.get_by_label("Pays").select_option("FR")
            page.locator("[name=terms]").check()
            page.get_by_role("button", name="Créer mon compte").click()
            return email

        # 1. Du site à l'achat : le choix fait sur le site est gardé pendant l'inscription.
        page.goto(BASE + "/")
        page.locator('label:has(#hs-25000)').click()
        page.locator("#p-accueil [data-buy]").first.click()
        expect(page.locator("h1")).to_have_text("Créer un compte")
        look("inscription")
        email = register("camille")
        expect(page.locator("h1")).to_have_text("Nouveau challenge")
        expect(page.get_by_text("Vérifiez votre adresse e-mail")).to_be_visible()
        page.get_by_role("button", name="Continuer").click()
        expect(page.locator("#f .msg")).to_contain_text("Vérifiez d’abord")
        page.goto(f"{BASE}/espace.html{mail_link(email, 'verifier')}")
        expect(page.locator("h1")).to_have_text("Adresse vérifiée")

        # 2. Essai gratuit.
        open_("#/essai?f=une&s=10000", "Essai gratuit")
        expect(page.locator("#rules")).to_contain_text("14 jours")
        look("essai")
        page.get_by_role("button", name="Lancer mon essai gratuit").click()
        expect(page.locator("h1")).to_contain_text("Essai gratuit 1 étape")
        page.get_by_label("Volume en lots").fill("0.1")
        page.get_by_role("button", name="Acheter").click()
        expect(page.locator("#ord .msg")).to_contain_text("Achat de 0,10 lot")
        expect(page.locator("#open [data-close]")).to_have_count(1)
        page.wait_for_timeout(2500)
        look("compte")
        page.locator("#open [data-close]").click()
        expect(page.locator("#open")).to_contain_text("Aucune position ouverte")
        expect(page.locator("#log")).to_contain_text("Fermée par vous")
        page.get_by_label("Volume en lots").fill("90")
        page.get_by_role("button", name="Vendre").click()
        expect(page.locator("#ord .msg")).to_contain_text("Volume trop grand")

        # 3. Achat : refus, nouvel essai, confirmation, facture.
        open_("#/acheter/deux-25000", "Nouveau challenge")
        expect(page.locator("#price")).to_contain_text("28 €")
        look("acheter")
        page.locator("label:has([value=une])").click()
        expect(page.locator("#buy")).to_be_disabled()
        page.locator("label:has([value=deux])").click()
        page.get_by_role("button", name="Continuer").click()
        expect(page.locator("h1")).to_have_text("Votre commande")
        for label, value in {"Prénom": "Camille", "Adresse": "1 rue du Test", "Code postal": "75001", "Ville": "Paris"}.items():
            page.get_by_label(label, exact=True).fill(value)
        page.get_by_label("Nom", exact=True).fill("Test")
        page.get_by_label("Code de parrainage").fill("ZZZZZZZZ")
        page.get_by_role("button", name="Appliquer").click()
        expect(page.locator("#dmsg")).to_contain_text("n’existe pas")
        page.get_by_label("Code de parrainage").fill("")
        page.locator("[name=acceptTerms]").check()
        page.locator("[name=understandSimulated]").check()
        page.locator("[name=earlyStart]").check()
        page.locator("label:has([value=crypto])").click()
        look("commande")
        page.get_by_role("button", name="Commander et payer").click()
        expect(page.locator("h1")).to_have_text("28,00 €")
        expect(page.locator("body")).to_contain_text(re.compile("crypto", re.I))
        look("bac-a-sable")
        page.get_by_role("button", name="Simuler un paiement refusé").click()
        expect(page.locator("h1")).to_have_text("Votre commande")
        expect(page.get_by_text("Le paiement a été refusé")).to_be_visible()
        expect(page.get_by_label("Ville", exact=True)).to_have_value("Paris")
        expect(page.locator("[value=crypto]")).to_be_checked()
        page.locator("label:has([value=paypal])").click()
        for n in ["acceptTerms", "understandSimulated", "earlyStart"]:
            page.locator(f"[name={n}]").check()
        page.get_by_role("button", name="Commander et payer").click()
        page.get_by_role("button", name="Simuler un paiement réussi").click()
        expect(page.locator("h1")).to_have_text("Commande confirmée")
        look("paiement")
        page.get_by_role("link", name="Ouvrir mon compte").click()
        expect(page.locator("h1")).to_contain_text("Challenge 2 étapes, phase 1")
        challenge = page.url.split("/")[-1]
        open_("#/", "Bonjour Camille")
        look("accueil")
        open_("#/commandes", "Commandes")
        look("commandes")
        page.get_by_role("link", name=re.compile("^Facture")).click()
        expect(page.locator("h1")).to_contain_text("Facture TEST-F")
        look("facture")

        # 4. Autres pages de l'espace.
        for h, t in {"versements": "Versements", "avantages": "Parrainage", "concours": "Concours", "notifications": "Notifications", "profil": "Profil"}.items():
            open_(f"#/{h}", t)
            look(h)
        # Copie des données, puis changement d'adresse : l'ancienne ne marche plus.
        open_("#/profil", "Profil")
        page.get_by_text("Demander ma copie").click()
        page.locator("#data [name=currentPassword]").fill(PASSWORD)
        with page.expect_download() as d:
            page.get_by_role("button", name="Télécharger").click()
        if email not in open(d.value.path(), encoding="utf-8").read():
            problems.append("copie des données incomplète")
        page.get_by_text("Changer d'adresse").click()
        page.locator("#mail [name=newEmail]").fill(f"nouvelle-{email}")
        page.locator("#mail [name=currentPassword]").fill("mauvais-mot-de-passe")
        page.get_by_role("button", name="Envoyer le lien").click()
        expect(page.locator("#mail .msg")).to_contain_text("incorrect")
        page.locator("#mail [name=currentPassword]").fill(PASSWORD)
        page.get_by_role("button", name="Envoyer le lien").click()
        look("profil-ouvert")
        email = f"nouvelle-{email}"
        page.goto(f"{BASE}/espace.html{mail_link(email, 'nouvelle-adresse')}")
        expect(page.locator("h1")).to_have_text("Adresse changée")
        page.get_by_role("link", name="Se connecter").click()
        page.get_by_label("Adresse e-mail").fill(email)
        page.get_by_label("Mot de passe").fill(PASSWORD)
        page.get_by_role("button", name="Se connecter").click()
        expect(page.locator("h1")).to_contain_text("Bonjour")
        open_("#/support", "Support")
        page.get_by_label("Sujet").fill("Question <b>test</b>")
        page.get_by_label("Votre message").fill("Bonjour <img src=x onerror=alert(1)>")
        page.get_by_role("button", name="Envoyer").click()
        expect(page.locator("h1")).to_have_text("Question <b>test</b>")
        ticket = page.url.split("/")[-1]
        if page.locator("#main img").count():
            problems.append("le texte d'un client est lu comme du HTML")

        # 5. Administration : un client est refusé, puis une autre personne devient administratrice.
        page.goto(f"{BASE}/admin.html")
        expect(page.locator("#main")).to_contain_text("réservée à l’équipe")
        client = email
        page.goto(f"{BASE}/espace.html#/profil")
        if WIDTH < 1000:
            page.locator("#burger").click()
        page.get_by_role("button", name="Se déconnecter").click()
        expect(page.locator("h1")).to_have_text("Se connecter")
        open_("#/inscription", "Créer un compte")
        email = register("alix")
        expect(page.locator("h1")).not_to_have_text("Créer un compte")
        page.goto(f"{BASE}/espace.html{mail_link(email, 'verifier')}")
        expect(page.locator("h1")).to_have_text("Adresse vérifiée")
        sql(f"update users set role='admin' where email='{email}'")
        open_("#/profil", "Profil")
        page.get_by_role("button", name="Activer", exact=True).click()
        secret = page.locator("#tfa .code").inner_text().replace(" ", "")
        page.get_by_label("Code à 6 chiffres").fill(totp(secret))
        page.get_by_role("button", name="Confirmer").click()
        expect(page.locator("#tfa")).to_contain_text("Vos codes de secours")
        backup = page.locator("#tfa .code").inner_text().split()[0]
        look("codes-de-secours")
        page.get_by_role("button", name="J'ai noté mes codes").click()
        expect(page.locator("#tfa")).to_contain_text("demandé à chaque connexion")
        page.goto(f"{BASE}/admin.html")
        expect(page.locator("h1")).to_have_text("Vue d'ensemble")
        look("admin")
        page.goto(f"{BASE}/admin.html#/agents")
        expect(page.locator("h1")).to_have_text("Agents et tâches")
        look("admin-agents")
        for name in ["users", "orders", "accounts", "trades", "trading-orders", "violations", "payouts", "payments", "refunds", "contests", "contest-entries", "vip", "referrals", "vouchers", "tickets", "emails", "alerts", "agent-actions", "audit"]:
            page.goto(f"{BASE}/admin.html#/liste/{name}")
            expect(page.locator(".side [aria-current]")).to_have_attribute("href", f"#/liste/{name}")
            expect(page.locator("#main")).not_to_contain_text("Impossible d’afficher")
            look(f"admin-{name}")
        page.goto(f"{BASE}/admin.html#/liste/users")
        with page.expect_download() as d:
            page.get_by_role("link", name="Exporter en CSV").click()
        if email not in open(d.value.path(), encoding="utf-8").read():
            problems.append("export CSV incomplet")
        page.goto(f"{BASE}/admin.html#/ticket/{ticket}")
        page.get_by_label("Réponse").fill("Voici la réponse.")
        page.get_by_role("button", name="Répondre").click()
        expect(page.locator(".talk")).to_contain_text("Voici la réponse.")
        page.goto(f"{BASE}/admin.html#/compte/{challenge}")
        expect(page.locator("h1")).to_contain_text("Challenge 2 étapes")
        look("admin-compte")
        page.get_by_label("Raison, gardée au journal").fill("essai du bouton")
        page.get_by_role("button", name="Fermer le compte").click()
        expect(page.locator("#main")).to_contain_text("Fermé par notre équipe")
        order = sql(f"select o.id from orders o join users u on u.id=o.user_id where u.email='{client}' and o.status='paid'")
        page.goto(f"{BASE}/admin.html#/rembourser/{order}")
        page.get_by_label("Raison").fill("essai")
        page.get_by_role("button", name="Créer la demande").click()
        page.locator("tr", has_text=client).get_by_role("button", name="Accepter").click()
        page.get_by_role("button", name="Confirmer ?").click()
        page.goto(f"{BASE}/admin.html#/liste/refunds?search={client}")
        expect(page.locator("tbody")).to_contain_text("Effectué")

        # 6. Concours créé par l'équipe, puis versement demandé par une autre personne et payé par l'équipe.
        contest = f"Concours {STAMP}"
        page.goto(f"{BASE}/admin.html#/liste/contests")
        page.get_by_text("Créer un concours").click()
        page.get_by_label("Nom", exact=True).fill(contest)
        local = lambda h: time.strftime("%Y-%m-%dT%H:%M", time.localtime(time.time() + h * 3600))
        page.get_by_label("Début").fill(local(-1))
        page.get_by_label("Fin").fill(local(200))
        page.get_by_role("button", name="Créer", exact=True).click()
        expect(page.locator("tbody")).to_contain_text(contest)
        admin = page
        page = browser.new_context(viewport={"width": WIDTH, "height": 860}, device_scale_factor=2 if SHOTS else 1, locale="fr-FR", ignore_https_errors=LOCAL_TLS).new_page()
        page.on("pageerror", lambda e: problems.append(f"erreur {page.url} : {e}"))
        open_("#/inscription", "Créer un compte")
        trader = register("noa")
        expect(page.locator("h1")).not_to_have_text("Créer un compte")
        page.goto(f"{BASE}/espace.html{mail_link(trader, 'verifier')}")
        expect(page.locator("h1")).to_have_text("Adresse vérifiée")
        open_("#/concours", "Concours")
        panel = page.locator(".panel", has_text=contest)
        panel.get_by_label("Pseudo").fill("Noa-Test")
        panel.get_by_role("button", name="Participer").click()
        expect(page.locator("h1")).to_contain_text("Concours")
        expect(page.locator("#ord")).to_be_visible()
        open_("#/concours", "Concours")
        expect(panel).to_contain_text("1 sur 500 places")
        look("concours-inscrit")
        open_("#/essai?f=deux&s=10000", "Essai gratuit")
        page.get_by_role("button", name="Lancer mon essai gratuit").click()
        expect(page.locator("h1")).to_contain_text("Essai gratuit 2 étapes")
        # Le temps et le gain sont avancés dans la base de test. Le reste passe par l'écran.
        sql(f"""update simulated_accounts set kind='rewarded', target_cents=null, expires_at=null, balance_cents=1010000, equity_cents=1010000, day_start_cents=1010000, peak_cents=1010000,
            payout_cap_cents=20000, profit_share_bps=8000, first_trade_at=now()-interval '15 days', last_trade_at=now()
            where kind='trial' and user_id=(select id from users where email='{trader}')""")
        open_("#/versements", "Versements")
        expect(page.locator("#main")).to_contain_text("identité doit être vérifiée")
        user_id = sql(f"select id from users where email='{trader}'")
        admin.goto(f"{BASE}/admin.html#/client/{user_id}")
        admin.get_by_role("button", name="Vérifiée").click()
        expect(admin.locator("#main")).to_contain_text("Identité : vérifiée")
        page.reload()
        look("versement-possible")
        page.locator("#m [name=address]").fill("DE89 3704 0044 0532 0130 00")
        page.locator("#m [name=kind]").select_option("virement")
        page.locator("#m [name=holder]").fill("Noa Test")
        page.locator("#m [name=currentPassword]").fill(PASSWORD)
        page.locator("#m button").click()
        expect(page.locator("#m")).to_contain_text("Virement bancaire (IBAN), ")
        if "0532" in page.locator("#main").inner_text():
            problems.append("l'IBAN est affiché en entier au client")
        page.get_by_role("button", name="Demander 80 $").click()
        expect(page.locator("tbody")).to_contain_text("80 $")
        admin.goto(f"{BASE}/admin.html#/liste/payouts?status=requested")
        admin.locator("tr", has_text=trader).get_by_role("link", name="Traiter").click()
        expect(admin.locator("dl")).to_contain_text("DE89370400440532013000")
        admin.get_by_role("button", name="Accepter").click()
        admin.get_by_label("Référence du virement").fill("VIR-TEST-1")
        admin.get_by_role("button", name="Marquer payé").click()
        expect(admin.locator(".st")).to_have_text("Payé")
        page.reload()
        expect(page.locator("tbody")).to_contain_text("Payé")
        # Suppression de son compte par le client.
        open_("#/profil", "Profil")
        page.locator("#del summary").click()
        page.locator("#del [name=currentPassword]").fill(PASSWORD)
        page.locator("#del [name=sure]").check()
        page.get_by_role("button", name="Supprimer définitivement").click()
        page.wait_for_url("**/index.html")
        if sql(f"select count(*) from users where email='{trader}'") != "0":
            problems.append("compte non supprimé")
        page = admin

        # 7. Mot de passe oublié, puis connexion.
        open_("#/profil", "Profil")
        if WIDTH < 1000:
            page.locator("#burger").click()
        page.get_by_role("button", name="Se déconnecter").click()
        expect(page.locator("h1")).to_have_text("Se connecter")
        look("connexion")
        page.get_by_role("link", name="Mot de passe oublié").click()
        expect(page.locator("h1")).to_have_text("Mot de passe oublié")
        page.get_by_label("Adresse e-mail").fill(email)
        page.get_by_role("button", name="Recevoir le lien").click()
        expect(page.locator(".msg")).to_contain_text("Si un compte existe")
        page.goto(f"{BASE}/espace.html{mail_link(email, 'nouveau-mot-de-passe')}")
        page.get_by_label("Mot de passe").fill("une-autre-phrase-8k2")
        page.get_by_role("button", name="Enregistrer").click()
        expect(page.locator("h1")).to_have_text("Se connecter")
        page.get_by_label("Adresse e-mail").fill(email)
        page.get_by_label("Mot de passe").fill(PASSWORD)
        page.get_by_role("button", name="Se connecter").click()
        expect(page.locator(".msg")).to_contain_text("incorrect")
        page.get_by_label("Mot de passe").fill("une-autre-phrase-8k2")
        page.get_by_role("button", name="Se connecter").click()
        expect(page.locator("[name=code]")).to_be_visible()
        page.locator("[name=code]").fill(backup)
        page.get_by_role("button", name="Se connecter").click()
        expect(page.locator("h1")).to_contain_text("Bonjour")
        browser.close()
    print("\n".join(problems) or f"ok {WIDTH}")
    sys.exit(bool(problems))


main()
