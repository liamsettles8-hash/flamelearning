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
  const account = $("#accountBtn");
  if (!account) return;
  account.textContent = currentUser
    ? "👤 " + (currentUser.displayName || currentUser.email)
    : guestMode ? "Guest" : "Sign in";
  account.title = currentUser ? "Account options" : guestMode ? "Guest session" : "Sign in";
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
function applyPowerGate(){const temporaryAccess=accessWindowUntilMs>Date.now();const blocked=!!currentPowerState.poweredOff&&!temporaryAccess;const screen=$("#powerScreen");if(screen){if(screen.parentElement!==document.body)document.body.appendChild(screen);screen.classList.toggle("hidden",!blocked);screen.style.setProperty("position","fixed","important");screen.style.setProperty("inset","0","important");screen.style.setProperty("z-index","2147483647","important");screen.style.setProperty("width","100vw","important");screen.style.setProperty("height","100vh","important");screen.style.setProperty("background","#000","important");screen.style.setProperty("display",blocked?"flex":"none","important");screen.style.setProperty("visibility",blocked?"visible":"hidden","important");const canvas=$("#blackHoleCanvas");if(canvas){canvas.style.setProperty("position","absolute","important");canvas.style.setProperty("inset","0","important");canvas.style.setProperty("width","100%","important");canvas.style.setProperty("height","100%","important");canvas.style.setProperty("display","block","important");}}if(blocked){$("#home")?.classList.add("hidden");$("#browser")?.classList.add("hidden");}else if(powerGateWasBlocked){showHome();}powerGateWasBlocked=blocked;if(blocked)startPowerTicker();else stopPowerTicker();}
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
let blackHoleFrame=0,blackHoleLastFrame=0,blackHoleStart=0;
function startBlackHoleAnimation(){
  if(blackHoleFrame)return;
  const canvas=$("#blackHoleCanvas"),ctx=canvas?.getContext("2d");if(!canvas||!ctx)return;
  blackHoleStart=performance.now();blackHoleLastFrame=0;
  const W=1920,H=1080,cx=W/2,cy=H/2;
  const stars=Array.from({length:260},(_,i)=>({x:i*7919%1920,y:i*3571%1080,r:.35+(i%5)*.22,a:.2+(i%7)*.1,p:i*.71}));
  const draw=(now)=>{
    blackHoleFrame=requestAnimationFrame(draw);
    if(now-blackHoleLastFrame<25)return;
    const t=(now-blackHoleStart)/1000;blackHoleLastFrame=now;
    ctx.fillStyle="#02030a";ctx.fillRect(0,0,W,H);
    const bg=ctx.createRadialGradient(cx,cy,80,cx,cy,950);bg.addColorStop(0,"#10172b");bg.addColorStop(.55,"#070a16");bg.addColorStop(1,"#010207");ctx.fillStyle=bg;ctx.fillRect(0,0,W,H);
    for(const s of stars){ctx.globalAlpha=s.a*(.35+.65*(.5+.5*Math.sin(t*1.4+s.p)));ctx.fillStyle="#c9ddff";ctx.beginPath();ctx.arc(s.x,s.y,s.r,0,Math.PI*2);ctx.fill();}ctx.globalAlpha=1;
    const pulse=1+Math.sin(t*1.25)*.012,rx=370*pulse,ry=118*pulse;
    ctx.save();ctx.translate(cx,cy);ctx.rotate(-.12);
    const halo=ctx.createRadialGradient(0,0,90,0,0,570);halo.addColorStop(0,"rgba(0,0,0,0)");halo.addColorStop(.42,"rgba(27,48,92,.08)");halo.addColorStop(.72,"rgba(67,116,205,.2)");halo.addColorStop(1,"rgba(0,0,0,0)");ctx.fillStyle=halo;ctx.beginPath();ctx.ellipse(0,0,570,300,0,0,Math.PI*2);ctx.fill();
    for(let j=0;j<2;j++){ctx.save();ctx.scale(1,j?-.58:.58);const g=ctx.createLinearGradient(-rx,-ry,rx,ry);g.addColorStop(0,"rgba(255,105,46,0)");g.addColorStop(.2,"rgba(255,170,92,.72)");g.addColorStop(.48,"rgba(255,245,218,1)");g.addColorStop(.68,"rgba(106,174,255,.9)");g.addColorStop(1,"rgba(255,100,45,0)");ctx.strokeStyle=g;ctx.lineWidth=j?32:45;ctx.shadowBlur=35;ctx.shadowColor="#ff9c57";ctx.beginPath();ctx.ellipse(0,0,rx,ry,0,Math.PI*1.02,Math.PI*1.98);ctx.stroke();ctx.restore();}
    for(let k=0;k<5;k++){ctx.save();ctx.rotate(t*(.18+k*.035)*(k%2?-1:1)+k*.23);ctx.scale(1,.28+k*.035);const grad=ctx.createLinearGradient(-500,-80,500,80);grad.addColorStop(0,"rgba(255,74,30,0)");grad.addColorStop(.22,"rgba(255,113,48,.16)");grad.addColorStop(.42,"rgba(255,205,145,.92)");grad.addColorStop(.52,"rgba(255,250,225,.98)");grad.addColorStop(.7,"rgba(255,130,66,.65)");grad.addColorStop(1,"rgba(255,80,30,0)");ctx.strokeStyle=grad;ctx.lineWidth=14-k*1.6;ctx.shadowBlur=20;ctx.shadowColor=k%2?"#ff7c43":"#ffd1a0";ctx.beginPath();ctx.ellipse(0,0,rx+20+k*22,ry+30+k*12,0,0,Math.PI*2);ctx.stroke();ctx.restore();}
    for(let n=0;n<18;n++){const ang=t*(.65+n*.004)+n*Math.PI/9,ex=Math.cos(ang)*(rx+35+(n%4)*16),ey=Math.sin(ang)*(ry+18+(n%3)*9);ctx.globalAlpha=.35+.6*(.5+.5*Math.sin(t*3+n));ctx.fillStyle=n%3?"#ffb477":"#fff0cf";ctx.shadowBlur=24;ctx.shadowColor="#ff9a53";ctx.beginPath();ctx.ellipse(ex,ey,5+(n%3)*2,2.2,ang,0,Math.PI*2);ctx.fill();}ctx.globalAlpha=1;ctx.shadowBlur=0;
    ctx.save();ctx.scale(1,.72);const edge=ctx.createRadialGradient(0,0,135,0,0,198);edge.addColorStop(0,"#000");edge.addColorStop(.82,"#000");edge.addColorStop(.94,"#010207");edge.addColorStop(1,"rgba(0,0,0,0)");ctx.fillStyle=edge;ctx.beginPath();ctx.arc(0,0,198,0,Math.PI*2);ctx.fill();ctx.strokeStyle="rgba(255,232,204,.82)";ctx.lineWidth=3;ctx.shadowBlur=24;ctx.shadowColor="#ffb16e";ctx.beginPath();ctx.ellipse(0,0,192,192,0,t*.55,t*.55+Math.PI*1.45);ctx.stroke();ctx.restore();ctx.restore();
    ctx.save();ctx.translate(cx,cy);for(let q=0;q<3;q++){ctx.globalAlpha=.08+q*.025;ctx.strokeStyle=q%2?"#7eaaff":"#ffc18b";ctx.lineWidth=2;ctx.beginPath();ctx.ellipse(0,0,235+q*17,174+q*12,Math.sin(t*.2)*.03,t*.12+q,t*.12+q+Math.PI*1.75);ctx.stroke();}ctx.restore();ctx.globalAlpha=1;
  };
  blackHoleFrame=requestAnimationFrame(draw);
}
function stopBlackHoleAnimation(){if(blackHoleFrame)cancelAnimationFrame(blackHoleFrame);blackHoleFrame=0;blackHoleLastFrame=0;}
function startPowerTicker(){if(powerTicker)return;startBlackHoleAnimation();const tick=()=>{const start=Number(currentPowerState.startedAtMs||Date.now()),end=Number(currentPowerState.releaseAtMs||start+POWER_WINDOW_MS),left=Math.max(0,end-Date.now());const days=Math.floor(left/86400000),h=Math.floor(left%86400000/3600000),m=Math.floor(left%3600000/60000),s=Math.floor(left%60000/1000);const t=$("#powerTimer");t.textContent=left?"Processing power • "+days+"d "+String(h).padStart(2,"0")+":"+String(m).padStart(2,"0")+":"+String(s).padStart(2,"0"):"Processing complete • awaiting release";};tick();powerTicker=setInterval(tick,1000);}
function stopPowerTicker(){if(powerTicker)clearInterval(powerTicker);powerTicker=null;stopBlackHoleAnimation();}
let powerWatchStarting=false;
async function watchSiteControl(){
  const f=firebase();
  if(!f?.db||!f?.firestore)return;
  if(powerWatchStarting)return;
  powerWatchStarting=true;
  try{
    const ref=f.firestore.doc(f.db,"siteControl","state");
    // Read the current database value on every page load, then keep it live.
    try{
      const initial=await f.firestore.getDoc(ref);
      currentPowerState=initial.exists()?initial.data():{poweredOff:false};
      applyPowerGate();
      updatePowerAdminUI();
    }catch(error){
      console.error("[Astral] initial power-state read failed:",error);
      const statusText=$("#statusText");
      if(statusText)statusText.textContent="Could not check site power status. Check Firestore read permissions.";
    }
    if(siteControlUnsub)siteControlUnsub();
    siteControlUnsub=f.firestore.onSnapshot(ref,snap=>{
      currentPowerState=snap.exists()?snap.data():{poweredOff:false};
      console.info("[Astral] Database power state:",currentPowerState.poweredOff?"OFF":"ON");
      applyPowerGate();
      updatePowerAdminUI();
    },error=>{
      console.error("[Astral] live power-state listener failed:",error);
      const statusText=$("#statusText");
      if(statusText)statusText.textContent="Live power status unavailable. Check Firestore rules.";
    });
    if(!window.__adminPowerTicker)window.__adminPowerTicker=setInterval(updatePowerAdminUI,1000);
  }finally{powerWatchStarting=false;}
}
function updatePowerAdminUI(){applyPowerGate();const ready=currentPowerState.poweredOff&&Date.now()>=Number(currentPowerState.releaseAtMs||Infinity);$("#releaseVersionBtn")?.classList.toggle("hidden",!isAdmin||!ready);const el=$("#powerAdminStatus");if(el)el.textContent=currentPowerState.poweredOff?(ready?"Processing complete. Release is ready.":"Site is powered off; processing is underway."):"Site is online.";}
async function startPresence(){const f=firebase(),u=f?.auth?.currentUser;if(!u)return;const ref=f.firestore.doc(f.db,"presence",u.uid);const beat=()=>f.firestore.setDoc(ref,{uid:u.uid,email:u.email||"",displayName:u.displayName||"",lastSeen:f.firestore.serverTimestamp()},{merge:true}).catch(e=>console.warn("[Astral] presence update failed:",e));await beat();if(presenceTicker)clearInterval(presenceTicker);presenceTicker=setInterval(beat,30000);}
function watchOnlineUsers(){const f=firebase();if(!isAdmin||!f)return;if(presenceUnsub)presenceUnsub();const q=f.firestore.query(f.firestore.collection(f.db,"presence"),f.firestore.orderBy("lastSeen","desc"),f.firestore.limit(100));presenceUnsub=f.firestore.onSnapshot(q,snap=>{const online=snap.docs.map(d=>d.data()).filter(u=>Date.now()-(u.lastSeen?.toMillis?.()||0)<90000);$("#onlineCount").textContent=online.length;const list=$("#onlineUsers");list.innerHTML=online.length?online.map(u=>`<div class="admin-user"><div><b>${escapeHtml(u.displayName||u.email||"Signed-in user")}</b><small>${escapeHtml(u.email||u.uid)}</small></div><button data-ban-uid="${escapeHtml(u.uid)}" data-ban-email="${escapeHtml(u.email||"")}">Ban</button></div>`).join(""):"<p>No recently active signed-in users.</p>";list.querySelectorAll("[data-ban-uid]").forEach(b=>b.addEventListener("click",()=>{const uid=b.dataset.banUid,email=b.dataset.banEmail;if(!uid||uid===f.auth.currentUser?.uid||!confirm(`Ban ${email||uid} from Astral?`))return;f.firestore.setDoc(f.firestore.doc(f.db,"bannedUsers",uid),{uid,email,reason:"Blocked by site administrator",bannedAt:f.firestore.serverTimestamp()}).then(()=>{b.textContent="Banned";b.disabled=true;}).catch(e=>alert("Ban failed: "+e.message));}));},e=>console.error("[Astral] online list failed:",e));}
function openAdminPanel(){if(!isAdmin)return;$("#adminPanel").classList.remove("hidden");watchOnlineUsers();updatePowerAdminUI();}
async function powerOffSite(){
  if(!isAdmin)return;
  const input=$("#powerDurationSeconds");
  const seconds=Number(input?.value);
  if(!Number.isSafeInteger(seconds)||seconds<1||seconds>2592000){
    if(input){input.setCustomValidity("Enter a whole number from 1 to 2,592,000 seconds.");input.reportValidity();input.focus();}
    return;
  }
  if(input)input.setCustomValidity("");
  const button=$("#powerOffBtn");
  if(button.dataset.armed!=="true"){
    button.dataset.armed="true";
    button.textContent="Click again to confirm power off";
    setTimeout(()=>{if(button.dataset.armed==="true"){button.dataset.armed="false";button.textContent="Power off site";}},5000);
    return;
  }
  button.dataset.armed="false";
  button.disabled=true;
  button.textContent="Saving power-off state…";
  const f=firebase();
  const user=f?.auth?.currentUser;
  if(!f?.db||!user){
    alert("Power off failed: Firebase is not ready or the admin session expired. Sign in again.");
    button.disabled=false;button.textContent="Power off site";return;
  }
  const duration=seconds*1000;
  const now=Date.now();
  const nextState={poweredOff:true,startedAtMs:now,releaseAtMs:now+duration,powerDurationMs:duration,startedBy:user.uid,updatedAt:f.firestore.serverTimestamp()};
  try{
    // Firestore is the source of truth. Do not show the shutdown screen until
    // the database confirms the write; then update this tab immediately.
    await f.firestore.setDoc(f.firestore.doc(f.db,"siteControl","state"),nextState,{merge:true});
    POWER_WINDOW_MS=duration;
    localStorage.setItem("astral_power_duration",String(duration));
    currentPowerState={...nextState,updatedAt:null};
    applyPowerGate();
    updatePowerAdminUI();
    button.textContent="Power off site";
  }catch(error){
    console.error("[Astral] power-off database write failed:",error);
    alert("Could not power off site: "+(error?.message||"Unknown Firebase error"));
    button.textContent="Power off site";
  }finally{button.disabled=false;}
}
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
  $("#sideHome")?.classList.add("active");
  $("#sideBrowser")?.classList.remove("active");
}

