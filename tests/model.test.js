'use strict';

const {
  EDGE_PREFIX,
  META_PREFIX,
  SEARCH_LIMIT,
  buildModel,
  ancestorsOf,
  initialExpanded,
  project,
  search,
  tracePaths,
  tracePathsForGroup,
} = require('../src/lib/model');

/** 最小的合法資料，可用 overrides 覆蓋最外層欄位。 */
function makeData(overrides = {}) {
  return {
    schemaVersion: '1.0',
    meta: { title: '測試圖', kind: 'network' },
    nodes: [],
    edges: [],
    ...overrides,
  };
}

/**
 * 群組結構：
 *   root
 *   ├─ zoneA：a1（count 3）、a2（count 2）
 *   └─ zoneB：b1
 *   core（不屬於任何群組）
 */
function makeGrouped({ edges = [], meta } = {}) {
  return makeData({
    ...(meta ? { meta } : {}),
    groups: [
      { id: 'root', label: 'Root' },
      { id: 'zoneA', label: 'Zone A', parent: 'root' },
      { id: 'zoneB', label: 'Zone B', parent: 'root' },
    ],
    nodes: [
      { id: 'core', label: 'Core' },
      { id: 'a1', label: 'A1', group: 'zoneA', count: 3 },
      { id: 'a2', label: 'A2', group: 'zoneA', count: 2 },
      { id: 'b1', label: 'B1', group: 'zoneB' },
    ],
    edges,
  });
}

/** 依 id 清單建立節點，連線依 [source, target] 清單建立（id 為 e1、e2…）。 */
function makeGraph(nodeIds, pairs) {
  return makeData({
    nodes: nodeIds.map((id) => ({ id, label: id.toUpperCase() })),
    edges: pairs.map(([source, target], i) => ({ id: `e${i + 1}`, source, target })),
  });
}

const ids = (list) => list.map((item) => item.id).sort();
const sorted = (set) => Array.from(set).sort();

describe('buildModel：預設值', () => {
  it('節點 status 預設 verified，連線 status 預設 verified', () => {
    const model = buildModel(
      makeData({
        nodes: [
          { id: 'n1', label: 'N1' },
          { id: 'n2', label: 'N2', status: 'missing' },
        ],
        edges: [{ source: 'n1', target: 'n2' }],
      }),
    );
    expect(model.nodeById.get('n1').status).toBe('verified');
    expect(model.nodeById.get('n2').status).toBe('missing');
    expect(model.edges[0].status).toBe('verified');
  });

  it('count 明確指定時沿用；省略時取 members 筆數；都沒有為 1', () => {
    const model = buildModel(
      makeData({
        nodes: [
          { id: 'explicit', label: 'E', count: 37, members: [{ label: 'm' }] },
          { id: 'fromMembers', label: 'M', members: [{ label: 'm1' }, { label: 'm2' }] },
          { id: 'plain', label: 'P' },
          { id: 'emptyMembers', label: 'EM', members: [] },
        ],
      }),
    );
    expect(model.nodeById.get('explicit').count).toBe(37);
    expect(model.nodeById.get('fromMembers').count).toBe(2);
    expect(model.nodeById.get('plain').count).toBe(1);
    expect(model.nodeById.get('emptyMembers').count).toBe(1);
  });

  it('member 的 status 與 attrs 補預設值', () => {
    const model = buildModel(
      makeData({ nodes: [{ id: 'n', label: 'N', members: [{ label: 'm' }] }] }),
    );
    expect(model.nodeById.get('n').members[0]).toEqual({
      label: 'm',
      status: 'verified',
      attrs: {},
    });
  });

  it('directed 省略時：network 為 false、service 為 true；明確指定時照寫的', () => {
    const edges = [
      { source: 'a', target: 'b' },
      { source: 'a', target: 'b', directed: true },
      { source: 'a', target: 'b', directed: false },
    ];
    const nodes = [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
    ];
    const network = buildModel(makeData({ nodes, edges }));
    expect(network.edges.map((e) => e.directed)).toEqual([false, true, false]);

    const service = buildModel(makeData({ meta: { title: 'S', kind: 'service' }, nodes, edges }));
    expect(service.edges.map((e) => e.directed)).toEqual([true, true, false]);
  });

  it('label 省略時：service 取 kind、network 為空字串；有寫就照寫', () => {
    const nodes = [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
    ];
    const edges = [
      { source: 'a', target: 'b', kind: 'https' },
      { source: 'a', target: 'b' },
      { source: 'a', target: 'b', kind: 'https', label: '自訂' },
      { source: 'a', target: 'b', kind: 'https', label: '' },
    ];
    const service = buildModel(makeData({ meta: { title: 'S', kind: 'service' }, nodes, edges }));
    expect(service.edges.map((e) => e.label)).toEqual(['https', '', '自訂', '']);

    const network = buildModel(makeData({ nodes, edges }));
    expect(network.edges.map((e) => e.label)).toEqual(['', '', '自訂', '']);
  });

  it('edge id 加 edge: 前綴；沒寫 id 的為 edge:#N，N 從 1 起算（依連線位置）', () => {
    const model = buildModel(
      makeData({
        nodes: [
          { id: 'a', label: 'A' },
          { id: 'b', label: 'B' },
        ],
        edges: [
          { source: 'a', target: 'b' },
          { id: 'link', source: 'a', target: 'b' },
          { source: 'b', target: 'a' },
        ],
      }),
    );
    expect(EDGE_PREFIX).toBe('edge:');
    expect(model.edges.map((e) => e.id)).toEqual(['edge:#1', 'edge:link', 'edge:#3']);
    expect(model.edges.map((e) => e.rawId)).toEqual([null, 'link', null]);
    expect(model.edgeById.get('edge:link')).toBe(model.edges[1]);
  });

  it('group 的 parent 與 node 的 group 省略時為 null；kind 省略為空字串', () => {
    const model = buildModel(
      makeData({
        groups: [{ id: 'g', label: 'G' }],
        nodes: [{ id: 'n', label: 'N' }],
      }),
    );
    expect(model.groupById.get('g').parent).toBeNull();
    expect(model.groupById.get('g').kind).toBe('');
    expect(model.nodeById.get('n').group).toBeNull();
    expect(model.nodeById.get('n').kind).toBe('');
  });

  it('沒有 groups 欄位時也能建立', () => {
    const model = buildModel(makeData());
    expect(model.groups).toEqual([]);
    expect(model.childGroups.size).toBe(0);
  });

  it('建立 childGroups、childNodes、outEdges、inEdges 索引', () => {
    const model = buildModel(makeGrouped({ edges: [{ id: 'e1', source: 'core', target: 'a1' }] }));
    expect(model.childGroups.get('root')).toEqual(['zoneA', 'zoneB']);
    expect(model.childNodes.get('zoneA')).toEqual(['a1', 'a2']);
    expect(model.outEdges.get('core').map((e) => e.id)).toEqual(['edge:e1']);
    expect(model.inEdges.get('a1').map((e) => e.id)).toEqual(['edge:e1']);
    expect(model.inEdges.get('core')).toEqual([]);
  });
});

