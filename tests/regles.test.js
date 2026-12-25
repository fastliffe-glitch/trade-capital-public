const C=require('../site/config.js'),E=require('../site/engine.js'),A=require('assert');
const M=C.markets,P=()=>({eurusd:1.08,or:3000,indice:20000,btc:90000}),F=C.formulas;
const day=(t,f,d)=>{t.bal+=d;t.dpl[t.day]=(t.dpl[t.day]||0)+d;if(!t.days.includes(t.day))t.days.push(t.day);return E.check(t,P(),M,f)};
let t=E.create('deux',100000);A.equal(E.floors(t,F.deux).near,95000);
t.bal=t.dayStart=102000;A.equal(E.floors(t,F.deux).day,97000);A.equal(E.floors(t,F.deux).total,90000);
t=E.create('deux',10000);for(let i=0;i<3;i++){A.equal(day(t,F.deux,400),'');E.nextDay(t,P(),M,F.deux)}A.equal(t.phase,0);A.equal(day(t,F.deux,0),'phase');A.equal(t.phase,1);A.equal(t.bal,10000);
for(let i=0;i<3;i++){day(t,F.deux,200);E.nextDay(t,P(),M,F.deux)}A.equal(day(t,F.deux,0),'reussi');
t=E.create('une',10000);A.equal(day(t,F.une,1100),'');E.nextDay(t,P(),M,F.une);A.equal(E.floors(t,F.une).total,10000);A.equal(day(t,F.une,1100),'reussi');
t=E.create('direct',10000);let p=P();A.equal(E.open(t,{m:'eurusd',side:'achat',lots:1},p,M),'');p.eurusd+=.0021;E.tick(t,p,M,F.direct);E.close(t,1,p,M,F.direct);A(Math.abs(t.bal-10202)<.1,t.bal);A(Math.abs(t.peak-10202)<.1);A(Math.abs(E.floors(t,F.direct).total-9602)<.1);
p=P();A.equal(E.open(t,{m:'eurusd',side:'achat',lots:2},p,M),'');p.eurusd-=.0027;A.equal(E.tick(t,p,M,F.direct),'perdu');A.equal(t.pos.length,0);
t=E.create('deux',10000);p=P();A(E.open(t,{m:'eurusd',side:'achat',lots:9},p,M).includes('trop grand'));A(E.open(t,{m:'eurusd',side:'achat',lots:1,sl:1.09},p,M));E.open(t,{m:'eurusd',side:'vente',lots:1,sl:1.081},p,M);p.eurusd=1.0811;E.tick(t,p,M,F.deux);A.equal(t.pos.length,0);A(t.bal<10000);
t=E.create('direct',10000);t.bal=10500;A.equal(E.payout(t,F.direct,C),200);t.bal=10100;A.equal(E.payout(t,F.direct,C),80);
console.log('ok')
