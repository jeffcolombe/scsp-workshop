// ═══════════════════════════════════════════════════════════════
// Network Explorer — Stanford SNAP Facebook Dataset
// ═══════════════════════════════════════════════════════════════

// ── Canvas theme colours (must be plain strings, not CSS vars) ─
const THEMES = {
  dark: {
    bg:             '#0a0e1a',
    edge:           'rgba(79,158,255,0.07)',
    edgeHighlight:  'rgba(79,158,255,0.70)',
    edgeDim:        'rgba(79,158,255,0.02)',
    edgePath:       'rgba(255,214,10,0.90)',
    pathNode:       '#ffd60a',
    hoverRing:      'rgba(255,255,255,0.50)',
    selectRing:     '#ffffff',
  },
  light: {
    bg:             '#eef2f7',
    edge:           'rgba(59,130,246,0.10)',
    edgeHighlight:  'rgba(59,130,246,0.65)',
    edgeDim:        'rgba(59,130,246,0.03)',
    edgePath:       'rgba(217,119,6,0.90)',
    pathNode:       '#d97706',
    hoverRing:      'rgba(0,0,0,0.25)',
    selectRing:     '#1a202c',
  },
};

// ── Global state ───────────────────────────────────────────────
const state = {
  theme:        'dark',
  viewMode:     'full',       // 'full' | 'neighborhood'
  selectedNode: null,
  hoveredNode:  null,
  neighborSet:  new Set(),    // ids of selected node's neighbors + itself
  path:         null,         // array of node ids, or null
  pathSet:      new Set(),
  pathEdgeSet:  new Set(),
  simRunning:   false,
};

// ── Graph data ─────────────────────────────────────────────────
let rawNodes = [], rawLinks = [], rawStats = {};
let adjacency = {};   // id → Set<id>
let nodeById  = {};   // id → raw node
let degreeRank = {};  // id → rank (1 = highest)
let maxDegree  = 0;
const positions = {}; // persistent layout cache: id → {x,y}

// ── Simulation / render state ──────────────────────────────────
let currentNodes = [];
let currentLinks = [];
let simulation   = null;
let quadtree     = null;

let canvas, ctx, dpr, canvasW, canvasH;
let transform    = d3.zoomIdentity;
let zoomBehavior;

// ── DOM refs ───────────────────────────────────────────────────
const $ = id => document.getElementById(id);

// ═══════════════════════════════════════════════════════════════
// BOOT
// ═══════════════════════════════════════════════════════════════

async function init() {
  const data = await fetch('graph_data.json').then(r => r.json());
  rawNodes  = data.nodes;
  rawLinks  = data.links;
  rawStats  = data.stats;

  buildAdjacency();
  computeDegreeRanks();

  canvas = $('graph-canvas');
  ctx    = canvas.getContext('2d');

  setupCanvas();
  setupZoom();
  setupEvents();
  populateStatsPanel();
  drawLegend();

  startFullSim();

  const loading = $('loading');
  loading.classList.add('fade-out');
  $('app').classList.remove('hidden');
  setTimeout(() => { loading.style.display = 'none'; }, 400);
}

// ═══════════════════════════════════════════════════════════════
// GRAPH ALGORITHMS
// ═══════════════════════════════════════════════════════════════

function buildAdjacency() {
  for (const n of rawNodes) {
    adjacency[n.id] = new Set();
    nodeById[n.id]  = n;
  }
  for (const [a, b] of rawLinks) {
    adjacency[a].add(b);
    adjacency[b].add(a);
  }
  maxDegree = Math.max(...rawNodes.map(n => n.degree));
}

function computeDegreeRanks() {
  const sorted = [...rawNodes].sort((a, b) => b.degree - a.degree);
  sorted.forEach((n, i) => { degreeRank[n.id] = i + 1; });
}

function bfs(srcId, tgtId) {
  if (srcId === tgtId) return [srcId];
  const prev = new Map([[srcId, null]]);
  const queue = [srcId];
  while (queue.length) {
    const cur = queue.shift();
    for (const nb of adjacency[cur]) {
      if (!prev.has(nb)) {
        prev.set(nb, cur);
        if (nb === tgtId) {
          const path = [];
          let node = tgtId;
          while (node !== null) { path.unshift(node); node = prev.get(node); }
          return path;
        }
        queue.push(nb);
      }
    }
  }
  return null;
}