describe('initialExpanded', () => {
  it('沒寫 collapsed 時：葉群組收合、有子群組的展開', () => {
    const expanded = initialExpanded(buildModel(makeGrouped()));
    expect(sorted(expanded)).toEqual(['root']);
  });

  it('有寫 collapsed 時照寫的（葉群組可展開、非葉群組可收合）', () => {
    const data = makeGrouped();
    data.groups[0].collapsed = true; // root 有子群組，但明確要求收合
    data.groups[1].collapsed = false; // zoneA 是葉群組，但明確要求展開
    const expanded = initialExpanded(buildModel(data));
    expect(sorted(expanded)).toEqual(['zoneA']);
  });

  it('沒有群組時回傳空集合', () => {
    expect(initialExpanded(buildModel(makeData())).size).toBe(0);
  });
});

describe('ancestorsOf', () => {
  const model = buildModel(
    makeData({
      groups: [
        { id: 'site', label: 'Site' },
        { id: 'floor', label: 'Floor', parent: 'site' },
        { id: 'room', label: 'Room', parent: 'floor' },
      ],
      nodes: [
        { id: 'deep', label: 'Deep', group: 'room' },
        { id: 'top', label: 'Top' },
      ],
    }),
  );

  it('節點：由近到遠', () => {
    expect(ancestorsOf(model, 'deep')).toEqual(['room', 'floor', 'site']);
  });

  it('群組：由近到遠，不含自己', () => {
    expect(ancestorsOf(model, 'room')).toEqual(['floor', 'site']);
    expect(ancestorsOf(model, 'site')).toEqual([]);
  });

  it('不屬於任何群組的節點與不存在的 id 回傳空陣列', () => {
    expect(ancestorsOf(model, 'top')).toEqual([]);
    expect(ancestorsOf(model, 'nope')).toEqual([]);
  });
});

