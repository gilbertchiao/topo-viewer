#!/usr/bin/env node
'use strict';

/**
 * 把拓樸 JSON 內嵌進 viewer.html，產生可以單獨傳閱的 HTML；也可以只檢查資料。
 * 零相依，只需要 Node.js。
 *
 * 用法：
 *   node embed.js 資料.json                      產生「資料.html」
 *   node embed.js 資料.json -o 輸出.html          指定輸出檔
 *   node embed.js 資料.json --viewer viewer.html  指定 viewer.html 的位置
 *   node embed.js --check 資料.json [更多.json]   只檢查，不產生檔案
 */

const fs = require('fs');
const path = require('path');

/*__BUNDLE_START__*/
// 開發時直接讀原始檔；建置後這一段會換成內嵌的 schema 與檢查器
const TOPO_VIEWER_VERSION = require('../package.json').version;
const TOPO_SCHEMA = require('../schema/topology.schema.json');
const TopoValidate = require('../src/lib/validate.js');
/*__BUNDLE_END__*/

const DATA_TAG = /(<script id="topo-data" type="application\/json">)([\s\S]*?)(<\/script>)/g;

const USAGE = `topo-viewer embed ${TOPO_VIEWER_VERSION}

用法：
  node embed.js <資料.json> [-o <輸出.html>] [--viewer <viewer.html>]
  node embed.js --check <資料.json> [<更多.json> ...]

選項：
  -o, --output <檔案>   輸出的 HTML（預設：與資料同名、副檔名改成 .html，放在目前目錄）
  --viewer <檔案>       viewer.html 的位置（預設：和這支腳本同一個目錄）
  --check               只檢查資料格式，不產生檔案
  -h, --help            顯示這份說明
  -v, --version         顯示版本

結束代碼：0 成功；1 資料未通過檢查；2 用法或檔案錯誤`;

class UsageError extends Error {}

/**
 * 讀取並檢查一份資料檔。
 * @returns {{data: ?object, result: {ok:boolean, errors:Array, warnings:Array}}}
 */
function checkFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new UsageError(`讀不到資料檔 ${file}：${error.message}`);
  }
  let data;
  try {
    data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (error) {
    return {
      data: null,
      result: {
        ok: false,
        errors: [{ path: '(JSON)', message: `不是合法的 JSON：${error.message}` }],
        warnings: [],
      },
    };
  }
  return { data, result: TopoValidate.validateTopology(data, TOPO_SCHEMA) };
}

/** 印出檢查結果，回傳是否通過。 */
function report(file, result, log) {
  for (const line of TopoValidate.formatIssues(result.warnings)) {
    log(`[警告] ${file}  ${line}`);
  }
  if (result.ok) return true;
  log(`[錯誤] ${file} 有 ${result.errors.length} 個問題：`);
  for (const line of TopoValidate.formatIssues(result.errors)) {
    log(`  ${line}`);
  }
  return false;
}

/**
 * 把資料寫進 viewer.html 的資料標籤。
 * @param {string} viewerHtml viewer.html 的內容
 * @param {object} data 已通過檢查的資料
 * @returns {string} 內嵌後的 HTML
 */
function embedInto(viewerHtml, data) {
  const matches = viewerHtml.match(DATA_TAG);
  if (!matches || matches.length !== 1) {
    throw new UsageError(
      `這不像是 topo-viewer 的 viewer.html：應該恰有一個 <script id="topo-data"> 標籤，實際找到 ${matches ? matches.length : 0} 個`,
    );
  }
  // 資料會放進 <script> 標籤裡，小於符號一律轉成 unicode 跳脫字元，內容裡就不可能出現 </script> 或 <!--
  const json = JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .split(String.fromCharCode(0x2028))
    .join('\\u2028')
    .split(String.fromCharCode(0x2029))
    .join('\\u2029');
  // 用函式當 replacement：資料裡若有 $& 這類字樣，才不會被 replace 當成特殊符號
  return viewerHtml.replace(DATA_TAG, (match, open, old, close) => open + json + close);
}

function parseArgs(argv) {
  const options = {
    check: false,
    help: false,
    version: false,
    output: null,
    viewer: null,
    files: [],
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const needValue = () => {
      index += 1;
      if (index >= argv.length) throw new UsageError(`選項 ${arg} 後面要接檔案路徑`);
      return argv[index];
    };
    if (arg === '--check') options.check = true;
    else if (arg === '-h' || arg === '--help') options.help = true;
    else if (arg === '-v' || arg === '--version') options.version = true;
    else if (arg === '-o' || arg === '--output') options.output = needValue();
    else if (arg === '--viewer') options.viewer = needValue();
    else if (arg.startsWith('-')) throw new UsageError(`不認得的選項：${arg}`);
    else options.files.push(arg);
  }
  return options;
}

/**
 * @param {string[]} argv 命令列參數（不含 node 與腳本名）
 * @param {{log?:Function, error?:Function}} io 輸出函式（測試時可替換）
 * @returns {number} 結束代碼
 */
function main(argv, io) {
  const log = (io && io.log) || console.log;
  const logError = (io && io.error) || console.error;
  try {
    const options = parseArgs(argv);
    if (options.help) {
      log(USAGE);
      return 0;
    }
    if (options.version) {
      log(TOPO_VIEWER_VERSION);
      return 0;
    }
    if (options.files.length === 0) {
      throw new UsageError('請指定資料檔。加 --help 看用法。');
    }

    if (options.check) {
      let allOk = true;
      for (const file of options.files) {
        const { data, result } = checkFile(file);
        if (report(file, result, logError)) {
          log(
            `[通過] ${file}（${(data.groups || []).length} 個群組、${data.nodes.length} 個節點、${data.edges.length} 條連線）`,
          );
        } else {
          allOk = false;
        }
      }
      return allOk ? 0 : 1;
    }

    if (options.files.length > 1) {
      throw new UsageError('內嵌一次只能處理一份資料檔（--check 才能一次給多份）。');
    }
    const dataFile = options.files[0];
    const viewerFile = path.resolve(options.viewer || path.join(__dirname, 'viewer.html'));
    const outputFile = path.resolve(
      options.output || `${path.basename(dataFile, path.extname(dataFile))}.html`,
    );
    if (outputFile === viewerFile || outputFile === path.resolve(dataFile)) {
      throw new UsageError(`輸出檔不可以和 viewer.html 或資料檔是同一個檔案：${outputFile}`);
    }

    let viewerHtml;
    try {
      viewerHtml = fs.readFileSync(viewerFile, 'utf8');
    } catch (error) {
      throw new UsageError(
        `讀不到 viewer.html（${viewerFile}）：${error.message}\n請把 viewer.html 放在 embed.js 旁邊，或用 --viewer 指定位置。`,
      );
    }

    const { data, result } = checkFile(dataFile);
    if (!report(dataFile, result, logError)) {
      logError('資料未通過檢查，沒有產生檔案。');
      return 1;
    }

    const html = embedInto(viewerHtml, data);
    try {
      fs.writeFileSync(outputFile, html);
    } catch (error) {
      throw new UsageError(`寫不進輸出檔 ${outputFile}：${error.message}`);
    }
    log(`已產生 ${outputFile}（${(Buffer.byteLength(html) / 1024).toFixed(0)} KB）`);
    log('這個檔案內含完整的拓樸資料，傳閱時請當成機敏文件處理。');
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      logError(`錯誤：${error.message}`);
      return 2;
    }
    logError(`未預期的錯誤：${error.stack || error}`);
    return 2;
  }
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
} else {
  module.exports = { main, embedInto, checkFile, parseArgs };
}
