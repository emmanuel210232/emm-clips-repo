'use strict';
const $ = id => document.getElementById(id);
// Tema (oscuro estilo CapCut por defecto; se puede cambiar y recuerda la elección).
(function(){let t;try{t=localStorage.getItem('eirl_theme');}catch{}document.documentElement.dataset.theme=(t==='light'?'light':'dark');})();
function applyThemeIcon(){const b=$('themeToggle');if(b)b.textContent=document.documentElement.dataset.theme==='dark'?'☀️':'🌙';}
function toggleTheme(){const cur=document.documentElement.dataset.theme==='dark'?'dark':'light';const next=cur==='dark'?'light':'dark';document.documentElement.dataset.theme=next;try{localStorage.setItem('eirl_theme',next);}catch{}applyThemeIcon();}
let state = null;
let selected = new Set();
let selectedPauses = new Set();
let lastVideo = '';
let lastSourceVideo = '';
let lastJob = '';
let matchFingerprint = '';
let autoPrepKey = ''; // evita volver a auto-preparar el mismo video
let silenceApplied = 0; // evita re-aplicar el mismo escaneo de silencios
let selectionHydrated = false;
let selectionSave = Promise.resolve();
let playerSourceOffset = 0;
let playerIsCutPreview = false;
let reviewClip = false; // true cuando se reproduce un Short/fragmento de revisión → NO aplicar el salto de huecos de la edición
function sourcePlayerTime() { if(playerIsCutPreview) throw Error('Abre el video original o un fragmento sin cortar para tomar su tiempo.'); return $('video').currentTime+playerSourceOffset; }
function persistSelection() {
  const snapshot={selectedIds:[...selected],selectedPauseIds:[...selectedPauses]};
  selectionSave=selectionSave.catch(()=>{}).then(()=>api('/api/cuts/selection',snapshot));
  selectionSave.catch(e=>notice('No se pudo guardar la selección: '+e.message,true));
  return selectionSave;
}
// Los avisos verdes se quitan solos (8 s) para no comerse el alto del reproductor; los de error se quedan.
let _noticeTimer=null;
function notice(message, bad=false) { const el=$('notice'); el.hidden=!message; el.textContent=message||''; el.className='notice'+(bad?' error':''); clearTimeout(_noticeTimer); if(message&&!bad) _noticeTimer=setTimeout(()=>{ if(el.textContent===message) el.hidden=true; },8000); }
async function api(url, data) { const res=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)}); const body=await res.json(); if(!res.ok)throw Error(body.error||'Error inesperado'); return body; }
async function upload(url,file) { const res=await fetch(url+'?name='+encodeURIComponent(file.name),{method:'POST',headers:{'content-type':'application/octet-stream'},body:file});const body=await res.json();if(!res.ok)throw Error(body.error||'Error al subir archivo');return body; }
async function refresh() { const res=await fetch('/api/state'); state=await res.json(); render(); }
// Sondeo LIGERO del progreso (no baja la transcripción enorme cada segundo). Solo refresca TODO al terminar.
function updateJobBar(){
  const j=(state&&state.job)||{}; const running=j.status==='running';
  const jb=$('jobBar'); if(jb)jb.hidden=!running;
  if(running){const pct=Math.max(0,Math.min(100,j.percent||0));$('jobFill').style.width=(pct||4)+'%';$('jobFill').classList.toggle('indeterminate',pct===0);$('jobPct').textContent=pct===0?'…':(pct<10?pct.toFixed(1):Math.round(pct))+'%';$('jobLabel').textContent=(j.message||'Procesando…')+(j.done&&pct<99?' · '+j.done:'')+(j.eta>=60&&pct<99?` · faltan ~${j.eta>=5400?(j.eta/3600).toFixed(1)+' h':Math.round(j.eta/60)+' min'}`:'');$('cancelJob').disabled=!!j.cancelRequested;$('cancelJob').textContent=j.cancelRequested?'Cancelando…':'Cancelar';}
}
let _stripSeen=false;
async function pollJob(){
  try{
    const r=await fetch('/api/job'); if(!r.ok)return; const d=await r.json();
    const prev=(state&&state.job)?state.job.status:'';
    if(state)state.job=d.job; else state={job:d.job};
    updateJobBar();
    // Miniaturas en SEGUNDO PLANO: aparecen conforme se generan, sin bloquear ni segunda barra de carga.
    if(state){
      const lb=$('tlLoadStrip'); if(lb) lb.textContent=d.stripBuilding?'⏳ Miniaturas…':'🎞️ Miniaturas';
      const cur=state.filmstrip?state.filmstrip.count:-1;
      if((d.stripBuilding||_stripSeen) && d.stripCount!==cur){
        const interval=d.stripInterval||(state.filmstrip&&state.filmstrip.interval)||0;
        state.filmstrip={count:d.stripCount,interval,wave:false,building:!!d.stripBuilding};
        const tl=$('timeline'); if(tl)tl.dataset.fp=''; buildTimeline();
      }
      if(d.stripBuilding) _stripSeen=true;
      else if(_stripSeen){ _stripSeen=false; await refresh(); } // terminó: trae el estado final
    }
    if(d.job&&d.job.status!=='running'&&prev==='running'){ await refresh(); } // terminó: trae resultados una sola vez
  }catch{}
}
function fmt(t) { const n=Math.max(0,Math.floor(t));return `${String(Math.floor(n/3600)).padStart(2,'0')}:${String(Math.floor(n%3600/60)).padStart(2,'0')}:${String(n%60).padStart(2,'0')}`; }
async function playAt(at,length) {
  const v=$('video');
  v.parentElement.classList.add('ready');
  if(!state.project?.previewPath && /\.(mpg|mpeg|mkv|avi)$/i.test(state.project?.videoPath||'')) {
    notice('Preparando fragmento de revisión…');
    const clip=await api('/api/review-clip',{at,length});
    playerSourceOffset=at-clip.seek;playerIsCutPreview=false;reviewClip=true;
    v.src=clip.url;
    v.ontimeupdate=null;
    v.onloadedmetadata=()=>{v.currentTime=Math.max(0,length?clip.seek:clip.seek-1);v.play().catch(()=>{});notice('');};
  } else {
    playerSourceOffset=0;playerIsCutPreview=false;reviewClip=true;
    v.src='/api/video?d='+Date.now();
    v.ontimeupdate=length?()=>{if(v.currentTime>=at+length)v.pause();}:null;
    v.onloadedmetadata=()=>{v.currentTime=Math.max(0,length?at:at-1);v.play().catch(()=>{});notice('');};
  }
  v.scrollIntoView({behavior:'smooth',block:'center'});
}
function addCaptionEditor(row,s) {
  const details=document.createElement('details');details.className='captionEditor';
  const summary=document.createElement('summary');summary.textContent=`Corregir subtítulos (${(s.captionCorrections||[]).length})`;
  const hint=document.createElement('p');hint.textContent='Escribe la frase tal como aparece y el texto correcto. Se reemplazará en este Short al volver a crearlo.';
  const fields=document.createElement('div');fields.className='captionFields';
  const from=document.createElement('input');from.type='text';from.maxLength=100;from.placeholder='Texto detectado';from.setAttribute('aria-label',`Texto detectado en Short ${s.rank}`);
  const to=document.createElement('input');to.type='text';to.maxLength=100;to.placeholder='Texto correcto';to.setAttribute('aria-label',`Texto correcto en Short ${s.rank}`);
  const save=document.createElement('button');save.className='secondary';save.textContent='Agregar corrección';
  save.onclick=safe(async()=>{await api('/api/shorts/captions',{id:s.id,corrections:[...(s.captionCorrections||[]),{from:from.value,to:to.value}]});notice('Corrección guardada. Vuelve a crear el Short para verla.');});
  fields.append(from,to,save);
  const list=document.createElement('div');list.className='captionCorrectionList';
  (s.captionCorrections||[]).forEach((correction,i)=>{const entry=document.createElement('div');entry.className='captionCorrection';const label=document.createElement('span');label.textContent=`${correction.from} → ${correction.to}`;const remove=document.createElement('button');remove.className='delete';remove.textContent='×';remove.title='Quitar corrección';remove.onclick=safe(async()=>{await api('/api/shorts/captions',{id:s.id,corrections:s.captionCorrections.filter((_,j)=>j!==i)});notice('Corrección quitada.');});entry.append(label,remove);list.append(entry);});
  details.append(summary,hint,fields,list);row.insertBefore(details,row.querySelector('.shortActions'));
}
function addShortControls(row,s) {
  const details=document.createElement('details');details.className='shortControls';
  const summary=document.createElement('summary');summary.textContent='Ajustar inicio, final y encuadre';
  const timing=document.createElement('div');timing.className='shortControlRow';
  const start=document.createElement('input');start.type='number';start.min='0';start.step='.1';start.value=s.start.toFixed(1);start.setAttribute('aria-label',`Inicio del Short ${s.rank} en segundos`);
  const end=document.createElement('input');end.type='number';end.min='0';end.step='.1';end.value=s.end.toFixed(1);end.setAttribute('aria-label',`Final del Short ${s.rank} en segundos`);
  const saveTiming=document.createElement('button');saveTiming.className='secondary';saveTiming.textContent='Guardar tiempos';
  saveTiming.onclick=safe(async()=>{await api('/api/shorts/timing',{id:s.id,start:Number(start.value),end:Number(end.value)});notice('Inicio y final guardados. Revisa el clip completo.');});
  const startLabel=document.createElement('label');startLabel.textContent='Inicio (s)';startLabel.append(start);
  const endLabel=document.createElement('label');endLabel.textContent='Final (s)';endLabel.append(end);
  timing.append(startLabel,endLabel,saveTiming);
  const framing=document.createElement('div');framing.className='shortControlRow';
  const mode=document.createElement('select');for(const [value,label] of [['auto','Auto: buscar sujeto'],['manual','Manual: elegir posición'],['blur','Fondo desenfocado']]){const option=document.createElement('option');option.value=value;option.textContent=label;mode.append(option)}mode.value=s.framingMode||'auto';
  const center=document.createElement('input');center.type='range';center.min='0';center.max='100';center.value=String(Math.round((s.cropCenter??.5)*100));center.title='Izquierda ↔ derecha';center.setAttribute('aria-label',`Posición horizontal del Short ${s.rank}`);
  const centerLabel=document.createElement('label');centerLabel.textContent='Posición';centerLabel.append(center);
  const zoom=document.createElement('input');zoom.type='checkbox';zoom.checked=s.zoomEnabled!==false;
  const zoomLabel=document.createElement('label');zoomLabel.className='inlineCheck';zoomLabel.append(zoom,document.createTextNode(' Zooms suaves'));
  const styleSel=document.createElement('select');for(const cs of (state.captionStyles||[])){const o=document.createElement('option');o.value=cs.id;o.textContent=cs.label;styleSel.append(o);}styleSel.value=s.captionStyle||'opus';
  const styleLabel=document.createElement('label');styleLabel.textContent='Subtítulos';styleLabel.append(styleSel);
  const fmtSel=document.createElement('select');for(const [val,lbl] of [['vertical','Vertical 9:16 (Shorts)'],['square','Cuadrado 1:1'],['horizontal','Horizontal 16:9']]){const o=document.createElement('option');o.value=val;o.textContent=lbl;fmtSel.append(o);}fmtSel.value=s.format||'vertical';
  const fmtLabel=document.createElement('label');fmtLabel.textContent='Formato';fmtLabel.append(fmtSel);
  // Gancho al inicio (como Opus): la frase más fuerte se pone primero y luego el Short completo. Segundos desde el inicio del Short.
  const rel=v=>Number.isFinite(v)?+(v-s.start).toFixed(1):'';
  const hookOn=document.createElement('input');hookOn.type='checkbox';hookOn.checked=!!s.hookFirst;
  const hookA=document.createElement('input');hookA.type='number';hookA.step='0.1';hookA.min='0';hookA.style.width='64px';hookA.value=rel(s.hookStart);hookA.placeholder='desde';
  const hookB=document.createElement('input');hookB.type='number';hookB.step='0.1';hookB.min='0';hookB.style.width='64px';hookB.value=rel(s.hookEnd);hookB.placeholder='hasta';
  const hookLabel=document.createElement('label');hookLabel.className='inlineCheck';hookLabel.title='Pone primero la frase más fuerte (2-6 s) y luego el Short completo, como OpusClip. Segundos contados desde el inicio del Short.';hookLabel.append(hookOn,document.createTextNode(' Empezar con la frase gancho, seg. '),hookA,document.createTextNode(' a '),hookB);
  const save=document.createElement('button');save.className='secondary';save.textContent='Guardar estilo';
  const update=()=>{const vert=fmtSel.value==='vertical';mode.disabled=!vert;centerLabel.hidden=(mode.value!=='manual'||!vert);zoomLabel.hidden=mode.value==='blur'};mode.onchange=update;fmtSel.onchange=update;update();
  save.onclick=safe(async()=>{await api('/api/shorts/settings',{id:s.id,framingMode:mode.value,cropCenter:Number(center.value)/100,zoomEnabled:zoom.checked,captionStyle:styleSel.value,format:fmtSel.value,hookFirst:hookOn.checked,hookStart:hookA.value===''?null:s.start+Number(hookA.value),hookEnd:hookB.value===''?null:s.start+Number(hookB.value)});notice('Formato y estilo guardados. Vuelve a crear el Short para verlo.');});
  framing.append(mode,fmtLabel,styleLabel,centerLabel,zoomLabel,hookLabel,save);
  const hint=document.createElement('p');hint.textContent='Auto sigue zonas de piel visibles. Si pierde al sujeto, usa Manual o Fondo desenfocado. El recorte vertical se ve en el MP4 terminado.';
  details.append(summary,timing,framing,hint);row.insertBefore(details,row.querySelector('.shortActions'));
}
async function copyText(text,btn){
  try{ await navigator.clipboard.writeText(text); }
  catch{ try{const ta=document.createElement('textarea');ta.value=text;ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);ta.select();document.execCommand('copy');ta.remove();}catch{notice('No se pudo copiar; selecciónalo a mano.',true);return;} }
  if(btn){const o=btn.textContent;btn.textContent='¡Copiado!';setTimeout(()=>btn.textContent=o,1200);}
}
function addMetaEditor(row,s){
  const details=document.createElement('details');details.className='metaEditor';
  const summary=document.createElement('summary');summary.textContent='📋 Título, descripción y # (IA)';
  const gen=document.createElement('button');gen.className='secondary';gen.textContent=s.meta?'Regenerar con IA':'Generar con IA';
  const out=document.createElement('div');out.className='metaOut';
  const renderMeta=(m)=>{out.replaceChildren();if(!m)return;
    const mk=(label,text)=>{const b=document.createElement('div');b.className='metaBlock';const head=document.createElement('div');head.className='metaHead';const h=document.createElement('span');h.className='metaLabel';h.textContent=label;const c=document.createElement('button');c.className='copyBtn';c.textContent='Copiar';c.type='button';c.onclick=()=>copyText(text,c);head.append(h,c);const p=document.createElement('div');p.className='metaText';p.textContent=text;b.append(head,p);return b;};
    const hashline='#'+(m.hashtags||[]).join(' #');
    out.append(mk('Título',m.titulo));
    out.append(mk('Descripción',m.descripcion+'\n\n'+hashline));
    out.append(mk('Solo hashtags',hashline));
  };
  gen.onclick=async()=>{try{gen.disabled=true;gen.textContent='Generando…';const r=await api('/api/shorts/metadata',{id:s.id});s.meta=r.meta;renderMeta(r.meta);gen.textContent='Regenerar con IA';notice('Título y descripción listos. Cópialos a YouTube.');}catch(e){notice(e.message,true);}finally{gen.disabled=false;}};
  if(s.meta)renderMeta(s.meta);
  details.append(summary,gen,out);row.insertBefore(details,row.querySelector('.shortActions'));
}
let tlZoom=1, tlDrag=false;
// ============ EDITOR DE CLIPS tipo CapCut (tiempo de SALIDA + ripple) ============
// clips = segmentos de la fuente que forman el video final, en orden. Al borrar uno, el hueco se CIERRA (ripple).
let clips=null, selectedClipIdx=-1, clipsVideo='', clipUndo=[], multiSel=new Set();
function clipsKey(){return 'eirl_clips_'+(state?.project?.videoPath||'');}
function keptFromCuts(cuts,dur){const sorted=[...(cuts||[])].map(c=>({start:+c.start,end:+c.end})).sort((a,b)=>a.start-b.start);const keep=[];let cur=0;for(const c of sorted){if(c.start>cur+0.015)keep.push({start:cur,end:c.start});cur=Math.max(cur,c.end);}if(dur>cur+0.015)keep.push({start:cur,end:dur});return keep.length?keep:[{start:0,end:dur}];}
function loadClips(){const dur=tlDuration();
  try{const raw=JSON.parse(localStorage.getItem(clipsKey())||'null');if(Array.isArray(raw)&&raw.length&&raw.every(c=>Number.isFinite(c.start)&&Number.isFinite(c.end)&&c.end>c.start)){clips=raw.map(c=>({start:+c.start,end:+c.end,zoom:!!c.zoom,trans:!!c.trans,join:!!c.join}));return;}}catch{}
  // Sin clips guardados: si el proyecto ya trae cortes, derivo los clips conservados (consistente con el export).
  if(dur && (state?.manualCuts||[]).length){ clips=keptFromCuts(state.manualCuts,dur); saveClips(); return; }
  clips=dur?[{start:0,end:dur}]:[];}
