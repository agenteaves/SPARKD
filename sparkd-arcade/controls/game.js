import { enterCompetition, hasPendingEntry, recoverMobilePayment } from './paid-entry.js?build=20261215priority-fee';
import { COMPETITION_RULES, ARENA_LEVELS } from '../anti-cheat/competition-replay.mjs';
import { applyRunnerInput, makeRunner, nextRandom, runnerStep, STEP, GROUND } from '../anti-cheat/runner-simulator.mjs';


(()=>{'use strict';
const canvas=document.getElementById('game'),ctx=canvas.getContext('2d'),overlay=document.getElementById('overlay'),startBtn=document.getElementById('start'),heading=document.getElementById('heading'),message=document.getElementById('message'),scoreEl=document.getElementById('score'),bestEl=document.getElementById('best'),livesEl=document.getElementById('lives'),pauseBtn=document.getElementById('pause');

// Optional Solana wallet preview. No paywall or reward eligibility is enabled here.
const SPARKD_MINT='BMU2rhUtANRS1hYKC1pQgxjcJ2Pn9PQURcf8CcRVpump';
const walletConnect=document.getElementById('connectWallet'),walletRefresh=document.getElementById('refreshWallet'),walletDisconnect=document.getElementById('disconnectWallet'),walletStatus=document.getElementById('walletStatus');
let connectedWallet=null,connectedProvider=null,walletGeneration=0,connecting=false,registeredName='',profileReady=false;

const mobileKey='sparkd-elites-mobile-pending-v1';
const mobileSessionKey='sparkd-elites-mobile-session-v1';
const mobileFlowKey='sparkd-elites-mobile-flow-v1';
const mobileHandoffKey='sparkd-elites-mobile-handoff-v1';
const mobileWallets={phantom:'phantom://v1/',solflare:'https://solflare.com/ul/v1/'};
const alphabet='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58encode(bytes){let n=0n;for(const b of bytes)n=n*256n+BigInt(b);let s='';while(n){s=alphabet[Number(n%58n)]+s;n/=58n}for(const b of bytes){if(b!==0)break;s='1'+s}return s}
function b58decode(s){if(typeof s!=='string'||s.length>20000)throw Error('Invalid wallet response');let n=0n;for(const c of s){const i=alphabet.indexOf(c);if(i<0)throw Error('Invalid base58');n=n*58n+BigInt(i)}const a=[];while(n){a.unshift(Number(n%256n));n/=256n}for(const c of s){if(c!=='1')break;a.unshift(0)}return Uint8Array.from(a)}
const randomId=()=>Array.from(crypto.getRandomValues(new Uint8Array(24)),x=>x.toString(16).padStart(2,'0')).join('');
let pendingMobileSign=null;
const MOBILE_SIGN_TTL=270000;
const MOBILE_CONNECT_TTL=600000;
function saveMobile(p){localStorage.setItem(mobileKey,JSON.stringify(p))}
function resetMobile(){try{localStorage.removeItem(mobileKey)}catch{}pendingMobileSign=null;walletConnect.textContent='CONNECT WALLET';document.getElementById('phantomMobile').textContent='PHANTOM MOBILE';document.getElementById('solflareMobile').textContent='SOLFLARE MOBILE'}
function mobileReturn(p){const u=new URL(location.pathname,location.origin);u.searchParams.set('wallet_return',p.id);return u.href}
function launchMobile(p,method,params){
  saveMobile(p);
  try{sessionStorage.setItem(mobileFlowKey,p.id)}catch{}
  const url=new URL(mobileWallets[p.wallet]+method);
  for(const [name,value] of Object.entries({...params,redirect_link:mobileReturn(p)})){
    url.searchParams.set(name,value);
  }
  setWalletStatus('Approve in your wallet app, then return to this browser.');
  location.assign(url.href);
}
function prepareMobileSign(p,params){
  saveMobile({...p,params});
  const button=document.getElementById(p.wallet+'Mobile');
  pendingMobileSign={p,params};
  button.textContent='SIGN IN WITH '+p.wallet.toUpperCase();
  setWalletStatus('Wallet connected. Tap '+button.textContent+' to approve the sign-in message.');
}
const mobileCryptoReady=import('https://cdn.jsdelivr.net/npm/tweetnacl@1.0.3/+esm').then(m=>m.default);mobileCryptoReady.catch(()=>{});async function mobileCrypto(){return mobileCryptoReady}
async function startMobile(wallet){if(connecting)return;connecting=true;try{const nacl=await mobileCrypto();const pair=nacl.box.keyPair();const p={wallet,id:randomId(),created:Date.now(),stage:'connect',secret:b58encode(pair.secretKey),pub:b58encode(pair.publicKey)};launchMobile(p,'connect',{app_url:location.origin,dapp_encryption_public_key:p.pub,cluster:'mainnet-beta'})}catch(e){setWalletStatus('Wallet connection unavailable: '+e.message)}finally{connecting=false}}
function storeMobileSession(address,token,id){
  const session={address,token,id};
  try{sessionStorage.setItem(mobileSessionKey,JSON.stringify(session))}catch{}
  return session;
}
function shareMobileSession(address,token,id){
  const session=storeMobileSession(address,token,id);
  try{
    localStorage.setItem(mobileHandoffKey,JSON.stringify({...session,expiresAt:Date.now()+90000}));
    setTimeout(()=>{
      try{
        const handoff=JSON.parse(localStorage.getItem(mobileHandoffKey)||'null');
        if(handoff?.id===id)localStorage.removeItem(mobileHandoffKey);
      }catch{}
    },90000);
  }catch{}
}
function pendingMobileSession(){
  try{
    const current=JSON.parse(sessionStorage.getItem(mobileSessionKey)||'null');
    if(current?.token&&current.address)return current;
    const handoff=JSON.parse(localStorage.getItem(mobileHandoffKey)||'null');
    if(handoff?.token&&handoff.address&&handoff.expiresAt>Date.now()&&
       handoff.id===sessionStorage.getItem(mobileFlowKey)){
      localStorage.removeItem(mobileHandoffKey);
      return storeMobileSession(handoff.address,handoff.token,handoff.id);
    }
  }catch{}
  return null;
}
const paymentHandoffKey='sparkd-payment-handoff-v2';
let paymentReturnBusy=false,paymentError='',paymentProgress='';
function paymentHandoff(){
  try{const p=JSON.parse(localStorage.getItem(paymentHandoffKey)||'null');if(p&&p.expires>Date.now())return p;if(p)localStorage.removeItem(paymentHandoffKey);}catch{}return null;
}
async function handlePaymentReturn(){
  const q=new URL(location.href).searchParams,id=q.get('payment_return');
  if(!id||paymentReturnBusy)return;
  paymentReturnBusy=true;
  let failure='';
  try{
    const h=paymentHandoff();
    if(!h||h.id!==id)throw Error('Payment approval expired. Reconnect and check payment status.');
    if(q.has('errorCode'))throw Error('Payment approval cancelled. No new payment was sent.');
    if(connectedWallet&&connectedWallet!==h.wallet)throw Error('Reconnect the wallet that approved this payment.');
    const nacl=await mobileCrypto();
    const plain=nacl.box.open.after(b58decode(q.get('data')),b58decode(q.get('nonce')),b58decode(h.provider.shared));
    if(!plain)throw Error('Invalid payment response.');
    const data=JSON.parse(new TextDecoder().decode(plain));
    sessionStorage.setItem('sparkd-payment-quote:'+h.wallet,JSON.stringify(h.quote));
    await recoverMobilePayment(h.wallet,b58decode(data.transaction),h.message,b58encode);
    sessionStorage.setItem('sparkd-payment-wallet',JSON.stringify(h.provider));
    storeMobileSession(h.wallet,h.token,id);
    if(!connectedWallet)await finishWalletConnection(h.wallet,null,h.token);
    if(connectedWallet===h.wallet&&!paying){paymentError='';paidEntryButton.click();}
  }catch(e){failure=e.message;console.warn('SPARKD payment return failed');}
  finally{
    if(paymentHandoff()?.id===id)localStorage.removeItem(paymentHandoffKey);
    history.replaceState(null,'',location.pathname);paymentReturnBusy=false;
    if(failure){await handleMobileReturn();paymentError=failure;syncEntry();showPlayIssue(failure);}
  }
}
async function mobilePaymentProvider(wallet){
  const p=JSON.parse(sessionStorage.getItem('sparkd-payment-wallet')||'null');
  if(!p||p.address!==wallet||!p.walletSession||!p.pub)return null;
  return {signTransaction:async transaction=>{
    const nacl=await mobileCrypto(),nonce=nacl.randomBytes(24);
    const raw=transaction.serialize({requireAllSignatures:false,verifySignatures:false});
    const payload=nacl.box.after(new TextEncoder().encode(JSON.stringify({session:p.walletSession,transaction:b58encode(raw)})),nonce,b58decode(p.shared));
    const id=randomId(),redirect=new URL(location.pathname,location.origin);
    redirect.searchParams.set('payment_return',id);
    const quote=JSON.parse(sessionStorage.getItem('sparkd-payment-quote:'+wallet)||'null');
    if(!quote)throw Error('Missing payment quote.');
    if(paymentHandoff())throw Error('A wallet approval is already pending. Return from your wallet or wait for it to expire.');
    const expires=Math.min(Date.parse(quote.expiresAt),Date.now()+270000);
    localStorage.setItem(paymentHandoffKey,JSON.stringify({id,wallet,expires,quote,provider:p,token:serverToken,message:b58encode(transaction.serializeMessage())}));
    setTimeout(()=>{if(paymentHandoff()?.id===id&&Date.now()>=expires)localStorage.removeItem(paymentHandoffKey);else paymentHandoff();},Math.max(0,expires-Date.now()+100));
    const url=new URL(mobileWallets[p.wallet]+'signTransaction');
    for(const [k,v] of Object.entries({dapp_encryption_public_key:p.pub,nonce:b58encode(nonce),payload:b58encode(payload),redirect_link:redirect.href}))url.searchParams.set(k,v);
    location.assign(url.href);
    throw Error('Approve in your wallet app, then return here. Do not request another payment while approval is pending.');
  }};
}
async function handleMobileReturn(){
  if(connecting||connectedWallet)return;
  const url=new URL(location.href);
  const query=url.searchParams;
  const id=query.get('wallet_return');
  connecting=true;
  try{
    const pending=JSON.parse(localStorage.getItem(mobileKey)||'null');
    const age=Date.now()-pending?.created;
    const valid=pending&&Object.prototype.hasOwnProperty.call(mobileWallets,pending.wallet)&&age>=0&&
      age<=(pending.stage==='sign'?MOBILE_SIGN_TTL:MOBILE_CONNECT_TTL);
    if(!id){
      const session=pendingMobileSession();
      if(session){
        await finishWalletConnection(session.address,null,session.token);
        return;
      }
      if(valid&&pending.stage==='sign'&&pending.params)prepareMobileSign(pending,pending.params);
      else if(!valid)resetMobile();
      return;
    }
    if(!valid||pending.id!==id||query.has('errorCode'))throw Error('Wallet approval expired or cancelled');
    const nacl=await mobileCrypto();
    const shared=pending.stage==='connect'?
      nacl.box.before(b58decode(query.get(pending.wallet+'_encryption_public_key')),b58decode(pending.secret)):
      b58decode(pending.shared);
    const plain=nacl.box.open.after(b58decode(query.get('data')),b58decode(query.get('nonce')),shared);
    if(!plain)throw Error('Invalid wallet response');
    const data=JSON.parse(new TextDecoder().decode(plain));
    if(pending.stage==='connect'){
      if(b58decode(data.public_key).length!==32||typeof data.session!=='string')throw Error('Invalid wallet session');
      const challenge=await authCall('challenge',{wallet:data.public_key});
      const nonce=nacl.randomBytes(24);
      const message=b58encode(new TextEncoder().encode(challenge.message));
      const payload=nacl.box.after(new TextEncoder().encode(JSON.stringify({
        session:data.session,message,display:'utf8'
      })),nonce,shared);
      prepareMobileSign({
        wallet:pending.wallet,id:pending.id,stage:'sign',created:Date.now(),
        shared:b58encode(shared),address:data.public_key,challenge:challenge.id,pub:pending.pub,walletSession:data.session
      },{dapp_encryption_public_key:pending.pub,nonce:b58encode(nonce),payload:b58encode(payload)});
      return;
    }
    if(pending.stage!=='sign')throw Error('Invalid stage');
    const verified=await authCall('verify',{id:pending.challenge,signature:data.signature});
    if(!verified.token)throw Error('Wallet sign-in failed');
    sessionStorage.setItem('sparkd-payment-wallet',JSON.stringify({wallet:pending.wallet,address:pending.address,shared:pending.shared,pub:pending.pub,walletSession:pending.walletSession}));
    shareMobileSession(pending.address,verified.token,id);
    resetMobile();
    await finishWalletConnection(pending.address,null,verified.token);
  }catch(error){
    clearWallet();
    setWalletStatus('Wallet not connected: '+error.message);
  }finally{
    if(id)history.replaceState(null,'',location.pathname);
    connecting=false;
  }
}
function walletProvider(){return window.phantom?.solana||window.solflare||window.solana||null}
function showPlayIssue(message){
  const msg=String(message||'An unexpected problem occurred. Refresh the page and try again.').slice(0,600);
  let dialog=document.getElementById('sparkdIssueDialog');
  if(!dialog){
    dialog=document.createElement('dialog');dialog.id='sparkdIssueDialog';
    dialog.setAttribute('aria-labelledby','sparkdIssueTitle');
    dialog.style.cssText='max-width:min(90vw,460px);width:90%;padding:24px;border:2px solid #74e99a;border-radius:16px;background:#101c16;color:#fff;z-index:2147483647;font:16px system-ui';
    const title=document.createElement('h2');title.id='sparkdIssueTitle';title.textContent='SPARKD ELITES — Action needed';
    const body=document.createElement('p');body.id='sparkdIssueText';body.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.5';
    const close=document.createElement('button');close.type='button';close.textContent='OK';close.style.cssText='padding:12px 24px;background:#74e99a;color:#101c16;border:0;border-radius:8px;font-weight:bold';close.onclick=()=>dialog.close();
    dialog.append(title,body,close);document.body.append(dialog);
  }
  document.getElementById('sparkdIssueText').textContent=msg;
  try{if(!dialog.open)dialog.showModal();}catch{window.alert(msg);}
}
function setWalletStatus(s){walletStatus.textContent=s;if(/wallet (connection unavailable|not connected|sign-in expired)|select refresh profile to retry|wallet connection failed/i.test(s))showPlayIssue(s);}
function clearWallet(){
paymentError='';paymentProgress='';try{if(paymentHandoff()?.wallet===connectedWallet)localStorage.removeItem(paymentHandoffKey);}catch{}
try{
  sessionStorage.removeItem(mobileSessionKey);
  sessionStorage.removeItem('sparkd-payment-wallet');
  sessionStorage.removeItem(mobileFlowKey);
  const handoff=JSON.parse(localStorage.getItem(mobileHandoffKey)||'null');
  if(handoff?.address===connectedWallet)localStorage.removeItem(mobileHandoffKey);
}catch{}
if(serverToken)void authCall('logout').catch(()=>{});serverToken='';serverUsed=0;profileReady=false;paidMode=false;entryOpen=false;entered=false;activeRun=null;resetMobile();registeredName='';playerName.value='';best=0;bestEl.textContent='0';walletGeneration++;connectedWallet=null;connectedProvider=null;walletConnect.hidden=false;walletRefresh.hidden=true;walletDisconnect.hidden=true;setWalletStatus('Disconnected. Connect a wallet to play.');if(state==='playing'||state==='paused')exitGame();syncEntry()}
async function refreshSparkdBalance(){
  const generation=walletGeneration;
  const wallet=connectedWallet;
  if(!wallet)return;
  setWalletStatus('Checking SPARKD balance…');
  try{
    const response=await fetch('https://uxpbgzksfizkyxubctep.supabase.co/functions/v1/sparkd-balance',{
      method:'POST',
      headers:{apikey:scoreKey,'Content-Type':'application/json'},
      body:JSON.stringify({owner:wallet}),
      signal:typeof AbortSignal.timeout==='function'?AbortSignal.timeout(18000):undefined
    });
    if(!response.ok)throw Error('Balance service unavailable');
    const {balance}=await response.json();
    if(typeof balance!=='string'||!/^\d+(?:\.\d+)?$/.test(balance)||!Number.isFinite(Number(balance))){
      throw Error('Invalid balance response');
    }
    if(generation!==walletGeneration)return;
    const tokens=Number(balance).toLocaleString(undefined,{maximumFractionDigits:6});
    setWalletStatus('Wallet '+wallet.slice(0,5)+'…'+wallet.slice(-5)+' · '+tokens+' SPARKD');
  }catch{
    if(generation===walletGeneration){
      setWalletStatus('Wallet connected. Balance temporarily unavailable. You can still play.');
    }
  }
}
async function connectSelectedWallet(provider){
 if(!provider||typeof provider.connect!=='function'){setWalletStatus('Choose Phantom or Solflare below to approve in your wallet app.');return}if(connecting)return;connecting=true;
 try{
  setWalletStatus('Waiting for wallet connection approval…');
  const response=await provider.connect();
  const address=(response?.publicKey||provider.publicKey)?.toString();
  if(!address||!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address))throw Error('Wallet returned an invalid Solana address');
  if(provider.publicKey?.toString()!==address)throw Error('Wallet changed');
  const challenge=await authCall('challenge',{wallet:address});
  setWalletStatus('Approve the sign-in message in your wallet.');
  const signed=await provider.signMessage(new TextEncoder().encode(challenge.message),'utf8');
  const verified=await authCall('verify',{id:challenge.id,signature:b58encode(signed.signature||signed)});
  if(provider.publicKey?.toString()!==address)throw Error('Wallet changed');
  await finishWalletConnection(address,provider,verified.token);
 }catch(err){setWalletStatus('Wallet not connected: '+(err.message||'Connection cancelled'))}finally{connecting=false;}
}
const walletListeners=new WeakSet();
async function finishWalletConnection(address,provider,token){
  if(!token)throw Error('Wallet sign-in failed');
  serverToken=token;
  walletGeneration++;
  connectedWallet=address;
  connectedProvider=provider;
  profileReady=false;
  if(provider&&!walletListeners.has(provider)){
    walletListeners.add(provider);
    provider.on?.('disconnect',()=>{if(connectedProvider===provider)clearWallet()});
    provider.on?.('accountChanged',account=>{
      if(connectedProvider===provider&&account?.toString()!==connectedWallet)clearWallet();
    });
  }
  walletConnect.hidden=true;
  walletRefresh.hidden=false;
  walletDisconnect.hidden=false;
  syncEntry();
  await refreshWalletProfile();
}
let refreshingGeneration;
async function refreshWalletProfile(){
  const generation=walletGeneration;
  if(!serverToken||refreshingGeneration===generation)return;
  refreshingGeneration=generation;
  walletRefresh.disabled=true;
  setWalletStatus('Loading your player profile…');
  try{
    try{await authenticatedProfile()}
    catch(error){
      if(error.status===401)throw error;
      if(generation!==walletGeneration)return;
      await authenticatedProfile();
    }
    if(generation===walletGeneration)void refreshSparkdBalance();
  }catch(error){
    if(generation===walletGeneration){
      if(error.status===401){clearWallet();setWalletStatus('Wallet sign-in expired. Sign in again.')}
      else setWalletStatus('Wallet connected. Select Refresh Profile to retry.');
    }
  }finally{
    if(refreshingGeneration===generation){
      refreshingGeneration=undefined;
      walletRefresh.disabled=false;
    }
  }
}
walletRefresh.addEventListener('click',refreshWalletProfile);
walletDisconnect.addEventListener('click',async()=>{const provider=connectedProvider;clearWallet();try{await provider?.disconnect?.()}catch{}});

// Game-only long-press suppression; text selection remains available elsewhere on the page.
const gameWrap=document.getElementById('gameWrap'),fullscreenBtn=document.getElementById('fullscreen');
gameWrap.addEventListener('contextmenu',e=>e.preventDefault());
gameWrap.addEventListener('selectstart',e=>e.preventDefault());
gameWrap.addEventListener('dragstart',e=>e.preventDefault());
function syncFullscreenButton(){const active=document.fullscreenElement===gameWrap||document.webkitFullscreenElement===gameWrap;fullscreenBtn.textContent=active?'⛶ EXIT':'⛶ FULL';fullscreenBtn.setAttribute('aria-label',active?'Exit fullscreen mode':'Enter fullscreen landscape mode')}
document.addEventListener('fullscreenchange',syncFullscreenButton);
document.addEventListener('webkitfullscreenchange',syncFullscreenButton);
const rotateHint=document.getElementById('rotateHint');
function needsLandscape(){return matchMedia('(pointer: coarse)').matches&&window.innerHeight>window.innerWidth}
function syncRotateHint(){rotateHint.hidden=true;if(needsLandscape()&&state==='playing'){togglePause();message.textContent='Rotate your phone sideways, then tap RESUME. Your current attempt is paused.'}}
window.addEventListener('resize',syncRotateHint);
window.addEventListener('orientationchange',syncRotateHint);
document.addEventListener('fullscreenchange',syncRotateHint);
async function enterPlayLandscape(){if(!matchMedia('(pointer: coarse)').matches)return;try{if(document.fullscreenElement!==gameWrap&&document.webkitFullscreenElement!==gameWrap){if(gameWrap.requestFullscreen)await gameWrap.requestFullscreen();else if(gameWrap.webkitRequestFullscreen)await gameWrap.webkitRequestFullscreen()}if(screen.orientation?.lock)await screen.orientation.lock('landscape')}catch{}finally{syncFullscreenButton();syncRotateHint()}}
function leavePlayLandscape(){try{screen.orientation?.unlock?.()}catch{}try{if(document.fullscreenElement===gameWrap)document.exitFullscreen().catch(()=>{});else if(document.webkitFullscreenElement===gameWrap)document.webkitExitFullscreen()}catch{}}
fullscreenBtn.addEventListener('click',async()=>{
 try{
  const active=document.fullscreenElement===gameWrap||document.webkitFullscreenElement===gameWrap;
  if(active){if(document.exitFullscreen)await document.exitFullscreen();else if(document.webkitExitFullscreen)document.webkitExitFullscreen();return}
  if(gameWrap.requestFullscreen)await gameWrap.requestFullscreen();else if(gameWrap.webkitRequestFullscreen)await gameWrap.webkitRequestFullscreen();else throw Error('Fullscreen is not supported by this browser');
  try{if(screen.orientation&&typeof screen.orientation.lock==='function')await screen.orientation.lock('landscape')}catch{ /* Landscape lock may be restricted by the browser or OS. */ }
 }catch(err){document.getElementById('runDiagnostics').textContent='Fullscreen unavailable: '+(err.message||'Use your browser fullscreen option')+'. Rotate your phone sideways to play.'}
 finally{syncFullscreenButton()}
});
const W=800,H=420,ground=GROUND;let orbs=0,runInvalid=false,runReason='';let state='ready',score=0,lives=5,best=0,speed=280,elapsed=0,last=0,items=[],invulnerable=0,duckHeld=false;
try{best=Math.max(0,Number(null)||0)}catch{}bestEl.textContent=best;
let runner,hero;
const heroArt=new Image();heroArt.src='../sparkd-man-ai/sparkd-removebg-preview.png';let heroArtReady=false;heroArt.onload=()=>{heroArtReady=true};heroArt.onerror=()=>{heroArtReady=false};
// Deterministic game simulation. Seed is public and is NOT an anti-cheat secret.
const MAX_STEPS=12,MAX_EVENTS=12000;let accumulator=0,runSeed=0,runSteps=0,runEvents=[],lastRun=null,modeTrace=[],runStartedAt=0;const LEVELS=[{name:'Neon Avenue',seconds:25,monster:'IRON WRAITH'},{name:'Storm Circuit',seconds:25,monster:'THUNDER REAPER'},{name:'Apocalypse Highway',seconds:25,monster:'ABYSS TITAN'}];let level=0;let invincibleCharge=false,invincibleTime=0;let soundOn=true,audioCtx=null,particles=[];const arenaFrame=document.getElementById('arena3d'),runnerFrame=document.getElementById('runner3d');let arenaResultReceived=false,runner3dReady=false,arenaLoadTimer=null;let spaceKills=0,spaceOrbs=0,spaceMothers=0,spaceReplay=null,bossReplays=[];let mode='runner',boss=null,bossTier=0,bossShots=[],weapons=[],arenaX=400,moveLeft=false,moveRight=false,fireHeld=false,fireCooldown=0,bossClock=0,bossInvuln=0,bossAttack=null,bossAttackTimer=0,bossFlash=0,bossProjectiles=[],bossProjectileTimer=0;
function rand(a,b){return a+nextRandom(runner)*(b-a)}
function seedRun(){runSeed=competitionSession?.seed??(crypto.getRandomValues(new Uint32Array(1))[0]||1);runSteps=0;accumulator=0}
function resetRunnerStage(seed){
  runner=makeRunner(seed,level);
  runner.score=score;
  runner.orbs=orbs;
  runner.lives=lives;
  hero=runner.hero;
  syncRunnerState();
}
function syncRunnerState(){
  ({score,orbs,lives,speed,elapsed,items,invulnerable,duck:duckHeld,
    shieldCharge:invincibleCharge,shieldTime:invincibleTime}=runner);
}
function runnerInput(action){
  applyRunnerInput(runner,action);
  recordInput(action);
  syncRunnerState();
}
const nameKey='sparkd-runner-player-name-v1';
function walletNameKey(wallet){return 'sparkd-wallet-name-v1:'+wallet}
function restoreWalletName(){registeredName='';playerName.value='';best=0;try{best=Math.max(0,Number(localStorage.getItem('sparkd-wallet-best-v1:'+connectedWallet))||0)}catch{}bestEl.textContent=best;try{const saved=localStorage.getItem(walletNameKey(connectedWallet));if(saved&&/^[a-zA-Z0-9 _-]{3,16}$/.test(saved)){registeredName=saved;playerName.value=saved}}catch{}}
const playerName=document.getElementById('playerName');const registerName=document.getElementById('registerName');const entryStatus=document.getElementById('entryStatus');let attemptPending=false;
function weekKey(now=new Date()){const parts=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);const v=Object.fromEntries(parts.map(p=>[p.type,p.value]));const d=new Date(Date.UTC(+v.year,+v.month-1,+v.day));d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);return d.toISOString().slice(0,10)}
function attemptKey(wallet){return 'sparkd-weekly-v1:'+wallet+':'+weekKey()+':testreset20261205b'}
let serverToken='',serverUsed=0,activeRun=null,competitionSession=null;
let paidMode=false,entryOpen=false,entered=false,paying=false;
const paidEntryButton=document.getElementById('paidEntry');async function authCall(action,args={}){const r=await fetch('https://uxpbgzksfizkyxubctep.supabase.co/functions/v1/sparkd-elites-auth',{method:'POST',headers:{apikey:scoreKey,'Content-Type':'application/json'},body:JSON.stringify({action,token:serverToken,...args}),signal:typeof AbortSignal.timeout==='function'&&['profile','entry_status','reserve','entry_quote','entry_bind','entry_confirm','finish_competition','finish'].includes(action)?AbortSignal.timeout(15000):undefined});const d=await r.json();if(!r.ok){const error=Error((d.error||'Server unavailable')+(d.reason?' — '+d.reason:''));error.status=r.status;throw error}return d}function attemptsUsed(wallet){return serverUsed}async function authenticatedProfile(){const generation=walletGeneration;const d=await authCall('profile');if(generation!==walletGeneration)return;registeredName=d.profile?.username||'';playerName.value=registeredName;paidMode=d.paidEntryEnabled===true;
profileReady=false;entryOpen=false;entered=false;
serverUsed=Number(d.stats?.used)||0;best=Number(d.stats?.best)||0;bestEl.textContent=best;syncEntry();
if(paidMode&&registeredName){
  const status=await authCall('entry_status');
  if(generation!==walletGeneration)return;
  entryOpen=status.open===true;entered=status.entered===true;
}
profileReady=true;serverUsed=Number(d.stats?.used)||0;best=Number(d.stats?.best)||0;bestEl.textContent=best;syncEntry()}
async function checkGameCompatibility(){
  if(!window.isSecureContext||!window.crypto?.getRandomValues||typeof fetch!=='function')throw Error('This browser lacks secure web features. Open the game in an updated browser over HTTPS.');
  if(!window.PointerEvent)throw Error('This browser lacks the pointer controls required for gameplay. Update your browser.');
  try{
    for(const storage of [localStorage,sessionStorage]){const key='sparkd-compatibility-test';storage.setItem(key,'1');storage.removeItem(key);}
  }catch{throw Error('Browser storage is blocked. Enable site storage or use a regular browser window.');}
  const canvas=document.createElement('canvas');
  const gl=canvas.getContext('webgl2');
  if(!gl)throw Error('This device or browser does not support WebGL 2, required for the boss battles. Enable hardware acceleration or try another device.');
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  try{await import('https://cdn.jsdelivr.net/npm/three@0.170.0/+esm');}
  catch{throw Error('The 3D game library could not load. Check your internet connection or browser content blockers and retry.');}
}
paidEntryButton.addEventListener('click',async()=>{
  if(paying||!serverToken||!connectedWallet)return;
  const wallet=connectedWallet,generation=walletGeneration;
  paymentError='';paymentProgress='';paying=true;syncEntry();
  let failure='';
  try{
    if(!hasPendingEntry(wallet)){if(paymentHandoff())throw Error('Wallet approval pending. Return from your wallet or wait for the quote to expire.');await checkGameCompatibility();}
    if(generation!==walletGeneration)return;
    const complete=await enterCompetition({wallet,provider:connectedProvider||await mobilePaymentProvider(wallet),call:authCall,
      encodeSignature:b58encode,isCurrent:()=>generation===walletGeneration,
      update:message=>{if(generation===walletGeneration){paymentProgress=message;entryStatus.textContent=message;console.info('SPARKD payment stage:',message.split('…')[0]);}}});
    if(complete&&generation===walletGeneration){await authenticatedProfile();startBtn.scrollIntoView({block:'center'});}
  }catch(error){if(generation===walletGeneration)failure=error.message}
  finally{paying=false;paymentProgress='';if(generation===walletGeneration){paymentError=failure;if(failure){console.warn('SPARKD payment interrupted');if(!failure.startsWith('Approve in your wallet app'))showPlayIssue(failure);}}syncEntry();}
});
function syncEntry(){
  document.getElementById('walletOptions').hidden=!!connectedWallet;
  walletRefresh.textContent=profileReady?'REFRESH PROFILE & BALANCE':'REFRESH PROFILE';
  const pendingEntry=hasPendingEntry(connectedWallet);
  paidEntryButton.hidden=!paidMode||!registeredName||entered||(!entryOpen&&!pendingEntry);
  paidEntryButton.disabled=paying;
  paidEntryButton.textContent=pendingEntry?'CHECK SOL PAYMENT':'GET $3 QUOTE IN SOL';
playerName.disabled=!profileReady||!!registeredName||attemptPending;registerName.hidden=true;startBtn.disabled=attemptPending||paying;if(state==='ready'){
    if(!registeredName)startBtn.textContent='START GAME';
    else if(paidMode&&!entryOpen)startBtn.textContent='COMPETITION CLOSED';
    else if(paidMode&&!entered)startBtn.textContent='ENTRY REQUIRED';
    else startBtn.textContent=connectedWallet&&attemptsUsed(connectedWallet)>=3?'CHECK WEEKLY ATTEMPTS':'START GAME';
  }document.getElementById('weeklyAttempts').textContent=paidMode&&!entered?'Three attempts unlock after your SOL payment is confirmed.':connectedWallet?attemptsUsed(connectedWallet)+' / 3 attempts used · '+(3-attemptsUsed(connectedWallet))+' remaining · Week of '+weekKey()+' · Resets Monday (Central Time) · Server limit':'Connect wallet to see weekly attempts';entryStatus.textContent=connectedWallet&&!entered&&(paymentError||paymentProgress)?(paymentError||paymentProgress):!connectedWallet?'Connect your wallet first.':!profileReady?(registeredName?'WELCOME BACK, '+registeredName+' · Checking competition status.':'Loading your player profile.'):!registeredName?'Enter your hero username, then press START GAME.':paidMode&&!entryOpen?'WELCOME BACK, '+registeredName+' · Competition is closed.':paidMode&&!entered?'WELCOME BACK, '+registeredName+' · Get a SOL quote, then approve the entry payment in your wallet.':'WELCOME BACK, '+registeredName; }async function registerPlayerName(value,generation){
  if(!/^[a-zA-Z0-9 _-]{3,16}$/.test(value))throw Error('Use 3–16 letters, numbers, spaces, underscores or hyphens.');
  const wallet=connectedWallet;
  const response=await fetch(elitesApi+'rpc/sparkd_elites_username_available',{method:'POST',headers:{apikey:scoreKey,'Content-Type':'application/json'},body:JSON.stringify({p_name:value,p_wallet:wallet})});
  if(!response.ok)throw Error('Username check unavailable. Please try again.');
  const available=await response.json();
  if(generation!==walletGeneration||wallet!==connectedWallet)throw Error('Wallet changed.');
  if(available!==true)throw Error('Username in use. Choose a different username.');
  await authCall('register',{username:value});
  if(generation!==walletGeneration)return;
  await authenticatedProfile();
}
playerName.addEventListener('input',()=>syncEntry());
document.getElementById('phantomMobile').addEventListener('click',e=>{e.preventDefault();if(!connectedWallet)chooseWallet('phantom')});document.getElementById('solflareMobile')?.addEventListener('click',e=>{e.preventDefault();if(!connectedWallet)chooseWallet('solflare')});async function chooseWallet(wallet){
if(pendingMobileSign?.p.wallet===wallet){
  const {p,params}=pendingMobileSign;
  if(Date.now()-p.created<=MOBILE_SIGN_TTL){
    launchMobile({...p,params},'signMessage',params);
    return;
  }
  resetMobile();
}
const provider=wallet==='phantom'?(window.phantom?.solana||(window.solana?.isPhantom?window.solana:null)):(window.solflare||(window.solana?.isSolflare?window.solana:null));if(provider?.connect){resetMobile();await connectSelectedWallet(provider)}else await startMobile(wallet)}queueMicrotask(async()=>{if(new URL(location.href).searchParams.has('payment_return')){await handlePaymentReturn();}else await handleMobileReturn();});
window.addEventListener('storage',event=>{
  if(event.key===mobileHandoffKey&&event.newValue&&!document.hidden)void handleMobileReturn();
  if(event.key==='sparkd-runner-sol-entry-v1:'+connectedWallet&&event.newValue&&!document.hidden&&!paying&&!paymentReturnBusy)paidEntryButton.click();
});
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden){if(new URL(location.href).searchParams.has('payment_return'))void handlePaymentReturn();else {void handleMobileReturn();if(connectedWallet&&hasPendingEntry(connectedWallet)&&!paying)paidEntryButton.click();}}
});
try{localStorage.removeItem(nameKey)}catch{}playerName.value='';
function cleanName(value){return String(value||'').replace(/[^a-zA-Z0-9 _-]/g,'').trim().slice(0,16)}
playerName.addEventListener('change',()=>{playerName.value=cleanName(playerName.value)});
const scoreApi='https://uxpbgzksfizkyxubctep.supabase.co/rest/v1/sparkd_arcade_scores';const scoreKey='sb_publishable_wf4FFwp5uV0ppQ140WE6NA_TzNQzl2J';
const elitesApi='https://uxpbgzksfizkyxubctep.supabase.co/rest/v1/';
async function loadServerProfile(){const wallet=connectedWallet,generation=walletGeneration;try{const headers={apikey:scoreKey};const [p,r]=await Promise.all([fetch(elitesApi+'sparkd_elites_profiles?select=username&wallet=eq.'+encodeURIComponent(wallet),{headers}),fetch(elitesApi+'sparkd_elites_runs?select=verified_score&wallet=eq.'+encodeURIComponent(wallet)+'&order=verified_score.desc&limit=1',{headers})]);if(!p.ok||!r.ok)throw Error('Profile unavailable');const [profiles,runs]=await Promise.all([p.json(),r.json()]);if(generation!==walletGeneration||wallet!==connectedWallet)return;if(profiles[0]?.username){registeredName=profiles[0].username;playerName.value=registeredName;syncEntry()}if(runs[0]){best=Math.max(best,Number(runs[0].verified_score)||0);bestEl.textContent=best}}catch{if(generation===walletGeneration)entryStatus.textContent+=' · Server profile unavailable; local test mode.'}}
let rankingRequest=0;
async function refreshOnlineScores(){
  const request=++rankingRequest,status=document.getElementById('onlineScoreStatus');
  try{
    const verification=await fetch('https://uxpbgzksfizkyxubctep.supabase.co/functions/v1/sparkd-elites-auth',{
      method:'POST',headers:{apikey:scoreKey,'Content-Type':'application/json'},
      body:JSON.stringify({action:'verified_top5'})
    });
    const result=await verification.json();
    if(request!==rankingRequest)return;
    const list=document.getElementById('onlineEntries');
    list.replaceChildren();
    if(verification.status===404&&result.error==='Verified rankings unavailable'){
      status.textContent='The Top 5 opens with the paid competition.';
      return;
    }
    if(!verification.ok||!Array.isArray(result.entries))throw Error('Rankings unavailable');
    for(const entry of result.entries){
      const li=document.createElement('li');
      li.textContent=entry.username+' — '+Number(entry.score).toLocaleString()+' pts';
      list.append(li);
    }
    status.textContent=result.entries.length?
      'Verified scores from paid entries · Top 5 qualify for SOL prizes':'No verified scores from paid entries this week.';
  }catch{
    if(request===rankingRequest)status.textContent='Global rankings unavailable. Retry refresh.';
  }
}
const pendingScores=new Map(),scoreSending=new Set();
const scorePrefix='sparkd-pending-score-v1:';
async function retryPendingScores(){
 if(!connectedWallet||!serverToken)return;
 const wallet=connectedWallet;
 try{for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k?.startsWith(scorePrefix+wallet+':')){const v=JSON.parse(localStorage.getItem(k));if(v?.wallet===wallet&&v.run)pendingScores.set(k,v)}}}catch{}
 for(const [key,p] of pendingScores){
  if(p.wallet!==wallet||connectedWallet!==wallet||scoreSending.has(key)||p.permanent)continue;
  scoreSending.add(key);
  try{const result=await authCall(p.action,p.args);if(result.ok!==true)throw Error('No server confirmation');pendingScores.delete(key);try{localStorage.removeItem(key)}catch{}if(connectedWallet===wallet){await refreshOnlineScores();if(state==='ready')message.textContent='Score accepted by server: '+(result.score??p.value).toLocaleString();}}
  catch(e){if([400,404,409,413,422].includes(e.status)){p.permanent=true;try{localStorage.setItem(key,JSON.stringify(p))}catch{}}if(connectedWallet===wallet){document.getElementById('onlineScoreStatus').textContent='Score pending: '+e.message;window.sparkdSystemIssue?.('SCORE-01','Score not confirmed. Replay retained for recovery. Reference: '+p.run+' — '+e.message);}}
  finally{scoreSending.delete(key)}
 }
}
function submitOnlineScore(name,value){const run=activeRun;activeRun=null;if(!run||!serverToken||!connectedWallet)return;const p={wallet:connectedWallet,run,value,action:competitionSession?'finish_competition':'finish',args:competitionSession?{run,replay:lastRun}:{run,score:value}};const key=scorePrefix+p.wallet+':'+run;pendingScores.set(key,p);try{localStorage.setItem(key,JSON.stringify(p))}catch{window.sparkdSystemIssue?.('SCORE-02','Replay could not be saved to device storage. Keep this page open until submission is confirmed.')}void retryPendingScores()}
setInterval(()=>{if(!document.hidden)void retryPendingScores()},15000);
window.addEventListener('online',()=>void retryPendingScores());
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void retryPendingScores()});
document.getElementById('refreshOnlineScores').addEventListener('click',refreshOnlineScores);refreshOnlineScores();document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshOnlineScores()});setInterval(()=>{if(!document.hidden)refreshOnlineScores()},30000);
function recordCompletedRun(){
  // Official scores are never accepted from browser-local totals.
  // Keep the run diagnostics and personal best, but no shadow leaderboards.
  const name=registeredName;
  submitOnlineScore(name,Math.floor(score));
}

