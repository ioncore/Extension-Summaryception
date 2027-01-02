import test from 'node:test';
import assert from 'node:assert/strict';
import { runtime } from './runtime-helper.js';

const plain = value => JSON.parse(JSON.stringify(value));
const ranges = layer => plain(layer.map(sn => sn.turnRange));

/** `heard` has one sign per message and person: '1' heard it. What is not listed was heard. */
const listener = (name, heard, passing = false) => ({
    name, passing,
    sawAll(from, to) { for (let i = from; i <= to; i++) if (heard[i] === '0') return false; return true; },
});
const bridge = (list, reply = null) => ({ people: () => list, reply: () => reply });
const replyOf = person => { const reply = { ...person, cut: null, summaryCut(count) { reply.cut = count; } }; return reply; };

const promote = async r => {
    const run = r.api.beginSummarization();
    try { await r.api.maybePromoteLayer(0, run); } finally { r.api.finishSummarization(run); }
};

test('a part of the summary ends when somebody enters or leaves, and one batch covers all of its replies', async () => {
    const r = runtime(); r.addTurns(5);
    // Ash leaves after message 2, so the batch 0-5 becomes two parts.
    r.witness(bridge([listener('Ripley', ''), listener('Ash', '1110000000')]));
    await r.api.maybeSummarizeTurns();
    const store = r.api.getChatStore();
    assert.deepEqual(ranges(store.layers[0]), [[0, 2], [3, 5]]);
    assert.equal(store.summarizedUpTo, 5);
    assert.deepEqual(r.ctx.chat.map(m => Boolean(m.extra?.sc_ghosted)), [true, true, true, true, true, true, false, false, false, false]);
    assert.ok(r.requests[0][2].includes('Player action 1') && !r.requests[0][2].includes('Reply 1'));
    assert.ok(r.requests[1][2].includes('Reply 1'));
});

test('somebody who only hears single messages does not split the summary, and neither do empty messages', async () => {
    const r = runtime(); r.addTurns(5);
    r.ctx.chat[2].mes = ' ';
    r.witness(bridge([listener('Ripley', '1101111111'), listener('MOTHER', '0011000000', true)]));
    await r.api.maybeSummarizeTurns();
    assert.deepEqual(ranges(r.api.getChatStore().layers[0]), [[0, 5]]);
});

test('without a list everything stays as it was', async () => {
    const r = runtime(); r.addTurns(5);
    r.witness({ people: () => null, reply: () => null });
    await r.api.maybeSummarizeTurns();
    assert.deepEqual(ranges(r.api.getChatStore().layers[0]), [[0, 5]]);
    assert.ok(r.api.assembleSummaryBlock().includes('Summary.'));
});

test('a stopped run keeps the first part, and the next one goes on from there', async () => {
    const r = runtime(); r.addTurns(5);
    r.witness(bridge([listener('Ash', '1110000000')]));
    r.respond(async () => { if (r.requests.length === 2) { r.api.abortSummarization(); return ''; } return 'Part.'; });
    await r.api.maybeSummarizeTurns();
    assert.deepEqual(ranges(r.api.getChatStore().layers[0]), [[0, 2]]);
    r.respond(async () => 'Rest.');
    await r.api.summarizeOneBatch(r.api.getAssistantTurns(r.ctx.chat).slice(0, 3));
    assert.deepEqual(ranges(r.api.getChatStore().layers[0]), [[0, 2], [3, 5]]);
});