describe('project：全展開', () => {
  const data = makeGrouped({
    edges: [
      { id: 'e1', source: 'core', target: 'a1' },
      { id: 'e2', source: 'a1', target: 'a2' },
      { id: 'e3', source: 'a2', target: 'b1' },
    ],
  });
  const model = buildModel(data);
  const view = project(model, new Set(['root', 'zoneA', 'zoneB']));

  it('containers 是全部群組、collapsed 為空', () => {
    expect(ids(view.containers)).toEqual(['root', 'zoneA', 'zoneB']);
    expect(view.collapsed).toEqual([]);
  });

  it('nodes 與 edges 全部都在，沒有 metaEdges', () => {
    expect(ids(view.nodes)).toEqual(['a1', 'a2', 'b1', 'core']);
    expect(ids(view.edges)).toEqual(['edge:e1', 'edge:e2', 'edge:e3']);
    expect(view.metaEdges).toEqual([]);
  });

  it('container 與 node 帶有 parent', () => {
    expect(view.containers.find((c) => c.id === 'zoneA').parent).toBe('root');
    expect(view.nodes.find((n) => n.id === 'a1').parent).toBe('zoneA');
    expect(view.nodes.find((n) => n.id === 'core').parent).toBeNull();
  });

  it('repOfNode 每個節點都對應到自己', () => {
    for (const node of model.nodes) expect(view.repOfNode.get(node.id)).toBe(node.id);
  });
});

describe('project：收合葉群組', () => {
  const edges = [
    { id: 'e1', source: 'core', target: 'a1' },
    { id: 'e2', source: 'core', target: 'a2' },
    { id: 'e3', source: 'a1', target: 'a2' }, // 群組內部
    { id: 'e4', source: 'a2', target: 'core' }, // 反方向
    { id: 'e5', source: 'a1', target: 'b1' },
  ];
  const model = buildModel(makeGrouped({ edges }));
  const expanded = new Set(['root', 'zoneB']); // zoneA 收合
  const view = project(model, expanded);

  it('收合的群組出現在 collapsed，附 summary', () => {
    expect(ids(view.collapsed)).toEqual(['zoneA']);
    const zoneA = view.collapsed[0];
    expect(zoneA.parent).toBe('root');
    // a1 count 3 + a2 count 2
    expect(zoneA.summary).toEqual({ nodeCount: 2, deviceCount: 5 });
    expect(ids(view.containers)).toEqual(['root', 'zoneB']);
  });

  it('群組裡的節點不在 nodes，repOfNode 指向群組', () => {
    expect(ids(view.nodes)).toEqual(['b1', 'core']);
    expect(view.repOfNode.get('a1')).toBe('zoneA');
    expect(view.repOfNode.get('a2')).toBe('zoneA');
    expect(view.repOfNode.get('b1')).toBe('b1');
  });

  it('群組內部的連線消失', () => {
    const everywhere = [
      ...view.edges.map((e) => e.id),
      ...view.metaEdges.flatMap((m) => m.edges.map((e) => e.id)),
    ];
    expect(everywhere).not.toContain('edge:e3');
  });

  it('兩端都沒被改接的連線留在 edges，其餘變成 metaEdges', () => {
    expect(view.edges).toEqual([]);
    expect(view.metaEdges).toHaveLength(3);
  });

  it('跨出群組的連線改接到群組 id；同一對端點合併成一條 meta', () => {
    const meta = view.metaEdges.find((m) => m.source === 'core' && m.target === 'zoneA');
    expect(meta).toBeDefined();
    expect(meta.id).toBe(`${META_PREFIX}core>zoneA`);
    expect(meta.edges.map((e) => e.id)).toEqual(['edge:e1', 'edge:e2']);
  });

  it('兩個方向分開成兩條 meta', () => {
    const forward = view.metaEdges.find((m) => m.source === 'core' && m.target === 'zoneA');
    const backward = view.metaEdges.find((m) => m.source === 'zoneA' && m.target === 'core');
    expect(forward.edges).toHaveLength(2);
    expect(backward.edges.map((e) => e.id)).toEqual(['edge:e4']);
    expect(backward.id).toBe(`${META_PREFIX}zoneA>core`);
  });

  it('只有一端被改接時，另一端保持原 id', () => {
    const meta = view.metaEdges.find((m) => m.target === 'b1');
    expect(meta.source).toBe('zoneA');
    expect(meta.edges.map((e) => e.id)).toEqual(['edge:e5']);
  });

  it('只動到一端的單條連線，meta 仍包著原始連線', () => {
    const single = project(
      buildModel(makeGrouped({ edges: [{ id: 'x', source: 'core', target: 'a1' }] })),
      new Set(['root', 'zoneB']),
    );
    expect(single.metaEdges).toHaveLength(1);
    expect(single.metaEdges[0].edges).toHaveLength(1);
  });
});