// localStorage tiene un límite (~5 MB): con el historial de 3-4 videos se llenaba y los CLIPS dejaban de guardarse sin
// aviso. Si no cabe, se borra el historial (deshacer) de OTROS videos y se reintenta; los clips de otros videos no se tocan.
let _lsWarned=false;
function lsSet(key,val){
  try{localStorage.setItem(key,val);return true;}catch{}
  try{const cur=histKey();for(let i=localStorage.length-1;i>=0;i--){const k=localStorage.key(i);if(k&&k.startsWith('eirl_hist_')&&k!==cur)localStorage.removeItem(k);}}catch{}
  try{localStorage.setItem(key,val);return true;}catch{}
  if(key!==histKey()){try{localStorage.removeItem(histKey());localStorage.setItem(key,val);return true;}catch{}}
  if(!_lsWarned){_lsWarned=true;notice('⚠️ El navegador ya no tiene espacio para guardar tu edición. Exporta o guarda tu trabajo y cierra otros videos abiertos.',true);}
  return false;
}
function saveClips(){lsSet(clipsKey(),JSON.stringify(clips));trackHistory();}
function ensureClips(){const dur=tlDuration();if(!clips)loadClips();if((!clips||!clips.length)&&dur)clips=[{start:0,end:dur}];
  // Punto de partida del historial: sin esto el PRIMER cambio tras abrir el video (p. ej. dividir) no se podía deshacer.
  if(lastSavedClips==null&&clips&&clips.length)lastSavedClips=encClips(clips);
  return clips||[];}
function clipsSig(){return (clips||[]).map(c=>c.start.toFixed(1)+'-'+c.end.toFixed(1)+(c.zoom?'z':'')+(c.trans?'t':'')+(c.join?'j':'')).join(',');}
function totalOut(){return (clips||[]).reduce((a,c)=>a+(c.end-c.start),0);}
function clipOutBounds(){let acc=0;return (clips||[]).map(c=>{const o={outStart:acc,outEnd:acc+(c.end-c.start)};acc=o.outEnd;return o;});}
function outToSource(outT){let acc=0;for(const c of (clips||[])){const d=c.end-c.start;if(outT<=acc+d+1e-6)return c.start+Math.max(0,Math.min(d,outT-acc));acc+=d;}const last=(clips||[])[(clips||[]).length-1];return last?last.end:0;}
function sourceToOut(srcT){let acc=0;for(const c of (clips||[])){const d=c.end-c.start;if(srcT>=c.start-1e-6&&srcT<=c.end+1e-6)return acc+(srcT-c.start);acc+=d;}return null;}
function nearestKeptSource(srcT){for(const c of (clips||[])){if(srcT<=c.end)return Math.max(c.start,Math.min(srcT,c.end));}const last=(clips||[])[(clips||[]).length-1];return last?last.end:0;}
// ===== Deshacer / rehacer que SE GUARDA (sobrevive a recargar) =====
// Se guarda en localStorage por video, junto a los clips (que ya viven ahí): así el historial y los clips nunca se
// desincronizan. Últimos 50 pasos; si no cabe (directos con miles de clips), se tiran los pasos más viejos.
// Cada vez que se guardan los clips se compara con lo último guardado: CUALQUIER cambio queda en el historial,
// aunque la función que lo hizo no llame pushUndo (quitar silencios, resumen del directo, recortes…).
const TL=window.TimelineCore||null;
let hist=TL?TL.createHistory({limit:50}):null, lastSavedClips=null, pendingUndoLabel='', restoringHist=false;
function histKey(){return 'eirl_hist_'+(state?.project?.videoPath||'');}
function encClips(c){return JSON.stringify(TL?TL.encodeClips(c||[]):(c||[]));}
function loadHist(){hist=TL?TL.createHistory({limit:50}):null;if(!hist)return;try{const raw=JSON.parse(localStorage.getItem(histKey())||'null');if(raw)hist.load(raw);}catch{}}
function persistHist(){if(!hist)return;let max=1500000;for(let i=0;i<8;i++){try{localStorage.setItem(histKey(),JSON.stringify(TL.fitHistory(hist.toJSON(),max)));return;}catch{
  if(i===0){try{const cur=histKey();for(let j=localStorage.length-1;j>=0;j--){const k=localStorage.key(j);if(k&&k.startsWith('eirl_hist_')&&k!==cur)localStorage.removeItem(k);}}catch{}continue;} // primero: borrar el historial de otros videos
  max=Math.floor(max/2);}}}
function trackHistory(){
  if(!hist||!clips)return;
  const enc=encClips(clips), label=pendingUndoLabel; pendingUndoLabel='';
  if(restoringHist||lastSavedClips==null||enc===lastSavedClips){lastSavedClips=enc;return;}
  const before=TL.decodeClips(JSON.parse(lastSavedClips)); lastSavedClips=enc;
  if(!before.length)return; // estado vacío (el video aún no cargaba): no es un paso real
  hist.record({clips:before,label:label||TL.describeChange(before,clips)}); persistHist(); updateCutButtons();
}
function pushUndo(label){if(hist){pendingUndoLabel=label||'';return;}try{clipUndo.push(JSON.stringify(clips));if(clipUndo.length>40)clipUndo.shift();}catch{}}
function applyHistClips(c){restoringHist=true;try{clips=c;saveClips();}finally{restoringHist=false;}persistHist();selectedClipIdx=-1;multiSel.clear();syncRemoved();const bar=$('timeline');if(bar)bar.dataset.fp='';buildTimeline();updateCutButtons();}
function redoClip(){if(!hist||!hist.canRedo())return notice('Nada que rehacer.');const label=hist.peekRedoLabel();const next=hist.redo({clips,label});applyHistClips(next.clips);notice('↷ Rehice: '+(label||'el cambio')+'.');}
function undoClip(){if(hist){if(!hist.canUndo())return notice('Nada que deshacer.');const label=hist.peekUndoLabel();const prev=hist.undo({clips,label});applyHistClips(prev.clips);return notice('↶ Deshice: '+(label||'el último cambio')+'. (Ctrl+Y para rehacer)');}
  if(!clipUndo.length)return notice('Nada que deshacer.');try{clips=JSON.parse(clipUndo.pop());saveClips();selectedClipIdx=-1;multiSel.clear();syncRemoved();buildTimeline();notice('↶ Deshecho.');}catch{}}
// Une clips contiguos (quita divisiones sin quitar contenido). Si hay varios seleccionados, une esos; si no, une todos.
async function resetToFullVideo(){
  const dur=tlDuration();
  if(!dur) return notice('Abre un video primero.',true);
  if(!confirm('¿Quitar TODOS los cortes y dejar el video completo? (Se pierden los clips/cortes actuales de este video.)')) return;
  pushUndo();
  clips=[{start:0,end:dur}];
  try{ localStorage.removeItem(clipsKey()); }catch{}
  saveClips(); selectedClipIdx=-1; multiSel.clear();
  await syncRemoved(); // deja manualCuts vacío (ya no hay huecos)
  const bar=document.getElementById('timeline'); if(bar)bar.dataset.fp='';
  buildTimeline();
  notice('🔄 Listo: ahora está el VIDEO COMPLETO ('+fmt(dur)+'). Edita desde cero.');
}
function mergeClips(){
  ensureClips(); if(clips.length<2) return notice('No hay nada que unir.');
  const sel = multiSel.size>=2 ? multiSel : new Set(clips.map((_,i)=>i));
  const out=[]; let merged=0, welded=0;
  for(let i=0;i<clips.length;){
    let cur={start:clips[i].start,end:clips[i].end,zoom:clips[i].zoom,trans:clips[i].trans,join:clips[i].join};
    while(i+1<clips.length && sel.has(i) && sel.has(i+1)){
      const gap=clips[i+1].start-cur.end;
      if(Math.abs(gap)<0.06){ // PEGADOS (recién divididos): fusiona el rango → un solo clip
        cur.end=clips[i+1].end; i++; merged++;
      } else if(gap>0){ // HAY UN HUECO BORRADO en medio: suelda suave SIN traer de vuelta lo borrado
        out.push(cur); cur={start:clips[i+1].start,end:clips[i+1].end,zoom:clips[i+1].zoom,trans:clips[i+1].trans,join:true}; i++; welded++;
      } else break;
    }
    out.push(cur); i++;
  }
  if(!merged && !welded) return notice('No encontré clips para unir ahí. Pica/selecciona al menos dos seguidos.',true);
  pushUndo(); clips=out; saveClips(); multiSel.clear(); selectedClipIdx=-1; syncRemoved(); buildTimeline();
  const parts=[]; if(merged)parts.push(merged+(merged>1?' divisiones quitadas':' división quitada')); if(welded)parts.push(welded+(welded>1?' cortes suavizados':' corte suavizado')+' (lo borrado NO vuelve)');
  notice('🔗 Unido: '+parts.join(' · ')+'. Al exportar el corte no se nota.');
}
function toggleZoom(){
  ensureClips();
  if(multiSel.size){ pushUndo(); const on=![...multiSel].every(i=>clips[i]&&clips[i].zoom); multiSel.forEach(i=>{if(clips[i]){clips[i].zoom=on;clips[i].zoomManual=true;delete clips[i].zoomAuto;}}); saveClips(); buildTimeline(); notice(on?'🔍 Zoom puesto en '+multiSel.size+' clips.':'Zoom quitado.'); return; }
  if(selectedClipIdx<0||selectedClipIdx>=clips.length)return notice('Pica un clip para ponerle (o quitarle) zoom.',true);
  pushUndo(); clips[selectedClipIdx].zoom=!clips[selectedClipIdx].zoom; clips[selectedClipIdx].zoomManual=true; delete clips[selectedClipIdx].zoomAuto; saveClips(); buildTimeline();
  notice(clips[selectedClipIdx].zoom?'🔍 Zoom (acercamiento) puesto en este clip. Se aplica al exportar.':'Zoom quitado de este clip.');
}
// Parte un clip en pedazos según las ventanas de zoom (en tiempo de la fuente); los pedazos dentro de una ventana quedan con zoom.
function splitClipByWindows(clip, windows){
  const pts=[clip.start,clip.end];
  for(const w of windows){ if(w.end>clip.start+0.05 && w.start<clip.end-0.05){ pts.push(Math.max(clip.start,w.start),Math.min(clip.end,w.end)); } }
  const uniq=[...new Set(pts.map(p=>+p.toFixed(3)))].sort((a,b)=>a-b);
  const out=[];
  for(let i=0;i<uniq.length-1;i++){ const a=uniq[i],b=uniq[i+1]; if(b-a<0.12)continue; const mid=(a+b)/2; const z=windows.some(w=>mid>=w.start&&mid<=w.end); out.push({start:+a.toFixed(3),end:+b.toFixed(3),zoom:z||!!clip.zoom}); }
  return out.length?out:[{...clip}];
}
async function suggestZooms(){
  ensureClips();
  notice('✨ Escuchando el audio para sugerir acercamientos…');
  const r=await api('/api/suggest-zooms',{});
  const windows=(r&&r.windows)||[];
  if(!windows.length){ return notice('No encontré momentos claros para acercar. Puedes poner zoom a mano con 🔍.',true); }
  pushUndo();
  const next=[]; for(const c of clips){ for(const sc of splitClipByWindows(c,windows)) next.push(sc); }
  clips=next; selectedClipIdx=-1; multiSel.clear(); saveClips(); syncRemoved(); buildTimeline();
  const z=clips.filter(c=>c.zoom).length;
  notice('✨ Puse '+z+' acercamiento(s) en los momentos más enfáticos. Revisa y quita los que no quieras con 🔍 (o ↶ Deshacer).');
}
// Parte los clips en cada tiempo dado (de la fuente), conservando zoom/trans del pedazo original.
function splitClipsAt(times){
  let arr=clips;
  for(const t of [...times].sort((a,b)=>a-b)){
    const out=[];
    for(const c of arr){ if(t>c.start+0.12&&t<c.end-0.12){ out.push({...c,start:c.start,end:+t.toFixed(3),join:false},{...c,start:+t.toFixed(3),end:c.end,trans:false,join:false}); } else out.push(c); }
    arr=out;
  }
  return arr;
}
async function suggestTransitions(){
  ensureClips();
  notice('🎬 La IA está leyendo la transcripción para hallar cambios de tema…');
  const r=await api('/api/topics',{});
  const bounds=(r&&r.boundaries)||[];
  if(!bounds.length){ return notice('No encontré cambios de tema claros. Puedes dividir (D) y poner un efecto a mano.',true); }
  pushUndo();
  clips=splitClipsAt(bounds);
  let n=0;
  for(const b of bounds){ const idx=clips.findIndex(c=>Math.abs(c.start-b)<0.25); if(idx>0){ clips[idx].trans=true; n++; } }
  selectedClipIdx=-1; multiSel.clear(); saveClips(); syncRemoved(); buildTimeline();
  notice('🎬 Puse '+n+' transición(es) en los cambios de tema. Al exportar se ven como un fundido suave. Quita las que no quieras con ↶ Deshacer.');
}
function selectClipsInRange(x0,x1){
  const a=Math.min(x0,x1), b=Math.max(x0,x1);
  const oa=tlOutFromX(a), ob=tlOutFromX(b); const bounds=clipOutBounds();
  multiSel.clear(); selectedClipIdx=-1;
  bounds.forEach((bn,i)=>{ if(bn.outStart<ob && bn.outEnd>oa) multiSel.add(i); });
  drawSelection();
  if(multiSel.size) notice(multiSel.size+' clip(s) seleccionado(s). Pulsa 🔗 Unir o Supr para borrarlos.');
}
function splitAtPlayhead(){
  const v=$('video');const src=(v?.currentTime||0)+(playerSourceOffset||0);ensureClips();
  const out=[];let done=false;
  for(const c of clips){ if(src>c.start+0.12&&src<c.end-0.12){out.push({start:c.start,end:+src.toFixed(3)},{start:+src.toFixed(3),end:c.end});done=true;} else out.push(c); }
  if(!done)return notice('Pon la línea del tiempo DENTRO de un clip (no en el borde) y pulsa D.',true);
  pushUndo();clips=out;saveClips();selectedClipIdx=clips.findIndex(c=>Math.abs(c.end-src)<0.13);buildTimeline();
  notice('✂️ Dividido en '+fmt(src)+'. Pica un clip y pulsa Supr para borrarlo.');
}
async function syncRemoved(){
  const dur=tlDuration();const sorted=[...clips].sort((a,b)=>a.start-b.start);const rem=[];let cur=0;
  for(const c of sorted){if(c.start>cur+0.02)rem.push({start:cur,end:c.start});cur=Math.max(cur,c.end);}
  if(dur>cur+0.02)rem.push({start:cur,end:dur});
  try{state=await api('/api/cuts/manual/set',{cuts:rem});}catch(e){notice(e.message,true);}
}
// Quita el tramo [a,b] de la secuencia (ripple) — lo usa "Marcar para cortar" de la revisión IA.
function cutRange(a,b){
  ensureClips();const out=[];
  for(const c of clips){
    if(c.end<=a+0.02||c.start>=b-0.02){out.push(c);continue;}
    if(c.start<a-0.02)out.push({start:c.start,end:a});
    if(c.end>b+0.02)out.push({start:b,end:c.end});
  }
  const kept=out.filter(c=>c.end-c.start>0.1);
  if(!kept.length)return notice('Ese corte quitaría todo el video.',true);
  pushUndo();clips=kept;saveClips();selectedClipIdx=-1;syncRemoved();buildTimeline();
  notice('🗑️ Cortado '+fmt(a)+'–'+fmt(b)+'. Revisa el salto y exporta cuando termines.');
}
const SCAN_CAT_LABEL={beso:'Beso/intimidad',desnudez:'Desnudez',pelea:'Pelea/golpes',drogas:'Alcohol/drogas'};
function buildScanResults(){
  const box=$('scanResults'); if(!box) return;
  const sc=state.sensitiveScan; const info=$('scanInfo');
  if(!sc){ if(box.childElementCount)box.replaceChildren(); box.dataset.fp=''; if(info)info.textContent=''; return; }
  if(info)info.textContent=`${sc.ranges.length} marca(s) · ${sc.frames} fotogramas`;
  const fp=(sc.scannedAt||0)+'|'+sc.ranges.length;
  if(box.dataset.fp===fp && box.childElementCount) return; box.dataset.fp=fp; box.replaceChildren();
  if(!sc.ranges.length){ const p=document.createElement('p'); p.className='hint'; p.textContent='✅ La IA no marcó nada sospechoso en este video.'; box.append(p); return; }
  for(const r of sc.ranges){
    const row=document.createElement('div'); row.className='scanRow risk-'+(r.riesgo||'bajo');
    const img=document.createElement('img'); img.className='scanThumb'; img.loading='lazy'; img.src='/api/scan-thumb?i='+r.thumb;
    const body=document.createElement('div'); body.className='scanBody';
    const t=document.createElement('div'); t.className='scanTitle'; t.textContent=(r.cats||[]).map(c=>SCAN_CAT_LABEL[c]||c).join(', ')+' · riesgo '+(r.riesgo||'?');
    const sub=document.createElement('div'); sub.className='scanSub'; sub.textContent=fmt(r.start)+'–'+fmt(r.end)+(r.nota?' · '+r.nota:'');
    body.append(t,sub);
    const acts=document.createElement('div'); acts.className='scanActs';
    const go=document.createElement('button'); go.type='button'; go.className='secondary compact'; go.textContent='▶ Ir'; go.onclick=()=>{goStep(1);playAt(r.start).catch(()=>{});};
    const cut=document.createElement('button'); cut.type='button'; cut.className='tl-btn danger'; cut.textContent='🗑️ Marcar para cortar'; cut.onclick=()=>cutRange(r.start,r.end);
    acts.append(go,cut); row.append(img,body,acts); box.append(row);
  }
}
async function deleteSelectedClip(){
  ensureClips();
  if(clips.length<=1)return notice('Es el único clip. Divide primero con D y luego borra la parte que no quieras.',true);
  if(multiSel.size){ // borrar varios (multi-selección por arrastre)
    const toDel=new Set(multiSel); const kept=clips.filter((_,i)=>!toDel.has(i));
    if(!kept.length)return notice('Eso borraría todo el video.',true);
    pushUndo();clips=kept;saveClips();multiSel.clear();selectedClipIdx=-1;await syncRemoved();buildTimeline();positionHead();updateTlTime();
    notice('🗑️ '+toDel.size+' clips borrados y el hueco se cerró. Ctrl+Z para deshacer.'); return;
  }
  if(selectedClipIdx<0||selectedClipIdx>=clips.length)return notice('Pica un clip en la línea del tiempo para seleccionarlo.',true);
  const idx=selectedClipIdx;
  const inner=tlInner();const block=inner&&inner.querySelector('.tl-clip[data-i="'+idx+'"]');
  const finish=async()=>{
    pushUndo();const startOut=clipOutBounds()[idx]?.outStart||0;
    clips=clips.filter((_,i)=>i!==idx);saveClips();selectedClipIdx=Math.min(idx,clips.length-1);
    await syncRemoved();buildTimeline();
    try{const v=$('video');const src=outToSource(Math.min(startOut,Math.max(0,totalOut()-0.05)));if(v&&Number.isFinite(src))v.currentTime=Math.max(0,src);}catch{}
    positionHead();updateTlTime();
    notice('🗑️ Clip borrado y el hueco se cerró. Pulsa ↶ Deshacer si te equivocaste.');
  };
  if(block){block.classList.add('removing');setTimeout(finish,230);} else finish();
}
function tlInner(){const h=$('tlHead');return h&&h.parentElement;}
function tlOutFromX(clientX){const inner=tlInner();const T=totalOut();if(!inner||!T)return 0;const r=inner.getBoundingClientRect();const x=Math.max(0,Math.min(inner.offsetWidth,clientX-r.left));return x/inner.offsetWidth*T;}
function tlXofOut(o){const inner=tlInner();const T=totalOut();if(!inner||!T)return 0;return Math.max(0,Math.min(inner.offsetWidth,o/T*inner.offsetWidth));}
function updateCutButtons(){
  const n=multiSel.size;
  const canDelete=clips&&clips.length>1&&(n>0||(selectedClipIdx>=0&&selectedClipIdx<clips.length));
  const del=$('tlDelSel');if(del)del.disabled=!canDelete;
  const mg=$('tlMerge');if(mg)mg.disabled=!(clips&&clips.length>1);
  const zb=$('tlZoomClip');if(zb)zb.disabled=!(clips&&(n>0||selectedClipIdx>=0));
  const un=$('tlUndo');if(un){un.disabled=!(hist?hist.canUndo():clipUndo.length);un.title=hist&&hist.canUndo()?'Deshacer: '+hist.peekUndoLabel()+' (Ctrl+Z)':'Deshacer (Ctrl+Z)';}
  const rd=$('tlRedo');if(rd){rd.disabled=!(hist&&hist.canRedo());rd.title=hist&&hist.canRedo()?'Rehacer: '+hist.peekRedoLabel()+' (Ctrl+Y)':'Rehacer (Ctrl+Y)';}
  const edited=clipsEdited();
  const info=$('tlCutInfo');if(info){
    if(n>1) info.textContent=n+' clips seleccionados';
    else { const c=clips&&clips[selectedClipIdx]; info.textContent=(selectedClipIdx>=0&&c)?('Clip '+(selectedClipIdx+1)+'/'+(clips.length)+' · '+fmt(c.end-c.start)):(edited?('Editado · '+(clips.length)+' clips · '+fmt(totalOut())):''); }
  }
  const go=$('tlGoCut');if(go)go.hidden=!edited;
}
function drawSelection(){const inner=tlInner();if(!inner)return;inner.querySelectorAll('.tl-clip').forEach(b=>{const i=+b.dataset.i;b.classList.toggle('selected',i===selectedClipIdx||multiSel.has(i));});updateCutButtons();}
function drawMarquee(x0,x1){const inner=tlInner();if(!inner)return;let m=inner.querySelector('.tl-marquee');if(!m){m=document.createElement('div');m.className='tl-marquee';inner.append(m);}const r=inner.getBoundingClientRect();const a=Math.max(0,Math.min(inner.offsetWidth,x0-r.left)),b=Math.max(0,Math.min(inner.offsetWidth,x1-r.left));m.style.left=Math.min(a,b)+'px';m.style.width=Math.abs(b-a)+'px';}
function clearMarquee(){const inner=tlInner();if(inner){const m=inner.querySelector('.tl-marquee');if(m)m.remove();}}
function refreshOverlays(){drawSelection();}
function tlDuration(){const v=$('video');if(v&&v.duration&&isFinite(v.duration))return v.duration;const t=state?.transcript;return t&&t.length?Number(t[t.length-1].end)||0:0;}
function positionHead(){const head=$('tlHead');if(!head)return;const v=$('video');const src=(v?.currentTime||0)+(playerSourceOffset||0);let o=sourceToOut(src);if(o==null)o=sourceToOut(nearestKeptSource(src));if(o==null)o=0;const x=tlXofOut(o);head.style.left=x+'px';
  // con zoom, si el video avanza y el cabezal se sale de la vista, la línea del tiempo lo sigue
  const bar=$('timeline');if(bar&&tlZoom>1&&!tlDrag&&!dragMode&&v&&!v.paused&&(x<bar.scrollLeft||x>bar.scrollLeft+bar.clientWidth-30))bar.scrollLeft=Math.max(0,x-60);}