function clusteringCoeff(id) {
  const neighbors = [...adjacency[id]];
  const k = neighbors.length;
  if (k < 2) return 0;
  const nbSet = new Set(neighbors);
  let tri = 0;
  for (const n of neighbors) for (const m of adjacency[n]) if (nbSet.has(m)) tri++;
  return tri / (k * (k - 1));
}

function neighborhoodOf(id) {
  const ids = new Set([id, ...adjacency[id]]);
  const nodes = [...ids].map(i => {
    const p = positions[i];
    return { ...nodeById[i], x: p?.x, y: p?.y };
  });
  const links = rawLinks
    .filter(([a, b]) => ids.has(a) && ids.has(b))
    .map(([a, b]) => ({ source: a, target: b }));
  return { nodes, links };
}

// ═══════════════════════════════════════════════════════════════
// CANVAS SETUP
// ═══════════════════════════════════════════════════════════════

function setupCanvas() {
  dpr     = window.devicePixelRatio || 1;
  const wr = $('canvas-wrapper');
  canvasW  = wr.clientWidth;
  canvasH  = wr.clientHeight;
  canvas.width  = canvasW * dpr;
  canvas.height = canvasH * dpr;
  canvas.style.width  = canvasW + 'px';
  canvas.style.height = canvasH + 'px';
}

function setupZoom() {
  zoomBehavior = d3.zoom()
    .scaleExtent([0.02, 25])
    .filter(e => {
      // Block zoom's drag from starting on a node
      if (e.type === 'mousedown') {
        const [gx, gy] = screenToGraph(e.offsetX, e.offsetY);
        return !quadtree?.find(gx, gy, hitRadius());
      }
      return !e.ctrlKey && !e.shiftKey;
    })
    .on('zoom', e => { transform = e.transform; draw(); });

  d3.select(canvas).call(zoomBehavior);
}

function screenToGraph(sx, sy) {
  return [(sx - transform.x) / transform.k, (sy - transform.y) / transform.k];
}

function hitRadius() {
  return Math.max(8, 18 / transform.k);
}

// ═══════════════════════════════════════════════════════════════
// SIMULATION
// ═══════════════════════════════════════════════════════════════

function savePositions() {
  for (const n of currentNodes) {
    if (n.x != null) positions[n.id] = { x: n.x, y: n.y };
  }
}

function startFullSim() {
  if (simulation) { savePositions(); simulation.stop(); }

  currentNodes = rawNodes.map(n => {
    const p = positions[n.id];
    return { ...n, x: p?.x, y: p?.y, vx: 0, vy: 0 };
  });
  currentLinks = rawLinks.map(([a, b]) => ({ source: a, target: b }));

  simulation = d3.forceSimulation(currentNodes)
    .force('link', d3.forceLink(currentLinks)
      .id(d => d.id).distance(30).strength(0.4))
    .force('charge', d3.forceManyBody()
      .strength(d => -12 - d.degree * 0.25)
      .theta(0.9).distanceMax(160))
    .force('center', d3.forceCenter(canvasW / 2, canvasH / 2))
    .alphaDecay(0.025)
    .velocityDecay(0.38)
    .on('tick', onTick)
    .on('end', () => { savePositions(); fitView(600); });

  // Start warm if we have cached positions — layout is already good
  if (Object.keys(positions).length > 0) {
    simulation.alpha(0.1);
  }

  updateViewHint();
}

function startNeighborhoodSim(id) {
  if (simulation) { savePositions(); simulation.stop(); }

  const { nodes, links } = neighborhoodOf(id);
  currentNodes = nodes;
  currentLinks = links;

  // Pin center node briefly so the star expands outward from it
  const center = currentNodes.find(n => n.id === id);
  if (center) { center.fx = canvasW / 2; center.fy = canvasH / 2; }

  simulation = d3.forceSimulation(currentNodes)
    .force('link', d3.forceLink(currentLinks)
      .id(d => d.id).distance(70).strength(0.9))
    .force('charge', d3.forceManyBody().strength(-180).theta(0.9))
    .force('center', d3.forceCenter(canvasW / 2, canvasH / 2))
    .alphaDecay(0.025)
    .velocityDecay(0.32)
    .on('tick', onTick)
    .on('end', () => {
      savePositions();
      fitView(500);
      if (center) { center.fx = null; center.fy = null; }
    });

  setTimeout(() => { if (center) { center.fx = null; center.fy = null; } }, 500);

  updateViewHint();
}

