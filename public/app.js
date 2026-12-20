const QUICK_SITES = [
  {name:"Google", desc:"Search the web", icon:"G", url:"https://www.google.com/"},
  {name:"YouTube", desc:"Watch videos", icon:"▶", url:"https://www.youtube.com/"},
  {name:"Wikipedia", desc:"Explore knowledge", icon:"W", url:"https://www.wikipedia.org/"},
  {name:"Reddit", desc:"Communities & posts", icon:"R", url:"https://www.reddit.com/"},
  {name:"GitHub", desc:"Code & projects", icon:"⌘", url:"https://github.com/"},
  {name:"Discord", desc:"Communities & chat", icon:"D", url:"https://discord.com/"},
  {name:"Twitch", desc:"Live streams", icon:"T", url:"https://www.twitch.tv/"},
  {name:"MDN", desc:"Web documentation", icon:"M", url:"https://developer.mozilla.org/"}
];

const $ = (s) => document.querySelector(s);
const home = $("#home");
const browser = $("#browser");
const viewport = $("#viewport");
const tabsEl = $("#tabs");
const address = $("#address");
const status = $("#status");

let controller;
let tabs = [];
let activeTab = -1;

// ---------- Astral Firebase account + Firestore queue ----------
let currentUser = null;
let guestMode = false;
let syncTimer = null;
let authMode = "login";
let firebaseReady = false;
let quotaPopupShown = false;

function firebase() { return window.FlameFirebase; }
function isFirestoreQuotaError(e) {
  const code = String(e?.code || "").toLowerCase();
  const msg = String(e?.message || "").toLowerCase();
  return code.includes("resource-exhausted") || code.includes("quota") || msg.includes("quota") || msg.includes("resource exhausted");
}
function showQuotaPopup() {
  if (quotaPopupShown) return;
  quotaPopupShown = true;
  let modal = document.getElementById("quotaPopup");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "quotaPopup";
    modal.className = "modal";
    modal.innerHTML = `<div class="auth-card quota-card"><button class="auth-close" id="quotaClose">×</button><h2>Firestore quota ran out</h2><p>Firestore quota is the daily amount of database reads, writes, and other operations Firebase allows for your project. The project has reached its available quota, so Astral cannot complete Firestore requests right now.</p><p><b>Dev note:</b> this resets every day — too bad for the other peeps not getting time :sob:</p><button class="auth-submit" id="quotaOk">OK</button></div>`;
    document.body.appendChild(modal);
    const close = () => { modal.classList.add("hidden"); quotaPopupShown = false; };
    modal.querySelector("#quotaClose").onclick = close;
    modal.querySelector("#quotaOk").onclick = close;
  }
  modal.classList.remove("hidden");
}
function handleFirestoreError(e) {
  if (isFirestoreQuotaError(e)) showQuotaPopup();
  return e;
}

async function sendAgentTask(type, extra = {}) {
  const statusEl = $("#agentTaskStatus");
  const outputEl = $("#agentTaskOutput");
  const buttons = [$("#refreshAgentBtn"), $("#syncPrefsBtn")];
  if (!firebase()?.auth?.currentUser) {
    statusEl.textContent = "Sign in first to send an agent task.";
    openAuth();
    return;
  }
  buttons.forEach(button => { if (button) button.disabled = true; });
  statusEl.textContent = "Sending task to your Node agent…";
  outputEl.textContent = "Waiting for the agent to respond…";
  try {
    const id = await queueAgentRequest({ type, ...extra });
    statusEl.textContent = `Task ${id.slice(0, 8)} queued. Waiting for agent…`;
    const result = await waitForAgentRequest(id, 60000);
    statusEl.textContent = "Agent completed the task.";
    outputEl.textContent = JSON.stringify(result.result ?? result, null, 2);
  } catch (error) {
    statusEl.textContent = error.message || "The task could not be completed.";
    outputEl.textContent = "Check that the Node agent is running and connected to the same Firebase project.";
  } finally {
    buttons.forEach(button => { if (button) button.disabled = false; });
  }
}

async function queueAgentRequest(payload) {
  const f = firebase();
  if (!f?.auth?.currentUser) throw new Error("Sign in is required for agent requests.");
  const id = crypto.randomUUID();
  try {
    await f.firestore.setDoc(f.firestore.doc(f.db, "agentRequests", id), {
      ...payload, id, uid: f.auth.currentUser.uid, status: "pending", createdAt: f.firestore.serverTimestamp()
    });
  } catch (e) { handleFirestoreError(e); throw e; }
  return id;
}

async function waitForAgentRequest(id, timeoutMs = 30000) {
  const f = firebase();
  const ref = f.firestore.doc(f.db, "agentRequests", id);
  return await new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; unsub(); reject(new Error("Agent request timed out.")); } }, timeoutMs);
    const unsub = f.firestore.onSnapshot(ref, snap => {
      if (!snap.exists()) return;
      const data = snap.data();
      if (data.status === "completed" || data.status === "error" || data.status === "quota") {
        done = true; clearTimeout(timer); unsub();
        if (data.status === "quota") showQuotaPopup();
        if (data.status === "error" || data.status === "quota") reject(new Error(data.error || "Agent request failed."));
        else resolve(data);
      }
    }, e => { if (!done) { done = true; clearTimeout(timer); unsub(); handleFirestoreError(e); reject(e); } });
  });
}

