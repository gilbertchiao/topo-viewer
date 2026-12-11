'use strict';

/**
 * 拓樸資料的純邏輯：補預設值、群組收合後的可見元素、搜尋、上下游路徑。
 * 這裡完全不碰 DOM 與 Cytoscape，方便用 Jest 測試。
 *
 * 內部 id 規則：群組與節點沿用資料裡的 id（兩者共用一個空間）；
 * 連線一律加上前綴，避免和節點 id 撞在 Cytoscape 的同一個 id 空間裡。
 */

const EDGE_PREFIX = 'edge:';
const META_PREFIX = 'meta:';
const SEARCH_LIMIT = 200;

/**
 * 把通過檢查的資料整理成方便查詢的模型。
 * @param {object} data 已通過 validateTopology 的資料
 */
function buildModel(data) {
  const isService = data.meta.kind === 'service';

  const groups = (data.groups || []).map((group) => ({
    id: group.id,
    label: group.label,
    parent: group.parent == null ? null : group.parent,
    kind: group.kind || '',
    collapsed: group.collapsed,
    attrs: group.attrs || {},
    links: group.links || [],
  }));

  const nodes = data.nodes.map((node) => {
    const members = node.members || [];
    return {
      id: node.id,
      label: node.label,
      kind: node.kind || '',
      group: node.group == null ? null : node.group,
      status: node.status || 'verified',
      count: node.count !== undefined ? node.count : Math.max(members.length, 1),
      members: members.map((member) => ({
        label: member.label,
        status: member.status || 'verified',
        attrs: member.attrs || {},
      })),
      attrs: node.attrs || {},
      links: node.links || [],
    };
  });

  const edges = data.edges.map((edge, index) => ({
    id: EDGE_PREFIX + (edge.id !== undefined ? edge.id : `#${index + 1}`),
    rawId: edge.id !== undefined ? edge.id : null,
    source: edge.source,
    target: edge.target,
    sourcePort: edge.sourcePort || '',
    targetPort: edge.targetPort || '',
    kind: edge.kind || '',
    speed: edge.speed || '',
    directed: edge.directed !== undefined ? edge.directed : isService,
    status: edge.status || 'verified',
    label: edge.label !== undefined ? edge.label : isService ? edge.kind || '' : '',
    attrs: edge.attrs || {},
  }));

  const groupById = new Map(groups.map((group) => [group.id, group]));
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const edgeById = new Map(edges.map((edge) => [edge.id, edge]));

  const childGroups = new Map(groups.map((group) => [group.id, []]));
  const childNodes = new Map(groups.map((group) => [group.id, []]));
  for (const group of groups) {
    if (group.parent !== null) childGroups.get(group.parent).push(group.id);
  }
  for (const node of nodes) {
    if (node.group !== null) childNodes.get(node.group).push(node.id);
  }

  const outEdges = new Map(nodes.map((node) => [node.id, []]));
  const inEdges = new Map(nodes.map((node) => [node.id, []]));
  for (const edge of edges) {
    outEdges.get(edge.source).push(edge);
    inEdges.get(edge.target).push(edge);
  }

  return {
    meta: data.meta,
    groups,
    nodes,
    edges,
    groupById,
    nodeById,
    edgeById,
    childGroups,
    childNodes,
    outEdges,
    inEdges,
  };
}

/** 某個群組或節點往上的所有群組 id，由近到遠。 */
function ancestorsOf(model, id) {
  const result = [];
  let current;
  if (model.nodeById.has(id)) {
    current = model.nodeById.get(id).group;
  } else if (model.groupById.has(id)) {
    current = model.groupById.get(id).parent;
  } else {
    return result;
  }
  while (current !== null && current !== undefined) {
    result.push(current);
    current = model.groupById.get(current).parent;
  }
  return result;
}

/**
 * 開啟時要展開的群組。
 * 規則：有寫 collapsed 的照寫的做；沒寫的，底下沒有子群組的收合，其餘展開。
 * @returns {Set<string>}
 */
