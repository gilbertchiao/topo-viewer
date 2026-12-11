'use strict';

const schema = require('../schema/topology.schema.json');
const { validateTopology, formatIssues } = require('../src/lib/validate');

/** 回傳一份最小的合法資料，可用 overrides 覆蓋最外層欄位。 */
function makeData(overrides = {}) {
  return {
    schemaVersion: '1.0',
    meta: { title: '測試圖', kind: 'network' },
    nodes: [],
    edges: [],
    ...overrides,
  };
}

/** 兩個節點加一條連線的合法資料，方便改其中一處。 */
function makeLinked(overrides = {}) {
  return makeData({
    nodes: [
      { id: 'n1', label: 'N1' },
      { id: 'n2', label: 'N2' },
    ],
    edges: [{ source: 'n1', target: 'n2' }],
    ...overrides,
  });
}

const validate = (data) => validateTopology(data, schema);
const pathsOf = (result) => result.errors.map((e) => e.path);

describe('validateTopology：合法資料', () => {
  it('最小合法資料通過', () => {
    const result = validate(makeData());
    expect(result).toEqual({ ok: true, errors: [], warnings: [] });
  });

  it('含全部選填欄位的資料通過', () => {
    const data = {
      $schema: '../schema/topology.schema.json',
      schemaVersion: '1.0',
      meta: {
        title: '完整範例',
        site: '範例場站',
        kind: 'service',
        updated: '2026-12-05',
        note: '備註',
      },
      groups: [
        {
          id: 'site',
          label: '場站',
          parent: null,
          kind: 'site',
          collapsed: false,
          attrs: { 地址: '虛構路 1 號', 樓層: [1, 2], 啟用: true, 備註: null },
          links: [{ label: '文件', url: 'https://example.com/doc' }],
        },
        { id: 'room', label: '機房', parent: 'site' },
      ],
      nodes: [
        {
          id: 'sw1',
          label: 'SW1',
          kind: 'switch',
          group: 'room',
          status: 'inferred',
          count: 3,
          members: [
            { label: 'm1', status: 'missing', attrs: { IP: '192.0.2.1' } },
            { label: 'm2', attrs: { IP: ['192.0.2.2', '192.0.2.3'] } },
          ],
          attrs: { IP: '192.0.2.10' },
          links: [{ label: '管理', url: 'http://192.0.2.10/' }],
        },
        { id: 'sw2', label: 'SW2', group: null },
      ],
      edges: [
        {
          id: 'e1',
          source: 'sw1',
          target: 'sw2',
          sourcePort: 'ge-0/0/1',
          targetPort: 'ge-0/0/2',
          kind: 'fiber',
          speed: '10G',
          directed: true,
          status: 'verified',
          label: '上行',
          attrs: { VLAN: [10, 20] },
        },
      ],
    };
    const result = validate(data);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it('自我連線（source === target）通過', () => {
    const data = makeData({
      nodes: [{ id: 'n1', label: 'N1' }],
      edges: [{ source: 'n1', target: 'n1' }],
    });
    expect(validate(data).ok).toBe(true);
  });
});

describe('validateTopology：schemaVersion', () => {
  // 資料其他地方故意放錯，確認版本錯誤時只回報版本那一條
  const withOtherErrors = (version) => {
    const data = makeData({ nodes: 'not-an-array', extra: 1 });
    if (version === undefined) delete data.schemaVersion;
    else data.schemaVersion = version;
    return data;
  };

  it.each([
    ['缺少', undefined],
    ['數字 1', 1],
    ['字串 "1"', '1'],
    ['字串 "v1"', 'v1'],
    ['主版號 2（"2.0"）', '2.0'],
    ['主版號 0（"0.9"）', '0.9'],
  ])('%s：ok=false 且只回報一條 schemaVersion 錯誤', (_name, version) => {
    const result = validate(withOtherErrors(version));
    expect(result.ok).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].path).toBe('schemaVersion');
  });

  it('主版號較新與較舊時，訊息給出不同的建議', () => {
    expect(validate(makeData({ schemaVersion: '2.0' })).errors[0].message).toContain('較新版');
    expect(validate(makeData({ schemaVersion: '0.9' })).errors[0].message).toContain('新版格式');
  });

  it('"1.3" 通過，但有一條 warning', () => {
    const result = validate(makeData({ schemaVersion: '1.3' }));
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].path).toBe('schemaVersion');
  });

  it('"1.0" 沒有 warning', () => {
    expect(validate(makeData({ schemaVersion: '1.0' })).warnings).toEqual([]);
  });

  it('次版號較新時，其他錯誤照常回報，warning 仍保留', () => {
    const result = validate(makeData({ schemaVersion: '1.5', extra: 1 }));
    expect(result.ok).toBe(false);
    expect(pathsOf(result)).toEqual(['extra']);
    expect(result.warnings).toHaveLength(1);
  });
});