async function api(path, options = {}) {
  // Legacy local-agent endpoints are retained for health/config compatibility.
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined && options.body !== null) headers["Content-Type"] = "application/json";
  else delete headers["Content-Type"];
  const res = await fetch(path, { credentials: "include", ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

function localBookmarks() { try { return JSON.parse(localStorage.getItem("bookmarks") || "[]"); } catch { return []; } }
function saveLocalBookmarks(v) { localStorage.setItem("bookmarks", JSON.stringify(v)); }
function collectTabs() { return tabs.map(t => ({url:t.url, title:t.title || "New tab"})).slice(0, 100); }
async function saveCloud() {
  const f = firebase();
  if (!f?.auth?.currentUser || guestMode) return;
  try {
    await f.firestore.setDoc(f.firestore.doc(f.db, "users", f.auth.currentUser.uid), {
      email: f.auth.currentUser.email || "", name: f.auth.currentUser.displayName || "", bookmarks: localBookmarks(), tabs: collectTabs(), customShortcuts: readCustomShortcuts(), settings: prefs(), updatedAt: f.firestore.serverTimestamp()
    }, { merge: true });
  } catch (e) { handleFirestoreError(e); console.warn("[Astral] sync failed", e); }
}
function scheduleSync() { if (!currentUser || guestMode) return; clearTimeout(syncTimer); syncTimer = setTimeout(saveCloud, 500); }
async function restoreCloudData() {
  const f = firebase();
  if (!f?.auth?.currentUser) return;
  try {
    const snap = await f.firestore.getDoc(f.firestore.doc(f.db, "users", f.auth.currentUser.uid));
    if (!snap.exists()) return;
    const data = snap.data();
    if (Array.isArray(data.bookmarks)) saveLocalBookmarks(data.bookmarks);
    if (Array.isArray(data.customShortcuts)) { localStorage.setItem("customShortcuts", JSON.stringify(data.customShortcuts)); renderCustomShortcuts(); }
    if (data.settings && typeof data.settings === "object") { for (const [k,v] of Object.entries(data.settings)) localStorage.setItem(k, String(v)); loadSettingsUI(); }
    if (!window.__flameCloudTabsRestored && Array.isArray(data.tabs) && data.tabs.length && controller) {
      window.__flameCloudTabsRestored = true;
      for (const t of data.tabs) if (t?.url) createTab(normalize(t.url));
    }
  } catch (e) { handleFirestoreError(e); console.warn("[Astral] restore failed", e); }
}
function setUserUI() {
  const label = $("#accountLabel");
  if (label) label.textContent = currentUser ? (currentUser.displayName || currentUser.email) : guestMode ? "Guest session" : "Guest session";
  const signIn = $("#signInBtn");
  if (signIn) signIn.classList.toggle("hidden", !!currentUser || guestMode);
  const account = $("#accountBtn");
  if (account) account.title = currentUser ? "Account options" : "Guest session";
}
function openAuth() { $("#authModal").classList.remove("hidden"); $("#authError").textContent = ""; $("#authNameWrap").classList.toggle("hidden", authMode === "login"); $("#authTitle").textContent = authMode === "login" ? "Sign in to Astral" : "Create your Astral account"; }
function closeAuth() { $("#authModal").classList.add("hidden"); }
function setAuthMode(mode) { authMode = mode; openAuth(); }
async function submitAuth(e) {
  e.preventDefault();
  try { await firebase().email($("#authEmail").value, $("#authPassword").value, authMode === "register", $("#authName").value); }
  catch(e) { $("#authError").textContent = e.message; }
}
async function signOut() { try { await firebase().signOut(); } catch(e) { console.warn(e); } }

async function continueAsGuest() {
  const accepted = window.confirm(
    "Continue as Guest? Your data will not be saved to your Astral account or synced across devices. Some settings and activity may remain in this browser."
  );
  if (!accepted) return;

  guestMode = true;
  try {
    if (firebase()?.auth?.currentUser) await firebase().signOut();
  } catch (error) {
    guestMode = false;
    setStatus("Could not start guest mode: " + (error.message || "Sign-out failed."));
    return;
  }

  currentUser = null;
  $("#accountMenu")?.classList.add("hidden");
  closeAuth();
  setUserUI();
  setStatus("Browsing as Guest — account sync is off.");
}

async function setupGoogle() {
  const btn = $("#googleBtn");
  if (!btn) return;
  btn.innerHTML = `<button type="button" class="google-fallback" id="firebaseGoogleBtn">Continue with Google</button>`;
  $("#firebaseGoogleBtn").onclick = async () => {
    $("#authError").textContent = "";
    try { await firebase().google(); }
    catch(e) { $("#authError").textContent = e.message; }
  };
}


const ADMIN_EMAIL="axl122yt@gmail.com";
let POWER_WINDOW_MS=Number(localStorage.getItem('astral_power_duration')||172800000);
const TEMP_ACCESS_CODE="97809780";
const TEMP_ACCESS_STORAGE_KEY="astral_temp_access_until";
let accessWindowUntilMs=Number(localStorage.getItem(TEMP_ACCESS_STORAGE_KEY)||0);
if(accessWindowUntilMs<=Date.now()){accessWindowUntilMs=0;localStorage.removeItem(TEMP_ACCESS_STORAGE_KEY);}
let powerCodeModal=null;
let isAdmin=false,siteControlUnsub=null,presenceUnsub=null,banWatchUnsub=null,powerTicker=null,presenceTicker=null;

let currentPowerState={poweredOff:false};
let powerGateWasBlocked=false;
function updateAdminVisibility(){document.querySelectorAll("#adminBtn").forEach(b=>b.classList.toggle("hidden",!isAdmin));if(!isAdmin)$("#adminPanel")?.classList.add("hidden");applyPowerGate();}
function applyPowerGate(){const temporaryAccess=accessWindowUntilMs>Date.now();const blocked=!!currentPowerState.poweredOff&&!isAdmin&&!temporaryAccess;$("#powerScreen")?.classList.toggle("hidden",!blocked);if(blocked){$("#home")?.classList.add("hidden");$("#browser")?.classList.add("hidden");}else if(powerGateWasBlocked){showHome();}powerGateWasBlocked=blocked;if(blocked)startPowerTicker();else stopPowerTicker();}
function showPowerCodePanel(){
  if(!powerCodeModal){
    powerCodeModal=document.createElement("div");
    powerCodeModal.id="powerCodeModal";
    powerCodeModal.className="modal";
    powerCodeModal.innerHTML='<div class="auth-card"><button type="button" class="auth-close" id="powerCodeClose">×</button><h2>Temporary access</h2><p>Enter the access code to open this browser for one hour.</p><form id="powerCodeForm"><label>Access code<input id="powerAccessCode" type="password" inputmode="numeric" autocomplete="off" required maxlength="64"></label><button class="auth-submit" id="powerCodeSubmit" type="submit">Unlock for one hour</button></form><div id="powerCodeError" class="auth-error" role="alert"></div></div>';
    document.body.appendChild(powerCodeModal);
    powerCodeModal.querySelector("#powerCodeClose").addEventListener("click",()=>powerCodeModal.classList.add("hidden"));
    powerCodeModal.querySelector("#powerCodeForm").addEventListener("submit",event=>{
      event.preventDefault();
      const input=powerCodeModal.querySelector("#powerAccessCode");
      const error=powerCodeModal.querySelector("#powerCodeError");
      const button=powerCodeModal.querySelector("#powerCodeSubmit");
      if(input.value!==TEMP_ACCESS_CODE){error.textContent="Incorrect access code.";input.select();return;}
      accessWindowUntilMs=Date.now()+60*60*1000;
      localStorage.setItem(TEMP_ACCESS_STORAGE_KEY,String(accessWindowUntilMs));
      error.textContent="Access granted for one hour.";
      button.disabled=true;
      setTimeout(()=>{powerCodeModal?.classList.add("hidden");input.value="";button.disabled=false;applyPowerGate();},450);
    });
  }
  powerCodeModal.classList.remove("hidden");
  powerCodeModal.querySelector("#powerAccessCode").focus();
}
function setupPowerScreenAccess(){
  if(window.__powerAccessKeyHandler)return;
  let awaitingN=false,sequenceTimer=null;
  window.__powerAccessKeyHandler=event=>{
    if(!currentPowerState.poweredOff||accessWindowUntilMs>Date.now())return;
    if(powerCodeModal&&!powerCodeModal.classList.contains("hidden"))return;
    const key=String(event.key||"").toLowerCase();
    if(event.ctrlKey&&event.altKey&&key==="b"){
      event.preventDefault();awaitingN=true;clearTimeout(sequenceTimer);
      sequenceTimer=setTimeout(()=>{awaitingN=false;},2500);return;
    }
    if(awaitingN&&key==="n"){
      event.preventDefault();clearTimeout(sequenceTimer);awaitingN=false;showPowerCodePanel();
    }else if(awaitingN&&key!=="control"&&key!=="alt"){
      awaitingN=false;clearTimeout(sequenceTimer);
    }
  };
  document.addEventListener("keydown",window.__powerAccessKeyHandler,true);
}
function startPowerTicker(){if(powerTicker)return;const tick=()=>{const start=Number(currentPowerState.startedAtMs||Date.now()),end=Number(currentPowerState.releaseAtMs||start+POWER_WINDOW_MS),total=Math.max(1,end-start),left=Math.max(0,end-Date.now()),progress=Math.min(1,Math.max(0,(total-left)/total));const d=18+progress*Math.min(innerWidth,innerHeight)*.68;const dot=$("#powerDot");if(dot){dot.style.width=d+"px";dot.style.height=d+"px";}const days=Math.floor(left/86400000),h=Math.floor(left%86400000/3600000),m=Math.floor(left%3600000/60000),s=Math.floor(left%60000/1000);const t=$("#powerTimer");if(t)t.textContent=left?`Processing power • ${days}d ${String(h).padStart(2,"0")}:${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")}`:"Processing complete • awaiting release";};tick();powerTicker=setInterval(tick,1000);}
function stopPowerTicker(){if(powerTicker)clearInterval(powerTicker);powerTicker=null;}
function watchSiteControl(){const f=firebase();if(!f?.db)return;if(siteControlUnsub)siteControlUnsub();if(!window.__adminPowerTicker)window.__adminPowerTicker=setInterval(updatePowerAdminUI,1000);siteControlUnsub=f.firestore.onSnapshot(f.firestore.doc(f.db,"siteControl","state"),snap=>{currentPowerState=snap.exists()?snap.data():{poweredOff:false};applyPowerGate();updatePowerAdminUI();},e=>console.error("[Astral] site control listener failed:",e));}
function updatePowerAdminUI(){applyPowerGate();const ready=currentPowerState.poweredOff&&Date.now()>=Number(currentPowerState.releaseAtMs||Infinity);$("#releaseVersionBtn")?.classList.toggle("hidden",!isAdmin||!ready);const el=$("#powerAdminStatus");if(el)el.textContent=currentPowerState.poweredOff?(ready?"Processing complete. Release is ready.":"Site is powered off; processing is underway."):"Site is online.";}
async function startPresence(){const f=firebase(),u=f?.auth?.currentUser;if(!u)return;const ref=f.firestore.doc(f.db,"presence",u.uid);const beat=()=>f.firestore.setDoc(ref,{uid:u.uid,email:u.email||"",displayName:u.displayName||"",lastSeen:f.firestore.serverTimestamp()},{merge:true}).catch(e=>console.warn("[Astral] presence update failed:",e));await beat();if(presenceTicker)clearInterval(presenceTicker);presenceTicker=setInterval(beat,30000);}
function watchOnlineUsers(){const f=firebase();if(!isAdmin||!f)return;if(presenceUnsub)presenceUnsub();const q=f.firestore.query(f.firestore.collection(f.db,"presence"),f.firestore.orderBy("lastSeen","desc"),f.firestore.limit(100));presenceUnsub=f.firestore.onSnapshot(q,snap=>{const online=snap.docs.map(d=>d.data()).filter(u=>Date.now()-(u.lastSeen?.toMillis?.()||0)<90000);$("#onlineCount").textContent=online.length;const list=$("#onlineUsers");list.innerHTML=online.length?online.map(u=>`<div class="admin-user"><div><b>${escapeHtml(u.displayName||u.email||"Signed-in user")}</b><small>${escapeHtml(u.email||u.uid)}</small></div><button data-ban-uid="${escapeHtml(u.uid)}" data-ban-email="${escapeHtml(u.email||"")}">Ban</button></div>`).join(""):"<p>No recently active signed-in users.</p>";list.querySelectorAll("[data-ban-uid]").forEach(b=>b.addEventListener("click",()=>{const uid=b.dataset.banUid,email=b.dataset.banEmail;if(!uid||uid===f.auth.currentUser?.uid||!confirm(`Ban ${email||uid} from Astral?`))return;f.firestore.setDoc(f.firestore.doc(f.db,"bannedUsers",uid),{uid,email,reason:"Blocked by site administrator",bannedAt:f.firestore.serverTimestamp()}).then(()=>{b.textContent="Banned";b.disabled=true;}).catch(e=>alert("Ban failed: "+e.message));}));},e=>console.error("[Astral] online list failed:",e));}
function openAdminPanel(){if(!isAdmin)return;$("#adminPanel").classList.remove("hidden");watchOnlineUsers();updatePowerAdminUI();}
async function powerOffSite(){if(!isAdmin)return;const selected=Number($("#powerDuration")?.value||POWER_WINDOW_MS);if(Number.isFinite(selected)&&selected>0){POWER_WINDOW_MS=selected;localStorage.setItem("astral_power_duration",String(selected));}const b=$("#powerOffBtn");if(b.dataset.armed!=="true"){b.dataset.armed="true";b.textContent="Click again to confirm power off";setTimeout(()=>{if(b.dataset.armed==="true"){b.dataset.armed="false";b.textContent="Power off site";}},5000);return;}b.dataset.armed="false";b.textContent="Power off site";const now=Date.now(),duration=selectedPowerDuration(),f=firebase();try{await f.firestore.setDoc(f.firestore.doc(f.db,"siteControl","state"),{poweredOff:true,startedAtMs:now,releaseAtMs:now+duration,startedBy:f.auth.currentUser.uid,powerDurationMs:duration,updatedAt:f.firestore.serverTimestamp()},{merge:true});}catch(e){alert("Could not power off site: "+e.message);}}
async function releaseSiteVersion(){if(!isAdmin||!currentPowerState.poweredOff||Date.now()<Number(currentPowerState.releaseAtMs||Infinity))return;const f=firebase();try{await f.firestore.setDoc(f.firestore.doc(f.db,"siteControl","state"),{poweredOff:false,releasedAt:f.firestore.serverTimestamp(),releasedBy:f.auth.currentUser.uid},{merge:true});}catch(e){alert("Release failed: "+e.message);}}
function watchMyBan(user){const f=firebase();if(banWatchUnsub)banWatchUnsub();if(!user||!f)return;banWatchUnsub=f.firestore.onSnapshot(f.firestore.doc(f.db,"bannedUsers",user.uid),snap=>{if(snap.exists()&&f.auth.currentUser?.uid===user.uid){f.signOut();alert("This account is currently banned from Astral.");}},e=>console.warn("[Astral] ban listener failed:",e));}
async function checkBan(user){if(!user)return false;const f=firebase();try{const snap=await f.firestore.getDoc(f.firestore.doc(f.db,"bannedUsers",user.uid));if(!snap.exists())return false;await f.signOut();alert("This account is currently banned from Astral.");return true;}catch(e){console.warn("[Astral] ban check failed:",e);return false;}}



function bootAuth() {
  if (!window.FlameFirebase) { setTimeout(bootAuth, 100); return; }
  firebaseReady = true;
  watchSiteControl();
  firebase().onAuth(async user => {
    currentUser=user||null; if(user) guestMode=false; isAdmin=String(user?.email||"").toLowerCase()===ADMIN_EMAIL;
    window.__flameCloudTabsRestored=false; setUserUI(); updateAdminVisibility();
    if(user){if(await checkBan(user))return;watchMyBan(user);await startPresence();if(isAdmin)watchOnlineUsers();closeAuth();await restoreCloudData();setStatus(`Signed in as ${user.displayName||user.email}`);}
    else{if(presenceTicker)clearInterval(presenceTicker);if(presenceUnsub)presenceUnsub();if(banWatchUnsub)banWatchUnsub();presenceUnsub=null;banWatchUnsub=null;}
  });
  setupGoogle();
}

setupPowerScreenAccess();
bootAuth();

// Astral starfield: lightweight canvas with nearby stars linked to the pointer.
(()=>{const canvas=$("#astralStars"),cursor=$("#astralCursor");if(!canvas)return;const ctx=canvas.getContext("2d");let w=0,h=0,stars=[],pointer={x:-1000,y:-1000};const resize=()=>{const d=Math.min(devicePixelRatio||1,1.5);w=innerWidth;h=innerHeight;canvas.width=Math.floor(w*d);canvas.height=Math.floor(h*d);ctx.setTransform(d,0,0,d,0,0);stars=Array.from({length:Math.min(115,Math.floor(w*h/10500))},()=>({x:Math.random()*w,y:Math.random()*h,r:.45+Math.random()*1.15,a:.25+Math.random()*.65,phase:Math.random()*6.28}));};const move=e=>{pointer.x=e.clientX;pointer.y=e.clientY;if(cursor){cursor.style.left=pointer.x+"px";cursor.style.top=pointer.y+"px";}};addEventListener("resize",resize);addEventListener("pointermove",move,{passive:true});resize();let frame=0;const draw=()=>{ctx.clearRect(0,0,w,h);frame+=.012;for(let i=0;i<stars.length;i++){const s=stars[i],twinkle=.7+.3*Math.sin(frame+s.phase);ctx.beginPath();ctx.fillStyle="rgba(205,218,255,"+(s.a*twinkle)+")";ctx.arc(s.x,s.y,s.r,0,Math.PI*2);ctx.fill();const dx=s.x-pointer.x,dy=s.y-pointer.y,dist=Math.hypot(dx,dy);if(dist<145){ctx.beginPath();ctx.strokeStyle="rgba(153,177,255,"+((1-dist/145)*.24)+")";ctx.lineWidth=.7;ctx.moveTo(s.x,s.y);ctx.lineTo(pointer.x,pointer.y);ctx.stroke();}}requestAnimationFrame(draw);};draw();})();

// Astral navigation and ambient star field.
$("#sideHome")?.addEventListener("click",()=>{showHome();document.querySelectorAll(".side-link").forEach(x=>x.classList.remove("active"));$("#sideHome")?.classList.add("active");});
$("#sideBrowser")?.addEventListener("click",()=>{openBrowser(tabs[activeTab]?.url||"https://www.google.com/");document.querySelectorAll(".side-link").forEach(x=>x.classList.remove("active"));$("#sideBrowser")?.classList.add("active");});
$("#sideShortcuts")?.addEventListener("click",()=>{showHome();$("#shortcutsSection")?.scrollIntoView({behavior:"smooth"});document.querySelectorAll(".side-link").forEach(x=>x.classList.remove("active"));$("#sideShortcuts")?.classList.add("active");});
$("#sideSettings")?.addEventListener("click",()=>{if(browser.classList.contains("hidden")){home.classList.add("hidden");browser.classList.remove("hidden");}toggleSettings(true);});
$("#powerDuration")?.addEventListener("change",e=>{const n=Number(e.target.value);if(Number.isFinite(n)&&n>0){POWER_WINDOW_MS=n;localStorage.setItem("astral_power_duration",String(n));}});
if($("#powerDuration"))$("#powerDuration").value=String(POWER_WINDOW_MS);
(()=>{const canvas=$("#starfield"),ctx=canvas?.getContext("2d"),glow=$("#cursorGlow");if(!canvas||!ctx)return;let w=0,h=0,stars=[],mouse={x:-1000,y:-1000};const resize=()=>{w=canvas.width=innerWidth*devicePixelRatio;h=canvas.height=innerHeight*devicePixelRatio;canvas.style.width=innerWidth+"px";canvas.style.height=innerHeight+"px";stars=Array.from({length:Math.min(150,Math.floor(innerWidth/9))},()=>({x:Math.random()*w,y:Math.random()*h,r:Math.random()*1.35+.25,a:Math.random()*.55+.15,p:Math.random()*6.28}));};resize();addEventListener("resize",resize);addEventListener("pointermove",e=>{mouse.x=e.clientX*devicePixelRatio;mouse.y=e.clientY*devicePixelRatio;if(glow){glow.style.left=e.clientX+"px";glow.style.top=e.clientY+"px";}});const draw=t=>{ctx.clearRect(0,0,w,h);for(const s of stars){const a=s.a*(.75+.25*Math.sin(t*.0007+s.p));ctx.fillStyle="rgba(191,211,255,"+a+")";ctx.beginPath();ctx.arc(s.x,s.y,s.r*devicePixelRatio,0,Math.PI*2);ctx.fill();const dx=s.x-mouse.x,dy=s.y-mouse.y,d=Math.hypot(dx,dy);if(d<155*devicePixelRatio){ctx.strokeStyle="rgba(123,173,255,"+((1-d/(155*devicePixelRatio))*.24)+")";ctx.lineWidth=devicePixelRatio;ctx.beginPath();ctx.moveTo(s.x,s.y);ctx.lineTo(mouse.x,mouse.y);ctx.stroke();}}requestAnimationFrame(draw);};requestAnimationFrame(draw);})();

$("#refreshAgentBtn")?.addEventListener("click", () => sendAgentTask("refresh_status"));
$("#syncPrefsBtn")?.addEventListener("click", () => {
  const current = prefs();
  sendAgentTask("sync_preferences", {
    settings: {
      startup: current.startup === "google" ? "newtab" : "home",
      smoothLoading: current.smoothLoading,
      compactTabs: current.compactTabs
    }
  });
});

function normalize(input) {
  const value = input.trim();
  if (!value) return "https://www.google.com/";
  try {
    return new URL(value).href;
  } catch {}
  if (/^[\w.-]+\.[a-z]{2,}(\/.*)?$/i.test(value)) return `https://${value}`;
  return `https://www.google.com/search?q=${encodeURIComponent(value)}`;
}

function showHome() {
  home.classList.remove("hidden");
  browser.classList.add("hidden");
}

function showBrowser() {
  home.classList.add("hidden");
  browser.classList.remove("hidden");
}

function setStatus(text, loading = false) {
  $("#statusText").textContent = text;
  const bar = $("#progress");
  const enabled = localStorage.getItem("smoothLoading") !== "false";
  bar.classList.toggle("loading", loading && enabled);
  if (!loading) bar.style.width = "0";
}

function renderQuick() {
  $("#quickGrid").innerHTML = QUICK_SITES.map(site => `
    <button class="quick-card" data-url="${site.url}">
      <span class="quick-icon">${site.icon}</span>
      <strong>${site.name}</strong>
      <small>${site.desc}</small>
    </button>
  `).join("");

  document.querySelectorAll(".quick-card").forEach(card => {
    card.addEventListener("click", () => openBrowser(card.dataset.url));
  });
}

function renderTabs() {
  tabsEl.innerHTML = tabs.map((tab, i) => `
    <div class="tab ${i === activeTab ? "active" : ""}" data-i="${i}">
      <span>${escapeHtml(tab.title || "New tab")}</span>
      <button aria-label="Close tab" data-close="${i}">×</button>
    </div>
  `).join("");

  tabsEl.querySelectorAll(".tab").forEach(el => {
    el.addEventListener("click", (e) => {
      if (e.target.dataset.close !== undefined) return;
      activateTab(Number(el.dataset.i));
    });
  });

  tabsEl.querySelectorAll("[data-close]").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeTab(Number(btn.dataset.close));
    });
  });
}