describe('project：外層群組收合', () => {
  const model = buildModel(
    makeGrouped({
      edges: [
        { id: 'e1', source: 'core', target: 'a1' },
        { id: 'e2', source: 'a2', target: 'b1' },
      ],
    }),
  );

  it.each([
    ['內層群組標為展開', new Set(['zoneA', 'zoneB'])],
    ['內層群組也標為收合', new Set()],
  ])('root 收合、%s：只剩 root 一個收合方塊', (_name, expanded) => {
    const view = project(model, expanded);
    expect(view.containers).toEqual([]);
    expect(ids(view.collapsed)).toEqual(['root']);
    expect(view.collapsed[0].summary).toEqual({ nodeCount: 3, deviceCount: 6 });
    expect(ids(view.nodes)).toEqual(['core']);
    for (const nodeId of ['a1', 'a2', 'b1']) {
      expect(view.repOfNode.get(nodeId)).toBe('root');
    }
  });

  it('root 收合時，群組內部（跨子群組）的連線消失，外部連線接到 root', () => {
    const view = project(model, new Set());
    expect(view.metaEdges).toHaveLength(1);
    expect(view.metaEdges[0].source).toBe('core');
    expect(view.metaEdges[0].target).toBe('root');
    expect(view.edges).toEqual([]);
  });
});

describe('project：兩個收合群組之間', () => {
  it('meta 兩端都是群組 id', () => {
    const model = buildModel(
      makeGrouped({
        edges: [
          { id: 'e1', source: 'a1', target: 'b1' },
          { id: 'e2', source: 'a2', target: 'b1' },
        ],
      }),
    );
    const view = project(model, new Set(['root']));
    expect(ids(view.collapsed)).toEqual(['zoneA', 'zoneB']);
    expect(view.metaEdges).toHaveLength(1);
    expect(view.metaEdges[0].source).toBe('zoneA');
    expect(view.metaEdges[0].target).toBe('zoneB');
    expect(view.metaEdges[0].edges).toHaveLength(2);
  });
});

describe('project：meta 的 status 與 directed', () => {
  const metaOf = (edges) => {
    const model = buildModel(makeGrouped({ edges }));
    return project(model, new Set(['root', 'zoneB'])).metaEdges[0];
  };

  it('status 全部相同時沿用', () => {
    const meta = metaOf([
      { source: 'core', target: 'a1', status: 'inferred' },
      { source: 'core', target: 'a2', status: 'inferred' },
    ]);
    expect(meta.status).toBe('inferred');
  });

  it('status 預設值（verified）彼此相同也沿用', () => {
    const meta = metaOf([
      { source: 'core', target: 'a1' },
      { source: 'core', target: 'a2', status: 'verified' },
    ]);
    expect(meta.status).toBe('verified');
  });

  it('status 不同時為 mixed', () => {
    const meta = metaOf([
      { source: 'core', target: 'a1', status: 'verified' },
      { source: 'core', target: 'a2', status: 'missing' },
    ]);
    expect(meta.status).toBe('mixed');
  });

  it('directed 全部為 true 才是 true', () => {
    const all = metaOf([
      { source: 'core', target: 'a1', directed: true },
      { source: 'core', target: 'a2', directed: true },
    ]);
    expect(all.directed).toBe(true);

    const some = metaOf([
      { source: 'core', target: 'a1', directed: true },
      { source: 'core', target: 'a2', directed: false },
    ]);
    expect(some.directed).toBe(false);

    const none = metaOf([{ source: 'core', target: 'a1' }]);
    expect(none.directed).toBe(false);
  });

  it('service 圖的連線預設 directed，所以 meta 也是 true', () => {
    const model = buildModel(
      makeGrouped({
        meta: { title: 'S', kind: 'service' },
        edges: [{ source: 'core', target: 'a1' }],
      }),
    );
    const view = project(model, new Set(['root', 'zoneB']));
    expect(view.metaEdges[0].directed).toBe(true);
  });
});