describe('validateTopology：最外層型別', () => {
  it.each([
    ['陣列', []],
    ['null', null],
    ['字串', 'hello'],
    ['數字', 42],
  ])('最外層是%s時被擋', (_name, value) => {
    const result = validate(value);
    expect(result.ok).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].path).toBe('(最外層)');
  });
});

describe('validateTopology：缺少必填欄位', () => {
  it.each([
    ['meta', (d) => delete d.meta, 'meta'],
    ['nodes', (d) => delete d.nodes, 'nodes'],
    ['edges', (d) => delete d.edges, 'edges'],
    ['meta.title', (d) => delete d.meta.title, 'meta.title'],
    ['meta.kind', (d) => delete d.meta.kind, 'meta.kind'],
    ['node.id', (d) => delete d.nodes[0].id, 'nodes[0].id'],
    ['node.label', (d) => delete d.nodes[0].label, 'nodes[0].label'],
    ['edge.source', (d) => delete d.edges[0].source, 'edges[0].source'],
    ['edge.target', (d) => delete d.edges[0].target, 'edges[0].target'],
    ['group.label', (d) => delete d.groups[0].label, 'groups[0].label'],
    ['member.label', (d) => delete d.nodes[0].members[0].label, 'nodes[0].members[0].label'],
  ])('缺 %s', (_name, mutate, expectedPath) => {
    const data = makeLinked({ groups: [{ id: 'g1', label: 'G1' }] });
    data.nodes[0].members = [{ label: 'm1' }];
    mutate(data);
    const result = validate(data);
    expect(result.ok).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].path).toBe(expectedPath);
    expect(result.errors[0].message).toContain('缺少必填欄位');
  });
});

describe('validateTopology：不認得的欄位', () => {
  it.each([
    ['最外層', (d) => (d.foo = 1), 'foo'],
    ['meta', (d) => (d.meta.foo = 1), 'meta.foo'],
    ['node', (d) => (d.nodes[0].foo = 1), 'nodes[0].foo'],
    ['edge', (d) => (d.edges[0].foo = 1), 'edges[0].foo'],
    ['group', (d) => (d.groups[0].foo = 1), 'groups[0].foo'],
    ['member', (d) => (d.nodes[0].members[0].foo = 1), 'nodes[0].members[0].foo'],
    ['node link', (d) => (d.nodes[0].links[0].foo = 1), 'nodes[0].links[0].foo'],
    ['group link', (d) => (d.groups[0].links[0].foo = 1), 'groups[0].links[0].foo'],
  ])('%s 多了未定義欄位會被擋', (_name, mutate, expectedPath) => {
    const data = makeLinked({
      groups: [{ id: 'g1', label: 'G1', links: [{ label: 'L', url: 'https://example.com' }] }],
    });
    data.nodes[0].members = [{ label: 'm1' }];
    data.nodes[0].links = [{ label: 'L', url: 'https://example.com' }];
    mutate(data);
    const result = validate(data);
    expect(result.ok).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].path).toBe(expectedPath);
    expect(result.errors[0].message).toContain('不認得的欄位');
  });

  it('attrs 內可以放任意 key', () => {
    const data = makeLinked();
    data.nodes[0].attrs = { 任意欄位: 'x', foo: 'y' };
    expect(validate(data).ok).toBe(true);
  });
});

