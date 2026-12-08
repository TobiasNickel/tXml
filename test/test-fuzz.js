import * as tXml from '../src/index.js';
import assert from 'node:assert';
import { test } from 'node:test';

/**
 * Fuzz harness: mutated documents must never crash the process with
 * RangeError (stack overflow) or hang the parser. Any failure mode has to
 * be a normal, catchable Error.
 *
 * Note: a synchronous infinite loop cannot be interrupted from inside the
 * same thread, so "no hang" is enforced by the known-hang regression tests
 * in test-basic.js (e.g. unclosed <script>), not by this harness. The
 * per-iteration time budget still catches pathological slow cases.
 */

// deterministic PRNG so failures are reproducible
function mulberry32(seed) {
	return function () {
		seed |= 0;
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const seedDocuments = [
	'<root><child attr="1">text</child></root>',
	'<a><b><c><d>deep</d></c></b></a>',
	'<?xml version="1.0" encoding="UTF-8"?><r/>',
	'<!DOCTYPE html><html><body><p>x</p></body></html>',
	'<!DOCTYPE a [<!ENTITY e "v">]><a>&e;</a>',
	'<svg><path d="M0 0"/><circle/></svg>',
	'<doc><!-- a comment --><cdata><![CDATA[raw <stuff>]]></cdata></doc>',
	'<page><script>var x = 1 < 2;</script><style>.a{color:red}</style></page>',
	'<feed><entry id="1"><title>t</title></entry><entry id="2"/></feed>',
	'<a x="unquoted" y=\'single\' z>bool</a>',
	'<ns:tag xmlns:ns="http://x" _id="7" :alt="v">text &amp; more</ns:tag>',
	'<mixed>this has <b>bold</b> and <i>italic</i> text</mixed>'
];

const fragments = [
	'<', '>', '"', "'", '=', '/', '?', '!', '-->', '<!--', '?>', ']]>',
	'</a>', '<a>', '<a/>', '<script>', '</script>', '<style>', '</style>',
	'<!DOCTYPE a [', ']> (', '<?php echo "x"; ?>', '<![CDATA[', '&amp;', '&#65;',
	'\n', ' ', '\t', '<b>', '</b>', '<?', ']]', '[', ']'
];

function mutate(doc, rnd) {
	const op = Math.floor(rnd() * 5);
	if (doc.length === 0) return '<a/>';

	if (op === 0) {
		// truncate at a random position
		return doc.slice(0, Math.floor(rnd() * (doc.length + 1)));
	} else if (op === 1) {
		// insert a fragment at a random position
		const at = Math.floor(rnd() * (doc.length + 1));
		const frag = fragments[Math.floor(rnd() * fragments.length)];
		return doc.slice(0, at) + frag + doc.slice(at);
	} else if (op === 2) {
		// delete a random slice
		const start = Math.floor(rnd() * doc.length);
		const end = start + 1 + Math.floor(rnd() * Math.max(1, doc.length - start));
		return doc.slice(0, start) + doc.slice(Math.min(end, doc.length));
	} else if (op === 3) {
		// replace a random character
		const at = Math.floor(rnd() * doc.length);
		const frag = fragments[Math.floor(rnd() * fragments.length)];
		return doc.slice(0, at) + frag + doc.slice(at + 1);
	} else {
		// duplicate a random slice
		const start = Math.floor(rnd() * doc.length);
		const end = Math.min(doc.length, start + 1 + Math.floor(rnd() * 20));
		return doc.slice(0, end) + doc.slice(start, end) + doc.slice(end);
	}
}

const optionSets = [
	undefined,
	{ keepWhitespace: true },
	{ keepComments: true },
	{ decodeEntities: true },
	{ skipXmlDeclaration: true },
	{ keepWhitespace: true, keepComments: true, decodeEntities: true, skipXmlDeclaration: true },
	{ selfClosingTags: [] }
];

test('fuzz: parser and downstream helpers only throw catchable Errors, never RangeError', () => {
	const iterations = 20000;
	const rnd = mulberry32(0x7a11);
	for (let i = 0; i < iterations; i++) {
		const seed = seedDocuments[i % seedDocuments.length];
		const doc = mutate(seed, rnd);
		const options = optionSets[Math.floor(rnd() * optionSets.length)];

		const t0 = Date.now();
		try {
			const result = tXml.parse(doc, options);
			// downstream helpers must survive whatever parse produced
			try {
				tXml.stringify(result, options);
				if (Array.isArray(result)) {
					tXml.simplify(result);
					tXml.toContentString(result);
				}
			} catch (e) {
				assert.ok(e instanceof Error, 'downstream threw non-Error: ' + e);
				assert.notStrictEqual(e.constructor.name, 'RangeError', 'RangeError in downstream for input: ' + JSON.stringify(doc));
			}
		} catch (e) {
			assert.ok(e instanceof Error, 'parse threw non-Error: ' + e);
			assert.notStrictEqual(
				e.constructor.name,
				'RangeError',
				'stack overflow (RangeError) for input: ' + JSON.stringify(doc)
			);
		}
		const elapsed = Date.now() - t0;
		assert.ok(
			elapsed < 2000,
			'parsing took ' + elapsed + 'ms for input: ' + JSON.stringify(doc)
		);
	}
});