import test from 'node:test';
import assert from 'node:assert/strict';
import {readBundle} from './bundle.mjs';
import {parseProgram} from './script.mjs';
import {createEngine, applyEdits, signOff, serialize, sectionOf, tokenIndex} from './engine.mjs';
import {publishIssue, correctLink} from './publish.mjs';
import {runScenario, reconcile} from './revise.mjs';

test('解析交接源文本为命令序列', async () => {
  const {source} = await readBundle();
  const cmds = parseProgram(source.toString('utf8'));
  assert.equal(cmds.length, 4);
  assert.deepEqual(cmds[0], {
    kind: 'move', scope: 'A/s',
    placement: {section: 'B', position: 'after', marker: 'lead'},
    line: 1,
  });
  assert.equal(cmds[1].kind, 'replace');
  assert.equal(cmds[1].scope, 'A/s');
  assert.deepEqual(cmds[1].range, [2, 3]);
  assert.deepEqual(cmds[2], {kind: 'undo', target: 'e1', line: 3});
  assert.deepEqual(cmds[3].channels, ['web', 'ticker']);
});

test('程序命令与演练记录对齐，采用记录中的载荷', async () => {
  const {source, data} = await readBundle();
  const ops = reconcile(parseProgram(source.toString('utf8')), data.edits);
  assert.deepEqual(ops.map(o => o.id).sort(), ['e1', 'e2', 'e3', 'prog/undo/e1']);
  assert.deepEqual(ops.find(o => o.id === 'e2').replacement, ['已证实']);
});

test('合并演练：撤销移动不牵连他人插入，刊发链接逐条处置', async () => {
  const r = await runScenario();
  // e1 被撤销：A/s 回到 A；e3 的插入留在 B，不随撤销消失
  assert.deepEqual(serialize(r.engine.doc), {
    A: [['A/s', '现场已证实封闭'], ['A/old', '继续核查']],
    B: [['B/lead', '编辑部确认'], ['B/e3', '随后']],
  });
  assert.deepEqual(r.engine.conflicts, []);
  assert.equal(r.version, 2);
  const [j2, j3] = r.report;
  // J2：引语字词已被改写，ticker 只能整版重发；ack 状态未定，不可当作确认可重发
  assert.equal(j2.disposition, 'reissue-unconfirmed');
  assert.equal(j2.confirmed, false);
  assert.equal(j2.dependsOn, 1);
  // J3：引用字词未变，仍然有效
  assert.equal(j3.disposition, 'valid');
  // 整版重发端提示尚有哪些旧引用仍有效
  assert.deepEqual(r.issue.plans.ticker.stillValid, []);
  assert.deepEqual(r.issue.plans.ticker.outstanding, [{id: 'J2', disposition: 'reissue-unconfirmed'}]);
  assert.deepEqual(r.issue.plans.web.stillValid, ['J3']);
});

test('语义可合并的操作与到达顺序无关', async () => {
  const {data} = await readBundle();
  const [e1, e2, e3] = data.edits;
  const perms = [
    [e1, e2, e3], [e1, e3, e2], [e2, e1, e3],
    [e2, e3, e1], [e3, e1, e2], [e3, e2, e1],
  ];
  const results = perms.map(p => {
    const engine = createEngine(data.base, data.initialText);
    applyEdits(engine, p);
    return JSON.stringify(serialize(engine.doc));
  });
  assert.equal(new Set(results).size, 1);
  const doc = JSON.parse(results[0]);
  assert.deepEqual(doc, {
    A: [['A/old', '继续核查']],
    B: [['B/lead', '编辑部确认'], ['B/e3', '随后'], ['A/s', '现场已证实封闭']],
  });
});