function readCustomShortcuts() {
  try {
    const value = JSON.parse(localStorage.getItem("customShortcuts") || "[]");
    return Array.isArray(value) ? value.filter(x => x && typeof x.name === "string" && typeof x.url === "string").slice(0, 24) : [];
  } catch { return []; }
}

function renderCustomShortcuts() {
  const grid = $("#customGrid");
  if (!grid) return;
  const items = readCustomShortcuts();
  grid.innerHTML = items.map((item, i) => `
    <div class="custom-shortcut">
      <button class="quick-card" type="button" data-custom-open="${i}">
        <span class="quick-icon">${escapeHtml(item.name.slice(0, 1).toUpperCase())}</span>
        <strong>${escapeHtml(item.name)}</strong>
        <small>${escapeHtml(item.url)}</small>
      </button>
      <button class="remove-shortcut" type="button" data-custom-remove="${i}" aria-label="Remove ${escapeHtml(item.name)}">×</button>
    </div>`).join("");
  grid.querySelectorAll("[data-custom-open]").forEach(button => button.addEventListener("click", () => {
    const item = readCustomShortcuts()[Number(button.dataset.customOpen)];
    if (item) openBrowser(item.url);
  }));
  grid.querySelectorAll("[data-custom-remove]").forEach(button => button.addEventListener("click", () => {
    const items = readCustomShortcuts();
    items.splice(Number(button.dataset.customRemove), 1);
    localStorage.setItem("customShortcuts", JSON.stringify(items));
    renderCustomShortcuts();
    scheduleSync();
  }));
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
}


