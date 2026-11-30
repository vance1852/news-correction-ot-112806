// publish.mjs — 刊发后的核对与更正。
//
// 已发引文（链接）绑定到刊发版本与词位身份，之后稿件合并、移动都不改写链接本身：
// 已发引文不能静默移动到新段。合并后逐条核对实际引用的字词，并检查是否存在
// 能证明等价的重定位（未被撤销的 move 记录）。
//
// 端的更正能力：
//  - patch（如 web）：支持局部替换，更正某条链接时保留同次刊发的其它位置；
//  - whole（如 ticker）：只能整版重发，重发计划须提示尚有哪些旧引用仍有效。
//
// 出站请求以 ack 为发布端实际状态：状态未定（unknown 等）不可当作确认可重发。

import {sectionOf, tokenIndex, relocationProof} from './engine.mjs';

export function publishIssue(engine, input) {
  if (!engine.signed || engine.signedOpCount !== engine.opCount) {
    throw new Error('存在未签改的修订，不能刊发');
  }
  const channels = input.channels ?? Object.keys(input.targets ?? {});
  const quotes = new Map((input.actualQuotes ?? []).map(q => [q.id, q]));
  const acks = new Map();
  for (const [id, version, status] of input.acks ?? []) {
    if (version === engine.version) acks.set(id, status);
  }
  const links = [];
  for (const [id, scope, version, channel] of input.issued ?? []) {
    if (!channels.includes(channel)) continue;
    links.push(evaluateLink(engine, {
      id, scope, version, channel,
      quote: quotes.get(id) ?? null,
      capability: input.targets?.[channel] ?? 'whole',
      ack: acks.get(id) ?? null,
    }));
  }
  const plans = {};
  for (const channel of channels) plans[channel] = reissuePlan(channel, links);
  return {version: engine.version, signed: engine.signed, links, plans};
}

function evaluateLink(engine, {id, scope, version, channel, quote, capability, ack}) {
  const link = {id, scope, channel, dependsOn: version, capability, ack, confirmed: ack === 'confirmed'};
  const snap = engine.snapshots.get(version);
  const baseSentence = snap?.sentences.get(scope);
  if (!baseSentence) return {...link, disposition: 'broken', detail: {reason: '刊发版本中没有该句'}};
  const range = quote?.tokens ?? [1, baseSentence.tokens.length];
  const bound = baseSentence.tokens.slice(range[0] - 1, range[1]);
  const quoted = quote?.text ?? bound.map(t => t.text).join('');
  const index = tokenIndex(engine.doc);
  const surviving = bound.map(t => index.get(t.id)).filter(Boolean);
  const detail = {quoted, surviving: surviving.map(t => t.text).join('')};
  const sentence = engine.doc.sentences.get(scope);
  if (!sentence) return {...link, disposition: 'broken', detail: {...detail, reason: '句子已不存在'}};
  const baseSection = sectionOf(snap, scope);
  const currentSection = sectionOf(engine.doc, scope);
  if (currentSection !== baseSection) {
    detail.relocation = {from: baseSection, to: currentSection, proof: relocationProof(engine, scope)};
  }
  detail.atScope = sentence.tokens.map(t => t.text).join('');
  const missing = bound.filter(t => !index.has(t.id)).map(t => t.id);
  if (missing.length) detail.missing = missing;
  const intact = surviving.length === bound.length
    && detail.surviving === quoted
    && surviving.every(t => t.sentenceId === scope);
  if (intact) {
    // 字词未变但被移动过：链接仍指向旧段，标出重定位证明，等编辑显式处置。
    return {...link, disposition: detail.relocation ? 'valid-relocated' : 'valid', detail};
  }
  const action = capability === 'patch' ? 'correction' : 'reissue';
  const disposition = ack === 'confirmed'
    ? `${action}-confirmed`
    : ack === null
      ? `${action}-pending`
      : `${action}-unconfirmed`;
  return {...link, disposition, detail};
}

// 整版重发端须提示：哪些旧引用仍有效、哪些被移动过、哪些尚未处置。
function reissuePlan(channel, links) {
  const mine = links.filter(l => l.channel === channel);
  return {
    channel,
    capability: mine[0]?.capability ?? null,
    stillValid: mine.filter(l => l.disposition === 'valid').map(l => l.id),
    relocated: mine.filter(l => l.disposition === 'valid-relocated').map(l => l.id),
    outstanding: mine.filter(l => l.disposition !== 'valid' && l.disposition !== 'valid-relocated')
      .map(l => ({id: l.id, disposition: l.disposition})),
  };
}

// 局部替换（仅 patch 端）：只更正指定链接，同次刊发的其它位置原样保留。
export function correctLink(issue, engine, linkId) {
  const link = issue.links.find(l => l.id === linkId);
  if (!link) throw new Error(`没有链接 ${linkId}`);
  if (link.capability !== 'patch') throw new Error(`端 ${link.channel} 只支持整版重发，不能局部替换`);
  if (link.disposition === 'valid') return null;
  const sentence = engine.doc.sentences.get(link.scope);
  const correction = {
    linkId,
    version: engine.version,
    from: link.detail.quoted ?? null,
    to: sentence ? sentence.tokens.map(t => t.text).join('') : null,
    at: link.detail.relocation ? link.detail.relocation.to : null,
  };
  link.correction = correction;
  return correction;
}

// 编辑视图：每个现存链接依赖的版本及当前处置。
export function reportRows(issue) {
  return issue.links.map(l => ({
    id: l.id,
    scope: l.scope,
    channel: l.channel,
    dependsOn: l.dependsOn,
    disposition: l.disposition,
    ack: l.ack,
    confirmed: l.confirmed,
    corrected: Boolean(l.correction),
  }));
}
