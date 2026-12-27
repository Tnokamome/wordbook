'use strict';
const KEY='wordbook.v1';
const $=s=>document.querySelector(s), app=$('#app'), nav=$('#nav'), modal=$('#modal');
const esc=v=>String(v??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const uid=()=>globalThis.crypto?.randomUUID?.()||Date.now().toString(36)+Math.random().toString(36).slice(2);
let db={words:[],history:[]};try{const saved=JSON.parse(localStorage.getItem(KEY));if(saved&&Array.isArray(saved.words))db={words:saved.words,history:Array.isArray(saved.history)?saved.history:[]}}catch{}
let page='book',query='',editing=null,mode='weighted',frequencyFilter=null,limit=10,session=null,toastTimer,ttsTimer;
let bookFilters={rating:null,frequency:null,part:null},bookSort='newest';
const validAddedOrder=w=>Number.isSafeInteger(w?.addedOrder)&&w.addedOrder>0;
let addedOrderCounter=db.words.reduce((max,w)=>validAddedOrder(w)?Math.max(max,w.addedOrder):max,0);
// Legacy words had no creation timestamp: keep their current visible order as the fallback.
for(const w of db.words.slice().reverse())if(!validAddedOrder(w))w.addedOrder=++addedOrderCounter;
const nextAddedOrder=()=>++addedOrderCounter;
const n=v=>Math.max(0,Number(v)||0);
const weak=w=>n(w.score)>0;
const known=w=>w.last==='good';
const storedFreq=w=>['1','2','3'].includes(String(w?.frequency??''))?Number(w.frequency):0;
const freq=w=>storedFreq(w)||1;
// Default older words to level 1 without changing learning records.
for(const w of db.words)if(!storedFreq(w))w.frequency='1';
const freqNames={1:'よく出る',2:'たまに出る',3:'ほぼ出ない'};
function freqBadge(w){const f=freq(w);return f?`<span class="frequency-badge f${f}" aria-label="頻出度 ${f}：${freqNames[f]}">${f}</span>`:''}
const sameMeaning=(a,b)=>String(a||'').trim()===String(b||'').trim();
function coreText(w){return String(w.core||'').trim().replace(/^[（(]|[）)]$/g,'')}
function testMeaningExtras(w){return `<div class="answer-extras">${w.contextMeaning&&!sameMeaning(w.contextMeaning,w.meaning)?`<div><span>本文</span> ${esc(w.contextMeaning)}</div>`:''}${w.otherMeanings&&!sameMeaning(w.otherMeanings,w.meaning)?`<div><span>他</span> ${esc(w.otherMeanings)}</div>`:''}${coreText(w)?`<div class="core-hint">（${esc(coreText(w))}）</div>`:''}</div>`}

const marks={good:'○',mid:'△',bad:'×'};
const ratingLabels={good:'知ってた',mid:'微妙',bad:'分からなかった'};
const deltas={good:-2,mid:1,bad:3};
const validRating=k=>Object.hasOwn(marks,k);
const recent=w=>Array.isArray(w.recent)?w.recent.filter(validRating).slice(-12):validRating(w.last)?[w.last]:[];
const speakerIcon='<span class="speaker-icon" aria-hidden="true"><i></i><b></b><em></em></span>';
const mark=(k,extra='')=>`<span class="mark ${validRating(k)?k:'pending'} ${extra}" aria-label="${validRating(k)?ratingLabels[k]:'未回答'}">${marks[k]||'·'}</span>`;
function save(){try{localStorage.setItem(KEY,JSON.stringify(db));return true}catch{toast('保存できません。バックアップを取ってください。');return false}}
function toast(t){let e=$('#toast');e.textContent=t;e.style.display='block';clearTimeout(toastTimer);toastTimer=setTimeout(()=>e.style.display='none',2800)}
// Keep the utterance alive until WebKit confirms completion. Do not cancel an empty queue.
let liveUtterance=null,speechToken=0,startTimer=null,primePlayer=null,previousAudioType=null;
const isIOSSafari=()=>/iPhone|iPad|iPod/.test(navigator.userAgent||'')||(/Macintosh/.test(navigator.userAgent||'')&&navigator.maxTouchPoints>1);
function prepareAudioSession(){
 try{if(navigator.audioSession&&navigator.audioSession.type!=='playback'){if(previousAudioType===null)previousAudioType=navigator.audioSession.type;navigator.audioSession.type='playback'}}catch{}
}
function releaseAudioSession(){
 try{if(previousAudioType!==null&&navigator.audioSession)navigator.audioSession.type=previousAudioType}catch{}previousAudioType=null;
}
function primeAudio(){
 if(!isIOSSafari()||!window.Audio)return;
 try{
  if(!primePlayer){
   // 120 ms of silence in an ordinary PCM WAV, used to activate the media output route.
   const samples=1920,bytes=new Uint8Array(44+samples*2),view=new DataView(bytes.buffer);
   for(const [offset,tag] of [[0,'RIFF'],[8,'WAVE'],[12,'fmt '],[36,'data']])for(let i=0;i<tag.length;i++)bytes[offset+i]=tag.charCodeAt(i);
   view.setUint32(4,36+samples*2,true);view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);
   view.setUint32(24,16000,true);view.setUint32(28,32000,true);view.setUint16(32,2,true);view.setUint16(34,16,true);view.setUint32(40,samples*2,true);
   primePlayer=new Audio('data:audio/wav;base64,'+btoa(String.fromCharCode(...bytes)));primePlayer.preload='auto';
  }
  if(primePlayer.paused){primePlayer.currentTime=0;const p=primePlayer.play();if(p?.catch)p.catch(()=>{})}
 }catch{}
}
function clearSpeechTimers(){clearTimeout(ttsTimer);clearTimeout(startTimer);ttsTimer=null;startTimer=null}
function stopSpeak(){
 ++speechToken;clearSpeechTimers();const synth=window.speechSynthesis;
 const active=!!(liveUtterance||synth?.speaking||synth?.pending);liveUtterance=null;
 try{if(active)synth?.cancel()}catch{}
 try{if(primePlayer&&!primePlayer.paused)primePlayer.pause()}catch{}
 releaseAudioSession()
}
function speak(word){
 const text=String(word??'').trim(),synth=window.speechSynthesis;
 if(!text)return;
 if(!synth||!window.SpeechSynthesisUtterance){toast('このブラウザは音声再生に対応していません');return}
 const token=++speechToken;clearSpeechTimers();
 const wasActive=!!(liveUtterance||synth.speaking||synth.pending);
 liveUtterance=null;
 if(wasActive){try{synth.cancel()}catch{}}
 prepareAudioSession();if(!wasActive)primeAudio();
 function launch(alternate=false){
  if(token!==speechToken)return;
  let u,started=false;
  try{
   u=new window.SpeechSynthesisUtterance(text);u.lang='en-US';u.rate=.88;u.volume=1;
   // Let iOS select its normal system voice first. An explicit English voice is only a fallback.
   if(alternate){const voices=synth.getVoices();const v=voices.find(x=>x.lang==='en-US'&&x.localService&&x.default)||voices.find(x=>x.lang==='en-US'&&x.localService)||voices.find(x=>x.lang?.startsWith('en'));if(v)u.voice=v}
   liveUtterance=u;
   const current=()=>token===speechToken&&liveUtterance===u;
   const finish=()=>{if(!current())return;clearSpeechTimers();liveUtterance=null;releaseAudioSession()};
   u.onstart=()=>{if(current()){started=true;clearTimeout(startTimer);startTimer=null}};
   u.onend=finish;
   u.onerror=e=>{if(!current())return;const err=e.error;finish();if(!alternate&&!started&&!['interrupted','canceled','not-allowed'].includes(err)){prepareAudioSession();ttsTimer=setTimeout(()=>launch(true),120)}else if(!['interrupted','canceled'].includes(err))toast('音声を再生できませんでした。音声ボタンをもう一度押してください。')};
   if(synth.paused)synth.resume();
   // Install the watchdog before speak, since implementations may signal synchronously.
   startTimer=setTimeout(()=>{if(!current()||started)return;if(!synth.speaking){liveUtterance=null;try{if(synth.pending)synth.cancel()}catch{}releaseAudioSession();if(!alternate){prepareAudioSession();ttsTimer=setTimeout(()=>launch(true),120)}else toast('音声が開始されません。音声ボタンをもう一度押してください。')}},2400);
   synth.speak(u)
  }catch{if(token===speechToken){clearSpeechTimers();liveUtterance=null;releaseAudioSession();toast('音声を再生できませんでした')}}
 }
 // WebKit may process cancel asynchronously; don't queue the next utterance in the same tick.
 if(wasActive)ttsTimer=setTimeout(()=>launch(),140);else launch()
}
function setPage(p){if(page==='test'&&p!=='test'&&session&&session.index<session.queue.length&&!confirm('テストを終了しますか？回答した記録は保存されます。'))return;clearTestGesture();stopSpeak();page=p;editing=null;render();window.scrollTo(0,0)}
nav.addEventListener('click',e=>{const b=e.target.closest('[data-page]');if(b)setPage(b.dataset.page)});
function render(){document.body.classList.toggle('testing',page==='test');document.body.classList.toggle('study-setup',page==='study');nav.classList.toggle('hidden',page==='test');$('#backup').classList.toggle('hidden',page==='test');nav.querySelectorAll('button').forEach(b=>{const active=b.dataset.page===(page==='result'?'study':page);b.classList.toggle('active',active);b.setAttribute('aria-current',active?'page':'false')});({book:renderBook,add:renderAdd,study:renderStudy,test:renderTest,result:renderResult}[page])()}
const bookPartOptions=[['noun','名詞'],['verb','動詞'],['adjective','形容詞'],['adverb','副詞'],['pronoun','代名詞'],['preposition','前置詞'],['conjunction','接続詞'],['determiner','冠詞・限定詞'],['interjection','間投詞'],['other','その他'],['unset','品詞未登録']];
const bookFilterOptions={
 rating:[['good','知ってた'],['mid','微妙'],['bad','分からない'],['new','未テスト']],
 frequency:[['1','よく出る'],['2','たまに出る'],['3','ほぼ出ない']],
 part:bookPartOptions
};
const bookFilterTitles={rating:'前回判定',frequency:'出る順',part:'品詞'};
function partKeys(w){
 const part=String(w.part||'').trim().toLowerCase();
 if(!part)return ['unset'];
 const tokens=part.split(/[\s・、,，/／;；&＆+＋()（）:：.。]+/).filter(Boolean);
 const keys=[],has=(j,...aliases)=>part.includes(j)||tokens.some(t=>aliases.includes(t));
 if(part.replace(/代名詞/g,'').includes('名詞')||tokens.some(t=>['名','noun','n'].includes(t)))keys.push('noun');
 if(has('動詞','動','verb','v'))keys.push('verb');
 if(has('形容詞','形','adjective','adj','a'))keys.push('adjective');
 if(has('副詞','副','adverb','adv'))keys.push('adverb');
 if(has('代名詞','代','pronoun','pron'))keys.push('pronoun');
 if(has('前置詞','前','preposition','prep'))keys.push('preposition');
 if(has('接続詞','接','conjunction','conj'))keys.push('conjunction');
 if(has('冠詞','冠','article','art','determiner','det')||part.includes('限定詞'))keys.push('determiner');
 if(has('間投詞','間','interjection','interj'))keys.push('interjection');
 return keys.length?keys:['other']
}
function bookFilterActive(key,value){const selected=bookFilters[key];return value==='all'?selected===null:selected!==null&&selected.has(value)}
function toggleBookFilter(key,value){
 if(value==='all'){bookFilters[key]=null;return}
 if(bookFilters[key]===null)bookFilters[key]=new Set([value]);
 else if(bookFilters[key].has(value)){bookFilters[key].delete(value);if(!bookFilters[key].size)bookFilters[key]=null}
 else bookFilters[key].add(value)
}
function bookFilterLabel(key){
 const selected=bookFilters[key];
 if(selected===null)return 'すべて';
 if(!selected.size)return 'すべて';
 const short=key==='rating'?{good:'○',bad:'×',mid:'△',new:'未テスト'}:key==='frequency'?{'1':'1','2':'2','3':'3'}:Object.fromEntries(bookPartOptions);
 return bookFilterOptions[key].filter(([v])=>selected.has(v)).map(([v])=>short[v]).join('・')
}
function bookFilterMark(key,value){
 if(key==='rating')return `<span class="dot book-rating-dot ${value==='new'?'':value}" role="img" aria-label="${esc(bookFilterOptions.rating.find(([v])=>v===value)?.[1]||'')}"></span>`;
 if(key==='frequency')return freqBadge({frequency:value});
 return ''
}
function bookFilterSummary(key){
 const selected=bookFilters[key];
 if(!selected||!selected.size||key==='part')return esc(bookFilterLabel(key));
 return `<span class="book-filter-symbols">${bookFilterOptions[key].filter(([v])=>selected.has(v)).map(([v])=>bookFilterMark(key,v)).join('')}</span>`
}
function bookDropdown(key){
 return `<details class="book-dropdown" data-book-dropdown="${key}"><summary><span class="book-filter-title">${bookFilterTitles[key]}</span><span class="book-filter-value" data-book-label="${key}">${bookFilterSummary(key)}</span></summary><div class="book-filter-menu">${[['all','すべて'],...bookFilterOptions[key]].map(([v,label])=>`<button type="button" data-book-key="${key}" data-book-value="${v}" class="${bookFilterActive(key,v)?'active':''}" aria-pressed="${bookFilterActive(key,v)}"><span class="book-filter-choice">${v==='all'?'':bookFilterMark(key,v)}<span>${esc(label)}</span></span><span class="book-filter-tick" aria-hidden="true">${bookFilterActive(key,v)?'✓':''}</span></button>`).join('')}</div></details>`
}
function refreshBookFilters(){
 for(const key of Object.keys(bookFilters)){
  const label=app.querySelector(`[data-book-label="${key}"]`);if(label)label.innerHTML=bookFilterSummary(key)
 }
 app.querySelectorAll('[data-book-key]').forEach(b=>{const active=bookFilterActive(b.dataset.bookKey,b.dataset.bookValue);b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active));const tick=b.querySelector('.book-filter-tick');if(tick)tick.textContent=active?'✓':''})
}
function bookWordList(){
 const q=query.trim().toLowerCase(),match=(key,values)=>bookFilters[key]===null||values.some(v=>bookFilters[key].has(v));
 const list=db.words.filter(w=>match('rating',[validRating(w.last)?w.last:'new'])&&match('frequency',[String(freq(w))])&&match('part',partKeys(w))&&(!q||[w.word,w.meaning,w.contextMeaning||'',w.otherMeanings||''].some(x=>String(x).toLowerCase().includes(q))));
 return list.sort((a,b)=>bookSort==='oldest'?a.addedOrder-b.addedOrder:bookSort==='frequency'?freq(a)-freq(b)||b.addedOrder-a.addedOrder:b.addedOrder-a.addedOrder)
}
function renderBook(){app.innerHTML=`<div class="row between"><div><h1>単語帳</h1><p class="muted">自分の単語を、少しずつ覚える。</p></div><button class="icon soft" id="quickadd" aria-label="単語を追加">＋</button></div><div class="stats"><div class="stat"><b>${db.words.length}</b><span>登録単語</span></div><div class="stat"><b>${db.words.filter(known).length}</b><span>前回正解</span></div><div class="stat"><b>${db.words.filter(weak).length}</b><span>苦手単語</span></div></div><input class="search" type="search" id="search" placeholder="単語・意味を検索" aria-label="単語・意味を検索" value="${esc(query)}"><div class="book-filter-grid">${bookDropdown('rating')}${bookDropdown('frequency')}${bookDropdown('part')}<label class="book-sort"><span>並べ替え</span><select id="book-sort" aria-label="並べ替え">${[['newest','追加：新しい順'],['oldest','追加：古い順'],['frequency','頻出度順']].map(([v,t])=>`<option value="${v}" ${bookSort===v?'selected':''}>${t}</option>`).join('')}</select></label></div><div id="wordlist"></div>`;
 $('#quickadd').onclick=()=>setPage('add');$('#search').oninput=e=>{query=e.target.value;drawList()};
 $('#book-sort').onchange=e=>{bookSort=e.target.value;drawList()};
 app.querySelectorAll('[data-book-key]').forEach(b=>b.onclick=()=>{toggleBookFilter(b.dataset.bookKey,b.dataset.bookValue);refreshBookFilters();drawList()});
 app.querySelectorAll('[data-book-dropdown]').forEach(d=>d.addEventListener('toggle',()=>{if(d.open)app.querySelectorAll('[data-book-dropdown]').forEach(other=>{if(other!==d)other.open=false})}));
 drawList()
}
function closeBookDropdownsOutside(e){
 if(page!=='book')return;
 const current=e.target.closest?.('.book-dropdown');
 app.querySelectorAll('[data-book-dropdown][open]').forEach(d=>{if(d!==current)d.open=false})
}
document.addEventListener('pointerdown',closeBookDropdownsOutside,true);
document.addEventListener('click',closeBookDropdownsOutside,true);
document.addEventListener('keydown',e=>{if(page==='book'&&e.key==='Escape')app.querySelectorAll('[data-book-dropdown]').forEach(d=>d.open=false)});
function drawList(){let list=bookWordList();let root=$('#wordlist');if(!list.length){root.innerHTML=`<div class="card empty"><div class="empty-symbol">▤</div><b>${db.words.length?'該当する単語がありません':'まだ単語がありません'}</b><p class="muted">${db.words.length?'検索や絞り込みを変更してみてください。':'単語を追加するか、ChatGPTで作ったデータを取り込めます。'}</p>${!db.words.length?'<button class="primary" id="emptyadd">単語を追加</button><button class="textbtn" id="emptypaste">テキストを取り込む</button><button class="textbtn" id="emptyimport">ファイルを取り込む</button>':''}</div>`;$('#emptyadd')?.addEventListener('click',()=>setPage('add'));$('#emptyimport')?.addEventListener('click',()=>$('#file').click());$('#emptypaste')?.addEventListener('click',showPasteImport);return}root.innerHTML='<div class="list">'+list.map(w=>`<div class="wordrow"><span class="dot ${esc(w.last||'')}"></span><button class="wordmain" data-word-detail="${esc(w.id)}"><strong>${esc(w.word)}${freqBadge(w)}</strong><small>${esc(w.meaning)}</small></button><button class="icon plain" data-say="${esc(w.id)}" aria-label="${esc(w.word)} の発音">${speakerIcon}</button></div>`).join('')+'</div>';root.querySelectorAll('[data-word-detail]').forEach(b=>b.onclick=()=>showDetails(db.words.find(w=>w.id===b.dataset.wordDetail),true));root.querySelectorAll('[data-say]').forEach(b=>b.onclick=()=>speak(db.words.find(w=>w.id===b.dataset.say).word))}
const fields=[['word','英単語','reluctant'],['meaning','主要な意味','気が進まない'],['contextMeaning','本文での意味','その文章での意味'],['otherMeanings','その他の重要な意味',''],['core','コアイメージ','気持ちが向かない'],['frequency','頻出度',''],['part','品詞','形容詞'],['phonetic','発音記号','/rɪˈlʌktənt/'],['forms','派生語・語形','reluctance（名詞）'],['synonyms','類義語','unwilling（気が進まない）'],['antonyms','対義語','willing（進んで～する）'],['phrase','熟語・語法','be reluctant to do'],['example','例文','She was reluctant to leave.'],['translation','例文の和訳','彼女は立ち去るのをためらった。'],['notes','メモ','']];
function fieldHTML(f,w,required=false){let [k,label,placeholder]=f;if(k==='frequency')return `<label class="field">頻出度（大学入試の目安）<select name="frequency">${[1,2,3].map(x=>`<option value="${x}" ${freq(w)===x?'selected':''}>${x} — ${freqNames[x]}</option>`).join('')}</select></label>`;return `<label class="field">${label}${required?'':' <span class="optional">任意</span>'}${['meaning','contextMeaning','otherMeanings','example','translation','notes','forms','synonyms','antonyms'].includes(k)?`<textarea name="${k}" placeholder="${esc(placeholder)}" ${required?'required':''} rows="${k==='meaning'?2:2}">${esc(w[k]||'')}</textarea>`:`<input name="${k}" value="${esc(w[k]||'')}" placeholder="${esc(placeholder)}" ${required?'required':''} ${k==='word'?'autocapitalize="none" autocorrect="off" spellcheck="false"':''}>`}</label>`}
function renderAdd(){let w=editing?db.words.find(x=>x.id===editing)||{}:{};app.innerHTML=`<h1>${editing?'単語を編集':'単語を追加'}</h1><p class="muted">${editing?'登録内容を変更できます。':'英単語と意味だけで登録できます。'}</p>${editing?'':'<button class="secondary full section" id="pasteimport">テキストを貼り付けて取り込む</button>'}<form class="form section" id="wordform">${fields.slice(0,2).map(f=>fieldHTML(f,w,true)).join('')}<details ${editing?'open':''}><summary>詳細情報</summary><div class="form">${fields.slice(2).map(f=>fieldHTML(f,w)).join('')}</div></details><button class="primary full" type="submit">${editing?'変更を保存':'単語を登録'}</button>${editing?'<button class="danger" type="button" id="delete">単語を削除</button><button class="secondary" type="button" id="cancelEdit">戻る</button>':''}</form>${editing?'':'<div class="section"><button class="secondary full" id="import">CSV / JSONを取り込む</button></div>'}`;$('#wordform').onsubmit=e=>{e.preventDefault();let values=Object.fromEntries(new FormData(e.target));Object.keys(values).forEach(k=>values[k]=String(values[k]).trim());if(!values.word||!values.meaning){toast('単語と意味を入力してください');return}if(db.words.some(x=>x.id!==editing&&x.word.toLowerCase()===values.word.toLowerCase())){toast('同じ単語がすでに登録されています');return}if(editing){Object.assign(w,values);if(save())toast('変更を保存しました');setPage('book')}else{db.words.unshift({...values,id:uid(),addedOrder:nextAddedOrder(),score:0,good:0,mid:0,bad:0,last:null});if(save())toast('登録しました');renderAdd();$('#wordform [name="word"]').focus()}};$('#import')?.addEventListener('click',()=>$('#file').click());$('#pasteimport')?.addEventListener('click',showPasteImport);$('#cancelEdit')?.addEventListener('click',()=>setPage('book'));$('#delete')?.addEventListener('click',()=>{if(confirm('この単語を削除しますか？')){db.words=db.words.filter(x=>x.id!==editing);save();setPage('book')}})}
function openWord(id){stopSpeak();editing=id;page='add';render();window.scrollTo(0,0)}
const frequencyKey=w=>String(freq(w));
function frequencySelected(value){return value==='all'?frequencyFilter===null:frequencyFilter!==null&&frequencyFilter.has(value)}
function toggleFrequency(value){
 if(value==='all'){frequencyFilter=null;return}
 if(frequencyFilter===null)frequencyFilter=new Set([value]);
 else if(frequencyFilter.has(value)){frequencyFilter.delete(value);if(!frequencyFilter.size)frequencyFilter=null}
 else frequencyFilter.add(value)
}
function studyPool(which=mode,levels=frequencyFilter){return db.words.filter(w=>(which!=='weak'||weak(w))&&(levels===null||levels.has(frequencyKey(w))))}
function renderStudy(){
 const available=studyPool().length;
 const options=[['weighted','◈','通常テスト','苦手度を優先'],['frequency','★','頻出優先','頻出度と苦手度'],['weak','⟳','苦手単語だけ','苦手スコアあり'],['all','▤','ランダム','均等に出題']];
 app.innerHTML=`<section class="study-section"><h2>出題モード</h2><div class="study-mode-grid">${options.map(([v,i,t,d])=>`<button class="study-option ${mode===v?'selected':''}" data-mode="${v}" aria-pressed="${mode===v}"><span class="symbol" aria-hidden="true">${i}</span><span class="grow"><b>${t}</b><span class="muted">${d}</span></span>${mode===v?'<span class="check" aria-hidden="true">✓</span>':''}</button>`).join('')}</div></section>
 <section class="study-section"><h2>頻出度 <span class="study-optional">複数選択可</span></h2><div class="filter frequency-filter">${[['all','すべて'],['1','1'],['2','2'],['3','3']].map(([v,t])=>`<button data-frequency="${v}" class="${frequencySelected(v)?'active':''}" aria-pressed="${frequencySelected(v)}" aria-label="${v==='all'?'すべて':v+' '+freqNames[v]}">${t}</button>`).join('')}</div><p class="study-frequency-legend muted">1：よく出る　2：たまに出る　3：ほぼ出ない</p></section>
 <section class="study-section"><h2>問題数</h2><div class="filter study-limit">${[10,20,50,100].map(x=>`<button data-limit="${x}" class="${limit===x?'active':''}" aria-pressed="${limit===x}">${x}問</button>`).join('')}</div></section>
 <div class="study-start-wrap"><div class="study-start-inner"><div class="study-summary"><span>${available?`対象 ${available} 語・出題 ${Math.min(limit,available)} 問`:'出題条件に合う単語がありません'}</span>${db.history.length?`<span>前回 ${Math.round(db.history[0].good/db.history[0].total*100)}%</span>`:''}</div><button id="start" class="primary full" ${available?'':'disabled'}>テストを始める</button></div></div>`;
 app.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>{mode=b.dataset.mode;renderStudy()});app.querySelectorAll('[data-limit]').forEach(b=>b.onclick=()=>{limit=Number(b.dataset.limit);renderStudy()});app.querySelectorAll('[data-frequency]').forEach(b=>b.onclick=()=>{toggleFrequency(b.dataset.frequency);renderStudy()});$('#start').onclick=()=>startTest()
}
function drawWeight(w,which){if(which==='all')return 1;const score=Number(w.score);const difficulty=1+(Number.isFinite(score)?Math.max(0,score):0);return difficulty*(which==='frequency'?({1:4,2:2,3:1}[freq(w)]||1):1)}
function sample(pool,count,which='weighted'){let left=pool.slice(),out=[];while(left.length&&out.length<count){let weights=left.map(w=>drawWeight(w,which)),sum=weights.reduce((a,b)=>a+b,0),r=Math.random()*sum,i=0;while(i<left.length-1&&(r-=weights[i])>=0)i++;out.push(left.splice(i,1)[0].id)}return out}
function startTest(ids){let pool=ids?db.words.filter(w=>ids.includes(w.id)):studyPool();if(!pool.length){toast('出題できる単語がありません');return}session={queue:sample(pool,ids?pool.length:limit,ids?'weighted':mode),index:0,revealed:false,detail:false,counts:{good:0,mid:0,bad:0},answers:[],missed:[],historyId:null,busy:false};page='test';render();window.scrollTo(0,0);speak(current().word)}
function current(){return db.words.find(w=>w.id===session.queue[session.index])}
function englishText(value){
 return (String(value).match(/[A-Za-z]+(?:[A-Za-z'’.-]*[A-Za-z])?(?:[ \t]+[A-Za-z]+(?:[A-Za-z'’.-]*[A-Za-z])?)*/g)||[]).join(' ').trim()
}
function audioButton(text,extra=''){return text?`<button type="button" class="icon sound-button ${extra}" data-pronounce="${esc(text)}" aria-label="${esc(text)} の音声を再生">${speakerIcon}</button>`:''}
function bindAudio(root){root.querySelectorAll('[data-pronounce]').forEach(b=>b.onclick=e=>{e.stopPropagation();speak(b.dataset.pronounce)})}
function spokenLines(value){
 let parts=[],buffer='',depth=0;
 for(const ch of String(value)){if(ch==='('||ch==='（')depth++;if(ch===')'||ch==='）')depth=Math.max(0,depth-1);if(!depth&&/[;；,、\n]/.test(ch)){if(buffer.trim())parts.push(buffer);buffer=''}else buffer+=ch}if(buffer.trim())parts.push(buffer);
 return parts.map(part=>{
  const english=englishText(part.replace(/[（(][^）)]*[）)]/g,''));
  return `<div class="spoken-line"><span>${esc(part.trim())}</span>${audioButton(english,'tiny-sound')}</div>`
 }).join('')
}
function detailsHTML(w){
 const rows=[['意味',`<strong class="detail-meaning">${esc(w.meaning)}</strong>`],
  ['本文での意味',w.contextMeaning&&!sameMeaning(w.contextMeaning,w.meaning)?esc(w.contextMeaning):''],
  ['その他の意味',w.otherMeanings&&!sameMeaning(w.otherMeanings,w.meaning)?esc(w.otherMeanings):''],
  ['コア',coreText(w)?`（${esc(coreText(w))}）`:''],
  ['頻出度',freq(w)?freqBadge(w):''],
  ['品詞',w.part?`<strong>${esc(w.part)}</strong>`:''],
  ['発音記号',esc(w.phonetic)],
  ['派生語・語形',w.forms?spokenLines(w.forms):''],
  ['類義語',w.synonyms?spokenLines(w.synonyms):''],
  ['対義語',w.antonyms?spokenLines(w.antonyms):''],
  ['熟語・語法',w.phrase?spokenLines(w.phrase):''],
  ['例文',w.example||w.translation?`<div class="spoken-line"><strong>${esc(w.example||'')}</strong>${audioButton(englishText(w.example||''),'tiny-sound')}</div>${w.translation?`<div class="detail-translation">${esc(w.translation)}</div>`:''}`:''],
  ['メモ',esc(w.notes)]];
 return `<dl class="compact-details">${rows.filter(([,v])=>v).map(([label,value])=>`<div class="detail-row"><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>`
}
function showDetails(w,editable=false){
 if(!w)return;
 modal.classList.add('word-dialog');
 modal.innerHTML=`<div class="detail-head"><div class="grow"><h2>${esc(w.word)}</h2></div>${editable?'<button class="word-edit-small" id="detail-edit" type="button">編集</button>':''}${audioButton(w.word)}<button class="icon close-detail" aria-label="詳細を閉じる">×</button></div>${detailsHTML(w)}<button class="secondary full close-detail done-detail">閉じる</button>`;
 modal.querySelectorAll('.close-detail').forEach(b=>b.onclick=()=>modal.close());const edit=modal.querySelector('#detail-edit');if(edit)edit.onclick=()=>{modal.close();openWord(w.id)};bindAudio(modal);modal.showModal()
}
let detailBackdropPress=false;
function outsideDetail(e){
 if(!modal.classList.contains('word-dialog')||e.target!==modal)return false;
 const r=modal.getBoundingClientRect();
 return e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom
}
modal.addEventListener('pointerdown',e=>{detailBackdropPress=outsideDetail(e)});
modal.addEventListener('click',e=>{if(detailBackdropPress&&outsideDetail(e))modal.close();detailBackdropPress=false});
modal.addEventListener('close',()=>{detailBackdropPress=false;modal.classList.remove('word-dialog','rating-dialog');stopSpeak()});
function renderTest(){let w=current(),s=session;app.innerHTML=`<div class="row testtop"><button id="quit" aria-label="テストを終了">✕</button><div class="test-number"><span class="muted">問題</span><strong>${s.index+1} / ${s.queue.length}</strong></div><div class="test-correct" aria-label="正解数 ${s.counts.good}問"><span class="muted">正解</span><strong>${s.counts.good}問</strong></div></div><div id="flash" class="flash ${s.revealed?'revealed':''}" tabindex="0" role="group" aria-label="${s.revealed?'答えを確認して分類':'タップで答えを表示'}"><div class="flash-meta"><div class="previous-rating" aria-label="前回の判定：${validRating(w.last)?ratingLabels[w.last]:'未出題'}"><span>前回</span>${validRating(w.last)?mark(w.last):'<span class="mark pending">—</span>'}</div><div class="test-frequency"><span>出る順</span>${freqBadge(w)}</div></div><button class="icon soft speaker" aria-label="発音を再生" id="speaker">${speakerIcon}</button><div class="word">${esc(w.word)}</div>${s.revealed?`<div class="answer">${esc(w.meaning)}</div>${testMeaningExtras(w)}${w.part?`<div class="part">${esc(w.part)}</div>`:''}<button class="detail-toggle" id="detail">詳細を見る</button>`:'<p class="hint">画面をタップして答えを見る</p>'}</div><div class="ratings"><button class="rate bad" data-rate="bad" ${s.revealed?'':'disabled'}><b>×</b>分からない <small>←</small></button><button class="rate mid" data-rate="mid" ${s.revealed?'':'disabled'}><b>△</b>微妙 <small>↑</small></button><button class="rate good" data-rate="good" ${s.revealed?'':'disabled'}><b>○</b>知ってた <small>→</small></button></div><p class="rating-note">${s.revealed?'画面をスワイプ、またはボタンで判定':'答えを表示してから判定'}</p>`;$('#quit').onclick=()=>setPage('study');$('#speaker').onclick=e=>{e.stopPropagation();speak(w.word)};$('#detail')?.addEventListener('click',e=>{e.stopPropagation();showDetails(w)});let card=$('#flash');card.onkeydown=e=>{if(e.target!==card)return;if(!s.revealed&&[' ','Enter'].includes(e.key)){e.preventDefault();s.revealed=true;renderTest()}else if(s.revealed&&['ArrowRight','ArrowLeft','ArrowUp'].includes(e.key)){e.preventDefault();rate({ArrowRight:'good',ArrowLeft:'bad',ArrowUp:'mid'}[e.key])}};app.querySelectorAll('[data-rate]').forEach(b=>b.onclick=()=>rate(b.dataset.rate))}
function swipeRating(dx,dy){
 if(dy<=-38&&Math.abs(dy)>=Math.abs(dx)*.85)return 'mid';
 if(Math.abs(dx)>=48&&Math.abs(dx)>Math.abs(dy))return dx>0?'good':'bad';
 return null
}
let testGesture=null;
function clearTestGesture(){
 const g=testGesture;testGesture=null;
 if(g?.card){g.card.style.transition='';g.card.style.transform='';g.card.style.background=''}
}
document.addEventListener('pointerdown',e=>{
 if(page!=='test'||modal.open||!session||session.busy||e.isPrimary===false||e.button>0)return;
 if(e.target.closest('button,input,select,textarea,a,dialog'))return;
 const card=$('#flash');if(!card)return;
 testGesture={id:e.pointerId,x:e.clientX,y:e.clientY,card,session,index:session.index,revealed:session.revealed,moved:false};
 try{app.setPointerCapture(e.pointerId)}catch{}
 if(session.revealed)card.style.transition='none'
});
document.addEventListener('pointermove',e=>{
 const g=testGesture;if(!g||g.id!==e.pointerId)return;
 const dx=e.clientX-g.x,dy=e.clientY-g.y;
 if(Math.hypot(dx,dy)>12)g.moved=true;
 if(!g.revealed)return;
 const k=swipeRating(dx,dy);
 const x=Math.max(-110,Math.min(110,dx*.35)),y=Math.max(-90,Math.min(65,dy*.30));
 g.card.style.transform=`translate(${x}px,${y}px) rotate(${x*.065}deg)`;
 g.card.style.background=k==='good'?'#e8f6ee':k==='bad'?'#fff0ef':k==='mid'?'#fff7e4':'white'
});
document.addEventListener('pointerup',e=>{
 const g=testGesture;if(!g||g.id!==e.pointerId)return;
 const dx=e.clientX-g.x,dy=e.clientY-g.y,moved=g.moved||Math.hypot(dx,dy)>12;
 clearTestGesture();
 try{if(app.hasPointerCapture(e.pointerId))app.releasePointerCapture(e.pointerId)}catch{}
 if(page!=='test'||modal.open||session!==g.session||session.index!==g.index||session.busy)return;
 if(!g.revealed){if(!moved){session.revealed=true;renderTest()}return}
 const k=swipeRating(dx,dy);if(k)rate(k)
});
document.addEventListener('pointercancel',e=>{if(testGesture?.id===e.pointerId)clearTestGesture()});
function rate(k){
 let s=session;if(!s||s.busy||!s.revealed||page!=='test'||!validRating(k))return;
 s.busy=true;let w=current(),beforeScore=n(w.score),prior=recent(w);
 s.answers.push({id:w.id,rating:k,beforeScore,prior});
 s.counts[k]++;w[k]=n(w[k])+1;w.last=k;w.score=Math.max(0,beforeScore+deltas[k]);w.recent=[...prior,k].slice(-12);
 if(k!=='good')s.missed.push(w.id);
 s.index++;s.revealed=false;s.detail=false;s.busy=false;
 if(s.index>=s.queue.length){stopSpeak();s.historyId=uid();db.history.unshift({id:s.historyId,date:Date.now(),total:s.queue.length,...s.counts});db.history=db.history.slice(0,100);page='result';save();render();window.scrollTo(0,0)}
 else{save();renderTest();window.scrollTo(0,0);speak(current().word)}
}
function correctRating(index,k){
 let s=session,a=s?.answers[index];if(page!=='result'||!a||!validRating(k)||a.rating===k)return false;
 let w=db.words.find(v=>v.id===a.id);if(!w)return false;
 let old=a.rating;
 w[old]=Math.max(0,n(w[old])-1);w[k]=n(w[k])+1;w.last=k;
 w.score=Math.max(0,a.beforeScore+deltas[k]);w.recent=[...a.prior,k].slice(-12);
 s.counts[old]--;s.counts[k]++;a.rating=k;
 s.missed=s.answers.filter(x=>x.rating!=='good').map(x=>x.id);
 let h=db.history.find(v=>v.id===s.historyId);if(h)Object.assign(h,s.counts);
 save();return true
}
function showRatingEditor(index){
 let a=session.answers[index],w=db.words.find(v=>v.id===a.id);if(!w)return;
 modal.classList.add('rating-dialog');
 modal.innerHTML=`<div class="modalbody"><div class="row between"><h2>判定を修正</h2><button class="icon plain" id="cancelrating" aria-label="閉じる">×</button></div><strong class="rating-word">${esc(w.word)}</strong><span>${esc(w.meaning)}</span><div class="rating-editor">${['bad','mid','good'].map(k=>`<button class="rate ${k} ${a.rating===k?'chosen':''}" data-new-rating="${k}" aria-pressed="${a.rating===k}"><b>${marks[k]}</b>${ratingLabels[k]}</button>`).join('')}</div></div>`;
 modal.querySelector('#cancelrating').onclick=()=>modal.close();
 modal.querySelectorAll('[data-new-rating]').forEach(b=>b.onclick=()=>{let y=window.scrollY;let changed=correctRating(index,b.dataset.newRating);modal.close();if(changed){renderResult();window.scrollTo(0,y);toast('判定を修正しました')}});
 modal.showModal()
}
function renderResult(){
 let s=session,c=s.counts,total=s.queue.length,g=c.good/total*100,m=c.mid/total*100;
 app.innerHTML=`<h1>テスト結果</h1><p class="muted">${total}問のテストが完了しました。</p>
 <section class="card result-overview"><div class="ring" style="background:conic-gradient(var(--good) 0% ${g}%,#e6ad42 ${g}% ${g+m}%,var(--bad) ${g+m}% 100%)" role="img" aria-label="正解 ${c.good}問、微妙 ${c.mid}問、不正解 ${c.bad}問"><div class="ringinner"><strong>${Math.round(g)}%</strong><span class="muted">正答率</span></div></div><div class="result-stats">${['good','mid','bad'].map(k=>`<div class="result-count">${mark(k)}<span>${ratingLabels[k]}</span><b>${c[k]}問</b></div>`).join('')}</div></section>
 <section class="section result-section"><div class="row between result-heading"><h2>回答一覧</h2><span class="muted">○△×をタップして修正</span></div><div class="list">${s.answers.map((a,i)=>{let w=db.words.find(v=>v.id===a.id);return w?`<div class="wordrow result-row"><span class="result-index">${i+1}</span><button class="wordmain result-word" data-result-word="${i}"><strong>${esc(w.word)}</strong><small>${w.part?`<span class="pos-tag">${esc(w.part)}</span>`:''}${esc(w.meaning)}</small></button><button class="result-mark ${a.rating}" data-result-rating="${i}" aria-label="${esc(w.word)}：${ratingLabels[a.rating]}、判定を変更">${marks[a.rating]}</button></div>`:''}).join('')}</div></section>
 <div class="actions result-actions"><button id="retry" class="primary" ${!s.missed.length?'disabled':''}>苦手単語を再テスト（${s.missed.length}語）</button><button class="secondary" id="finish">テスト選択に戻る</button></div>`;
 app.querySelectorAll('[data-result-word]').forEach(b=>b.onclick=()=>showDetails(db.words.find(w=>w.id===s.answers[Number(b.dataset.resultWord)].id)));
 app.querySelectorAll('[data-result-rating]').forEach(b=>b.onclick=()=>showRatingEditor(Number(b.dataset.resultRating)));
 $('#retry').onclick=()=>startTest(s.missed);$('#finish').onclick=()=>setPage('study')
}
function parseCSV(t){let rows=[],row=[],field='',quoted=false;for(let i=0;i<t.length;i++){let c=t[i];if(quoted){if(c==='"'&&t[i+1]==='"'){field+='"';i++}else if(c==='"')quoted=false;else field+=c}else if(c==='"'&&field==='')quoted=true;else if(c===','){row.push(field);field=''}else if(c==='\n'||c==='\r'){if(c==='\r'&&t[i+1]==='\n')i++;row.push(field);if(row.some(x=>x.trim()))rows.push(row);row=[];field=''}else field+=c}if(quoted)throw Error('CSVの引用符が閉じられていません');row.push(field);if(row.some(x=>x.trim()))rows.push(row);if(rows.length<2)throw Error('CSVにデータがありません');let keys=rows.shift().map(x=>x.trim().toLowerCase());return rows.map(r=>Object.fromEntries(keys.map((k,i)=>[k,r[i]??''])))}
const aliases={word:['word','english','単語','英単語'],meaning:['meaning','definition','意味','日本語','日本語訳','主要な意味'],contextMeaning:['contextMeaning','contextmeaning','context_meaning','本文での意味','文脈での意味'],otherMeanings:['otherMeanings','othermeanings','other_meanings','その他の意味','その他の重要な意味'],core:['core','core_meaning','coremeaning','コア','コアイメージ'],frequency:['frequency','freq','頻出度','出やすさ'],part:['part','pos','品詞'],phonetic:['phonetic','ipa','pronunciation','発音記号'],forms:['forms','derivatives','派生語','語形'],synonyms:['synonyms','synonym','類義語','同義語'],antonyms:['antonyms','antonym','対義語'],phrase:['phrase','phrases','熟語','語法'],example:['example','例文'],translation:['translation','和訳','例文の和訳'],notes:['notes','note','メモ']};
function importRows(rows,allowUpdates=true){
 if(!Array.isArray(rows))throw Error('単語の配列が必要です');
 const previousWords=db.words.map(w=>({...w}));
 const existing=new Map(db.words.map(w=>[w.word.toLowerCase(),w]));
 const parsed=rows.map(raw=>{if(!raw||typeof raw!=='object')return null;let values={};for(let [k,keys] of Object.entries(aliases)){let key=keys.find(x=>raw[x]!=null);values[k]=String(key?raw[key]:'').trim()}values.frequency=storedFreq(values)?String(storedFreq(values)):'';return {raw,values}}).filter(x=>x?.values.word&&x.values.meaning);
 const enrich=parsed.filter(({values})=>existing.has(values.word.toLowerCase())&&(values.frequency||values.core||values.contextMeaning||values.otherMeanings));
 const update=allowUpdates&&enrich.length>0&&confirm('登録済みの単語情報も更新しますか？（意味・頻出度・詳細を更新し、学習成績はそのまま残します）');
 if(!allowUpdates&&parsed.every(({raw})=>validAddedOrder(raw)))parsed.sort((a,b)=>a.raw.addedOrder-b.raw.addedOrder);
 let added=0,updated=0,skip=rows.length-parsed.length;
 for(let {raw,values} of parsed){const key=values.word.toLowerCase(),old=existing.get(key);
  if(old){if(update&&(values.frequency||values.core||values.contextMeaning||values.otherMeanings)){let changed=false;for(const [k,v] of Object.entries(values)){if(k!=='word'&&v&&old[k]!==v){old[k]=v;changed=true}}if(changed)updated++;else skip++}else skip++;continue}
  const w={...values,frequency:String(freq(values)),id:uid(),addedOrder:nextAddedOrder(),score:n(raw.score),good:n(raw.good),mid:n(raw.mid),bad:n(raw.bad),last:validRating(raw.last)?raw.last:null,recent:recent(raw)};db.words.push(w);existing.set(key,w);added++
 }
 if(!save()){db.words=previousWords;return false}bookFilters={rating:null,frequency:null,part:null};query='';setPage('book');toast(added+'語を追加・'+updated+'語を更新・'+skip+'語をスキップ');return true
}

function parsePastedCSV(text){
 let t=String(text??'').replace(/^\uFEFF/,'').trim();
 if(!t)throw Error('CSVテキストを貼り付けてください');
 // ChatGPT code blocks may be copied with their Markdown fences.
 const fenced=t.match(/^```(?:csv|text|plaintext)?[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/i);
 if(fenced)t=fenced[1].replace(/^\uFEFF/,'');
 const rows=parseCSV(t);
 const has=(row,field)=>aliases[field].some(k=>String(row[k]??'').trim());
 if(!rows.some(r=>has(r,'word')&&has(r,'meaning')))throw Error('英単語と意味がありません。word,meaning の見出しを含むCSVを貼り付けてください');
 return rows;
}
function showPasteImport(){
 modal.innerHTML='<div class="modalbody"><h2>テキストを取り込む</h2><p class="muted">ChatGPTで作ったCSVをコピーして貼り付けてください。</p><label class="field">CSVテキスト<textarea id="pastecsv" rows="7" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="word,meaning,frequency&#10;theory,理論,1"></textarea></label><button class="secondary" id="readclipboard">クリップボードから貼り付け</button><p class="muted" id="pasteerror" role="status" hidden></p><button class="primary" id="submitpaste">取り込む</button><button class="textbtn" id="cancelpaste">キャンセル</button></div>';
 if(!modal.open)modal.showModal();
 const input=$('#pastecsv'),error=$('#pasteerror');
 const showError=message=>{error.textContent=message;error.hidden=!message};
 if(!navigator.clipboard?.readText)$('#readclipboard').hidden=true;
 $('#readclipboard').onclick=async()=>{
  try{const value=await navigator.clipboard.readText();if(!modal.open||$('#pastecsv')!==input)return;if(!value.trim()){showError('クリップボードにテキストがありません。');return}input.value=value;showError('')}
  catch{if(modal.open&&$('#pastecsv')===input)showError('直接入力欄を長押しして貼り付けてください。')}
 };
 input.oninput=()=>showError('');
 $('#submitpaste').onclick=()=>{try{const rows=parsePastedCSV(input.value);if(importRows(rows))modal.close();else showError('保存できませんでした。空き容量を確認してください。')}catch(err){showError(err.message)}};
 $('#cancelpaste').onclick=()=>modal.close()
}

