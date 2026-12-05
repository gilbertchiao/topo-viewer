'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { main, embedInto } = require('../scripts/embed.src.js');

const VIEWER =
  '<html><body><script id="topo-data" type="application/json">null</script><script>var x = 1;</script></body></html>';

function makeData(overrides) {
  return {
    schemaVersion: '1.0',
    meta: { title: '測試', kind: 'network' },
    nodes: [{ id: 'a', label: 'A' }],
    edges: [],
    ...overrides,
  };
}

/** 從內嵌後的 HTML 取回資料，模擬瀏覽器讀 script 標籤的 textContent。 */
function extract(html) {
  const match = /<script id="topo-data" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  return JSON.parse(match[1]);
}

describe('embedInto', () => {
  it('把資料寫進資料標籤，讀回來與原資料相同', () => {
    const data = makeData();
    expect(extract(embedInto(VIEWER, data))).toEqual(data);
  });

  it('資料裡的 </script> 與 <!-- 不會破壞 HTML', () => {
    const data = makeData({
      meta: { title: '</script><script>alert(1)</script><!--', kind: 'network' },
    });
    const html = embedInto(VIEWER, data);
    expect(html.match(/<\/script>/g)).toHaveLength(2); // 仍然只有原本的兩個結束標籤
    expect(html).not.toContain('<!--');
    expect(extract(html)).toEqual(data);
  });

  it('資料裡的 $& 等字樣原樣保留', () => {
    const data = makeData({ meta: { title: "價格 $& $1 $' $`", kind: 'network' } });
    expect(extract(embedInto(VIEWER, data)).meta.title).toBe("價格 $& $1 $' $`");
  });

  it('可以對已內嵌過的檔案再內嵌一次（取代舊資料）', () => {
    const first = embedInto(VIEWER, makeData());
    const second = makeData({ meta: { title: '第二版', kind: 'service' } });
    expect(extract(embedInto(first, second))).toEqual(second);
  });

  it('不是 viewer.html 時丟出說明清楚的錯誤', () => {
    expect(() => embedInto('<html></html>', makeData())).toThrow(/topo-data/);
  });
});

describe('main（命令列）', () => {
  let dir;
  let output;
  const io = {
    log: (line) => output.push(String(line)),
    error: (line) => output.push(String(line)),
  };
  const write = (name, content) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
    return file;
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'topo-embed-'));
    output = [];
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('--check 對合法資料回傳 0', () => {
    expect(main(['--check', write('ok.json', makeData())], io)).toBe(0);
    expect(output.join('\n')).toMatch(/通過/);
  });

  it('--check 對不合法資料回傳 1，並指出欄位', () => {
    const file = write('bad.json', makeData({ nodes: [{ id: 'a', label: 'A', status: 'x' }] }));
    expect(main(['--check', file], io)).toBe(1);
    expect(output.join('\n')).toMatch(/nodes\[0\]\.status/);
  });

  it('--check 對壞掉的 JSON 回傳 1', () => {
    expect(main(['--check', write('broken.json', '{ "a": ')], io)).toBe(1);
    expect(output.join('\n')).toMatch(/不是合法的 JSON/);
  });

  it('--check 接受帶 BOM 的檔案', () => {
    const file = write('bom.json', String.fromCharCode(0xfeff) + JSON.stringify(makeData()));
    expect(main(['--check', file], io)).toBe(0);
  });

  it('內嵌成功時寫出檔案並回傳 0', () => {
    const viewer = write('viewer.html', VIEWER);
    const data = write('site.json', makeData());
    const out = path.join(dir, 'out.html');
    expect(main([data, '--viewer', viewer, '-o', out], io)).toBe(0);
    expect(extract(fs.readFileSync(out, 'utf8'))).toEqual(makeData());
  });

  it('資料不合法時不產生檔案，回傳 1', () => {
    const viewer = write('viewer.html', VIEWER);
    const data = write('site.json', makeData({ edges: [{ source: 'a', target: 'nope' }] }));
    const out = path.join(dir, 'out.html');
    expect(main([data, '--viewer', viewer, '-o', out], io)).toBe(1);
    expect(fs.existsSync(out)).toBe(false);
  });

  it('輸出檔與 viewer.html 相同時拒絕執行，回傳 2', () => {
    const viewer = write('viewer.html', VIEWER);
    const data = write('site.json', makeData());
    expect(main([data, '--viewer', viewer, '-o', viewer], io)).toBe(2);
    expect(fs.readFileSync(viewer, 'utf8')).toBe(VIEWER);
  });

  it('找不到檔案或選項錯誤時回傳 2', () => {
    expect(main([], io)).toBe(2);
    expect(main(['--nope'], io)).toBe(2);
    expect(main(['--check', path.join(dir, 'missing.json')], io)).toBe(2);
    expect(
      main([write('site.json', makeData()), '--viewer', path.join(dir, 'none.html')], io),
    ).toBe(2);
  });
});

describe('範例資料', () => {
  it.each(['network-sample.json', 'service-sample.json'])('%s 通過檢查', (name) => {
    expect(
      main(['--check', path.join(__dirname, '..', 'examples', name)], { log() {}, error() {} }),
    ).toBe(0);
  });
});