describe('search', () => {
  const data = makeData({
    groups: [
      { id: 'grp-lobby', label: '大廳', kind: 'zone', attrs: { 樓層: 'F1' } },
      { id: 'grp-lab', label: 'Lab', attrs: { 備註: 'Quiet Room' } },
    ],
    nodes: [
      {
        id: 'core-sw',
        label: 'Core Switch',
        kind: 'router',
        attrs: { IP: ['192.0.2.10', '192.0.2.11'], Port: 8080, 備援: true, 空值: null },
      },
      {
        id: 'spot-a',
        label: 'A 區 感測器',
        kind: 'sensor',
        group: 'grp-lobby',
        count: 2,
        members: [
          { label: 'SP-A-001', attrs: { IP: '192.0.2.101', MAC: '00:00:5E:00:53:01' } },
          { label: 'SP-A-002', attrs: { 序號: 7788 } },
        ],
      },
      { id: 'edge-sw', label: 'Edge Switch' },
    ],
    edges: [
      {
        id: 'uplink',
        source: 'core-sw',
        target: 'edge-sw',
        kind: 'fiber',
        sourcePort: 'ge-0/0/1',
        targetPort: 'xe-1/0/9',
        speed: '40G',
        attrs: { 線號: 'CBL-0042' },
      },
      { source: 'edge-sw', target: 'spot-a' },
    ],
  });
  const model = buildModel(data);
  const find = (query) => search(model, query).hits;

  it('依 label 找得到節點', () => {
    const hits = find('Core Switch');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ type: 'node', id: 'core-sw', field: 'label' });
  });

  it('依 id 找得到', () => {
    expect(find('core-sw')[0]).toMatchObject({ type: 'node', id: 'core-sw', field: 'id' });
  });

  it('依 kind 找得到', () => {
    expect(find('router')[0]).toMatchObject({ type: 'node', id: 'core-sw', field: 'kind' });
  });

  it('依 attrs 的字串值、陣列值、數字值找得到', () => {
    expect(find('192.0.2.11')[0]).toMatchObject({ type: 'node', id: 'core-sw', field: 'IP' });
    expect(find('8080')[0]).toMatchObject({ type: 'node', id: 'core-sw', field: 'Port' });
    expect(find('true')[0]).toMatchObject({ type: 'node', id: 'core-sw', field: '備援' });
  });

  it('null 的 attrs 值不會被當成字串 "null" 搜到', () => {
    expect(find('null')).toEqual([]);
  });

  it('不分大小寫', () => {
    expect(find('CORE SWITCH')).toHaveLength(1);
    expect(find('core switch')).toHaveLength(1);
    expect(find('quiet room')[0]).toMatchObject({ type: 'group', id: 'grp-lab' });
  });

  it('空字串、只有空白、undefined 回傳空', () => {
    for (const query of ['', '   ', '\t\n', undefined, null]) {
      expect(search(model, query)).toEqual({ hits: [], truncated: false });
    }
  });

  it('查詢字串前後的空白會被忽略', () => {
    expect(find('  Core Switch  ')).toHaveLength(1);
  });

  it('找不到時回傳空 hits', () => {
    expect(search(model, 'zzz-not-exist')).toEqual({ hits: [], truncated: false });
  });

  it('member 的 label 命中：type 為 member、id 為聚合節點 id、memberIndex 正確', () => {
    const hits = find('SP-A-002');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      type: 'member',
      id: 'spot-a',
      memberIndex: 1,
      field: 'label',
    });
    expect(hits[0].label).toContain('SP-A-002');
    expect(hits[0].label).toContain('A 區 感測器');
  });

  it('member 的 attrs 命中（字串值與數字值）', () => {
    const byIp = find('192.0.2.101');
    expect(byIp).toHaveLength(1);
    expect(byIp[0]).toMatchObject({ type: 'member', id: 'spot-a', memberIndex: 0, field: 'IP' });

    const byNumber = find('7788');
    expect(byNumber[0]).toMatchObject({
      type: 'member',
      id: 'spot-a',
      memberIndex: 1,
      field: '序號',
    });
  });

  it('同一個聚合節點與其成員可以各自命中', () => {
    const hits = find('spot');
    const types = hits.map((h) => h.type);
    expect(types).toContain('node');
    expect(hits.filter((h) => h.type === 'node' && h.id === 'spot-a')).toHaveLength(1);
  });

  it('群組找得到（label、kind、attrs）', () => {
    expect(find('大廳')[0]).toMatchObject({ type: 'group', id: 'grp-lobby', field: 'label' });
    expect(find('zone')[0]).toMatchObject({ type: 'group', id: 'grp-lobby', field: 'kind' });
    expect(find('F1')[0]).toMatchObject({ type: 'group', id: 'grp-lobby', field: '樓層' });
  });

  it('連線找得到（埠、速率、kind、id、attrs），id 帶 edge: 前綴', () => {
    expect(find('ge-0/0/1')[0]).toMatchObject({
      type: 'edge',
      id: 'edge:uplink',
      field: 'sourcePort',
    });
    expect(find('xe-1/0/9')[0]).toMatchObject({ type: 'edge', field: 'targetPort' });
    expect(find('40g')[0]).toMatchObject({ type: 'edge', field: 'speed' });
    expect(find('fiber')[0]).toMatchObject({ type: 'edge', field: 'kind' });
    expect(find('uplink')[0]).toMatchObject({ type: 'edge', field: 'id' });
    expect(find('CBL-0042')[0]).toMatchObject({ type: 'edge', field: '線號' });
  });

  it('連線 hit 的 label 為「來源 — 目標」', () => {
    expect(find('40G')[0].label).toBe('Core Switch — Edge Switch');
  });

  it('沒寫 id 的連線不會被自動編號（#1）搜到', () => {
    expect(find('#1')).toEqual([]);
  });

  it('搜尋不受群組收合影響（搜的是完整資料）', () => {
    expect(find('SP-A-001')).toHaveLength(1);
  });

  describe('SEARCH_LIMIT', () => {
    const manyNodes = (n) =>
      buildModel(
        makeData({
          nodes: Array.from({ length: n }, (_, i) => ({ id: `n${i}`, label: `match ${i}` })),
        }),
      );

    it('SEARCH_LIMIT 為 200', () => {
      expect(SEARCH_LIMIT).toBe(200);
    });

    it('超過上限時 truncated 為 true，hits 長度等於 SEARCH_LIMIT', () => {
      const result = search(manyNodes(SEARCH_LIMIT + 50), 'match');
      expect(result.truncated).toBe(true);
      expect(result.hits).toHaveLength(SEARCH_LIMIT);
    });

    it('剛好等於上限時不算 truncated', () => {
      const result = search(manyNodes(SEARCH_LIMIT), 'match');
      expect(result.truncated).toBe(false);
      expect(result.hits).toHaveLength(SEARCH_LIMIT);
    });

    it('只多一筆也算 truncated', () => {
      const result = search(manyNodes(SEARCH_LIMIT + 1), 'match');
      expect(result.truncated).toBe(true);
      expect(result.hits).toHaveLength(SEARCH_LIMIT);
    });
  });
});