// Scrub FLUIDO: mientras arrastras, muestra la miniatura del filmstrip más cercana sobre el preview
// (instantáneo, sin esperar el seek lento del <video>). Al soltar se hace un seek preciso y se ve el frame real.
function nearestStripIndex(src){const N=state.filmstrip?state.filmstrip.count:0;if(!N)return 0;const dur=tlDuration();if(!dur)return 0;const interval=dur/N;let k=Math.round(src/interval+0.5);return Math.max(1,Math.min(N,k));}
// Las miniaturas de la línea del tiempo tienen la misma dirección en todos los videos (/api/strip?i=N): sin esto el
// navegador mostraba las del video ANTERIOR (guardadas en caché) mezcladas con el nuevo.
function stripV(){const p=state&&state.project;return '&v='+encodeURIComponent((p&&(p.openedAt||p.videoPath))||'')+'-'+((state&&state.filmstrip&&state.filmstrip.count)||0);}
// Ya no se tapa el video con la miniatura de la línea del tiempo (1 imagen cada ~2 min, borrosa): al arrastrar se ve
// el VIDEO REAL a resolución completa en el punto exacto. (Se deja la función por compatibilidad.)
function showScrubThumb(src){return;const N=state.filmstrip?state.filmstrip.count:0;const img=$('scrubThumb');if(!img||!N)return;const k=nearestStripIndex(src);if(img.dataset.k!==String(k)){img.dataset.k=String(k);img.src='/api/strip?i='+k+stripV();}img.classList.add('show');}
function hideScrubThumb(){const img=$('scrubThumb');if(img)img.classList.remove('show');}
function scrubEndAt(clientX){const v=$('video');if(!v){hideScrubThumb();return;}let src;try{src=outToSource(tlOutFromX(clientX));}catch{src=v.currentTime;}
  const done=()=>{hideScrubThumb();v.removeEventListener('seeked',done);};v.addEventListener('seeked',done);setTimeout(done,500);
  try{v.currentTime=src;}catch{hideScrubThumb();}positionHead();updateTlTime();}