function reset(){document.getElementById('roll').hidden=true;invincibleCharge=false;invincibleTime=0;syncInvincibleButton();document.body.classList.remove('boss-controls');clearTimeout(arenaLoadTimer);if(runnerFrame.contentWindow)runnerFrame.contentWindow.postMessage({type:'sparkd-runner-reset'},location.origin);runnerFrame.hidden=!runner3dReady;arenaFrame.hidden=true;arenaFrame.removeAttribute('src');canvas.hidden=runner3dReady;arenaResultReceived=false;particles=[];spaceKills=0;spaceOrbs=0;spaceMothers=0;spaceReplay=null;bossReplays=[];mode='runner';boss=null;bossTier=0;bossShots=[];weapons=[];arenaX=400;fireHeld=false;moveLeft=false;moveRight=false;bossClock=0;bossInvuln=0;bossAttack=null;bossAttackTimer=0;bossFlash=0;bossProjectiles=[];bossProjectileTimer=0;seedRun();runEvents=[];modeTrace=[];runStartedAt=0;runInvalid=false;runReason='';orbs=0;score=0;level=0;lives=5;resetRunnerStage(runSeed);updateHud()}
function syncInvincibleButton(){const btn=document.getElementById('invincible');if(!btn)return;const available=mode==='runner'&&level>0&&state==='playing'&&(invincibleCharge||invincibleTime>0);btn.hidden=!available;btn.disabled=!invincibleCharge;btn.textContent=invincibleTime>0?'🟢 SHIELD '+Math.ceil(invincibleTime)+'s':'🛡️ INVINCIBLE';btn.setAttribute('aria-label',invincibleTime>0?'Invincible for '+Math.ceil(invincibleTime)+' more seconds':'Activate six seconds of invincibility')}
function activateInvincible(){if(state!=='playing'||mode!=='runner'||level===0||!invincibleCharge||invincibleTime>0)return;runnerInput('invincible');tone(780,.25,'sine',.08);syncInvincibleButton()}
function savePersonalBest(){const current=Math.floor(score);if(Number.isFinite(current)&&current>best){best=current;try{if(connectedWallet)localStorage.setItem('sparkd-wallet-best-v1:'+connectedWallet,String(best))}catch{}}}
function updateHud(){if(mode==='space')sendArena('score-sync',Math.floor(score));savePersonalBest();syncInvincibleButton();scoreEl.textContent=Math.floor(score);bestEl.textContent=Math.floor(best);livesEl.textContent=lives;document.getElementById('runnerScore').textContent=Math.floor(score);document.getElementById('runnerLives').textContent=lives;document.getElementById('orbProgress').textContent=(orbs%5)+'/5';document.getElementById('levelProgressFill').style.width=((mode==='boss'||mode==='space')?100:Math.min(100,elapsed/LEVELS[level].seconds*100))+'%';document.getElementById('levelProgress').setAttribute('aria-valuenow',String(Math.round((mode==='boss'||mode==='space')?100:Math.min(100,elapsed/LEVELS[level].seconds*100))));document.getElementById('phaseTimer').textContent=mode==='space'?'SPACE WAR · FOUR BLASTERS':mode==='boss'?(arenaFrame.hidden?'BOSS '+(bossTier+1)+'/3':'3D BOSS')+' · '+Math.ceil(bossClock)+'s':'LEVEL '+(level+1)+'/'+LEVELS.length+' · '+LEVELS[level].name+' · BOSS IN '+Math.max(0,Math.ceil(LEVELS[level].seconds-elapsed))+'s'}
function exitGame(){state='ready';activeRun=null;competitionSession=null;leavePlayLandscape();rotateHint.hidden=true;sendArena('pause');try{window.SPARKDMusic?.stop()}catch{}reset();state='ready';heading.textContent='SPARKD ELITES';message.textContent='Connect your wallet and create a username to play.';startBtn.textContent='START GAME';overlay.hidden=false;pauseBtn.textContent='Ⅱ PAUSE';syncEntry();document.getElementById('walletPanel').scrollIntoView({block:'center'})}