const defaultPrefs = {
  proxy: "libcurl",
  startup: "home",
  smoothLoading: true,
  compactTabs: false
};

function prefs() {
  return {
    proxy: localStorage.getItem("proxy") || defaultPrefs.proxy,
    startup: localStorage.getItem("startup") || defaultPrefs.startup,
    smoothLoading: localStorage.getItem("smoothLoading") !== "false",
    compactTabs: localStorage.getItem("compactTabs") === "true"
  };
}

function loadSettingsUI() {
  const p = prefs();
  $("#proxySelect").value = p.proxy;
  $("#startupSelect").value = p.startup;
  $("#smoothLoading").checked = p.smoothLoading;
  $("#compactTabs").checked = p.compactTabs;
  document.body.classList.toggle("compact", p.compactTabs);
}

function saveSetting(key, value) {
  localStorage.setItem(key, String(value));
  loadSettingsUI();
}

function toggleSettings(force) {
  const el = $("#settings");
  el.classList.toggle("hidden", force === undefined ? !el.classList.contains("hidden") : !force);
}

function normalizeWispAddress(value) {
  if (typeof value !== "string") return "";
  const address = value.trim()
    .replace(/^wss?:\/\//i, "")
    .replace(/\/wisp\/?$/i, "")
    .replace(/\/$/, "");
  // The configured value must be a plain host:port, never a URL or path.
  if (!/^[a-z0-9.-]+:\d+$/i.test(address)) return "";
  return address;
}

async function getSharedWispUrl() {
  // Use the published static endpoint immediately. A Firestore read here made
  // every first navigation wait for Firebase even though this value is known.
  const address = normalizeWispAddress(window.ASTRAL_CONFIG?.wispAddress);
  if (!address) {
    throw new Error("No valid Wisp host:port is configured in public/agent-config.js.");
  }
  console.info("[Astral] Using Wisp address:", address);
  return "wss://" + address + "/wisp/";
}

let bootPromise = null;

function bootScramjet() {
  if (controller) return Promise.resolve(controller);
  if (bootPromise) return bootPromise;
  bootPromise = bootScramjetInternal().finally(() => { bootPromise = null; });
  return bootPromise;
}

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })
  ]).finally(() => clearTimeout(timer));
}

