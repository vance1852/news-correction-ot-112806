// revise.mjs — 主入口：读取交换资料，执行修订脚本，合并并发记录，刊发核对。
//
// 用法：node revise.mjs [资料目录]（默认 fixtures）

import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {readBundle} from './bundle.mjs';
import {parseProgram} from './script.mjs';
import {createEngine, applyEdits, signOff} from './engine.mjs';
import {publishIssue, reportRows} from './publish.mjs';

// 程序命令与演练记录对齐：同一句上的同类操作采用记录中的编号与载荷
// （例如程序里的 replace ... with approved 对应记录 e2 的“已证实”）；
// 记录中未被程序提及的修订（如 e3）视为并发到达，一并参与合并。
export function reconcile(commands, edits) {
  const ops = [];
  const used = new Set();
  for (const cmd of commands) {
    if (cmd.kind === 'move' || cmd.kind === 'replace') {
      const match = edits.find(e => !used.has(e.id) && e.op === cmd.kind && e.scope === cmd.scope);
      if (match) {
        used.add(match.id);
        ops.push({...match});
        continue;
      }
      ops.push(commandToOp(cmd));
    } else if (cmd.kind === 'undo') {
      ops.push({id: `prog/undo/${cmd.target}`, op: 'undo', target: cmd.target, editor: 'desk'});
    }
  }
  for (const e of edits) {
    if (!used.has(e.id)) ops.push({...e});
  }
  return ops;
}

function commandToOp(cmd) {
  if (cmd.kind === 'move') {
    return {
      id: `prog/${cmd.line}`, op: 'move', scope: cmd.scope, editor: 'desk',
      placement: {
        section: cmd.placement.section,
        anchor: `${cmd.placement.section}/${cmd.placement.marker}`,
        position: cmd.placement.position,
      },
    };
  }
  return {
    id: `prog/${cmd.line}`, op: 'replace', scope: cmd.scope, editor: 'desk',
    tokens: cmd.range, replacement: cmd.replacement,
  };
}

export async function runScenario(root = 'fixtures') {
  const {source, data} = await readBundle(root);
  const commands = parseProgram(source.toString('utf8'));
  const engine = createEngine(data.base, data.initialText);
  const ops = reconcile(commands, data.edits ?? []);
  applyEdits(engine, ops);
  const version = signOff(engine, 'desk');
  const publish = commands.find(c => c.kind === 'publish');
  const issue = publishIssue(engine, {
    issued: data.issued,
    actualQuotes: data.actualQuotes,
    targets: data.targets,
    acks: data.acks,
    channels: publish?.channels ?? Object.keys(data.targets ?? {}),
  });
  return {commands, ops, engine, version, issue, report: reportRows(issue)};
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const result = await runScenario(process.argv[2]);
  console.log(JSON.stringify({
    version: result.version,
    conflicts: result.engine.conflicts,
    report: result.report,
    plans: result.issue.plans,
  }, null, 2));
}