function onTick() {
  quadtree = d3.quadtree()
    .x(d => d.x).y(d => d.y)
    .addAll(currentNodes.filter(n => n.x != null));
  draw();
}

// ═══════════════════════════════════════════════════════════════
// RENDERING
// ═══════════════════════════════════════════════════════════════

function T() { return THEMES[state.theme]; }

function nodeRadius(node) {
  const t = Math.log1p(node.degree) / Math.log1p(maxDegree);
  return 3 + t * 13;
}

function nodeColor(node) {
  const t = Math.log1p(node.degree) / Math.log1p(maxDegree);
  return d3.interpolateTurbo(0.13 + t * 0.72);
}

function edgeKey(a, b) { return a < b ? `${a}|${b}` : `${b}|${a}`; }

function draw() {
  const theme = T();

  // Clear with background fill
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = theme.bg;
  ctx.fillRect(0, 0, canvasW, canvasH);

  // Apply zoom/pan
  ctx.setTransform(
    dpr * transform.k, 0,
    0, dpr * transform.k,
    dpr * transform.x,
    dpr * transform.y
  );

  drawEdges(theme);
  drawNodes(theme);

  // Draw neighborhood hint overlay in graph-space-independent coords
  if (state.viewMode === 'neighborhood' && !state.selectedNode) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawNeighborhoodHint(theme);
  }
}

function drawEdges(theme) {
  const lw  = Math.max(0.3, 0.7 / transform.k);
  const hlw = Math.max(0.5, 1.4 / transform.k);
  const plw = Math.max(0.8, 2.2 / transform.k);

  const hasSel  = state.selectedNode !== null;
  const hasPath = state.path !== null;

  if (!hasSel && !hasPath) {
    // Fast path: all edges identical
    ctx.beginPath();
    ctx.strokeStyle = theme.edge;
    ctx.lineWidth = lw;
    for (const lk of currentLinks) {
      if (lk.source.x == null) continue;
      ctx.moveTo(lk.source.x, lk.source.y);
      ctx.lineTo(lk.target.x, lk.target.y);
    }
    ctx.stroke();
    return;
  }

  // ── Dimmed edges ───────────────────────────────────────────
  ctx.beginPath();
  ctx.strokeStyle = theme.edgeDim;
  ctx.lineWidth = lw;
  for (const lk of currentLinks) {
    if (lk.source.x == null) continue;
    const sid = lk.source.id, tid = lk.target.id;
    if (state.pathEdgeSet.has(edgeKey(sid, tid))) continue;
    if (hasSel && (state.neighborSet.has(sid) && state.neighborSet.has(tid))) continue;
    ctx.moveTo(lk.source.x, lk.source.y);
    ctx.lineTo(lk.target.x, lk.target.y);
  }
  ctx.stroke();

  // ── Highlighted neighbor edges ─────────────────────────────
  if (hasSel) {
    ctx.beginPath();
    ctx.strokeStyle = theme.edgeHighlight;
    ctx.lineWidth = hlw;
    for (const lk of currentLinks) {
      if (lk.source.x == null) continue;
      const sid = lk.source.id, tid = lk.target.id;
      if (state.pathEdgeSet.has(edgeKey(sid, tid))) continue;
      if (state.neighborSet.has(sid) && state.neighborSet.has(tid)) {
        ctx.moveTo(lk.source.x, lk.source.y);
        ctx.lineTo(lk.target.x, lk.target.y);
      }
    }
    ctx.stroke();
  }

  // ── Path edges ─────────────────────────────────────────────
  if (hasPath) {
    ctx.beginPath();
    ctx.strokeStyle = theme.edgePath;
    ctx.lineWidth = plw;
    for (const lk of currentLinks) {
      if (lk.source.x == null) continue;
      if (state.pathEdgeSet.has(edgeKey(lk.source.id, lk.target.id))) {
        ctx.moveTo(lk.source.x, lk.source.y);
        ctx.lineTo(lk.target.x, lk.target.y);
      }
    }
    ctx.stroke();
  }
}