describe('tracePaths', () => {
  it('鏈狀 a→b→c→d：對 b 的上下游', () => {
    const model = buildModel(
      makeGraph(
        ['a', 'b', 'c', 'd'],
        [
          ['a', 'b'],
          ['b', 'c'],
          ['c', 'd'],
        ],
      ),
    );
    const result = tracePaths(model, 'b');
    expect(sorted(result.upstreamNodes)).toEqual(['a']);
    expect(sorted(result.upstreamEdges)).toEqual(['edge:e1']);
    expect(sorted(result.downstreamNodes)).toEqual(['c', 'd']);
    expect(sorted(result.downstreamEdges)).toEqual(['edge:e2', 'edge:e3']);
  });

  it('鏈的兩端：起點沒有上游、終點沒有下游', () => {
    const model = buildModel(
      makeGraph(
        ['a', 'b', 'c'],
        [
          ['a', 'b'],
          ['b', 'c'],
        ],
      ),
    );
    const head = tracePaths(model, 'a');
    expect(head.upstreamNodes.size).toBe(0);
    expect(head.upstreamEdges.size).toBe(0);
    expect(sorted(head.downstreamNodes)).toEqual(['b', 'c']);

    const tail = tracePaths(model, 'c');
    expect(sorted(tail.upstreamNodes)).toEqual(['a', 'b']);
    expect(tail.downstreamNodes.size).toBe(0);
  });

  it('分岔的樹：只走自己這一支，不會走到兄弟分支', () => {
    //     a
    //    / \
    //   b   c
    //  / \
    // d   e
    const model = buildModel(
      makeGraph(
        ['a', 'b', 'c', 'd', 'e'],
        [
          ['a', 'b'],
          ['a', 'c'],
          ['b', 'd'],
          ['b', 'e'],
        ],
      ),
    );
    const atB = tracePaths(model, 'b');
    expect(sorted(atB.upstreamNodes)).toEqual(['a']);
    expect(sorted(atB.upstreamEdges)).toEqual(['edge:e1']);
    expect(sorted(atB.downstreamNodes)).toEqual(['d', 'e']);
    expect(sorted(atB.downstreamEdges)).toEqual(['edge:e3', 'edge:e4']);

    const atA = tracePaths(model, 'a');
    expect(sorted(atA.downstreamNodes)).toEqual(['b', 'c', 'd', 'e']);
    expect(atA.downstreamEdges.size).toBe(4);

    const atD = tracePaths(model, 'd');
    expect(sorted(atD.upstreamNodes)).toEqual(['a', 'b']);
    expect(sorted(atD.upstreamEdges)).toEqual(['edge:e1', 'edge:e3']);
  });

  it('菱形（多條路徑匯合）：節點與連線不重複', () => {
    const model = buildModel(
      makeGraph(
        ['a', 'b', 'c', 'd'],
        [
          ['a', 'b'],
          ['a', 'c'],
          ['b', 'd'],
          ['c', 'd'],
        ],
      ),
    );
    const result = tracePaths(model, 'a');
    expect(sorted(result.downstreamNodes)).toEqual(['b', 'c', 'd']);
    expect(result.downstreamEdges.size).toBe(4);
  });

  it('有環（a→b→c→a）不會無限迴圈，且結果正確', () => {
    const model = buildModel(
      makeGraph(
        ['a', 'b', 'c'],
        [
          ['a', 'b'],
          ['b', 'c'],
          ['c', 'a'],
        ],
      ),
    );
    const result = tracePaths(model, 'b');
    // 上游：b ← a ← c ← b；下游：b → c → a → b。起點本身不算
    expect(sorted(result.upstreamNodes)).toEqual(['a', 'c']);
    expect(sorted(result.downstreamNodes)).toEqual(['a', 'c']);
    expect(sorted(result.upstreamEdges)).toEqual(['edge:e1', 'edge:e2', 'edge:e3']);
    expect(sorted(result.downstreamEdges)).toEqual(['edge:e1', 'edge:e2', 'edge:e3']);
  });

  it('自我連線不會無限迴圈', () => {
    const model = buildModel(makeGraph(['a'], [['a', 'a']]));
    const result = tracePaths(model, 'a');
    expect(result.upstreamNodes.size).toBe(0);
    expect(result.downstreamNodes.size).toBe(0);
    expect(sorted(result.downstreamEdges)).toEqual(['edge:e1']);
  });

  it('孤立節點回傳四個空集合', () => {
    const model = buildModel(makeGraph(['a', 'b', 'lonely'], [['a', 'b']]));
    const result = tracePaths(model, 'lonely');
    expect(result.upstreamNodes.size).toBe(0);
    expect(result.upstreamEdges.size).toBe(0);
    expect(result.downstreamNodes.size).toBe(0);
    expect(result.downstreamEdges.size).toBe(0);
  });

  it('沒寫 id 的連線以 edge:#N 出現在結果裡', () => {
    const model = buildModel(
      makeData({
        nodes: [
          { id: 'a', label: 'A' },
          { id: 'b', label: 'B' },
        ],
        edges: [{ source: 'a', target: 'b' }],
      }),
    );
    expect(sorted(tracePaths(model, 'a').downstreamEdges)).toEqual(['edge:#1']);
  });
});

