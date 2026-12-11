'use strict';

/**
 * 拓樸資料檢查器。
 *
 * 檢查分三層，檢視器與 embed 腳本共用同一份程式：
 *   1. schemaVersion：版本不支援時只回報這一條，避免後面一堆誤導的錯誤。
 *   2. JSON Schema：直接解讀 schema/topology.schema.json（不是另外手寫一份規則），
 *      所以 schema 檔改了，這裡的行為就跟著改。
 *   3. 語意規則：JSON Schema 表達不了的部分（id 唯一、參照存在、群組不可循環…）。
 *
 * 這裡只實作 schema 檔用到的 keyword；schema 若用了沒實作的 keyword 會直接丟錯，
 * 不會默默略過。
 */

const SUPPORTED_MAJOR = 1;
const KNOWN_MINOR = 1;

const SUPPORTED_KEYWORDS = new Set([
  '$schema',
  '$id',
  '$ref',
  '$defs',
  'title',
  'description',
  'default',
  'type',
  'required',
  'properties',
  'additionalProperties',
  'items',
  'enum',
  'pattern',
  'minLength',
  'minimum',
  'anyOf',
]);

const TYPE_LABEL = {
  string: '字串',
  number: '數字',
  integer: '整數',
  boolean: '布林值',
  null: 'null',
  object: '物件',
  array: '陣列',
};

function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function matchesType(value, type) {
  const actual = typeOf(value);
  if (type === 'integer') return actual === 'number' && Number.isInteger(value);
  if (type === 'number') return actual === 'number' && Number.isFinite(value);
  return actual === type;
}

/** 把路徑片段接成 nodes[3].attrs.ip 這種好讀的形式。 */
function joinPath(base, key) {
  if (typeof key === 'number') return `${base}[${key}]`;
  if (/^[A-Za-z_$][\w$]*$/.test(key)) return base ? `${base}.${key}` : key;
  return `${base}[${JSON.stringify(key)}]`;
}

function resolveRef(rootSchema, ref) {
  if (!ref.startsWith('#/')) {
    throw new Error(`schema 使用了不支援的 $ref：${ref}`);
  }
  let current = rootSchema;
  for (const part of ref.slice(2).split('/')) {
    current = current == null ? undefined : current[part];
  }
  if (current === undefined) {
    throw new Error(`schema 的 $ref 找不到目標：${ref}`);
  }
  return current;
}

/**
 * 依 schema 檢查 value，把錯誤推進 errors。
 * @param {*} value 待檢查的值
 * @param {object} schema 目前這一層的 schema
 * @param {string} path 目前位置（給錯誤訊息用）
 * @param {object} rootSchema 最外層 schema（解析 $ref 用）
 * @param {Array<{path:string,message:string}>} errors
 */
function checkSchema(value, schema, path, rootSchema, errors) {
  for (const keyword of Object.keys(schema)) {
    if (!SUPPORTED_KEYWORDS.has(keyword)) {
      throw new Error(`schema 使用了檢查器尚未實作的 keyword：${keyword}`);
    }
  }

  if (schema.$ref) {
    checkSchema(value, resolveRef(rootSchema, schema.$ref), path, rootSchema, errors);
  }

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => matchesType(value, type))) {
      const expected = types.map((type) => TYPE_LABEL[type] || type).join('或');
      errors.push({
        path,
        message: `型別錯誤：應為${expected}，實際是${TYPE_LABEL[typeOf(value)] || typeOf(value)}`,
      });
      return; // 型別就不對，後面的檢查沒有意義
    }
  }

  if (schema.enum !== undefined && !schema.enum.includes(value)) {
    errors.push({
      path,
      message: `值 ${JSON.stringify(value)} 不在允許範圍內，可用的值：${schema.enum.join('、')}`,
    });
  }

  if (schema.anyOf !== undefined) {
    const passed = schema.anyOf.some((sub) => {
      const subErrors = [];
      checkSchema(value, sub, path, rootSchema, subErrors);
      return subErrors.length === 0;
    });
    if (!passed) {
      errors.push({
        path,
        message: '值的型別不符：只能是字串、數字、布林值、null，或由這些組成的陣列',
      });
    }
  }

  const actual = typeOf(value);

  if (actual === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push({ path, message: '不可為空字串' });
    } else if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) {
      const hint = schema.description ? `（${schema.description}）` : '';
      errors.push({
        path,
        message: `值 ${JSON.stringify(value)} 格式不符，需符合 ${schema.pattern}${hint}`,
      });
    }
  }

  if (actual === 'number' && schema.minimum !== undefined && value < schema.minimum) {
    errors.push({ path, message: `數值 ${value} 太小，最小為 ${schema.minimum}` });
  }

  if (actual === 'array' && schema.items !== undefined) {
    value.forEach((item, index) => {
      checkSchema(item, schema.items, joinPath(path, index), rootSchema, errors);
    });
  }

  if (actual === 'object') {
    const properties = schema.properties || {};
    for (const key of schema.required || []) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) {
        errors.push({ path: joinPath(path, key), message: '缺少必填欄位' });
      }
    }
    for (const key of Object.keys(value)) {
      const childPath = joinPath(path, key);
      if (Object.prototype.hasOwnProperty.call(properties, key)) {
        checkSchema(value[key], properties[key], childPath, rootSchema, errors);
      } else if (schema.additionalProperties === false) {
        const allowed = Object.keys(properties).filter((name) => name !== '$schema');
        errors.push({
          path: childPath,
          message: `不認得的欄位（可能拼錯）。這一層可用的欄位：${allowed.join('、')}`,
        });
      } else if (typeOf(schema.additionalProperties) === 'object') {
        checkSchema(value[key], schema.additionalProperties, childPath, rootSchema, errors);
      }
    }
  }
}

