// script.mjs — 交接源文本（修订脚本）的解析。
//
// 语法（每行一条，空行与 # 起头的行忽略）：
//   move section <句> to <节> after|before <标记句>
//   replace words <句>/t<起>..t<止> with <词…>
//   undo edit <修订号>
//   publish on <端>, <端>…
//
// 句的写法 A.s 与 A/s 等价；词位在各节内从 1 开始。
// 引用按「节 / 标记」作用域绑定：move 的目标位置用目标节内的标记句定位。

export function normalizeScope(ref) {
  return ref.includes('/') ? ref : ref.replace('.', '/');
}

export function parseProgram(text) {
  const commands = [];
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    commands.push(parseLine(line, i + 1));
  }
  return commands;
}

function parseLine(line, lineno) {
  let m;
  if ((m = line.match(/^move\s+section\s+(\S+)\s+to\s+(\S+)\s+(after|before)\s+(\S+)$/))) {
    return {
      kind: 'move',
      scope: normalizeScope(m[1]),
      placement: {section: m[2], position: m[3], marker: m[4]},
      line: lineno,
    };
  }
  if ((m = line.match(/^replace\s+words\s+(\S+?)\/t(\d+)\.\.t(\d+)\s+with\s+(.+)$/))) {
    return {
      kind: 'replace',
      scope: normalizeScope(m[1]),
      range: [Number(m[2]), Number(m[3])],
      replacement: m[4].trim().split(/\s+/),
      line: lineno,
    };
  }
  if ((m = line.match(/^undo\s+edit\s+(\S+)$/))) {
    return {kind: 'undo', target: m[1], line: lineno};
  }
  if ((m = line.match(/^publish\s+on\s+(.+)$/))) {
    return {kind: 'publish', channels: m[1].split(',').map(s => s.trim()).filter(Boolean), line: lineno};
  }
  throw new Error(`无法解析第 ${lineno} 行: ${line}`);
}