function initialExpanded(model) {
  const expanded = new Set();
  for (const group of model.groups) {
    const hasChildGroups = model.childGroups.get(group.id).length > 0;
    const collapsed = group.collapsed !== undefined ? group.collapsed : !hasChildGroups;
    if (!collapsed) expanded.add(group.id);
  }
  return expanded;
}

/** 群組底下（含所有子群組）的節點。 */
function descendantNodes(model, groupId) {
  const result = [];
  const stack = [groupId];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const nodeId of model.childNodes.get(current)) result.push(model.nodeById.get(nodeId));
    for (const child of model.childGroups.get(current)) stack.push(child);
  }
  return result;
}

/** 群組的摘要：底下有幾個節點、代表幾台設備。 */
function groupSummary(model, groupId) {
  const nodes = descendantNodes(model, groupId);
  return {
    nodeCount: nodes.length,
    deviceCount: nodes.reduce((sum, node) => sum + node.count, 0),
  };
}

/**
 * 某個群組或節點在畫面上由誰代表：
 * 往上找「最外層的收合群組」，有就是它，沒有就是自己。
 */
function visibleRep(model, expanded, id) {
  let rep = id;
  for (const ancestor of ancestorsOf(model, id)) {
    if (!expanded.has(ancestor)) rep = ancestor;
  }
  return rep;
}

/** 多條連線合併後的狀態：全部一樣就沿用，否則視為 mixed。 */
function mergedStatus(edges) {
  const first = edges[0].status;
  return edges.every((edge) => edge.status === first) ? first : 'mixed';
}

/**
 * 依目前展開的群組，算出畫面上要畫的東西。
 *
 * - 展開的群組：畫成容器（container）。
 * - 收合的群組：畫成一個葉節點（collapsed），底下的東西都不畫。
 * - 連線：兩端改接到各自的代表；兩端代表相同的（群組內部的線）不畫；
 *   有任何一端被改接的線，依「代表對」合併成一條 meta 連線，記住裡面有哪些原始連線。
 *
 * @param {object} model buildModel 的結果
 * @param {Set<string>} expanded 展開中的群組 id
 */
function project(model, expanded) {
  const containers = [];
  const collapsed = [];
  for (const group of model.groups) {
    if (visibleRep(model, expanded, group.id) !== group.id) continue; // 被外層收合蓋住
    if (expanded.has(group.id)) {
      containers.push({ id: group.id, parent: group.parent, group });
    } else {
      collapsed.push({
        id: group.id,
        parent: group.parent,
        group,
        summary: groupSummary(model, group.id),
      });
    }
  }

  const nodes = [];
  const repOfNode = new Map();
  for (const node of model.nodes) {
    const rep = visibleRep(model, expanded, node.id);
    repOfNode.set(node.id, rep);
    if (rep === node.id) nodes.push({ id: node.id, parent: node.group, node });
  }

  const edges = [];
  const metaByPair = new Map();
  for (const edge of model.edges) {
    const source = repOfNode.get(edge.source);
    const target = repOfNode.get(edge.target);
    if (source === edge.source && target === edge.target) {
      edges.push({ id: edge.id, source, target, edge });
      continue;
    }
    if (source === target) continue; // 收合群組內部的線
    const key = `${source}\u0000${target}`;
    if (!metaByPair.has(key)) {
      metaByPair.set(key, { id: `${META_PREFIX}${source}>${target}`, source, target, edges: [] });
    }
    metaByPair.get(key).edges.push(edge);
  }

  const metaEdges = Array.from(metaByPair.values()).map((meta) => ({
    ...meta,
    directed: meta.edges.every((edge) => edge.directed),
    status: mergedStatus(meta.edges),
  }));

  return { containers, collapsed, nodes, edges, metaEdges, repOfNode };
}

function valueToText(value) {
  if (Array.isArray(value)) return value.map(valueToText).join(', ');
  if (value === null) return '';
  return String(value);
}