async function begin(){
  if(attemptPending||state==='playing'||state==='paused')return;
  if(!profileReady||!serverToken||!connectedWallet){
    syncEntry();
    document.getElementById('walletPanel').scrollIntoView({block:'center'});
    return;
  }
  const generation=walletGeneration;
  const requestedName=playerName.value.trim();
  attemptPending=true;
  syncEntry();
  startBtn.textContent='STARTING…';
  message.textContent='Checking your weekly attempts with the server…';
  let failure='';
  try{
    // Refresh the server quota even if the tab stayed open through Monday.
    await authenticatedProfile();
    if(generation!==walletGeneration)return;
    if(!registeredName){await registerPlayerName(requestedName,generation);if(generation!==walletGeneration)return;if(!registeredName)throw Error('Username registration incomplete. Please retry.');}
    if(paidMode&&(!entryOpen||!entered)){failure='An active competition entry is required.';return}
    if(serverUsed>=3){
      failure='All three weekly attempts used. Return Monday.';
      return;
    }
    await checkGameCompatibility();
    if(generation!==walletGeneration)return;
    if(needsLandscape()){failure='Rotate your phone sideways before pressing START GAME. Enable auto-rotate if needed. No attempt has been used.';return;}
    const result=await authCall('reserve');
    if(generation!==walletGeneration)return;
    activeRun=result.run.id;
    const {seed,rulesVersion}=result.run;
    competitionSession=rulesVersion===COMPETITION_RULES&&Number.isInteger(seed)&&seed>=1&&seed<=0xffffffff?
      {runId:activeRun,seed,rulesVersion}:null;
    serverUsed=Number(result.run.attempt);
    reset();
    runStartedAt=performance.now();
    state='playing';
    overlay.hidden=true;
    pauseBtn.textContent='Ⅱ PAUSE';
    syncRotateHint();
    // Do not change fullscreen or orientation after reserving a paid attempt.
  }catch(err){
    if(generation!==walletGeneration)return;
    state='ready';
    overlay.hidden=false;
    leavePlayLandscape();
    failure='Unable to start game: '+(err.message||'Server unavailable.');
  }finally{
    attemptPending=false;
    syncEntry();
    if(failure){if(!registeredName&&generation===walletGeneration)playerName.value=requestedName;syncEntry();entryStatus.textContent=failure;message.textContent=failure;showPlayIssue(failure);if(!registeredName)playerName.focus();else if(paidMode&&!entered)paidEntryButton.scrollIntoView({block:'center'});else startBtn.scrollIntoView({block:'center'});}
  }
}
window.addEventListener('storage',e=>{if(e.key?.startsWith('sparkd-weekly-v1:'))syncEntry()});setInterval(()=>{if(state!=='playing'&&state!=='paused')syncEntry()},30000);
function finish(outcome='defeat'){if(state!=='playing'&&state!=='paused')return;if(lives>0&&!(outcome==='victory'&&mode==='space'))return;rotateHint.hidden=true;document.getElementById('roll').hidden=true;invincibleCharge=false;invincibleTime=0;syncInvincibleButton();document.body.classList.remove('boss-controls');const bossReplay=mode==='boss'||mode==='space'||level>0;clearTimeout(arenaLoadTimer);duckHeld=false;fireHeld=false;moveLeft=false;moveRight=false;arenaFrame.hidden=true;arenaFrame.removeAttribute('src');runnerFrame.hidden=!runner3dReady;canvas.hidden=runner3dReady;state='over';lastRun={format:'sparkd-game-run-v1',...competitionSession,seed:runSeed,steps:runSteps,events:runEvents.slice(),modeTrace:modeTrace.slice(),bossReplays,spaceReplay,score:Math.floor(score),orbs,lives,flagged:runInvalid,reason:runReason,verification:bossReplay?'boss-stage-unverified':'runner-local',bossOutcome:bossReplay?outcome:null,levelReached:level+1};document.getElementById('exportRun').disabled=false;document.getElementById('runDiagnostics').textContent='Last run: '+lastRun.steps+' steps, '+lastRun.events.length+' input events, '+(runInvalid?'flagged':bossReplay?'boss-stage unverified (not suspicious)':'local game — unverified');if(!runInvalid)recordCompletedRun();savePersonalBest();updateHud();const finalScore=Math.floor(score),finalBest=best,finalMode=mode,finalLevel=level+1,invalid=runInvalid,reason=runReason,verifiedRun=!!competitionSession;exitGame();message.textContent='GAME OVER · '+(finalMode==='space'?'SPACE WAR':'LEVEL '+finalLevel)+' · Final score: '+finalScore.toLocaleString()+' · Best: '+finalBest.toLocaleString()+'. '+(invalid?'Run excluded: '+reason:verifiedRun?'Replay saved for submission. Awaiting server confirmation.':'Score submission requested; see global leaderboard status. No prizes.');if(connectedWallet&&attemptsUsed(connectedWallet)>=3)message.textContent+=' All three weekly attempts used. Return Monday.';void refreshOnlineScores();}
function jump(){if(state==='ready'||state==='over')return;if(state!=='playing')return;if(mode==='boss'||mode==='space'){sendArena('fire',true);sendArena('fire',false);return}runnerInput('jump')}
function recordInput(action){if(runEvents.length>=MAX_EVENTS){runInvalid=true;runReason='too many input events';return}runEvents.push({step:runSteps,action})}
function setDuck(pressed){
  if(mode!=='runner'||state!=='playing'||pressed===duckHeld)return;
  runnerInput(pressed?'duck_down':'duck_up');
}
function traceModeEvent(kind,data){if(state!=='playing'||runStartedAt<=0)return;if(modeTrace.length>=MAX_EVENTS){return}modeTrace.push({ms:Math.floor(performance.now()-runStartedAt),mode,kind,data})}
function sendArena(action,pressed){if((mode==='boss'||mode==='space')&&!arenaFrame.hidden&&arenaFrame.contentWindow){if(!['score-sync','orb-sync','pause','resume'].includes(action))traceModeEvent('control',{action,pressed});arenaFrame.contentWindow.postMessage({type:'sparkd-3d-control',action,pressed},location.origin)}}window.addEventListener('message',e=>{if(e.origin!==location.origin||e.source!==arenaFrame.contentWindow||!e.data||arenaFrame.hidden||!(mode==='boss'||mode==='space'))return;const missionActive=state==='playing'||state==='paused';if(e.data.type==='sparkd-arena-graphics-lost'&&missionActive){if(state==='playing')togglePause();window.sparkdSystemIssue?.('ARENA-02','The graphics connection was lost. Your mission is paused. Resume only when the arena is visible; if it stays blank, contact support for a replacement attempt.');return}if(mode==='space'){if(['sparkd-space-lives','sparkd-space-mother-defeated','sparkd-space-orb','sparkd-space-kill','sparkd-space-result'].includes(e.data.type))traceModeEvent('reported-event',{type:e.data.type,lives:e.data.lives,count:e.data.count,outcome:e.data.outcome});if(e.data.type==='sparkd-space-lives'&&missionActive&&!arenaResultReceived&&Number.isSafeInteger(e.data.lives)&&e.data.lives>=0){lives=e.data.lives;updateHud();return}if(e.data.type==='sparkd-space-mother-defeated'&&missionActive&&!arenaResultReceived&&Number.isInteger(e.data.count)&&e.data.count===spaceMothers+1){spaceMothers=e.data.count;score+=1500;updateHud();return}if(e.data.type==='sparkd-space-orb'&&missionActive&&!arenaResultReceived&&Number.isInteger(e.data.count)&&e.data.count===spaceOrbs+1&&Number.isSafeInteger(e.data.lives)&&e.data.lives>=0){spaceOrbs=e.data.count;lives=e.data.lives;orbs++;score+=75;tone(880,.09,'sine');if(orbs%5===0){tone(1100,.32,'triangle',.1);document.getElementById('runDiagnostics').textContent='5 ENERGY ORBS — EXTRA LIFE! '+lives+' lives'}updateHud();return}if(e.data.type==='sparkd-space-kill'&&missionActive&&!arenaResultReceived&&Number.isInteger(e.data.count)&&e.data.count===spaceKills+1){spaceKills=e.data.count;score+=100;updateHud();return}if(e.data.type==='sparkd-space-ready'){if(state==='paused')sendArena('pause');for(const direction of Object.keys(joyDirections))sendArena(direction,joyDirections[direction]);sendArena('fire',fireHeld);sendArena('score-sync',Math.floor(score));return}if(e.data.type==='sparkd-space-result'&&missionActive&&!arenaResultReceived&&['victory','defeat'].includes(e.data.outcome)){arenaResultReceived=true;spaceReplay=e.data.replay??null;lives=Math.max(0,Number(e.data.lives)||0);if(e.data.outcome==='victory')score+=3000;else lives=0;finish(e.data.outcome)}return}if(['sparkd-arena-lives','sparkd-arena-orb','sparkd-3d-result'].includes(e.data.type))traceModeEvent('reported-event',{type:e.data.type,lives:e.data.lives,outcome:e.data.outcome});if(e.data.type==='sparkd-arena-lives'){if(missionActive&&!arenaResultReceived&&Number.isInteger(e.data.lives)){lives=Math.max(0,e.data.lives);updateHud()}return}if(e.data.type==='sparkd-arena-orb'){if(!missionActive||arenaResultReceived||!Number.isSafeInteger(e.data.lives)||e.data.lives<0)return;lives=e.data.lives;orbs++;score+=75;tone(880,.09,'sine');if(orbs%5===0){tone(1100,.32,'triangle',.1);document.getElementById('runDiagnostics').textContent='5 BOSS ORBS — EXTRA LIFE! '+lives+' lives'}updateHud();return}if(e.data.type==='sparkd-arena-sfx'&&['boss','hero'].includes(e.data.kind)){tone(e.data.kind==='boss'?125:80,.16,'sawtooth',e.data.kind==='boss'?.075:.09);return}if(e.data.type==='sparkd-3d-ready'){if(arenaFrame.hidden)return;clearTimeout(arenaLoadTimer);if(state==='paused')sendArena('pause');for(const direction of Object.keys(joyDirections))sendArena(direction,joyDirections[direction]);sendArena('fire',fireHeld);document.getElementById('runDiagnostics').textContent='3D BOSS READY — collect a weapon and fire!';return}if(!missionActive||arenaResultReceived||e.data.type!=='sparkd-3d-result'||!['victory','defeat'].includes(e.data.outcome))return;arenaResultReceived=true;bossReplays[level]=e.data.replay??null;lives=Math.max(0,Number(e.data.lives)||0);if(e.data.outcome==='victory'){score+=1500+level*500;if(level<LEVELS.length-1){advanceRunnerLevel();return}launchSpaceWar();return}else lives=0;finish('defeat')});function togglePause(){if(state==='playing'){setDuck(false);sendArena('pause');state='paused';heading.textContent='MISSION PAUSED';message.textContent='Take a break, hero.';startBtn.textContent='RESUME';overlay.hidden=false;pauseBtn.textContent='▶ RESUME'}else if(state==='paused'){if(needsLandscape()){message.textContent='Rotate your phone sideways, then tap RESUME. Enable auto-rotate if needed.';return;}sendArena('resume');state='playing';overlay.hidden=true;pauseBtn.textContent='Ⅱ PAUSE'}}
function bindHold(id,down,up){const el=document.getElementById(id);el.addEventListener('pointerdown',e=>{e.preventDefault();try{el.setPointerCapture?.(e.pointerId)}catch{}down()});for(const ev of ['pointerup','pointercancel','lostpointercapture'])el.addEventListener(ev,up)}const joystick=document.getElementById('joystick'),stick=document.getElementById('stick');let joystickPointer=null,joyDirections={left:false,right:false,up:false,down:false};
function setJoystickDirection(key,value){if(joyDirections[key]===value)return;joyDirections[key]=value;if(key==='left')moveLeft=value;if(key==='right')moveRight=value;sendArena(key,value)}