test('移动包含的词段仍可识别，后续动作按身份绑定', async () => {
  const {data} = await readBundle();
  const [e1, e2] = data.edits;
  const engine = createEngine(data.base, data.initialText);
  applyEdits(engine, [e1]);
  assert.equal(sectionOf(engine.doc, 'A/s'), 'B');
  assert.ok(tokenIndex(engine.doc).has('A/s/t2'));
  // 批次中的后一个动作看到当时有效的树：replace 作用于移动后的同一句
  applyEdits(engine, [e2]);
  assert.equal(sectionOf(engine.doc, 'A/s'), 'B');
  assert.equal(engine.doc.sentences.get('A/s').tokens.map(t => t.text).join(''), '现场已证实封闭');
});

test('真正冲突保留两个操作位置和所属版本', async () => {
  const {data} = await readBundle();
  const c1 = {id: 'r1', op: 'replace', scope: 'A/s', tokens: [2, 3], replacement: ['甲'], editor: 'alice', base: 1};
  const c2 = {id: 'r2', op: 'replace', scope: 'A/s', tokens: [2, 3], replacement: ['乙'], editor: 'bob', base: 1};
  for (const order of [[c1, c2], [c2, c1]]) {
    const engine = createEngine(data.base, data.initialText);
    applyEdits(engine, order);
    assert.equal(engine.conflicts.length, 1);
    const conflict = engine.conflicts[0];
    assert.equal(conflict.type, 'replace-conflict');
    assert.deepEqual(conflict.positions, ['A/s/t2..t3', 'A/s/t2..t3']);
    assert.deepEqual(conflict.versions, ['alice', 'bob']);
    assert.equal(conflict.applied, 'r1');
    assert.equal(conflict.rejected, 'r2');
    assert.equal(engine.doc.sentences.get('A/s').tokens.map(t => t.text).join(''), '现场甲封闭');
  }
});

test('选择性撤销只撤回目标修订', async () => {
  const {data} = await readBundle();
  const engine = createEngine(data.base, data.initialText);
  applyEdits(engine, [...data.edits, {id: 'u1', op: 'undo', target: 'e2', editor: 'desk'}]);
  // e2 被撤销：原词位连同身份一并还原；e1 的移动与 e3 的插入不受影响
  assert.equal(sectionOf(engine.doc, 'A/s'), 'B');
  assert.equal(engine.doc.sentences.get('A/s').tokens.map(t => t.text).join(''), '现场暂时没有封闭');
  assert.ok(tokenIndex(engine.doc).has('A/s/t2'));
  assert.ok(engine.doc.sentences.has('B/e3'));
});

test('跨句分割只有明示来源才保留同一引用关系', async () => {
  const {data} = await readBundle();
  const withoutSource = createEngine(data.base, data.initialText);
  applyEdits(withoutSource, [{id: 'sp1', op: 'split', scope: 'A/s', at: 3, editor: 'desk'}]);
  assert.equal(withoutSource.doc.sentences.has('A/s'), false);
  assert.ok(withoutSource.doc.sentences.has('A/s~h~sp1'));

  const withSource = createEngine(data.base, data.initialText);
  applyEdits(withSource, [{id: 'sp1', op: 'split', scope: 'A/s', at: 3, source: 'A/s', editor: 'desk'}]);
  assert.ok(withSource.doc.sentences.has('A/s'));
  assert.deepEqual(withSource.doc.sentences.get('A/s').tokens.map(t => t.text), ['现场', '暂时']);
  // 分割也可撤销，原句身份与词位一并还原
  applyEdits(withSource, [{id: 'u2', op: 'undo', target: 'sp1', editor: 'desk'}]);
  assert.equal(withSource.doc.sentences.get('A/s').tokens.map(t => t.text).join(''), '现场暂时没有封闭');
});

test('局部替换保留同次刊发的其它位置', async () => {
  const {data} = await readBundle();
  const engine = createEngine(data.base, data.initialText);
  applyEdits(engine, [data.edits[1]]);
  signOff(engine, 'desk');
  const input = {
    issued: [['L1', 'A/s', 1, 'web'], ['L2', 'B/lead', 1, 'web']],
    actualQuotes: [
      {id: 'L1', scope: 'A/s', tokens: [2, 3], text: '暂时没有'},
      {id: 'L2', scope: 'B/lead', tokens: [1, 2], text: '编辑部确认'},
    ],
    targets: {web: 'patch'},
    acks: [],
    channels: ['web'],
  };
  const issue = publishIssue(engine, input);
  assert.equal(issue.links.find(l => l.id === 'L1').disposition, 'correction-pending');
  const before = structuredClone(issue.links.find(l => l.id === 'L2'));
  const correction = correctLink(issue, engine, 'L1');
  assert.equal(correction.from, '暂时没有');
  assert.equal(correction.to, '现场已证实封闭');
  assert.deepEqual(issue.links.find(l => l.id === 'L2'), before);
});