// Al ARRASTRAR: pedir un cuadro nuevo en cada movimiento cancelaba el anterior antes de que cargara y el video se
// quedaba congelado hasta soltar. Ahora se pide el siguiente solo cuando el actual ya se mostró (siempre el más reciente).
let _dsBusy=false,_dsNext=null;
function dragSeek(v,src){_dsNext=src;if(_dsBusy)return;_dsBusy=true;const go=()=>{const t=_dsNext;_dsNext=null;const fin=()=>{v.removeEventListener('seeked',fin);clearTimeout(tm);if(_dsNext!=null&&tlDrag)go();else _dsBusy=false;};const tm=setTimeout(fin,1500);v.addEventListener('seeked',fin);try{v.currentTime=t;}catch{fin();}};go();}
function tlSeekFromX(clientX){reviewClip=false;const inner=tlInner();if(!inner)return;const o=tlOutFromX(clientX);const src=outToSource(o);const v=$('video');if(v){try{if(tlDrag){v.pause();dragSeek(v,src);}else{v.currentTime=src;}}catch{}}positionHead();updateTlTime();}
function updateTlTime(){const v=$('video'),el=$('tlTime');if(!el)return;const src=(v?.currentTime||0)+(playerSourceOffset||0);let o=sourceToOut(src);if(o==null)o=0;el.textContent=fmt(o)+' / '+fmt(totalOut());}
// Reproducción EDITADA: al reproducir, salta automáticamente los huecos borrados.
let editPlayGuard=0;
function editedPlaybackTick(){
  if(editView)return; // la Vista de la edición maneja sus propios saltos
  if(reviewClip)return; // reproduciendo un Short/fragmento: no saltar huecos de la edición (evita el play/pausa trabado)
  const v=$('video');if(!v||v.paused||!clips||clips.length<2)return;
  const src=(v.currentTime||0)+(playerSourceOffset||0);
  if(sourceToOut(src)==null){
    const next=(clips||[]).find(c=>c.start>src-0.001);const now=performance.now();
    if(next&&now-editPlayGuard>120){editPlayGuard=now;try{v.currentTime=next.start+0.002;}catch{}}
    else if(!next){try{v.pause();}catch{}}
  }
}
function buildTimeline(){
  const bar=$('timeline'); if(!bar||!state) return; // aún no llega /api/state (al abrir la app)
  const dur=tlDuration(); ensureClips(); const T=totalOut();
  if(tlZoom>tlMaxZoom()) tlZoom=Math.max(1,tlMaxZoom()); // al agrandar la ventana el ancho (zoom × ancho) podía pasar el límite del navegador
  const fp=`${Math.round(dur)}|${tlZoom}|${state.filmstrip?state.filmstrip.count:0}|${clipsSig()}`;
  if(bar.dataset.fp===fp && bar.childElementCount){positionHead();drawSelection();return;}
  bar.dataset.fp=fp; bar.replaceChildren();
  if(!dur||!T){bar.innerHTML='<div class="tl-empty">Abre un video para ver la línea de tiempo.</div>';updateTlTime();return;}
  const inner=document.createElement('div');inner.className='timelineInner';
  // Fit-to-width: a zoom 1 todo el video (editado) cabe en la barra. Zoom >1 lo agranda para detalle.
  const px=Math.round((bar.clientWidth||700)*tlZoom);
  inner.style.width=px+'px';
  const outX=o=>Math.max(0,Math.min(px,o/T*px));
  // Regla en tiempo de SALIDA (las marcas se dibujan solo en la parte visible: drawRuler)
  const ruler=document.createElement('div');ruler.className='tl-ruler';
  inner.append(ruler);
  // Clips como BLOQUES separados, cada uno con su rebanada de miniaturas
  const N=state.filmstrip?state.filmstrip.count:0, interval=(state.filmstrip&&state.filmstrip.interval)||(N?dur/N:0), bounds=clipOutBounds();
  clips.forEach((c,i)=>{
    const L=outX(bounds[i].outStart), R=outX(bounds[i].outEnd), W=Math.max(6,R-L-3);
    const block=document.createElement('div');block.className='tl-clip'+(i===selectedClipIdx?' selected':'')+(c.zoom?' haszoom':'')+(c.trans?' hastrans':'')+(c.join?' welded':'');
    block.style.left=L+'px';block.style.width=W+'px';block.dataset.i=i;
    if(c.join){const jm=document.createElement('div');jm.className='tl-joinmark';jm.textContent='🔗';jm.title='Unido al anterior (corte suavizado; lo borrado no vuelve)';block.append(jm);}
    block.title='Clip '+(i+1)+' · '+fmt(c.end-c.start)+(c.zoom?' · 🔍 zoom':'')+' · pica para seleccionar · Supr para borrar';
    if(c.zoom){const z=document.createElement('div');z.className='tl-zoombadge';z.textContent='🔍';block.append(z);}
    if(c.trans){const tb=document.createElement('div');tb.className='tl-transbadge';tb.textContent='🎬';tb.title='Transición de tema (fundido) al entrar a este clip';block.append(tb);}
    if(N){const row=document.createElement('div');row.className='tl-clipstrip';for(let k=1;k<=N;k++){const tk=(k-0.5)*interval;if(tk>=c.start&&tk<c.end){const img=document.createElement('img');img.loading='lazy';img.draggable=false;img.src='/api/strip?i='+k+stripV();row.append(img);}}block.append(row);}
    const hl=document.createElement('div');hl.className='tl-handle l';block.append(hl);
    const hr=document.createElement('div');hr.className='tl-handle r';block.append(hr);
    inner.append(block);
  });
  const head=document.createElement('div');head.className='tl-head';head.id='tlHead';inner.append(head);
  bar.append(inner); drawRuler(); positionHead(); updateTlTime(); drawSelection();
}
function drawRuler(){
  const bar=$('timeline'),inner=tlInner();if(!bar||!inner)return;const ruler=inner.querySelector('.tl-ruler');if(!ruler)return;
  const T=totalOut(),px=inner.offsetWidth;if(!T||!px)return;
  const nice=[1,2,5,10,15,30,60,120,300,600,900,1800,3600].find(n=>n>=T/(px/90))||7200;
  const v0=Math.max(0,(bar.scrollLeft-bar.clientWidth)/px*T),v1=Math.min(T,(bar.scrollLeft+2*bar.clientWidth)/px*T);
  const key=nice+'|'+Math.floor(v0/nice)+'|'+Math.ceil(v1/nice)+'|'+px;if(ruler.dataset.k===key)return;ruler.dataset.k=key;
  const frag=document.createDocumentFragment();
  for(let o=Math.floor(v0/nice)*nice;o<=v1+0.1;o+=nice){const tick=document.createElement('div');tick.className='tl-tick';tick.style.left=Math.max(0,Math.min(px,o/T*px))+'px';const lab=document.createElement('span');lab.textContent=fmt(o).replace(/^0:/,'');tick.append(lab);frag.append(tick);}
  ruler.replaceChildren(frag);
}
function frameStep(d){const v=$('video');if(!v)return;try{v.pause();v.currentTime=Math.max(0,(v.currentTime||0)+d);}catch{}positionHead();updateTlTime();}
// Vista previa de la animación del clip (simula el fade con un overlay sobre el reproductor).
// Usa la Web Animations API (más fiable que requestAnimationFrame, que se pausa si la pestaña no se ve).
let animHandle=null, animTick=null, animTimer=null;
function animColor(v){return (v&&v.toLowerCase().includes('blanc'))?'#ffffff':'#000000';}
function animDur(){return Math.max(0.3,Math.min(3,Number($('clipDur')?.value)||0.8));}
function stopAnimPreview(){const v=$('video'),ov=$('animOverlay');if(animHandle){try{animHandle.cancel();}catch{}animHandle=null;}if(animTimer){clearTimeout(animTimer);animTimer=null;}if(animTick&&v){v.removeEventListener('timeupdate',animTick);animTick=null;}if(ov){ov.style.opacity='0';ov.style.display='none';}}
function runOverlayFade(ov,from,to,d,onDone){
  ov.style.display='block';ov.style.opacity=String(to);
  animHandle=ov.animate([{opacity:from},{opacity:to}],{duration:d*1000,easing:'linear',fill:'forwards'});
  animHandle.onfinish=()=>{animHandle=null;if(onDone)onDone();};
  return animHandle;
}
function previewAnim(kind){
  const v=$('video'),ov=$('animOverlay');if(!v||!ov)return;
  if(!v.getAttribute('src')){notice('Abre un video primero para previsualizar.',true);return;}
  stopAnimPreview();
  const d=animDur();
  if(kind==='in'){
    const sel=$('clipIn').value;if(sel==='none'){notice('Elige una animación de entrada primero. (Entrada: Ninguna)');return;}
    ov.style.background=animColor(sel);
    try{v.currentTime=0;}catch{}
    v.play().catch(()=>{});
    runOverlayFade(ov,1,0,d,()=>{animTimer=setTimeout(()=>{try{v.pause();}catch{}ov.style.display='none';},700);});
    notice('▶ Previsualizando entrada (fade in). Así se verá el inicio del video.');
  } else {
    const sel=$('clipOut').value;if(sel==='none'){notice('Elige una animación de salida primero. (Salida: Ninguna)');return;}
    const total=tlDuration();if(!total){notice('El video aún no tiene duración.',true);return;}
    const st=Math.max(0,total-d);
    ov.style.background=animColor(sel);ov.style.opacity='0';ov.style.display='block';
    try{v.currentTime=Math.max(0,st-1.2);}catch{}
    v.play().catch(()=>{});
    animTick=()=>{const t=(v.currentTime||0)+(playerSourceOffset||0);if(t>=st){v.removeEventListener('timeupdate',animTick);animTick=null;runOverlayFade(ov,0,1,d,()=>{animTimer=setTimeout(()=>{try{v.pause();}catch{}ov.style.display='none';ov.style.opacity='0';},400);});}};
    v.addEventListener('timeupdate',animTick);
    notice('▶ Previsualizando salida (fade out). Reproduciendo hacia el final…');
  }
}
function buildTranscript(){
  const tv=$('transcriptView'); if(!tv) return;
  const fp=(state.transcript?.length||0)+'|'+(state.matches?.length||0);
  if(tv.dataset.fp===fp) return; tv.dataset.fp=fp;
  tv.replaceChildren();
  if(!state.transcript || !state.transcript.length){tv.textContent='Transcribe el video para ver aquí todo el texto.';return;}
  // Transcripción enorme (directos largos): no dibujar decenas de miles de palabras (congelaría la app).
  if(state.transcript.length>4000){ tv.textContent='Transcripción muy larga ('+state.transcript.length+' segmentos). El panel de texto se omite para no congelar la app; el corte de groserías y el resumen funcionan igual.'; return; }
  const ranges=(state.matches||[]).map(m=>[Number(m.start),Number(m.end)]);
  const inCut=t=>ranges.some(r=>t>=r[0]&&t<r[1]);
  const frag=document.createDocumentFragment();
  for(const seg of state.transcript){
    const s=Number(seg.start),e=Number(seg.end);const parts=String(seg.text||'').trim().split(/\s+/).filter(Boolean);
    if(!Number.isFinite(s)||!Number.isFinite(e)||!parts.length)continue;
    parts.forEach((w,i)=>{
      const at=s+(e-s)*i/parts.length;
      const mid=s+(e-s)*(i+0.5)/parts.length;
      const span=document.createElement('span');span.className='tword'+(inCut(mid)?' tcut':'');span.textContent=w+' ';span.dataset.at=at.toFixed(2);
      span.onclick=()=>{goStep(1);setTimeout(()=>{playAt(Number(span.dataset.at)).catch(err=>notice(err.message,true));},60);};
      frag.append(span);
    });
  }
  tv.append(frag);
}
function render() {
  const p=state.project;
  $('videoStatus').textContent=p? p.videoPath.split(/[\\/]/).at(-1):'Sin video';
  {const ps=$('projStatus');if(ps)ps.textContent=p?('Proyecto actual: '+p.videoPath.split(/[\\/]/).at(-1)):'Sin proyecto abierto.';}
  const videoKey=(p?.videoPath||'')+'|'+(p?.previewPath||'');
  if(p?.videoPath!==lastSourceVideo){lastSourceVideo=p?.videoPath||'';selected=new Set();selectedPauses=new Set();matchFingerprint='';selectionHydrated=false;}
  if(p?.videoPath!==clipsVideo){clipsVideo=p?.videoPath||'';selectedClipIdx=-1;clipUndo=[];stopEditView();lastSavedClips=null;loadHist();clips=null;loadClips();lastSavedClips=clips&&clips.length?encClips(clips):null;}
  if(!selectionHydrated){selectedPauses=new Set(state.selection?.selectedPauseIds||[]);selectionHydrated=true;}
  if(videoKey!==lastVideo){lastVideo=videoKey;playerSourceOffset=0;playerIsCutPreview=false;reviewClip=false;const unsupported=p&&!p.previewPath&&/\.(mpg|mpeg|mkv|avi)$/i.test(p.videoPath||'');if(unsupported){$('video').removeAttribute('src');$('playerEmpty').textContent='Preparando la vista previa de este formato… aparecerá en unos momentos.';}else{$('video').src=p?'/api/video?d='+Date.now():'';$('playerEmpty').textContent='Aquí podrás revisar el video y saltar a cada coincidencia.';}$('video').parentElement.classList.toggle('ready',!!p&&!unsupported);$('videoPath').value=p?.videoPath||'';}
  $('termCount').textContent=`${state.dictionary.filter(d=>d.enabled).length} activas`;
  $('matchCount').textContent=`${state.matches.length} coincidencias`;
  buildTranscript();
  // Al terminar "Quitar silencios", aplica los pedazos a conservar como clips (una vez).
  if(p && state.silenceScan && state.silenceScan.scannedAt && state.silenceScan.scannedAt!==silenceApplied && state.job.status==='done' && (Date.now()-state.silenceScan.scannedAt<90000)){
    silenceApplied=state.silenceScan.scannedAt;
    const keep=(state.silenceScan.keep||[]).map(c=>({start:+c.start,end:+c.end}));
    if(keep.length){ ensureClips(); pushUndo(); clips=keep; saveClips(); syncRemoved();
      const sc=state.silenceScan;
      const si=$('silInfo'); if(si) si.textContent=`−${Math.round(sc.saved)}s · ${sc.removed} silencios`;
      notice(`🤫 Quité ${sc.removed} silencio(s): el video pasó de ${Math.floor(sc.total/60)}:${String(Math.round(sc.total%60)).padStart(2,'0')} a ${Math.floor(sc.kept/60)}:${String(Math.round(sc.kept%60)).padStart(2,'0')}. Revisa y exporta (deja "Suavizar cortes" para que no se note). Ctrl+Z para deshacer.`);
    }
  }
  buildTimeline();
  buildScanResults();
  if(inBestof()) buildBestof();
  // Encadena: si se pidió best-of sin transcripción, al terminar la transcripción arranca el análisis solo.
  if(bestofPendingAnalyze && state.transcript && state.transcript.length && state.job.status==='done'){
    bestofPendingAnalyze=false;
    // pollJob(): sin esto la pantalla seguía creyendo "terminado" (de la transcripción), dejaba de preguntar el progreso y
    // no salía la barra del análisis, aunque sí estaba corriendo ("Espera a que termine el proceso actual" sin barra).
    const nube=(state.cloud&&state.cloud.engine)==='cloud';
    api('/api/bestof/analyze',{minutes:bestofPendingCount}).then(()=>{ notice(nube?'☁️ Transcrito. Ahora analizando los mejores momentos con la nube…':'⚙️ Transcrito. Ahora analizando los mejores momentos con IA (modelo pesado)…'); return pollJob(); }).catch(e=>notice(e.message,true));
  }
  // Auto-preparar el video al abrirlo (como CapCut): vista previa si el formato no se ve + miniaturas + onda.
  if(p && state.job.status!=='running'){
    const needPrev=!p.previewPath && /\.(mpg|mpeg|mkv|avi)$/i.test(p.videoPath||'');
    const needStrip=!state.filmstrip;
    if((needPrev||needStrip) && autoPrepKey!==p.videoPath){ autoPrepKey=p.videoPath; api('/api/project/prepare',{}).then(refresh).catch(()=>{}); }
  }
  const fp=state.matches.map(m=>m.id).join('|');
  if(fp!==matchFingerprint){selected=state.selection?new Set(state.selection.selectedIds):new Set(state.matches.filter(m=>m.note!=='Revisar contexto'&&!m.approximate).map(m=>m.id));matchFingerprint=fp;}
  const terms=$('terms');terms.replaceChildren();
  state.dictionary.forEach((entry,i)=>{const row=document.createElement('div');row.className='term';const cb=document.createElement('input');cb.type='checkbox';cb.checked=entry.enabled;cb.onchange=()=>entry.enabled=cb.checked;const text=document.createElement('div');text.className='termText';const strong=document.createElement('strong');strong.textContent=entry.term;const small=document.createElement('small');small.textContent=entry.note||'Palabra o frase';text.append(strong,small);const del=document.createElement('button');del.className='delete';del.textContent='×';del.title='Quitar término';del.onclick=()=>{state.dictionary.splice(i,1);render();};row.append(cb,text,del);terms.append(row);});
  const matches=$('matches');matches.replaceChildren();matches.classList.toggle('empty',!state.matches.length);
  if(!state.matches.length) matches.textContent='Las coincidencias aparecerán aquí después de transcribir o importar subtítulos.';
  else state.matches.forEach(m=>{const row=document.createElement('div');row.className='match';const cb=document.createElement('input');cb.type='checkbox';cb.checked=selected.has(m.id);cb.onchange=()=>{cb.checked?selected.add(m.id):selected.delete(m.id);persistSelection();};const body=document.createElement('div');body.className='matchBody';const title=document.createElement('div');title.className='matchTitle';title.textContent=m.term;const ctx=document.createElement('div');ctx.className='matchContext';ctx.textContent=m.context;body.append(title,ctx);if(m.note==='Revisar contexto'){const flag=document.createElement('span');flag.className='reviewFlag';flag.textContent='revisar';title.append(flag)}const when=document.createElement('span');when.className='matchTime';when.textContent=fmt(m.start);const play=document.createElement('button');play.className='play';play.textContent='▶';play.title='Escuchar en el video';play.onclick=()=>playAt(m.start).catch(e=>notice(e.message,true));
    const adjust=document.createElement('details');adjust.className='cutAdjust';const summary=document.createElement('summary');summary.textContent=(state.adjustments||{})[m.id]?'Corte ajustado':'Ajustar corte';const fields=document.createElement('div');fields.className='cutFields';const override=(state.adjustments||{})[m.id];const start=document.createElement('input');start.type='number';start.step='.01';start.min='0';start.value=(override?.start??m.start).toFixed(2);start.setAttribute('aria-label',`Inicio del corte de ${m.term}`);const end=document.createElement('input');end.type='number';end.step='.01';end.min='0';end.value=(override?.end??m.end).toFixed(2);end.setAttribute('aria-label',`Final del corte de ${m.term}`);const save=document.createElement('button');save.className='secondary';save.textContent='Guardar';save.onclick=safe(async()=>{await api('/api/cuts/adjust',{id:m.id,start:Number(start.value),end:Number(end.value)});notice('Corte ajustado. Escucha el salto antes de exportar.');});const reset=document.createElement('button');reset.className='secondary';reset.textContent='Restablecer';reset.onclick=safe(async()=>{await api('/api/cuts/adjust',{id:m.id,reset:true});notice('Corte automático restablecido.');});const preview=document.createElement('button');preview.className='secondary';preview.textContent='Escuchar salto';preview.onclick=safe(async()=>{const result=await api('/api/cuts/preview',{id:m.id});const video=$('video');playerIsCutPreview=true;video.parentElement.classList.add('ready');video.src=result.url;video.ontimeupdate=null;video.onloadedmetadata=()=>video.play().catch(()=>{});video.scrollIntoView({behavior:'smooth',block:'center'});notice('Vista previa del corte lista.');});fields.append(start,end,save,reset,preview);adjust.append(summary,fields);body.append(adjust);
    row.append(cb,body,when);if(m.approximate){const a=document.createElement('span');a.className='approx';a.textContent='revisar tiempo';a.title='Tiempo aproximado o inusual: escucha la palabra y ajusta el inicio y el final antes de seleccionarla.';row.append(a)}row.append(play);matches.append(row);});
  $('pauseCount').textContent=`${(state.pauses||[]).length} pausas`;
  const pauses=$('pauses');pauses.replaceChildren();pauses.classList.toggle('empty',!(state.pauses||[]).length);
  if(!(state.pauses||[]).length) pauses.textContent='Todavía no se ha analizado el audio o no hay pausas largas.';
  else state.pauses.forEach(pause=>{const row=document.createElement('div');row.className='match';const cb=document.createElement('input');cb.type='checkbox';cb.checked=selectedPauses.has(pause.id);cb.onchange=()=>{cb.checked?selectedPauses.add(pause.id):selectedPauses.delete(pause.id);persistSelection();};const body=document.createElement('div');body.className='matchBody';const title=document.createElement('div');title.className='matchTitle';title.textContent=`Pausa de ${pause.duration.toFixed(1)} s`;const ctx=document.createElement('div');ctx.className='matchContext';ctx.textContent=`Se quitarían ${(pause.end-pause.start).toFixed(1)} s del medio`;body.append(title,ctx);const time=document.createElement('span');time.className='matchTime';time.textContent=fmt(pause.start);const play=document.createElement('button');play.className='play';play.textContent='▶';play.onclick=()=>playAt(pause.start).catch(e=>notice(e.message,true));row.append(cb,body,time,play);pauses.append(row);});
  const manual=$('manualCuts');manual.replaceChildren();
  for(const cut of state.manualCuts||[]){const row=document.createElement('div');row.className='match';const body=document.createElement('div');body.className='matchBody';body.textContent=`${cut.label} · ${cut.start.toFixed(2)}–${cut.end.toFixed(2)} s`;const preview=document.createElement('button');preview.className='secondary';preview.textContent='Escuchar salto';preview.onclick=safe(async()=>{const result=await api('/api/cuts/preview',{id:cut.id});const video=$('video');playerIsCutPreview=true;video.parentElement.classList.add('ready');video.src=result.url;video.ontimeupdate=null;video.onloadedmetadata=()=>video.play().catch(()=>{});video.scrollIntoView({behavior:'smooth',block:'center'});notice('Vista previa del corte manual lista.');});const remove=document.createElement('button');remove.className='delete';remove.textContent='×';remove.title='Eliminar corte manual';remove.onclick=safe(async()=>{await api('/api/cuts/manual/delete',{id:cut.id});notice('Corte manual eliminado.');});row.append(body,preview,remove);manual.append(row);}
  $('shortCount').textContent=`${state.shorts.length} propuestas`;
  const shortList=$('shorts'); shortList.replaceChildren(); shortList.classList.toggle('empty',!state.shorts.length);
  if(!state.shorts.length) shortList.textContent='Transcribe el video para generar propuestas.';
  else state.shorts.forEach(s=>{const row=document.createElement('div');row.className='shortItem';const top=document.createElement('div');top.className='shortTop';const title=document.createElement('strong');title.textContent=`#${s.rank} · ${fmt(s.start)}–${fmt(s.end)} · ${Math.round(s.end-s.start)} s`;const score=document.createElement('span');score.className='shortScore';score.textContent=(s.method&&s.method.startsWith('nube'))?`☁️ IA ${s.editorialScore}/100`:(s.method==='modelo local'?`Editorial ${s.editorialScore}/100`:`Ritmo ${s.score}/100`);score.title=(s.method&&s.method.startsWith('nube'))?('Elegido por la nube ('+s.method.slice(5)+'); no predice vistas'):'Evaluación local; no predice vistas';top.append(title,score);if(s.gscore){const g=document.createElement('span');g.className='shortScore hookScore';g.textContent='🎣 gancho '+s.gscore+'/10';g.title='Qué tan fuerte agarra los primeros 3 segundos (la IA). Ordena los Shorts por el gancho más fuerte.';top.append(g);}const quote=document.createElement('p');quote.textContent=s.opening+'…';const reason=document.createElement('small');reason.textContent=s.reason;const buttons=document.createElement('div');buttons.className='shortActions';const preview=document.createElement('button');preview.className='secondary';preview.textContent='Ver clip completo';preview.onclick=()=>playAt(s.start,s.end-s.start).catch(e=>notice(e.message,true));const renderButton=document.createElement('button');renderButton.className='primary';renderButton.textContent='Crear Short vertical';renderButton.disabled=state.job.status==='running';renderButton.onclick=safe(async()=>{if(typeof visionBeforeRender==='function')await visionBeforeRender(s);await api('/api/shorts/render',{id:s.id});notice('Creando Short con subtítulos. Aparecerá en Archivos creados.');});const queueButton=document.createElement('button');queueButton.className='secondary';queueButton.type='button';queueButton.textContent='➕ A la cola';queueButton.title='Agregar este Short a la cola de exports';queueButton.onclick=safe(async()=>{if(typeof window.emmQueueShort!=='function')throw Error('Recarga la página para usar la cola.');await window.emmQueueShort(s);});buttons.append(preview,renderButton,queueButton);row.append(top,quote,reason,buttons);if(typeof attachShotEditor==='function')attachShotEditor(s,row,buttons);shortList.append(row);});
  Array.from(shortList.querySelectorAll('.shortItem')).forEach((row,i)=>{const s=state.shorts[i];const editor=document.createElement('div');editor.className='hookEditor';const field=document.createElement('input');field.type='text';field.maxLength=40;field.placeholder='Gancho arriba del video (opcional)';field.value=s.hook||'';field.setAttribute('aria-label',`Gancho del Short ${s.rank}`);const save=document.createElement('button');save.className='secondary';save.textContent='Guardar gancho';save.onclick=safe(async()=>{await api('/api/shorts/hook',{id:s.id,hook:field.value});notice('Gancho guardado para el Short '+s.rank+'.');});editor.append(field,save);row.insertBefore(editor,row.querySelector('.shortActions'));addMetaEditor(row,s);addCaptionEditor(row,s);addShortControls(row,s);});
  $('ffmpegPath').value=state.config.ffmpeg||'';$('ffprobePath').value=state.config.ffprobe||'';$('whisperPath').value=state.config.whisper||'';$('modelPath').value=state.config.model||'';$('brandHandle').value=state.config.brandHandle||'';$('brandMark').value=state.config.brandMark||'';
  const ready=state.readiness;$('engineStatus').textContent=`Versión ${state.version||'?'} · FFmpeg: ${ready.ffmpeg?'listo':'falta'} · FFprobe: ${ready.ffprobe?'listo':'falta'} · Whisper: ${ready.whisper?(ready.whisperGpu?'GPU ⚡':'CPU'):'falta'} · Modelo: ${ready.model?ready.model.split(/[\\/]/).at(-1):'falta'}`;
  const qsel=$('exportQuality');if(qsel && !qsel.dataset.filled && (state.qualities||[]).length){for(const q of state.qualities){const o=document.createElement('option');o.value=q.id;o.textContent=q.label;qsel.append(o);}qsel.dataset.filled='1';}
  ['introTpl','outroTpl'].forEach(id=>{const sel=$(id);if(sel && !sel.dataset.filled && (state.brandTemplates||[]).length){for(const t of state.brandTemplates){const o=document.createElement('option');o.value=t.id;o.textContent=t.label;sel.append(o);}sel.value='none';sel.dataset.filled='1';}});
  ['clipIn','clipOut'].forEach(id=>{const sel=$(id);if(sel && !sel.dataset.filled && (state.clipFx||[]).length){for(const [v,l] of state.clipFx){const o=document.createElement('option');o.value=v;o.textContent=l;sel.append(o);}sel.value='none';sel.dataset.filled='1';}});
  try{syncShortsEngine();}catch{}
  const av=$('auVoice'),avWrap=$('auVoiceWrap'),gd=$('getDf');
  if(av){av.disabled=!state.dfReady;if(!state.dfReady)av.checked=false;}
  if(avWrap)avWrap.classList.toggle('disabled',!state.dfReady);
  if(gd)gd.hidden=!!state.dfReady;
  if(p&&p.tsJumps&&window._tsWarned!==p.videoPath){window._tsWarned=p.videoPath;notice('⚠️ Este directo tiene '+p.tsJumps+' salto(s) en sus marcas de tiempo (¿se reconectó la transmisión?). Revisa con “Vista de la edición” que los cortes caigan donde quieres antes de exportar.',true);}
  const rb=$('readyBar');const miss=[];if(!ready.ffmpeg)miss.push('FFmpeg');if(!ready.whisper)miss.push('Whisper');if(!ready.model)miss.push('modelo de voz');rb.hidden=false;if(miss.length){rb.className='readyBar warn';rb.textContent='⚠️ Falta configurar: '+miss.join(', ')+'. Ábrelo en “⚙️ Configuración” (panel izquierdo, abajo).';}else{rb.className='readyBar ok';rb.textContent=p?'✅ Todo listo. Transcribe el video y busca tus momentos.':'✅ Todo listo. Abre un video para empezar.';if(window._rbShown){rb.hidden=true;}else if(!window._rbTimer){window._rbTimer=setTimeout(()=>{window._rbShown=true;rb.hidden=true;},6000);}}
  const j=state.job;$('exportInfo').textContent=j.status==='running'?j.message:j.status==='done'?j.message:'';
  const running=j.status==='running';
  $('jobBar').hidden=!running;
  if(running){const pct=Math.max(0,Math.min(100,j.percent||0));$('jobFill').style.width=(pct||4)+'%';$('jobFill').classList.toggle('indeterminate',pct===0);$('jobPct').textContent=pct===0?'…':(pct<10?pct.toFixed(1):Math.round(pct))+'%';$('jobLabel').textContent=(j.message||'Procesando…')+(j.done&&pct<99?' · '+j.done:'')+(j.eta>=60&&pct<99?` · faltan ~${j.eta>=5400?(j.eta/3600).toFixed(1)+' h':Math.round(j.eta/60)+' min'}`:'');$('cancelJob').disabled=!!j.cancelRequested;$('cancelJob').textContent=j.cancelRequested?'Cancelando…':'Cancelar';}
  const exported=$('exportedFiles');exported.replaceChildren();if(state.exports.length){const label=document.createElement('strong');label.textContent='Archivos creados';exported.append(label);for(const file of state.exports){const rowf=document.createElement('div');rowf.className='exportRow';const link=document.createElement('a');link.href='/api/export-file?name='+encodeURIComponent(file.name);link.target='_blank';link.rel='noopener';link.textContent=file.name;link.className='exportName';const dl=document.createElement('button');dl.className='copyBtn';dl.textContent='💾 Guardar como…';dl.type='button';dl.onclick=async()=>{try{dl.disabled=true;notice('Elige dónde guardar en el explorador de Windows…');const r=await api('/api/save-as',{name:file.name});if(r.cancelled){notice('Guardado cancelado.');}else{notice('✅ Guardado en: '+r.path);}}catch(e){notice(e.message,true);}finally{dl.disabled=false;}};rowf.append(link,dl);exported.append(rowf);}}
  if(j.status==='error'&&j.message!==lastJob){notice(j.message,true);lastJob=j.message}else if((j.status==='done'||j.status==='cancelled')&&j.message!==lastJob){notice(j.message);lastJob=j.message}
  $('transcribe').disabled=!p||j.status==='running';$('analyzePauses').disabled=!p||j.status==='running';$('export').disabled=!p||j.status==='running';$('makePreview').disabled=!p||j.status==='running';$('suggestShorts').disabled=!p||!state.transcript.length||j.status==='running';$('renderAllShorts').disabled=!state.shorts.length||j.status==='running';
}
function safe(handler){return async()=>{try{await handler();await refresh();}catch(e){notice(e.message,true)}}}
$('newProject').onclick=safe(async()=>{if(!confirm('¿Empezar un proyecto nuevo? Se quita el video y los clips actuales (los archivos ya exportados se conservan).'))return;try{Object.keys(localStorage).filter(k=>k.startsWith('eirl_clips_')).forEach(k=>localStorage.removeItem(k));}catch{}clips=null;await api('/api/project/clear',{});goStep(1);notice('Nuevo proyecto. Abre un video para empezar.');});
$('pickVideo').onclick=safe(async()=>{notice('Elige el video en el explorador de Windows…');const r=await api('/api/pick-video',{});if(r.cancelled){notice('Abrir cancelado.');return;}$('videoPath').value=r.path;await api('/api/project/open',{path:r.path});notice('Video abierto. Ahora pulsa “Transcribir video”.');});
$('openVideo').onclick=safe(async()=>{await api('/api/project/open',{path:$('videoPath').value});notice('Video abierto. Ya puedes transcribirlo.');});
$('videoFile').onchange=safe(async()=>{const f=$('videoFile').files[0];if(!f)return;notice('Copiando video a la app…');await upload('/api/project/upload',f);notice('Video listo.');});
$('transcriptFile').onchange=safe(async()=>{const f=$('transcriptFile').files[0];if(!f)return;await upload('/api/transcript/upload',f);selected=new Set();notice('Transcripción importada. Revisa los tiempos de los cortes.');});
$('transcribe').onclick=safe(async()=>{await api('/api/transcribe',{});notice('Transcripción iniciada. Puede tardar varios minutos.');});
$('analyzePauses').onclick=safe(async()=>{selectedPauses=new Set();await api('/api/pauses/analyze',{});notice('Analizando silencios del audio.');});
$('makePreview').onclick=safe(async()=>{await api('/api/preview',{});notice('Creando vista previa. Puedes esperar a que termine mientras la app sigue abierta.');});
$('grabFrame').onclick=safe(async()=>{let at;try{at=sourcePlayerTime();}catch(e){throw Error('Mueve el reproductor al momento que quieras (video original o un fragmento sin cortar).');}const r=await api('/api/frame',{at});notice('📸 Frame guardado: '+r.name+'. En el paso 4 → Archivos creados puedes abrirlo o Guardar como.');});
// Zoom de la línea del tiempo: botones +/−, Ctrl+rueda (sobre el punto del ratón), teclas +/− y "Ajustar".
// Máximo ~240 px por segundo (para recortar fino) sin pasar de 4 millones de px de ancho (directos de 6 h).
function tlMaxZoom(){const bar=$('timeline');return TL?TL.maxTlZoom(totalOut(),(bar&&bar.clientWidth)||700):40;}
function tlHeadPx(){const bar=$('timeline'),head=$('tlHead');if(!bar||!head)return null;const x=parseFloat(head.style.left)||0;const rel=x-bar.scrollLeft;return rel>=0&&rel<=bar.clientWidth?rel:null;}
function setTlZoom(z,anchorPx){const bar=$('timeline');if(!bar)return;z=Math.max(1,Math.min(tlMaxZoom(),z));if(Math.abs(z-tlZoom)<1e-6)return;
  const inner=tlInner();const oldW=inner?inner.offsetWidth:0,oldScroll=bar.scrollLeft;
  if(anchorPx==null){const h=tlHeadPx();anchorPx=h!=null?h:bar.clientWidth/2;}
  tlZoom=z;buildTimeline();const ni=tlInner();
  if(ni&&oldW)bar.scrollLeft=TL?TL.anchoredScroll(oldScroll,anchorPx,oldW,ni.offsetWidth):(oldScroll+anchorPx)/oldW*ni.offsetWidth-anchorPx;
  drawRuler();const zl=$('tlZoomLevel');if(zl)zl.textContent=tlZoom<1.05?'':Math.round(tlZoom*10)/10+'×';}