function moveJoystick(e){const rect=joystick.getBoundingClientRect(),cx=rect.left+rect.width/2,cy=rect.top+rect.height/2,dx=e.clientX-cx,dy=e.clientY-cy,r=rect.width*.29,mag=Math.hypot(dx,dy),factor=mag>r?r/mag:1,nx=dx*factor,ny=dy*factor;stick.style.transform='translate('+nx+'px,'+ny+'px)';const threshold=r*.28;setJoystickDirection('left',nx< -threshold);setJoystickDirection('right',nx>threshold);setJoystickDirection('up',ny< -threshold);setJoystickDirection('down',ny>threshold)}
function releaseJoystick(e){if(joystickPointer===null||(e&&e.pointerId!==joystickPointer))return;joystickPointer=null;stick.style.transform='translate(0,0)';for(const key of Object.keys(joyDirections))setJoystickDirection(key,false)}
joystick.addEventListener('pointerdown',e=>{e.preventDefault();if(joystickPointer!==null)return;joystickPointer=e.pointerId;try{joystick.setPointerCapture(e.pointerId)}catch{}moveJoystick(e)});joystick.addEventListener('pointermove',e=>{if(e.pointerId===joystickPointer)moveJoystick(e)});for(const ev of ['pointerup','pointercancel','lostpointercapture'])joystick.addEventListener(ev,releaseJoystick);
// Mobile Safari touch fallback; avoid double-processing when Pointer Events already own a gesture.
let fallbackTouchId=null;
joystick.addEventListener('touchstart',e=>{if(joystickPointer!==null||fallbackTouchId!==null)return;const t=e.changedTouches[0];if(!t)return;e.preventDefault();fallbackTouchId=t.identifier;moveJoystick(t)},{passive:false});
joystick.addEventListener('touchmove',e=>{if(fallbackTouchId===null)return;const t=[...e.changedTouches].find(t=>t.identifier===fallbackTouchId);if(t){e.preventDefault();moveJoystick(t)}},{passive:false});
const endFallback=e=>{if(fallbackTouchId===null)return;if(![...e.changedTouches].some(t=>t.identifier===fallbackTouchId))return;fallbackTouchId=null;stick.style.transform='translate(0,0)';for(const key of Object.keys(joyDirections))setJoystickDirection(key,false)};
for(const ev of ['touchend','touchcancel'])joystick.addEventListener(ev,endFallback,{passive:false});
bindHold('roll',()=>{if(mode==='space'&&state==='playing')sendArena('roll',true)},()=>{if(mode==='space')sendArena('roll',false)});bindHold('fire',()=>{fireHeld=true;sendArena('fire',true);fireBoss()},()=>{fireHeld=false;sendArena('fire',false)});startBtn.addEventListener('click',e=>{if(!e.isTrusted||startBtn.disabled)return;if(state==='paused'){togglePause();return;}if(!connectedWallet||!serverToken){showPlayIssue('Connect Phantom or Solflare and approve the sign-in message first. Open the site directly in Chrome or Safari if your in-app browser blocks wallet access.');return;}if(!profileReady){showPlayIssue('Your player profile is not ready. Select Refresh Profile and try again.');return;}if(!registeredName&&!playerName.value.trim()){showPlayIssue('Enter a hero username of 3–16 characters first.');playerName.focus();return;}if(paidMode&&registeredName&&!entryOpen){showPlayIssue('The competition is closed or entry payments are temporarily unavailable. Check again later.');return;}if(paidMode&&registeredName&&!entered){showPlayIssue('Entry payment required: pay $3 worth of SOL plus the network fee using GET $3 QUOTE IN SOL. If you already paid, check your payment status before paying again.');return;}begin()});pauseBtn.addEventListener('click',e=>{e.stopPropagation();togglePause()});document.getElementById('invincible').addEventListener('click',activateInvincible);const exitButton=document.getElementById('exitGame');
let exitPointerArmed=false;
exitButton.addEventListener('pointerdown',e=>{exitPointerArmed=e.isTrusted&&e.isPrimary;});
exitButton.addEventListener('pointercancel',()=>{exitPointerArmed=false});
exitButton.addEventListener('click',e=>{
 e.preventDefault();e.stopPropagation();
 // Never close on a synthetic click, load event, or a click not preceded by a real press.
 const deliberate=e.isTrusted&&exitPointerArmed&&navigator.userActivation?.isActive;
 exitPointerArmed=false;
 if(!deliberate)return;
 if(window.confirm('Exit SPARKD ELITES? Your current mission will end.'))exitGame();
});document.getElementById('jump').addEventListener('pointerdown',e=>{e.preventDefault();jump()});const duckBtn=document.getElementById('duck');duckBtn.addEventListener('pointerdown',e=>{e.preventDefault();duckBtn.setPointerCapture?.(e.pointerId);setDuck(true)});for(const evt of ['pointerup','pointercancel','lostpointercapture'])duckBtn.addEventListener(evt,()=>setDuck(false));
document.addEventListener('keydown',e=>{if(e.target.closest?.('input,textarea,button,a'))return;if(['Space','ArrowUp','ArrowDown'].includes(e.code))e.preventDefault();if(mode==='runner'&&(e.code==='Space'||e.code==='ArrowUp')&&!e.repeat)jump();if(e.code==='ArrowDown'&&mode==='runner')setDuck(true);if(e.code==='ArrowLeft'){moveLeft=true;sendArena('left',true)}if(e.code==='ArrowRight'){moveRight=true;sendArena('right',true)}if(mode==='space'&&(e.code==='KeyQ'||e.code==='ShiftLeft'||e.code==='ShiftRight'))sendArena('roll',true);if(e.code==='ArrowUp')sendArena('up',true);if(e.code==='ArrowDown'&&mode==='space')sendArena('down',true);if((mode==='boss'||mode==='space')&&(e.code==='KeyF'||e.code==='Space')){fireHeld=true;sendArena('fire',true);fireBoss()}if(e.code==='KeyP'&&!e.repeat)togglePause()});document.addEventListener('keyup',e=>{if(e.code==='ArrowDown')setDuck(false);if(e.code==='ArrowLeft'){moveLeft=false;sendArena('left',false)}if(e.code==='ArrowRight'){moveRight=false;sendArena('right',false)}if(mode==='space'&&(e.code==='KeyQ'||e.code==='ShiftLeft'||e.code==='ShiftRight'))sendArena('roll',false);if(e.code==='ArrowUp')sendArena('up',false);if(e.code==='ArrowDown')sendArena('down',false);if(e.code==='KeyF'||e.code==='Space'){fireHeld=false;sendArena('fire',false)}});// Tapping the embedded 3D iframe blurs the parent window on mobile. Never auto-pause on blur or visibility changes: only the explicit PAUSE button or P key may pause.
window.addEventListener('blur',()=>{setDuck(false);fireHeld=false;moveLeft=false;moveRight=false});document.addEventListener('visibilitychange',()=>{if(document.hidden){setDuck(false);fireHeld=false;moveLeft=false;moveRight=false}});
// Gameplay surface taps are intentionally inert: use the visible controls and PAUSE button.
document.getElementById('exportRun').addEventListener('click',()=>{if(!lastRun)return;const blob=new Blob([JSON.stringify(lastRun,null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='sparkd-game-run.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)});
function tone(freq,duration=.09,type='square',volume=.045){if(!soundOn)return;try{audioCtx=audioCtx||new (window.AudioContext||window.webkitAudioContext)();if(audioCtx.state==='suspended')audioCtx.resume();const osc=audioCtx.createOscillator(),gain=audioCtx.createGain();osc.type=type;osc.frequency.setValueAtTime(freq,audioCtx.currentTime);gain.gain.setValueAtTime(volume,audioCtx.currentTime);gain.gain.exponentialRampToValueAtTime(.001,audioCtx.currentTime+duration);osc.connect(gain).connect(audioCtx.destination);osc.start();osc.stop(audioCtx.currentTime+duration)}catch{}}
function burst(x,y,color,count=14){for(let i=0;i<count;i++){const a=i*Math.PI*2/count;particles.push({x,y,vx:Math.cos(a)*(70+i%4*36),vy:Math.sin(a)*(70+i%5*30),life:.45,color})}if(particles.length>240)particles.splice(0,particles.length-240)}
function stepParticles(dt){for(const p of particles){p.x+=p.vx*dt;p.y+=p.vy*dt;p.life-=dt}particles=particles.filter(p=>p.life>0)}
document.getElementById('sound').addEventListener('click',e=>{soundOn=!soundOn;e.currentTarget.textContent=soundOn?'🔊 SOUND ON':'🔇 SOUND OFF';if(soundOn)tone(660)});

function advanceRunnerLevel(){traceModeEvent('transition',{to:'runner',level:level+1,score:Math.floor(score)});level++;mode='runner';arenaFrame.hidden=true;arenaFrame.removeAttribute('src');runnerFrame.hidden=!runner3dReady;canvas.hidden=runner3dReady;resetRunnerStage(runner.rng);moveLeft=false;moveRight=false;fireHeld=false;bossShots=[];bossProjectiles=[];bossAttack=null;bossAttackTimer=0;bossProjectileTimer=0;bossInvuln=0;bossFlash=0;boss=null;bossClock=0;accumulator=0;if(runnerFrame.contentWindow)runnerFrame.contentWindow.postMessage({type:'sparkd-runner-reset'},location.origin);arenaResultReceived=false;document.body.classList.remove('boss-controls');tone(640,.4,'triangle');document.getElementById('runDiagnostics').textContent='LEVEL '+(level+1)+'/'+LEVELS.length+': '+LEVELS[level].name+' — '+LEVELS[level].seconds+' second run!';updateHud()}
function launchSpaceWar(){traceModeEvent('transition',{to:'space',level,score:Math.floor(score)});document.getElementById('roll').hidden=false;spaceKills=0;spaceOrbs=0;spaceMothers=0;mode='space';arenaResultReceived=false;clearTimeout(arenaLoadTimer);arenaFrame.hidden=false;arenaFrame.src='graphics/space-war.html?embedded=1&lives='+lives+'&seed='+runSeed+'&orbs='+orbs+'&score='+Math.floor(score)+'&build=20261211space-core';runnerFrame.hidden=true;canvas.hidden=true;document.body.classList.add('boss-controls');document.getElementById('runDiagnostics').textContent='SPACE WAR — SPARKD STARFIGHTER · FOUR BLASTERS';updateHud()}
function startBoss(){traceModeEvent('transition',{to:'boss',level,score:Math.floor(score)});invincibleCharge=false;invincibleTime=0;syncInvincibleButton();for(const direction of Object.keys(joyDirections))joyDirections[direction]=false;joystickPointer=null;stick.style.transform='translate(0,0)';document.body.classList.add('boss-controls');tone(165,.5,'sawtooth',.08);runnerFrame.hidden=true;canvas.hidden=true;arenaFrame.hidden=false;arenaFrame.src='graphics/arena-3d.html?embedded=1&build=20261216render-guard&level='+ARENA_LEVELS[level]+'&lives='+lives+'&seed='+runSeed+'&orbs='+orbs;arenaLoadTimer=setTimeout(()=>{if(mode==='boss'&&!arenaResultReceived&&!arenaFrame.hidden){arenaFrame.hidden=true;arenaFrame.removeAttribute('src');canvas.hidden=false;spawnWeapons();document.getElementById('runDiagnostics').textContent='3D arena did not initialize; using classic boss arena.';window.sparkdSystemIssue?.('ARENA-01','The 3D boss arena failed to load. The game switched to its fallback arena; competition score verification may be affected.')}},12000);mode='boss';bossAttack=null;bossAttackTimer=0;bossFlash=0;bossTier=0;bossClock=0;bossInvuln=0;fireCooldown=0;arenaX=400;items=[];bossShots=[];weapons=[];boss={hp:120,maxHp:120,x:400,phase:1,weapon:1};document.getElementById('runDiagnostics').textContent='LEVEL '+(level+1)+' MONSTER: '+LEVELS[level].monster+' — defeat it to unlock the next run!'}
function spawnWeapons(){tone(420+bossTier*140,.23,'triangle');weapons=[{x:rand(95,705),tier:bossTier}];boss.weapon=1;bossAttack=null;bossAttackTimer=0;bossProjectiles=[];bossProjectileTimer=0}
function pickupWeapon(){if(mode!=='boss'||!boss)return;for(let i=0;i<weapons.length;i++){if(Math.abs(arenaX-weapons[i].x)<85){boss.weapon=Math.min(3,weapons[i].tier+2);tone(740+boss.weapon*140,.18,'triangle');burst(weapons[i].x,325,'#ffe778',12);weapons.splice(i,1);break}}}
function fireBoss(){if(mode!=='boss'||state!=='playing'||!boss||fireCooldown>0||!boss.weapon)return;fireCooldown=Math.max(.12,.38-boss.weapon*.07);tone(190+boss.weapon*110,.065,'sawtooth',.025);bossShots.push({x:arenaX,y:300,power:boss.weapon,life:1.2});}
function updateBoss(dt){if(!arenaFrame.hidden)return;bossClock+=dt;fireCooldown=Math.max(0,fireCooldown-dt);bossInvuln=Math.max(0,bossInvuln-dt);bossFlash=Math.max(0,bossFlash-dt);bossAttackTimer+=dt;if(!bossAttack&&bossAttackTimer>Math.max(1.7,3.2-bossTier*.45)){bossAttack={x:arenaX,warning:.9-bossTier*.12};bossAttackTimer=0}if(bossAttack){bossAttack.warning-=dt;if(bossAttack.warning<=0){if(Math.abs(arenaX-bossAttack.x)<65+bossTier*10&&bossInvuln<=0){burst(arenaX,305,'#ff596d',20);tone(95,.24,'sawtooth');lives--;bossInvuln=1.5;if(lives<=0){finish();return}}burst(bossAttack.x,305,'#ff7059',18);bossAttack=null}}if(moveLeft)arenaX-=320*dt;if(moveRight)arenaX+=320*dt;arenaX=Math.max(55,Math.min(745,arenaX));pickupWeapon();if(fireHeld)fireBoss();boss.x=400+Math.sin(bossClock*(.9+bossTier*.3))*235;bossProjectileTimer+=dt;if(bossProjectileTimer>Math.max(.7,1.65-bossTier*.35)){bossProjectileTimer=0;bossProjectiles.push({x:boss.x,y:182,vx:(arenaX-boss.x)*.5,vy:170+bossTier*45,r:11+bossTier*3})}for(const p of bossProjectiles){p.x+=p.vx*dt;p.y+=p.vy*dt;if(p.y+p.r>270&&p.y-p.r<345&&Math.abs(p.x-arenaX)<p.r+27&&bossInvuln<=0){lives--;bossInvuln=1.4;p.y=999;burst(arenaX,315,'#ff7059',16);tone(100,.15,'sawtooth');if(lives<=0){finish();return}}}bossProjectiles=bossProjectiles.filter(p=>p.y<430);
for(const shot of bossShots){shot.y-=600*dt;shot.life-=dt;if(shot.y<165&&Math.abs(shot.x-boss.x)<90){boss.hp-=shot.power*(7+bossTier*4);bossFlash=.13;burst(shot.x,155,'#ffbd6b',8);tone(120,.08,'triangle');shot.life=0;score+=10}}
bossShots=bossShots.filter(s=>s.life>0&&s.y>-20);
if(boss.hp<=0){burst(boss.x,155,'#ff677c',45);tone(95,.55,'sawtooth',.08);bossTier++;score+=250*bossTier;if(bossTier>=3){score+=500;if(level<LEVELS.length-1){advanceRunnerLevel();return}launchSpaceWar();return}boss.phase=bossTier+1;boss.maxHp=120+bossTier*90;boss.hp=boss.maxHp;spawnWeapons()}

updateHud()}
function update(dt){
  stepParticles(dt);
  if(mode==='boss'||mode==='space'){
    if(mode==='boss'&&arenaFrame.hidden)updateBoss(dt);
    else{bossClock+=dt;updateHud()}
    return;
  }
  const previousOrbs=orbs;
  const {stopped,collected,damage}=runnerStep(runner);
  runSteps++;
  syncRunnerState();
  for(const [index,item] of collected.entries()){
    tone(880,.09,'sine');
    burst(item.x,item.y,'#71ffab',9);
    if((previousOrbs+index+1)%5===0){
      tone(1100,.32,'triangle',.1);
      burst(hero.x,hero.y,'#a6ffb5',22);
      document.getElementById('runDiagnostics').textContent='5 ENERGY ORBS COLLECTED — EXTRA LIFE! '+lives+' lives';
    }
  }
  if(damage){
    tone(120,.22,'sawtooth');
    burst(hero.x,hero.y,'#ff735b',12);
  }
  if(lives<=0){finish();return}
  if(stopped)startBoss();
  updateHud();
}
window.addEventListener('message',e=>{if(e.origin!==location.origin||e.source!==runnerFrame.contentWindow||!e.data)return;if(e.data.type==='sparkd-runner-3d-ready'){runner3dReady=true;if(mode==='runner'){runnerFrame.hidden=false;canvas.hidden=true}}if(e.data.type==='sparkd-runner-3d-error'){runner3dReady=false;runnerFrame.hidden=true;if(mode==='runner')canvas.hidden=false;document.getElementById('runDiagnostics').textContent='3D renderer unavailable — using animated 2D backup. '+(e.data.reason||'')}});function frame(ts){const realDt=Math.max(0,(ts-last)/1000||0);last=ts;
window.SPARKDMusic?.sync(mode,state==='playing',soundOn);
if(state==='playing'){if(realDt>.25){/* Browser stalls and Android tab scheduling are not evidence of invalid play. Drop the paused wall-clock interval rather than simulating a giant jump. */accumulator=0;}else{accumulator+=realDt;let steps=0;while(accumulator>=STEP&&state==='playing'&&steps<MAX_STEPS){update(STEP);accumulator=Math.max(0,accumulator-STEP);steps++}if(steps===MAX_STEPS&&accumulator>=STEP){/* Bound catch-up work on slower devices without penalizing the run. */accumulator=0}}}
else accumulator=0;
if((mode==='boss'||mode==='space')&&!arenaFrame.hidden&&state==='playing'){for(const direction of Object.keys(joyDirections))sendArena(direction,joyDirections[direction]);if(fireHeld)sendArena('fire',true)}if(runner3dReady&&mode==='runner'&&runnerFrame.contentWindow){runnerFrame.contentWindow.postMessage({type:'sparkd-runner-frame',y:hero.y,duck:duckHeld,invulnerable,invincibleTime,speed,stopped:state!=='playing',items:items.map(it=>({id:it.id,type:it.type,x:it.x,y:it.y,h:it.h}))},location.origin)}if(!canvas.hidden)window.SPARKDGraphics.draw({ctx,W,H,ground,particles,mode,arenaFrame,bossAttack,bossTier,weapons,boss,bossFlash,bossProjectiles,bossShots,arenaX,bossInvuln,invincibleTime,invulnerable,duckHeld,hero,state,elapsed,speed,items},ts/1000);requestAnimationFrame(frame)}
// A browser may restore the previous in-memory game from its back/forward cache.
// Re-entering the arcade must always be a new attempt, never a resumed level.
window.addEventListener('pageshow',event=>{if(event.persisted){if(state==='ready'){void handleMobileReturn();return}clearWallet();reset();state='ready';heading.textContent='SPARKD ELITES';message.textContent='Connect your wallet and create a new username to play.';startBtn.textContent='START GAME';overlay.hidden=false;pauseBtn.textContent='Ⅱ PAUSE';accumulator=0;last=performance.now()}});
reset();state='ready';overlay.hidden=false;syncEntry();requestAnimationFrame(frame);window.dispatchEvent(new Event('sparkd-ready'));
})();
