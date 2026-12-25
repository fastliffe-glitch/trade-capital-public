// Tout ce qui définit l'offre est ici : nom, prix, règles. Le reste du site se met à jour seul.
const CFG={
  brand:'Trade Capital',
  cap:.02,share:.8,rate:1.0695,firstPayout:14,maxInvites:3,refer:.2,
  formulas:{
    deux:{name:'2 étapes',line:'Notre formule la moins chère. Deux objectifs à atteindre, sans limite de temps.',targets:[.1,.05],daily:.05,max:.1,trail:'',minDays:4,cons:0,prices:{10000:13,25000:28,50000:54,100000:89,200000:null}},
    une:{name:'1 étape',line:'Un seul objectif, aucun minimum de jours, des limites plus serrées.',targets:[.1],daily:.03,max:.1,trail:'day',minDays:0,cons:.5,prices:{10000:null,25000:null,50000:null,100000:null,200000:null}},
    direct:{name:'Instant',line:'Pas de challenge à passer. Vous commencez directement sur un compte récompensé.',targets:[],daily:.03,max:.06,trail:'live',minDays:0,cons:.2,prices:{10000:null,25000:null,50000:null,100000:null}}
  },
  // Prix de départ fictifs. mult = valeur en dollars d'un mouvement de 1 pour 1 lot. lev = levier de l'essai.
  markets:{
    eurusd:{name:'EUR/USD',p:1.08,dec:5,spread:.00008,vol:.00011,mult:100000,lev:30,lot:1},
    or:{name:'Or',p:3000,dec:2,spread:.3,vol:.45,mult:100,lev:20,lot:.5},
    indice:{name:'Indice actions',p:20000,dec:1,spread:1.5,vol:3.2,mult:20,lev:20,lot:.5},
    btc:{name:'Bitcoin',p:90000,dec:0,spread:25,vol:32,mult:1,lev:2,lot:.2}
  },
  // Prix null = formule annoncée « bientôt », pas encore en vente (l'essai gratuit reste ouvert).
  // Prix de lancement validés : après launch.sales ventes, remplacer les prix 2 étapes par launch.then.
  launch:{sales:1500,then:{10000:22,25000:41,50000:85,100000:165}},
  // Offre de bienvenue : un seul premier challenge par personne, sans cumul avec le parrainage.
  welcome:{formula:'deux',size:50000,price:9.99,cap:250},
  // Concours mensuel et programme VIP.
  contest:{size:50000,places:500,minDays:5,bestDay:.4,daily:.05,max:.1,prizes:[['1er','Challenge 100K','20 % sur le prochain achat et support prioritaire 3 mois'],['2e','Challenge 50K','20 % sur le prochain achat'],['3e','Challenge 25K','10 % sur le prochain achat']]},
  vip:[
    {name:'Trader',cond:'Dès votre premier compte',share:.8,cap:.02,perks:['Essai gratuit illimité','Accès au concours du mois']},
    {name:'VIP',cond:"4 comptes réussis jusqu'au plafond, aucun compte récompensé perdu depuis 4 mois",share:.9,cap:.04,perks:['Un challenge 50K offert','10 % sur vos challenges','Support dédié']},
    {name:'VIP Elite',cond:'3 mois en VIP et 3 autres comptes réussis',share:.9,cap:.06,perks:['Tous les avantages VIP','Versements traités en priorité']}
  ],
  platforms:['TradeLocker','Match-Trader','MetaTrader 5','cTrader']
};
if(typeof module!='undefined')module.exports=CFG;