async function bootScramjetInternal() {
  if (!window.$scramjetController) {
    throw new Error("Scramjet runtime files are missing. Check the scram-public, controller-public, utils-public, libcurl-public, and epoxy-public asset paths.");
  }
  if (!("serviceWorker" in navigator)) throw new Error("This browser does not support service workers.");

  const registration = await navigator.serviceWorker.register("/sw.js", {scope:"/"});
  await withTimeout(navigator.serviceWorker.ready, 8000, "Service worker startup timed out. Refresh the page and try again.");

  const worker = navigator.serviceWorker.controller || registration.active;
  if (!worker) {
    await withTimeout(new Promise(resolve => {
      navigator.serviceWorker.addEventListener("controllerchange", resolve, {once:true});
    }), 8000, "Service worker did not take control. Refresh the page and try again.");
  }

  const wispUrl = await getSharedWispUrl();
  const selected = prefs().proxy;
  const modulePath = selected === "epoxy" ? "/epoxy-public/index.mjs" : "/libcurl-public/index.mjs";
  const { default: Transport } = await import(modulePath);
  const transport = new Transport({wisp: wispUrl});

  const { Controller } = window.$scramjetController;
  controller = new Controller({
    serviceworker: navigator.serviceWorker.controller || registration.active,
    transport,
    config: {
      prefix: "/~/sj/",
      scramjetPath: "/scram-public/scramjet.js",
      injectPath: "/controller-public/controller.inject.js",
      wasmPath: "/scram-public/scramjet.wasm",
      virtualWasmPath: "scramjet.wasm.js"
    },
    scramjetConfig: {
      flags: {
        allowFailedIntercepts: true,
        allowInvalidJs: true,
        encapsulateWorkers: true,
        destructureRewrites: true,
        sourcemaps: true
      }
    }
  });

  await withTimeout(controller.wait(), 12000, "Scramjet startup timed out. Check the service-worker files and refresh.");
  console.info("[Astral] Scramjet controller ready", controller.config);
  setStatus("Scramjet ready");
}