function showBrowser() {
  home.classList.add("hidden");
  browser.classList.remove("hidden");
  $("#sideBrowser")?.classList.add("active");
  $("#sideHome")?.classList.remove("active");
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
    throw new Error("Astral remote transport is not configured yet. A hosted Wisp endpoint is required before browser tabs can load sites.");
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
  const closingActiveTab = index === activeTab;
  tabs[index].iframe.remove();
  tabs.splice(index, 1);
  if (!tabs.length) {
    activeTab = -1;
    createTab("https://www.google.com/");
    return;
  }
  if (index < activeTab) activeTab -= 1;
  else if (closingActiveTab) activeTab = Math.min(index, tabs.length - 1);
  activateTab(activeTab);
  scheduleSync();
}

let navigationBootPromise = null;
let pendingNavigation = null;

function openBrowser(url) {
  showBrowser();
  const target = normalize(url);
  if (controller) {
    createTab(target);
    return;
  }
  pendingNavigation = target;
  if (navigationBootPromise) return;
  navigationBootPromise = bootScramjet()
    .then(() => {
      const destination = pendingNavigation;
      pendingNavigation = null;
      if (destination) createTab(destination);
    })
    .catch(err => {
      console.error("[Astral] Browser startup failed:", err);
      const destination = pendingNavigation;
      pendingNavigation = null;
      if (destination) setStatus("Browser startup failed: " + err.message);
    })
    .finally(() => { navigationBootPromise = null; });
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
if($("#powerDurationSeconds")){$("#powerDurationSeconds").value=String(Math.max(1,Math.min(2592000,Math.round(POWER_WINDOW_MS/1000))));$("#powerDurationSeconds").addEventListener("input",()=>$("#powerDurationSeconds").setCustomValidity(""));}

$("#releaseVersionBtn")?.addEventListener("click",releaseSiteVersion);

renderQuick();
renderCustomShortcuts();
showHome();
setUserUI();

// Lightweight starfield: one canvas, one animation loop, no external assets.
(function initAstralSky(){
  const canvas=$("#starfield"),cursor=$("#cursorGlow"); if(!canvas)return;
  const ctx=canvas.getContext("2d"); let w=0,h=0,stars=[],pointer={x:-1000,y:-1000},raf=0;
  const resize=()=>{const dpr=Math.min(window.devicePixelRatio||1,1.6);w=innerWidth;h=innerHeight;canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);stars=Array.from({length:Math.min(115,Math.floor(w*h/9500))},()=>({x:Math.random()*w,y:Math.random()*h,r:.5+Math.random()*1.2,a:.25+Math.random()*.65,p:Math.random()*6.28}));};
  const move=e=>{pointer.x=e.clientX;pointer.y=e.clientY;if(cursor){cursor.style.left=pointer.x+"px";cursor.style.top=pointer.y+"px";}};
  const draw=()=>{ctx.clearRect(0,0,w,h);for(let i=0;i<stars.length;i++){const s=stars[i];s.p+=.008;const alpha=s.a*(.72+.28*Math.sin(s.p));ctx.beginPath();ctx.arc(s.x,s.y,s.r,0,Math.PI*2);ctx.fillStyle="rgba(205,211,255,"+alpha+")";ctx.fill();const dx=s.x-pointer.x,dy=s.y-pointer.y,dist=Math.hypot(dx,dy);if(dist<145){ctx.beginPath();ctx.moveTo(s.x,s.y);ctx.lineTo(pointer.x,pointer.y);ctx.strokeStyle="rgba(145,157,255,"+((1-dist/145)*.32)+")";ctx.lineWidth=.7;ctx.stroke();}}raf=requestAnimationFrame(draw);};
  addEventListener("resize",resize,{passive:true});addEventListener("pointermove",move,{passive:true});document.addEventListener("visibilitychange",()=>{if(document.hidden)cancelAnimationFrame(raf);else if(!raf)draw();});resize();draw();
})();

$("#accountBtn")?.addEventListener("click", () => currentUser ? $("#accountMenu").classList.toggle("hidden") : openAuth());
$("#sideHome")?.addEventListener("click", () => { showHome(); document.querySelectorAll(".side-link").forEach(x=>x.classList.remove("active")); $("#sideHome")?.classList.add("active"); });
$("#sideNav .brand")?.addEventListener("click", e => { e.preventDefault(); showHome(); });
$("#sideBrowser")?.addEventListener("click", () => { openBrowser(tabs[activeTab]?.url || "https://www.google.com/"); document.querySelectorAll(".side-link").forEach(x=>x.classList.remove("active")); $("#sideBrowser")?.classList.add("active"); });
$("#sideShortcuts")?.addEventListener("click", () => { showHome(); $("#shortcutsSection")?.scrollIntoView({behavior:"smooth"}); document.querySelectorAll(".side-link").forEach(x=>x.classList.remove("active")); $("#sideShortcuts")?.classList.add("active"); });
$("#sideSettings")?.addEventListener("click", () => { if(browser.classList.contains("hidden")) showBrowser(); toggleSettings(true); });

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