/**
 * 在一組「欄位名稱 → 文字」裡找第一個含有關鍵字的欄位。
 * @returns {?{field:string,text:string}}
 */
function firstMatch(fields, needle) {
  for (const [field, raw] of fields) {
    const text = valueToText(raw);
    if (text && text.toLowerCase().includes(needle)) return { field, text };
  }
  return null;
}

function attrFields(attrs) {
  return Object.keys(attrs).map((key) => [key, attrs[key]]);
}

/**
 * 搜尋。比對 label、id、kind、attrs 的值、連線的埠與速率、聚合節點成員的 label 與 attrs。
 * 不分大小寫的子字串比對；搜的是完整資料，不受群組收合影響。
 *
 * @returns {{hits:Array<object>, truncated:boolean}}
 *   hit: { type: 'node'|'group'|'edge'|'member', id, label, field, text, memberIndex? }
 */
function search(model, query) {
  const needle = String(query || '')
    .trim()
    .toLowerCase();
  const hits = [];
  if (!needle) return { hits, truncated: false };

  const add = (hit) => {
    hits.push(hit);
  };

  for (const node of model.nodes) {
    const match = firstMatch(
      [['label', node.label], ['id', node.id], ['kind', node.kind], ...attrFields(node.attrs)],
      needle,
    );
    if (match) add({ type: 'node', id: node.id, label: node.label, ...match });
    node.members.forEach((member, memberIndex) => {
      const memberMatch = firstMatch(
        [['label', member.label], ...attrFields(member.attrs)],
        needle,
      );
      if (memberMatch) {
        add({
          type: 'member',
          id: node.id,
          memberIndex,
          label: `${member.label}（${node.label}）`,
          ...memberMatch,
        });
      }
    });
  }

  for (const group of model.groups) {
    const match = firstMatch(
      [['label', group.label], ['id', group.id], ['kind', group.kind], ...attrFields(group.attrs)],
      needle,
    );
    if (match) add({ type: 'group', id: group.id, label: group.label, ...match });
  }

  for (const edge of model.edges) {
    const match = firstMatch(
      [
        ['label', edge.label],
        ['id', edge.rawId],
        ['kind', edge.kind],
        ['sourcePort', edge.sourcePort],
        ['targetPort', edge.targetPort],
        ['speed', edge.speed],
        ...attrFields(edge.attrs),
      ],
      needle,
    );
    if (match) {
      const sourceLabel = model.nodeById.get(edge.source).label;
      const targetLabel = model.nodeById.get(edge.target).label;
      add({ type: 'edge', id: edge.id, label: `${sourceLabel} — ${targetLabel}`, ...match });
    }
  }

  const truncated = hits.length > SEARCH_LIMIT;
  return { hits: truncated ? hits.slice(0, SEARCH_LIMIT) : hits, truncated };
}

/**
 * 從一個節點沿著連線往單一方向走到底。
 * 用 visited 集合，所以服務圖裡有環也不會無限迴圈。
 */
function walk(model, startId, direction) {
  const nodes = new Set();
  const edges = new Set();
  const visited = new Set([startId]);
  const queue = [startId];
  while (queue.length > 0) {
    const current = queue.shift();
    const list = direction === 'up' ? model.inEdges.get(current) : model.outEdges.get(current);
    for (const edge of list) {
      edges.add(edge.id);
      const next = direction === 'up' ? edge.source : edge.target;
      if (visited.has(next)) continue;
      visited.add(next);
      nodes.add(next);
      queue.push(next);
    }
  }
  return { nodes, edges };
}

/**
 * 節點的上下游路徑（在完整資料上計算，與群組收合無關）。
 * 上游：沿連線逆向（target → source）能走到的所有節點；下游：順向。
 */
function tracePaths(model, nodeId) {
  const up = walk(model, nodeId, 'up');
  const down = walk(model, nodeId, 'down');
  return {
    upstreamNodes: up.nodes,
    upstreamEdges: up.edges,
    downstreamNodes: down.nodes,
    downstreamEdges: down.edges,
  };
}

