(()=>{
'use strict';

const el=id=>document.getElementById(id);
const status=t=>el('cloudStatus').textContent=t;
const sessionKey='haru-cloud-session-v1';

let cfg={},session=null,revision=null,baseline='',
busy=false,blocked=false,timer,ready=false;
let refreshPending=null;

const snap=()=>JSON.stringify(db);
const dirty=()=>ready&&snap()!==baseline;

function valid(x){
 return x&&x.months&&Array.isArray(x.bookings)
 &&Array.isArray(x.expenses)&&x.invest&&x.sim;
}

function forgetSession(){
 try{localStorage.removeItem(sessionKey);}catch{}
}

function setSession(x){
 session={
  ...x,
  expires:Date.now()+1000*(x.expires_in||3600)
 };
 try{
  localStorage.setItem(sessionKey,JSON.stringify({
   url:cfg.url,session
  }));
 }catch{}
}

async function req(path,method='GET',body,auth=true){
 const headers={
  apikey:cfg.key,
  'Content-Type':'application/json'
 };

 if(auth){
  if(!session)throw Error('로그인이 필요합니다.');
  if(Date.now()>=session.expires-60000)await refresh();
  headers.Authorization='Bearer '+session.access_token;
 }

 if(path.startsWith('/rest/')){
  headers.Prefer='return=representation';
 }

 const res=await fetch(cfg.url+path,{
  method,headers,
  body:body===undefined?undefined:JSON.stringify(body),
  cache:'no-store'
 });

 const raw=await res.text();
 let data;

 try{data=JSON.parse(raw)}catch{data=raw;}

 if(!res.ok){
  throw Error(data?.msg||data?.message||
  data?.error_description||('HTTP '+res.status));
 }

 return data;
}

async function refresh(){
 if(!refreshPending){
  refreshPending=(async()=>{
   const run=async()=>{
    try{
     const saved=JSON.parse(
      localStorage.getItem(sessionKey)||'null'
     );

     if(saved?.url===cfg.url &&
        saved.session?.user?.id===session?.user?.id &&
        saved.session.expires>Date.now()+60000 &&
        saved.session.refresh_token!==session.refresh_token){
      session=saved.session;
      return;
     }
    }catch{}

    setSession(await req(
     '/auth/v1/token?grant_type=refresh_token',
     'POST',
     {refresh_token:session.refresh_token},
     false
    ));
   };

   try{
    if(navigator.locks){
     await navigator.locks.request('haru-session-refresh',run);
    }else{
     await run();
    }
   }finally{
    refreshPending=null;
   }
  })();
 }

 return refreshPending;
}

const rowPath=()=>'/rest/v1/haru_state?user_id=eq.'
 +encodeURIComponent(session.user.id);

async function read(){
 const rows=await req(
  rowPath()+'&select=payload,revision,updated_at'
 );
 return rows[0]||null;
}

function apply(row){
 ready=false;

 if(row){
  if(!valid(row.payload))throw Error('서버 데이터 형식 오류');
  db=row.payload;
  revision=row.revision;
 }else{
  db=structuredClone(seed);
  revision=null;
 }

 el('month').value=localToday().slice(0,7);
 el('marketExtra').value=db.marketSettings?.extra||0;
 el('marketGuestFee').value=db.marketSettings?.fee||0;

 initMonth();
 investSettings();
 render();

 baseline=snap();
 blocked=false;
 ready=true;

 status(row
 ?'동기화 완료 · '+new Date(row.updated_at).toLocaleString('ko-KR')
 :'새 계정 · 기존 JSON 백업을 불러오세요.');
}

function showApp(){
 el('appMain').hidden=false;
 el('cloudLogin').hidden=true;
 el('cloudActions').hidden=false;
}

async function sync(force=false){
 if(!ready||busy||blocked)return false;
 if(!dirty()&&!force)return true;

 busy=true;
 clearTimeout(timer);
 const sent=snap();

 try{
  let rows;

  if(revision===null){
   rows=await req('/rest/v1/haru_state','POST',{
    user_id:session.user.id,
    payload:JSON.parse(sent),
    revision:1,
    updated_at:new Date().toISOString()
   });
  }else{
   rows=await req(
    rowPath()+'&revision=eq.'+revision,
    'PATCH',{
     payload:JSON.parse(sent),
     revision:revision+1,
     updated_at:new Date().toISOString()
    }
   );
  }

  if(!rows?.length){
   blocked=true;
   status('동시 수정 감지 · JSON 백업 후 서버 최신 데이터를 불러오세요.');
   return false;
  }

  revision=rows[0].revision;
  baseline=sent;
  status('자동 저장 완료 · '+new Date().toLocaleTimeString('ko-KR'));
  return true;

 }catch(e){
  status('동기화 실패 · JSON 백업을 권장합니다. '+e.message);
  return false;
 }finally{
  busy=false;

  if(dirty()&&!blocked){
   timer=setTimeout(()=>sync(),8000);
  }
 }
}

window.cloudChanged=()=>{
 if(!ready||!dirty()||blocked)return;

 clearTimeout(timer);
 status('변경사항 저장 대기 중…');
 timer=setTimeout(()=>sync(),700);
};

async function check(){
 if(!ready||busy||blocked)return;

 if(dirty()){
  await sync();
  return;
 }

 busy=true;

 try{
  const row=await read();

  if(row&&row.revision!==revision){
   if(dirty())return;

   const active=document.activeElement;

   if(editing!==null||
      ['INPUT','SELECT','TEXTAREA'].includes(active?.tagName)){
    status('다른 기기에서 변경됨 · 입력 완료 후 최신 데이터를 불러오세요.');
    return;
   }

   apply(row);
  }

 }catch(e){
  status('서버 확인 실패 · '+e.message);
 }finally{
  busy=false;
 }
}

el('cu').value='https://uxarbgicrvanwrjsuinb.supabase.co';
el('ck').value='sb_publishable_m_3STDrdXzD_9MQHHyzmQA_e6RARvlC';

try{
 const saved=JSON.parse(
  localStorage.getItem('haru-cloud-config')||'{}'
 );
 el('ce').value=saved.email||'';
}catch{}

el('loginBtn').onclick=async()=>{
 if(busy)return;

 busy=true;
 el('loginBtn').disabled=true;

 try{
  const url=el('cu').value.trim().replace(/\/$/,'');
  const key=el('ck').value.trim();
  const email=el('ce').value.trim();

  if(!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url)
  ||!key.startsWith('sb_publishable_')){
   throw Error('Supabase URL 및 공개 API 키를 확인하세요.');
  }

  cfg={url,key,email};

  status('로그인 중…');

  setSession(await req(
   '/auth/v1/token?grant_type=password',
   'POST',
   {email,password:el('cp').value},
   false
  ));

  const row=await read();

  try{
   localStorage.setItem(
    'haru-cloud-config',JSON.stringify(cfg)
   );
  }catch{}

  el('cp').value='';
  showApp();
  apply(row);

 }catch(e){
  session=null;
  forgetSession();
  status('로그인 실패 · '+e.message);
 }finally{
  busy=false;
  el('loginBtn').disabled=false;
 }
};

async function restoreSession(){
 if(busy)return;

 let saved;

 try{
  saved=JSON.parse(
   localStorage.getItem(sessionKey)||'null'
  );
 }catch{return;}

 if(!saved?.session?.refresh_token||
    !saved.session.user?.id||
    saved.url!==el('cu').value.trim())return;

 busy=true;
 el('loginBtn').disabled=true;

 try{
  cfg={
   url:el('cu').value.trim(),
   key:el('ck').value.trim(),
   email:el('ce').value.trim()
  };

  session=saved.session;

  status('자동 로그인 중…');

  const row=await read();

  showApp();
  apply(row);

 }catch(e){
  session=null;
  el('appMain').hidden=true;
  el('cloudLogin').hidden=false;
  el('cloudActions').hidden=true;
  status('자동 로그인 실패 · 다시 로그인해 주세요. '+e.message);
 }finally{
  busy=false;
  el('loginBtn').disabled=false;
 }
}

el('syncBtn').onclick=async()=>{
 if(busy)return;

 if(blocked){
  status('충돌 상태입니다. JSON 백업 후 최신 데이터를 불러오세요.');
  return;
 }

 if(dirty()||revision===null){
  await sync(true);
 }else{
  await check();
 }
};

el('pullBtn').onclick=async()=>{
 if(!ready||busy)return;

 if((dirty()||blocked)&&
 !confirm('미저장 변경사항을 버리고 서버 데이터로 교체할까요?')){
  return;
 }

 busy=true;

 try{
  const row=await read();
  apply(row);
 }catch(e){
  status('불러오기 실패 · '+e.message);
 }finally{
  busy=false;
 }
};

el('logoutBtn').onclick=async()=>{
 if(busy)return;

 if(dirty()&&!(await sync())&&
 !confirm('미저장 변경사항이 있습니다. 로그아웃할까요?')){
  return;
 }

 ready=false;
 clearTimeout(timer);

 try{
  await req('/auth/v1/logout','POST',{});
 }catch{}

 forgetSession();

 session=null;
 db=structuredClone(seed);
 revision=null;
 baseline='';
 blocked=false;

 el('appMain').hidden=true;
 el('cloudActions').hidden=true;
 el('cloudLogin').hidden=false;

 status('로그아웃 완료');
};

restoreSession();

setInterval(()=>{
 if(document.visibilityState==='visible')check();
},20000);

document.addEventListener('visibilitychange',()=>{
 if(document.visibilityState==='visible')check();
});

window.addEventListener('online',()=>check());

window.addEventListener('beforeunload',e=>{
 if(dirty()){
  e.preventDefault();
  e.returnValue='';
 }
});

})();