$('tlZoomIn').onclick=()=>setTlZoom(tlZoom*1.6);
$('tlZoomOut').onclick=()=>setTlZoom(tlZoom/1.6);
if($('tlZoomFit'))$('tlZoomFit').onclick=()=>setTlZoom(1,0);
(function(){const bar=$('timeline');if(!bar)return;
  bar.addEventListener('wheel',e=>{
    if(e.ctrlKey||e.metaKey){e.preventDefault();const r=bar.getBoundingClientRect();setTlZoom(tlZoom*Math.exp(-Math.max(-300,Math.min(300,e.deltaY))*0.0022),e.clientX-r.left);return;}
    if(tlZoom>1&&Math.abs(e.deltaY)>Math.abs(e.deltaX)){e.preventDefault();bar.scrollLeft+=e.deltaY;}
  },{passive:false});
  let pend=false;bar.addEventListener('scroll',()=>{if(pend)return;pend=true;requestAnimationFrame(()=>{pend=false;drawRuler();});});
})();
$('tlBackF').onclick=()=>frameStep(-1/30);
$('tlFwdF').onclick=()=>frameStep(1/30);
$('tlBack1s').onclick=()=>frameStep(-1);
$('tlFwd1s').onclick=()=>frameStep(1);
$('tlPlay').onclick=()=>{const v=$('video');if(!v)return;if(shuttleTimer){setShuttle(0);return;}if(v.paused){v.playbackRate=1;showRate('');v.play().catch(()=>{});}else v.pause();};
$('tlLoadStrip').onclick=safe(async()=>{if(!state.project)throw Error('Abre un video primero.');await api('/api/filmstrip',{});notice('🎞️ Generando miniaturas en segundo plano… aparecen solas, puedes seguir trabajando.');});
// Interacciones de clips: arrastrar el cuerpo = MOVER/reordenar · arrastrar el borde = RECORTAR (trim) · clic = seleccionar+ir · regla = scrub.
let dragMode=null, trimState=null, moveState=null;
function edgeHit(block,clientX){const r=block.getBoundingClientRect();if(clientX-r.left<=9)return 'L';if(r.right-clientX<=9)return 'R';return null;}
function doTrim(clientX){const t=trimState;if(!t)return;const c=clips[t.idx];if(!c)return;const secPerPx=(t.totStart||0)/(t.pxStart||1);const want=t.startVal+(clientX-t.startX)*secPerPx;
  if(TL){ // no se encima con el clip vecino de la fuente (no duplica video), mínimo 0.2 s, imán al cabezal (8 px)
    const r=TL.trimClip(clips,t.idx,t.side,want,{dur:tlDuration(),minLen:0.2,limits:t.limits,snapPoints:t.snap,snapTol:8*secPerPx});
    if(r){c.start=r.clips[t.idx].start;c.end=r.clips[t.idx].end;t.snapped=r.snapped!=null;}
  } else if(t.side==='R')c.end=Math.max(c.start+0.3,Math.min(tlDuration(),want));
  else c.start=Math.max(0,Math.min(c.end-0.3,want));
  const info=$('tlCutInfo');if(info)info.textContent='✂️ '+(TL?TL.fmtTC(c.end-c.start,true):fmt(c.end-c.start))+(t.snapped?' · 🧲 al cabezal':'');
  const now=performance.now();if(now-(t.last||0)>70){t.last=now;buildTimeline();}}
function commitTrim(){const c=clips[trimState.idx];pushUndo('recortar clip');saveClips();syncRemoved();buildTimeline();if(c)notice('✂️ Clip recortado a '+fmt(c.end-c.start)+'. (Ctrl+Z para deshacer)');}
function moveClipTo(fromIdx,targetOut){const b=clipOutBounds();let ins=b.findIndex(x=>targetOut<(x.outStart+x.outEnd)/2);if(ins<0)ins=clips.length;
  pushUndo();const[clip]=clips.splice(fromIdx,1);if(ins>fromIdx)ins--;ins=Math.max(0,Math.min(clips.length,ins));clips.splice(ins,0,clip);
  saveClips();selectedClipIdx=ins;syncRemoved();buildTimeline();notice('↔ Clip movido al lugar '+(ins+1)+'.');}