function createTab(url) {
  const iframe = document.createElement("iframe");
  iframe.className = "frame";
  iframe.allow = "fullscreen; autoplay; clipboard-read; clipboard-write";
  viewport.appendChild(iframe);

  const utils = window.$scramjetUtils;
  const frame = controller.createFrame(iframe, {
    plugins: [
      new utils.HttpCachePlugin(),
      new utils.UrlWatcherPlugin((nextUrl) => {
        const idx = tabs.findIndex(t => t.frame === frame);
        if (idx !== -1) {
          tabs[idx].url = nextUrl;
          if (idx === activeTab) address.value = nextUrl;
          renderTabs();
        }
      })
    ]
  });

  const tab = {frame, iframe, url, title:"New tab"};
  tabs.push(tab);
  activeTab = tabs.length - 1;
  setStatus("Loading " + new URL(url).hostname + "…", true);
  const loadTimer = setTimeout(() => {
    if (tabs.includes(tab)) setStatus("Still waiting for " + new URL(tab.url).hostname + "…", true);
  }, 12000);
  iframe.addEventListener("load", () => {
    clearTimeout(loadTimer);
    try {
      tab.title = iframe.contentDocument?.title || new URL(tab.url).hostname;
    } catch {
      tab.title = new URL(tab.url).hostname;
    }
    renderTabs();
    setStatus("Ready");
  });
  iframe.addEventListener("error", (event) => {
    clearTimeout(loadTimer);
    console.error("[Astral] iframe error", event);
    setStatus("The site reported a loading error. Try Reload.");
  });

  frame.go(url);


  renderTabs();
  activateTab(activeTab);
  scheduleSync();
}

