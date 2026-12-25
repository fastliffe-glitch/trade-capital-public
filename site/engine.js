// Moteur des règles. Aucune dépendance à la page, pour être testé seul et réutilisé sur le serveur.
const ENGINE={
  create(f,size){return{f,size,phase:0,bal:size,dayStart:size,peak:size,day:1,status:'actif',reason:'',pos:[],hist:[],days:[],dpl:{},curve:[size],seq:1}},
  floors(t,F){const day=t.dayStart-F.daily*t.size,total=F.trail?Math.min(t.size,t.peak-F.max*t.size):t.size*(1-F.max);return{day,total,near:Math.max(day,total)}},
  pl(p,px,M){const m=M[p.m],out=p.side=='achat'?px[p.m]:px[p.m]+m.spread;return(p.side=='achat'?out-p.open:p.open-out)*p.lots*m.mult},
  equity(t,px,M){return t.pos.reduce((s,p)=>s+this.pl(p,px,M),t.bal)},
  margin(t,px,M){return t.pos.reduce((s,p)=>s+px[p.m]*p.lots*M[p.m].mult/M[p.m].lev,0)},
  open(t,o,px,M){
    if(t.status!='actif')return'Ce compte est terminé. Lancez un nouvel essai.';
    const m=M[o.m];if(!(o.lots>=.01&&o.lots<=100))return'Entrez un volume entre 0,01 et 100 lots.';
    const buy=o.side=='achat',at=buy?px[o.m]+m.spread:px[o.m],now=buy?px[o.m]:px[o.m]+m.spread;
    if(o.sl&&(buy?o.sl>=now:o.sl<=now))return`Le stop doit être ${buy?'sous':'au-dessus du'} ${buy?'le ':''}prix actuel.`;
    if(o.tp&&(buy?o.tp<=now:o.tp>=now))return`L'objectif doit être ${buy?'au-dessus du':'sous le'} prix actuel.`;
    if(this.margin(t,px,M)+at*o.lots*m.mult/m.lev>this.equity(t,px,M))return'Volume trop grand pour ce compte. Réduisez le nombre de lots.';
    t.pos.push({id:t.seq++,m:o.m,side:o.side,lots:o.lots,open:at,sl:o.sl||0,tp:o.tp||0,day:t.day});
    if(!t.days.includes(t.day))t.days.push(t.day);return''},
  close(t,id,px,M,F){
    const i=t.pos.findIndex(p=>p.id==id);if(i<0)return;const p=t.pos[i],v=Math.round(this.pl(p,px,M)*100)/100,out=p.side=='achat'?px[p.m]:px[p.m]+M[p.m].spread;
    t.pos.splice(i,1);t.bal=Math.round((t.bal+v)*100)/100;t.dpl[t.day]=(t.dpl[t.day]||0)+v;t.hist.push({m:p.m,side:p.side,lots:p.lots,open:p.open,close:out,pl:v,day:t.day,phase:t.phase});t.curve.push(t.bal);
    if(F.trail=='live')t.peak=Math.max(t.peak,t.bal)},
  // À chaque cotation : limites de perte d'abord, puis stops et objectifs de position, puis fin de phase.
  tick(t,px,M,F){
    if(t.status!='actif')return'';
    const e=this.equity(t,px,M),l=this.floors(t,F);
    if(e<l.near)return this.fail(t,px,M,F,l.total>=l.day?'perte maximale totale':'perte maximale du jour');
    for(const p of[...t.pos]){const now=p.side=='achat'?px[p.m]:px[p.m]+M[p.m].spread,b=p.side=='achat';
      if(p.sl&&(b?now<=p.sl:now>=p.sl)||p.tp&&(b?now>=p.tp:now<=p.tp))this.close(t,p.id,px,M,F)}
    return this.check(t,px,M,F)},
  fail(t,px,M,F,why){for(const p of[...t.pos])this.close(t,p.id,px,M,F);t.status='perdu';t.reason=why;return'perdu'},
  best(t){return Math.max(0,...Object.values(t.dpl))},
  consOk(t,F){const g=t.bal-t.size;return!F.cons||g>0&&this.best(t)<=F.cons*g+.005},
  check(t,px,M,F){
    if(t.status!='actif')return'';
    // La clôture d'une position peut abaisser le solde ou relever la limite suiveuse.
    const l=this.floors(t,F);if(this.equity(t,px,M)<l.near)return this.fail(t,px,M,F,l.total>=l.day?'perte maximale totale':'perte maximale du jour');
    if(!F.targets.length||t.pos.length||t.bal<t.size*(1+F.targets[t.phase])||t.days.length<F.minDays||!this.consOk(t,F))return'';
    if(t.phase+1<F.targets.length){const h=t.hist,s=t.seq;Object.assign(t,this.create(t.f,t.size),{phase:t.phase+1,hist:h,seq:s});return'phase'}
    t.status='reussi';return'reussi'},
  nextDay(t,px,M,F){if(t.status!='actif')return;if(F.trail=='day')t.peak=Math.max(t.peak,t.bal);t.day++;t.dayStart=t.bal;return this.check(t,px,M,F)},
  payout(t,F,C){const g=Math.max(0,t.bal-t.size);return Math.min(g*C.share,t.size*C.cap)},
  stats(h){const w=h.filter(x=>x.pl>0),l=h.filter(x=>x.pl<0),sum=a=>a.reduce((s,x)=>s+x.pl,0);return{n:h.length,win:h.length?w.length/h.length:0,avgW:w.length?sum(w)/w.length:0,avgL:l.length?sum(l)/l.length:0,pf:l.length?sum(w)/-sum(l):0}}
};
if(typeof module!='undefined')module.exports=ENGINE;