(function(){const bar=$('timeline');if(!bar)return;
  let marquee=null;
  bar.addEventListener('mousedown',e=>{
    reviewClip=false; // interactuar con la timeline = estoy editando → reactiva el salto de huecos al reproducir
    if(e.target.closest('.tl-cutx'))return;
    if(e.target.closest('.tl-ruler')){ dragMode='scrub'; tlDrag=true; tlSeekFromX(e.clientX); e.preventDefault(); return; }
    const block=e.target.closest('.tl-clip');
    if(block&&clips&&clips.length){
      const idx=+block.dataset.i;
      // Ctrl/⌘/Shift + clic = agregar/quitar de la selección múltiple (para Unir o borrar varios)
      if(e.ctrlKey||e.metaKey||e.shiftKey){ if(multiSel.has(idx))multiSel.delete(idx); else multiSel.add(idx); if(multiSel.size)selectedClipIdx=-1; drawSelection(); updateCutButtons&&updateCutButtons(); e.preventDefault(); return; }
      if(!multiSel.has(idx)){ multiSel.clear(); selectedClipIdx=idx; } drawSelection();
      const edge=edgeHit(block,e.clientX);
      if(edge){ dragMode='trim'; const hv=$('video'); trimState={idx,side:edge,startX:e.clientX,startVal:edge==='L'?clips[idx].start:clips[idx].end,pxStart:tlInner().offsetWidth,totStart:totalOut(),last:0,limits:TL?TL.trimLimits(clips,idx,tlDuration()):null,snap:hv?[(hv.currentTime||0)+(playerSourceOffset||0)]:[]}; e.preventDefault(); return; }
      // cuerpo del clip → clic = seleccionar (sin mover la barra) · arrastrar = MOVER/reordenar el clip
      dragMode='pending'; moveState={idx,startX:e.clientX,moved:false}; e.preventDefault(); return;
    }
    // espacio vacío (arriba/abajo de los clips) → marquee de selección
    dragMode='marqueePending'; marquee={x0:e.clientX,x1:e.clientX,moved:false}; e.preventDefault();
  });
  window.addEventListener('mousemove',e=>{
    if(dragMode==='scrub'){ tlSeekFromX(e.clientX); return; }
    if(dragMode==='trim'){ doTrim(e.clientX); return; }
    if(dragMode==='pending'&&moveState){ if(Math.abs(e.clientX-moveState.startX)>8){dragMode='move';moveState.moved=true;const bl=tlInner()&&tlInner().querySelector('.tl-clip[data-i="'+moveState.idx+'"]');if(bl)bl.classList.add('moving');} return; }
    if((dragMode==='marqueePending'||dragMode==='marquee')&&marquee){ marquee.x1=e.clientX; if(Math.abs(marquee.x1-marquee.x0)>5){dragMode='marquee';marquee.moved=true;drawMarquee(marquee.x0,marquee.x1);} }
  });
  window.addEventListener('mouseup',e=>{
    if(dragMode==='trim'){ commitTrim(); }
    else if(dragMode==='move'&&moveState){ moveClipTo(moveState.idx,tlOutFromX(e.clientX)); }
    else if(dragMode==='scrub'){ scrubEndAt(e.clientX); }   // seek preciso + ocultar la miniatura
    // 'pending' (clic en clip sin arrastrar) = solo seleccionar (ya hecho en mousedown); NO mueve la barra
    else if(dragMode==='marquee'&&marquee){ clearMarquee(); selectClipsInRange(marquee.x0,marquee.x1); }
    else if(dragMode==='marqueePending'&&marquee){ multiSel.clear(); selectedClipIdx=-1; drawSelection(); }
    dragMode=null; trimState=null; moveState=null; marquee=null; tlDrag=false;
  });
})();
$('video').addEventListener('timeupdate',()=>{editedPlaybackTick();positionHead();updateTlTime();});
// La línea de tiempo necesita la DURACIÓN del video; con vistas previas (.mpg) la duración llega DESPUÉS del primer render.
// Al conocerse la duración (o cambiar), se fuerza a redibujar la timeline (si no, se queda vacía aunque el video ya cargó).
['loadedmetadata','durationchange','canplay'].forEach(ev=>$('video').addEventListener(ev,()=>{try{const tl=$('timeline');if(tl)tl.dataset.fp='';ensureClips();buildTimeline();updateTlTime();}catch{}}));
// Reconstruye la timeline cuando cambia su ancho (fit-to-width): al mostrarse o al redimensionar la ventana.
(function(){const bar=$('timeline');if(!bar||!window.ResizeObserver)return;let lastW=0;const ro=new ResizeObserver(()=>{const w=bar.clientWidth;if(w>0&&Math.abs(w-lastW)>8){lastW=w;bar.dataset.fp='';buildTimeline();}});ro.observe(bar);})();
// ---- Cortes visuales en la timeline ----
$('tlSplit').onclick=()=>splitAtPlayhead();
$('tlDelSel').onclick=()=>deleteSelectedClip();
$('tlMerge').onclick=()=>mergeClips();
$('tlZoomClip').onclick=()=>toggleZoom();
$('tlZoomAuto').onclick=safe(suggestZooms);
$('tlTopics').onclick=safe(suggestTransitions);
$('tlUndo').onclick=()=>undoClip();
$('tlResetFull').onclick=safe(resetToFullVideo);
$('tlClearSel').onclick=()=>{selectedClipIdx=-1;drawSelection();notice('Clip deseleccionado.');};
$('tlGoCut').onclick=()=>{goStep(4);const c=document.querySelector('input[name="censorMode"][value="cut"]');if(c){c.checked=true;c.dispatchEvent(new Event('change',{bubbles:true}));}notice('Modo “Cortar” elegido: al Exportar MP4 se quitan los clips borrados y el video se une solo.');};
window.addEventListener('keydown',e=>{
  const step1=!document.querySelector('.step[data-step="1"]').hidden;
  if(!step1)return;
  const t=e.target,tag=(t&&t.tagName||'').toLowerCase();
  if(tag==='input'||tag==='textarea'||tag==='select'||(t&&t.isContentEditable))return;
  const k=e.key.toLowerCase(), ctrl=e.ctrlKey||e.metaKey;
  if(e.altKey)return;
  if((k==='d'||k==='s')&&!ctrl){e.preventDefault();splitAtPlayhead();return;}
  if(ctrl&&k==='z'){e.preventDefault();if(e.shiftKey)redoClip();else undoClip();return;}
  if(ctrl&&k==='y'){e.preventDefault();redoClip();return;}
  if(ctrl)return; // no robar Ctrl+C, Ctrl+R, etc.
  if(k==='j'||k==='k'||k==='l'){e.preventDefault();shuttleKey(k);return;}
  if(e.key==='+'||e.key==='='||e.code==='NumpadAdd'){e.preventDefault();setTlZoom(tlZoom*1.6);return;}
  if(e.key==='-'||e.key==='_'||e.code==='NumpadSubtract'){e.preventDefault();setTlZoom(tlZoom/1.6);return;}
  if(e.key==='Escape'&&editView&&!($('reqModal')&&!$('reqModal').hidden)){e.preventDefault();/* con Requisitos abierto, Esc solo cierra Requisitos */stopEditView('Saliste de la vista de la edición.');return;}
  if(k==='z'&&!e.ctrlKey&&!e.metaKey){e.preventDefault();toggleZoom();return;}
  if((e.key==='['||e.key===']')&&clips&&selectedClipIdx>=0){e.preventDefault();const to=selectedClipIdx+(e.key==='['?-1:1);if(to>=0&&to<clips.length){pushUndo();const[c]=clips.splice(selectedClipIdx,1);clips.splice(to,0,c);saveClips();selectedClipIdx=to;syncRemoved();buildTimeline();notice('↔ Clip movido al lugar '+(to+1)+'.');}return;}
  if(e.key==='Delete'||e.key==='Backspace'){
    e.preventDefault();
    deleteSelectedClip();
    return;
  }
  if(e.key==='ArrowLeft'){e.preventDefault();frameStep(e.shiftKey?-1:-1/30);return;}
  if(e.key==='ArrowRight'){e.preventDefault();frameStep(e.shiftKey?1:1/30);return;}
  if(e.key===' '){e.preventDefault();$('tlPlay').click();return;}
});
// ===== J / K / L (reproducción tipo editor profesional) =====
// L = adelante (cada toque: 1×, 2×, 4×, 8×) · K = pausa · J = atrás (el navegador no reproduce hacia atrás: se
// simula saltando hacia atrás a esa velocidad, sin audio).
let shuttleRate=0, shuttleTimer=null;
function showRate(txt){const el=$('tlRate');if(el){el.textContent=txt;el.hidden=!txt;}}
function currentShuttle(){const v=$('video');if(shuttleTimer)return shuttleRate;if(v&&!v.paused)return v.playbackRate||1;return 0;}
function setShuttle(rate){const v=$('video');if(!v||!v.getAttribute('src'))return;clearInterval(shuttleTimer);shuttleTimer=null;shuttleRate=rate;
  if(!rate){v.pause();v.playbackRate=1;showRate('');return;}
  if(rate>0){v.playbackRate=rate;v.play().catch(()=>{});showRate(rate===1?'':'▶▶ '+rate+'×');return;}
  v.pause();v.playbackRate=1;showRate('◀◀ '+(-rate)+'×');let last=performance.now();
  shuttleTimer=setInterval(()=>{const now=performance.now(),dt=(now-last)/1000;last=now;const t=Math.max(0,(v.currentTime||0)+rate*dt);try{v.currentTime=t;}catch{}positionHead();updateTlTime();if(t<=0)setShuttle(0);},120);}
function shuttleKey(k){const action=k==='j'?'shuttleBack':k==='k'?'shuttleStop':'shuttleFwd';const cur=currentShuttle();setShuttle(TL?TL.shuttle(cur,action):(action==='shuttleStop'?0:action==='shuttleFwd'?Math.min(8,cur>0?cur*2:1):-1));}
$('video').addEventListener('pause',()=>{if(!shuttleTimer){shuttleRate=0;showRate('');const v=$('video');if(v&&v.playbackRate!==1)v.playbackRate=1;}}); // si no, al dar play con los controles seguía a 2×/4× sin indicador
// ===== Vista de la edición: reproduce como quedará, sin exportar =====
// Salta lo que se quita (clips borrados, silencios quitados, cortes) siguiendo el ORDEN de los clips, y deja en
// silencio las groserías que se van a silenciar. Mismas reglas que el export (TimelineCore.editPlan).
let editView=null;
function currentEditPlan(){const mode=(document.querySelector('input[name="censorMode"]:checked')||{}).value==='cut'?'cut':'mute';
  return TL.editPlan({edited:clipsEdited(),clips:ensureClips(),dur:tlDuration(),mode,matches:state.matches||[],selectedIds:[...selected],adjustments:state.adjustments||{},pauses:state.pauses||[],selectedPauseIds:[...selectedPauses],manualCuts:state.manualCuts||[],censorAll:!!$('exCensor')?.checked});}
function editViewTick(){const ev=editView,v=$('video');if(!ev||!v)return;
  const t=v.currentTime||0;const st=TL.previewStep(ev.plan.clips,ev.idx,t,0.035);
  if(st.end){v.pause();stopEditView('🏁 Terminó la vista de la edición.');return;}
  if(st.seek!=null){const now=performance.now();if(now-ev.lastSeek>150){ev.lastSeek=now;try{v.currentTime=st.seek+0.001;}catch{}}}
  ev.idx=st.idx;const m=ev.wasMuted||TL.inRanges(ev.plan.mute,t);if(v.muted!==m)v.muted=m;
  ev.schedule();}
function startEditView(){
  if(!TL)return notice('Actualiza la app: falta un archivo de la línea del tiempo.',true);
  const v=$('video');if(!v||!v.getAttribute('src')||!tlDuration())return notice('Abre un video primero.',true);
  if(playerSourceOffset){const unsupported=!state.project?.previewPath&&/\.(mpg|mpeg|mkv|avi)$/i.test(state.project?.videoPath||'');if(unsupported)return notice('Para la vista de la edición crea primero la “vista previa MP4” (este formato no se reproduce completo en el navegador).',true);
    playerSourceOffset=0;v.src='/api/video?d='+Date.now();v.addEventListener('loadedmetadata',()=>startEditView(),{once:true});return;}
  stopEditView();
  const plan=currentEditPlan();if(!plan.clips.length)return notice('No hay nada que reproducir.',true);
  reviewClip=false;v.ontimeupdate=null;clearInterval(shuttleTimer);shuttleTimer=null;v.playbackRate=1;showRate('');
  const ev={plan,idx:-1,lastSeek:0,wasMuted:v.muted,stopped:false};
  // Un solo tick pendiente a la vez: antes cada play agregaba otra cadena de callbacks (se duplicaban al pausar/reanudar).
  ev.cancel=()=>{if(ev.h==null)return;try{if(ev.hk==='r'){if(v.cancelVideoFrameCallback)v.cancelVideoFrameCallback(ev.h);}else clearTimeout(ev.h);}catch{}ev.h=null;};
  ev.schedule=()=>{if(ev.stopped)return;ev.cancel();if(v.requestVideoFrameCallback&&!v.paused){ev.hk='r';ev.h=v.requestVideoFrameCallback(()=>{ev.h=null;editViewTick();});}else{ev.hk='t';ev.h=setTimeout(()=>{ev.h=null;editViewTick();},30);}};
  editView=ev;
  const first=TL.previewStep(plan.clips,-1,v.currentTime||0,0.035);
  if(first.end){ev.idx=0;try{v.currentTime=plan.clips[0].start;}catch{}}else{ev.idx=first.idx;if(first.seek!=null)try{v.currentTime=first.seek;}catch{}}
  v.play().catch(()=>{});ev.schedule();
  const nm=plan.mute.length,dur=fmt(TL.totalOut(plan.clips));
  const txt=plan.mode==='mute'?('Vista de la edición · modo Silenciar: video completo'+(nm?' con '+nm+' grosería'+(nm>1?'s':'')+' en silencio':' (no hay groserías marcadas)'))
    :('Vista de la edición · dura '+dur+(plan.skipped?' · se salta'+(plan.skipped>1?'n ':' ')+plan.skipped+' parte'+(plan.skipped>1?'s':'')+' quitada'+(plan.skipped>1?'s':''):'')+(nm?' · '+nm+' grosería'+(nm>1?'s':'')+' en silencio':''));
  const b=$('editViewBadge');if(b){b.textContent='👁️ '+txt+' · Esc para salir';b.hidden=false;}
  const btn=$('tlEditView');if(btn){btn.textContent='⏹ Salir de la vista';btn.classList.add('active');}
  notice('👁️ '+txt+'. Así quedará al exportar.');}
function stopEditView(msg){const ev=editView;if(!ev)return;ev.stopped=true;editView=null;const v=$('video');
  if(ev.cancel)ev.cancel();
  if(v)v.muted=ev.wasMuted;const b=$('editViewBadge');if(b)b.hidden=true;
  const btn=$('tlEditView');if(btn){btn.textContent='👁️ Vista de la edición';btn.classList.remove('active');}
  if(msg)notice(msg);}