/** 群組底下所有節點的上下游路徑聯集（點收合群組時用）。 */
function tracePathsForGroup(model, groupId) {
  const result = {
    upstreamNodes: new Set(),
    upstreamEdges: new Set(),
    downstreamNodes: new Set(),
    downstreamEdges: new Set(),
  };
  const inside = new Set(descendantNodes(model, groupId).map((node) => node.id));
  for (const nodeId of inside) {
    const paths = tracePaths(model, nodeId);
    for (const key of Object.keys(result)) {
      for (const id of paths[key]) result[key].add(id);
    }
  }
  // 群組自己裡面的節點不算它的上游或下游
  for (const id of inside) {
    result.upstreamNodes.delete(id);
    result.downstreamNodes.delete(id);
  }
  return result;
}

/* -------------------------------------------------------------------- */
/* 手動微調排版                                                          */
/* -------------------------------------------------------------------- */

const LAYOUT_MINOR = 1; // layout 欄位是 schemaVersion 1.1 新增的

/**
 * 把資料裡的 layout.offsets 整理成 Map。找不到的 id、位移為 0 的項目都丟掉。
 * @param {object} model buildModel 的結果
 * @param {?object} layout 資料裡的 layout（可以沒有）
 * @returns {Map<string, {dx:number, dy:number}>}
 */
function readOffsets(model, layout) {
  const offsets = new Map();
  const raw = (layout && layout.offsets) || {};
  for (const id of Object.keys(raw)) {
    if (!model.nodeById.has(id) && !model.groupById.has(id)) continue;
    const { dx, dy } = raw[id];
    if (dx === 0 && dy === 0) continue;
    offsets.set(id, { dx, dy });
  }
  return offsets;
}

/**
 * 某個節點或群組實際要套用的位移：自己的，加上所有上層群組的。
 * 群組的位移因此不論它是收合（移動方塊）還是展開（整群一起移）都有效。
 * @returns {{dx:number, dy:number}}
 */
function effectiveOffset(model, offsets, id) {
  let dx = 0;
  let dy = 0;
  for (const key of [id, ...ancestorsOf(model, id)]) {
    const offset = offsets.get(key);
    if (!offset) continue;
    dx += offset.dx;
    dy += offset.dy;
  }
  return { dx, dy };
}

/**
 * 組出要匯出的資料：原始資料原封不動，只換掉 layout.offsets。
 * 有位移時 schemaVersion 至少是 1.1；沒有位移時不留 offsets，版本維持原樣。
 * 不會改動傳入的 data。
 * @param {object} data 載入時的原始資料
 * @param {Map<string, {dx:number, dy:number}>} offsets
 * @returns {object}
 */
function buildExport(data, offsets) {
  const result = { ...data };
  const entries = [...offsets.entries()]
    .filter(([, offset]) => offset.dx !== 0 || offset.dy !== 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const layout = { ...(data.layout || {}) };
  delete layout.offsets;
  if (entries.length > 0) {
    layout.offsets = Object.fromEntries(
      entries.map(([id, offset]) => [id, { dx: offset.dx, dy: offset.dy }]),
    );
  }
  if (Object.keys(layout).length > 0) result.layout = layout;
  else delete result.layout;

  if (entries.length > 0) {
    const match = /^([0-9]+)\.([0-9]+)$/.exec(String(data.schemaVersion));
    if (match && Number(match[2]) < LAYOUT_MINOR) {
      result.schemaVersion = `${match[1]}.${LAYOUT_MINOR}`;
    }
  }
  return result;
}

module.exports = {
  EDGE_PREFIX,
  META_PREFIX,
  SEARCH_LIMIT,
  buildModel,
  ancestorsOf,
  initialExpanded,
  descendantNodes,
  groupSummary,
  visibleRep,
  project,
  search,
  tracePaths,
  tracePathsForGroup,
  valueToText,
  readOffsets,
  effectiveOffset,
  buildExport,
};
