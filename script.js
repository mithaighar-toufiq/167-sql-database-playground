'use strict';
/* #167 SQL Database Playground — Advanced.
   A real mini SQL engine: tokenizer + recursive-descent parser + executor.
   Learning subset; unsupported features raise clear errors (see README). */
var LS_KEY = 'tousi167_state_v1';

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function uid() { return 'q' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function SqlError(msg) { this.message = msg; this.name = 'SqlError'; }
SqlError.prototype = Object.create(Error.prototype);

/* ================= Tokenizer ================= */
function tokenize(sql) {
  var tokens = [], i = 0, n = sql.length;
  while (i < n) {
    var c = sql[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '-' && sql[i + 1] === '-') { while (i < n && sql[i] !== '\n') i++; continue; }
    if (c === '/' && sql[i + 1] === '*') {
      var end = sql.indexOf('*/', i + 2);
      if (end < 0) throw new SqlError('Unterminated /* comment.');
      i = end + 2; continue;
    }
    if (c === "'") {
      var j = i + 1, val = '';
      while (j < n) {
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") { val += "'"; j += 2; continue; }
          break;
        }
        val += sql[j]; j++;
      }
      if (j >= n) throw new SqlError("Unterminated string literal starting at position " + (i + 1) + ". Use single quotes, escape a quote by doubling it ('').");
      tokens.push({ type: 'string', value: val, pos: i });
      i = j + 1; continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(sql[i + 1] || ''))) {
      var num = '';
      while (i < n && /[0-9.]/.test(sql[i])) { num += sql[i]; i++; }
      if ((num.match(/\./g) || []).length > 1) throw new SqlError('Invalid number: ' + num);
      tokens.push({ type: 'number', value: parseFloat(num), pos: i });
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      var word = '';
      while (i < n && /[A-Za-z0-9_]/.test(sql[i])) { word += sql[i]; i++; }
      tokens.push({ type: 'word', value: word, upper: word.toUpperCase(), pos: i });
      continue;
    }
    var two = sql.slice(i, i + 2);
    if (['<=', '>=', '!=', '<>'].indexOf(two) >= 0) { tokens.push({ type: 'op', value: two === '<>' ? '!=' : two, pos: i }); i += 2; continue; }
    if ('=<>+-*/(),.;'.indexOf(c) >= 0) { tokens.push({ type: 'op', value: c, pos: i }); i++; continue; }
    throw new SqlError("Unexpected character '" + c + "' at position " + (i + 1) + '.');
  }
  tokens.push({ type: 'eof', value: '', pos: n });
  return tokens;
}
function splitStatements(sql) {
  /* Split on semicolons outside string literals/comments. */
  var out = [], cur = '', i = 0, n = sql.length;
  while (i < n) {
    var c = sql[i];
    if (c === "'") {
      cur += c; i++;
      while (i < n) {
        cur += sql[i];
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") { cur += sql[i + 1]; i += 2; continue; }
          i++; break;
        }
        i++;
      }
      continue;
    }
    if (c === ';') { if (cur.trim()) out.push(cur.trim()); cur = ''; i++; continue; }
    cur += c; i++;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/* ================= Parser ================= */
var RESERVED = {};
('SELECT FROM WHERE ORDER BY LIMIT OFFSET GROUP HAVING JOIN LEFT INNER OUTER ON AS AND OR NOT NULL IS IN LIKE BETWEEN DISTINCT INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE DROP ALTER ADD COLUMN PRIMARY KEY IF EXISTS SHOW DESCRIBE ASC DESC TRUE FALSE').split(' ')
  .forEach(function (w) { RESERVED[w] = 1; });
var AGGREGATES = { COUNT: 1, SUM: 1, AVG: 1, MIN: 1, MAX: 1 };

function Parser(tokens) { this.toks = tokens; this.i = 0; }
Parser.prototype.peek = function () { return this.toks[this.i]; };
Parser.prototype.next = function () { return this.toks[this.i++]; };
Parser.prototype.isKw = function (kw) { var t = this.peek(); return t.type === 'word' && t.upper === kw; };
Parser.prototype.matchKw = function (kw) { if (this.isKw(kw)) { this.i++; return true; } return false; };
Parser.prototype.expectKw = function (kw) {
  if (!this.matchKw(kw)) throw new SqlError('Expected ' + kw + ' but found ' + this.describe() + '.');
};
Parser.prototype.isOp = function (op) { var t = this.peek(); return t.type === 'op' && t.value === op; };
Parser.prototype.matchOp = function (op) { if (this.isOp(op)) { this.i++; return true; } return false; };
Parser.prototype.expectOp = function (op) {
  if (!this.matchOp(op)) throw new SqlError("Expected '" + op + "' but found " + this.describe() + '.');
};
Parser.prototype.describe = function () {
  var t = this.peek();
  return t.type === 'eof' ? 'end of statement' : "'" + t.value + "'";
};
Parser.prototype.ident = function (what) {
  var t = this.peek();
  if (t.type !== 'word' || RESERVED[t.upper]) {
    throw new SqlError('Expected ' + (what || 'a name') + ' but found ' + this.describe() + '.');
  }
  this.i++;
  return t.value;
};
Parser.prototype.expectEnd = function () {
  if (this.peek().type !== 'eof') throw new SqlError('Unexpected ' + this.describe() + ' after end of statement.');
};

/* Expression grammar: OR > AND > NOT > comparison > additive > term > unary > primary */
Parser.prototype.parseExpr = function () { return this.parseOr(); };
Parser.prototype.parseOr = function () {
  var left = this.parseAnd();
  while (this.matchKw('OR')) left = { kind: 'or', left: left, right: this.parseAnd() };
  return left;
};
Parser.prototype.parseAnd = function () {
  var left = this.parseNot();
  while (this.matchKw('AND')) left = { kind: 'and', left: left, right: this.parseNot() };
  return left;
};
Parser.prototype.parseNot = function () {
  if (this.matchKw('NOT')) return { kind: 'not', expr: this.parseNot() };
  return this.parseComparison();
};
Parser.prototype.parseComparison = function () {
  var left = this.parseAdditive();
  var negated = false;
  if (this.isKw('NOT')) {
    var save = this.i;
    this.i++;
    if (this.isKw('IN') || this.isKw('LIKE') || this.isKw('BETWEEN')) negated = true;
    else this.i = save;
  }
  if (this.matchKw('IS')) {
    var notNull = this.matchKw('NOT');
    this.expectKw('NULL');
    return { kind: 'isnull', expr: left, negated: notNull };
  }
  if (this.matchKw('IN')) {
    this.expectOp('(');
    if (this.isKw('SELECT')) throw new SqlError('Subqueries are not supported in this playground. Use IN with a literal list, e.g. IN (1, 2, 3).');
    var items = [];
    if (!this.isOp(')')) {
      do { items.push(this.parseAdditive()); } while (this.matchOp(','));
    }
    this.expectOp(')');
    return { kind: 'in', expr: left, items: items, negated: negated };
  }
  if (this.matchKw('LIKE')) {
    return { kind: 'like', expr: left, pattern: this.parseAdditive(), negated: negated };
  }
  if (this.matchKw('BETWEEN')) {
    var lo = this.parseAdditive();
    this.expectKw('AND');
    var hi = this.parseAdditive();
    return { kind: 'between', expr: left, lo: lo, hi: hi, negated: negated };
  }
  var t = this.peek();
  if (t.type === 'op' && ['=', '!=', '<', '<=', '>', '>='].indexOf(t.value) >= 0) {
    this.i++;
    return { kind: 'cmp', op: t.value, left: left, right: this.parseAdditive() };
  }
  return left;
};
Parser.prototype.parseAdditive = function () {
  var left = this.parseTerm();
  while (this.isOp('+') || this.isOp('-')) {
    var op = this.next().value;
    left = { kind: 'arith', op: op, left: left, right: this.parseTerm() };
  }
  return left;
};
Parser.prototype.parseTerm = function () {
  var left = this.parseUnary();
  while (this.isOp('*') || this.isOp('/')) {
    var op = this.next().value;
    left = { kind: 'arith', op: op, left: left, right: this.parseUnary() };
  }
  return left;
};
Parser.prototype.parseUnary = function () {
  if (this.matchOp('-')) return { kind: 'neg', expr: this.parseUnary() };
  if (this.matchOp('+')) return this.parseUnary();
  return this.parsePrimary();
};
Parser.prototype.parsePrimary = function () {
  var t = this.peek();
  if (t.type === 'number') { this.i++; return { kind: 'lit', value: t.value }; }
  if (t.type === 'string') { this.i++; return { kind: 'lit', value: t.value }; }
  if (this.matchOp('(')) {
    if (this.isKw('SELECT')) throw new SqlError('Subqueries are not supported in this playground.');
    var e = this.parseExpr();
    this.expectOp(')');
    return e;
  }
  if (t.type === 'word') {
    if (t.upper === 'NULL') { this.i++; return { kind: 'lit', value: null }; }
    if (t.upper === 'TRUE') { this.i++; return { kind: 'lit', value: true }; }
    if (t.upper === 'FALSE') { this.i++; return { kind: 'lit', value: false }; }
    if (AGGREGATES[t.upper] && this.toks[this.i + 1] && this.toks[this.i + 1].value === '(') {
      var fn = t.upper; this.i += 2;
      var arg = null;
      if (this.matchOp('*')) {
        if (fn !== 'COUNT') throw new SqlError(fn + '(*) is not valid — only COUNT(*) takes *.');
        arg = '*';
      } else {
        arg = this.parseColumnRef();
      }
      this.expectOp(')');
      return { kind: 'agg', fn: fn, arg: arg };
    }
    return this.parseColumnRef();
  }
  throw new SqlError('Expected a value or column name but found ' + this.describe() + '.');
};
Parser.prototype.parseColumnRef = function () {
  var first = this.ident('a column name');
  if (this.matchOp('.')) {
    if (this.matchOp('*')) return { kind: 'star', table: first };
    var col = this.ident('a column name after the dot');
    return { kind: 'col', table: first, name: col };
  }
  return { kind: 'col', table: null, name: first };
};

/* ================= Database helpers ================= */
function emptyDb() { return { tables: {} }; }
function findTable(db, name) {
  var lower = String(name).toLowerCase(), found = null;
  Object.keys(db.tables).forEach(function (k) { if (k.toLowerCase() === lower) found = db.tables[k]; });
  return found;
}
function findColumn(table, name) {
  var lower = String(name).toLowerCase(), found = null;
  table.columns.forEach(function (c) { if (c.name.toLowerCase() === lower) found = c; });
  return found;
}
var TYPE_ALIASES = { INT: 'INT', INTEGER: 'INT', REAL: 'REAL', FLOAT: 'REAL', DOUBLE: 'REAL', TEXT: 'TEXT', VARCHAR: 'TEXT', CHAR: 'TEXT', BOOLEAN: 'BOOLEAN', BOOL: 'BOOLEAN' };
function coerce(value, column, tableName) {
  if (value === null || value === undefined) {
    if (column.notNull || column.primaryKey) {
      throw new SqlError("Column '" + column.name + "' of table '" + tableName + "' cannot be NULL.");
    }
    return null;
  }
  if (column.type === 'INT') {
    if (typeof value === 'boolean' || !Number.isInteger(Number(value)) || (typeof value === 'string' && !/^-?\d+$/.test(value.trim()))) {
      throw new SqlError("Value " + JSON.stringify(value) + " is not a valid INT for column '" + column.name + "'.");
    }
    return parseInt(value, 10);
  }
  if (column.type === 'REAL') {
    if (typeof value === 'boolean' || isNaN(Number(value)) || (typeof value === 'string' && value.trim() === '')) {
      throw new SqlError("Value " + JSON.stringify(value) + " is not a valid REAL for column '" + column.name + "'.");
    }
    return Number(value);
  }
  if (column.type === 'BOOLEAN') {
    if (typeof value === 'boolean') return value;
    if (value === 1 || value === 'true' || value === 'TRUE') return true;
    if (value === 0 || value === 'false' || value === 'FALSE') return false;
    throw new SqlError("Value " + JSON.stringify(value) + " is not a valid BOOLEAN for column '" + column.name + "' (use TRUE/FALSE).");
  }
  return String(value);
}
function checkPrimaryKey(db, table, row, ignoreRow) {
  var pk = table.columns.filter(function (c) { return c.primaryKey; })[0];
  if (!pk) return;
  var dup = table.rows.some(function (r) { return r !== ignoreRow && r[pk.name] === row[pk.name]; });
  if (dup) throw new SqlError("Duplicate primary key value " + JSON.stringify(row[pk.name]) + " for column '" + pk.name + "' of table '" + table.name + "'.");
}

/* Row context for expression evaluation (supports joins + ambiguity) */
function makeContext(parts) {
  /* parts: [{alias, table, row|null}] */
  var ctx = { qualified: {}, plain: {}, ambiguous: {}, sources: parts };
  parts.forEach(function (p) {
    p.table.columns.forEach(function (col) {
      var value = p.row ? p.row[col.name] : null;
      ctx.qualified[(p.alias + '.' + col.name).toLowerCase()] = value;
      var key = col.name.toLowerCase();
      if (key in ctx.plain) ctx.ambiguous[key] = 1;
      else ctx.plain[key] = value;
    });
  });
  return ctx;
}
function resolveColumn(ctx, ref) {
  if (ref.table) {
    var qk = (ref.table + '.' + ref.name).toLowerCase();
    if (!(qk in ctx.qualified)) {
      throw new SqlError("Unknown column '" + ref.table + '.' + ref.name + "'. Check the table alias and column name (see Schema panel).");
    }
    return ctx.qualified[qk];
  }
  var key = ref.name.toLowerCase();
  if (ctx.ambiguous[key]) {
    throw new SqlError("Column '" + ref.name + "' is ambiguous — it exists in more than one joined table. Qualify it, e.g. students." + ref.name + '.');
  }
  if (!(key in ctx.plain)) {
    var available = Object.keys(ctx.plain).join(', ');
    throw new SqlError("Unknown column '" + ref.name + "'. Available columns: " + available + '.');
  }
  return ctx.plain[key];
}
function truthy(v) { return v === true || (typeof v === 'number' && v !== 0); }
function compareValues(op, a, b) {
  if (a === null || a === undefined || b === null || b === undefined) return null;
  var x = a, y = b;
  if (typeof x === 'boolean') x = x ? 1 : 0;
  if (typeof y === 'boolean') y = y ? 1 : 0;
  if (typeof x === 'number' && typeof y === 'string' && y.trim() !== '' && !isNaN(Number(y))) y = Number(y);
  if (typeof y === 'number' && typeof x === 'string' && x.trim() !== '' && !isNaN(Number(x))) x = Number(x);
  switch (op) {
    case '=': return x === y;
    case '!=': return x !== y;
    case '<': return x < y;
    case '<=': return x <= y;
    case '>': return x > y;
    case '>=': return x >= y;
  }
  return false;
}
function likeMatch(value, pattern) {
  if (value === null || pattern === null) return null;
  var re = '^' + String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.') + '$';
  return new RegExp(re, 'i').test(String(value));
}
function evalExpr(node, ctx, groupCtxs) {
  switch (node.kind) {
    case 'lit': return node.value;
    case 'col': return resolveColumn(ctx, node);
    case 'neg': { var v = evalExpr(node.expr, ctx, groupCtxs); return v === null ? null : -Number(v); }
    case 'arith': {
      var a = evalExpr(node.left, ctx, groupCtxs), b = evalExpr(node.right, ctx, groupCtxs);
      if (a === null || b === null) return null;
      a = Number(a); b = Number(b);
      if (isNaN(a) || isNaN(b)) throw new SqlError('Arithmetic needs numbers; got a non-numeric value.');
      if (node.op === '+') return a + b;
      if (node.op === '-') return a - b;
      if (node.op === '*') return a * b;
      if (b === 0) throw new SqlError('Division by zero.');
      return a / b;
    }
    case 'cmp': return compareValues(node.op, evalExpr(node.left, ctx, groupCtxs), evalExpr(node.right, ctx, groupCtxs));
    case 'and': return truthy(evalExpr(node.left, ctx, groupCtxs)) && truthy(evalExpr(node.right, ctx, groupCtxs));
    case 'or': return truthy(evalExpr(node.left, ctx, groupCtxs)) || truthy(evalExpr(node.right, ctx, groupCtxs));
    case 'not': return !truthy(evalExpr(node.expr, ctx, groupCtxs));
    case 'isnull': { var iv = evalExpr(node.expr, ctx, groupCtxs); return node.negated ? iv !== null && iv !== undefined : iv === null || iv === undefined; }
    case 'in': {
      var target = evalExpr(node.expr, ctx, groupCtxs);
      var found = node.items.some(function (it) { return compareValues('=', target, evalExpr(it, ctx, groupCtxs)) === true; });
      return node.negated ? !found : found;
    }
    case 'like': {
      var lm = likeMatch(evalExpr(node.expr, ctx, groupCtxs), evalExpr(node.pattern, ctx, groupCtxs));
      return node.negated ? (lm === null ? null : !lm) : lm;
    }
    case 'between': {
      var bv = evalExpr(node.expr, ctx, groupCtxs);
      var inside = compareValues('>=', bv, evalExpr(node.lo, ctx, groupCtxs)) === true &&
                   compareValues('<=', bv, evalExpr(node.hi, ctx, groupCtxs)) === true;
      return node.negated ? !inside : inside;
    }
    case 'agg': {
      if (!groupCtxs) throw new SqlError('Aggregate ' + node.fn + '() cannot be used here (not in WHERE). Use it in SELECT or HAVING.');
      return evalAggregate(node, groupCtxs);
    }
  }
  throw new SqlError('Unsupported expression.');
}
function evalAggregate(node, ctxs) {
  if (node.fn === 'COUNT' && node.arg === '*') return ctxs.length;
  var values = [];
  ctxs.forEach(function (ctx) {
    var v = resolveColumn(ctx, node.arg);
    if (v !== null && v !== undefined) values.push(v);
  });
  if (node.fn === 'COUNT') return values.length;
  if (!values.length) return null;
  if (node.fn === 'MIN') return values.reduce(function (m, v) { return v < m ? v : m; });
  if (node.fn === 'MAX') return values.reduce(function (m, v) { return v > m ? v : m; });
  var nums = values.map(Number);
  if (nums.some(isNaN)) throw new SqlError(node.fn + '() needs numeric values.');
  var sum = nums.reduce(function (s, v) { return s + v; }, 0);
  if (node.fn === 'SUM') return sum;
  if (node.fn === 'AVG') return Math.round((sum / nums.length) * 10000) / 10000;
  throw new SqlError('Unknown aggregate ' + node.fn + '.');
}
function exprHasAgg(node) {
  if (!node || typeof node !== 'object') return false;
  if (node.kind === 'agg') return true;
  return ['left', 'right', 'expr', 'pattern', 'lo', 'hi'].some(function (k) { return exprHasAgg(node[k]); }) ||
    (node.items || []).some(exprHasAgg);
}
function exprColumns(node, out) {
  out = out || [];
  if (!node || typeof node !== 'object') return out;
  if (node.kind === 'col') out.push(node);
  ['left', 'right', 'expr', 'pattern', 'lo', 'hi'].forEach(function (k) { exprColumns(node[k], out); });
  (node.items || []).forEach(function (it) { exprColumns(it, out); });
  return out;
}

/* ================= Statements ================= */
function parseTableRef(p) {
  var name = p.ident('a table name');
  var alias = name;
  if (p.matchKw('AS')) alias = p.ident('a table alias');
  else {
    var t = p.peek();
    if (t.type === 'word' && !RESERVED[t.upper]) alias = p.next().value;
  }
  return { name: name, alias: alias };
}
function getTableOrThrow(db, name) {
  var table = findTable(db, name);
  if (!table) {
    var names = Object.keys(db.tables);
    throw new SqlError("Table '" + name + "' does not exist." + (names.length ? ' Existing tables: ' + names.join(', ') + '.' : ' The database is empty — CREATE TABLE first.'));
  }
  return table;
}

function stmtCreate(db, p) {
  p.expectKw('TABLE');
  var ifNotExists = false;
  if (p.matchKw('IF')) { p.expectKw('NOT'); p.expectKw('EXISTS'); ifNotExists = true; }
  var name = p.ident('a table name');
  if (findTable(db, name)) {
    if (ifNotExists) { /* still need to consume the definition */ }
    else throw new SqlError("Table '" + name + "' already exists. Use DROP TABLE " + name + ' first, or CREATE TABLE IF NOT EXISTS.');
  }
  p.expectOp('(');
  var columns = [], tablePk = null;
  do {
    if (p.matchKw('PRIMARY')) {
      p.expectKw('KEY'); p.expectOp('(');
      tablePk = p.ident('the primary key column');
      p.expectOp(')');
      continue;
    }
    var colName = p.ident('a column name');
    var typeTok = p.peek();
    if (typeTok.type !== 'word' || !TYPE_ALIASES[typeTok.upper]) {
      throw new SqlError("Column '" + colName + "' needs a type: INT, REAL, TEXT or BOOLEAN. Found " + p.describe() + '.');
    }
    p.next();
    var type = TYPE_ALIASES[typeTok.upper];
    if (p.matchOp('(')) { /* VARCHAR(50) length ignored */
      if (p.peek().type === 'number') p.next();
      p.expectOp(')');
    }
    var col = { name: colName, type: type, primaryKey: false, notNull: false };
    var done = false;
    while (!done) {
      if (p.matchKw('PRIMARY')) { p.expectKw('KEY'); col.primaryKey = true; col.notNull = true; }
      else if (p.matchKw('NOT')) { p.expectKw('NULL'); col.notNull = true; }
      else if (p.matchKw('NULL')) { col.notNull = false; }
      else done = true;
    }
    if (columns.some(function (c) { return c.name.toLowerCase() === colName.toLowerCase(); })) {
      throw new SqlError("Duplicate column '" + colName + "' in CREATE TABLE.");
    }
    columns.push(col);
  } while (p.matchOp(','));
  p.expectOp(')');
  p.expectEnd();
  if (!columns.length) throw new SqlError('CREATE TABLE needs at least one column.');
  if (tablePk) {
    var pkCol = columns.filter(function (c) { return c.name.toLowerCase() === tablePk.toLowerCase(); })[0];
    if (!pkCol) throw new SqlError("PRIMARY KEY column '" + tablePk + "' is not one of the columns.");
    pkCol.primaryKey = true; pkCol.notNull = true;
  }
  if (columns.filter(function (c) { return c.primaryKey; }).length > 1) {
    throw new SqlError('Only one PRIMARY KEY column is supported in this playground.');
  }
  if (findTable(db, name)) return { type: 'message', message: "Table '" + name + "' already exists — skipped (IF NOT EXISTS).", affected: 0 };
  db.tables[name] = { name: name, columns: columns, rows: [] };
  return { type: 'message', message: "Table '" + name + "' created with " + columns.length + ' column(s).', affected: 0 };
}

function stmtDrop(db, p) {
  p.expectKw('TABLE');
  var ifExists = false;
  if (p.matchKw('IF')) { p.expectKw('EXISTS'); ifExists = true; }
  var name = p.ident('a table name');
  p.expectEnd();
  var table = findTable(db, name);
  if (!table) {
    if (ifExists) return { type: 'message', message: "Table '" + name + "' did not exist — nothing dropped.", affected: 0 };
    throw new SqlError("Table '" + name + "' does not exist. Use DROP TABLE IF EXISTS to ignore this.");
  }
  delete db.tables[table.name];
  return { type: 'message', message: "Table '" + table.name + "' dropped (" + table.rows.length + ' row(s) removed).', affected: 0 };
}

function stmtAlter(db, p) {
  p.expectKw('TABLE');
  var name = p.ident('a table name');
  p.expectKw('ADD');
  p.matchKw('COLUMN');
  var colName = p.ident('a column name');
  var typeTok = p.peek();
  if (typeTok.type !== 'word' || !TYPE_ALIASES[typeTok.upper]) throw new SqlError('New column needs a type: INT, REAL, TEXT or BOOLEAN.');
  p.next();
  var col = { name: colName, type: TYPE_ALIASES[typeTok.upper], primaryKey: false, notNull: false };
  var defaultValue = null;
  if (p.isKw('DEFAULT')) { /* DEFAULT is not reserved; handle as word */
    p.next();
    var lit = p.parsePrimary();
    if (lit.kind !== 'lit') throw new SqlError('DEFAULT needs a literal value.');
    defaultValue = lit.value;
  }
  p.expectEnd();
  var table = getTableOrThrow(db, name);
  if (findColumn(table, colName)) throw new SqlError("Column '" + colName + "' already exists in table '" + table.name + "'.");
  var coerced = defaultValue === null ? null : coerce(defaultValue, col, table.name);
  table.columns.push(col);
  table.rows.forEach(function (r) { r[col.name] = coerced; });
  return { type: 'message', message: "Column '" + colName + ' ' + col.type + "' added to '" + table.name + "'.", affected: table.rows.length };
}

function stmtInsert(db, p) {
  p.expectKw('INTO');
  var name = p.ident('a table name');
  var table = getTableOrThrow(db, name);
  var targetCols = null;
  if (p.matchOp('(')) {
    targetCols = [];
    do {
      var cn = p.ident('a column name');
      var col = findColumn(table, cn);
      if (!col) throw new SqlError("Unknown column '" + cn + "' in table '" + table.name + "'. Columns: " + table.columns.map(function (c) { return c.name; }).join(', ') + '.');
      targetCols.push(col);
    } while (p.matchOp(','));
    p.expectOp(')');
  } else {
    targetCols = table.columns.slice();
  }
  p.expectKw('VALUES');
  var newRows = [];
  do {
    p.expectOp('(');
    var values = [];
    if (!p.isOp(')')) {
      do {
        var node = p.parseAdditive();
        if (exprColumns(node).length || exprHasAgg(node)) throw new SqlError('INSERT VALUES must be literals (numbers, strings, TRUE/FALSE, NULL).');
        values.push(evalExpr(node, makeContext([]), null));
      } while (p.matchOp(','));
    }
    p.expectOp(')');
    if (values.length !== targetCols.length) {
      throw new SqlError('Column count mismatch: ' + targetCols.length + ' column(s) but ' + values.length + ' value(s) in one VALUES row.');
    }
    var row = {};
    table.columns.forEach(function (c) { row[c.name] = null; });
    targetCols.forEach(function (c, idx) { row[c.name] = coerce(values[idx], c, table.name); });
    table.columns.forEach(function (c) {
      if ((c.notNull || c.primaryKey) && row[c.name] === null) {
        throw new SqlError("Column '" + c.name + "' of table '" + table.name + "' cannot be NULL — provide a value.");
      }
    });
    newRows.push(row);
  } while (p.matchOp(','));
  p.expectEnd();
  /* Validate primary keys against existing + within batch before inserting any */
  var pk = table.columns.filter(function (c) { return c.primaryKey; })[0];
  if (pk) {
    var seen = {};
    table.rows.forEach(function (r) { seen[String(r[pk.name])] = 1; });
    newRows.forEach(function (r) {
      if (seen[String(r[pk.name])]) throw new SqlError("Duplicate primary key value " + JSON.stringify(r[pk.name]) + " for column '" + pk.name + "'. No rows were inserted.");
      seen[String(r[pk.name])] = 1;
    });
  }
  newRows.forEach(function (r) { table.rows.push(r); });
  return { type: 'message', message: newRows.length + ' row(s) inserted into ' + table.name + '.', affected: newRows.length };
}

function stmtUpdate(db, p) {
  var name = p.ident('a table name');
  var table = getTableOrThrow(db, name);
  p.expectKw('SET');
  var assignments = [];
  do {
    var cn = p.ident('a column name');
    var col = findColumn(table, cn);
    if (!col) throw new SqlError("Unknown column '" + cn + "' in table '" + table.name + "'.");
    p.expectOp('=');
    assignments.push({ col: col, expr: p.parseExpr() });
  } while (p.matchOp(','));
  var where = null;
  if (p.matchKw('WHERE')) where = p.parseExpr();
  p.expectEnd();
  var count = 0, updates = [];
  table.rows.forEach(function (row) {
    var ctx = makeContext([{ alias: table.name, table: table, row: row }]);
    if (!where || truthy(evalExpr(where, ctx, null))) {
      var newRow = Object.assign({}, row);
      assignments.forEach(function (a) {
        newRow[a.col.name] = coerce(evalExpr(a.expr, ctx, null), a.col, table.name);
      });
      updates.push({ row: row, newRow: newRow });
      count++;
    }
  });
  /* PK uniqueness after update */
  var pk = table.columns.filter(function (c) { return c.primaryKey; })[0];
  if (pk && updates.length) {
    var finalValues = table.rows.map(function (r) {
      var u = updates.filter(function (x) { return x.row === r; })[0];
      return String(u ? u.newRow[pk.name] : r[pk.name]);
    });
    if (new Set(finalValues).size !== finalValues.length) {
      throw new SqlError('Update would create duplicate primary key values. No rows were changed.');
    }
  }
  updates.forEach(function (u) { Object.assign(u.row, u.newRow); });
  return { type: 'message', message: count + ' row(s) updated in ' + table.name + '.', affected: count };
}

function stmtDelete(db, p) {
  p.expectKw('FROM');
  var name = p.ident('a table name');
  var table = getTableOrThrow(db, name);
  var where = null;
  if (p.matchKw('WHERE')) where = p.parseExpr();
  p.expectEnd();
  var before = table.rows.length;
  table.rows = table.rows.filter(function (row) {
    var ctx = makeContext([{ alias: table.name, table: table, row: row }]);
    return where ? !truthy(evalExpr(where, ctx, null)) : false;
  });
  var removed = before - table.rows.length;
  return { type: 'message', message: removed + ' row(s) deleted from ' + table.name + '.', affected: removed };
}

function stmtSelect(db, p) {
  var distinct = p.matchKw('DISTINCT');
  var items = [];
  do {
    if (p.matchOp('*')) { items.push({ star: true, table: null }); continue; }
    var node = p.parsePrimary();
    if (node.kind === 'star') { items.push({ star: true, table: node.table }); continue; }
    if (node.kind !== 'col' && node.kind !== 'agg') {
      /* allow arithmetic expression in select list */
      var rest = node;
      while (p.isOp('+') || p.isOp('-') || p.isOp('*') || p.isOp('/')) {
        var op = p.next().value;
        rest = { kind: 'arith', op: op, left: rest, right: p.parseUnary() };
      }
      node = rest;
    } else if (p.isOp('+') || p.isOp('-') || p.isOp('*') || p.isOp('/')) {
      var expr = node;
      while (p.isOp('+') || p.isOp('-') || p.isOp('*') || p.isOp('/')) {
        var op2 = p.next().value;
        expr = { kind: 'arith', op: op2, left: expr, right: p.parseUnary() };
      }
      node = expr;
    }
    var alias = null;
    if (p.matchKw('AS')) alias = p.ident('a column alias');
    else {
      var t = p.peek();
      if (t.type === 'word' && !RESERVED[t.upper]) alias = p.next().value;
    }
    items.push({ expr: node, alias: alias });
  } while (p.matchOp(','));

  p.expectKw('FROM');
  var fromRef = parseTableRef(p);
  var joins = [];
  while (true) {
    var joinType = null;
    if (p.matchKw('JOIN')) joinType = 'inner';
    else if (p.matchKw('INNER')) { p.expectKw('JOIN'); joinType = 'inner'; }
    else if (p.matchKw('LEFT')) { p.matchKw('OUTER'); p.expectKw('JOIN'); joinType = 'left'; }
    else break;
    var ref = parseTableRef(p);
    p.expectKw('ON');
    var on = p.parseExpr();
    joins.push({ type: joinType, ref: ref, on: on });
  }
  var where = null;
  if (p.matchKw('WHERE')) where = p.parseExpr();
  var groupBy = [];
  if (p.matchKw('GROUP')) {
    p.expectKw('BY');
    do { groupBy.push(p.parseColumnRef()); } while (p.matchOp(','));
  }
  var having = null;
  if (p.matchKw('HAVING')) having = p.parseExpr();
  var orderBy = [];
  if (p.matchKw('ORDER')) {
    p.expectKw('BY');
    do {
      var ordNode = p.parsePrimary();
      if (ordNode.kind !== 'col' && ordNode.kind !== 'agg') throw new SqlError('ORDER BY needs a column name or aggregate.');
      var dir = 'ASC';
      if (p.matchKw('DESC')) dir = 'DESC'; else p.matchKw('ASC');
      orderBy.push({ expr: ordNode, dir: dir });
    } while (p.matchOp(','));
  }
  var limit = null, offset = 0;
  if (p.matchKw('LIMIT')) {
    var lt = p.next();
    if (lt.type !== 'number' || lt.value < 0 || !Number.isInteger(lt.value)) throw new SqlError('LIMIT needs a non-negative whole number.');
    limit = lt.value;
    if (p.matchKw('OFFSET')) {
      var ot = p.next();
      if (ot.type !== 'number' || ot.value < 0 || !Number.isInteger(ot.value)) throw new SqlError('OFFSET needs a non-negative whole number.');
      offset = ot.value;
    }
  }
  p.expectEnd();

  /* Build joined contexts */
  var fromTable = getTableOrThrow(db, fromRef.name);
  var sources = [{ alias: fromRef.alias, table: fromTable }];
  joins.forEach(function (j) { sources.push({ alias: j.ref.alias, table: getTableOrThrow(db, j.ref.name) }); });
  var aliasSeen = {};
  sources.forEach(function (s) {
    var k = s.alias.toLowerCase();
    if (aliasSeen[k]) throw new SqlError("Duplicate table alias '" + s.alias + "'. Give each table a different alias.");
    aliasSeen[k] = 1;
  });
  var contexts = fromTable.rows.map(function (row) {
    return [{ alias: fromRef.alias, table: fromTable, row: row }];
  });
  if (!fromTable.rows.length) contexts = [];
  joins.forEach(function (j, ji) {
    var joinTable = sources[ji + 1].table;
    var nextContexts = [];
    contexts.forEach(function (parts) {
      var matched = false;
      joinTable.rows.forEach(function (row) {
        var candidate = parts.concat([{ alias: j.ref.alias, table: joinTable, row: row }]);
        if (truthy(evalExpr(j.on, makeContext(candidate), null))) {
          nextContexts.push(candidate); matched = true;
        }
      });
      if (!matched && j.type === 'left') {
        nextContexts.push(parts.concat([{ alias: j.ref.alias, table: joinTable, row: null }]));
      }
    });
    contexts = nextContexts;
  });
  var ctxs = contexts.map(makeContext);
  if (where) {
    if (exprHasAgg(where)) throw new SqlError('Aggregates cannot be used in WHERE — use HAVING for aggregate conditions.');
    ctxs = ctxs.filter(function (ctx) { return truthy(evalExpr(where, ctx, null)); });
  }

  /* Expand star items */
  var expanded = [];
  items.forEach(function (item) {
    if (!item.star) { expanded.push(item); return; }
    var matchedSources = sources.filter(function (s) {
      return !item.table || s.alias.toLowerCase() === item.table.toLowerCase() || s.table.name.toLowerCase() === item.table.toLowerCase();
    });
    if (!matchedSources.length) throw new SqlError("Unknown table '" + item.table + "' in SELECT " + item.table + '.*');
    matchedSources.forEach(function (s) {
      s.table.columns.forEach(function (col) {
        expanded.push({
          expr: { kind: 'col', table: s.alias, name: col.name },
          alias: sources.length > 1 ? s.alias + '.' + col.name : col.name
        });
      });
    });
  });
  function itemLabel(item) {
    if (item.alias) return item.alias;
    if (item.expr.kind === 'col') return item.expr.name;
    if (item.expr.kind === 'agg') return item.expr.fn + '(' + (item.expr.arg === '*' ? '*' : item.expr.arg.name) + ')';
    return 'expr';
  }
  var columns = expanded.map(itemLabel);
  var hasAgg = expanded.some(function (it) { return exprHasAgg(it.expr); }) ||
    orderBy.some(function (o) { return exprHasAgg(o.expr); }) || (having && exprHasAgg(having));

  var resultRows = []; /* {values:[], sortCtx, groupCtxs, aliasValues:{}} */
  if (groupBy.length || hasAgg) {
    var groups = new Map();
    if (groupBy.length) {
      ctxs.forEach(function (ctx) {
        var keyVals = groupBy.map(function (g) { return resolveColumn(ctx, g); });
        var key = JSON.stringify(keyVals);
        if (!groups.has(key)) groups.set(key, { keyVals: keyVals, ctxs: [] });
        groups.get(key).ctxs.push(ctx);
      });
    } else {
      groups.set('__all__', { keyVals: [], ctxs: ctxs });
    }
    groups.forEach(function (group) {
      var repCtx = group.ctxs[0] || makeContext(sources.map(function (s) { return { alias: s.alias, table: s.table, row: null }; }));
      if (having && !truthy(evalExpr(having, repCtx, group.ctxs))) return;
      var values = expanded.map(function (item) {
        if (exprHasAgg(item.expr)) return evalExpr(item.expr, repCtx, group.ctxs);
        var cols = exprColumns(item.expr);
        var isGroupCol = cols.length === 1 && groupBy.some(function (g) {
          return g.name.toLowerCase() === cols[0].name.toLowerCase() &&
            (!g.table || !cols[0].table || g.table.toLowerCase() === cols[0].table.toLowerCase());
        });
        if (groupBy.length && !isGroupCol && cols.length) {
          throw new SqlError("Column '" + cols[0].name + "' must appear in GROUP BY or be used inside an aggregate like COUNT/SUM.");
        }
        return evalExpr(item.expr, repCtx, group.ctxs);
      });
      resultRows.push({ values: values, ctx: repCtx, groupCtxs: group.ctxs });
    });
  } else {
    if (having) throw new SqlError('HAVING needs GROUP BY or an aggregate in the SELECT list.');
    ctxs.forEach(function (ctx) {
      resultRows.push({
        values: expanded.map(function (item) { return evalExpr(item.expr, ctx, null); }),
        ctx: ctx, groupCtxs: null
      });
    });
  }

  if (distinct) {
    var seenKeys = {};
    resultRows = resultRows.filter(function (r) {
      var k = JSON.stringify(r.values);
      if (seenKeys[k]) return false;
      seenKeys[k] = 1; return true;
    });
  }
  if (orderBy.length) {
    var aliasIndex = {};
    columns.forEach(function (c, idx) { aliasIndex[c.toLowerCase()] = idx; });
    resultRows.sort(function (a, b) {
      for (var i = 0; i < orderBy.length; i++) {
        var o = orderBy[i];
        function orderValue(r) {
          if (o.expr.kind === 'col' && !o.expr.table && aliasIndex[o.expr.name.toLowerCase()] !== undefined &&
              !(o.expr.name.toLowerCase() in r.ctx.plain)) {
            return r.values[aliasIndex[o.expr.name.toLowerCase()]];
          }
          if (o.expr.kind === 'col' && !o.expr.table && aliasIndex[o.expr.name.toLowerCase()] !== undefined &&
              expanded[aliasIndex[o.expr.name.toLowerCase()]].alias) {
            return r.values[aliasIndex[o.expr.name.toLowerCase()]];
          }
          return evalExpr(o.expr, r.ctx, r.groupCtxs);
        }
        var va = orderValue(a), vb = orderValue(b);
        if (va === null && vb === null) continue;
        if (va === null) return 1;  /* NULLs last */
        if (vb === null) return -1;
        var cmp = va < vb ? -1 : va > vb ? 1 : 0;
        if (cmp !== 0) return o.dir === 'DESC' ? -cmp : cmp;
      }
      return 0;
    });
  }
  var totalBeforeLimit = resultRows.length;
  if (offset) resultRows = resultRows.slice(offset);
  if (limit !== null) resultRows = resultRows.slice(0, limit);
  return {
    type: 'select', columns: columns,
    rows: resultRows.map(function (r) { return r.values; }),
    affected: resultRows.length, totalBeforeLimit: totalBeforeLimit
  };
}

function executeStatement(db, sql) {
  var tokens = tokenize(sql);
  var p = new Parser(tokens);
  var first = p.peek();
  if (first.type === 'eof') throw new SqlError('Empty statement.');
  if (first.type !== 'word') throw new SqlError('A statement must start with a keyword like SELECT, INSERT, CREATE...');
  var kw = first.upper;
  var result;
  if (kw === 'SELECT') { p.next(); result = stmtSelect(db, p); }
  else if (kw === 'CREATE') { p.next(); result = stmtCreate(db, p); }
  else if (kw === 'DROP') { p.next(); result = stmtDrop(db, p); }
  else if (kw === 'ALTER') { p.next(); result = stmtAlter(db, p); }
  else if (kw === 'INSERT') { p.next(); result = stmtInsert(db, p); }
  else if (kw === 'UPDATE') { p.next(); result = stmtUpdate(db, p); }
  else if (kw === 'DELETE') { p.next(); result = stmtDelete(db, p); }
  else if (kw === 'SHOW') {
    p.next(); p.expectKw('TABLES'); p.expectEnd();
    var names = Object.keys(db.tables);
    result = { type: 'select', columns: ['table', 'rows'], rows: names.map(function (n) { return [n, db.tables[n].rows.length]; }), affected: names.length };
  } else if (kw === 'DESCRIBE') {
    p.next();
    var tname = p.ident('a table name'); p.expectEnd();
    var table = getTableOrThrow(db, tname);
    result = {
      type: 'select', columns: ['column', 'type', 'primary_key', 'not_null'],
      rows: table.columns.map(function (c) { return [c.name, c.type, c.primaryKey ? 'YES' : 'NO', c.notNull ? 'YES' : 'NO']; }),
      affected: table.columns.length
    };
  } else if (['GRANT', 'REVOKE', 'TRUNCATE', 'BEGIN', 'COMMIT', 'ROLLBACK'].indexOf(kw) >= 0) {
    throw new SqlError(kw + ' is not supported in this playground (no users/transactions). Supported: SELECT, INSERT, UPDATE, DELETE, CREATE TABLE, DROP TABLE, ALTER TABLE ADD COLUMN, SHOW TABLES, DESCRIBE.');
  } else {
    throw new SqlError("Unsupported statement starting with '" + first.value + "'. Supported: SELECT, INSERT, UPDATE, DELETE, CREATE TABLE, DROP TABLE, ALTER TABLE ADD COLUMN, SHOW TABLES, DESCRIBE.");
  }
  return result;
}
function executeScript(db, sql) {
  var statements = splitStatements(sql);
  if (!statements.length) throw new SqlError('Nothing to run — type a SQL statement first.');
  var results = [], messages = [];
  for (var i = 0; i < statements.length; i++) {
    try {
      var r = executeStatement(db, statements[i]);
      results.push(r);
      if (r.type === 'message') messages.push(r.message);
    } catch (e) {
      e.message = (statements.length > 1 ? 'Statement ' + (i + 1) + ': ' : '') + e.message;
      e.partialMessages = messages;
      throw e;
    }
  }
  var lastSelect = null;
  results.forEach(function (r) { if (r.type === 'select') lastSelect = r; });
  return { results: results, messages: messages, lastSelect: lastSelect, count: statements.length };
}

/* ================= Sample database ================= */
function sampleDb() {
  var db = emptyDb();
  executeScript(db, [
    "CREATE TABLE students (id INT PRIMARY KEY, name TEXT NOT NULL, city TEXT, age INT, marks REAL);",
    "CREATE TABLE courses (id INT PRIMARY KEY, title TEXT NOT NULL, fee INT);",
    "CREATE TABLE enrollments (id INT PRIMARY KEY, student_id INT NOT NULL, course_id INT NOT NULL, grade TEXT);",
    "INSERT INTO students VALUES (1, 'Asha Verma', 'Bengaluru', 21, 92.5), (2, 'Ravi Kumar', 'Hyderabad', 22, 76.0), (3, 'Meera Nair', 'Kochi', 20, 88.25), (4, 'Arjun Singh', 'Delhi', 23, 64.5), (5, 'Sara Thomas', 'Chennai', 21, 95.0), (6, 'Vikram Rao', 'Hyderabad', 24, 71.75), (7, 'Priya Das', NULL, 20, 83.5);",
    "INSERT INTO courses VALUES (1, 'Full-Stack Development', 45000), (2, 'Data Science', 60000), (3, 'UI Design', 30000), (4, 'Cybersecurity Basics', 38000);",
    "INSERT INTO enrollments VALUES (1, 1, 1, 'A'), (2, 1, 2, 'B'), (3, 2, 1, 'B'), (4, 3, 3, 'A'), (5, 5, 2, 'A'), (6, 5, 4, 'A'), (7, 6, 1, 'C'), (8, 7, 3, 'B');"
  ].join('\n'));
  return db;
}
var EXAMPLES = [
  ['All students', 'SELECT * FROM students ORDER BY marks DESC;'],
  ['Filter with WHERE + LIKE', "SELECT name, city, marks FROM students WHERE marks >= 80 AND city LIKE '%a%' ORDER BY marks DESC;"],
  ['Join three tables', 'SELECT s.name, c.title, e.grade FROM enrollments e JOIN students s ON e.student_id = s.id JOIN courses c ON e.course_id = c.id ORDER BY s.name;'],
  ['Left join (students with no course)', 'SELECT s.name, e.course_id FROM students s LEFT JOIN enrollments e ON e.student_id = s.id ORDER BY s.name;'],
  ['Group by city', 'SELECT city, COUNT(*) AS students, AVG(marks) AS avg_marks FROM students GROUP BY city ORDER BY avg_marks DESC;'],
  ['Having', 'SELECT course_id, COUNT(*) AS enrolled FROM enrollments GROUP BY course_id HAVING COUNT(*) >= 2;'],
  ['Insert a student', "INSERT INTO students VALUES (8, 'Kabir Shah', 'Mumbai', 22, 79.5);"],
  ['Update marks', 'UPDATE students SET marks = marks + 2 WHERE city = \'Hyderabad\';'],
  ['Delete low scorers (careful)', 'DELETE FROM students WHERE marks < 65;'],
  ['Create your own table', 'CREATE TABLE projects (id INT PRIMARY KEY, title TEXT NOT NULL, done BOOLEAN);'],
  ['Show tables', 'SHOW TABLES;'],
  ['Describe students', 'DESCRIBE students;']
];

/* ================= App state / UI ================= */
var state = loadState();
var lastResult = null;
function loadState() {
  try {
    var raw = localStorage.getItem(LS_KEY);
    if (raw) {
      var p = JSON.parse(raw);
      if (p && p.db && p.db.tables && Array.isArray(p.history) && Array.isArray(p.saved)) return p;
    }
  } catch (e) { /* seed below */ }
  var s = { db: sampleDb(), history: [], saved: [], queriesRun: 0 };
  try { localStorage.setItem(LS_KEY, JSON.stringify(s)); } catch (e) {}
  return s;
}
function saveState() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(state)); }
  catch (e) { showMessage('Could not save: browser storage is full or blocked.', false); }
}
function $(id) { return document.getElementById(id); }
function showMessage(text, ok) {
  var m = $('message');
  m.textContent = text;
  m.className = 'message ' + (ok ? 'ok' : 'bad');
  m.hidden = false;
}
function renderSchema() {
  var names = Object.keys(state.db.tables);
  $('schemaEmpty').hidden = names.length > 0;
  $('schema').innerHTML = names.map(function (name) {
    var t = state.db.tables[name];
    return '<div class="schema-table">' +
      '<button type="button" class="schema-head" data-table="' + esc(name) + '"><span>' + esc(name) + '</span><span class="rows">' + t.rows.length + ' rows — click to SELECT</span></button>' +
      '<div class="schema-cols">' + t.columns.map(function (c) {
        return esc(c.name) + ' <span class="type">' + esc(c.type) + '</span>' +
          (c.primaryKey ? ' <span class="pk">PK</span>' : '') + (c.notNull && !c.primaryKey ? ' <span class="type">NOT NULL</span>' : '');
      }).join('<br>') + '</div></div>';
  }).join('');
  var totalRows = names.reduce(function (s, n) { return s + state.db.tables[n].rows.length; }, 0);
  $('statTables').textContent = names.length;
  $('statRows').textContent = totalRows;
  $('statQueries').textContent = state.queriesRun;
}
function renderSide() {
  $('saved').innerHTML = state.saved.map(function (q) {
    return '<div class="side-item" data-saved="' + esc(q.id) + '" role="button" tabindex="0"><span class="grow">' +
      '<span class="name">' + esc(q.name) + '</span><br><span class="sql">' + esc(q.sql.replace(/\s+/g, ' ')) + '</span></span>' +
      '<button type="button" class="icon-btn" data-saveddel="' + esc(q.id) + '" aria-label="Delete saved query">×</button></div>';
  }).join('');
  $('savedEmpty').hidden = state.saved.length > 0;
  $('history').innerHTML = state.history.map(function (h) {
    return '<div class="side-item" data-hist="' + esc(h.id) + '" role="button" tabindex="0">' +
      '<span class="' + (h.ok ? 'ok' : 'bad') + '">' + (h.ok ? 'OK' : 'ERR') + '</span>' +
      '<span class="grow"><span class="sql">' + esc(h.sql.replace(/\s+/g, ' ')) + '</span></span></div>';
  }).join('');
  $('historyEmpty').hidden = state.history.length > 0;
}
function renderResults(result, metaText) {
  lastResult = result;
  $('resultMeta').textContent = metaText;
  var table = $('results');
  if (!result) {
    table.hidden = true;
    $('resultsEmpty').hidden = false;
    $('btnExportCsv').disabled = true;
    return;
  }
  $('resultsEmpty').hidden = true;
  table.hidden = false;
  $('btnExportCsv').disabled = false;
  var head = '<thead><tr>' + result.columns.map(function (c) { return '<th>' + esc(c) + '</th>'; }).join('') + '</tr></thead>';
  var body = '<tbody>' + result.rows.map(function (row) {
    return '<tr>' + row.map(function (v) {
      if (v === null || v === undefined) return '<td class="null">NULL</td>';
      if (typeof v === 'number') return '<td class="num">' + esc(v) + '</td>';
      if (typeof v === 'boolean') return '<td>' + (v ? 'TRUE' : 'FALSE') + '</td>';
      return '<td>' + esc(v) + '</td>';
    }).join('') + '</tr>';
  }).join('') + '</tbody>';
  table.innerHTML = head + body;
}
function runCurrent() {
  var sql = $('editor').value;
  var started = Date.now();
  try {
    var outcome = executeScript(state.db, sql);
    state.queriesRun += outcome.count;
    state.history.unshift({ id: uid(), sql: sql.trim(), ok: true, at: Date.now() });
    state.history = state.history.slice(0, 40);
    saveState(); renderSchema(); renderSide();
    var ms = Date.now() - started;
    if (outcome.lastSelect) {
      var r = outcome.lastSelect;
      var meta = r.rows.length + ' row(s)' +
        (r.totalBeforeLimit !== undefined && r.totalBeforeLimit !== r.rows.length ? ' of ' + r.totalBeforeLimit + ' (LIMIT/OFFSET applied)' : '') +
        ' · ' + ms + ' ms · ' + outcome.count + ' statement(s)';
      renderResults(r, meta);
      showMessage((outcome.messages.length ? outcome.messages.join('\n') + '\n' : '') + 'Query OK — ' + r.rows.length + ' row(s) returned.', true);
    } else {
      renderResults(null, 'No result set — statement(s) completed.');
      showMessage(outcome.messages.join('\n') || 'Done.', true);
    }
    return outcome;
  } catch (e) {
    state.history.unshift({ id: uid(), sql: sql.trim(), ok: false, at: Date.now() });
    state.history = state.history.slice(0, 40);
    saveState(); renderSchema(); renderSide();
    var prefix = e.partialMessages && e.partialMessages.length ? e.partialMessages.join('\n') + '\n' : '';
    showMessage(prefix + 'Error: ' + e.message, false);
    return null;
  }
}
function download(filename, text, type) {
  var blob = new Blob([text], { type: type });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 500);
}
function toCsv(result) {
  function cell(v) {
    if (v === null || v === undefined) return '';
    var s = String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  return [result.columns.map(cell).join(',')]
    .concat(result.rows.map(function (r) { return r.map(cell).join(','); })).join('\n');
}

var inited = false;
function init() {
  if (inited) return;
  inited = true;
  $('examples').innerHTML = '<option value="">Choose an example...</option>' + EXAMPLES.map(function (e, i) {
    return '<option value="' + i + '">' + esc(e[0]) + '</option>';
  }).join('');
  renderSchema(); renderSide();

  $('btnRun').addEventListener('click', runCurrent);
  $('editor').addEventListener('keydown', function (ev) {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') { ev.preventDefault(); runCurrent(); }
    if (ev.key === 'Tab') {
      ev.preventDefault();
      var el = this, start = el.selectionStart;
      el.value = el.value.slice(0, start) + '  ' + el.value.slice(el.selectionEnd);
      el.selectionStart = el.selectionEnd = start + 2;
    }
  });
  $('examples').addEventListener('change', function () {
    if (this.value === '') return;
    $('editor').value = EXAMPLES[+this.value][1];
    this.value = '';
    $('editor').focus();
  });
  $('btnClearEditor').addEventListener('click', function () { $('editor').value = ''; $('editor').focus(); });
  $('btnReset').addEventListener('click', function () {
    state.db = sampleDb();
    saveState(); renderSchema();
    renderResults(null, 'Sample database restored.');
    showMessage('Sample database restored: students (7), courses (4), enrollments (8).', true);
  });
  $('btnClearHistory').addEventListener('click', function () {
    state.history = []; saveState(); renderSide();
  });
  $('btnSaveQuery').addEventListener('click', function () {
    var sql = $('editor').value.trim();
    if (!sql) { showMessage('Nothing to save — the editor is empty.', false); return; }
    var name = $('saveName').value.trim() || sql.replace(/\s+/g, ' ').slice(0, 42);
    state.saved.unshift({ id: uid(), name: name.slice(0, 80), sql: sql });
    $('saveName').value = '';
    saveState(); renderSide();
    showMessage('Saved query "' + name + '".', true);
  });
  $('btnExportDb').addEventListener('click', function () {
    download('querybench-db.json', JSON.stringify(state.db, null, 2), 'application/json');
    showMessage('Database exported as JSON.', true);
  });
  $('btnExportCsv').addEventListener('click', function () {
    if (!lastResult) return;
    download('query-results.csv', toCsv(lastResult), 'text/csv');
    showMessage('Results exported as CSV (' + lastResult.rows.length + ' rows).', true);
  });
  $('importFile').addEventListener('change', function () {
    var file = this.files && this.files[0];
    this.value = '';
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var parsed = JSON.parse(String(reader.result));
        if (!parsed || typeof parsed.tables !== 'object' || Array.isArray(parsed.tables)) {
          throw new Error('Expected a QueryBench DB export: an object with a "tables" object.');
        }
        Object.keys(parsed.tables).forEach(function (name) {
          var t = parsed.tables[name];
          if (!t || !Array.isArray(t.columns) || !Array.isArray(t.rows)) throw new Error('Table "' + name + '" is malformed.');
          t.name = name;
        });
        state.db = parsed;
        saveState(); renderSchema();
        renderResults(null, 'Database imported.');
        showMessage('Database imported: ' + Object.keys(parsed.tables).length + ' table(s).', true);
      } catch (e) {
        showMessage('Import failed: ' + e.message, false);
      }
    };
    reader.onerror = function () { showMessage('Import failed: could not read the file.', false); };
    reader.readAsText(file);
  });
  document.addEventListener('click', function (ev) {
    var el = ev.target.closest ? ev.target.closest('[data-table],[data-saveddel],[data-saved],[data-hist]') : null;
    if (!el) return;
    if (el.hasAttribute('data-table')) {
      $('editor').value = 'SELECT * FROM ' + el.getAttribute('data-table') + ';';
      runCurrent();
    } else if (el.hasAttribute('data-saveddel')) {
      var id = el.getAttribute('data-saveddel');
      state.saved = state.saved.filter(function (q) { return q.id !== id; });
      saveState(); renderSide();
    } else if (el.hasAttribute('data-saved')) {
      var q = state.saved.filter(function (x) { return x.id === el.getAttribute('data-saved'); })[0];
      if (q) { $('editor').value = q.sql; $('editor').focus(); }
    } else if (el.hasAttribute('data-hist')) {
      var h = state.history.filter(function (x) { return x.id === el.getAttribute('data-hist'); })[0];
      if (h) { $('editor').value = h.sql; $('editor').focus(); }
    }
  });
}
document.addEventListener('DOMContentLoaded', init);

/* Exposed for automated double-check tests. */
window.__app167 = {
  executeScript: executeScript, executeStatement: executeStatement,
  sampleDb: sampleDb, emptyDb: emptyDb, splitStatements: splitStatements,
  tokenize: tokenize, toCsv: toCsv, runCurrent: runCurrent,
  getState: function () { return state; },
  getLastResult: function () { return lastResult; }
};