describe('validateTopology：enum', () => {
  it.each([
    ['meta.kind', (d) => (d.meta.kind = 'bogus'), 'meta.kind'],
    ['node.status', (d) => (d.nodes[0].status = 'unknown'), 'nodes[0].status'],
    ['edge.status', (d) => (d.edges[0].status = 'unknown'), 'edges[0].status'],
    [
      'member.status',
      (d) => (d.nodes[0].members[0].status = 'unknown'),
      'nodes[0].members[0].status',
    ],
  ])('%s 非法值被擋', (_name, mutate, expectedPath) => {
    const data = makeLinked();
    data.nodes[0].members = [{ label: 'm1' }];
    mutate(data);
    const result = validate(data);
    expect(result.ok).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].path).toBe(expectedPath);
    expect(result.errors[0].message).toContain('不在允許範圍內');
  });

  it('合法的 status 都通過', () => {
    for (const status of ['verified', 'inferred', 'missing']) {
      const data = makeLinked();
      data.nodes[0].status = status;
      data.edges[0].status = status;
      expect(validate(data).ok).toBe(true);
    }
  });
});

describe('validateTopology：型別錯誤', () => {
  it.each([
    ['count 為 0', 0],
    ['count 為 1.5', 1.5],
    ['count 為字串', '3'],
    ['count 為負數', -2],
  ])('%s被擋', (_name, count) => {
    const data = makeLinked();
    data.nodes[0].count = count;
    const result = validate(data);
    expect(result.ok).toBe(false);
    expect(pathsOf(result)).toEqual(['nodes[0].count']);
  });

  it('label 為數字被擋', () => {
    const data = makeLinked();
    data.nodes[0].label = 123;
    const result = validate(data);
    expect(pathsOf(result)).toEqual(['nodes[0].label']);
    expect(result.errors[0].message).toContain('型別錯誤');
  });

  it('label 為空字串被擋', () => {
    const data = makeLinked();
    data.nodes[0].label = '';
    const result = validate(data);
    expect(pathsOf(result)).toEqual(['nodes[0].label']);
  });

  it('directed 為字串被擋', () => {
    const data = makeLinked();
    data.edges[0].directed = 'true';
    expect(pathsOf(validate(data))).toEqual(['edges[0].directed']);
  });

  it('groups 不是陣列被擋', () => {
    const result = validate(makeData({ groups: {} }));
    expect(result.ok).toBe(false);
    expect(pathsOf(result)).toEqual(['groups']);
  });

  it('group.parent 為 null 或省略都通過，為數字被擋', () => {
    expect(validate(makeData({ groups: [{ id: 'g', label: 'G', parent: null }] })).ok).toBe(true);
    const result = validate(makeData({ groups: [{ id: 'g', label: 'G', parent: 5 }] }));
    expect(pathsOf(result)).toEqual(['groups[0].parent']);
  });
});

describe('validateTopology：attrs', () => {
  const withAttrs = (attrs) => {
    const data = makeLinked();
    data.nodes[0].attrs = attrs;
    return data;
  };

  it('純量與純量陣列通過', () => {
    const result = validate(
      withAttrs({ s: 'x', n: 1, b: false, z: null, arr: ['a', 1, true, null], empty: [] }),
    );
    expect(result.ok).toBe(true);
  });

  it('物件值被擋，path 指到該 key', () => {
    const result = validate(withAttrs({ x: { y: 1 } }));
    expect(result.ok).toBe(false);
    expect(pathsOf(result)).toEqual(['nodes[0].attrs.x']);
  });

  it('巢狀陣列被擋', () => {
    expect(pathsOf(validate(withAttrs({ x: [[1]] })))).toEqual(['nodes[0].attrs.x']);
  });

  it('陣列裡放物件被擋', () => {
    expect(pathsOf(validate(withAttrs({ x: [{ a: 1 }] })))).toEqual(['nodes[0].attrs.x']);
  });

  it('key 含空白時，path 用方括號加 JSON 字串', () => {
    const result = validate(withAttrs({ '管理 IP': { a: 1 } }));
    expect(pathsOf(result)).toEqual(['nodes[0].attrs["管理 IP"]']);
  });

  it('key 含點號時，path 用方括號加 JSON 字串', () => {
    const result = validate(withAttrs({ 'a.b': { a: 1 } }));
    expect(pathsOf(result)).toEqual(['nodes[0].attrs["a.b"]']);
  });

  it('key 含雙引號時會被跳脫', () => {
    const result = validate(withAttrs({ 'a"b': { a: 1 } }));
    expect(pathsOf(result)).toEqual(['nodes[0].attrs["a\\"b"]']);
  });

  it('member 與 edge 的 attrs 同樣會檢查', () => {
    const data = makeLinked();
    data.nodes[0].members = [{ label: 'm', attrs: { x: {} } }];
    data.edges[0].attrs = { y: [[]] };
    expect(pathsOf(validate(data)).sort()).toEqual(
      ['edges[0].attrs.y', 'nodes[0].members[0].attrs.x'].sort(),
    );
  });
});