function drawNodes(theme) {
  const hasSel  = state.selectedNode !== null;
  const hasPath = state.path !== null;

  for (const n of currentNodes) {
    if (n.x == null) continue;

    const r           = nodeRadius(n);
    const color       = nodeColor(n);
    const isSel       = hasSel && state.selectedNode.id === n.id;
    const isNeighbor  = hasSel && state.neighborSet.has(n.id);
    const isPath      = hasPath && state.pathSet.has(n.id);
    const isHovered   = state.hoveredNode?.id === n.id;
    const isDimmed    = hasSel && !isNeighbor && !isPath;

    ctx.save();
    ctx.globalAlpha = isDimmed ? 0.12 : 1;

    if (isPath) {
      ctx.shadowBlur  = 14 / transform.k;
      ctx.shadowColor = theme.pathNode;
    } else if (isSel) {
      ctx.shadowBlur  = 18 / transform.k;
      ctx.shadowColor = '#ffffff80';
    }

    ctx.beginPath();
    ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
    ctx.fillStyle = isPath ? theme.pathNode : color;
    ctx.fill();

    if (isSel) {
      ctx.strokeStyle = theme.selectRing;
      ctx.lineWidth   = 2 / transform.k;
      ctx.stroke();
    } else if (isHovered) {
      ctx.strokeStyle = theme.hoverRing;
      ctx.lineWidth   = 1.5 / transform.k;
      ctx.stroke();
    }

    ctx.restore();
  }
}