test('整版重发提示仍有效旧引用，状态未定不可当作确认', async () => {
  const {data} = await readBundle();
  const engine = createEngine(data.base, data.initialText);
  applyEdits(engine, [data.edits[1]]);
  signOff(engine, 'desk');
  const input = {
    issued: [['K1', 'A/s', 1, 'ticker'], ['K2', 'B/lead', 1, 'ticker']],
    actualQuotes: [
      {id: 'K1', scope: 'A/s', tokens: [2, 3], text: '暂时没有'},
      {id: 'K2', scope: 'B/lead', tokens: [1, 2], text: '编辑部确认'},
    ],
    targets: {ticker: 'whole'},
    channels: ['ticker'],
  };
  let issue = publishIssue(engine, {...input, acks: [['K1', 2, 'unknown']]});
  assert.deepEqual(issue.plans.ticker.stillValid, ['K2']);
  assert.deepEqual(issue.plans.ticker.outstanding, [{id: 'K1', disposition: 'reissue-unconfirmed'}]);
  assert.equal(issue.links.find(l => l.id === 'K1').confirmed, false);
  issue = publishIssue(engine, {...input, acks: [['K1', 2, 'confirmed']]});
  const k1 = issue.links.find(l => l.id === 'K1');
  assert.equal(k1.disposition, 'reissue-confirmed');
  assert.equal(k1.confirmed, true);
});

test('已发引文不能静默移动到新段', async () => {
  const {data} = await readBundle();
  const engine = createEngine(data.base, data.initialText);
  applyEdits(engine, [data.edits[0]]);
  signOff(engine, 'desk');
  const issue = publishIssue(engine, {
    issued: [['J9', 'A/s', 1, 'web']],
    actualQuotes: [{id: 'J9', scope: 'A/s', tokens: [2, 3], text: '暂时没有'}],
    targets: {web: 'patch'},
    acks: [],
    channels: ['web'],
  });
  const link = issue.links[0];
  // 字词未变但句子已移动：标出能证明等价的重定位，链接记录本身不被改写
  assert.equal(link.disposition, 'valid-relocated');
  assert.deepEqual(link.detail.relocation, {from: 'A', to: 'B', proof: ['e1']});
  assert.equal(link.scope, 'A/s');
  assert.equal(link.dependsOn, 1);
  // 只有显式更正才能改指向
  const correction = correctLink(issue, engine, 'J9');
  assert.equal(correction.at, 'B');
});

test('未签改的修订不能刊发', async () => {
  const {data} = await readBundle();
  const engine = createEngine(data.base, data.initialText);
  applyEdits(engine, [data.edits[1]]);
  assert.throws(() => publishIssue(engine, {issued: [], targets: {}, channels: []}), /签改/);
  signOff(engine, 'editor');
  const issue = publishIssue(engine, {issued: [], targets: {}, channels: []});
  assert.equal(issue.signed.editor, 'editor');
  assert.equal(issue.version, 2);
});

test('编辑可以换另一篇稿合并', async () => {
  const {data} = await readBundle();
  const engine = createEngine(data.base, data.initialText);
  applyEdits(engine, [{id: 'x1', op: 'insert', scope: 'A/old', insertion: ['补充'], editor: 'desk', base: 1}]);
  assert.deepEqual(serialize(engine.doc).A, [
    ['A/s', '现场暂时没有封闭'],
    ['A/old', '继续核查'],
    ['A/x1', '补充'],
  ]);
});