describe('validateTopology：格式規則', () => {
  it.each([['javascript:alert(1)'], ['ftp://192.0.2.1/file'], ['//example.com'], ['example.com']])(
    'links.url 為 %s 被擋',
    (url) => {
      const data = makeLinked();
      data.nodes[0].links = [{ label: 'L', url }];
      const result = validate(data);
      expect(result.ok).toBe(false);
      expect(pathsOf(result)).toEqual(['nodes[0].links[0].url']);
    },
  );

  it('links.url 為 http 與 https 通過', () => {
    const data = makeLinked();
    data.nodes[0].links = [
      { label: 'A', url: 'http://192.0.2.1/' },
      { label: 'B', url: 'https://192.0.2.1/' },
    ];
    expect(validate(data).ok).toBe(true);
  });

  it('node.id 含空白被擋', () => {
    const data = makeLinked();
    data.nodes[0].id = 'n 1';
    const result = validate(data);
    expect(result.ok).toBe(false);
    expect(pathsOf(result)).toContain('nodes[0].id');
  });

  it('group.id 與 edge.id 含空白被擋', () => {
    const data = makeLinked({ groups: [{ id: 'g 1', label: 'G' }] });
    data.edges[0].id = 'e\t1';
    expect(pathsOf(validate(data)).sort()).toEqual(['edges[0].id', 'groups[0].id']);
  });

  it('id 為空字串被擋', () => {
    const data = makeLinked();
    data.nodes[0].id = '';
    expect(pathsOf(validate(data))).toContain('nodes[0].id');
  });

  it.each([['2026/12/05'], ['2026-1-5'], ['20261205'], ['2026-12-05T00:00:00']])(
    'meta.updated 為 %s 被擋',
    (updated) => {
      const data = makeData();
      data.meta.updated = updated;
      const result = validate(data);
      expect(result.ok).toBe(false);
      expect(pathsOf(result)).toEqual(['meta.updated']);
    },
  );

  it('meta.updated 為 YYYY-MM-DD 通過', () => {
    const data = makeData();
    data.meta.updated = '2026-12-05';
    expect(validate(data).ok).toBe(true);
  });
});