function drawNeighborhoodHint(theme) {
  const msg = 'Click any node to explore its neighborhood';
  ctx.font      = `14px -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.fillStyle = theme === THEMES.dark ? 'rgba(136,152,176,0.8)' : 'rgba(74,85,104,0.8)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(msg, canvasW / 2, canvasH / 2);
}

// ═══════════════════════════════════════════════════════════════
// INTERACTION
// ═══════════════════════════════════════════════════════════════

function setupEvents() {
  // Click — select node (or deselect on empty canvas)
  canvas.addEventListener('click', e => {
    if (e.ctrlKey || e.metaKey || e.shiftKey) return; // handled below
    const [gx, gy] = screenToGraph(e.offsetX, e.offsetY);
    const node = quadtree?.find(gx, gy, hitRadius());
    node ? selectNode(node) : deselectAll();
  });

  // Ctrl+click → set path "from"
  canvas.addEventListener('click', e => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const [gx, gy] = screenToGraph(e.offsetX, e.offsetY);
    const node = quadtree?.find(gx, gy, hitRadius());
    if (node) { $('path-from').value = node.id; }
  });

  // Shift+click → set path "to" and run
  canvas.addEventListener('click', e => {
    if (!e.shiftKey) return;
    const [gx, gy] = screenToGraph(e.offsetX, e.offsetY);
    const node = quadtree?.find(gx, gy, hitRadius());
    if (node) { $('path-to').value = node.id; findPath(); }
  });

  // Hover
  canvas.addEventListener('mousemove', e => {
    const [gx, gy] = screenToGraph(e.offsetX, e.offsetY);
    const node = quadtree?.find(gx, gy, hitRadius());
    const changed = node?.id !== state.hoveredNode?.id;
    state.hoveredNode = node ?? null;
    canvas.style.cursor = node ? 'pointer' : 'default';
    if (changed) draw();
    node ? showTooltip(node, e.clientX, e.clientY) : hideTooltip();
  });

  canvas.addEventListener('mouseleave', () => {
    state.hoveredNode = null;
    hideTooltip();
    draw();
  });

  // View mode toggle
  document.querySelectorAll('.seg').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.seg').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.viewMode = btn.dataset.mode;
      if (state.viewMode === 'full') {
        startFullSim();
      } else {
        state.selectedNode ? startNeighborhoodSim(state.selectedNode.id) : draw();
      }
    });
  });

  // Theme toggle
  $('theme-btn').addEventListener('click', () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', state.theme);
    $('theme-icon').textContent = state.theme === 'dark' ? '☀' : '☽';
    drawLegend();
    draw();
  });

  // Search
  $('search-btn').addEventListener('click', handleSearch);
  $('search-input').addEventListener('keydown', e => { if (e.key === 'Enter') handleSearch(); });

  // Path finder
  $('path-btn').addEventListener('click', findPath);
  $('path-from').addEventListener('keydown', e => { if (e.key === 'Enter') findPath(); });
  $('path-to').addEventListener('keydown',   e => { if (e.key === 'Enter') findPath(); });

  // Deselect
  $('deselect-btn').addEventListener('click', deselectAll);

  // Fit view
  $('fit-btn').addEventListener('click', () => fitView(500));

  // Path chain node clicks
  $('path-result').addEventListener('click', e => {
    const nodeEl = e.target.closest('.path-node');
    if (!nodeEl) return;
    const id = parseInt(nodeEl.dataset.id);
    const n  = currentNodes.find(n => n.id === id);
    if (n) { selectNode(n); focusNode(n); }
  });

  window.addEventListener('resize', () => {
    setupCanvas();
    simulation?.force('center', d3.forceCenter(canvasW / 2, canvasH / 2));
    draw();
  });
}

// ── Selection ──────────────────────────────────────────────────

function selectNode(node) {
  state.selectedNode = node;
  state.neighborSet  = new Set([node.id, ...adjacency[node.id]]);
  updateNodePanel(node);

  if (state.viewMode === 'neighborhood') {
    startNeighborhoodSim(node.id);
  } else {
    draw();
  }
}

function deselectAll() {
  state.selectedNode = null;
  state.neighborSet  = new Set();
  clearPath();
  $('node-section').style.display  = 'none';
  draw();
}

// ── Search ─────────────────────────────────────────────────────

function handleSearch() {
  const id = parseInt($('search-input').value);
  const errEl = $('search-error');

  if (isNaN(id) || id < 0 || id > rawStats.nodeCount - 1) {
    errEl.textContent = `Enter a valid ID between 0 and ${rawStats.nodeCount - 1}`;
    errEl.classList.remove('hidden');
    return;
  }
  errEl.classList.add('hidden');

  const node = currentNodes.find(n => n.id === id);
  if (!node) {
    // If in neighborhood mode, switch to full first
    if (state.viewMode === 'neighborhood') {
      document.querySelector('.seg[data-mode="full"]').click();
      setTimeout(() => handleSearch(), 100);
    }
    return;
  }

  selectNode(node);
  if (node.x != null) focusNode(node);
}

// ── Path finding ───────────────────────────────────────────────

function findPath() {
  const fromId = parseInt($('path-from').value);
  const toId   = parseInt($('path-to').value);
  const result = $('path-result');

  if (isNaN(fromId) || isNaN(toId)) {
    result.style.display = 'block';
    result.innerHTML = `<span class="hint error">Enter two node IDs.</span>`;
    return;
  }
  if (fromId === toId) {
    result.style.display = 'block';
    result.innerHTML = `<span class="hint error">Source and destination are the same.</span>`;
    return;
  }
  if (!nodeById[fromId] || !nodeById[toId]) {
    result.style.display = 'block';
    result.innerHTML = `<span class="hint error">One or both node IDs don't exist.</span>`;
    return;
  }

  const path = bfs(fromId, toId);

  if (!path) {
    clearPath();
    result.style.display = 'block';
    result.innerHTML = `<span class="hint error">No path found between these nodes.</span>`;
    return;
  }

  // Apply path to state
  state.path       = path;
  state.pathSet    = new Set(path);
  state.pathEdgeSet = new Set();
  for (let i = 0; i < path.length - 1; i++) {
    state.pathEdgeSet.add(edgeKey(path[i], path[i + 1]));
  }

  // Switch to full graph to show the path in context
  if (state.viewMode === 'neighborhood') {
    document.querySelector('.seg[data-mode="full"]').click();
  }

  // Select source node so its neighbors are also highlighted
  const srcNode = currentNodes.find(n => n.id === fromId);
  if (srcNode) selectNode(srcNode);

  renderPathResult(path);
  draw();
}

function clearPath() {
  state.path        = null;
  state.pathSet     = new Set();
  state.pathEdgeSet = new Set();
  $('path-result').style.display = 'none';
}

function renderPathResult(path) {
  const hops    = path.length - 1;
  const tagline = hops <= 6 ? '· Six degrees of separation!' : '';

  const chain = path.map((id, i) => {
    const isEnd = i === 0 || i === path.length - 1;
    return `<span class="path-node ${isEnd ? 'endpoint' : ''}" data-id="${id}">${id}</span>`;
  }).join('<span class="path-arrow">→</span>');

  const el = $('path-result');
  el.style.display = 'block';
  el.innerHTML = `
    <div class="path-summary">
      <span class="path-hops">${hops} hop${hops !== 1 ? 's' : ''}</span>
      <span class="path-tagline">${tagline}</span>
    </div>
    <div class="path-chain">${chain}</div>
  `;
}

