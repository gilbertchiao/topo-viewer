/* global cytoscape, TopoValidate, TopoModel, TOPO_SCHEMA, TOPO_ICONS */
'use strict';

/**
 * 檢視器主程式：負責畫面與互動。
 * 資料檢查在 TopoValidate、收合／搜尋／路徑的邏輯在 TopoModel，這裡只做呈現。
 *
 * 安全原則：JSON 裡的內容一律用 textContent 放進 DOM，不用 innerHTML。
 * 這個檔案會被內嵌資料後傳閱，不能讓資料裡的字串變成可執行的 HTML。
 */
(function () {
  const STATUS_LABEL = {
    verified: '實測確認',
    inferred: '推測',
    missing: '不見了',
    mixed: '狀態不一',
  };
  const HIT_TYPE_LABEL = { node: '節點', group: '群組', edge: '連線', member: '成員' };

  // 類別色盤：依 kind 出現的順序輪流取用。超過一輪時，第二輪改用淡色填滿來區分。
  const PALETTE = [
    '#2f7fe0',
    '#e8830c',
    '#2f9e44',
    '#d6408a',
    '#7c5ce0',
    '#0f97a8',
    '#b38a00',
    '#c2512a',
    '#5a9216',
    '#4a63e6',
    '#a34fbf',
    '#6b7a90',
  ];

  // 骨幹設備固定形狀，不受色盤輪替影響，讓人一眼認得出來。
  const SHAPE_RULES = [
    { test: /switch/i, shape: 'rectangle', label: '交換器類' },
    { test: /router|gateway|firewall/i, shape: 'ellipse', label: '路由／閘道類' },
    { test: /server|nvr|^db$|database|storage/i, shape: 'barrel', label: '伺服器／儲存類' },
  ];
  const THICK_EDGE = /lacp|lag|bond|port-?channel/i;

  const THEMES = {
    light: {
      bg: '#f4f5f7',
      surface: '#ffffff',
      text: '#1c2330',
      muted: '#5a6577',
      border: '#c3c9d3',
      container: '#dfe4ec',
      collapsed: '#e6eaf1',
      danger: '#d6336c',
      accent: '#1f6feb',
      up: '#1f6feb',
      down: '#e8830c',
    },
    dark: {
      bg: '#12161d',
      surface: '#1b212b',
      text: '#e6eaf0',
      muted: '#9aa6b8',
      border: '#465366',
      container: '#2a3342',
      collapsed: '#2f3948',
      danger: '#ff7aa5',
      accent: '#5b9dff',
      up: '#5b9dff',
      down: '#ffa53d',
    },
  };

  const FONT_FAMILY =
    'system-ui, -apple-system, "Segoe UI", "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif';
  const NODE_FONT_SIZE = 16;
  // 初始畫面的縮放下限：低於這個比例字就太小（16px × 0.7 ≈ 11px），寧可讓圖超出畫面、用平移看
  const READABLE_ZOOM = 0.7;
  const NODE_MAX_TEXT_WIDTH = 200;
  const GRID_MIN_SIBLINGS = 7; // 同一個上游底下有這麼多個末端節點時，改排成方陣
  const SEARCH_ROWS = 50;
  const ERROR_ROWS = 100;

  const $ = (id) => document.getElementById(id);

  const state = {
    model: null,
    expanded: new Set(),
    selected: null, // { type: 'node'|'group'|'edge'|'meta', id, memberIndex? }
    cy: null,
    theme: 'light',
    nodeKindStyle: new Map(),
    edgeKindColor: new Map(),
    visibleEdgeOf: new Map(), // 原始連線 id → 畫面上的連線 id（可能是合併後的）
    metaById: new Map(),
    projection: null,
    searchHits: [],
    searchActive: -1,
    // 手動微調排版
    raw: null, // 載入時的原始資料，匯出時原封不動寫回去
    fileName: '', // 載入的檔名；內嵌資料沒有
    offsets: new Map(), // 節點或群組 id → { dx, dy }，相對於自動排版的位移
    savedOffsets: '', // 載入或上次匯出時的位移（序列化），用來判斷有沒有尚未匯出的調整
    layoutMode: 'auto', // 'auto'：自動排版；'adjusted'：自動排版加上位移
    editing: false, // 調整排版中（可拖曳）
    autoPositions: new Map(), // 畫面上每個末端元素在自動排版下的位置，用來從拖曳結果反推位移
  };

  /* ------------------------------------------------------------------ */
  /* DOM 小工具                                                          */
  /* ------------------------------------------------------------------ */

  /**
   * 建立元素。props 裡的 text 走 textContent；其餘視為屬性或事件。
   */
  function el(tag, props, children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'text') node.textContent = value;
      else if (key === 'class') node.className = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children || []) {
      if (child) node.appendChild(child);
    }
    return node;
  }

  /** 圖示來自建置時內嵌的 Lucide SVG（固定內容，不含使用者資料）。 */
  function icon(name) {
    const holder = document.createElement('span');
    holder.innerHTML = TOPO_ICONS[name] || '';
    return holder.firstElementChild;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function hexToRgb(hex) {
    const value = parseInt(hex.slice(1), 16);
    return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  }

  /** 把 color 以 ratio 的比例混進 base。 */
  function mix(color, base, ratio) {
    const a = hexToRgb(color);
    const b = hexToRgb(base);
    const channel = (i) => Math.round(a[i] * ratio + b[i] * (1 - ratio));
    return `rgb(${channel(0)}, ${channel(1)}, ${channel(2)})`;
  }

  const measureContext = document.createElement('canvas').getContext('2d');
  function textWidth(text, fontSize, weight) {
    measureContext.font = `${weight || 400} ${fontSize}px ${FONT_FAMILY}`;
    return measureContext.measureText(text).width;
  }

  /* ------------------------------------------------------------------ */
  /* 深淺色                                                              */
  /* ------------------------------------------------------------------ */

  function storedTheme() {
    try {
      return window.localStorage.getItem('topo-viewer-theme');
    } catch (error) {
      return null; // file:// 下某些瀏覽器不給用 localStorage，不影響功能
    }
  }

  function applyTheme(theme, remember) {
    state.theme = theme;
    document.documentElement.setAttribute('data-theme', theme);
    if (remember) {
      try {
        window.localStorage.setItem('topo-viewer-theme', theme);
      } catch (error) {
        console.warn('無法記住深淺色設定：', error);
      }
    }
    if (state.cy) {
      // 節點底色是依主題算出來的，所以整張重畫；位置由排版決定，不會跳動
      render({ keepViewport: true });
      renderLegend();
    }
  }

  /* ------------------------------------------------------------------ */
  /* 載入與檢查                                                          */
  /* ------------------------------------------------------------------ */

  function showError(title, summary, issues) {
    $('error-title').textContent = title;
    $('error-summary').textContent = summary;
    const list = $('error-list');
    clear(list);
    for (const issue of issues.slice(0, ERROR_ROWS)) {
      const item = el('li');
      if (issue.path) {
        item.appendChild(el('code', { text: issue.path }));
        item.appendChild(document.createTextNode('：'));
      }
      item.appendChild(document.createTextNode(issue.message));
      list.appendChild(item);
    }
    if (issues.length > ERROR_ROWS) {
      list.appendChild(el('li', { text: `……另外還有 ${issues.length - ERROR_ROWS} 個問題` }));
    }
    list.hidden = issues.length === 0;
    // 已經有圖在畫面上時，讓使用者可以放棄這次載入、回到原本的圖
    $('btn-error-back').hidden = !state.model;
    $('error-panel').hidden = false;
    $('welcome').hidden = true;
  }

  function showNotice(text) {
    const notice = $('notice');
    notice.textContent = text;
    notice.hidden = !text;
  }

  /**
   * 載入一份 JSON 文字。失敗時顯示錯誤畫面，並保留原本已載入的圖。
   * @param {string} text JSON 內容
   * @param {string} sourceName 來源名稱（檔名或「內嵌資料」），給錯誤訊息用
   * @param {string} [fileName] 檔名，匯出時沿用；內嵌資料不傳
   */
  function loadText(text, sourceName, fileName) {
    let data;
    try {
      data = JSON.parse(text);
    } catch (error) {
      console.error('JSON 解析失敗：', error);
      showError('無法載入', `${sourceName} 不是合法的 JSON。`, [
        { path: '', message: String(error.message || error) },
      ]);
      return false;
    }
    return loadData(data, sourceName, fileName);
  }

  function loadData(data, sourceName, fileName) {
    let result;
    try {
      result = TopoValidate.validateTopology(data, TOPO_SCHEMA);
    } catch (error) {
      console.error('檢查資料時發生例外：', error);
      showError('無法載入', '檢查資料時發生未預期的錯誤。', [
        { path: '', message: String(error.message || error) },
      ]);
      return false;
    }
    if (!result.ok) {
      console.warn(`${sourceName} 未通過檢查：`, result.errors);
      showError(
        '資料格式有誤',
        `${sourceName} 有 ${result.errors.length} 個問題，修正後再載入。每一條開頭是出問題的欄位位置。`,
        result.errors,
      );
      return false;
    }

    $('error-panel').hidden = true;
    $('welcome').hidden = true;
    showNotice(result.warnings.map((warning) => warning.message).join(' '));

    state.model = TopoModel.buildModel(data);
    state.expanded = TopoModel.initialExpanded(state.model);
    state.selected = null;
    state.raw = data;
    state.fileName = fileName || '';
    state.offsets = TopoModel.readOffsets(state.model, data.layout);
    state.savedOffsets = serializeOffsets();
    state.editing = false;
    // 資料帶著排版調整時，預設就用調整後的排版顯示
    state.layoutMode = state.offsets.size > 0 ? 'adjusted' : 'auto';
    assignKindStyles();
    updateHeader();
    for (const id of [
      'search-input',
      'btn-expand-all',
      'btn-collapse-all',
      'btn-zoom-in',
      'btn-zoom-out',
      'btn-fit',
      'btn-legend',
      'btn-edit-layout',
      'btn-export',
    ]) {
      $(id).disabled = false;
    }
    updateLayoutControls();
    $('search-input').value = '';
    hideSearchResults();
    initCytoscape();
    renderLegend();
    render({ fit: true });
    renderDetail();
    console.info(
      `已載入 ${sourceName}：${state.model.groups.length} 個群組、${state.model.nodes.length} 個節點、${state.model.edges.length} 條連線`,
    );
    return true;
  }

  function readFile(file) {
    if (!file) return;
    if (
      isLayoutDirty() &&
      !window.confirm('目前的排版調整還沒匯出，載入新檔案後會消失。要繼續載入嗎？')
    ) {
      return;
    }
    const reader = new FileReader();
    reader.onload = () => loadText(String(reader.result), `「${file.name}」`, file.name);
    reader.onerror = () => {
      console.error('讀取檔案失敗：', reader.error);
      showError('無法載入', `讀不到檔案「${file.name}」。`, [
        { path: '', message: String(reader.error || '未知的讀取錯誤') },
      ]);
    };
    reader.readAsText(file);
  }

  function updateHeader() {
    const meta = state.model.meta;
    $('doc-title').textContent = meta.title;
    document.title = `${meta.title} - 拓樸圖檢視器`;
    const parts = [];
    if (meta.site) parts.push(meta.site);
    parts.push(meta.kind === 'service' ? '服務流向圖' : '網路接線圖');
    if (meta.updated) parts.push(`資料日期 ${meta.updated}`);
    $('doc-subtitle').textContent = parts.join(' / ');
  }

  /* ------------------------------------------------------------------ */
  /* 類別樣式                                                            */
  /* ------------------------------------------------------------------ */

  function shapeForKind(kind) {
    const rule = SHAPE_RULES.find((candidate) => candidate.test.test(kind));
    return rule ? rule.shape : 'round-rectangle';
  }

  /** 依 kind 出現順序分配顏色；同時統計每種 kind 的數量給圖例用。 */
  function assignKindStyles() {
    state.nodeKindStyle = new Map();
    state.edgeKindColor = new Map();
    for (const node of state.model.nodes) {
      if (!state.nodeKindStyle.has(node.kind)) {
        const index = state.nodeKindStyle.size;
        state.nodeKindStyle.set(node.kind, {
          color: PALETTE[index % PALETTE.length],
          filled: Math.floor(index / PALETTE.length) % 2 === 1,
          shape: shapeForKind(node.kind),
          count: 0,
        });
      }
      state.nodeKindStyle.get(node.kind).count += 1;
    }
    for (const edge of state.model.edges) {
      if (!state.edgeKindColor.has(edge.kind)) {
        const index = state.edgeKindColor.size;
        state.edgeKindColor.set(edge.kind, { color: PALETTE[index % PALETTE.length], count: 0 });
      }
      state.edgeKindColor.get(edge.kind).count += 1;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Cytoscape                                                           */
  /* ------------------------------------------------------------------ */

  function buildStylesheet(theme) {
    return [
      {
        selector: 'node',
        style: {
          label: 'data(label)',
          color: theme.text,
          'font-family': FONT_FAMILY,
          'font-size': NODE_FONT_SIZE,
          'text-valign': 'center',
          'text-halign': 'center',
          'text-wrap': 'wrap',
          'text-max-width': NODE_MAX_TEXT_WIDTH,
          'line-height': 1.25,
          'border-width': 2,
          'border-color': theme.muted,
          'background-color': theme.surface,
          'underlay-opacity': 0,
        },
      },
      {
        selector: 'node[w]',
        style: { width: 'data(w)', height: 'data(h)' },
      },
      {
        selector: 'node.device',
        style: {
          shape: 'data(shape)',
          'border-color': 'data(color)',
          'background-color': 'data(bg)',
        },
      },
      { selector: 'node.device[shape = "rectangle"]', style: { 'border-width': 3 } },
      { selector: 'node.agg', style: { 'border-style': 'double', 'border-width': 6 } },
      { selector: 'node.st-inferred', style: { 'border-style': 'dashed', 'border-width': 2 } },
      {
        selector: 'node.st-missing',
        style: {
          'border-style': 'dotted',
          'border-width': 3,
          'border-color': theme.danger,
          color: theme.danger,
        },
      },
      {
        selector: 'node.container',
        style: {
          shape: 'round-rectangle',
          'background-color': theme.container,
          'background-opacity': 0.45,
          'border-width': 1,
          'border-color': theme.border,
          'text-valign': 'top',
          'text-halign': 'center',
          'text-margin-y': -6,
          'font-size': 17,
          'font-weight': 600,
          color: theme.muted,
          padding: 16,
          'text-events': 'yes',
        },
      },
      {
        selector: 'node.collapsed',
        style: {
          shape: 'cut-rectangle',
          'background-color': theme.collapsed,
          'border-width': 2,
          'border-color': theme.muted,
          'font-weight': 600,
        },
      },
      { selector: 'node.ph', style: { opacity: 0, events: 'no' } },
      {
        selector: 'edge',
        style: {
          width: 2,
          'curve-style': 'bezier',
          'line-color': 'data(color)',
          'target-arrow-color': 'data(color)',
          'target-arrow-shape': 'none',
          'arrow-scale': 1.2,
          label: 'data(label)',
          'font-family': FONT_FAMILY,
          'font-size': 13,
          color: theme.text,
          'text-background-color': theme.bg,
          'text-background-opacity': 0.85,
          'text-background-padding': 2,
          'underlay-opacity': 0,
        },
      },
      { selector: 'edge[?directed]', style: { 'target-arrow-shape': 'triangle' } },
      { selector: 'edge.thick', style: { width: 5 } },
      { selector: 'edge.st-inferred', style: { 'line-style': 'dashed' } },
      {
        selector: 'edge.st-missing',
        style: {
          'line-style': 'dotted',
          'line-color': theme.danger,
          'target-arrow-color': theme.danger,
        },
      },
      {
        selector: 'edge.meta',
        style: {
          width: 4,
          'line-color': theme.muted,
          'target-arrow-color': theme.muted,
          'font-weight': 600,
        },
      },
      { selector: 'edge.grid', style: { width: 1.5, opacity: 0.45 } },
      { selector: 'edge.ph', style: { opacity: 0, events: 'no' } },

      /* 互動狀態：放在最後，才蓋得過上面的規則 */
      { selector: 'node.dim', style: { opacity: 0.2 } },
      { selector: 'edge.dim', style: { opacity: 0.1, 'text-opacity': 0 } },
      {
        selector: 'node.up',
        style: { 'underlay-color': theme.up, 'underlay-opacity': 0.3, 'underlay-padding': 6 },
      },
      {
        selector: 'node.down',
        style: { 'underlay-color': theme.down, 'underlay-opacity': 0.3, 'underlay-padding': 6 },
      },
      {
        selector: 'edge.up',
        style: {
          opacity: 1,
          'underlay-color': theme.up,
          'underlay-opacity': 0.35,
          'underlay-padding': 4,
          'z-index': 10,
        },
      },
      {
        selector: 'edge.down',
        style: {
          opacity: 1,
          'underlay-color': theme.down,
          'underlay-opacity': 0.35,
          'underlay-padding': 4,
          'z-index': 10,
        },
      },
      {
        selector: 'node.sel',
        style: {
          'underlay-color': theme.accent,
          'underlay-opacity': 0.5,
          'underlay-padding': 9,
        },
      },
      {
        selector: 'edge.sel',
        style: {
          opacity: 1,
          'underlay-color': theme.accent,
          'underlay-opacity': 0.5,
          'underlay-padding': 5,
          'z-index': 20,
        },
      },
      {
        // 展開的群組是一大片底色，選取時只加粗外框，不整片上色
        selector: 'node.container.sel',
        style: { 'underlay-opacity': 0, 'border-width': 3, 'border-color': theme.accent },
      },
      {
        // 埠號只在被選取的連線、以及直接接在選取節點上的連線顯示，避免整張圖都是字
        selector: 'edge.sel, edge.near',
        style: {
          'source-label': 'data(sourcePort)',
          'target-label': 'data(targetPort)',
          'source-text-offset': 34,
          'target-text-offset': 34,
        },
      },
    ];
  }

  function initCytoscape() {
    if (state.cy) state.cy.destroy();
    const cy = cytoscape({
      container: $('cy'),
      style: buildStylesheet(THEMES[state.theme]),
      minZoom: 0.05,
      maxZoom: 3,
      boxSelectionEnabled: false,
      autoungrabify: true, // 平常不開放拖曳，避免誤觸把圖拉亂；按「調整排版」才打開
    });
    state.cy = cy;

    cy.on('dragfree', 'node', recordDrag);

    cy.on('tap', (event) => {
      const target = event.target;
      if (target === cy) {
        select(null);
        return;
      }
      if (target.isEdge()) {
        select({ type: target.hasClass('meta') ? 'meta' : 'edge', id: target.id() });
        return;
      }
      if (target.hasClass('collapsed')) {
        toggleGroup(target.id(), true);
        return;
      }
      if (target.hasClass('container')) {
        // 點群組上方的標題收合；點群組內的空白處只選取
        const box = target.boundingBox({ includeLabels: false, includeOverlays: false });
        if (event.position.y < box.y1 + 2) {
          toggleGroup(target.id(), false);
        } else {
          select({ type: 'group', id: target.id() });
        }
        return;
      }
      select({ type: 'node', id: target.id() });
    });

    cy.on('mouseover', 'node, edge', (event) => {
      const target = event.target;
      $('cy').style.cursor = target.isNode() && target.grabbable() ? 'grab' : 'pointer';
    });
    cy.on('mouseout', 'node, edge', () => {
      $('cy').style.cursor = '';
    });
  }

  /** 把一個節點的顯示資料算出來。 */
  function deviceElement(entry) {
    const theme = THEMES[state.theme];
    const node = entry.node;
    const kindStyle = state.nodeKindStyle.get(node.kind);
    const label = node.count > 1 ? `${node.label} ×${node.count}` : node.label;
    const width = textWidth(label, NODE_FONT_SIZE);
    const twoLines = width > NODE_MAX_TEXT_WIDTH;
    const classes = ['device', `st-${node.status}`];
    if (node.count > 1) classes.push('agg');
    return {
      group: 'nodes',
      data: {
        id: entry.id,
        parent: entry.parent || undefined,
        label,
        w: Math.max(76, Math.min(width, NODE_MAX_TEXT_WIDTH) + 28),
        h: twoLines ? 62 : 42,
        color: kindStyle.color,
        bg: kindStyle.filled ? mix(kindStyle.color, theme.surface, 0.22) : theme.surface,
        shape: kindStyle.shape,
      },
      classes: classes.join(' '),
    };
  }

  function collapsedElement(entry) {
    const summary =
      entry.summary.deviceCount === entry.summary.nodeCount
        ? `${entry.summary.nodeCount} 個節點`
        : `${entry.summary.nodeCount} 個節點 / ${entry.summary.deviceCount} 台`;
    const width = Math.max(
      textWidth(entry.group.label, NODE_FONT_SIZE, 600),
      textWidth(summary, NODE_FONT_SIZE, 600),
    );
    return {
      group: 'nodes',
      data: {
        id: entry.id,
        parent: entry.parent || undefined,
        label: `${entry.group.label}\n${summary}`,
        w: Math.max(100, Math.min(width, NODE_MAX_TEXT_WIDTH) + 32),
        h: 64,
      },
      classes: 'collapsed',
    };
  }

  function edgeElement(entry) {
    const edge = entry.edge;
    const classes = [`st-${edge.status}`];
    if (THICK_EDGE.test(edge.kind)) classes.push('thick');
    return {
      group: 'edges',
      data: {
        id: entry.id,
        source: entry.source,
        target: entry.target,
        label: edge.label,
        color: state.edgeKindColor.get(edge.kind).color,
        directed: edge.directed,
        sourcePort: edge.sourcePort,
        targetPort: edge.targetPort,
      },
      classes: classes.join(' '),
    };
  }

  function metaElement(meta) {
    const classes = ['meta'];
    if (meta.status === 'inferred' || meta.status === 'missing') classes.push(`st-${meta.status}`);
    return {
      group: 'edges',
      data: {
        id: meta.id,
        source: meta.source,
        target: meta.target,
        label: meta.edges.length > 1 ? `${meta.edges.length} 條` : '',
        color: THEMES[state.theme].muted,
        directed: meta.directed,
        sourcePort: '',
        targetPort: '',
      },
      classes: classes.join(' '),
    };
  }

  /**
   * 依目前的展開狀態重畫整張圖並重新排版。
   * @param {{fit?:boolean, keepViewport?:boolean, focus?:string}} options
   *   fit：排完後顯示全圖；keepViewport：維持原本的縮放與位置；focus：把這個元素移到畫面中
   */
  function render(options) {
    const opts = options || {};
    const cy = state.cy;
    const started = performance.now();
    const projection = TopoModel.project(state.model, state.expanded);
    state.projection = projection;

    state.visibleEdgeOf = new Map();
    state.metaById = new Map();
    for (const entry of projection.edges) state.visibleEdgeOf.set(entry.id, entry.id);
    for (const meta of projection.metaEdges) {
      state.metaById.set(meta.id, meta);
      for (const edge of meta.edges) state.visibleEdgeOf.set(edge.id, meta.id);
    }
    // 重畫後，原本選取的合併連線可能已經不存在
    if (
      state.selected &&
      state.selected.type === 'meta' &&
      !state.metaById.has(state.selected.id)
    ) {
      state.selected = null;
    }

    const elements = [];
    for (const entry of projection.containers) {
      elements.push({
        group: 'nodes',
        data: { id: entry.id, parent: entry.parent || undefined, label: entry.group.label },
        classes: 'container',
      });
    }
    // 讓同一層兄弟節點的左右（或上下）順序盡量跟資料裡 nodes 的順序一致。
    // 實測 dagre 0.8.5 在交叉數相同時，同層順序是「連線加入順序的反向」，與節點加入順序無關，
    // 所以連線依兩端在資料裡的位置「倒序」加入。收合的群組以它裡面最前面的節點為準。
    // 這只是平手時的偏好：dagre 為了減少交叉仍可能調動順序。
    const orderOf = new Map();
    state.model.nodes.forEach((node, position) => {
      const rep = projection.repOfNode.get(node.id);
      if (!orderOf.has(rep)) orderOf.set(rep, position);
    });
    const byOrder = (a, b) => orderOf.get(a.data.id) - orderOf.get(b.data.id);
    const leaves = [
      ...projection.collapsed.map(collapsedElement),
      ...projection.nodes.map(deviceElement),
    ].sort(byOrder);
    const links = [
      ...projection.edges.map(edgeElement),
      ...projection.metaEdges.map(metaElement),
    ].sort(
      (a, b) =>
        orderOf.get(b.data.source) - orderOf.get(a.data.source) ||
        orderOf.get(b.data.target) - orderOf.get(a.data.target),
    );
    elements.push(...leaves, ...links);

    const viewport = { zoom: cy.zoom(), pan: { ...cy.pan() } };
    cy.batch(() => {
      cy.elements().remove();
      cy.style(buildStylesheet(THEMES[state.theme]));
      cy.add(elements);
    });
    runLayout();
    applyGrabState();
    applyHighlight();

    if (opts.fit) {
      fitView(undefined, false, true);
    } else if (opts.keepViewport) {
      cy.viewport(viewport);
    } else if (opts.focus) {
      cy.viewport(viewport);
      focusOn(opts.focus);
    }
    console.debug(
      `重畫完成：${cy.nodes().length} 個節點、${cy.edges().length} 條連線，耗時 ${Math.round(performance.now() - started)} ms`,
    );
  }

  /**
   * 排版。用 dagre 排階層；但一台設備底下若掛了很多末端節點，dagre 會把它們排成很長的一列，
   * 所以先把這些末端節點換成一個「方陣大小的佔位節點」交給 dagre，排完再把它們填進方陣。
   */
  function runLayout() {
    const cy = state.cy;
    const horizontal = state.model.meta.kind === 'service';

    const clusters = new Map();
    cy.nodes('.device').forEach((node) => {
      const edges = node.connectedEdges();
      if (edges.length !== 1) return;
      const edge = edges[0];
      if (edge.target().id() !== node.id() || edge.source().id() === node.id()) return;
      const key = `${edge.source().id()}\u0000${node.data('parent') || ''}`;
      if (!clusters.has(key)) {
        clusters.set(key, { source: edge.source().id(), parent: node.data('parent'), nodes: [] });
      }
      clusters.get(key).nodes.push(node);
    });

    const grids = [];
    let excluded = cy.collection();
    let index = 0;
    for (const cluster of clusters.values()) {
      const total = cluster.nodes.length;
      if (total < GRID_MIN_SIBLINGS) continue;
      const cellWidth = Math.max(...cluster.nodes.map((node) => node.data('w'))) + 14;
      const cellHeight = Math.max(...cluster.nodes.map((node) => node.data('h'))) + 16;
      // 目標是寬高比約 1.6:1（由上而下）或 1:1.5（由左而右）的方陣
      const aspect = horizontal ? 0.7 : 1.6;
      const columns = Math.max(
        2,
        Math.min(total, Math.ceil(Math.sqrt((total * cellHeight * aspect) / cellWidth))),
      );
      const rows = Math.ceil(total / columns);
      const placeholderId = `ph:${index}`;
      index += 1;
      cy.add([
        {
          group: 'nodes',
          data: {
            id: placeholderId,
            parent: cluster.parent || undefined,
            label: '',
            w: columns * cellWidth - 14,
            h: rows * cellHeight - 16,
          },
          classes: 'ph',
        },
        {
          group: 'edges',
          data: {
            id: `phe:${placeholderId}`,
            source: cluster.source,
            target: placeholderId,
            label: '',
            color: '#000000',
          },
          classes: 'ph',
        },
      ]);
      for (const node of cluster.nodes) {
        excluded = excluded.union(node).union(node.connectedEdges());
        node.connectedEdges().addClass('grid');
      }
      grids.push({ placeholderId, cluster, columns, rows, cellWidth, cellHeight });
    }

    cy.elements()
      .not(excluded)
      .layout({
        name: 'dagre',
        rankDir: horizontal ? 'LR' : 'TB',
        nodeSep: horizontal ? 36 : 26,
        edgeSep: 8,
        rankSep: horizontal ? 80 : 52,
        ranker: 'network-simplex',
        animate: false,
        fit: false,
      })
      .run();

    cy.batch(() => {
      for (const grid of grids) {
        const placeholder = cy.getElementById(grid.placeholderId);
        const center = placeholder.position();
        const left = center.x - placeholder.data('w') / 2;
        const top = center.y - placeholder.data('h') / 2;
        grid.cluster.nodes.forEach((node, position) => {
          const column = position % grid.columns;
          const row = Math.floor(position / grid.columns);
          node.position({
            x: left + column * grid.cellWidth + (grid.cellWidth - 14) / 2,
            y: top + row * grid.cellHeight + (grid.cellHeight - 16) / 2,
          });
        });
        placeholder.remove();
      }
    });

    applyOffsets();
  }

  /* ------------------------------------------------------------------ */
  /* 手動微調排版                                                        */
  /* ------------------------------------------------------------------ */

  /** 畫面上的末端元素（節點、收合的群組）。展開的群組的位置是由裡面的東西決定的，不在此列。 */
  function leafNodes() {
    return state.cy.nodes().filter((node) => !node.isParent());
  }

  /**
   * 記下自動排版的位置；顯示「調整後排版」時，再把位移加上去。
   * 必須在方陣填完、佔位節點移除之後，定位畫面之前呼叫。
   */
  function applyOffsets() {
    state.autoPositions = new Map();
    const adjusted = state.layoutMode === 'adjusted';
    state.cy.batch(() => {
      leafNodes().forEach((node) => {
        const auto = { ...node.position() };
        state.autoPositions.set(node.id(), auto);
        if (!adjusted) return;
        const offset = TopoModel.effectiveOffset(state.model, state.offsets, node.id());
        if (offset.dx !== 0 || offset.dy !== 0) {
          node.position({ x: auto.x + offset.dx, y: auto.y + offset.dy });
        }
      });
    });
  }

  /**
   * 每次重畫後設定哪些東西可以拖。
   * 展開的群組一律不可拖，在它的空白處拖曳是平移畫面（panify）：預設畫面幾乎都在展開的群組裡，
   * 不這樣做就只剩群組外的一點空白可以平移。節點與收合的群組只有調整排版中才可以拖。
   */
  function applyGrabState() {
    const cy = state.cy;
    cy.autoungrabify(!state.editing);
    cy.nodes().forEach((node) => {
      if (node.isParent()) {
        node.ungrabify();
        node.panify();
      } else if (state.editing) {
        node.grabify();
      }
    });
  }

  /**
   * 拖曳結束：從實際位置反推位移。
   * 位置 ＝ 自動排版的位置 ＋ 自己的位移 ＋ 上層群組的位移，所以自己的位移 ＝ 位置 − 自動位置 − 上層的。
   * 一次可能有多個元素被移動，所以全部比對一遍，只更新位置和預期不同的。
   */
  function recordDrag() {
    if (!state.editing) return;
    let changed = 0;
    state.cy.batch(() => {
      leafNodes().forEach((node) => {
        const id = node.id();
        const auto = state.autoPositions.get(id);
        if (!auto) return;
        const effective = TopoModel.effectiveOffset(state.model, state.offsets, id);
        const position = node.position();
        const moveX = position.x - (auto.x + effective.dx);
        const moveY = position.y - (auto.y + effective.dy);
        if (Math.abs(moveX) <= 0.5 && Math.abs(moveY) <= 0.5) return;

        const own = state.offsets.get(id) || { dx: 0, dy: 0 };
        const next = { dx: Math.round(own.dx + moveX), dy: Math.round(own.dy + moveY) };
        if (next.dx === 0 && next.dy === 0) state.offsets.delete(id);
        else state.offsets.set(id, next);
        // 位移只存整數，把畫面上的位置對齊到存下來的值，匯出再載入才會一模一樣
        node.position({
          x: auto.x + effective.dx - own.dx + next.dx,
          y: auto.y + effective.dy - own.dy + next.dy,
        });
        changed += 1;
      });
    });
    if (changed > 0) {
      console.debug(`排版調整：更新了 ${changed} 個元素的位移，目前共 ${state.offsets.size} 筆`);
      updateLayoutControls();
    }
  }

  /** 把目前的位移排成固定順序的字串，用來比對有沒有變動。 */
  function serializeOffsets() {
    return JSON.stringify(TopoModel.buildExport({}, state.offsets).layout || {});
  }

  function isLayoutDirty() {
    return Boolean(state.model) && serializeOffsets() !== state.savedOffsets;
  }

  /** 依目前狀態更新工具列上和排版有關的按鈕。 */
  function updateLayoutControls() {
    const loaded = Boolean(state.model);
    const canSwitch = loaded && (state.offsets.size > 0 || state.editing);
    $('btn-layout-auto').disabled = !canSwitch;
    $('btn-layout-adjusted').disabled = !canSwitch;
    $('btn-layout-auto').setAttribute('aria-pressed', String(state.layoutMode === 'auto'));
    $('btn-layout-adjusted').setAttribute('aria-pressed', String(state.layoutMode === 'adjusted'));
    $('btn-edit-layout').setAttribute('aria-pressed', String(state.editing));
    $('edit-bar').hidden = !state.editing;
    $('btn-clear-layout').disabled = state.offsets.size === 0;
    const dirty = isLayoutDirty();
    $('btn-export').classList.toggle('dirty', dirty);
    $('btn-export').title = dirty
      ? '下載含排版調整的 JSON（有尚未匯出的調整）'
      : '下載含排版調整的 JSON';
  }

  /**
   * 切換自動排版／調整後排版。畫面的縮放與位置不動，方便比較兩者。
   * @param {'auto'|'adjusted'} mode
   */
  function setLayoutMode(mode) {
    if (!state.model) return;
    if (mode === 'auto') state.editing = false; // 自動排版沒有東西可以拖
    if (state.layoutMode !== mode) {
      state.layoutMode = mode;
      render({ keepViewport: true });
    } else {
      applyGrabState();
    }
    updateLayoutControls();
  }

  /** 進入或離開「調整排版」。進入時一定是在調整後排版上拖。 */
  function setEditing(editing) {
    if (!state.model) return;
    state.editing = editing;
    if (editing && state.layoutMode !== 'adjusted') {
      state.layoutMode = 'adjusted';
      render({ keepViewport: true });
    } else if (!editing && state.offsets.size === 0 && state.layoutMode !== 'auto') {
      // 什麼都沒調就離開：回到自動排版（兩者此時畫面相同，不必重畫）
      state.layoutMode = 'auto';
      applyGrabState();
    } else {
      applyGrabState();
    }
    updateLayoutControls();
  }

  function clearLayout() {
    if (state.offsets.size === 0) return;
    if (!window.confirm(`要清除全部 ${state.offsets.size} 筆排版調整，回到自動排版的位置嗎？`)) {
      return;
    }
    state.offsets = new Map();
    render({ keepViewport: true });
    updateLayoutControls();
  }

  /** 下載「原始資料＋目前的排版調整」。 */
  function exportJson() {
    if (!state.model) return;
    let url;
    try {
      const data = TopoModel.buildExport(state.raw, state.offsets);
      const text = `${JSON.stringify(data, null, 2)}\n`;
      // 檔名沿用載入的檔名；內嵌資料沒有檔名，用標題（去掉檔名不能用的字元）
      const fallback = `${state.model.meta.title.replace(/[\\/:*?"<>|\s]+/g, '_')}.json`;
      const fileName = state.fileName || fallback;
      url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      const link = el('a', { href: url, download: fileName });
      document.body.appendChild(link);
      link.click();
      link.remove();
      state.savedOffsets = serializeOffsets();
      updateLayoutControls();
      console.info(`已匯出 ${fileName}：${state.offsets.size} 筆排版調整`);
    } catch (error) {
      console.error('匯出失敗：', error);
      showNotice(`匯出失敗：${String(error.message || error)}`);
    } finally {
      if (url) window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  /**
   * 顯示全圖（或指定的元素）。圖例開著時會蓋住左側，所以把圖排進圖例右邊的空間。
   * @param {object} [elements] 要顯示的元素，省略為全部
   * @param {boolean} [animate] 是否用動畫過渡
   * @param {boolean} [readable] 縮放不低於 READABLE_ZOOM；圖放不下時從起點（上方或左方）開始顯示
   */
  function fitView(elements, animate, readable) {
    const cy = state.cy;
    const target = elements || cy.elements();
    if (target.empty()) return;
    const padding = 24;
    const legend = $('legend');
    const offset = legend.hidden ? 0 : Math.min(legend.offsetWidth + 12, cy.width() * 0.4);
    const box = target.boundingBox();
    const availableWidth = Math.max(cy.width() - offset - padding * 2, 50);
    const availableHeight = Math.max(cy.height() - padding * 2, 50);
    const zoom = Math.max(
      readable ? READABLE_ZOOM : cy.minZoom(),
      Math.min(cy.maxZoom(), availableWidth / box.w, availableHeight / box.h, 1.5),
    );
    // 整張圖放得下：兩個方向都置中。
    // 放不下（只會發生在有可讀下限的初始畫面）：以根節點（沒有上游的節點）那一側為準。
    //   排版方向（網路圖是上下、服務圖是左右）：一律從起點貼齊，根節點在最前面。
    //   另一個方向：放得下就置中；放不下就把根節點放在中間，但不超出圖的邊界，
    //   所以根節點在最左側時會貼齊左緣、只裁右邊。
    const horizontal = state.model.meta.kind === 'service';
    const overflow = box.w * zoom > availableWidth + 1 || box.h * zoom > availableHeight + 1;
    let rootBox = box;
    if (overflow && !elements) {
      const rootIds = state.model.nodes
        .filter((node) => state.model.inEdges.get(node.id).length === 0)
        .map((node) => state.projection.repOfNode.get(node.id));
      const roots = cy.collection(rootIds.map((id) => cy.getElementById(id)));
      if (roots.nonempty()) rootBox = roots.boundingBox();
    }
    const place = (boxStart, boxEnd, focusStart, focusEnd, available, origin, isRankAxis) => {
      const size = (boxEnd - boxStart) * zoom;
      if (!overflow) return origin + available / 2 - ((boxStart + boxEnd) / 2) * zoom;
      if (isRankAxis) return origin - boxStart * zoom;
      if (size <= available) return origin + available / 2 - ((boxStart + boxEnd) / 2) * zoom;
      const centered = origin + available / 2 - ((focusStart + focusEnd) / 2) * zoom;
      const alignStart = origin - boxStart * zoom; // 圖的起點貼齊畫面起點
      const alignEnd = origin + available - boxEnd * zoom; // 圖的終點貼齊畫面終點
      return Math.max(alignEnd, Math.min(alignStart, centered));
    };
    const pan = {
      x: place(
        box.x1,
        box.x2,
        rootBox.x1,
        rootBox.x2,
        availableWidth,
        offset + padding,
        horizontal,
      ),
      y: place(box.y1, box.y2, rootBox.y1, rootBox.y2, availableHeight, padding, !horizontal),
    };
    cy.stop();
    if (animate) cy.animate({ zoom, pan }, { duration: 250 });
    else cy.viewport({ zoom, pan });
  }

  /** 把某個元素帶到畫面中：放得下就置中，放不下就縮到剛好看得到。 */
  function focusOn(elementId) {
    const cy = state.cy;
    const element = cy.getElementById(elementId);
    if (element.empty()) return;
    const box = element.boundingBox();
    const fitsWidth = box.w * cy.zoom() < cy.width() - 80;
    const fitsHeight = box.h * cy.zoom() < cy.height() - 80;
    cy.stop();
    if (fitsWidth && fitsHeight) {
      cy.animate({ center: { eles: element } }, { duration: 250 });
    } else {
      fitView(element, true);
    }
  }

  /* ------------------------------------------------------------------ */
  /* 選取、路徑標示、展開收合                                             */
  /* ------------------------------------------------------------------ */

  function select(selection) {
    state.selected = selection;
    applyHighlight();
    renderDetail();
  }

  /** 選取項目在畫面上對應的元素 id（節點可能被收合的群組代表）。 */
  function visibleIdOf(selection) {
    if (!selection) return null;
    if (selection.type === 'node') return state.projection.repOfNode.get(selection.id);
    if (selection.type === 'group') {
      return TopoModel.visibleRep(state.model, state.expanded, selection.id);
    }
    if (selection.type === 'edge') return state.visibleEdgeOf.get(selection.id) || null;
    return selection.id;
  }

  function applyHighlight() {
    const cy = state.cy;
    const selection = state.selected;
    cy.batch(() => {
      cy.elements().removeClass('dim up down sel near');
      if (!selection) return;

      const visibleId = visibleIdOf(selection);
      if (visibleId) {
        const selected = cy.getElementById(visibleId);
        selected.addClass('sel');
        if (selection.type === 'node' && selected.isNode())
          selected.connectedEdges().addClass('near');
      }

      let paths = null;
      if (selection.type === 'node') {
        paths = TopoModel.tracePaths(state.model, selection.id);
      } else if (selection.type === 'group') {
        paths = TopoModel.tracePathsForGroup(state.model, selection.id);
      }
      if (!paths) return;

      const keep = new Set([visibleId]);
      const mark = (nodeIds, edgeIds, className) => {
        for (const nodeId of nodeIds) {
          const rep = state.projection.repOfNode.get(nodeId);
          if (rep === visibleId) continue;
          keep.add(rep);
          cy.getElementById(rep).addClass(className);
        }
        for (const edgeId of edgeIds) {
          const visibleEdge = state.visibleEdgeOf.get(edgeId);
          if (!visibleEdge) continue; // 兩端都在同一個收合群組裡，畫面上沒有這條線
          keep.add(visibleEdge);
          cy.getElementById(visibleEdge).addClass(className);
        }
      };
      mark(paths.upstreamNodes, paths.upstreamEdges, 'up');
      mark(paths.downstreamNodes, paths.downstreamEdges, 'down');

      // 選取的是展開的群組時，它裡面的東西不要變淡
      const inside =
        selection.type === 'group'
          ? cy.getElementById(selection.id).descendants()
          : cy.collection();
      cy.elements()
        .not('.container')
        .forEach((element) => {
          if (!keep.has(element.id()) && !inside.contains(element)) element.addClass('dim');
        });
    });
  }

  function toggleGroup(groupId, expand) {
    if (expand) state.expanded.add(groupId);
    else state.expanded.delete(groupId);
    state.selected = { type: 'group', id: groupId };
    render({ focus: groupId });
    renderDetail();
  }

  /** 展開某個節點或群組的所有上層，讓它出現在畫面上。 */
  function expandAncestors(id) {
    for (const ancestor of TopoModel.ancestorsOf(state.model, id)) state.expanded.add(ancestor);
  }

  /** 定位到某個項目：必要時展開群組，選取並移到畫面中。 */
  function reveal(selection) {
    if (selection.type === 'edge') {
      const edge = state.model.edgeById.get(selection.id);
      expandAncestors(edge.source);
      expandAncestors(edge.target);
    } else if (selection.type !== 'meta') {
      expandAncestors(selection.id);
    }
    state.selected = selection;
    render({ keepViewport: true });
    renderDetail();
    const visibleId = visibleIdOf(selection);
    if (visibleId) {
      const cy = state.cy;
      const element = cy.getElementById(visibleId);
      cy.stop();
      cy.animate({ center: { eles: element }, zoom: Math.max(cy.zoom(), 0.85) }, { duration: 300 });
    }
  }

  /* ------------------------------------------------------------------ */
  /* 側欄                                                                */
  /* ------------------------------------------------------------------ */

  function statusChip(status) {
    return el('span', { class: `chip status-${status}`, text: STATUS_LABEL[status] || status });
  }

  function kindChip(kind, color) {
    return el('span', { class: 'chip' }, [
      el('span', { class: 'dot', style: `background:${color}` }),
      el('span', { text: kind || '未分類' }),
    ]);
  }

  function formatValue(value) {
    if (value === null) return '（無）';
    if (value === true) return '是';
    if (value === false) return '否';
    return String(value);
  }

  /** attrs 的值：陣列一項一行，其餘直接顯示。 */
  function valueCell(value) {
    const cell = el('td');
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        if (index > 0) cell.appendChild(el('br'));
        cell.appendChild(document.createTextNode(formatValue(item)));
      });
    } else {
      cell.textContent = formatValue(value);
    }
    return cell;
  }

  function kvTable(rows) {
    const table = el('table', { class: 'kv' });
    for (const [key, value] of rows) {
      const cell = value instanceof Node ? el('td', { class: 'plain' }, [value]) : valueCell(value);
      table.appendChild(el('tr', {}, [el('th', { text: key }), cell]));
    }
    return table;
  }

  function attrsSection(attrs) {
    const keys = Object.keys(attrs);
    if (keys.length === 0) return [];
    return [el('h3', { text: '屬性' }), kvTable(keys.map((key) => [key, attrs[key]]))];
  }

  function linksSection(links) {
    if (links.length === 0) return [];
    const list = el('ul', { class: 'plain-list' });
    for (const link of links) {
      // schema 已限制 url 必須是 http(s)；這裡再擋一次，內嵌資料不一定走過檢查
      if (!/^https?:\/\//i.test(link.url)) continue;
      list.appendChild(
        el('li', {}, [
          el('a', { class: 'ext', href: link.url, target: '_blank', rel: 'noopener noreferrer' }, [
            el('span', { text: link.label }),
            icon('external-link'),
          ]),
        ]),
      );
    }
    return [el('h3', { text: '相關連結' }), list];
  }

  function linkButton(text, onClick) {
    return el('button', { type: 'button', class: 'link', text, onclick: onClick });
  }

  /** 群組路徑，例如「範例場站 / 1F / A 區」，每一段都可以點。 */
  function breadcrumb(id) {
    const ancestors = TopoModel.ancestorsOf(state.model, id).reverse();
    if (ancestors.length === 0) return null;
    const holder = el('p', { class: 'kicker' });
    ancestors.forEach((groupId, index) => {
      if (index > 0) holder.appendChild(document.createTextNode(' / '));
      holder.appendChild(
        linkButton(state.model.groupById.get(groupId).label, () =>
          reveal({ type: 'group', id: groupId }),
        ),
      );
    });
    return holder;
  }

  function edgeEndText(edge, end) {
    const node = state.model.nodeById.get(edge[end]);
    const port = edge[`${end}Port`];
    return port ? `${node.label} [${port}]` : node.label;
  }

  function edgeSummary(edge) {
    return [edge.kind, edge.speed, edge.status !== 'verified' ? STATUS_LABEL[edge.status] : '']
      .filter(Boolean)
      .join(' / ');
  }

  /** 節點的直接連線清單（上游或下游）。 */
  function neighborSection(title, edges, otherEnd) {
    if (edges.length === 0) return [];
    const list = el('ul', { class: 'plain-list' });
    for (const edge of edges) {
      const other = state.model.nodeById.get(edge[otherEnd]);
      const thisEnd = otherEnd === 'source' ? 'target' : 'source';
      const ports = [
        edge[`${thisEnd}Port`] ? `本端 ${edge[`${thisEnd}Port`]}` : '',
        edge[`${otherEnd}Port`] ? `對端 ${edge[`${otherEnd}Port`]}` : '',
        edgeSummary(edge),
      ]
        .filter(Boolean)
        .join(' / ');
      list.appendChild(
        el('li', {}, [
          linkButton(other.count > 1 ? `${other.label} ×${other.count}` : other.label, () =>
            reveal({ type: 'node', id: other.id }),
          ),
          ports ? el('span', { class: 'sub', text: ports }) : null,
        ]),
      );
    }
    return [el('h3', { text: `${title}（${edges.length}）` }), list];
  }

  function membersSection(node, highlightIndex) {
    if (node.members.length === 0) {
      if (node.count > 1) {
        return [
          el('h3', { text: '成員' }),
          el('p', { class: 'muted', text: `代表 ${node.count} 台設備，資料沒有列出個別成員。` }),
        ];
      }
      return [];
    }
    const keys = [];
    for (const member of node.members) {
      for (const key of Object.keys(member.attrs)) {
        if (!keys.includes(key)) keys.push(key);
      }
    }
    const table = el('table', { class: 'grid' });
    table.appendChild(
      el(
        'tr',
        {},
        ['名稱', '狀態', ...keys].map((key) => el('th', { text: key })),
      ),
    );
    const rows = node.members.map((member, index) => {
      const row = el(
        'tr',
        {
          class: [
            member.status === 'missing' ? 'missing' : '',
            index === highlightIndex ? 'hit' : '',
          ]
            .join(' ')
            .trim(),
        },
        [
          el('td', { class: 'plain', text: member.label }),
          el('td', { class: 'plain', text: STATUS_LABEL[member.status] }),
          ...keys.map((key) =>
            Object.prototype.hasOwnProperty.call(member.attrs, key)
              ? valueCell(member.attrs[key])
              : el('td'),
          ),
        ],
      );
      table.appendChild(row);
      return row;
    });

    const title =
      node.members.length < node.count
        ? `成員（列出 ${node.members.length} / 共 ${node.count}）`
        : `成員（${node.members.length}）`;
    const parts = [el('h3', { text: title })];
    if (node.members.length > 8) {
      parts.push(
        el('input', {
          class: 'filter-input',
          type: 'search',
          placeholder: '篩選成員…',
          'aria-label': '篩選成員',
          oninput: (event) => {
            const needle = event.target.value.trim().toLowerCase();
            rows.forEach((row) => {
              row.hidden = needle !== '' && !row.textContent.toLowerCase().includes(needle);
            });
          },
        }),
      );
    }
    parts.push(el('div', { class: 'table-scroll' }, [table]));
    if (highlightIndex !== undefined && rows[highlightIndex]) {
      window.setTimeout(() => rows[highlightIndex].scrollIntoView({ block: 'center' }), 0);
    }
    return parts;
  }

  function renderNodeDetail(root, selection) {
    const node = state.model.nodeById.get(selection.id);
    const kindStyle = state.nodeKindStyle.get(node.kind);
    root.appendChild(breadcrumb(node.id) || el('p', { class: 'kicker', text: '節點' }));
    root.appendChild(el('h2', { text: node.label }));
    root.appendChild(
      el('div', { class: 'chips' }, [
        kindChip(node.kind, kindStyle.color),
        statusChip(node.status),
        node.count > 1 ? el('span', { class: 'chip', text: `共 ${node.count} 台` }) : null,
      ]),
    );
    const rep = state.projection.repOfNode.get(node.id);
    if (rep !== node.id) {
      root.appendChild(
        el('div', { class: 'actions' }, [
          el('button', { type: 'button', onclick: () => reveal({ type: 'node', id: node.id }) }, [
            icon('locate-fixed'),
            el('span', { text: '展開群組並定位' }),
          ]),
        ]),
      );
    }
    const sections = [
      ...attrsSection(node.attrs),
      ...linksSection(node.links),
      ...membersSection(node, selection.memberIndex),
      ...neighborSection('上游連線', state.model.inEdges.get(node.id), 'source'),
      ...neighborSection('下游連線', state.model.outEdges.get(node.id), 'target'),
    ];
    sections.forEach((section) => root.appendChild(section));
    root.appendChild(el('h3', { text: '識別字' }));
    root.appendChild(kvTable([['id', node.id]]));
  }

  function renderGroupDetail(root, selection) {
    const group = state.model.groupById.get(selection.id);
    const summary = TopoModel.groupSummary(state.model, group.id);
    const isExpanded = state.expanded.has(group.id);
    root.appendChild(breadcrumb(group.id) || el('p', { class: 'kicker', text: '群組' }));
    root.appendChild(el('h2', { text: group.label }));
    root.appendChild(
      el('div', { class: 'chips' }, [
        group.kind ? el('span', { class: 'chip', text: group.kind }) : null,
        el('span', { class: 'chip', text: `${summary.nodeCount} 個節點` }),
        summary.deviceCount !== summary.nodeCount
          ? el('span', { class: 'chip', text: `共 ${summary.deviceCount} 台` })
          : null,
      ]),
    );
    root.appendChild(
      el('div', { class: 'actions' }, [
        el('button', { type: 'button', onclick: () => toggleGroup(group.id, !isExpanded) }, [
          icon(isExpanded ? 'chevrons-down-up' : 'chevrons-up-down'),
          el('span', { text: isExpanded ? '收合這個群組' : '展開這個群組' }),
        ]),
      ]),
    );
    [...attrsSection(group.attrs), ...linksSection(group.links)].forEach((section) =>
      root.appendChild(section),
    );

    const childGroups = state.model.childGroups.get(group.id);
    if (childGroups.length > 0) {
      const list = el('ul', { class: 'plain-list' });
      for (const childId of childGroups) {
        list.appendChild(
          el('li', {}, [
            linkButton(state.model.groupById.get(childId).label, () =>
              reveal({ type: 'group', id: childId }),
            ),
          ]),
        );
      }
      root.appendChild(el('h3', { text: `子群組（${childGroups.length}）` }));
      root.appendChild(list);
    }

    const childNodes = state.model.childNodes.get(group.id);
    if (childNodes.length > 0) {
      const list = el('ul', { class: 'plain-list' });
      for (const nodeId of childNodes) {
        const node = state.model.nodeById.get(nodeId);
        list.appendChild(
          el('li', {}, [
            linkButton(node.count > 1 ? `${node.label} ×${node.count}` : node.label, () =>
              reveal({ type: 'node', id: node.id }),
            ),
            node.kind ? el('span', { class: 'sub', text: node.kind }) : null,
          ]),
        );
      }
      root.appendChild(el('h3', { text: `直屬節點（${childNodes.length}）` }));
      root.appendChild(list);
    }
    root.appendChild(el('h3', { text: '識別字' }));
    root.appendChild(kvTable([['id', group.id]]));
  }

  function nodeLink(nodeId) {
    const node = state.model.nodeById.get(nodeId);
    return linkButton(node.label, () => reveal({ type: 'node', id: nodeId }));
  }

  function renderEdgeDetail(root, selection) {
    const edge = state.model.edgeById.get(selection.id);
    const source = state.model.nodeById.get(edge.source);
    const target = state.model.nodeById.get(edge.target);
    root.appendChild(el('p', { class: 'kicker', text: '連線' }));
    root.appendChild(el('h2', { text: `${source.label} — ${target.label}` }));
    root.appendChild(
      el('div', { class: 'chips' }, [
        kindChip(edge.kind, state.edgeKindColor.get(edge.kind).color),
        statusChip(edge.status),
        edge.speed ? el('span', { class: 'chip', text: edge.speed }) : null,
      ]),
    );
    if (state.visibleEdgeOf.get(edge.id) !== edge.id) {
      root.appendChild(
        el('div', { class: 'actions' }, [
          el('button', { type: 'button', onclick: () => reveal({ type: 'edge', id: edge.id }) }, [
            icon('locate-fixed'),
            el('span', { text: '展開群組並定位' }),
          ]),
        ]),
      );
    }
    const rows = [
      ['上游端', nodeLink(edge.source)],
      ['上游端埠號', edge.sourcePort || null],
      ['下游端', nodeLink(edge.target)],
      ['下游端埠號', edge.targetPort || null],
      ['種類', edge.kind || null],
      ['速率', edge.speed || null],
      ['狀態', STATUS_LABEL[edge.status]],
      ['方向', edge.directed ? '單向（上游端 → 下游端）' : '不分方向'],
    ];
    if (edge.label) rows.push(['標示文字', edge.label]);
    if (edge.rawId) rows.push(['id', edge.rawId]);
    root.appendChild(el('h3', { text: '連線資料' }));
    root.appendChild(kvTable(rows));
    attrsSection(edge.attrs).forEach((section) => root.appendChild(section));
  }

  function visibleLabel(id) {
    if (state.model.groupById.has(id)) return state.model.groupById.get(id).label;
    return state.model.nodeById.get(id).label;
  }

  function renderMetaDetail(root, selection) {
    const meta = state.metaById.get(selection.id);
    root.appendChild(el('p', { class: 'kicker', text: '合併的連線' }));
    root.appendChild(
      el('h2', { text: `${visibleLabel(meta.source)} — ${visibleLabel(meta.target)}` }),
    );
    root.appendChild(
      el('p', {
        class: 'muted',
        text: `群組收合後，這裡合併了 ${meta.edges.length} 條連線。點任一列可展開群組並定位到那條線。`,
      }),
    );
    const table = el('table', { class: 'grid' });
    table.appendChild(
      el(
        'tr',
        {},
        ['上游端', '埠號', '下游端', '埠號', '種類', '速率', '狀態'].map((key) =>
          el('th', { text: key }),
        ),
      ),
    );
    for (const edge of meta.edges) {
      table.appendChild(
        el(
          'tr',
          {
            class: 'clickable',
            tabindex: '0',
            onclick: () => reveal({ type: 'edge', id: edge.id }),
            onkeydown: (event) => {
              if (event.key === 'Enter') reveal({ type: 'edge', id: edge.id });
            },
          },
          [
            el('td', { class: 'plain', text: state.model.nodeById.get(edge.source).label }),
            el('td', { text: edge.sourcePort }),
            el('td', { class: 'plain', text: state.model.nodeById.get(edge.target).label }),
            el('td', { text: edge.targetPort }),
            el('td', { class: 'plain', text: edge.kind }),
            el('td', { text: edge.speed }),
            el('td', { class: 'plain', text: STATUS_LABEL[edge.status] }),
          ],
        ),
      );
    }
    root.appendChild(el('h3', { text: `包含的連線（${meta.edges.length}）` }));
    root.appendChild(el('div', { class: 'table-scroll' }, [table]));
  }

  function renderOverview(root) {
    const model = state.model;
    if (!model) {
      root.appendChild(el('h2', { text: '詳細資料' }));
      root.appendChild(
        el('p', {
          class: 'muted',
          text: '載入資料後，點節點、連線或群組，這裡會顯示它的全部欄位。',
        }),
      );
      return;
    }
    const devices = model.nodes.reduce((sum, node) => sum + node.count, 0);
    root.appendChild(el('p', { class: 'kicker', text: '這張圖' }));
    root.appendChild(el('h2', { text: model.meta.title }));
    root.appendChild(
      kvTable(
        [
          ['場站', model.meta.site || null],
          ['種類', model.meta.kind === 'service' ? '服務流向圖' : '網路接線圖'],
          ['資料日期', model.meta.updated || null],
          ['群組', model.groups.length],
          [
            '節點',
            devices === model.nodes.length
              ? devices
              : `${model.nodes.length}（共 ${devices} 台設備）`,
          ],
          ['連線', model.edges.length],
        ].filter((row) => row[1] !== null),
      ),
    );
    if (model.meta.note) {
      root.appendChild(el('h3', { text: '備註' }));
      root.appendChild(el('p', { class: 'note', text: model.meta.note }));
    }
    root.appendChild(el('h3', { text: '操作方式' }));
    const tips = el('ul', { class: 'plain-list' });
    [
      '點節點：顯示詳細資料，並標示它的上游與下游路徑。',
      '點收合的群組（切角方塊）：展開。點展開群組上方的名稱：收合。',
      '點連線：顯示兩端埠號、速率等資料。',
      '搜尋框可找名稱、IP、MAC、埠號；按 / 可直接跳到搜尋框。',
      '滾輪縮放，拖曳空白處平移；按 Esc 取消選取。',
    ].forEach((text) => tips.appendChild(el('li', { text })));
    root.appendChild(tips);
  }

  function renderDetail() {
    const root = $('detail');
    clear(root);
    $('sidebar').scrollTop = 0;
    const selection = state.selected;
    if (!selection) renderOverview(root);
    else if (selection.type === 'node') renderNodeDetail(root, selection);
    else if (selection.type === 'group') renderGroupDetail(root, selection);
    else if (selection.type === 'edge') renderEdgeDetail(root, selection);
    else renderMetaDetail(root, selection);
  }

  /* ------------------------------------------------------------------ */
  /* 圖例                                                                */
  /* ------------------------------------------------------------------ */

  const SHAPE_RADIUS = {
    rectangle: '0',
    ellipse: '50%',
    barrel: '7px / 50%',
    'round-rectangle': '5px',
  };

  function legendItem(swatch, text, count) {
    return el('li', {}, [
      el('span', { class: 'swatch' }, [swatch]),
      el('span', { text }),
      count !== undefined ? el('span', { class: 'count', text: String(count) }) : null,
    ]);
  }

  function boxSwatch(style) {
    return el('span', { class: 'box', style });
  }

  function lineSwatch(style) {
    return el('span', { class: 'line', style });
  }

  function renderLegend() {
    const theme = THEMES[state.theme];
    const body = $('legend-body');
    clear(body);
    const section = (title, items) => {
      body.appendChild(el('h3', { text: title }));
      body.appendChild(el('ul', {}, items));
    };

    section(
      '節點種類',
      Array.from(state.nodeKindStyle.entries()).map(([kind, style]) =>
        legendItem(
          boxSwatch(
            `border-color:${style.color};border-radius:${SHAPE_RADIUS[style.shape]};` +
              `border-width:${style.shape === 'rectangle' ? 3 : 2}px;` +
              `background:${style.filled ? mix(style.color, theme.surface, 0.22) : theme.surface}`,
          ),
          kind || '未分類',
          style.count,
        ),
      ),
    );

    section('節點外觀', [
      legendItem(boxSwatch('border-style:double;border-width:5px'), '聚合節點（一個代表多台）'),
      legendItem(
        boxSwatch(
          `background:${theme.collapsed};border-radius:0;` +
            'clip-path:polygon(6px 0,calc(100% - 6px) 0,100% 6px,100% calc(100% - 6px),calc(100% - 6px) 100%,6px 100%,0 calc(100% - 6px),0 6px)',
        ),
        '收合的群組（點一下展開）',
      ),
    ]);

    if (state.model.edges.length > 0) {
      section(
        '連線種類',
        Array.from(state.edgeKindColor.entries()).map(([kind, style]) =>
          legendItem(
            lineSwatch(
              `border-top-color:${style.color};border-top-width:${THICK_EDGE.test(kind) ? 5 : 3}px`,
            ),
            kind || '未分類',
            style.count,
          ),
        ),
      );
    }

    section('狀態（節點外框與連線）', [
      legendItem(lineSwatch(''), '實線：實測確認'),
      legendItem(lineSwatch('border-top-style:dashed'), '虛線：推測'),
      legendItem(
        lineSwatch(`border-top-style:dotted;border-top-color:${theme.danger}`),
        '紅色點線：不見了',
      ),
    ]);

    section('其他', [
      legendItem(
        lineSwatch(`border-top-color:${theme.muted};border-top-width:4px`),
        '灰色粗線：群組收合後合併的連線',
      ),
      legendItem(
        el('span', {
          class: 'glow',
          style: `box-shadow:0 0 0 4px ${mix(theme.accent, theme.surface, 0.5)}`,
        }),
        '選取中',
      ),
      legendItem(
        el('span', {
          class: 'glow',
          style: `box-shadow:0 0 0 4px ${mix(theme.up, theme.surface, 0.35)}`,
        }),
        '上游路徑',
      ),
      legendItem(
        el('span', {
          class: 'glow',
          style: `box-shadow:0 0 0 4px ${mix(theme.down, theme.surface, 0.35)}`,
        }),
        '下游路徑',
      ),
    ]);
  }

  /* ------------------------------------------------------------------ */
  /* 搜尋                                                                */
  /* ------------------------------------------------------------------ */

  function hideSearchResults() {
    $('search-results').hidden = true;
    state.searchHits = [];
    state.searchActive = -1;
  }

  function setActiveResult(index) {
    const buttons = $('search-results').querySelectorAll('.result');
    buttons.forEach((button, position) => button.classList.toggle('active', position === index));
    state.searchActive = index;
    if (buttons[index]) buttons[index].scrollIntoView({ block: 'nearest' });
  }

  function pickResult(index) {
    const hit = state.searchHits[index];
    if (!hit) return;
    hideSearchResults();
    if (hit.type === 'member') {
      reveal({ type: 'node', id: hit.id, memberIndex: hit.memberIndex });
    } else {
      reveal({ type: hit.type, id: hit.id });
    }
  }

  function runSearch() {
    const query = $('search-input').value;
    const box = $('search-results');
    clear(box);
    if (!state.model || !query.trim()) {
      hideSearchResults();
      return;
    }
    const result = TopoModel.search(state.model, query);
    state.searchHits = result.hits.slice(0, SEARCH_ROWS);
    if (result.hits.length === 0) {
      box.appendChild(el('div', { class: 'empty', text: `找不到「${query.trim()}」` }));
    }
    state.searchHits.forEach((hit, index) => {
      box.appendChild(
        el(
          'button',
          {
            type: 'button',
            class: 'result',
            // 用 mousedown：比輸入框的 blur 早觸發，結果清單不會先被關掉
            onmousedown: (event) => {
              event.preventDefault();
              pickResult(index);
            },
          },
          [
            el('span', { class: 'type', text: HIT_TYPE_LABEL[hit.type] }),
            el('span', { class: 'name', text: hit.label }),
            el('span', {
              class: 'match',
              text: hit.field === 'label' ? '名稱符合' : `${hit.field}：${hit.text}`,
            }),
          ],
        ),
      );
    });
    if (result.hits.length > SEARCH_ROWS || result.truncated) {
      box.appendChild(
        el('div', {
          class: 'more',
          text: `只顯示前 ${SEARCH_ROWS} 筆，請輸入更完整的關鍵字縮小範圍。`,
        }),
      );
    }
    box.hidden = false;
    setActiveResult(state.searchHits.length > 0 ? 0 : -1);
  }

  /* ------------------------------------------------------------------ */
  /* 事件綁定                                                            */
  /* ------------------------------------------------------------------ */

  function bindEvents() {
    const openPicker = () => $('file-input').click();
    $('btn-open').addEventListener('click', openPicker);
    $('btn-open-welcome').addEventListener('click', openPicker);
    $('btn-open-error').addEventListener('click', openPicker);
    $('file-input').addEventListener('change', (event) => {
      readFile(event.target.files[0]);
      event.target.value = ''; // 讓同一個檔案可以再選一次（改完重載）
    });

    // 拖放：dragenter/dragleave 會在子元素之間來回觸發，用計數器判斷是否真的離開視窗
    let dragDepth = 0;
    const hasFiles = (event) =>
      event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files');
    window.addEventListener('dragenter', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth += 1;
      $('drop-hint').hidden = false;
    });
    window.addEventListener('dragover', (event) => {
      if (hasFiles(event)) event.preventDefault();
    });
    window.addEventListener('dragleave', (event) => {
      if (!hasFiles(event)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) $('drop-hint').hidden = true;
    });
    window.addEventListener('drop', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth = 0;
      $('drop-hint').hidden = true;
      readFile(event.dataTransfer.files[0]);
    });

    $('btn-error-back').addEventListener('click', () => {
      $('error-panel').hidden = true;
    });

    $('btn-theme').addEventListener('click', () =>
      applyTheme(state.theme === 'dark' ? 'light' : 'dark', true),
    );
    $('btn-fit').addEventListener('click', () => {
      fitView(undefined, true);
    });
    const zoomBy = (factor) => {
      const cy = state.cy;
      cy.zoom({
        level: cy.zoom() * factor,
        renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
      });
    };
    $('btn-zoom-in').addEventListener('click', () => zoomBy(1.3));
    $('btn-zoom-out').addEventListener('click', () => zoomBy(1 / 1.3));
    $('btn-expand-all').addEventListener('click', () => {
      state.expanded = new Set(state.model.groups.map((group) => group.id));
      render({ fit: true });
      renderDetail();
    });
    $('btn-collapse-all').addEventListener('click', () => {
      state.expanded = TopoModel.initialExpanded(state.model);
      render({ fit: true });
      renderDetail();
    });
    $('btn-layout-auto').addEventListener('click', () => setLayoutMode('auto'));
    $('btn-layout-adjusted').addEventListener('click', () => setLayoutMode('adjusted'));
    $('btn-edit-layout').addEventListener('click', () => setEditing(!state.editing));
    $('btn-edit-done').addEventListener('click', () => setEditing(false));
    $('btn-clear-layout').addEventListener('click', clearLayout);
    $('btn-export').addEventListener('click', exportJson);
    // 有尚未匯出的調整時，關閉或重新整理前讓瀏覽器提醒
    window.addEventListener('beforeunload', (event) => {
      if (!isLayoutDirty()) return;
      event.preventDefault();
      event.returnValue = '';
    });
    $('btn-legend').addEventListener('click', () => {
      $('legend').hidden = !$('legend').hidden;
    });
    $('btn-legend-close').addEventListener('click', () => {
      $('legend').hidden = true;
    });

    const input = $('search-input');
    let searchTimer = null;
    input.addEventListener('input', () => {
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(runSearch, 80);
    });
    input.addEventListener('focus', () => {
      if (input.value.trim()) runSearch();
    });
    input.addEventListener('blur', () => {
      $('search-results').hidden = true;
    });
    input.addEventListener('keydown', (event) => {
      const total = state.searchHits.length;
      if (event.key === 'ArrowDown' && total > 0) {
        event.preventDefault();
        setActiveResult((state.searchActive + 1) % total);
      } else if (event.key === 'ArrowUp' && total > 0) {
        event.preventDefault();
        setActiveResult((state.searchActive - 1 + total) % total);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        window.clearTimeout(searchTimer);
        if ($('search-results').hidden) runSearch();
        if (state.searchHits.length > 0) pickResult(Math.max(state.searchActive, 0));
      } else if (event.key === 'Escape') {
        hideSearchResults();
        input.blur();
      }
    });

    document.addEventListener('keydown', (event) => {
      const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
      if (event.key === '/' && !typing && !input.disabled) {
        event.preventDefault();
        input.focus();
        input.select();
      } else if (event.key === 'Escape' && !typing && state.cy) {
        select(null);
      }
    });

    window.addEventListener('resize', () => {
      if (state.cy) state.cy.resize();
    });
  }

  /* ------------------------------------------------------------------ */
  /* 啟動                                                                */
  /* ------------------------------------------------------------------ */

  function start() {
    const prefersDark =
      window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    applyTheme(storedTheme() || (prefersDark ? 'dark' : 'light'), false);
    bindEvents();
    renderDetail();

    // embed.js 會把資料寫進這個 script 標籤；沒內嵌時內容是 null
    const embedded = $('topo-data').textContent.trim();
    if (embedded && embedded !== 'null') {
      loadText(embedded, '內嵌資料');
    }
  }

  start();
})();
