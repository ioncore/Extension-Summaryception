/**
 * Summaryception — group chats in which not everybody hears everything
 * AGPL-3.0
 *
 * Who heard which message is decided by another extension, Harbinger Director, and read from
 * `globalThis.harbingerWitness`:
 *   reply()   The reply that is being prepared: { sawAll(from, to), summaryCut(count) }. Null when nothing is left out.
 *   people()  The members of the group: [{ name, passing, sawAll(from, to) }]. Null when there is no list. `passing` is
 *             somebody who only hears single messages, such as a ship's computer.
 * Without that extension everything here does nothing, and memory is shared as before.
 */

function currentReply() {
    return globalThis.harbingerWitness?.reply?.() ?? null;
}

function people() {
    return globalThis.harbingerWitness?.people?.() ?? null;
}

// A snippet of an old import has no range. Nobody can say who heard it.
const heardAll = (listener, range) => Array.isArray(range) && listener.sawAll(range[0], range[1]);

/**
 * What the speaker may read of a snippet: all of it, or the archived parts of a merged one that they heard.
 * With `reply` null, it is the snippet itself.
 */
function readableParts(snippet, archive, reply) {
    if (!reply || heardAll(reply, snippet.turnRange)) return [snippet];
    return (archive || []).filter(entry => entry.parentId && entry.parentId === snippet.id)
        .sort((a, b) => (a.turnRange?.[0] ?? 0) - (b.turnRange?.[0] ?? 0))
        .flatMap(entry => readableParts(entry, archive, reply));
}

/**
 * The last message before somebody enters or leaves, or `end`. `counts` tells whether a message goes into the summary.
 * The result always covers at least one that does, if there is one.
 */
function endOfAudience(start, end, counts) {
    const listeners = people()?.filter(person => !person.passing);
    if (!listeners?.length) return end;
    let before = null;
    for (let i = start; i <= end; i++) {
        if (!counts(i)) continue;
        const now = listeners.map(person => person.sawAll(i, i)).join();
        if (before !== null && now !== before) return i - 1;
        before = now;
    }
    return end;
}

/** How many of these snippets, from the first on, were heard by the same people. */
function sameAudience(snippets) {
    const listeners = people()?.filter(person => !person.passing);
    if (!listeners?.length) return snippets.length;
    const audience = snippet => listeners.map(person => heardAll(person, snippet.turnRange)).join();
    const end = snippets.findIndex(snippet => audience(snippet) !== audience(snippets[0]));
    return end < 0 ? snippets.length : end;
}

/**
 * For the earlier memories that the summarizer gets as context. Whatever it takes from them ends up in the new text,
 * so everybody who may read the new text must have heard them too.
 */
function contextFilter(range) {
    const readers = range ? people()?.filter(person => heardAll(person, range)) : null;
    if (!readers?.length) return () => true;
    return snippet => readers.every(person => heardAll(person, snippet.turnRange));
}

export {
    contextFilter,
    currentReply,
    endOfAudience,
    readableParts,
    sameAudience,
};