function activateTab(index) {
  if (!tabs[index]) return;
  activeTab = index;
  tabs.forEach((tab, i) => tab.iframe.classList.toggle("active", i === index));
  address.value = tabs[index].url || "";
  renderTabs();
  setStatus(`Tab ${index + 1}`);
}

function closeTab(index) {
  if (!tabs[index]) return;
  tabs[index].iframe.remove();
  tabs.splice(index, 1);
  if (!tabs.length) {
    createTab("https://www.google.com/");
    return;
  }
  activeTab = Math.min(activeTab, tabs.length - 1);
  activateTab(activeTab);
  scheduleSync();
}

function openBrowser(url) {
  showBrowser();
  const target = normalize(url);
  if (!controller) {
    bootScramjet().then(() => createTab(target)).catch(err => {
      console.error(err);
      setStatus(`Proxy startup failed: ${err.message}`);
    });
  } else {
    createTab(target);
  }
}

$("#homeForm").addEventListener("submit", e => {
  e.preventDefault();
  openBrowser($("#homeAddress").value);
});

$("#addressForm").addEventListener("submit", e => {
  e.preventDefault();
  if (!tabs[activeTab]) return;
  const target = normalize(address.value);
  tabs[activeTab].url = target;
  setStatus("Loading " + new URL(target).hostname + "…", true);
  tabs[activeTab].frame.go(target);
});

$("#openBrowser")?.addEventListener("click", () => openBrowser("https://www.google.com/"));
$("#homeBtn").addEventListener("click", showHome);

$("#backBtn").addEventListener("click", () => {
  tabs[activeTab]?.frame.back();
});
$("#forwardBtn").addEventListener("click", () => {
  tabs[activeTab]?.frame.forward();
});
$("#reloadBtn").addEventListener("click", () => {
  tabs[activeTab]?.frame.reload();
});
$("#newTabBtn").addEventListener("click", () => openBrowser("https://www.google.com/"));


$("#closeSettings").addEventListener("click", () => toggleSettings(false));
$("#proxySelect").addEventListener("change", e => {
  saveSetting("proxy", e.target.value);
  setStatus(`Transport: ${e.target.value}. Reload to apply.`);
});
$("#startupSelect").addEventListener("change", e => saveSetting("startup", e.target.value));
$("#smoothLoading").addEventListener("change", e => saveSetting("smoothLoading", e.target.checked));
$("#compactTabs").addEventListener("change", e => saveSetting("compactTabs", e.target.checked));
$("#clearPrefs").addEventListener("click", () => {
  Object.keys(defaultPrefs).forEach(k => localStorage.removeItem(k));
  loadSettingsUI();
  setStatus("Settings reset");
});