$('#file').onchange=async e=>{let f=e.target.files[0];e.target.value='';if(!f)return;try{let t=(await f.text()).replace(/^\uFEFF/,'');let data=f.name.toLowerCase().endsWith('.json')||/^[\s]*[\[{]/.test(t)?JSON.parse(t):parseCSV(t);if(Array.isArray(data.words)&&Array.isArray(data.history)){if(!confirm('バックアップの単語を追加します。同じ単語は現在のデータを優先します。'))return;if(db.history.length===0)db.history=data.history.filter(x=>x&&Number.isFinite(x.total)&&x.total>0&&Number.isFinite(x.good)).slice(0,100);importRows(data.words,false)}else importRows(Array.isArray(data)?data:data.words)}catch(err){toast('取り込み失敗：'+err.message)}};
function resetStudyRecords(){
 const previous=db;
 db={...db,words:db.words.map(w=>({...w,score:0,good:0,mid:0,bad:0,last:null,recent:[]})),history:[]};
 if(!save()){db=previous;return false}
 session=null;
 return true
}
function download(name,data,type){let url=URL.createObjectURL(new Blob([data],{type}));let a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000)}
$('#backup').onclick=()=>{modal.innerHTML='<div class="modalbody"><h2>データ管理</h2><p class="muted">単語とテスト記録はこのブラウザに保存されます。端末を変更する前にバックアップしてください。</p><button class="secondary" id="export">バックアップを保存（JSON）</button><button class="secondary" id="modalpaste">テキストを取り込む</button><button class="secondary" id="modalimport">CSV / JSONを取り込む</button><button class="secondary" id="template">CSVテンプレートを保存</button><button class="danger" id="resetstudy">学習成績をリセット</button><button class="primary" id="closemodal">閉じる</button></div>';modal.showModal();$('#closemodal').onclick=()=>modal.close();$('#resetstudy').onclick=()=>{if(!confirm('全単語の正誤履歴・苦手スコア・テスト結果を初期化します。登録した単語・意味・詳細は残ります。実行しますか？'))return;if(resetStudyRecords()){modal.close();setPage(page==='result'?'study':page==='add'?'book':page);toast('学習成績をリセットしました')}};$('#export').onclick=()=>download('wordbook-backup.json',JSON.stringify(db,null,2),'application/json');$('#modalpaste').onclick=showPasteImport;$('#modalimport').onclick=()=>{modal.close();$('#file').click()};$('#template').onclick=()=>{const sampleWord={word:'reluctant',meaning:'気が進まない',contextMeaning:'ためらっている',otherMeanings:'乗り気でない',core:'気持ちが向かない',frequency:'2',part:'形容詞',phonetic:'/rɪˈlʌktənt/',forms:'reluctance',synonyms:'unwilling',antonyms:'willing',phrase:'be reluctant to do',example:'She was reluctant to leave.',translation:'彼女は立ち去るのをためらった。'};const csvCell=v=>'"'+String(v??'').replace(/"/g,'""')+'"';download('wordbook-template.csv','\uFEFF'+fields.map(f=>f[0]).join(',')+'\n'+fields.map(f=>csvCell(sampleWord[f[0]])).join(',')+'\n','text/csv;charset=utf-8')}};
render();
