# Parcourt tout le site et vérifie les débordements et les parcours.
# Usage : python3 tests/parcours.py 390   (ou 1280). Demande Playwright et Google Chrome.
from playwright.sync_api import sync_playwright
from pathlib import Path
import os,sys
R=Path(__file__).resolve().parent;O=R/'captures';O.mkdir(exist_ok=True)
w=int(sys.argv[1]);U=(R.parent/'site/index.html').as_uri()
with sync_playwright() as p:
  b=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH'),args=['--allow-file-access-from-files'])
  pg=b.new_page(viewport={'width':w,'height':850});pg.on('pageerror',lambda e:print('ERR',e))
  pg.goto(U);pg.wait_for_timeout(1200)
  ps='accueil formules essai concours vip espace parrainage commande aide legal'.split()
  for h in ps:
    pg.goto(U+'#'+h);pg.wait_for_timeout(350)
    for ww in ((360,w,720) if w<700 else (960,w)):
      pg.set_viewport_size({'width':ww,'height':850});sw=pg.evaluate('document.documentElement.scrollWidth')
      if sw>ww:print('LARGE',h,ww,sw,pg.evaluate("[...document.querySelectorAll('main *')].filter(e=>e.getBoundingClientRect().right>innerWidth+1&&!e.closest('.scroll')).slice(0,3).map(e=>e.outerHTML.slice(0,80))"))
    pg.set_viewport_size({'width':w,'height':850});pg.wait_for_timeout(150)
    if h=='essai':
      pg.fill('#lots','2');pg.click('[data-side=achat]');pg.click('[data-m=or]');pg.click('[data-side=vente]');pg.wait_for_timeout(1200)
    pg.add_style_tag(content='header{position:static!important}#botb{position:absolute!important}');pg.screenshot(path=f'{O}/s{w}-{h}.png',full_page=True)
  # parcours
  pg.goto(U+'#formules');pg.click('#p-formules label:has(#ff-direct)');pg.click('#p-formules label:has(#fs-50000)');pg.screenshot(path=f'{O}/s{w}-bientot.png');print(pg.inner_text('#p-formules .price'));print(pg.locator('#p-formules [data-buy]').count());pg.click('#p-formules label:has(#ff-deux)');pg.click('#p-formules [data-buy]');pg.wait_for_timeout(300)
  print(pg.inner_text('#osum'));pg.fill('#promo','ABC234');print(pg.inner_text('.tot'))
  pg.goto(U+'#accueil');pg.click('#p-accueil .offer .btn');pg.wait_for_timeout(300);print(pg.inner_text('#osum'),pg.inner_text('.tot'),pg.is_visible('#promo'));pg.screenshot(path=f'{O}/s{w}-offre.png',full_page=True)
  pg.fill('#mail','a@exemple.fr');pg.check('#k1');pg.check('#k2');pg.click('#order button');print(pg.inner_text('#odone'))
  pg.click('[data-nowelcome]');print(pg.inner_text('#osum'))
  pg.goto(U+'#vip');pg.click('[data-vs="200000"]');print(pg.inner_text('#vt').replace('\n',' | '))
  pg.goto(U+'#concours');pg.click('#join');print(pg.inner_text('#joinm'),'/',pg.inner_text('#cme').replace('\n',' | '))
  pg.click('#botb');pg.fill('#msg','Comment devenir VIP ?');pg.click('#ask button');pg.wait_for_timeout(700);print(pg.inner_text('#log')[-160:]);pg.screenshot(path=f'{O}/s{w}-bot.png');pg.click('#botx')
  if w<700:pg.click('#burger');pg.wait_for_timeout(100);pg.screenshot(path=f'{O}/s{w}-menu.png');pg.click('#menu a[href="#essai"]');pg.wait_for_timeout(300);print('menu fermé',pg.is_hidden('#menu'))
  pg.click('footer [data-leg=l5]');pg.wait_for_timeout(500);print('legal',pg.evaluate("document.getElementById('l5')?.open"))