describe('validateTopology：語意規則', () => {
  describe('id 唯一', () => {
    it('群組與節點 id 重複', () => {
      const data = makeData({
        groups: [{ id: 'dup', label: 'G' }],
        nodes: [{ id: 'dup', label: 'N' }],
      });
      const result = validate(data);
      expect(result.ok).toBe(false);
      expect(pathsOf(result)).toEqual(['nodes[0].id']);
      expect(result.errors[0].message).toContain('groups[0].id');
    });

    it('群組 id 重複', () => {
      const data = makeData({
        groups: [
          { id: 'g', label: 'G1' },
          { id: 'g', label: 'G2' },
        ],
      });
      expect(pathsOf(validate(data))).toEqual(['groups[1].id']);
    });

    it('節點 id 重複', () => {
      const data = makeData({
        nodes: [
          { id: 'n', label: 'A' },
          { id: 'n', label: 'B' },
        ],
      });
      const result = validate(data);
      expect(pathsOf(result)).toEqual(['nodes[1].id']);
      expect(result.errors[0].message).toContain('nodes[0].id');
    });

    it('edge id 重複', () => {
      const data = makeLinked({
        edges: [
          { id: 'e', source: 'n1', target: 'n2' },
          { id: 'e', source: 'n2', target: 'n1' },
        ],
      });
      expect(pathsOf(validate(data))).toEqual(['edges[1].id']);
    });

    it('edge id 可以和節點 id 相同；沒寫 id 的連線不互相衝突', () => {
      const data = makeLinked({
        edges: [
          { id: 'n1', source: 'n1', target: 'n2' },
          { source: 'n2', target: 'n1' },
          { source: 'n2', target: 'n1' },
        ],
      });
      expect(validate(data).ok).toBe(true);
    });
  });

  describe('群組的 parent', () => {
    it('parent 不存在', () => {
      const data = makeData({ groups: [{ id: 'g', label: 'G', parent: 'nope' }] });
      expect(pathsOf(validate(data))).toEqual(['groups[0].parent']);
    });

    it('parent 指向自己', () => {
      const data = makeData({ groups: [{ id: 'g', label: 'G', parent: 'g' }] });
      const result = validate(data);
      expect(pathsOf(result)).toEqual(['groups[0].parent']);
      expect(result.errors[0].message).toContain('自己');
    });

    it('parent 指向節點 id 也算找不到群組', () => {
      const data = makeData({
        groups: [{ id: 'g', label: 'G', parent: 'n' }],
        nodes: [{ id: 'n', label: 'N' }],
      });
      expect(pathsOf(validate(data))).toEqual(['groups[0].parent']);
    });

    it('兩個群組的環只回報一次', () => {
      const data = makeData({
        groups: [
          { id: 'a', label: 'A', parent: 'b' },
          { id: 'b', label: 'B', parent: 'a' },
        ],
      });
      const result = validate(data);
      expect(result.ok).toBe(false);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].message).toContain('繞成一圈');
    });

    it('三個群組的環只回報一次', () => {
      const data = makeData({
        groups: [
          { id: 'a', label: 'A', parent: 'b' },
          { id: 'b', label: 'B', parent: 'c' },
          { id: 'c', label: 'C', parent: 'a' },
        ],
      });
      const result = validate(data);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0].message).toContain('繞成一圈');
    });

    it('掛在環外的群組不會多報錯誤', () => {
      const data = makeData({
        groups: [
          { id: 'a', label: 'A', parent: 'b' },
          { id: 'b', label: 'B', parent: 'a' },
          { id: 'tail', label: 'T', parent: 'a' },
        ],
      });
      expect(validate(data).errors).toHaveLength(1);
    });

    it('兩個獨立的環各回報一次', () => {
      const data = makeData({
        groups: [
          { id: 'a', label: 'A', parent: 'b' },
          { id: 'b', label: 'B', parent: 'a' },
          { id: 'c', label: 'C', parent: 'd' },
          { id: 'd', label: 'D', parent: 'c' },
        ],
      });
      expect(validate(data).errors).toHaveLength(2);
    });

    it('正常的多層巢狀通過', () => {
      const data = makeData({
        groups: [
          { id: 'a', label: 'A' },
          { id: 'b', label: 'B', parent: 'a' },
          { id: 'c', label: 'C', parent: 'b' },
        ],
      });
      expect(validate(data).ok).toBe(true);
    });
  });

  describe('參照', () => {
    it('node.group 不存在', () => {
      const data = makeData({ nodes: [{ id: 'n', label: 'N', group: 'nope' }] });
      expect(pathsOf(validate(data))).toEqual(['nodes[0].group']);
    });

    it('edge.source 不存在', () => {
      const data = makeLinked({ edges: [{ source: 'nope', target: 'n2' }] });
      const result = validate(data);
      expect(pathsOf(result)).toEqual(['edges[0].source']);
      expect(result.errors[0].message).toContain('找不到節點');
    });

    it('edge.target 不存在', () => {
      const data = makeLinked({ edges: [{ source: 'n1', target: 'nope' }] });
      expect(pathsOf(validate(data))).toEqual(['edges[0].target']);
    });

    it('edge 端點是群組 id 時，訊息要提到是群組', () => {
      const data = makeLinked({
        groups: [{ id: 'g1', label: 'G1' }],
        edges: [{ source: 'g1', target: 'n2' }],
      });
      const result = validate(data);
      expect(pathsOf(result)).toEqual(['edges[0].source']);
      expect(result.errors[0].message).toContain('群組');
      expect(result.errors[0].message).not.toContain('找不到節點');
    });

    it('兩端都錯時回報兩條', () => {
      const data = makeLinked({ edges: [{ source: 'x', target: 'y' }] });
      expect(pathsOf(validate(data))).toEqual(['edges[0].source', 'edges[0].target']);
    });
  });

  describe('members 與 count', () => {
    const withMembers = (count, memberCount) => {
      const node = {
        id: 'n',
        label: 'N',
        members: Array.from({ length: memberCount }, (_, i) => ({ label: `m${i}` })),
      };
      if (count !== undefined) node.count = count;
      return makeData({ nodes: [node] });
    };

    it('members 筆數超過 count 被擋', () => {
      const result = validate(withMembers(2, 3));
      expect(result.ok).toBe(false);
      expect(pathsOf(result)).toEqual(['nodes[0].members']);
    });

    it('members 筆數等於 count 通過', () => {
      expect(validate(withMembers(3, 3)).ok).toBe(true);
    });

    it('members 筆數小於 count 通過', () => {
      expect(validate(withMembers(10, 2)).ok).toBe(true);
    });

    it('沒寫 count 時 members 不會被擋', () => {
      expect(validate(withMembers(undefined, 5)).ok).toBe(true);
    });
  });

  it('結構有錯時不跑語意檢查，也不會丟例外', () => {
    const data = makeData({
      // 結構錯：nodes[0] 缺 label、edges[0] 是 null
      // 語意錯：id 重複、group 不存在
      nodes: [
        { id: 'dup', group: 'nope' },
        { id: 'dup', label: 'D' },
      ],
      edges: [null],
    });
    let result;
    expect(() => {
      result = validate(data);
    }).not.toThrow();
    expect(result.ok).toBe(false);
    expect(pathsOf(result)).toEqual(['nodes[0].label', 'edges[0]']);
    expect(result.errors.some((e) => e.message.includes('重複'))).toBe(false);
  });
});

