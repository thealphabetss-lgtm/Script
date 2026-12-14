// Bloxd.io Client v2.0 — Multi-hook injection
// Uses 3 injection methods as fallback chain
(function(){
'use strict';
if(window.__bloxdClient) return;
window.__bloxdClient = true;

// ═══════════════════════════════════════
// CORE STATE
// ═══════════════════════════════════════
var G = {
  noa: null,
  injected: false,
  canvas: null,
  hookMethod: ''
};

function log(msg) {
  console.log('[BX] ' + msg);
  if(logEl) {
    var l = document.createElement('div');
    l.textContent = '> ' + msg;
    l.style.marginBottom = '2px';
    logEl.appendChild(l);
    logEl.scrollTop = logEl.scrollHeight;
  }
}

function trySetNoa(noa, method) {
  if(G.injected) return;
  if(!noa || !noa.entities || !noa.camera) return;
  G.noa = noa;
  G.injected = true;
  G.hookMethod = method;
  G.canvas = document.querySelector('#noa-canvas');
  window.noa = noa;
  log('Hooked via ' + method + ' ✓');
  log('playerEntity: ' + noa.playerEntity);
  updateStatus();
}

// ═══════════════════════════════════════
// HOOK 1: Object.assign proxy
// Watches for game objects with swingDuration
// ═══════════════════════════════════════
try {
  var _origAssign = Object.assign;
  Object.assign = new Proxy(_origAssign, {
    apply: function(target, thisArg, args) {
      try {
        if(!G.injected && args.length >= 3) {
          // Look for the heldItem.noa pattern
          var obj = args[0];
          if(obj && obj.heldItem && obj.heldItem.noa && obj.heldItem.noa.entities) {
            trySetNoa(obj.heldItem.noa, 'Object.assign/heldItem');
          }
          // Also check if any arg has noa-like shape
          for(var i = 0; i < args.length && !G.injected; i++) {
            if(args[i] && args[i].entities && args[i].camera && args[i].playerEntity !== undefined) {
              trySetNoa(args[i], 'Object.assign/direct');
            }
          }
        }
      } catch(e) {}
      return Reflect.apply(target, thisArg, args);
    }
  });
  log('Hook 1 (Object.assign) set');
} catch(e) { log('Hook 1 failed: ' + e.message); }

// ═══════════════════════════════════════
// HOOK 2: Function.prototype.call intercept
// Used by CryHard/Steroids — catches engine objects
// ═══════════════════════════════════════
try {
  var _origCall = Function.prototype.call;
  Function.prototype.call = function() {
    try {
      if(!G.injected) {
        // Check 'this' and arguments for noa-like objects
        var check = [this];
        for(var i = 0; i < arguments.length && i < 5; i++) check.push(arguments[i]);
        for(var j = 0; j < check.length; j++) {
          var obj = check[j];
          if(obj && typeof obj === 'object' && obj.entities && obj.camera &&
             obj.playerEntity !== undefined && obj.serverSettings) {
            trySetNoa(obj, 'Function.call');
            break;
          }
          // Check for heldItem.noa pattern
          if(obj && typeof obj === 'object' && obj.heldItem && obj.heldItem.noa) {
            var n = obj.heldItem.noa;
            if(n.entities && n.camera) {
              trySetNoa(n, 'Function.call/heldItem');
              break;
            }
          }
        }
      }
    } catch(e) {}
    return _origCall.apply(this, arguments);
  };
  log('Hook 2 (Function.call) set');
} catch(e) { log('Hook 2 failed: ' + e.message); }

// ═══════════════════════════════════════
// HOOK 3: Polling for global noa / bloxd.noa
// Many scripts set window.noa or bloxd exposes it
// ═══════════════════════════════════════
var pollCount = 0;
var pollTimer = setInterval(function() {
  if(G.injected) { clearInterval(pollTimer); return; }
  pollCount++;
  try {
    // Check common globals
    var candidates = [
      window.noa,
      window.bloxd && window.bloxd.noa,
      window.game && window.game.noa
    ];
    // Deep scan: look through window properties for noa-like objects
    if(pollCount % 10 === 0) {
      var keys = Object.keys(window);
      for(var i = 0; i < keys.length; i++) {
        try {
          var v = window[keys[i]];
          if(v && typeof v === 'object' && v.entities && v.camera && v.playerEntity !== undefined) {
            candidates.push(v);
          }
          if(v && typeof v === 'object' && v.noa && v.noa.entities) {
            candidates.push(v.noa);
          }
        } catch(e) {}
      }
    }
    for(var c = 0; c < candidates.length; c++) {
      if(candidates[c]) { trySetNoa(candidates[c], 'poll'); break; }
    }
  } catch(e) {}
  if(pollCount > 600) clearInterval(pollTimer); // stop after 30s
}, 50);

// ═══════════════════════════════════════
// HOOK 4: Object.defineProperty intercept
// Catches WebSocket send + other dynamic props
// ═══════════════════════════════════════
try {
  var _origDefProp = Object.defineProperty;
  Object.defineProperty = function(obj, prop, desc) {
    try {
      if(!G.injected && obj && typeof obj === 'object') {
        // Check if this object or its neighbors are noa-like
        if(obj.entities && obj.camera && obj.playerEntity !== undefined) {
          trySetNoa(obj, 'defineProperty');
        }
        // Check the value being defined
        if(desc && desc.value && typeof desc.value === 'object' &&
           desc.value.entities && desc.value.camera) {
          trySetNoa(desc.value, 'defineProperty/value');
        }
      }
    } catch(e) {}
    return _origDefProp.apply(this, arguments);
  };
  log('Hook 4 (defineProperty) set');
} catch(e) { log('Hook 4 failed: ' + e.message); }

// ═══════════════════════════════════════
// HELPERS — dynamic method discovery
// ═══════════════════════════════════════
function getEnts() {
  if(!G.noa) return null;
  return G.noa.ents || G.noa.entities || null;
}

function getPosition(eid) {
  var ents = getEnts();
  if(!ents) return null;
  // Try named methods first
  try { if(ents.getPosition) return ents.getPosition(eid); } catch(e) {}
  try { if(ents.getPositionData) return ents.getPositionData(eid).position; } catch(e) {}
  // Try indexed access (Steroids-style)
  try {
    var vals = Object.values(ents);
    for(var i = 0; i < vals.length; i++) {
      if(typeof vals[i] === 'function') {
        try {
          var r = vals[i](eid);
          if(Array.isArray(r) && r.length === 3 && typeof r[0] === 'number') return r;
        } catch(e2) {}
      }
    }
  } catch(e) {}
  return null;
}

function getMyPos() {
  if(!G.noa) return null;
  return getPosition(G.noa.playerEntity);
}

function dist(a, b) {
  if(!a || !b) return Infinity;
  var dx=b[0]-a[0], dy=b[1]-a[1], dz=b[2]-a[2];
  return Math.sqrt(dx*dx+dy*dy+dz*dz);
}

function normalize(v) {
  var len=Math.sqrt(v[0]*v[0]+v[1]*v[1]+v[2]*v[2]);
  return len>0?[v[0]/len,v[1]/len,v[2]/len]:v;
}

function isAlive(eid) {
  var ents = getEnts();
  if(!ents) return false;
  try {
    if(ents.hasComponent && ents.genericLifeformState) {
      return ents.hasComponent(eid, 'genericLifeformState') &&
             ents.genericLifeformState(eid).isAlive;
    }
  } catch(e) {}
  try {
    if(ents.hasComponent && ents.getGenericLifeformState) {
      return ents.hasComponent(eid, 'genericLifeformState') &&
             ents.getGenericLifeformState(eid).isAlive;
    }
  } catch(e) {}
  // Try via _storage
  try {
    var st = ents._storage || G.noa.entities._storage;
    if(st && st.genericLifeForm) {
      var h = st.genericLifeForm.hash || st.genericLifeForm;
      if(h[eid]) return h[eid].isAlive !== false;
    }
    if(st && st.genericLifeformState) {
      var h2 = st.genericLifeformState.hash || st.genericLifeformState;
      if(h2[eid]) return h2[eid].isAlive !== false;
    }
  } catch(e) {}
  return true; // assume alive if can't check
}

function getPlayerIds() {
  if(!G.noa) return [];
  var names = G.noa.playerNames;
  if(!names) return [];
  var me = G.noa.playerEntity;
  var ids = [];
  for(var id in names) {
    if(names.hasOwnProperty(id)) {
      var eid = Number(id);
      if(eid !== me && !isNaN(eid)) ids.push(eid);
    }
  }
  return ids;
}

function getClosestPlayer(maxDist) {
  var myPos = getMyPos();
  if(!myPos) return null;
  var players = getPlayerIds();
  var closest = null, cd = maxDist || Infinity;
  for(var i = 0; i < players.length; i++) {
    if(!isAlive(players[i])) continue;
    var pos = getPosition(players[i]);
    if(!pos) continue;
    var d = dist(myPos, pos);
    if(d < cd) { cd = d; closest = { id: players[i], pos: pos, dist: d }; }
  }
  return closest;
}

function simulateClick(button) {
  if(!G.canvas) G.canvas = document.querySelector('#noa-canvas');
  if(!G.canvas) return;
  var o = { button: button||0, bubbles: true, cancelable: true };
  G.canvas.dispatchEvent(new MouseEvent('mousedown', o));
  G.canvas.dispatchEvent(new MouseEvent('mouseup', o));
}

function aimAt(pos) {
  if(!G.noa || !G.noa.camera) return;
  var mp = getMyPos();
  if(!mp) return;
  var d = normalize([pos[0]-mp[0], pos[1]-mp[1], pos[2]-mp[2]]);
  G.noa.camera.heading = Math.atan2(d[0], d[2]);
  G.noa.camera.pitch = Math.asin(Math.max(-1, Math.min(1, -d[1])));
}

// ═══════════════════════════════════════
// MODULES
// ═══════════════════════════════════════
var modules = [
  { cat:'Combat', name:'Kill Aura', desc:'Attack nearest', icon:'⚔',
    tick: function() {
      var t = getClosestPlayer(5);
      if(!t) return;
      var mp = getMyPos();
      if(!mp) return;
      var orig = G.noa.camera._dirVector;
      if(orig) {
        G.noa.camera._dirVector = normalize([t.pos[0]-mp[0], t.pos[1]-mp[1], t.pos[2]-mp[2]]);
        simulateClick(0);
        G.noa.camera._dirVector = orig;
      } else {
        aimAt(t.pos);
        simulateClick(0);
      }
    }
  },
  { cat:'Combat', name:'Aimbot', desc:'Lock aim on nearest', icon:'🎯',
    tick: function() { var t = getClosestPlayer(20); if(t) aimAt(t.pos); }
  },
  { cat:'Combat', name:'Trigger Bot', desc:'Auto-attack on aim', icon:'🔫',
    tick: function() {
      var t = getClosestPlayer(5);
      if(!t) return;
      var mp = getMyPos();
      if(!mp) return;
      var d = normalize([t.pos[0]-mp[0], t.pos[1]-mp[1], t.pos[2]-mp[2]]);
      var cam = G.noa.camera._dirVector || [0,0,1];
      if(d[0]*cam[0]+d[1]*cam[1]+d[2]*cam[2] > 0.85) simulateClick(0);
    }
  },
  { cat:'Combat', name:'Auto Click L', desc:'Fast left-click', icon:'🖱',
    tick: function() { simulateClick(0); }
  },
  { cat:'Combat', name:'Auto Click R', desc:'Fast right-click', icon:'🖱',
    tick: function() { simulateClick(2); }
  },
  { cat:'Combat', name:'Anti Shake', desc:'No camera shake', icon:'📷',
    tick: function() {
      try {
        var ents = G.noa.entities || getEnts();
        if(ents && ents.getState) ents.getState(G.noa.playerEntity, 'cameraShake').shakePower = 0;
      } catch(e) {}
    }
  },
  { cat:'Move', name:'Auto Sprint', desc:'Always sprint', icon:'🏃',
    tick: function() {
      try { G.noa.serverSettings.walkingSpeed = G.noa.serverSettings.runningSpeed; } catch(e) {}
    }
  },
  { cat:'Move', name:'Speed', desc:'Walk speed boost', icon:'💨',
    tick: function() {
      try { G.noa.serverSettings.walkingSpeed = 7.4; } catch(e) {}
    },
    off: function() {
      try { G.noa.serverSettings.walkingSpeed = 4.5; } catch(e) {}
    }
  },
  { cat:'Move', name:'Inf Jump', desc:'Jump mid-air', icon:'⬆',
    tick: function() {
      try { G.noa.serverSettings.airJumpCount = Infinity; } catch(e) {}
    },
    off: function() {
      try { G.noa.serverSettings.airJumpCount = 0; } catch(e) {}
    }
  },
  { cat:'Move', name:'Fast Crouch', desc:'Crouch at run speed', icon:'🦆',
    tick: function() {
      try { G.noa.serverSettings.crouchingSpeed = G.noa.serverSettings.runningSpeed; } catch(e) {}
    },
    off: function() {
      try { G.noa.serverSettings.crouchingSpeed = 2; } catch(e) {}
    }
  },
  { cat:'Move', name:'Spider', desc:'Climb walls', icon:'🕷',
    tick: function() {
      try {
        var pe = G.noa.playerEntity, pos = getMyPos();
        if(!pos) return;
        var block = G.noa.getBlock(pos[0], pos[1], pos[2]+1);
        if(block !== 0) {
          var ents = getEnts();
          if(ents && ents.getPhysicsBody) {
            ents.getPhysicsBody(pe).applyImpulse([0, 0.08 * G.noa.serverSettings.jumpAmount, 0]);
          }
        }
      } catch(e) {}
    }
  },
  { cat:'Util', name:'Respawn', desc:'Instant respawn', icon:'💀',
    tick: function() {
      try { G.noa.serverSettings.secsToRespawn = 0; } catch(e) {}
      var b = document.querySelector('.NewButton.BlueButton.RespawnButton');
      if(b) b.click();
    }
  },
  { cat:'Util', name:'New Account', desc:'Clear cookies + reload', icon:'🔄',
    action: function() {
      document.cookie.split(';').forEach(function(c) {
        document.cookie = c.split('=')[0].trim() + '=;expires=Thu,01 Jan 1970 00:00:00 GMT;path=/';
      });
      try { localStorage.clear(); sessionStorage.clear(); } catch(e) {}
      log('Cleared — reloading...');
      setTimeout(function(){ location.reload(); }, 500);
    }
  }
];

var state = {};
modules.forEach(function(m) { state[m.name] = false; });

// ═══════════════════════════════════════
// UI
// ═══════════════════════════════════════
var panel, logEl, modsEl;
var collapsed = false;
var activeCat = 'Combat';

function $(id) { return document.getElementById(id); }

function createUI() {
  var s = document.createElement('style');
  s.textContent = '\
#_bp{position:fixed;top:8px;right:8px;width:260px;font:13px/1.3 system-ui,sans-serif;\
background:#1a1a2e;border:2px solid #e94560;border-radius:14px;color:#e0e0e0;\
z-index:2147483646;box-shadow:0 8px 32px rgba(0,0,0,.6);user-select:none;overflow:hidden;\
touch-action:none}\
#_bp *{box-sizing:border-box}\
#_bh{padding:12px 14px;background:linear-gradient(135deg,#16213e,#1a1a2e);cursor:grab;\
display:flex;align-items:center;justify-content:space-between}\
#_bh .t{font:700 15px system-ui;color:#e94560}\
#_bs{width:12px;height:12px;border-radius:50%;background:#ff4444;\
box-shadow:0 0 6px #ff4444;transition:all .3s}\
#_bs.ok{background:#00ff88;box-shadow:0 0 6px #00ff88}\
._bmin{background:none;border:none;color:#888;font-size:20px;cursor:pointer;padding:0 4px;\
line-height:1}\
#_bb{overflow:hidden;transition:max-height .3s;max-height:600px}\
#_bb.min{max-height:0}\
._tabs{display:flex;border-bottom:1px solid #252b38}\
._tabs button{flex:1;padding:8px 0;background:none;border:none;color:#555;\
font:700 11px system-ui;cursor:pointer;transition:all .15s;border-bottom:2px solid transparent}\
._tabs button.on{color:#e94560;border-bottom-color:#e94560}\
#_bm{max-height:280px;overflow-y:auto;padding:8px;-webkit-overflow-scrolling:touch}\
#_bm::-webkit-scrollbar{width:3px}#_bm::-webkit-scrollbar-thumb{background:#333;border-radius:2px}\
._mod{display:flex;align-items:center;padding:10px;margin:4px 0;border-radius:10px;\
background:#0f3460;transition:background .15s}\
._mod:active{background:#16213e}\
._mi{flex:1;min-width:0}\
._mn{font:600 13px system-ui;color:#eee;display:flex;align-items:center;gap:6px}\
._mn .ico{font-size:16px}\
._md{font-size:11px;color:#666;margin-top:2px}\
._tgl{width:48px;height:28px;border-radius:14px;background:#333;cursor:pointer;\
position:relative;transition:background .2s;border:none;padding:0;flex-shrink:0;margin-left:10px;\
-webkit-tap-highlight-color:transparent}\
._tgl.on{background:#e94560}\
._tgl::after{content:"";position:absolute;top:3px;left:3px;width:22px;height:22px;\
border-radius:50%;background:#fff;transition:left .2s;box-shadow:0 1px 3px rgba(0,0,0,.3)}\
._tgl.on::after{left:23px}\
._act{padding:8px 14px;border-radius:8px;background:#e94560;color:#fff;border:none;\
cursor:pointer;font:700 12px system-ui;flex-shrink:0;margin-left:10px;\
-webkit-tap-highlight-color:transparent}\
._act:active{opacity:.7}\
#_bl{max-height:100px;overflow-y:auto;padding:6px 10px;font:10px monospace;color:#0f0;\
background:#0a0a15;border-top:1px solid #252b38}\
#_bf{padding:8px 10px;border-top:1px solid #252b38;display:flex;justify-content:space-between;\
align-items:center;font-size:10px;color:#555}\
#_bf button{background:none;border:none;color:#e94560;cursor:pointer;font:600 10px system-ui}\
';
  document.head.appendChild(s);

  panel = document.createElement('div');
  panel.id = '_bp';
  panel.innerHTML = '\
<div id="_bh">\
<span class="t">⚔ Bloxd Client</span>\
<div style="display:flex;align-items:center;gap:10px">\
<div id="_bs" title="Waiting..."></div>\
<button class="_bmin" id="_bmin">−</button>\
</div></div>\
<div id="_bb">\
<div class="_tabs" id="_bt"></div>\
<div id="_bm"></div>\
<div id="_bl"></div>\
<div id="_bf"><span>v2.0</span><button id="_blb">Hide Log</button></div>\
</div>';
  document.body.appendChild(panel);

  var cats = [];
  modules.forEach(function(m) { if(cats.indexOf(m.cat)<0) cats.push(m.cat); });
  var tabsEl = $('_bt');
  cats.forEach(function(cat) {
    var b = document.createElement('button');
    b.textContent = cat;
    b.className = cat===activeCat ? 'on' : '';
    b.addEventListener('click', function(e) {
      e.stopPropagation();
      activeCat = cat;
      renderMods();
      renderTabs();
    });
    tabsEl.appendChild(b);
  });

  modsEl = $('_bm');
  logEl = $('_bl');
  renderMods();

  $('_bmin').addEventListener('click', function(e) {
    e.stopPropagation();
    collapsed = !collapsed;
    $('_bb').className = collapsed ? 'min' : '';
    this.textContent = collapsed ? '+' : '−';
  });

  $('_blb').addEventListener('click', function(e) {
    e.stopPropagation();
    var showing = logEl.style.display !== 'none';
    logEl.style.display = showing ? 'none' : 'block';
    this.textContent = showing ? 'Show Log' : 'Hide Log';
  });

  makeDraggable(panel, $('_bh'));
  panel.style.border = '2px solid #e94560';
  setTimeout(function(){ panel.style.borderColor = '#16213e'; }, 800);
  setTimeout(function(){ panel.style.borderColor = '#e94560'; }, 1600);
}

function renderTabs() {
  var tabs = $('_bt').children;
  for(var i=0; i<tabs.length; i++) tabs[i].className = tabs[i].textContent===activeCat ? 'on' : '';
}

function renderMods() {
  modsEl.innerHTML = '';
  modules.forEach(function(m) {
    if(m.cat !== activeCat) return;
    var el = document.createElement('div');
    el.className = '_mod';
    var info = document.createElement('div');
    info.className = '_mi';
    info.innerHTML = '<div class="_mn"><span class="ico">' + (m.icon||'') + '</span> ' + m.name + '</div>' +
                     '<div class="_md">' + m.desc + '</div>';
    el.appendChild(info);

    if(m.action) {
      var btn = document.createElement('button');
      btn.className = '_act';
      btn.textContent = 'Run';
      btn.addEventListener('click', function(e) { e.stopPropagation(); m.action(); });
      el.appendChild(btn);
    } else if(m.tick) {
      var tgl = document.createElement('button');
      tgl.className = '_tgl' + (state[m.name] ? ' on' : '');
      tgl.addEventListener('click', function(e) {
        e.stopPropagation();
        state[m.name] = !state[m.name];
        tgl.className = '_tgl' + (state[m.name] ? ' on' : '');
        if(!state[m.name] && m.off) m.off();
      });
      el.appendChild(tgl);
    }
    modsEl.appendChild(el);
  });
}

function updateStatus() {
  var d = $('_bs');
  if(d) d.className = (G.injected && G.noa) ? 'ok' : '';
}

function makeDraggable(el, handle) {
  var dragging=false, ox=0, oy=0;
  function start(e) {
    dragging=true;
    var r=el.getBoundingClientRect();
    var cx=e.touches?e.touches[0].clientX:e.clientX;
    var cy=e.touches?e.touches[0].clientY:e.clientY;
    ox=cx-r.left; oy=cy-r.top;
    e.preventDefault();
  }
  function move(e) {
    if(!dragging) return;
    var cx=e.touches?e.touches[0].clientX:e.clientX;
    var cy=e.touches?e.touches[0].clientY:e.clientY;
    el.style.left=(cx-ox)+'px'; el.style.top=(cy-oy)+'px'; el.style.right='auto';
    e.preventDefault();
  }
  function end() { dragging=false; }
  handle.addEventListener('mousedown', start);
  handle.addEventListener('touchstart', start, {passive:false});
  document.addEventListener('mousemove', move);
  document.addEventListener('touchmove', move, {passive:false});
  document.addEventListener('mouseup', end);
  document.addEventListener('touchend', end);
}

// ═══════════════════════════════════════
// GAME LOOP
// ═══════════════════════════════════════
setInterval(function() {
  if(!G.injected || !G.noa) return;
  modules.forEach(function(m) {
    if(state[m.name] && m.tick) { try { m.tick(); } catch(e) {} }
  });
}, 50);

// ═══════════════════════════════════════
// INIT
// ═══════════════════════════════════════
if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', createUI);
else createUI();

})();