test('the summarizer does not see earlier parts that a reader of the new one has missed', async () => {
    const r = runtime(); r.addTurns(6);
    const store = r.api.getChatStore();
    store.layers = [[{ text: 'All talk.', turnRange: [0, 1] }, { text: 'Deck secret.', turnRange: [2, 3] }]];
    store.summarizedUpTo = 3;
    r.api.getChatStore();
    const list = [listener('Ripley', ''), listener('Lambert', '1100')];
    r.witness(bridge(list));
    assert.equal(r.api.buildFullContext(0), 'All talk.\nDeck secret.');
    assert.equal(r.api.buildFullContext(0, [4, 9]), 'All talk.');
    // Lambert may not read this one, so nothing can leak to Lambert through it.
    assert.equal(r.api.buildFullContext(0, [3, 5]), 'All talk.\nDeck secret.');
    r.api.getSettings().verbatimTurns = 1;
    await r.api.maybeSummarizeTurns();
    assert.ok(r.requests[0][2].includes('All talk.') && !r.requests[0][2].includes('Deck secret.'));

    store.layers[0][2].text = 'Later.';
    await r.api.regenerateSnippets([store.layers[0][2]]);
    assert.ok(r.requests.at(-1)[2].includes('All talk.') && !r.requests.at(-1)[2].includes('Deck secret.'));
});

const speakerSetup = (settings = {}) => {
    const r = runtime({ injectionTemplate: '{{summary}}', ...settings }); r.addTurns(6);
    const store = r.api.getChatStore();
    store.layers = [
        [{ id: 'd', text: 'Newest.', turnRange: [8, 9] }],
        [{ id: 'm', text: 'Merged.', turnRange: [0, 7], childIds: ['a', 'b', 'c'] }],
    ];
    // Out of order, and one of the merged parts is a merged one itself.
    store.archive = [
        { id: 'c', text: 'Third.', turnRange: [6, 7], layer: 0, parentId: 'm' },
        { id: 'a', text: 'First.', turnRange: [0, 1], layer: 0, parentId: 'm' },
        { id: 'b', text: 'Second.', turnRange: [2, 5], layer: 0, parentId: 'm' },
        { id: 'b1', text: 'Second, start.', turnRange: [2, 3], layer: 0, parentId: 'b' },
        { id: 'b2', text: 'Second, end.', turnRange: [4, 5], layer: 0, parentId: 'b' },
    ];
    store.summarizedUpTo = 9;
    r.api.getChatStore();
    return { r, store };
};

test('a speaker gets what they heard, and the archived parts of a merged text that they may not read', () => {
    const { r } = speakerSetup();
    const text = heard => { const reply = replyOf(listener('X', heard)); r.witness(bridge([], reply)); return [r.api.assembleSummaryBlock(), reply.cut]; };
    assert.deepEqual(text(''), ['Merged.\nNewest.', 0]);
    assert.deepEqual(text('1100000011'), ['First.\nNewest.', 1]);
    assert.deepEqual(text('1100111100'), ['First.\nSecond, end.\nThird.', 2]);
    assert.deepEqual(text('0000000000'), ['', 2]);
    r.witness(bridge([], null));
    assert.equal(r.api.assembleSummaryBlock(), 'Merged.\nNewest.');
});

test('the archived parts count against the same limit', () => {
    const { r } = speakerSetup({ contextBudget: 24, contextBudgetUnit: 'characters' });
    r.witness(bridge([], replyOf(listener('X', '1111011111'))));
    const text = r.api.assembleSummaryBlock();
    assert.ok(text.length <= 24 && text.endsWith('Newest.'), text);
});

test('an old part without a range is for nobody who has missed something', () => {
    const { r, store } = speakerSetup();
    store.layers = [[{ text: 'Old import.' }]];
    r.api.invalidateContextCache(store);
    r.witness(bridge([], replyOf(listener('X', '01'))));
    assert.equal(r.api.assembleSummaryBlock(), '');
});