loadSettingsUI();
document.querySelectorAll("#adminBtn").forEach(b=>b.addEventListener("click",openAdminPanel));
$("#adminClose")?.addEventListener("click",()=>$("#adminPanel")?.classList.add("hidden"));
$("#powerOffBtn")?.addEventListener("click",powerOffSite);
$("#releaseVersionBtn")?.addEventListener("click",releaseSiteVersion);

renderQuick();
renderCustomShortcuts();
showHome();
setUserUI();

// Lightweight starfield: one canvas, one animation loop, no external assets.
(function initAstralSky(){
  const canvas=$("#starfield"),cursor=$("#astralCursor"); if(!canvas)return;
  const ctx=canvas.getContext("2d"); let w=0,h=0,stars=[],pointer={x:-1000,y:-1000},raf=0;
  const resize=()=>{const dpr=Math.min(window.devicePixelRatio||1,1.6);w=innerWidth;h=innerHeight;canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);stars=Array.from({length:Math.min(115,Math.floor(w*h/9500))},()=>({x:Math.random()*w,y:Math.random()*h,r:.5+Math.random()*1.2,a:.25+Math.random()*.65,p:Math.random()*6.28}));};
  const move=e=>{pointer.x=e.clientX;pointer.y=e.clientY;if(cursor){cursor.style.left=pointer.x+"px";cursor.style.top=pointer.y+"px";}};
  const draw=()=>{ctx.clearRect(0,0,w,h);for(let i=0;i<stars.length;i++){const s=stars[i];s.p+=.008;const alpha=s.a*(.72+.28*Math.sin(s.p));ctx.beginPath();ctx.arc(s.x,s.y,s.r,0,Math.PI*2);ctx.fillStyle="rgba(205,211,255,"+alpha+")";ctx.fill();const dx=s.x-pointer.x,dy=s.y-pointer.y,dist=Math.hypot(dx,dy);if(dist<145){ctx.beginPath();ctx.moveTo(s.x,s.y);ctx.lineTo(pointer.x,pointer.y);ctx.strokeStyle="rgba(145,157,255,"+((1-dist/145)*.32)+")";ctx.lineWidth=.7;ctx.stroke();}}raf=requestAnimationFrame(draw);};
  addEventListener("resize",resize,{passive:true});addEventListener("pointermove",move,{passive:true});document.addEventListener("visibilitychange",()=>{if(document.hidden)cancelAnimationFrame(raf);else if(!raf)draw();});resize();draw();
})();

$("#accountBtn")?.addEventListener("click", () => $("#accountMenu").classList.toggle("hidden"));
$("#signInBtn")?.addEventListener("click", openAuth);
$("#sideHome")?.addEventListener("click", () => { showHome(); document.querySelectorAll(".side-link").forEach(x=>x.classList.remove("active")); $("#sideHome")?.classList.add("active"); });
$("#brandHome")?.addEventListener("click", e => { e.preventDefault(); showHome(); });
$("#sideBrowse")?.addEventListener("click", () => { openBrowser(tabs[activeTab]?.url || "https://www.google.com/"); document.querySelectorAll(".side-link").forEach(x=>x.classList.remove("active")); $("#sideBrowse")?.classList.add("active"); });
$("#sideShortcuts")?.addEventListener("click", () => { showHome(); $("#shortcutSection")?.scrollIntoView({behavior:"smooth"}); document.querySelectorAll(".side-link").forEach(x=>x.classList.remove("active")); $("#sideShortcuts")?.classList.add("active"); });
$("#sideSettings")?.addEventListener("click", () => { if(browser.classList.contains("hidden")) openBrowser(tabs[activeTab]?.url || "https://www.google.com/"); toggleSettings(true); });
$("#addShortcutFocus")?.addEventListener("click", () => { $("#shortcutName")?.focus(); $("#shortcutForm")?.scrollIntoView({behavior:"smooth"}); });
$("#guestBtn")?.addEventListener("click", continueAsGuest);
$("#authClose")?.addEventListener("click", closeAuth);
$("#authForm")?.addEventListener("submit", submitAuth);
$("#switchAuth")?.addEventListener("click", () => setAuthMode(authMode === "login" ? "register" : "login"));
$("#logoutBtn")?.addEventListener("click", signOut);
$("#settingsBtn")?.addEventListener("click", () => toggleSettings());
for (const key of ["proxy","startup","smoothLoading","compactTabs"]) {
  const el = document.getElementById(key === "proxy" ? "proxySelect" : key === "startup" ? "startupSelect" : key);
  el?.addEventListener("change", scheduleSync);
}

window.addEventListener("beforeunload", () => { if (currentUser && !guestMode) saveCloud(); });


document.querySelectorAll("[data-astral-action]").forEach(button=>button.addEventListener("click",()=>{
  const action=button.dataset.astralAction;
  if(action==="home"){showHome();return;}
  if(action==="browser"){showBrowser();if(!tabs.length)createTab("https://www.google.com/");return;}
  if(action==="explore"){showHome();$("#quickGrid")?.scrollIntoView({behavior:"smooth",block:"center"});return;}
  if(action==="shortcuts"){showHome();$("#customGrid")?.scrollIntoView({behavior:"smooth",block:"center"});return;}
  if(action==="newtab"){showBrowser();createTab("https://www.google.com/");return;}
  if(action==="settings"){showBrowser();$("#settings")?.classList.remove("hidden");return;}
  if(action==="account"){openAuth();return;}
  if(action==="admin"){if(isAdmin)openAdminPanel();else openAuth();return;}
}));