describe('tracePathsForGroup', () => {
  // a → b → c → d，其中 b、c 在群組 g 裡
  const data = makeGraph(
    ['a', 'b', 'c', 'd'],
    [
      ['a', 'b'],
      ['b', 'c'],
      ['c', 'd'],
    ],
  );
  data.groups = [{ id: 'g', label: 'G' }];
  data.nodes[1].group = 'g';
  data.nodes[2].group = 'g';
  const model = buildModel(data);

  it('群組內節點的上下游聯集，且不含群組自己裡面的節點', () => {
    const result = tracePathsForGroup(model, 'g');
    expect(sorted(result.upstreamNodes)).toEqual(['a']);
    expect(sorted(result.downstreamNodes)).toEqual(['d']);
  });

  it('連線包含進出群組的那幾條', () => {
    const result = tracePathsForGroup(model, 'g');
    expect(result.upstreamEdges.has('edge:e1')).toBe(true);
    expect(result.downstreamEdges.has('edge:e3')).toBe(true);
  });

  it('群組內多個節點各有不同上游時取聯集', () => {
    const forked = makeGraph(
      ['x', 'y', 'm1', 'm2', 'z'],
      [
        ['x', 'm1'],
        ['y', 'm2'],
        ['m1', 'z'],
      ],
    );
    forked.groups = [{ id: 'g', label: 'G' }];
    forked.nodes[2].group = 'g';
    forked.nodes[3].group = 'g';
    const result = tracePathsForGroup(buildModel(forked), 'g');
    expect(sorted(result.upstreamNodes)).toEqual(['x', 'y']);
    expect(sorted(result.downstreamNodes)).toEqual(['z']);
  });

  it('包含子群組裡的節點', () => {
    const nested = makeGraph(
      ['up', 'inner', 'down'],
      [
        ['up', 'inner'],
        ['inner', 'down'],
      ],
    );
    nested.groups = [
      { id: 'outer', label: 'Outer' },
      { id: 'sub', label: 'Sub', parent: 'outer' },
    ];
    nested.nodes[1].group = 'sub';
    const result = tracePathsForGroup(buildModel(nested), 'outer');
    expect(sorted(result.upstreamNodes)).toEqual(['up']);
    expect(sorted(result.downstreamNodes)).toEqual(['down']);
  });

  it('空群組回傳四個空集合', () => {
    const emptyData = makeGraph(['a'], []);
    emptyData.groups = [{ id: 'empty', label: 'Empty' }];
    const result = tracePathsForGroup(buildModel(emptyData), 'empty');
    for (const key of Object.keys(result)) expect(result[key].size).toBe(0);
  });
});