test('the state block and automatic records follow the speaker, and the user\'s own notes are for everybody', () => {
    const { r, store } = speakerSetup({ stateBlockEnabled: true });
    store.stateHistory = [{ text: 'On the deck.', through: 9 }];
    store.notebookMarkdown = 'Own note.';
    const hashes = r.api.recordHashes(2, 3);
    store.facts = [
        { kind: 'Secret', subject: 'Ash', text: 'Hides something.', active: true, source: { start: 2, hashes, automatic: true } },
        { kind: 'Fact', subject: 'Ship', text: 'Is old.', active: true },
    ];
    r.witness(bridge([], replyOf(listener('X', '1111111111'))));
    for (const part of ['On the deck.', 'Own note.', 'Hides something.', 'Is old.']) assert.ok(r.api.assembleSummaryBlock().includes(part), part);
    r.witness(bridge([], replyOf(listener('X', '1101111111'))));
    const text = r.api.assembleSummaryBlock();
    for (const part of ['Own note.', 'Is old.']) assert.ok(text.includes(part), part);
    for (const part of ['On the deck.', 'Hides something.']) assert.ok(!text.includes(part), part);
});

test('the registered block is chosen when the speaker is known, holds during the reply, and is whole again afterwards', async () => {
    const { r } = speakerSetup();
    const live = runtime({}, true); await live.ready;
    assert.equal(live.events.get('WORLDINFO_ENTRIES_LOADED').length, 1);

    const registered = () => r.ctx.extensionPrompts.summaryception.value;
    let reply = null;
    r.witness({ people: () => [], reply: () => reply });
    r.ctx.getTokenCountAsync = async text => Math.ceil(text.length / 4);
    await r.api.onGenerationStarted('normal', {}, false);
    assert.equal(registered(), 'Merged.\nNewest.');

    reply = replyOf(listener('Ash', '1100000011'));
    await r.api.chooseForSpeaker();
    assert.equal(registered(), 'First.\nNewest.');
    // A summary that finishes while the prompt is being built must not put the whole text back.
    r.api.updateInjection();
    assert.equal(registered(), 'First.\nNewest.');

    reply = replyOf(listener('Lambert', '0000000011'));
    await r.api.chooseForSpeaker();
    assert.equal(registered(), 'Newest.');

    // The Narrator speaks next: nothing is left out.
    reply = null;
    await r.api.chooseForSpeaker();
    assert.equal(registered(), 'Merged.\nNewest.');
});

const mergeSetup = (settings = {}) => {
    const r = runtime({ snippetsPerLayer: 3, snippetsPerPromotion: 3, maxLayers: 3, promotionNameCheck: false, ...settings }); r.addTurns(5);
    const store = r.api.getChatStore();
    store.layers = [
        [2, 4, 6, 8].map(i => ({ text: `Part ${i}.`, turnRange: [i, i + 1] })),
        [{ text: 'Start.', turnRange: [0, 1] }],
    ];
    store.summarizedUpTo = 9;
    r.api.getChatStore();
    r.respond(async () => 'Merged.');
    return { r, store };
};

test('only parts that the same people heard are merged', async () => {
    const { r, store } = mergeSetup();
    r.witness(bridge([listener('Ripley', ''), listener('Ash', '1111110011')]));
    await promote(r);
    assert.deepEqual(ranges(store.layers[1]), [[0, 1], [2, 5]]);
    assert.deepEqual(ranges(store.layers[0]), [[6, 7], [8, 9]]);
});

test('a part that stands alone is merged with the next ones, and those who missed some of it keep their parts', async () => {
    const { r, store } = mergeSetup();
    const ash = listener('Ash', '1111000011');
    r.witness(bridge([listener('Ripley', ''), ash]));
    await promote(r);
    assert.deepEqual(ranges(store.layers[1]), [[0, 1], [2, 7]]);
    r.witness(bridge([], replyOf(ash)));
    const text = r.api.assembleSummaryBlock();
    assert.ok(text.includes('Start.\nPart 2.\nPart 8.'), text);
    assert.ok(!text.includes('Merged.'));
});

test('without an archive a part that stands alone moves up as it is', async () => {
    const { r, store } = mergeSetup({ archivePromotedSnippets: false });
    r.witness(bridge([listener('Ash', '1111000011')]));
    await promote(r);
    assert.equal(r.requests.length, 0);
    assert.deepEqual(ranges(store.layers[1]), [[0, 1], [2, 3]]);
    assert.equal(store.layers[1][1].text, 'Part 2.');
});