/**
 * 檢查 schemaVersion。
 * @returns {{error: ?{path:string,message:string}, warning: ?{path:string,message:string}}}
 */
function checkVersion(data) {
  const path = 'schemaVersion';
  if (!Object.prototype.hasOwnProperty.call(data, 'schemaVersion')) {
    return {
      error: { path, message: `缺少必填欄位（目前應填 "${SUPPORTED_MAJOR}.${KNOWN_MINOR}"）` },
      warning: null,
    };
  }
  const version = data.schemaVersion;
  const match = typeof version === 'string' ? /^([0-9]+)\.([0-9]+)$/.exec(version) : null;
  if (!match) {
    return {
      error: {
        path,
        message: `值 ${JSON.stringify(version)} 格式不符，需為 "主版號.次版號" 的字串，例如 "1.0"`,
      },
      warning: null,
    };
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (major !== SUPPORTED_MAJOR) {
    return {
      error: {
        path,
        message:
          `不支援的資料格式版本 ${version}：這個檢視器只支援 ${SUPPORTED_MAJOR}.x。` +
          (major > SUPPORTED_MAJOR ? '請改用較新版的檢視器。' : '請把資料轉成新版格式。'),
      },
      warning: null,
    };
  }
  if (minor > KNOWN_MINOR) {
    return {
      error: null,
      warning: {
        path,
        message: `資料格式版本 ${version} 比檢視器認得的 ${SUPPORTED_MAJOR}.${KNOWN_MINOR} 新，較新的欄位可能無法顯示或被判為錯誤`,
      },
    };
  }
  return { error: null, warning: null };
}

/** JSON Schema 表達不了的規則。呼叫前資料必須已通過 schema 檢查。 */
function checkSemantics(data, errors, warnings) {
  const groups = data.groups || [];
  const groupIds = new Set();
  const nodeIds = new Set();
  const seen = new Map(); // id → 第一次出現的位置

  groups.forEach((group, index) => {
    const path = `groups[${index}].id`;
    if (seen.has(group.id)) {
      errors.push({ path, message: `id "${group.id}" 重複，已用於 ${seen.get(group.id)}` });
    } else {
      seen.set(group.id, path);
    }
    groupIds.add(group.id);
  });

  data.nodes.forEach((node, index) => {
    const path = `nodes[${index}].id`;
    if (seen.has(node.id)) {
      errors.push({
        path,
        message: `id "${node.id}" 重複，已用於 ${seen.get(node.id)}（群組與節點共用同一個 id 空間）`,
      });
    } else {
      seen.set(node.id, path);
    }
    nodeIds.add(node.id);
  });

  // 群組的 parent 必須存在，且不可繞成一圈
  const parentOf = new Map();
  groups.forEach((group, index) => {
    if (group.parent == null) return;
    const path = `groups[${index}].parent`;
    if (group.parent === group.id) {
      errors.push({ path, message: '群組不可以把自己當成上層群組' });
    } else if (!groupIds.has(group.parent)) {
      errors.push({ path, message: `找不到上層群組 "${group.parent}"` });
    } else {
      parentOf.set(group.id, group.parent);
    }
  });
  const reportedCycle = new Set();
  groups.forEach((group, index) => {
    const trail = [group.id];
    let current = parentOf.get(group.id);
    while (current !== undefined) {
      if (current === group.id) {
        if (!trail.some((id) => reportedCycle.has(id))) {
          errors.push({
            path: `groups[${index}].parent`,
            message: `群組的上下層關係繞成一圈：${trail.concat(group.id).join(' → ')}`,
          });
        }
        trail.forEach((id) => reportedCycle.add(id));
        break;
      }
      if (trail.includes(current)) break; // 走進別人的圈，由那一圈自己回報
      trail.push(current);
      current = parentOf.get(current);
    }
  });

  data.nodes.forEach((node, index) => {
    if (node.group != null && !groupIds.has(node.group)) {
      errors.push({ path: `nodes[${index}].group`, message: `找不到群組 "${node.group}"` });
    }
    if (node.members && node.count !== undefined && node.members.length > node.count) {
      errors.push({
        path: `nodes[${index}].members`,
        message: `members 有 ${node.members.length} 筆，超過 count 的 ${node.count}`,
      });
    }
  });

  const edgeIds = new Map();
  data.edges.forEach((edge, index) => {
    if (edge.id !== undefined) {
      const path = `edges[${index}].id`;
      if (edgeIds.has(edge.id)) {
        errors.push({ path, message: `id "${edge.id}" 重複，已用於 ${edgeIds.get(edge.id)}` });
      } else {
        edgeIds.set(edge.id, path);
      }
    }
    for (const end of ['source', 'target']) {
      const id = edge[end];
      if (nodeIds.has(id)) continue;
      const path = `edges[${index}].${end}`;
      if (groupIds.has(id)) {
        errors.push({ path, message: `"${id}" 是群組，連線的兩端只能是節點` });
      } else {
        errors.push({ path, message: `找不到節點 "${id}"` });
      }
    }
  });

  // 排版調整指到不存在的 id：只警告。手動刪掉節點後，整份資料不該因此載不進來。
  const offsets = (data.layout && data.layout.offsets) || {};
  const unknown = Object.keys(offsets).filter((id) => !groupIds.has(id) && !nodeIds.has(id));
  if (unknown.length > 0) {
    const shown = unknown
      .slice(0, 5)
      .map((id) => `"${id}"`)
      .join('、');
    warnings.push({
      path: 'layout.offsets',
      message:
        `排版調整裡有 ${unknown.length} 個 id 找不到對應的節點或群組（${shown}` +
        `${unknown.length > 5 ? '…' : ''}），這些調整已略過`,
    });
  }
}

/**
 * 檢查一份拓樸資料。
 * @param {*} data 已 JSON.parse 的資料
 * @param {object} schema topology.schema.json 的內容
 * @returns {{ok:boolean, errors:Array<{path:string,message:string}>, warnings:Array<{path:string,message:string}>}}
 */
function validateTopology(data, schema) {
  const errors = [];
  const warnings = [];

  if (typeOf(data) !== 'object') {
    errors.push({
      path: '(最外層)',
      message: `最外層必須是物件，實際是${TYPE_LABEL[typeOf(data)] || typeOf(data)}`,
    });
    return { ok: false, errors, warnings };
  }

  const version = checkVersion(data);
  if (version.error) {
    return { ok: false, errors: [version.error], warnings };
  }
  if (version.warning) warnings.push(version.warning);

  checkSchema(data, schema, '', schema, errors);
  // 結構正確才檢查語意，否則語意檢查會被壞掉的結構拖著丟例外
  if (errors.length === 0) {
    checkSemantics(data, errors, warnings);
  }
  return { ok: errors.length === 0, errors, warnings };
}

/** 把檢查結果排成純文字（給 CLI 與錯誤畫面用）。 */
function formatIssues(issues) {
  return issues.map((issue) => `${issue.path}：${issue.message}`);
}

module.exports = { validateTopology, formatIssues, SUPPORTED_MAJOR, KNOWN_MINOR };