// ── Tooltip ─────────────────────────────────────────────────────

function showTooltip(node, cx, cy) {
  const tip = $('tooltip');
  tip.textContent = `Node ${node.id}  ·  ${node.degree.toLocaleString()} connections`;
  tip.classList.remove('hidden');

  // Keep inside viewport
  const pad = 12;
  let x = cx + 14, y = cy - 36;
  if (x + 220 > window.innerWidth)  x = cx - 230;
  if (y < pad)                       y = cy + 14;

  tip.style.left = x + 'px';
  tip.style.top  = y + 'px';
}

function hideTooltip() {
  $('tooltip').classList.add('hidden');
}

// ═══════════════════════════════════════════════════════════════
// VIEW NAVIGATION
// ═══════════════════════════════════════════════════════════════

function focusNode(node) {
  if (node.x == null) return;
  const scale = Math.min(4, transform.k * 1.5);
  const t = d3.zoomIdentity
    .translate(canvasW / 2, canvasH / 2)
    .scale(scale)
    .translate(-node.x, -node.y);
  d3.select(canvas).transition().duration(500)
    .call(zoomBehavior.transform, t);
}

function fitView(duration = 500) {
  const ns = currentNodes.filter(n => n.x != null);
  if (!ns.length) return;

  const xs = ns.map(n => n.x), ys = ns.map(n => n.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const pad = 60;
  const scale = Math.min(
    (canvasW - pad * 2) / (maxX - minX || 1),
    (canvasH - pad * 2) / (maxY - minY || 1),
    state.viewMode === 'neighborhood' ? 8 : 4
  );

  const t = d3.zoomIdentity
    .translate(canvasW / 2, canvasH / 2)
    .scale(scale)
    .translate(-cx, -cy);

  d3.select(canvas).transition().duration(duration)
    .call(zoomBehavior.transform, t);
}

// ═══════════════════════════════════════════════════════════════
// UI PANELS
// ═══════════════════════════════════════════════════════════════

function populateStatsPanel() {
  $('m-nodes').textContent   = rawStats.nodeCount.toLocaleString();
  $('m-edges').textContent   = rawStats.edgeCount.toLocaleString();
  $('m-avg').textContent     = rawStats.avgDegree.toFixed(1);
  $('m-max').textContent     = rawStats.maxDegree.toLocaleString();
  $('m-density').textContent = rawStats.density.toFixed(3) + '%';
  $('legend-max').textContent = rawStats.maxDegree.toLocaleString();
}

function updateNodePanel(node) {
  $('node-section').style.display = 'block';
  $('node-badge').textContent    = `Node ${node.id}`;
  $('n-degree').textContent      = node.degree.toLocaleString();
  $('n-cluster').textContent     = clusteringCoeff(node.id).toFixed(3);
  $('n-rank').textContent        = `#${degreeRank[node.id].toLocaleString()}`;
  $('n-hint').textContent        =
    `Connected to ${node.degree.toLocaleString()} node${node.degree !== 1 ? 's' : ''}`;
}

function updateViewHint() {
  const el = $('view-hint');
  if (state.viewMode === 'full') {
    el.textContent = `Showing all ${rawStats.nodeCount.toLocaleString()} nodes`;
  } else if (state.selectedNode) {
    const n   = state.selectedNode;
    const cnt = adjacency[n.id].size + 1;
    el.textContent = `Neighborhood of Node ${n.id} · ${cnt.toLocaleString()} nodes`;
  } else {
    el.textContent = 'Click a node to explore its neighborhood';
  }
}

// ═══════════════════════════════════════════════════════════════
// LEGEND
// ═══════════════════════════════════════════════════════════════

function drawLegend() {
  const lc  = $('legend-canvas');
  const lctx = lc.getContext('2d');
  const W   = lc.width;
  for (let i = 0; i < W; i++) {
    const t = i / (W - 1);
    lctx.fillStyle = d3.interpolateTurbo(0.13 + t * 0.72);
    lctx.fillRect(i, 0, 1, lc.height);
  }
}

// ═══════════════════════════════════════════════════════════════
// START
// ═══════════════════════════════════════════════════════════════

init().catch(err => {
  console.error(err);
  $('loading').innerHTML =
    `<div class="loading-content"><p style="color:#f87171">Failed to load graph_data.json.<br>Make sure the server is running from the project folder.</p></div>`;
});
