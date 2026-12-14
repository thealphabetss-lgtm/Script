(function() {
  'use strict';

  if (window.__sf) { window.__sf.toggle(); return; }

  document.body.style.border = '4px solid #4a90d9';
  setTimeout(function() { document.body.style.border = ''; }, 500);

  // ============ CONFIG ============
  var MAX_DEPTH = 18;
  var MOVE_TIME = 3000;        // ms — engine thinks for max this long
  var STABLE_DEPTHS = 3;       // play early if best move unchanged for this many depths

  // ============ STATE ============
  var engine = null;
  var currentFen = '';
  var lastBoardFen = '';
  var myColor = null;
  var analyzing = false;
  var autoPlay = false;
  var pendingBestMove = null;
  var debounceTimer = null;
  var analysisGeneration = 0;
  var stableBestMove = '';     // tracks if best move is consistent
  var stableCount = 0;         // how many depths in a row it's been the same

  var $ = function(id) { return document.getElementById(id); };

  // ============ BOARD PARSING ============

  function getBoard() {
    return document.querySelector('.board,chess-board,wc-chess-board,#board-layout-chessboard');
  }

  function detectColor() {
    var bd = getBoard();
    if (!bd) return null;

    // Method 1: Check 'flipped' class on the board
    if (bd.classList.contains('flipped')) return 'b';

    // Method 2: Check board coordinates — if '1' is at the bottom, we're white
    var coords = document.querySelectorAll('.coordinates-rank text,.coords-rank,.board-layout-sidebar .coords text');
    if (coords.length) {
      var last = coords[coords.length - 1];
      var txt = (last.textContent || last.innerText || '').trim();
      if (txt === '1') return 'w';
      if (txt === '8') return 'b';
    }

    // Method 3: Check the position of the first rank pieces
    // If white pieces (uppercase square classes) are at ranks 1-2 on the bottom, we're white
    var pieces = document.querySelectorAll('.piece');
    var whiteKingSquare = null;
    for (var i = 0; i < pieces.length; i++) {
      var cls = pieces[i].className;
      if (cls.indexOf('wk') >= 0) {
        var m = cls.match(/square-(\d)(\d)/);
        if (m) whiteKingSquare = +m[2]; // rank
        break;
      }
    }

    // Method 4: Check board element's style transform for rotation
    if (bd.style.transform && bd.style.transform.indexOf('rotate') >= 0) return 'b';

    // Method 5: Check data attributes
    if (bd.getAttribute('data-flipped') === 'true') return 'b';
    var orientation = bd.getAttribute('data-orientation') || bd.getAttribute('orientation');
    if (orientation === 'black') return 'b';
    if (orientation === 'white') return 'w';

    // Default: assume white (unflipped)
    return 'w';
  }

  // ============ FEN EXTRACTION — INTERNAL API FIRST ============
  // Try to get the FEN directly from chess.com's game objects.
  // This is 100% accurate — no DOM parsing, no ghost pieces.

  function getInternalFen() {
    try {
      // Method 1: chess-board / wc-chess-board web component
      var cb = document.querySelector('chess-board,wc-chess-board');
      if (cb) {
        // Try .game.getFEN() or .game.fen()
        if (cb.game) {
          if (cb.game.getFEN) return cb.game.getFEN();
          if (cb.game.fen) {
            var f = typeof cb.game.fen === 'function' ? cb.game.fen() : cb.game.fen;
            if (f && f.indexOf('/') > 0) return f;
          }
          if (cb.game.position && cb.game.position.fen) {
            var f2 = typeof cb.game.position.fen === 'function' ? cb.game.position.fen() : cb.game.position.fen;
            if (f2 && f2.indexOf('/') > 0) return f2;
          }
        }
      }
    } catch(e) {}

    try {
      // Method 2: Scan for game controller on board layout
      var layout = document.querySelector('.board-layout-main,.game-layout,.board-layout');
      if (layout) {
        var reactKey = Object.keys(layout).find(function(k) { return k.startsWith('__react') || k.startsWith('__vue'); });
        if (reactKey) {
          var fiber = layout[reactKey];
          // Walk up the fiber tree looking for game state
          var node = fiber;
          for (var i = 0; i < 20 && node; i++) {
            try {
              var s = node.memoizedState || node.stateNode;
              if (s && s.game && s.game.getFEN) return s.game.getFEN();
              if (s && s.game && s.game.fen) {
                var f = typeof s.game.fen === 'function' ? s.game.fen() : s.game.fen;
                if (f && f.indexOf('/') > 0) return f;
              }
            } catch(e2) {}
            node = node.return || node._hostParent || node.$parent;
          }
        }
      }
    } catch(e) {}

    try {
      // Method 3: Global game objects
      var g = window.game || window.chessGame || window.boardGame;
      if (g) {
        if (g.getFEN) return g.getFEN();
        if (g.fen) return typeof g.fen === 'function' ? g.fen() : g.fen;
      }
    } catch(e) {}

    try {
      // Method 4: Search window for objects with getFEN
      var keys = Object.getOwnPropertyNames(window);
      for (var i = 0; i < keys.length; i++) {
        try {
          var v = window[keys[i]];
          if (v && typeof v === 'object' && v.getFEN && typeof v.getFEN === 'function') {
            var f = v.getFEN();
            if (f && typeof f === 'string' && f.indexOf('/') > 0) return f;
          }
        } catch(e2) {}
      }
    } catch(e) {}

    return null;
  }

  function sideToMove() {
    // Method 1: Check active/highlighted move in move list
    var activeMove = document.querySelector('.move.active [data-ply],.node.selected[data-ply],.move.selected [data-ply]');
    if (activeMove) {
      var ply = +(activeMove.getAttribute('data-ply')) || 0;
      return ply % 2 === 0 ? 'b' : 'w';
    }

    // Method 2: Highest ply in move list
    var nodes = document.querySelectorAll('.move [data-ply],.node[data-ply]');
    var maxPly = 0;
    for (var i = 0; i < nodes.length; i++) {
      var v = +(nodes[i].getAttribute('data-ply')) || 0;
      if (v > maxPly) maxPly = v;
    }
    if (maxPly > 0) return maxPly % 2 === 0 ? 'w' : 'b';

    // Method 3: Check clock — the active/running clock = side to move
    var clocks = document.querySelectorAll('.clock-component,.clock-time,.clock-bottom,.clock-top');
    for (var c = 0; c < clocks.length; c++) {
      if (clocks[c].classList.contains('clock-player-turn') || clocks[c].classList.contains('clock-running')) {
        var rect = clocks[c].getBoundingClientRect();
        var isBottom = rect.top > window.innerHeight / 2;
        if (isBottom) return myColor || 'w';
        else return myColor === 'w' ? 'b' : 'w';
      }
    }

    return 'w';
  }

  // DOM-based FEN builder — fallback only when internal API not available
  function buildFenFromDOM() {
    var pieces = document.querySelectorAll('.piece');
    if (!pieces.length) return null;

    var board = [], valid = {p:1,n:1,b:1,r:1,q:1,k:1};
    for (var i = 0; i < 8; i++) {
      board[i] = [];
      for (var j = 0; j < 8; j++) board[i][j] = null;
    }

    var occupied = {}; // track which squares have pieces to detect duplicates
    var pieceCount = 0, whiteKings = 0, blackKings = 0;

    pieces.forEach(function(el) {
      // Skip ghost/dragging/fading pieces
      if (el.classList.contains('ghost') || el.classList.contains('dragging') ||
          el.classList.contains('drag-piece') || el.classList.contains('fading')) return;

      // Skip elements with opacity 0 or display none
      var cs = window.getComputedStyle(el);
      if (cs.opacity === '0' || cs.display === 'none' || cs.visibility === 'hidden') return;

      var color = null, type = null, file = null, rank = null;
      var classes = el.className.split(/\s+/);

      for (var ci = 0; ci < classes.length; ci++) {
        var cls = classes[ci];
        if (cls.length === 2 && (cls[0] === 'w' || cls[0] === 'b') && valid[cls[1]]) {
          color = cls[0]; type = cls[1];
        }
        var m = cls.match(/^square-(\d)(\d)$/);
        if (m) { file = +m[1] - 1; rank = +m[2] - 1; }
      }

      if (color != null && type != null && file != null && rank != null) {
        var sqKey = file + ',' + rank;
        if (!occupied[sqKey]) {
          occupied[sqKey] = true;
          board[7 - rank][file] = color === 'w' ? type.toUpperCase() : type;
          pieceCount++;
          if (type === 'k') { if (color === 'w') whiteKings++; else blackKings++; }
        }
        // If square already occupied, skip (animation duplicate)
      }
    });

    // Sanity: exactly 1 king per side, max 32 pieces
    if (whiteKings !== 1 || blackKings !== 1 || pieceCount > 32 || pieceCount < 2) return null;

    var fen = '', empty, r, c;
    for (r = 0; r < 8; r++) {
      empty = 0;
      for (c = 0; c < 8; c++) {
        if (board[r][c]) {
          if (empty) fen += empty;
          empty = 0;
          fen += board[r][c];
        } else empty++;
      }
      if (empty) fen += empty;
      if (r < 7) fen += '/';
    }

    var stm = sideToMove();
    fen += ' ' + stm;

    var castling = '';
    if (board[7][4] === 'K') {
      if (board[7][7] === 'R') castling += 'K';
      if (board[7][0] === 'R') castling += 'Q';
    }
    if (board[0][4] === 'k') {
      if (board[0][7] === 'r') castling += 'k';
      if (board[0][0] === 'r') castling += 'q';
    }

    return fen + ' ' + (castling || '-') + ' - 0 1';
  }

  // Master FEN function — tries internal API first, falls back to DOM
  function buildFen() {
    // Try internal API — always accurate, no ghost pieces
    var internalFen = getInternalFen();
    if (internalFen) {
      // Internal FEN is complete — just validate it has at least the position part
      var parts = internalFen.split(' ');
      if (parts.length >= 2 && parts[0].indexOf('/') > 0) {
        // Use the side-to-move from the FEN if present, otherwise detect
        if (parts.length < 6) {
          // Pad missing FEN fields
          var stm = parts[1] || sideToMove();
          var cast = parts[2] || '-';
          var ep = parts[3] || '-';
          return parts[0] + ' ' + stm + ' ' + cast + ' ' + ep + ' 0 1';
        }
        return internalFen;
      }
    }

    // Fallback to DOM parsing
    return buildFenFromDOM();
  }

  // ============ ARROW DRAWING ============

  function clearArrow() {
    var el = document.getElementById('_sfa');
    if (el) el.remove();
  }

  function drawArrow(move) {
    clearArrow();
    if (!move || move.length < 4) return;

    var bd = getBoard();
    if (!bd) return;

    var flipped = bd.classList.contains('flipped') ? 1 : 0;
    var w = bd.offsetWidth, sq = w / 8;

    var f1 = move.charCodeAt(0) - 97, r1 = +move[1] - 1;
    var f2 = move.charCodeAt(2) - 97, r2 = +move[3] - 1;

    var x1 = flipped ? (7 - f1) * sq + sq / 2 : f1 * sq + sq / 2;
    var y1 = flipped ? r1 * sq + sq / 2 : (7 - r1) * sq + sq / 2;
    var x2 = flipped ? (7 - f2) * sq + sq / 2 : f2 * sq + sq / 2;
    var y2 = flipped ? r2 * sq + sq / 2 : (7 - r2) * sq + sq / 2;

    var dx = x2 - x1, dy = y2 - y1;
    var len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1) return;

    var ux = dx / len, uy = dy / len;
    var pad = sq * 0.15, sw = sq * 0.22;

    var overlay = document.createElement('div');
    overlay.id = '_sfa';
    overlay.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;z-index:99';
    overlay.innerHTML = '<svg viewBox="0 0 ' + w + ' ' + w + '" style="width:100%;height:100%">' +
      '<defs><marker id="_ah" markerWidth="4" markerHeight="4" refX="2.5" refY="2" orient="auto">' +
      '<polygon points="0 0,4 2,0 4" fill="rgba(0,180,90,.85)"/></marker></defs>' +
      '<circle cx="' + x1 + '" cy="' + y1 + '" r="' + (sq * 0.22) + '" fill="rgba(0,180,90,.3)"/>' +
      '<line x1="' + (x1 + ux * pad) + '" y1="' + (y1 + uy * pad) + '" x2="' + (x2 - ux * pad) + '" y2="' + (y2 - uy * pad) + '"' +
      ' stroke="rgba(0,180,90,.85)" stroke-width="' + sw + '" stroke-linecap="round" marker-end="url(#_ah)"/></svg>';

    if (getComputedStyle(bd).position === 'static') bd.style.position = 'relative';
    bd.appendChild(overlay);
  }

  // ============ AUTO-PLAY: MULTIPLE METHODS ============

  // Method 1: Chess.com internal board API
  function tryInternalAPI(uci) {
    try {
      // chess-board web component exposes game object
      var cb = document.querySelector('chess-board,wc-chess-board');
      if (cb && cb.game && cb.game.move) {
        cb.game.move(uci);
        return true;
      }
      if (cb && cb.game && cb.game.makeMove) {
        cb.game.makeMove(uci);
        return true;
      }
    } catch(e) {}

    // Try the board controller
    try {
      var ctrl = document.querySelector('.board-layout-main');
      if (ctrl) {
        var keys = Object.keys(ctrl);
        for (var i = 0; i < keys.length; i++) {
          var v = ctrl[keys[i]];
          if (v && v.game && v.game.move) {
            v.game.move(uci);
            return true;
          }
        }
      }
    } catch(e) {}

    // Try window.game
    try {
      if (window.game && window.game.move) {
        window.game.move(uci);
        return true;
      }
    } catch(e) {}

    return false;
  }

  // Method 2: Input API — trigger chess.com's onDrop handler via drag events
  function tryDragPlay(uci, bd) {
    try {
      var flipped = bd.classList.contains('flipped') ? 1 : 0;
      var w = bd.offsetWidth, sq = w / 8;
      var rect = bd.getBoundingClientRect();

      var f1 = uci.charCodeAt(0) - 97, r1 = +uci[1] - 1;
      var f2 = uci.charCodeAt(2) - 97, r2 = +uci[3] - 1;

      var x1 = flipped ? (7 - f1) * sq + sq / 2 : f1 * sq + sq / 2;
      var y1 = flipped ? r1 * sq + sq / 2 : (7 - r1) * sq + sq / 2;
      var x2 = flipped ? (7 - f2) * sq + sq / 2 : f2 * sq + sq / 2;
      var y2 = flipped ? r2 * sq + sq / 2 : (7 - r2) * sq + sq / 2;

      var cx1 = rect.left + x1, cy1 = rect.top + y1;
      var cx2 = rect.left + x2, cy2 = rect.top + y2;

      // Find the piece element at the source square
      var sqClass = 'square-' + (f1 + 1) + (r1 + 1);
      var pieceEl = bd.querySelector('.piece.' + sqClass);
      if (!pieceEl) pieceEl = document.elementFromPoint(cx1, cy1);
      if (!pieceEl) return false;

      var baseOpts = { bubbles: true, cancelable: true, button: 0, view: window };

      // Pointer/mouse down on source
      pieceEl.dispatchEvent(new PointerEvent('pointerdown', Object.assign({}, baseOpts, { clientX: cx1, clientY: cy1, pointerId: 1 })));
      pieceEl.dispatchEvent(new MouseEvent('mousedown', Object.assign({}, baseOpts, { clientX: cx1, clientY: cy1 })));

      // Small move to trigger drag
      setTimeout(function() {
        var mx = cx1 + (cx2 - cx1) * 0.5;
        var my = cy1 + (cy2 - cy1) * 0.5;
        pieceEl.dispatchEvent(new PointerEvent('pointermove', Object.assign({}, baseOpts, { clientX: mx, clientY: my, pointerId: 1 })));
        pieceEl.dispatchEvent(new MouseEvent('mousemove', Object.assign({}, baseOpts, { clientX: mx, clientY: my })));

        // Drop on destination
        setTimeout(function() {
          var destEl = document.elementFromPoint(cx2, cy2) || bd;
          destEl.dispatchEvent(new PointerEvent('pointermove', Object.assign({}, baseOpts, { clientX: cx2, clientY: cy2, pointerId: 1 })));
          destEl.dispatchEvent(new MouseEvent('mousemove', Object.assign({}, baseOpts, { clientX: cx2, clientY: cy2 })));
          destEl.dispatchEvent(new PointerEvent('pointerup', Object.assign({}, baseOpts, { clientX: cx2, clientY: cy2, pointerId: 1 })));
          destEl.dispatchEvent(new MouseEvent('mouseup', Object.assign({}, baseOpts, { clientX: cx2, clientY: cy2 })));

          // Handle promotion
          if (uci.length > 4) {
            setTimeout(function() {
              var promo = uci[4].toLowerCase();
              var promoEl = document.querySelector('.promotion-piece.' + (myColor || 'w') + promo);
              if (promoEl) promoEl.click();
            }, 200);
          }
        }, 50);
      }, 50);

      return true;
    } catch(e) { return false; }
  }

  // Method 3: Click-click (original)
  function tryClickPlay(uci, bd) {
    var flipped = bd.classList.contains('flipped') ? 1 : 0;
    var w = bd.offsetWidth, sq = w / 8;
    var rect = bd.getBoundingClientRect();

    var f1 = uci.charCodeAt(0) - 97, r1 = +uci[1] - 1;
    var f2 = uci.charCodeAt(2) - 97, r2 = +uci[3] - 1;

    var x1 = flipped ? (7 - f1) * sq + sq / 2 : f1 * sq + sq / 2;
    var y1 = flipped ? r1 * sq + sq / 2 : (7 - r1) * sq + sq / 2;
    var x2 = flipped ? (7 - f2) * sq + sq / 2 : f2 * sq + sq / 2;
    var y2 = flipped ? r2 * sq + sq / 2 : (7 - r2) * sq + sq / 2;

    var cx1 = rect.left + x1, cy1 = rect.top + y1;
    var cx2 = rect.left + x2, cy2 = rect.top + y2;

    function tap(x, y) {
      var opts = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, view: window, pointerId: 1 };
      var el = document.elementFromPoint(x, y) || bd;
      el.dispatchEvent(new PointerEvent('pointerdown', opts));
      el.dispatchEvent(new MouseEvent('mousedown', opts));
      el.dispatchEvent(new PointerEvent('pointerup', opts));
      el.dispatchEvent(new MouseEvent('mouseup', opts));
      el.dispatchEvent(new MouseEvent('click', opts));
    }

    tap(cx1, cy1);

    setTimeout(function() {
      tap(cx2, cy2);

      if (uci.length > 4) {
        setTimeout(function() {
          var promo = uci[4].toLowerCase();
          var promoEl = document.querySelector('.promotion-piece.' + (myColor || 'w') + promo);
          if (promoEl) promoEl.click();
        }, 200);
      }
    }, 200);
  }

  // Master play function — tries all methods
  function playMove(uci) {
    if (!uci || uci.length < 4) return;

    var bd = getBoard();
    if (!bd) return;

    // Method 1: internal API
    if (tryInternalAPI(uci)) return;

    // Method 2: drag simulation
    if (tryDragPlay(uci, bd)) return;

    // Method 3: click-click fallback
    tryClickPlay(uci, bd);
  }

  // ============ EVAL FORMATTING ============

  function formatEval(type, raw) {
    var val = raw;
    if (myColor) {
      var stm = currentFen.split(' ')[1];
      if (stm && stm !== myColor) val = -val;
    }
    var abs = Math.abs(val);
    var str = type === 'cp' ? (abs / 100).toFixed(1) : 'M' + abs;
    return { text: (val >= 0 ? '+' : '−') + str, value: val, raw: raw, type: type };
  }

  function evalToBarPct(type, raw) {
    if (type === 'mate') return raw > 0 ? 96 : 4;
    var pct = 50 + 50 * (2 / (1 + Math.exp(-0.004 * raw)) - 1);
    return Math.max(3, Math.min(97, pct));
  }

  function moveToReadable(uci) {
    if (!uci || uci.length < 4) return uci;
    return uci.substring(0, 2) + '→' + uci.substring(2, 4) + (uci.length > 4 ? ('=' + uci[4].toUpperCase()) : '');
  }

  // ============ UI ============

  var panel = document.createElement('div');
  panel.id = '_sf';
  panel.style.cssText = 'position:fixed!important;bottom:80px!important;right:8px!important;z-index:2147483647!important;' +
    'background:#1a1a2e!important;color:#e0e0e0!important;font-family:system-ui,-apple-system,sans-serif!important;' +
    'border:2px solid #4a90d9!important;border-radius:14px!important;width:224px!important;' +
    'box-shadow:0 8px 32px rgba(0,0,0,.7)!important;overflow:hidden!important;font-size:13px!important;' +
    'display:block!important;visibility:visible!important;opacity:1!important;pointer-events:auto!important;';

  panel.innerHTML =
    '<div id="_hd" style="background:linear-gradient(135deg,#16213e,#1a1a3e);padding:8px 12px;display:flex;align-items:center;gap:8px;touch-action:none;user-select:none;-webkit-user-select:none;cursor:grab">' +
      '<b style="color:#4a90d9;font-size:15px">♞</b>' +
      '<span style="color:#ccc;font-size:13px;font-weight:600;flex:1">Stockfish</span>' +
      '<span id="_cb" style="font-size:10px;padding:2px 7px;border-radius:4px;background:#333;color:#aaa;font-weight:700;letter-spacing:.5px">?</span>' +
      '<button id="_xb" style="background:none;border:none;color:#555;font-size:18px;cursor:pointer;padding:0 2px;line-height:1">✕</button>' +
    '</div>' +
    '<div style="height:8px;background:#333;position:relative;overflow:hidden">' +
      '<div id="_ef" style="position:absolute;left:0;top:0;height:100%;width:50%;background:linear-gradient(90deg,#f5f5f5,#ddd);transition:width .5s cubic-bezier(.4,0,.2,1);border-radius:0 4px 4px 0"></div>' +
    '</div>' +
    '<div style="padding:10px 12px 6px">' +
      '<div style="display:flex;align-items:baseline;justify-content:space-between;margin-bottom:4px">' +
        '<span id="_ev" style="font-size:22px;font-weight:800;font-family:\'SF Mono\',Menlo,Consolas,monospace;color:#7fdbca;min-width:50px;letter-spacing:-.5px"></span>' +
        '<span id="_st" style="font-size:11px;color:#888;text-align:right">Ready</span>' +
      '</div>' +
      '<div id="_mv" style="font-size:13px;color:#bbc;margin-bottom:3px;min-height:18px;font-weight:500"></div>' +
      '<div id="_pv" style="font-size:10px;color:#667;font-family:\'SF Mono\',Menlo,Consolas,monospace;word-break:break-all;max-height:30px;overflow:hidden;min-height:14px;line-height:1.5"></div>' +
    '</div>' +
    '<div style="padding:0 12px 6px;display:flex;gap:6px">' +
      '<button id="_go" style="background:#4a90d9;color:#fff;border:0;padding:10px 0;border-radius:8px;font:600 13px/1 system-ui;flex:1;cursor:pointer">▶ Analyze</button>' +
      '<button id="_cl" style="background:#2a2a3e;color:#888;border:1px solid #3a3a4e;padding:10px 14px;border-radius:8px;font:13px/1 system-ui;cursor:pointer">↺</button>' +
    '</div>' +
    '<div style="padding:0 12px 10px">' +
      '<button id="_ap" style="width:100%;padding:8px 0;border-radius:8px;font:600 12px/1 system-ui;cursor:pointer;border:1px solid #3a3a4e;background:#2a2a3e;color:#888;transition:all .2s">⚡ Auto-Play: OFF</button>' +
    '</div>';

  document.body.appendChild(panel);

  // ============ DRAG ============

  var dragOffX, dragOffY;
  var hd = $('_hd');

  hd.addEventListener('touchstart', function(e) {
    var t = e.touches[0], r = panel.getBoundingClientRect();
    dragOffX = t.clientX - r.left; dragOffY = t.clientY - r.top;
  }, { passive: true });

  hd.addEventListener('touchmove', function(e) {
    e.preventDefault();
    var t = e.touches[0];
    panel.style.left = (t.clientX - dragOffX) + 'px';
    panel.style.top = (t.clientY - dragOffY) + 'px';
    panel.style.right = 'auto'; panel.style.bottom = 'auto';
  }, { passive: false });

  hd.addEventListener('mousedown', function(e) {
    var r = panel.getBoundingClientRect();
    dragOffX = e.clientX - r.left; dragOffY = e.clientY - r.top;
    function onMove(ev) {
      panel.style.left = (ev.clientX - dragOffX) + 'px';
      panel.style.top = (ev.clientY - dragOffY) + 'px';
      panel.style.right = 'auto'; panel.style.bottom = 'auto';
    }
    function onUp() { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp); }
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });

  // ============ BUTTONS ============

  $('_xb').onclick = function() {
    if (engine) engine.terminate();
    clearArrow(); panel.remove(); delete window.__sf;
  };

  $('_go').onclick = function() { analyze(); };

  $('_ap').onclick = function() {
    autoPlay = !autoPlay;
    var btn = $('_ap');
    if (autoPlay) {
      btn.textContent = '⚡ Auto-Play: ON';
      btn.style.background = '#1a3a2e'; btn.style.borderColor = '#7fdbca'; btn.style.color = '#7fdbca';
      checkAndAnalyze();
    } else {
      btn.textContent = '⚡ Auto-Play: OFF';
      btn.style.background = '#2a2a3e'; btn.style.borderColor = '#3a3a4e'; btn.style.color = '#888';
      pendingBestMove = null;
    }
  };

  $('_cl').onclick = function() {
    if (engine) engine.postMessage('stop');
    clearArrow(); analyzing = false; pendingBestMove = null; analysisGeneration++;
    stableBestMove = ''; stableCount = 0;
    $('_ev').textContent = ''; $('_mv').textContent = ''; $('_pv').textContent = '';
    $('_ef').style.width = '50%'; $('_st').textContent = 'Ready';
  };

  // ============ COLOR BADGE ============

  function updateColorBadge() {
    myColor = detectColor();
    var badge = $('_cb');
    if (myColor === 'w') { badge.textContent = 'W'; badge.style.background = '#fff'; badge.style.color = '#111'; }
    else if (myColor === 'b') { badge.textContent = 'B'; badge.style.background = '#333'; badge.style.color = '#fff'; }
    else { badge.textContent = '?'; badge.style.background = '#333'; badge.style.color = '#aaa'; }
  }

  // ============ ENGINE ============

  function loadEngine(callback) {
    $('_st').textContent = 'Loading engine...';
    var url = 'https://cdn.jsdelivr.net/npm/stockfish.js@10.0.2/stockfish.js';

    fetch(url).then(function(r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    }).then(function(code) {
      $('_st').textContent = 'Starting...';
      var blob = new Blob([code], { type: 'application/javascript' });
      var w = new Worker(URL.createObjectURL(blob));

      var ready = false;
      var timeout = setTimeout(function() { if (!ready) { w.terminate(); $('_st').textContent = 'Engine failed!'; } }, 20000);

      w.onmessage = function(e) {
        if (typeof e.data === 'string' && e.data.indexOf('readyok') >= 0 && !ready) {
          ready = true; clearTimeout(timeout);
          engine = w;
          $('_st').textContent = 'Ready';
          if (callback) callback();
        }
      };
      w.onerror = function() { if (!ready) { clearTimeout(timeout); $('_st').textContent = 'Engine failed!'; } };

      w.postMessage('uci');
      w.postMessage('isready');
    }).catch(function(e) { $('_st').textContent = 'Load failed: ' + e.message; });
  }

  // ============ ANALYSIS ============

  function checkAndAnalyze() {
    updateColorBadge();
    var freshFen = buildFen();
    if (!freshFen) { $('_st').textContent = 'No board found'; return; }

    var stm = freshFen.split(' ')[1];

    if (myColor && stm !== myColor) {
      clearArrow(); pendingBestMove = null; lastBoardFen = freshFen;
      $('_ev').textContent = ''; $('_mv').textContent = ''; $('_pv').textContent = '';
      $('_st').textContent = "Opponent’s turn…"; $('_ef').style.width = '50%';
      return;
    }

    if (freshFen === currentFen && analyzing) return;
    if (freshFen === currentFen && !analyzing && pendingBestMove) return;

    lastBoardFen = freshFen; pendingBestMove = null; clearArrow();
    analyze(freshFen);
  }

  function analyze(fen) {
    updateColorBadge();
    if (!fen) {
      fen = buildFen();
      if (!fen) { $('_st').textContent = 'No board found'; return; }
    }

    currentFen = fen; lastBoardFen = fen;
    clearArrow(); pendingBestMove = null;
    stableBestMove = ''; stableCount = 0;
    $('_ev').textContent = ''; $('_mv').textContent = ''; $('_pv').textContent = '';
    analyzing = true; analysisGeneration++;

    if (!engine) { loadEngine(function() { runAnalysis(); }); }
    else { runAnalysis(); }
  }

  function runAnalysis() {
    if (!engine || !currentFen) return;
    var gen = analysisGeneration;

    engine.onmessage = function(e) {
      if (gen !== analysisGeneration) return;
      handleEngineMsg(e, gen);
    };

    engine.postMessage('stop');
    engine.postMessage('ucinewgame');

    setTimeout(function() {
      if (gen !== analysisGeneration) return;
      engine.postMessage('position fen ' + currentFen);
      // Use both depth limit and time limit — whichever hits first
      engine.postMessage('go depth ' + MAX_DEPTH + ' movetime ' + MOVE_TIME);
      $('_st').textContent = 'Thinking...';
    }, 30);
  }

  function commitMove(best, gen) {
    if (gen !== analysisGeneration) return;
    analyzing = false;

    // Stop engine early if still running
    if (engine) engine.postMessage('stop');

    if (autoPlay && myColor) {
      // Re-read board to verify it hasn't changed
      var freshFen = buildFen();
      var stm = freshFen ? freshFen.split(' ')[1] : null;

      if (freshFen === currentFen && stm === myColor) {
        $('_st').textContent = 'Playing...';
        setTimeout(function() {
          var checkFen = buildFen();
          if (checkFen !== currentFen) {
            $('_st').textContent = 'Board changed!';
            pendingBestMove = null; clearArrow();
            setTimeout(function() { checkAndAnalyze(); }, 200);
            return;
          }
          clearArrow();
          playMove(best);
          $('_st').textContent = 'Played ✓';
          pendingBestMove = null;
        }, 150);
        return;
      } else {
        $('_st').textContent = 'Board changed!';
        pendingBestMove = null; clearArrow();
        setTimeout(function() { checkAndAnalyze(); }, 200);
        return;
      }
    }

    $('_st').textContent = 'Done ✓';
  }

  function handleEngineMsg(e, gen) {
    var msg = e.data;
    if (typeof msg !== 'string') return;

    if (msg.indexOf('info') === 0 && msg.indexOf(' pv ') > 0) {
      var depthMatch = msg.match(/depth (\d+)/);
      var scoreMatch = msg.match(/score (cp|mate) (-?\d+)/);
      var pvMatch = msg.match(/ pv (.+)$/);

      if (scoreMatch && pvMatch) {
        var type = scoreMatch[1]; var raw = +scoreMatch[2];
        var ev = formatEval(type, raw);
        var pvMoves = pvMatch[1].trim().split(/\s+/);
        var depth = depthMatch ? +depthMatch[1] : 0;

        $('_ev').textContent = ev.text;
        $('_ev').style.color = ev.value >= 0 ? '#7fdbca' : '#f08080';
        $('_mv').textContent = '◆ Best: ' + moveToReadable(pvMoves[0]);
        $('_st').textContent = 'd' + depth + '/' + MAX_DEPTH;
        $('_pv').textContent = pvMoves.slice(0, 10).map(moveToReadable).join('  ');

        var barPct = evalToBarPct(type, raw);
        $('_ef').style.width = (myColor === 'b' ? (100 - barPct) : barPct) + '%';

        if (pvMoves[0] && pvMoves[0].length >= 4) {
          drawArrow(pvMoves[0]);
          pendingBestMove = pvMoves[0];

          // Track stability — if same best move for STABLE_DEPTHS in a row, play it early
          if (pvMoves[0] === stableBestMove) {
            stableCount++;
          } else {
            stableBestMove = pvMoves[0];
            stableCount = 1;
          }

          // Early exit: confident move (stable for N depths, and depth >= 8)
          if (autoPlay && stableCount >= STABLE_DEPTHS && depth >= 8) {
            commitMove(pvMoves[0], gen);
          }

          // Also play immediately on forced mate
          if (autoPlay && type === 'mate' && Math.abs(raw) <= 5 && depth >= 6) {
            commitMove(pvMoves[0], gen);
          }
        }
      }
    }

    if (msg.indexOf('bestmove') === 0) {
      if (!analyzing) return; // Already committed early
      analyzing = false;
      var best = msg.split(/\s+/)[1];
      if (best && best.length >= 4) {
        pendingBestMove = best;
        $('_mv').textContent = '★ Best: ' + moveToReadable(best);
        drawArrow(best);
        commitMove(best, gen);
      } else {
        $('_st').textContent = 'Done ✓';
      }
    }
  }

  // ============ BOARD CHANGE DETECTION ============

  var bd = getBoard();
  if (bd) {
    new MutationObserver(function() {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(function() {
        updateColorBadge();

        // Wait for animations to settle — read twice with a gap
        var freshFen = buildFen();
        if (!freshFen) return; // board mid-animation (sanity check failed), wait for next mutation

        // Confirm read is stable — read again after a short pause
        setTimeout(function() {
          var confirmFen = buildFen();
          if (!confirmFen || confirmFen !== freshFen) return; // still changing, wait

          if (confirmFen === lastBoardFen) return;
          lastBoardFen = confirmFen;
          var stm = confirmFen.split(' ')[1];

          if (analyzing && confirmFen !== currentFen) {
            analysisGeneration++;
            if (engine) engine.postMessage('stop');
            analyzing = false; pendingBestMove = null; clearArrow();
            stableBestMove = ''; stableCount = 0;
          }

          if (myColor && stm === myColor) {
            analyze(confirmFen);
          } else if (myColor && stm !== myColor) {
            clearArrow(); pendingBestMove = null;
            $('_ev').textContent = ''; $('_mv').textContent = ''; $('_pv').textContent = '';
            $('_st').textContent = "Opponent’s turn…"; $('_ef').style.width = '50%';
          } else {
            analyze(confirmFen);
          }
        }, 150); // 150ms settle time for animations
      }, 500);
    }).observe(bd, { childList: true, subtree: true, attributes: true });
  }

  // ============ SAFETY NET POLL ============

  setInterval(function() {
    var freshFen = buildFen();
    if (!freshFen) return;
    if (freshFen !== lastBoardFen) {
      lastBoardFen = freshFen;
      var stm = freshFen.split(' ')[1];
      if (myColor && stm === myColor && freshFen !== currentFen) {
        if (analyzing) { analysisGeneration++; if (engine) engine.postMessage('stop'); analyzing = false; }
        pendingBestMove = null; clearArrow(); stableBestMove = ''; stableCount = 0;
        analyze(freshFen);
      } else if (myColor && stm !== myColor && analyzing) {
        analysisGeneration++; if (engine) engine.postMessage('stop');
        analyzing = false; pendingBestMove = null; clearArrow();
        $('_st').textContent = "Opponent’s turn…";
      }
    }
    updateColorBadge();
  }, 2000);

  // ============ INIT ============

  updateColorBadge();

  window.__sf = {
    toggle: function() {
      panel.style.display = panel.style.display === 'none' ? '' : 'none';
      if (panel.style.display !== 'none') {
        document.body.style.border = '4px solid #4a90d9';
        setTimeout(function() { document.body.style.border = ''; }, 300);
        checkAndAnalyze();
      }
    },
    go: analyze
  };

})();