describe('validateTopology：schema 含未實作的 keyword', () => {
  it('最外層加 maxLength 會丟 Error', () => {
    const cloned = JSON.parse(JSON.stringify(schema));
    cloned.maxLength = 10;
    expect(() => validateTopology(makeData(), cloned)).toThrow(/maxLength/);
  });

  it('巢狀欄位加 maxLength 會丟 Error', () => {
    const cloned = JSON.parse(JSON.stringify(schema));
    cloned.properties.meta.properties.title.maxLength = 10;
    expect(() => validateTopology(makeData(), cloned)).toThrow(/maxLength/);
  });

  it('$defs 內加 oneOf 會丟 Error', () => {
    const cloned = JSON.parse(JSON.stringify(schema));
    cloned.$defs.scalar.oneOf = [];
    const data = makeLinked();
    data.nodes[0].attrs = { x: 1 };
    expect(() => validateTopology(data, cloned)).toThrow(/oneOf/);
  });
});

describe('formatIssues', () => {
  it('排成「位置：原因」的純文字', () => {
    const lines = formatIssues([{ path: 'nodes[0].label', message: '缺少必填欄位' }]);
    expect(lines).toEqual(['nodes[0].label：缺少必填欄位']);
  });
});

describe('validateTopology：layout（排版調整）', () => {
  it('合法的 offsets 通過，沒有 warning', () => {
    const result = validate(
      makeLinked({ schemaVersion: '1.1', layout: { offsets: { n1: { dx: 10, dy: -5 } } } }),
    );
    expect(result).toEqual({ ok: true, errors: [], warnings: [] });
  });

  it('可以指向群組', () => {
    const result = validate(
      makeLinked({
        schemaVersion: '1.1',
        groups: [{ id: 'g1', label: 'G1' }],
        layout: { offsets: { g1: { dx: 0, dy: 30 } } },
      }),
    );
    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it('找不到的 id 只警告，不擋載入', () => {
    const result = validate(
      makeLinked({
        schemaVersion: '1.1',
        layout: { offsets: { n1: { dx: 1, dy: 1 }, gone: { dx: 1, dy: 1 } } },
      }),
    );
    expect(result.ok).toBe(true);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].path).toBe('layout.offsets');
    expect(result.warnings[0].message).toContain('"gone"');
  });

  it('位移必須是整數，且 dx、dy 都要有', () => {
    const result = validate(
      makeLinked({ layout: { offsets: { n1: { dx: 1.5, dy: 0 }, n2: { dx: 1 } } } }),
    );
    expect(result.ok).toBe(false);
    expect(pathsOf(result)).toEqual(
      expect.arrayContaining(['layout.offsets.n1.dx', 'layout.offsets.n2.dy']),
    );
  });

  it('layout 底下不接受沒定義的欄位', () => {
    const result = validate(makeLinked({ layout: { positions: {} } }));
    expect(result.ok).toBe(false);
  });
});