if($('tlEditView'))$('tlEditView').onclick=()=>{if(editView)stopEditView('Saliste de la vista de la edición.');else startEditView();};
$('video').addEventListener('play',()=>{if(editView)editView.schedule();});
// al pausar (o terminar) el callback de cuadro ya no llega: se pasa a revisar con temporizador para no quedarse trabado
['pause','ended'].forEach(n=>$('video').addEventListener(n,()=>{if(editView)editView.schedule();}));
if($('tlRedo'))$('tlRedo').onclick=()=>redoClip();
$('getDf').onclick=async()=>{const b=$('getDf');try{b.disabled=true;b.textContent='Descargando… (25 MB)';await api('/api/download-df',{});notice('✅ Voz Estudio activada. Marca “Realzar voz · Estudio” en el panel de audio.');await refresh();const av=$('auVoice');if(av)av.checked=true;}catch(e){notice('No se pudo activar: '+e.message,true);}finally{b.disabled=false;b.textContent='⬇️ Activar voz Estudio (25 MB)';}};
$('auOff').onclick=()=>{['auDenoise','auCompress','auNormalize','auVoice'].forEach(id=>{const el=$(id);if(el)el.checked=false;});notice('Audio sin procesar: saldrá igual que el original (con las groserías silenciadas).');};
$('animPreviewIn').onclick=()=>previewAnim('in');
$('animPreviewOut').onclick=()=>previewAnim('out');
$('themeToggle').onclick=toggleTheme; applyThemeIcon();
// ====== RESUMEN DEL DIRECTO (sección aparte) ======
let bestofItems=null, bestofScannedAt=0, bestofPendingAnalyze=false, bestofPendingCount=12;
function inBestof(){return document.body.classList.contains('bestof-mode');}
function switchMode(mode){
  const bestof = mode==='bestof', research = mode==='research';
  document.body.classList.toggle('bestof-mode', bestof);
  document.body.classList.toggle('research-mode', research);
  const sec=$('bestofSection'); if(sec) sec.hidden=!bestof;
  const rsec=$('researchSection'); if(rsec) rsec.hidden=!research;
  // Panel izquierdo: el modo activo se marca (clic otra vez = regresar al editor).
  const btn=$('modeToggle'); if(btn) btn.classList.toggle('active', bestof);
  const rbtn=$('researchToggle'); if(rbtn) rbtn.classList.toggle('active', research);
  try{ localStorage.setItem('eirl_mode', mode); }catch{}
  if(bestof) buildBestof();
  if(research && typeof openResearch==='function') openResearch();
  window.scrollTo(0,0);
}
function bfmt(s){return `${Math.floor(s/60)}:${String(Math.round(s%60)).padStart(2,'0')}`;}
function syncBestofEngine(){
  const cl=state.cloud||{engine:'local',model:'claude-sonnet-5-5',keySet:false};
  const sel=$('bestofEngine'); if(sel) sel.value = cl.engine==='cloud'?('cloud:'+(cl.model||'claude-sonnet-5-5')):'local';
  const isCloud=cl.engine==='cloud';
  // La fila se muestra siempre en nube: si la llave guardada vence hay que poder pegar otra
  const keyRow=$('bestofKeyRow'); if(keyRow) keyRow.hidden = !isCloud;
  const keyIn=$('bestofKey'); if(keyIn) keyIn.placeholder = cl.keySet?'Cambiar llave: pega la nueva (sk-ant-…)':'Pega tu API key (sk-ant-…)';
  const st=$('bestofEngineStatus');
  if(st){ if(!isCloud) st.textContent='Gratis, en tu PC (modelo pesado).'; else st.textContent = cl.keySet?('✅ Nube lista · '+(cl.model||'').replace('claude-','')):'⚠️ Pega tu API key para usar la nube.'; }
}
// Gasto en la nube (exacto, de lo que reporta la API): este mes + último análisis.
async function showCloudUsage(){
  const el=$('cloudUsage'); if(!el) return;
  try{ const u=await (await fetch('/api/usage')).json();
    if(!u.monthCount){ el.textContent='💲 Gasto en la nube este mes: $0.00'; return; }
    const l=u.last;
    el.textContent='💲 Gasto en la nube este mes: $'+u.monthUsd.toFixed(2)+' USD ('+u.monthCount+' uso'+(u.monthCount===1?'':'s')+')'+(l?' · Último: '+l.kind+' $'+l.usd.toFixed(2)+' ('+Math.round(l.in/1000)+'k leídos + '+Math.round(l.out/1000)+'k escritos)':'');
  }catch{}
}
function buildBestof(){
  showCloudUsage();
  const p=state.project;
  const vs=$('bestofVideoStatus'); if(vs) vs.textContent = p? p.videoPath.split(/[\\/]/).at(-1):'Sin video';
  syncBestofEngine();
  const sc=state.bestofScan;
  if(sc && sc.candidates && sc.candidates.length){
    if(sc.scannedAt!==bestofScannedAt || !bestofItems){ bestofScannedAt=sc.scannedAt; bestofItems=sc.candidates.map(c=>({...c,on:true})); }
    renderBestofList();
    $('bestofPanel').hidden=false;
  } else { $('bestofPanel').hidden=true; bestofItems=null; bestofScannedAt=0; } // sin resumen de ESTE video: nada que mandar al editor
}
function renderBestofList(){
  const box=$('bestofList'); if(!box||!bestofItems) return; box.replaceChildren();
  bestofItems.forEach((c,i)=>{
    const row=document.createElement('div'); row.className='bestofItem'+(c.on?'':' off');
    const chk=document.createElement('input'); chk.type='checkbox'; chk.checked=c.on; chk.title='Incluir este momento';
    chk.onchange=()=>{c.on=chk.checked;row.classList.toggle('off',!c.on);updateBestofCounts();};
    const main=document.createElement('div'); main.className='bfMain';
    const top=document.createElement('div'); top.className='bfTop';
    const time=document.createElement('span'); time.className='bfTime'; time.textContent=`${bfmt(c.start)}–${bfmt(c.end)}`;
    const sc=document.createElement('span'); sc.className='bfBadge'; sc.textContent='★ '+c.score;
    const en=document.createElement('span'); en.className='bfBadge bfEnergy'; en.textContent='⚡ '+c.energia+'/10';
    top.append(time,sc,en);
    const hook=document.createElement('input'); hook.className='bfHook'; hook.value=c.gancho||''; hook.placeholder='Gancho (título corto)';
    hook.oninput=()=>{c.gancho=hook.value;};
    const why=document.createElement('div'); why.className='bfWhy muted'; why.textContent=c.por||'';
    main.append(top,hook,why);
    const acts=document.createElement('div'); acts.className='bfActs';
    const play=document.createElement('button'); play.className='tl-btn'; play.textContent='▶'; play.title='Ver este momento en el editor';
    play.onclick=()=>{ switchMode('cortos'); goStep(1); const v=$('video'); if(v){try{v.currentTime=c.start; v.play&&v.play();}catch{}} notice('▶ Saltando a '+bfmt(c.start)+' en el editor.'); };
    const up=document.createElement('button'); up.className='tl-btn'; up.textContent='↑'; up.title='Subir'; up.onclick=()=>{if(i>0){[bestofItems[i-1],bestofItems[i]]=[bestofItems[i],bestofItems[i-1]];renderBestofList();}};
    const dn=document.createElement('button'); dn.className='tl-btn'; dn.textContent='↓'; dn.title='Bajar'; dn.onclick=()=>{if(i<bestofItems.length-1){[bestofItems[i+1],bestofItems[i]]=[bestofItems[i],bestofItems[i+1]];renderBestofList();}};
    const del=document.createElement('button'); del.className='tl-btn danger'; del.textContent='🗑️'; del.title='Quitar'; del.onclick=()=>{bestofItems.splice(i,1);renderBestofList();};
    acts.append(play,up,dn,del);
    row.append(chk,main,acts); box.append(row);
  });
  updateBestofCounts();
}
function updateBestofCounts(){
  if(!bestofItems)return;
  const on=bestofItems.filter(c=>c.on);
  const badge=$('bestofCountBadge'); if(badge) badge.textContent=bestofItems.length+' momentos';
  const sel=$('bestofSel'); if(sel) sel.textContent=on.length+' aprobados · total ~'+bfmt(on.reduce((a,c)=>a+(c.end-c.start),0));
}
$('modeToggle').onclick=()=>switchMode(inBestof()?'cortos':'bestof');
// Atajo desde el Resumen del directo: abre Investigar y revisa qué historias de este directo ya subieron otros canales.
if($('bestofCover')) $('bestofCover').onclick=async()=>{switchMode('research');try{await rsLoad();rsRender();await rsRunCoverage();const c=$('rsCoverCard');if(c)c.scrollIntoView({behavior:'smooth',block:'start'});}catch(e){notice(e.message,true);}};
if($('researchToggle')) $('researchToggle').onclick=()=>switchMode(document.body.classList.contains('research-mode')?'cortos':'research');
$('bestofPick').onclick=safe(async()=>{notice('Elige el directo en el explorador…');const r=await api('/api/pick-video',{});if(r.cancelled){notice('Cancelado.');return;}await api('/api/project/open',{path:r.path});await refresh();buildBestof();notice('Directo abierto. Pulsa “Procesar directo”.');});
$('bestofEngine').onchange=safe(async()=>{
  const v=$('bestofEngine').value;
  const engine=v.startsWith('cloud:')?'cloud':'local'; const model=v.startsWith('cloud:')?v.slice(6):undefined;
  const r=await api('/api/bestof/config',{engine,...(model?{model}:{})});
  state.cloud={engine:r.engine,model:r.model,keySet:r.keySet}; syncBestofEngine();
  notice(engine==='cloud'?(r.keySet?('✅ Motor: Nube · '+(r.model||'').replace('claude-','')):'Elegiste la nube: pega tu API key abajo.'):'Motor: Local (gratis).');
});
$('bestofKeySave').onclick=safe(async()=>{
  const key=$('bestofKey').value.trim(); if(!key)throw Error('Pega tu API key.');
  const v=$('bestofEngine').value; const model=v.startsWith('cloud:')?v.slice(6):'claude-sonnet-5-5';
  const r=await api('/api/bestof/config',{key,engine:'cloud',model});
  state.cloud={engine:r.engine,model:r.model,keySet:r.keySet}; $('bestofKey').value=''; syncBestofEngine();
  notice('✅ Llave guardada. Nube lista con '+(r.model||'').replace('claude-','')+'. Ya puedes Procesar con la nube.');
});
$('bestofRun').onclick=safe(async()=>{
  if(!state.project)throw Error('Elige un directo primero.');
  bestofPendingCount=Number($('bestofMinutes').value)||12;
  const cloudSel=($('bestofEngine').value||'').startsWith('cloud:');
  if(cloudSel && !(state.cloud&&state.cloud.keySet)) throw Error('Elegiste la nube pero falta la API key. Pégala abajo y guárdala.');
  if(!state.transcript||!state.transcript.length){
    bestofPendingAnalyze=true; await api('/api/transcribe',{vad:true});
    notice('📝 Primero transcribo el directo saltando silencios (más rápido). En cuanto termine, arranca solo el análisis de mejores momentos.'); return;
  }
  await api('/api/bestof/analyze',{minutes:bestofPendingCount});
  notice(cloudSel?'☁️ Analizando el directo con la nube. Tarda ~1-2 min; verás el progreso arriba.':'⚙️ Analizando el directo con IA (modelo pesado). Tarda; puedes cancelar arriba.');
});
$('bestofToEditor').onclick=safe(()=>{
  if(!bestofItems||!bestofItems.some(c=>c.on))throw Error('Marca al menos un momento para mandar al editor.');
  const approved=bestofItems.filter(c=>c.on);
  ensureClips();
  clips=approved.map((c,i)=>({start:+(+c.start).toFixed(3),end:+(+c.end).toFixed(3),trans:i>0}));
  saveClips(); selectedClipIdx=-1; multiSel.clear();
  // Pre-activa: modo Cortar + censurar groserías + render por GPU (para que solo le des Exportar)
  const cutRadio=document.querySelector('input[name="censorMode"][value="cut"]'); if(cutRadio){cutRadio.checked=true;cutRadio.dispatchEvent(new Event('change',{bubbles:true}));}
  if($('exCensor'))$('exCensor').checked=true;
  if($('exGpu'))$('exGpu').checked=true;
  if($('exTeaser')&&$('bestofTeaser')){ $('exTeaser').checked=$('bestofTeaser').checked; syncTeaserBox(); teaserFrags=null; }
  switchMode('cortos'); goStep(1); syncRemoved().then(()=>buildTimeline()); buildTimeline();
  notice('✅ '+approved.length+' momentos mandados al editor, con transición entre cada uno. Ya dejé activado silenciar groserías y render por GPU'+($('bestofTeaser')?.checked?', y el avance “PRÓXIMAMENTE...” al inicio':'')+': ve a “Exportar” y dale Exportar MP4.');
});
$('rmSilence').onclick=safe(async()=>{
  if(!state.project)throw Error('Abre un video primero.');
  const sens=$('silSens').value;
  const p=sens==='suave'?{noise:35,minSil:1.0}:sens==='fuerte'?{noise:27,minSil:0.35}:sens==='max'?{noise:24,minSil:0.25}:{noise:30,minSil:0.6};
  await api('/api/silences',{...p,pad:0.12});
  notice('🤫 Buscando silencios en el audio… (puedes cancelar arriba). Al terminar los quito y uno el video.');
});
$('scanRun').onclick=safe(async()=>{
  if(!state.project)throw Error('Abre un video primero.');
  const cats=[];if($('scBeso').checked)cats.push('beso');if($('scDesnudez').checked)cats.push('desnudez');if($('scPelea').checked)cats.push('pelea');if($('scDrogas').checked)cats.push('drogas');
  if(!cats.length)throw Error('Marca al menos una cosa que quieras que la IA busque.');
  const engine=($('scEngine')||{}).value||'local';
  if(engine==='cloud'&&!(state.cloud&&state.cloud.keySet)) throw Error('Elegiste la nube pero falta la API key. Ponla en el motor de IA del Resumen del directo.');
  // SOLO escanea los clips conservados (el editor) → no gasta en las 6h del original.
  ensureClips();
  const segments=(clips&&clips.length)?clips.map(c=>({start:+c.start.toFixed(2),end:+c.end.toFixed(2)})):null;
  await api('/api/scan-sensitive',{cats,sensitivity:$('scSens').value,step:Number($('scStep').value)||4,max:400,mode:($('scMode')||{}).value||'rapido',engine,segments});
  const mins=segments?Math.round(segments.reduce((a,c)=>a+(c.end-c.start),0)/60):0;
  notice(engine==='cloud'?('☁️ Analizando con la nube (Sonnet 5.5) SOLO los '+mins+' min de tus clips. Verás las marcas al terminar.'):'🛡️ Analizando con IA local (necesita Ollama) solo tus clips. Puedes cancelar arriba.');
});
// Si la pestaña se oculta a media previa, limpia el overlay (las animaciones se pausan al ocultar).
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopAnimPreview();});
$('takeManualStart').onclick=()=>{try{$('manualStart').value=sourcePlayerTime().toFixed(2);}catch(e){notice(e.message,true);}};
$('takeManualEnd').onclick=()=>{try{$('manualEnd').value=sourcePlayerTime().toFixed(2);}catch(e){notice(e.message,true);}};
$('addManualCut').onclick=safe(async()=>{await api('/api/cuts/manual',{start:Number($('manualStart').value),end:Number($('manualEnd').value),label:$('manualLabel').value});$('manualLabel').value='';notice('Corte manual agregado. Escucha el salto para revisar el resultado.');});
function toSeconds(v){v=String(v||'').trim();if(!v)return NaN;if(/^\d+(\.\d+)?$/.test(v))return Number(v);let m=v.match(/^(\d+):(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/);if(m)return (+m[1])*3600+(+m[2])*60+(+m[3]);m=v.match(/^(\d+):(\d{1,2}(?:\.\d+)?)$/);if(m)return (+m[1])*60+(+m[2]);return NaN;}
$('addManualShort').onclick=safe(async()=>{const s=toSeconds($('msStart').value),e=toSeconds($('msEnd').value);if(!Number.isFinite(s)||!Number.isFinite(e))throw Error('Escribe los tiempos como mm:ss (ej. 12:00) o en segundos.');if(e<=s)throw Error('El final debe ser mayor que el inicio.');await api('/api/shorts/manual',{start:s,end:e,hook:$('msHook').value});$('msHook').value='';notice('Short agregado arriba en la lista. Pulsa "Crear Short vertical" para renderizarlo con subtítulos y zoom.');});
function syncShortsEngine(){ const sel=$('shortsEngine'); if(!sel)return; const isCloud=sel.value.startsWith('cloud:'); const st=$('shortsEngineStatus'); if(st){ if(!isCloud) st.textContent='Rápido, en tu PC (básico).'; else st.textContent=(state&&state.cloud&&state.cloud.keySet)?('✅ Nube lista · '+sel.value.slice(6).replace('claude-','').replace(/-/g,' ')):'⚠️ Falta API key — ponla en 🎬 Resumen del directo.'; } }
if($('shortsEngine')) $('shortsEngine').onchange=syncShortsEngine;
$('suggestShorts').onclick=safe(async()=>{
  const v=($('shortsEngine')||{}).value||'local';
  const engine=v.startsWith('cloud:')?'cloud':'local';
  const model=v.startsWith('cloud:')?v.slice(6):undefined;
  if(engine==='cloud'&&!(state.cloud&&state.cloud.keySet)) throw Error('Elegiste la nube pero falta la API key. Ponla en 🎬 Resumen del directo → Motor de IA.');
  await api('/api/shorts/suggest',{engine,...(model?{model}:{})});
  notice(engine==='cloud'?'☁️ La nube está leyendo TODO el directo para elegir los mejores Shorts (nivel OpusClip). Tarda ~1-2 min; verás el progreso arriba.':'Evaluando propuestas en tu computadora. La lista se actualizará al terminar.');
});
$('renderAllShorts').onclick=safe(async()=>{if(typeof visionBeforeRender==='function')for(const s of (state.shorts||[]))await visionBeforeRender(s);await api('/api/shorts/render-all',{});notice('Creando los cinco Shorts en esta computadora. Irán apareciendo en Archivos creados.');});
$('addTerm').onclick=()=>{const terms=$('newTerm').value.split(/[,;\n]/).map(x=>x.trim()).filter(Boolean);for(const term of terms){if(!state.dictionary.some(e=>e.term.toLocaleLowerCase('es-MX')===term.toLocaleLowerCase('es-MX')))state.dictionary.push({term,enabled:true,note:'Personalizado'});}$('newTerm').value='';render();};
$('newTerm').onkeydown=e=>{if(e.key==='Enter')$('addTerm').click()};
$('saveTerms').onclick=safe(async()=>{await api('/api/dictionary',{entries:state.dictionary});selected=new Set();matchFingerprint='';notice('Diccionario guardado. Se actualizaron las coincidencias.');});
$('saveConfig').onclick=safe(async()=>{await api('/api/config',{ffmpeg:$('ffmpegPath').value,ffprobe:$('ffprobePath').value,whisper:$('whisperPath').value,model:$('modelPath').value,brandHandle:$('brandHandle').value,brandMark:$('brandMark').value});notice('Configuración guardada.');});
$('selectAll').onclick=()=>{selected=new Set(state.matches.map(m=>m.id));persistSelection();render();};
$('selectNone').onclick=()=>{selected.clear();persistSelection();render();};
function clipsEdited(){ensureClips();if(!clips||!clips.length)return false;if(clips.some(c=>c.zoom))return true;const dur=tlDuration();if(clips.length>1)return true;const c=clips[0];return c.start>0.15||c.end<dur-0.15;}
// Opciones del export (las usan el botón y la cola de exports: misma calidad, mismo método).
async function buildExportBody(){await selectionSave;
  const edited=clipsEdited();
  let mode=(document.querySelector('input[name="censorMode"]:checked')||{}).value==='cut'?'cut':'mute';
  const ids=[...selected];const pauseIds=[...selectedPauses];
  let segments=null;
  if(edited){ mode='cut'; segments=clips.map(c=>({start:+c.start.toFixed(3),end:+c.end.toFixed(3),zoom:typeof c.zoom==='number'?c.zoom:!!c.zoom,zoomCx:c.zoomCx,zoomCy:c.zoomCy,trans:!!c.trans,join:!!c.join})); }
  else { if(mode==='mute'){if(!ids.length&&!(state.manualCuts||[]).length)throw Error('Para silenciar, selecciona al menos una palabra o agrega un corte manual. (Las pausas solo aplican al modo Cortar.)');}else if(!ids.length&&!pauseIds.length&&!(state.manualCuts||[]).length)throw Error('Selecciona palabras, pausas, o edita clips en la línea del tiempo (Paso 1).'); }
  const enhance={denoise:$('auDenoise')?.checked,compress:$('auCompress')?.checked,normalize:$('auNormalize')?.checked,voice:$('auVoice')?.checked&&!$('auVoice')?.disabled};
  const smooth=edited && !!$('silSmooth')?.checked;
  const censor=!!$('exCensor')?.checked, gpu=!!$('exGpu')?.checked, smart=!!$('exSmart')?.checked;
  const teaser=teaserRequest(segments);
  const body={selectedIds:ids,selectedPauseIds:pauseIds,mode,segments,smooth,censor,gpu,teaser,smart,quality:($('exportQuality')||{}).value||'original',enhance,intro:($('introTpl')||{}).value||'none',outro:($('outroTpl')||{}).value||'none',clipIn:($('clipIn')||{}).value||'none',clipOut:($('clipOut')||{}).value||'none',clipDur:Number(($('clipDur')||{}).value)||0.8};
  return {body,edited,mode,segments};}
window.emmExportBody=buildExportBody;
$('export').onclick=safe(async()=>{const {body,edited,mode,segments}=await buildExportBody();
  const r=await api('/api/export',body);
  notice(edited?`Exportando tu edición (${segments.length} clip${segments.length>1?'s':''}). El archivo aparecerá en exports.`:(mode==='mute'?`Silenciando ${r.cuts} ${r.cuts===1?'grosería':'groserías'}. El archivo aparecerá en exports.`:`Exportación iniciada con ${r.cuts} cortes. El archivo aparecerá en exports.`));});
// ===== Intro de avance ("PRÓXIMAMENTE...") =====
// Si el usuario revisó los momentos con "Ver qué momentos entran", se exportan ESOS (mientras no cambie la edición).
let teaserFrags=null, teaserFp='';
const segFp=segs=>JSON.stringify((segs||[]).map(s=>[s.start,s.end]));
function currentSegments(){ return clipsEdited()?clips.map(c=>({start:+c.start.toFixed(3),end:+c.end.toFixed(3)})):null; }
function teaserRequest(segments){
  if(!$('exTeaser')?.checked) return null;
  const fp=segFp(segments);
  return {on:true, frags:(teaserFrags&&teaserFp===fp)?teaserFrags.map(f=>({start:f.start,end:f.end,label:f.label})):null};
}
try{ if(localStorage.getItem('eirl_smart')==='1'&&$('exSmart')) $('exSmart').checked=true; }catch{}
if($('exSmart')) $('exSmart').addEventListener('change',()=>{ try{ localStorage.setItem('eirl_smart',$('exSmart').checked?'1':'0'); }catch{} });
function syncTeaserBox(){ const b=$('teaserBox'); if(b) b.hidden=!$('exTeaser')?.checked; try{ localStorage.setItem('eirl_teaser',$('exTeaser')?.checked?'1':'0'); }catch{} }
function renderTeaserList(){
  const box=$('teaserList'); if(!box) return; box.replaceChildren();
  (teaserFrags||[]).forEach((f,i)=>{
    const row=document.createElement('div'); row.className='teaserItem';
    const t=document.createElement('span'); t.textContent=`${i+1}. ${fmt(f.start)} → ${fmt(f.end)}`+(f.label?` · ${f.label}`:'');
    if(f.source==='ia'){ const b=document.createElement('span'); b.className='teaserWhy'; b.textContent='✨ Elegido por la IA'+(f.why?': '+f.why:''); b.title='La IA eligió este pedazo sin revelar cómo termina'; t.append(document.createElement('br'),b); }
    const go=document.createElement('button'); go.type='button'; go.className='tl-btn'; go.textContent='▶'; go.title='Ver este pedazo';
    go.onclick=()=>{ goStep(1); playAt(f.start,f.end-f.start).catch(()=>{}); };
    const del=document.createElement('button'); del.type='button'; del.className='tl-btn danger'; del.textContent='🗑️'; del.title='Quitar del avance';
    del.onclick=()=>{ teaserFrags.splice(i,1); renderTeaserList(); };
    row.append(go,t,del); box.append(row);
  });
  const info=$('teaserInfo'); if(info) info.textContent=teaserFrags?(teaserFrags.length<2?'Se necesitan al menos 2 momentos.':`${teaserFrags.length} momentos · ≈${Math.round(teaserFrags.reduce((a,f)=>a+(f.end-f.start),0)-0.5*(teaserFrags.length-1))} s`):'';
}
if($('exTeaser')){ try{ $('exTeaser').checked=localStorage.getItem('eirl_teaser')==='1'; }catch{} $('exTeaser').onchange=syncTeaserBox; syncTeaserBox(); }
if($('teaserPreview')) $('teaserPreview').onclick=safe(async()=>{
  const btn=$('teaserPreview'); const segments=currentSegments();
  try{ btn.disabled=true; $('teaserInfo').textContent='Buscando los mejores momentos… (la primera vez en un directo largo tarda 1-2 min)';
    const r=await api('/api/teaser/plan',{segments});
    teaserFrags=r.fragments; teaserFp=segFp(segments); renderTeaserList();
    if(!r.fromBestof) notice('Avance armado con la energía del audio. Si haces el “Resumen del directo”, usará esos momentos (suelen ser mejores).');
  } finally { btn.disabled=false; }
});
$('cancelJob').onclick=safe(async()=>{await api('/api/job/cancel',{});notice('Cancelando el proceso…');});
$('checkUpdate').onclick=async()=>{const info=$('updateInfo');try{$('checkUpdate').disabled=true;info.replaceChildren();info.textContent='Revisando…';const r=await api('/api/update/check',{});info.replaceChildren();if(r.pendingRestart){info.textContent='Cierra y vuelve a abrir la app para terminar el cambio de versión.';return;}if(!r.hasUpdate&&r.paused){const t=document.createElement('span');t.textContent='La versión '+r.paused+' está pausada porque regresaste de ella. Tienes la '+r.current+'.  ';const again=document.createElement('button');again.className='secondary compact';again.type='button';again.textContent='Instalar la '+r.paused+' de todos modos';again.onclick=async()=>{if(!confirm('¿Instalar otra vez la versión '+r.paused+'? Es la versión de la que te regresaste.'))return;try{again.disabled=true;again.textContent='Actualizando…';const a=await api('/api/update/apply',{force:true});info.replaceChildren();info.textContent='✅ '+a.message;loadRollbackInfo();}catch(e){info.textContent='Error al actualizar: '+e.message;}};info.append(t,again);return;}if(!r.hasUpdate){info.textContent='✅ Estás en la última versión ('+r.current+').';return;}const txt=document.createElement('span');txt.textContent='Nueva versión '+r.latest+(r.notes?' · '+r.notes:'')+'  ';const go=document.createElement('button');go.className='primary compact';go.type='button';go.textContent='Actualizar ahora';go.onclick=async()=>{try{go.disabled=true;go.textContent='Actualizando…';const a=await api('/api/update/apply',{});info.replaceChildren();info.textContent='✅ '+a.message;loadRollbackInfo();}catch(e){info.textContent='Error al actualizar: '+e.message;}};info.append(txt,go);}catch(e){info.replaceChildren();info.textContent='No se pudo revisar: '+e.message;}finally{$('checkUpdate').disabled=false;}};
// ====== COMPROBACIÓN DE REQUISITOS (para saber si esta PC tiene todo) ======
function reqItemEl(it){
  const ok=it.ok, essential=it.essential;
  const row=document.createElement('div'); row.className='reqItem '+(ok?'ok':(essential?'miss':'opt'));
  const ico=document.createElement('div'); ico.className='reqIco'; ico.textContent=ok?'✅':(essential?'❌':'⬜');
  const body=document.createElement('div'); body.className='reqBody';
  const name=document.createElement('div'); name.className='reqName'; name.textContent=it.name;
  const tag=document.createElement('span'); tag.className='reqTag'+(essential?'':' optional'); tag.textContent=essential?'esencial':'opcional'; name.append(tag);
  const desc=document.createElement('div'); desc.className='reqDesc'; desc.textContent=it.desc;
  body.append(name,desc);
  if(!ok && (it.fix||it.cmd||it.link)){
    const fix=document.createElement('div'); fix.className='reqFix';
    if(it.fix) fix.append(document.createTextNode(it.fix+' '));
    if(it.cmd){ const code=document.createElement('code'); code.textContent=it.cmd; const cp=document.createElement('button'); cp.className='copyBtn'; cp.type='button'; cp.textContent='Copiar'; cp.style.marginLeft='7px'; cp.onclick=()=>copyText(it.cmd,cp); fix.append(code,cp); }
    if(it.link){ const a=document.createElement('a'); a.href=it.link; a.target='_blank'; a.rel='noopener'; a.textContent=' '+(it.linkText||it.link); fix.append(a); }
    body.append(fix);
  } else if(ok && it.okNote){ const n=document.createElement('div'); n.className='reqDesc'; n.textContent=it.okNote; body.append(n); }
  row.append(ico,body);
  return row;
}
async function loadRequirements(){
  const box=$('reqList'); if(box){box.replaceChildren();const p=document.createElement('p');p.className='muted';p.textContent='Comprobando…';box.append(p);}
  let d; try{ d=await (await fetch('/api/requirements')).json(); }catch{ if(box){box.replaceChildren();const p=document.createElement('p');p.className='muted';p.textContent='No se pudo comprobar (¿el servidor está abierto?).';box.append(p);} return null; }
  if($('reqVersion')) $('reqVersion').textContent='Versión '+(d.version||'?');
  if(!box) return d;
  box.replaceChildren();
  const groups=[
    {title:'Esencial · para abrir, editar y exportar', items:[
      {name:'FFmpeg', essential:true, ok:d.ffmpeg, desc:'Procesa, corta y exporta el video.', fix:'Viene con la app; si falta, reinstala Emm Clips o indica su ruta en ⚙️ Configuración de motores.'},
      {name:'FFprobe', essential:true, ok:d.ffprobe, desc:'Lee la duración y el tamaño del video.', fix:'Viene con la app; si falta, reinstala o indica su ruta en ⚙️ Configuración de motores.'},
      {name:'Transcripción (Whisper + modelo de voz)', essential:true, ok:d.whisper&&d.model, desc:'Convierte el audio en texto para cortar groserías y hallar momentos.', okNote:(d.whisper&&d.model)?('Modelo: '+(d.modelName||'listo')+(d.whisperGpu?' · usa tu GPU ⚡ (rápido)':' · usa CPU (más lento en directos largos)')):'', fix:'Viene con la app; si falta, reinstala Emm Clips.'},
    ]},
    {title:'IA local · opcional (gratis, en tu PC) — Resumen del directo, Shorts, transiciones y escáner sensible', items:[
      {name:'Ollama abierto', essential:false, ok:d.ollama, desc:'Es el programa que corre los modelos de IA locales. Debe estar instalado y abierto.', fix:'Descarga Ollama, instálalo y ábrelo:', link:'https://ollama.com/download', linkText:'ollama.com/download'},
      {name:'Modelo gemma3:4b', essential:false, ok:d.gemma3, desc:'Shorts automáticos, transiciones por tema y escáner sensible local.', fix:d.ollama?'Con Ollama abierto, ejecuta en la terminal:':'Primero abre Ollama; luego ejecuta:', cmd:'ollama pull gemma3:4b'},
      {name:'Modelo moondream', essential:false, ok:d.moondream, desc:'Acelera el escáner sensible local (filtra rápido antes de confirmar).', fix:d.ollama?'Con Ollama abierto, ejecuta:':'Primero abre Ollama; luego ejecuta:', cmd:'ollama pull moondream'},
      {name:'Modelo qwen2.5:14b-instruct', essential:false, ok:d.qwen, desc:'Resumen del directo (best-of) en local. Pesa ~9 GB.', fix:d.ollama?'Con Ollama abierto, ejecuta:':'Primero abre Ollama; luego ejecuta:', cmd:'ollama pull qwen2.5:14b-instruct'},
    ]},
    {title:'IA en la nube · opcional (de pago por uso, mejor calidad)', items:[
      {name:'API key de Claude', essential:false, ok:d.cloudKey, desc:'Best-of y escáner sensible con Claude (mucho más preciso que el local). Se paga por uso.', fix:'Pega tu llave en 🎬 Resumen del directo → 🧠 Motor de IA. Obtén una en', link:'https://console.anthropic.com/settings/keys', linkText:'console.anthropic.com'},
    ]},
    {title:'Voz estudio · opcional', items:[
      {name:'DeepFilterNet', essential:false, ok:d.deepfilter, desc:'Realza la voz a nivel estudio (IA local).', fix:'Actívalo con el botón “Activar voz Estudio (25 MB)” en el Paso 4 → Audio.'},
    ]},
  ];
  for(const g of groups){ const h=document.createElement('div'); h.className='reqGroup'; h.textContent=g.title; box.append(h); for(const it of g.items) box.append(reqItemEl(it)); }
  return d;
}
function openRequirements(){ const m=$('reqModal'); if(m){m.hidden=false; loadRequirements();} }
function closeRequirements(){ const m=$('reqModal'); if(m)m.hidden=true; }
if($('reqOpen')) $('reqOpen').onclick=openRequirements;
if($('reqClose')) $('reqClose').onclick=closeRequirements;
if($('reqRecheck')) $('reqRecheck').onclick=()=>loadRequirements();
if($('reqModal')) $('reqModal').addEventListener('mousedown',e=>{ if(e.target===$('reqModal')) closeRequirements(); });
window.addEventListener('keydown',e=>{ if(e.key==='Escape'&&$('reqModal')&&!$('reqModal').hidden) closeRequirements(); });
// Al abrir la app: si falta algo ESENCIAL, abre la pantalla de requisitos; si solo falta Ollama, avisa una vez.
async function checkRequirementsOnStart(){
  let d; try{ d=await (await fetch('/api/requirements')).json(); }catch{ return; }
  const essentialMissing = !d.ffmpeg||!d.ffprobe||!d.whisper||!d.model;
  if(essentialMissing){ openRequirements(); return; }
  if(!d.ollama){ let seen=false; try{ seen=localStorage.getItem('eirl_req_seen')==='1'; }catch{} if(!seen){ try{localStorage.setItem('eirl_req_seen','1');}catch{} openRequirements(); } }
}
// Asistente por pasos (wizard)
function goStep(n){n=Math.max(1,Math.min(4,Number(n)||1));document.querySelectorAll('.step').forEach(s=>{s.hidden=Number(s.dataset.step)!==n;});document.querySelectorAll('.wstep').forEach(b=>{const bn=Number(b.dataset.step);b.classList.toggle('active',bn===n);b.classList.toggle('done',bn<n);});try{localStorage.setItem('eirl_step',String(n));}catch{}window.scrollTo({top:0,behavior:'smooth'});const ins=$('inspector');if(ins)ins.scrollTop=0;if(n===1){const tl=document.getElementById('timeline');if(tl)tl.dataset.fp='';setTimeout(()=>{try{buildTimeline();}catch{}},90);}}
document.querySelectorAll('.wstep').forEach(b=>b.addEventListener('click',()=>{if(document.body.classList.contains('bestof-mode')||document.body.classList.contains('research-mode'))switchMode('cortos');goStep(b.dataset.step);}));
if($('railConfig')) $('railConfig').onclick=()=>{if(document.body.classList.contains('bestof-mode')||document.body.classList.contains('research-mode'))switchMode('cortos');const c=$('configFooter');if(c){c.open=true;c.scrollIntoView({behavior:'smooth',block:'start'});}};
document.querySelectorAll('[data-go]').forEach(b=>b.addEventListener('click',()=>goStep(b.dataset.go)));
goStep(1); // siempre empezar en el paso 1 (como CapCut), no en el último
try{ const m=localStorage.getItem('eirl_mode'); if(m==='bestof'||m==='research') switchMode(m); }catch{}
// Aviso AUTOMÁTICO de versión nueva al abrir: así a quien ya instaló le llegan los arreglos sin tener que buscarlos.
let _updLatest='';
async function checkUpdatesOnStart(){
  try{
    const r=await api('/api/update/check',{});
    if(!r.hasUpdate) return;
    let dismissed=null; try{dismissed=localStorage.getItem('eirl_upd_dismiss');}catch{}
    if(dismissed===r.latest) return; // ya pospuso esta misma versión
    _updLatest=r.latest;
    const b=$('updateBanner'); if(!b)return;
    $('updateBannerText').textContent='🔄 Hay una versión nueva ('+r.latest+')'+(r.notes?' — '+r.notes:'')+'.';
    b.hidden=false;
  }catch{}
}
if($('updateBannerBtn')) $('updateBannerBtn').onclick=async()=>{ const btn=$('updateBannerBtn'); try{ btn.disabled=true; btn.textContent='Actualizando…'; const a=await api('/api/update/apply',{}); $('updateBannerText').textContent='✅ '+a.message; btn.hidden=true; loadRollbackInfo(); const dx=$('updateBannerDismiss'); if(dx)dx.textContent='Entendido'; }catch(e){ $('updateBannerText').textContent='No se pudo actualizar: '+e.message; btn.disabled=false; btn.textContent='Reintentar'; } };
if($('updateBannerDismiss')) $('updateBannerDismiss').onclick=()=>{ const b=$('updateBanner'); if(b)b.hidden=true; try{ if(_updLatest) localStorage.setItem('eirl_upd_dismiss',_updLatest); }catch{} };
// ===== Volver a la versión anterior =====
// Antes de cada actualización la app respalda sus archivos (data/backups, últimos 3). Este botón regresa al último
// respaldo y pausa la versión de la que te regresas para que no se te vuelva a ofrecer sola.
function fmtBackupDate(iso){ try{ const d=new Date(iso); if(isNaN(d)) return ''; return d.toLocaleString('es-MX',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}); }catch{ return ''; } }
async function loadRollbackInfo(){
  const row=$('rollbackRow'), info=$('rollbackInfo'), btn=$('rollbackUpdate'); if(!row||!btn) return;
  try{
    const r=await api('/api/update/rollback-info',{});
    if(!r.previous){ row.hidden=true; return; }
    row.hidden=false;
    btn.disabled=!!r.pendingRestart;
    btn.dataset.id=r.previous.id; btn.dataset.version=r.previous.version; btn.dataset.current=r.current;
    btn.textContent='↩️ Volver a la versión anterior ('+r.previous.version+')';
    const when=fmtBackupDate(r.previous.createdAt);
    info.textContent=r.pendingRestart?'Cierra y vuelve a abrir la app para terminar el cambio de versión.':('Tienes la '+r.current+'. Respaldo de la '+r.previous.version+(when?' guardado el '+when:'')).replace(/\.?$/,'.');
  }catch{ row.hidden=true; }
}
if($('rollbackUpdate')) $('rollbackUpdate').onclick=async()=>{
  const btn=$('rollbackUpdate'), info=$('rollbackInfo');
  const to=btn.dataset.version, from=btn.dataset.current;
  if(!to) return;
  if(!confirm('¿Volver de la versión '+from+' a la '+to+'?\n\nTus videos, transcripciones y proyectos NO se borran; solo cambia el programa.\nDespués tendrás que cerrar y volver a abrir la app.\nLa '+from+' no se te volverá a ofrecer sola.')) return;
  try{
    btn.disabled=true; btn.textContent='Regresando…';
    const r=await api('/api/update/rollback',{id:btn.dataset.id});
    info.textContent='✅ '+r.message; btn.textContent='↩️ Listo';
    const b=$('updateBanner'); if(b){ $('updateBannerText').textContent='✅ '+r.message; const go=$('updateBannerBtn'); if(go) go.hidden=true; b.hidden=false; }
  }catch(e){ info.textContent='No se pudo regresar: '+e.message; btn.disabled=false; btn.textContent='↩️ Volver a la versión anterior ('+to+')'; }
};
refresh().catch(e=>notice(e.message,true));
loadRollbackInfo();
checkRequirementsOnStart();
checkUpdatesOnStart();
// Sondea mientras haya un trabajo corriendo O se estén generando miniaturas en segundo plano (barato: ~0.1 KB).
setInterval(()=>{if(state?.project && (state.job?.status==='running' || _stripSeen || state.filmstrip?.building))pollJob().catch(()=>{});},1000);