describe('手動微調排版', () => {
  const { readOffsets, effectiveOffset, buildExport } = require('../src/lib/model');

  /** root ⊃ zone ⊃ n1；n2 不在任何群組 */
  function makeNested(overrides = {}) {
    return makeData({
      groups: [
        { id: 'root', label: 'Root' },
        { id: 'zone', label: 'Zone', parent: 'root' },
      ],
      nodes: [
        { id: 'n1', label: 'N1', group: 'zone' },
        { id: 'n2', label: 'N2' },
      ],
      edges: [{ source: 'n1', target: 'n2' }],
      ...overrides,
    });
  }

  describe('readOffsets', () => {
    it('沒有 layout 時是空的', () => {
      expect(readOffsets(buildModel(makeNested()), undefined).size).toBe(0);
    });

    it('丟掉找不到的 id 與位移為 0 的項目', () => {
      const layout = {
        offsets: { n1: { dx: 5, dy: 0 }, gone: { dx: 9, dy: 9 }, n2: { dx: 0, dy: 0 } },
      };
      const offsets = readOffsets(buildModel(makeNested()), layout);
      expect([...offsets.entries()]).toEqual([['n1', { dx: 5, dy: 0 }]]);
    });
  });

  describe('effectiveOffset', () => {
    const model = buildModel(makeNested());
    const offsets = new Map([
      ['root', { dx: 100, dy: 0 }],
      ['zone', { dx: 0, dy: 20 }],
      ['n1', { dx: 3, dy: 4 }],
    ]);

    it('節點：自己加上所有上層群組', () => {
      expect(effectiveOffset(model, offsets, 'n1')).toEqual({ dx: 103, dy: 24 });
    });

    it('群組：自己加上層', () => {
      expect(effectiveOffset(model, offsets, 'zone')).toEqual({ dx: 100, dy: 20 });
    });

    it('沒有位移的是 0', () => {
      expect(effectiveOffset(model, offsets, 'n2')).toEqual({ dx: 0, dy: 0 });
    });
  });

  describe('buildExport', () => {
    it('有位移：加上 layout、版本升到 1.1、其餘原封不動，也不改動原始資料', () => {
      const data = makeNested();
      const before = JSON.stringify(data);
      const result = buildExport(
        data,
        new Map([
          ['n2', { dx: 1, dy: 2 }],
          ['n1', { dx: 3, dy: 4 }],
        ]),
      );
      expect(JSON.stringify(data)).toBe(before);
      expect(result.schemaVersion).toBe('1.1');
      expect(result.layout).toEqual({ offsets: { n1: { dx: 3, dy: 4 }, n2: { dx: 1, dy: 2 } } });
      expect(Object.keys(result.layout.offsets)).toEqual(['n1', 'n2']);
      expect(result.nodes).toBe(data.nodes);
      expect(Object.keys(result).slice(0, 4)).toEqual(Object.keys(data).slice(0, 4));
    });

    it('沒有位移：不寫 layout，版本維持原樣', () => {
      const data = makeNested({ layout: { offsets: { n1: { dx: 3, dy: 4 } } } });
      const result = buildExport(data, new Map());
      expect(result.schemaVersion).toBe('1.0');
      expect('layout' in result).toBe(false);
    });

    it('位移為 0 的項目不匯出', () => {
      const result = buildExport(makeNested(), new Map([['n1', { dx: 0, dy: 0 }]]));
      expect('layout' in result).toBe(false);
    });

    it('版本已經比 1.1 新時不降版', () => {
      const result = buildExport(
        makeNested({ schemaVersion: '1.3' }),
        new Map([['n1', { dx: 1, dy: 0 }]]),
      );
      expect(result.schemaVersion).toBe('1.3');
    });

    it('匯出的結果通過檢查', () => {
      const schema = require('../schema/topology.schema.json');
      const { validateTopology } = require('../src/lib/validate');
      const result = buildExport(makeNested(), new Map([['zone', { dx: -7, dy: 12 }]]));
      expect(validateTopology(result, schema)).toEqual({ ok: true, errors: [], warnings: [] });
    });
  });
});
